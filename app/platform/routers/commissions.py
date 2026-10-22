"""Commission policy endpoints.

Only a Super Admin can create or end a policy (`require_super_admin`, enforced here on the server). An agency can only READ the
rates that apply to it: there is deliberately no agency write endpoint, and an attempt to change a rate is refused (405 / 403) by
the server whatever the UI does. See platform/commission_policy.py."""
from datetime import datetime
from typing import Literal

from fastapi import APIRouter, Depends, HTTPException, Query
from pydantic import BaseModel, Field

from app.platform import commission_policy, repo
from app.platform.deps import CurrentUser, require_agency_user, require_super_admin

agency_router = APIRouter(prefix="/api/agency", tags=["commissions"])
admin_router = APIRouter(prefix="/api/admin", tags=["commissions"], dependencies=[Depends(require_super_admin)])


class PolicyCreate(BaseModel):
    agency_id: int | None = Field(default=None, ge=1, description="Omit for a policy that applies to every agency")
    product: Literal["flight", "hotel", "all"] = "all"
    agency_bps: int = Field(ge=0, le=5000)
    platform_bps: int = Field(ge=0, le=5000)
    commission_base: Literal["supplier_total", "supplier_base_excl_tax"] = "supplier_total"
    effective_from: datetime | None = None
    effective_to: datetime | None = None
    is_exemption: bool = False
    reason: str = Field(min_length=3, max_length=500)


class PolicyEnd(BaseModel):
    reason: str | None = Field(default=None, max_length=500)


def _err(e: commission_policy.PolicyError) -> HTTPException:
    return HTTPException(status_code=e.status_code, detail=e.message)


@agency_router.get("/commissions")
async def agency_commissions(user: CurrentUser = Depends(require_agency_user)):
    """Read-only: the rates the Super Admin's policy applies to this agency now, and the history. Agencies cannot change them."""
    return await commission_policy.agency_view(user.agency_id)


@admin_router.get("/commission-policies")
async def list_policies(agency_id: int | None = Query(default=None, ge=1)):
    return {"policies": await commission_policy.list_policies(agency_id=agency_id)}


@admin_router.get("/commission-policies/effective")
async def effective_policy(agency_id: int = Query(ge=1), product: Literal["flight", "hotel"] = "flight"):
    """What a new quote for this agency and product would use right now (a preview for the policy editor)."""
    return await commission_policy.resolve(agency_id, product)


@admin_router.post("/commission-policies", status_code=201)
async def create_policy(req: PolicyCreate, admin: CurrentUser = Depends(require_super_admin)):
    try:
        policy = await commission_policy.create_policy(
            actor_id=admin.id, actor_email=admin.email, agency_id=req.agency_id, product=req.product, agency_bps=req.agency_bps,
            platform_bps=req.platform_bps, commission_base=req.commission_base, effective_from=req.effective_from, effective_to=req.effective_to,
            reason=req.reason, is_exemption=req.is_exemption)
    except commission_policy.PolicyError as e:
        raise _err(e) from e
    await repo.record_admin_action(admin_user_id=admin.id, admin_email=admin.email, agency_id=req.agency_id, action="commission_policy.create",
                                   details={"policy_id": policy["id"], "agency_bps": req.agency_bps, "platform_bps": req.platform_bps,
                                            "product": req.product, "base": req.commission_base, "reason": req.reason})
    return policy


@admin_router.post("/commission-policies/{policy_id}/end")
async def end_policy(policy_id: int, req: PolicyEnd, admin: CurrentUser = Depends(require_super_admin)):
    try:
        policy = await commission_policy.end_policy(policy_id, actor_id=admin.id, reason=req.reason)
    except commission_policy.PolicyError as e:
        raise _err(e) from e
    await repo.record_admin_action(admin_user_id=admin.id, admin_email=admin.email, agency_id=policy["agency_id"], action="commission_policy.end",
                                   details={"policy_id": policy_id, "reason": req.reason})
    return policy
