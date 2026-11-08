"""Two-factor sign-in for dashboard users: time-based one-time codes (RFC 6238, the kind Google Authenticator, Microsoft Authenticator, 1Password
and Authy produce) plus single-use recovery codes.

- The shared secret is encrypted at rest (Fernet, the same key as the other stored secrets); only a user who has finished set-up has it "enabled".
- A code is accepted once: the counter of the last accepted code is stored and anything at or before it is refused, so a code that was
  shoulder-surfed or captured cannot be replayed inside its 30-second window.
- Recovery codes are random, shown once, kept only as HMACs (not reversible), and each works once. Using one tells the user how many are left.
- Nothing here decides who must use it: the login route asks `is_enabled`, the account page offers set-up.
"""
import base64
import hashlib
import hmac
import secrets
import struct
import time
from urllib.parse import quote

from app.platform import crypto, repo
from app.platform.security import resolve_jwt_secret

_PERIOD = 30
_DIGITS = 6
_DRIFT_STEPS = 1            # accept the previous and the next 30-second step: a phone clock a little off still works
_RECOVERY_CODES = 8
_MAX_FAILURES = 5
_LOCK_MINUTES = 10
ISSUER = "Plan To Travel"


class Locked(Exception):
    """Too many wrong codes: the code check is closed for a while. `seconds` is how long."""

    def __init__(self, seconds: int):
        super().__init__(f"locked for {seconds}s")
        self.seconds = seconds


async def _assert_open(user_id: int) -> None:
    left = await repo.get_pool().fetchval("SELECT GREATEST(0, CEIL(EXTRACT(EPOCH FROM (locked_until - now()))))::int FROM user_mfa WHERE user_id = $1", user_id)
    if left:
        raise Locked(left)


async def _fail(user_id: int) -> None:
    """Counts a wrong code; the fifth one locks the check for ten minutes and starts the count again."""
    await repo.get_pool().execute(
        f"""UPDATE user_mfa SET
              locked_until = CASE WHEN failed_attempts + 1 >= {_MAX_FAILURES} THEN now() + interval '{_LOCK_MINUTES} minutes' ELSE locked_until END,
              failed_attempts = CASE WHEN failed_attempts + 1 >= {_MAX_FAILURES} THEN 0 ELSE failed_attempts + 1 END
            WHERE user_id = $1""", user_id)


async def _succeed(user_id: int) -> None:
    await repo.get_pool().execute("UPDATE user_mfa SET failed_attempts = 0, locked_until = NULL WHERE user_id = $1", user_id)


def new_secret() -> str:
    """160 random bits as base32 (what authenticator apps expect)."""
    return base64.b32encode(secrets.token_bytes(20)).decode().rstrip("=")


def _hotp(secret: str, counter: int) -> str:
    key = base64.b32decode(secret + "=" * (-len(secret) % 8), casefold=True)
    digest = hmac.new(key, struct.pack(">Q", counter), hashlib.sha1).digest()
    offset = digest[-1] & 0x0F
    value = (struct.unpack(">I", digest[offset:offset + 4])[0] & 0x7FFFFFFF) % (10 ** _DIGITS)
    return f"{value:0{_DIGITS}d}"


def matching_counter(secret: str, code: str, *, now: float | None = None) -> int | None:
    """The 30-second step `code` belongs to (within the allowed drift), or None. Compares every candidate in constant time."""
    code = "".join(ch for ch in code if ch.isdigit())
    if len(code) != _DIGITS:
        return None
    step = int((time.time() if now is None else now) // _PERIOD)
    found = None
    for c in range(step - _DRIFT_STEPS, step + _DRIFT_STEPS + 1):
        if hmac.compare_digest(_hotp(secret, c), code):
            found = c
    return found


def otpauth_uri(secret: str, account: str) -> str:
    label = quote(f"{ISSUER}:{account}")
    return f"otpauth://totp/{label}?secret={secret}&issuer={quote(ISSUER)}&algorithm=SHA1&digits={_DIGITS}&period={_PERIOD}"


def _recovery_hash(code: str) -> str:
    normalised = "".join(ch for ch in code.lower() if ch.isalnum())
    return hmac.new(resolve_jwt_secret().encode(), b"mfa-recovery:" + normalised.encode(), hashlib.sha256).hexdigest()


def _new_recovery_codes() -> list[str]:
    return [f"{secrets.token_hex(3)}-{secrets.token_hex(3)}" for _ in range(_RECOVERY_CODES)]


async def status(user_id: int) -> dict:
    row = await repo.get_pool().fetchrow("SELECT enabled_at, cardinality(recovery_hashes) AS left FROM user_mfa WHERE user_id = $1", user_id)
    if row is None or row["enabled_at"] is None:
        return {"enabled": False, "recovery_codes_left": 0}
    return {"enabled": True, "recovery_codes_left": row["left"]}


async def is_enabled(user_id: int) -> bool:
    return bool(await repo.get_pool().fetchval("SELECT enabled_at IS NOT NULL FROM user_mfa WHERE user_id = $1", user_id))


async def begin_setup(user_id: int) -> str:
    """Stores a fresh, not-yet-enabled secret (replacing an unfinished one) and returns it. Refuses when already enabled: turn it off first."""
    secret = new_secret()
    row = await repo.get_pool().fetchrow(
        """INSERT INTO user_mfa (user_id, secret_encrypted) VALUES ($1, $2)
           ON CONFLICT (user_id) DO UPDATE SET secret_encrypted = EXCLUDED.secret_encrypted, last_counter = 0, created_at = now()
           WHERE user_mfa.enabled_at IS NULL
           RETURNING user_id""", user_id, crypto.encrypt_secret(secret))
    if row is None:
        raise ValueError("Two-factor sign-in is already on.")
    return secret


async def _claim_code(user_id: int, code: str, *, require_enabled: bool) -> bool:
    """True if `code` is a valid, not-yet-used authenticator code. Marks it used atomically (compare-and-swap on the stored counter)."""
    row = await repo.get_pool().fetchrow("SELECT secret_encrypted, last_counter, enabled_at FROM user_mfa WHERE user_id = $1", user_id)
    if row is None or (require_enabled and row["enabled_at"] is None):
        return False
    counter = matching_counter(crypto.decrypt_secret(row["secret_encrypted"]), code)
    if counter is None or counter <= row["last_counter"]:
        return False
    won = await repo.get_pool().fetchval("UPDATE user_mfa SET last_counter = $2 WHERE user_id = $1 AND last_counter = $3 RETURNING 1", user_id, counter, row["last_counter"])
    return bool(won)


async def finish_setup(user_id: int, code: str) -> list[str] | None:
    """Turns two-factor on if `code` is a valid code from the pending secret. Returns the recovery codes (shown once), or None for a wrong code.
    Raises Locked after too many wrong codes."""
    await _assert_open(user_id)
    if not await _claim_code(user_id, code, require_enabled=False):
        await _fail(user_id)
        return None
    await _succeed(user_id)
    codes = _new_recovery_codes()
    done = await repo.get_pool().fetchval(
        "UPDATE user_mfa SET enabled_at = now(), recovery_hashes = $2 WHERE user_id = $1 AND enabled_at IS NULL RETURNING 1",
        user_id, [_recovery_hash(c) for c in codes])
    return codes if done else None


async def check(user_id: int, code: str) -> str | None:
    """Verifies a sign-in code. Returns 'totp', 'recovery' (a recovery code was spent) or None. Raises Locked after too many wrong codes."""
    code = (code or "").strip()
    if not code:
        return None
    await _assert_open(user_id)
    if await _claim_code(user_id, code, require_enabled=True):
        await _succeed(user_id)
        return "totp"
    h = _recovery_hash(code)
    spent = await repo.get_pool().fetchval(
        "UPDATE user_mfa SET recovery_hashes = array_remove(recovery_hashes, $2) WHERE user_id = $1 AND enabled_at IS NOT NULL AND $2 = ANY(recovery_hashes) RETURNING 1",
        user_id, h)
    if spent:
        await _succeed(user_id)
        return "recovery"
    await _fail(user_id)
    return None


async def regenerate_recovery_codes(user_id: int) -> list[str]:
    codes = _new_recovery_codes()
    await repo.get_pool().execute("UPDATE user_mfa SET recovery_hashes = $2 WHERE user_id = $1 AND enabled_at IS NOT NULL", user_id, [_recovery_hash(c) for c in codes])
    return codes


async def disable(user_id: int) -> None:
    await repo.get_pool().execute("DELETE FROM user_mfa WHERE user_id = $1", user_id)
