"""Unauthenticated API behind the traveler-facing portal tabs — the same
endpoints serve the platform's own site (no agency key → marketplace of
every agency's promoted packages) and an agency's embedded widget
(X-Agency-Key → that agency's branding, packages, attribution and credits).
"""
import asyncio
import time
import logging
import re
from datetime import date, datetime, timedelta, timezone

import httpx
from pydantic import BaseModel, Field
from fastapi import APIRouter, Depends, File, Form, Header, HTTPException, Query, Request, Response, UploadFile

from app.agents.selection import (
    flight_offers_from_result,
    hotel_offers_from_result,
    label_all_flight_options,
    label_all_hotel_options,
)
from app.config import settings
from app.db import repository
from app.platform import booking_records, cache, payment_links, travel_payments, notifications, proposal_pdf, repo, storage
from app.platform.booking_pricing import quote_for_agency
from app.platform.payment_guards import booking_attempts, validated_amount_cents
from app.platform.deps import (
    SlidingWindowLimiter,
    WidgetContext,
    client_ip,
    get_widget_context,
    STAFF_BOOKING_KEY,
    require_service,
    service_paused,
    service_paused_detail,
    require_feature,
    resolve_agency_key,
)
from app.platform.travel_payments import TravelPaymentsUnavailable, service as tp_service
from app.platform.schemas import ContactMessageCreate, DemoRequestCreate, EnquiryRequest, FlightBookingRequest, HotelBookingRequest, PriceAlertCreate
from app.tools import currency
from app.tools.duffel_client import DuffelNotConfigured, resolve_place, suggest_places
from app.tools.flights import create_order, get_fare_options, get_offer, search_flights
from app.tools.hotels import revalidate_hotel, search_hotels
from app.tools.ip_geolocation import display_label as geo_display_label
from app.tools.ip_geolocation import locate_ip
from app.tools.search_cache import cached_search

logger = logging.getLogger("trip_planner.platform.public")

router = APIRouter(prefix="/api/public", tags=["public"])

_enquiry_limiter = SlidingWindowLimiter(max_events=10, window_seconds=60 * 60)
_search_limiter = SlidingWindowLimiter(max_events=60, window_seconds=10 * 60)
# Autocomplete fires on (debounced) keystrokes rather than a deliberate
# search submission — a much higher ceiling than _search_limiter, since
# one person typing a city name can easily trigger 5-10 of these in a
# few seconds even with debouncing.
_places_limiter = SlidingWindowLimiter(max_events=120, window_seconds=60)
# One fire-and-forget call per flight results page view (see TripComboCard),
# not per keystroke — a traveler flipping through a handful of flight
# searches in a sitting is the realistic ceiling.
_trip_combo_limiter = SlidingWindowLimiter(max_events=30, window_seconds=10 * 60)
# A demo request is a low-frequency, deliberate action (unlike a search),
# so a tighter cap is plenty and makes the endpoint a poor spam target.
_demo_request_limiter = SlidingWindowLimiter(max_events=5, window_seconds=60 * 60)
# Voice typing on phones: a few short clips per minute is normal use; this stops it being used as a free transcription service.
_transcribe_limiter = SlidingWindowLimiter(max_events=20, window_seconds=10 * 60)
_TRANSCRIBE_MAX_BYTES = 5 * 1024 * 1024

_ISO_DATE = r"^\d{4}-\d{2}-\d{2}$"


async def _branding(agency: dict) -> dict:
    branding = {
        k: agency[k]
        for k in (
            "name", "slug", "brand_color", "logo_url", "website", "contact_email", "contact_phone",
            "default_language", "enabled_features", "display_currency",
        )
    }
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
async def context(x_agency_key: str | None = Header(default=None), agy: str | None = Query(default=None, max_length=48)):
    """Branding for the portal header. Lenient on purpose (never errors) so
    the portal can render a friendly "unavailable" state for a bad key/slug.

    `agy` is the human-readable public URL alias (?agy=sunshine instead of
    ?agency=pk_...) — resolved here, once, to the agency's real public_key,
    which the response hands back so the frontend can cache it and use
    X-Agency-Key for every other request exactly as before. The backend's
    own notion of "which agency" is still always the key; the slug is
    purely a prettier front door onto the same lookup (see
    repo.get_agency_by_slug). `x_agency_key` wins if both are somehow
    present, since it's the already-resolved, authoritative form."""
    agency: dict | None
    problem: str | None
    if x_agency_key:
        agency, problem = await resolve_agency_key(x_agency_key)
    elif agy:
        agency = await repo.get_agency_by_slug(agy.strip().lower())
        problem = None if agency is None else ("inactive" if agency["status"] != "active" else None)
        if agency is None:
            problem = "invalid"
    else:
        agency, problem = None, None

    if agency is not None and agency.get("is_platform_owned"):
        # The main site is not an agency microsite: no branding override, no agency key to carry around.
        return {"agency": None, "available": True, "reason": None, "public_key": None}
    if problem == "invalid":
        return {"agency": None, "available": False, "reason": "This planner link isn't valid.", "public_key": None}
    if problem == "inactive":
        return {
            "agency": await _branding(agency),
            "available": False,
            "reason": f"{agency['name']}'s AI planner is currently unavailable. Please contact them directly.",
            "public_key": agency["public_key"],
        }
    paused = service_paused(agency)
    return {
        "agency": await _branding(agency) if agency else None,
        "available": True,
        "reason": None,
        "public_key": agency["public_key"] if agency else None,
        # The page is reachable but does no work: set while the agency has no credits.
        "service_paused": paused,
        "service_message": service_paused_detail(agency) if paused else None,
    }


class ContinueOnMain(BaseModel):
    intent: str = Field(default="redirected", max_length=20)


@router.post("/continue-on-main")
async def continue_on_main(body: ContinueOnMain, ctx: WidgetContext = Depends(get_widget_context)):
    """The "continue on Plan To Travel" button of an unpublished agency's page. Anything the customer then does
    happens on the main website: it belongs to Plan To Travel (its lead, its booking, its revenue), never to the
    unpublished agency. Here we only note, with no personal data, that someone wanted to, so the agency can be told."""
    if service_paused(ctx.agency):
        kind = body.intent if body.intent in ("search", "plan", "enquiry", "booking", "download") else "redirected"
        await repo.record_missed_activity(ctx.agency_id, kind)
    return {"url": (settings.public_web_base_url or settings.frontend_base_url).rstrip("/") + "/"}


@router.get("/fx-rates")
async def fx_rates():
    """USD-based exchange rates for the frontend's display-currency
    conversion (frontend/src/lib/currency.ts) — a flight/hotel/package
    price can be quoted in any source currency, so the frontend converts
    USD <-> source <-> agency's display_currency using one shared rates
    table rather than fetching per-currency pairs. Cached server-side (see
    app/tools/currency.get_rates); {} on any upstream failure, which the
    frontend treats as "leave prices unconverted", never as an error."""
    return {"base": "USD", "rates": await currency.get_rates("USD")}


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
        # checkout, rather than only finding out from that response. Kept
        # for backward compatibility — "online payment is possible at all"
        # is now (stripe_enabled OR payment_gateway.paddle_enabled); use
        # payment_gateway.primary to know WHICH one a checkout click will
        # actually use.
        "stripe_enabled": settings.stripe_enabled,
        "payment_gateway": {
            # Agency SaaS billing's own primary-gateway toggle (plan/
            # credit-pack invoices) — a different concern from
            # booking_gateway below, which an agency can't configure.
            "primary": await repo.get_primary_payment_gateway(),
            "stripe_enabled": settings.stripe_enabled,
            "paddle_enabled": settings.paddle_enabled,
            # Which gateway a traveler's real-money flight/hotel "Book
            # now" payment actually uses (settings.booking_payment_gateway)
            # — the frontend must read THIS, not `primary` above, to know
            # whether to open the Paddle.js overlay or redirect to Stripe.
            "booking_gateway": travel_payments.provider_name(),
            # Paddle.js needs this for the agency SaaS billing overlay only (never for travel): safe to expose
            # the checkout overlay, analogous to Stripe's publishable key.
            "paddle_client_side_token": settings.paddle_client_side_token or None,
            "paddle_environment": settings.paddle_environment,
        },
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
    require_feature(ctx, "packages")
    rows = await repo.list_live_packages(agency_id=ctx.marketplace_agency_id, destination=destination)
    return {"packages": [_public_package(p) for p in rows]}


async def _require_visible_package(package_id: int, ctx: WidgetContext) -> dict:
    pkg = await repo.get_live_package(package_id)
    # On an agency's own widget only that agency's packages exist.
    if pkg is None or (ctx.marketplace_agency_id is not None and pkg["agency_id"] != ctx.marketplace_agency_id):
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
    # The enquiry goes to the package's own agency; if that agency has no credits it is not taking enquiries.
    selling_agency = await repo.get_agency(pkg["agency_id"])
    if service_paused(selling_agency):
        await repo.record_missed_activity(selling_agency["id"], "enquiry")
        raise HTTPException(status_code=402, detail=service_paused_detail(selling_agency))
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
    await repo.bill_new_lead(pkg["agency_id"], lead)
    await repo.record_event(
        "package_enquiry",
        agency_id=pkg["agency_id"],
        visitor_id=ctx.visitor_id,
        metadata={"package_id": pkg["id"], "package_title": pkg["title"], "lead_id": lead["id"],
                  "via": "marketplace" if (ctx.is_main or not ctx.agency_id) else "widget"},
    )
    try:
        agency = await repo.get_agency(pkg["agency_id"])
    except Exception:  # noqa: BLE001 — the enquiry is already saved; a lookup failure must not fail this call
        agency = None
        logger.exception("agency lookup failed for lead_id=%s", lead["id"])
    if agency:
        if lead["is_new"]:
            try:
                await notifications.notify_new_lead(lead, agency)
            except Exception:  # noqa: BLE001
                logger.warning("new lead email notification failed for lead_id=%s", lead["id"], exc_info=True)
        try:
            await notifications.notify_enquiry_confirmation(lead, agency, package_title=pkg["title"])
        except Exception:  # noqa: BLE001
            logger.warning("enquiry confirmation email failed for lead_id=%s", lead["id"], exc_info=True)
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
        preferred_at=req.preferred_at,
        timezone=(req.timezone or "").strip() or None,
        notes=(req.notes or "").strip() or None,
    )
    try:
        await notifications.notify_demo_request(created)
    except Exception:  # noqa: BLE001 — the request is already saved; a notification failure must not fail this call
        logger.exception("demo request notification failed for request_id=%s", created["id"])
    try:
        await notifications.notify_demo_request_confirmation(created)
    except Exception:  # noqa: BLE001 — same contract as above, for the requester-facing copy
        logger.exception("demo request confirmation email failed for request_id=%s", created["id"])
    return {"ok": True}


_contact_limiter = SlidingWindowLimiter(max_events=5, window_seconds=60 * 60)


@router.post("/contact", status_code=201)
async def contact_us(req: ContactMessageCreate, request: Request):
    """The Contact Us form. Saved first, e-mailed second: a mail failure is recorded on the row but never fails the call
    or loses the message. Bots that fill the hidden `website` field get the same answer and nothing is stored."""
    ip = client_ip(request)
    if _contact_limiter.hit_and_check(ip):
        raise HTTPException(status_code=429, detail="Too many messages - please try again later.")
    if req.website:
        return {"ok": True}
    saved = await repo.create_contact_message(
        name=req.name.strip(),
        email=req.email,
        company=(req.company or "").strip() or None,
        phone=(req.phone or "").strip() or None,
        business_type=req.business_type,
        interest=req.interest,
        message=req.message.strip(),
    )
    try:
        status = await notifications.notify_contact_message(saved)
    except Exception:  # noqa: BLE001 - the message is already saved
        logger.exception("contact message notification crashed for message_id=%s", saved["id"])
        status = "failed"
    await repo.set_contact_message_email_status(saved["id"], status)
    return {"ok": True}


@router.post("/transcribe")
async def transcribe_audio(request: Request, audio: UploadFile = File(...), language: str | None = Query(default=None, max_length=5)):
    """Voice typing for the planner on phones, where the browser's own speech recognition is missing or unreliable: the page records a
    short clip and this turns it into text (the same Whisper helper WhatsApp voice notes use). The audio is not stored. Small clips only,
    rate-limited per visitor, and a missing key or a failed transcription answers plainly so the page can say so."""
    ip = client_ip(request)
    if _transcribe_limiter.hit_and_check(ip):
        raise HTTPException(status_code=429, detail="Too many voice messages - please wait a moment.")
    content_type = (audio.content_type or "").split(";")[0].strip().lower()
    if not content_type.startswith(("audio/", "video/webm", "video/mp4")):
        raise HTTPException(status_code=415, detail="That does not look like an audio recording.")
    if not settings.groq_api_key:
        raise HTTPException(status_code=503, detail="Voice typing is not available right now. Please type your message.")
    data = await audio.read(_TRANSCRIBE_MAX_BYTES + 1)
    if not data:
        raise HTTPException(status_code=422, detail="The recording was empty.")
    if len(data) > _TRANSCRIBE_MAX_BYTES:
        raise HTTPException(status_code=413, detail="That recording is too long. Keep it under a minute or two.")
    from app.platform.whatsapp_gateway import transcribe_voice_note

    lang = language if language in ("en", "ar") else None
    text = await transcribe_voice_note(audio_bytes=data, mime_type=content_type or "audio/webm", language=lang)
    if not text:
        raise HTTPException(status_code=422, detail="We could not make out that recording. Please try again or type your message.")
    return {"text": text[:2000]}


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
    if ctx.agency and not ctx.is_main and cost > 0 and ctx.agency["credits_balance"] < cost:
        raise HTTPException(
            status_code=402,
            detail=f"Search is temporarily unavailable. Please contact {ctx.agency['name']} directly.",
        )


def _price_key(option: dict) -> float:
    try:
        return float(option.get("price"))
    except (TypeError, ValueError):
        return float("inf")


@router.get("/places/suggestions")
async def places_suggestions(
    request: Request,
    query: str = Query(min_length=2, max_length=80),
    ctx: WidgetContext = Depends(get_widget_context),
):
    """Origin/destination autocomplete for the Flights search form — not
    billable (no _guard_search/credit cost), just a lookup, but still
    rate-limited (see _places_limiter) since it fires on every debounced
    keystroke rather than a deliberate search submission."""
    ip = client_ip(request)
    if _places_limiter.is_limited(ip):
        raise HTTPException(status_code=429, detail="Too many requests — please slow down.")
    _places_limiter.hit(ip)

    try:
        places = await suggest_places(query.strip())
    except DuffelNotConfigured:
        return {"places": []}
    except Exception:  # noqa: BLE001 — autocomplete must never 500 the search form
        logger.exception("places autocomplete failed for query=%r", query)
        return {"places": []}
    return {"places": places}


@router.get("/geolocate-origin")
async def geolocate_origin(request: Request, ctx: WidgetContext = Depends(get_widget_context)):
    """Best-effort "where is this traveler probably flying from" guess, so
    the Flights search form's ORIGIN field (never destination — travelers
    pick where they're going, not where they already are) can start
    pre-filled instead of blank on a first visit. Same IP->city lookup
    (app.tools.ip_geolocation) already used to seed the AI chat planner's
    own origin auto-fill (see agents/runner.py's client_location_hint) —
    just also resolved here to an IATA code via Duffel's place search, so
    the form field gets something it can submit directly, the same shape
    AirportAutocomplete already writes when a traveler picks a place
    themselves. A miss at any step (no geolocation, Duffel not configured,
    no matching place) just means no suggestion — the form stays exactly
    as blank as it always was, never an error the traveler sees."""
    ip = client_ip(request)
    if _places_limiter.is_limited(ip):
        raise HTTPException(status_code=429, detail="Too many requests — please slow down.")
    _places_limiter.hit(ip)

    loc = await locate_ip(ip)
    if loc is None:
        return {"origin": None}
    query = loc.get("city") or geo_display_label(loc)
    if not query:
        return {"origin": None}

    try:
        place = await resolve_place(query)
    except DuffelNotConfigured:
        return {"origin": None}
    except Exception:  # noqa: BLE001 — a best-effort auto-fill must never 500 the search form
        logger.exception("origin geolocation failed for query=%r", query)
        return {"origin": None}
    if not place or not place.get("iata_code"):
        return {"origin": None}

    label = f"{place['name']} ({place['iata_code']})" if place.get("name") else place["iata_code"]
    return {"origin": {"iata_code": place["iata_code"], "label": label, "country_code": loc.get("country_code")}}


_CABIN_CLASS_PATTERN = "^(economy|premium_economy|business|first)$"


def _validate_passenger_mix(adults: int, children: int, infants: int) -> None:
    if adults + children + infants > 9:
        raise HTTPException(status_code=422, detail="A maximum of 9 travelers can be searched at once.")
    if infants > adults:
        raise HTTPException(status_code=422, detail="Each infant (under 2) must travel with an adult.")


@router.get("/flights/search", dependencies=[Depends(require_service("search"))])
async def flight_search(
    request: Request,
    origin: str = Query(min_length=2, max_length=80),
    destination: str = Query(min_length=2, max_length=80),
    departure_date: str = Query(pattern=_ISO_DATE),
    return_date: str | None = Query(default=None, pattern=_ISO_DATE),
    adults: int = Query(default=1, ge=1, le=9),
    children: int = Query(default=0, ge=0, le=8),
    infants: int = Query(default=0, ge=0, le=8),
    cabin_class: str = Query(default="economy", pattern=_CABIN_CLASS_PATTERN),
    max_stops: int | None = Query(default=None, ge=0, le=2),
    ctx: WidgetContext = Depends(get_widget_context),
):
    require_feature(ctx, "flights")
    depart = _parse_date(departure_date, "Departure date")
    if return_date and _parse_date(return_date, "Return date") < depart:
        raise HTTPException(status_code=422, detail="Return date must be on or after the departure date.")
    _validate_passenger_mix(adults, children, infants)
    cost = settings.credit_cost_flight_search
    _guard_search(request, ctx, cost)

    # search_flights itself is Redis-cached (app/tools/search_cache.py) —
    # shared with the agentic planner and WhatsApp, not just this route —
    # so there's nothing cache-related to do here beyond calling it.
    try:
        result = await search_flights(
            origin.strip(), destination.strip(), departure_date, return_date, adults,
            children=children, infants=infants, cabin_class=cabin_class, max_results=10, max_stops=max_stops,
        )
    except Exception:  # noqa: BLE001 — upstream API hiccup must not 500 the portal
        logger.exception("public flight search failed")
        raise HTTPException(status_code=502, detail="Flight search is temporarily unavailable. Please try again.")

    options = sorted(label_all_flight_options(flight_offers_from_result(result)), key=_price_key)
    if "mock" not in result:
        await _attach_flight_customer_prices(options, ctx)
    sample = "mock" in result
    response = {
        "options": options,
        "sample": sample,
        # Flights found before the list was trimmed (and how many are nonstop);
        # sample/mock data has no such breakdown, so fall back to what's shown.
        "total_found": result.get("total_found", len(options)),
        "nonstop_found": result.get("nonstop_found", sum(1 for o in options if all(len(i.get("segments") or []) <= 1 for i in o.get("itineraries") or []))),
        "error": None if options else (result.get("error") if not sample else None) or "No flights found for that route and date.",
    }
    if options:
        if not sample:
            # record_price_sample dedupes to one (cheapest) sample per
            # route per day, so re-recording the same cache-served price
            # from a later identical request this same day is a no-op,
            # not a false "new" data point for the "↓12% this week" badge.
            cheapest = _price_key(options[0])
            if cheapest != float("inf"):
                await repo.record_price_sample("flight", f"{origin.strip()}:{destination.strip()}", cheapest)
        await repo.record_billable_event(
            "flight_search", agency_id=ctx.agency_id, cost=cost, visitor_id=ctx.visitor_id,
            metadata={"origin": origin.strip(), "destination": destination.strip(),
                      "departure_date": departure_date, "return_date": return_date, "adults": adults,
                      "children": children, "infants": infants, "cabin_class": cabin_class},
            reference=f"{origin.strip()}->{destination.strip()}",
        )
    return response


@router.get("/hotels/search", dependencies=[Depends(require_service("search"))])
async def hotel_search(
    request: Request,
    city: str = Query(min_length=2, max_length=80),
    check_in: str = Query(pattern=_ISO_DATE),
    check_out: str = Query(pattern=_ISO_DATE),
    adults: int = Query(default=1, ge=1, le=9),
    ctx: WidgetContext = Depends(get_widget_context),
):
    require_feature(ctx, "hotels")
    start = _parse_date(check_in, "Check-in")
    if _parse_date(check_out, "Check-out") <= start:
        raise HTTPException(status_code=422, detail="Check-out must be after check-in.")
    cost = settings.credit_cost_hotel_search
    _guard_search(request, ctx, cost)

    # search_hotels itself is Redis-cached (app/tools/search_cache.py) —
    # shared with the agentic planner and WhatsApp, not just this route.
    try:
        result = await search_hotels(city.strip(), check_in, check_out, adults, max_results=10)
    except Exception:  # noqa: BLE001
        logger.exception("public hotel search failed")
        raise HTTPException(status_code=502, detail="Hotel search is temporarily unavailable. Please try again.")

    options = sorted(label_all_hotel_options(hotel_offers_from_result(result)), key=_price_key)
    if ctx.agency_id is not None:
        await _attach_customer_prices(options, ctx)
    sample = "mock" in result
    response = {
        "options": options,
        "sample": sample,
        "nights": (date.fromisoformat(check_out) - start).days,
        "error": None if options else (result.get("error") if not sample else None) or "No hotels found for those dates.",
    }
    if options:
        if not sample:
            cheapest = _price_key(options[0])
            if cheapest != float("inf"):
                await repo.record_price_sample("hotel", city.strip(), cheapest)
        await repo.record_billable_event(
            "hotel_search", agency_id=ctx.agency_id, cost=cost, visitor_id=ctx.visitor_id,
            metadata={"city": city.strip(), "check_in": check_in, "check_out": check_out, "adults": adults},
            reference=city.strip(),
        )
    return response


def _amount_cents(total_amount: str) -> int:
    try:
        return round(float(total_amount) * 100)
    except (TypeError, ValueError):
        raise HTTPException(status_code=422, detail="Invalid price.")


def _opt_float(value) -> float | None:
    try:
        return float(value) if value not in (None, "") else None
    except (TypeError, ValueError):
        return None


def _amount_float(total_amount: str) -> float:
    try:
        return float(total_amount)
    except (TypeError, ValueError):
        raise HTTPException(status_code=422, detail="Invalid price.")


def _parse_duffel_datetime(raw: str | None) -> datetime | None:
    if not raw:
        return None
    try:
        dt = datetime.fromisoformat(raw.replace("Z", "+00:00"))
    except ValueError:
        return None
    return dt if dt.tzinfo else dt.replace(tzinfo=timezone.utc)


async def _revalidate_flight_offer(req: FlightBookingRequest, ctx: WidgetContext) -> dict:
    """The server's own source of truth for what this offer actually
    costs and requires RIGHT NOW, fetched fresh from Duffel — never just
    trusting req.total_amount/currency (see "Getting An Accurate Price
    Before Booking" in Duffel's docs). `req.total_amount`/`currency` are
    always compared against the raw PROVIDER price (never a markup-
    inclusive figure) — the frontend submits the same provider price it
    got from /flights/fare-options, not the customer_price shown there.
    Raises:
    - 410 if the offer is gone/expired — search again, nothing to confirm.
    - 409, with the live customer-facing price (this agency's markup
      included, so what's shown to confirm matches what checkout will
      actually charge), if the provider price moved beyond
      settings.booking_price_tolerance_bps — the frontend must show this
      and get explicit traveler confirmation before retrying, never
      silently charge either the old or the new amount.
    - 422 if the (now-confirmed-current) offer requires passport details
      the traveler didn't provide — enforced here, not just by whether
      the frontend happened to show that field.
    - 503/502 if Duffel itself can't be reached right now."""
    try:
        offer = await get_offer(req.offer_id, with_services=bool(req.selected_baggage))
    except DuffelNotConfigured as e:
        raise HTTPException(status_code=503, detail=str(e))
    except (httpx.HTTPStatusError, httpx.RequestError):
        logger.exception("offer revalidation failed for offer_id=%s", req.offer_id)
        raise HTTPException(status_code=502, detail="Could not confirm this flight's current price — please try again.")
    if offer is None:
        raise HTTPException(status_code=410, detail="This flight is no longer available — please search again.")

    quoted = _amount_float(req.total_amount)
    actual = _amount_float(offer["price"])
    price_moved = quoted > 0 and abs(actual - quoted) / quoted * 10_000 > settings.booking_price_tolerance_bps
    if offer["currency"] != req.currency.upper() or price_moved:
        agency = await _priced_agency(ctx)
        new_quote = await quote_for_agency(agency, product="flight", provider_base=actual, currency=offer["currency"], supplier_tax=_opt_float(offer.get("tax_price")))
        raise HTTPException(status_code=409, detail={
            "message": "This flight's price has changed — please confirm the new price to continue.",
            "new_total_amount": offer["price"], "new_currency": offer["currency"],
            "new_customer_amount": f"{new_quote.customer_facing:.2f}", "new_customer_currency": new_quote.currency,
        })

    if offer["passport_required"]:
        for i, p in enumerate(req.passengers, start=1):
            if not (p.passport_number and p.passport_expiry and p.passport_country):
                raise HTTPException(status_code=422, detail=f"Passenger {i}: this route requires passport details.")

    return offer


def _resolve_selected_baggage(req: FlightBookingRequest, offer: dict) -> tuple[list[dict], float]:
    """Matches each selected_baggage entry against THIS SAME freshly-
    revalidated offer's own available_services — a client supplies only
    an id + quantity, never a price (see flights.get_offer's
    baggage_services). Returns (Duffel's own `services` payload shape,
    the total extra cost in the offer's currency) to fold into the
    provider base before quoting the agency markup — baggage is part of
    what's actually owed to the airline, not a separate line Duffel would
    accept outside the order's own `services` field."""
    if not req.selected_baggage:
        return [], 0.0
    by_id = {s["id"]: s for s in offer.get("baggage_services") or [] if s.get("id")}
    services: list[dict] = []
    extras_total = 0.0
    for item in req.selected_baggage:
        service = by_id.get(item.service_id)
        if service is None:
            raise HTTPException(status_code=422, detail="One of the selected baggage options is no longer available — please reselect.")
        max_qty = service.get("maximum_quantity") or 1
        if item.quantity > max_qty:
            raise HTTPException(status_code=422, detail=f"At most {max_qty} of that baggage option can be added.")
        try:
            unit_price = float(service["price"])
        except (TypeError, ValueError, KeyError):
            raise HTTPException(status_code=502, detail="Could not price the selected baggage — please try again.")
        extras_total += unit_price * item.quantity
        services.append({"id": item.service_id, "quantity": item.quantity})
    return services, round(extras_total, 2)


async def _hold_flight_offer(req: FlightBookingRequest, offer: dict, ctx: WidgetContext) -> dict:
    """Creates a real Duffel hold order right now — unlike the pay-now
    path, nothing is charged yet, so there's no payment gateway/checkout
    step at all here; the traveler (or agency, on their behalf) pays it
    off later via /flights/holds/{id}/pay, before hold_expires_at. Only
    reachable when the freshly-revalidated offer says Duffel actually
    supports this for it."""
    if offer.get("requires_instant_payment", True):
        raise HTTPException(status_code=422, detail="Holding isn't available for this fare — please pay now instead.")
    if ctx.agency_id is None:
        raise HTTPException(status_code=400, detail="Booking isn't available outside an agency's planner.")
    agency = await _priced_agency(ctx)
    if agency is None:
        raise HTTPException(status_code=404, detail="Agency not found.")

    services, extras_total = _resolve_selected_baggage(req, offer)

    # Shown to the traveler as what they'll owe when they pay off the
    # hold — includes this agency's markup, same as the pay-now path
    # (see book_flight). The Duffel hold order itself and its eventual
    # payment still only ever reference offer["price"] + extras_total
    # (the provider's own price), never this marked-up figure.
    quote = await quote_for_agency(
        agency, product="flight", provider_base=float(offer["price"]) + extras_total, currency=offer["currency"], supplier_tax=_opt_float(offer.get("tax_price")),
    )

    trip = f"{req.origin.strip().upper()} → {req.destination.strip().upper()}"
    note = (
        f"Held flight (pay later): {trip}, departing {req.departure_date}"
        + (f", returning {req.return_date}" if req.return_date else "")
        + f", {req.adults} adult(s) — {quote.currency} {quote.customer_facing:,.2f}"
    )
    lead = await repository.upsert_lead(
        req.name.strip(), req.email, req.phone.strip(), agency_id=ctx.agency_id, source="flight_booking_hold", note=note,
    )
    await repo.bill_new_lead(ctx.agency_id, lead)
    if lead["is_new"]:
        try:
            await notifications.notify_new_lead(lead, agency)
        except Exception:  # noqa: BLE001 — the lead is already saved; a notification failure must not block the hold
            logger.exception("new lead email notification failed for lead_id=%s", lead["id"])

    try:
        order = await create_order(
            req.offer_id, req.passenger_ids, [p.model_dump() for p in req.passengers],
            f"{quote.provider_base:.2f}", quote.currency, order_type="hold", services=services or None,
        )
    except (httpx.HTTPStatusError, httpx.RequestError) as e:
        error = e.response.text[:500] if isinstance(e, httpx.HTTPStatusError) else str(e)
        logger.error("Duffel hold order creation failed for offer_id=%s: %s", req.offer_id, error)
        raise HTTPException(status_code=502, detail="Could not hold this flight right now — please try again.")

    hold_expires_raw = (order.get("payment_requirements") or {}).get("payment_required_by") or offer.get("payment_required_by")
    order_request = await repo.create_flight_order_request(
        ctx.agency_id, lead["id"], req.offer_id, req.passenger_ids, f"{quote.provider_base:.2f}", quote.currency,
        [p.model_dump() for p in req.passengers], order_type="hold",
        revalidated_amount=offer["price"], revalidated_currency=offer["currency"],
        customer_facing_amount=f"{quote.customer_facing:.2f}", agency_markup_amount=f"{quote.agency_markup:.2f}",
        platform_fee_amount=f"{quote.platform_fee:.2f}", markup_bps=quote.markup_bps, platform_fee_bps=quote.platform_fee_bps,
        tax_amount=f"{quote.tax:.2f}", payment_fee_amount=f"{quote.payment_fee:.2f}",
        selected_services=services or None,
    )
    await repo.mark_flight_order_on_hold(
        order_request["id"], order.get("id", ""), order.get("booking_reference"), _parse_duffel_datetime(hold_expires_raw),
    )
    await repo.record_event(
        "flight_booking_hold", agency_id=ctx.agency_id, visitor_id=ctx.visitor_id,
        metadata={"lead_id": lead["id"], "amount": quote.customer_facing, "currency": quote.currency},
    )
    return {
        "held": True, "order_request_id": order_request["id"], "booking_reference": order.get("booking_reference"),
        "hold_expires_at": hold_expires_raw, "total_amount": f"{quote.customer_facing:.2f}", "currency": quote.currency,
    }


async def _start_offer_checkout(
    *, request: Request, ctx: WidgetContext, name: str, email: str, phone: str, source: str, note: str,
    description: str, total_amount: str, currency: str, success_path: str, cancel_path: str,
    on_session_created=None, booking_meta: dict | None = None,
) -> dict:
    """Shared by flight/hotel booking below: upsert the lead, start a
    checkout with the configured travel payment provider (see
    platform/travel_payments; never Paddle), return what the frontend
    needs to complete it: `redirect_url` is where the browser goes next. Requires an agency
    context — direct platform/marketplace traffic (no X-Agency-Key) has
    no agency to collect payment on behalf of, so can't book directly
    here.

    `on_session_created`, if given, is awaited with (lead, gateway,
    gateway_reference) right after the checkout exists — flights.book
    uses this to write the flight_order_requests row the webhook needs to
    actually create the Duffel order once payment clears; hotels has
    nothing equivalent yet (see hotels/book) so it just omits the hook."""
    if ctx.agency_id is None:
        raise HTTPException(status_code=400, detail="Booking isn't available outside an agency's planner.")
    booking_attempts.check(client_ip(request), email)
    if travel_payments.provider_name() is None:
        raise HTTPException(status_code=409, detail="Online booking isn't set up for this agency yet.")

    agency = await _priced_agency(ctx)
    if agency is None:
        raise HTTPException(status_code=404, detail="Agency not found.")

    lead = await repository.upsert_lead(name.strip(), email, phone.strip(), agency_id=ctx.agency_id, source=source, note=note)
    await repo.bill_new_lead(ctx.agency_id, lead)
    if lead["is_new"]:
        try:
            await notifications.notify_new_lead(lead, agency)
        except Exception:  # noqa: BLE001 — the lead is already saved; a notification failure must not block checkout
            logger.exception("new lead email notification failed for lead_id=%s", lead["id"])
    amount_cents, currency = validated_amount_cents(total_amount, currency)

    base = settings.frontend_base_url.rstrip("/")
    # The main site has no agency parameter anywhere in its URLs; an independent agency's links carry its key.
    carry = "" if agency.get("is_platform_owned") else f"agency={agency['public_key']}"
    success_url = f"{base}{success_path}&session_id={{CHECKOUT_SESSION_ID}}" + (f"&{carry}" if carry else "")
    cancel_url = f"{base}{cancel_path}" + (f"?{carry}" if carry else "")

    try:
        gateway, session = await tp_service.start_checkout(
            lead, agency, amount_minor=amount_cents, currency=currency, description=description, success_url=success_url, cancel_url=cancel_url,
        )
    except TravelPaymentsUnavailable as e:
        raise HTTPException(status_code=502, detail=str(e))
    gateway_reference = session.reference

    if on_session_created is not None:
        await on_session_created(lead, gateway, gateway_reference)
    # The unified booking record, with the exact price breakdown the customer was just quoted (see booking_records).
    meta = booking_meta or {}
    await booking_records.record_checkout(
        lead=lead, agency=agency, transaction_id=gateway_reference, product=meta.get("product"), quote=meta.get("quote"),
        details=meta.get("details"), total_cents=amount_cents, currency=currency, provider=gateway, snapshot_extra=meta.get("snapshot"),
    )
    # One secure, expiring link per payment: the browser always lands on /pay, which asks the server whether the payment can
    # be made and then goes to the provider's hosted page (or, in the sandbox, shows the test payment).
    token = await payment_links.create_link(
        agency=agency, lead=lead, transaction_id=gateway_reference, amount_cents=amount_cents, currency=currency, provider=gateway,
        checkout_url=session.checkout_url, success_url=success_url, cancel_url=cancel_url,
    )
    pay_url = f"{base}/pay?t={token}" + (f"&agy={agency['slug']}" if agency.get("slug") else "")

    await repo.record_event(
        source, agency_id=ctx.agency_id, visitor_id=ctx.visitor_id,
        metadata={"lead_id": lead["id"], "amount_cents": amount_cents, "currency": currency},
    )
    return {
        "provider": gateway,
        "gateway": gateway,
        "reference": gateway_reference,
        "transaction_id": gateway_reference,
        "checkout_url": session.checkout_url,
        "pay_url": pay_url,
        "redirect_url": session.checkout_url or pay_url,
    }


@router.get("/flights/fare-options", dependencies=[Depends(require_service("booking"))])
async def flight_fare_options(
    # Not just a 3-letter IATA code — the search form stores whatever the
    # traveler typed (e.g. "Dubai (DXB)"), and get_fare_options/resolve_iata_code
    # does the city-name-to-IATA resolution itself (see flights.py:301-302).
    # 80 matches the frontend's own cap (FlightsView.tsx's slice(0, 80)).
    origin: str = Query(min_length=2, max_length=80),
    destination: str = Query(min_length=2, max_length=80),
    departure_date: str = Query(pattern=_ISO_DATE),
    return_date: str | None = Query(default=None, pattern=_ISO_DATE),
    adults: int = Query(default=1, ge=1, le=9),
    children: int = Query(default=0, ge=0, le=8),
    infants: int = Query(default=0, ge=0, le=8),
    itinerary_key: str = Query(min_length=1, max_length=500),
    ctx: WidgetContext = Depends(get_widget_context),
):
    """Every fare brand/cabin for one specific physical flight (picked from
    a prior /flights/search result) — the step between the results list
    and checkout, matching Duffel's own "Fare options" page (Basic/
    Comfort/Premium for the same flight)."""
    _validate_passenger_mix(adults, children, infants)
    try:
        fares = await get_fare_options(origin, destination, departure_date, return_date, adults, itinerary_key, children=children, infants=infants)
    except Exception:  # noqa: BLE001
        logger.exception("fare options lookup failed")
        raise HTTPException(status_code=502, detail="Could not load fare options. Please try again.")

    # `price`/`currency` on each fare stay the raw PROVIDER price — every
    # other part of this flow (book_flight's revalidation, the offer_id/
    # total_amount it submits) depends on that being the figure actually
    # checked against Duffel, unaffected by any agency's markup. The
    # customer-facing price (what a traveler will actually be charged,
    # once this agency's own markup is added — see booking_pricing.py) is
    # surfaced separately so the UI never shows one number here and
    # charges a different one at checkout.
    if ctx.agency_id is not None:
        agency = await _priced_agency(ctx)
        for fare in fares:
            try:
                quote = await quote_for_agency(agency, product="flight", provider_base=float(fare["price"]), currency=fare["currency"], supplier_tax=_opt_float(fare.get("tax_price")))
            except (TypeError, ValueError):
                continue
            fare["customer_price"] = f"{quote.customer_facing:.2f}"
            fare["customer_currency"] = quote.currency
    return {"fares": fares}


@router.get("/flights/offers/{offer_id}/extras", dependencies=[Depends(require_service("booking"))])
async def flight_offer_extras(offer_id: str):
    """Extra baggage this specific offer actually supports (Duffel's
    `return_available_services`) — fetched on demand for the checkout
    page's "Add extras" step, not bundled into search/fare-options (an
    extra Duffel round-trip only worth paying for an offer someone is
    actually about to book). Returns an empty list (not an error) for an
    offer that's expired/gone by the time this is called — book_flight's
    own revalidation is what actually catches that as a hard failure."""
    try:
        offer = await get_offer(offer_id, with_services=True)
    except DuffelNotConfigured as e:
        raise HTTPException(status_code=503, detail=str(e))
    except (httpx.HTTPStatusError, httpx.RequestError):
        logger.exception("extras lookup failed for offer_id=%s", offer_id)
        raise HTTPException(status_code=502, detail="Could not load extras right now.")
    return {"baggage_services": offer["baggage_services"] if offer else []}


@router.post("/flights/book", status_code=201, dependencies=[Depends(require_service("booking"))])
async def book_flight(req: FlightBookingRequest, request: Request, ctx: WidgetContext = Depends(get_widget_context)):
    booking_attempts.check(client_ip(request), req.email)
    offer = await _revalidate_flight_offer(req, ctx)

    if req.hold:
        return await _hold_flight_offer(req, offer, ctx)

    if ctx.agency_id is None:
        raise HTTPException(status_code=400, detail="Booking isn't available outside an agency's planner.")
    agency = await _priced_agency(ctx)
    if agency is None:
        raise HTTPException(status_code=404, detail="Agency not found.")

    services, extras_total = _resolve_selected_baggage(req, offer)

    # The provider's own revalidated price (flight + any selected extra
    # baggage — both genuinely owed to the airline) plus this agency's
    # markup — see booking_pricing.py. The traveler is actually charged
    # quote.customer_facing; Duffel is only ever paid quote.provider_base
    # (create_order's own `payments`/pay_for_held_order reference the
    # provider price exactly, never the marked-up figure).
    quote = await quote_for_agency(
        agency, product="flight", provider_base=float(offer["price"]) + extras_total, currency=offer["currency"], supplier_tax=_opt_float(offer.get("tax_price")),
    )

    trip = f"{req.origin.strip().upper()} → {req.destination.strip().upper()}"
    note = (
        f"Direct flight booking: {trip}, departing {req.departure_date}"
        + (f", returning {req.return_date}" if req.return_date else "")
        + f", {quote.currency} {quote.customer_facing:,.2f}"
    )

    async def _store_order_request(lead: dict, gateway: str, gateway_reference: str) -> None:
        await repo.create_flight_order_request(
            ctx.agency_id, lead["id"], req.offer_id, req.passenger_ids,
            f"{quote.provider_base:.2f}", quote.currency,
            [p.model_dump() for p in req.passengers],
            payment_gateway=gateway,
            payment_reference=gateway_reference,
            revalidated_amount=offer["price"], revalidated_currency=offer["currency"],
            customer_facing_amount=f"{quote.customer_facing:.2f}", agency_markup_amount=f"{quote.agency_markup:.2f}",
            platform_fee_amount=f"{quote.platform_fee:.2f}", markup_bps=quote.markup_bps, platform_fee_bps=quote.platform_fee_bps,
            tax_amount=f"{quote.tax:.2f}", payment_fee_amount=f"{quote.payment_fee:.2f}",
            selected_services=services or None,
        )

    return await _start_offer_checkout(
        request=request, ctx=ctx, name=req.name, email=req.email, phone=req.phone,
        source="flight_booking", note=note,
        description=f"Flight {trip} — {req.departure_date}",
        # What the traveler is actually charged (provider price + this
        # agency's markup) — never the raw provider price alone.
        total_amount=f"{quote.customer_facing:.2f}", currency=quote.currency,
        success_path="/flights/booking-confirmation?", cancel_path="/flights",
        on_session_created=_store_order_request,
        booking_meta={"product": "flight", "quote": quote, "snapshot": {"offer_reference": req.offer_id, "validation": "revalidated"}, "details": {
            "description": f"Flight {trip}", "origin": req.origin.strip().upper(), "destination": req.destination.strip().upper(),
            "departure_date": req.departure_date, "return_date": req.return_date, "passengers": len(req.passengers)}},
    )


@router.post("/flights/holds/{order_request_id}/pay", status_code=201)
async def pay_flight_hold(order_request_id: int, request: Request, ctx: WidgetContext = Depends(get_widget_context)):
    """Starts a real checkout to pay off a previously-held flight order
    (see book_flight's hold=true path) — charges the SAME customer-facing
    amount (provider price + this agency's markup, extras included)
    quoted at hold time and stored on the row, never recomputed, so a
    later pricing-settings change can't silently change what a traveler
    already agreed to pay. The Duffel order itself already exists (created
    at hold time) — once payment clears, the webhook calls
    pay_for_held_order, not create_order again (see
    booking_payments.pay_held_order_if_pending)."""
    if ctx.agency_id is None:
        raise HTTPException(status_code=400, detail="Booking isn't available outside an agency's planner.")
    order_request = await repo.get_flight_order_request_for_agency(ctx.agency_id, order_request_id)
    if order_request is None:
        raise HTTPException(status_code=404, detail="Hold not found.")
    if order_request["status"] != "on_hold":
        raise HTTPException(status_code=409, detail="This hold has already been paid, failed, or is no longer available.")
    expires_at = order_request.get("hold_expires_at")
    if expires_at is not None:
        expires_dt = expires_at if expires_at.tzinfo else expires_at.replace(tzinfo=timezone.utc)
        if expires_dt < datetime.now(timezone.utc):
            raise HTTPException(status_code=410, detail="This hold has expired — please search again.")
    if not order_request.get("customer_facing_amount"):
        raise HTTPException(status_code=409, detail="This hold predates online payment support and can't be paid here.")

    lead = await repo.get_agency_lead(ctx.agency_id, order_request["lead_id"])
    if lead is None:
        raise HTTPException(status_code=404, detail="Lead not found.")

    async def _attach_payment_reference(_lead: dict, gateway: str, gateway_reference: str) -> None:
        await repo.set_flight_order_request_payment_reference(
            order_request_id, payment_gateway=gateway,
            payment_reference=gateway_reference,
        )

    return await _start_offer_checkout(
        request=request, ctx=ctx, name=lead["name"], email=lead.get("email") or "", phone=lead.get("phone") or "",
        source="flight_booking_hold_payment",
        note=f"Paying off held flight {order_request.get('booking_reference') or order_request_id}",
        description=f"Flight booking {order_request.get('booking_reference') or ''}".strip(),
        total_amount=order_request["customer_facing_amount"], currency=order_request["currency"],
        success_path="/flights/booking-confirmation?", cancel_path="/flights",
        on_session_created=_attach_payment_reference,
    )


async def _priced_agency(ctx: WidgetContext) -> dict | None:
    """The agency record to price and record a booking with: a fresh row, plus the request's staff marker when the server recognised the
    caller as this agency's own signed-in staff (see deps.get_widget_context). Re-reading the agency without the marker would quietly charge
    staff the agency markup and never record the booking as made by staff, so every step of the flow goes through here."""
    agency = await repo.get_agency(ctx.agency_id) if ctx.agency_id is not None else None
    staff = (ctx.agency or {}).get(STAFF_BOOKING_KEY)
    if agency is not None and staff:
        agency = {**agency, STAFF_BOOKING_KEY: staff}
    return agency


async def _attach_flight_customer_prices(options: list[dict], ctx: WidgetContext) -> None:
    """Adds `customer_price`/`customer_currency` to each flight in the results list, priced the same way as the fare options and checkout
    steps that follow (markup for a traveller on an agency site, none for that agency's own staff, platform fee always). Without this the list
    showed the airline's raw price and the next step a higher one."""
    agency = await _priced_agency(ctx)
    if agency is None:
        return
    for option in options:
        try:
            q = await quote_for_agency(agency, product="flight", provider_base=float(option["price"]), currency=option["currency"], supplier_tax=_opt_float(option.get("tax_price")))
        except (TypeError, ValueError, KeyError):
            continue
        option["customer_price"], option["customer_currency"] = f"{q.customer_facing:.2f}", q.currency


async def _attach_customer_prices(options: list[dict], ctx: WidgetContext) -> None:
    """Adds `customer_price`/`customer_currency` (supplier price + this agency's commissions, tax and fee) to each option; the
    raw `price` stays the supplier figure the booking endpoint re-checks. Mirrors the flight fare options."""
    agency = await _priced_agency(ctx)
    if agency is None:
        return
    for option in options:
        try:
            q = await quote_for_agency(agency, product="hotel", provider_base=float(option["price"]), currency=option["currency"])
        except (TypeError, ValueError, KeyError):
            continue
        option["customer_price"], option["customer_currency"] = f"{q.customer_facing:.2f}", q.currency


async def _revalidate_hotel_offer(req: HotelBookingRequest, agency: dict) -> tuple[float, str]:
    """The supplier price the server will charge for, taken from the provider, never from the request. The offer is looked up
    in the (cached) search for the same stay; a live Duffel result is re-priced through `revalidate_hotel`. Raises 410 if the
    offer is gone, 503 if it cannot be confirmed, and 409 with the current price if it moved beyond the tolerance."""
    try:
        result = await search_hotels(req.city.strip(), req.check_in, req.check_out, req.adults, max_results=10)
    except Exception:  # noqa: BLE001
        logger.exception("hotel revalidation search failed")
        raise HTTPException(status_code=503, detail="Could not confirm this hotel's current price — please try again.")
    wanted = (req.hotel_id or "").upper()
    offer = next((h for h in hotel_offers_from_result(result)
                  if (wanted and str(h.get("hotel_id") or "").upper() == wanted) or (not wanted and h.get("name") == req.hotel_name)), None)
    if offer is None:
        raise HTTPException(status_code=410, detail="This hotel is no longer available for those dates — please search again.")
    currency = str(offer.get("currency") or "").upper()
    live = _amount_float(offer.get("price"))
    if str(offer.get("hotel_id") or "").upper().startswith("MOCK") or "mock" in result:
        status = "unverified"
    else:
        status, live_price = await revalidate_hotel(offer)
        if live_price is not None:
            live = live_price
    if status == "expired":
        raise HTTPException(status_code=410, detail="This hotel rate has expired — please search again.")
    if status == "unavailable":
        raise HTTPException(status_code=503, detail="Could not confirm this hotel's current price — please try again.")
    if live <= 0 or not currency:
        raise HTTPException(status_code=410, detail="This hotel is no longer available for those dates — please search again.")
    quoted = _amount_float(req.total_amount)
    if currency != req.currency.upper() or (quoted > 0 and abs(live - quoted) / quoted * 10_000 > settings.booking_price_tolerance_bps):
        new_quote = await quote_for_agency(agency, product="hotel", provider_base=live, currency=currency)
        raise HTTPException(status_code=409, detail={
            "message": "This hotel's price has changed — please review the new price to continue.", "new_total_amount": f"{live:.2f}", "new_currency": currency,
            "new_customer_amount": f"{new_quote.customer_facing:.2f}", "new_customer_currency": new_quote.currency,
        })
    return live, currency


@router.post("/hotels/book", status_code=201, dependencies=[Depends(require_service("booking"))])
async def book_hotel(req: HotelBookingRequest, request: Request, ctx: WidgetContext = Depends(get_widget_context)):
    if ctx.agency_id is None:
        raise HTTPException(status_code=400, detail="Booking isn't available outside an agency's planner.")
    agency = await _priced_agency(ctx)
    if agency is None:
        raise HTTPException(status_code=404, detail="Agency not found.")
    supplier_price, currency = await _revalidate_hotel_offer(req, agency)
    quote = await quote_for_agency(agency, product="hotel", provider_base=supplier_price, currency=currency)
    note = (
        f"Direct hotel booking: {req.hotel_name}, {req.city}, {req.check_in} → {req.check_out}, "
        f"{req.adults} adult(s) — {quote.currency} {quote.customer_facing:.2f}"
    )
    return await _start_offer_checkout(
        request=request, ctx=ctx, name=req.name, email=req.email, phone=req.phone,
        source="hotel_booking", note=note,
        description=f"{req.hotel_name} — {req.check_in} to {req.check_out}",
        total_amount=f"{quote.customer_facing:.2f}", currency=quote.currency,
        success_path="/hotels/booking-confirmation?", cancel_path="/hotels",
        booking_meta={"product": "hotel", "quote": quote, "snapshot": {"offer_reference": req.hotel_id or req.hotel_name, "validation": "revalidated"}, "details": {
            "description": req.hotel_name, "hotel_name": req.hotel_name, "city": req.city, "check_in": req.check_in, "check_out": req.check_out, "adults": req.adults}},
    )


@router.post("/bookings/sync-payment")
async def sync_payment_booking(reference: str = Query(min_length=1, max_length=200)):
    """A best-effort proactive check that the provider has collected this payment, applied through the same idempotent path the
    provider's webhook uses (see travel_payments.service.sync_payment). It never depends on a webhook being configured or the
    server being publicly reachable. Always returns 200 regardless of outcome; the confirmation page's own /bookings/status
    poll is the real source of truth."""
    try:
        await tp_service.sync_payment(reference)
    except Exception:  # noqa: BLE001 — best-effort; the webhook (if configured) or the status poll remain authoritative
        logger.exception("payment sync failed for reference %s", reference)
    return {"ok": True}


_payment_status_checked: dict[str, float] = {}


@router.get("/bookings/status")
async def booking_status(session_id: str = Query(min_length=8, max_length=200)):
    """Polled by the booking confirmation page after the payment: the provider's webhook usually beats the traveler back to
    this page, but this also covers it arriving late by reporting "pending" until it does. `session_id` is the payment
    provider's reference for the payment."""
    booking = await repo.get_public_booking_status(session_id)
    if booking is None:
        raise HTTPException(status_code=404, detail="Booking not found.")
    if booking["status"] != "booked":
        # Self-healing: a payment that cleared but whose webhook / first check has not landed yet is applied by asking the
        # provider directly, at most every few seconds per reference, so the page never waits on a webhook.
        now = time.monotonic()
        if now - _payment_status_checked.get(session_id, -1e9) > 6:
            _payment_status_checked[session_id] = now
            if len(_payment_status_checked) > 2000:
                _payment_status_checked.clear()
            try:
                await tp_service.sync_payment(session_id)
                booking = await repo.get_public_booking_status(session_id) or booking
            except Exception:  # noqa: BLE001 — the poll must never fail because the sync did
                logger.exception("payment status self-heal failed for %s", session_id)
    # A flight whose Duffel order creation failed after payment cleared is
    # reported distinctly ("failed", with a reason) — not lumped in with
    # "pending", which would have the confirmation page poll forever for a
    # booking that's never coming. Hotels (no flight_order_requests row)
    # and a flight still awaiting the webhook both read as the lead's own
    # payment status, unaffected by the LEFT JOIN finding nothing/pending.
    flight_status = booking.get("flight_order_status")
    if flight_status == "failed":
        status = "failed"
    elif booking["status"] == "booked" and flight_status in (None, "booked"):
        status = "booked"
    else:
        status = "pending"
    return {
        "status": status,
        # What was bought: a flight is ticketed automatically; a hotel is confirmed by an agent after payment.
        "kind": "hotel" if booking.get("source") == "hotel_booking" else "flight",
        "name": booking["name"],
        "amount_cents": booking["booking_value_cents"],
        "currency": booking["booking_currency"],
        "booking_reference": booking.get("booking_reference"),
        "error_message": booking.get("error_message") if status == "failed" else None,
    }


# Same representative dates the Popular Searches page always previewed
# with client-side (today+14 / today+21 for flights, a 4-night stay from
# today+14 for hotels) — kept here now that the preview fetch happens
# server-side instead, so a cache hit on the ordinary /flights/search or
# /hotels/search endpoint (same route/city, same dates, same party size)
# is reused rather than quietly diverging into its own cache key.
_PREVIEW_DEPARTURE_OFFSET_DAYS = 14
_PREVIEW_RETURN_OFFSET_DAYS = 21
_PREVIEW_HOTEL_STAY_NIGHTS = 4
_PREVIEW_MAX_RESULTS = 10
# A slow/unreachable upstream must never hang the whole bundle (and
# therefore every visitor waiting on it) — past this, that one route/city
# just previews with no price, same as the frontend's own former
# per-card timeout. A route/city given as a free-text name rather than an
# IATA code (e.g. "London" instead of "LHR") costs 1-2 extra sequential
# Duffel Places lookups before the actual search even starts (see
# resolve_iata_code/resolve_place, now cached — see _PLACE_CACHE_TTL_SECONDS
# — but still a real cost on the first bundle build after a deploy, or for
# a brand-new city) — each of those plus the search itself can be slow
# under the concurrency this bundle generates (a dozen+ routes/cities
# fetched at once), so this needs real headroom rather than matching a
# single plain search's typical latency. With popular_previews_warm_loop
# proactively refreshing every active agency's bundle ahead of its TTL
# expiry, a visitor's own REQUEST rarely hits this cold path at all
# anymore — this timeout mostly bounds the *background* warm/cold-sweep
# passes, not a page load, so it's set generously (was dropped to 8s
# briefly, which measurably cost real hotel previews under the full
# bundle's concurrency — see Popular Searches investigation) rather than
# optimizing for a wait no visitor actually experiences.
_PREVIEW_FETCH_TIMEOUT_SECONDS = 12.0
# How long the fully-assembled preview bundle (routes/cities + their live
# cheapest fare/rate) is shared by every visitor before the next page
# load pays to rebuild it — see _build_popular_previews. These are
# representative preview prices, not a live quote a traveler is about to
# book (the real search/checkout flow always re-searches fresh), so several
# hours of staleness is a fine tradeoff for a further cut in live fan-out.
# Deliberately longer than the hot warm-loop's own interval (45 min) —
# this is the FLOOR for an agency the hot loop isn't actively refreshing
# (quiet longer than its lookback window, or brand new with no search
# history yet): matched to popular_previews_cold_sweep_loop's own interval
# so that loop's floor refresh always lands comfortably before this would
# otherwise go empty, rather than racing it.
_POPULAR_PREVIEW_TTL_SECONDS = 6 * 60 * 60
# If a build comes back with EVERY preview unresolved (e.g. Duffel was
# rate-limited or briefly down for the whole fetch), caching that for the
# full hour above would mean every card on the page shows "—" for an
# hour even once the upstream problem has cleared. A bundle like that
# gets a much shorter TTL instead, so the next request retries soon
# rather than being stuck serving an all-blank page.
_POPULAR_PREVIEW_RETRY_TTL_SECONDS = 2 * 60


async def _preview_flight(origin: str, destination: str) -> dict | None:
    """One representative cheapest-fare offer for a route, in the same
    shape /flights/search already returns (so the frontend's existing
    FlightOfferOption rendering needs no special-casing) — or None if the
    search failed, timed out, or turned up nothing."""
    today = date.today()
    departure = (today + timedelta(days=_PREVIEW_DEPARTURE_OFFSET_DAYS)).isoformat()
    return_date = (today + timedelta(days=_PREVIEW_RETURN_OFFSET_DAYS)).isoformat()
    try:
        result = await asyncio.wait_for(
            search_flights(origin, destination, departure, return_date, 1, max_results=_PREVIEW_MAX_RESULTS),
            timeout=_PREVIEW_FETCH_TIMEOUT_SECONDS,
        )
    except Exception:  # noqa: BLE001 — one bad preview must never break the whole bundle
        return None
    options = sorted(label_all_flight_options(flight_offers_from_result(result)), key=_price_key)
    return options[0] if options else None


async def _preview_hotel(city: str) -> dict | None:
    """Same idea as _preview_flight, for a hotel city."""
    today = date.today()
    check_in = (today + timedelta(days=_PREVIEW_DEPARTURE_OFFSET_DAYS)).isoformat()
    check_out = (today + timedelta(days=_PREVIEW_DEPARTURE_OFFSET_DAYS + _PREVIEW_HOTEL_STAY_NIGHTS)).isoformat()
    try:
        result = await asyncio.wait_for(
            search_hotels(city, check_in, check_out, 2, max_results=_PREVIEW_MAX_RESULTS),
            timeout=_PREVIEW_FETCH_TIMEOUT_SECONDS,
        )
    except Exception:  # noqa: BLE001
        return None
    options = sorted(label_all_hotel_options(hotel_offers_from_result(result)), key=_price_key)
    return options[0] if options else None


async def _gather_dict(keys, fetch) -> dict:
    keys = list(keys)
    results = await asyncio.gather(*(fetch(k) for k in keys))
    return dict(zip(keys, results))


def _trip_combo(flight: dict | None, hotel: dict | None) -> dict | None:
    if not flight or not hotel:
        return None
    total = _price_key(flight) + _price_key(hotel)
    if total == float("inf"):
        return None
    return {
        "flight": flight, "hotel": hotel,
        "total_price": round(total, 2),
        "currency": flight.get("currency") or hotel.get("currency") or "USD",
    }


async def _popular_rollups(agency_id: int | None) -> tuple[list[dict], list[dict], list[dict]]:
    """The cheap half of the bundle: popular routes/cities/trips (Redis-
    cached rollups over activity_events) plus each one's price trend — no
    live Duffel/Stays calls at all."""
    flights, hotels, trips = await asyncio.gather(
        repo.get_popular_flight_routes(agency_id),
        repo.get_popular_hotel_cities(agency_id),
        repo.get_popular_trip_destinations(agency_id),
    )

    async def _with_trend(rows: list[dict], kind: str, key_fn) -> list[dict]:
        trends = await asyncio.gather(*(repo.get_price_trend(kind, key_fn(r)) for r in rows))
        return [{**r, "price_change_pct": t} for r, t in zip(rows, trends)]

    return tuple(await asyncio.gather(  # type: ignore[return-value]
        _with_trend(flights, "flight", lambda r: f"{r['origin']}:{r['destination']}"),
        _with_trend(hotels, "hotel", lambda r: r["city"]),
        _with_trend(trips, "flight", lambda r: f"{r['origin']}:{r['destination']}"),
    ))


async def _build_popular_rollups_only(agency_id: int | None) -> dict:
    """What a visitor gets when NOTHING has ever been built yet for this
    agency (first deploy, brand-new agency, flushed Redis): the cards
    themselves, instantly, with prices still pending — never the 10-20s
    live fan-out below. `pending` tells the page to re-check shortly."""
    flights, hotels, trips = await _popular_rollups(agency_id)
    return {
        "flights": [{**r, "cheapest": None} for r in flights],
        "hotels": [{**h, "cheapest": None} for h in hotels],
        "trips": [{**r, "combo": None} for r in trips],
        "pending": True,
    }


async def _build_popular_previews(agency_id: int | None) -> dict:
    """The full "Top searches" payload: popular flight routes, hotel
    cities and trips (repo.py's Redis-backed rollups over activity_events,
    unchanged) each paired with ONE live representative offer — what used
    to be a separate live Duffel/Stays search fired by every visitor's own
    browser for every single card (up to ~30 live searches per page load,
    the Popular Searches page's actual cost driver). That fan-out now
    happens here instead, server-side, and the fully-assembled result is
    cached as one bundle (see the /popular-searches handler below) — so
    the live cost is paid once per TTL window for ALL visitors combined,
    not once per visitor. A route/city appearing in more than one list
    (common — "popular trips" is sourced from real flight+hotel combos,
    so it overlaps with "popular flights"/"popular hotels" more often
    than not) is only ever searched once, here, via the dict keyed by
    route/city rather than one lookup per list."""
    flights, hotels, trips = await _popular_rollups(agency_id)

    flight_keys = {(r["origin"], r["destination"]) for r in flights} | {(r["origin"], r["destination"]) for r in trips}
    hotel_keys = {h["city"] for h in hotels} | {r["destination"] for r in trips}

    flight_previews, hotel_previews = await asyncio.gather(
        _gather_dict(flight_keys, lambda k: _preview_flight(*k)),
        _gather_dict(hotel_keys, _preview_hotel),
    )

    return {
        "flights": [{**r, "cheapest": flight_previews.get((r["origin"], r["destination"]))} for r in flights],
        "hotels": [{**h, "cheapest": hotel_previews.get(h["city"])} for h in hotels],
        "trips": [
            {**r, "combo": _trip_combo(flight_previews.get((r["origin"], r["destination"])), hotel_previews.get(r["destination"]))}
            for r in trips
        ],
    }


def _popular_preview_ttl(bundle: dict) -> int:
    """Only trust the long TTL when at least one preview in the bundle
    actually resolved — see _POPULAR_PREVIEW_RETRY_TTL_SECONDS."""
    rows = bundle["flights"] + bundle["hotels"] + bundle["trips"]
    resolved = any(r.get("cheapest") or r.get("combo") for r in rows)
    return _POPULAR_PREVIEW_TTL_SECONDS if resolved else _POPULAR_PREVIEW_RETRY_TTL_SECONDS


# Deliberately much shorter than this endpoint's own Redis TTL (up to an
# hour) — this is what a CDN/reverse-proxy cache placed in front of the
# API would be told to trust (via the Cache-Control header below), and
# its only job is to absorb a BURST of identical requests (many visitors
# loading the Popular Searches page for the same agency within the same
# minute) before they ever reach this process or Redis at all, not to
# replace the backend's own longer-lived cache. Kept short and safely
# below even the shortest backend TTL (the 2-minute failure-retry case)
# so an edge cache can never serve a result the backend itself would
# already consider stale by the time it expires.
_EDGE_CACHE_MAX_AGE_SECONDS = 60


# How many agencies' bundles get rebuilt concurrently during a proactive
# warm pass — bounds how many simultaneous ≤24-call Duffel fan-outs are in
# flight at once across the whole warm cycle, independent of how many
# agencies actually need warming that cycle (could be hundreds at scale).
_POPULAR_WARM_CONCURRENCY = 3
# Re-warm comfortably before the hour-long cache TTL actually expires, so
# in steady state a real visitor's request should never observe a cold
# cache at all for any agency with recent traffic — only a quiet-longer-
# than-this-window or brand-new agency falls through to the cold sweep
# below instead.
_POPULAR_WARM_INTERVAL_SECONDS = 45 * 60
# The floor pass's own cadence — matched to _POPULAR_PREVIEW_TTL_SECONDS
# so a quiet agency's bundle is refreshed again comfortably before that
# TTL would otherwise let it expire to nothing. Deliberately far less
# frequent than the hot loop: this pass covers EVERY active agency
# regardless of traffic, so its cost scales with agency count, not
# visitor count — keeping the interval long is what keeps that bounded.
_POPULAR_COLD_SWEEP_INTERVAL_SECONDS = 5 * 60 * 60
# A dedicated warm-cycle lock per cache key (distinct from
# search_cache.py's build lock) so that if more than one backend instance
# runs this loop, only one of them actually rebuilds a given agency's
# bundle per cycle — the others just skip it this pass rather than
# duplicating the Duffel fan-out, since whichever one wins will have
# refreshed the shared cache for everyone within a few seconds anyway.
_POPULAR_WARM_LOCK_TTL_SECONDS = 120


# --- stale-while-revalidate ------------------------------------------------------------
#
# A visitor's request must NEVER build the bundle: that is ~20 live Duffel/
# Stays searches (measured at 12-14s) plus the activity_events rollups, and
# it used to run inside whichever unlucky request found the cache empty —
# the 10-20 second Popular Searches load, with every section arriving at
# once. Instead the bundle is stored three ways — a fresh Redis copy (TTL as
# before), a long-lived "last known good" Redis copy, and a process-local
# copy — and the request path only ever reads those. A missing/expired fresh
# copy serves the last known good immediately and refreshes it in the
# background; with nothing at all it serves the cards (rollups only, ~0.2s)
# flagged `pending` while the real build runs in the background.
_POPULAR_STALE_TTL_SECONDS = 7 * 24 * 60 * 60
_popular_memory: dict[str, tuple[float, dict]] = {}
_popular_refreshing: set[str] = set()
_popular_refresh_tasks: set["asyncio.Task[None]"] = set()


def _popular_keys(agency_id: int | None) -> tuple[str, str]:
    key = f"popular_previews:{agency_id if agency_id is not None else 'all'}"
    return key, f"{key}:stale"


async def _store_popular_bundle(agency_id: int | None, bundle: dict) -> dict:
    key, stale_key = _popular_keys(agency_id)
    ttl = _popular_preview_ttl(bundle)
    stamped = {**bundle, "generated_at": datetime.now(timezone.utc).isoformat(), "pending": False}
    await cache.set_json(key, stamped, ttl_seconds=ttl)
    await cache.set_json(stale_key, stamped, ttl_seconds=_POPULAR_STALE_TTL_SECONDS)
    try:
        await repo.save_popular_snapshot(key, stamped)
    except Exception:  # noqa: BLE001 — the durable copy is a fallback; never fail a refresh over it
        logger.exception("could not persist popular snapshot %s", key)
    _popular_memory[key] = (time.monotonic() + ttl, stamped)
    return stamped


def _schedule_popular_refresh(agency_id: int | None) -> None:
    key, _ = _popular_keys(agency_id)
    if key in _popular_refreshing:
        return
    _popular_refreshing.add(key)

    async def _run() -> None:
        try:
            await _warm_popular_previews(agency_id)
        except Exception:  # noqa: BLE001 — a failed refresh just leaves the last good bundle in place
            logger.exception("popular-previews background refresh failed for agency_id=%s", agency_id)
        finally:
            _popular_refreshing.discard(key)

    task = asyncio.create_task(_run())
    _popular_refresh_tasks.add(task)
    task.add_done_callback(_popular_refresh_tasks.discard)


async def _popular_bundle_for_request(agency_id: int | None) -> tuple[dict, bool]:
    """(bundle, is_fresh). Bounded work only: a few cache reads, or — when
    nothing has ever been built — one cheap rollup read. Never a live fan-out."""
    key, stale_key = _popular_keys(agency_id)

    remembered = _popular_memory.get(key)
    if remembered and remembered[0] > time.monotonic():
        return remembered[1], True
    fresh = await cache.get_json(key)
    if fresh is not None:
        _popular_memory[key] = (time.monotonic() + 60, fresh)
        return fresh, True

    # Fresh copy expired or never built: refresh behind the scenes either way.
    _schedule_popular_refresh(agency_id)
    stale = (remembered[1] if remembered else None) or await cache.get_json(stale_key)
    if stale is None:
        try:
            stale = await repo.load_popular_snapshot(key)  # Redis was flushed/restarted: durable last-good
        except Exception:  # noqa: BLE001
            logger.exception("could not load popular snapshot %s", key)
    if stale is not None:
        return {**stale, "stale": True}, False
    return await _build_popular_rollups_only(agency_id), False


async def _warm_popular_previews(agency_id: int | None) -> None:
    """Unconditionally rebuilds and writes one agency's (or the platform-
    wide 'all' bundle's, for agency_id=None) popular-previews cache entry
    — unlike the request path's cached_search, this never checks "is it
    already cached" first; the whole point is to refresh it on a timer
    ahead of expiry (see popular_previews_warm_loop), not to serve a
    request. Guarded by its own short-lived lock so concurrent backend
    instances don't duplicate the same agency's Duffel fan-out in the same
    warm cycle."""
    cache_key, _ = _popular_keys(agency_id)
    lock_key = f"warm-lock:{cache_key}"
    if not await cache.acquire_lock(lock_key, _POPULAR_WARM_LOCK_TTL_SECONDS):
        return  # another instance is already warming this one this cycle
    try:
        bundle = await _build_popular_previews(agency_id)
        await _store_popular_bundle(agency_id, bundle)
    finally:
        await cache.release_lock(lock_key)


async def _warm_many(targets: list[int | None]) -> None:
    """Shared fan-out for both warm passes below — bounded concurrency
    (_POPULAR_WARM_CONCURRENCY) so a large batch of agencies doesn't all
    hit Duffel at the exact same moment, and one agency's failure never
    stops the rest of the pass."""
    semaphore = asyncio.Semaphore(_POPULAR_WARM_CONCURRENCY)

    async def _warm_one(aid: int | None) -> None:
        async with semaphore:
            try:
                await _warm_popular_previews(aid)
            except Exception:  # noqa: BLE001 — one agency's warm failing must never stop the rest of the pass
                logger.exception("popular-previews warm failed for agency_id=%s", aid)

    await asyncio.gather(*(_warm_one(aid) for aid in targets))


async def run_popular_previews_warm_pass() -> None:
    """The HOT pass, run frequently (popular_previews_warm_loop, every 45
    min): the platform-wide 'all' bundle (cheap — always worth keeping
    warm, since it's what every marketplace/no-agency-key visitor shares)
    plus every agency with real search activity in the last day (see
    repo.list_agencies_with_recent_search_activity). Deliberately NOT
    every agency — see run_popular_previews_cold_sweep for how a quieter
    agency still avoids ever going fully cold despite being skipped here.
    Also callable directly (e.g. from an ops script) to force an
    immediate refresh."""
    agency_ids = await repo.list_agencies_with_recent_search_activity()
    await _warm_many([None, *agency_ids])


async def run_popular_previews_cold_sweep() -> None:
    """The FLOOR pass, run infrequently (popular_previews_cold_sweep_loop,
    every few hours): every status='active' agency, with no traffic
    filter at all — unlike the hot pass above. Exists because the hot
    pass's 24-hour activity window leaves a real gap: an agency that goes
    quiet for longer than that (or is brand new, with no search history
    yet at all) stops being refreshed by it entirely, and would otherwise
    just sit on whatever was last cached until it expires and its next
    (unlucky) visitor pays the full cold-fetch cost to rebuild it
    themselves — precisely the problem proactive warming exists to avoid.
    This pass is what guarantees a FLOOR: no agency goes longer than this
    loop's own interval without a refresh, however quiet it's been, at a
    fraction of the hot pass's cost since it runs far less often."""
    agency_ids = await repo.list_active_agency_ids()
    await _warm_many([None, *agency_ids])


async def popular_previews_warm_loop(interval_seconds: int = _POPULAR_WARM_INTERVAL_SECONDS) -> None:
    """Runs run_popular_previews_warm_pass() forever, once per interval.
    Started as a background task in app.main's lifespan and cancelled on
    shutdown, same pattern as routers/whatsapp.py's
    whatsapp_takeover_sweep_loop — a failed pass is logged and never kills
    the loop."""
    while True:
        try:
            await run_popular_previews_warm_pass()
        except Exception:  # noqa: BLE001
            logger.exception("Popular-previews warm pass failed")
        await asyncio.sleep(interval_seconds)


async def popular_previews_cold_sweep_loop(interval_seconds: int = _POPULAR_COLD_SWEEP_INTERVAL_SECONDS) -> None:
    """Runs run_popular_previews_cold_sweep() forever, once per interval —
    the floor pass that guarantees no active agency, however quiet, ever
    goes without a refresh for longer than this loop's own interval. Same
    pattern as popular_previews_warm_loop and
    routers/whatsapp.py's whatsapp_takeover_sweep_loop."""
    while True:
        try:
            await run_popular_previews_cold_sweep()
        except Exception:  # noqa: BLE001
            logger.exception("Popular-previews cold sweep failed")
        await asyncio.sleep(interval_seconds)


@router.get("/popular-searches")
async def popular_searches(response: Response, ctx: WidgetContext = Depends(get_widget_context)):
    """Top searched flight routes, hotel cities and full trips (last 30
    days, scoped to this agency's own widget traffic or the whole
    platform on the marketplace site), each with one live representative
    price already attached — powers every card on the Popular Searches
    page from this one response, with no further per-card search needed
    client-side. See _build_popular_previews for how the live portion is
    fetched and shared; the whole bundle is itself Redis-cached (and
    single-flight-coalesced against concurrent cache misses, see
    search_cache.cached_search) for _POPULAR_PREVIEW_TTL_SECONDS — unless
    every single preview in it failed to resolve (see
    _popular_preview_ttl), in which case it's kept only briefly so a
    transient Duffel outage/rate-limit doesn't get locked in as "no
    prices available" for the rest of the hour. Each entry also carries
    `price_change_pct` (see repo.get_price_trend) — null until there's
    enough sampled history for that route/city.

    Sets Cache-Control/Vary so that if a CDN or reverse proxy is ever put
    in front of this API (recommended once there are enough agencies/
    visitors that repeat reads of the exact same agency's bundle become
    frequent), it has what it needs to cache this response itself —
    purely public, non-personalized-per-visitor data, scoped by the
    agency key alone (see Vary), so it's safe to cache at the edge the
    same way for every visitor of a given agency."""
    require_feature(ctx, "popular_searches")
    bundle, is_fresh = await _popular_bundle_for_request(ctx.marketplace_agency_id)
    if is_fresh:
        response.headers["Cache-Control"] = f"public, max-age={_EDGE_CACHE_MAX_AGE_SECONDS}"
    else:
        # Stale or still-pending: let the page (or an edge cache) re-check very soon.
        response.headers["Cache-Control"] = "no-store" if bundle.get("pending") else "public, max-age=10"
    response.headers["Vary"] = "X-Agency-Key"
    return bundle


@router.post("/trip-combo-viewed", status_code=204)
async def trip_combo_viewed(
    request: Request,
    origin: str = Query(min_length=2, max_length=80),
    destination: str = Query(min_length=2, max_length=80),
    ctx: WidgetContext = Depends(get_widget_context),
):
    """Fired by TripComboCard ("Complete your trip") whenever a REAL
    flight search on the Flights page turns up a matching hotel — the
    one genuine, organic signal behind "Popular trips" (see
    repo.get_popular_trip_destinations). Free (no credits, not itself a
    search), fire-and-forget from the frontend: this never blocks or
    fails the flight results the traveler is already looking at."""
    ip = client_ip(request)
    if _trip_combo_limiter.is_limited(ip):
        return
    _trip_combo_limiter.hit(ip)
    await repo.record_billable_event(
        "trip_combo_viewed", agency_id=ctx.agency_id, cost=0, visitor_id=ctx.visitor_id,
        metadata={"origin": origin.strip(), "destination": destination.strip()},
        reference=f"{origin.strip()}->{destination.strip()}",
    )


@router.post("/price-alerts", status_code=201, dependencies=[Depends(require_service("enquiry"))])
async def create_price_alert(body: PriceAlertCreate, ctx: WidgetContext = Depends(get_widget_context)):
    """"Notify me if this gets cheaper" from a Popular Searches preview
    card — stores the subscription and sends the traveler a confirmation
    email (best-effort, see notifications.notify_price_alert_confirmation).
    Actually detecting a drop and emailing again is a follow-up job, not
    built here — see repo.create_price_alert's docstring."""
    if body.kind == "flight" and not (body.origin and body.destination):
        raise HTTPException(status_code=422, detail="A flight alert needs both an origin and a destination.")
    if body.kind == "hotel" and not body.city:
        raise HTTPException(status_code=422, detail="A hotel alert needs a city.")

    alert = await repo.create_price_alert(
        kind=body.kind, email=body.email, phone=body.phone,
        origin=body.origin, destination=body.destination, city=body.city,
        agency_id=ctx.agency_id, observed_price=body.observed_price, currency=body.currency,
    )
    await notifications.notify_price_alert_confirmation(alert)
    if ctx.agency_id:
        try:
            agency = await repo.get_agency(ctx.agency_id)
            if agency:
                await notifications.notify_price_alert_lead(alert, agency)
        except Exception:  # noqa: BLE001 — the alert is already saved; a notification failure must not fail this call
            logger.exception("price-alert lead email failed for alert_id=%s", alert.get("id"))
    return {"id": alert["id"], "status": alert["status"]}


@router.post("/plans/{trip_search_id}/pdf", status_code=201, dependencies=[Depends(require_service("download"))])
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


_plan_email_limiter = SlidingWindowLimiter(max_events=5, window_seconds=60 * 60)


@router.post("/plans/{trip_search_id}/email", dependencies=[Depends(require_service("download"))])
async def email_plan(
    trip_search_id: int, request: Request, ctx: WidgetContext = Depends(get_widget_context),
    file: UploadFile = File(...), email: str = Form(...), name: str = Form(default="")):
    """The "Email plan" button: saves the PDF the browser built, then e-mails it to the address given, as an attachment. Same proof of
    ownership as the PDF upload (this visitor's own trip), at most 5 a hour per visitor, and the answer says whether it really went out."""
    owner = await repository.get_trip_search_owner(trip_search_id)
    if owner is None or owner["visitor_id"] != ctx.visitor_id or owner["agency_id"] != ctx.agency_id:
        raise HTTPException(status_code=404, detail="Trip not found")
    if _plan_email_limiter.hit_and_check(f"{client_ip(request)}|{ctx.visitor_id}"):
        raise HTTPException(status_code=429, detail="You have emailed a few plans already. Please try again later.")
    address = email.strip().lower()
    if not re.fullmatch(r"[^@\s]+@[^@\s]+\.[^@\s]+", address) or len(address) > 254:
        raise HTTPException(status_code=422, detail="Enter a valid email address.")
    # The visitor id is chosen by the browser, so the per-visitor limit above cannot stop someone using this to mail strangers. These
    # three do not depend on it: per recipient (nobody gets more than 3 a day from us), per IP, and one daily ceiling for the whole site.
    from app.platform import ratelimit
    for name_, ident, limit, window in (("plan_mail_to", address, 3, 86400), ("plan_mail_ip", client_ip(request), 10, 3600), ("plan_mail_all", "site", 500, 86400)):
        if not (await ratelimit.allow(name_, ident, limit, window))[0]:
            raise HTTPException(status_code=429, detail="Too many plans have been emailed to that address or from this connection. Please try again later.")
    if not settings.smtp_enabled:
        raise HTTPException(status_code=503, detail="Emailing is not available right now. Please download the PDF instead.")
    data = await file.read(settings.max_upload_mb * 1024 * 1024 + 1)
    if not data.startswith(b"%PDF") or len(data) > settings.max_upload_mb * 1024 * 1024:
        raise HTTPException(status_code=422, detail="That is not a valid PDF.")
    try:
        url = storage.save_bytes(data, content_type="application/pdf", category=f"itinerary-{trip_search_id}", filename_hint="itinerary.pdf")
    except (storage.UploadRejected, storage.StorageError) as e:
        logger.error("emailed plan upload failed for trip_search_id=%s: %s", trip_search_id, e)
        raise HTTPException(status_code=502, detail="Could not save the plan. Please try again.")
    await repository.update_trip_search(trip_search_id, pdf_url=url)

    search = await repository.get_trip_search(trip_search_id) or {}
    trip = search.get("trip_request") or {}
    if isinstance(trip, str):
        import json as _json
        trip = _json.loads(trip or "{}")
    destination = str(trip.get("destination") or owner.get("destination") or "")
    dates = f"{trip['start_date']} to {trip['end_date']}" if trip.get("start_date") and trip.get("end_date") else ""
    adults = trip.get("adults")
    travellers = f"{adults} traveller{'s' if adults and int(adults) != 1 else ''}" if adults else ""
    slug = re.sub(r"[^a-z0-9]+", "-", destination.lower()).strip("-") or "trip"
    full_url = url if url.startswith("http") else (f"{settings.public_api_base_url.rstrip('/')}{url}" if settings.public_api_base_url else None)
    sent = await notifications.send_plan_email(
        to_email=address, name=(name.strip() or "there")[:120], agency=ctx.agency or {"name": "Plan To Travel"}, pdf_bytes=data,
        filename=f"{slug}-itinerary.pdf", destination=destination, dates=dates, travellers=travellers, pdf_url=full_url)
    if not sent:
        raise HTTPException(status_code=502, detail="We saved your plan but could not send the email. Please try again or download the PDF.")
    return {"ok": True, "email": address}


# --- custom proposal share links (see routers/agency.py's custom-proposal editor) ---

@router.get("/proposals/{share_token}")
async def public_custom_proposal(share_token: str):
    """No auth at all, by design — the random, unguessable `share_token`
    (never the numeric id) IS the access control, same model as an
    agency's own `public_key`. Returns the agency's public branding
    alongside the proposal content so the share page can render in one
    request."""
    proposal = await repo.get_custom_proposal_by_token(share_token)
    if proposal is None:
        raise HTTPException(status_code=404, detail="This proposal link isn't valid.")
    return proposal


@router.get("/proposals/{share_token}/pdf")
async def public_custom_proposal_pdf(share_token: str):
    proposal = await repo.get_custom_proposal_by_token(share_token)
    if proposal is None:
        raise HTTPException(status_code=404, detail="This proposal link isn't valid.")
    agency = {
        "name": proposal["agency_name"], "logo_url": proposal["agency_logo_url"],
        "brand_color": proposal["agency_brand_color"], "contact_email": proposal["agency_contact_email"],
        "contact_phone": proposal["agency_contact_phone"], "website": proposal["agency_website"],
        "public_key": proposal["agency_public_key"],
    }
    pdf_bytes = await proposal_pdf.render_custom_proposal_pdf(proposal, agency)
    return Response(
        content=pdf_bytes, media_type="application/pdf",
        headers={"Content-Disposition": f'inline; filename="{proposal["title"][:60] or "proposal"}.pdf"'},
    )


@router.get("/trip-plans/{share_token}")
async def public_trip_plan(share_token: str):
    """Same no-auth-by-design model as public_custom_proposal above — the
    random share_token is the access control."""
    plan = await repo.get_trip_plan_by_token(share_token)
    if plan is None:
        raise HTTPException(status_code=404, detail="This trip plan link isn't valid.")
    return plan


@router.get("/trip-plans/{share_token}/pdf")
async def public_trip_plan_pdf(share_token: str):
    plan = await repo.get_trip_plan_by_token(share_token)
    if plan is None:
        raise HTTPException(status_code=404, detail="This trip plan link isn't valid.")
    agency = {
        "name": plan["agency_name"], "logo_url": plan["agency_logo_url"],
        "brand_color": plan["agency_brand_color"], "contact_email": plan["agency_contact_email"],
        "contact_phone": plan["agency_contact_phone"], "website": plan["agency_website"],
        "public_key": plan["agency_public_key"],
    }
    pdf_bytes = await proposal_pdf.render_trip_plan_pdf(plan, agency)
    return Response(
        content=pdf_bytes, media_type="application/pdf",
        headers={"Content-Disposition": f'inline; filename="{plan["title"][:60] or "trip-plan"}.pdf"'},
    )
