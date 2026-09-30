"""Unauthenticated API behind the traveler-facing portal tabs — the same
endpoints serve the platform's own site (no agency key → marketplace of
every agency's promoted packages) and an agency's embedded widget
(X-Agency-Key → that agency's branding, packages, attribution and credits).
"""
import asyncio
import logging
import re
from datetime import date, timedelta

from fastapi import APIRouter, Depends, File, Header, HTTPException, Query, Request, UploadFile

from app.agents.selection import (
    flight_offers_from_result,
    hotel_offers_from_result,
    label_all_flight_options,
    label_all_hotel_options,
)
from app.config import settings
from app.db import repository
from app.platform import notifications, repo, storage
from app.platform.deps import (
    SlidingWindowLimiter,
    WidgetContext,
    client_ip,
    get_widget_context,
    resolve_agency_key,
)
from app.platform.schemas import DemoRequestCreate, EnquiryRequest
from app.tools.flights import search_flights
from app.tools.hotels import search_hotels

logger = logging.getLogger("trip_planner.platform.public")

router = APIRouter(prefix="/api/public", tags=["public"])

_enquiry_limiter = SlidingWindowLimiter(max_events=10, window_seconds=60 * 60)
_search_limiter = SlidingWindowLimiter(max_events=60, window_seconds=10 * 60)
# A demo request is a low-frequency, deliberate action (unlike a search),
# so a tighter cap is plenty and makes the endpoint a poor spam target.
_demo_request_limiter = SlidingWindowLimiter(max_events=5, window_seconds=60 * 60)

_ISO_DATE = r"^\d{4}-\d{2}-\d{2}$"


async def _branding(agency: dict) -> dict:
    branding = {k: agency[k] for k in ("name", "slug", "brand_color", "logo_url", "website", "contact_email", "contact_phone")}
    # A digits-only number (no "+", spaces or punctuation) is exactly what
    # a wa.me deep link needs — never the raw access token/channel row,
    # just enough for the frontend to build "Message us on WhatsApp".
    # None whenever there's nothing dialable yet (not connected, or
    # connected without a display number), so the frontend can hide the
    # option entirely rather than link to a broken chat.
    channel = await repo.get_whatsapp_channel_by_agency(agency["id"])
    display = channel["display_phone_number"] if channel and channel["is_active"] else None
    branding["whatsapp_number"] = re.sub(r"\D", "", display) if display else None
    return branding


@router.get("/context")
async def context(x_agency_key: str | None = Header(default=None)):
    """Branding for the portal header. Lenient on purpose (never errors) so
    the portal can render a friendly "unavailable" state for a bad key."""
    agency, problem = await resolve_agency_key(x_agency_key)
    if problem == "invalid":
        return {"agency": None, "available": False, "reason": "This planner link isn't valid."}
    if problem == "inactive":
        return {
            "agency": await _branding(agency),
            "available": False,
            "reason": f"{agency['name']}'s AI planner is currently unavailable. Please contact them directly.",
        }
    return {"agency": await _branding(agency) if agency else None, "available": True, "reason": None}


@router.get("/plans")
async def public_plans():
    plans = await repo.list_plans()
    return {
        "plans": plans,
        "credit_costs": {
            "trip_search": settings.credit_cost_trip_search,
            "plan_download": settings.credit_cost_plan_download,
            "flight_search": settings.credit_cost_flight_search,
            "hotel_search": settings.credit_cost_hotel_search,
        },
        "trial_credits": settings.trial_credits,
        # Lets the billing page show accurate copy ("pay by card now" vs.
        # "we confirm payment manually") before the agency ever clicks
        # checkout, rather than only finding out from that response.
        "stripe_enabled": settings.stripe_enabled,
    }


# --- packages -----------------------------------------------------------------

def _public_package(pkg: dict) -> dict:
    hidden = {"review_note", "reviewed_at", "status", "effective_status"}
    return {k: v for k, v in pkg.items() if k not in hidden}


@router.get("/packages")
async def packages(
    destination: str | None = Query(default=None, max_length=100),
    ctx: WidgetContext = Depends(get_widget_context),
):
    rows = await repo.list_live_packages(agency_id=ctx.agency_id, destination=destination)
    return {"packages": [_public_package(p) for p in rows]}


async def _require_visible_package(package_id: int, ctx: WidgetContext) -> dict:
    pkg = await repo.get_live_package(package_id)
    # On an agency's own widget only that agency's packages exist.
    if pkg is None or (ctx.agency_id is not None and pkg["agency_id"] != ctx.agency_id):
        raise HTTPException(status_code=404, detail="This package is no longer available.")
    return pkg


@router.get("/packages/{package_id}")
async def package_detail(package_id: int, ctx: WidgetContext = Depends(get_widget_context)):
    pkg = await _require_visible_package(package_id, ctx)
    try:
        # Feeds list_live_packages' popularity ordering ("most viewed on
        # top") — best-effort, never blocks or fails the actual page view.
        await repo.record_event(
            "package_view", agency_id=pkg["agency_id"], visitor_id=ctx.visitor_id,
            metadata={"package_id": pkg["id"]},
        )
    except Exception:  # noqa: BLE001
        logger.warning("failed to record package_view for package_id=%s", package_id, exc_info=True)
    return _public_package(pkg)


@router.post("/packages/{package_id}/enquiry", status_code=201)
async def package_enquiry(
    package_id: int,
    req: EnquiryRequest,
    request: Request,
    ctx: WidgetContext = Depends(get_widget_context),
):
    ip = client_ip(request)
    if _enquiry_limiter.is_limited(ip):
        raise HTTPException(status_code=429, detail="Too many enquiries — please try again later.")
    _enquiry_limiter.hit(ip)

    pkg = await _require_visible_package(package_id, ctx)
    details = [f"Enquiry about package: {pkg['title']} ({pkg['destination']}, {pkg['duration_days']} days)"]
    if req.travel_date:
        details.append(f"Preferred travel date: {req.travel_date.strip()}")
    if req.travelers:
        details.append(f"Travelers: {req.travelers}")
    if req.message and req.message.strip():
        details.append(f"Message: {req.message.strip()}")

    # The lead belongs to the agency that owns the package — on the
    # marketplace that's how a platform visitor becomes that agency's lead.
    lead = await repository.upsert_lead(
        req.name.strip(), req.email, req.phone.strip(),
        agency_id=pkg["agency_id"], source="package_enquiry", note="\n".join(details),
    )
    await repo.record_event(
        "package_enquiry",
        agency_id=pkg["agency_id"],
        visitor_id=ctx.visitor_id,
        metadata={"package_id": pkg["id"], "package_title": pkg["title"], "lead_id": lead["id"],
                  "via": "widget" if ctx.agency_id else "marketplace"},
    )
    return {"ok": True, "agency_name": pkg["agency_name"]}


# --- demo requests --------------------------------------------------------------

@router.post("/demo-request", status_code=201)
async def request_demo(req: DemoRequestCreate, request: Request):
    """The "Request a demo" button on /for-agencies — not scoped to any
    agency (the visitor doesn't have one yet). Best-effort notifies the
    platform team (email + WhatsApp, see notifications.py) but the request
    is saved regardless of whether either channel is configured or
    succeeds — it's always visible at /admin/demo-requests."""
    ip = client_ip(request)
    if _demo_request_limiter.is_limited(ip):
        raise HTTPException(status_code=429, detail="Too many requests — please try again later.")
    _demo_request_limiter.hit(ip)

    created = await repo.create_demo_request(
        name=req.name.strip(),
        email=req.email,
        phone=req.phone,
        agency_name=(req.agency_name or "").strip() or None,
        preferred_slots=req.preferred_slots,
        timezone=(req.timezone or "").strip() or None,
        notes=(req.notes or "").strip() or None,
    )
    try:
        await notifications.notify_demo_request(created)
    except Exception:  # noqa: BLE001 — the request is already saved; a notification failure must not fail this call
        logger.exception("demo request notification failed for request_id=%s", created["id"])
    return {"ok": True}


# --- flight & hotel search tabs ---------------------------------------------------

def _parse_date(value: str, field: str) -> date:
    try:
        parsed = date.fromisoformat(value)
    except ValueError:
        raise HTTPException(status_code=422, detail=f"{field} must be a valid date (YYYY-MM-DD).")
    if parsed < date.today():
        raise HTTPException(status_code=422, detail=f"{field} can't be in the past.")
    return parsed


def _guard_search(request: Request, ctx: WidgetContext, cost: int) -> None:
    ip = client_ip(request)
    if _search_limiter.is_limited(ip):
        raise HTTPException(status_code=429, detail="Too many searches — please slow down a little.")
    _search_limiter.hit(ip)
    if ctx.agency and cost > 0 and ctx.agency["credits_balance"] < cost:
        raise HTTPException(
            status_code=402,
            detail=f"Search is temporarily unavailable. Please contact {ctx.agency['name']} directly.",
        )


def _price_key(option: dict) -> float:
    try:
        return float(option.get("price"))
    except (TypeError, ValueError):
        return float("inf")


@router.get("/flights/search")
async def flight_search(
    request: Request,
    origin: str = Query(min_length=2, max_length=80),
    destination: str = Query(min_length=2, max_length=80),
    departure_date: str = Query(pattern=_ISO_DATE),
    return_date: str | None = Query(default=None, pattern=_ISO_DATE),
    adults: int = Query(default=1, ge=1, le=9),
    ctx: WidgetContext = Depends(get_widget_context),
):
    depart = _parse_date(departure_date, "Departure date")
    if return_date and _parse_date(return_date, "Return date") < depart:
        raise HTTPException(status_code=422, detail="Return date must be on or after the departure date.")
    cost = settings.credit_cost_flight_search
    _guard_search(request, ctx, cost)

    try:
        result = await search_flights(origin.strip(), destination.strip(), departure_date, return_date, adults, max_results=10)
    except Exception:  # noqa: BLE001 — upstream API hiccup must not 500 the portal
        logger.exception("public flight search failed")
        raise HTTPException(status_code=502, detail="Flight search is temporarily unavailable. Please try again.")

    options = sorted(label_all_flight_options(flight_offers_from_result(result)), key=_price_key)
    if options:
        await repo.record_billable_event(
            "flight_search", agency_id=ctx.agency_id, cost=cost, visitor_id=ctx.visitor_id,
            metadata={"origin": origin.strip(), "destination": destination.strip(),
                      "departure_date": departure_date, "return_date": return_date, "adults": adults},
            reference=f"{origin.strip()}->{destination.strip()}",
        )
    sample = "mock" in result
    return {
        "options": options,
        "sample": sample,
        "error": None if options else (result.get("error") if not sample else None) or "No flights found for that route and date.",
    }


@router.get("/hotels/search")
async def hotel_search(
    request: Request,
    city: str = Query(min_length=2, max_length=80),
    check_in: str = Query(pattern=_ISO_DATE),
    check_out: str = Query(pattern=_ISO_DATE),
    adults: int = Query(default=1, ge=1, le=9),
    ctx: WidgetContext = Depends(get_widget_context),
):
    start = _parse_date(check_in, "Check-in")
    if _parse_date(check_out, "Check-out") <= start:
        raise HTTPException(status_code=422, detail="Check-out must be after check-in.")
    cost = settings.credit_cost_hotel_search
    _guard_search(request, ctx, cost)

    try:
        result = await search_hotels(city.strip(), check_in, check_out, adults, max_results=10)
    except Exception:  # noqa: BLE001
        logger.exception("public hotel search failed")
        raise HTTPException(status_code=502, detail="Hotel search is temporarily unavailable. Please try again.")

    options = sorted(label_all_hotel_options(hotel_offers_from_result(result)), key=_price_key)
    if options:
        await repo.record_billable_event(
            "hotel_search", agency_id=ctx.agency_id, cost=cost, visitor_id=ctx.visitor_id,
            metadata={"city": city.strip(), "check_in": check_in, "check_out": check_out, "adults": adults},
            reference=city.strip(),
        )
    sample = "mock" in result
    return {
        "options": options,
        "sample": sample,
        "nights": (date.fromisoformat(check_out) - start).days,
        "error": None if options else (result.get("error") if not sample else None) or "No hotels found for those dates.",
    }


@router.get("/trip-recommendations")
async def trip_recommendations(
    request: Request,
    origin: str = Query(min_length=2, max_length=80),
    destination: str = Query(min_length=2, max_length=80),
    departure_date: str = Query(pattern=_ISO_DATE),
    return_date: str | None = Query(default=None, pattern=_ISO_DATE),
    adults: int = Query(default=1, ge=1, le=9),
    ctx: WidgetContext = Depends(get_widget_context),
):
    """Flights and hotels for the same trip, fetched together and returned
    side by side — backs the "recommended trips" view that pairs a best
    flight with a best hotel instead of making the traveler run two
    separate searches and mentally combine them. Hotel dates follow the
    flight dates (check-in on departure, check-out on return — falling
    back to a 3-night stay if there's no return date, e.g. a one-way
    search) since that's the common case; nights are shown so a traveler
    can see exactly what's being compared."""
    depart = _parse_date(departure_date, "Departure date")
    if return_date:
        ret = _parse_date(return_date, "Return date")
        if ret < depart:
            raise HTTPException(status_code=422, detail="Return date must be on or after the departure date.")
        check_in, check_out = departure_date, return_date
    else:
        check_in = departure_date
        check_out = (depart + timedelta(days=3)).isoformat()

    flight_cost = settings.credit_cost_flight_search
    hotel_cost = settings.credit_cost_hotel_search
    _guard_search(request, ctx, flight_cost + hotel_cost)

    async def _flights():
        try:
            return await search_flights(origin.strip(), destination.strip(), departure_date, return_date, adults, max_results=10)
        except Exception:  # noqa: BLE001
            logger.exception("trip_recommendations: flight search failed")
            return {"error": "Flight search is temporarily unavailable."}

    async def _hotels():
        try:
            return await search_hotels(destination.strip(), check_in, check_out, adults, max_results=10)
        except Exception:  # noqa: BLE001
            logger.exception("trip_recommendations: hotel search failed")
            return {"error": "Hotel search is temporarily unavailable."}

    flights_result, hotels_result = await asyncio.gather(_flights(), _hotels())

    flight_options = sorted(label_all_flight_options(flight_offers_from_result(flights_result)), key=_price_key)
    hotel_options = sorted(label_all_hotel_options(hotel_offers_from_result(hotels_result)), key=_price_key)

    if flight_options:
        await repo.record_billable_event(
            "flight_search", agency_id=ctx.agency_id, cost=flight_cost, visitor_id=ctx.visitor_id,
            metadata={"origin": origin.strip(), "destination": destination.strip(),
                      "departure_date": departure_date, "return_date": return_date, "adults": adults, "via": "recommendations"},
            reference=f"{origin.strip()}->{destination.strip()}",
        )
    if hotel_options:
        await repo.record_billable_event(
            "hotel_search", agency_id=ctx.agency_id, cost=hotel_cost, visitor_id=ctx.visitor_id,
            metadata={"city": destination.strip(), "check_in": check_in, "check_out": check_out,
                      "adults": adults, "via": "recommendations"},
            reference=destination.strip(),
        )

    combo = None
    if flight_options and hotel_options:
        cheapest_flight = min(flight_options, key=_price_key)
        cheapest_hotel = min(hotel_options, key=_price_key)
        try:
            total = _price_key(cheapest_flight) + _price_key(cheapest_hotel)
            combo = {
                "flight": cheapest_flight,
                "hotel": cheapest_hotel,
                "total_price": round(total, 2) if total != float("inf") else None,
                "currency": cheapest_flight.get("currency") or cheapest_hotel.get("currency") or "USD",
            }
        except (TypeError, ValueError):
            combo = None

    return {
        "flights": {"options": flight_options, "sample": "mock" in flights_result,
                    "error": None if flight_options else flights_result.get("error")},
        "hotels": {"options": hotel_options, "sample": "mock" in hotels_result,
                   "nights": (date.fromisoformat(check_out) - date.fromisoformat(check_in)).days,
                   "error": None if hotel_options else hotels_result.get("error")},
        "best_value_combo": combo,
    }


@router.post("/plans/{trip_search_id}/pdf", status_code=201)
async def upload_itinerary_pdf(
    trip_search_id: int, request: Request, ctx: WidgetContext = Depends(get_widget_context),
    file: UploadFile = File(...),
):
    """Uploads the client-generated itinerary PDF (built in the browser
    from the approved plan) to file storage and stores its link on the
    trip search — so it can be reopened later (e.g. from the agency's
    leads CRM) without regenerating it. Requires proof of ownership of
    this specific trip, the same check used for lead capture, since this
    is a public/unauthenticated endpoint reachable with just a widget key."""
    owner = await repository.get_trip_search_owner(trip_search_id)
    if owner is None or owner["visitor_id"] != ctx.visitor_id or owner["agency_id"] != ctx.agency_id:
        raise HTTPException(status_code=404, detail="Trip not found")

    declared_size = request.headers.get("content-length")
    if declared_size and int(declared_size) > settings.max_upload_mb * 1024 * 1024 * 2:
        raise HTTPException(status_code=422, detail=f"File is too large — the limit is {settings.max_upload_mb} MB.")
    data = await file.read()
    try:
        url = storage.save_bytes(
            data, content_type=file.content_type or "application/pdf",
            category=f"itinerary-{trip_search_id}", filename_hint=file.filename or "itinerary.pdf",
        )
    except storage.UploadRejected as e:
        raise HTTPException(status_code=422, detail=str(e))
    except storage.StorageError as e:
        logger.error("itinerary PDF upload failed for trip_search_id=%s: %s", trip_search_id, e)
        raise HTTPException(status_code=502, detail="Upload failed — please try again.")

    await repository.update_trip_search(trip_search_id, pdf_url=url)
    return {"url": url}
