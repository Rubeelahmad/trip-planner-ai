"""Manage my booking: the customer-facing API. Open to anyone who can prove they own a booking's e-mail (reference + e-mail + a one-time code),
on the main site and on every agency-branded site. Nothing here is reachable with only a booking reference, and every action re-checks ownership
on the server (see platform/customer_portal.py)."""
from fastapi import APIRouter, BackgroundTasks, Depends, HTTPException, Query, Request
from fastapi.security import HTTPAuthorizationCredentials, HTTPBearer
from pydantic import BaseModel, Field

from app.platform import customer_portal
from app.platform.deps import SlidingWindowLimiter, client_ip
from app.platform.security import create_customer_token, decode_customer_token

router = APIRouter(prefix="/api/public/manage", tags=["manage-booking"])
_bearer = HTTPBearer(auto_error=False)

# Asking for a code e-mails someone, checking one guesses a secret, quoting calls the airline: each has its own, tight limit.
_code_limiter = SlidingWindowLimiter(max_events=5, window_seconds=15 * 60)
_verify_limiter = SlidingWindowLimiter(max_events=10, window_seconds=15 * 60)
_action_limiter = SlidingWindowLimiter(max_events=15, window_seconds=10 * 60)

_TOKEN_MINUTES = 60


class CodeRequest(BaseModel):
    reference: str = Field(min_length=3, max_length=200)
    email: str = Field(min_length=3, max_length=254)


class VerifyRequest(CodeRequest):
    code: str = Field(min_length=4, max_length=12)


class ConfirmRequest(BaseModel):
    quote_token: str = Field(min_length=10, max_length=200)


class ManualRequest(BaseModel):
    reason: str = Field(default="", max_length=800)


def _err(e: customer_portal.PortalError) -> HTTPException:
    return HTTPException(status_code=e.status_code, detail=e.message)


async def customer_email(request: Request, creds: HTTPAuthorizationCredentials | None = Depends(_bearer)) -> str:
    email = decode_customer_token(creds.credentials) if creds and creds.credentials else None
    if email is None:
        raise HTTPException(status_code=401, detail="Please verify your email again to manage your booking.", headers={"WWW-Authenticate": "Bearer"})
    if _action_limiter.hit_and_check(f"{client_ip(request)}|{email}"):
        raise HTTPException(status_code=429, detail="Too many requests. Please wait a few minutes and try again.")
    return email


@router.post("/code")
async def request_code(req: CodeRequest, request: Request, background: BackgroundTasks):
    """Sends a one-time code to the booking's e-mail. The answer is the same whether or not the booking exists, and the work happens after the
    answer is sent, so neither the text nor the timing shows which bookings exist."""
    try:
        email = customer_portal.normalise_email(req.email)
    except customer_portal.PortalError as e:
        raise _err(e) from e
    if _code_limiter.hit_and_check(f"{client_ip(request)}|{email}"):
        raise HTTPException(status_code=429, detail="Too many requests. Please wait a few minutes and try again.")
    background.add_task(customer_portal.send_code, req.reference, email)
    return {"ok": True, "message": "If that booking and email match, we have sent a code to the email address."}


@router.post("/verify")
async def verify(req: VerifyRequest, request: Request):
    try:
        email = customer_portal.normalise_email(req.email)
    except customer_portal.PortalError as e:
        raise _err(e) from e
    if _verify_limiter.hit_and_check(client_ip(request)):
        raise HTTPException(status_code=429, detail="Too many attempts. Please wait a few minutes and try again.")
    if not await customer_portal.verify_code(req.reference, email, req.code):
        raise HTTPException(status_code=400, detail="That code is not valid or has expired. Request a new one.")
    return {"token": create_customer_token(email, minutes=_TOKEN_MINUTES), "expires_in": _TOKEN_MINUTES * 60}


@router.get("/bookings")
async def my_bookings(status: str = Query(default="all", max_length=30), email: str = Depends(customer_email)):
    return {"items": await customer_portal.list_bookings(email, status)}


@router.get("/bookings/{reference}")
async def booking(reference: str, email: str = Depends(customer_email)):
    try:
        return await customer_portal.booking_detail(reference, email)
    except customer_portal.PortalError as e:
        raise _err(e) from e


@router.post("/bookings/{reference}/cancel/quote")
async def cancel_quote(reference: str, email: str = Depends(customer_email)):
    try:
        return await customer_portal.quote_flight_cancellation(reference, email)
    except customer_portal.PortalError as e:
        raise _err(e) from e


@router.post("/bookings/{reference}/cancel/confirm")
async def cancel_confirm(reference: str, req: ConfirmRequest, email: str = Depends(customer_email)):
    try:
        return await customer_portal.confirm_flight_cancellation(reference, email, req.quote_token)
    except customer_portal.PortalError as e:
        raise _err(e) from e


@router.post("/bookings/{reference}/cancel/request", status_code=201)
async def cancel_request(reference: str, req: ManualRequest, email: str = Depends(customer_email)):
    try:
        return await customer_portal.request_manual_cancellation(reference, email, req.reason)
    except customer_portal.PortalError as e:
        raise _err(e) from e
