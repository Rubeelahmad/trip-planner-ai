# Platform fees, pricing and earnings

> **Current model (pricing v5, 2026-11-08).** The traveller pays the supplier price + the agency's markup (set per agency by the Super Admin, default 0 %) + Plan To Travel's platform fee (default 3 %, per agency and product). The markup is the agency's earning, paid out through settlements; the fee is Plan To Travel's revenue and is **never refunded**: a cancellation returns the supplier's refund and the markup in proportion (`pricing.cancellation_breakdown`). Direct main-website bookings carry the fee and no agency. The tables below describe the first platform-fee model (the agency owes the fee, not added to the price), which applies to bookings priced with calc version 4; version 5 bookings are described here. Older commission records stay as legacy history.

## The two scenarios

| | Agency booking (agency site, WhatsApp, embed) | Direct booking (main website) |
|---|---|---|
| Who the booking belongs to | the agency | the platform-owned agency (`agencies.is_platform_owned`), visible to Super Admin only |
| What the traveller pays | the supplier price (taxes included); no platform amount is added. What the agency charges its own customer is the agency's business and is not modelled | supplier price + the **direct markup** (default 3 %) |
| What Plan To Travel earns | the **platform fee**: fee base x the agency's rate for that product (default 3 %) | the direct markup |
| Who owes it | the agency, accrued in the ledger as `kind = platform_fee` | the traveller already paid it inside the price |
| Agency commission | none | none |

The fee base is the supplier's quoted total, taxes included (`supplier_total`), unless a rate's `commission_base` says `supplier_base_excl_tax` and the supplier itemised its tax (otherwise the whole total is used). Decided with the owner: the fee base is the supplier total; a partial or full refund reverses the fee in proportion to the refunded share of what was paid; a booking the supplier failed or cancelled earns no fee (the accrual is taken back by a new negative row).

## Configuration (Super Admin only)

`commission_policies` is still the one table, append-only and effective-dated, now with a `model` column: `platform_fee` (what an agency owes), `direct_markup` (the main-website markup) or `legacy` (history, never resolved for a new quote). `agency_bps` is always 0 on a new row. The schema seeds a global 3 % platform fee and a global 3 % direct markup. A rate for one agency (and product) beats the global default; a change is a new row that cannot start in the past, so a booking keeps the rate it was quoted at (its snapshot is `bookings.platform_fee_bps / platform_fee_minor / platform_fee_base_minor`, plus `policy_id`). Changing the global default never touches a custom rate. Every create and end is written to `admin_audit_log` (`commission_policy.create` / `.end`, with the model and reason), and the policy row records who set it and when.

Screens: Super Admin, Billing, **Platform fees** (`/admin/commissions`): revenue, defaults, what each agency owes, the rate tables per model, and "Record agency payment". Agency: **Platform fees** (`/agency/platform-fees`), read-only: its rates, charged / reversed / paid / outstanding per currency, monthly and yearly totals, payments received, every fee transaction with its booking reference, and a CSV statement.

## What an agency owes

`earnings_ledger` rows with `kind = 'platform_fee'` are the charge (accrual when the payment succeeds; reversal on a refund or an unconfirmed supplier). What an agency has paid is `platform_receipts` rows with an `agency_id` (Super Admin records them against the bank statement). Outstanding = accrued - reversed - paid. These are ledger figures, not a bank balance, and there is no automatic collection: how the agency pays (invoice, bank transfer) is an operational arrangement, and nothing here moves money.

## Legacy: the agency-commission model


The markup on a booking, who sets it, how it is stored, and how it turns into earnings and settlements. Payment mechanics are in [TRAVEL_PAYMENT_ARCHITECTURE.md](TRAVEL_PAYMENT_ARCHITECTURE.md).

## The rule

* The markup is one **centralised policy**. Default: **agency 1.8 % + platform 1.2 % = a combined 3.0 %**, for every agency and both flights and hotels. It is one markup split in two, never 3 % plus 3 %.
* **Only a Super Admin** can create or end a policy (`require_super_admin` on the server; the UI is never the control). An agency cannot select, edit or override a rate and has no endpoint to try: `PUT/POST/PATCH/DELETE /api/agency/commissions` do not exist, and `agency_commission_bps` or similar sent to the settings endpoint is ignored. An agency sees its rates read-only on Settings and Earnings.
* A booking **snapshots** the policy id, both rates, the commission base and the amounts when it is quoted. Changing the policy never touches an existing booking, its invoice or its earnings.

## The commission policy

Table `commission_policies`. A policy is never edited: a change is a new row, its id is the policy version, so the table is its own history. Each change also writes `admin_audit_log` (`commission_policy.create` / `.end`).

| Field | Meaning |
|---|---|
| `agency_id` | One agency, or NULL for everyone |
| `product` | `flight`, `hotel` or `all` |
| `agency_bps`, `platform_bps` | Rates in basis points (180 = 1.8 %); each 0 to `COMMISSION_MAX_BPS` (default 1000 = 10 %) |
| `commission_base` | `supplier_total` (the supplier's quoted total) or `supplier_base_excl_tax` (base fare without the supplier's own taxes, used only when the supplier itemises its tax; otherwise the total is the base) |
| `is_exemption` | A special rule for one agency (for example a reduced rate) |
| `effective_from`, `effective_to` | When it applies. Never in the past: there are no retroactive changes |
| `reason` | Required |
| `created_by`, `status` | Who; `active` or `cancelled` |

Which policy applies, for an agency and a product at a moment in time: a policy for that agency beats one for everyone; a policy for that product beats one for `all`; then the latest `effective_from`, then the highest id. Cancelled, not-yet-effective and ended policies are ignored. The schema seeds the first global policy (180 / 120). The last global policy in force cannot be ended without a replacement.

API (Super Admin): `GET/POST /api/admin/commission-policies`, `POST .../{id}/end`, `GET .../effective?agency_id=&product=`. Agency: `GET /api/agency/commissions` (current rates per product and the history, `editable: false`).

## The price

All arithmetic is in `app/platform/pricing.py` (Decimal, integer minor units, half-up rounding, versioned `CALC_VERSION`), and nothing else calculates a price. The frontend only displays the server's figures.

```
supplier price                 revalidated with Duffel / the hotel provider on the server (taxes the supplier includes are inside it)
+ agency commission            commission base x agency rate
+ platform commission          commission base x platform rate
= subtotal
+ tax                          subtotal x BOOKING_TAX_BPS      (default 0, a configured pass-through)
+ payment processing fee       disclosed, grossed up           (default 0)
= total                        what the customer is charged
```

Worked example (a test): supplier 1000.00, base = total, agency 1.8 % = 18.00, platform 1.2 % = 12.00, total markup 30.00, selling price 1030.00. With a policy base that excludes a 200.00 supplier tax: 3 % of 800.00 = 24.00. Taxes the supplier already includes are never added again. Zero-decimal (JPY) and three-decimal (KWD) currencies are handled.

Every quote stores a snapshot (`bookings.pricing` and typed columns): supplier price, supplier tax, commission base and base amount, both rates and amounts, tax, fee, total, currency, `policy_id`, `calc_version`, quote created and expiry time, the supplier offer reference and the validation status (`revalidated`). The supplier price is re-read on the server before payment; if it moved beyond `BOOKING_PRICE_TOLERANCE_BPS` the server answers 409 with the new customer price and the customer must confirm before being charged. An invalid configuration raises `PricingError` (HTTP 409): checkout stops.

Not computed here: Paddle-style merchant-of-record tax, supplier-specific commissionability beyond the two bases, discounts (no discount feature exists).

## Earnings

Table `earnings_ledger` is append-only. Three different things, kept apart (**a ledger balance is not a bank balance**):

| Term | Meaning |
|---|---|
| **accrued** | What the policy says a booking earned, written once when its payment succeeds (an accrual per beneficiary: the agency and the platform) |
| **pending** | Accrued but not payable yet |
| **payable** | Accrued, eligible and not yet in a settlement |
| **paid** | In a settlement that Super Admin marked paid with an external payment reference |
| **reversed** | A refund completed: a negative row in the refunded proportion |

**Eligibility** (`earnings.is_eligible`): the payment succeeded, the supplier status is `confirmed` (flights: ticketed), no refund is open (`requested` to `processing`), no card dispute is open, and for hotels (`EARNINGS_HOTEL_AFTER_CHECKOUT`, default true) the stay has finished (`details.check_out` has passed; no usable date means not payable until a person confirms it). A reversal of an already-settled accrual is payable straight away: it reduces the next payout.

**Platform commission** is recognised as revenue only when Super Admin records money actually received (`platform_receipts`, against a bank statement). Finance shows **expected** (accrued less reversed) next to **received**, as different numbers.

**The platform's own agency** (the main website) is priced by the same policy, so its customers pay the same 3 %; both halves are the platform's own revenue and it has nothing to settle with itself (`create_settlement` refuses it).

### Settlements (Super Admin only)

1. `POST /api/admin/finance/settlements {agency_id, currency}` gathers everything payable in that currency into a **draft** and locks those ledger rows to it. Nothing is paid. Concurrent requests create one settlement (advisory lock).
2. `POST .../{id}/paid {reference}` records the external payment reference. Only then are the earnings **paid**. Agencies cannot do this.
3. `POST .../{id}/cancel` releases a draft. A paid settlement cannot be undone.

Each step writes `admin_audit_log`. The bank transfer itself happens outside the system.

### Refund and commission reversal policy

* A completed refund reverses each beneficiary's accrual in the refunded proportion: `reversal = accrual x refunded / paid` (half-up), never more than what remains of the accrual, once per refund and beneficiary (idempotency key `reversal:{refund}:{beneficiary}`).
* The customer refund itself follows the airline: Super Admin asks the airline for its cancellation quote (`POST /api/admin/customer-refunds/{id}/supplier-quote`), and the suggested customer refund is the same share of the total paid as the airline's refund is of its price (so commissions, tax and fee come back in proportion). Super Admin can set a different amount. The payment processor's own fee is not recovered unless the provider returns it.
* This is a stated policy, not a universal rule: confirm it against the commercial agreements.

## Hotels

Hotel supplier commission is tracked separately from our markup: `bookings.supplier_commission_estimated_minor` (an expectation, never counted as cash) and `supplier_commission_actual_minor` (what the supplier confirmed it pays), entered by Super Admin (`PUT /api/admin/finance/bookings/{id}/supplier-commission`, audited). It never enters the markup ledger. Duffel Stays is not enabled for the account, so hotel prices are sample data and a paid hotel is confirmed by an agent by hand.

## Views

* **Agency** (read-only, own data): `GET /api/agency/earnings` (rates, booking value, per-currency figures), `/entries` (booking-level, filter by status), `/settlements`, `/statement.csv`. The bookings table shows its own earned amount and settlement status. No write endpoint exists.
* **Super Admin**: `GET /api/admin/finance/overview`, `/entries`, `/settlements`, `/reconciliation`, `/arrangement`, `/agencies`; the bookings table with agency, channel, supplier, provider, supplier cost, collected, refunded, outstanding, agency earned, platform earned, net revenue, settlement status; filters for agency, channel, product, supplier, dates, booking status, payment status, settlement status.
* **Reconciliation** (`reconciliation.py`, read-only: it reports and never edits a record): paid without an invoice; commission without an accrual; accrual different from the snapshot; refunded amount different from completed refunds; a refund completed without a reversal; refunded more than paid; paid but the supplier failed with no refund; a refund processing for over 48 hours or past its review deadline; an open card dispute; a settlement left in draft for over 14 days; collected less than the total.

## Existing data

Before this model, an agency chose a 0-3 % markup and the platform fee was carved out of it. Those values were not migrated: every booking from now on uses the policy. Orders created before the itemised model are read from their order row (the old platform fee, carved from the markup, is split back out so the components still add up) and keep their original figures. The columns `agencies.agency_commission_bps`, `platform_commission_bps` and the table `commission_history` are legacy and no longer read.

## Not built

Agency payouts by bank (settlements record them; they do not send money), tax filing, discounts, per-supplier commissionability rules, supplier-commission import, automatic chargeback outcomes.
