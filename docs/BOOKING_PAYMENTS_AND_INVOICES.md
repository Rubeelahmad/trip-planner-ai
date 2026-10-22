# Bookings, invoices and refunds

The booking record, invoices and credit notes, the tables, and the refund workflow. Pricing and earnings are in [COMMISSIONS_AND_EARNINGS.md](COMMISSIONS_AND_EARNINGS.md); how money is collected and what is and is not verified with Duffel is in [TRAVEL_PAYMENT_ARCHITECTURE.md](TRAVEL_PAYMENT_ARCHITECTURE.md); payment links, reconciliation and the refund engine are in [PAYMENTS_AND_REFUNDS.md](PAYMENTS_AND_REFUNDS.md).

**Paddle is not used for travel.** Its acceptable-use policy prohibits travel reservation services. Traveller payments and refunds go through the travel payment provider adapter (`none` by default, a `sandbox` for development, a Stripe adapter not yet verified live). Live checkout stays disabled until a provider arrangement is chosen and `TRAVEL_PAYMENTS_SETTLEMENT_VERIFIED` is set.

## The booking record

`bookings` (one row per booking attempt) is the unified record, created when checkout starts (`booking_records.record_checkout`) with the exact quote the customer was shown, and kept in step by `booking_records.sync_booking`. `sync_booking` is idempotent and is called from checkout, after a payment is applied, on every refund step, by the reconciler, and when a customer looks a booking up. A start-up task and the reconciler also back-fill rows and invoices for older payments.

Three statuses, never merged:

| Status | Values |
|---|---|
| `payment_status` | `awaiting_payment`, `processing`, `succeeded`, `failed`, `expired` |
| `supplier_status` | `pending`, `confirmed`, `failed`, `on_hold`, `cancelled`, `manual_review` |
| `refund_status` | `none`, `requested`, `under_review`, `approved`, `processing`, `partially_refunded`, `refunded`, `rejected`, `failed` |

A paid booking whose ticket could not be issued is `succeeded` + `failed`. A paid hotel is `succeeded` + `manual_review` until an agent confirms it. `payment_status` never goes back from `succeeded`.

Each booking has a unique public reference (`PTT-` + 8 characters without 0/O/1/I), the provider's payment reference (`payment_reference`), the provider name (`payment_provider`), the supplier reference, the channel (`main_site`, `agency_site`, `whatsapp`, `dashboard`), the owning agency (the platform's own agency for the main site, which needs no slug), the price snapshot including the commission policy id, `paid_minor` and `refunded_minor`. Combined flight + hotel is **not** one order: flight and hotel are two checkouts; the WhatsApp package link is recorded as one `combined` booking with a single amount.

## Invoices and credit notes

* An **invoice** (`INV-YYYY-000001`) is issued exactly once when a payment succeeds (a partial unique index decides a race). It is a snapshot (seller, customer, booking, itemised lines, totals, payment references, terms) and is never edited. Lines: supplier price, agency service fee, platform service fee, taxes, payment processing fee (zero lines are left out).
* A refund adds a **credit note** (`CN-YYYY-000001`, once per refund) with the commissions and tax reversed in the refunded proportion, and moves the invoice to `partially_refunded` or `refunded`. The original invoice stays as issued.
* Numbers come from database sequences: unique, and a lost race may skip a number (gap-tolerant, never duplicated).
* The **PDF** (`invoice_pdf.py`, reportlab) is drawn only from the snapshot: brand band, billed-to, booking details, itemised table (header repeats on each page), total, payment/refund facts, terms, "Page x of y" footer.
* **Access is by short-lived signed link only** (HMAC JWT, 15 minutes, one invoice, one purpose). Agencies and Super Admin mint one with `POST /booking-invoices/{id}/link`; a customer with the booking's email uses `POST /api/public/booking-invoices/link`. The PDF is `Cache-Control: no-store`, `noindex`, and may be framed only by our own web app. `?download=1` serves it as an attachment.
* The payment receipt email carries the order number, the invoice number and a link to the page where the customer opens the PDF or asks for a refund.

## Bookings and invoices tables

Agency: `GET /api/agency/bookings-table`, `GET /api/agency/booking-invoices`. Super Admin: `GET /api/admin/bookings-table` (all agencies; adds channel, supplier, provider, outstanding amount, agency and platform earned, settlement status, net revenue, the quote snapshot and hotel supplier commission), `GET /api/admin/booking-invoices`. Search (reference, customer, email, payment reference, supplier reference, invoice number), filters (payment / supplier / refund / settlement status, product, supplier, channel, dates, agency), whitelisted sort and pagination. An agency's id comes from its signed-in user, never the request; another agency's booking is a 404. Columns include booking reference, customer, product, dates, supplier reference, the three statuses, supplier subtotal, `AGY-C %` and amount, `PLT-C %` and amount, taxes, fees, total, paid, refunded, agency earned, settlement, invoice number, payment reference, created date, and a PDF action. The older leads-based booking log is still reachable as a tab.

## Refunds

**Super Admin approval is mandatory and exclusive.** An agency can submit a request for a customer, see it and reply with information; it cannot approve, reject or release money. A customer can ask on the Request a refund page, or through customer service or the agency (who submit on their behalf).

```
requested -> under_review -> (needs_info -> under_review) -> approved -> processing -> succeeded
                         \-> rejected                                         \-> failed -> (retry) -> approved
```

Cancellation eligibility, supplier cancellation, refund approval, refund submission, provider status, completion, commission reversal and supplier-commission adjustment are separate steps:

1. **Request.** The server checks the payment was collected and how much is still refundable. Every request gets a review deadline (`REFUND_REVIEW_HOURS`, default 24), told to the customer; requests past it are flagged.
2. **Review.** Super Admin can ask the airline for its cancellation quote (`POST /api/admin/customer-refunds/{id}/supplier-quote`): a preview, nothing is cancelled. The suggested customer refund is the same share of the total paid as the airline's refund is of its price.
3. **Approval** needs `confirm=true`. For a live airline order, approval **cancels the airline order itself** (quote, then confirm) and only the caller that won the approval claim does it; if the airline refuses, the approval is undone (back to under review) and nothing is refunded. A person can instead say it was already cancelled elsewhere (`supplier_cancellation_done`), which is the only way for a hotel. With no amount given, the default is the airline-based suggestion, never more than was asked.
4. **Execution** is atomic and idempotent (see [PAYMENTS_AND_REFUNDS.md](PAYMENTS_AND_REFUNDS.md)): one open request per payment, the refund carries our reference as its tag and idempotency key, a refund the provider already holds is adopted rather than created again, and "succeeded" is recorded only when the provider says so. The money goes to the original payment method only, through the provider that collected it.
5. **If the payment refund fails after the airline was cancelled** the request is `failed` with the supplier cancellation kept as confirmed: a recoverable exception. Super Admin retries it (`retry`): same approved amount, no second airline cancellation.

   **Payments collected through Paddle before travel moved off it** (references `txn_...`, `payment_collected_by = platform_paddle`) can no longer be refunded by the platform: the adapter only drives `sandbox` and `stripe`. Such a refund fails immediately (no retry loop, `attempts` stays 0) with a message saying to refund it in the Paddle dashboard. `retry` is refused for it (409) because it can never succeed. After refunding in Paddle, Super Admin uses **Mark as refunded manually** (`mark_refunded`, with the Paddle adjustment id as the reference, allowed from `failed`, `approved` or `processing`): nothing is sent to any provider, but the refund completes exactly as a confirmed one (credit note, earnings reversal, booking status, notifications) and is audited as `marked_refunded_manually`. The amount cannot exceed what is still refundable.
6. **On success:** the earnings are reversed proportionally (`earnings_ledger`), a credit note is issued, the booking's refund status and refunded amount and the invoice status are updated, and the reconciliation case is resolved.
7. **If a provider webhook is delayed** the reconciler reads the refund's real status and never issues a second one.

The published refund policy is `refund_policy.py`, served at `GET /api/public/refund-policy` and shown on `/booking-refund-policy` (the older `/refund-policy` page is the agency subscription refund policy); its summary appears in the refund form and the invoice terms. The agency's old "Cancel booking" action now only **requests** a cancellation and refund; it no longer cancels or refunds on its own.

### Who is told what

| Step | Customer | Agency | Super Admin |
|---|---|---|---|
| Request received | email (+ WhatsApp if in window): "update within 24 h" | email + live toast | email, Operations queue |
| Under review | email | email | |
| Needs information | email | email (reply from the dashboard) | |
| Agency replies | | | email |
| Approved / processing | email | email | |
| Completed | email, credit note | email | |
| Declined | email with the reason | email | |
| Failed | email | email | email, Operations queue |

Each step is sent once (`agency_notice_log` claims). Booking steps for Super Admin (paid, supplier confirmed, supplier failed, needs confirmation) are emailed once per booking and step. Super Admin has no live WebSocket channel: email plus the Operations queue and the Customer refunds page.

## Edge cases

Handled: a stale or wrong hotel price (server re-reads the offer; 409 with the new price); a flight price that moved (409, customer confirms); a commission policy changed while a customer pays (the quote and order keep their rates); an invalid configuration (`PricingError`, 409); paid but the ticket failed (reconciliation case, honest messages, refund is a request for Super Admin); duplicate or replayed webhooks (deduplicated by event id, a late failure never downgrades a paid booking); duplicate supplier booking attempts (one airline order however many events); a payment short of the quote or in another currency (never ticketed, flagged); two refund approvals or requests at once (exactly one wins); a provider timeout during a refund (stays processing, re-checked by tag, never created twice); a refund larger than what is left; partial refunds; a card dispute (opens a `payment_dispute` case, audited, Super Admin emailed once, never auto-answered or auto-refunded); an invoice before payment (none); two processes issuing one invoice (a unique index); a leaked invoice link (expires in 15 minutes, one invoice); probing for other people's bookings (identical 404, rate-limited); a payment collected with no callback (the reconciler applies it); a settlement requested twice (one).

Not handled: combined flight + hotel in one order with per-component partial failure; automatic re-quote or rebook of a paid-but-unticketed flight; hotel cancellation with the supplier (by hand); supplier penalties beyond the airline's own quote; chargeback outcomes after the case is opened; agency bank payouts (settlements record them); customer screens in Arabic.

## Configuration

| Setting | Default | Meaning |
|---|---|---|
| `TRAVEL_PAYMENT_PROVIDER` | `none` | `none`, `sandbox` (not in production) or `stripe` |
| `TRAVEL_PAYMENTS_SETTLEMENT_VERIFIED` | false | required for a real provider in production |
| `COMMISSION_MAX_BPS` | 1000 | the highest single rate the engine accepts |
| `BOOKING_TAX_BPS`, `BOOKING_PAYMENT_FEE_BPS`, `BOOKING_PAYMENT_FEE_FIXED_MINOR` | 0 | disclosed tax and fee |
| `REFUND_REVIEW_HOURS` | 24 | review deadline promised to the customer |
| `QUOTE_TTL_MINUTES` | 30 | quote validity |
| `EARNINGS_HOTEL_AFTER_CHECKOUT` | true | hotel earnings payable only after the stay |
| `SUPER_ADMIN_EMAIL` | empty | recipient of Super Admin booking, refund and dispute emails |

## Security notes

Tenancy: agency id from the user's DB row or key; every list and detail query is scoped; another agency's id is a 404. Money: prices come from the server's revalidated supplier price and the commission policy; the card is charged the stored total; the invoice is drawn from the stored snapshot. Refunds: only Super Admin approves; explicit, audited (`financial_audit_events`) and idempotent. Invoices: signed, expiring, single-purpose links, `no-store`. Commissions: only Super Admin, validated in the API and the engine, audited, effective-dated, never retroactive. Customer lookups: email must match; identical errors for unknown and mismatched; rate-limited per IP.

## Tests

`test_booking_pricing.py` (formula, caps, rounding, bases, zero- and three-decimal currencies), `test_commission_policy_db.py` (defaults, only Super Admin, effective dating, audit, exemptions, base), `test_earnings_db.py` (accrual, eligibility, reversal, settlements, scoping, reconciliation, concurrency), `test_bookings_invoices_db.py` (records and statuses, invoices, credit notes, signed links, tables, hotel price), `test_travel_payments_db.py` (the sandbox provider end to end, duplicate and delayed events, amount guards, attribution, Paddle isolation, the arrangement and live gate), and `test_booking_payments_safety_db.py` (links, reconciliation, the refund engine, supplier cancellation, retry, webhooks). All offline except Postgres.
