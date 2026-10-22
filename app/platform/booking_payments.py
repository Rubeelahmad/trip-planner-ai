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

from app.platform import booking_records, crypto, finance_repo, notifications, repo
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

    owner = await repo.lead_agency_id_for_reference(gateway, reference)
    platform_owned = owner is not None and owner == await repo.get_platform_agency_id()
    # The platform's commission on this booking, from the policy snapshot taken when it was quoted (0 on the platform's own site).
    snapshot = await repo.get_pool().fetchval("SELECT platform_commission_minor FROM bookings WHERE payment_reference = $1", reference)
    commission_cents = 0 if platform_owned else int(snapshot or 0)
    lead = await repo.mark_lead_booked_via_provider(
        provider=gateway, reference=reference, booking_value_cents=amount_cents, booking_currency=currency,
        commission_cents=commission_cents, payment_intent_id=payment_intent_id,
    )
    if lead is None:
        return

    booking_reference = await complete_flight_order_if_pending(
        gateway=gateway, reference=reference, paid_cents=amount_cents, paid_currency=currency,
    )
    if (lead.get("source") or "") == "hotel_booking" and lead.get("agency_id") is not None:
        await _charge_booking_credits(lead["agency_id"], f"hotel-lead:{lead['id']}", lead["id"])

    # What actually happened after the money arrived: a ticketed flight, a flight that could not be ticketed (the fare
    # moved), or a hotel that an agent still has to confirm. The customer and the agency are told the truth for each.
    outcome = "awaiting_agent"
    try:
        state = await repo.get_public_booking_status(reference) or {}
        if state.get("flight_order_status") == "failed":
            outcome = "failed"
        elif booking_reference or state.get("flight_order_status") == "booked":
            outcome = "booked"
    except Exception:  # noqa: BLE001 — the payment is already recorded; never block the messages below
        logger.exception("could not read the booking outcome for %s", reference)
    try:
        await booking_records.sync_booking(reference)         # payment succeeded + the supplier outcome; issues the invoice
    except Exception:  # noqa: BLE001 — the payment is recorded; the reconciler re-syncs the booking row
        logger.exception("could not update the booking record for %s", reference)
    await _open_reconciliation_case(lead, outcome, reference, state if outcome != "booked" else None)
    await _alert_agency_of_payment(lead, outcome, amount_cents, currency, booking_reference)

    try:
        channel = await repo.get_whatsapp_channel_by_agency(lead["agency_id"])
        conversation = await repo.get_whatsapp_conversation_by_lead_admin(lead["id"])
        if channel and conversation:
            access_token = crypto.decrypt_secret(channel["access_token_encrypted"])
            confirmation_text = _CONFIRMATION_TEXT[outcome]
            if outcome == "booked" and booking_reference:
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
        # One receipt per payment however many times the provider redelivers the event; the wording follows the outcome.
        if agency and await repo.claim_notice(lead["agency_id"], "payment_receipt", reference):
            await notifications.notify_booking_payment_confirmation(lead, agency, booking_reference=booking_reference, outcome=outcome)
    except Exception:  # noqa: BLE001 — the payment already committed; a notification failure must not fail the webhook
        logger.exception("booking payment confirmation email failed for lead_id=%s", lead["id"])


_CONFIRMATION_TEXT = {
    "booked": "Payment received — your trip is booked! ✅ We'll be in touch with your confirmation details shortly.",
    "failed": (
        "We've received your payment, but we couldn't issue the flight ticket automatically because the airline's fare "
        "changed. 🙏 One of our agents will contact you shortly to rebook at the current fare or refund you in full. "
        "You don't need to pay again."
    ),
    "awaiting_agent": (
        "Payment received ✅ Thank you! One of our travel agents will contact you shortly to confirm your booking. "
        "If a separate payment is needed (for example for your hotel), we'll send you a secure payment link here."
    ),
}


async def _open_reconciliation_case(lead: dict, outcome: str, reference: str, state: dict | None) -> None:
    """Puts a paid-but-not-fulfilled booking on the reconciliation queue (idempotent), so it cannot be forgotten: a flight
    that could not be ticketed, or a hotel an agent still has to confirm. The payment itself stays recorded as received."""
    if outcome == "booked":
        await finance_repo.resolve_cases_for_transaction(reference, resolution="confirmed")
        return
    try:
        kind = "ticketing_failed" if outcome == "failed" else "hotel_confirmation"
        detail = ((state or {}).get("error_message") or "")[:500] or None
        ctx = await finance_repo.payment_context(reference) or {}
        case = await finance_repo.open_case(agency_id=lead["agency_id"], lead_id=lead["id"], order_id=ctx.get("order_id"),
                                            transaction_id=reference, kind=kind, detail=detail)
        if case:
            await finance_repo.audit("booking_case", case["id"], f"opened:{kind}", agency_id=lead["agency_id"], detail={"transaction": reference})
    except Exception:  # noqa: BLE001
        logger.exception("could not open a reconciliation case for %s", reference)


async def _alert_agency_of_payment(lead: dict, outcome: str, amount_cents: int, currency: str, booking_reference: str | None) -> None:
    """The agency's side of "a customer just paid": a live event for the open dashboard and, when something needs a
    person (a paid flight that could not be ticketed, or a hotel to confirm), an email. Best-effort: never raises."""
    try:
        from app.platform import ws_manager

        agency = await repo.get_agency(lead["agency_id"])
        info = {
            "lead_id": lead["id"], "name": lead.get("name"), "outcome": outcome,
            "amount_cents": amount_cents, "currency": currency, "booking_reference": booking_reference,
        }
        await ws_manager.manager.broadcast(lead["agency_id"], {"type": "booking_update", **info})
        if agency and outcome in ("failed", "awaiting_agent"):
            await notifications.notify_agency_booking_needs_action(agency, info)
    except Exception:  # noqa: BLE001
        logger.exception("could not alert the agency about the payment for lead_id=%s", lead.get("id"))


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
        await repo.get_pending_flight_order_request_by_payment_reference(reference)
    )
    if pending is None:
        return None
    if paid_cents is not None and await _reject_if_underpaid(
        pending, gateway=gateway, reference=reference, paid_cents=paid_cents, paid_currency=paid_currency,
    ):
        return None
    if not await repo.claim_flight_order_for_ticketing(pending["id"]):
        logger.info("airline order for %s reference %s is already being placed by another event", gateway, reference)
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
        await repo.get_awaiting_hold_payment_by_payment_reference(reference)
    )
    if pending is None:
        return None
    if paid_cents is not None and await _reject_if_underpaid(
        pending, gateway=gateway, reference=reference, paid_cents=paid_cents, paid_currency=paid_currency,
    ):
        return None
    if not await repo.claim_flight_order_for_ticketing(pending["id"]):
        logger.info("held order for %s reference %s is already being paid by another event", gateway, reference)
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
