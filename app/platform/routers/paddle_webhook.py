"""Paddle webhook endpoint for agency SaaS billing (plans and credit packs) only; never travel payments.
Unauthenticated by design (Paddle calls it directly); trust comes entirely
from verifying the Paddle-Signature header against PADDLE_WEBHOOK_SECRET.
Same retry contract as Stripe's: 200 for anything not acted on (unknown
event type, an invoice id it can't find) so Paddle doesn't keep retrying
something that will never succeed differently; non-2xx only for "please
resend this" (bad signature, missing payload, a DB error).

Every delivery is recorded by event id (provider_events) so a retry or a duplicate is applied once, a delivery that failed
is retried, and operators can see deliveries that keep failing. A payment failure never overwrites a payment that already
cleared: state only moves forward through the guarded transitions in the repos."""
import logging

from fastapi import APIRouter, Header, HTTPException, Request

from app.config import settings
from app.platform import finance_repo, notifications, paddle_gateway, refunds, repo

logger = logging.getLogger("trip_planner.platform.paddle_webhook")

router = APIRouter(prefix="/api/paddle", tags=["paddle"])

# "paid" (money collected) is as good as "completed" (fulfilled) for applying a payment; both are handled, idempotently.
_PAYMENT_EVENTS = ("transaction.completed", "transaction.paid")


@router.post("/webhook")
async def webhook(request: Request, paddle_signature: str | None = Header(default=None, alias="Paddle-Signature")):
    if not settings.paddle_webhooks_enabled:
        raise HTTPException(status_code=404, detail="Not found")
    if not paddle_signature:
        raise HTTPException(status_code=400, detail="Missing Paddle-Signature header.")

    payload = await request.body()
    if not paddle_gateway.verify_webhook_signature(payload, paddle_signature):
        raise HTTPException(status_code=400, detail="Invalid signature.")

    try:
        event = await request.json()
    except ValueError:
        raise HTTPException(status_code=400, detail="Invalid payload.")

    event_id = event.get("event_id")
    data = event.get("data") or {}
    if event_id:
        reference = data.get("transaction_id") or data.get("id")
        if not await finance_repo.begin_provider_event(event_id, str(event.get("event_type") or "?"), reference):
            return {"received": True}               # already processed: a redelivery or a duplicate
    try:
        await _handle(event)
    except HTTPException as e:
        if event_id:
            await finance_repo.finish_provider_event(event_id, error=f"HTTP {e.status_code}: {e.detail}")
        raise
    except Exception as e:  # noqa: BLE001 — recorded for operators, and Paddle is asked to retry
        logger.exception("Paddle webhook %s failed", event_id)
        if event_id:
            await finance_repo.finish_provider_event(event_id, error=f"{type(e).__name__}: {e}")
        raise HTTPException(status_code=500, detail="Temporary error — please retry.")
    if event_id:
        await finance_repo.finish_provider_event(event_id)
    return {"received": True}


async def _handle(event: dict) -> None:
    event_type = event.get("event_type")
    data = event.get("data") or {}

    if event_type in _PAYMENT_EVENTS:
        custom = data.get("custom_data") or {}
        transaction_id = data.get("id")
        event_id = event.get("event_id")

        if custom.get("booking_lead_id"):
            # Travel payments never go through Paddle (see docs/TRAVEL_PAYMENT_ARCHITECTURE.md). A transaction like this can only be
            # a leftover from before that rule: it is recorded for an operator and deliberately NOT applied to a booking.
            logger.error("Paddle %s for a travel booking (transaction %s) ignored: travel payments must not use Paddle", event_type, transaction_id)
            await finance_repo.audit("payment", transaction_id or "?", "ignored_legacy_paddle_travel_event", actor_type="provider")
            return

        invoice_id_raw = custom.get("invoice_id")
        if invoice_id_raw and transaction_id and event_id:
            paid_invoice = await repo.mark_invoice_paid_via_paddle(
                int(invoice_id_raw), event_id=event_id, transaction_id=transaction_id,
                earnings_cents=paddle_gateway.extract_transaction_earnings_cents(data),
            )
            if paid_invoice:
                try:
                    agency = await repo.get_agency(paid_invoice["agency_id"])
                    if agency:
                        await notifications.notify_invoice_paid(paid_invoice, agency)
                except Exception:  # noqa: BLE001 — the payment already committed; a notification failure must not retry the webhook
                    logger.exception("invoice-paid email failed for invoice_id=%s", invoice_id_raw)

    elif event_type == "transaction.payment_failed":
        # An attempt failed. Recorded for diagnosis only: it never changes a payment that already cleared, and the customer
        # may simply try again (the link stays valid until Paddle says the transaction itself is dead).
        await finance_repo.audit("payment", data.get("id") or "?", "attempt_failed", actor_type="provider",
                                 detail={"code": ((data.get("payments") or [{}])[-1].get("error_code"))})

    elif event_type == "adjustment.updated":
        # Opportunistic — this only fires at all once a notification destination is actually subscribed to it (not
        # required: the reconciler and the admin "Check status" action both read the adjustment directly). When it does
        # fire, this confirms a refund faster.
        adjustment_id = data.get("id")
        if not adjustment_id:
            return
        request_row = await repo.get_refund_request_by_gateway_id(adjustment_id)
        if request_row:
            updated = await refunds.sync_refund_request(request_row["id"])
            if updated["status"] in ("refunded", "failed"):
                try:
                    agency = await repo.get_agency(updated["agency_id"])
                    if agency:
                        await notifications.notify_refund_status(updated, agency, status=updated["status"])
                except Exception:  # noqa: BLE001 — the status transition already committed
                    logger.exception("refund status notification failed for request_id=%s", updated["id"])
