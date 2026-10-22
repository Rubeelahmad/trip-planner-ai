"""The payment reconciler: an idempotent, safe-to-rerun sweep that keeps our records in line with what the travel payment provider says.

It asks the provider (the authority) about payments we have not seen settle, puts paid-but-unfulfilled bookings on the
reconciliation queue, re-checks refunds that are still processing, and expires old payment links.

What it deliberately does NOT do: charge a customer, create an airline order, or issue a refund. Those are the three actions
that cannot be safely repeated by a machine guessing; each needs a person's explicit decision (or, for a refund, an approved
request), and a duplicate order or refund is a worse failure than a delay.
"""
import asyncio
import logging

from app.config import settings
from app.db.pool import get_pool
from app.platform import booking_records, booking_refunds, finance_repo, payment_links, travel_payments
from app.platform.travel_payments import service as tp_service

logger = logging.getLogger("trip_planner.platform.reconcile")


async def reconcile_once() -> dict:
    stats = {"payments_checked": 0, "cases_opened": 0, "refunds_synced": 0, "links_expired": 0, "bookings_synced": 0}

    if travel_payments.provider_name() is not None:
        for row in await finance_repo.leads_awaiting_payment_confirmation():
            stats["payments_checked"] += 1
            try:
                await tp_service.sync_payment(row["payment_reference"])    # applies only if the provider says collected
            except Exception:  # noqa: BLE001 — one bad transaction must not stop the sweep
                logger.exception("reconcile: could not check a payment")

    for row in await finance_repo.paid_but_unresolved():
        kind = "ticketing_failed" if row["order_status"] == "failed" else "payment_unconfirmed"
        case = await finance_repo.open_case(agency_id=row["agency_id"], lead_id=row["lead_id"], order_id=row["order_id"],
                                            transaction_id=row["payment_reference"], kind=kind, detail=row.get("error_message"))
        if case:
            stats["cases_opened"] += 1
            await finance_repo.audit("booking_case", case["id"], f"opened:{kind}", agency_id=row["agency_id"], detail={"by": "reconciler"})

    for refund in await finance_repo.list_processing_refunds():
        try:
            await booking_refunds.sync(refund["id"])
            stats["refunds_synced"] += 1
        except Exception:  # noqa: BLE001
            logger.exception("reconcile: could not sync refund %s", refund.get("public_ref"))

    try:
        stats["links_expired"] = await payment_links.expire_old_links()
    except Exception:  # noqa: BLE001
        logger.exception("reconcile: link expiry failed")

    try:
        stats["bookings_synced"] = await booking_records.backfill()
        stale = await get_pool().fetch(
            "SELECT payment_reference AS txn FROM bookings WHERE payment_status IN ('awaiting_payment', 'processing') AND created_at < now() - interval '1 day' LIMIT 200")
        for row in stale:           # unpaid for a day: the link has expired, so the record says so
            await booking_records.sync_booking(row["txn"])
    except Exception:  # noqa: BLE001
        logger.exception("reconcile: booking records sync failed")
    return stats


async def reconcile_loop() -> None:
    """Background task started in the app's lifespan; a failing pass is logged and never ends the loop."""
    while True:
        try:
            await asyncio.sleep(settings.payment_reconcile_interval_seconds)
            await reconcile_once()
        except asyncio.CancelledError:
            raise
        except Exception:  # noqa: BLE001
            logger.exception("payment reconciliation pass failed")
