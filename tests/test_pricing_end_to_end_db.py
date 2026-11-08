"""Who pays what, checked through the real HTTP routes (not just the quote function): a traveller on an agency's site pays supplier + agency
markup + platform fee; that agency's own signed-in staff pay supplier + platform fee; the main website charges its platform fee and has no
agency markup to waive; and every step of the flow (search list, fare options, hotel list) shows the SAME total for the same caller. Real Postgres,
Duffel replaced by fakes."""
import re
import uuid
from pathlib import Path

import httpx
import pytest

from app.platform import commission_policy, repo
from app.platform.booking_pricing import quote_for_agency
from app.platform.security import create_access_token
from tests.super_admin_helper import borrow_super_admin, return_super_admin
from tests.test_tenant_isolation_db import tenants  # noqa: F401

SUPPLIER = 1000.00
SEARCH = {"origin": "DXB", "destination": "LHE", "departure_date": "2099-11-13", "return_date": "2099-11-20", "adults": 1}


def _client():
    from app.main import app

    return httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="http://test")


@pytest.fixture(autouse=True)
def _no_global_limiter(monkeypatch):
    from app.config import settings

    monkeypatch.setattr(settings, "rate_limit_enabled", False)


@pytest.fixture
async def super_admin(tenants):
    user = await borrow_super_admin(uuid.uuid4().hex[:8])
    yield user
    await return_super_admin(user)


@pytest.fixture(autouse=True)
def fakes(monkeypatch):
    """The airline and hotel suppliers: one flight, three fares, one hotel, all at a supplier price of 1,000.00."""
    from app.platform.routers import public

    segment = {"from": "DXB", "to": "LHE", "departure": "2099-11-13T09:00:00", "arrival": "2099-11-13T13:00:00", "carrier": "ZZ", "flight_number": "1"}
    offer = {"offer_id": "off_1", "option_id": "opt_1", "itinerary_key": "key_1", "price": f"{SUPPLIER:.2f}", "currency": "USD",
             "itineraries": [{"duration": "PT4H", "segments": [segment]}]}

    async def search_flights(*a, **k):
        return {"offers": [dict(offer)]}

    async def get_fare_options(*a, **k):
        return [{"offer_id": "off_1", "price": f"{SUPPLIER:.2f}", "currency": "USD"}]

    async def search_hotels(*a, **k):
        return {"hotels": [{"hotel_id": "h1", "name": "Test Hotel", "price": f"{SUPPLIER:.2f}", "currency": "USD", "rating": 4.5}]}

    async def record_event(*a, **k):
        return None

    monkeypatch.setattr(public, "search_flights", search_flights)
    monkeypatch.setattr(public, "get_fare_options", get_fare_options)
    monkeypatch.setattr(public, "search_hotels", search_hotels)


async def _set_markup(a, super_admin, bps):
    await commission_policy.create_policy(actor_id=super_admin["id"], actor_email="x", agency_id=a["agency"]["id"], product="all", agency_bps=0,
                                          platform_bps=bps, reason="markup", model="agency_markup")
    await repo.get_pool().execute("UPDATE agencies SET credits_balance = 1000 WHERE id = $1", a["agency"]["id"])


def _headers(key=None, token=None):
    h = {"X-Visitor-Id": "v" + uuid.uuid4().hex[:10]}
    if key:
        h["X-Agency-Key"] = key
    if token:
        h["Authorization"] = f"Bearer {token}"
    return h


async def _steps(c, headers):
    """What the same caller is shown at each step, as numbers."""
    flights = await c.get("/api/public/flights/search", params=SEARCH, headers=headers)
    assert flights.status_code == 200, flights.text
    fares = await c.get("/api/public/flights/fare-options", params={**SEARCH, "itinerary_key": "key_1"}, headers=headers)
    assert fares.status_code == 200, fares.text
    hotels = await c.get("/api/public/hotels/search", params={"city": "London", "check_in": "2099-01-10", "check_out": "2099-01-12", "adults": 1}, headers=headers)
    assert hotels.status_code == 200, hotels.text
    return {
        "flight_list": float(flights.json()["options"][0]["customer_price"]),
        "fare_options": float(fares.json()["fares"][0]["customer_price"]),
        "hotel_list": float(hotels.json()["options"][0]["customer_price"]),
    }


async def test_every_step_shows_one_price_and_it_depends_only_on_who_is_booking(tenants, super_admin):
    a, _ = tenants
    await _set_markup(a, super_admin, 500)                                   # the Super Admin set this agency's markup to 5 %
    staff_token = create_access_token(a["user"]["id"], "agency_admin", a["agency"]["id"])
    main = await repo.get_platform_agency()
    expected_main = (await quote_for_agency(main, product="flight", provider_base=SUPPLIER, currency="USD")).customer_facing

    async with _client() as c:
        traveller = await _steps(c, _headers(key=a["agency"]["public_key"]))
        staff = await _steps(c, _headers(key=a["agency"]["public_key"], token=staff_token))
        main_site = await _steps(c, _headers())
        staff_on_main = await _steps(c, _headers(token=staff_token))         # an agency login means nothing on the main website

    # traveller on the agency's site: supplier 1000 + 5 % markup + 3 % platform fee
    assert traveller == {"flight_list": 1080.0, "fare_options": 1080.0, "hotel_list": 1080.0}
    # that agency's own staff: supplier + platform fee only, and the same at every step
    assert staff == {"flight_list": 1030.0, "fare_options": 1030.0, "hotel_list": 1030.0}
    # the main website: its platform fee only (no agency, so no agency markup), and staff of some agency get nothing extra there
    assert main_site["flight_list"] == main_site["fare_options"] == expected_main and main_site["hotel_list"] > 1000.0
    assert staff_on_main == main_site
    assert staff["flight_list"] < traveller["flight_list"] and main_site["flight_list"] < traveller["flight_list"]


async def test_another_agencys_staff_get_no_discount_on_this_agencys_site(tenants, super_admin):
    a, b = tenants
    await _set_markup(a, super_admin, 500)
    other_staff = create_access_token(b["user"]["id"], "agency_admin", b["agency"]["id"])
    async with _client() as c:
        seen = await _steps(c, _headers(key=a["agency"]["public_key"], token=other_staff))
    assert seen["flight_list"] == seen["fare_options"] == seen["hotel_list"] == 1080.0


async def test_the_staff_marker_survives_to_the_booking_record_and_is_never_taken_from_the_browser(tenants, super_admin):
    from app.platform import deps
    from app.platform.routers import public

    a, _ = tenants
    await _set_markup(a, super_admin, 500)
    token = create_access_token(a["user"]["id"], "agency_admin", a["agency"]["id"])
    staff_ctx = await deps.get_widget_context(x_agency_key=a["agency"]["public_key"], x_visitor_id="v" + uuid.uuid4().hex[:8], authorization=f"Bearer {token}")
    plain_ctx = await deps.get_widget_context(x_agency_key=a["agency"]["public_key"], x_visitor_id="v" + uuid.uuid4().hex[:8], authorization=None)
    assert (await public._priced_agency(staff_ctx)).get(deps.STAFF_BOOKING_KEY) == a["user"]["id"]      # kept for pricing and the booking record
    assert (await public._priced_agency(plain_ctx)).get(deps.STAFF_BOOKING_KEY) is None
    # a marker smuggled in from outside is not honoured: the context only ever gets it from the verified sign-in
    forged = await deps.get_widget_context(x_agency_key=a["agency"]["public_key"], x_visitor_id="v" + uuid.uuid4().hex[:8], authorization="Bearer not-a-token")
    assert (await public._priced_agency(forged)).get(deps.STAFF_BOOKING_KEY) is None


def test_no_pricing_step_re_reads_the_agency_without_the_staff_marker():
    """Guard: every step that prices or records a booking must go through `_priced_agency`. A bare `repo.get_agency(ctx.agency_id)` there would
    quietly charge staff the agency markup and never record the booking as made by staff. (Allowed: the helper itself and the price-alert e-mail.)"""
    source = Path(__file__).resolve().parent.parent.joinpath("app/platform/routers/public.py").read_text(encoding="utf-8")
    bare = [m.start() for m in re.finditer(r"repo\.get_agency\(ctx\.agency_id\)", source)]
    allowed = [i for i in bare if "notify_price_alert_lead" in source[i:i + 200] or "async def _priced_agency" in source[max(0, i - 700):i]]
    assert len(bare) == len(allowed) == 2, f"{len(bare)} bare lookups, {len(allowed)} allowed (the helper itself and the price-alert e-mail)"



async def test_the_main_agencys_own_rates_never_show_an_agency_markup(tenants, monkeypatch):
    """A markup set for "every agency" must not appear as the main website's (it charges only its own fee), while a normal agency still sees it."""
    a, _ = tenants
    original = commission_policy.resolve

    async def with_global_markup(agency_id, product, at=None, *, model="platform_fee"):
        if model == "agency_markup":
            return {"id": 999999, "platform_bps": 100, "agency_bps": 0, "commission_base": "supplier_total", "agency_id": None}
        return await original(agency_id, product, at, model=model)

    monkeypatch.setattr(commission_policy, "resolve", with_global_markup)
    main = await repo.get_platform_agency()
    main_view = await commission_policy.agency_view(main["id"])
    direct = (await original(None, "flight", model="direct_markup"))["platform_bps"]
    assert main_view["is_main_site"] is True
    assert main_view["current"]["flight"]["agency_markup_bps"] == 0 and main_view["current"]["hotel"]["agency_markup_bps"] == 0
    assert main_view["current"]["flight"]["platform_fee_bps"] == direct                  # the rate the main website really charges
    assert (await commission_policy.agency_fee_config(main["id"]))["is_main_site"] is True

    other_view = await commission_policy.agency_view(a["agency"]["id"])
    assert other_view["is_main_site"] is False and other_view["current"]["flight"]["agency_markup_bps"] == 100

