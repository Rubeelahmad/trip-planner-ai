"""Dashboard sign-in for agency staff and the platform super admin, plus
self-serve agency signup (lands as a *pending* agency until a super admin
approves it)."""
import hashlib
import logging
import secrets
from datetime import timedelta

import asyncpg
from fastapi import APIRouter, BackgroundTasks, Depends, File, HTTPException, Request, UploadFile

from app.config import settings
from app.platform import notifications, repo, storage
from app.platform.deps import (
    CurrentUser,
    client_ip,
    get_current_user,
    login_ip_limiter,
    login_limiter,
    signup_limiter,
)
from app.platform.schemas import (
    ChangePasswordRequest,
    ForgotPasswordRequest,
    LoginRequest,
    ProfileUpdate,
    ResetPasswordRequest,
    SignupRequest,
)
from app.platform.security import burn_verify_time, create_access_token, hash_password, verify_password

logger = logging.getLogger("trip_planner.platform.auth")

router = APIRouter(prefix="/api/auth", tags=["auth"])

_BAD_LOGIN = "Incorrect email or password."
_RESET_MINUTES = 30
_BAD_RESET = "This reset link is invalid or has expired. Request a new one."


def _public_user(user: dict) -> dict:
    return {k: user[k] for k in ("id", "email", "full_name", "role", "agency_id", "avatar_url", "last_login_at", "created_at")}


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
        agency, user = await repo.create_agency_with_owner(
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
    try:
        await notifications.notify_agency_signup(agency)
    except Exception:  # noqa: BLE001 — the agency is already saved; a notification failure must not fail this call
        logger.exception("agency signup admin notification failed for agency=%s", req.agency_name)
    try:
        await notifications.notify_agency_signup_received(agency)
    except Exception:  # noqa: BLE001
        logger.exception("agency signup acknowledgement failed for agency=%s", req.agency_name)
    return await _session_payload(user)


@router.get("/me")
async def me(current: CurrentUser = Depends(get_current_user)):
    user = await repo.get_user(current.id)
    agency = await repo.get_agency(current.agency_id) if current.agency_id else None
    public = _public_user(user)
    if current.acting_super_admin:
        # What the dashboard must see in an acting session: an agency admin of the main agency.
        public = {**public, "role": current.role, "agency_id": current.agency_id, "acting_super_admin": True}
    return {"user": public, "agency": agency}


@router.patch("/me")
async def update_me(req: ProfileUpdate, current: CurrentUser = Depends(get_current_user)):
    """Self-service "my account" edit — name and avatar only (see
    schemas.ProfileUpdate's docstring for why email/role aren't here).
    Works the same for a super admin or agency staff; there's nothing
    agency-scoped about a person's own name/photo."""
    fields = req.model_dump(exclude_unset=True)
    user = await repo.update_own_profile(current.id, **fields)
    if user is None:
        raise HTTPException(status_code=404, detail="User not found")
    return {"user": _public_user(user)}


@router.post("/me/avatar", status_code=201)
async def upload_avatar(request: Request, current: CurrentUser = Depends(get_current_user), file: UploadFile = File(...)):
    """Uploads a profile photo and sets it as the signed-in user's avatar
    in one step — mirrors agency.py's /uploads (same storage backend,
    same size-guard pattern) but isn't agency-scoped, so it works for a
    super admin too."""
    declared_size = request.headers.get("content-length")
    if declared_size and int(declared_size) > settings.max_upload_mb * 1024 * 1024 * 2:
        raise HTTPException(status_code=422, detail=f"File is too large — the limit is {settings.max_upload_mb} MB.")
    data = await file.read()
    try:
        url = storage.save_bytes(
            data,
            content_type=file.content_type or storage.guess_content_type(file.filename or ""),
            category=f"user-{current.id}",
            filename_hint=file.filename,
        )
    except storage.UploadRejected as e:
        raise HTTPException(status_code=422, detail=str(e))
    except storage.StorageError as e:
        logger.error("avatar upload failed for user_id=%s: %s", current.id, e)
        raise HTTPException(status_code=502, detail="Could not upload the photo — please try again.")
    user = await repo.update_own_profile(current.id, avatar_url=url)
    return {"user": _public_user(user)}


def _token_hash(token: str) -> str:
    return hashlib.sha256(token.encode()).hexdigest()


async def _issue_password_reset(email: str) -> None:
    try:
        user = await repo.get_user_by_email(email)
        if user is None or not user.get("is_active"):
            return
        token = secrets.token_urlsafe(32)
        if not await repo.create_password_reset(user["id"], _token_hash(token), repo.utcnow() + timedelta(minutes=_RESET_MINUTES)):
            return  # a link went out within the last minute
        url = f"{settings.frontend_base_url.rstrip('/')}/reset-password?token={token}"
        if not await notifications.send_password_reset(user["email"], user.get("full_name") or "there", url, _RESET_MINUTES):
            logger.warning("password reset requested for user_id=%s but no email was sent (SMTP not configured or failed)", user["id"])
    except Exception:  # noqa: BLE001 — never surface a failure to the requester
        logger.exception("password reset request failed")


@router.post("/forgot-password")
async def forgot_password(req: ForgotPasswordRequest, background: BackgroundTasks):
    """E-mails a one-time reset link. The answer is identical, and sent before any lookup happens, whether or not the
    address has an account, so neither the content nor the timing reveals who is registered. Rate-limited by the
    shared password policy (see ratelimit.py) and by a 60-second cooldown per account."""
    background.add_task(_issue_password_reset, req.email)
    return {"ok": True}


@router.post("/reset-password")
async def reset_password(req: ResetPasswordRequest):
    """Spends the e-mailed link and sets the new password. Setting it bumps password_changed_at, which ends every
    session issued before now (same mechanism as a normal password change)."""
    user_id = await repo.consume_password_reset(_token_hash(req.token.strip()))
    if user_id is None:
        raise HTTPException(status_code=400, detail=_BAD_RESET)
    user = await repo.get_user(user_id)
    if user is None or not user.get("is_active"):
        raise HTTPException(status_code=400, detail=_BAD_RESET)
    await repo.set_user_password(user_id, await hash_password(req.new_password))
    try:
        await notifications.notify_password_changed(user["email"], user.get("full_name") or "there")
    except Exception:  # noqa: BLE001 — the password is already changed; a notice failure must not fail the call
        logger.exception("password reset notice failed for user_id=%s", user_id)
    return {"ok": True}


@router.post("/me/password")
async def change_own_password(req: ChangePasswordRequest, current: CurrentUser = Depends(get_current_user)):
    """Changing YOUR OWN password — distinct from admin.py's
    reset_password (a super admin resetting someone ELSE's, which
    explicitly can't target a super_admin account). Requires the current
    password since being logged in isn't proof you still know it (a
    session can long outlive "did this person just walk up to an
    unlocked laptop")."""
    user = await repo.get_user_by_email(current.email)
    if user is None or not await verify_password(req.current_password, user["password_hash"]):
        raise HTTPException(status_code=401, detail="Current password is incorrect.")
    await repo.set_user_password(current.id, await hash_password(req.new_password))
    try:
        await notifications.notify_password_changed(current.email, current.full_name)
    except Exception:  # noqa: BLE001 — the password is already changed; a notice failure must not fail the call
        logger.exception("password change notice failed for user_id=%s", current.id)
    return {"ok": True}
