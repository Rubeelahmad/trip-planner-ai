# Travel payment architecture

How a traveller's money is collected, how the airline is paid, and why live checkout is switched off until a decision is made. Read [COMMISSIONS_AND_EARNINGS.md](COMMISSIONS_AND_EARNINGS.md) for the markup and earnings, and [PAYMENTS_AND_REFUNDS.md](PAYMENTS_AND_REFUNDS.md) for payment links, reconciliation and the refund engine.

## The short version

1. **Paddle is not used for travel.** Its acceptable-use policy lists "Travel Services, including but not limited to reservation services" as a prohibited product. Paddle stays on agency software billing (plans and credit packs) only. No flight, hotel, combined booking, cancellation or travel refund touches Paddle.
2. **There is no verified arrangement yet** that lets a customer pay, the airline be paid **without a prefunded Duffel balance**, and the 3 % markup be collected and split. The platform therefore ships with live travel checkout **disabled** (`TRAVEL_PAYMENT_PROVIDER=none`) and a refusal to start in production with a real provider until `TRAVEL_PAYMENTS_SETTLEMENT_VERIFIED=true` is set on purpose.
3. Everything that does not depend on that decision is built: a provider-independent payment adapter, a sandbox provider for development and tests, a Stripe adapter (unverified with live keys), the centralised pricing and commission policy, the earnings ledger and settlements, invoices and credit notes, Super Admin refund approval with the airline's cancellation quote, and reconciliation.

## What Duffel actually supports (read 2026-10-21)

Sources are Duffel's published documentation. Nothing here has been confirmed with Duffel for this particular account; ask them before relying on it. The same table is served to Super Admin by `GET /api/admin/finance/arrangement` and shown in Finance > Payment arrangement.

| Option | Prefunded balance needed | Our markup in the payment | Who moves the customer's money | Availability |
|---|---|---|---|---|
| **Duffel Balance (cash)** | **Yes**: funded by bank transfer | Yes, but collected separately by us | Our own card processor; Duffel debits the balance | Available; what the code uses today (`payments: balance` on each order) |
| **Duffel Cards** (pay by card) | No | **No**: "You cannot markup or discount the transaction as card payments must be for the exact amount quoted by the travel supplier" | The card pays the supplier; Duffel "does not take part in the movement of funds" | Requires Duffel's approval |
| **Duffel Payments** (payment intents: customer card, fees deducted, net added to the balance, excess kept as markup) | No (the customer funds the balance) | Yes | Duffel | **"We are currently not accepting new customers on to this product."** Existing test-mode accounts must confirm live eligibility with their Duffel contact |
| **ARC / BSP cash** | No | Yes | Airline settlement | Needs ARC/IATA accreditation and each airline's agreement |
| **Our own processor (Stripe adapter) + funded Duffel balance** | **Yes** | Yes | Our processor | Implemented, unverified; needs the processor to accept travel reservations |

Hotels: Duffel Stays is not enabled for this account (HTTP 403), search runs on sample data, and no Stays booking call exists in the platform. A paid hotel is confirmed by an agent by hand. Duffel's Stays documentation does not describe a markup or commission model.

### The consequence

- Duffel Payments would satisfy "no prefunding, markup supported" but is closed to new customers.
- Duffel Cards avoids prefunding but cannot carry a markup, so the 3 % would need a second, separate charge with its own legal and merchant-of-record implications.
- Anything else needs a funded Duffel balance, i.e. working capital before the customer's money arrives.

So the honest status is: **the complete flow (customer pays, airline paid without a prefunded balance, agency 1.8 % and platform 1.2 % attributed and settled) is not available on any verified arrangement.** The code does not pretend otherwise: it does not invent API fields, never marks a commission paid when no money was received, and keeps live checkout disabled.

### Next steps (for the business, not code)

1. Ask Duffel in writing whether this account can use Duffel Payments in live mode, and for its fee and payout terms.
2. If not, choose between a funded balance with our own card processor (needs working capital) and applying for Duffel Cards approval (no markup in that payment).
3. Ask the card processor whether travel reservations are an accepted business model and how settlement to the platform works.
4. Decide when and how agencies are paid their commission (the ledger and settlements are built; the bank transfer itself is outside the system).

## The adapter

`app/platform/travel_payments/` is the only place a traveller's money is created, read or refunded. Callers use `travel_payments.service` and never a provider SDK.

| Method | Purpose |
|---|---|
| `create_checkout` | Start a payment; returns a provider reference and (if the provider has one) a hosted checkout URL |
| `get_payment` | The authoritative state: `requires_payment`, `processing`, `paid`, `failed`, `cancelled`, `expired` |
| `cancel_payment` | Best-effort cancel of an unpaid payment |
| `list_refunds`, `create_refund`, `get_refund` | Refunds, tagged with our reference and sent with an idempotency key; statuses `pending`, `succeeded`, `failed` |

Providers (`TRAVEL_PAYMENT_PROVIDER`):

| Value | Meaning |
|---|---|
| `none` (default) | No online travel checkout. Booking endpoints answer 409 "Online booking isn't set up for this agency yet." |
| `sandbox` | A database-backed test provider (`sandbox_payments`, `sandbox_refunds`). Development and tests only; **refused when `ENVIRONMENT=production`**. A test payment is completed on the `/pay` page (`POST /api/public/sandbox/pay`, authorised by the payment link's own token) |
| `stripe` | Stripe Checkout, PaymentIntent refunds with idempotency keys, dispute events. Written against Stripe's documented API; **not verified with live keys**. In production it needs `TRAVEL_PAYMENTS_SETTLEMENT_VERIFIED=true` |

A refund goes back through the provider that collected the payment (`bookings.payment_provider`), even if the configured provider changed since.

### Flow

```
customer picks a fare/hotel -> server re-checks the supplier price -> quote from the commission policy (snapshotted)
 -> adapter.create_checkout -> secure /pay?t=<token> page (server decides: ready / processing / paid / expired / ...)
 -> provider hosted page (or the sandbox test panel) -> provider webhook or the reconciler applies the payment (idempotent)
 -> flight: Duffel order from the balance, supplier status confirmed / failed; hotel: an agent confirms
 -> invoice issued, earnings accrued
```

Payment, supplier booking and refund are separate states ([BOOKING_PAYMENTS_AND_INVOICES.md](BOOKING_PAYMENTS_AND_INVOICES.md#the-booking-record)). A browser success redirect is never evidence of payment: the server asks the provider, or waits for its verified webhook.

### Paddle, classified

| Use | Classification | Status |
|---|---|---|
| Plan subscriptions and credit packs (`paddle_gateway.create_transaction`, `routers/paddle_webhook.py` invoice events, `routers/agency.py` billing, admin invoices and refunds, `lib/paddle.ts`, the agency Billing page) | Software billing | **Kept** |
| Traveller checkout, payment application, refund execution, payment links, reconciliation | Travel | **Removed**: `paddle_gateway` has no travel functions; a travel event that still arrives from Paddle is logged and ignored (never applied to a booking); a test scans every travel module for `paddle_gateway` |

## Security

* Webhooks are signature-verified, de-duplicated by event id (`provider_events`), retried on failure and visible to operators.
* Payment links are random 256-bit tokens stored as hashes, expiring, single-purpose, bound to one payment, agency and lead.
* Refunds need Super Admin approval; execution is atomic and idempotent (idempotency key = the refund reference); a provider timeout never creates a second refund.
* The sandbox cannot run in production (settings validation at start-up) and its pay endpoint returns 404 unless the sandbox is the configured provider.
* A real provider is refused in production until `TRAVEL_PAYMENTS_SETTLEMENT_VERIFIED=true`.
* No card data is handled or stored; providers collect it on their own pages.
* The supplier funding dependency (a prefunded Duffel balance) is declared in `arrangement.py` and the Finance page, not assumed away. If the balance is empty the Duffel order fails and the booking follows the normal "paid, supplier failed" path (reconciliation case, refund request).

## Configuration

| Variable | Default | Meaning |
|---|---|---|
| `TRAVEL_PAYMENT_PROVIDER` | `none` | `none`, `sandbox` or `stripe` |
| `TRAVEL_PAYMENTS_SETTLEMENT_VERIFIED` | `false` | Required for any real provider in production |
| `ALLOW_STRIPE`, `STRIPE_SECRET_KEY`, `STRIPE_WEBHOOK_SECRET` | off | Needed for the `stripe` provider |
| `PAYMENT_LINK_TTL_MINUTES`, `PAYMENT_RECONCILE_INTERVAL_SECONDS` | 1440, 120 | See [PAYMENTS_AND_REFUNDS.md](PAYMENTS_AND_REFUNDS.md) |
| `PADDLE_*` | | Agency software billing only |

## Not built

* A Duffel Stays booking call (hotels are confirmed by hand).
* A low-balance alert or balance read for the Duffel wallet (the platform does not read the balance; an empty balance surfaces as a failed order).
* Duffel Payments / Duffel Cards integration (not available to us on verified terms).
* Automatic supplier commission import for hotels (entered by Super Admin as estimated or actual).
* A Stripe flow verified with live keys, and Stripe dispute outcomes after the case is opened.
