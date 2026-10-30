"""A new agency gets its free trial credits (25 by default) exactly once, when the Super Admin approves it. Through the real HTTP
endpoints against Postgres; the notification emails are stubbed."""
import uuid

import httpx

from app.config import Settings
from app.platform import notifications, repo
from app.platform.security import create_access_token
from tests.test_tenant_isolation_db import tenants  # noqa: F401  (fixture: initialises the DB pool)


def test_the_documented_default_is_25():
    assert Settings.model_fields["trial_credits"].default == 25


async def test_approval_grants_the_trial_credits_once(tenants, monkeypatch):
    async def _no_mail(*_a, **_k):
        return None

    for name in ("notify_agency_signup", "notify_agency_signup_received", "notify_agency_approved"):
        monkeypatch.setattr(notifications, name, _no_mail)
    from app.config import settings
    from app.main import app

    monkeypatch.setattr(settings, "trial_credits", 25)
    pool = repo.get_pool()
    tag = uuid.uuid4().hex[:8]
    email = f"trial-{tag}@platform.test"
    admin = await repo.create_user(email=f"trial-admin-{tag}@platform.test", password_hash="x", full_name="Trial Admin", role="super_admin", agency_id=None)
    token = create_access_token(admin["id"], "super_admin", None)
    auth = {"Authorization": f"Bearer {token}"}
    agency_id = None
    try:
        async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="http://test") as c:
            plans = await c.get("/api/public/plans")
            assert plans.json()["trial_credits"] == 25                      # the number the signup page shows

            res = await c.post("/api/auth/signup", json={
                "agency_name": f"Trial Test {tag}", "website": f"https://trial-{tag}.example.com", "contact_phone": "+10000000000",
                "full_name": "Trial Tester", "email": email, "password": "Correct-Horse-9-Battery",
            })
            assert res.status_code == 201, res.text
            agency_id = res.json()["user"]["agency_id"]
            pending = await repo.get_agency(agency_id)
            assert pending["status"] == "pending" and pending["credits_balance"] == 0 and not pending["trial_credits_granted"]

            approved = await c.patch(f"/api/admin/agencies/{agency_id}", json={"status": "active"}, headers=auth)
            assert approved.status_code == 200, approved.text
            after = await repo.get_agency(agency_id)
            assert (after["status"], after["credits_balance"], after["trial_credits_granted"]) == ("active", 25, True)

            # approving again, or suspending and re-approving, never grants it a second time
            assert (await c.patch(f"/api/admin/agencies/{agency_id}", json={"status": "active"}, headers=auth)).status_code == 200
            assert (await c.patch(f"/api/admin/agencies/{agency_id}", json={"status": "suspended"}, headers=auth)).status_code == 200
            assert (await c.patch(f"/api/admin/agencies/{agency_id}", json={"status": "active"}, headers=auth)).status_code == 200
            again = await repo.get_agency(agency_id)
            assert again["credits_balance"] == 25
        grants = await pool.fetchval("SELECT count(*) FROM credit_transactions WHERE agency_id = $1 AND reason = 'trial_grant' AND delta = 25", agency_id)
        assert grants == 1
    finally:
        await pool.execute("DELETE FROM users WHERE email = $1 OR id = $2", email, admin["id"])
        if agency_id:
            await pool.execute("DELETE FROM agencies WHERE id = $1", agency_id)
