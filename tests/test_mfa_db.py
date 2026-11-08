"""Two-factor sign-in: RFC 6238 codes, a two-step login that cannot be skipped, no replay of a code, single-use recovery codes, and the rule that
a two-factor challenge or a customer pass is never a dashboard session. Real Postgres."""
import time
import uuid

import httpx
import pytest

from app.platform import mfa, repo
from app.platform.security import create_customer_token, create_mfa_challenge_token, hash_password
from tests.test_tenant_isolation_db import tenants  # noqa: F401

PASSWORD = "Correct-Horse-Battery-9"


@pytest.fixture(autouse=True)
def _no_global_limiter(monkeypatch):
    """The per-IP route limiter (10 sign-ins a minute) would trip inside one test process; the MFA-specific limits stay on."""
    from app.config import settings

    monkeypatch.setattr(settings, "rate_limit_enabled", False)


@pytest.fixture(autouse=True)
def _encryption_key(monkeypatch):
    """Two-step sign-in stores its secret encrypted, so it needs a key; CI has none configured (a developer's .env usually does)."""
    from cryptography.fernet import Fernet

    from app.config import settings

    monkeypatch.setattr(settings, "whatsapp_token_encryption_key", Fernet.generate_key().decode())


def _client():
    from app.main import app

    return httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="http://test")


def _auth(token):
    return {"Authorization": f"Bearer {token}"}


def test_codes_match_the_rfc_6238_reference_values():
    secret = "GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ"                      # the RFC's ASCII "12345678901234567890"
    assert mfa._hotp(secret, 59 // 30) == "287082"                    # RFC 6238 appendix B (T = 59 s), last six digits of 94287082
    assert mfa._hotp(secret, 1111111109 // 30) == "081804"            # T = 1111111109 s
    assert mfa.matching_counter(secret, "287082", now=59) == 1
    assert mfa.matching_counter(secret, "287082", now=59 + 30) == 1   # one step of clock drift is allowed
    assert mfa.matching_counter(secret, "287082", now=59 + 120) is None
    assert mfa.matching_counter(secret, "28708", now=59) is None and mfa.matching_counter(secret, "abcdef", now=59) is None


def test_the_uri_names_the_service_and_account_and_never_leaks_into_other_forms():
    uri = mfa.otpauth_uri("ABCDEFGH", "me@x.test")
    assert uri.startswith("otpauth://totp/Plan%20To%20Travel%3Ame%40x.test?secret=ABCDEFGH&issuer=Plan%20To%20Travel")


@pytest.fixture
async def account(tenants):
    a, _ = tenants
    user = a["user"]
    await repo.get_pool().execute("UPDATE users SET password_hash = $2, email = lower(email) WHERE id = $1", user["id"], await hash_password(PASSWORD))
    user = {**user, "email": user["email"].lower()}
    yield user
    await repo.get_pool().execute("DELETE FROM user_mfa WHERE user_id = $1", user["id"])


async def _login(c, email, password=PASSWORD):
    return await c.post("/api/auth/login", json={"email": email, "password": password})


async def test_without_two_factor_login_is_unchanged_and_with_it_the_second_step_cannot_be_skipped(account):
    async with _client() as c:
        first = (await _login(c, account["email"])).json()
        assert "access_token" in first and "mfa_required" not in first
        token = first["access_token"]
        assert (await c.get("/api/auth/mfa", headers=_auth(token))).json() == {"enabled": False, "recovery_codes_left": 0}

        assert (await c.post("/api/auth/mfa/setup", json={"password": "wrong-password-1"}, headers=_auth(token))).status_code == 403
        setup = (await c.post("/api/auth/mfa/setup", json={"password": PASSWORD}, headers=_auth(token))).json()
        secret = setup["secret"]
        assert setup["otpauth_uri"].startswith("otpauth://totp/") and secret in setup["otpauth_uri"]
        stored = await repo.get_pool().fetchval("SELECT secret_encrypted FROM user_mfa WHERE user_id = $1", account["id"])
        assert secret not in stored                                    # encrypted at rest
        # still off until a real code confirms it: login is unchanged
        assert "access_token" in (await _login(c, account["email"])).json()

        step = int(time.time() // 30)
        assert (await c.post("/api/auth/mfa/enable", json={"code": "000000"}, headers=_auth(token))).status_code == 400
        enabled = await c.post("/api/auth/mfa/enable", json={"code": mfa._hotp(secret, step)}, headers=_auth(token))
        assert enabled.status_code == 200
        recovery = enabled.json()["recovery_codes"]
        assert len(recovery) == 8 and len(set(recovery)) == 8
        assert (await c.post("/api/auth/mfa/setup", json={"password": PASSWORD}, headers=_auth(token))).status_code == 409   # already on

        # now: the password alone gives a challenge, not a session
        challenge = (await _login(c, account["email"])).json()
        assert challenge["mfa_required"] is True and "access_token" not in challenge
        assert (await c.get("/api/auth/me", headers=_auth(challenge["mfa_token"]))).status_code == 401   # the challenge is no session
        assert (await c.post("/api/auth/mfa/verify-login", json={"mfa_token": "junk" * 5, "code": "123456"})).status_code == 401

        wrong = await c.post("/api/auth/mfa/verify-login", json={"mfa_token": challenge["mfa_token"], "code": "000000"})
        assert wrong.status_code == 401
        replay = await c.post("/api/auth/mfa/verify-login", json={"mfa_token": challenge["mfa_token"], "code": mfa._hotp(secret, step)})
        assert replay.status_code == 401                                # the code that enabled it cannot be used again
        ok = await c.post("/api/auth/mfa/verify-login", json={"mfa_token": challenge["mfa_token"], "code": mfa._hotp(secret, step + 1)})
        assert ok.status_code == 200 and "access_token" in ok.json()
        assert (await c.get("/api/auth/me", headers=_auth(ok.json()["access_token"]))).json()["mfa_enabled"] is True

        # a recovery code works once
        challenge = (await _login(c, account["email"])).json()
        used = await c.post("/api/auth/mfa/verify-login", json={"mfa_token": challenge["mfa_token"], "code": recovery[0].upper()})
        assert used.status_code == 200 and used.json()["recovery_codes_left"] == 7
        challenge = (await _login(c, account["email"])).json()
        again = await c.post("/api/auth/mfa/verify-login", json={"mfa_token": challenge["mfa_token"], "code": recovery[0]})
        assert again.status_code == 401


async def test_turning_it_off_needs_the_password_and_a_code_and_a_stolen_session_alone_is_not_enough(account):
    async with _client() as c:
        token = (await _login(c, account["email"])).json()["access_token"]
        secret = (await c.post("/api/auth/mfa/setup", json={"password": PASSWORD}, headers=_auth(token))).json()["secret"]
        step = int(time.time() // 30)
        recovery = (await c.post("/api/auth/mfa/enable", json={"code": mfa._hotp(secret, step)}, headers=_auth(token))).json()["recovery_codes"]
        h = _auth(token)
        assert (await c.post("/api/auth/mfa/disable", json={"password": "nope-nope-nope", "code": recovery[0]}, headers=h)).status_code == 403
        assert (await c.post("/api/auth/mfa/disable", json={"password": PASSWORD, "code": "000000"}, headers=h)).status_code == 403
        assert (await c.get("/api/auth/mfa", headers=h)).json()["enabled"] is True
        new_codes = (await c.post("/api/auth/mfa/recovery-codes", json={"password": PASSWORD, "code": recovery[1]}, headers=h)).json()["recovery_codes"]
        assert len(new_codes) == 8 and not set(new_codes) & set(recovery)       # the old set is gone
        assert (await c.post("/api/auth/mfa/disable", json={"password": PASSWORD, "code": recovery[2]}, headers=h)).status_code == 403
        assert (await c.post("/api/auth/mfa/disable", json={"password": PASSWORD, "code": new_codes[0]}, headers=h)).json() == {"enabled": False}
        assert "access_token" in (await _login(c, account["email"])).json()


async def test_a_wrong_code_five_times_locks_the_challenge_for_a_while(account):
    async with _client() as c:
        token = (await _login(c, account["email"])).json()["access_token"]
        secret = (await c.post("/api/auth/mfa/setup", json={"password": PASSWORD}, headers=_auth(token))).json()["secret"]
        await c.post("/api/auth/mfa/enable", json={"code": mfa._hotp(secret, int(time.time() // 30))}, headers=_auth(token))
        challenge = (await _login(c, account["email"])).json()["mfa_token"]
        statuses = [(await c.post("/api/auth/mfa/verify-login", json={"mfa_token": challenge, "code": f"{i:06d}"})).status_code for i in range(8)]
        assert statuses[:5] == [401] * 5 and statuses[5:] == [429] * 3     # the fifth wrong code closes the check


async def test_typed_tokens_are_never_dashboard_sessions_and_sign_out_everywhere_works(account):
    async with _client() as c:
        for bad in (create_customer_token("someone@x.test"), create_mfa_challenge_token(account["id"])):
            assert (await c.get("/api/auth/me", headers=_auth(bad))).status_code == 401
        token = (await _login(c, account["email"])).json()["access_token"]
        assert (await c.get("/api/auth/me", headers=_auth(token))).status_code == 200
        time.sleep(1.1)                                                  # tokens carry whole seconds; the stamp must fall in a later one
        assert (await c.post("/api/auth/sessions/revoke-all", headers=_auth(token))).status_code == 200
        assert (await c.get("/api/auth/me", headers=_auth(token))).status_code == 401
        assert (await c.get("/api/auth/me", headers=_auth((await _login(c, account["email"])).json()["access_token"]))).status_code == 200
