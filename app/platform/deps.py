"""FastAPI dependencies: dashboard authentication/roles, widget tenancy
(agency public key + anonymous visitor id), and a small login rate limiter.
"""
import re
import time
from collections import OrderedDict, deque
from dataclasses import dataclass
from datetime import datetime, timezone

import jwt
from fastapi import Depends, Header, HTTPException, Request, status
from fastapi.security import HTTPAuthorizationCredentials, HTTPBearer

from app.platform import repo
from app.platform.security import decode_access_token

_bearer = HTTPBearer(auto_error=False)

AGENCY_ROLES = {"agency_admin", "agency_agent"}


@dataclass(frozen=True)
class CurrentUser:
    id: int
    email: str
    full_name: str
    role: str
    agency_id: int | None
    # True for a super admin working inside the main agency's dashboard through an explicit, short-lived
    # acting session. Such a user is an agency_admin for every authorization check (never a super admin).
    acting_super_admin: bool = False

    @property
    def is_super_admin(self) -> bool:
        return self.role == "super_admin"


def _unauthorized(detail: str = "Not authenticated") -> HTTPException:
    return HTTPException(
        status_code=status.HTTP_401_UNAUTHORIZED,
        detail=detail,
        headers={"WWW-Authenticate": "Bearer"},
    )


async def get_current_user(
    creds: HTTPAuthorizationCredentials | None = Depends(_bearer),
) -> CurrentUser:
    if creds is None or not creds.credentials:
        raise _unauthorized()
    try:
        claims = decode_access_token(creds.credentials)
        user_id = int(claims["sub"])
        issued_at = datetime.fromtimestamp(int(claims["iat"]), tz=timezone.utc)
    except (jwt.PyJWTError, KeyError, ValueError, TypeError):
        raise _unauthorized("Session expired or invalid — please sign in again.")

    # Role/agency/active/password come from the DB row, not the token
    # claims, so a deactivated user, a changed role, or a password reset
    # all take effect immediately rather than whenever the token happens to
    # expire — a stolen token can't outlive the very password reset meant
    # to invalidate it.
    user = await repo.get_user_auth_state(user_id)
    if user is None or not user["is_active"]:
        raise _unauthorized("This account is no longer active.")
    # password_changed_at is stamped from this same app-server clock (see
    # repo.set_user_password / create_user), not Postgres's now(), so this
    # comparison is never subject to DB-vs-app clock drift. Both sides are
    # floored to whole seconds before comparing, matching a JWT `iat`'s
    # actual precision (NumericDate is integer seconds — decode_access_token
    # necessarily floors it, while password_changed_at keeps microseconds),
    # so a token minted in the very same request that just set the
    # password (signup, or a reset followed immediately by login) is never
    # spuriously rejected purely from that truncation — only a token whose
    # whole-second bucket is genuinely *before* the change is.
    if int(user["password_changed_at"].timestamp()) > int(issued_at.timestamp()):
        raise _unauthorized("Your password was changed — please sign in again.")
    acting = claims.get("act")
    if acting is not None:
        # Only a user who is STILL a super admin in the database may act, and only inside the
        # platform-owned agency; anything else (a demoted admin, a forged claim for another agency)
        # is refused outright rather than silently downgraded.
        main_id = await repo.get_platform_agency_id()
        if user["role"] != "super_admin" or main_id is None or acting != main_id:
            raise _unauthorized("Session expired or invalid — please sign in again.")
        return CurrentUser(
            id=user["id"], email=user["email"], full_name=user["full_name"],
            role="agency_admin", agency_id=main_id, acting_super_admin=True,
        )
    return CurrentUser(
        id=user["id"],
        email=user["email"],
        full_name=user["full_name"],
        role=user["role"],
        agency_id=user["agency_id"],
    )


async def require_super_admin(user: CurrentUser = Depends(get_current_user)) -> CurrentUser:
    if not user.is_super_admin:
        raise HTTPException(status_code=403, detail="Super admin access required.")
    return user


async def require_agency_user(user: CurrentUser = Depends(get_current_user)) -> CurrentUser:
    if user.role not in AGENCY_ROLES or user.agency_id is None:
        raise HTTPException(status_code=403, detail="Agency account required.")
    return user


async def require_agency_admin(user: CurrentUser = Depends(require_agency_user)) -> CurrentUser:
    if user.role != "agency_admin":
        raise HTTPException(status_code=403, detail="Only the agency's admin can do that.")
    return user


# --- widget tenancy -----------------------------------------------------------

# Visitor ids are generated client-side (crypto.randomUUID) and are just an
# opaque, per-browser attribution handle — anything outside this shape is
# ignored rather than stored, so the header can't be used to stuff
# arbitrary text into the DB.
_VISITOR_ID_RE = re.compile(r"^[A-Za-z0-9_-]{8,64}$")
_AGENCY_KEY_RE = re.compile(r"^pk_[A-Za-z0-9_-]{16,64}$")


def clean_visitor_id(raw: str | None) -> str | None:
    if raw and _VISITOR_ID_RE.match(raw):
        return raw
    return None


@dataclass(frozen=True)
class WidgetContext:
    """Who a public/widget request is on behalf of. Direct traffic on the platform's own site (no agency
    key) belongs to Plan To Travel's own platform-owned agency, so `agency` is that row and `is_main` is
    True; for an independent agency's widget it is that agency. It is None only before the first
    startup seed has created the main agency. Always resolved on the server, never from a client id."""
    agency: dict | None
    visitor_id: str | None

    @property
    def agency_id(self) -> int | None:
        """Who OWNS what this request creates (leads, threads, events, bookings)."""
        return self.agency["id"] if self.agency else None

    @property
    def is_main(self) -> bool:
        return bool(self.agency and self.agency.get("is_platform_owned"))

    @property
    def marketplace_agency_id(self) -> int | None:
        """The scope for marketplace-wide views (all packages, platform-wide popular searches). The
        main site is the marketplace itself, so it sees everything; an independent widget sees its own."""
        return None if self.is_main else self.agency_id


# A super-admin-only entitlement (agencies.enabled_features — see
# schema.sql) controlling which traveler-facing sections of the widget are
# actually turned on for a given agency, e.g. one that doesn't sell hotels
# gets "hotels" switched off so that tab/search is hidden in the UI AND
# rejected here server-side, rather than just quietly returning real
# results for a service the agency never agreed to offer. Every key here
# must match a key in that column's default JSON exactly (see
# AdminAgencyUpdate's validator in schemas.py, which uses this same set).
AGENCY_FEATURE_KEYS = {"plan_with_ai", "flights", "hotels", "packages", "popular_searches"}


def require_feature(ctx: WidgetContext, feature: str) -> None:
    """No-op for the main site (every feature is always available there). For an independent
    agency's own widget, raises
    403 if a super admin has turned this feature off for them. Missing
    from the stored JSON (e.g. an agency row from before this key existed)
    defaults to enabled, matching the column's own DEFAULT."""
    if ctx.agency is None or ctx.is_main:
        return
    if not (ctx.agency.get("enabled_features") or {}).get(feature, True):
        raise HTTPException(status_code=403, detail="This feature isn't available on this agency's planner.")


async def resolve_agency_key(raw_key: str | None) -> tuple[dict | None, str | None]:
    """Returns (agency, problem). problem is None when the key is absent
    (direct traffic) or resolves to an active agency."""
    if not raw_key:
        return None, None
    if not _AGENCY_KEY_RE.match(raw_key):
        return None, "invalid"
    agency = await repo.get_agency_by_public_key(raw_key)
    if agency is None:
        return None, "invalid"
    if agency["status"] != "active":
        return agency, "inactive"
    return agency, None


STAFF_BOOKING_KEY = "_booked_by_staff"


async def _agency_staff_member(agency: dict, authorization: str | None) -> "CurrentUser | None":
    """The signed-in staff member of THIS agency behind a booking request, or None. Checked on the server from the dashboard token (the browser
    only forwards it): the user must be active, an agency admin or agent, and belong to the agency whose site is being used, so a customer
    cannot claim it and one agency's staff get nothing on another agency's site."""
    if not authorization or authorization[:7].lower() != "bearer " or agency.get("is_platform_owned"):
        return None
    try:
        user = await get_current_user(HTTPAuthorizationCredentials(scheme="Bearer", credentials=authorization[7:].strip()))
    except HTTPException:
        return None
    if user.role not in ("agency_admin", "agency_agent") or user.acting_super_admin or user.agency_id != agency.get("id"):
        return None
    return user


async def get_widget_context(
    x_agency_key: str | None = Header(default=None),
    x_visitor_id: str | None = Header(default=None),
    authorization: str | None = Header(default=None),
) -> WidgetContext:
    agency, problem = await resolve_agency_key(x_agency_key)
    if agency is None and problem is None:
        # No key: direct traffic on Plan To Travel's own site, owned by its platform agency.
        agency = await repo.get_platform_agency()
    if problem == "invalid":
        raise HTTPException(status_code=403, detail="This planner link isn't valid.")
    if problem == "inactive":
        raise HTTPException(
            status_code=403,
            detail=f"{agency['name']}'s AI planner is currently unavailable. Please contact them directly.",
        )
    staff = await _agency_staff_member(agency, authorization) if agency is not None else None
    if staff is not None:
        # The agency dict travels to the pricing code, which sees this and leaves the agency's own markup off (see quote_for_agency).
        agency = {**agency, STAFF_BOOKING_KEY: staff.id}
    return WidgetContext(agency=agency, visitor_id=clean_visitor_id(x_visitor_id))


def _as_datetime(value) -> datetime | None:
    if isinstance(value, datetime):
        return value if value.tzinfo else value.replace(tzinfo=timezone.utc)
    if isinstance(value, str):
        try:
            parsed = datetime.fromisoformat(value.replace("Z", "+00:00"))
        except ValueError:
            return None
        return parsed if parsed.tzinfo else parsed.replace(tzinfo=timezone.utc)
    return None


def grace_ends_at(agency: dict | None) -> datetime | None:
    """When an agency at zero credits is unpublished (its zero-credit clock plus the grace period)."""
    from datetime import timedelta

    from app.config import settings

    since = _as_datetime((agency or {}).get("credits_zero_since"))
    return since + timedelta(days=settings.zero_credit_grace_days) if since else None


def service_state(agency: dict | None) -> str:
    """'active'      credits left, or the platform's own agency: everything works.
    'grace'       credits are 0 but the grace period (30 days from reaching 0) has not run out: the planner stays
                  fully online and can still sell; the agency is emailed along the way.
    'unpublished' grace is over: the page opens, nothing that does work runs, customers are pointed to the main site."""
    if not agency or agency.get("is_platform_owned") or (agency.get("credits_balance") or 0) > 0:
        return "active"
    ends = grace_ends_at(agency)
    # No clock yet (an agency that was already at 0 before the grace existed) counts as in grace until the next
    # sweep stamps one: never unpublish anyone on a missing timestamp.
    return "unpublished" if ends is not None and datetime.now(timezone.utc) >= ends else "grace"


def service_paused(agency: dict | None) -> bool:
    return service_state(agency) == "unpublished"


def service_paused_detail(agency: dict) -> str:
    name = agency["name"]
    return (
        f"{name}'s planner is offline right now and isn't taking new searches, plans, enquiries or bookings. "
        "You can continue on Plan To Travel."
    )


def require_service(kind: str):
    """Dependency factory for every public action (kind: search | plan | enquiry | booking | download): refuses
    with 402 once the agency is unpublished, and remembers what it turned away so the agency can be told.
    Enforced here on the server; the frontend's banner and disabled controls are only a courtesy."""

    async def dependency(ctx: WidgetContext = Depends(get_widget_context)) -> WidgetContext:
        if service_paused(ctx.agency):
            await repo.record_missed_activity(ctx.agency_id, kind)
            raise HTTPException(status_code=402, detail=service_paused_detail(ctx.agency))
        return ctx

    return dependency


# --- login rate limiting --------------------------------------------------------

class SlidingWindowLimiter:
    """In-process sliding-window counter. Same single-instance tradeoff as
    the runner's per-thread locks — a multi-instance deployment would move
    this to Redis/Postgres.

    Bounded to at most `max_keys` distinct keys (an OrderedDict used as an
    LRU: touching a key moves it to the end, and the least-recently-touched
    key is evicted once the cap is hit) so a flood of one-off keys — many
    distinct emails from one IP, many distinct/spoofed IPs — can't grow
    this dict without bound and exhaust memory; the empty-queue pruning in
    `_recent_count` alone only reclaims a key the next time *that specific*
    key is looked up, which never happens for a key an attacker abandons
    after a single burst."""

    def __init__(self, max_events: int, window_seconds: float, max_keys: int = 50_000):
        self.max_events = max_events
        self.window = window_seconds
        self.max_keys = max_keys
        self._events: OrderedDict[str, deque[float]] = OrderedDict()

    def _recent_count(self, key: str, now: float) -> int:
        q = self._events.get(key)
        if not q:
            return 0
        while q and now - q[0] > self.window:
            q.popleft()
        if not q:
            del self._events[key]  # don't let one-off keys accumulate forever
            return 0
        self._events.move_to_end(key)
        return len(q)

    def is_limited(self, key: str) -> bool:
        return self._recent_count(key, time.monotonic()) >= self.max_events

    def hit(self, key: str) -> None:
        now = time.monotonic()
        self._recent_count(key, now)
        q = self._events.setdefault(key, deque())
        self._events.move_to_end(key)
        q.append(now)
        while len(self._events) > self.max_keys:
            self._events.popitem(last=False)

    def hit_and_check(self, key: str) -> bool:
        """Records one event for `key` and reports whether the limit is
        now exceeded, in a single synchronous call — no `await` can land
        between "record" and "check" the way it can between separate
        `is_limited()` + `hit()` calls, which is what lets a burst of
        concurrent requests all pass the check before any of them
        registers. Use this (called unconditionally, before any expensive
        work) wherever a caller currently does an `await` between checking
        and recording."""
        self.hit(key)
        return self._recent_count(key, time.monotonic()) > self.max_events

    def reset(self, key: str) -> None:
        self._events.pop(key, None)


# 10 attempts per email+IP per 15 minutes; a coarser 60 attempts per IP per
# 15 minutes regardless of email (so one IP can't bypass the first bucket
# by cycling through many different email addresses); 15 signups per IP
# per hour (generous enough for a demo/dev box with several people testing
# behind the same NAT/IP, while still bounding scripted mass signup).
login_limiter = SlidingWindowLimiter(max_events=10, window_seconds=15 * 60)
login_ip_limiter = SlidingWindowLimiter(max_events=60, window_seconds=15 * 60)
signup_limiter = SlidingWindowLimiter(max_events=15, window_seconds=60 * 60)


def client_ip(request: Request) -> str:
    """The caller's IP for rate limiting. X-Forwarded-For is honoured only
    when TRUST_PROXY_HEADERS is on (this app is behind a proxy you control
    that overwrites the header) — taking its last entry, the one the proxy
    itself appended, never a client-supplied leftmost value."""
    from app.config import settings  # local import: avoid a cycle at module load

    if settings.trust_proxy_headers:
        forwarded = request.headers.get("x-forwarded-for", "")
        parts = [p.strip() for p in forwarded.split(",") if p.strip()]
        if parts:
            return parts[-1][:64]
    return request.client.host if request.client else "unknown"
