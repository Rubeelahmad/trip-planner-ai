"""Data access for the B2B platform tables (agencies, users, plans, credits,
invoices, packages, activity events). Same conventions as
app/db/repository.py: asyncpg, parameterized SQL only, dict rows out.

Dynamic UPDATEs only ever interpolate column names from a fixed allowlist
per table — never caller-supplied keys — so field names can't become an
injection vector.
"""
import re
import secrets
from datetime import datetime, timezone
from typing import Any

import asyncpg

from app.db.pool import get_pool
from app.platform import security


def _row(r) -> dict | None:
    return dict(r) if r is not None else None


def _rows(rs) -> list[dict]:
    return [dict(r) for r in rs]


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


# --- agencies -----------------------------------------------------------

_AGENCY_SELECT = """
    SELECT a.id, a.name, a.slug, a.contact_email, a.contact_phone, a.website,
           a.status, a.public_key, a.brand_color, a.logo_url, a.plan_id,
           a.credits_balance, a.trial_credits_granted, a.current_period_end,
           a.created_at, a.updated_at,
           p.name AS plan_name, p.billing_type AS plan_billing_type
    FROM agencies a
    LEFT JOIN plans p ON p.id = a.plan_id
"""


async def _unique_slug(conn, name: str) -> str:
    base = _slugify(name)
    taken = await conn.fetchval("SELECT 1 FROM agencies WHERE slug = $1", base)
    return base if not taken else f"{base}-{secrets.token_hex(3)}"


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
                RETURNING id, email, full_name, role, agency_id, is_active, created_at, last_login_at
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


async def get_agency(agency_id: int) -> dict | None:
    return _row(await get_pool().fetchrow(_AGENCY_SELECT + " WHERE a.id = $1", agency_id))


async def get_agency_by_public_key(public_key: str) -> dict | None:
    return _row(await get_pool().fetchrow(_AGENCY_SELECT + " WHERE a.public_key = $1", public_key))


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
               COALESCE(l.leads_total, 0) AS leads_total
        FROM ({_AGENCY_SELECT}{where}) agg
        LEFT JOIN (
            SELECT agency_id, count(*) AS searches_30d FROM activity_events
            WHERE event_type = 'trip_search' AND created_at >= now() - interval '30 days'
            GROUP BY agency_id
        ) s ON s.agency_id = agg.id
        LEFT JOIN (
            SELECT agency_id, count(*) AS leads_total FROM leads GROUP BY agency_id
        ) l ON l.agency_id = agg.id
        ORDER BY agg.created_at DESC
    """
    return _rows(await get_pool().fetch(sql, *values))


_AGENCY_UPDATABLE = {
    "name", "contact_email", "contact_phone", "website", "status",
    "brand_color", "logo_url", "plan_id", "current_period_end",
}


async def update_agency(agency_id: int, **fields: Any) -> dict | None:
    if not fields:
        return await get_agency(agency_id)
    set_sql, values = _build_update("agencies", _AGENCY_UPDATABLE, fields)
    values.append(agency_id)
    await get_pool().execute(
        f"UPDATE agencies SET {set_sql}, updated_at = now() WHERE id = ${len(values)}", *values
    )
    return await get_agency(agency_id)


async def rotate_public_key(agency_id: int) -> dict | None:
    await get_pool().execute(
        "UPDATE agencies SET public_key = $2, updated_at = now() WHERE id = $1",
        agency_id, generate_public_key(),
    )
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
    return await get_agency(agency_id)


# --- users ----------------------------------------------------------------

_USER_COLUMNS = "id, email, full_name, role, agency_id, is_active, created_at, last_login_at"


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


async def touch_login(user_id: int) -> None:
    await get_pool().execute("UPDATE users SET last_login_at = now() WHERE id = $1", user_id)


async def list_agency_users(agency_id: int) -> list[dict]:
    return _rows(await get_pool().fetch(
        f"SELECT {_USER_COLUMNS} FROM users WHERE agency_id = $1 ORDER BY created_at ASC", agency_id
    ))


async def set_agency_user_active(agency_id: int, user_id: int, is_active: bool) -> dict | None:
    return _row(await get_pool().fetchrow(
        f"UPDATE users SET is_active = $3 WHERE id = $2 AND agency_id = $1 RETURNING {_USER_COLUMNS}",
        agency_id, user_id, is_active,
    ))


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
    "description, features, is_active, sort_order, created_at"
)
_PLAN_UPDATABLE = {
    "name", "billing_type", "price_cents", "currency", "included_credits",
    "description", "features", "is_active", "sort_order",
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
                           description, features, is_active, sort_order)
        VALUES ($1, $2, $3, $4, $5, $6, $7, $8::jsonb, $9, $10)
        RETURNING {_PLAN_COLUMNS}
        """,
        fields["code"], fields["name"], fields["billing_type"], fields["price_cents"],
        fields.get("currency", "USD"), fields["included_credits"], fields.get("description", ""),
        fields.get("features", []), fields.get("is_active", True), fields.get("sort_order", 0),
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
    row = await conn.fetchrow(
        """
        UPDATE agencies SET credits_balance = credits_balance + $2, updated_at = now()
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
    return row["credits_balance"]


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
        "UPDATE invoices SET stripe_checkout_session_id = $2 WHERE id = $1", invoice_id, session_id
    )


async def get_invoice_by_stripe_session(session_id: str) -> dict | None:
    return _row(await get_pool().fetchrow(_INVOICE_SELECT + " WHERE i.stripe_checkout_session_id = $1", session_id))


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
    return await get_package(package_id) if row else None


async def withdraw_agency_package(agency_id: int, package_id: int) -> dict | None:
    row = await get_pool().fetchrow(
        "UPDATE packages SET status = 'removed', updated_at = now() WHERE id = $1 AND agency_id = $2 RETURNING id",
        package_id, agency_id,
    )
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
    return await get_package(package_id) if row else None


async def list_live_packages(agency_id: int | None = None, destination: str | None = None) -> list[dict]:
    """Most-viewed/most-enquired packages first (see popularity_score in
    _PACKAGE_SELECT) — travelers land on what other travelers have
    actually engaged with, not just the newest submissions. Ties (the
    common case: a brand new package with no views yet) fall back to
    newest first, so it isn't stuck at the bottom of an all-zero sort."""
    conditions, values = [_LIVE_PACKAGE_CONDITION], []
    if agency_id is not None:
        values.append(agency_id)
        conditions.append(f"pk.agency_id = ${len(values)}")
    if destination:
        values.append(f"%{destination.lower()}%")
        conditions.append(f"lower(pk.destination) LIKE ${len(values)}")
    return _rows(await get_pool().fetch(
        f"{_PACKAGE_SELECT} WHERE {' AND '.join(conditions)} ORDER BY popularity_score DESC, pk.created_at DESC",
        *values,
    ))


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
    await get_pool().execute(
        """
        INSERT INTO activity_events (agency_id, thread_id, visitor_ref, event_type, metadata)
        VALUES ($1, $2, $3, $4, $5::jsonb)
        """,
        agency_id, thread_id, ref, event_type, metadata or {},
    )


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
            charged = False
            if agency_id is not None and cost > 0:
                charged = await _adjust_credits_conn(conn, agency_id, -cost, event_type, reference) is not None
            meta["credits_charged"] = cost if charged else 0
            ref = security.visitor_ref(agency_id, visitor_id) if visitor_id else None
            await conn.execute(
                """
                INSERT INTO activity_events (agency_id, thread_id, visitor_ref, event_type, metadata)
                VALUES ($1, $2, $3, $4, $5::jsonb)
                """,
                agency_id, thread_id, ref, event_type, meta,
            )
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


# --- agency-scoped leads ----------------------------------------------------

_LEAD_STATUSES = {"new", "contacted", "quoted", "booked", "lost"}

_LEAD_SELECT = """
    SELECT l.id, l.name, l.email, l.phone, l.status, l.notes, l.source, l.created_at, l.updated_at,
           COALESCE(ts.plans_count, 0) AS plans_count,
           ts.last_destination, ts.last_start_date, ts.last_end_date, ts.last_adults,
           ts.last_plan_at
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
"""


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
        f"{_LEAD_SELECT} WHERE {where} ORDER BY l.updated_at DESC LIMIT ${len(values) - 1} OFFSET ${len(values)}",
        *values,
    )
    return _rows(rows), total


async def get_agency_lead(agency_id: int, lead_id: int) -> dict | None:
    pool = get_pool()
    lead = await pool.fetchrow(f"{_LEAD_SELECT} WHERE l.id = $1 AND l.agency_id = $2", lead_id, agency_id)
    if lead is None:
        return None
    plans = await pool.fetch(
        """
        SELECT id, thread_id, query, trip_request, itinerary, status, created_at, completed_at
        FROM trip_searches WHERE lead_id = $1 ORDER BY created_at DESC
        """,
        lead_id,
    )
    return {**dict(lead), "plans": _rows(plans)}


async def update_agency_lead(agency_id: int, lead_id: int, **fields: Any) -> dict | None:
    if "status" in fields and fields["status"] not in _LEAD_STATUSES:
        raise ValueError("invalid lead status")
    if not fields:
        return await get_agency_lead(agency_id, lead_id)
    set_sql, values = _build_update("leads", {"status", "notes"}, fields)
    values.extend([lead_id, agency_id])
    row = await get_pool().fetchrow(
        f"UPDATE leads SET {set_sql}, updated_at = now() WHERE id = ${len(values) - 1} AND agency_id = ${len(values)} RETURNING id",
        *values,
    )
    return await get_agency_lead(agency_id, lead_id) if row else None


def utcnow() -> datetime:
    return datetime.now(timezone.utc)


__all__ = ["asyncpg"]
