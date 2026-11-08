"""Password hashing and access tokens for dashboard users.

Passwords use scrypt (stdlib `hashlib.scrypt` — memory-hard, on OWASP's
recommended list) with a per-password random salt; the parameters are
stored alongside the hash so they can be raised later without breaking
existing logins. Access tokens are short-lived HS256 JWTs.
"""
import asyncio
import base64
import hashlib
import hmac
import logging
import os
import secrets
from datetime import datetime, timedelta, timezone

import jwt

from app.config import settings

logger = logging.getLogger("trip_planner.platform.security")

_SCRYPT_N = 2**15
_SCRYPT_R = 8
_SCRYPT_P = 1
_SCRYPT_MAXMEM = 64 * 1024 * 1024
_DKLEN = 32
_JWT_ALGORITHM = "HS256"

_ephemeral_secret: str | None = None


def _b64e(raw: bytes) -> str:
    return base64.urlsafe_b64encode(raw).decode().rstrip("=")


def _b64d(text: str) -> bytes:
    return base64.urlsafe_b64decode(text + "=" * (-len(text) % 4))


def _hash_sync(password: str) -> str:
    salt = os.urandom(16)
    digest = hashlib.scrypt(
        password.encode(), salt=salt, n=_SCRYPT_N, r=_SCRYPT_R, p=_SCRYPT_P,
        maxmem=_SCRYPT_MAXMEM, dklen=_DKLEN,
    )
    return f"scrypt${_SCRYPT_N}${_SCRYPT_R}${_SCRYPT_P}${_b64e(salt)}${_b64e(digest)}"


def _verify_sync(password: str, stored: str) -> bool:
    try:
        algo, n, r, p, salt_b64, hash_b64 = stored.split("$")
        if algo != "scrypt":
            return False
        expected = _b64d(hash_b64)
        digest = hashlib.scrypt(
            password.encode(), salt=_b64d(salt_b64), n=int(n), r=int(r), p=int(p),
            maxmem=_SCRYPT_MAXMEM, dklen=len(expected),
        )
    except (ValueError, TypeError):
        return False
    return hmac.compare_digest(digest, expected)


# scrypt deliberately takes ~50-100ms of CPU — run it off the event loop so
# a burst of logins doesn't stall every other request.
async def hash_password(password: str) -> str:
    return await asyncio.to_thread(_hash_sync, password)


async def verify_password(password: str, stored: str) -> bool:
    return await asyncio.to_thread(_verify_sync, password, stored)


# Used to spend the same scrypt time on a login for an email that doesn't
# exist as for one that does, so response timing doesn't reveal which
# emails have accounts.
_DUMMY_HASH = _hash_sync(secrets.token_urlsafe(16))


async def burn_verify_time(password: str) -> None:
    await verify_password(password, _DUMMY_HASH)


_MIN_SECRET_BYTES = 32  # RFC 7518 §3.2: HS256 keys must be >= the hash size
_warned_short_secret = False


def resolve_jwt_secret() -> str:
    global _ephemeral_secret, _warned_short_secret
    if settings.jwt_secret:
        if len(settings.jwt_secret.encode()) < _MIN_SECRET_BYTES:
            if settings.environment == "production":
                raise RuntimeError(f"JWT_SECRET must be at least {_MIN_SECRET_BYTES} bytes in production.")
            if not _warned_short_secret:
                _warned_short_secret = True
                logger.warning("JWT_SECRET is shorter than %d bytes — use a longer random value.", _MIN_SECRET_BYTES)
        return settings.jwt_secret
    if settings.environment == "production":
        raise RuntimeError("JWT_SECRET must be set in production.")
    if _ephemeral_secret is None:
        _ephemeral_secret = secrets.token_urlsafe(48)
        logger.warning(
            "JWT_SECRET is not set — using an ephemeral key; dashboard sessions "
            "won't survive a restart. Set JWT_SECRET in .env."
        )
    return _ephemeral_secret


def create_access_token(user_id: int, role: str, agency_id: int | None, *, acting_agency_id: int | None = None) -> str:
    """`acting_agency_id` marks a super admin's explicit "work inside the main agency's dashboard" session.
    It is only honoured for a user who is still a super admin in the database and only for the
    platform-owned agency (see deps.get_current_user), and it is never a way to gain admin rights:
    inside it the user has the agency_admin role, so every /api/admin route refuses it."""
    now = datetime.now(timezone.utc)
    payload = {
        "sub": str(user_id),
        "role": role,
        "agency_id": agency_id,
        "iat": now,
        "exp": now + timedelta(hours=min(settings.jwt_ttl_hours, 8)) if acting_agency_id else now + timedelta(hours=settings.jwt_ttl_hours),
    }
    if acting_agency_id is not None:
        payload["act"] = acting_agency_id
    return jwt.encode(payload, resolve_jwt_secret(), algorithm=_JWT_ALGORITHM)


def decode_access_token(token: str) -> dict:
    """Raises jwt.PyJWTError on anything invalid/expired. A token that carries a `typ` (a customer pass, a two-factor challenge) is never a
    dashboard session, whatever else it contains."""
    claims = jwt.decode(token, resolve_jwt_secret(), algorithms=[_JWT_ALGORITHM])
    if "typ" in claims:
        raise jwt.InvalidTokenError("not a session token")
    return claims


def visitor_ref(agency_id: int | None, visitor_id: str) -> str:
    """A one-way, per-tenant pseudonym for a traveler's browser (their raw
    X-Visitor-Id), safe to store in agency-visible tables and return from
    agency/admin-facing dashboard APIs — unlike the raw visitor id, which
    is also the *sole* credential `_require_thread` (app/routers/chat.py)
    accepts for reading/continuing/deleting a thread and billing against
    it. Without this, a dashboard that displayed the raw id let any staff
    member replay it as an X-Visitor-Id header to hijack that traveler's
    session — on the platform site, or on a *different* agency's widget
    entirely, since the same browser sends the same raw id everywhere.

    HMAC'd (not a plain hash) so it can't be brute-forced back to the real
    id even though visitor ids have limited entropy, and salted per
    agency_id so the same browser gets an unlinkable, different-looking ref
    for every agency it interacts with — the actual property that closes
    the cross-tenant replay. `agency_id=None` (the platform's own direct
    site) is namespaced as its own fixed scope, same idea.

    Reuses the JWT signing key rather than a separate secret — simplest
    option with no new required config; a JWT_SECRET rotation reshuffles
    dashboard visitor refs (grouping/labels change, nothing breaks) since
    this is an analytics pseudonym, not an auth mechanism."""
    scope = str(agency_id) if agency_id is not None else "direct"
    digest = hmac.new(
        resolve_jwt_secret().encode(), f"visitor-ref:{scope}:{visitor_id}".encode(), hashlib.sha256
    ).hexdigest()
    return digest[:24]



_CUSTOMER_TOKEN_TYPE = "customer_booking"


def create_customer_token(email: str, *, minutes: int = 60) -> str:
    """The pass a customer gets after proving they own a booking's e-mail with a one-time code. It names an e-mail address, not a user, and
    carries a type no dashboard route accepts (a dashboard token's `sub` is a number), so neither can be used as the other."""
    now = datetime.now(timezone.utc)
    return jwt.encode({"typ": _CUSTOMER_TOKEN_TYPE, "sub": email.strip().lower(), "iat": now, "exp": now + timedelta(minutes=minutes)},
                      resolve_jwt_secret(), algorithm=_JWT_ALGORITHM)


def decode_customer_token(token: str) -> str | None:
    """The e-mail the pass was issued for, or None for anything invalid, expired or not a customer pass."""
    try:
        claims = jwt.decode(token, resolve_jwt_secret(), algorithms=[_JWT_ALGORITHM])
    except jwt.PyJWTError:
        return None
    if claims.get("typ") != _CUSTOMER_TOKEN_TYPE or not isinstance(claims.get("sub"), str):
        return None
    return claims["sub"]

_MFA_CHALLENGE_TYPE = "mfa_challenge"


def create_mfa_challenge_token(user_id: int, *, minutes: int = 5) -> str:
    """Issued after the password was right for an account that has two-factor on. It proves only "the password step passed"; it opens
    nothing except the code check, and expires in minutes."""
    now = datetime.now(timezone.utc)
    return jwt.encode({"typ": _MFA_CHALLENGE_TYPE, "sub": f"mfa:{user_id}", "iat": now, "exp": now + timedelta(minutes=minutes)},
                      resolve_jwt_secret(), algorithm=_JWT_ALGORITHM)


def decode_mfa_challenge_token(token: str) -> int | None:
    try:
        claims = jwt.decode(token, resolve_jwt_secret(), algorithms=[_JWT_ALGORITHM])
    except jwt.PyJWTError:
        return None
    sub = claims.get("sub")
    if claims.get("typ") != _MFA_CHALLENGE_TYPE or not isinstance(sub, str) or not sub.startswith("mfa:") or not sub[4:].isdigit():
        return None
    return int(sub[4:])

