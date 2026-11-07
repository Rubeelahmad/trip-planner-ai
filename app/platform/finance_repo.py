"""Persistence for the booking-payment safety layer: payment links, the reconciliation queue (booking cases), customer
refund requests, the audit trail and provider-event deduplication.

Every state change that matters is a single conditional UPDATE (`WHERE status IN (...)`), so two concurrent callers
cannot both win a transition; the loser gets None and must stop. Nothing here talks to a payment provider."""
import hashlib
import json
import secrets
from datetime import timedelta
from typing import Any

from app.config import settings
from app.db.pool import get_pool


def hash_token(token: str) -> str:
    return hashlib.sha256(token.encode("utf-8")).hexdigest()


def _row(r) -> dict | None:
    return dict(r) if r is not None else None


# --- audit ---------------------------------------------------------------------------------------------

async def audit(entity_type: str, entity_id: Any, event: str, *, agency_id: int | None = None, actor_type: str = "system",
                actor_id: int | None = None, detail: dict | None = None, conn=None) -> None:
    """Append-only. Never raises into the caller's flow."""
    try:
        await (conn or get_pool()).execute(
            "INSERT INTO financial_audit_events (agency_id, entity_type, entity_id, event, actor_type, actor_id, detail) "
            "VALUES ($1, $2, $3, $4, $5, $6, $7::jsonb)",
            agency_id, entity_type, str(entity_id), event, actor_type, actor_id, detail or {},
        )
    except Exception:  # noqa: BLE001
        import logging

        logging.getLogger("trip_planner.platform.finance").warning("audit write failed", exc_info=True)


async def list_audit(entity_type: str, entity_id: Any, limit: int = 100) -> list[dict]:
    rows = await get_pool().fetch(
        "SELECT id, event, actor_type, actor_id, detail, created_at FROM financial_audit_events "
        "WHERE entity_type = $1 AND entity_id = $2 ORDER BY created_at, id LIMIT $3", entity_type, str(entity_id), limit,
    )
    return [dict(r) for r in rows]


# --- provider events -----------------------------------------------------------------------------------

async def begin_provider_event(event_id: str, event_type: str, reference: str | None, provider: str = "paddle") -> bool:
    """True if this delivery should be processed: it is new, or an earlier delivery of it never finished. False when it
    was already processed (a provider retry or a duplicate)."""
    row = await get_pool().fetchrow(
        """
        INSERT INTO provider_events (event_id, provider, event_type, reference) VALUES ($1, $2, $3, $4)
        ON CONFLICT (event_id) DO UPDATE SET received_at = now(), error = NULL
            WHERE provider_events.processed_at IS NULL
        RETURNING event_id
        """,
        event_id, provider, event_type, reference,
    )
    return row is not None


async def finish_provider_event(event_id: str, *, error: str | None = None) -> None:
    await get_pool().execute(
        "UPDATE provider_events SET processed_at = CASE WHEN $2::text IS NULL THEN now() ELSE NULL END, error = $2 WHERE event_id = $1",
        event_id, error[:500] if error else None,
    )


async def list_provider_event_problems(limit: int = 50) -> list[dict]:
    rows = await get_pool().fetch(
        "SELECT event_id, event_type, reference, received_at, error FROM provider_events "
        "WHERE error IS NOT NULL OR (processed_at IS NULL AND received_at < now() - interval '5 minutes') "
        "ORDER BY received_at DESC LIMIT $1", limit,
    )
    return [dict(r) for r in rows]


# --- the payment, as the lead/order records know it ----------------------------------------------------

async def payment_context(transaction_id: str) -> dict | None:
    """What the platform knows about the payment behind a payment reference: its lead, its agency, and the flight order
    (if any). The transaction id alone is not authorisation to see this; callers add their own checks."""
    row = await get_pool().fetchrow(
        """
        SELECT l.id AS lead_id, l.name, l.email, l.phone, l.source, l.status AS lead_status, l.agency_id,
               l.booking_value_cents, l.booking_currency, l.payment_reference,
               a.name AS agency_name, a.public_key AS agency_key, a.is_platform_owned,
               f.id AS order_id, f.status AS order_status, f.duffel_order_id, f.booking_reference, f.error_message,
               f.customer_facing_amount, f.total_amount, f.currency AS order_currency, f.created_at AS order_created_at
        FROM leads l
        JOIN agencies a ON a.id = l.agency_id
        LEFT JOIN flight_order_requests f ON f.lead_id = l.id AND f.payment_reference = $1
        WHERE l.payment_reference = $1
        """,
        transaction_id,
    )
    return _row(row)


async def provider_for_reference(reference: str) -> str | None:
    """Which travel payment provider collected (or was asked to collect) this payment."""
    return await get_pool().fetchval(
        "SELECT COALESCE((SELECT payment_provider FROM bookings WHERE payment_reference = $1), "
        "(SELECT replace(payment_collected_by, 'platform_', '') FROM leads WHERE payment_reference = $1))", reference)


# --- payment links -------------------------------------------------------------------------------------

async def create_payment_link(*, agency_id: int, lead_id: int | None, transaction_id: str, amount_cents: int | None,
                              currency: str | None, ttl_minutes: int, provider: str | None = None, checkout_url: str | None = None,
                              success_url: str | None = None, cancel_url: str | None = None) -> str:
    """Mints a link token (returned once, stored only as a hash) and supersedes any older active link for the same lead,
    in one transaction, so exactly one live link exists per payable obligation."""
    token = secrets.token_urlsafe(32)
    async with get_pool().acquire() as conn:
        async with conn.transaction():
            if lead_id is not None:
                # Serialise creators for this lead: without it two racing transactions each supersede only what they can see
                # and both insert, leaving two live links. (The unique index below is the backstop.)
                await conn.execute("SELECT pg_advisory_xact_lock(hashtext($1))", f"paylink:{lead_id}")
                await conn.execute(
                    "UPDATE payment_links SET status = 'superseded' WHERE lead_id = $1 AND status = 'active'", lead_id)
            await conn.execute(
                "INSERT INTO payment_links (token_hash, agency_id, lead_id, payment_reference, amount_cents, currency, expires_at, provider, checkout_url, success_url, cancel_url) "
                "VALUES ($1, $2, $3, $4, $5, $6, now() + $7::interval, $8, $9, $10, $11)",
                hash_token(token), agency_id, lead_id, transaction_id, amount_cents, currency, timedelta(minutes=ttl_minutes),
                provider, checkout_url, success_url, cancel_url,
            )
    return token


async def get_payment_link(token: str) -> dict | None:
    return _row(await get_pool().fetchrow("SELECT * FROM payment_links WHERE token_hash = $1", hash_token(token)))


async def latest_link_for_transaction(transaction_id: str) -> dict | None:
    return _row(await get_pool().fetchrow(
        "SELECT * FROM payment_links WHERE payment_reference = $1 ORDER BY id DESC LIMIT 1", transaction_id))


async def set_link_status(link_id: int, status: str) -> None:
    await get_pool().execute(
        "UPDATE payment_links SET status = $2, paid_at = CASE WHEN $2 = 'paid' THEN now() ELSE paid_at END "
        "WHERE id = $1 AND status IN ('active', 'expired')", link_id, status)


async def mark_transaction_links(transaction_id: str, status: str) -> None:
    await get_pool().execute(
        "UPDATE payment_links SET status = $2, paid_at = CASE WHEN $2 = 'paid' THEN now() ELSE paid_at END "
        "WHERE payment_reference = $1 AND status IN ('active', 'expired')", transaction_id, status)


async def touch_link_opened(link_id: int) -> None:
    await get_pool().execute("UPDATE payment_links SET opened_count = opened_count + 1, last_opened_at = now() WHERE id = $1", link_id)


# --- booking cases (reconciliation queue) --------------------------------------------------------------

async def open_case(*, agency_id: int, lead_id: int | None, order_id: int | None, transaction_id: str, kind: str,
                    detail: str | None = None) -> dict | None:
    """Idempotent: one case per kind and transaction. Returns the new case, or None if it already existed."""
    row = await get_pool().fetchrow(
        """
        INSERT INTO booking_cases (agency_id, lead_id, flight_order_request_id, payment_reference, kind, detail)
        VALUES ($1, $2, $3, $4, $5, $6)
        ON CONFLICT (kind, payment_reference) DO NOTHING RETURNING *
        """,
        agency_id, lead_id, order_id, transaction_id, kind, (detail or "")[:1000] or None,
    )
    return _row(row)


_CASE_SELECT = """
    SELECT c.*, l.name AS customer_name, l.email AS customer_email, l.phone AS customer_phone,
           f.status AS order_status, f.error_message, f.booking_reference,
           l.booking_value_cents, l.booking_currency, a.name AS agency_name
    FROM booking_cases c
    LEFT JOIN leads l ON l.id = c.lead_id
    LEFT JOIN flight_order_requests f ON f.id = c.flight_order_request_id
    JOIN agencies a ON a.id = c.agency_id
"""


async def list_cases(agency_id: int | None, *, status: str | None = None, limit: int = 100) -> list[dict]:
    conditions, values = [], []
    if agency_id is not None:
        values.append(agency_id)
        conditions.append(f"c.agency_id = ${len(values)}")
    if status == "active":
        conditions.append("c.status <> 'resolved'")
    elif status:
        values.append(status)
        conditions.append(f"c.status = ${len(values)}")
    values.append(limit)
    where = f"WHERE {' AND '.join(conditions)}" if conditions else ""
    rows = await get_pool().fetch(f"{_CASE_SELECT} {where} ORDER BY (c.status = 'resolved'), c.opened_at DESC LIMIT ${len(values)}", *values)
    return [dict(r) for r in rows]


async def get_case(agency_id: int, case_id: int) -> dict | None:
    return _row(await get_pool().fetchrow(f"{_CASE_SELECT} WHERE c.id = $1 AND c.agency_id = $2", case_id, agency_id))


async def update_case(agency_id: int, case_id: int, *, status: str, resolution: str | None, note: str | None, user_id: int | None) -> dict | None:
    """Conditional on the case still being unresolved: a resolved case is never reopened or overwritten here."""
    row = await get_pool().fetchrow(
        """
        UPDATE booking_cases SET status = $3::text, resolution = $4::text, note = COALESCE($5::text, note), updated_at = now(),
               resolved_at = CASE WHEN $3::text = 'resolved' THEN now() ELSE NULL END,
               resolved_by = CASE WHEN $3::text = 'resolved' THEN $6::bigint ELSE NULL END
        WHERE id = $1 AND agency_id = $2 AND status <> 'resolved' RETURNING id
        """,
        case_id, agency_id, status, resolution, note, user_id,
    )
    return await get_case(agency_id, case_id) if row else None


async def resolve_cases_for_transaction(transaction_id: str, *, resolution: str, kinds: tuple[str, ...] | None = None) -> None:
    await get_pool().execute(
        "UPDATE booking_cases SET status = 'resolved', resolution = $2, resolved_at = now(), updated_at = now() "
        "WHERE payment_reference = $1 AND status <> 'resolved' AND ($3::text[] IS NULL OR kind = ANY($3))",
        transaction_id, resolution, list(kinds) if kinds else None,
    )


# --- customer refund requests --------------------------------------------------------------------------

_REFUND_SELECT = """
    SELECT r.*, l.name AS customer_name, l.email AS customer_email, l.phone AS customer_phone, a.name AS agency_name,
           f.booking_reference, f.duffel_order_id, f.status AS order_status
    FROM booking_refund_requests r
    LEFT JOIN leads l ON l.id = r.lead_id
    LEFT JOIN flight_order_requests f ON f.id = r.flight_order_request_id
    JOIN agencies a ON a.id = r.agency_id
"""


async def refunded_or_pending_cents(transaction_id: str, exclude_id: int | None = None) -> int:
    """Money already refunded, or committed to a refund that is in flight, for this payment (optionally leaving one request out)."""
    return int(await get_pool().fetchval(
        "SELECT COALESCE(sum(approved_cents), 0) FROM booking_refund_requests "
        "WHERE payment_reference = $1 AND status IN ('approved', 'processing', 'succeeded') AND id IS DISTINCT FROM $2", transaction_id, exclude_id))


async def create_refund_request(*, agency_id: int, lead_id: int, order_id: int | None, transaction_id: str, currency: str,
                                paid_cents: int, requested_cents: int, reason: str, requester_email: str | None,
                                supplier_cancellation: str) -> dict | None:
    """None when this payment already has a refund in flight (the unique index decides, not this code)."""
    import asyncpg

    ref = "RFD-" + secrets.token_hex(3).upper()
    try:
        row = await get_pool().fetchrow(
            """
            INSERT INTO booking_refund_requests (public_ref, agency_id, lead_id, flight_order_request_id, payment_reference, currency,
                                                 paid_cents, requested_cents, reason, requester_email, supplier_cancellation, review_due_at,
                                                 booking_id)
            VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, now() + $12::interval,
                    (SELECT id FROM bookings WHERE payment_reference = $5)) RETURNING id
            """,
            ref, agency_id, lead_id, order_id, transaction_id, currency, paid_cents, requested_cents, reason, requester_email, supplier_cancellation,
            timedelta(hours=settings.refund_review_hours),
        )
    except asyncpg.UniqueViolationError:
        return None
    return await get_refund_any(row["id"])


async def open_refund_exists(transaction_id: str) -> bool:
    """True while a refund for this payment is in flight (a second one cannot be opened; the unique index also enforces it)."""
    return bool(await get_pool().fetchval(
        "SELECT 1 FROM booking_refund_requests WHERE payment_reference = $1 AND status IN ('requested', 'under_review', 'needs_info', 'approved', 'processing') LIMIT 1",
        transaction_id))


async def list_refunds_for_transaction(transaction_id: str) -> list[dict]:
    rows = await get_pool().fetch(
        "SELECT status, requested_cents, approved_cents, requested_at AS created_at FROM booking_refund_requests WHERE payment_reference = $1 ORDER BY id DESC", transaction_id)
    return [dict(r) for r in rows]


async def get_refund_any(refund_id: int) -> dict | None:
    return _row(await get_pool().fetchrow(f"{_REFUND_SELECT} WHERE r.id = $1", refund_id))


async def get_refund(agency_id: int, refund_id: int) -> dict | None:
    return _row(await get_pool().fetchrow(f"{_REFUND_SELECT} WHERE r.id = $1 AND r.agency_id = $2", refund_id, agency_id))


async def get_refund_by_provider_id(provider_refund_id: str) -> dict | None:
    return _row(await get_pool().fetchrow(f"{_REFUND_SELECT} WHERE r.provider_refund_id = $1", provider_refund_id))


async def list_refunds(agency_id: int | None, *, status: str | None = None, limit: int = 100) -> list[dict]:
    conditions, values = [], []
    if agency_id is not None:
        values.append(agency_id)
        conditions.append(f"r.agency_id = ${len(values)}")
    if status == "active":
        conditions.append("r.status IN ('requested', 'under_review', 'needs_info', 'approved', 'processing')")
    elif status:
        values.append(status)
        conditions.append(f"r.status = ${len(values)}")
    values.append(limit)
    where = f"WHERE {' AND '.join(conditions)}" if conditions else ""
    rows = await get_pool().fetch(f"{_REFUND_SELECT} {where} ORDER BY r.requested_at DESC LIMIT ${len(values)}", *values)
    return [dict(r) for r in rows]


async def transition_refund(refund_id: int, from_statuses: tuple[str, ...], to_status: str, **fields: Any) -> dict | None:
    """The only way a refund request changes status. Succeeds only if it is currently in one of `from_statuses`, so two
    concurrent decisions, a repeated click or a retried job cannot both apply. Returns the updated row or None."""
    allowed = {"approved_cents", "decision_note", "reviewed_by", "reviewed_at", "provider_refund_id", "provider_status",
               "failure_reason", "supplier_cancellation", "completed_at", "booking_id", "review_due_at",
               "supplier_quote", "supplier_refund_minor", "suggested_cents", "supplier_cancellation_id"}
    sets, values = ["status = $2", "updated_at = now()"], [refund_id, to_status]
    for key, value in fields.items():
        if key not in allowed:
            raise ValueError(key)
        values.append(value)
        sets.append(f"{key} = ${len(values)}")
    values.append(list(from_statuses))
    row = await get_pool().fetchrow(
        f"UPDATE booking_refund_requests SET {', '.join(sets)} WHERE id = $1 AND status = ANY(${len(values)}::text[]) RETURNING id", *values)
    return await get_refund_any(refund_id) if row else None


async def bump_refund_attempt(refund_id: int) -> None:
    await get_pool().execute("UPDATE booking_refund_requests SET attempts = attempts + 1, updated_at = now() WHERE id = $1", refund_id)


async def list_processing_refunds(limit: int = 50) -> list[dict]:
    rows = await get_pool().fetch(f"{_REFUND_SELECT} WHERE r.status = 'processing' ORDER BY r.updated_at LIMIT $1", limit)
    return [dict(r) for r in rows]


# --- reconciliation candidates -------------------------------------------------------------------------

async def leads_awaiting_payment_confirmation(limit: int = 50) -> list[dict]:
    """Payments that were started recently but that we have not seen settle: the reconciler asks the provider."""
    rows = await get_pool().fetch(
        """
        SELECT l.id AS lead_id, l.payment_reference, l.agency_id
        FROM leads l
        WHERE l.payment_reference IS NOT NULL AND l.status <> 'booked'
          AND l.updated_at > now() - interval '3 days' AND l.updated_at < now() - interval '2 minutes'
        ORDER BY l.updated_at DESC LIMIT $1
        """, limit)
    return [dict(r) for r in rows]


async def paid_but_unresolved(limit: int = 100) -> list[dict]:
    """Payments that cleared where the booking is not in a good final state: ticketing failed, or a flight order stuck
    pending long after payment. (A hotel awaiting an agent is opened as a case when the payment lands.)"""
    rows = await get_pool().fetch(
        """
        SELECT f.id AS order_id, f.lead_id, f.agency_id, f.payment_reference, f.status AS order_status, f.error_message
        FROM flight_order_requests f JOIN leads l ON l.id = f.lead_id
        WHERE f.payment_reference IS NOT NULL AND l.status = 'booked'
          AND (f.status = 'failed' OR (f.status = 'pending' AND f.updated_at < now() - interval '10 minutes'))
        LIMIT $1
        """, limit)
    return [dict(r) for r in rows]


async def expired_active_links(limit: int = 100) -> list[dict]:
    rows = await get_pool().fetch(
        "SELECT id, payment_reference FROM payment_links WHERE status = 'active' AND expires_at < now() LIMIT $1", limit)
    return [dict(r) for r in rows]


# --- operator overview ---------------------------------------------------------------------------------

async def operations_summary() -> dict:
    """Counts for the Super Admin queue. Cross-tenant by design; the router that serves it is super-admin only."""
    pool = get_pool()
    paid_unconfirmed = await pool.fetchval("SELECT count(*) FROM booking_cases WHERE status <> 'resolved'")
    processing = await pool.fetchval(
        "SELECT count(*) FROM leads WHERE payment_reference IS NOT NULL AND status <> 'booked' "
        "AND updated_at > now() - interval '3 days' AND updated_at < now() - interval '5 minutes'")
    refunds_awaiting = await pool.fetchval("SELECT count(*) FROM booking_refund_requests WHERE status IN ('requested', 'needs_info')")
    refunds_processing = await pool.fetchval("SELECT count(*) FROM booking_refund_requests WHERE status IN ('approved', 'processing')")
    refunds_failed = await pool.fetchval("SELECT count(*) FROM booking_refund_requests WHERE status = 'failed'")
    wa_failed = await pool.fetchval("SELECT count(*) FROM whatsapp_outbound WHERE status = 'failed' AND sent_at > now() - interval '3 days'")
    webhook_problems = await pool.fetchval(
        "SELECT count(*) FROM provider_events WHERE error IS NOT NULL OR (processed_at IS NULL AND received_at < now() - interval '5 minutes')")
    return {
        "paid_needs_action": paid_unconfirmed, "payments_processing": processing, "refunds_awaiting_approval": refunds_awaiting,
        "refunds_in_progress": refunds_processing, "refunds_failed": refunds_failed, "whatsapp_send_failures": wa_failed,
        "webhook_problems": webhook_problems,
    }


async def list_whatsapp_send_failures(limit: int = 50) -> list[dict]:
    rows = await get_pool().fetch(
        """
        SELECT o.id, o.agency_id, a.name AS agency_name, o.wa_id, o.kind, left(o.body, 120) AS preview, o.sent_at
        FROM whatsapp_outbound o LEFT JOIN agencies a ON a.id = o.agency_id
        WHERE o.status = 'failed' AND o.sent_at > now() - interval '3 days' ORDER BY o.sent_at DESC LIMIT $1
        """, limit)
    return [dict(r) for r in rows]


__all__ = [name for name in dir() if not name.startswith("_")]
_ = json  # kept for callers that pass JSON details
