"""Customer refunds for booking payments: request, agency decision, execution, reconciliation.

The rules this module enforces:

* A request is not a refund. Asking moves no money; it creates a `requested` record and tells the agency.
* Approval is a separate, explicit act by an authorised agency admin (`confirm=True`), recorded with who, when and why.
* Executing an approved refund is a third step. It claims the request atomically (approved -> processing), looks for a refund
  the provider already holds for this request before creating one, and never creates a second.
* A refund is "succeeded" only when the provider reports the refund succeeded. An accepted call is "processing".
* Refunding the payment does not cancel the airline or hotel booking. Where a live supplier booking exists the agency must
  confirm the supplier side first (`supplier_cancellation`), so money is never returned while the ticket stays valid.
* Commission is reversed through explicit ledger entries, proportional to the refunded share; history is never edited.
"""
import logging
from datetime import datetime, timedelta, timezone
from decimal import ROUND_HALF_UP, Decimal

import httpx

from app.config import settings
from app.platform import admin_alerts, finance_repo, notifications, pricing, repo
from app.platform.travel_payments import ProviderError, TravelPaymentsUnavailable, can_execute, get_provider
from app.tools import flights as flights_tool

logger = logging.getLogger("trip_planner.platform.booking_refunds")

MAX_PROVIDER_ATTEMPTS = 5
_OPEN = ("requested", "under_review", "needs_info")


class RefundError(Exception):
    """A refusal with an HTTP status and a message safe to show the person who asked."""

    def __init__(self, status_code: int, message: str):
        super().__init__(message)
        self.status_code = status_code
        self.message = message


# --- customer request ----------------------------------------------------------------------------------

async def request_refund(*, transaction_id: str, email: str, reason: str, amount_cents: int | None = None) -> dict:
    """The customer's request. Proves ownership by email (the one on the booking), checks the payment really was collected and
    how much is still refundable, and records the request. No money moves."""
    ctx = await finance_repo.payment_context(transaction_id)
    if ctx is None or not ctx.get("email") or ctx["email"].strip().lower() != email.strip().lower():
        # Same answer for "no such booking" and "wrong email": a request cannot be used to probe which bookings exist.
        raise RefundError(404, "We couldn't match that payment to your email address.")
    return await _open_request(ctx, transaction_id=transaction_id, reason=reason, amount_cents=amount_cents, requester_email=email.strip().lower(),
                               actor_type="customer", actor_id=None)


async def agency_start_refund(*, agency_id: int, user_id: int, transaction_id: str, reason: str, amount_cents: int | None = None) -> dict:
    """The agency opens a refund request on the customer's behalf, for example when the airline ticket could not be issued.
    It is still only a request: approving it (and so moving money) is a separate, explicit step."""
    ctx = await finance_repo.payment_context(transaction_id)
    if ctx is None or ctx["agency_id"] != agency_id:
        raise RefundError(404, "Payment not found.")
    return await _open_request(ctx, transaction_id=transaction_id, reason=reason, amount_cents=amount_cents, requester_email=(ctx.get("email") or "").strip().lower() or None,
                               actor_type="agency_user", actor_id=user_id)


async def _open_request(ctx: dict, *, transaction_id: str, reason: str, amount_cents: int | None, requester_email: str | None, actor_type: str, actor_id: int | None,
                        force_supplier: bool = False) -> dict:
    if ctx["lead_status"] != "booked":
        raise RefundError(409, "This payment hasn't been completed, so there is nothing to refund.")
    if ctx.get("order_status") == "cancelled":
        raise RefundError(409, "This booking was already cancelled. Your agency is handling the refund.")
    paid = int(ctx.get("booking_value_cents") or 0)
    if paid <= 0:
        raise RefundError(409, "We couldn't determine the amount paid. Please contact your agency.")
    refundable = paid - await finance_repo.refunded_or_pending_cents(transaction_id)
    if refundable <= 0:
        raise RefundError(409, "This payment has already been refunded.")
    requested = amount_cents if amount_cents is not None else refundable
    if requested <= 0 or requested > refundable:
        raise RefundError(422, "That refund amount isn't valid for this payment.")
    needs_supplier = force_supplier or (ctx.get("order_status") == "booked" and bool(ctx.get("duffel_order_id")))
    refund = await finance_repo.create_refund_request(
        agency_id=ctx["agency_id"], lead_id=ctx["lead_id"], order_id=ctx.get("order_id"), transaction_id=transaction_id,
        currency=ctx.get("booking_currency") or "USD", paid_cents=paid, requested_cents=requested, reason=reason.strip()[:1000],
        requester_email=requester_email, supplier_cancellation="required" if needs_supplier else "not_required",
    )
    if refund is None:
        raise RefundError(409, "A refund request for this payment is already open.")
    await finance_repo.audit("refund", refund["id"], "requested", agency_id=refund["agency_id"], actor_type=actor_type, actor_id=actor_id,
                             detail={"amount_cents": requested, "transaction": transaction_id})
    await _sync_booking(refund)
    await _notify_customer(refund, "requested")
    await _notify_agency(refund, "requested")
    await _notify_admin(refund, "requested")
    await _broadcast(refund)
    return refund


async def open_self_service_request(ctx: dict, *, transaction_id: str, amount_cents: int | None, requester_email: str, manual_supplier: bool = False,
                                    reason: str = "Cancelled by the customer (self-service).") -> dict:
    """The customer's own cancellation, from the Manage my booking page. Same guards as any request (paid, not already refunded, one open
    request per payment); `manual_supplier` marks a booking the supplier must cancel by hand (a hotel), so it can never be approved without that."""
    return await _open_request(ctx, transaction_id=transaction_id, reason=reason, amount_cents=amount_cents, requester_email=requester_email.strip().lower(),
                               actor_type="customer", actor_id=None, force_supplier=manual_supplier)


async def run_self_service_cancellation(refund: dict, *, supplier_cancellation_id: str, supplier_refund_minor: int, approved_cents: int, order_id: str) -> dict:
    """A customer accepted a cancellation quote: approve it on their behalf, cancel with the airline ONCE, then refund the payment.

    Guards: the approval is claimed atomically; a definite refusal by the airline undoes it; an uncertain outcome (a timeout, or a reply that
    does not confirm) is never retried blindly: the order is re-read, and if it is still unclear the case goes to a person; once the airline
    side is confirmed it is never repeated, so a failed payment refund is retried by `decide(action="retry")` alone."""
    approved = await finance_repo.transition_refund(
        refund["id"], _OPEN, "approved", approved_cents=approved_cents, decision_note="Self-service cancellation: the customer accepted the airline's quote.",
        reviewed_at=_now(), supplier_cancellation="required", supplier_refund_minor=supplier_refund_minor, suggested_cents=approved_cents,
        supplier_quote={"id": supplier_cancellation_id, "source": "customer_self_service"})
    if approved is None:
        return await finance_repo.get_refund_any(refund["id"]) or refund
    await finance_repo.audit("refund", refund["id"], "self_service_approved", agency_id=refund["agency_id"], actor_type="customer",
                             detail={"approved_cents": approved_cents, "supplier_cancellation": supplier_cancellation_id})
    try:
        result = await flights_tool.confirm_order_cancellation(supplier_cancellation_id)
    except httpx.HTTPStatusError as e:
        if e.response.status_code in (400, 401, 403, 404, 409, 410, 422):
            await finance_repo.audit("refund", refund["id"], "supplier_cancellation_failed", agency_id=refund["agency_id"], detail={"status": e.response.status_code})
            rejected = await finance_repo.transition_refund(refund["id"], ("approved",), "rejected", decision_note="The airline did not confirm the cancellation, so nothing was cancelled.")
            if rejected:
                await _after(rejected, "rejected")
            return rejected or await finance_repo.get_refund_any(refund["id"]) or refund
        return await _supplier_outcome_uncertain(approved, order_id, supplier_cancellation_id, f"HTTP {e.response.status_code}")
    except httpx.RequestError as e:
        return await _supplier_outcome_uncertain(approved, order_id, supplier_cancellation_id, type(e).__name__)
    if not (result or {}).get("confirmed_at"):
        return await _supplier_outcome_uncertain(approved, order_id, supplier_cancellation_id, "no confirmation in the airline's reply")
    return await _after_supplier_cancelled(approved, supplier_cancellation_id)


async def _after_supplier_cancelled(refund: dict, supplier_cancellation_id: str) -> dict:
    confirmed = await finance_repo.transition_refund(refund["id"], ("approved",), "approved", supplier_cancellation="confirmed", supplier_cancellation_id=supplier_cancellation_id) or refund
    await finance_repo.audit("refund", refund["id"], "supplier_cancellation_confirmed", agency_id=refund["agency_id"], detail={"cancellation": supplier_cancellation_id})
    await _sync_booking(confirmed)
    return await execute(refund["id"])


async def _supplier_outcome_uncertain(refund: dict, order_id: str, supplier_cancellation_id: str, why: str) -> dict:
    """Duffel can answer 202 or time out without telling us the cancellation's fate. Re-read the order (a read, never a second cancel): if it is
    cancelled we continue; otherwise a person decides, and the customer is told we are confirming."""
    cancelled = None
    try:
        cancelled = (await flights_tool.get_order(order_id))["cancelled"]
    except Exception:  # noqa: BLE001 - still unknown
        logger.warning("could not re-read Duffel order after an uncertain cancellation of refund %s", refund.get("public_ref"), exc_info=True)
    if cancelled is True:
        return await _after_supplier_cancelled(refund, supplier_cancellation_id)
    await finance_repo.audit("refund", refund["id"], "supplier_cancellation_uncertain", agency_id=refund["agency_id"], detail={"why": why, "order_cancelled": cancelled})
    held = await finance_repo.transition_refund(refund["id"], ("approved",), "under_review", failure_reason=f"The airline's answer to the cancellation was unclear ({why}). Check the order with the airline before doing anything else.") or refund
    await admin_alerts.raise_alert(kind="cancellation_uncertain", title="Airline cancellation needs checking", body=f"{refund.get('public_ref')}: {why}. Do not repeat the cancellation until the order is checked.",
                                   link="/admin/booking-refunds", agency_id=refund.get("agency_id"), ref_key=f"cancel_uncertain:{refund['id']}")
    await _after(held, "under_review")
    return held


# --- the supplier's cancellation quote ----------------------------------------------------------------

async def _flight_order(refund: dict) -> dict | None:
    if not refund.get("flight_order_request_id"):
        return None
    row = await repo.get_pool().fetchrow(
        "SELECT id, duffel_order_id, total_amount, currency, status FROM flight_order_requests WHERE id = $1", refund["flight_order_request_id"])
    return dict(row) if row and row["duffel_order_id"] else None


def _suggest(refund: dict, order: dict, quote: dict) -> tuple[int | None, int | None]:
    """What the customer is owed given what the airline will refund: the same share of the total paid as the airline's refund is of
    its own price (so our commissions, tax and fee come back in proportion). None when the currencies differ or a figure is missing."""
    try:
        if (quote.get("refund_currency") or "").upper() != (order["currency"] or "").upper():
            return None, None
        supplier_total = Decimal(str(order["total_amount"]))
        airline_refund = Decimal(str(quote["refund_amount"]))
    except Exception:  # noqa: BLE001
        return None, None
    if supplier_total <= 0:
        return None, None
    ratio = min(Decimal(1), airline_refund / supplier_total)
    suggested = int((Decimal(refund["paid_cents"]) * ratio).quantize(Decimal(1), rounding=ROUND_HALF_UP))
    return pricing.to_minor(airline_refund, order["currency"]), suggested


async def supplier_quote(refund_id: int, *, admin_id: int) -> dict:
    """Asks the airline what it would refund for cancelling this booking: a preview, nothing is cancelled. The answer is stored on the
    request (with the amount it suggests refunding the customer) so the reviewer decides from the supplier's own figure."""
    refund = await finance_repo.get_refund_any(refund_id)
    if refund is None:
        raise RefundError(404, "Refund request not found.")
    order = await _flight_order(refund)
    if order is None:
        raise RefundError(409, "There is no airline order to quote for this booking (hotel and manual bookings are cancelled with the supplier by hand).")
    if order["status"] == "cancelled":
        raise RefundError(409, "The airline order is already cancelled.")
    try:
        quote = await flights_tool.quote_order_cancellation(order["duffel_order_id"])
    except (httpx.HTTPStatusError, httpx.RequestError) as e:
        logger.warning("cancellation quote failed for refund %s", refund["public_ref"], exc_info=True)
        raise RefundError(502, "Could not get a cancellation quote from the airline right now. Please try again.") from e
    supplier_minor, suggested = _suggest(refund, order, quote)
    await finance_repo.transition_refund(refund_id, _OPEN + ("approved",), refund["status"], supplier_quote=quote, supplier_refund_minor=supplier_minor, suggested_cents=suggested)
    await finance_repo.audit("refund", refund_id, "supplier_quote", agency_id=refund["agency_id"], actor_type="super_admin", actor_id=admin_id,
                             detail={"refund_amount": quote.get("refund_amount"), "currency": quote.get("refund_currency"), "suggested_cents": suggested})
    return {"quote": quote, "supplier_refund_minor": supplier_minor, "suggested_cents": suggested}


async def _cancel_with_supplier(refund: dict, quote: dict) -> None:
    """Confirms the airline cancellation the reviewer just approved. Irreversible, so it happens only after every other check passed;
    if the airline refuses, nothing is approved and nothing was charged back."""
    try:
        await flights_tool.confirm_order_cancellation(quote["id"])
    except (httpx.HTTPStatusError, httpx.RequestError) as e:
        await finance_repo.audit("refund", refund["id"], "supplier_cancellation_failed", agency_id=refund["agency_id"], detail={"error": str(e)[:300]})
        raise RefundError(502, "The airline cancellation failed, so the refund was not approved. Try again, or cancel with the airline by hand "
                               "and approve with the supplier cancellation confirmed.") from e
    await finance_repo.audit("refund", refund["id"], "supplier_cancellation_confirmed", agency_id=refund["agency_id"], detail={"cancellation": quote.get("id")})


# --- Super Admin decision ------------------------------------------------------------------------------

async def decide(*, refund_id: int, admin_id: int, action: str, note: str | None, amount_cents: int | None = None,
                 confirm: bool = False, supplier_cancellation_done: bool = False, external_reference: str | None = None) -> dict:
    """The platform's decision. Only a Super Admin reaches this (the router enforces it); agencies can submit a request, see it
    and respond to it, but never approve, reject or release money."""
    refund = await finance_repo.get_refund_any(refund_id)
    if refund is None:
        raise RefundError(404, "Refund request not found.")
    note = (note or "").strip()[:1000] or None
    agency_id = refund["agency_id"]

    if action == "start_review":
        done = await finance_repo.transition_refund(refund_id, ("requested",), "under_review", reviewed_by=admin_id, reviewed_at=_now())
        if done is None:
            raise RefundError(409, "This request isn't waiting for review.")
        await finance_repo.audit("refund", refund_id, "review_started", agency_id=agency_id, actor_type="super_admin", actor_id=admin_id)
        await _after(done, "under_review")
        return done

    if action == "reject":
        if not note or len(note) < 3:
            raise RefundError(422, "Please give the customer a reason.")
        done = await finance_repo.transition_refund(refund_id, _OPEN, "rejected", decision_note=note, reviewed_by=admin_id, reviewed_at=_now())
        if done is None:
            raise RefundError(409, "This request has already been decided.")
        await finance_repo.audit("refund", refund_id, "rejected", agency_id=agency_id, actor_type="super_admin", actor_id=admin_id, detail={"note": note})
        await _after(done, "rejected")
        return done

    if action == "request_info":
        if not note:
            raise RefundError(422, "Tell the customer what you need to know.")
        done = await finance_repo.transition_refund(refund_id, ("requested", "under_review"), "needs_info", decision_note=note, reviewed_by=admin_id, reviewed_at=_now())
        if done is None:
            raise RefundError(409, "This request can't be moved to 'needs information' now.")
        await finance_repo.audit("refund", refund_id, "info_requested", agency_id=agency_id, actor_type="super_admin", actor_id=admin_id, detail={"note": note})
        await _after(done, "needs_info")
        return done

    if action == "retry":
        # The payment refund failed (after the airline side may already be cancelled): a recoverable exception, not a dead end.
        if refund["status"] != "failed":
            raise RefundError(409, "Only a failed refund can be retried.")
        if refund["supplier_cancellation"] not in ("confirmed", "not_required"):
            raise RefundError(409, "The supplier cancellation is not confirmed, so approve the request again instead of retrying it.")
        if not refund.get("approved_cents"):
            raise RefundError(409, "This failed refund was never approved for an amount.")
        legacy = await _legacy_provider(refund)
        if legacy:
            raise RefundError(409, _legacy_reason(legacy))
        others = await finance_repo.refunded_or_pending_cents(refund["payment_reference"])
        if refund["approved_cents"] > refund["paid_cents"] - others:
            raise RefundError(422, "Part of this payment has been refunded since, so the amount must be reviewed again.")
        try:
            claimed = await finance_repo.transition_refund(refund_id, ("failed",), "approved", failure_reason=None, provider_status=None)
        except Exception as e:  # noqa: BLE001 — the one-open-request-per-payment index refuses a second live request
            raise RefundError(409, "Another refund request is open for this payment.") from e
        if claimed is None:
            raise RefundError(409, "This refund can no longer be retried.")
        await finance_repo.audit("refund", refund_id, "retried", agency_id=agency_id, actor_type="super_admin", actor_id=admin_id, detail={"note": note})
        await _sync_booking(claimed)
        return await execute(refund_id)

    if action == "mark_refunded":
        # The money was already returned outside the platform (the provider's own dashboard). Record it so the booking, credit note,
        # commission reversal and notifications follow; nothing is sent to any provider.
        reference = (external_reference or "").strip()[:200]
        if len(reference) < 3:
            raise RefundError(422, "Enter the provider's refund reference (for example the Paddle adjustment id).")
        if refund["status"] not in ("failed", "approved", "processing") or not refund.get("approved_cents"):
            raise RefundError(409, "Only an approved refund that is failed or stuck can be marked as refunded manually.")
        others = await finance_repo.refunded_or_pending_cents(refund["payment_reference"], exclude_id=refund_id)
        if refund["approved_cents"] > refund["paid_cents"] - others:
            raise RefundError(422, "Part of this payment is already recorded as refunded, so this amount would count it twice.")
        claimed = await finance_repo.transition_refund(refund_id, ("failed", "approved", "processing"), "processing",
                                                       provider_refund_id=reference, provider_status="manual", failure_reason=None)
        if claimed is None:
            raise RefundError(409, "This refund can no longer be marked.")
        await finance_repo.audit("refund", refund_id, "marked_refunded_manually", agency_id=agency_id, actor_type="super_admin", actor_id=admin_id,
                                 detail={"reference": reference, "note": note})
        return await _succeed(claimed, "manual")

    if action != "approve":
        raise RefundError(422, "Unknown decision.")
    if not confirm:
        raise RefundError(422, "Approving a refund sends money back to the customer: confirm explicitly.")
    if refund["status"] not in _OPEN:
        raise RefundError(409, "This request has already been decided.")
    others = await finance_repo.refunded_or_pending_cents(refund["payment_reference"], exclude_id=refund_id)
    remaining = refund["paid_cents"] - others
    supplier = refund["supplier_cancellation"]
    quote, extra = None, {}
    if supplier == "required" and not supplier_cancellation_done:
        # The airline order is still live: ask what it will refund (unless a person says it was already cancelled elsewhere).
        order = await _flight_order(refund)
        if order is not None and order["status"] != "cancelled":
            try:
                quote = await flights_tool.quote_order_cancellation(order["duffel_order_id"])
            except (httpx.HTTPStatusError, httpx.RequestError) as e:
                raise RefundError(502, "Could not get the airline's cancellation quote right now, so nothing was approved. Please try again.") from e
            supplier_minor, suggested = _suggest(refund, order, quote)
            extra = {"supplier_quote": quote, "supplier_refund_minor": supplier_minor, "suggested_cents": suggested}
        else:
            raise RefundError(409, "This booking is still live with the airline or hotel and there is no airline order to cancel automatically. "
                                   "Cancel it with the supplier, then approve with the supplier cancellation confirmed.")
    default_amount = min(refund["requested_cents"], extra.get("suggested_cents") or refund["requested_cents"]) if extra else refund["requested_cents"]
    approved = amount_cents if amount_cents is not None else default_amount
    if approved <= 0 or approved > remaining:
        raise RefundError(422, f"The refund can't exceed what is still refundable ({remaining / 100:,.2f} {refund['currency']}).")
    if quote is None and supplier == "required":
        supplier = "confirmed"                      # confirmed by the reviewer: it was cancelled elsewhere
    claimed = await finance_repo.transition_refund(
        refund_id, _OPEN, "approved", approved_cents=approved, decision_note=note, reviewed_by=admin_id, reviewed_at=_now(), supplier_cancellation=supplier, **extra)
    if claimed is None:
        raise RefundError(409, "This request has already been decided.")      # lost a race with another click / user
    if quote is not None:
        # Only the caller that won the claim cancels the airline order (an irreversible step); if the airline refuses, the approval is undone.
        try:
            await _cancel_with_supplier(refund, quote)
        except RefundError:
            await finance_repo.transition_refund(refund_id, ("approved",), "under_review", approved_cents=None, supplier_cancellation="required")
            raise
        claimed = await finance_repo.transition_refund(refund_id, ("approved",), "approved", supplier_cancellation="confirmed",
                                                       supplier_cancellation_id=quote.get("id")) or claimed
    await finance_repo.audit("refund", refund_id, "approved", agency_id=agency_id, actor_type="super_admin", actor_id=admin_id,
                             detail={"approved_cents": approved, "supplier_cancellation": supplier, "note": note})
    await _sync_booking(claimed)
    return await execute(refund_id)


async def agency_respond(*, agency_id: int, user_id: int, refund_id: int, note: str) -> dict:
    """The agency's part once a request exists: add what it knows (for example the airline's answer). It cannot decide. A reply to
    a 'needs information' request puts the request back in the review queue."""
    refund = await finance_repo.get_refund(agency_id, refund_id)
    if refund is None:
        raise RefundError(404, "Refund request not found.")
    note = (note or "").strip()[:1000]
    if len(note) < 3:
        raise RefundError(422, "Write your reply first.")
    if refund["status"] not in _OPEN + ("approved", "processing"):
        raise RefundError(409, "This request is already closed.")
    await finance_repo.audit("refund", refund_id, "agency_responded", agency_id=agency_id, actor_type="agency_user", actor_id=user_id, detail={"note": note})
    if refund["status"] == "needs_info":
        refund = await finance_repo.transition_refund(
            refund_id, ("needs_info",), "under_review", review_due_at=_now() + timedelta(hours=settings.refund_review_hours)) or refund      # the clock restarts on a reply
        await _sync_booking(refund)
    await _notify_admin(refund, "agency_responded", note=note)
    return refund


async def _after(refund: dict, event: str) -> None:
    """After a status change: keep the booking record in step and tell everyone concerned, once each."""
    await _sync_booking(refund)
    await _notify_customer(refund, event)
    await _notify_agency(refund, event)
    await _broadcast(refund)


async def _sync_booking(refund: dict) -> None:
    from app.platform import booking_records

    try:
        await booking_records.sync_booking(refund["payment_reference"])
    except Exception:  # noqa: BLE001 — the refund state is correct; the booking row catches up on the next sync
        logger.exception("could not update the booking record for refund %s", refund.get("public_ref"))


# --- execution and reconciliation ---------------------------------------------------------------------

async def execute(refund_id: int) -> dict:
    """approved -> processing -> (provider) -> succeeded / failed. Safe to call more than once: only one caller can claim the
    approved request, and a refund the provider already holds for it is adopted rather than created again."""
    claimed = await finance_repo.transition_refund(refund_id, ("approved",), "processing")
    current = claimed or await finance_repo.get_refund_any(refund_id)
    if current is None or current["status"] != "processing":
        return current or {}
    if claimed:
        await finance_repo.audit("refund", refund_id, "execution_started", agency_id=current["agency_id"])
        await _sync_booking(current)
        await _notify_customer(current, "processing")
        await _notify_agency(current, "processing")
    return await sync(refund_id)


async def _provider_for(refund: dict):
    return get_provider(await finance_repo.provider_for_reference(refund["payment_reference"]))


async def _legacy_provider(refund: dict) -> str | None:
    """The name of the provider that collected this payment when the platform can no longer send a refund through it (travel
    payments taken through Paddle before travel moved off Paddle), else None."""
    name = await finance_repo.provider_for_reference(refund["payment_reference"])
    return None if can_execute(name) else (name or "an earlier provider")


def _legacy_reason(name: str) -> str:
    return (f"This payment was collected through {name.title()}, which is no longer used for flights and hotels, so the platform cannot send "
            f"the refund itself. Refund it in the {name.title()} dashboard, then use \"Mark as refunded manually\" with the provider's reference.")


async def sync(refund_id: int) -> dict:
    """Brings a processing refund in line with the payment provider: finds or creates the provider refund exactly once, then
    reads its real status. Called after approval and, for anything still processing, by the reconciler."""
    refund = await finance_repo.get_refund_any(refund_id)
    if refund is None or refund["status"] != "processing":
        return refund or {}
    if not refund.get("provider_refund_id"):
        refund = await _ensure_provider_refund(refund)
        if refund["status"] != "processing" or not refund.get("provider_refund_id"):
            return refund
    try:
        provider_refund = await (await _provider_for(refund)).get_refund(refund["provider_refund_id"])
    except (ProviderError, TravelPaymentsUnavailable):
        logger.warning("could not read refund %s from the provider; the reconciler will retry", refund["public_ref"], exc_info=True)
        return refund
    status = provider_refund.status
    if status == "succeeded":
        return await _succeed(refund, status)
    if status == "failed":
        return await _fail(refund, "The payment provider failed the refund.", provider_status=status)
    await finance_repo.transition_refund(refund_id, ("processing",), "processing", provider_status=status)
    return await finance_repo.get_refund_any(refund_id) or refund


async def _ensure_provider_refund(refund: dict) -> dict:
    ref, tag = refund["payment_reference"], f"booking-refund:{refund['public_ref']}"
    legacy = await _legacy_provider(refund)
    if legacy:
        return await _fail(refund, _legacy_reason(legacy), detail="legacy payment provider")
    try:
        provider = await _provider_for(refund)
        existing = await provider.list_refunds(ref)
    except (ProviderError, TravelPaymentsUnavailable) as e:
        return await _provider_unreachable(refund, str(e))
    mine = next((a for a in existing if a.tag == tag and a.status != "failed"), None)
    if mine:
        await finance_repo.transition_refund(refund["id"], ("processing",), "processing", provider_refund_id=mine.id, provider_status=mine.status)
        await finance_repo.audit("refund", refund["id"], "provider_refund_adopted", agency_id=refund["agency_id"], detail={"provider_refund": mine.id})
        return await finance_repo.get_refund_any(refund["id"]) or refund
    already = sum(a.amount_minor for a in existing if a.status in ("succeeded", "pending"))
    if already + refund["approved_cents"] > refund["paid_cents"]:
        return await _fail(refund, "Part of this payment has already been refunded elsewhere. Review the payment before refunding again.")
    try:
        provider_refund_id = await provider.create_refund(ref, refund["approved_cents"], refund["paid_cents"], tag=tag, idempotency_key=tag)
    except ProviderError as e:
        if e.status_code is not None and 400 <= e.status_code < 500:
            return await _fail(refund, "The payment provider refused the refund.", detail=str(e))
        return await _provider_unreachable(refund, str(e))
    await finance_repo.transition_refund(refund["id"], ("processing",), "processing", provider_refund_id=provider_refund_id, provider_status="pending")
    await finance_repo.audit("refund", refund["id"], "provider_refund_created", agency_id=refund["agency_id"], detail={"provider_refund": provider_refund_id})
    return await finance_repo.get_refund_any(refund["id"]) or refund


async def _provider_unreachable(refund: dict, detail: str) -> dict:
    """We do not know whether the provider created the refund, so it stays `processing` and is re-checked (not re-created) later.
    After repeated failures it is marked failed for a person to look at; it is never silently retried forever."""
    await finance_repo.bump_refund_attempt(refund["id"])
    if refund["attempts"] + 1 >= MAX_PROVIDER_ATTEMPTS:
        return await _fail(refund, "We couldn't reach the payment provider to confirm this refund. A person needs to check it.", detail=detail)
    await finance_repo.transition_refund(refund["id"], ("processing",), "processing", provider_status="unconfirmed", failure_reason=detail[:300])
    return await finance_repo.get_refund_any(refund["id"]) or refund


async def _succeed(refund: dict, provider_status: str) -> dict:
    done = await finance_repo.transition_refund(refund["id"], ("processing",), "succeeded", provider_status=provider_status, completed_at=_now())
    if done is None:
        return await finance_repo.get_refund_any(refund["id"]) or refund        # another worker already completed it
    await finance_repo.audit("refund", refund["id"], "succeeded", agency_id=refund["agency_id"], detail={"adjustment": refund.get("provider_refund_id")})
    await _reverse_ledger(done)
    try:
        from app.platform import earnings

        await earnings.reverse_for_refund(done)
    except Exception:  # noqa: BLE001 — the money has moved; the missing reversal is visible in reconciliation and re-run safely
        logger.exception("could not reverse the earnings for refund %s", done.get("public_ref"))
        await finance_repo.audit("refund", done["id"], "earnings_reversal_failed", agency_id=done["agency_id"])
    await finance_repo.resolve_cases_for_transaction(done["payment_reference"], resolution="refunded")
    try:
        from app.platform import invoices

        await invoices.issue_credit_note(done)
    except Exception:  # noqa: BLE001 — the money has moved; the missing credit note is visible and re-issued by the next sync
        logger.exception("could not issue the credit note for refund %s", done.get("public_ref"))
        await finance_repo.audit("refund", done["id"], "credit_note_failed", agency_id=done["agency_id"])
    await _sync_booking(done)
    await _notify_customer(done, "succeeded")
    await _notify_agency(done, "succeeded")
    await _broadcast(done)
    return done


async def _fail(refund: dict, reason: str, *, detail: str | None = None, provider_status: str | None = None) -> dict:
    fields = {"failure_reason": reason}
    if provider_status:
        fields["provider_status"] = provider_status
    done = await finance_repo.transition_refund(refund["id"], ("processing", "approved"), "failed", **fields)
    if done is None:
        return await finance_repo.get_refund_any(refund["id"]) or refund
    await finance_repo.audit("refund", refund["id"], "failed", agency_id=refund["agency_id"], detail={"reason": reason, "provider_detail": (detail or "")[:300]})
    await _sync_booking(done)
    await _notify_customer(done, "failed")
    await _notify_agency(done, "failed")
    await _notify_admin(done, "failed")
    await _broadcast(done)
    return done


# --- accounting ---------------------------------------------------------------------------------------

async def _reverse_ledger(refund: dict) -> None:
    """Commission is reversed in proportion to the refunded share, as an explicit ledger entry linked to the earned one.
    No entry exists for a booking that never earned (a failed ticketing, a hotel). Idempotent per refund."""
    if not refund.get("flight_order_request_id"):
        return
    try:
        from app.db.pool import get_pool

        pool = get_pool()
        ref = f"refund:{refund['public_ref']}"
        if await pool.fetchval("SELECT 1 FROM booking_ledger_entries WHERE gateway_reference = $1 AND event_type = 'reversed'", ref):
            return
        earned = await repo.get_earned_ledger_entry_for_order(refund["flight_order_request_id"])
        if earned is None:
            return
        ratio = min(1.0, refund["approved_cents"] / refund["paid_cents"]) if refund["paid_cents"] else 0.0
        money = lambda v: round(float(v) * ratio, 2)
        await repo.create_booking_ledger_entry(
            lead_id=refund["lead_id"], agency_id=refund["agency_id"], flight_order_request_id=refund["flight_order_request_id"],
            channel=earned["channel"], event_type="reversed", reversed_entry_id=earned["id"],
            provider_base_amount=money(earned["provider_base_amount"]), agency_markup_amount=money(earned["agency_markup_amount"]),
            platform_fee_amount=money(earned["platform_fee_amount"]), customer_facing_amount=money(earned["customer_facing_amount"]),
            currency=earned["currency"], markup_bps=earned["markup_bps"], platform_fee_bps=earned["platform_fee_bps"],
            payment_gateway=(await finance_repo.provider_for_reference(refund["payment_reference"])) or "sandbox", gateway_reference=ref,
        )
    except Exception:  # noqa: BLE001 — the refund itself is done; surface the accounting gap to operators instead of failing it
        logger.exception("could not record the commission reversal for refund %s", refund.get("public_ref"))
        await finance_repo.audit("refund", refund["id"], "ledger_reversal_failed", agency_id=refund["agency_id"])


# --- notifications ------------------------------------------------------------------------------------

def _now() -> datetime:
    return datetime.now(timezone.utc)


_WA_TEXT = {
    "requested": "We've received your refund request {ref}. Nothing has been refunded yet; our team is reviewing it and will update you within {hours} hours.",
    "under_review": "Your refund request {ref} is now under review by our team. We'll update you within {hours} hours.",
    "needs_info": "About your refund request {ref}: we need a little more information. We'll be in touch.",
    "rejected": "Your refund request {ref} was not approved. We've emailed you the reason.",
    "processing": "Good news: your refund {ref} has been approved and is being sent to your original payment method. We'll confirm when it's done.",
    "succeeded": "Your refund {ref} has been issued to your original payment method. It can take 5 to 10 business days to show on your statement.",
    "failed": "There was a problem completing your refund {ref}. Our team has been told and will contact you. You don't need to do anything.",
}


async def _notify_customer(refund: dict, event: str) -> None:
    """Email and, if they are in a WhatsApp chat with the agency and the 24-hour window is open, a WhatsApp message. Each event
    is sent once per request however many times the step runs. A failed notification never changes the refund."""
    try:
        agency = await repo.get_agency(refund["agency_id"])
        if agency is None or not await repo.claim_notice(refund["agency_id"], f"refund_{event}", str(refund["id"])):
            return
        await notifications.notify_customer_refund(refund, event, agency)
        await _whatsapp_notice(refund, _WA_TEXT[event].format(ref=refund["public_ref"], hours=settings.refund_review_hours))
    except Exception:  # noqa: BLE001
        logger.exception("could not notify the customer about refund %s", refund.get("public_ref"))


async def _notify_agency(refund: dict, event: str) -> None:
    """The agency follows its customer's refund step by step (it cannot decide). Once per request and event."""
    try:
        agency = await repo.get_agency(refund["agency_id"])
        if agency is None or not await repo.claim_notice(refund["agency_id"], f"refund_agency_{event}", str(refund["id"])):
            return
        await notifications.notify_agency_refund_update(refund, event, agency)
    except Exception:  # noqa: BLE001
        logger.exception("could not tell the agency about refund %s (%s)", refund.get("public_ref"), event)


async def _notify_admin(refund: dict, event: str, *, note: str | None = None) -> None:
    """The Super Admin team: a new request to review, an agency reply, a failed refund. Email plus the Operations queue."""
    try:
        key = f"refund_admin_{event}"
        ref = f"{refund['id']}:{note}" if note else str(refund["id"])
        if not await repo.claim_notice(refund["agency_id"], key, ref[:200]):
            return
        await notifications.notify_admin_refund(refund, event, note=note)
    except Exception:  # noqa: BLE001
        logger.exception("could not tell Super Admin about refund %s (%s)", refund.get("public_ref"), event)


async def _whatsapp_notice(refund: dict, text: str) -> None:
    from app.platform import crypto
    from app.platform.whatsapp_gateway import WhatsAppSendError, send_text_message

    if not refund.get("lead_id"):
        return
    channel = await repo.get_whatsapp_channel_by_agency(refund["agency_id"])
    conversation = await repo.get_whatsapp_conversation_by_lead_admin(refund["lead_id"])
    if not channel or not conversation:
        return
    last = conversation.get("last_inbound_at")
    if last is None or _now() - last > timedelta(hours=23):
        return                                  # outside WhatsApp's 24-hour window a free-form message would be rejected
    try:
        await send_text_message(phone_number_id=channel["phone_number_id"], access_token=crypto.decrypt_secret(channel["access_token_encrypted"]),
                                to=conversation["wa_id"], text=text)
    except (WhatsAppSendError, ValueError):
        logger.warning("WhatsApp refund notice failed for %s", refund.get("public_ref"), exc_info=True)


async def _broadcast(refund: dict) -> None:
    from app.platform import ws_manager

    await ws_manager.manager.broadcast(refund["agency_id"], {
        "type": "refund_update", "refund_id": refund["id"], "status": refund["status"], "public_ref": refund["public_ref"],
        "name": refund.get("customer_name"), "amount_cents": refund.get("approved_cents") or refund["requested_cents"], "currency": refund["currency"],
    })


_ = settings
