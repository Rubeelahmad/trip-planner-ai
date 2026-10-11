"""Dashboard sign-in for agency staff and the platform super admin, plus
self-serve agency signup (lands as a *pending* agency until a super admin
approves it)."""
import logging

import asyncpg
from fastapi import APIRouter, Depends, HTTPException, Request

from app.platform import repo
from app.platform.deps import (
    CurrentUser,
    client_ip,
    get_current_user,
    login_ip_limiter,
    login_limiter,
    signup_limiter,
)
from app.platform.schemas import LoginRequest, SignupRequest
from app.platform.security import burn_verify_time, create_access_token, hash_password, verify_password

logger = logging.getLogger("trip_planner.platform.auth")

router = APIRouter(prefix="/api/auth", tags=["auth"])

_BAD_LOGIN = "Incorrect email or password."


def _public_user(user: dict) -> dict:
    return {k: user[k] for k in ("id", "email", "full_name", "role", "agency_id", "last_login_at")}


async def _session_payload(user: dict) -> dict:
    agency = await repo.get_agency(user["agency_id"]) if user.get("agency_id") else None
    return {
        "access_token": create_access_token(user["id"], user["role"], user.get("agency_id")),
        "token_type": "bearer",
        "user": _public_user(user),
        "agency": agency,
    }


@router.post("/login")
async def login(req: LoginRequest, request: Request):
    ip = client_ip(request)
    limiter_key = f"{ip}|{req.email}"
    # Both checks happen synchronously, back to back, with no `await`
    # between them and the expensive work below (the DB lookup and scrypt
    # verify) — recording the attempt *before* that work, in one
    # synchronous call, is what makes this enforce under concurrency; a
    # separate is_limited()-then-hit() pair (with awaits in between) lets a
    # burst of parallel requests all pass the check before any of them
    # registers, and the CPU cost is paid before hit() ever runs. The
    # coarser per-IP bucket stops one IP from bypassing the per-(ip,email)
    # limit by trying many different email addresses.
    if login_ip_limiter.hit_and_check(ip) or login_limiter.hit_and_check(limiter_key):
        raise HTTPException(status_code=429, detail="Too many sign-in attempts. Please wait a few minutes and try again.")

    user = await repo.get_user_by_email(req.email)
    if user is None:
        await burn_verify_time(req.password)
        raise HTTPException(status_code=401, detail=_BAD_LOGIN)
    if not await verify_password(req.password, user["password_hash"]):
        raise HTTPException(status_code=401, detail=_BAD_LOGIN)
    if not user["is_active"]:
        raise HTTPException(status_code=403, detail="This account has been deactivated. Contact your administrator.")

    login_limiter.reset(limiter_key)
    await repo.touch_login(user["id"])
    return await _session_payload(user)


@router.post("/signup", status_code=201)
async def signup(req: SignupRequest, request: Request):
    ip = client_ip(request)
    if signup_limiter.is_limited(ip):
        raise HTTPException(status_code=429, detail="Too many signups from this network. Please try again later.")
    signup_limiter.hit(ip)

    if await repo.get_user_by_email(req.email) is not None:
        raise HTTPException(status_code=409, detail="An account with this email already exists. Try signing in.")
    try:
        _, user = await repo.create_agency_with_owner(
            name=req.agency_name.strip(),
            contact_email=req.email,
            contact_phone=(req.contact_phone or "").strip() or None,
            website=req.website,
            owner_email=req.email,
            owner_password_hash=await hash_password(req.password),
            owner_full_name=req.full_name.strip(),
            status="pending",
        )
    except asyncpg.UniqueViolationError:
        raise HTTPException(status_code=409, detail="An account with this email already exists. Try signing in.")
    except repo.AgencyNameTaken as e:
        raise HTTPException(status_code=409, detail=str(e))
    logger.info("new agency signup pending approval: %s", req.agency_name)
    return await _session_payload(user)


@router.get("/me")
async def me(current: CurrentUser = Depends(get_current_user)):
    user = await repo.get_user(current.id)
    agency = await repo.get_agency(current.agency_id) if current.agency_id else None
    return {"user": _public_user(user), "agency": agency}
