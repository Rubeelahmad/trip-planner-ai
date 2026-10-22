"""Stripe as a candidate travel payment provider.

Written against Stripe's documented Checkout, PaymentIntent and Refund APIs. It has NOT been exercised with live keys, and
whether Stripe accepts this business model (travel reservations, settlement to a platform, supplier funding) is a decision
for the account owner: see docs/TRAVEL_PAYMENT_ARCHITECTURE.md. In production it stays off until
TRAVEL_PAYMENTS_SETTLEMENT_VERIFIED is set.

The Stripe Checkout Session id is the payment reference; refunds are made against the session's PaymentIntent, tagged with
our own reference in metadata and sent with an idempotency key so a retried call cannot refund twice."""
import asyncio
from datetime import datetime, timezone

import stripe

from app.config import settings
from app.platform import stripe_gateway
from app.platform.travel_payments.base import CheckoutSession, ProviderError, ProviderPayment, ProviderRefund

_REFUND_STATUS = {"succeeded": "succeeded", "pending": "pending", "requires_action": "pending", "failed": "failed", "canceled": "failed"}


def _wrap(error: Exception) -> ProviderError:
    return ProviderError(f"Stripe: {getattr(error, 'user_message', None) or error}", getattr(error, "http_status", None))


class StripeProvider:
    name = "stripe"

    def is_configured(self) -> bool:
        return settings.stripe_enabled

    async def create_checkout(self, *, lead: dict, agency: dict, amount_minor: int, currency: str, description: str,
                              success_url: str | None, cancel_url: str | None) -> CheckoutSession:
        try:
            session_id, url = await stripe_gateway.create_lead_booking_checkout_session(
                lead, agency, amount_cents=amount_minor, currency=currency, description=description, success_url=success_url, cancel_url=cancel_url)
        except stripe_gateway.StripeGatewayError as e:
            raise ProviderError(str(e)) from e
        return CheckoutSession(reference=session_id, checkout_url=url)

    async def _session(self, reference: str):
        stripe_gateway._ensure_configured()
        try:
            return await asyncio.to_thread(stripe.checkout.Session.retrieve, reference, expand=["payment_intent"])
        except stripe.error.InvalidRequestError:
            return None
        except stripe.error.StripeError as e:
            raise _wrap(e) from e

    async def get_payment(self, reference: str) -> ProviderPayment | None:
        session = await self._session(reference)
        if session is None:
            return None
        intent = session.get("payment_intent") or {}
        if session.get("payment_status") == "paid":
            status = "paid"
        elif session.get("status") == "expired":
            status = "expired"
        elif isinstance(intent, dict) and intent.get("status") == "processing":
            status = "processing"
        else:
            status = "requires_payment"
        created = session.get("created")
        failed = isinstance(intent, dict) and bool(intent.get("last_payment_error"))
        return ProviderPayment(reference=reference, status=status, amount_minor=session.get("amount_total"), currency=(session.get("currency") or "").upper() or None,
                               created_at=datetime.fromtimestamp(created, timezone.utc) if created else None, attempt_failed=failed)

    async def cancel_payment(self, reference: str) -> bool:
        stripe_gateway._ensure_configured()
        try:
            await asyncio.to_thread(stripe.checkout.Session.expire, reference)
            return True
        except stripe.error.StripeError:
            return False

    async def _intent_id(self, reference: str) -> str:
        session = await self._session(reference)
        intent = (session or {}).get("payment_intent")
        intent_id = intent.get("id") if isinstance(intent, dict) else intent
        if not intent_id:
            raise ProviderError("That payment was not collected, so it cannot be refunded.", 400)
        return intent_id

    async def list_refunds(self, reference: str) -> list[ProviderRefund]:
        intent_id = await self._intent_id(reference)
        try:
            data = await asyncio.to_thread(stripe.Refund.list, payment_intent=intent_id, limit=100)
        except stripe.error.StripeError as e:
            raise _wrap(e) from e
        return [ProviderRefund(id=r["id"], status=_REFUND_STATUS.get(r["status"], "pending"), amount_minor=r["amount"], tag=(r.get("metadata") or {}).get("tag"))
                for r in data["data"]]

    async def create_refund(self, reference: str, amount_minor: int, original_minor: int, *, tag: str, idempotency_key: str) -> str:
        intent_id = await self._intent_id(reference)
        try:
            refund = await asyncio.to_thread(
                stripe.Refund.create, payment_intent=intent_id, amount=amount_minor, metadata={"tag": tag}, idempotency_key=idempotency_key)
        except stripe.error.StripeError as e:
            raise _wrap(e) from e
        return refund["id"]

    async def get_refund(self, refund_id: str) -> ProviderRefund:
        stripe_gateway._ensure_configured()
        try:
            r = await asyncio.to_thread(stripe.Refund.retrieve, refund_id)
        except stripe.error.StripeError as e:
            raise _wrap(e) from e
        return ProviderRefund(id=r["id"], status=_REFUND_STATUS.get(r["status"], "pending"), amount_minor=r["amount"], tag=(r.get("metadata") or {}).get("tag"))
