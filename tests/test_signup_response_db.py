"""Agency signup answers 201 with a complete user. It once crashed with KeyError('avatar_url') after the agency was already created,
because the owner row was returned with a hand-written column list. Real Postgres; the notification emails are stubbed."""
import uuid

import httpx

from app.platform import notifications, repo
from tests.test_tenant_isolation_db import tenants  # noqa: F401  (fixture: initialises the DB pool)


async def test_signup_returns_the_session_with_a_full_user(tenants, monkeypatch):
    async def _no_mail(*_a, **_k):
        return None

    monkeypatch.setattr(notifications, "notify_agency_signup", _no_mail)
    monkeypatch.setattr(notifications, "notify_agency_signup_received", _no_mail)
    from app.main import app

    tag = uuid.uuid4().hex[:8]
    email = f"signup-{tag}@platform.test"
    async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="http://test") as c:
        res = await c.post("/api/auth/signup", json={
            "agency_name": f"Signup Test {tag}", "website": "https://signup-test.example.com", "contact_phone": "+10000000000",
            "full_name": "Signup Tester", "email": email, "password": "Correct-Horse-9-Battery",
        })
    try:
        assert res.status_code == 201, res.text
        user = res.json()["user"]
        assert user["email"] == email and user["role"] == "agency_admin" and "avatar_url" in user
    finally:
        pool = repo.get_pool()
        agency_id = await pool.fetchval("SELECT agency_id FROM users WHERE email = $1", email)
        await pool.execute("DELETE FROM users WHERE email = $1", email)
        if agency_id:
            await pool.execute("DELETE FROM agencies WHERE id = $1", agency_id)
