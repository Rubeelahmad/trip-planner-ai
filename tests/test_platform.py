"""Unit tests for the B2B platform layer that don't need a database:
auth primitives, tenancy guards, rate limiting, CSV export hardening,
dynamic-UPDATE allowlisting, and request validation. The DB-backed flows
(credits ledger, invoices, packages, tenancy isolation) are exercised
end-to-end against a live server — see HISTORY.md."""
import time

import jwt
import pytest
from pydantic import ValidationError

from app.platform import deps, repo, security
from app.platform.routers.agency import _csv_safe
from app.platform.schemas import (
    AgencySettingsUpdate,
    CreditAdjust,
    EnquiryRequest,
    InvoiceCreate,
    LeadUpdate,
    PackageCreate,
    PackageReview,
    PlanCreate,
    SignupRequest,
)


TEST_SECRET = "unit-test-secret-that-is-at-least-32-bytes-long"


# --- passwords & tokens -----------------------------------------------------------

async def test_password_hash_roundtrip_and_salting():
    h1 = await security.hash_password("correct horse battery")
    h2 = await security.hash_password("correct horse battery")
    assert h1 != h2, "each hash must use its own random salt"
    assert h1.startswith("scrypt$")
    assert await security.verify_password("correct horse battery", h1)
    assert not await security.verify_password("wrong password", h1)


async def test_verify_password_rejects_malformed_hashes():
    for bad in ["", "plaintext", "bcrypt$1$2$3$4$5", "scrypt$notanint$8$1$xx$yy"]:
        assert not await security.verify_password("anything", bad)


def test_access_token_roundtrip(monkeypatch):
    monkeypatch.setattr(security.settings, "jwt_secret", TEST_SECRET)
    token = security.create_access_token(42, "agency_admin", 7)
    claims = security.decode_access_token(token)
    assert claims["sub"] == "42"
    assert claims["role"] == "agency_admin"
    assert claims["agency_id"] == 7


def test_access_token_rejects_tampering_and_expiry(monkeypatch):
    monkeypatch.setattr(security.settings, "jwt_secret", TEST_SECRET)
    token = security.create_access_token(1, "super_admin", None)
    with pytest.raises(jwt.PyJWTError):
        security.decode_access_token(token[:-2] + ("AA" if token[-2:] != "AA" else "BB"))

    forged = jwt.encode({"sub": "1", "role": "super_admin", "exp": 9999999999}, "a-completely-different-32-byte-secret-value", algorithm="HS256")
    with pytest.raises(jwt.PyJWTError):
        security.decode_access_token(forged)

    monkeypatch.setattr(security.settings, "jwt_ttl_hours", -1)
    expired = security.create_access_token(1, "super_admin", None)
    with pytest.raises(jwt.ExpiredSignatureError):
        security.decode_access_token(expired)


def test_jwt_secret_required_in_production(monkeypatch):
    monkeypatch.setattr(security.settings, "jwt_secret", "")
    monkeypatch.setattr(security.settings, "environment", "production")
    with pytest.raises(RuntimeError):
        security.resolve_jwt_secret()


def test_short_jwt_secret_refused_in_production(monkeypatch):
    monkeypatch.setattr(security.settings, "jwt_secret", "too-short")
    monkeypatch.setattr(security.settings, "environment", "production")
    with pytest.raises(RuntimeError):
        security.resolve_jwt_secret()
    monkeypatch.setattr(security.settings, "environment", "development")
    assert security.resolve_jwt_secret() == "too-short"  # dev: warn, don't block


# --- tenancy guards ---------------------------------------------------------------

@pytest.mark.parametrize(
    "raw, expected",
    [
        ("3f9c1a2b-4d5e-4f60-8a7b-9c0d1e2f3a4b", "3f9c1a2b-4d5e-4f60-8a7b-9c0d1e2f3a4b"),
        ("visitor_abc12345", "visitor_abc12345"),
        (None, None),
        ("", None),
        ("short", None),
        ("x" * 65, None),
        ("<script>alert(1)</script>", None),
        ("has space in it here", None),
    ],
)
def test_clean_visitor_id(raw, expected):
    assert deps.clean_visitor_id(raw) == expected


async def test_resolve_agency_key_rejects_malformed_without_db_lookup(monkeypatch):
    async def boom(_key):  # a malformed key must never reach the DB
        raise AssertionError("DB lookup for malformed key")

    monkeypatch.setattr(deps.repo, "get_agency_by_public_key", boom)
    assert await deps.resolve_agency_key(None) == (None, None)
    assert await deps.resolve_agency_key("") == (None, None)
    assert (await deps.resolve_agency_key("not-a-key"))[1] == "invalid"
    assert (await deps.resolve_agency_key("pk_' OR 1=1 --"))[1] == "invalid"


async def test_resolve_agency_key_statuses(monkeypatch):
    agencies = {
        "pk_" + "a" * 20: {"id": 1, "name": "Active Co", "status": "active"},
        "pk_" + "p" * 20: {"id": 2, "name": "Pending Co", "status": "pending"},
    }

    async def lookup(key):
        return agencies.get(key)

    monkeypatch.setattr(deps.repo, "get_agency_by_public_key", lookup)
    agency, problem = await deps.resolve_agency_key("pk_" + "a" * 20)
    assert agency["id"] == 1 and problem is None
    agency, problem = await deps.resolve_agency_key("pk_" + "p" * 20)
    assert agency["id"] == 2 and problem == "inactive"
    assert (await deps.resolve_agency_key("pk_" + "z" * 20)) == (None, "invalid")


def test_generated_public_keys_match_the_guard():
    for _ in range(20):
        key = repo.generate_public_key()
        assert deps._AGENCY_KEY_RE.match(key), key


# --- rate limiting -----------------------------------------------------------------

def test_sliding_window_limiter(monkeypatch):
    now = [1000.0]
    monkeypatch.setattr(deps.time, "monotonic", lambda: now[0])
    limiter = deps.SlidingWindowLimiter(max_events=3, window_seconds=60)
    for _ in range(3):
        assert not limiter.is_limited("k")
        limiter.hit("k")
    assert limiter.is_limited("k")
    assert not limiter.is_limited("other"), "keys are independent"
    now[0] += 61
    assert not limiter.is_limited("k"), "old hits fall out of the window"
    assert "k" not in limiter._events, "empty keys are pruned"
    limiter.hit("k")
    limiter.reset("k")
    assert not limiter.is_limited("k")


def test_limiter_uses_real_clock_by_default():
    limiter = deps.SlidingWindowLimiter(max_events=1, window_seconds=0.05)
    limiter.hit("k")
    assert limiter.is_limited("k")
    time.sleep(0.08)
    assert not limiter.is_limited("k")


# --- CSV export & dynamic UPDATE hardening -----------------------------------------

@pytest.mark.parametrize("value", ["=HYPERLINK(\"http://x\")", "+1+1", "-2+3", "@SUM(A1)", "\t=1", "\r=1"])
def test_csv_formula_injection_is_neutralized(value):
    assert _csv_safe(value).startswith("'")


def test_csv_safe_leaves_normal_values_alone():
    assert _csv_safe("Jane Doe") == "Jane Doe"
    assert _csv_safe(None) == ""
    assert _csv_safe(3) == "3"


def test_build_update_rejects_unknown_columns():
    with pytest.raises(ValueError):
        repo._build_update("agencies", {"name"}, {"name": "x", "credits_balance": 10**6})
    with pytest.raises(ValueError):
        repo._build_update("agencies", {"name"}, {"name = 'x'; DROP TABLE users; --": 1})


def test_build_update_parameterizes_values_and_casts_jsonb():
    sql, values = repo._build_update("plans", {"name", "features"}, {"name": "'; DROP", "features": ["a"]}, jsonb={"features"})
    assert sql == "name = $1, features = $2::jsonb"
    assert values == ["'; DROP", ["a"]]


# --- request validation ---------------------------------------------------------------

def test_signup_normalizes_and_validates():
    s = SignupRequest(
        agency_name="Blue Sky", email="  Ann@Example.COM ", password="Tr1p-Planner9", full_name="Ann",
        website="bluesky.travel", contact_phone="+1 555 010 0000",
    )
    assert s.email == "ann@example.com"
    assert s.website == "https://bluesky.travel"
    with pytest.raises(ValidationError):
        SignupRequest(
            agency_name="Blue Sky", email="not-an-email", password="Tr1p-Planner9", full_name="Ann",
            website="bluesky.travel", contact_phone="+1 555 010 0000",
        )
    with pytest.raises(ValidationError):
        SignupRequest(
            agency_name="Blue Sky", email="a@b.co", password="short", full_name="Ann",
            website="bluesky.travel", contact_phone="+1 555 010 0000",
        )
    # website and contact_phone are mandatory now — must not be omittable.
    with pytest.raises(ValidationError):
        SignupRequest(agency_name="Blue Sky", email="a@b.co", password="Tr1p-Planner9", full_name="Ann", contact_phone="+1 555 010 0000")
    with pytest.raises(ValidationError):
        SignupRequest(agency_name="Blue Sky", email="a@b.co", password="Tr1p-Planner9", full_name="Ann", website="bluesky.travel")


def test_lead_score_rewards_engagement_recency_and_pipeline_progress():
    from datetime import timedelta

    now = repo.utcnow()
    cold = {
        "plans_count": 0, "status": "new", "last_plan_at": None, "updated_at": now - timedelta(days=30),
        "email": None, "phone": None, "booking_value_cents": None,
    }
    hot = {
        "plans_count": 5, "status": "quoted", "last_plan_at": now - timedelta(hours=1), "updated_at": now,
        "email": "a@b.com", "phone": "+1", "booking_value_cents": None,
    }
    booked = {**hot, "status": "booked", "booking_value_cents": 100_000}

    assert repo._lead_score(cold) == 0
    assert repo._lead_score_label(repo._lead_score(cold)) == "cold"
    assert repo._lead_score(hot) > repo._lead_score(cold)
    assert repo._lead_score(booked) >= repo._lead_score(hot)
    assert repo._lead_score(booked) <= 100
    assert repo._lead_score_label(100) == "high_intent"


def test_lead_update_booking_value_and_currency():
    req = LeadUpdate(status="booked", booking_value_cents=250_000, booking_currency="usd")
    assert req.booking_currency == "USD"
    assert req.booking_value_cents == 250_000
    # Omitting a booking value entirely is still valid — no commission is charged.
    assert LeadUpdate(status="contacted").booking_value_cents is None
    with pytest.raises(ValidationError):
        LeadUpdate(booking_value_cents=-1)


def test_settings_brand_color_must_be_hex():
    assert AgencySettingsUpdate(brand_color="#D6136C").brand_color == "#d6136c"
    for bad in ["red", "#fff", "#12345g", "d6136c"]:
        with pytest.raises(ValidationError):
            AgencySettingsUpdate(brand_color=bad)


def test_package_validation_and_cleanup():
    p = PackageCreate(title="Istanbul Escape", destination="Istanbul", duration_days=4, price=899,
                      summary="Four days of history and food.", highlights=["  Bosphorus  ", "", "   "], currency="usd")
    assert p.highlights == ["Bosphorus"]
    assert p.currency == "USD"
    with pytest.raises(ValidationError):
        PackageCreate(title="Istanbul Escape", destination="Istanbul", duration_days=0, price=899, summary="Four days of history.")
    with pytest.raises(ValidationError):
        PackageCreate(title="Istanbul Escape", destination="Istanbul", duration_days=4, price=-1, summary="Four days of history.")


def test_package_review_window_order():
    from datetime import datetime, timedelta, timezone

    now = datetime.now(timezone.utc)
    PackageReview(action="approve", starts_at=now, ends_at=now + timedelta(days=1))
    with pytest.raises(ValidationError):
        PackageReview(action="approve", starts_at=now, ends_at=now - timedelta(days=1))


def test_credit_adjust_rejects_zero():
    with pytest.raises(ValidationError):
        CreditAdjust(delta=0, reason="nothing")
    assert CreditAdjust(delta=-5, reason="correction").delta == -5


def test_custom_invoice_requires_description_and_amount():
    with pytest.raises(ValidationError):
        InvoiceCreate(agency_id=1)
    with pytest.raises(ValidationError):
        InvoiceCreate(agency_id=1, description="Setup fee")
    assert InvoiceCreate(agency_id=1, plan_id=3).plan_id == 3
    assert InvoiceCreate(agency_id=1, description="Setup fee", amount_cents=5000).amount_cents == 5000


def test_plan_code_pattern():
    base = dict(name="Pro", billing_type="monthly", price_cents=100, included_credits=10)
    assert PlanCreate(code="pro-monthly", **base).code == "pro-monthly"
    with pytest.raises(ValidationError):
        PlanCreate(code="Pro Monthly!", **base)


def test_enquiry_validation():
    e = EnquiryRequest(name="Eve", email="EVE@example.com", phone="+971500000000")
    assert e.email == "eve@example.com"
    with pytest.raises(ValidationError):
        EnquiryRequest(name="Eve", email="eve@example.com", phone="12")


# --- visitor_ref (cross-tenant pseudonym) ------------------------------------------

def test_visitor_ref_is_stable_and_unlinkable_across_agencies(monkeypatch):
    monkeypatch.setattr(security.settings, "jwt_secret", TEST_SECRET)
    same_browser = "vabc123def456ghi789jklm"
    ref_agency_1 = security.visitor_ref(1, same_browser)
    ref_agency_1_again = security.visitor_ref(1, same_browser)
    ref_agency_2 = security.visitor_ref(2, same_browser)
    ref_direct = security.visitor_ref(None, same_browser)
    assert ref_agency_1 == ref_agency_1_again, "stable for the same (agency, visitor) pair"
    assert len({ref_agency_1, ref_agency_2, ref_direct}) == 3, (
        "the same physical browser must get an unlinkable, different-looking "
        "ref per agency (and per direct/no-agency traffic) — that unlinkability "
        "is the actual property that closes the cross-tenant replay this fixes"
    )
    assert ref_agency_1 != same_browser and same_browser not in ref_agency_1


def test_visitor_ref_different_browsers_differ(monkeypatch):
    monkeypatch.setattr(security.settings, "jwt_secret", TEST_SECRET)
    assert security.visitor_ref(1, "browser-one-aaaaaaaaaaaa") != security.visitor_ref(1, "browser-two-bbbbbbbbbbbb")
