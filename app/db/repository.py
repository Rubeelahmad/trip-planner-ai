"""Data-access functions for threads / messages / trip searches.

Every function acquires its own connection from the pool — safe for
concurrent requests across many browser sessions (each request gets its
own connection for the duration of the call, released back to the pool
afterward).
"""
import asyncio
import uuid
from datetime import datetime, timezone
from typing import Any

from app.db.pool import get_pool
from app.platform.security import visitor_ref

# upsert_lead's existence-check-then-insert isn't atomic at the DB level —
# "match on either of two optional columns" can't be expressed as a single
# ON CONFLICT target, so there's no unique constraint to lean on. Two
# overlapping submits for the same new email/phone (a double-click, a
# client retry) could otherwise both see "no match" and both insert,
# splitting one person across two lead rows. Serializing the whole
# function with a single in-process lock closes that window; lead
# submissions are rare (one per PDF download click), so full serialization
# costs nothing in practice. Same in-process-only tradeoff as runner.py's
# per-thread_id locks — a multi-instance deployment would need a Postgres
# advisory lock instead.
_lead_upsert_lock = asyncio.Lock()


def _row_to_dict(row) -> dict[str, Any]:
    return dict(row) if row is not None else None


# --- threads ----------------------------------------------------------------

async def create_thread(
    title: str | None = None, *, agency_id: int | None = None, visitor_id: str | None = None,
    is_agency_internal: bool = False,
) -> dict:
    thread_id = uuid.uuid4()
    pool = get_pool()
    # visitor_ref is the same per-agency pseudonym stored in
    # activity_events (see app/platform/security.visitor_ref) — stored
    # alongside the raw visitor_id purely so agency-facing analytics can
    # join threads <-> events by the safe value; the raw visitor_id column
    # itself is unchanged and is never returned by any agency/admin API.
    # `is_agency_internal` is True only for routers/agency_planner.py's own
    # internal AI chat planner (an agency admin, not a real visitor) — see
    # schema.sql's column comment for why that distinction matters.
    row = await pool.fetchrow(
        """
        INSERT INTO threads (id, title, agency_id, visitor_id, visitor_ref, is_agency_internal)
        VALUES ($1, COALESCE($2, 'New trip'), $3, $4, $5, $6)
        RETURNING id, title, agency_id, visitor_id, created_at, updated_at
        """,
        thread_id,
        title,
        agency_id,
        visitor_id,
        visitor_ref(agency_id, visitor_id) if visitor_id else None,
        is_agency_internal,
    )
    return _row_to_dict(row)


async def get_thread(thread_id: uuid.UUID) -> dict | None:
    pool = get_pool()
    row = await pool.fetchrow(
        "SELECT id, title, agency_id, visitor_id, created_at, updated_at FROM threads WHERE id = $1",
        thread_id,
    )
    return _row_to_dict(row)


async def touch_thread(thread_id: uuid.UUID, title: str | None = None) -> None:
    pool = get_pool()
    if title:
        await pool.execute(
            "UPDATE threads SET updated_at = now(), title = $2 WHERE id = $1",
            thread_id,
            title,
        )
    else:
        await pool.execute("UPDATE threads SET updated_at = now() WHERE id = $1", thread_id)


async def delete_thread(thread_id: uuid.UUID) -> bool:
    """Deletes a thread and (via ON DELETE CASCADE) its messages and trip
    searches. Returns True if a row was actually deleted."""
    pool = get_pool()
    result = await pool.execute("DELETE FROM threads WHERE id = $1", thread_id)
    return result == "DELETE 1"


async def list_threads(visitor_id: str | None, agency_id: int | None, limit: int = 50) -> list[dict]:
    """A visitor's own trips on this tenant only (the platform's direct site
    when agency_id is None). Threads are private per browser — without a
    visitor id there's nothing to list."""
    if not visitor_id:
        return []
    pool = get_pool()
    rows = await pool.fetch(
        """
        SELECT
            t.id, t.title, t.created_at, t.updated_at,
            (
                SELECT m.content FROM messages m
                WHERE m.thread_id = t.id
                ORDER BY m.created_at DESC LIMIT 1
            ) AS last_message_preview
        FROM threads t
        WHERE t.visitor_id = $1 AND t.agency_id IS NOT DISTINCT FROM $2
        ORDER BY t.updated_at DESC
        LIMIT $3
        """,
        visitor_id,
        agency_id,
        limit,
    )
    return [_row_to_dict(r) for r in rows]


async def get_trip_search(search_id: int) -> dict | None:
    """The full saved record of one trip search, by its id — the same id
    shown to travelers as a "trip reference number" (see
    routers/whatsapp._resolve_edit_reference)."""
    pool = get_pool()
    row = await pool.fetchrow(
        """
        SELECT id, thread_id, query, trip_request, flights_result, hotels_result,
               weather_result, itinerary, status, guardrail_notes, pdf_url, created_at, completed_at
        FROM trip_searches WHERE id = $1
        """,
        search_id,
    )
    return _row_to_dict(row)


async def get_trip_search_owner(search_id: int) -> dict | None:
    """The thread-level tenancy of a trip search — used to authorize and
    attribute lead submissions against it."""
    pool = get_pool()
    row = await pool.fetchrow(
        """
        SELECT ts.id AS search_id, ts.thread_id, t.agency_id, t.visitor_id,
               ts.trip_request->>'destination' AS destination
        FROM trip_searches ts JOIN threads t ON t.id = ts.thread_id
        WHERE ts.id = $1
        """,
        search_id,
    )
    return _row_to_dict(row)


# --- messages -----------------------------------------------------------------

async def add_message(
    thread_id: uuid.UUID, role: str, content: str, metadata: dict | None = None
) -> dict:
    pool = get_pool()
    row = await pool.fetchrow(
        """
        INSERT INTO messages (thread_id, role, content, metadata)
        VALUES ($1, $2, $3, $4::jsonb)
        RETURNING id, thread_id, role, content, metadata, created_at
        """,
        thread_id,
        role,
        content,
        metadata or {},
    )
    return _row_to_dict(row)


async def list_messages(thread_id: uuid.UUID) -> list[dict]:
    pool = get_pool()
    rows = await pool.fetch(
        """
        SELECT id, thread_id, role, content, metadata, created_at
        FROM messages WHERE thread_id = $1
        ORDER BY created_at ASC
        """,
        thread_id,
    )
    return [_row_to_dict(r) for r in rows]


# --- trip searches --------------------------------------------------------

async def create_trip_search(
    thread_id: uuid.UUID, query: str, trip_request: dict | None = None
) -> int:
    pool = get_pool()
    row = await pool.fetchrow(
        """
        INSERT INTO trip_searches (thread_id, query, trip_request, status)
        VALUES ($1, $2, $3::jsonb, 'pending')
        RETURNING id
        """,
        thread_id,
        query,
        trip_request or {},
    )
    return row["id"]


_JSONB_COLUMNS = {
    "trip_request",
    "flights_result",
    "hotels_result",
    "weather_result",
    "guardrail_notes",
}
_PLAIN_COLUMNS = {"itinerary", "status", "pdf_url"}
_UPDATABLE_COLUMNS = _JSONB_COLUMNS | _PLAIN_COLUMNS


async def update_trip_search(search_id: int, **fields: Any) -> None:
    """Patch a subset of columns. Recognized keys: trip_request,
    flights_result, hotels_result, weather_result, itinerary, status,
    guardrail_notes. Setting status='completed'/'failed' also stamps
    completed_at."""
    if not fields:
        return

    unknown = fields.keys() - _UPDATABLE_COLUMNS
    if unknown:
        raise ValueError(f"update_trip_search: unrecognized column(s): {sorted(unknown)}")

    set_clauses = []
    values: list[Any] = []
    idx = 1
    for key, value in fields.items():
        cast = "::jsonb" if key in _JSONB_COLUMNS else ""
        set_clauses.append(f"{key} = ${idx}{cast}")
        values.append(value)
        idx += 1

    if fields.get("status") in ("completed", "failed"):
        set_clauses.append(f"completed_at = ${idx}")
        values.append(datetime.now(timezone.utc))
        idx += 1

    values.append(search_id)
    pool = get_pool()
    await pool.execute(
        f"UPDATE trip_searches SET {', '.join(set_clauses)} WHERE id = ${idx}",
        *values,
    )


# --- leads ------------------------------------------------------------------

async def upsert_lead(
    name: str,
    email: str,
    phone: str,
    *,
    agency_id: int | None = None,
    source: str = "plan_download",
    note: str | None = None,
) -> dict:
    """Matches an existing lead by email OR phone (whichever hits first)
    *within the same agency* — each agency owns its own customer list, so
    the same traveler enquiring with two agencies is two separate leads,
    and one agency never sees (or overwrites) another's contact record.
    Updates it in place so contact details stay current; otherwise inserts
    a new lead. `note` (e.g. a package-enquiry message) is appended to the
    lead's notes. This — not a DB-level unique constraint — is what makes a
    returning visitor's new downloads attach to the same person rather than
    spawning duplicates, since "match on either of two optional columns"
    isn't expressible as a single ON CONFLICT target. Serialized by
    `_lead_upsert_lock` — see its comment for why.

    The returned dict has an extra "is_new" key (True on the INSERT branch,
    False on the UPDATE branch) — callers use it to only fire a new-lead
    notification once per lead, not on every repeat visit/message from the
    same contact."""
    pool = get_pool()
    note = (note or "").strip() or None
    async with _lead_upsert_lock:
        existing = await pool.fetchrow(
            """
            SELECT id FROM leads
            WHERE agency_id IS NOT DISTINCT FROM $3
              AND ((email IS NOT NULL AND lower(email) = lower($1)) OR (phone IS NOT NULL AND phone = $2))
            ORDER BY created_at ASC
            LIMIT 1
            """,
            email or None,
            phone or None,
            agency_id,
        )
        if existing:
            row = await pool.fetchrow(
                """
                UPDATE leads SET name = $2, email = $3, phone = $4, updated_at = now(),
                    notes = CASE WHEN $5::text IS NULL THEN notes
                                 WHEN notes = '' THEN $5::text
                                 ELSE notes || E'\n\n' || $5::text END
                WHERE id = $1
                RETURNING id, name, email, phone, agency_id, status, created_at, updated_at
                """,
                existing["id"],
                name,
                email or None,
                phone or None,
                note,
            )
            is_new = False
        else:
            row = await pool.fetchrow(
                """
                INSERT INTO leads (name, email, phone, agency_id, source, notes)
                VALUES ($1, $2, $3, $4, $5, COALESCE($6, ''))
                RETURNING id, name, email, phone, agency_id, status, created_at, updated_at
                """,
                name,
                email or None,
                phone or None,
                agency_id,
                source,
                note,
            )
            is_new = True
    return {**_row_to_dict(row), "is_new": is_new}


async def link_lead_to_search(search_id: int, lead_id: int) -> None:
    pool = get_pool()
    await pool.execute(
        "UPDATE trip_searches SET lead_id = $2 WHERE id = $1",
        search_id,
        lead_id,
    )


async def list_trip_searches(thread_id: uuid.UUID) -> list[dict]:
    pool = get_pool()
    rows = await pool.fetch(
        """
        SELECT id, thread_id, query, trip_request, flights_result, hotels_result,
               weather_result, itinerary, status, guardrail_notes, pdf_url, created_at, completed_at
        FROM trip_searches WHERE thread_id = $1
        ORDER BY created_at DESC
        """,
        thread_id,
    )
    return [_row_to_dict(r) for r in rows]


async def list_trip_searches_by_lead(lead_id: int) -> list[dict]:
    """Every search this lead ever ran, across ALL their threads/channels —
    a lead's WhatsApp conversation, their web-widget session, and a
    package-enquiry-triggered plan can each be a different thread_id, but
    they're the same person. Used to build AI proposals from whatever
    flight/hotel data exists for them, regardless of which channel it came
    from (see agency.py's generate_lead_proposals)."""
    pool = get_pool()
    rows = await pool.fetch(
        """
        SELECT id, thread_id, query, trip_request, flights_result, hotels_result,
               weather_result, itinerary, status, guardrail_notes, pdf_url, created_at, completed_at
        FROM trip_searches WHERE lead_id = $1
        ORDER BY created_at DESC
        """,
        lead_id,
    )
    return [_row_to_dict(r) for r in rows]
