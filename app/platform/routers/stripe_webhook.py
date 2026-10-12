"""Stripe webhook endpoint. Unauthenticated by design (Stripe calls it
directly) — trust comes entirely from verifying the Stripe-Signature
header against STRIPE_WEBHOOK_SECRET, never from anything in the request
otherwise. Returns 200 for anything it doesn't need to act on (an
unrecognized event type, or one for an invoice it can't find) so Stripe
doesn't keep retrying something that will never succeed differently;
returns non-2xx only for "please resend this" cases (bad signature, no
invoice id in metadata, a DB error) so Stripe's automatic retry actually
helps recover from a transient failure.
"""
import logging

import httpx
import stripe
from fastapi import APIRouter, Header, HTTPException, Request

from app.config import settings
from app.platform import crypto, notifications, repo, stripe_gateway
from app.platform.whatsapp_gateway import WhatsAppSendError, send_post_booking_menu, send_text_message
from app.tools import flights as flights_tool

logger = logging.getLogger("trip_planner.platform.stripe_webhook")

router = APIRouter(prefix="/api/stripe", tags=["stripe"])


async def _apply_lead_booking_payment(session: dict, event: dict) -> None:
    """Applies a paid WhatsApp "Book Now" Checkout Session to its lead and
    confirms the booking back over WhatsApp. Never raises — a booking
    payment must not be lost to a webhook retry loop over something
    non-critical like the confirmation text failing to send, and the DB
    write itself (mark_lead_booked_via_stripe) is idempotent per session id
    so a genuine retry is always safe to just repeat."""
    session_id = session.get("id")
    amount_total = session.get("amount_total")
    currency = (session.get("currency") or "usd").upper()
    if not session_id or amount_total is None:
        logger.error("checkout.session.completed booking payment missing id/amount_total (session %s)", session_id)
        return

    commission_cents = round(amount_total * settings.booking_commission_bps / 10_000)
    try:
        lead = await repo.mark_lead_booked_via_stripe(
            session_id=session_id,
            booking_value_cents=amount_total,
            booking_currency=currency,
            commission_cents=commission_cents,
            payment_intent_id=session.get("payment_intent"),
        )
    except Exception:  # noqa: BLE001 — a DB hiccup should make Stripe retry
        logger.exception("failed to apply booking payment for session %s", session_id)
        raise HTTPException(status_code=500, detail="Temporary error — please retry.")

    if lead is None:
        return

    booking_reference = await _create_duffel_order_if_pending(session_id)

    try:
        channel = await repo.get_whatsapp_channel_by_agency(lead["agency_id"])
        conversation = await repo.get_whatsapp_conversation_by_lead_admin(lead["id"])
        if channel and conversation:
            access_token = crypto.decrypt_secret(channel["access_token_encrypted"])
            confirmation_text = "Payment received — your trip is booked! ✅ We'll be in touch with your confirmation details shortly."
            if booking_reference:
                confirmation_text = f"Payment received — your flight is booked! ✅ Booking reference: {booking_reference}"
            await send_text_message(
                phone_number_id=channel["phone_number_id"], access_token=access_token, to=conversation["wa_id"],
                text=confirmation_text,
            )
            await send_post_booking_menu(
                phone_number_id=channel["phone_number_id"], access_token=access_token, to=conversation["wa_id"],
            )
    except (WhatsAppSendError, ValueError):
        logger.exception("failed to send WhatsApp booking confirmation for lead_id=%s", lead["id"])

    # Email receipt fires regardless of WhatsApp channel/conversation state
    # above — a traveler who booked straight through the website, with no
    # WhatsApp conversation at all, previously got no confirmation of any
    # kind once their card was charged.
    try:
        agency = await repo.get_agency(lead["agency_id"])
        if agency:
            await notifications.notify_booking_payment_confirmation(lead, agency, booking_reference=booking_reference)
    except Exception:  # noqa: BLE001 — the payment already committed; a notification failure must not fail the webhook
        logger.exception("booking payment confirmation email failed for lead_id=%s", lead["id"])


async def _alert_booking_fulfillment_failed(order_request: dict, error: str) -> None:
    """Best-effort platform-team alert for the single most urgent failure
    in the product — real money charged, no real booking created. Never
    allowed to affect the webhook's own error handling (already-committed
    DB state), so any failure here is just logged."""
    try:
        agency = await repo.get_agency(order_request["agency_id"])
        await notifications.notify_booking_fulfillment_failed(order_request, agency, error=error)
    except Exception:  # noqa: BLE001
        logger.exception("booking fulfillment failure alert itself failed for agency_id=%s", order_request.get("agency_id"))


async def _create_duffel_order_if_pending(session_id: str) -> str | None:
    """If this Checkout Session was for a direct flight booking (see
    routers/public.py's book_flight), the real Duffel order — an actual
    PNR — is only created now, after payment has genuinely cleared, never
    before: Duffel offers expire in ~30 minutes, so creating it earlier
    (e.g. at checkout-start) would often book against a stale, re-priced
    offer for someone who hasn't even paid yet. Returns the booking
    reference on success, None if there was nothing pending (a hotel
    booking, or a flight order already processed by a retried webhook
    delivery) — never raises, since a Duffel-side failure here must not
    turn into a lost/retried Stripe payment the traveler already made."""
    pending = await repo.get_pending_flight_order_request(session_id)
    if pending is None:
        return None
    try:
        order = await flights_tool.create_order(
            pending["offer_id"], pending["passenger_ids"], pending["passengers"],
            pending["total_amount"], pending["currency"],
        )
    except (httpx.HTTPStatusError, httpx.RequestError) as e:
        error = e.response.text[:500] if isinstance(e, httpx.HTTPStatusError) else str(e)
        logger.error("Duffel order creation failed for session %s: %s", session_id, error)
        await repo.mark_flight_order_failed(session_id, error)
        await _alert_booking_fulfillment_failed(pending, error)
        return None
    except Exception:  # noqa: BLE001 — never let an unexpected error here break the webhook's 200
        logger.exception("unexpected error creating Duffel order for session %s", session_id)
        await repo.mark_flight_order_failed(session_id, "Unexpected error creating the booking.")
        await _alert_booking_fulfillment_failed(pending, "Unexpected error creating the booking.")
        return None

    booking_reference = order.get("booking_reference")
    await repo.mark_flight_order_booked(session_id, order.get("id", ""), booking_reference)
    return booking_reference


@router.post("/webhook")
async def webhook(request: Request, stripe_signature: str | None = Header(default=None)):
    if not settings.stripe_webhooks_enabled:
        # No STRIPE_WEBHOOK_SECRET configured — nothing should be calling
        # this yet. The core payment flow doesn't depend on it (see
        # settings.stripe_webhook_secret's docstring), so failing closed
        # here rather than trying to verify against an empty secret just
        # means this optional belt-and-suspenders path is off, not that
        # payments are broken.
        raise HTTPException(status_code=404, detail="Not found")
    if not stripe_signature:
        raise HTTPException(status_code=400, detail="Missing Stripe-Signature header.")

    payload = await request.body()
    try:
        event = stripe_gateway.construct_webhook_event(payload, stripe_signature)
    except stripe.error.SignatureVerificationError:
        logger.warning("Stripe webhook signature verification failed")
        raise HTTPException(status_code=400, detail="Invalid signature.")
    except ValueError:
        raise HTTPException(status_code=400, detail="Invalid payload.")

    if event["type"] == "checkout.session.completed":
        session = event["data"]["object"]
        metadata = session.get("metadata") or {}

        if session.get("payment_status") != "paid":
            # e.g. an async payment method still pending — wait for the
            # subsequent event (Stripe sends another completed/updated
            # event once it actually settles) rather than granting credits early.
            return {"received": True}

        booking_lead_id_raw = metadata.get("booking_lead_id")
        if booking_lead_id_raw:
            await _apply_lead_booking_payment(session, event)
            return {"received": True}

        invoice_id_raw = metadata.get("invoice_id") or session.get("client_reference_id")
        if not invoice_id_raw:
            logger.error("checkout.session.completed with no invoice_id/booking_lead_id in metadata (session %s)", session.get("id"))
            return {"received": True}  # nothing we can act on; don't ask Stripe to retry forever
        try:
            invoice_id = int(invoice_id_raw)
        except (TypeError, ValueError):
            logger.error("checkout.session.completed with unparseable invoice_id %r", invoice_id_raw)
            return {"received": True}

        try:
            paid_invoice = await repo.mark_invoice_paid_via_stripe(
                invoice_id,
                event_id=event["id"],
                event_type=event["type"],
                payment_intent_id=session.get("payment_intent"),
            )
        except Exception:  # noqa: BLE001 — a DB hiccup should make Stripe retry, not silently drop the payment
            logger.exception("failed to apply checkout.session.completed for invoice_id=%s", invoice_id)
            raise HTTPException(status_code=500, detail="Temporary error — please retry.")
        if paid_invoice:
            try:
                agency = await repo.get_agency(paid_invoice["agency_id"])
                if agency:
                    await notifications.notify_invoice_paid(paid_invoice, agency)
            except Exception:  # noqa: BLE001 — the payment already committed; a notification failure must not retry the webhook
                logger.exception("invoice-paid email failed for invoice_id=%s", invoice_id)

    # Other event types (payment_intent.*, charge.*, etc.) aren't needed by
    # this flow — Checkout Sessions in "payment" mode report everything we
    # act on via checkout.session.completed.
    return {"received": True}
