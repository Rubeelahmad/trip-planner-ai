"""Data-access functions for threads / messages / trip searches.

Every function acquires its own connection from the pool — safe for
concurrent requests across many browser sessions (each request gets its
own connection for the duration of the call, released back to the pool
afterward).
"""
import asyncio
import re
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
        SELECT id, public_ref, thread_id, query, trip_request, flights_result, hotels_result,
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

_REF_ALPHABET = "0123456789ABCDEFGHJKMNPQRSTVWXYZ"  # Crockford base32: no I, L, O, U
_REF_SPACE = 32 ** 5
_REF_RE = re.compile(r"TRP[-\s]?([0-9A-HJKMNP-TV-Z]{5})", re.IGNORECASE)


def ref_for_id(search_id: int) -> str:
    """Stable, collision-free customer reference for a trip search id.
    (id * odd-multiplier + offset) mod 2^25 is a bijection on that range, so
    two ids can never share a reference, and consecutive ids don't read as a
    counter. Not a secret — ownership is always checked separately."""
    n = (search_id * 48271 + 12345) % _REF_SPACE
    chars = []
    for _ in range(5):
        chars.append(_REF_ALPHABET[n % 32])
        n //= 32
    return "TRP-" + "".join(reversed(chars))


def parse_trip_ref(text: str) -> tuple[str, str | int] | None:
    """('ref', 'TRP-7K42M') for a customer-facing reference, ('id', 42) for
    a bare number (older '#42' references), None when neither is present."""
    m = _REF_RE.search(text or "")
    if m:
        return "ref", "TRP-" + m.group(1).upper()
    digits = re.search(r"\d+", text or "")
    return ("id", int(digits.group())) if digits else None


async def create_trip_search(
    thread_id: uuid.UUID, query: str, trip_request: dict | None = None, *, parent_search_id: int | None = None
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
    if parent_search_id is not None:
        # A revision: same trip for the customer, so it shares its root's
        # reference instead of getting one of its own.
        root = await trip_root_id(parent_search_id)
        await pool.execute("UPDATE trip_searches SET root_search_id = $2 WHERE id = $1", row["id"], root)
    else:
        await pool.execute("UPDATE trip_searches SET public_ref = $2 WHERE id = $1", row["id"], ref_for_id(row["id"]))
    return row["id"]


async def backfill_trip_refs() -> int:
    """Gives every pre-existing trip search its public reference. Cheap and
    idempotent — only touches rows that don't have one yet."""
    pool = get_pool()
    rows = await pool.fetch("SELECT id FROM trip_searches WHERE public_ref IS NULL")
    for r in rows:
        await pool.execute("UPDATE trip_searches SET public_ref = $2 WHERE id = $1 AND public_ref IS NULL", r["id"], ref_for_id(r["id"]))
    return len(rows)


async def get_trip_search_by_ref(public_ref: str) -> dict | None:
    row = await get_pool().fetchrow("SELECT id FROM trip_searches WHERE public_ref = $1", public_ref)
    return await get_trip_search(row["id"]) if row else None


async def list_thread_trip_searches(thread_id: uuid.UUID, limit: int = 9) -> list[dict]:
    """A conversation's own trips (one row per TRIP, newest first — revisions
    are versions of their root, not separate trips) that got far enough to
    have a destination, with how many versions exist and the latest change."""
    rows = await get_pool().fetch(
        """
        SELECT ts.id, ts.public_ref, ts.trip_request, ts.status, ts.created_at,
               (SELECT count(*) FROM trip_versions v WHERE v.trip_search_id = ts.id) AS versions,
               (SELECT change_summary FROM trip_versions v WHERE v.trip_search_id = ts.id ORDER BY version DESC LIMIT 1) AS latest_change
        FROM trip_searches ts
        WHERE ts.thread_id = $1 AND ts.root_search_id IS NULL AND ts.public_ref IS NOT NULL
          AND ts.status IN ('completed', 'awaiting_human')
          AND COALESCE(ts.trip_request->>'destination', '') <> ''
        ORDER BY ts.id DESC LIMIT $2
        """,
        thread_id, limit,
    )
    return [dict(r) for r in rows]


async def trip_root_id(search_id: int) -> int:
    row = await get_pool().fetchrow("SELECT id, root_search_id FROM trip_searches WHERE id = $1", search_id)
    return (row["root_search_id"] or row["id"]) if row else search_id


async def list_trip_versions(root_search_id: int) -> list[dict]:
    rows = await get_pool().fetch(
        "SELECT version, change_summary, notes, snapshot, pdf_url, source_search_id, created_at FROM trip_versions "
        "WHERE trip_search_id = $1 ORDER BY version",
        root_search_id,
    )
    return [dict(r) for r in rows]


async def record_trip_version(search_id: int, snapshot: dict) -> dict | None:
    """Stores a version of the trip this search belongs to, unless the plan is
    identical to the latest version. A search with no root yet is merged into
    an earlier finished plan in the same conversation that has the same
    destination (the customer revising a trip by plain text), otherwise it
    becomes its own trip. Returns the new version, or None when nothing
    changed."""
    from app.platform import trip_versions

    pool = get_pool()
    s = await pool.fetchrow("SELECT id, thread_id, root_search_id FROM trip_searches WHERE id = $1", search_id)
    if s is None:
        return None
    root = s["root_search_id"] or search_id
    destination = ((snapshot.get("trip") or {}).get("destination") or "").strip().lower()
    if s["root_search_id"] and destination:
        # A revision that moved to a different destination is a different
        # trip for the customer ("actually, plan Paris instead"): split it off
        # as its own trip with its own reference.
        base = await pool.fetchrow(
            "SELECT snapshot FROM trip_versions WHERE trip_search_id = $1 ORDER BY version DESC LIMIT 1", s["root_search_id"],
        )
        base_dest = (((base or {}).get("snapshot") or {}).get("trip") or {}).get("destination") or ""
        if base_dest and base_dest.strip().lower() != destination:
            await pool.execute(
                "UPDATE trip_searches SET root_search_id = NULL, public_ref = $2 WHERE id = $1", search_id, ref_for_id(search_id),
            )
            root = search_id
            s = {**dict(s), "root_search_id": None}
    if not s["root_search_id"] and destination:
        earlier = await pool.fetchrow(
            """
            SELECT ts.id FROM trip_searches ts
            WHERE ts.thread_id = $1 AND ts.id <> $2 AND ts.root_search_id IS NULL
              AND lower(ts.trip_request->>'destination') = $3
              AND EXISTS (SELECT 1 FROM trip_versions v WHERE v.trip_search_id = ts.id)
            ORDER BY ts.id DESC LIMIT 1
            """,
            s["thread_id"], search_id, destination,
        )
        if earlier:
            root = earlier["id"]
            await pool.execute("UPDATE trip_searches SET root_search_id = $2, public_ref = NULL WHERE id = $1", search_id, root)
    latest = await pool.fetchrow(
        "SELECT version, snapshot FROM trip_versions WHERE trip_search_id = $1 ORDER BY version DESC LIMIT 1", root,
    )
    if latest and trip_versions.same_plan(latest["snapshot"], snapshot):
        return None
    summary, notes = trip_versions.diff_snapshots(latest["snapshot"] if latest else None, snapshot)
    version = (latest["version"] if latest else 0) + 1
    row = await pool.fetchrow(
        """
        INSERT INTO trip_versions (trip_search_id, version, source_search_id, change_summary, notes, snapshot)
        VALUES ($1, $2, $3, $4, $5::jsonb, $6::jsonb)
        ON CONFLICT (trip_search_id, version) DO NOTHING
        RETURNING version, change_summary, notes
        """,
        root, version, search_id, summary, notes, snapshot,
    )
    return dict(row) if row else None


async def latest_search_in_trip(root_search_id: int) -> dict | None:
    """The newest saved search (the root or any revision) of a trip, with the
    data needed to load it back into the planner."""
    row = await get_pool().fetchrow(
        """
        SELECT id, trip_request, flights_result, hotels_result, weather_result, status
        FROM trip_searches WHERE id = $1 OR root_search_id = $1
        ORDER BY id DESC LIMIT 1
        """,
        root_search_id,
    )
    return dict(row) if row else None


async def attach_version_pdf(search_id: int, pdf_url: str) -> None:
    """Remembers which PDF belongs to the latest version of this trip."""
    root = await trip_root_id(search_id)
    await get_pool().execute(
        "UPDATE trip_versions SET pdf_url = $2 WHERE trip_search_id = $1 AND version = "
        "(SELECT max(version) FROM trip_versions WHERE trip_search_id = $1)",
        root, pdf_url,
    )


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
