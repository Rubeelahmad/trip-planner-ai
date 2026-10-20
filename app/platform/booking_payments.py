"""Shared "a traveler's real-money flight/hotel booking payment just
cleared" logic — called from both stripe_webhook.py and paddle_webhook.py
(whichever gateway settings.booking_payment_gateway currently uses for
new bookings; a stale webhook for one still needs to work exactly the
same way, so both paths stay live). Lives here, not duplicated in each
webhook module, so there's exactly one place that (a) marks the lead
booked, (b) creates the real Duffel order for a pending flight booking,
and (c) sends the WhatsApp/email confirmation — the two webhook modules
are just "verify this gateway's signature, then call this".
"""
import logging

import httpx

from app.platform import crypto, notifications, repo
from app.platform.payment_guards import underpayment_reason
from app.platform.whatsapp_gateway import WhatsAppSendError, send_post_booking_menu, send_text_message
from app.tools import flights as flights_tool

logger = logging.getLogger("trip_planner.platform.booking_payments")


async def apply_lead_booking_payment(
    *, gateway: str, reference: str, amount_cents: int, currency: str, payment_intent_id: str | None = None,
) -> None:
    """Applies a cleared "Book Now" payment (flight or hotel) to the lead
    it was created for, then creates the real Duffel order if one is
    pending for a flight. Never raises for anything past the initial DB
    write — a booking payment must not be lost to a webhook retry loop
    over something non-critical like the confirmation text failing to
    send, and the DB write itself is idempotent per gateway reference so a
    genuine retry is always safe to just repeat."""
    from app.config import settings  # local import avoids a circular import at module load time

    # The legacy "commission" is what an agency owes the platform on a booking. The platform's own agency
    # owes itself nothing, so it is recorded as 0 (the money is simply the platform's revenue).
    owner = await repo.lead_agency_id_for_reference(gateway, reference)
    platform_owned = owner is not None and owner == await repo.get_platform_agency_id()
    commission_cents = 0 if platform_owned else round(amount_cents * settings.booking_commission_bps / 10_000)
    if gateway == "stripe":
        lead = await repo.mark_lead_booked_via_stripe(
            session_id=reference, booking_value_cents=amount_cents, booking_currency=currency,
            commission_cents=commission_cents, payment_intent_id=payment_intent_id,
        )
    else:
        lead = await repo.mark_lead_booked_via_paddle(
            transaction_id=reference, booking_value_cents=amount_cents, booking_currency=currency,
            commission_cents=commission_cents,
        )
    if lead is None:
        return

    booking_reference = await complete_flight_order_if_pending(
        gateway=gateway, reference=reference, paid_cents=amount_cents, paid_currency=currency,
    )
    if (lead.get("source") or "") == "hotel_booking" and lead.get("agency_id") is not None:
        await _charge_booking_credits(lead["agency_id"], f"hotel-lead:{lead['id']}", lead["id"])

    try:
        channel = await repo.get_whatsapp_channel_by_agency(lead["agency_id"])
        conversation = await repo.get_whatsapp_conversation_by_lead_admin(lead["id"])
        if channel and conversation:
            access_token = crypto.decrypt_secret(channel["access_token_encrypted"])
            confirmation_text = "Payment received — your trip is booked! ✅ We'll be in touch with your confirmation details shortly."
            if booking_reference:
                confirmation_text = f"Payment received — your flight is booked! ✅ Booking reference: {booking_reference}"
            from app.platform import wa_text

            lang = conversation.get("language") or "en"
            await send_text_message(
                phone_number_id=channel["phone_number_id"], access_token=access_token, to=conversation["wa_id"],
                text=wa_text.localize(confirmation_text, lang) or confirmation_text,
            )
            await send_post_booking_menu(
                phone_number_id=channel["phone_number_id"], access_token=access_token, to=conversation["wa_id"], lang=lang,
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


async def alert_booking_fulfillment_failed(order_request: dict, error: str) -> None:
    """Best-effort platform-team alert for the single most urgent failure
    in the product — real money charged, no real booking created. Never
    allowed to affect the webhook's own error handling (already-committed
    DB state), so any failure here is just logged."""
    try:
        agency = await repo.get_agency(order_request["agency_id"])
        await notifications.notify_booking_fulfillment_failed(order_request, agency, error=error)
    except Exception:  # noqa: BLE001
        logger.exception("booking fulfillment failure alert itself failed for agency_id=%s", order_request.get("agency_id"))


async def _charge_booking_credits(agency_id: int, dedupe: str, lead_id: int | None = None) -> None:
    """A confirmed booking costs the agency credits (settings.credit_cost_booking). Non-blocking and once per
    booking (the dedupe key): it takes what the agency has down to zero and never refuses a booking that is
    already paid; the platform's own agency is never charged."""
    from app.config import settings

    try:
        await repo.record_billable_event(
            "booking_completed", agency_id=agency_id, cost=settings.credit_cost_booking, dedupe_key=dedupe,
            metadata={"lead_id": lead_id}, reference=dedupe,
        )
    except Exception:  # noqa: BLE001 — the booking already succeeded
        logger.exception("could not record booking credits for %s", dedupe)


async def _record_earned_ledger_entry(pending: dict, *, gateway: str, reference: str) -> None:
    """The margin becomes "earned" only once a real, ticketed Duffel order
    exists (either a fresh instant order, or a held one that's just been
    paid off) — a payment that cleared but whose order step then failed
    has nothing to take a margin on: the traveler gets refunded, not a
    booking. Older rows (pre-dating this pricing model) have no breakdown
    to record — skipped, not zeroed."""
    await _charge_booking_credits(pending["agency_id"], f"flight-order:{pending['id']}", pending["lead_id"])
    if pending.get("markup_bps") is None:
        return
    try:
        await repo.create_booking_ledger_entry(
            lead_id=pending["lead_id"], agency_id=pending["agency_id"], flight_order_request_id=pending["id"],
            channel="flight_booking", event_type="earned",
            provider_base_amount=float(pending["total_amount"]),
            agency_markup_amount=float(pending["agency_markup_amount"]),
            platform_fee_amount=float(pending["platform_fee_amount"]),
            customer_facing_amount=float(pending["customer_facing_amount"]),
            currency=pending["currency"], markup_bps=pending["markup_bps"], platform_fee_bps=pending["platform_fee_bps"],
            payment_gateway=gateway, gateway_reference=reference,
        )
    except Exception:  # noqa: BLE001 — the booking itself already succeeded; a ledger-write failure must not undo that
        logger.exception("booking ledger entry failed for %s reference %s", gateway, reference)


async def _reject_if_underpaid(pending: dict, *, gateway: str, reference: str, paid_cents: int | None, paid_currency: str | None) -> bool:
    """Fail-closed amount check before any money is spent with the airline.
    A payment that doesn't cover the quote is NOT ticketed: the request is
    marked failed and the team alerted to refund or follow up manually."""
    expected = pending.get("customer_facing_amount") or pending.get("total_amount")
    problem = underpayment_reason(
        paid_cents=paid_cents, paid_currency=paid_currency,
        expected_amount=expected, expected_currency=pending.get("currency"),
    )
    if problem is None:
        return False
    logger.error("payment guard blocked ticketing for %s reference %s: %s", gateway, reference, problem)
    reason = f"Payment guard: {problem} Not ticketed — review and refund or contact the traveler."
    await repo.mark_flight_order_failed(pending["id"], reason)
    await alert_booking_fulfillment_failed(pending, reason)
    return True


async def complete_flight_order_if_pending(
    *, gateway: str, reference: str, paid_cents: int | None = None, paid_currency: str | None = None,
) -> str | None:
    """Dispatches to whichever of the two flight-order completion paths
    this payment was actually for — a brand-new instant booking
    (create_duffel_order_if_pending) or paying off a previously-held one
    (pay_held_order_if_pending). Returns None (not an error) if neither
    matches — a hotel booking, or a flight order a retried webhook
    delivery already processed."""
    booking_reference = await create_duffel_order_if_pending(
        gateway=gateway, reference=reference, paid_cents=paid_cents, paid_currency=paid_currency,
    )
    if booking_reference is not None:
        return booking_reference
    return await pay_held_order_if_pending(
        gateway=gateway, reference=reference, paid_cents=paid_cents, paid_currency=paid_currency,
    )


async def create_duffel_order_if_pending(
    *, gateway: str, reference: str, paid_cents: int | None = None, paid_currency: str | None = None,
) -> str | None:
    """If this payment was for a direct, brand-new flight booking (see
    routers/public.py's book_flight), the real Duffel order — an actual
    PNR — is only created now, after payment has genuinely cleared, never
    before: Duffel offers expire in ~30 minutes, so creating it earlier
    (e.g. at checkout-start) would often book against a stale, re-priced
    offer for someone who hasn't even paid yet. Returns the booking
    reference on success, None if there was nothing pending (a hotel
    booking, a hold-payment, or a flight order already processed by a
    retried webhook delivery) — never raises, since a Duffel-side failure
    here must not turn into a lost/retried payment the traveler already made."""
    pending = (
        await repo.get_pending_flight_order_request_by_stripe_session(reference) if gateway == "stripe"
        else await repo.get_pending_flight_order_request_by_paddle_transaction(reference)
    )
    if pending is None:
        return None
    if paid_cents is not None and await _reject_if_underpaid(
        pending, gateway=gateway, reference=reference, paid_cents=paid_cents, paid_currency=paid_currency,
    ):
        return None
    try:
        order = await flights_tool.create_order(
            pending["offer_id"], pending["passenger_ids"], pending["passengers"],
            pending["total_amount"], pending["currency"], services=pending.get("selected_services"),
        )
    except (httpx.HTTPStatusError, httpx.RequestError) as e:
        error = e.response.text[:500] if isinstance(e, httpx.HTTPStatusError) else str(e)
        logger.error("Duffel order creation failed for %s reference %s: %s", gateway, reference, error)
        await repo.mark_flight_order_failed(pending["id"], error)
        await alert_booking_fulfillment_failed(pending, error)
        return None
    except Exception:  # noqa: BLE001 — never let an unexpected error here break the webhook's 200
        logger.exception("unexpected error creating Duffel order for %s reference %s", gateway, reference)
        await repo.mark_flight_order_failed(pending["id"], "Unexpected error creating the booking.")
        await alert_booking_fulfillment_failed(pending, "Unexpected error creating the booking.")
        return None

    booking_reference = order.get("booking_reference")
    await repo.mark_flight_order_booked(pending["id"], order.get("id", ""), booking_reference)
    await _record_earned_ledger_entry(pending, gateway=gateway, reference=reference)
    return booking_reference


async def pay_held_order_if_pending(
    *, gateway: str, reference: str, paid_cents: int | None = None, paid_currency: str | None = None,
) -> str | None:
    """If this payment was for paying off a previously-held flight order
    (see routers/public.py's pay_flight_hold), completes it now via
    pay_for_held_order — the Duffel order already exists (created at hold
    time), so this is NOT create_order again. Returns the booking
    reference on success, None if nothing matched (an instant booking, a
    hotel booking, or a retried webhook delivery already processed) —
    never raises, same recoverability contract as
    create_duffel_order_if_pending."""
    pending = (
        await repo.get_awaiting_hold_payment_by_stripe_session(reference) if gateway == "stripe"
        else await repo.get_awaiting_hold_payment_by_paddle_transaction(reference)
    )
    if pending is None:
        return None
    if paid_cents is not None and await _reject_if_underpaid(
        pending, gateway=gateway, reference=reference, paid_cents=paid_cents, paid_currency=paid_currency,
    ):
        return None
    try:
        order = await flights_tool.pay_for_held_order(
            pending["duffel_order_id"], pending["total_amount"], pending["currency"],
        )
    except (httpx.HTTPStatusError, httpx.RequestError) as e:
        error = e.response.text[:500] if isinstance(e, httpx.HTTPStatusError) else str(e)
        logger.error("Duffel hold payment failed for %s reference %s: %s", gateway, reference, error)
        await repo.mark_flight_order_failed(pending["id"], error)
        await alert_booking_fulfillment_failed(pending, error)
        return None
    except Exception:  # noqa: BLE001 — never let an unexpected error here break the webhook's 200
        logger.exception("unexpected error paying held Duffel order for %s reference %s", gateway, reference)
        await repo.mark_flight_order_failed(pending["id"], "Unexpected error completing the booking.")
        await alert_booking_fulfillment_failed(pending, "Unexpected error completing the booking.")
        return None

    booking_reference = pending.get("booking_reference") or order.get("booking_reference")
    await repo.mark_flight_order_booked(pending["id"], pending["duffel_order_id"], booking_reference)
    await _record_earned_ledger_entry(pending, gateway=gateway, reference=reference)
    return booking_reference
