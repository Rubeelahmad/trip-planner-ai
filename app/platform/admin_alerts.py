"""In-app alerts for the Super Admin: every request that needs the platform team (an agency asking for WhatsApp, a new signup awaiting
approval, a refund, a package to review, a demo or contact request, a booking that needs a person...) is recorded here, pushed to the
open dashboard at once over the platform WebSocket channel, and stays in the bell until the Super Admin dismisses it. Nothing here
decides who is told by e-mail: the existing notifiers in notifications.py do that, and they raise the alert from the same place, so
the e-mail and the bell can never disagree.

Raising an alert never fails the request that caused it, and the same event raised twice (a retried webhook, a re-clicked button) is
one alert (`ref_key` is unique)."""
import logging

import asyncpg

from app.db.pool import get_pool
from app.platform import ws_manager

logger = logging.getLogger("trip_planner.platform.admin_alerts")

# The WebSocket "room" of the platform team: a real agency id is never 0, so the same manager serves both.
PLATFORM_CHANNEL = 0

_COLUMNS = "id, kind, title, body, link, agency_id, created_at"


async def raise_alert(*, kind: str, title: str, body: str = "", link: str | None = None, agency_id: int | None = None, ref_key: str | None = None) -> dict | None:
    """Records the alert (once per `ref_key`) and pushes it to any open Super Admin dashboard. Returns the alert, or None if it already
    existed or could not be saved. Never raises."""
    try:
        row = await get_pool().fetchrow(
            f"INSERT INTO admin_notifications (kind, title, body, link, agency_id, ref_key) VALUES ($1, $2, $3, $4, $5, $6) "
            f"ON CONFLICT (ref_key) DO NOTHING RETURNING {_COLUMNS}",
            kind[:40], title[:200], (body or "")[:1000], link, agency_id, ref_key,
        )
        if row is None:
            return None
        item = _out(row)
        await ws_manager.manager.broadcast(PLATFORM_CHANNEL, {"type": "admin_notification", "notification": item, "count": await count_active()})
        return item
    except asyncpg.PostgresError:
        logger.exception("could not save the admin alert %s", kind)
    except Exception:  # noqa: BLE001 - an alert must never break the request that raised it
        logger.exception("could not raise the admin alert %s", kind)
    return None


def _out(row) -> dict:
    item = dict(row)
    item["created_at"] = item["created_at"].isoformat()
    return item


async def count_active() -> int:
    return int(await get_pool().fetchval("SELECT count(*) FROM admin_notifications WHERE dismissed_at IS NULL"))


async def list_active(limit: int = 100) -> tuple[list[dict], int]:
    """The alerts still in the bell, newest first, and how many there are in all."""
    rows = await get_pool().fetch(
        f"SELECT {_COLUMNS} FROM admin_notifications WHERE dismissed_at IS NULL ORDER BY created_at DESC, id DESC LIMIT $1", limit)
    return [_out(r) for r in rows], await count_active()


async def dismiss(alert_id: int, admin_id: int) -> bool:
    done = await get_pool().fetchval(
        "UPDATE admin_notifications SET dismissed_at = now(), dismissed_by = $2 WHERE id = $1 AND dismissed_at IS NULL RETURNING 1", alert_id, admin_id)
    await _push_count()
    return bool(done)


async def dismiss_all(admin_id: int) -> int:
    n = await get_pool().fetchval(
        "WITH d AS (UPDATE admin_notifications SET dismissed_at = now(), dismissed_by = $1 WHERE dismissed_at IS NULL RETURNING 1) SELECT count(*) FROM d", admin_id)
    await _push_count()
    return int(n)


async def _push_count() -> None:
    """Tells every open dashboard the new number, so two tabs (or two admins) stay in step."""
    try:
        await ws_manager.manager.broadcast(PLATFORM_CHANNEL, {"type": "admin_notification_count", "count": await count_active()})
    except Exception:  # noqa: BLE001
        logger.info("could not push the new alert count", exc_info=True)


# --- the events (one function each, so titles, links and idempotency keys are written once) -----------------------------------

async def whatsapp_setup_requested(request: dict) -> None:
    note = f" Note: {request['note']}" if request.get("note") else ""
    await raise_alert(kind="whatsapp_request", title="WhatsApp setup requested", body=f"{request['agency_name']} asked to have its WhatsApp number connected.{note}",
                      link=f"/admin/agencies/{request['agency_id']}#whatsapp", agency_id=request.get("agency_id"), ref_key=f"whatsapp_request:{request.get('id')}")


async def agency_signed_up(agency: dict) -> None:
    await raise_alert(kind="agency_signup", title="New agency awaiting approval", body=f"{agency['name']} signed up ({agency.get('contact_email') or 'no e-mail'}).",
                      link=f"/admin/agencies/{agency['id']}", agency_id=agency.get("id"), ref_key=f"agency_signup:{agency.get('id')}")


async def package_submitted(package: dict, agency: dict) -> None:
    stamp = package.get("updated_at") or package.get("created_at")
    await raise_alert(kind="package_review", title="Package awaiting review", body=f"{agency['name']} submitted {package.get('title')} ({package.get('destination')}).",
                      link="/admin/packages", agency_id=agency.get("id"), ref_key=f"package:{package.get('id')}:{stamp}")


async def plan_refund_requested(request: dict, agency: dict) -> None:
    await raise_alert(kind="plan_refund", title="Refund request from an agency", body=f"{agency['name']} asked for a refund of {request.get('invoice_currency')} {request['net_refund_cents'] / 100:,.2f}.",
                      link="/admin/refunds", agency_id=agency.get("id"), ref_key=f"plan_refund:{request.get('id')}")


async def customer_refund(refund: dict, event: str, agency: dict | None) -> None:
    titles = {"requested": "Customer refund request to review", "agency_responded": "An agency replied on a refund request", "failed": "A refund failed and needs attention"}
    await raise_alert(kind=f"customer_refund_{event}", title=titles.get(event, "Refund update"), body=f"{refund.get('public_ref')}" + (f" · {agency['name']}" if agency else ""),
                      link="/admin/booking-refunds", agency_id=refund.get("agency_id"),
                      ref_key=f"refund:{refund.get('id')}:{event}" + (f":{refund.get('updated_at')}" if event == "agency_responded" else ""))


async def booking_needs_attention(booking: dict, event: str) -> None:
    if event not in ("supplier_failed", "supplier_manual_review"):
        return                                  # paid / confirmed are good news: the e-mail is enough
    title = "Paid booking needs confirmation by a person" if event == "supplier_manual_review" else "Booking paid but the supplier step failed"
    customer = (booking.get("customer") or {}).get("name") or "A customer"
    await raise_alert(kind=f"booking_{event}", title=title, body=f"{booking.get('public_ref')} · {customer} · {booking.get('currency')} {int(booking.get('total_minor') or 0) / 100:,.2f}",
                      link="/admin/bookings", agency_id=booking.get("agency_id"), ref_key=f"booking:{booking.get('public_ref')}:{event}")


async def fulfillment_failed(order_request: dict, agency: dict | None, error: str) -> None:
    await raise_alert(kind="fulfillment_failed", title="Booking failed after the customer paid", body=f"{agency['name'] if agency else 'An agency'}: {error}"[:300],
                      link="/admin/operations", agency_id=(agency or {}).get("id") or order_request.get("agency_id"), ref_key=f"fulfillment:{order_request.get('id')}")


async def payment_dispute(context: dict, adjustment: dict) -> None:
    await raise_alert(kind="payment_dispute", title="Payment dispute needs a response", body=f"{context.get('agency_name')} · transaction {context.get('payment_reference')}",
                      link="/admin/operations", ref_key=f"dispute:{context.get('payment_reference')}:{adjustment.get('action')}")


async def demo_requested(request: dict) -> None:
    await raise_alert(kind="demo_request", title="New demo request", body=f"{request.get('name')} ({request.get('agency_name') or request.get('email')})",
                      link="/admin/demo-requests", ref_key=f"demo:{request.get('id')}")


async def contact_message(message: dict) -> None:
    await raise_alert(kind="contact_message", title="New contact message", body=f"{message.get('name')}: {(message.get('message') or '')[:140]}",
                      link="/admin/contact-messages", ref_key=f"contact:{message.get('id')}")


async def backfill_pending() -> int:
    """Catch-up for requests that were already waiting before the bell existed (or while it could not be raised): every pending WhatsApp
    request, agency signup and package review gets its alert. Safe to run on every start: an alert that exists (even a dismissed one) is
    never created again, because the ref_key is the same one the live path uses. Returns how many were added."""
    pool = get_pool()
    before = await count_active()
    try:
        for r in await pool.fetch(
            "SELECT r.id, r.agency_id, a.name AS agency_name, r.note FROM whatsapp_setup_requests r JOIN agencies a ON a.id = r.agency_id WHERE r.status = 'pending'"):
            await whatsapp_setup_requested(dict(r))
        for r in await pool.fetch("SELECT id, name, contact_email FROM agencies WHERE status = 'pending' AND NOT is_platform_owned"):
            await agency_signed_up(dict(r))
        for r in await pool.fetch(
            "SELECT p.id, p.title, p.destination, p.updated_at, p.created_at, a.id AS agency_id, a.name AS agency_name "
            "FROM packages p JOIN agencies a ON a.id = p.agency_id WHERE p.status = 'pending'"):
            await package_submitted({"id": r["id"], "title": r["title"], "destination": r["destination"], "updated_at": r["updated_at"], "created_at": r["created_at"]},
                                    {"id": r["agency_id"], "name": r["agency_name"]})
    except Exception:  # noqa: BLE001 - the catch-up must never stop the server from starting
        logger.exception("could not back-fill the admin alerts")
    return max(0, await count_active() - before)
