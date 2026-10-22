"""Paddle is for agency SOFTWARE billing only; travel payments use the provider adapter (none by default) and never Paddle.
Stripe stays dormant unless ALLOW_STRIPE."""
import pytest

from app.config import Settings, settings
from app.platform import payments, paddle_gateway, repo, travel_payments


def test_stripe_is_disabled_by_default_even_with_keys():
    s = Settings(_env_file=None, stripe_secret_key="sk", stripe_webhook_secret="wh")
    assert s.allow_stripe is False
    assert s.stripe_enabled is False and s.stripe_webhooks_enabled is False


def test_stripe_can_be_turned_back_on_deliberately():
    s = Settings(_env_file=None, allow_stripe=True, stripe_secret_key="sk", stripe_webhook_secret="wh")
    assert s.stripe_enabled and s.stripe_webhooks_enabled


def test_travel_payments_are_off_by_default():
    assert Settings(_env_file=None).travel_payment_provider == "none"


def test_a_travel_provider_cannot_be_paddle():
    with pytest.raises(ValueError):
        Settings(_env_file=None, travel_payment_provider="paddle")


def test_production_refuses_the_sandbox_and_an_unverified_real_provider():
    with pytest.raises(ValueError, match="sandbox"):
        Settings(_env_file=None, environment="production", travel_payment_provider="sandbox")
    with pytest.raises(ValueError, match="SETTLEMENT_VERIFIED"):
        Settings(_env_file=None, environment="production", travel_payment_provider="stripe")
    Settings(_env_file=None, environment="production", travel_payment_provider="stripe", travel_payments_settlement_verified=True)   # allowed once verified
    Settings(_env_file=None, environment="production", travel_payment_provider="none")


def test_paddle_has_no_travel_booking_code_left():
    for name in ("create_lead_booking_transaction", "sync_lead_booking_transaction", "assert_travel_payments_allowed"):
        assert not hasattr(paddle_gateway, name)


async def test_primary_gateway_cannot_be_set_to_stripe(monkeypatch):
    monkeypatch.setattr(settings, "allow_stripe", False)
    with pytest.raises(ValueError):
        await repo.set_primary_payment_gateway("stripe", updated_by=1)


async def test_no_travel_payment_when_no_provider_is_enabled(monkeypatch):
    monkeypatch.setattr(settings, "travel_payment_provider", "none")
    assert travel_payments.provider_name() is None
    with pytest.raises(payments.PaymentsUnavailable):
        await payments.create_booking_payment({}, {"public_key": "k"}, amount_cents=100, currency="USD", description="x")


async def test_a_payment_link_is_our_own_token_page(monkeypatch):
    from tests.provider_fakes import FakeProvider

    FakeProvider(monkeypatch)
    monkeypatch.setattr(settings, "public_web_base_url", "https://site.example.com")
    seen = {}

    async def fake_link(**kw):
        seen.update(kw)
        return "TOKEN123"

    async def fake_set(lead_id, reference):
        seen["linked"] = (lead_id, reference)

    monkeypatch.setattr(payments.payment_links, "create_link", fake_link)
    monkeypatch.setattr(repo, "set_lead_payment_reference", fake_set)
    provider, ref, url = await payments.create_booking_payment({"id": 1}, {"id": 2, "public_key": "ak", "slug": "sun"}, amount_cents=100, currency="USD", description="x")
    # The customer gets a secure, expiring token link: the payment reference and agency key are not in the URL.
    assert provider == "sandbox" and url == "https://site.example.com/pay?t=TOKEN123&agy=sun" and seen["provider"] == "sandbox"
    assert ref not in url and seen["linked"] == (1, ref)
