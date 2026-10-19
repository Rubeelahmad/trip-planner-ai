"""Paddle webhook endpoint — the Paddle equivalent of stripe_webhook.py.
Unauthenticated by design (Paddle calls it directly); trust comes entirely
from verifying the Paddle-Signature header against PADDLE_WEBHOOK_SECRET.
Same retry contract as Stripe's: 200 for anything not acted on (unknown
event type, an invoice id it can't find) so Paddle doesn't keep retrying
something that will never succeed differently; non-2xx only for "please
resend this" (bad signature, missing payload, a DB error)."""
import logging

from fastapi import APIRouter, Header, HTTPException, Request

from app.config import settings
from app.platform import notifications, paddle_gateway, refunds, repo
from app.platform.booking_payments import apply_lead_booking_payment

logger = logging.getLogger("trip_planner.platform.paddle_webhook")

router = APIRouter(prefix="/api/paddle", tags=["paddle"])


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

    if event.get("event_type") == "transaction.completed":
        data = event.get("data") or {}
        custom = data.get("custom_data") or {}
        transaction_id = data.get("id")
        event_id = event.get("event_id")

        booking_lead_id_raw = custom.get("booking_lead_id")
        if booking_lead_id_raw and transaction_id:
            # custom_data round-trips exactly as sent, so this is the
            # one-off traveler "Book Now" transaction
            # (paddle_gateway.create_lead_booking_transaction), not an
            # agency billing invoice — mark_lead_booked_via_paddle is
            # idempotent per transaction id, so a retried delivery is a
            # safe no-op, same contract as the Stripe equivalent.
            amount_total = ((data.get("details") or {}).get("totals") or {}).get("total")
            currency = data.get("currency_code") or "USD"
            if amount_total is None:
                logger.error("Paddle transaction.completed booking payment missing totals.total (transaction %s)", transaction_id)
                return {"received": True}
            try:
                await apply_lead_booking_payment(
                    gateway="paddle", reference=transaction_id, amount_cents=int(amount_total), currency=currency,
                )
            except Exception:  # noqa: BLE001 — a DB hiccup should make Paddle retry
                logger.exception("failed to apply booking payment for Paddle transaction %s", transaction_id)
                raise HTTPException(status_code=500, detail="Temporary error — please retry.")
            return {"received": True}

        invoice_id_raw = custom.get("invoice_id")
        if invoice_id_raw and transaction_id and event_id:
            try:
                paid_invoice = await repo.mark_invoice_paid_via_paddle(
                    int(invoice_id_raw), event_id=event_id, transaction_id=transaction_id,
                    earnings_cents=paddle_gateway.extract_transaction_earnings_cents(data),
                )
            except Exception:
                raise HTTPException(status_code=500, detail="Temporary error — please retry.")
            if paid_invoice:
                try:
                    agency = await repo.get_agency(paid_invoice["agency_id"])
                    if agency:
                        await notifications.notify_invoice_paid(paid_invoice, agency)
                except Exception:  # noqa: BLE001 — the payment already committed; a notification failure must not retry the webhook
                    logger.exception("invoice-paid email failed for invoice_id=%s", invoice_id_raw)

    elif event.get("event_type") == "adjustment.updated":
        # Opportunistic — this only fires at all once a notification
        # destination is actually subscribed to it (not required: the
        # admin "Check status" action and the agency billing page's own
        # on-load reconciliation both already call sync_refund_request
        # directly, which does the same lookup on demand). When it does
        # fire, this confirms a refund faster than waiting on the next
        # manual check or page load.
        data = event.get("data") or {}
        adjustment_id = data.get("id")
        if adjustment_id:
            request_row = await repo.get_refund_request_by_gateway_id(adjustment_id)
            if request_row:
                try:
                    updated = await refunds.sync_refund_request(request_row["id"])
                except Exception:
                    raise HTTPException(status_code=500, detail="Temporary error — please retry.")
                if updated["status"] in ("refunded", "failed"):
                    try:
                        agency = await repo.get_agency(updated["agency_id"])
                        if agency:
                            await notifications.notify_refund_status(updated, agency, status=updated["status"])
                    except Exception:  # noqa: BLE001 — the status transition already committed
                        logger.exception("refund status notification failed for request_id=%s", updated["id"])

    return {"received": True}
