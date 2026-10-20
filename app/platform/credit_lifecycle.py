"""What happens as an agency's credits run out, and the emails that go with it.

    credits > 0           planner live
    credits reach 0       a 30-day clock starts (agencies.credits_zero_since); the planner stays FULLY online
    day 0                 email: credits used up, online until <date>
    14 / 7 / 1 days left  reminders
    grace over            planner unpublished (see deps.service_state); email
    any top-up            clock cleared, planner back at once

Also here: a low-credit warning, a throttled "a customer tried to use your offline planner" email, and renewal
invoices for subscription plans. Every email is claimed in agency_notice_log first, so an hourly sweep (or two
workers sweeping at once) never sends the same one twice, and an email that failed to send is released and retried."""
import asyncio
import logging
import time
from datetime import datetime, timedelta, timezone

from app.config import settings
from app.platform import notifications, repo
from app.platform.deps import grace_ends_at, service_state

logger = logging.getLogger("trip_planner.platform.credit_lifecycle")

REMINDER_DAYS = (14, 7, 1)
_MISSED_BUCKET_SECONDS = 6 * 3600     # at most one "a customer tried" email per agency per six hours
_RENEWAL_LEAD_DAYS = 7


async def _send_once(agency_id: int, kind: str, ref: str, send) -> bool:
    if await repo.notice_already_sent(agency_id, kind, ref):
        return False
    if not settings.smtp_enabled:
        return False
    if not await repo.claim_notice(agency_id, kind, ref):
        return False
    if await send():
        return True
    await repo.release_notice(agency_id, kind, ref)   # retry on the next sweep
    return False


async def _stamp_missing_clocks() -> int:
    """Agencies already at 0 before the grace period existed get their 30 days from now, never from a
    time before this feature: nobody is unpublished by surprise."""
    status = await repo.get_pool().execute(
        "UPDATE agencies SET credits_zero_since = now() WHERE status = 'active' AND NOT is_platform_owned "
        "AND credits_balance = 0 AND credits_zero_since IS NULL"
    )
    return int(status.rsplit(" ", 1)[-1])


async def _zero_credit_notices(now: datetime) -> dict:
    sent = {"credits_zero": 0, "reminders": 0, "unpublished": 0}
    rows = await repo.get_pool().fetch(
        "SELECT id FROM agencies WHERE status = 'active' AND NOT is_platform_owned AND credits_balance = 0 "
        "AND credits_zero_since IS NOT NULL"
    )
    for row in rows:
        agency = await repo.get_agency(row["id"])
        if agency is None:
            continue
        since = agency["credits_zero_since"]
        since = since if isinstance(since, datetime) else datetime.fromisoformat(str(since))
        ref = since.isoformat()
        ends = grace_ends_at(agency)
        if await _send_once(agency["id"], "credits_zero", ref, lambda a=agency, e=ends: notifications.notify_credits_zero(a, e)):
            sent["credits_zero"] += 1
        if service_state(agency) == "unpublished":
            if await _send_once(agency["id"], "unpublished", ref, lambda a=agency: notifications.notify_unpublished(a)):
                sent["unpublished"] += 1
            continue
        days_left = max(0, -(-int((ends - now).total_seconds()) // 86400))      # whole days, rounded up
        due = [d for d in REMINDER_DAYS if days_left <= d]
        if due:
            step = min(due)                         # only the nearest threshold: no pile-up if the sweep was down
            if await _send_once(agency["id"], f"grace_{step}", ref, lambda a=agency, d=days_left, e=ends: notifications.notify_grace_reminder(a, d, e)):
                sent["reminders"] += 1
    return sent


async def _low_credit_notices() -> int:
    sent = 0
    rows = await repo.get_pool().fetch(
        "SELECT id, credits_balance FROM agencies WHERE status = 'active' AND NOT is_platform_owned "
        "AND credits_balance > 0 AND credits_balance <= $1",
        settings.low_credit_threshold,
    )
    for row in rows:
        # once per top-up cycle: the reference is the latest credit that was ADDED
        ref = str(await repo.get_pool().fetchval(
            "SELECT COALESCE(max(id), 0) FROM credit_transactions WHERE agency_id = $1 AND delta > 0", row["id"],
        ))
        agency = await repo.get_agency(row["id"])
        if agency and await _send_once(row["id"], "credits_low", ref, lambda a=agency, b=row["credits_balance"]: notifications.notify_credits_low(a, b)):
            sent += 1
    return sent


async def _renewal_invoices(now: datetime) -> int:
    """A subscription plan whose period ends within a week gets a pending renewal invoice and an email, so
    credits can arrive on time. Paying it (the existing flow) grants the credits and extends the period."""
    created = 0
    rows = await repo.get_pool().fetch(
        "SELECT id, plan_id, current_period_end FROM agencies WHERE status = 'active' AND NOT is_platform_owned "
        "AND plan_id IS NOT NULL AND current_period_end IS NOT NULL AND current_period_end <= $1 AND current_period_end > $2",
        now + timedelta(days=_RENEWAL_LEAD_DAYS), now - timedelta(days=3),
    )
    for row in rows:
        plan = await repo.get_plan(row["plan_id"])
        if plan is None or plan["billing_type"] not in ("monthly", "annual") or not plan["is_active"]:
            continue
        ref = row["current_period_end"].isoformat()
        if await repo.notice_already_sent(row["id"], "renewal_due", ref):
            continue
        agency = await repo.get_agency(row["id"])
        invoice = next((i for i in await repo.list_invoices(agency_id=row["id"], status="pending") if i["plan_id"] == plan["id"]), None)
        if invoice is None:
            period = "1 month" if plan["billing_type"] == "monthly" else "12 months"
            invoice = await repo.create_invoice(
                agency_id=row["id"], plan_id=plan["id"], description=f"{plan['name']} renewal — {period} ({plan['included_credits']:,} credits)",
                amount_cents=plan["price_cents"], currency=plan["currency"], credits=plan["included_credits"], source="admin",
            )
        if await _send_once(row["id"], "renewal_due", ref, lambda a=agency, i=invoice, e=row["current_period_end"]: notifications.notify_renewal_due(a, i, e)):
            created += 1
    return created


async def notify_missed_activity_if_due(agency_id: int) -> bool:
    """Tells an unpublished agency what customers tried while it was offline, at most once per six hours.
    Called when a customer is turned away, and by the hourly sweep for anything still unreported."""
    ref = f"b{int(time.time() // _MISSED_BUCKET_SECONDS)}"
    pool = repo.get_pool()
    if not settings.smtp_enabled or await repo.notice_already_sent(agency_id, "missed_activity", ref):
        return False
    rows = await pool.fetch(
        "SELECT kind, count(*) AS n FROM agency_missed_activity WHERE agency_id = $1 AND notified_at IS NULL GROUP BY kind", agency_id,
    )
    if not rows:
        return False
    agency = await repo.get_agency(agency_id)
    if agency is None or not await repo.claim_notice(agency_id, "missed_activity", ref):
        return False
    counts = {r["kind"]: r["n"] for r in rows}
    if await notifications.notify_missed_activity(agency, counts):
        await pool.execute(
            "UPDATE agency_missed_activity SET notified_at = now() WHERE agency_id = $1 AND notified_at IS NULL AND kind = ANY($2::text[])",
            agency_id, list(counts),
        )
        return True
    await repo.release_notice(agency_id, "missed_activity", ref)
    return False


async def run_credit_lifecycle_sweep() -> dict:
    now = datetime.now(timezone.utc)
    result: dict = {"clocks_stamped": await _stamp_missing_clocks()}
    result.update(await _zero_credit_notices(now))
    result["low"] = await _low_credit_notices()
    result["renewals"] = await _renewal_invoices(now)
    pending = await repo.get_pool().fetch("SELECT DISTINCT agency_id FROM agency_missed_activity WHERE notified_at IS NULL")
    result["missed_emails"] = sum([1 for r in pending if await notify_missed_activity_if_due(r["agency_id"])])
    return result


async def credit_lifecycle_loop(interval_seconds: int = 3600) -> None:
    """Hourly. Failures are logged and never stop the loop."""
    while True:
        try:
            summary = await run_credit_lifecycle_sweep()
            if any(summary.values()):
                logger.info("credit lifecycle sweep: %s", summary)
        except asyncio.CancelledError:
            raise
        except Exception:  # noqa: BLE001
            logger.exception("credit lifecycle sweep failed")
        await asyncio.sleep(interval_seconds)
