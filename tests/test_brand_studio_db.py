"""Brand Studio: tenant isolation, draft privacy, atomic publish and restore, custom pages and reserved slugs, the
protected legal block, the main website left alone, and cache invalidation. Real Postgres."""
import httpx
import pytest

from app.platform import repo, site_config as sc, site_repo
from app.platform.security import create_access_token
from app.platform.seed import seed_platform_agency
from tests.test_tenant_isolation_db import tenants  # noqa: F401  (fixture re-used)


def _client():
    from app.main import app

    return httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="http://test")


def _auth(t):
    return {"Authorization": f"Bearer {create_access_token(t['user']['id'], 'agency_admin', t['agency']['id'])}"}


def _key(t):
    return {"X-Agency-Key": t["agency"]["public_key"]}


async def _draft(c, t, **edits):
    cur = (await c.get("/api/agency/site", headers=_auth(t))).json()["draft"]
    for path, value in edits.items():
        section, key = path.split("__")
        cur[section][key] = value
    return await c.put("/api/agency/site/draft", json={"config": cur}, headers=_auth(t))


async def test_a_new_agency_looks_like_it_always_did_and_nothing_is_customised(tenants):
    a, _ = tenants
    async with _client() as c:
        site = (await c.get("/api/public/site", headers=_key(a))).json()
    assert site["customized"] is False
    assert site["config"]["identity"]["display_name"] == a["agency"]["name"]
    assert site["config"]["home"]["enabled"] is False          # the AI planner stays the home page until the agency opts in
    assert [l["kind"] for l in site["legal"]["links"]]          # the platform's legal block is always present
    assert site["legal"]["powered_by"] == "Plan To Travel" and site["legal"]["responsibility"] and site["legal"]["supplier_notice"]


async def test_draft_is_private_until_published_and_publish_is_versioned(tenants):
    a, _ = tenants
    async with _client() as c:
        assert (await _draft(c, a, identity__tagline="Draft tagline")).status_code == 200
        pub = (await c.get("/api/public/site", headers=_key(a))).json()
        assert pub["config"]["identity"]["tagline"] == ""                      # visitors never see the draft
        assert (await c.get("/api/agency/site", headers=_auth(a))).json()["has_unpublished_changes"] is True

        done = (await c.post("/api/agency/site/publish", json={"note": "first"}, headers=_auth(a))).json()
        assert done["version"] == 1 and done["has_unpublished_changes"] is False
        pub = (await c.get("/api/public/site", headers=_key(a))).json()
        assert pub["customized"] is True and pub["config"]["identity"]["tagline"] == "Draft tagline"

        await _draft(c, a, identity__tagline="Second")
        assert (await c.get("/api/public/site", headers=_key(a))).json()["config"]["identity"]["tagline"] == "Draft tagline"   # cache cleared on publish, not on save
        await c.post("/api/agency/site/publish", json={}, headers=_auth(a))
        assert (await c.get("/api/public/site", headers=_key(a))).json()["config"]["identity"]["tagline"] == "Second"

        # restore puts v1 back in the DRAFT only
        restored = (await c.post("/api/agency/site/versions/1/restore", headers=_auth(a))).json()
        assert restored["draft"]["identity"]["tagline"] == "Draft tagline" and restored["has_unpublished_changes"] is True
        assert (await c.get("/api/public/site", headers=_key(a))).json()["config"]["identity"]["tagline"] == "Second"
        assert (await c.post("/api/agency/site/versions/99/restore", headers=_auth(a))).status_code == 404


async def test_preview_token_shows_the_draft_only_to_its_own_agency(tenants):
    a, b = tenants
    async with _client() as c:
        await _draft(c, a, identity__tagline="Secret draft")
        tok = (await c.post("/api/agency/site/preview-token", headers=_auth(a))).json()["token"]
        seen = (await c.get("/api/public/site", params={"preview": tok}, headers=_key(a))).json()
        assert seen["preview"] is True and seen["config"]["identity"]["tagline"] == "Secret draft"
        # the same token on another agency's site, or a wrong token, is refused and shows nothing
        assert (await c.get("/api/public/site", params={"preview": tok}, headers=_key(b))).status_code == 403
        assert (await c.get("/api/public/site", params={"preview": "nope"}, headers=_key(a))).status_code == 403
        # an expired token is refused
        await repo.get_pool().execute("UPDATE agency_site_configs SET preview_expires_at = now() - interval '1 minute' WHERE agency_id = $1", a["agency"]["id"])
        assert (await c.get("/api/public/site", params={"preview": tok}, headers=_key(a))).status_code == 403


async def test_agencies_cannot_touch_each_others_sites_or_pages(tenants):
    a, b = tenants
    async with _client() as c:
        await _draft(c, a, identity__tagline="A only")
        await c.put("/api/agency/site/pages/about-us", json={"page": {"title": "About A"}, "status": "live"}, headers=_auth(a))
        await c.post("/api/agency/site/publish", json={}, headers=_auth(a))
        assert (await c.get("/api/agency/site/pages/about-us", headers=_auth(b))).status_code == 404
        assert (await c.delete("/api/agency/site/pages/about-us", headers=_auth(b))).status_code == 404
        assert (await c.get("/api/public/site/pages/about-us", headers=_key(b))).status_code == 404
        assert (await c.get("/api/public/site/pages/about-us", headers=_key(a))).status_code == 200
        assert (await c.get("/api/public/site", headers=_key(b))).json()["config"]["identity"]["tagline"] == ""
        # no agency id is accepted from the request
        r = await c.put("/api/agency/site/draft", json={"config": {"agency_id": b["agency"]["id"]}}, headers=_auth(a))
        assert r.status_code == 200 and (await c.get("/api/agency/site", headers=_auth(b))).json()["draft"]["identity"]["tagline"] == ""


async def test_custom_pages_reserved_slugs_draft_status_and_sanitising(tenants):
    a, _ = tenants
    async with _client() as c:
        for slug in ("flights", "pay", "api", "admin", "privacy", "legal"):
            r = await c.put(f"/api/agency/site/pages/{slug}", json={"page": {"title": "x"}}, headers=_auth(a))
            assert r.status_code == 422 and "reserved" in r.json()["detail"], slug
        assert (await c.put("/api/agency/site/pages/Bad_Slug", json={"page": {"title": "x"}}, headers=_auth(a))).status_code == 422

        body = "<script>alert(1)</script>Hello **world** [x](javascript:alert(1))"
        r = await c.put("/api/agency/site/pages/terms-of-trip", json={"page": {"title": "T", "sections": [{"type": "rich_text", "props": {"body": body}}]}}, headers=_auth(a))
        assert r.status_code == 422                                                 # the unsafe link is rejected outright
        ok = await c.put("/api/agency/site/pages/terms-of-trip", json={"page": {"title": "<b>T</b>", "sections": [{"type": "rich_text", "props": {"body": "<script>x</script>Hi **there**"}}]}}, headers=_auth(a))
        assert ok.status_code == 200 and ok.json()["page"]["title"] == "T"
        assert "<" not in ok.json()["page"]["sections"][0]["props"]["body"]

        # a draft page is not public, even after the site is published; going live needs a publish
        await c.post("/api/agency/site/publish", json={}, headers=_auth(a))
        assert (await c.get("/api/public/site/pages/terms-of-trip", headers=_key(a))).status_code == 404
        await c.post("/api/agency/site/pages/terms-of-trip/status", params={"status": "live"}, headers=_auth(a))
        assert (await c.get("/api/public/site/pages/terms-of-trip", headers=_key(a))).status_code == 404
        await c.post("/api/agency/site/publish", json={}, headers=_auth(a))
        assert (await c.get("/api/public/site/pages/terms-of-trip", headers=_key(a))).status_code == 200
        # taking it down is immediate
        await c.post("/api/agency/site/pages/terms-of-trip/status", params={"status": "draft"}, headers=_auth(a))
        assert (await c.get("/api/public/site/pages/terms-of-trip", headers=_key(a))).status_code == 404


async def test_invalid_configuration_is_rejected_and_never_reaches_the_live_site(tenants):
    a, _ = tenants
    async with _client() as c:
        cur = (await c.get("/api/agency/site", headers=_auth(a))).json()["draft"]
        bad_cases = [
            {**cur, "theme": {**cur["theme"], "colors": {"primary": "red"}}},
            {**cur, "theme": {**cur["theme"], "heading_font": "Comic Sans Evil"}},
            {**cur, "header": {**cur["header"], "nav": [{"label": "Go", "kind": "custom", "target": "javascript:alert(1)"}]}},
            {**cur, "header": {**cur["header"], "nav": [{"label": "Dash", "kind": "custom", "target": "/agency/billing"}]}},
            {**cur, "legal": {"terms": "mine"}},
            {**cur, "home": {"enabled": True, "sections": [{"type": "script", "props": {}}]}},
            {**cur, "home": {"enabled": True, "sections": [{"type": "hero", "props": {"onclick": "x"}}]}},
        ]
        for bad in bad_cases:
            assert (await c.put("/api/agency/site/draft", json={"config": bad}, headers=_auth(a))).status_code == 422
        assert (await c.get("/api/public/site", headers=_key(a))).json()["customized"] is False


async def test_legal_block_cannot_be_removed_or_overridden_by_an_agency(tenants):
    a, _ = tenants
    async with _client() as c:
        # hide every footer link and navigation item; the legal block still comes from the server
        cur = (await c.get("/api/agency/site", headers=_auth(a))).json()["draft"]
        cur["header"]["nav"] = []
        cur["footer"] = {**cur["footer"], "columns": [], "show_contact": False, "show_socials": False, "intro": "", "copyright": "Mine"}
        assert (await c.put("/api/agency/site/draft", json={"config": cur}, headers=_auth(a))).status_code == 200
        await c.post("/api/agency/site/publish", json={}, headers=_auth(a))
        site = (await c.get("/api/public/site", headers=_key(a))).json()
        assert site["legal"]["powered_by"] == "Plan To Travel" and site["legal"]["links"] and site["legal"]["responsibility"]
        # agencies have no route that writes platform documents, and a non-admin can't either
        assert (await c.post("/api/admin/legal", json={"kind": "terms", "title": "T", "body": "x" * 30, "effective_date": "2026-11-01"}, headers=_auth(a))).status_code in (401, 403)


async def test_platform_legal_documents_are_versioned_and_one_is_current():
    from app.db.pool import close_pool, init_pool

    try:
        pool = await init_pool()
        await pool.fetchval("SELECT 1")
    except Exception:
        pytest.skip("no reachable Postgres")
    try:
        from datetime import date

        await pool.execute("DELETE FROM platform_legal_documents WHERE kind = 'billing'")
        v1 = await site_repo.publish_legal("billing", title="Billing v1", body="x" * 40, effective_date=date(2026, 11, 1), by="t@t")
        v2 = await site_repo.publish_legal("billing", title="Billing v2", body="y" * 40, effective_date=date(2026, 12, 1), by="t@t")
        assert (v1["version"], v2["version"]) == (1, 2)
        cur = await site_repo.current_legal("billing")
        assert cur["version"] == 2 and cur["title"] == "Billing v2"
        assert await pool.fetchval("SELECT count(*) FROM platform_legal_documents WHERE kind = 'billing' AND is_current") == 1
        assert {l["kind"] for l in (await site_repo.legal_block())["links"]} >= {"billing"}
        with pytest.raises(sc.SiteConfigError):
            await site_repo.publish_legal("nonsense", title="x", body="x" * 40, effective_date=date(2026, 11, 1), by="t")
        await pool.execute("DELETE FROM platform_legal_documents WHERE kind = 'billing'")
    finally:
        await close_pool()


async def test_the_main_website_keeps_its_own_design_and_cannot_use_the_studio():
    from app.db.pool import close_pool, init_pool

    try:
        await init_pool()
        main = await seed_platform_agency()
    except Exception:
        pytest.skip("no reachable Postgres")
    try:
        async with _client() as c:
            site = (await c.get("/api/public/site")).json()                      # no agency key: direct traffic
            assert site["main"] is True and site["customized"] is False and site["config"] is None and site["legal"]["links"] is not None
            user = await repo.get_pool().fetchrow("SELECT id FROM users WHERE agency_id = $1 AND role = 'agency_admin' LIMIT 1", main["id"])
            if user:
                tok = {"Authorization": f"Bearer {create_access_token(user['id'], 'agency_admin', main['id'])}"}
                assert (await c.get("/api/agency/site", headers=tok)).status_code == 403
    finally:
        await close_pool()


async def test_entitlements_switch_features_off_without_deleting_content(tenants):
    a, _ = tenants
    async with _client() as c:
        await _draft(c, a, identity__tagline="Kept")
        await c.post("/api/agency/site/publish", json={}, headers=_auth(a))
        feats = {**(a["agency"].get("enabled_features") or {}), "custom_pages": False}
        await repo.get_pool().execute("UPDATE agencies SET enabled_features = $2::jsonb WHERE id = $1", a["agency"]["id"], feats)
        await repo.invalidate_agency_cache(a["agency"]["id"])
        assert (await c.put("/api/agency/site/pages/about-us", json={"page": {"title": "x"}}, headers=_auth(a))).status_code == 403
        assert (await c.get("/api/public/site", headers=_key(a))).json()["config"]["identity"]["tagline"] == "Kept"
        feats["brand_studio"] = False
        await repo.get_pool().execute("UPDATE agencies SET enabled_features = $2::jsonb WHERE id = $1", a["agency"]["id"], feats)
        await repo.invalidate_agency_cache(a["agency"]["id"])
        assert (await c.get("/api/agency/site", headers=_auth(a))).status_code == 403
        assert (await c.get("/api/public/site", headers=_key(a))).json()["customized"] is False   # back to the default look; the saved content is untouched


async def test_domain_must_be_owned_unique_and_verified_before_it_resolves(tenants, monkeypatch):
    a, b = tenants
    async with _client() as c:
        assert (await c.put("/api/agency/site/domain", json={"domain": "foo.plantotravel.com"}, headers=_auth(a))).status_code == 422
        assert (await c.put("/api/agency/site/domain", json={"domain": "not a domain"}, headers=_auth(a))).status_code == 422
        host = f"holidays-{a['agency']['slug']}.example.com"
        r = await c.put("/api/agency/site/domain", json={"domain": host}, headers=_auth(a))
        assert r.status_code == 200 and r.json()["domain"]["verified"] is False
        token = r.json()["domain"]["txt_value"]
        assert (await c.get("/api/public/site/by-domain", params={"host": host})).status_code == 404       # unverified never resolves
        assert (await c.put("/api/agency/site/domain", json={"domain": host}, headers=_auth(b))).status_code == 422   # already taken

        async def no_record(name):
            return ["something-else"]

        monkeypatch.setattr(site_repo, "_txt_records", no_record)
        assert (await c.post("/api/agency/site/domain/verify", headers=_auth(a))).status_code == 422

        async def good_record(name):
            assert name == f"_ptt-verify.{host}"
            return [token]

        monkeypatch.setattr(site_repo, "_txt_records", good_record)
        assert (await c.post("/api/agency/site/domain/verify", headers=_auth(a))).json()["domain"]["verified"] is True
        assert (await c.get("/api/public/site/by-domain", params={"host": host})).json() == {"slug": a["agency"]["slug"]}
