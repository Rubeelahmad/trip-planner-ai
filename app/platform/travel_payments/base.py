"""The provider-independent contract for collecting and refunding a traveller's payment.

Travel payments are never taken through Paddle (its acceptable-use policy prohibits travel reservation services; Paddle
stays on agency SaaS billing). Everything that needs to move or inspect traveller money talks to this interface, so the
payment arrangement can change without touching booking, refund or ledger code. Amounts are integer minor units.

Statuses are normalised here so callers never see a provider's own vocabulary:

* payment: requires_payment | processing | paid | failed | cancelled | expired
* refund:  pending | succeeded | failed
"""
from dataclasses import dataclass
from datetime import datetime
from typing import Protocol


class TravelPaymentsUnavailable(Exception):
    """No travel payment provider is enabled (or it cannot be reached). Checkout must not proceed."""


class ProviderError(Exception):
    """A provider call failed. `status_code` is set for a definitive refusal (4xx); None / 5xx means the outcome is unknown."""

    def __init__(self, message: str, status_code: int | None = None):
        super().__init__(message)
        self.status_code = status_code


@dataclass(frozen=True)
class CheckoutSession:
    reference: str
    checkout_url: str | None


@dataclass(frozen=True)
class ProviderPayment:
    reference: str
    status: str
    amount_minor: int | None
    currency: str | None
    created_at: datetime | None = None
    attempt_failed: bool = False          # a previous attempt failed (a retry is allowed once the provider says nothing was collected)


@dataclass(frozen=True)
class ProviderRefund:
    id: str
    status: str
    amount_minor: int
    tag: str | None = None                # our own reference, stored with the refund so a lost response can be recognised later


class TravelPaymentProvider(Protocol):
    name: str

    def is_configured(self) -> bool: ...

    async def create_checkout(self, *, lead: dict, agency: dict, amount_minor: int, currency: str, description: str,
                              success_url: str | None, cancel_url: str | None) -> CheckoutSession: ...

    async def get_payment(self, reference: str) -> ProviderPayment | None: ...

    async def cancel_payment(self, reference: str) -> bool: ...

    async def list_refunds(self, reference: str) -> list[ProviderRefund]: ...

    async def create_refund(self, reference: str, amount_minor: int, original_minor: int, *, tag: str, idempotency_key: str) -> str: ...

    async def get_refund(self, refund_id: str) -> ProviderRefund: ...
