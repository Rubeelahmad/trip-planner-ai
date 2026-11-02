"""The interactive API docs (/docs, /redoc, /openapi.json) list every endpoint to anyone who asks, so they are served in local
development only. Staff get the same schema behind the Super Admin sign-in. Found live: staging served them to the whole internet."""
import uuid

import httpx
import pytest
from fastapi import FastAPI

from app.config import Settings
from app.platform import repo
from app.platform.security import create_access_token
from tests.test_tenant_isolation_db import tenants  # noqa: F401  (fixture: initialises the DB pool)


def _settings(**fields):
    """Settings for a given environment, independent of the developer's own .env (production refuses its sandbox payment provider)."""
    return Settings(travel_payment_provider="none", **fields)


@pytest.mark.parametrize("environment,expected", [("development", True), ("staging", False), ("production", False), ("test", False)])
def test_docs_follow_the_environment(environment, expected):
    assert _settings(environment=environment).api_docs_active is expected


def test_an_explicit_setting_overrides_outside_production():
    assert _settings(environment="staging", api_docs_enabled=True).api_docs_active is True
    assert _settings(environment="development", api_docs_enabled=False).api_docs_active is False


def test_production_refuses_to_start_with_public_docs():
    with pytest.raises(ValueError, match="API_DOCS_ENABLED"):
        _settings(environment="production", api_docs_enabled=True)


def test_the_legacy_unauthenticated_tools_are_off_outside_development_unless_asked_for():
    assert _settings(environment="development").legacy_tools_active is True
    assert _settings(environment="staging").legacy_tools_active is False         # staging used to count as "not production" and got them on
    assert _settings(environment="production").legacy_tools_active is False
    assert _settings(environment="staging", legacy_tools_enabled=True).legacy_tools_active is True


async def test_an_app_built_with_docs_off_serves_none_of_them():
    off = FastAPI(docs_url=None, redoc_url=None, openapi_url=None)
    async with httpx.AsyncClient(transport=httpx.ASGITransport(app=off), base_url="http://t") as c:
        for path in ("/docs", "/redoc", "/openapi.json"):
            assert (await c.get(path)).status_code == 404


async def test_the_schema_endpoint_is_for_the_super_admin_only(tenants):
    from app.main import app

    pool = repo.get_pool()
    tag = uuid.uuid4().hex[:8]
    admin = await repo.create_user(email=f"docs-admin-{tag}@platform.test", password_hash="x", full_name="Docs Admin", role="super_admin", agency_id=None)
    a, _ = tenants
    try:
        async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="http://t") as c:
            assert (await c.get("/api/admin/openapi.json")).status_code in (401, 403)                      # anonymous

            agency_token = create_access_token(a["user"]["id"], "agency_admin", a["agency"]["id"])
            as_agency = await c.get("/api/admin/openapi.json", headers={"Authorization": f"Bearer {agency_token}"})
            assert as_agency.status_code == 403                                                           # an agency cannot read it

            token = create_access_token(admin["id"], "super_admin", None)
            ok = await c.get("/api/admin/openapi.json", headers={"Authorization": f"Bearer {token}"})
            assert ok.status_code == 200
            schema = ok.json()
            assert schema["info"]["title"] and "/health" in schema["paths"] and "/api/admin/openapi.json" not in schema["paths"]
    finally:
        await pool.execute("DELETE FROM users WHERE id = $1", admin["id"])
