"""Paddle is the only payment gateway; Stripe is dormant unless ALLOW_STRIPE."""
import pytest

from app.config import Settings, settings
from app.platform import payments, repo


def test_stripe_is_disabled_by_default_even_with_keys():
    s = Settings(_env_file=None, stripe_secret_key="sk", stripe_webhook_secret="wh", booking_payment_gateway="stripe")
    assert s.allow_stripe is False
    assert s.stripe_enabled is False and s.stripe_webhooks_enabled is False
    assert s.booking_payment_gateway == "paddle"


def test_stripe_can_be_turned_back_on_deliberately():
    s = Settings(_env_file=None, allow_stripe=True, stripe_secret_key="sk", stripe_webhook_secret="wh", booking_payment_gateway="stripe")
    assert s.stripe_enabled and s.stripe_webhooks_enabled and s.booking_payment_gateway == "stripe"


async def test_primary_gateway_cannot_be_set_to_stripe(monkeypatch):
    monkeypatch.setattr(settings, "allow_stripe", False)
    with pytest.raises(ValueError):
        await repo.set_primary_payment_gateway("stripe", updated_by=1)


async def test_no_payment_without_paddle(monkeypatch):
    monkeypatch.setattr(settings, "paddle_api_key", "")
    with pytest.raises(payments.PaymentsUnavailable):
        await payments.create_booking_payment({}, {"public_key": "k"}, amount_cents=100, currency="USD", description="x")


async def test_payment_goes_to_paddle(monkeypatch):
    monkeypatch.setattr(settings, "paddle_api_key", "k")
    monkeypatch.setattr(settings, "paddle_client_side_token", "t")
    monkeypatch.setattr(settings, "public_web_base_url", "https://site.example.com")

    async def fake(lead, agency, **kw):
        return "txn_1", None

    monkeypatch.setattr(payments.paddle_gateway, "create_lead_booking_transaction", fake)
    gw, ref, url = await payments.create_booking_payment({}, {"public_key": "ak"}, amount_cents=100, currency="USD", description="x")
    assert (gw, ref) == ("paddle", "txn_1") and url == "https://site.example.com/pay?txn=txn_1&agency=ak"
