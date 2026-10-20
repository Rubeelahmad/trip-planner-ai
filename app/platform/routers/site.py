"""Brand Studio endpoints: the agency's editor (`/api/agency/site`), what visitors see (`/api/public/site`) and the
platform's legal documents (`/api/admin/legal`, super admin only). The agency is always the signed-in admin's own, or
the one the public request's key resolves to; no endpoint takes an agency id."""
from datetime import date

from fastapi import APIRouter, Depends, Header, HTTPException, Query
from pydantic import BaseModel, Field

from app.platform import repo, site_config as sc, site_repo
from app.platform.deps import CurrentUser, WidgetContext, get_widget_context, require_agency_admin, require_super_admin

agency_router = APIRouter(prefix="/api/agency/site", tags=["brand-studio"])
public_router = APIRouter(prefix="/api/public", tags=["brand-studio"])
admin_router = APIRouter(prefix="/api/admin/legal", tags=["brand-studio"], dependencies=[Depends(require_super_admin)])


async def _studio_agency(user: CurrentUser, feature: str = "brand_studio") -> dict:
    agency = await repo.get_agency(user.agency_id) if user.agency_id else None
    if agency is None:
        raise HTTPException(status_code=404, detail="Agency not found.")
    if agency.get("is_platform_owned"):
        # The main website keeps its own, code-defined design; it is not an agency microsite.
        raise HTTPException(status_code=403, detail="The main website's design is managed by the platform.")
    if not sc.site_entitlements(agency).get(feature, True):
        raise HTTPException(status_code=403, detail="This isn't included in your plan.")
    return agency


def _bad(e: sc.SiteConfigError) -> HTTPException:
    return HTTPException(status_code=422, detail=str(e))


# --- agency editor -------------------------------------------------------------------------------

@agency_router.get("")
async def get_site(user: CurrentUser = Depends(require_agency_admin)):
    agency = await _studio_agency(user)
    return {**await site_repo.get_site(agency), "entitlements": sc.site_entitlements(agency), "reserved_slugs": sorted(sc.RESERVED_SLUGS), "fonts": list(sc.FONTS), "section_schema": sc.section_schema(), "color_keys": list(sc.COLOR_KEYS), "starter_home": sc.starter_home_sections()}


class SiteSave(BaseModel):
    config: dict


@agency_router.put("/draft")
async def save_draft(req: SiteSave, user: CurrentUser = Depends(require_agency_admin)):
    agency = await _studio_agency(user)
    try:
        clean = sc.validate_config(req.config, entitlements=sc.site_entitlements(agency))
    except sc.SiteConfigError as e:
        raise _bad(e)
    return await site_repo.save_draft(agency, clean)


class PresetApply(BaseModel):
    preset: str = Field(max_length=40)


@agency_router.post("/preset")
async def apply_preset(req: PresetApply, user: CurrentUser = Depends(require_agency_admin)):
    agency = await _studio_agency(user)
    site = await site_repo.get_site(agency)
    try:
        clean = sc.validate_config(sc.apply_preset(site["draft"], req.preset), entitlements=sc.site_entitlements(agency))
    except sc.SiteConfigError as e:
        raise _bad(e)
    return await site_repo.save_draft(agency, clean)


@agency_router.post("/starter-home")
async def starter_home(user: CurrentUser = Depends(require_agency_admin)):
    """Loads a ready-made, fully editable homepage into the draft."""
    agency = await _studio_agency(user)
    site = await site_repo.get_site(agency)
    draft = {**site["draft"], "home": {"enabled": True, "sections": sc.starter_home_sections()}}
    return await site_repo.save_draft(agency, sc.validate_config(draft, entitlements=sc.site_entitlements(agency)))


class PublishRequest(BaseModel):
    note: str | None = Field(default=None, max_length=200)


@agency_router.post("/publish")
async def publish(req: PublishRequest, user: CurrentUser = Depends(require_agency_admin)):
    agency = await _studio_agency(user)
    try:
        return await site_repo.publish(agency, by=user.email, note=req.note)
    except sc.SiteConfigError as e:
        raise _bad(e)


@agency_router.post("/discard")
async def discard(user: CurrentUser = Depends(require_agency_admin)):
    """Throws away unpublished edits (back to what visitors see now)."""
    return await site_repo.reset_draft(await _studio_agency(user))


@agency_router.post("/versions/{version}/restore")
async def restore(version: int, user: CurrentUser = Depends(require_agency_admin)):
    """Loads an old version into the draft. It goes live only when published."""
    agency = await _studio_agency(user)
    try:
        return await site_repo.restore_version(agency, version)
    except sc.SiteConfigError as e:
        raise HTTPException(status_code=404, detail=str(e))


@agency_router.post("/preview-token")
async def preview_token(user: CurrentUser = Depends(require_agency_admin)):
    agency = await _studio_agency(user)
    return {**await site_repo.new_preview_token(agency), "slug": agency["slug"]}


# --- custom pages ---------------------------------------------------------------------------------

class PageSave(BaseModel):
    page: dict
    status: str | None = Field(default=None, pattern="^(draft|live)$")


@agency_router.get("/pages/{slug}")
async def get_page(slug: str, user: CurrentUser = Depends(require_agency_admin)):
    agency = await _studio_agency(user, "custom_pages")
    page = await site_repo.get_page(agency["id"], slug)
    if page is None:
        raise HTTPException(status_code=404, detail="Page not found.")
    return page


@agency_router.put("/pages/{slug}")
async def save_page(slug: str, req: PageSave, user: CurrentUser = Depends(require_agency_admin)):
    agency = await _studio_agency(user, "custom_pages")
    try:
        slug = sc.validate_slug(slug)
        clean = sc.validate_custom_page(req.page)
        return await site_repo.save_page(agency, slug, clean, status=req.status)
    except sc.SiteConfigError as e:
        raise _bad(e)


@agency_router.post("/pages/{slug}/status")
async def page_status(slug: str, status: str = Query(pattern="^(draft|live)$"), user: CurrentUser = Depends(require_agency_admin)):
    """'draft' takes the page down at once; 'live' puts it in the next publish."""
    agency = await _studio_agency(user, "custom_pages")
    if not await site_repo.set_page_status(agency["id"], slug, status):
        raise HTTPException(status_code=404, detail="Page not found.")
    return {"ok": True}


@agency_router.delete("/pages/{slug}")
async def delete_page(slug: str, user: CurrentUser = Depends(require_agency_admin)):
    agency = await _studio_agency(user, "custom_pages")
    if not await site_repo.delete_page(agency["id"], slug):
        raise HTTPException(status_code=404, detail="Page not found.")
    return {"ok": True}


# --- custom domain --------------------------------------------------------------------------------

class DomainSet(BaseModel):
    domain: str = Field(max_length=253)


@agency_router.put("/domain")
async def set_domain(req: DomainSet, user: CurrentUser = Depends(require_agency_admin)):
    agency = await _studio_agency(user, "custom_domain")
    try:
        return await site_repo.set_domain(agency, site_repo.clean_domain(req.domain))
    except sc.SiteConfigError as e:
        raise _bad(e)


@agency_router.post("/domain/verify")
async def verify_domain(user: CurrentUser = Depends(require_agency_admin)):
    agency = await _studio_agency(user, "custom_domain")
    try:
        return await site_repo.verify_domain(agency)
    except sc.SiteConfigError as e:
        raise _bad(e)


@agency_router.delete("/domain")
async def clear_domain(user: CurrentUser = Depends(require_agency_admin)):
    return await site_repo.clear_domain(await _studio_agency(user, "custom_domain"))


# --- what visitors see ----------------------------------------------------------------------------

async def _public_agency(ctx: WidgetContext) -> dict | None:
    return None if ctx.agency is None or ctx.is_main else ctx.agency


async def _allow_preview(agency: dict, token: str | None) -> bool:
    if not token:
        return False
    if not await site_repo.preview_matches(agency["id"], token):
        raise HTTPException(status_code=403, detail="This preview link has expired. Open the preview again from the Brand Studio.")
    return True


@public_router.get("/site")
async def public_site(preview: str | None = Query(default=None, max_length=80), ctx: WidgetContext = Depends(get_widget_context)):
    agency = await _public_agency(ctx)
    if agency is None:
        # The main website and direct traffic keep their own, code-defined design; only the platform's legal block applies.
        return {"customized": False, "main": True, "preview": False, "config": None, "pages": [], "legal": await site_repo.legal_block(), "version": 0}
    return await site_repo.public_site(agency, preview=await _allow_preview(agency, preview))


@public_router.get("/site/pages/{slug}")
async def public_site_page(slug: str, preview: str | None = Query(default=None, max_length=80), ctx: WidgetContext = Depends(get_widget_context)):
    agency = await _public_agency(ctx)
    if agency is None:
        raise HTTPException(status_code=404, detail="Page not found.")
    page = await site_repo.public_page(agency, slug.lower(), preview=await _allow_preview(agency, preview))
    if page is None:
        raise HTTPException(status_code=404, detail="Page not found.")
    return {"slug": slug.lower(), "page": page}


@public_router.get("/site/by-domain")
async def site_by_domain(host: str = Query(max_length=253)):
    """For the host-based entry point of a custom domain: a verified domain resolves to its agency's slug."""
    slug = await site_repo.agency_slug_for_domain(host)
    if slug is None:
        raise HTTPException(status_code=404, detail="Unknown domain.")
    return {"slug": slug}


@public_router.get("/legal/{kind}")
async def public_legal(kind: str):
    doc = await site_repo.current_legal(kind) if kind in site_repo.LEGAL_KINDS else None
    if doc is None:
        raise HTTPException(status_code=404, detail="Document not found.")
    return {**doc, "effective_date": doc["effective_date"].isoformat()}


# --- platform legal documents (super admin) --------------------------------------------------------

class LegalPublish(BaseModel):
    kind: str = Field(max_length=30)
    title: str = Field(min_length=2, max_length=160)
    body: str = Field(min_length=20, max_length=60000)
    effective_date: date


@admin_router.get("")
async def list_legal():
    return {"documents": [{**d, "effective_date": d["effective_date"].isoformat()} for d in await site_repo.list_legal()]}


@admin_router.post("", status_code=201)
async def publish_legal(req: LegalPublish, admin: CurrentUser = Depends(require_super_admin)):
    """Publishes a NEW version and makes it current; earlier versions stay on record. Have the text reviewed for each
    jurisdiction you operate in before publishing."""
    try:
        doc = await site_repo.publish_legal(req.kind, title=req.title.strip(), body=req.body.strip(), effective_date=req.effective_date, by=admin.email)
    except sc.SiteConfigError as e:
        raise _bad(e)
    return {**doc, "effective_date": doc["effective_date"].isoformat()}
