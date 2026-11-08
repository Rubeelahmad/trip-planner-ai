"""Data access for the B2B platform tables (agencies, users, plans, credits,
invoices, packages, activity events). Same conventions as
app/db/repository.py: asyncpg, parameterized SQL only, dict rows out.

Dynamic UPDATEs only ever interpolate column names from a fixed allowlist
per table — never caller-supplied keys — so field names can't become an
injection vector.
"""
import logging
import re
import secrets
from datetime import date, datetime, timedelta, timezone
from typing import Any

import asyncpg

from app.db.pool import get_pool
from app.platform import cache, crypto, security

logger = logging.getLogger("trip_planner.platform.repo")


def _row(r) -> dict | None:
    return dict(r) if r is not None else None


def _rows(rs) -> list[dict]:
    return [dict(r) for r in rs]


def _order_row(r) -> dict | None:
    """A flight_order_requests row with its passengers' encrypted identity
    fields decrypted (see crypto.protect_passengers)."""
    row = _row(r)
    if row is not None and row.get("passengers"):
        row["passengers"] = crypto.reveal_passengers(row["passengers"])
    return row


# Drops the identity-document fields (and their encrypted blob) from every
# passenger once the airline order exists — Duffel holds them from then on,
# so we keep only what the dashboard needs (name, email, phone).
_PURGE_PASSENGER_PII_SQL = (
    "passengers = COALESCE((SELECT jsonb_agg(p - 'passport_number' - 'passport_expiry' - 'passport_country' - 'born_on' - '_enc') "
    "FROM jsonb_array_elements(passengers) p), '[]'::jsonb)"
)


def _build_update(table: str, allowed: set[str], fields: dict[str, Any], *, jsonb: set[str] = frozenset()) -> tuple[str, list]:
    unknown = fields.keys() - allowed
    if unknown:
        raise ValueError(f"{table}: unrecognized column(s): {sorted(unknown)}")
    clauses, values = [], []
    for i, (key, value) in enumerate(fields.items(), start=1):
        cast = "::jsonb" if key in jsonb else ""
        clauses.append(f"{key} = ${i}{cast}")
        values.append(value)
    return ", ".join(clauses), values


def generate_public_key() -> str:
    return "pk_" + secrets.token_urlsafe(24)


def _slugify(name: str) -> str:
    slug = re.sub(r"[^a-z0-9]+", "-", name.lower()).strip("-")
    return (slug or "agency")[:48]


class AgencyNameTaken(Exception):
    """Raised when a new agency's name would produce a slug that's
    already in use. Used to come out the other side silently — the old
    behavior appended a random 6-hex-char suffix (sunshine-holidays ->
    sunshine-holidays-a1b2c3) — but that defeats the whole point of
    moving public URLs from the opaque public_key to a readable slug
    (see routers/public.py's /context ?agy= resolution): a traveler-
    facing URL with a random suffix isn't meaningfully better branding
    than the key it replaced. Telling the agency up front to pick a
    different name keeps every slug clean."""


# --- agencies -----------------------------------------------------------

_AGENCY_SELECT = """
    SELECT a.id, a.name, a.slug, a.contact_email, a.contact_phone, a.website,
           a.status, a.public_key, a.brand_color, a.logo_url, a.default_language,
           a.enabled_features, a.plan_id, a.credits_balance, a.trial_credits_granted,
           a.current_period_end, a.created_at, a.updated_at,
           a.notify_new_leads, a.lead_notification_email, a.display_currency, a.refund_eligible,
           a.booking_markup_bps, a.is_platform_owned, a.credits_zero_since,
           p.name AS plan_name, p.billing_type AS plan_billing_type,
           p.platform_fee_bps AS plan_platform_fee_bps, p.max_team_seats AS plan_max_team_seats
    FROM agencies a
    LEFT JOIN plans p ON p.id = a.plan_id
"""


async def _unique_slug(conn, name: str) -> str:
    base = _slugify(name)
    taken = await conn.fetchval("SELECT 1 FROM agencies WHERE slug = $1", base)
    if taken:
        raise AgencyNameTaken(f'An agency named "{name}" already exists. Please choose a different name.')
    return base


async def create_agency_with_owner(
    *,
    name: str,
    contact_email: str,
    contact_phone: str | None,
    website: str | None,
    owner_email: str,
    owner_password_hash: str,
    owner_full_name: str,
    status: str = "pending",
) -> tuple[dict, dict]:
    """Creates the agency and its first agency_admin user atomically — a
    signup that fails on a duplicate email must not leave an orphaned
    agency behind. Raises asyncpg.UniqueViolationError on a taken email."""
    pool = get_pool()
    async with pool.acquire() as conn:
        async with conn.transaction():
            slug = await _unique_slug(conn, name)
            agency_id = await conn.fetchval(
                """
                INSERT INTO agencies (name, slug, contact_email, contact_phone, website, status, public_key)
                VALUES ($1, $2, $3, $4, $5, $6, $7)
                RETURNING id
                """,
                name, slug, contact_email, contact_phone, website, status, generate_public_key(),
            )
            user = await conn.fetchrow(
                """
                INSERT INTO users (email, password_hash, full_name, role, agency_id, password_changed_at)
                VALUES ($1, $2, $3, 'agency_admin', $4, $5)
                RETURNING id, email, full_name, role, agency_id, avatar_url, is_active, created_at, last_login_at
                """,
                # password_changed_at from the app clock, not the column's
                # SQL DEFAULT now() — this same call site issues the new
                # owner's first token in the same request (see auth.py's
                # signup handler), and get_current_user compares that
                # token's `iat` (also app-clock) against this value; see
                # set_user_password for the full explanation.
                owner_email, owner_password_hash, owner_full_name, agency_id, utcnow(),
            )
    agency = await get_agency(agency_id)
    return agency, dict(user)


def _agency_cache_key(agency_id: int) -> str:
    return f"agency:id:{agency_id}"


async def get_agency(agency_id: int) -> dict | None:
    # Looked up on nearly every authenticated request and every WhatsApp
    # webhook delivery (branding, credits balance, plan) — cached briefly
    # rather than re-querying every time. Writers invalidate this key
    # directly (see invalidate_agency_cache below); the short TTL is just
    # a safety net for the couple of raw UPDATE statements that don't.
    key = _agency_cache_key(agency_id)
    cached = await cache.get_json(key)
    if cached is not None:
        return cached
    row = _row(await get_pool().fetchrow(_AGENCY_SELECT + " WHERE a.id = $1", agency_id))
    if row is not None:
        await cache.set_json(key, row)
    return row


async def get_agency_by_public_key(public_key: str) -> dict | None:
    # The public widget's entry point (resolve public_key -> agency) on
    # essentially every visitor page load — a short TTL keeps a rotated
    # key from serving the old agency for longer than that, without
    # needing to track "the old key" through rotate_public_key.
    key = f"agency:pubkey:{public_key}"
    cached = await cache.get_json(key)
    if cached is not None:
        return cached
    row = _row(await get_pool().fetchrow(_AGENCY_SELECT + " WHERE a.public_key = $1", public_key))
    if row is not None:
        await cache.set_json(key, row, ttl_seconds=30)
    return row


async def get_agency_by_slug(slug: str) -> dict | None:
    # Resolves the human-readable public URL (?agy=<slug>) to the same
    # agency row get_agency_by_public_key would — used exactly once, at
    # routers/public.py's /context, to hand the frontend back the real
    # public_key it then uses for every subsequent request (X-Agency-Key
    # header). Slugs aren't rotatable like the key is, so no short-TTL
    # staleness concern here — same cache lifetime as get_agency.
    key = f"agency:slug:{slug.lower()}"
    cached = await cache.get_json(key)
    if cached is not None:
        return cached
    row = _row(await get_pool().fetchrow(_AGENCY_SELECT + " WHERE a.slug = $1", slug.lower()))
    if row is not None:
        await cache.set_json(key, row)
    return row


_PLATFORM_AGENCY_KEY = "agency:platform"


async def get_platform_agency() -> dict | None:
    """Plan To Travel's own agency (the main website's owner), found by the is_platform_owned flag
    only. Read on every direct-traffic request, so cached; None only before the first startup seed."""
    cached = await cache.get_json(_PLATFORM_AGENCY_KEY)
    if cached is not None:
        return cached
    row = _row(await get_pool().fetchrow(_AGENCY_SELECT + " WHERE a.is_platform_owned"))
    if row is not None:
        await cache.set_json(_PLATFORM_AGENCY_KEY, row, ttl_seconds=60)
    return row


async def get_platform_agency_id() -> int | None:
    agency = await get_platform_agency()
    return agency["id"] if agency else None


async def bill_new_lead(agency_id: int | None, lead: dict) -> None:
    """A newly created lead costs the agency credits (settings.credit_cost_lead), once per lead. Call it only when
    `lead["is_new"]`. Best-effort and non-blocking (see record_billable_event)."""
    if agency_id is None or not lead.get("is_new"):
        return
    from app.config import settings

    try:
        await record_billable_event(
            "lead_created", agency_id=agency_id, cost=settings.credit_cost_lead, dedupe_key=f"lead:{lead['id']}",
            metadata={"lead_id": lead["id"], "source": lead.get("source")}, reference=f"lead:{lead['id']}",
        )
    except Exception:  # noqa: BLE001 — the lead is already saved
        logger.exception("could not bill the new lead %s", lead.get("id"))


async def record_missed_activity(agency_id: int | None, kind: str) -> None:
    """Remembers that a customer tried to do something on an unpublished agency's planner (no personal data),
    and, at most once per six hours, lets the agency know (see credit_lifecycle)."""
    if agency_id is None:
        return
    try:
        await get_pool().execute("INSERT INTO agency_missed_activity (agency_id, kind) VALUES ($1, $2)", agency_id, kind)
        from app.platform import credit_lifecycle

        await credit_lifecycle.notify_missed_activity_if_due(agency_id)
    except Exception:  # noqa: BLE001 — turning a customer away must never fail because the note-taking did
        logger.warning("could not record missed activity for agency_id=%s", agency_id, exc_info=True)


async def notice_already_sent(agency_id: int, kind: str, ref: str) -> bool:
    return bool(await get_pool().fetchval(
        "SELECT 1 FROM agency_notice_log WHERE agency_id = $1 AND kind = $2 AND ref = $3", agency_id, kind, ref,
    ))


async def claim_notice(agency_id: int, kind: str, ref: str) -> bool:
    """True exactly once per (agency, kind, ref): the caller that gets True sends the email. Safe if two workers run
    the sweep at the same moment."""
    status = await get_pool().execute(
        "INSERT INTO agency_notice_log (agency_id, kind, ref) VALUES ($1, $2, $3) ON CONFLICT DO NOTHING",
        agency_id, kind, ref,
    )
    return status.endswith(" 1")


async def release_notice(agency_id: int, kind: str, ref: str) -> None:
    """Un-claims a notice whose email failed to send, so the next sweep tries again."""
    await get_pool().execute("DELETE FROM agency_notice_log WHERE agency_id = $1 AND kind = $2 AND ref = $3", agency_id, kind, ref)


async def lead_agency_id_for_reference(gateway: str, reference: str) -> int | None:
    """Which agency a booking payment (by its provider reference) belongs to. `gateway` is kept for callers; references are unique."""
    return await get_pool().fetchval("SELECT agency_id FROM leads WHERE payment_reference = $1", reference)


async def create_platform_agency(*, name: str, slug: str, contact_email: str) -> dict:
    """The one platform-owned agency. If the preferred slug is already taken by an independent agency
    it gets a -main suffix rather than failing (identity never depends on the slug)."""
    pool = get_pool()
    async with pool.acquire() as conn:
        async with conn.transaction():
            if await conn.fetchval("SELECT 1 FROM agencies WHERE slug = $1", slug):
                slug = f"{slug[:42]}-main"
            agency_id = await conn.fetchval(
                """
                INSERT INTO agencies (name, slug, contact_email, status, public_key, is_platform_owned)
                VALUES ($1, $2, $3, 'active', $4, TRUE)
                RETURNING id
                """,
                name, slug, contact_email, generate_public_key(),
            )
    await cache.delete(_PLATFORM_AGENCY_KEY)
    return await get_agency(agency_id)


# Records created by direct (no agency key) traffic on the platform's own site before it had an owning
# agency. NULL agency_id on these tables has only ever meant "direct traffic" (see deps.WidgetContext),
# so assigning them is reliable; rows that already belong to an independent agency are never touched.
_UNOWNED_TABLES = ("threads", "leads", "activity_events", "price_alerts")


async def assign_unowned_to_platform_agency(agency_id: int) -> dict:
    moved = {}
    async with get_pool().acquire() as conn:
        for table in _UNOWNED_TABLES:
            status = await conn.execute(f"UPDATE {table} SET agency_id = $1 WHERE agency_id IS NULL", agency_id)
            moved[table] = int(status.rsplit(" ", 1)[-1])
    return moved


async def invalidate_agency_cache(agency_id: int) -> None:
    # The id-keyed cache is the one most readers hit, but get_agency_by_slug
    # (the public ?agy=<slug> bootstrap path) caches the same row under a
    # SEPARATE key — without also clearing that one here, any agency edit
    # (profile, branding, default_language, ...) would keep serving stale
    # data to a traveler landing via the slug for up to that cache's own
    # TTL. Slug is immutable once set (see _unique_slug), so reading it
    # directly, uncached, is always safe and current. public_key is NOT
    # included here on purpose — see rotate_public_key's own comment on
    # why a rotated key's old cache entry is deliberately left to expire
    # on its own instead of being tracked down and cleared.
    slug = await get_pool().fetchval("SELECT slug FROM agencies WHERE id = $1", agency_id)
    keys = [_agency_cache_key(agency_id), _PLATFORM_AGENCY_KEY, f"site:pub:{agency_id}"]   # the public site derives its defaults from this row
    if slug:
        keys.append(f"agency:slug:{slug.lower()}")
    await cache.delete(*keys)


async def list_agencies(status: str | None = None, q: str | None = None) -> list[dict]:
    conditions, values = [], []
    if status:
        values.append(status)
        conditions.append(f"a.status = ${len(values)}")
    if q:
        values.append(f"%{q.lower()}%")
        conditions.append(f"(lower(a.name) LIKE ${len(values)} OR lower(a.contact_email) LIKE ${len(values)})")
    where = f" WHERE {' AND '.join(conditions)}" if conditions else ""
    sql = f"""
        SELECT agg.*,
               COALESCE(s.searches_30d, 0) AS searches_30d,
               COALESCE(l.leads_total, 0) AS leads_total,
               COALESCE(w.is_active, FALSE) AS whatsapp_connected,
               w.display_phone_number AS whatsapp_number
        FROM ({_AGENCY_SELECT}{where}) agg
        LEFT JOIN (
            SELECT agency_id, count(*) AS searches_30d FROM activity_events
            WHERE event_type = 'trip_search' AND created_at >= now() - interval '30 days'
            GROUP BY agency_id
        ) s ON s.agency_id = agg.id
        LEFT JOIN (
            SELECT agency_id, count(*) AS leads_total FROM leads GROUP BY agency_id
        ) l ON l.agency_id = agg.id
        -- One row per agency (agency_id is UNIQUE on this table), so a
        -- plain join is enough here — unlike searches_30d/leads_total
        -- above, this doesn't need its own aggregating subquery.
        LEFT JOIN agency_whatsapp_channels w ON w.agency_id = agg.id
        ORDER BY agg.is_platform_owned DESC, agg.created_at DESC
    """
    return _rows(await get_pool().fetch(sql, *values))


_AGENCY_UPDATABLE = {
    "name", "contact_email", "contact_phone", "website", "status",
    "brand_color", "logo_url", "default_language", "enabled_features",
    "plan_id", "current_period_end", "notify_new_leads", "lead_notification_email",
    "display_currency", "refund_eligible",
}


async def update_agency(agency_id: int, **fields: Any) -> dict | None:
    if not fields:
        return await get_agency(agency_id)
    set_sql, values = _build_update("agencies", _AGENCY_UPDATABLE, fields, jsonb={"enabled_features"})
    values.append(agency_id)
    await get_pool().execute(
        f"UPDATE agencies SET {set_sql}, updated_at = now() WHERE id = ${len(values)}", *values
    )
    await invalidate_agency_cache(agency_id)
    return await get_agency(agency_id)


async def rotate_public_key(agency_id: int) -> dict | None:
    await get_pool().execute(
        "UPDATE agencies SET public_key = $2, updated_at = now() WHERE id = $1",
        agency_id, generate_public_key(),
    )
    await invalidate_agency_cache(agency_id)
    return await get_agency(agency_id)


async def approve_agency(agency_id: int, trial_credits: int) -> dict | None:
    """Activates a pending/suspended agency. The one-time trial grant is
    guarded by trial_credits_granted inside the same transaction, so
    re-approving (e.g. after a suspension) never grants it twice."""
    pool = get_pool()
    async with pool.acquire() as conn:
        async with conn.transaction():
            row = await conn.fetchrow(
                "SELECT trial_credits_granted FROM agencies WHERE id = $1 FOR UPDATE", agency_id
            )
            if row is None:
                return None
            await conn.execute(
                "UPDATE agencies SET status = 'active', updated_at = now() WHERE id = $1", agency_id
            )
            if trial_credits > 0 and not row["trial_credits_granted"]:
                await _adjust_credits_conn(conn, agency_id, trial_credits, "trial_grant", None)
                await conn.execute(
                    "UPDATE agencies SET trial_credits_granted = TRUE WHERE id = $1", agency_id
                )
    await invalidate_agency_cache(agency_id)
    return await get_agency(agency_id)


# --- users ----------------------------------------------------------------

_USER_COLUMNS = "id, email, full_name, role, agency_id, avatar_url, is_active, created_at, last_login_at"


async def get_user_by_email(email: str) -> dict | None:
    return _row(await get_pool().fetchrow(
        f"SELECT {_USER_COLUMNS}, password_hash FROM users WHERE email = $1", email.lower()
    ))


async def get_user(user_id: int) -> dict | None:
    return _row(await get_pool().fetchrow(f"SELECT {_USER_COLUMNS} FROM users WHERE id = $1", user_id))


async def get_user_auth_state(user_id: int) -> dict | None:
    """The per-request re-check used by deps.get_current_user: everything
    comes from the DB row, not the token claims, so a role change or
    deactivation takes effect immediately rather than whenever the token
    happens to expire — and password_changed_at lets a password reset
    invalidate any token issued before it, the same way."""
    return _row(await get_pool().fetchrow(
        f"SELECT {_USER_COLUMNS}, password_changed_at FROM users WHERE id = $1", user_id
    ))


async def create_user(*, email: str, password_hash: str, full_name: str, role: str, agency_id: int | None) -> dict:
    """Raises asyncpg.UniqueViolationError on a taken email."""
    return dict(await get_pool().fetchrow(
        f"""
        INSERT INTO users (email, password_hash, full_name, role, agency_id, password_changed_at)
        VALUES ($1, $2, $3, $4, $5, $6)
        RETURNING {_USER_COLUMNS}
        """,
        # password_changed_at stamped from the app clock (see
        # set_user_password) rather than left to the column's SQL DEFAULT
        # now() — signup issues this user's first token in the very same
        # request, so it must use the same clock as that token's `iat`.
        email.lower(), password_hash, full_name, role, agency_id, utcnow(),
    ))


async def revoke_user_sessions(user_id: int) -> None:
    """Every token issued before this moment stops working (get_current_user compares `iat` with this stamp, taken from the app clock)."""
    await get_pool().execute("UPDATE users SET password_changed_at = $2 WHERE id = $1", user_id, utcnow())


async def touch_login(user_id: int) -> None:
    await get_pool().execute("UPDATE users SET last_login_at = now() WHERE id = $1", user_id)


_OWN_PROFILE_UPDATABLE = {"full_name", "avatar_url"}


async def update_own_profile(user_id: int, **fields: Any) -> dict | None:
    """Self-service profile edit (any role) — deliberately a narrow
    allowlist (not email/role/agency_id, which have their own dedicated,
    more guarded paths elsewhere) so this can be exposed directly off
    `get_current_user` with no extra permission check needed."""
    if not fields:
        return await get_user(user_id)
    set_sql, values = _build_update("users", _OWN_PROFILE_UPDATABLE, fields)
    values.append(user_id)
    await get_pool().execute(f"UPDATE users SET {set_sql} WHERE id = ${len(values)}", *values)
    return await get_user(user_id)


async def list_agency_users(agency_id: int) -> list[dict]:
    return _rows(await get_pool().fetch(
        f"SELECT {_USER_COLUMNS} FROM users WHERE agency_id = $1 ORDER BY created_at ASC", agency_id
    ))


async def set_agency_user_active(agency_id: int, user_id: int, is_active: bool) -> dict | None:
    return _row(await get_pool().fetchrow(
        f"UPDATE users SET is_active = $3 WHERE id = $2 AND agency_id = $1 RETURNING {_USER_COLUMNS}",
        agency_id, user_id, is_active,
    ))


async def create_password_reset(user_id: int, token_hash: str, expires_at: datetime) -> bool:
    """Issues a reset link and retires any earlier unused one, so only the newest e-mail works. Returns False (and
    issues nothing) when a link was already issued for this account in the last minute."""
    async with get_pool().acquire() as conn:
        async with conn.transaction():
            recent = await conn.fetchval(
                "SELECT 1 FROM password_reset_tokens WHERE user_id = $1 AND created_at > $2 LIMIT 1",
                user_id, utcnow() - timedelta(seconds=60),
            )
            if recent:
                return False
            await conn.execute(
                "UPDATE password_reset_tokens SET used_at = $2 WHERE user_id = $1 AND used_at IS NULL",
                user_id, utcnow(),
            )
            await conn.execute(
                "INSERT INTO password_reset_tokens (user_id, token_hash, expires_at) VALUES ($1, $2, $3)",
                user_id, token_hash, expires_at,
            )
            return True


async def consume_password_reset(token_hash: str) -> int | None:
    """Atomically spends a valid, unexpired, unused link and returns its user id (None if it can't be used)."""
    row = await get_pool().fetchrow(
        "UPDATE password_reset_tokens SET used_at = $2 "
        "WHERE token_hash = $1 AND used_at IS NULL AND expires_at > $2 RETURNING user_id",
        token_hash, utcnow(),
    )
    return row["user_id"] if row else None


async def set_user_password(user_id: int, password_hash: str) -> bool:
    # password_changed_at is what makes any already-issued token for this
    # user stop working immediately — see get_user_auth_state. Stamped from
    # the app server's own clock (the same clock that stamps a token's
    # `iat`) rather than Postgres's now(), so the comparison in
    # get_current_user is never skewed by DB-vs-app clock drift — no grace
    # window needed, and revocation is exact rather than "eventually".
    result = await get_pool().execute(
        "UPDATE users SET password_hash = $2, password_changed_at = $3 WHERE id = $1",
        user_id, password_hash, utcnow(),
    )
    return result == "UPDATE 1"


async def set_user_active(user_id: int, is_active: bool) -> dict | None:
    return _row(await get_pool().fetchrow(
        f"UPDATE users SET is_active = $2 WHERE id = $1 AND role <> 'super_admin' RETURNING {_USER_COLUMNS}",
        user_id, is_active,
    ))


async def count_super_admins() -> int:
    return await get_pool().fetchval("SELECT count(*) FROM users WHERE role = 'super_admin'")


# --- plans ------------------------------------------------------------------

_PLAN_COLUMNS = (
    "id, code, name, billing_type, price_cents, currency, included_credits, "
    "description, features, is_active, sort_order, created_at, platform_fee_bps, max_team_seats"
)
_PLAN_UPDATABLE = {
    "name", "billing_type", "price_cents", "currency", "included_credits",
    "description", "features", "is_active", "sort_order", "platform_fee_bps", "max_team_seats",
}


async def list_plans(include_inactive: bool = False) -> list[dict]:
    where = "" if include_inactive else " WHERE is_active"
    return _rows(await get_pool().fetch(
        f"SELECT {_PLAN_COLUMNS} FROM plans{where} ORDER BY sort_order ASC, id ASC"
    ))


async def get_plan(plan_id: int) -> dict | None:
    return _row(await get_pool().fetchrow(f"SELECT {_PLAN_COLUMNS} FROM plans WHERE id = $1", plan_id))


async def count_plans() -> int:
    return await get_pool().fetchval("SELECT count(*) FROM plans")


async def create_plan(**fields: Any) -> dict:
    """Raises asyncpg.UniqueViolationError on a taken code."""
    return dict(await get_pool().fetchrow(
        f"""
        INSERT INTO plans (code, name, billing_type, price_cents, currency, included_credits,
                           description, features, is_active, sort_order, platform_fee_bps, max_team_seats)
        VALUES ($1, $2, $3, $4, $5, $6, $7, $8::jsonb, $9, $10, $11, $12)
        RETURNING {_PLAN_COLUMNS}
        """,
        fields["code"], fields["name"], fields["billing_type"], fields["price_cents"],
        fields.get("currency", "USD"), fields["included_credits"], fields.get("description", ""),
        fields.get("features", []), fields.get("is_active", True), fields.get("sort_order", 0),
        fields.get("platform_fee_bps"), fields.get("max_team_seats"),
    ))


async def update_plan(plan_id: int, **fields: Any) -> dict | None:
    if not fields:
        return await get_plan(plan_id)
    set_sql, values = _build_update("plans", _PLAN_UPDATABLE, fields, jsonb={"features"})
    values.append(plan_id)
    await get_pool().execute(f"UPDATE plans SET {set_sql} WHERE id = ${len(values)}", *values)
    return await get_plan(plan_id)


# --- credits ledger ---------------------------------------------------------

async def _adjust_credits_conn(conn, agency_id: int, delta: int, reason: str, reference: str | None) -> int | None:
    if delta < 0 and await conn.fetchval("SELECT is_platform_owned FROM agencies WHERE id = $1", agency_id):
        # Plan To Travel's own site is unmetered: usage is recorded, nothing is debited.
        return await conn.fetchval("SELECT credits_balance FROM agencies WHERE id = $1", agency_id)
    row = await conn.fetchrow(
        """
        UPDATE agencies SET credits_balance = credits_balance + $2, updated_at = now(),
            credits_zero_since = CASE WHEN credits_balance + $2 > 0 THEN NULL
                                      WHEN credits_zero_since IS NULL THEN now() ELSE credits_zero_since END
        WHERE id = $1 AND credits_balance + $2 >= 0
        RETURNING credits_balance
        """,
        agency_id, delta,
    )
    if row is None:
        return None
    await conn.execute(
        """
        INSERT INTO credit_transactions (agency_id, delta, balance_after, reason, reference)
        VALUES ($1, $2, $3, $4, $5)
        """,
        agency_id, delta, row["credits_balance"], reason, reference,
    )
    await invalidate_agency_cache(agency_id)
    return row["credits_balance"]


async def charge_up_to(agency_id: int, cost: int, reason: str, reference: str | None = None) -> int | None:
    """Charges an action's credit cost the way the 30-day grace requires: takes what the agency has, down to zero,
    and lets the action proceed. Returns the amount actually charged (0 for the platform's own agency or for an
    agency in its grace at zero), or None when the agency is UNPUBLISHED (grace over, nothing left): the caller
    must refuse the work."""
    from app.platform.deps import service_state

    async with get_pool().acquire() as conn:
        async with conn.transaction():
            row = await conn.fetchrow(
                "SELECT is_platform_owned, credits_balance, credits_zero_since, name FROM agencies WHERE id = $1 FOR UPDATE", agency_id,
            )
            if row is None:
                return None
            if service_state(dict(row)) == "unpublished":
                return None
            take = 0 if row["is_platform_owned"] else min(cost, row["credits_balance"])
            if take > 0:
                await _adjust_credits_conn(conn, agency_id, -take, reason, reference)
            return take


async def adjust_credits(agency_id: int, delta: int, reason: str, reference: str | None = None) -> int | None:
    """Atomically applies `delta` and records it in the ledger. Returns the
    new balance, or None if a debit would take the balance below zero (in
    which case nothing changes)."""
    pool = get_pool()
    async with pool.acquire() as conn:
        async with conn.transaction():
            return await _adjust_credits_conn(conn, agency_id, delta, reason, reference)


async def list_credit_transactions(agency_id: int, limit: int = 50) -> list[dict]:
    return _rows(await get_pool().fetch(
        """
        SELECT id, delta, balance_after, reason, reference, created_at
        FROM credit_transactions WHERE agency_id = $1
        ORDER BY created_at DESC, id DESC LIMIT $2
        """,
        agency_id, limit,
    ))


# --- invoices ---------------------------------------------------------------

_INVOICE_SELECT = """
    SELECT i.id, i.agency_id, a.name AS agency_name, i.plan_id, p.name AS plan_name,
           p.billing_type AS plan_billing_type, i.description, i.amount_cents, i.currency,
           i.credits, i.status, i.source, i.stripe_checkout_session_id, i.stripe_payment_intent_id,
           i.payment_gateway, i.paddle_transaction_id,
           i.created_at, i.paid_at
    FROM invoices i
    JOIN agencies a ON a.id = i.agency_id
    LEFT JOIN plans p ON p.id = i.plan_id
"""


async def create_invoice(*, agency_id: int, plan_id: int | None, description: str,
                         amount_cents: int, currency: str, credits: int,
                         source: str = "agency") -> dict:
    """Raises asyncpg.UniqueViolationError if the agency already has a
    pending invoice for this plan (idx_invoices_one_pending_per_plan) —
    callers that want "reuse the existing one" behavior (agency checkout)
    should check for/catch that; an admin-created invoice never hits it in
    practice since the caller there isn't racing itself the same way."""
    invoice_id = await get_pool().fetchval(
        """
        INSERT INTO invoices (agency_id, plan_id, description, amount_cents, currency, credits, source)
        VALUES ($1, $2, $3, $4, $5, $6, $7) RETURNING id
        """,
        agency_id, plan_id, description, amount_cents, currency, credits, source,
    )
    return await get_invoice(invoice_id)


async def get_invoice(invoice_id: int) -> dict | None:
    return _row(await get_pool().fetchrow(_INVOICE_SELECT + " WHERE i.id = $1", invoice_id))


async def list_invoices(agency_id: int | None = None, status: str | None = None, limit: int = 200) -> list[dict]:
    conditions, values = [], []
    if agency_id is not None:
        values.append(agency_id)
        conditions.append(f"i.agency_id = ${len(values)}")
    if status:
        values.append(status)
        conditions.append(f"i.status = ${len(values)}")
    where = f" WHERE {' AND '.join(conditions)}" if conditions else ""
    values.append(limit)
    return _rows(await get_pool().fetch(
        f"{_INVOICE_SELECT}{where} ORDER BY i.created_at DESC LIMIT ${len(values)}", *values
    ))


async def _mark_invoice_paid_conn(conn, invoice_id: int, *, reason: str, reference: str) -> dict | None:
    """Core of "an invoice just got paid," shared by the manual admin path
    and the Stripe-driven path below — same effect regardless of how
    payment was confirmed: pending -> paid, grant the invoice's credits,
    and for a subscription plan, set the agency's plan and extend its
    billing period. Returns None if the invoice wasn't pending (so calling
    this twice for the same invoice — a double-click, a redelivered
    webhook — can never grant credits twice). Caller owns the transaction
    boundary, since the Stripe path also inserts an idempotency-key row in
    the same transaction."""
    inv = await conn.fetchrow(
        """
        UPDATE invoices SET status = 'paid', paid_at = now()
        WHERE id = $1 AND status = 'pending'
        RETURNING id, agency_id, plan_id, credits
        """,
        invoice_id,
    )
    if inv is None:
        return None
    if inv["credits"] > 0:
        await _adjust_credits_conn(conn, inv["agency_id"], inv["credits"], reason, reference)
    if inv["plan_id"] is not None:
        billing_type = await conn.fetchval("SELECT billing_type FROM plans WHERE id = $1", inv["plan_id"])
        interval = {"monthly": "1 month", "annual": "1 year"}.get(billing_type)
        if interval:
            await conn.execute(
                f"""
                UPDATE agencies
                SET plan_id = $2,
                    current_period_end = GREATEST(COALESCE(current_period_end, now()), now()) + interval '{interval}',
                    updated_at = now()
                WHERE id = $1
                """,
                inv["agency_id"], inv["plan_id"],
            )
            await invalidate_agency_cache(inv["agency_id"])
    return dict(inv)


async def mark_invoice_paid(invoice_id: int) -> dict | None:
    """The manual "platform team confirmed payment" path — used when
    Stripe isn't configured, or for an admin-created invoice settled
    outside Stripe (e.g. a bank transfer)."""
    pool = get_pool()
    async with pool.acquire() as conn:
        async with conn.transaction():
            result = await _mark_invoice_paid_conn(
                conn, invoice_id, reason="invoice_paid", reference=f"invoice:{invoice_id}"
            )
    return await get_invoice(invoice_id) if result else None


async def mark_invoice_paid_via_stripe(
    invoice_id: int, *, event_id: str, event_type: str, payment_intent_id: str | None
) -> dict | None:
    """The Stripe-confirmed path — called from the webhook handler (and
    from the billing page's post-redirect status sync, as a fallback if
    the webhook is delayed). `event_id` is Stripe's own event id (or a
    synthetic `sync:<session_id>` id for the sync-on-return path) recorded
    in `stripe_events` in the *same* transaction as the payment effect —
    Stripe explicitly documents at-least-once webhook delivery, so a
    retried/redelivered event must be a safe no-op, which this guarantees:
    either both the event-id insert and the payment effect commit
    together, or neither does. Returns None if this exact event was
    already processed (a true duplicate delivery) or if the invoice wasn't
    pending when a *different* event/path had already settled it (e.g. the
    sync-on-return path racing the real webhook) — both are expected,
    harmless no-ops, not errors."""
    pool = get_pool()
    async with pool.acquire() as conn:
        async with conn.transaction():
            inserted = await conn.fetchval(
                """
                INSERT INTO stripe_events (event_id, event_type) VALUES ($1, $2)
                ON CONFLICT (event_id) DO NOTHING RETURNING event_id
                """,
                event_id, event_type,
            )
            if inserted is None:
                return None
            if payment_intent_id:
                await conn.execute(
                    "UPDATE invoices SET stripe_payment_intent_id = $2 WHERE id = $1",
                    invoice_id, payment_intent_id,
                )
            result = await _mark_invoice_paid_conn(
                conn, invoice_id, reason="invoice_paid", reference=f"invoice:{invoice_id} stripe:{event_id}"
            )
    return await get_invoice(invoice_id) if result else None


async def set_invoice_stripe_session(invoice_id: int, session_id: str) -> None:
    await get_pool().execute(
        "UPDATE invoices SET stripe_checkout_session_id = $2, payment_gateway = 'stripe' WHERE id = $1",
        invoice_id, session_id,
    )


async def get_invoice_by_stripe_session(session_id: str) -> dict | None:
    return _row(await get_pool().fetchrow(_INVOICE_SELECT + " WHERE i.stripe_checkout_session_id = $1", session_id))


async def set_invoice_paddle_transaction(invoice_id: int, transaction_id: str) -> None:
    await get_pool().execute(
        "UPDATE invoices SET paddle_transaction_id = $2, payment_gateway = 'paddle' WHERE id = $1",
        invoice_id, transaction_id,
    )


async def _record_paddle_wallet_movement_conn(conn, delta_cents: int, *, reason: str, reference: str | None) -> int:
    row = await conn.fetchrow(
        "UPDATE paddle_wallet_state SET balance_cents = balance_cents + $1, updated_at = now() WHERE id = 1 RETURNING balance_cents",
        delta_cents,
    )
    balance = row["balance_cents"]
    await conn.execute(
        "INSERT INTO paddle_wallet_ledger (delta_cents, balance_after_cents, reason, reference) VALUES ($1, $2, $3, $4)",
        delta_cents, balance, reason, reference,
    )
    return balance


async def record_paddle_wallet_movement(delta_cents: int, *, reason: str, reference: str | None = None) -> int:
    pool = get_pool()
    async with pool.acquire() as conn:
        async with conn.transaction():
            return await _record_paddle_wallet_movement_conn(conn, delta_cents, reason=reason, reference=reference)


async def get_paddle_wallet_balance() -> dict:
    row = await get_pool().fetchrow("SELECT balance_cents, currency, updated_at FROM paddle_wallet_state WHERE id = 1")
    return dict(row) if row else {"balance_cents": 0, "currency": "USD", "updated_at": None}


async def list_paddle_wallet_ledger(limit: int = 50, offset: int = 0) -> tuple[list[dict], int]:
    pool = get_pool()
    total = await pool.fetchval("SELECT count(*) FROM paddle_wallet_ledger")
    rows = await pool.fetch(
        "SELECT id, delta_cents, balance_after_cents, reason, reference, created_at FROM paddle_wallet_ledger "
        "ORDER BY created_at DESC LIMIT $1 OFFSET $2",
        limit, offset,
    )
    return [dict(r) for r in rows], total


async def mark_invoice_paid_via_paddle(
    invoice_id: int, *, event_id: str, transaction_id: str, earnings_cents: int | None = None,
) -> dict | None:
    """The Paddle-confirmed path — called from the webhook handler and from
    the billing page's post-checkout-overlay status sync. Exact mirror of
    mark_invoice_paid_via_stripe's idempotency shape (see its docstring):
    `event_id` (Paddle's own event id, or a synthetic `sync:<transaction_id>`
    id for the sync-on-return path) is recorded in `paddle_events` in the
    same transaction as the payment effect, so a redelivered/duplicate
    webhook — or this racing the webhook — is a safe no-op either way.

    `earnings_cents` (the transaction's real `payout_totals.earnings` from
    Paddle — what actually lands in our wallet after Paddle's own fee) is
    optional and purely for the self-tracked wallet balance
    (paddle_wallet_state) — best-effort, since not every caller has it to
    hand; omitted means this payment just isn't reflected in that estimate."""
    pool = get_pool()
    async with pool.acquire() as conn:
        async with conn.transaction():
            inserted = await conn.fetchval(
                """
                INSERT INTO paddle_events (event_id, event_type) VALUES ($1, 'transaction.completed')
                ON CONFLICT (event_id) DO NOTHING RETURNING event_id
                """,
                event_id,
            )
            if inserted is None:
                return None
            await conn.execute(
                "UPDATE invoices SET paddle_transaction_id = $2 WHERE id = $1", invoice_id, transaction_id,
            )
            result = await _mark_invoice_paid_conn(
                conn, invoice_id, reason="invoice_paid", reference=f"invoice:{invoice_id} paddle:{event_id}"
            )
            if result and earnings_cents is not None:
                await _record_paddle_wallet_movement_conn(
                    conn, earnings_cents, reason="transaction_earnings",
                    reference=f"invoice:{invoice_id} txn:{transaction_id}",
                )
    return await get_invoice(invoice_id) if result else None


async def get_invoice_by_paddle_transaction(transaction_id: str) -> dict | None:
    return _row(await get_pool().fetchrow(_INVOICE_SELECT + " WHERE i.paddle_transaction_id = $1", transaction_id))


async def cancel_invoice(invoice_id: int) -> dict | None:
    row = await get_pool().fetchrow(
        "UPDATE invoices SET status = 'cancelled' WHERE id = $1 AND status = 'pending' RETURNING id",
        invoice_id,
    )
    return await get_invoice(invoice_id) if row else None


# --- packages ---------------------------------------------------------------

_PACKAGE_SELECT = """
    SELECT pk.id, pk.agency_id, a.name AS agency_name, a.brand_color AS agency_brand_color,
           pk.title, pk.destination, pk.duration_days, pk.price::float8 AS price, pk.currency,
           pk.summary, pk.highlights, pk.image_url, pk.gallery_urls, pk.status, pk.starts_at, pk.ends_at,
           pk.review_note, pk.reviewed_at, pk.created_at, pk.updated_at,
           -- Digits-only, ready for a wa.me link — never the channel's
           -- token/secret, just enough for a traveler-facing "Message on
           -- WhatsApp" button. NULL whenever the owning agency hasn't
           -- connected a number (or it's inactive, or has no display
           -- number set), so the frontend can hide the option entirely.
           regexp_replace(wc.display_phone_number, '\\D', '', 'g') AS agency_whatsapp_number,
           CASE
               WHEN pk.status = 'approved' AND pk.ends_at IS NOT NULL AND pk.ends_at < now() THEN 'expired'
               WHEN pk.status = 'approved' AND pk.starts_at IS NOT NULL AND pk.starts_at > now() THEN 'scheduled'
               WHEN pk.status = 'approved' THEN 'live'
               ELSE pk.status
           END AS effective_status,
           COALESCE(pop.view_count, 0) AS view_count,
           COALESCE(pop.enquiry_count, 0) AS enquiry_count,
           -- Enquiries are a much stronger interest signal than a view, so
           -- they're weighted higher in the "most popular" ordering used
           -- by list_live_packages — a package with fewer views but real
           -- enquiries should still rank above one with many idle views.
           COALESCE(pop.view_count, 0) + COALESCE(pop.enquiry_count, 0) * 5 AS popularity_score
    FROM packages pk
    JOIN agencies a ON a.id = pk.agency_id
    LEFT JOIN agency_whatsapp_channels wc ON wc.agency_id = pk.agency_id AND wc.is_active
    LEFT JOIN LATERAL (
        SELECT count(*) FILTER (WHERE e.event_type = 'package_view') AS view_count,
               count(*) FILTER (WHERE e.event_type = 'package_enquiry') AS enquiry_count
        FROM activity_events e
        WHERE e.metadata ? 'package_id' AND (e.metadata->>'package_id')::bigint = pk.id
    ) pop ON TRUE
"""
_LIVE_PACKAGE_CONDITION = """
    pk.status = 'approved' AND a.status = 'active'
    AND (pk.starts_at IS NULL OR pk.starts_at <= now())
    AND (pk.ends_at IS NULL OR pk.ends_at > now())
"""
_PACKAGE_EDITABLE = {
    "title", "destination", "duration_days", "price", "currency", "summary",
    "highlights", "image_url", "gallery_urls",
}


async def create_package(agency_id: int, **fields: Any) -> dict:
    package_id = await get_pool().fetchval(
        """
        INSERT INTO packages (agency_id, title, destination, duration_days, price, currency,
                              summary, highlights, image_url, gallery_urls)
        VALUES ($1, $2, $3, $4, $5, $6, $7, $8::jsonb, $9, $10::jsonb) RETURNING id
        """,
        agency_id, fields["title"], fields["destination"], fields["duration_days"], fields["price"],
        fields.get("currency", "USD"), fields["summary"], fields.get("highlights", []), fields.get("image_url"),
        fields.get("gallery_urls", []),
    )
    await invalidate_live_packages_cache()
    return await get_package(package_id)


async def get_package(package_id: int) -> dict | None:
    return _row(await get_pool().fetchrow(_PACKAGE_SELECT + " WHERE pk.id = $1", package_id))


async def get_agency_package(agency_id: int, package_id: int) -> dict | None:
    """Same as get_package, but scoped to the owning agency — used
    anywhere a signed-in agency user looks up one of their own packages by
    id, so a mismatched id can never return another agency's package."""
    return _row(await get_pool().fetchrow(
        _PACKAGE_SELECT + " WHERE pk.id = $1 AND pk.agency_id = $2", package_id, agency_id
    ))


async def update_agency_package(agency_id: int, package_id: int, **fields: Any) -> dict | None:
    """Any content edit sends the package back for review — an approved
    package can't be quietly changed after the platform signed off on it."""
    if not fields:
        # No columns to change (e.g. an empty PATCH body) — still an
        # agency-scoped lookup, same as every other branch here: this must
        # never become a way to read another agency's package by id.
        return await get_agency_package(agency_id, package_id)
    set_sql, values = _build_update("packages", _PACKAGE_EDITABLE, fields, jsonb={"highlights", "gallery_urls"})
    values.extend([package_id, agency_id])
    row = await get_pool().fetchrow(
        f"""
        UPDATE packages SET {set_sql}, status = 'pending', review_note = NULL, reviewed_at = NULL,
                            updated_at = now()
        WHERE id = ${len(values) - 1} AND agency_id = ${len(values)} AND status <> 'removed'
        RETURNING id
        """,
        *values,
    )
    if row:
        await invalidate_live_packages_cache()
    return await get_package(package_id) if row else None


async def withdraw_agency_package(agency_id: int, package_id: int) -> dict | None:
    row = await get_pool().fetchrow(
        "UPDATE packages SET status = 'removed', updated_at = now() WHERE id = $1 AND agency_id = $2 RETURNING id",
        package_id, agency_id,
    )
    if row:
        await invalidate_live_packages_cache()
    return await get_package(package_id) if row else None


async def list_agency_packages(agency_id: int) -> list[dict]:
    return _rows(await get_pool().fetch(
        _PACKAGE_SELECT + " WHERE pk.agency_id = $1 AND pk.status <> 'removed' ORDER BY pk.created_at DESC",
        agency_id,
    ))


async def list_packages_for_review(effective_status: str | None = None) -> list[dict]:
    sql = f"SELECT * FROM ({_PACKAGE_SELECT}) x"
    values: list = []
    if effective_status:
        values.append(effective_status)
        sql += " WHERE x.effective_status = $1"
    sql += " ORDER BY CASE WHEN x.effective_status = 'pending' THEN 0 ELSE 1 END, x.created_at DESC"
    return _rows(await get_pool().fetch(sql, *values))


async def review_package(package_id: int, *, status: str, starts_at: datetime | None,
                         ends_at: datetime | None, note: str | None) -> dict | None:
    row = await get_pool().fetchrow(
        """
        UPDATE packages
        SET status = $2, starts_at = $3, ends_at = $4, review_note = $5,
            reviewed_at = now(), updated_at = now()
        WHERE id = $1 RETURNING id
        """,
        package_id, status, starts_at, ends_at, note,
    )
    if row:
        await invalidate_live_packages_cache()
    return await get_package(package_id) if row else None


_LIVE_PACKAGES_CACHE_PREFIX = "packages:live:"


async def list_live_packages(agency_id: int | None = None, destination: str | None = None) -> list[dict]:
    """Most-viewed/most-enquired packages first (see popularity_score in
    _PACKAGE_SELECT) — travelers land on what other travelers have
    actually engaged with, not just the newest submissions. Ties (the
    common case: a brand new package with no views yet) fall back to
    newest first, so it isn't stuck at the bottom of an all-zero sort.

    Cached briefly: this is the public widget's package listing, read far
    more often than packages change. popularity_score is a live view/
    enquiry count, so the ranking can lag by a few seconds under caching
    — an acceptable trade-off for how much read traffic this saves.
    Content changes (a new/edited/withdrawn package) invalidate the whole
    prefix immediately via invalidate_live_packages_cache, independent of
    the TTL, so a withdrawn package never keeps showing."""
    key = f"{_LIVE_PACKAGES_CACHE_PREFIX}{agency_id}:{(destination or '').lower()}"
    cached = await cache.get_json(key)
    if cached is not None:
        return cached
    conditions, values = [_LIVE_PACKAGE_CONDITION], []
    if agency_id is not None:
        values.append(agency_id)
        conditions.append(f"pk.agency_id = ${len(values)}")
    if destination:
        values.append(f"%{destination.lower()}%")
        conditions.append(f"lower(pk.destination) LIKE ${len(values)}")
    rows = _rows(await get_pool().fetch(
        f"{_PACKAGE_SELECT} WHERE {' AND '.join(conditions)} ORDER BY popularity_score DESC, pk.created_at DESC",
        *values,
    ))
    await cache.set_json(key, rows, ttl_seconds=20)
    return rows


async def invalidate_live_packages_cache() -> None:
    await cache.delete_prefix(_LIVE_PACKAGES_CACHE_PREFIX)


async def get_live_package(package_id: int) -> dict | None:
    return _row(await get_pool().fetchrow(
        f"{_PACKAGE_SELECT} WHERE pk.id = $1 AND {_LIVE_PACKAGE_CONDITION}", package_id
    ))


async def count_pending_packages() -> int:
    return await get_pool().fetchval("SELECT count(*) FROM packages WHERE status = 'pending'")


# --- activity events ----------------------------------------------------------

async def record_event(event_type: str, *, agency_id: int | None = None, thread_id=None,
                       visitor_id: str | None = None, metadata: dict | None = None) -> None:
    # Callers keep passing the raw visitor_id (from X-Visitor-Id) exactly
    # as before — it's converted to the safe, per-agency pseudonym right
    # here, at the point of storage, so no call site needs to know about
    # this. See security.visitor_ref for why the raw id never gets stored
    # in this agency/admin-visible table.
    ref = security.visitor_ref(agency_id, visitor_id) if visitor_id else None
    meta = metadata or {}
    async with get_pool().acquire() as conn:
        async with conn.transaction():
            await conn.execute(
                """
                INSERT INTO activity_events (agency_id, thread_id, visitor_ref, event_type, metadata)
                VALUES ($1, $2, $3, $4, $5::jsonb)
                """,
                agency_id, thread_id, ref, event_type, meta,
            )
            await _bump_popular_counts(conn, event_type, agency_id, meta)


# Event types the Popular Searches page ranks, and which metadata fields form
# the route/city key (see popular_daily_counts in schema.sql).
_POPULAR_EVENT_TYPES = ("flight_search", "hotel_search", "trip_combo_viewed")


def _popular_key(event_type: str, meta: dict) -> tuple[str, str] | None:
    if event_type in ("flight_search", "trip_combo_viewed"):
        origin, destination = meta.get("origin"), meta.get("destination")
        if isinstance(origin, str) and isinstance(destination, str) and origin and destination:
            return origin, destination
    elif event_type == "hotel_search":
        city = meta.get("city")
        if isinstance(city, str) and city:
            return city, ""
    return None


async def _bump_popular_counts(conn, event_type: str, agency_id: int | None, meta: dict) -> None:
    """Adds one to today's counter for this route/city — once platform-wide
    (scope 0) and once for the agency it happened on. Runs inside the same
    transaction as the activity_events insert, so a counter can never drift
    from the event it counts."""
    key = _popular_key(event_type, meta)
    if key is None:
        return
    scopes = [0] if agency_id is None else [0, agency_id]
    for scope in scopes:
        await conn.execute(
            """
            INSERT INTO popular_daily_counts (day, kind, scope_agency_id, key_a, key_b, search_count)
            VALUES ((now() AT TIME ZONE 'UTC')::date, $1, $2, $3, $4, 1)
            ON CONFLICT (day, kind, scope_agency_id, key_a, key_b)
            DO UPDATE SET search_count = popular_daily_counts.search_count + 1
            """,
            event_type, scope, key[0], key[1],
        )


async def backfill_popular_counts() -> int:
    """Seeds popular_daily_counts from existing activity_events — only when
    the table is completely empty (first start after this feature shipped),
    serialized by an advisory lock so two instances starting together can't
    both do it and double-count. Returns the number of rows written. To
    rebuild after a suspected drift: TRUNCATE popular_daily_counts, restart."""
    async with get_pool().acquire() as conn:
        async with conn.transaction():
            await conn.execute("SELECT pg_advisory_xact_lock(hashtext('popular_daily_counts_backfill'))")
            await conn.execute("SET LOCAL statement_timeout = 0")  # one-off rebuild; may scan a long event history
            if await conn.fetchval("SELECT EXISTS (SELECT 1 FROM popular_daily_counts)"):
                return 0
            written = 0
            for sql in (
                # platform-wide (scope 0): every event, whichever agency (or none) it came from
                """
                INSERT INTO popular_daily_counts (day, kind, scope_agency_id, key_a, key_b, search_count)
                SELECT (created_at AT TIME ZONE 'UTC')::date, event_type, 0,
                       COALESCE(metadata->>'origin', metadata->>'city'),
                       COALESCE(metadata->>'destination', ''), count(*)
                FROM activity_events
                WHERE event_type = ANY($1::text[])
                  AND COALESCE(metadata->>'origin', metadata->>'city', '') <> ''
                  AND (event_type = 'hotel_search' OR COALESCE(metadata->>'destination', '') <> '')
                GROUP BY 1, 2, 4, 5
                """,
                # per agency
                """
                INSERT INTO popular_daily_counts (day, kind, scope_agency_id, key_a, key_b, search_count)
                SELECT (created_at AT TIME ZONE 'UTC')::date, event_type, agency_id,
                       COALESCE(metadata->>'origin', metadata->>'city'),
                       COALESCE(metadata->>'destination', ''), count(*)
                FROM activity_events
                WHERE event_type = ANY($1::text[]) AND agency_id IS NOT NULL
                  AND COALESCE(metadata->>'origin', metadata->>'city', '') <> ''
                  AND (event_type = 'hotel_search' OR COALESCE(metadata->>'destination', '') <> '')
                GROUP BY 1, 2, 3, 4, 5
                """,
            ):
                status = await conn.execute(sql, list(_POPULAR_EVENT_TYPES))
                written += int(status.rsplit(" ", 1)[-1])
            return written


async def save_popular_snapshot(cache_key: str, payload: dict) -> None:
    await get_pool().execute(
        """
        INSERT INTO popular_snapshots (cache_key, payload, generated_at) VALUES ($1, $2::jsonb, now())
        ON CONFLICT (cache_key) DO UPDATE SET payload = EXCLUDED.payload, generated_at = now()
        """,
        cache_key, payload,
    )


async def load_popular_snapshot(cache_key: str) -> dict | None:
    row = await get_pool().fetchrow("SELECT payload FROM popular_snapshots WHERE cache_key = $1", cache_key)
    return row["payload"] if row else None


async def record_billable_event(
    event_type: str,
    *,
    agency_id: int | None,
    cost: int,
    dedupe_key: str | None = None,
    thread_id=None,
    visitor_id: str | None = None,
    metadata: dict | None = None,
    reference: str | None = None,
) -> dict:
    """Records an event and (for an agency with cost > 0) debits its credits
    in one transaction. With a dedupe_key, the same logical action (e.g.
    downloading the same plan twice) is recorded and charged only once —
    serialized by a transaction-scoped advisory lock on the key, so two
    concurrent requests can't both pass the "already recorded?" check. The
    debit is non-blocking: if the balance can't cover it the event is still
    recorded (with charged=false) — this is for actions like a download
    that can't sensibly be refused halfway through. Returns
    {"recorded": bool, "charged": bool}."""
    meta = dict(metadata or {})
    if dedupe_key:
        meta["dedupe_key"] = dedupe_key
    pool = get_pool()
    async with pool.acquire() as conn:
        async with conn.transaction():
            if dedupe_key:
                await conn.execute("SELECT pg_advisory_xact_lock(hashtext($1))", f"{event_type}:{dedupe_key}")
                exists = await conn.fetchval(
                    "SELECT 1 FROM activity_events WHERE event_type = $1 AND metadata->>'dedupe_key' = $2",
                    event_type, dedupe_key,
                )
                if exists:
                    return {"recorded": False, "charged": False}
            charged_amount = 0
            if agency_id is not None and cost > 0:
                owned, balance = await conn.fetchrow(
                    "SELECT is_platform_owned, credits_balance FROM agencies WHERE id = $1 FOR UPDATE", agency_id,
                )
                # Non-blocking by design: the action already happened (a download, a booking). It takes what the
                # agency has, down to zero, and never refuses; the platform's own agency is never charged.
                take = 0 if owned else min(cost, balance)
                if take > 0 and await _adjust_credits_conn(conn, agency_id, -take, event_type, reference) is not None:
                    charged_amount = take
            charged = charged_amount > 0
            meta["credits_charged"] = charged_amount
            ref = security.visitor_ref(agency_id, visitor_id) if visitor_id else None
            await conn.execute(
                """
                INSERT INTO activity_events (agency_id, thread_id, visitor_ref, event_type, metadata)
                VALUES ($1, $2, $3, $4, $5::jsonb)
                """,
                agency_id, thread_id, ref, event_type, meta,
            )
            await _bump_popular_counts(conn, event_type, agency_id, meta)
    return {"recorded": True, "charged": charged}


async def list_recent_events(agency_id: int, limit: int = 50) -> list[dict]:
    # visitor_ref is aliased back to `visitor_id` in the output — the safe
    # per-agency pseudonym, not the raw one — so the JSON shape this
    # returns is unchanged; see security.visitor_ref.
    return _rows(await get_pool().fetch(
        """
        SELECT id, thread_id, visitor_ref AS visitor_id, event_type, metadata, created_at
        FROM activity_events WHERE agency_id = $1
        ORDER BY created_at DESC, id DESC LIMIT $2
        """,
        agency_id, limit,
    ))


# --- popular searches (Popular Searches page "Top searches" cards) ---------

_POPULAR_SEARCH_WINDOW_DAYS = 30
_POPULAR_SEARCH_CACHE_TTL_SECONDS = 15 * 60

# A route/city counts as "trending" when this week's search volume both
# clears a minimum floor (so 1 search -> 0 last week doesn't read as a
# trend) and meaningfully beats the week before it — not just noise.
_TRENDING_MIN_RECENT_SEARCHES = 3
_TRENDING_MULTIPLIER = 1.5

# Computed from popular_daily_counts' daily buckets (not raw events): the 7
# most recent days vs the 7 before them, at day granularity.
_UTC_TODAY = "(now() AT TIME ZONE 'UTC')::date"
_TRENDING_SELECT = f"""
       COALESCE(sum(search_count) FILTER (WHERE day > {_UTC_TODAY} - 7), 0)::int AS recent_7d,
       COALESCE(sum(search_count) FILTER (WHERE day <= {_UTC_TODAY} - 7 AND day > {_UTC_TODAY} - 14), 0)::int AS prior_7d
"""


def _mark_trending(rows: list[dict]) -> list[dict]:
    out = []
    for r in rows:
        recent = r.pop("recent_7d")
        prior = r.pop("prior_7d")
        r["trending"] = recent >= _TRENDING_MIN_RECENT_SEARCHES and recent > prior * _TRENDING_MULTIPLIER
        out.append(r)
    return out


# A brand-new agency (or the marketplace site before it has real traffic)
# has zero rows in activity_events, which used to mean every "Popular
# searches" row — flights, hotels, the destinations map — just rendered
# empty. These curated fallbacks (real, well-known routes/cities, not
# live data) fill that gap so the page always has something to show,
# WITHOUT changing how many live preview searches get fired: they flow
# through the exact same _build_popular_previews/popular_searches bundle
# in public.py as real rows would, so they're still deduped, single-
# flight-coalesced and cached for an hour like everything else — adding
# these doesn't add any new Duffel call pattern, just fills otherwise-
# empty slots up to the usual `limit`. Used ONLY when the real rollup is
# completely empty; as soon as an agency has even one real search, its
# own data takes over entirely rather than being padded out with these.
_FALLBACK_HOTEL_CITIES = ["Dubai", "Berlin", "Paris", "Lahore", "Istanbul", "London"]
_FALLBACK_FLIGHT_ROUTES = [
    ("DXB", "LHR"), ("DXB", "CDG"), ("DXB", "LHE"), ("DXB", "IST"), ("DXB", "JFK"), ("LHE", "DXB"),
]


def _fallback_hotel_rows(limit: int) -> list[dict]:
    return [{"city": city, "searches": 0, "trending": False} for city in _FALLBACK_HOTEL_CITIES[:limit]]


def _fallback_flight_rows(limit: int) -> list[dict]:
    return [
        {"origin": origin, "destination": destination, "searches": 0, "trending": False}
        for origin, destination in _FALLBACK_FLIGHT_ROUTES[:limit]
    ]


async def get_popular_flight_routes(agency_id: int | None, limit: int = 6) -> list[dict]:
    """Most-searched origin->destination routes (flight_search activity
    events) in the last 30 days, scoped to one agency's widget traffic or
    the whole platform (agency_id=None, the public marketplace site) — a
    Redis-cached rollup over activity_events' JSONB metadata rather than a
    dedicated table, since this is read far more often than the underlying
    events change and a stale-by-up-to-15-minutes "Top searches" list is a
    fine tradeoff for not hitting Postgres on every page load. Each result
    also carries `trending` (this week's search volume meaningfully up on
    last week's — pure count-based, nothing to do with price). Falls back
    to a curated list of well-known routes (see _fallback_flight_rows)
    when this agency has no real flight_search activity yet, so the row
    never just renders empty for a brand-new agency."""
    cache_key = f"popular:flights:{agency_id if agency_id is not None else 'all'}:{limit}"
    cached = await cache.get_json(cache_key)
    if cached is not None:
        return cached
    rows = await get_pool().fetch(
        f"""
        SELECT key_a AS origin, key_b AS destination,
               sum(search_count)::int AS searches, {_TRENDING_SELECT}
        FROM popular_daily_counts
        WHERE kind = 'flight_search'
          AND scope_agency_id = COALESCE($1::bigint, 0)
          AND day > {_UTC_TODAY} - $3::int
        GROUP BY 1, 2
        ORDER BY searches DESC, max(day) DESC
        LIMIT $2
        """,
        agency_id, limit, _POPULAR_SEARCH_WINDOW_DAYS,
    )
    result = _mark_trending(_rows(rows)) if rows else _fallback_flight_rows(limit)
    await cache.set_json(cache_key, result, ttl_seconds=_POPULAR_SEARCH_CACHE_TTL_SECONDS)
    return result


async def get_popular_hotel_cities(agency_id: int | None, limit: int = 6) -> list[dict]:
    """Most-searched hotel cities in the last 30 days — see
    get_popular_flight_routes for the caching/windowing/trending/fallback
    rationale."""
    cache_key = f"popular:hotels:{agency_id if agency_id is not None else 'all'}:{limit}"
    cached = await cache.get_json(cache_key)
    if cached is not None:
        return cached
    rows = await get_pool().fetch(
        f"""
        SELECT key_a AS city,
               sum(search_count)::int AS searches, {_TRENDING_SELECT}
        FROM popular_daily_counts
        WHERE kind = 'hotel_search'
          AND scope_agency_id = COALESCE($1::bigint, 0)
          AND day > {_UTC_TODAY} - $3::int
        GROUP BY 1
        ORDER BY searches DESC, max(day) DESC
        LIMIT $2
        """,
        agency_id, limit, _POPULAR_SEARCH_WINDOW_DAYS,
    )
    result = _mark_trending(_rows(rows)) if rows else _fallback_hotel_rows(limit)
    await cache.set_json(cache_key, result, ttl_seconds=_POPULAR_SEARCH_CACHE_TTL_SECONDS)
    return result


async def get_popular_trip_destinations(agency_id: int | None, limit: int = 6) -> list[dict]:
    """Most-searched full trips (flight+hotel combo) in the last 30 days,
    sourced from `trip_combo_viewed` events — recorded by TripComboCard
    ("Complete your trip") whenever a REAL flight search on the Flights
    page turns up a matching hotel, i.e. a genuine traveler organically
    seeing a bundle opportunity (see public.py's trip_combo_viewed).
    Deliberately NOT sourced from the Popular Searches page's own preview
    searches (see public.py's _build_popular_previews, which fetches
    previews without recording any activity_events precisely to avoid
    this): using those here would make "popular trips" self-seed from the
    Popular Searches page rendering itself rather than from real traveler
    behavior. A plain flight-only or hotel-only search doesn't count as a
    "trip" here; the AI chat planner's own `trip_search` events are
    excluded too since those only carry the traveler's free-text message,
    not a structured origin/destination. Falls back to the same curated
    routes as get_popular_flight_routes when there's no real trip-combo
    activity yet — see _fallback_flight_rows."""
    cache_key = f"popular:trips:{agency_id if agency_id is not None else 'all'}:{limit}"
    cached = await cache.get_json(cache_key)
    if cached is not None:
        return cached
    rows = await get_pool().fetch(
        f"""
        SELECT key_a AS origin, key_b AS destination,
               sum(search_count)::int AS searches, {_TRENDING_SELECT}
        FROM popular_daily_counts
        WHERE kind = 'trip_combo_viewed'
          AND scope_agency_id = COALESCE($1::bigint, 0)
          AND day > {_UTC_TODAY} - $3::int
        GROUP BY 1, 2
        ORDER BY searches DESC, max(day) DESC
        LIMIT $2
        """,
        agency_id, limit, _POPULAR_SEARCH_WINDOW_DAYS,
    )
    result = _mark_trending(_rows(rows)) if rows else _fallback_flight_rows(limit)
    await cache.set_json(cache_key, result, ttl_seconds=_POPULAR_SEARCH_CACHE_TTL_SECONDS)
    return result


_POPULAR_WARM_ACTIVITY_WINDOW_HOURS = 24


async def list_agencies_with_recent_search_activity(hours: int = _POPULAR_WARM_ACTIVITY_WINDOW_HOURS) -> list[int]:
    """Agency ids worth proactively warming the Popular Searches preview
    bundle for (see public.py's popular_previews_warm_loop) — only ones
    with real search traffic in the last `hours`, not every agency on the
    platform. Warming a long-dormant agency's bundle would spend Duffel
    calls that no one is actually waiting on; this keeps the proactive-
    warm job's cost proportional to actual usage instead of agency count.
    A much shorter window than the 30-day one the popularity rollups
    themselves use (get_popular_flight_routes etc.) — deliberately: this
    only decides who gets a HEAD START on a fresh cache before their next
    visitor arrives, not who counts as "has an active audience" at all."""
    rows = await get_pool().fetch(
        """
        SELECT DISTINCT agency_id FROM activity_events
        WHERE event_type IN ('flight_search', 'hotel_search', 'trip_combo_viewed')
          AND agency_id IS NOT NULL
          -- the main site is warmed as the platform-wide marketplace bundle, not under its own id
          AND agency_id NOT IN (SELECT id FROM agencies WHERE is_platform_owned)
          AND created_at > now() - make_interval(hours => $1)
        """,
        hours,
    )
    return [r["agency_id"] for r in rows]


async def list_active_agency_ids() -> list[int]:
    """Every agency currently serving traffic (status='active') — the
    "floor" population for public.py's infrequent cold-sweep warm pass,
    which exists specifically so an agency with NO recent search activity
    (quiet for longer than the hot-warm-loop's lookback window, or brand
    new with no history at all yet) still gets its Popular Searches
    preview bundle refreshed occasionally instead of going fully stale/
    empty and leaving its next real visitor to pay the full cold-fetch
    cost themselves. Unlike list_agencies_with_recent_search_activity,
    deliberately NOT filtered by any traffic window — that's the whole
    point of this one being the low-frequency floor, not the frequent
    hot path."""
    rows = await get_pool().fetch("SELECT id FROM agencies WHERE status = 'active' AND NOT is_platform_owned")
    return [r["id"] for r in rows]


# --- price history & alerts (Popular Searches page price-drop badges) ------

_PRICE_HISTORY_TTL_SECONDS = 60 * 24 * 60 * 60  # 60 days
_PRICE_HISTORY_MAX_SAMPLES = 60


def _price_history_key(kind: str, key: str) -> str:
    return f"price_history:{kind}:{key.strip().lower()}"


async def record_price_sample(kind: str, key: str, price: float) -> None:
    """One cheapest-price-of-the-day sample per route/city — the entire
    basis for the "↓12% this week" badge (get_price_trend). Called from
    public.py's flight_search/hotel_search whenever a *live* (non-cached)
    search finds real results; a cache hit doesn't re-sample since the
    price didn't actually change between the two requests. This is
    intentionally simple — no currency conversion, no intraday
    granularity — just enough signal for a once-a-week-ish badge, stored
    in Redis (not Postgres) since it's a rolling display aid, not
    financial record-keeping."""
    history_key = _price_history_key(kind, key)
    history: list[dict] = await cache.get_json(history_key) or []
    today = datetime.now(timezone.utc).date().isoformat()
    for entry in history:
        if entry.get("date") == today:
            entry["price"] = min(entry["price"], price)
            break
    else:
        history.append({"date": today, "price": price})
    history = history[-_PRICE_HISTORY_MAX_SAMPLES:]
    await cache.set_json(history_key, history, ttl_seconds=_PRICE_HISTORY_TTL_SECONDS)


async def get_price_trend(kind: str, key: str) -> float | None:
    """% change in cheapest-of-day price: latest sample vs. whichever
    earlier sample sits closest to 7 days before it. None until there
    are at least two samples — a route/city with no history yet (or one
    that's only been sampled once) just shows no badge, not a
    misleading 0%. Positive = price went up, negative = price dropped."""
    history: list[dict] = await cache.get_json(_price_history_key(kind, key)) or []
    if len(history) < 2:
        return None
    ordered = sorted(history, key=lambda e: e["date"])
    latest = ordered[-1]
    target_date = datetime.fromisoformat(latest["date"]) - timedelta(days=7)
    baseline = min(ordered[:-1], key=lambda e: abs((datetime.fromisoformat(e["date"]) - target_date).days))
    if not baseline["price"]:
        return None
    return round((latest["price"] - baseline["price"]) / baseline["price"] * 100, 1)


async def create_price_alert(
    *,
    kind: str,
    email: str,
    phone: str | None,
    origin: str | None,
    destination: str | None,
    city: str | None,
    agency_id: int | None,
    observed_price: str | None,
    currency: str | None,
) -> dict:
    """Stores a "notify me if this gets cheaper" subscription. This is
    the capture half only — actually detecting a drop (reading
    get_price_trend on a schedule) and dispatching the email is a
    follow-up job, not implemented here; a pending row is just a
    subscriber list for that job to read later."""
    row = await get_pool().fetchrow(
        """
        INSERT INTO price_alerts (kind, origin, destination, city, email, phone, agency_id, observed_price, currency)
        VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)
        RETURNING id, kind, origin, destination, city, email, phone, status, created_at
        """,
        kind, origin, destination, city, email, phone, agency_id, observed_price, currency,
    )
    return _row(row)


# --- agency-scoped leads ----------------------------------------------------

_LEAD_STATUSES = {"new", "contacted", "quoted", "booked", "lost"}

_LEAD_SELECT = """
    SELECT l.id, l.name, l.email, l.phone, l.status, l.notes, l.source, l.created_at, l.updated_at,
           l.booking_value_cents, l.booking_currency, l.commission_cents, l.commission_invoice_id,
           l.payment_collected_by,
           COALESCE(ts.plans_count, 0) AS plans_count,
           ts.last_destination, ts.last_start_date, ts.last_end_date, ts.last_adults,
           ts.last_plan_at,
           -- A lead idle in an open pipeline stage for 5+ days needs a
           -- human follow-up nudge — computed here (not stored) so it's
           -- always accurate against the current time, never a stale flag
           -- left over from whenever it was last written.
           (l.status IN ('new', 'contacted', 'quoted') AND l.updated_at < now() - interval '5 days') AS is_stale,
           -- Per-lead "new WhatsApp message" badge on the Leads list —
           -- true whenever the traveler's last inbound message is newer
           -- than the last time an agent opened this lead's WhatsApp
           -- panel (see repo.mark_whatsapp_conversation_read).
           COALESCE(wc.last_inbound_at > wc.last_read_at, FALSE) AS whatsapp_unread
    FROM leads l
    LEFT JOIN LATERAL (
        SELECT count(*) AS plans_count,
               (array_agg(t.trip_request->>'destination' ORDER BY t.created_at DESC))[1] AS last_destination,
               (array_agg(t.trip_request->>'start_date' ORDER BY t.created_at DESC))[1] AS last_start_date,
               (array_agg(t.trip_request->>'end_date' ORDER BY t.created_at DESC))[1] AS last_end_date,
               (array_agg(t.trip_request->>'adults' ORDER BY t.created_at DESC))[1] AS last_adults,
               max(t.created_at) AS last_plan_at
        FROM trip_searches t WHERE t.lead_id = l.id
    ) ts ON TRUE
    LEFT JOIN whatsapp_conversations wc ON wc.lead_id = l.id
"""


def _lead_score(lead: dict) -> int:
    """A 0-100 purchase-intent signal from data already on the lead row —
    no extra queries, so it's free to compute on every list/detail read.
    Deliberately simple (engagement volume + recency + how far through the
    pipeline + contactability) rather than a learned model — an agency can
    see exactly why a lead scored the way it did, which matters more here
    than marginal accuracy."""
    score = 0
    score += min(lead.get("plans_count") or 0, 5) * 8  # up to 40: real engagement
    score += {"new": 0, "contacted": 8, "quoted": 20, "booked": 35, "lost": 0}.get(lead["status"], 0)
    last_active = lead.get("last_plan_at") or lead["updated_at"]
    if last_active is not None:
        age_days = (utcnow() - last_active).total_seconds() / 86400
        if age_days <= 2:
            score += 20
        elif age_days <= 7:
            score += 10
    if lead.get("email") and lead.get("phone"):
        score += 10
    elif lead.get("email") or lead.get("phone"):
        score += 5
    if lead.get("booking_value_cents"):
        score += 15
    return min(score, 100)


def _lead_score_label(score: int) -> str:
    if score >= 81:
        return "high_intent"
    if score >= 61:
        return "qualified"
    if score >= 31:
        return "warm"
    return "cold"


def _annotate_lead(lead: dict) -> dict:
    score = _lead_score(lead)
    return {**lead, "score": score, "score_label": _lead_score_label(score)}


async def list_agency_leads(agency_id: int, *, status: str | None = None, q: str | None = None,
                            limit: int = 50, offset: int = 0) -> tuple[list[dict], int]:
    conditions, values = ["l.agency_id = $1"], [agency_id]
    if status:
        values.append(status)
        conditions.append(f"l.status = ${len(values)}")
    if q:
        values.append(f"%{q.lower()}%")
        n = len(values)
        conditions.append(f"(lower(l.name) LIKE ${n} OR lower(COALESCE(l.email, '')) LIKE ${n} OR COALESCE(l.phone, '') LIKE ${n})")
    where = " AND ".join(conditions)
    pool = get_pool()
    total = await pool.fetchval(f"SELECT count(*) FROM leads l WHERE {where}", *values)
    values.extend([limit, offset])
    rows = await pool.fetch(
        # A WhatsApp message doesn't touch leads.updated_at (only status/
        # notes changes do — see update_agency_lead) — sorting by
        # l.updated_at alone means a lead who just messaged in doesn't
        # bubble to the top. GREATEST(...) skips NULLs in Postgres, so
        # this is just l.updated_at for a lead with no WhatsApp conversation.
        f"{_LEAD_SELECT} WHERE {where} "
        f"ORDER BY GREATEST(l.updated_at, wc.last_inbound_at) DESC LIMIT ${len(values) - 1} OFFSET ${len(values)}",
        *values,
    )
    return [_annotate_lead(r) for r in _rows(rows)], total


_ADMIN_LEAD_SELECT = """
    SELECT l.id, l.name, l.email, l.phone, l.status, l.notes, l.source, l.created_at, l.updated_at,
           l.booking_value_cents, l.booking_currency, l.commission_cents, l.commission_invoice_id,
           l.payment_collected_by,
           l.agency_id, a.name AS agency_name,
           COALESCE(ts.plans_count, 0) AS plans_count,
           ts.last_destination, ts.last_start_date, ts.last_end_date, ts.last_adults, ts.last_plan_at
    FROM leads l
    JOIN agencies a ON a.id = l.agency_id
    LEFT JOIN LATERAL (
        SELECT count(*) AS plans_count,
               (array_agg(t.trip_request->>'destination' ORDER BY t.created_at DESC))[1] AS last_destination,
               (array_agg(t.trip_request->>'start_date' ORDER BY t.created_at DESC))[1] AS last_start_date,
               (array_agg(t.trip_request->>'end_date' ORDER BY t.created_at DESC))[1] AS last_end_date,
               (array_agg(t.trip_request->>'adults' ORDER BY t.created_at DESC))[1] AS last_adults,
               max(t.created_at) AS last_plan_at
        FROM trip_searches t WHERE t.lead_id = l.id
    ) ts ON TRUE
"""


async def list_all_leads(
    *, source: str | None = None, status: str | None = None, q: str | None = None,
    limit: int = 50, offset: int = 0,
) -> tuple[list[dict], int]:
    """The super-admin's cross-tenant view — every lead from every agency,
    regardless of channel (WhatsApp, plan download, package enquiry). No
    agency_id filter at all, unlike list_agency_leads — this is the one
    query in the app that's deliberately NOT tenant-scoped, gated entirely
    by require_super_admin at the router layer."""
    conditions, values = [], []
    if status:
        values.append(status)
        conditions.append(f"l.status = ${len(values)}")
    if source:
        values.append(source)
        conditions.append(f"l.source = ${len(values)}")
    if q:
        values.append(f"%{q.lower()}%")
        n = len(values)
        conditions.append(
            f"(lower(l.name) LIKE ${n} OR lower(COALESCE(l.email, '')) LIKE ${n} "
            f"OR COALESCE(l.phone, '') LIKE ${n} OR lower(a.name) LIKE ${n})"
        )
    where = f"WHERE {' AND '.join(conditions)}" if conditions else ""
    pool = get_pool()
    total = await pool.fetchval(f"SELECT count(*) FROM leads l JOIN agencies a ON a.id = l.agency_id {where}", *values)
    values.extend([limit, offset])
    rows = await pool.fetch(
        f"{_ADMIN_LEAD_SELECT} {where} ORDER BY l.updated_at DESC LIMIT ${len(values) - 1} OFFSET ${len(values)}",
        *values,
    )
    return [_annotate_lead(r) for r in _rows(rows)], total


async def get_lead_admin(lead_id: int) -> dict | None:
    pool = get_pool()
    lead = await pool.fetchrow(f"{_ADMIN_LEAD_SELECT} WHERE l.id = $1", lead_id)
    if lead is None:
        return None
    plans = await pool.fetch(
        """
        SELECT id, thread_id, query, trip_request, itinerary, status, pdf_url, created_at, completed_at
        FROM trip_searches WHERE lead_id = $1 ORDER BY created_at DESC
        """,
        lead_id,
    )
    return {**_annotate_lead(dict(lead)), "plans": _rows(plans)}


async def get_whatsapp_conversation_by_lead_admin(lead_id: int) -> dict | None:
    return _row(await get_pool().fetchrow(
        f"SELECT {_WA_CONV_COLUMNS} FROM whatsapp_conversations WHERE lead_id = $1", lead_id
    ))


# --- bookings (real flight/hotel purchases, distinct from the lead pipeline) ---

# A "booking" is a lead whose source is one of the direct-purchase flows
# (routers/public.py's book_flight/book_hotel — flights.create_order's
# hold variant included) OR has been manually marked booked by an agency
# (status='booked', e.g. a WhatsApp "Book Now" sale or an offline booking
# an agent records by hand) — never just "any lead", which would include
# every ordinary pipeline lead that never actually bought anything.
_BOOKING_BASE_CONDITION = "(l.source IN ('flight_booking', 'flight_booking_hold', 'hotel_booking') OR l.status = 'booked')"

# The most recent flight_order_request for this lead, if any (a hotel
# booking, or a lead marked booked by hand, has none — those columns come
# back NULL, same convention as get_public_booking_status's LEFT JOIN).
# LATERAL + LIMIT 1 rather than a plain LEFT JOIN since a lead could in
# principle have more than one booking attempt (e.g. retried after an
# expired offer) — the list should show the latest, not fan out one row
# per attempt.
_BOOKING_ORDER_JOIN = """
    LEFT JOIN LATERAL (
        SELECT id, offer_id, order_type, status, booking_reference, duffel_order_id,
               hold_expires_at, error_message, payment_gateway,
               total_amount, currency, revalidated_amount, revalidated_currency, created_at
        FROM flight_order_requests WHERE lead_id = l.id ORDER BY created_at DESC LIMIT 1
    ) f ON TRUE
"""

# The dashboard's own simplified status, folding together "a lead marked
# booked by hand" (no flight_order_requests row at all), a hotel/flight
# payment that cleared with no order step (hotels — see hotels/book's
# missing fulfillment), and a real Duffel order's own lifecycle state —
# so the list has one filterable column instead of three ambiguous ones.
_BOOKING_STATUS_EXPR = """
    CASE
        WHEN f.status = 'failed' THEN 'failed'
        WHEN f.status = 'on_hold' THEN 'on_hold'
        WHEN f.status = 'booked' THEN 'booked'
        WHEN l.payment_collected_by IS NOT NULL THEN 'booked'
        WHEN l.status = 'booked' THEN 'booked'
        ELSE 'pending'
    END
"""

_BOOKING_SELECT = f"""
    SELECT l.id, l.name, l.email, l.phone, l.source, l.agency_id, l.created_at, l.updated_at,
           l.booking_value_cents, l.booking_currency, l.commission_cents, l.payment_collected_by,
           l.stripe_checkout_session_id, l.payment_reference,
           f.id AS flight_order_id, f.offer_id, f.order_type, f.status AS flight_order_status,
           f.booking_reference, f.duffel_order_id, f.hold_expires_at, f.error_message,
           f.payment_gateway AS flight_payment_gateway,
           f.total_amount AS flight_total_amount, f.currency AS flight_currency,
           f.revalidated_amount, f.revalidated_currency,
           {_BOOKING_STATUS_EXPR} AS booking_status
    FROM leads l
    {_BOOKING_ORDER_JOIN}
"""


async def list_agency_bookings(
    agency_id: int, *, status: str | None = None, channel: str | None = None, q: str | None = None,
    limit: int = 50, offset: int = 0,
) -> tuple[list[dict], int]:
    conditions, values = ["l.agency_id = $1", _BOOKING_BASE_CONDITION], [agency_id]
    if status:
        values.append(status)
        conditions.append(f"{_BOOKING_STATUS_EXPR} = ${len(values)}")
    if channel:
        values.append(channel)
        conditions.append(f"l.source = ${len(values)}")
    if q:
        values.append(f"%{q.lower()}%")
        n = len(values)
        conditions.append(
            f"(lower(l.name) LIKE ${n} OR lower(COALESCE(l.email, '')) LIKE ${n} "
            f"OR COALESCE(l.phone, '') LIKE ${n} OR COALESCE(f.booking_reference, '') ILIKE ${n})"
        )
    where = " AND ".join(conditions)
    pool = get_pool()
    total = await pool.fetchval(f"SELECT count(*) FROM leads l {_BOOKING_ORDER_JOIN} WHERE {where}", *values)
    values.extend([limit, offset])
    rows = await pool.fetch(
        f"{_BOOKING_SELECT} WHERE {where} ORDER BY l.created_at DESC LIMIT ${len(values) - 1} OFFSET ${len(values)}",
        *values,
    )
    return _rows(rows), total


async def get_agency_booking(agency_id: int, lead_id: int) -> dict | None:
    return _row(await get_pool().fetchrow(
        f"{_BOOKING_SELECT} WHERE l.agency_id = $1 AND l.id = $2 AND {_BOOKING_BASE_CONDITION}",
        agency_id, lead_id,
    ))


async def list_all_bookings(
    *, agency_id: int | None = None, status: str | None = None, channel: str | None = None, q: str | None = None,
    limit: int = 50, offset: int = 0,
) -> tuple[list[dict], int]:
    """The super-admin's cross-tenant view — every real booking from every
    agency. Not tenant-scoped unless `agency_id` is explicitly given (the
    admin's own "filter by agency" control) — gated entirely by
    require_super_admin at the router layer, same convention as
    list_all_leads."""
    conditions, values = [_BOOKING_BASE_CONDITION], []
    if agency_id is not None:
        values.append(agency_id)
        conditions.append(f"l.agency_id = ${len(values)}")
    if status:
        values.append(status)
        conditions.append(f"{_BOOKING_STATUS_EXPR} = ${len(values)}")
    if channel:
        values.append(channel)
        conditions.append(f"l.source = ${len(values)}")
    if q:
        values.append(f"%{q.lower()}%")
        n = len(values)
        conditions.append(
            f"(lower(l.name) LIKE ${n} OR lower(COALESCE(l.email, '')) LIKE ${n} "
            f"OR COALESCE(l.phone, '') LIKE ${n} OR COALESCE(f.booking_reference, '') ILIKE ${n} OR lower(a.name) LIKE ${n})"
        )
    where = " AND ".join(conditions)
    pool = get_pool()
    total = await pool.fetchval(
        f"SELECT count(*) FROM leads l JOIN agencies a ON a.id = l.agency_id {_BOOKING_ORDER_JOIN} WHERE {where}", *values
    )
    values.extend([limit, offset])
    rows = await pool.fetch(
        f"""
        SELECT l.id, l.name, l.email, l.phone, l.source, l.agency_id, a.name AS agency_name, l.created_at, l.updated_at,
               l.booking_value_cents, l.booking_currency, l.commission_cents, l.payment_collected_by,
               l.stripe_checkout_session_id, l.payment_reference,
               f.id AS flight_order_id, f.offer_id, f.order_type, f.status AS flight_order_status,
               f.booking_reference, f.duffel_order_id, f.hold_expires_at, f.error_message,
               f.payment_gateway AS flight_payment_gateway,
               f.total_amount AS flight_total_amount, f.currency AS flight_currency,
               f.revalidated_amount, f.revalidated_currency,
               {_BOOKING_STATUS_EXPR} AS booking_status
        FROM leads l
        JOIN agencies a ON a.id = l.agency_id
        {_BOOKING_ORDER_JOIN}
        WHERE {where}
        ORDER BY l.created_at DESC LIMIT ${len(values) - 1} OFFSET ${len(values)}
        """,
        *values,
    )
    return _rows(rows), total


async def get_booking_financial_totals(*, agency_id: int | None = None) -> dict:
    """Grouped-by-currency totals for the financial-reporting panel
    (super-admin, or an agency's own bookings page) — never summed across
    currencies (see the task's own warning against adding different
    currencies together). One row per currency actually seen among
    bookings matching the scope. `*_commission_cents`/`platform_collected_cents`
    stay the legacy leads-table figures (manually-marked-booked leads, or
    bookings placed before the ledger existed); `ledger_*` columns are the
    new auditable source for real flight bookings — see
    get_booking_ledger_totals, merged in here by currency."""
    conditions = [_BOOKING_BASE_CONDITION]
    values: list = []
    if agency_id is not None:
        values.append(agency_id)
        conditions.append(f"l.agency_id = ${len(values)}")
    where = " AND ".join(conditions)
    rows = await get_pool().fetch(
        f"""
        SELECT COALESCE(l.booking_currency, 'USD') AS currency,
               count(*) AS booking_count,
               COALESCE(sum(l.booking_value_cents), 0) AS total_value_cents,
               COALESCE(sum(l.commission_cents), 0) AS total_commission_cents,
               COALESCE(sum(l.booking_value_cents) FILTER (WHERE l.payment_collected_by IS NOT NULL), 0) AS platform_collected_cents
        FROM leads l
        {_BOOKING_ORDER_JOIN}
        WHERE {where}
        GROUP BY COALESCE(l.booking_currency, 'USD')
        ORDER BY booking_count DESC
        """,
        *values,
    )
    by_currency = _rows(rows)
    ledger_by_currency = {row["currency"]: row for row in await get_booking_ledger_totals(agency_id=agency_id)}
    for row in by_currency:
        ledger = ledger_by_currency.get(row["currency"], {})
        row["ledger_provider_base_cents"] = ledger.get("provider_base_cents", 0)
        row["ledger_agency_markup_cents"] = ledger.get("agency_markup_cents", 0)
        row["ledger_platform_fee_cents"] = ledger.get("platform_fee_cents", 0)
    return {"by_currency": by_currency}


async def create_booking_ledger_entry(
    *, lead_id: int, agency_id: int, flight_order_request_id: int | None, channel: str, event_type: str,
    provider_base_amount: float, agency_markup_amount: float, platform_fee_amount: float, customer_facing_amount: float,
    currency: str, markup_bps: int, platform_fee_bps: int, payment_gateway: str | None = None,
    gateway_reference: str | None = None, reversed_entry_id: int | None = None,
) -> dict:
    """Appends one immutable ledger row — never edits or deletes an
    existing one. `event_type='earned'` is written only once a booking is
    genuinely confirmed (see booking_payments.create_duffel_order_if_pending's
    success path — not merely once payment clears); a later cancellation
    writes a separate `event_type='reversed'` row via `reversed_entry_id`
    rather than touching the original."""
    row = await get_pool().fetchrow(
        """
        INSERT INTO booking_ledger_entries
            (lead_id, agency_id, flight_order_request_id, channel, event_type, reversed_entry_id,
             provider_base_amount, agency_markup_amount, platform_fee_amount, customer_facing_amount,
             currency, markup_bps, platform_fee_bps, payment_gateway, gateway_reference)
        VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15)
        RETURNING *
        """,
        lead_id, agency_id, flight_order_request_id, channel, event_type, reversed_entry_id,
        provider_base_amount, agency_markup_amount, platform_fee_amount, customer_facing_amount,
        currency, markup_bps, platform_fee_bps, payment_gateway, gateway_reference,
    )
    return _row(row)


async def get_booking_ledger_totals(*, agency_id: int | None = None) -> list[dict]:
    """Net (earned minus reversed) totals grouped by currency — the
    auditable source of truth for a real flight booking's platform fee/
    agency markup, distinct from the legacy leads.commission_cents figure
    (which only exists for manually-marked-booked leads)."""
    conditions = []
    values: list = []
    if agency_id is not None:
        values.append(agency_id)
        conditions.append(f"agency_id = ${len(values)}")
    where = f"WHERE {' AND '.join(conditions)}" if conditions else ""
    rows = await get_pool().fetch(
        f"""
        SELECT currency,
               COALESCE(sum(provider_base_amount) FILTER (WHERE event_type = 'earned'), 0)
                   - COALESCE(sum(provider_base_amount) FILTER (WHERE event_type = 'reversed'), 0) AS provider_base,
               COALESCE(sum(agency_markup_amount) FILTER (WHERE event_type = 'earned'), 0)
                   - COALESCE(sum(agency_markup_amount) FILTER (WHERE event_type = 'reversed'), 0) AS agency_markup,
               COALESCE(sum(platform_fee_amount) FILTER (WHERE event_type = 'earned'), 0)
                   - COALESCE(sum(platform_fee_amount) FILTER (WHERE event_type = 'reversed'), 0) AS platform_fee
        FROM booking_ledger_entries
        {where}
        GROUP BY currency
        """,
        *values,
    )
    return [
        {
            "currency": r["currency"],
            "provider_base_cents": round(float(r["provider_base"]) * 100),
            "agency_markup_cents": round(float(r["agency_markup"]) * 100),
            "platform_fee_cents": round(float(r["platform_fee"]) * 100),
        }
        for r in rows
    ]


async def count_stale_leads(agency_id: int) -> int:
    """Leads sitting in an open pipeline stage 5+ days with no update — the
    "needs a human follow-up now" count for the leads page banner. Same
    staleness rule as _LEAD_SELECT's is_stale column, computed directly
    here so a page load doesn't need to fetch every lead just to count them."""
    return await get_pool().fetchval(
        """
        SELECT count(*) FROM leads
        WHERE agency_id = $1 AND status IN ('new', 'contacted', 'quoted')
          AND updated_at < now() - interval '5 days'
        """,
        agency_id,
    )


async def count_whatsapp_needs_reply(agency_id: int, idle_hours: int = 2) -> int:
    """A human agent took over this WhatsApp conversation (see
    set_whatsapp_conversation_takeover) and the customer's most recent
    message has gone unanswered for a while — the "you're expected to
    reply personally, and haven't" count, purely a dashboard nudge. The
    separate whatsapp_takeover_idle_hours below is what actually hands a
    conversation back to the AI (on the traveler's *next* message) once
    it's been idle long enough — see settings.whatsapp_takeover_auto_release_hours."""
    return await get_pool().fetchval(
        """
        SELECT count(*)
        FROM whatsapp_conversations wc
        JOIN LATERAL (
            SELECT role, created_at FROM messages WHERE thread_id = wc.thread_id ORDER BY created_at DESC LIMIT 1
        ) last_msg ON TRUE
        WHERE wc.agency_id = $1 AND wc.human_takeover
          AND last_msg.role = 'user'
          AND last_msg.created_at < now() - make_interval(hours => $2)
        """,
        agency_id, idle_hours,
    )


async def whatsapp_takeover_idle_minutes(conversation_id: int) -> float | None:
    """Minutes since the traveler's latest message in this conversation's
    thread, if that latest message is still unanswered (role 'user' with
    nothing from the AI or a human after it) — None if someone has already
    replied since (not idle) or the thread has no messages at all. Used to
    decide whether a human takeover has gone stale enough to automatically
    hand the conversation back to the AI (see routers/whatsapp.py)."""
    row = await get_pool().fetchrow(
        """
        SELECT role, created_at FROM messages
        WHERE thread_id = (SELECT thread_id FROM whatsapp_conversations WHERE id = $1)
        ORDER BY created_at DESC LIMIT 1
        """,
        conversation_id,
    )
    if row is None or row["role"] != "user":
        return None
    return (datetime.now(timezone.utc) - row["created_at"]).total_seconds() / 60


_AGENT_SESSION_REPLY = """
    SELECT max(m.created_at) FROM messages m
    WHERE m.thread_id = wc.thread_id AND m.metadata->>'sent_by' = 'agent'
      AND m.created_at >= wc.human_takeover_at - interval '30 seconds'
"""


async def whatsapp_agent_idle_minutes(conversation_id: int) -> float | None:
    """Minutes since a human agent last wrote in this conversation during the
    CURRENT takeover (each agent reply renews the takeover). None when no agent
    has replied this session, e.g. the AI handed it over and nobody has answered
    yet. This is what lets the AI take a chat back after an agent has gone quiet."""
    last = await get_pool().fetchval(
        f"SELECT ({_AGENT_SESSION_REPLY}) FROM whatsapp_conversations wc WHERE wc.id = $1", conversation_id,
    )
    return None if last is None else (datetime.now(timezone.utc) - last).total_seconds() / 60


async def list_agent_inactive_takeovers(idle_minutes: int) -> list[dict]:
    """Conversations in human takeover where an agent DID reply but has been silent
    for at least idle_minutes. Fed to the sweep, which hands them back to the AI and
    answers the customer if their latest message is still unanswered."""
    wa_conv_cols = ", ".join(f"wc.{c}" for c in _WA_CONV_COLUMNS.split(", "))
    rows = await get_pool().fetch(
        f"""
        SELECT {wa_conv_cols}, ch.phone_number_id, ch.access_token_encrypted,
               last_msg.role AS last_message_role, last_msg.content AS last_message_content
        FROM whatsapp_conversations wc
        JOIN agency_whatsapp_channels ch ON ch.agency_id = wc.agency_id AND ch.is_active
        JOIN LATERAL (
            SELECT role, content FROM messages WHERE thread_id = wc.thread_id ORDER BY created_at DESC LIMIT 1
        ) last_msg ON TRUE
        WHERE wc.human_takeover AND NOT wc.awaiting_custom_proposal
          AND ({_AGENT_SESSION_REPLY}) < now() - make_interval(mins => $1)
        """,
        idle_minutes,
    )
    return [dict(r) for r in rows]


async def record_whatsapp_conversation_event(
    agency_id: int, conversation_id: int, kind: str, from_value, to_value, reason, actor: str,
) -> None:
    async with get_pool().acquire() as conn:
        await _log_conversation_event(conn, conversation_id, agency_id, kind, from_value, to_value, reason, actor)


async def list_stale_whatsapp_takeovers(idle_minutes: int) -> list[dict]:
    """Every conversation, across every agency, currently in human_takeover
    where the traveler's latest message has gone unanswered for at least
    idle_minutes — fed to the periodic background sweep (see
    app.platform.whatsapp_takeover_sweeper) that proactively hands a
    forgotten conversation back to the AI even if the traveler never sends
    a follow-up message themselves. Joined with the agency's active
    WhatsApp channel (needed to actually send a reply) and the stale
    message's own text (what the AI replies to)."""
    wa_conv_cols = ", ".join(f"wc.{c}" for c in _WA_CONV_COLUMNS.split(", "))
    rows = await get_pool().fetch(
        f"""
        SELECT {wa_conv_cols}, ch.phone_number_id, ch.access_token_encrypted,
               last_msg.content AS last_message_content
        FROM whatsapp_conversations wc
        JOIN agency_whatsapp_channels ch ON ch.agency_id = wc.agency_id AND ch.is_active
        JOIN LATERAL (
            SELECT role, content, created_at FROM messages WHERE thread_id = wc.thread_id ORDER BY created_at DESC LIMIT 1
        ) last_msg ON TRUE
        WHERE wc.human_takeover AND NOT wc.awaiting_custom_proposal
          AND last_msg.role = 'user'
          AND last_msg.created_at < now() - make_interval(mins => $1)
        """,
        idle_minutes,
    )
    return [dict(r) for r in rows]


async def list_stale_custom_proposal_requests(idle_minutes: int) -> list[dict]:
    """Every conversation where a traveler asked for a custom proposal and
    was handed to a human agent, but no genuine agent reply (a message
    tagged sent_by=agent — see routers/agency.reply_to_whatsapp_lead) has
    arrived since, for at least idle_minutes. Deliberately NOT based on
    "the traveler's last message is unanswered" like
    list_stale_whatsapp_takeovers — the AI's own "an agent will be with you
    shortly" confirmation already counts as a reply by that measure, even
    though no human has actually done anything yet. Fed to the same
    periodic sweep, which then generates and sends a real proposal instead
    of just handing the conversation back to generic AI chat."""
    wa_conv_cols = ", ".join(f"wc.{c}" for c in _WA_CONV_COLUMNS.split(", "))
    rows = await get_pool().fetch(
        f"""
        SELECT {wa_conv_cols}, ch.phone_number_id, ch.access_token_encrypted
        FROM whatsapp_conversations wc
        JOIN agency_whatsapp_channels ch ON ch.agency_id = wc.agency_id AND ch.is_active
        WHERE wc.human_takeover AND wc.awaiting_custom_proposal
          AND wc.human_takeover_at IS NOT NULL
          AND wc.human_takeover_at < now() - make_interval(mins => $1)
          AND NOT EXISTS (
              SELECT 1 FROM messages m
              WHERE m.thread_id = wc.thread_id
                AND m.created_at > wc.human_takeover_at
                AND m.metadata->>'sent_by' = 'agent'
          )
        """,
        idle_minutes,
    )
    return [dict(r) for r in rows]


async def list_abandoned_whatsapp_conversations(idle_minutes: int, max_age_days: int) -> list[dict]:
    """Every conversation where the AI's own last reply has gone
    completely unanswered for at least idle_minutes — unlike
    list_stale_whatsapp_takeovers (a human-handoff conversation stuck
    waiting on a person), this is a traveler who simply stopped
    responding to a normal AI turn, with no pending gate of any kind
    (menu, email ask, custom proposal, feedback, etc. — those have their
    own specific follow-up logic and are deliberately excluded here so
    this doesn't talk over a flow mid-step). Fed to the periodic sweep
    (see routers/whatsapp.run_whatsapp_abandonment_sweep), which sends
    one gentle "still there?" nudge — never more than once per idle
    period (abandonment_nudge_sent_at tracks that against the stale
    message's own timestamp), and never for a conversation quieter than
    max_age_days, so turning this feature on doesn't suddenly resurrect
    months-old abandoned threads in one go."""
    wa_conv_cols = ", ".join(f"wc.{c}" for c in _WA_CONV_COLUMNS.split(", "))
    rows = await get_pool().fetch(
        f"""
        SELECT {wa_conv_cols}, ch.phone_number_id, ch.access_token_encrypted
        FROM whatsapp_conversations wc
        JOIN agency_whatsapp_channels ch ON ch.agency_id = wc.agency_id AND ch.is_active
        JOIN LATERAL (
            SELECT role, created_at FROM messages WHERE thread_id = wc.thread_id ORDER BY created_at DESC LIMIT 1
        ) last_msg ON TRUE
        WHERE NOT wc.human_takeover AND NOT wc.menu_pending AND NOT wc.awaiting_email
          AND NOT wc.booking_offer_pending AND NOT wc.itinerary_review_pending
          AND NOT wc.awaiting_reference AND NOT wc.awaiting_packages_destination
          AND NOT wc.awaiting_custom_proposal AND NOT wc.awaiting_proposal_selection
          AND NOT wc.awaiting_feedback
          AND last_msg.role = 'assistant'
          -- consent and lifecycle: never nudge someone who opted out, said goodbye,
          -- or paused — and only inside WhatsApp's 24-hour customer-service window,
          -- outside which a free-form message is rejected (a template would be needed).
          AND NOT wc.marketing_opt_out AND wc.lifecycle = 'active'
          AND wc.last_inbound_at > now() - interval '23 hours'
          AND last_msg.created_at < now() - make_interval(mins => $1)
          AND last_msg.created_at > now() - make_interval(days => $2)
          AND (wc.abandonment_nudge_sent_at IS NULL OR wc.abandonment_nudge_sent_at < last_msg.created_at)
        """,
        idle_minutes, max_age_days,
    )
    return [dict(r) for r in rows]


async def mark_whatsapp_abandonment_nudge_sent(conversation_id: int) -> None:
    await get_pool().execute(
        "UPDATE whatsapp_conversations SET abandonment_nudge_sent_at = now() WHERE id = $1", conversation_id
    )


async def get_agency_lead(agency_id: int, lead_id: int) -> dict | None:
    pool = get_pool()
    lead = await pool.fetchrow(f"{_LEAD_SELECT} WHERE l.id = $1 AND l.agency_id = $2", lead_id, agency_id)
    if lead is None:
        return None
    plans = await pool.fetch(
        """
        SELECT id, thread_id, query, trip_request, itinerary, status, pdf_url, created_at, completed_at
        FROM trip_searches WHERE lead_id = $1 ORDER BY created_at DESC
        """,
        lead_id,
    )
    return {**_annotate_lead(dict(lead)), "plans": _rows(plans)}


async def update_agency_lead(
    agency_id: int, lead_id: int, *,
    status: str | None = None, notes: str | None = None, phone: str | None = None,
    booking_value_cents: int | None = None, commission_cents: int | None = None,
    booking_currency: str = "USD",
) -> dict | None:
    """`commission_cents` is pre-computed by the caller (from
    settings.booking_commission_bps) rather than looked up here, matching
    record_billable_event's convention of taking cost as a parameter — repo
    stays config-agnostic. A commission invoice is only ever created the
    first time a booking value lands on this lead (commission_invoice_id
    still NULL); a later edit (status, notes, or resubmitting the same
    booking value) updates the row without billing again."""
    if status is not None and status not in _LEAD_STATUSES:
        raise ValueError("invalid lead status")
    lead = await get_agency_lead(agency_id, lead_id)
    if lead is None:
        return None

    fields: dict[str, Any] = {}
    if status is not None:
        fields["status"] = status
    if notes is not None:
        fields["notes"] = notes
    if phone is not None:
        fields["phone"] = phone

    create_commission = (
        booking_value_cents is not None
        and commission_cents is not None
        and commission_cents > 0
        and lead["commission_invoice_id"] is None
    )
    if not fields and not create_commission:
        return lead

    pool = get_pool()
    async with pool.acquire() as conn:
        async with conn.transaction():
            if create_commission:
                dest = f" ({lead['last_destination']})" if lead.get("last_destination") else ""
                invoice_id = await conn.fetchval(
                    """
                    INSERT INTO invoices (agency_id, plan_id, description, amount_cents, currency, credits, source)
                    VALUES ($1, NULL, $2, $3, $4, 0, 'admin') RETURNING id
                    """,
                    agency_id, f"Booking commission — {lead['name']}{dest}", commission_cents, booking_currency,
                )
                fields["booking_value_cents"] = booking_value_cents
                fields["booking_currency"] = booking_currency
                fields["commission_cents"] = commission_cents
                fields["commission_invoice_id"] = invoice_id
            set_sql, values = _build_update(
                "leads",
                {"status", "notes", "phone", "booking_value_cents", "booking_currency", "commission_cents", "commission_invoice_id"},
                fields,
            )
            values.extend([lead_id, agency_id])
            await conn.execute(
                f"UPDATE leads SET {set_sql}, updated_at = now() WHERE id = ${len(values) - 1} AND agency_id = ${len(values)}",
                *values,
            )
    return await get_agency_lead(agency_id, lead_id)


# --- WhatsApp channel ------------------------------------------------------

_WA_CHANNEL_SELECT = """
    SELECT id, agency_id, phone_number_id, waba_id, display_phone_number,
           access_token_encrypted, app_secret_encrypted, is_active, created_at, updated_at,
           outreach_template_name, outreach_template_lang, outreach_template_body
    FROM agency_whatsapp_channels
"""


def _wa_channel_agency_key(agency_id: int) -> str:
    return f"wa_channel:agency:{agency_id}"


def _wa_channel_phone_key(phone_number_id: str) -> str:
    return f"wa_channel:phone:{phone_number_id}"


async def get_whatsapp_channel_by_agency(agency_id: int) -> dict | None:
    key = _wa_channel_agency_key(agency_id)
    cached = await cache.get_json(key)
    if cached is not None:
        return cached
    row = _row(await get_pool().fetchrow(f"{_WA_CHANNEL_SELECT} WHERE agency_id = $1", agency_id))
    if row is not None:
        await cache.set_json(key, row)
    return row


async def get_whatsapp_channel_by_phone_number_id(phone_number_id: str) -> dict | None:
    """Only an active channel — a disconnected/paused number silently
    stops receiving AI replies rather than erroring, mirroring how a
    suspended agency's widget behaves elsewhere in this app. The single
    busiest cache lookup in the app — every inbound WhatsApp message hits
    this before anything else (see routers/whatsapp.py)."""
    key = _wa_channel_phone_key(phone_number_id)
    cached = await cache.get_json(key)
    if cached is not None:
        return cached
    row = _row(await get_pool().fetchrow(
        f"{_WA_CHANNEL_SELECT} WHERE phone_number_id = $1 AND is_active", phone_number_id
    ))
    if row is not None:
        await cache.set_json(key, row)
    return row


async def invalidate_whatsapp_channel_cache(agency_id: int, phone_number_id: str | None = None) -> None:
    keys = [_wa_channel_agency_key(agency_id)]
    if phone_number_id:
        keys.append(_wa_channel_phone_key(phone_number_id))
    await cache.delete(*keys)


async def upsert_whatsapp_channel(
    agency_id: int, *, phone_number_id: str, access_token_encrypted: str,
    waba_id: str | None = None, display_phone_number: str | None = None,
    app_secret_encrypted: str | None = None,
) -> dict:
    """One channel per agency — (re)connecting replaces the previous
    number/token outright rather than requiring an explicit disconnect
    first, since there's no meaningful reason for an agency to run two."""
    row = await get_pool().fetchrow(
        """
        INSERT INTO agency_whatsapp_channels
            (agency_id, phone_number_id, waba_id, display_phone_number, access_token_encrypted, app_secret_encrypted)
        VALUES ($1, $2, $3, $4, $5, $6)
        ON CONFLICT (agency_id) DO UPDATE SET
            phone_number_id = EXCLUDED.phone_number_id,
            waba_id = EXCLUDED.waba_id,
            display_phone_number = EXCLUDED.display_phone_number,
            access_token_encrypted = EXCLUDED.access_token_encrypted,
            app_secret_encrypted = EXCLUDED.app_secret_encrypted,
            is_active = TRUE,
            updated_at = now()
        RETURNING id
        """,
        agency_id, phone_number_id, waba_id, display_phone_number, access_token_encrypted, app_secret_encrypted,
    )
    if row is None:
        return None
    # Invalidate both the new phone_number_id (the row we just wrote) and
    # whatever number was cached before this upsert, in case this is a
    # reconnect to a different number — otherwise the old number would
    # keep resolving to this channel's cached row until its TTL expires.
    previous = await cache.get_json(_wa_channel_agency_key(agency_id))
    await invalidate_whatsapp_channel_cache(agency_id, phone_number_id)
    if previous and previous.get("phone_number_id") and previous["phone_number_id"] != phone_number_id:
        await cache.delete(_wa_channel_phone_key(previous["phone_number_id"]))
    return await get_whatsapp_channel_by_agency(agency_id)


async def set_whatsapp_channel_active(agency_id: int, is_active: bool) -> dict | None:
    row = await get_pool().fetchrow(
        "UPDATE agency_whatsapp_channels SET is_active = $1, updated_at = now() WHERE agency_id = $2 RETURNING id",
        is_active, agency_id,
    )
    if row is None:
        return None
    existing = await get_whatsapp_channel_by_agency(agency_id)
    await invalidate_whatsapp_channel_cache(agency_id, existing.get("phone_number_id") if existing else None)
    return await get_whatsapp_channel_by_agency(agency_id)


async def delete_whatsapp_channel(agency_id: int) -> bool:
    existing = await get_whatsapp_channel_by_agency(agency_id)
    result = await get_pool().execute("DELETE FROM agency_whatsapp_channels WHERE agency_id = $1", agency_id)
    await invalidate_whatsapp_channel_cache(agency_id, existing.get("phone_number_id") if existing else None)
    return result != "DELETE 0"


def public_whatsapp_channel(channel: dict | None) -> dict | None:
    """Never echoes access_token_encrypted or app_secret_encrypted back to
    the browser — whoever connected it (the agency itself, or the platform
    admin on its behalf) has no legitimate reason to read them back out
    through either API."""
    if channel is None:
        return None
    return {
        "phone_number_id": channel["phone_number_id"],
        "waba_id": channel["waba_id"],
        "display_phone_number": channel["display_phone_number"],
        "is_active": channel["is_active"],
        "has_app_secret": channel["app_secret_encrypted"] is not None,
        "outreach_template_name": channel.get("outreach_template_name"),
        "outreach_template_lang": channel.get("outreach_template_lang") or "en",
        "outreach_template_body": channel.get("outreach_template_body"),
        "created_at": channel["created_at"],
        "updated_at": channel["updated_at"],
    }


# --- WhatsApp setup requests -------------------------------------------------

_WA_REQUEST_SELECT = """
    SELECT r.id, r.agency_id, a.name AS agency_name, r.note, r.status, r.created_at, r.resolved_at
    FROM whatsapp_setup_requests r JOIN agencies a ON a.id = r.agency_id
"""


async def create_whatsapp_setup_request(agency_id: int, note: str | None) -> dict:
    """Idempotent like billing/checkout's "reuse the existing pending one"
    behavior — an agency clicking the request button twice shouldn't queue
    two requests; the unique index (one pending per agency) is the actual
    backstop against a race, this just makes the common case not error.
    The returned dict carries `is_new` (mirroring upsert_lead's contract)
    so a caller can notify the platform team once per actual new request,
    not again every time an agency re-clicks an already-pending one."""
    pool = get_pool()
    try:
        row_id = await pool.fetchval(
            "INSERT INTO whatsapp_setup_requests (agency_id, note) VALUES ($1, $2) RETURNING id",
            agency_id, note,
        )
    except asyncpg.UniqueViolationError:
        existing = await get_pending_whatsapp_request(agency_id)
        if existing is not None:
            return {**existing, "is_new": False}
        raise  # extremely unlikely: resolved between the insert failing and this read
    row = _row(await pool.fetchrow(f"{_WA_REQUEST_SELECT} WHERE r.id = $1", row_id))
    return {**row, "is_new": True}


async def get_pending_whatsapp_request(agency_id: int) -> dict | None:
    return _row(await get_pool().fetchrow(
        f"{_WA_REQUEST_SELECT} WHERE r.agency_id = $1 AND r.status = 'pending'", agency_id
    ))


async def list_pending_whatsapp_requests() -> list[dict]:
    return _rows(await get_pool().fetch(f"{_WA_REQUEST_SELECT} WHERE r.status = 'pending' ORDER BY r.created_at ASC"))


async def resolve_whatsapp_setup_request(agency_id: int, status: str) -> None:
    await get_pool().execute(
        """
        UPDATE whatsapp_setup_requests SET status = $1, resolved_at = now()
        WHERE agency_id = $2 AND status = 'pending'
        """,
        status, agency_id,
    )


# --- WhatsApp conversations -------------------------------------------------

_WA_CONV_COLUMNS = (
    "id, agency_id, wa_id, thread_id, lead_id, contact_name, human_takeover, human_takeover_at, menu_pending, "
    "awaiting_email, email_asked, pending_ai_message, booking_offer_pending, itinerary_review_pending, "
    "awaiting_reference, awaiting_packages_destination, awaiting_custom_proposal, "
    "awaiting_proposal_selection, pending_proposals, awaiting_feedback, feedback_requested, "
    "abandonment_nudge_sent_at, last_inbound_at, last_read_at, created_at, style_stage, "
    "handoff_summary, handoff_reason, failure_count, booking_stage, booking_stage_at, language, "
    "lifecycle, marketing_opt_out, assigned_user_id"
)


async def get_whatsapp_conversation(agency_id: int, wa_id: str) -> dict | None:
    return _row(await get_pool().fetchrow(
        f"SELECT {_WA_CONV_COLUMNS} FROM whatsapp_conversations WHERE agency_id = $1 AND wa_id = $2",
        agency_id, wa_id,
    ))


async def get_whatsapp_conversation_by_lead(agency_id: int, lead_id: int) -> dict | None:
    return _row(await get_pool().fetchrow(
        f"SELECT {_WA_CONV_COLUMNS} FROM whatsapp_conversations WHERE agency_id = $1 AND lead_id = $2",
        agency_id, lead_id,
    ))


async def update_whatsapp_conversation_wa_id(conversation_id: int, wa_id: str) -> dict | None:
    """Re-points an existing conversation at a corrected `wa_id` — used when
    an agency fixes a lead's phone number after it was originally captured
    without a country code (see update_lead in routers/agency.py): the
    conversation row from the earlier, broken number would otherwise be
    reused forever since _ensure_whatsapp_conversation is idempotent per
    lead."""
    row = await get_pool().fetchrow(
        f"UPDATE whatsapp_conversations SET wa_id = $1 WHERE id = $2 RETURNING {_WA_CONV_COLUMNS}",
        wa_id, conversation_id,
    )
    return _row(row)


async def create_whatsapp_conversation(
    agency_id: int, wa_id: str, thread_id, lead_id: int | None, contact_name: str | None,
    menu_pending: bool = False,
) -> dict:
    row = await get_pool().fetchrow(
        f"""
        INSERT INTO whatsapp_conversations (agency_id, wa_id, thread_id, lead_id, contact_name, menu_pending)
        VALUES ($1, $2, $3, $4, $5, $6)
        ON CONFLICT (agency_id, wa_id) DO UPDATE SET last_inbound_at = now(), feedback_due_at = NULL
        RETURNING {_WA_CONV_COLUMNS}
        """,
        agency_id, wa_id, thread_id, lead_id, contact_name, menu_pending,
    )
    return _row(row)


async def set_whatsapp_outreach_template(agency_id: int, name: str | None, language: str, body: str | None) -> bool:
    row = await get_pool().fetchrow(
        "UPDATE agency_whatsapp_channels SET outreach_template_name = $2, outreach_template_lang = $3, "
        "outreach_template_body = $4, updated_at = now() WHERE agency_id = $1 RETURNING phone_number_id",
        agency_id, name, language, body,
    )
    if row is None:
        return False
    await invalidate_whatsapp_channel_cache(agency_id, row["phone_number_id"])
    return True


async def whatsapp_last_customer_message_at(thread_id):
    """When the customer last wrote — what WhatsApp's 24-hour reply window runs from."""
    return await get_pool().fetchval("SELECT max(created_at) FROM messages WHERE thread_id = $1 AND role = 'user'", thread_id)


async def mark_whatsapp_conversation_never_wrote(conversation_id: int) -> None:
    """A conversation the agency started: the customer hasn't written, so no 'active now' and no window."""
    await get_pool().execute("UPDATE whatsapp_conversations SET last_inbound_at = 'epoch' WHERE id = $1", conversation_id)


async def touch_whatsapp_conversation(conversation_id: int) -> None:
    await get_pool().execute(
        "UPDATE whatsapp_conversations SET last_inbound_at = now(), feedback_due_at = NULL WHERE id = $1", conversation_id
    )


async def mark_whatsapp_conversation_read(agency_id: int, lead_id: int) -> None:
    """Called whenever an agency actually opens a lead's WhatsApp panel —
    clears the per-lead "new message" badge on the Leads list (see
    _LEAD_SELECT's whatsapp_unread column) without touching anything else
    about the conversation (not a takeover, doesn't affect the AI)."""
    await get_pool().execute(
        "UPDATE whatsapp_conversations SET last_read_at = now() WHERE agency_id = $1 AND lead_id = $2",
        agency_id, lead_id,
    )


_INBOX_FILTERS = {"all", "unread", "open", "handoff", "closed", "follow_up", "mine"}


async def list_whatsapp_inbox(
    agency_id: int, *, q: str | None = None, filter: str = "all", limit: int = 50,
    before_at=None, before_id: int | None = None, user_id: int | None = None,
) -> list[dict]:
    """One row per WhatsApp customer of THIS agency, newest activity first:
    identity, last message preview, unread count, lead status, lifecycle and
    latest TRP reference. Scoped by agency_id in SQL. Paged with a keyset
    cursor (before_at + before_id = the last row already shown), so a page
    costs the same however deep it is and nothing is skipped or repeated when
    new messages arrive in between."""
    if filter not in _INBOX_FILTERS:
        filter = "all"
    where, args = ["wc.agency_id = $1"], [agency_id]

    def add(value) -> str:
        args.append(value)
        return f"${len(args)}"

    if q and q.strip():
        p = add(f"%{q.strip().lower()}%")
        where.append(
            f"(lower(COALESCE(wc.contact_name, l.name, '')) LIKE {p} OR wc.wa_id LIKE {p} "
            f"OR lower(COALESCE(l.email, '')) LIKE {p} OR lower(COALESCE(ts.public_ref, '')) LIKE {p})"
        )
    if filter == "unread":
        where.append("COALESCE(un.n, 0) > 0")
    elif filter == "handoff":
        where.append("wc.human_takeover")
    elif filter == "open":
        where.append("COALESCE(l.status, 'new') IN ('new', 'contacted', 'quoted') AND wc.lifecycle <> 'closed'")
    elif filter == "closed":
        where.append("(l.status IN ('booked', 'lost') OR wc.lifecycle = 'closed')")
    elif filter == "follow_up":
        where.append("wc.lifecycle IN ('follow_up_required', 'paused') AND COALESCE(l.status, 'new') NOT IN ('booked', 'lost')")
    elif filter == "mine":
        where.append(f"wc.assigned_user_id = {add(user_id)}")
    if before_at is not None and before_id is not None:
        pa, pi = add(before_at), add(before_id)
        where.append(f"(COALESCE(lm.created_at, wc.last_inbound_at), wc.id) < ({pa}::timestamptz, {pi}::bigint)")
    pl = add(max(1, min(limit, 100)))
    rows = await get_pool().fetch(
        f"""
        SELECT wc.id, wc.lead_id, wc.wa_id, COALESCE(wc.contact_name, l.name) AS name, l.email,
               COALESCE(l.status, 'new') AS lead_status, wc.human_takeover,
               wc.lifecycle, wc.lifecycle_reason, wc.follow_up_due_at, wc.marketing_opt_out, wc.assigned_user_id,
               wc.last_inbound_at,
               lm.content AS last_content, lm.role AS last_role,
               COALESCE(lm.created_at, wc.last_inbound_at) AS last_at,
               COALESCE(un.n, 0) AS unread_count, ts.public_ref AS trip_ref
        FROM whatsapp_conversations wc
        LEFT JOIN leads l ON l.id = wc.lead_id
        LEFT JOIN LATERAL (
            SELECT content, role, created_at FROM messages m WHERE m.thread_id = wc.thread_id
            ORDER BY created_at DESC, id DESC LIMIT 1
        ) lm ON TRUE
        LEFT JOIN LATERAL (
            SELECT count(*) AS n FROM messages m
            WHERE m.thread_id = wc.thread_id AND m.role = 'user' AND m.created_at > wc.last_read_at
        ) un ON TRUE
        LEFT JOIN LATERAL (
            SELECT public_ref FROM trip_searches t
            WHERE t.thread_id = wc.thread_id AND t.public_ref IS NOT NULL ORDER BY t.id DESC LIMIT 1
        ) ts ON TRUE
        WHERE {' AND '.join(where)}
        ORDER BY COALESCE(lm.created_at, wc.last_inbound_at) DESC, wc.id DESC
        LIMIT {pl}
        """,
        *args,
    )
    return [dict(r) for r in rows]


_LIFECYCLES = {"active", "paused", "closed", "follow_up_required"}


async def _log_conversation_event(conn, conversation_id: int, agency_id: int, kind: str, from_value, to_value, reason, actor: str) -> None:
    await conn.execute(
        "INSERT INTO whatsapp_conversation_events (conversation_id, agency_id, kind, from_value, to_value, reason, actor) "
        "VALUES ($1, $2, $3, $4, $5, $6, $7)",
        conversation_id, agency_id, kind, from_value, to_value, reason, actor,
    )


async def set_whatsapp_lifecycle(
    agency_id: int, conversation_id: int, state: str, *, reason: str, actor: str,
    follow_up_delay_hours: int | None = None, intent: str | None = None,
) -> bool:
    """Moves a conversation to a lifecycle state and records why and who. Returns
    False (and writes nothing) if it is already there or doesn't belong to the agency.
    follow_up_required stamps a due time; it never sends anything by itself."""
    if state not in _LIFECYCLES:
        raise ValueError(f"unknown lifecycle: {state}")
    async with get_pool().acquire() as conn:
        async with conn.transaction():
            current = await conn.fetchrow(
                "SELECT lifecycle FROM whatsapp_conversations WHERE id = $1 AND agency_id = $2 FOR UPDATE",
                conversation_id, agency_id,
            )
            if current is None or current["lifecycle"] == state:
                if current is not None and intent:
                    await conn.execute("UPDATE whatsapp_conversations SET last_intent = $2 WHERE id = $1", conversation_id, intent)
                return False
            await conn.execute(
                """
                UPDATE whatsapp_conversations
                SET lifecycle = $2, lifecycle_reason = $3, lifecycle_at = now(),
                    follow_up_due_at = CASE WHEN $2 = 'follow_up_required' THEN now() + make_interval(hours => $4) ELSE NULL END,
                    last_intent = COALESCE($5, last_intent)
                WHERE id = $1
                """,
                conversation_id, state, reason, follow_up_delay_hours or 24, intent,
            )
            await _log_conversation_event(conn, conversation_id, agency_id, "lifecycle", current["lifecycle"], state, reason, actor)
    return True


async def set_whatsapp_marketing_opt_out(agency_id: int, conversation_id: int, opted_out: bool, *, reason: str, actor: str) -> bool:
    async with get_pool().acquire() as conn:
        async with conn.transaction():
            current = await conn.fetchrow(
                "SELECT marketing_opt_out FROM whatsapp_conversations WHERE id = $1 AND agency_id = $2 FOR UPDATE",
                conversation_id, agency_id,
            )
            if current is None or current["marketing_opt_out"] == opted_out:
                return False
            await conn.execute(
                "UPDATE whatsapp_conversations SET marketing_opt_out = $2, "
                "follow_up_due_at = CASE WHEN $2 THEN NULL ELSE follow_up_due_at END WHERE id = $1",
                conversation_id, opted_out,
            )
            await _log_conversation_event(
                conn, conversation_id, agency_id, "opt_out" if opted_out else "opt_in",
                str(current["marketing_opt_out"]), str(opted_out), reason, actor,
            )
    return True


async def assign_whatsapp_conversation(agency_id: int, conversation_id: int, user_id: int | None, *, actor: str) -> bool:
    """Assigns to (or clears) a member of THIS agency. An id from another
    agency can never be stored."""
    async with get_pool().acquire() as conn:
        async with conn.transaction():
            current = await conn.fetchrow(
                "SELECT assigned_user_id FROM whatsapp_conversations WHERE id = $1 AND agency_id = $2 FOR UPDATE",
                conversation_id, agency_id,
            )
            if current is None:
                return False
            if user_id is not None and not await conn.fetchval(
                "SELECT 1 FROM users WHERE id = $1 AND agency_id = $2", user_id, agency_id
            ):
                return False
            await conn.execute("UPDATE whatsapp_conversations SET assigned_user_id = $2 WHERE id = $1", conversation_id, user_id)
            await _log_conversation_event(
                conn, conversation_id, agency_id, "assignment", str(current["assigned_user_id"]), str(user_id), None, actor,
            )
    return True


async def list_whatsapp_conversation_events(agency_id: int, conversation_id: int, limit: int = 50) -> list[dict]:
    rows = await get_pool().fetch(
        "SELECT kind, from_value, to_value, reason, actor, created_at FROM whatsapp_conversation_events "
        "WHERE conversation_id = $1 AND agency_id = $2 ORDER BY id DESC LIMIT $3",
        conversation_id, agency_id, max(1, min(limit, 200)),
    )
    return [dict(r) for r in rows]


async def record_whatsapp_outbound(wamid: str, phone_number_id: str, wa_id: str) -> None:
    await get_pool().execute(
        "INSERT INTO whatsapp_outbound (wamid, phone_number_id, wa_id) VALUES ($1, $2, $3) ON CONFLICT DO NOTHING",
        wamid, phone_number_id, wa_id,
    )


async def record_whatsapp_outbound_message(
    wamid: str, phone_number_id: str, wa_id: str, *, agency_id: int | None, thread_id, kind: str, body: str,
) -> None:
    """What the platform actually sent (see wa_outbox). Idempotent on the wamid; fills in the content of a row an
    older code path logged without it."""
    await get_pool().execute(
        """
        INSERT INTO whatsapp_outbound (wamid, phone_number_id, wa_id, agency_id, thread_id, kind, body)
        VALUES ($1, $2, $3, $4, $5, $6, $7)
        ON CONFLICT (wamid) DO UPDATE SET
            agency_id = COALESCE(whatsapp_outbound.agency_id, EXCLUDED.agency_id),
            thread_id = COALESCE(whatsapp_outbound.thread_id, EXCLUDED.thread_id),
            kind = COALESCE(whatsapp_outbound.kind, EXCLUDED.kind),
            body = COALESCE(whatsapp_outbound.body, EXCLUDED.body)
        """,
        wamid, phone_number_id, wa_id, agency_id, thread_id, kind, body,
    )


async def update_whatsapp_outbound_status(wamid: str, status: str) -> None:
    """Furthest receipt wins (sent < delivered < read); a failure is not a receipt for the watermark."""
    if status == "failed":
        await get_pool().execute("UPDATE whatsapp_outbound SET status = 'failed' WHERE wamid = $1 AND status <> 'read'", wamid)
        return
    if status not in ("sent", "delivered", "read"):
        return
    await get_pool().execute(
        """
        UPDATE whatsapp_outbound SET status = $2
        WHERE wamid = $1
          AND (CASE $2 WHEN 'sent' THEN 1 WHEN 'delivered' THEN 2 ELSE 3 END)
            > (CASE status WHEN 'sent' THEN 1 WHEN 'delivered' THEN 2 ELSE 3 END)
        """,
        wamid, status,
    )


async def whatsapp_receipt_watermarks(agency_id: int, wa_id: str) -> dict:
    """When the customer's phone last confirmed receiving / reading what we sent. Receipts
    are per message, but a read of a later message means the earlier ones were seen, so
    everything sent at or before these times is delivered / read."""
    row = await get_pool().fetchrow(
        """
        SELECT max(o.sent_at) FILTER (WHERE o.status IN ('delivered', 'read')) AS delivered_through,
               max(o.sent_at) FILTER (WHERE o.status = 'read') AS read_through
        FROM whatsapp_outbound o
        JOIN agency_whatsapp_channels ch ON ch.phone_number_id = o.phone_number_id AND ch.agency_id = $1
        WHERE o.wa_id = $2
        """,
        agency_id, wa_id,
    )
    return {"delivered_through": row["delivered_through"], "read_through": row["read_through"]}


async def get_whatsapp_inbox_profile(agency_id: int, conversation_id: int) -> dict | None:
    """Everything the agency knows about this customer, for the profile tab."""
    pool = get_pool()
    row = await pool.fetchrow(
        """
        SELECT wc.id, wc.wa_id, wc.thread_id, wc.created_at AS first_contact_at, wc.last_inbound_at, wc.language,
               wc.marketing_opt_out, wc.assigned_user_id, COALESCE(wc.contact_name, l.name) AS name, l.email, l.phone,
               l.source, l.created_at AS lead_since, COALESCE(l.status, 'new') AS lead_status, l.notes,
               u.full_name AS assigned_to
        FROM whatsapp_conversations wc
        LEFT JOIN leads l ON l.id = wc.lead_id
        LEFT JOIN users u ON u.id = wc.assigned_user_id
        WHERE wc.id = $1 AND wc.agency_id = $2
        """,
        conversation_id, agency_id,
    )
    if row is None:
        return None
    out = dict(row)
    counts = await pool.fetchrow(
        "SELECT count(*) FILTER (WHERE role = 'user') AS from_customer, count(*) FILTER (WHERE role = 'assistant') AS to_customer "
        "FROM messages WHERE thread_id = $1",
        out["thread_id"],
    )
    out.update(dict(counts))
    refs = await pool.fetch(
        "SELECT public_ref, trip_request->>'destination' AS destination FROM trip_searches "
        "WHERE thread_id = $1 AND public_ref IS NOT NULL ORDER BY id DESC LIMIT 6",
        out["thread_id"],
    )
    out["trips"] = [dict(r) for r in refs]
    out.pop("thread_id")
    return out


async def record_whatsapp_message_status(agency_id: int, wamid: str, status: str, error: str | None = None) -> None:
    """Keeps the furthest-along status for a sent message (a late 'sent' never
    overwrites 'read'); 'failed' always wins."""
    if status not in ("sent", "delivered", "read", "failed"):
        return
    await get_pool().execute(
        """
        INSERT INTO whatsapp_message_status (wamid, agency_id, status, error) VALUES ($1, $2, $3, $4)
        ON CONFLICT (wamid) DO UPDATE SET status = EXCLUDED.status, error = EXCLUDED.error, updated_at = now()
        WHERE whatsapp_message_status.agency_id = EXCLUDED.agency_id
          AND (CASE EXCLUDED.status WHEN 'sent' THEN 1 WHEN 'delivered' THEN 2 WHEN 'read' THEN 3 ELSE 4 END)
            > (CASE whatsapp_message_status.status WHEN 'sent' THEN 1 WHEN 'delivered' THEN 2 WHEN 'read' THEN 3 ELSE 4 END)
        """,
        wamid, agency_id, status, error[:300] if error else None,
    )


async def get_whatsapp_inbox_conversation(agency_id: int, conversation_id: int) -> dict | None:
    row = await get_pool().fetchrow(
        """
        SELECT wc.id, wc.lead_id, wc.wa_id, wc.thread_id, COALESCE(wc.contact_name, l.name) AS name, l.email,
               COALESCE(l.status, 'new') AS lead_status, wc.human_takeover, wc.last_inbound_at,
               wc.lifecycle, wc.lifecycle_reason, wc.follow_up_due_at, wc.marketing_opt_out, wc.assigned_user_id
        FROM whatsapp_conversations wc LEFT JOIN leads l ON l.id = wc.lead_id
        WHERE wc.id = $1 AND wc.agency_id = $2
        """,
        conversation_id, agency_id,
    )
    return dict(row) if row else None


# One timeline for a WhatsApp conversation, as the customer experienced it: what they wrote, what an agent typed, and
# every message the platform actually sent (menus, PDFs, payment notices, feedback requests…), from whatsapp_outbound.
# The AI transcript rows that the platform's own sends replace are left out from the first recorded send onwards (the
# transcript holds text such as a full itinerary that was never sent as such). Older history, before sends were
# recorded, still comes from the transcript. Outbound rows get negative ids so the two id spaces never collide.
_TIMELINE_SQL = """
    WITH first_out AS (
        SELECT min(sent_at) AS t FROM whatsapp_outbound WHERE thread_id = $1 AND body IS NOT NULL
    ),
    unified AS (
        SELECT m.id AS id, m.role AS role, m.content AS content, m.metadata AS metadata, m.created_at AS created_at,
               m.metadata->>'wamid' AS wamid
        FROM messages m CROSS JOIN first_out f
        WHERE m.thread_id = $1 AND m.role IN ('user', 'assistant')
          AND NOT (m.role = 'assistant' AND m.metadata->>'wamid' IS NULL AND m.metadata->>'sent_by' IS NULL
                   AND f.t IS NOT NULL AND m.created_at >= f.t - interval '60 seconds')
        UNION ALL
        SELECT -o.id AS id, 'assistant' AS role, o.body AS content,
               jsonb_build_object('sent_by', 'bot', 'kind', o.kind, 'wamid', o.wamid) AS metadata,
               o.sent_at AS created_at, o.wamid AS wamid
        FROM whatsapp_outbound o
        WHERE o.thread_id = $1 AND o.body IS NOT NULL
          AND NOT EXISTS (SELECT 1 FROM messages m2 WHERE m2.thread_id = $1 AND m2.metadata->>'wamid' = o.wamid)
    )
"""


async def list_whatsapp_inbox_messages(thread_id, *, before_id: int | None = None, limit: int = 40) -> tuple[list[dict], bool]:
    """The newest `limit` messages (older ones via before_id), oldest first, plus whether more exist: a long history is
    never downloaded in one go. `before_id` is the id of the oldest message the client already has (a transcript
    row, or a negative id for a recorded send); paging is by time."""
    limit = max(1, min(limit, 100))
    cursor = None
    if before_id is not None:
        cursor = await get_pool().fetchval(
            "SELECT created_at FROM messages WHERE id = $1" if before_id > 0 else "SELECT sent_at FROM whatsapp_outbound WHERE id = $1",
            abs(before_id),
        )
    rows = await get_pool().fetch(
        _TIMELINE_SQL + """
        SELECT u.id, u.role, u.content, u.metadata, u.created_at,
               COALESCE(st.status, o.status) AS delivery_status, st.error AS delivery_error
        FROM unified u
        LEFT JOIN whatsapp_message_status st ON st.wamid = u.wamid
        LEFT JOIN whatsapp_outbound o ON o.wamid = u.wamid
        WHERE ($2::timestamptz IS NULL OR u.created_at < $2)
        ORDER BY u.created_at DESC, u.id DESC LIMIT $3
        """,
        thread_id, cursor, limit + 1,
    )
    has_more = len(rows) > limit
    return [dict(r) for r in reversed(rows[:limit])], has_more


async def list_whatsapp_timeline(thread_id) -> list[dict]:
    """The whole conversation (the per-lead window), same merge as the inbox."""
    rows = await get_pool().fetch(
        _TIMELINE_SQL + """
        SELECT u.id, $1::uuid AS thread_id, u.role, u.content, u.metadata, u.created_at,
               COALESCE(st.status, o.status) AS delivery_status
        FROM unified u
        LEFT JOIN whatsapp_message_status st ON st.wamid = u.wamid
        LEFT JOIN whatsapp_outbound o ON o.wamid = u.wamid
        ORDER BY u.created_at, u.id
        """,
        thread_id,
    )
    return [dict(r) for r in rows]


async def list_whatsapp_inbox_link_messages(thread_id, limit: int = 300) -> list[dict]:
    """The assistant messages of a conversation that carry a link or a file, newest
    first — the raw material for the inbox's "Files & links" tab, so it covers the
    whole history without the browser downloading it."""
    rows = await get_pool().fetch(
        """
        SELECT id, content, metadata, created_at FROM messages
        WHERE thread_id = $1 AND role = 'assistant'
          AND (content LIKE '%http://%' OR content LIKE '%https://%' OR metadata ? 'proposal_pdf_url')
        ORDER BY id DESC LIMIT $2
        """,
        thread_id, limit,
    )
    return [dict(r) for r in rows]


async def mark_whatsapp_inbox_read(agency_id: int, conversation_id: int) -> None:
    await get_pool().execute(
        "UPDATE whatsapp_conversations SET last_read_at = now() WHERE id = $1 AND agency_id = $2",
        conversation_id, agency_id,
    )


async def set_whatsapp_conversation_takeover(agency_id: int, lead_id: int, takeover: bool) -> dict | None:
    """True once an agency sends its own reply — from then on the AI graph
    stops auto-answering this conversation (see routers/whatsapp), so a
    human agent and the AI can't talk over each other. False hands it back
    to the AI."""
    row = await get_pool().fetchrow(
        """
        UPDATE whatsapp_conversations
        SET human_takeover = $1, human_takeover_at = CASE WHEN $1 THEN now() ELSE human_takeover_at END
        WHERE agency_id = $2 AND lead_id = $3
        RETURNING id
        """,
        takeover, agency_id, lead_id,
    )
    if row is None:
        return None
    return _row(await get_pool().fetchrow(f"SELECT {_WA_CONV_COLUMNS} FROM whatsapp_conversations WHERE id = $1", row["id"]))


async def set_whatsapp_conversation_menu_pending(conversation_id: int, pending: bool) -> None:
    await get_pool().execute(
        "UPDATE whatsapp_conversations SET menu_pending = $1 WHERE id = $2", pending, conversation_id
    )


async def set_whatsapp_conversation_email_gate(conversation_id: int, *, awaiting: bool, pending_message: str | None) -> None:
    await get_pool().execute(
        """
        UPDATE whatsapp_conversations
        SET awaiting_email = $1, pending_ai_message = $2, email_asked = email_asked OR $1
        WHERE id = $3
        """,
        awaiting, pending_message, conversation_id,
    )


async def set_whatsapp_conversation_handoff(conversation_id: int, summary: dict, reason: str) -> None:
    await get_pool().execute(
        "UPDATE whatsapp_conversations SET handoff_summary = $2::jsonb, handoff_reason = $3 WHERE id = $1",
        conversation_id, summary, reason,
    )


async def record_whatsapp_turn_outcome(conversation_id: int, *, failed: bool) -> int:
    """Counts consecutive failed AI turns (reset by any success) and returns
    the new count."""
    row = await get_pool().fetchrow(
        "UPDATE whatsapp_conversations SET failure_count = CASE WHEN $2 THEN failure_count + 1 ELSE 0 END "
        "WHERE id = $1 RETURNING failure_count",
        conversation_id, failed,
    )
    return int(row["failure_count"]) if row else 0


async def set_whatsapp_conversation_language(conversation_id: int, language: str) -> None:
    await get_pool().execute("UPDATE whatsapp_conversations SET language = $2 WHERE id = $1", conversation_id, "ar" if language == "ar" else "en")


async def set_whatsapp_booking_draft(conversation_id: int, *, stage: str | None, sealed_draft: str | None) -> None:
    await get_pool().execute(
        "UPDATE whatsapp_conversations SET booking_stage = $2, booking_draft = $3, "
        "booking_stage_at = CASE WHEN $2::text IS NULL THEN NULL ELSE now() END WHERE id = $1",
        conversation_id, stage, sealed_draft,
    )


async def get_whatsapp_booking_draft(conversation_id: int) -> str | None:
    return await get_pool().fetchval("SELECT booking_draft FROM whatsapp_conversations WHERE id = $1", conversation_id)


async def enqueue_whatsapp_inbox(message_id: str, payload: dict) -> bool:
    """Saves an inbound message; True only the first time this id is seen
    (a duplicate delivery returns False and must not be processed again)."""
    row = await get_pool().fetchrow(
        "INSERT INTO whatsapp_inbox (message_id, payload) VALUES ($1, $2::jsonb) ON CONFLICT DO NOTHING RETURNING message_id",
        message_id, payload,
    )
    return row is not None


async def begin_whatsapp_inbox(message_id: str) -> bool:
    """Called when processing actually starts (after the conversation lock is
    held): False when it is already finished or has used its attempts, so a
    replay of a message that completed in the meantime is skipped."""
    row = await get_pool().fetchrow(
        "UPDATE whatsapp_inbox SET status = 'processing', attempts = attempts + 1, updated_at = now() "
        "WHERE message_id = $1 AND status IN ('pending', 'processing') AND attempts < 3 RETURNING message_id",
        message_id,
    )
    return row is not None


async def finish_whatsapp_inbox(message_id: str, *, error: str | None = None) -> None:
    await get_pool().execute(
        "UPDATE whatsapp_inbox SET status = CASE WHEN $2::text IS NULL THEN 'done' WHEN attempts >= 3 THEN 'failed' ELSE 'pending' END, "
        "last_error = $2, updated_at = now() WHERE message_id = $1",
        message_id, error[:500] if error else None,
    )


async def claim_stale_whatsapp_inbox(*, stale_seconds: int = 300, max_age_minutes: int = 30, limit: int = 20) -> list[dict]:
    """Unfinished messages to replay: still pending, or 'processing' for so
    long the worker must have died. Rows older than max_age_minutes are
    marked failed instead — answering a customer half an hour late is worse
    than saying nothing. FOR UPDATE SKIP LOCKED lets several instances share
    the work without taking the same message."""
    pool = get_pool()
    await pool.execute(
        "UPDATE whatsapp_inbox SET status = 'failed', last_error = coalesce(last_error, 'expired before it could be processed') "
        "WHERE status IN ('pending', 'processing') AND created_at < now() - ($1 || ' minutes')::interval",
        str(max_age_minutes),
    )
    rows = await pool.fetch(
        """
        WITH picked AS (
            SELECT message_id FROM whatsapp_inbox
            WHERE attempts < 3 AND (
                (status = 'pending' AND created_at < now() - interval '60 seconds')
                OR (status = 'processing' AND updated_at < now() - ($1 || ' seconds')::interval)
            )
            ORDER BY created_at LIMIT $2 FOR UPDATE SKIP LOCKED
        )
        UPDATE whatsapp_inbox i SET status = 'processing', updated_at = now()
        FROM picked WHERE i.message_id = picked.message_id
        RETURNING i.message_id, i.payload
        """,
        str(stale_seconds), limit,
    )
    return [{"message_id": r["message_id"], **dict(r["payload"])} for r in rows]


async def purge_old_whatsapp_inbox(days: int = 7) -> None:
    await get_pool().execute("DELETE FROM whatsapp_inbox WHERE status IN ('done', 'failed') AND updated_at < now() - ($1 || ' days')::interval", str(days))


async def claim_whatsapp_message(message_id: str) -> bool:
    """True the first time a WhatsApp message id is seen, False for every
    redelivery — the INSERT is atomic, so two simultaneous deliveries can't
    both win."""
    import random

    pool = get_pool()
    row = await pool.fetchrow(
        "INSERT INTO whatsapp_processed_messages (message_id) VALUES ($1) ON CONFLICT DO NOTHING RETURNING message_id",
        message_id,
    )
    if random.random() < 0.01:  # keep the table small without a scheduler
        await pool.execute("DELETE FROM whatsapp_processed_messages WHERE created_at < now() - interval '7 days'")
    return row is not None


async def set_whatsapp_conversation_style_stage(conversation_id: int, stage: str | None) -> None:
    await get_pool().execute("UPDATE whatsapp_conversations SET style_stage = $1 WHERE id = $2", stage, conversation_id)


async def set_whatsapp_conversation_booking_offer(conversation_id: int, pending: bool) -> None:
    await get_pool().execute(
        "UPDATE whatsapp_conversations SET booking_offer_pending = $1 WHERE id = $2", pending, conversation_id
    )


async def set_whatsapp_conversation_itinerary_review(conversation_id: int, pending: bool) -> None:
    await get_pool().execute(
        "UPDATE whatsapp_conversations SET itinerary_review_pending = $1 WHERE id = $2", pending, conversation_id
    )


async def set_whatsapp_conversation_awaiting_reference(conversation_id: int, awaiting: bool) -> None:
    await get_pool().execute(
        "UPDATE whatsapp_conversations SET awaiting_reference = $1 WHERE id = $2", awaiting, conversation_id
    )


async def set_whatsapp_conversation_awaiting_packages(conversation_id: int, awaiting: bool) -> None:
    await get_pool().execute(
        "UPDATE whatsapp_conversations SET awaiting_packages_destination = $1 WHERE id = $2", awaiting, conversation_id
    )


async def set_whatsapp_conversation_awaiting_custom_proposal(conversation_id: int, awaiting: bool) -> None:
    await get_pool().execute(
        "UPDATE whatsapp_conversations SET awaiting_custom_proposal = $1 WHERE id = $2", awaiting, conversation_id
    )


async def set_whatsapp_conversation_proposal_selection(
    conversation_id: int, awaiting: bool, proposals: list[dict] | None = None
) -> None:
    await get_pool().execute(
        "UPDATE whatsapp_conversations SET awaiting_proposal_selection = $1, pending_proposals = $2 WHERE id = $3",
        awaiting, proposals, conversation_id,
    )


async def set_whatsapp_conversation_awaiting_feedback(conversation_id: int, awaiting: bool) -> None:
    await get_pool().execute(
        "UPDATE whatsapp_conversations SET awaiting_feedback = $1, feedback_requested = TRUE WHERE id = $2",
        awaiting, conversation_id,
    )


async def schedule_whatsapp_feedback(conversation_id: int, minutes: int) -> None:
    """The trip flow just ended: ask for feedback in `minutes` unless the customer writes again first (which clears
    this) or was already asked."""
    if minutes <= 0:
        return
    await get_pool().execute(
        "UPDATE whatsapp_conversations SET feedback_due_at = now() + make_interval(mins => $2) "
        "WHERE id = $1 AND NOT feedback_requested AND NOT awaiting_feedback",
        conversation_id, minutes,
    )


async def list_due_whatsapp_feedback_requests() -> list[dict]:
    """Conversations whose quiet period after the trip flow is over: due, not yet asked, still inside WhatsApp's
    24-hour window, nobody has taken over, and the customer hasn't opted out or paused."""
    wa_conv_cols = ", ".join(f"wc.{c}" for c in _WA_CONV_COLUMNS.split(", "))
    rows = await get_pool().fetch(
        f"""
        SELECT {wa_conv_cols}, ch.phone_number_id, ch.access_token_encrypted
        FROM whatsapp_conversations wc
        JOIN agency_whatsapp_channels ch ON ch.agency_id = wc.agency_id AND ch.is_active
        WHERE wc.feedback_due_at IS NOT NULL AND wc.feedback_due_at <= now()
          AND NOT wc.feedback_requested AND NOT wc.awaiting_feedback
          AND NOT wc.human_takeover AND NOT wc.marketing_opt_out AND wc.lifecycle = 'active'
          AND NOT wc.awaiting_email AND NOT wc.awaiting_custom_proposal AND NOT wc.awaiting_proposal_selection
          AND wc.last_inbound_at > now() - interval '23 hours'
        """
    )
    return [dict(r) for r in rows]


async def clear_whatsapp_feedback_due(conversation_id: int) -> None:
    await get_pool().execute("UPDATE whatsapp_conversations SET feedback_due_at = NULL WHERE id = $1", conversation_id)


async def add_whatsapp_feedback(
    agency_id: int, lead_id: int | None, thread_id: str, rating: int | None, comment: str
) -> None:
    await get_pool().execute(
        """
        INSERT INTO whatsapp_feedback (agency_id, lead_id, thread_id, rating, comment)
        VALUES ($1, $2, $3, $4, $5)
        """,
        agency_id, lead_id, thread_id, rating, comment,
    )


async def list_agency_feedback(agency_id: int, *, limit: int = 50, offset: int = 0) -> tuple[list[dict], int]:
    """Traveler end-of-chat ratings/comments for one agency's WhatsApp
    conversations, newest first — collected since the WhatsApp humanization
    work (see routers/whatsapp.py's _resolve_feedback) but never
    surfaced anywhere until now. `lead_name` is nullable: the lead row can
    be deleted (ON DELETE SET NULL) without losing the feedback itself."""
    pool = get_pool()
    total = await pool.fetchval("SELECT count(*) FROM whatsapp_feedback WHERE agency_id = $1", agency_id)
    rows = await pool.fetch(
        """
        SELECT f.id, f.rating, f.comment, f.created_at, f.lead_id, l.name AS lead_name
        FROM whatsapp_feedback f
        LEFT JOIN leads l ON l.id = f.lead_id
        WHERE f.agency_id = $1
        ORDER BY f.created_at DESC
        LIMIT $2 OFFSET $3
        """,
        agency_id, limit, offset,
    )
    return _rows(rows), total


async def agency_feedback_summary(agency_id: int) -> dict:
    """Average rating + count, for a quick stat at the top of the feedback
    page — only over rows that actually have a numeric rating (a
    comment-only reply leaves `rating` NULL, see whatsapp.py's
    parse_feedback_reply)."""
    row = await get_pool().fetchrow(
        "SELECT count(rating) AS rated_count, avg(rating) AS average_rating FROM whatsapp_feedback WHERE agency_id = $1",
        agency_id,
    )
    return {
        "rated_count": row["rated_count"] or 0,
        "average_rating": float(row["average_rating"]) if row["average_rating"] is not None else None,
    }


async def create_sent_proposal(
    *, agency_id: int, lead_id: int | None, sent_by: int, label: str, title: str,
    destination: str, currency: str, total_price: float, pdf_url: str,
    channel: str = "whatsapp", sent_to: str | None = None,
) -> dict:
    """Durable log entry for a proposal PDF actually sent to a traveler —
    see routers/agency.py's send_lead_proposal/send_all_lead_proposals/
    send_lead_proposal_email, the only callers. A snapshot (label/title/
    price), not a reference to some persisted "proposal" row — proposals
    are generated fresh each time (proposals.generate_proposals) and
    never stored until sent."""
    row = await get_pool().fetchrow(
        """
        INSERT INTO sent_proposals (agency_id, lead_id, sent_by, label, title, destination, currency, total_price, pdf_url, channel, sent_to)
        VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)
        RETURNING id, agency_id, lead_id, sent_by, label, title, destination, currency, total_price, pdf_url, channel, sent_to, created_at
        """,
        agency_id, lead_id, sent_by, label, title, destination, currency, total_price, pdf_url, channel, sent_to,
    )
    return _row(row)


_SENT_PROPOSAL_SORTS = {
    "recent": "p.created_at DESC",
    "oldest": "p.created_at ASC",
    "price_high": "p.total_price DESC",
    "price_low": "p.total_price ASC",
    "destination": "p.destination ASC",
}


async def list_sent_proposals(
    agency_id: int, *, search: str | None = None, sort: str = "recent", limit: int = 50, offset: int = 0,
) -> tuple[list[dict], int]:
    """Newest first (or by whatever `sort` picks), with the lead's current
    name (if the lead still exists) for display — see the
    `sent_proposals` table's own docstring in schema.sql for why this
    isn't just a foreign key into a "proposal" definition. `search`
    matches title, destination or the linked lead's name."""
    conditions, values = ["p.agency_id = $1"], [agency_id]
    if search:
        values.append(f"%{search}%")
        conditions.append(f"(p.title ILIKE ${len(values)} OR p.destination ILIKE ${len(values)} OR l.name ILIKE ${len(values)})")
    where = " AND ".join(conditions)
    order_by = _SENT_PROPOSAL_SORTS.get(sort, _SENT_PROPOSAL_SORTS["recent"])

    pool = get_pool()
    total = await pool.fetchval(
        f"SELECT count(*) FROM sent_proposals p LEFT JOIN leads l ON l.id = p.lead_id WHERE {where}", *values
    )
    values.extend([limit, offset])
    rows = await pool.fetch(
        f"""
        SELECT p.id, p.lead_id, l.name AS lead_name, p.label, p.title, p.destination,
               p.currency, p.total_price, p.pdf_url, p.channel, p.sent_to, p.created_at
        FROM sent_proposals p
        LEFT JOIN leads l ON l.id = p.lead_id
        WHERE {where}
        ORDER BY {order_by}
        LIMIT ${len(values) - 1} OFFSET ${len(values)}
        """,
        *values,
    )
    return _rows(rows), total


# --- custom proposals (agency-authored, see schema.sql's custom_proposals) -----

_CUSTOM_PROPOSAL_FIELDS = (
    "id, agency_id, lead_id, created_by, title, destination, cover_image_url, "
    "price, currency, valid_until, summary, blocks, is_template, share_token, "
    "created_at, updated_at"
)


def generate_proposal_share_token() -> str:
    return "pt_" + secrets.token_urlsafe(24)


async def create_custom_proposal(
    *, agency_id: int, created_by: int, lead_id: int | None, title: str, destination: str,
    cover_image_url: str | None, price: float | None, currency: str, valid_until: date | None, summary: str,
    blocks: list[dict], is_template: bool,
) -> dict:
    row = await get_pool().fetchrow(
        f"""
        INSERT INTO custom_proposals (
            agency_id, lead_id, created_by, title, destination, cover_image_url,
            price, currency, valid_until, summary, blocks, is_template, share_token
        )
        VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13)
        RETURNING {_CUSTOM_PROPOSAL_FIELDS}
        """,
        agency_id, lead_id, created_by, title, destination, cover_image_url,
        price, currency, valid_until, summary, blocks, is_template, generate_proposal_share_token(),
    )
    return _row(row)


async def get_custom_proposal(proposal_id: int, agency_id: int) -> dict | None:
    """Agency-scoped lookup for the editor/detail view — never crosses
    tenants (contrast with get_custom_proposal_by_token, the public one)."""
    row = await get_pool().fetchrow(
        f"SELECT {_CUSTOM_PROPOSAL_FIELDS} FROM custom_proposals WHERE id = $1 AND agency_id = $2",
        proposal_id, agency_id,
    )
    return _row(row)


async def get_custom_proposal_by_token(share_token: str) -> dict | None:
    """The public, unauthenticated lookup (routers/public.py) — joined
    with the owning agency's branding so the share page/PDF can render
    without a second round trip. Deliberately keyed by the random token,
    never the numeric id, so a link can't be enumerated."""
    row = await get_pool().fetchrow(
        f"""
        SELECT {", ".join(f"p.{f.strip()}" for f in _CUSTOM_PROPOSAL_FIELDS.split(","))},
               a.name AS agency_name, a.logo_url AS agency_logo_url, a.brand_color AS agency_brand_color,
               a.contact_email AS agency_contact_email, a.contact_phone AS agency_contact_phone,
               a.website AS agency_website, a.public_key AS agency_public_key
        FROM custom_proposals p
        JOIN agencies a ON a.id = p.agency_id
        WHERE p.share_token = $1
        """,
        share_token,
    )
    return _row(row)


#: Shared between list_custom_proposals and list_trip_plans — both have a
#: `price`-ish money column (proposals: `price`; plans: `total_price`, see
#: the f-string substitution at each call site) plus the same
#: destination/updated_at/created_at columns to sort by.
_LIST_SORT_ORDER = {
    "recent": "updated_at DESC",
    "oldest": "created_at ASC",
    "price_high": "{price_col} DESC NULLS LAST",
    "price_low": "{price_col} ASC NULLS LAST",
    "destination": "destination ASC",
}


def _list_sort_clause(sort: str, price_col: str) -> str:
    order = _LIST_SORT_ORDER.get(sort, _LIST_SORT_ORDER["recent"])
    return f"p.{order.format(price_col=price_col)}"


async def list_custom_proposals(
    agency_id: int, *, is_template: bool | None = None, search: str | None = None, sort: str = "recent",
    limit: int = 50, offset: int = 0,
) -> tuple[list[dict], int]:
    # Qualified with `p.` throughout, not just `agency_id = $1` — this
    # WHERE clause is reused verbatim against the joined (custom_proposals
    # p JOIN leads l) query below, where both tables have an `agency_id`
    # column and an unqualified reference is ambiguous.
    conditions, values = ["p.agency_id = $1"], [agency_id]
    if is_template is not None:
        values.append(is_template)
        conditions.append(f"p.is_template = ${len(values)}")
    if search:
        values.append(f"%{search}%")
        conditions.append(f"(p.title ILIKE ${len(values)} OR p.destination ILIKE ${len(values)})")
    where = " AND ".join(conditions)
    pool = get_pool()
    total = await pool.fetchval(f"SELECT count(*) FROM custom_proposals p WHERE {where}", *values)
    values.extend([limit, offset])
    order_by = _list_sort_clause(sort, "price")
    rows = await pool.fetch(
        f"""
        SELECT p.id, p.lead_id, l.name AS lead_name, p.title, p.destination, p.cover_image_url,
               p.price, p.currency, p.is_template, p.share_token, p.created_at, p.updated_at
        FROM custom_proposals p
        LEFT JOIN leads l ON l.id = p.lead_id
        WHERE {where}
        ORDER BY {order_by}
        LIMIT ${len(values) - 1} OFFSET ${len(values)}
        """,
        *values,
    )
    return _rows(rows), total


async def update_custom_proposal(proposal_id: int, agency_id: int, **fields) -> dict | None:
    """Narrow allowlist, same pattern as update_own_profile — only ever
    called with keys from CustomProposalUpdate (schemas.py), never raw
    request input."""
    if not fields:
        return await get_custom_proposal(proposal_id, agency_id)
    set_clauses, values = [], []
    for key, value in fields.items():
        values.append(value)
        set_clauses.append(f"{key} = ${len(values)}")
    values.extend([proposal_id, agency_id])
    row = await get_pool().fetchrow(
        f"""
        UPDATE custom_proposals SET {", ".join(set_clauses)}, updated_at = now()
        WHERE id = ${len(values) - 1} AND agency_id = ${len(values)}
        RETURNING {_CUSTOM_PROPOSAL_FIELDS}
        """,
        *values,
    )
    return _row(row)


async def delete_custom_proposal(proposal_id: int, agency_id: int) -> bool:
    result = await get_pool().execute(
        "DELETE FROM custom_proposals WHERE id = $1 AND agency_id = $2", proposal_id, agency_id
    )
    return result == "DELETE 1"


_TRIP_PLAN_FIELDS = (
    "id, agency_id, lead_id, created_by, source, title, origin, destination, start_date, "
    "end_date, adults, budget, currency, cover_image_url, summary, itinerary_text, flight, "
    "hotel, total_price, is_template, share_token, created_at, updated_at"
)


def generate_trip_plan_share_token() -> str:
    return "trp_" + secrets.token_urlsafe(24)


async def create_trip_plan(
    *, agency_id: int, created_by: int, lead_id: int | None, source: str, title: str, origin: str,
    destination: str, start_date: date | None, end_date: date | None, adults: int, budget: float | None,
    currency: str, cover_image_url: str | None, summary: str, itinerary_text: str, flight: dict | None,
    hotel: dict | None, total_price: float | None, is_template: bool,
) -> dict:
    row = await get_pool().fetchrow(
        f"""
        INSERT INTO trip_plans (
            agency_id, lead_id, created_by, source, title, origin, destination, start_date,
            end_date, adults, budget, currency, cover_image_url, summary, itinerary_text, flight,
            hotel, total_price, is_template, share_token
        )
        VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17, $18, $19, $20)
        RETURNING {_TRIP_PLAN_FIELDS}
        """,
        agency_id, lead_id, created_by, source, title, origin, destination, start_date, end_date,
        adults, budget, currency, cover_image_url, summary, itinerary_text, flight, hotel,
        total_price, is_template, generate_trip_plan_share_token(),
    )
    return _row(row)


async def get_trip_plan(plan_id: int, agency_id: int) -> dict | None:
    row = await get_pool().fetchrow(
        f"SELECT {_TRIP_PLAN_FIELDS} FROM trip_plans WHERE id = $1 AND agency_id = $2", plan_id, agency_id
    )
    return _row(row)


async def get_trip_plan_by_token(share_token: str) -> dict | None:
    """The public, unauthenticated lookup (routers/public.py) — joined
    with the owning agency's branding, same pattern as
    get_custom_proposal_by_token."""
    row = await get_pool().fetchrow(
        f"""
        SELECT {", ".join(f"p.{f.strip()}" for f in _TRIP_PLAN_FIELDS.split(","))},
               a.name AS agency_name, a.logo_url AS agency_logo_url, a.brand_color AS agency_brand_color,
               a.contact_email AS agency_contact_email, a.contact_phone AS agency_contact_phone,
               a.website AS agency_website, a.public_key AS agency_public_key
        FROM trip_plans p
        JOIN agencies a ON a.id = p.agency_id
        WHERE p.share_token = $1
        """,
        share_token,
    )
    return _row(row)


async def list_trip_plans(
    agency_id: int, *, is_template: bool | None = None, source: str | None = None, search: str | None = None,
    sort: str = "recent", limit: int = 50, offset: int = 0,
) -> tuple[list[dict], int]:
    conditions, values = ["p.agency_id = $1"], [agency_id]
    if is_template is not None:
        values.append(is_template)
        conditions.append(f"p.is_template = ${len(values)}")
    if source is not None:
        values.append(source)
        conditions.append(f"p.source = ${len(values)}")
    if search:
        values.append(f"%{search}%")
        conditions.append(f"(p.title ILIKE ${len(values)} OR p.destination ILIKE ${len(values)} OR p.origin ILIKE ${len(values)})")
    where = " AND ".join(conditions)
    pool = get_pool()
    total = await pool.fetchval(f"SELECT count(*) FROM trip_plans p WHERE {where}", *values)
    values.extend([limit, offset])
    order_by = _list_sort_clause(sort, "total_price")
    rows = await pool.fetch(
        f"""
        SELECT p.id, p.lead_id, l.name AS lead_name, p.source, p.title, p.origin, p.destination,
               p.start_date, p.end_date, p.total_price, p.currency, p.is_template, p.share_token,
               p.created_at, p.updated_at
        FROM trip_plans p
        LEFT JOIN leads l ON l.id = p.lead_id
        WHERE {where}
        ORDER BY {order_by}
        LIMIT ${len(values) - 1} OFFSET ${len(values)}
        """,
        *values,
    )
    return _rows(rows), total


async def update_trip_plan(plan_id: int, agency_id: int, **fields) -> dict | None:
    """Narrow allowlist — only ever called with keys from TripPlanUpdate
    (schemas.py), never raw request input."""
    if not fields:
        return await get_trip_plan(plan_id, agency_id)
    set_clauses, values = [], []
    for key, value in fields.items():
        values.append(value)
        set_clauses.append(f"{key} = ${len(values)}")
    values.extend([plan_id, agency_id])
    row = await get_pool().fetchrow(
        f"""
        UPDATE trip_plans SET {", ".join(set_clauses)}, updated_at = now()
        WHERE id = ${len(values) - 1} AND agency_id = ${len(values)}
        RETURNING {_TRIP_PLAN_FIELDS}
        """,
        *values,
    )
    return _row(row)


async def delete_trip_plan(plan_id: int, agency_id: int) -> bool:
    result = await get_pool().execute("DELETE FROM trip_plans WHERE id = $1 AND agency_id = $2", plan_id, agency_id)
    return result == "DELETE 1"


async def list_agency_generated_trip_searches(
    agency_id: int, *, search: str | None = None, sort: str = "recent", limit: int = 50, offset: int = 0,
) -> tuple[list[dict], int]:
    """Every trip the AI chat planner has ever generated for a traveler on
    this agency's own widget — across every lead/visitor, not scoped to
    one of them like get_agency_lead's `plans` or analytics.get_visitor's
    `trips` (both read the same trip_searches table, just filtered
    narrower). Gives an agency the full "what has our website actually
    been planning for people" history, distinct from the trip_plans table
    above (which an agency or AI drafts on demand to hand someone, rather
    than a traveler generating for themselves). `search` matches the
    traveler's own query text or the destination the extractor pulled out
    of it (trip_request is JSONB, no fixed column for destination).
    Excludes `t.is_agency_internal` threads — an agency admin's own
    sessions on their internal AI chat planner (routers/agency_planner.py)
    are not a traveler's, and must never show up here as if one were."""
    conditions, values = ["t.agency_id = $1", "NOT t.is_agency_internal"], [agency_id]
    if search:
        values.append(f"%{search}%")
        conditions.append(f"(ts.query ILIKE ${len(values)} OR ts.trip_request->>'destination' ILIKE ${len(values)})")
    where = " AND ".join(conditions)
    order_by = "ts.created_at DESC" if sort != "oldest" else "ts.created_at ASC"

    pool = get_pool()
    total = await pool.fetchval(f"SELECT count(*) FROM trip_searches ts JOIN threads t ON t.id = ts.thread_id WHERE {where}", *values)
    values.extend([limit, offset])
    rows = await pool.fetch(
        f"""
        SELECT ts.id, ts.thread_id, t.title AS thread_title, ts.query, ts.trip_request, ts.status,
               ts.lead_id, l.name AS lead_name, l.email AS lead_email, l.phone AS lead_phone,
               ts.pdf_url, ts.created_at, ts.completed_at,
               (ts.itinerary IS NOT NULL) AS has_itinerary,
               COALESCE(fu.followups_total, 0) AS followups_total,
               COALESCE(fu.followups_email, 0) AS followups_email,
               COALESCE(fu.followups_whatsapp, 0) AS followups_whatsapp,
               fu.last_followup_at
        FROM trip_searches ts
        JOIN threads t ON t.id = ts.thread_id
        LEFT JOIN leads l ON l.id = ts.lead_id
        LEFT JOIN LATERAL (
            SELECT count(*) AS followups_total,
                   count(*) FILTER (WHERE channel = 'email') AS followups_email,
                   count(*) FILTER (WHERE channel = 'whatsapp') AS followups_whatsapp,
                   max(created_at) AS last_followup_at
            FROM trip_search_followups f WHERE f.trip_search_id = ts.id
        ) fu ON TRUE
        WHERE {where}
        ORDER BY {order_by}
        LIMIT ${len(values) - 1} OFFSET ${len(values)}
        """,
        *values,
    )
    return _rows(rows), total


async def get_agency_trip_search(agency_id: int, trip_search_id: int) -> dict | None:
    """Agency-scoped single-row lookup for a traveler-generated trip
    search (see list_agency_generated_trip_searches above) — used to
    verify ownership before sending a follow-up, and to pull the linked
    lead's own contact details as the follow-up's default. Excludes
    `is_agency_internal` threads too, same reasoning as the list query —
    there's never a legitimate "follow up" on the agency's own internal
    planner session."""
    row = await get_pool().fetchrow(
        """
        SELECT ts.id, ts.thread_id, ts.query, ts.trip_request, ts.status, ts.pdf_url,
               ts.lead_id, l.email AS lead_email, l.phone AS lead_phone
        FROM trip_searches ts
        JOIN threads t ON t.id = ts.thread_id
        LEFT JOIN leads l ON l.id = ts.lead_id
        WHERE ts.id = $1 AND t.agency_id = $2 AND NOT t.is_agency_internal
        """,
        trip_search_id, agency_id,
    )
    return _row(row)


async def create_trip_search_followup(
    *, trip_search_id: int, agency_id: int, sent_by: int | None, channel: str, sent_to: str,
) -> dict:
    row = await get_pool().fetchrow(
        """
        INSERT INTO trip_search_followups (trip_search_id, agency_id, sent_by, channel, sent_to)
        VALUES ($1, $2, $3, $4, $5)
        RETURNING id, trip_search_id, agency_id, sent_by, channel, sent_to, created_at
        """,
        trip_search_id, agency_id, sent_by, channel, sent_to,
    )
    return _row(row)


async def set_lead_payment_reference(lead_id: int, reference: str) -> None:
    """Links a lead to the travel payment provider's reference (checkout session / payment id) for its current payment."""
    await get_pool().execute("UPDATE leads SET payment_reference = $1, updated_at = now() WHERE id = $2", reference, lead_id)


async def _mark_lead_booked(
    *, lookup_column: str, lookup_value: str, payment_collected_by: str,
    booking_value_cents: int, booking_currency: str, commission_cents: int,
    stripe_payment_intent_id: str | None,
) -> dict | None:
    """Applies a cleared travel payment to its lead — idempotent per provider reference (a retried webhook delivery for the
    same session/transaction is a no-op the second time), matching
    mark_invoice_paid_via_stripe's convention. Never creates an invoice:
    the platform already holds the full payment here, so it owes the
    agency a payout of booking_value_cents - commission_cents, settled
    manually rather than billed (see the payment_collected_by column's
    docstring in schema.sql)."""
    row = await get_pool().fetchrow(
        f"SELECT id, payment_collected_by FROM leads WHERE {lookup_column} = $1", lookup_value
    )
    if row is None:
        logger.warning("%s booking webhook for unknown reference %s", payment_collected_by, lookup_value)
        return None
    if row["payment_collected_by"] == payment_collected_by:
        return await get_lead_admin(row["id"])  # already applied — webhook retry

    await get_pool().execute(
        """
        UPDATE leads SET status = 'booked', booking_value_cents = $1, booking_currency = $2,
            commission_cents = $3, payment_collected_by = $4,
            stripe_payment_intent_id = COALESCE($5, stripe_payment_intent_id), updated_at = now()
        WHERE id = $6
        """,
        booking_value_cents, booking_currency, commission_cents, payment_collected_by,
        stripe_payment_intent_id, row["id"],
    )
    return await get_lead_admin(row["id"])


async def mark_lead_booked_via_provider(
    *, provider: str, reference: str, booking_value_cents: int, booking_currency: str, commission_cents: int,
    payment_intent_id: str | None = None,
) -> dict | None:
    """Applies a completed travel payment (any provider adapter) to the lead it was created for — see _mark_lead_booked."""
    return await _mark_lead_booked(
        lookup_column="payment_reference", lookup_value=reference, payment_collected_by=f"platform_{provider}",
        booking_value_cents=booking_value_cents, booking_currency=booking_currency, commission_cents=commission_cents,
        stripe_payment_intent_id=payment_intent_id if provider == "stripe" else None,
    )


async def get_public_booking_status(reference: str) -> dict | None:
    """Narrow, public-safe read for the booking confirmation page — only
    what a traveler needs to see their own booking went through, never the
    full lead row (notes, other contact details, etc. stay internal).
    `reference` is whichever gateway's checkout/transaction id the
    confirmation page was given (Stripe session id or Paddle transaction
    id) — matched against either lead column since the caller doesn't
    need to know which gateway was used. Joins flight_order_requests by
    lead_id (gateway-agnostic, and also the only way to find a 'hold'
    row, which has no checkout session/transaction at all) so a real
    flight booking's status reflects whether the actual Duffel order
    succeeded or is on hold, not just whether payment cleared — a hotel
    booking (no row there) or a flight whose payment hasn't been
    confirmed yet both just show the lead's own status, same as before
    this table existed."""
    return _row(await get_pool().fetchrow(
        """
        SELECT l.status, l.source, l.booking_value_cents, l.booking_currency, l.name,
               f.status AS flight_order_status, f.booking_reference, f.error_message,
               f.order_type AS flight_order_type, f.hold_expires_at
        FROM leads l
        LEFT JOIN flight_order_requests f ON f.lead_id = l.id
        WHERE l.payment_reference = $1
        ORDER BY f.created_at DESC
        LIMIT 1
        """,
        reference,
    ))


# --- flight orders (real Duffel bookings) ----------------------------------

async def create_flight_order_request(
    agency_id: int, lead_id: int, offer_id: str, passenger_ids: list[str],
    total_amount: str, currency: str, passengers: list[dict],
    *,
    payment_gateway: str = "sandbox",
    payment_reference: str | None = None,
    order_type: str = "instant",
    revalidated_amount: str | None = None,
    revalidated_currency: str | None = None,
    customer_facing_amount: str | None = None,
    agency_markup_amount: str | None = None,
    platform_fee_amount: str | None = None,
    markup_bps: int | None = None,
    platform_fee_bps: int | None = None,
    selected_services: list[dict] | None = None,
    tax_amount: str | None = None,
    payment_fee_amount: str | None = None,
) -> dict:
    """`total_amount`/`currency` are always the PROVIDER's own price —
    what create_order/pay_for_held_order actually pay Duffel — never the
    marked-up customer-facing figure. `revalidated_amount`/
    `revalidated_currency` record what the server re-checked the offer's
    live price against via flights.get_offer right before this row was
    created (an audit trail proving it wasn't just trusted from the
    client). `customer_facing_amount`/`agency_markup_amount`/
    `platform_fee_amount`/`markup_bps`/`platform_fee_bps` are the pricing
    breakdown this booking was actually quoted at (see
    booking_pricing.quote_booking) — a snapshot, so a later change to
    platform/agency pricing settings never retroactively changes what an
    already-placed booking looked like."""
    row = await get_pool().fetchrow(
        """
        INSERT INTO flight_order_requests
            (agency_id, lead_id, payment_gateway, stripe_checkout_session_id, payment_reference,
             offer_id, passenger_ids, total_amount, currency, passengers, order_type,
             revalidated_amount, revalidated_currency, revalidated_at,
             customer_facing_amount, agency_markup_amount, platform_fee_amount, markup_bps, platform_fee_bps,
             selected_services, tax_amount, payment_fee_amount)
        VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, now(), $14, $15, $16, $17, $18, $19, $20, $21)
        RETURNING *
        """,
        agency_id, lead_id, payment_gateway, None, payment_reference,
        offer_id, passenger_ids, total_amount, currency, crypto.protect_passengers(passengers), order_type,
        revalidated_amount, revalidated_currency,
        customer_facing_amount, agency_markup_amount, platform_fee_amount, markup_bps, platform_fee_bps,
        selected_services, tax_amount, payment_fee_amount,
    )
    return _order_row(row)


async def get_pending_flight_order_request_by_payment_reference(reference: str) -> dict | None:
    return _order_row(await get_pool().fetchrow(
        "SELECT * FROM flight_order_requests WHERE payment_reference = $1 AND status = 'pending'", reference,
    ))


async def mark_flight_order_booked(request_id: int, duffel_order_id: str, booking_reference: str | None) -> None:
    await get_pool().execute(
        f"UPDATE flight_order_requests SET status = 'booked', duffel_order_id = $2, booking_reference = $3, {_PURGE_PASSENGER_PII_SQL}, updated_at = now() WHERE id = $1",
        request_id, duffel_order_id, booking_reference,
    )


async def mark_flight_order_on_hold(
    request_id: int, duffel_order_id: str, booking_reference: str | None, hold_expires_at,
) -> None:
    await get_pool().execute(
        f"""
        UPDATE flight_order_requests
        SET status = 'on_hold', duffel_order_id = $2, booking_reference = $3, hold_expires_at = $4,
            {_PURGE_PASSENGER_PII_SQL}, updated_at = now()
        WHERE id = $1
        """,
        request_id, duffel_order_id, booking_reference, hold_expires_at,
    )


async def get_flight_order_request_for_agency(agency_id: int, order_request_id: int) -> dict | None:
    return _order_row(await get_pool().fetchrow(
        "SELECT * FROM flight_order_requests WHERE id = $1 AND agency_id = $2", order_request_id, agency_id,
    ))


async def set_flight_order_request_payment_reference(request_id: int, *, payment_gateway: str, payment_reference: str | None) -> None:
    """Attaches a provider reference to an EXISTING on-hold row, for paying
    it off (see routers/public.py's pay_flight_hold) — the row's own
    status stays 'on_hold' throughout (never flips to 'pending'), so a
    lookup here is always distinguishable from a brand-new instant
    booking's pending row (see get_awaiting_hold_payment_by_payment_reference)."""
    await get_pool().execute(
        "UPDATE flight_order_requests SET payment_gateway = $2, payment_reference = $3, updated_at = now() WHERE id = $1",
        request_id, payment_gateway, payment_reference,
    )


async def claim_flight_order_for_ticketing(request_id: int) -> bool:
    """True for exactly one caller per order: the one allowed to spend money with the airline for it. Everyone else (a duplicate or
    concurrent payment event) gets False and must not call the airline."""
    return bool(await get_pool().fetchval(
        "UPDATE flight_order_requests SET ticketing_claimed_at = now() WHERE id = $1 AND ticketing_claimed_at IS NULL RETURNING 1", request_id))


async def get_awaiting_hold_payment_by_payment_reference(reference: str) -> dict | None:
    return _order_row(await get_pool().fetchrow(
        "SELECT * FROM flight_order_requests WHERE payment_reference = $1 AND status = 'on_hold'", reference,
    ))


async def mark_flight_order_failed(request_id: int, error_message: str) -> None:
    await get_pool().execute(
        "UPDATE flight_order_requests SET status = 'failed', error_message = $2, updated_at = now() WHERE id = $1",
        request_id, error_message[:2000],
    )


async def mark_flight_order_cancelled(
    request_id: int, *, duffel_cancellation_id: str, refund_amount: str | None, refund_currency: str | None,
) -> None:
    await get_pool().execute(
        """
        UPDATE flight_order_requests
        SET status = 'cancelled', duffel_cancellation_id = $2, cancellation_refund_amount = $3,
            cancellation_refund_currency = $4, cancelled_at = now(), updated_at = now()
        WHERE id = $1
        """,
        request_id, duffel_cancellation_id, refund_amount, refund_currency,
    )


async def get_booked_flight_order_for_agency(agency_id: int, lead_id: int) -> dict | None:
    """A cancellable booking — must have a real Duffel order (booked or
    on_hold both have one; a 'pending'/'failed' row doesn't) and belong to
    this agency. Callers decide what's actually allowed from 'on_hold'
    (Duffel's own cancellation API works on any order with an id,
    regardless of payment state) vs 'booked'."""
    return _order_row(await get_pool().fetchrow(
        """
        SELECT * FROM flight_order_requests
        WHERE agency_id = $1 AND lead_id = $2 AND status IN ('booked', 'on_hold') AND duffel_order_id IS NOT NULL
        ORDER BY created_at DESC LIMIT 1
        """,
        agency_id, lead_id,
    ))


async def get_earned_ledger_entry_for_order(flight_order_request_id: int) -> dict | None:
    return _row(await get_pool().fetchrow(
        "SELECT * FROM booking_ledger_entries WHERE flight_order_request_id = $1 AND event_type = 'earned' LIMIT 1",
        flight_order_request_id,
    ))


async def set_lead_email(agency_id: int, lead_id: int, email: str) -> None:
    await get_pool().execute(
        "UPDATE leads SET email = $1, updated_at = now() WHERE id = $2 AND agency_id = $3",
        email, lead_id, agency_id,
    )


# --- demo requests --------------------------------------------------------------

_DEMO_REQUEST_SELECT = """
    SELECT id, name, email, phone, agency_name, preferred_slots, preferred_at, timezone, notes,
           status, created_at, updated_at
    FROM demo_requests
"""

_DEMO_REQUEST_STATUSES = {"new", "contacted", "scheduled", "completed", "dismissed"}


async def create_contact_message(
    *, name: str, email: str, company: str | None, phone: str | None, business_type: str | None,
    interest: str | None, message: str,
) -> dict:
    row = await get_pool().fetchrow(
        """
        INSERT INTO contact_messages (name, email, company, phone, business_type, interest, message)
        VALUES ($1, $2, $3, $4, $5, $6, $7)
        RETURNING id, name, email, company, phone, business_type, interest, message, email_status, created_at
        """,
        name, email, company, phone, business_type, interest, message,
    )
    return _row(row)


async def set_contact_message_email_status(message_id: int, status: str) -> None:
    await get_pool().execute("UPDATE contact_messages SET email_status = $2 WHERE id = $1", message_id, status)


async def list_contact_messages(*, limit: int = 25, offset: int = 0) -> tuple[list[dict], int]:
    pool = get_pool()
    total = await pool.fetchval("SELECT count(*) FROM contact_messages")
    rows = await pool.fetch(
        "SELECT id, name, email, company, phone, business_type, interest, message, email_status, created_at "
        "FROM contact_messages ORDER BY created_at DESC, id DESC LIMIT $1 OFFSET $2",
        limit, offset,
    )
    return [_row(r) for r in rows], total


async def create_demo_request(
    *, name: str, email: str, phone: str, agency_name: str | None,
    preferred_slots: list[str], preferred_at: datetime | None, timezone: str | None, notes: str | None,
) -> dict:
    pool = get_pool()
    row_id = await pool.fetchval(
        """
        INSERT INTO demo_requests (name, email, phone, agency_name, preferred_slots, preferred_at, timezone, notes)
        VALUES ($1, $2, $3, $4, $5::jsonb, $6, $7, $8)
        RETURNING id
        """,
        name, email, phone, agency_name, preferred_slots, preferred_at, timezone, notes,
    )
    return _row(await pool.fetchrow(f"{_DEMO_REQUEST_SELECT} WHERE id = $1", row_id))


async def list_demo_requests(
    *, status: str | None = None, limit: int = 25, offset: int = 0,
) -> tuple[list[dict], int]:
    conditions, values = [], []
    if status:
        values.append(status)
        conditions.append(f"status = ${len(values)}")
    where = f"WHERE {' AND '.join(conditions)}" if conditions else ""
    pool = get_pool()
    total = await pool.fetchval(f"SELECT count(*) FROM demo_requests {where}", *values)
    values.extend([limit, offset])
    rows = await pool.fetch(
        f"{_DEMO_REQUEST_SELECT} {where} ORDER BY created_at DESC LIMIT ${len(values) - 1} OFFSET ${len(values)}",
        *values,
    )
    return _rows(rows), total


async def get_demo_request(request_id: int) -> dict | None:
    return _row(await get_pool().fetchrow(f"{_DEMO_REQUEST_SELECT} WHERE id = $1", request_id))


async def update_demo_request_status(request_id: int, status: str) -> dict | None:
    if status not in _DEMO_REQUEST_STATUSES:
        raise ValueError("invalid demo request status")
    await get_pool().execute(
        "UPDATE demo_requests SET status = $1, updated_at = now() WHERE id = $2", status, request_id
    )
    return await get_demo_request(request_id)


def utcnow() -> datetime:
    return datetime.now(timezone.utc)


# --- admin audit log ------------------------------------------------------------

_AUDIT_LOG_SELECT = """
    SELECT l.id, l.admin_user_id, l.admin_email, l.agency_id, l.action, l.details, l.created_at,
           a.name AS agency_name
    FROM admin_audit_log l
    LEFT JOIN agencies a ON a.id = l.agency_id
"""


async def record_admin_action(
    *, admin_user_id: int, admin_email: str, action: str, agency_id: int | None = None, details: dict | None = None,
) -> None:
    """Best-effort is NOT the contract here (unlike notifications.py) — a
    failure to write an audit row should surface, not be swallowed, since
    the whole point is a trustworthy trail. Callers still call this AFTER
    the real mutation succeeds, same ordering as everywhere else in this
    file, so a logging failure never blocks the actual admin action."""
    await get_pool().execute(
        """
        INSERT INTO admin_audit_log (admin_user_id, admin_email, agency_id, action, details)
        VALUES ($1, $2, $3, $4, $5::jsonb)
        """,
        admin_user_id, admin_email, agency_id, action, details or {},
    )


async def list_admin_audit_log(
    *, agency_id: int | None = None, action: str | None = None, limit: int = 50, offset: int = 0,
) -> tuple[list[dict], int]:
    conditions, values = [], []
    if agency_id is not None:
        values.append(agency_id)
        conditions.append(f"l.agency_id = ${len(values)}")
    if action:
        values.append(action)
        conditions.append(f"l.action = ${len(values)}")
    where = f"WHERE {' AND '.join(conditions)}" if conditions else ""
    pool = get_pool()
    total = await pool.fetchval(f"SELECT count(*) FROM admin_audit_log l {where}", *values)
    values.extend([limit, offset])
    rows = await pool.fetch(
        f"{_AUDIT_LOG_SELECT} {where} ORDER BY l.created_at DESC LIMIT ${len(values) - 1} OFFSET ${len(values)}",
        *values,
    )
    return _rows(rows), total


async def list_admin_audit_actions() -> list[str]:
    """Distinct action names seen so far, for the admin UI's filter
    dropdown — grows organically as new actions get logged, no hardcoded
    list to keep in sync."""
    pool = get_pool()
    rows = await pool.fetch("SELECT DISTINCT action FROM admin_audit_log ORDER BY action")
    return [r["action"] for r in rows]


# --- provider kill switches ------------------------------------------------------

# Add an entry here (and its own enforcement check, e.g. app/tools/
# hotels.py's/flights.py's get_provider_status call) before exposing a
# new one in the admin UI, so a toggle never silently does nothing.
KNOWN_PROVIDERS = {
    "duffel_stays": "Duffel Stays (hotel search)",
    "duffel_flights": "Duffel Flights (flight search)",
}


def _provider_cache_key(provider: str) -> str:
    return f"provider_status:{provider}"


async def get_provider_status(provider: str) -> dict:
    key = _provider_cache_key(provider)
    cached = await cache.get_json(key)
    if cached is not None:
        return cached
    row = _row(
        await get_pool().fetchrow(
            "SELECT provider, enabled, message, updated_at FROM provider_status WHERE provider = $1", provider
        )
    )
    result = row or {"provider": provider, "enabled": True, "message": None, "updated_at": None}
    # Short TTL, not "forever" — this is read on every hotel search, so it
    # must stay cheap, but an admin flipping the switch should take effect
    # within a few seconds, not require a backend restart.
    await cache.set_json(key, result, ttl_seconds=30)
    return result


async def list_provider_status() -> list[dict]:
    statuses = []
    for provider, label in KNOWN_PROVIDERS.items():
        status = await get_provider_status(provider)
        statuses.append({**status, "label": label})
    return statuses


async def set_provider_status(provider: str, *, enabled: bool, message: str | None, updated_by: int) -> dict:
    if provider not in KNOWN_PROVIDERS:
        raise ValueError(f"Unknown provider: {provider}")
    row = _row(
        await get_pool().fetchrow(
            """
            INSERT INTO provider_status (provider, enabled, message, updated_by, updated_at)
            VALUES ($1, $2, $3, $4, now())
            ON CONFLICT (provider) DO UPDATE SET enabled = $2, message = $3, updated_by = $4, updated_at = now()
            RETURNING provider, enabled, message, updated_at
            """,
            provider, enabled, message, updated_by,
        )
    )
    await cache.delete(_provider_cache_key(provider))
    return {**row, "label": KNOWN_PROVIDERS[provider]}


# --- generic platform settings ----------------------------------------------------

def _platform_setting_cache_key(key: str) -> str:
    return f"platform_setting:{key}"


async def get_platform_setting(key: str, *, default: str) -> str:
    cache_key = _platform_setting_cache_key(key)
    cached = await cache.get_json(cache_key)
    if cached is not None:
        return cached["value"]
    row = await get_pool().fetchrow("SELECT value FROM platform_settings WHERE key = $1", key)
    value = row["value"] if row else default
    # Same short TTL as provider_status — read on every checkout, so it
    # must stay cheap, but an admin's change should take effect within
    # seconds, not require a backend restart.
    await cache.set_json(cache_key, {"value": value}, ttl_seconds=30)
    return value


async def set_platform_setting(key: str, value: str, *, updated_by: int) -> str:
    await get_pool().execute(
        """
        INSERT INTO platform_settings (key, value, updated_by, updated_at)
        VALUES ($1, $2, $3, now())
        ON CONFLICT (key) DO UPDATE SET value = $2, updated_by = $3, updated_at = now()
        """,
        key, value, updated_by,
    )
    await cache.delete(_platform_setting_cache_key(key))
    return value


_PRIMARY_PAYMENT_GATEWAY_KEY = "primary_payment_gateway"
PAYMENT_GATEWAYS = ("paddle", "stripe")


async def get_primary_payment_gateway() -> str:
    """Which gateway new checkouts use — defaults to Paddle (no business
    registration required to accept real payments; Stripe needs one) until
    an admin explicitly sets it otherwise. See routers/agency.py's
    _with_checkout_url, the single place this actually branches."""
    stored = await get_platform_setting(_PRIMARY_PAYMENT_GATEWAY_KEY, default="paddle")
    from app.config import settings

    return stored if (stored == "paddle" or settings.allow_stripe) else "paddle"


async def set_primary_payment_gateway(gateway: str, *, updated_by: int) -> str:
    from app.config import settings

    if gateway not in PAYMENT_GATEWAYS:
        raise ValueError(f"Unknown payment gateway: {gateway}")
    if gateway == "stripe" and not settings.allow_stripe:
        raise ValueError("Stripe is disabled — Paddle is the only payment gateway (set ALLOW_STRIPE to change that).")
    return await set_platform_setting(_PRIMARY_PAYMENT_GATEWAY_KEY, gateway, updated_by=updated_by)


# --- refund policy settings -------------------------------------------------------

_REFUND_FEE_BPS_KEY = "refund_fee_bps"
_REFUND_PLATFORM_FEE_BPS_KEY = "refund_platform_fee_bps"
_REFUND_WINDOW_DAYS_KEY = "refund_window_days"
# 5% — matches the gateway's own typical cut (Paddle: 5% + 50c, never
# returned to us on a refund); passed through rather than absorbed. See
# app/platform/refunds.py's module docstring for the full policy.
DEFAULT_REFUND_FEE_BPS = 500
# 3% — Plan To Travel's own service fee on a refund, charged ON TOP OF the
# gateway pass-through above (a distinct line item, not a replacement for
# it) — this is the platform's own margin on processing a refund, separate
# from "we're just not eating Paddle's cut for you."
DEFAULT_REFUND_PLATFORM_FEE_BPS = 300
DEFAULT_REFUND_WINDOW_DAYS = 7


async def get_refund_fee_bps() -> int:
    return int(await get_platform_setting(_REFUND_FEE_BPS_KEY, default=str(DEFAULT_REFUND_FEE_BPS)))


async def set_refund_fee_bps(bps: int, *, updated_by: int) -> int:
    if not (0 <= bps <= 10_000):
        raise ValueError("Refund fee must be between 0% and 100%.")
    await set_platform_setting(_REFUND_FEE_BPS_KEY, str(bps), updated_by=updated_by)
    return bps


async def get_refund_platform_fee_bps() -> int:
    return int(await get_platform_setting(_REFUND_PLATFORM_FEE_BPS_KEY, default=str(DEFAULT_REFUND_PLATFORM_FEE_BPS)))


async def set_refund_platform_fee_bps(bps: int, *, updated_by: int) -> int:
    if not (0 <= bps <= 10_000):
        raise ValueError("Platform fee must be between 0% and 100%.")
    await set_platform_setting(_REFUND_PLATFORM_FEE_BPS_KEY, str(bps), updated_by=updated_by)
    return bps


async def get_refund_window_days() -> int:
    return int(await get_platform_setting(_REFUND_WINDOW_DAYS_KEY, default=str(DEFAULT_REFUND_WINDOW_DAYS)))


async def set_refund_window_days(days: int, *, updated_by: int) -> int:
    if not (1 <= days <= 365):
        raise ValueError("Refund window must be between 1 and 365 days.")
    await set_platform_setting(_REFUND_WINDOW_DAYS_KEY, str(days), updated_by=updated_by)
    return days


# --- refund requests ---------------------------------------------------------------

_REFUND_REQUEST_SELECT = """
    SELECT r.id, r.invoice_id, r.agency_id, a.name AS agency_name, r.requested_by,
           u.email AS requested_by_email, r.reason, r.status,
           r.credits_clawback, r.gross_refund_cents, r.fee_cents, r.platform_fee_cents, r.net_refund_cents,
           r.tax_in_net_cents, r.actual_gateway_fee_cents,
           r.gateway_refund_id, r.review_note, r.reviewed_by, ru.email AS reviewed_by_email,
           r.reviewed_at, r.created_at,
           i.description AS invoice_description, i.amount_cents AS invoice_amount_cents,
           i.currency AS invoice_currency, i.payment_gateway AS invoice_payment_gateway,
           i.paid_at AS invoice_paid_at
    FROM refund_requests r
    JOIN agencies a ON a.id = r.agency_id
    JOIN invoices i ON i.id = r.invoice_id
    LEFT JOIN users u ON u.id = r.requested_by
    LEFT JOIN users ru ON ru.id = r.reviewed_by
"""


async def create_refund_request(
    *, invoice_id: int, agency_id: int, requested_by: int, reason: str, quote: dict,
) -> dict:
    """Raises asyncpg.UniqueViolationError if this invoice already has a
    pending refund request (see the partial unique index in schema.sql)."""
    row = await get_pool().fetchrow(
        """
        INSERT INTO refund_requests
            (invoice_id, agency_id, requested_by, reason, credits_clawback, gross_refund_cents,
             fee_cents, platform_fee_cents, net_refund_cents, tax_in_net_cents)
        VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)
        RETURNING id
        """,
        invoice_id, agency_id, requested_by, reason,
        quote["credits_clawback"], quote["gross_refund_cents"],
        quote["fee_cents"], quote["platform_fee_cents"], quote["net_refund_cents"], quote.get("tax_in_net_cents"),
    )
    return await get_refund_request(row["id"])


async def get_refund_request(request_id: int) -> dict | None:
    return _row(await get_pool().fetchrow(f"{_REFUND_REQUEST_SELECT} WHERE r.id = $1", request_id))


async def get_refund_request_by_gateway_id(gateway_refund_id: str) -> dict | None:
    """Used by the Paddle webhook's adjustment.updated handler to find
    which request a gateway-side status change belongs to — adjustments
    don't carry our own custom_data the way transactions do, so this is
    the only way back to our row."""
    return _row(await get_pool().fetchrow(f"{_REFUND_REQUEST_SELECT} WHERE r.gateway_refund_id = $1", gateway_refund_id))


async def list_refund_requests(
    *, agency_id: int | None = None, status: str | None = None, limit: int = 50, offset: int = 0,
) -> tuple[list[dict], int]:
    conditions, values = [], []
    if agency_id is not None:
        values.append(agency_id)
        conditions.append(f"r.agency_id = ${len(values)}")
    if status:
        values.append(status)
        conditions.append(f"r.status = ${len(values)}")
    where = f"WHERE {' AND '.join(conditions)}" if conditions else ""
    pool = get_pool()
    total = await pool.fetchval(f"SELECT count(*) FROM refund_requests r {where}", *values)
    values.extend([limit, offset])
    rows = await pool.fetch(
        f"{_REFUND_REQUEST_SELECT} {where} ORDER BY r.created_at DESC LIMIT ${len(values) - 1} OFFSET ${len(values)}",
        *values,
    )
    return _rows(rows), total


async def reject_refund_request(request_id: int, *, admin_id: int, note: str | None) -> dict | None:
    row = await get_pool().fetchrow(
        """
        UPDATE refund_requests SET status = 'rejected', reviewed_by = $2, reviewed_at = now(), review_note = $3
        WHERE id = $1 AND status = 'pending'
        RETURNING id
        """,
        request_id, admin_id, note,
    )
    if row is None:
        return None
    return await get_refund_request(request_id)


async def mark_refund_processing(
    request_id: int, *, admin_id: int, note: str | None, gateway_refund_id: str | None,
    credits_clawback: int, gross_refund_cents: int, fee_cents: int, platform_fee_cents: int, net_refund_cents: int,
) -> dict:
    """The admin's actual approval decision: pending -> processing. This
    does NOT touch credits, the invoice, or the agency's plan yet — a real
    gateway refund (when there is one) isn't guaranteed to actually
    complete the instant it's created (Paddle reviews most refunds before
    finalizing them; see refunds.py's module docstring), so none of our
    own state changes until sync_refund_request (or
    mark_refund_refunded_manually, for an invoice with no gateway
    reference) confirms it. gateway_refund_id is None for a manually-paid
    invoice (nothing to create) — the row still moves to 'processing' so
    it shows up for the admin to manually confirm later."""
    row = await get_pool().fetchrow(
        """
        UPDATE refund_requests
        SET status = 'processing', reviewed_by = $2, reviewed_at = now(), review_note = $3,
            gateway_refund_id = $4, credits_clawback = $5, gross_refund_cents = $6,
            fee_cents = $7, platform_fee_cents = $8, net_refund_cents = $9
        WHERE id = $1 AND status = 'pending'
        RETURNING id
        """,
        request_id, admin_id, note, gateway_refund_id, credits_clawback, gross_refund_cents,
        fee_cents, platform_fee_cents, net_refund_cents,
    )
    if row is None:
        raise ValueError("Refund request is no longer pending.")
    return await get_refund_request(request_id)


async def finalize_refund(
    request_id: int, *, actual_gateway_fee_cents: int | None = None, paddle_wallet_delta_cents: int | None = None,
) -> dict:
    """The confirmed-complete effect, all in one transaction: mark the
    invoice refunded, claw back the unused credits (read straight off the
    row that mark_refund_processing already stored — no re-quoting here,
    so this can never drift from what the admin actually approved), revert
    the agency's plan if nothing else is still backing it, and mark the
    request 'refunded'. Called once a refund is CONFIRMED complete — by
    sync_refund_request (gateway reports success) or
    mark_refund_refunded_manually (admin confirms a manually-paid one
    themselves). See app/platform/refunds.py's module docstring for why
    each step works the way it does. Raises ValueError if the request
    wasn't awaiting confirmation or its invoice moved out from under us
    between the caller's read and this write — callers should treat that
    as "nothing to do," not crash.

    `actual_gateway_fee_cents` is purely for accounting transparency — the
    REAL fee the gateway kept for itself on this refund (Paddle: a
    prorated share of its original fee; Stripe: its entire original fee,
    un-prorated — see paddle_gateway.get_adjustment_details and
    stripe_gateway.get_original_charge_fee_cents). It is recorded as-is,
    never used to change credits_clawback/net_refund_cents — those were
    already fixed, and the money already moved, at the 'processing' step.

    `paddle_wallet_delta_cents` is the real (negative) wallet impact of a
    Paddle refund, from the adjustment's own `totals.earnings` — purely for
    the self-tracked paddle_wallet_state estimate (see
    record_paddle_wallet_movement's docstring); None for a Stripe or
    manually-paid refund, which don't touch that estimate at all."""
    pool = get_pool()
    async with pool.acquire() as conn:
        async with conn.transaction():
            req = await conn.fetchrow(
                "SELECT invoice_id, agency_id, credits_clawback FROM refund_requests WHERE id = $1 AND status = 'processing' FOR UPDATE",
                request_id,
            )
            if req is None:
                raise ValueError("Refund request isn't awaiting confirmation.")
            invoice_id, agency_id, credits_clawback = req["invoice_id"], req["agency_id"], req["credits_clawback"]

            inv = await conn.fetchrow(
                "UPDATE invoices SET status = 'refunded' WHERE id = $1 AND status = 'paid' RETURNING plan_id",
                invoice_id,
            )
            if inv is None:
                raise ValueError("Invoice is no longer paid — nothing to refund.")

            if credits_clawback > 0:
                await _adjust_credits_conn(
                    conn, agency_id, -credits_clawback, "refund", f"invoice:{invoice_id} refund_request:{request_id}",
                )

            if inv["plan_id"] is not None:
                # Only revert the plan if NO other paid invoice is also
                # backing it — current_period_end accumulates across
                # multiple plan purchases, so unwinding just this one
                # invoice's share of that total isn't safely reversible in
                # general (see refunds.py's docstring).
                other_plan_invoice = await conn.fetchval(
                    """
                    SELECT 1 FROM invoices
                    WHERE agency_id = $1 AND status = 'paid' AND plan_id IS NOT NULL AND id != $2
                    LIMIT 1
                    """,
                    agency_id, invoice_id,
                )
                if other_plan_invoice is None:
                    await conn.execute(
                        "UPDATE agencies SET plan_id = NULL, current_period_end = NULL, updated_at = now() WHERE id = $1",
                        agency_id,
                    )

            await conn.execute(
                "UPDATE refund_requests SET status = 'refunded', actual_gateway_fee_cents = $2 WHERE id = $1",
                request_id, actual_gateway_fee_cents,
            )

            if paddle_wallet_delta_cents is not None:
                await _record_paddle_wallet_movement_conn(
                    conn, paddle_wallet_delta_cents, reason="refund_earnings",
                    reference=f"invoice:{invoice_id} refund_request:{request_id}",
                )
    return await get_refund_request(request_id)


async def mark_refund_failed(request_id: int, *, note: str | None = None) -> dict | None:
    """The gateway reported the refund didn't actually go through (Paddle
    rejected/reversed the adjustment, Stripe's refund failed/was
    cancelled) — no credits/invoice/plan change happens, since none ever
    happened at the processing step. Returns None if the request wasn't
    in 'processing' (nothing to fail)."""
    row = await get_pool().fetchrow(
        """
        UPDATE refund_requests SET status = 'failed', review_note = COALESCE($2, review_note)
        WHERE id = $1 AND status = 'processing'
        RETURNING id
        """,
        request_id, note,
    )
    if row is None:
        return None
    return await get_refund_request(request_id)


async def cancel_refund_request(request_id: int, *, admin_id: int, note: str | None) -> dict | None:
    """Admin abandons tracking a 'processing' request — safe precisely
    because nothing in our own system has been mutated yet at that point
    (see mark_refund_processing's docstring). IMPORTANT real-world caveat
    that the admin UI must surface: if a real gateway refund was already
    created (gateway_refund_id is set), Paddle/Stripe generally don't
    support un-creating it via API — this only stops OUR tracking of it,
    it does not reach back into the gateway and reverse real money
    already in motion there. Returns None if the request wasn't in
    'processing'."""
    row = await get_pool().fetchrow(
        """
        UPDATE refund_requests SET status = 'cancelled', reviewed_by = $2, reviewed_at = now(),
            review_note = COALESCE($3, review_note)
        WHERE id = $1 AND status = 'processing'
        RETURNING id
        """,
        request_id, admin_id, note,
    )
    if row is None:
        return None
    return await get_refund_request(request_id)


__all__ = ["asyncpg"]
