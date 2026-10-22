"""What is and is not verified about how a traveller's money can reach the airline and how commissions can be settled.

This is a statement of fact for the Super Admin, not a feature switch. Each line comes from Duffel's published documentation
(sources below, read 2026-10-21) or from this codebase; nothing here claims an account capability that has not been confirmed with
Duffel. Re-check the sources before relying on it: providers change terms."""
from app.config import settings

CHECKED_ON = "2026-10-21"

_DOCS = "https://duffel.com/docs/guides/collecting-and-making-payments"
_CARDS = "https://duffel.com/docs/guides/collecting-customer-card-payments"
_INTENTS = "https://duffel.com/docs/api/payment-intents"
_PAYMENTS = "https://duffel.com/payments"

OPTIONS = [
    {
        "id": "duffel_balance", "name": "Duffel Balance (cash)", "status": "available_to_us",
        "needs_prefunded_balance": True, "supports_our_markup": True, "duffel_collects_customer_payment": False,
        "summary": "The supplier is paid from a wallet funded by bank transfer. This is what the platform's flight ordering uses today (a `balance` payment on the order).",
        "implications": [
            "A funded balance must exist before an order is created, so working capital is needed in advance of the customer's money arriving.",
            "The customer's payment (our own card provider) and the supplier payment are two separate movements: the customer's money does not top up the balance automatically.",
            "Our markup is collected from the customer through our own provider and is attributed by our ledger; Duffel is not involved in splitting it.",
        ],
        "source": _DOCS,
    },
    {
        "id": "duffel_cards", "name": "Duffel Cards (pay by card)", "status": "requires_duffel_approval",
        "needs_prefunded_balance": False, "supports_our_markup": False, "duffel_collects_customer_payment": False,
        "summary": "A card pays the supplier directly; Duffel passes the card to the supplier and 'does not take part in the movement of funds'.",
        "implications": [
            "Duffel's documentation says the transaction cannot be marked up or discounted: the card payment must be the exact amount the supplier quoted.",
            "So the 3 % markup could not be part of this payment; collecting it would need a second, separate charge, which has its own legal and merchant-of-record implications.",
            "Approval from Duffel is required before building on it (their wording: 'This payment method requires approval to access').",
        ],
        "source": _DOCS + " and " + _CARDS,
    },
    {
        "id": "duffel_payments", "name": "Duffel Payments (customer card to Duffel balance, with markup)", "status": "closed_to_new_customers",
        "needs_prefunded_balance": False, "supports_our_markup": True, "duffel_collects_customer_payment": True,
        "summary": "Payment intents collect the customer's card, deduct processing fees, add the net to the balance, and any amount above the supplier cost is retained as markup.",
        "implications": [
            "This is the arrangement that would satisfy 'no prefunding, markup supported'. Duffel's documentation says: 'We are currently not accepting new customers on to this product.'",
            "An existing test-mode account must confirm live eligibility with its Duffel contact; whether this account has it is not established.",
            "Even here, splitting the markup between the agency and the platform would still be done by our ledger, not by Duffel.",
        ],
        "source": _INTENTS + " and " + _PAYMENTS,
    },
    {
        "id": "arc_bsp", "name": "ARC / BSP cash", "status": "requires_accreditation",
        "needs_prefunded_balance": False, "supports_our_markup": True, "duffel_collects_customer_payment": False,
        "summary": "Available only to ARC/IATA-accredited sellers, with each airline's agreement.",
        "implications": ["Needs travel-agent accreditation the business does not have today."],
        "source": _DOCS,
    },
    {
        "id": "own_processor_plus_balance", "name": "Our own card processor (Stripe adapter) plus a funded Duffel Balance", "status": "implemented_unverified",
        "needs_prefunded_balance": True, "supports_our_markup": True, "duffel_collects_customer_payment": False,
        "summary": "The customer pays through the provider adapter; the airline is paid from the Duffel balance; the ledger attributes the commissions. Implemented against Stripe's documented API and untested with live keys.",
        "implications": [
            "Needs the processor to accept travel reservations as a business model (a decision for the processor, not assumed here).",
            "Needs a funded Duffel balance, so it does not remove the prefunding requirement; it can reduce it by funding the balance from collected customer money, with a delay.",
        ],
        "source": "this codebase (platform/travel_payments)",
    },
]

HOTELS = {
    "status": "not_integrated",
    "summary": ("Hotel search runs on sample data because Duffel Stays is not enabled for this account (HTTP 403), and no Stays booking call exists in "
                "the platform. A paid hotel is confirmed by an agent by hand. Duffel's Stays documentation does not describe a markup or commission "
                "model, so supplier commission is recorded only when a person enters it, as estimated or actual, and is never counted as cash."),
    "source": "https://duffel.com/docs/api/overview/stays-key-concepts",
}

BLOCKERS = [
    "No verified arrangement lets the customer pay, the airline be paid without a prefunded balance, and the 3 % markup be collected and split. "
    "Duffel Payments (the one that would) is closed to new customers; Duffel Cards cannot carry a markup.",
    "Paddle cannot be used: its acceptable-use policy prohibits travel reservation services.",
    "Live checkout therefore stays disabled in production (TRAVEL_PAYMENT_PROVIDER=none) until a provider arrangement is chosen and "
    "TRAVEL_PAYMENTS_SETTLEMENT_VERIFIED is set deliberately.",
]

NEXT_STEPS = [
    "Ask Duffel in writing whether this account can use Duffel Payments (payment intents) for live mode, and what its payout and fee terms are.",
    "If not, decide between a funded Duffel Balance with our own card processor (needs working capital) and applying for Duffel Cards approval (no markup in that payment).",
    "Ask the card processor whether travel reservations are an accepted business model, and how settlement to the platform works.",
    "Decide how and when agencies are paid their commission (the platform ledger and settlements are built; the bank transfer itself is outside it).",
]


def statement() -> dict:
    provider = settings.travel_payment_provider
    return {
        "checked_on": CHECKED_ON,
        "options": OPTIONS,
        "hotels": HOTELS,
        "blockers": BLOCKERS,
        "next_steps": NEXT_STEPS,
        "current_configuration": {
            "travel_payment_provider": provider,
            "live_checkout_enabled": provider == "sandbox" or (provider != "none" and settings.travel_payments_settlement_verified),
            "sandbox": provider == "sandbox",
            "settlement_verified": settings.travel_payments_settlement_verified,
            "supplier_payment_method_in_code": "duffel_balance (a `balance` payment on each flight order; a prefunded balance is required)",
            "paddle_for_travel": False,
            "environment": settings.environment,
        },
    }
