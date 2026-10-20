"""Read-only aggregate queries behind the agency and super-admin dashboards.

Every function takes `agency_id=None` to mean "the whole platform" (all
agencies plus direct, non-widget traffic) — the agency dashboard always
passes its own id, the super-admin overview passes None.

Visitor attribution here always goes through `activity_events.visitor_ref`
/ `threads.visitor_ref` — a one-way, per-agency pseudonym of the raw
X-Visitor-Id (see app/platform/security.visitor_ref) — never the raw id,
which is also the sole credential that authorizes acting as that browser's
threads. One consequence worth knowing: because the same physical browser
gets a *different*, unlinkable ref per agency by design, the platform-wide
`unique_visitors` count (agency_id=None) counts distinct (agency, browser)
pairs rather than distinct physical browsers — a traveler who used two
different agencies' widgets counts twice. That's the intended trade for
making the refs themselves useless for cross-agency correlation.
"""
import time
from datetime import datetime, timedelta, timezone
from functools import wraps
from typing import Any, Callable, TypeVar

from app.db.pool import get_pool

_T = TypeVar("_T")
_DASHBOARD_CACHE_TTL_SECONDS = 60.0
_dashboard_cache: dict[tuple, tuple[float, Any]] = {}


def _ttl_cached(fn: Callable[..., _T]) -> Callable[..., _T]:
    """Caches a dashboard-overview query in process memory for a short TTL
    — these are read on every dashboard page load but only need to be
    fresh to within about a minute, and recompute several aggregate
    queries each time (see agency_overview/platform_overview/agency_stats
    below) that get linearly more expensive as activity_events/invoices
    grow. Not shared across instances (see the in-memory-state notes
    elsewhere in this app, e.g. ws_manager.py) — fine for a single-instance
    deployment; a multi-instance one would just see each instance compute
    its own cache independently, which is still correct, just not shared.
    The natural cache key space (per agency_id × days) stays small, so no
    eviction/bound is needed here the way the rate limiter needs one."""

    @wraps(fn)
    async def wrapper(*args: Any, **kwargs: Any) -> _T:
        key = (fn.__name__, args, tuple(sorted(kwargs.items())))
        now = time.monotonic()
        cached = _dashboard_cache.get(key)
        if cached is not None and now - cached[0] < _DASHBOARD_CACHE_TTL_SECONDS:
            return cached[1]
        result = await fn(*args, **kwargs)
        _dashboard_cache[key] = (now, result)
        return result

    return wrapper

_FUNNEL_SQL = """
    SELECT
        count(*) FILTER (WHERE event_type = 'session_started') AS sessions,
        count(DISTINCT visitor_ref) AS unique_visitors,
        count(*) FILTER (WHERE event_type = 'trip_search') AS trip_searches,
        count(*) FILTER (WHERE event_type = 'plan_generated') AS plans_generated,
        count(*) FILTER (WHERE event_type = 'plan_downloaded') AS plans_downloaded,
        count(*) FILTER (WHERE event_type = 'flight_search') AS flight_searches,
        count(*) FILTER (WHERE event_type = 'hotel_search') AS hotel_searches,
        count(*) FILTER (WHERE event_type = 'package_enquiry') AS package_enquiries
    FROM activity_events
    WHERE ($1::bigint IS NULL OR agency_id = $1) AND created_at >= $2 AND created_at < $3
"""


def _window(days: int) -> tuple[datetime, datetime, datetime]:
    now = datetime.now(timezone.utc)
    start = now - timedelta(days=days)
    prev_start = start - timedelta(days=days)
    return prev_start, start, now


async def _funnel(conn, agency_id: int | None, start: datetime, end: datetime) -> dict:
    row = dict(await conn.fetchrow(_FUNNEL_SQL, agency_id, start, end))
    row["new_leads"] = await conn.fetchval(
        "SELECT count(*) FROM leads WHERE ($1::bigint IS NULL OR agency_id = $1) AND created_at >= $2 AND created_at < $3",
        agency_id, start, end,
    )
    row["credits_used"] = await conn.fetchval(
        """
        SELECT COALESCE(-sum(delta), 0) FROM credit_transactions
        WHERE ($1::bigint IS NULL OR agency_id = $1) AND created_at >= $2 AND created_at < $3
          -- Actual feature usage only — not manual admin corrections
          -- (which aren't "usage" at all) and not refunds of a failed
          -- search (a positive delta, already excluded by being >= 0, but
          -- named here for clarity: refund_failed_search should never
          -- appear as a *debit* in the first place).
          AND reason IN ('trip_search', 'plan_download', 'plan_downloaded', 'flight_search', 'hotel_search',
                         'booking_completed', 'lead_created', 'proposal_generated', 'agency_plan_generated')
        """,
        agency_id, start, end,
    )
    return row


async def _daily_series(conn, agency_id: int | None, days: int) -> list[dict]:
    rows = await conn.fetch(
        """
        SELECT d::date AS day,
               count(e.id) FILTER (WHERE e.event_type = 'trip_search') AS searches,
               count(e.id) FILTER (WHERE e.event_type = 'plan_downloaded') AS downloads,
               count(DISTINCT e.visitor_ref) AS visitors
        FROM generate_series((now() - make_interval(days => $2 - 1))::date, now()::date, interval '1 day') d
        LEFT JOIN activity_events e
               ON ($1::bigint IS NULL OR e.agency_id = $1)
              AND e.created_at >= d AND e.created_at < d + interval '1 day'
        GROUP BY d ORDER BY d
        """,
        agency_id, days,
    )
    return [dict(r) for r in rows]


async def _top_destinations(conn, agency_id: int | None, start: datetime, limit: int = 8) -> list[dict]:
    rows = await conn.fetch(
        """
        SELECT initcap(lower(trim(ts.trip_request->>'destination'))) AS destination,
               count(*) AS searches,
               count(ts.lead_id) AS converted
        FROM trip_searches ts JOIN threads t ON t.id = ts.thread_id
        WHERE ($1::bigint IS NULL OR t.agency_id = $1) AND ts.created_at >= $2
          AND NOT t.is_agency_internal
          AND COALESCE(trim(ts.trip_request->>'destination'), '') <> ''
        GROUP BY 1 ORDER BY 2 DESC, 1 ASC LIMIT $3
        """,
        agency_id, start, limit,
    )
    return [dict(r) for r in rows]


async def recent_activity(agency_id: int | None, limit: int = 12) -> list[dict]:
    rows = await get_pool().fetch(
        """
        SELECT e.id, e.event_type, e.visitor_ref AS visitor_id, e.thread_id, e.metadata, e.created_at,
               e.agency_id, a.name AS agency_name, t.title AS thread_title,
               l.id AS lead_id, l.name AS lead_name, l.email AS lead_email
        FROM activity_events e
        LEFT JOIN agencies a ON a.id = e.agency_id
        LEFT JOIN threads t ON t.id = e.thread_id
        LEFT JOIN leads l ON l.id = CASE WHEN e.metadata ? 'lead_id' THEN (e.metadata->>'lead_id')::bigint END
        WHERE ($1::bigint IS NULL OR e.agency_id = $1)
        ORDER BY e.created_at DESC, e.id DESC LIMIT $2
        """,
        agency_id, limit,
    )
    return [dict(r) for r in rows]


@_ttl_cached
async def agency_overview(agency_id: int, days: int = 30) -> dict:
    prev_start, start, now = _window(days)
    pool = get_pool()
    async with pool.acquire() as conn:
        current = await _funnel(conn, agency_id, start, now)
        previous = await _funnel(conn, agency_id, prev_start, start)
        series = await _daily_series(conn, agency_id, days)
        destinations = await _top_destinations(conn, agency_id, start)
        lead_status = await conn.fetch(
            "SELECT status, count(*) AS count FROM leads WHERE agency_id = $1 GROUP BY status",
            agency_id,
        )
        live_packages = await conn.fetchval(
            """
            SELECT count(*) FROM packages
            WHERE agency_id = $1 AND status = 'approved'
              AND (starts_at IS NULL OR starts_at <= now()) AND (ends_at IS NULL OR ends_at > now())
            """,
            agency_id,
        )
    return {
        "days": days,
        "current": current,
        "previous": previous,
        "series": series,
        "top_destinations": destinations,
        "lead_status": {r["status"]: r["count"] for r in lead_status},
        "live_packages": live_packages,
        "recent_activity": await recent_activity(agency_id, limit=12),
    }


async def list_visitors(agency_id: int, *, days: int = 30, limit: int = 50, offset: int = 0) -> tuple[list[dict], int]:
    """One row per anonymous visitor (browser) with their journey counts
    and — once they've downloaded a plan or enquired about a package — the
    lead they turned into."""
    _, start, _ = _window(days)
    pool = get_pool()
    total = await pool.fetchval(
        """
        SELECT count(DISTINCT visitor_ref) FROM activity_events
        WHERE agency_id = $1 AND visitor_ref IS NOT NULL AND created_at >= $2
        """,
        agency_id, start,
    )
    rows = await pool.fetch(
        """
        WITH v AS (
            SELECT visitor_ref,
                   min(created_at) AS first_seen,
                   max(created_at) AS last_seen,
                   count(DISTINCT thread_id) AS trips,
                   count(*) FILTER (WHERE event_type = 'trip_search') AS searches,
                   count(*) FILTER (WHERE event_type = 'plan_generated') AS plans_generated,
                   count(*) FILTER (WHERE event_type = 'plan_downloaded') AS downloads,
                   count(*) FILTER (WHERE event_type IN ('flight_search', 'hotel_search')) AS tool_searches,
                   count(*) FILTER (WHERE event_type = 'package_enquiry') AS enquiries
            FROM activity_events
            WHERE agency_id = $1 AND visitor_ref IS NOT NULL AND created_at >= $2
            GROUP BY visitor_ref
        )
        SELECT v.visitor_ref AS visitor_id, v.first_seen, v.last_seen, v.trips, v.searches,
               v.plans_generated, v.downloads, v.tool_searches, v.enquiries,
               lead.id AS lead_id, lead.name AS lead_name, lead.email AS lead_email,
               lead.phone AS lead_phone, lead.status AS lead_status, dest.destinations,
               -- Same per-lead "new message" signal as the Leads list (see
               -- repo._LEAD_SELECT) — a visitor who's since messaged the
               -- agency on WhatsApp gets flagged here too.
               COALESCE(wc.last_inbound_at > wc.last_read_at, FALSE) AS whatsapp_unread
        FROM v
        LEFT JOIN LATERAL (
            SELECT l.id, l.name, l.email, l.phone, l.status
            FROM activity_events e2
            JOIN leads l ON l.id = (e2.metadata->>'lead_id')::bigint
            WHERE e2.agency_id = $1 AND e2.visitor_ref = v.visitor_ref AND e2.metadata ? 'lead_id'
            ORDER BY e2.created_at DESC LIMIT 1
        ) lead ON TRUE
        LEFT JOIN LATERAL (
            SELECT array_agg(DISTINCT initcap(lower(trim(ts.trip_request->>'destination'))))
                   FILTER (WHERE COALESCE(trim(ts.trip_request->>'destination'), '') <> '') AS destinations
            FROM trip_searches ts JOIN threads t ON t.id = ts.thread_id
            WHERE t.visitor_ref = v.visitor_ref AND t.agency_id = $1
        ) dest ON TRUE
        LEFT JOIN whatsapp_conversations wc ON wc.lead_id = lead.id
        -- A WhatsApp reply doesn't always create a fresh activity_event
        -- (a mid-flow selection answer resumes the graph turn without
        -- recording a new "trip_search" event — see runner.py), so
        -- v.last_seen alone can lag behind real WhatsApp activity.
        ORDER BY GREATEST(v.last_seen, wc.last_inbound_at) DESC
        LIMIT $3 OFFSET $4
        """,
        agency_id, start, limit, offset,
    )
    return [dict(r) for r in rows], total


async def get_visitor(agency_id: int, visitor_ref_value: str) -> dict | None:
    """`visitor_ref_value` is the per-agency pseudonym returned by
    list_visitors/recent_activity (aliased there as "visitor_id" — see
    security.visitor_ref) — not a raw X-Visitor-Id, and not reversible
    back to one; it's matched directly against the stored visitor_ref
    columns below."""
    pool = get_pool()
    events = await pool.fetch(
        """
        SELECT e.id, e.event_type, e.thread_id, e.metadata, e.created_at, t.title AS thread_title
        FROM activity_events e LEFT JOIN threads t ON t.id = e.thread_id
        WHERE e.agency_id = $1 AND e.visitor_ref = $2
        ORDER BY e.created_at DESC, e.id DESC LIMIT 200
        """,
        agency_id, visitor_ref_value,
    )
    if not events:
        return None
    trips = await pool.fetch(
        """
        SELECT ts.id, ts.thread_id, t.title AS thread_title, ts.query, ts.trip_request, ts.status,
               ts.lead_id, ts.created_at, ts.completed_at,
               (ts.itinerary IS NOT NULL) AS has_itinerary,
               ts.itinerary, ts.pdf_url
        FROM trip_searches ts JOIN threads t ON t.id = ts.thread_id
        WHERE t.agency_id = $1 AND t.visitor_ref = $2
        ORDER BY ts.created_at DESC LIMIT 100
        """,
        agency_id, visitor_ref_value,
    )
    lead = await pool.fetchrow(
        """
        SELECT l.id, l.name, l.email, l.phone, l.status
        FROM activity_events e JOIN leads l ON l.id = (e.metadata->>'lead_id')::bigint
        WHERE e.agency_id = $1 AND e.visitor_ref = $2 AND e.metadata ? 'lead_id'
        ORDER BY e.created_at DESC LIMIT 1
        """,
        agency_id, visitor_ref_value,
    )
    return {
        "visitor_id": visitor_ref_value,
        "events": [dict(r) for r in events],
        "trips": [dict(r) for r in trips],
        "lead": dict(lead) if lead else None,
    }


@_ttl_cached
async def platform_overview(days: int = 30) -> dict:
    prev_start, start, now = _window(days)
    pool = get_pool()
    async with pool.acquire() as conn:
        agencies = dict(await conn.fetchrow(
            """
            SELECT count(*) AS total,
                   count(*) FILTER (WHERE status = 'active') AS active,
                   count(*) FILTER (WHERE status = 'pending') AS pending,
                   count(*) FILTER (WHERE status = 'suspended') AS suspended,
                   count(*) FILTER (WHERE created_at >= $1) AS new_in_period,
                   COALESCE(sum(credits_balance), 0) AS credits_outstanding
            FROM agencies
            WHERE NOT is_platform_owned  -- the platform's own agency is not a customer: counted separately below
            """,
            start,
        ))
        revenue = dict(await conn.fetchrow(
            """
            SELECT COALESCE(sum(amount_cents) FILTER (WHERE paid_at >= $1), 0) AS period_cents,
                   COALESCE(sum(amount_cents) FILTER (WHERE paid_at >= $2 AND paid_at < $1), 0) AS previous_cents,
                   COALESCE(sum(amount_cents), 0) AS all_time_cents
            FROM invoices WHERE status = 'paid'
            """,
            start, prev_start,
        ))
        revenue["mrr_cents"] = await conn.fetchval(
            """
            SELECT COALESCE(sum(CASE p.billing_type WHEN 'monthly' THEN p.price_cents
                                                    WHEN 'annual' THEN p.price_cents / 12
                                                    ELSE 0 END), 0)
            FROM agencies a JOIN plans p ON p.id = a.plan_id
            WHERE a.status = 'active' AND a.current_period_end > now() AND NOT a.is_platform_owned
            """
        )
        revenue_by_month = await conn.fetch(
            """
            SELECT to_char(m, 'YYYY-MM') AS month, COALESCE(sum(i.amount_cents), 0) AS revenue_cents
            FROM generate_series(date_trunc('month', now()) - interval '5 months',
                                 date_trunc('month', now()), interval '1 month') m
            LEFT JOIN invoices i ON i.status = 'paid' AND i.paid_at >= m AND i.paid_at < m + interval '1 month'
            GROUP BY m ORDER BY m
            """
        )
        current = await _funnel(conn, None, start, now)
        previous = await _funnel(conn, None, prev_start, start)
        series = await _daily_series(conn, None, days)
        destinations = await _top_destinations(conn, None, start)
        # Searches on the platform's own site: its agency's events (and any pre-migration unowned ones).
        direct_searches = await conn.fetchval(
            """
            SELECT count(*) FROM activity_events e
            WHERE (e.agency_id IS NULL OR e.agency_id IN (SELECT id FROM agencies WHERE is_platform_owned))
              AND e.event_type = 'trip_search' AND e.created_at >= $1
            """,
            start,
        )
        top_agencies = await conn.fetch(
            """
            SELECT a.id, a.name, a.status, a.credits_balance, p.name AS plan_name,
                   count(e.id) FILTER (WHERE e.event_type = 'trip_search') AS searches,
                   count(e.id) FILTER (WHERE e.event_type = 'plan_downloaded') AS downloads
            FROM agencies a
            LEFT JOIN plans p ON p.id = a.plan_id
            LEFT JOIN activity_events e ON e.agency_id = a.id AND e.created_at >= $1
            WHERE NOT a.is_platform_owned
            GROUP BY a.id, p.name
            ORDER BY searches DESC, downloads DESC, a.name ASC
            LIMIT 6
            """,
            start,
        )
        low_credit = await conn.fetch(
            """
            SELECT id, name, credits_balance FROM agencies
            WHERE status = 'active' AND credits_balance < 20 AND NOT is_platform_owned
            ORDER BY credits_balance ASC, name ASC LIMIT 6
            """
        )
        pending_agencies = await conn.fetch(
            """
            SELECT id, name, contact_email, website, created_at FROM agencies
            WHERE status = 'pending' AND NOT is_platform_owned ORDER BY created_at ASC LIMIT 6
            """
        )
        pending_packages = await conn.fetchval("SELECT count(*) FROM packages WHERE status = 'pending'")
        pending_invoices = dict(await conn.fetchrow(
            "SELECT count(*) AS count, COALESCE(sum(amount_cents), 0) AS amount_cents FROM invoices WHERE status = 'pending'"
        ))
    main_agency = await _main_agency_block(days, current)
    return {
        "days": days,
        "main_agency": main_agency,
        "agencies": agencies,
        "revenue": revenue,
        "revenue_by_month": [dict(r) for r in revenue_by_month],
        "current": current,
        "previous": previous,
        "series": series,
        "top_destinations": destinations,
        "direct_searches": direct_searches,
        "top_agencies": [dict(r) for r in top_agencies],
        "low_credit_agencies": [dict(r) for r in low_credit],
        "pending_agencies": [dict(r) for r in pending_agencies],
        "pending_packages": pending_packages,
        "pending_invoices": pending_invoices,
        "recent_activity": await recent_activity(None, limit=12),
    }


_ADDITIVE = ("trips", "plan_downloads", "new_leads", "package_enquiries", "flight_searches", "hotel_searches")


async def _main_agency_block(days: int, platform_current: dict) -> dict | None:
    """Plan To Travel's own site, reported on its own and set against everyone else. `current` (platform
    wide, above) INCLUDES the main agency exactly once; `independent_current` is that total minus the main
    agency's own figures, so main + independent == platform and nothing is counted twice."""
    from app.platform import repo

    main = await repo.get_platform_agency()
    if main is None:
        return None
    overview = await agency_overview(main["id"], days)
    mine = overview["current"]
    independent = {
        k: max(0, (platform_current.get(k) or 0) - (mine.get(k) or 0))
        for k, v in platform_current.items() if isinstance(v, (int, float)) and not isinstance(v, bool)
    }
    return {
        "agency": {"id": main["id"], "name": main["name"], "slug": main["slug"]},
        "overview": overview,
        "independent_current": independent,
        "bookings": await repo.get_booking_financial_totals(agency_id=main["id"]),
    }


@_ttl_cached
async def agency_stats(agency_id: int, days: int = 30) -> dict:
    """Compact numbers for the super admin's agency detail page."""
    _, start, now = _window(days)
    async with get_pool().acquire() as conn:
        stats = await _funnel(conn, agency_id, start, now)
        stats["leads_total"] = await conn.fetchval("SELECT count(*) FROM leads WHERE agency_id = $1", agency_id)
        stats["revenue_cents"] = await conn.fetchval(
            "SELECT COALESCE(sum(amount_cents), 0) FROM invoices WHERE agency_id = $1 AND status = 'paid'", agency_id
        )
        stats["series"] = await _daily_series(conn, agency_id, days)
    return stats
