"""Persistence and the public payload for the Brand Studio (see site_config.py for what a document may contain).

Every function takes the agency id the caller already resolved on the server (the agency admin's own row, or the
public request's agency key / validated preview token). Nothing here accepts an agency id from a request body.
"""
import logging
import secrets
from datetime import date, timedelta
from typing import Any

import asyncpg
import httpx

from app.db.pool import get_pool
from app.platform import cache, site_config as sc
from app.tools.http import new_client

logger = logging.getLogger("trip_planner.platform.site")

PUBLIC_TTL_SECONDS = 300
PREVIEW_MINUTES = 120
MAX_VERSIONS = 50
MAX_PAGES = 30
LEGAL_KINDS = ("terms", "privacy", "billing", "acceptable_use", "responsibility", "supplier_notice")


def _json(value: Any) -> Any:
    # the pool's jsonb codec does the encoding; a pre-dumped string would be stored as a JSON *string*
    return value


def _load(value: Any) -> Any:
    return json.loads(value) if isinstance(value, str) else value


def _pub_key(agency_id: int) -> str:
    return f"site:pub:{agency_id}"


async def invalidate_public(agency_id: int) -> None:
    await cache.delete(_pub_key(agency_id))


# --- the site document ---------------------------------------------------------------------------

async def _ensure_row(conn, agency: dict) -> asyncpg.Record:
    row = await conn.fetchrow("SELECT * FROM agency_site_configs WHERE agency_id = $1", agency["id"])
    if row is None:
        await conn.execute(
            "INSERT INTO agency_site_configs (agency_id, draft) VALUES ($1, $2::jsonb) ON CONFLICT (agency_id) DO NOTHING",
            agency["id"], _json(sc.default_config(agency)),
        )
        row = await conn.fetchrow("SELECT * FROM agency_site_configs WHERE agency_id = $1", agency["id"])
    return row


async def get_site(agency: dict) -> dict:
    """The agency's editing view: draft, whether it differs from the live copy, history, domain state."""
    async with get_pool().acquire() as conn:
        row = await _ensure_row(conn, agency)
        pages = await conn.fetch("SELECT id, slug, status, draft, published IS NOT NULL AS has_live, published IS DISTINCT FROM draft AS changed, updated_at FROM agency_site_pages WHERE agency_id = $1 ORDER BY slug", agency["id"])
        versions = await conn.fetch("SELECT version, note, published_by, created_at FROM agency_site_versions WHERE agency_id = $1 ORDER BY version DESC LIMIT $2", agency["id"], MAX_VERSIONS)
    draft = _load(row["draft"])
    published = _load(row["published"])
    return {
        "draft": draft,
        "has_unpublished_changes": published is None or published != draft or any(p["changed"] and p["status"] == "live" for p in pages) or any(p["status"] == "live" and not p["has_live"] for p in pages),
        "version": row["version"], "published_at": row["published_at"], "published_by": row["published_by"],
        "pages": [{"id": p["id"], "slug": p["slug"], "status": p["status"], "title": _load(p["draft"]).get("title", ""), "changed": p["changed"], "updated_at": p["updated_at"]} for p in pages],
        "versions": [dict(v) for v in versions],
        "domain": _domain_view(row),
        "warnings": sc.contrast_warnings(draft),
        "presets": {k: v["label"] for k, v in sc.PRESETS.items()},
    }


def _domain_view(row) -> dict:
    return {"custom_domain": row["custom_domain"], "verified": row["domain_verified_at"] is not None, "verified_at": row["domain_verified_at"],
            "txt_name": f"_ptt-verify.{row['custom_domain']}" if row["custom_domain"] else None, "txt_value": row["domain_token"] if row["custom_domain"] else None}


async def save_draft(agency: dict, config: dict) -> dict:
    """`config` is already validated. Saving never touches what visitors see."""
    async with get_pool().acquire() as conn:
        await _ensure_row(conn, agency)
        await conn.execute("UPDATE agency_site_configs SET draft = $2::jsonb, draft_updated_at = now() WHERE agency_id = $1", agency["id"], _json(config))
    return await get_site(agency)


async def publish(agency: dict, *, by: str, note: str | None = None) -> dict:
    """Atomic: the draft becomes the live copy, every live custom page's draft becomes its live copy, and the result is
    snapshotted as a new version, all in one transaction. A failure leaves the previous live site untouched."""
    async with get_pool().acquire() as conn:
        async with conn.transaction():
            row = await conn.fetchrow("SELECT * FROM agency_site_configs WHERE agency_id = $1 FOR UPDATE", agency["id"]) or await _ensure_row(conn, agency)
            draft = _load(row["draft"])
            sc.validate_config(draft, entitlements=sc.site_entitlements(agency))   # never publish something that wouldn't pass today's rules
            await conn.execute("UPDATE agency_site_pages SET published = draft WHERE agency_id = $1 AND status = 'live'", agency["id"])
            await conn.execute("UPDATE agency_site_pages SET published = NULL WHERE agency_id = $1 AND status <> 'live'", agency["id"])
            live = await conn.fetch("SELECT slug, published FROM agency_site_pages WHERE agency_id = $1 AND status = 'live' ORDER BY slug", agency["id"])
            new_version = row["version"] + 1
            await conn.execute(
                "INSERT INTO agency_site_versions (agency_id, version, config, pages, note, published_by) VALUES ($1, $2, $3::jsonb, $4::jsonb, $5, $6)",
                agency["id"], new_version, _json(draft), _json([{"slug": p["slug"], "page": _load(p["published"])} for p in live]), (note or "")[:200] or None, by,
            )
            await conn.execute(
                "UPDATE agency_site_configs SET published = draft, version = $2, published_at = now(), published_by = $3 WHERE agency_id = $1", agency["id"], new_version, by,
            )
            await conn.execute("DELETE FROM agency_site_versions WHERE agency_id = $1 AND version <= $2", agency["id"], new_version - MAX_VERSIONS)
    await invalidate_public(agency["id"])
    return await get_site(agency)


async def restore_version(agency: dict, version: int) -> dict:
    """Puts an old version back into the DRAFT (and its pages' drafts), never straight onto the live site, so the agency
    can look at it before publishing."""
    async with get_pool().acquire() as conn:
        async with conn.transaction():
            v = await conn.fetchrow("SELECT config, pages FROM agency_site_versions WHERE agency_id = $1 AND version = $2", agency["id"], version)
            if v is None:
                raise sc.SiteConfigError("That version doesn't exist.")
            await _ensure_row(conn, agency)
            await conn.execute("UPDATE agency_site_configs SET draft = $2::jsonb, draft_updated_at = now() WHERE agency_id = $1", agency["id"], _json(_load(v["config"])))
            snapshot = {p["slug"]: p["page"] for p in _load(v["pages"])}
            await conn.execute("UPDATE agency_site_pages SET status = 'draft' WHERE agency_id = $1", agency["id"])
            for slug, page in snapshot.items():
                await conn.execute(
                    "INSERT INTO agency_site_pages (agency_id, slug, status, draft) VALUES ($1, $2, 'live', $3::jsonb) "
                    "ON CONFLICT (agency_id, slug) DO UPDATE SET draft = EXCLUDED.draft, status = 'live', updated_at = now()", agency["id"], slug, _json(page),
                )
    return await get_site(agency)


async def reset_draft(agency: dict) -> dict:
    async with get_pool().acquire() as conn:
        await _ensure_row(conn, agency)
        row = await conn.fetchrow("SELECT published FROM agency_site_configs WHERE agency_id = $1", agency["id"])
        base = _load(row["published"]) or sc.default_config(agency)
        await conn.execute("UPDATE agency_site_configs SET draft = $2::jsonb, draft_updated_at = now() WHERE agency_id = $1", agency["id"], _json(base))
        await conn.execute("UPDATE agency_site_pages SET draft = published WHERE agency_id = $1 AND published IS NOT NULL", agency["id"])
    return await get_site(agency)


# --- custom pages --------------------------------------------------------------------------------

async def get_page(agency_id: int, slug: str) -> dict | None:
    r = await get_pool().fetchrow("SELECT slug, status, draft, updated_at FROM agency_site_pages WHERE agency_id = $1 AND slug = $2", agency_id, slug)
    return None if r is None else {"slug": r["slug"], "status": r["status"], "page": _load(r["draft"]), "updated_at": r["updated_at"]}


async def save_page(agency: dict, slug: str, page: dict, *, status: str | None = None) -> dict:
    async with get_pool().acquire() as conn:
        async with conn.transaction():
            await conn.execute("SELECT 1 FROM agencies WHERE id = $1 FOR UPDATE", agency["id"])    # serialises the page-count check
            exists = await conn.fetchval("SELECT 1 FROM agency_site_pages WHERE agency_id = $1 AND slug = $2", agency["id"], slug)
            if not exists:
                count = await conn.fetchval("SELECT count(*) FROM agency_site_pages WHERE agency_id = $1", agency["id"])
                if count >= MAX_PAGES:
                    raise sc.SiteConfigError(f"You can have at most {MAX_PAGES} custom pages.")
            await conn.execute(
                "INSERT INTO agency_site_pages (agency_id, slug, status, draft) VALUES ($1, $2, COALESCE($4, 'draft'), $3::jsonb) "
                "ON CONFLICT (agency_id, slug) DO UPDATE SET draft = EXCLUDED.draft, status = COALESCE($4, agency_site_pages.status), updated_at = now()",
                agency["id"], slug, _json(page), status,
            )
    return (await get_page(agency["id"], slug)) or {}


async def set_page_status(agency_id: int, slug: str, status: str) -> bool:
    r = await get_pool().execute("UPDATE agency_site_pages SET status = $3, updated_at = now() WHERE agency_id = $1 AND slug = $2", agency_id, slug, status)
    if status == "draft":
        # taking a page down is immediate; going live waits for the next publish
        await get_pool().execute("UPDATE agency_site_pages SET published = NULL WHERE agency_id = $1 AND slug = $2", agency_id, slug)
        await invalidate_public(agency_id)
    return r.endswith("1")


async def delete_page(agency_id: int, slug: str) -> bool:
    r = await get_pool().execute("DELETE FROM agency_site_pages WHERE agency_id = $1 AND slug = $2", agency_id, slug)
    await invalidate_public(agency_id)
    return r.endswith("1")


# --- preview -------------------------------------------------------------------------------------

async def new_preview_token(agency: dict) -> dict:
    token = secrets.token_urlsafe(24)
    async with get_pool().acquire() as conn:
        await _ensure_row(conn, agency)
        await conn.execute("UPDATE agency_site_configs SET preview_token = $2, preview_expires_at = now() + $3::interval WHERE agency_id = $1", agency["id"], token, timedelta(minutes=PREVIEW_MINUTES))
    return {"token": token, "expires_in_minutes": PREVIEW_MINUTES}


async def preview_matches(agency_id: int, token: str) -> bool:
    """True only for this agency's own current, unexpired token; the token is compared in constant time."""
    row = await get_pool().fetchrow("SELECT preview_token FROM agency_site_configs WHERE agency_id = $1 AND preview_expires_at > now()", agency_id)
    return bool(row and row["preview_token"] and token and secrets.compare_digest(row["preview_token"], token))


# --- the public payload --------------------------------------------------------------------------

DEFAULT_RESPONSIBILITY = (
    "This website is operated by the travel agency named on it, which is responsible for its own services, advice, "
    "prices it adds and customer support. Search, booking and payment technology is provided by Plan To Travel. "
    "Flights, hotels and other travel services are supplied by third-party airlines and suppliers, who set and are "
    "responsible for their own fares, fare rules, availability and conditions."
)
DEFAULT_SUPPLIER_NOTICE = "Fare rules, baggage allowances, change and refund conditions are set by the airline or supplier and are shown as returned by them. Please read them before you book."


async def current_legal(kind: str) -> dict | None:
    r = await get_pool().fetchrow("SELECT kind, version, title, body, effective_date FROM platform_legal_documents WHERE kind = $1 AND is_current", kind)
    return dict(r) if r else None


async def legal_block() -> dict:
    """What the server adds to every agency site; the configuration cannot remove, hide or change any of it."""
    rows = await get_pool().fetch("SELECT kind, version, title, effective_date FROM platform_legal_documents WHERE is_current")
    docs = {r["kind"]: r for r in rows}
    links = []
    for kind, label, fallback in (("terms", "Terms of Service", None), ("privacy", "Privacy Policy", "/privacy"), ("billing", "Billing terms", None), ("acceptable_use", "Acceptable use", None)):
        d = docs.get(kind)
        if d:
            links.append({"kind": kind, "label": d["title"] or label, "href": f"/legal/{kind}", "version": d["version"], "effective_date": d["effective_date"].isoformat()})
        elif fallback:
            links.append({"kind": kind, "label": label, "href": fallback, "version": None, "effective_date": None})
    resp, supp = docs.get("responsibility"), docs.get("supplier_notice")
    resp_body = (await current_legal("responsibility") or {}).get("body") if resp else None
    supp_body = (await current_legal("supplier_notice") or {}).get("body") if supp else None
    return {"links": links, "powered_by": "Plan To Travel", "powered_by_url": "/", "responsibility": resp_body or DEFAULT_RESPONSIBILITY, "supplier_notice": supp_body or DEFAULT_SUPPLIER_NOTICE}


def _nav_pages(pages: list[dict]) -> list[dict]:
    return [{"slug": p["slug"], "title": p["page"].get("title", ""), "show_in_nav": p["page"].get("show_in_nav", False), "show_in_footer": p["page"].get("show_in_footer", False)} for p in pages]


async def _live_pages(agency_id: int, *, drafts: bool = False) -> list[dict]:
    col = "draft" if drafts else "published"
    where = "" if drafts else " AND status = 'live' AND published IS NOT NULL"
    rows = await get_pool().fetch(f"SELECT slug, {col} AS page FROM agency_site_pages WHERE agency_id = $1{where} ORDER BY slug", agency_id)
    return [{"slug": r["slug"], "page": _load(r["page"])} for r in rows]


async def public_site(agency: dict, *, preview: bool = False) -> dict:
    """The only thing visitors (and the preview) ever see. Published copy by default; the draft only with a valid
    preview token (checked by the caller). Cached for visitors, never for a preview."""
    ent = sc.site_entitlements(agency)
    if not preview:
        cached = await cache.get_json(_pub_key(agency["id"]))
        if cached is not None:
            return cached
    row = await get_pool().fetchrow("SELECT draft, published, version, published_at FROM agency_site_configs WHERE agency_id = $1", agency["id"])
    custom = row is not None and ent["brand_studio"]
    if custom and preview:
        config = _load(row["draft"])
    elif custom and row["published"] is not None:
        config = _load(row["published"])
    else:
        config = sc.default_config(agency)
    pages = await _live_pages(agency["id"], drafts=preview) if (custom and ent["custom_pages"]) else []
    payload = {
        "customized": bool(custom and (preview or row["published"] is not None)), "preview": preview, "config": config,
        "pages": _nav_pages(pages), "legal": await legal_block(), "version": row["version"] if row else 0,
        "entitlements": ent,
    }
    if not preview:
        await cache.set_json(_pub_key(agency["id"]), payload, ttl_seconds=PUBLIC_TTL_SECONDS)
    return payload


async def public_page(agency: dict, slug: str, *, preview: bool = False) -> dict | None:
    ent = sc.site_entitlements(agency)
    if not (ent["brand_studio"] and ent["custom_pages"]):
        return None
    col = "draft" if preview else "published"
    where = "" if preview else " AND status = 'live' AND published IS NOT NULL"
    r = await get_pool().fetchrow(f"SELECT {col} AS page FROM agency_site_pages WHERE agency_id = $1 AND slug = $2{where}", agency["id"], slug)
    return None if r is None else _load(r["page"])


# --- custom domain readiness ---------------------------------------------------------------------

_DOMAIN_RE = __import__("re").compile(r"^(?=.{4,253}$)([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,24}$")
_PLATFORM_HOST_SUFFIXES = ("plantotravel.com", "localhost")


def clean_domain(value: Any) -> str:
    d = str(value or "").strip().lower().removeprefix("https://").removeprefix("http://").strip("/")
    if not _DOMAIN_RE.match(d) or d.endswith(_PLATFORM_HOST_SUFFIXES):
        raise sc.SiteConfigError("Enter a domain you own, like holidays.example.com (not a Plan To Travel address).")
    return d


async def set_domain(agency: dict, domain: str) -> dict:
    token = secrets.token_hex(16)
    try:
        async with get_pool().acquire() as conn:
            await _ensure_row(conn, agency)
            await conn.execute("UPDATE agency_site_configs SET custom_domain = $2, domain_token = $3, domain_verified_at = NULL WHERE agency_id = $1", agency["id"], domain, token)
    except asyncpg.UniqueViolationError:
        raise sc.SiteConfigError("That domain is already connected to another agency.")
    return await get_site(agency)


async def clear_domain(agency: dict) -> dict:
    await get_pool().execute("UPDATE agency_site_configs SET custom_domain = NULL, domain_token = NULL, domain_verified_at = NULL WHERE agency_id = $1", agency["id"])
    return await get_site(agency)


async def _txt_records(name: str) -> list[str]:
    """TXT lookup over DNS-over-HTTPS (no DNS library is installed)."""
    async with new_client(timeout=8.0) as client:
        resp = await client.get("https://cloudflare-dns.com/dns-query", params={"name": name, "type": "TXT"}, headers={"accept": "application/dns-json"})
    resp.raise_for_status()
    return [a.get("data", "").strip('"') for a in resp.json().get("Answer", [])]


async def verify_domain(agency: dict) -> dict:
    row = await get_pool().fetchrow("SELECT custom_domain, domain_token FROM agency_site_configs WHERE agency_id = $1", agency["id"])
    if not row or not row["custom_domain"]:
        raise sc.SiteConfigError("Add a domain first.")
    try:
        records = await _txt_records(f"_ptt-verify.{row['custom_domain']}")
    except (httpx.HTTPError, ValueError):
        raise sc.SiteConfigError("We couldn't check your DNS just now. Try again in a minute.")
    if row["domain_token"] not in records:
        raise sc.SiteConfigError("We didn't find the verification record yet. DNS changes can take a while; try again shortly.")
    await get_pool().execute("UPDATE agency_site_configs SET domain_verified_at = now() WHERE agency_id = $1", agency["id"])
    return await get_site(agency)


async def agency_slug_for_domain(host: str) -> str | None:
    """For the future host-based entry point: only a verified domain resolves."""
    return await get_pool().fetchval(
        "SELECT a.slug FROM agency_site_configs c JOIN agencies a ON a.id = c.agency_id WHERE lower(c.custom_domain) = $1 AND c.domain_verified_at IS NOT NULL AND a.status = 'active'", host.strip().lower(),
    )


# --- platform legal documents (super admin only) -------------------------------------------------

async def list_legal() -> list[dict]:
    rows = await get_pool().fetch("SELECT id, kind, version, title, effective_date, is_current, created_by, created_at FROM platform_legal_documents ORDER BY kind, version DESC")
    return [dict(r) for r in rows]


async def publish_legal(kind: str, *, title: str, body: str, effective_date: date, by: str) -> dict:
    if kind not in LEGAL_KINDS:
        raise sc.SiteConfigError("Unknown document type.")
    async with get_pool().acquire() as conn:
        async with conn.transaction():
            await conn.execute("SELECT pg_advisory_xact_lock(hashtext($1))", f"legal:{kind}")
            version = (await conn.fetchval("SELECT COALESCE(MAX(version), 0) FROM platform_legal_documents WHERE kind = $1", kind)) + 1
            await conn.execute("UPDATE platform_legal_documents SET is_current = FALSE WHERE kind = $1", kind)
            row = await conn.fetchrow(
                "INSERT INTO platform_legal_documents (kind, version, title, body, effective_date, is_current, created_by) VALUES ($1, $2, $3, $4, $5, TRUE, $6) "
                "RETURNING id, kind, version, title, effective_date, is_current", kind, version, title, body, effective_date, by,
            )
    await _invalidate_all_public()
    return dict(row)


async def _invalidate_all_public() -> None:
    await cache.delete_prefix("site:pub:")
