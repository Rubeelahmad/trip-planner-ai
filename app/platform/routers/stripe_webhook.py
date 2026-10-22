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

import stripe
from fastapi import APIRouter, Header, HTTPException, Request

from app.config import settings
from app.platform import finance_repo, notifications, repo, stripe_gateway
from app.platform.booking_payments import apply_lead_booking_payment

logger = logging.getLogger("trip_planner.platform.stripe_webhook")

router = APIRouter(prefix="/api/stripe", tags=["stripe"])


async def _apply_lead_booking_payment(session: dict) -> None:
    """Applies a paid "Book Now" Checkout Session to its lead — thin
    adapter over booking_payments.apply_lead_booking_payment (the same
    idempotent path travel_payments.service.sync_payment uses)."""
    session_id = session.get("id")
    amount_total = session.get("amount_total")
    currency = (session.get("currency") or "usd").upper()
    if not session_id or amount_total is None:
        logger.error("checkout.session.completed booking payment missing id/amount_total (session %s)", session_id)
        return
    try:
        await apply_lead_booking_payment(
            gateway="stripe", reference=session_id, amount_cents=amount_total, currency=currency,
            payment_intent_id=session.get("payment_intent"),
        )
    except Exception:  # noqa: BLE001 — a DB hiccup should make Stripe retry
        logger.exception("failed to apply booking payment for session %s", session_id)
        raise HTTPException(status_code=500, detail="Temporary error — please retry.")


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

    event_id = event.get("id")
    session_obj = (event.get("data") or {}).get("object") or {}
    if event_id and not await finance_repo.begin_provider_event(
            event_id, str(event.get("type") or "?"), session_obj.get("id"), provider="stripe"):
        return {"received": True}                   # already processed: a redelivery or a duplicate
    try:
        result = await _handle(event)
    except HTTPException as e:
        if event_id:
            await finance_repo.finish_provider_event(event_id, error=f"HTTP {e.status_code}: {e.detail}")
        raise
    except Exception as e:  # noqa: BLE001 — recorded for operators, and Stripe is asked to retry
        logger.exception("Stripe webhook %s failed", event_id)
        if event_id:
            await finance_repo.finish_provider_event(event_id, error=f"{type(e).__name__}: {e}")
        raise HTTPException(status_code=500, detail="Temporary error — please retry.")
    if event_id:
        await finance_repo.finish_provider_event(event_id)
    return result


async def _handle_dispute(dispute: dict) -> None:
    """A cardholder dispute (chargeback) on a travel payment is never auto-answered or auto-refunded: it opens a reconciliation
    case for Super Admin, is audited, and the team is emailed once."""
    intent = dispute.get("payment_intent")
    lead = await repo.get_pool().fetchrow("SELECT payment_reference FROM leads WHERE stripe_payment_intent_id = $1", intent) if intent else None
    context = await finance_repo.payment_context(lead["payment_reference"]) if lead else None
    if not context:
        return
    txn = context["payment_reference"]
    case = await finance_repo.open_case(agency_id=context["agency_id"], lead_id=context["lead_id"], order_id=context.get("order_id"),
                                        transaction_id=txn, kind="payment_dispute", detail=f"dispute: {dispute.get('reason') or ''}")
    await finance_repo.audit("payment", txn, "dispute:opened", agency_id=context["agency_id"], actor_type="provider",
                             detail={"dispute": dispute.get("id"), "status": dispute.get("status")})
    if case:
        await notifications.notify_admin_dispute(context, {"action": "dispute"})


async def _handle(event: dict) -> dict:
    if event["type"] == "charge.dispute.created":
        await _handle_dispute(event["data"]["object"])
        return {"received": True}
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
            await _apply_lead_booking_payment(session)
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

    # Other event types aren't needed by this flow: Checkout Sessions in "payment" mode report everything we act on via
    # checkout.session.completed (and disputes via charge.dispute.created, above).
    return {"received": True}
