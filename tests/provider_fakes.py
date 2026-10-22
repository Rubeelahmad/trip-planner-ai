"""A controllable travel payment provider for tests: no network, no real money. Installed with `FakeProvider(monkeypatch)`, which
makes it the provider every part of the platform sees (see platform/travel_payments)."""
import asyncio

from app.platform import travel_payments
from app.platform.travel_payments import ProviderError, ProviderPayment, ProviderRefund
from app.platform.travel_payments.base import CheckoutSession


class FakeProvider:
    name = "sandbox"

    def __init__(self, monkeypatch):
        self.payment_status = "requires_payment"       # requires_payment | processing | paid | failed | cancelled | expired
        self.attempt_failed = False
        self.amount_minor = 37036
        self.currency = "USD"
        self.created_at = None                         # None: no legacy expiry; set a datetime to test it
        self.adjustments = []                          # refunds the provider holds: {"id", "status", "tag", "amount"}
        self.refund_calls, self.cancel_calls, self.payment_calls, self.checkout_calls = 0, 0, 0, 0
        self.refund_error = None                       # raise from create_refund
        self.list_error = None                         # raise from list_refunds
        monkeypatch.setattr(travel_payments, "_override", self)

    def is_configured(self):
        return True

    async def create_checkout(self, **kw):
        self.checkout_calls += 1
        return CheckoutSession(reference=f"sbx_pay_fake_{self.checkout_calls}", checkout_url=None)

    async def get_payment(self, reference):
        self.payment_calls += 1
        return ProviderPayment(reference=reference, status=self.payment_status, amount_minor=self.amount_minor, currency=self.currency,
                               created_at=self.created_at, attempt_failed=self.attempt_failed)

    async def cancel_payment(self, reference):
        self.cancel_calls += 1
        return True

    async def list_refunds(self, reference):
        if self.list_error:
            raise ProviderError("timeout")
        return [ProviderRefund(id=a["id"], status=a["status"], amount_minor=a["amount"], tag=a.get("tag")) for a in self.adjustments]

    async def create_refund(self, reference, amount_minor, original_minor, *, tag, idempotency_key):
        self.refund_calls += 1
        await asyncio.sleep(0.02)
        if self.refund_error is not None:
            raise self.refund_error
        refund = {"id": f"ref_{self.refund_calls}", "status": "pending", "tag": tag, "amount": amount_minor}
        self.adjustments.append(refund)
        return refund["id"]

    async def get_refund(self, refund_id):
        a = next(x for x in self.adjustments if x["id"] == refund_id)
        return ProviderRefund(id=a["id"], status=a["status"], amount_minor=a["amount"], tag=a.get("tag"))
