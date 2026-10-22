# Booking payments, reconciliation and Super Admin-approved refunds

> **Update (2026-10-21): Paddle is no longer a travel payment provider.** Its acceptable-use policy prohibits travel reservation services. Everything below that says "the payment provider" goes through the provider adapter (`app/platform/travel_payments`, see [TRAVEL_PAYMENT_ARCHITECTURE.md](TRAVEL_PAYMENT_ARCHITECTURE.md)); the first section, "Confirmed root causes", is the incident record from when Paddle was the provider and keeps its original wording. The database column that held the provider's reference is now `payment_reference` (it was `paddle_transaction_id`). Payments are verified by the provider's own API or webhook (Stripe's, for the Stripe adapter) and deduplicated in `provider_events`.
>
> **Update (2026-10-29):** refund approval is now exclusive to the Super Admin; an agency can submit a request, view it and reply, but not approve or reject it. Wherever this page says the agency decides, read Super Admin. The refund states gained `under_review`, requests carry a 24-hour review deadline, and a successful refund issues a credit note. See [BOOKING_PAYMENTS_AND_INVOICES.md](BOOKING_PAYMENTS_AND_INVOICES.md#refunds).

How a customer's booking payment is kept safe, correct and recoverable. Written after a live incident (a customer paid, the screen stuck, an email said "payment received" while the dashboard said "failed"), and after a review of the whole payment, WhatsApp-sync and refund path. See also [SECURITY.md](SECURITY.md), [DATABASE_SCHEMA.md](DATABASE_SCHEMA.md#booking-payments-and-refunds), [API_REFERENCE.md](API_REFERENCE.md#booking-payments-refunds-and-operations) and [CREDITS_AND_PRICING.md](CREDITS_AND_PRICING.md) (which covers *agency* billing, a different flow).

Contents: [Findings](#confirmed-root-causes) · [Three separate states](#three-separate-states) · [Payment links](#payment-links) · [Webhooks and reconciliation](#webhooks-and-reconciliation) · [Refunds](#refunds) · [Accounting](#commission-and-accounting) · [WhatsApp sync](#whatsapp-dashboard-sync) · [Tenancy and security](#tenancy-and-security) · [Configuration](#configuration) · [Runbook: agency staff](#runbook-agency-staff) · [Runbook: Super Admin](#runbook-super-admin) · [Limits](#known-limits-and-decisions-needed)

## Confirmed root causes

| Symptom | Cause (confirmed in code and data) | Fix |
|---|---|---|
| Customer paid, the "confirming" screen never finished | The checkout overlay reports completion when Paddle's transaction is `paid`; the sync only accepted `completed`, so it did nothing and the booking stayed pending. The confirmation card was a global overlay that survived the page change | Both statuses count; `/bookings/status` and the pay-link check ask Paddle directly; the card closes on navigation |
| Email "payment received, booking confirmed" while the dashboard said failed | The payment email was sent the moment money cleared and always said "your booking is confirmed", before (and regardless of) airline ticketing. The WhatsApp message said "your trip is booked" too | Messages and the email follow the real outcome (booked / ticketing failed / hotel to confirm); one receipt per payment (de-duplicated) |
| Money collected, no ticket | The Duffel offer expired (`offer_no_longer_available`) between the WhatsApp quote and payment | The case is queued for a person; nothing is refunded or re-ordered automatically (see below) |
| Messages visible in WhatsApp but not in the dashboard window | The window was built from the AI **transcript** (`messages`). Everything the bot sent that was not an AI turn (menus, trip-style lists, PDFs, payment notices, feedback requests, nudges, template messages) was never recorded: 35 messages sent in a day, 24 transcript rows, not 1:1 | Every send through the gateway is recorded (`whatsapp_outbound`: kind, text, wamid) and the window is built from what was actually sent |
| `/pay?txn=…` opened Paddle for anyone holding the id | No server check: no expiry, no state, no tenant check, no protection against paying again | Tokenised links and a server-decided state (below) |

Inbound WhatsApp handling was already sound: signature verification, a durable inbox keyed by Meta's message id, one worker per conversation, replay of unfinished messages. It was left as is.

## Three separate states

Payment, supplier booking and refund are different facts and are never merged into one status.

**Payment** (what the payment provider collected). Authority: the provider's payment, read server to server (or a verified webhook). Never a browser redirect or an email.

| Provider status (normalised) | Customer sees | Notes |
|---|---|---|
| `requires_payment` | Ready to pay | Opens checkout only if the link is live |
| `processing` | Being verified | A second checkout is **not** opened |
| `paid` | Paid | Applied once, idempotently |
| `requires_payment` after a failed attempt (`attempt_failed`) | Ready, with "your last payment didn't go through" | Retry allowed: nothing was collected |
| `failed` | Could not be completed | |
| `cancelled` / `expired` | No longer active | |

A late `payment_failed` event never downgrades a payment that already cleared (the handler only records it).

**Supplier booking** (flight order, hotel): `pending` → `booked` | `failed` | `on_hold` | `cancelled` on `flight_order_requests`. A booking is "confirmed" only when Duffel returned the order. Hotels are confirmed by an agent. A payment that cleared with a failed or unconfirmed booking opens a **booking case** (reconciliation queue) and keeps the payment recorded as received; it is not silently treated as failed or as refunded.

**Refund** (`booking_refund_requests.status`): `requested` → `approved` → `processing` → `succeeded` | `failed`; also `needs_info`, `rejected`, `cancelled`. Transitions are single conditional updates (`WHERE status IN (…)`), so two concurrent decisions cannot both apply. A refund is `succeeded` only when the payment provider reports the adjustment approved.

Supplier cancellation is its own field on a refund (`not_required` / `required` / `confirmed` / `failed`): refunding the payment does not cancel the ticket.

## Payment links

`/pay?t=<token>&agy=<slug>`. The token is 256 bits (`secrets.token_urlsafe(32)`), stored only as a SHA-256 hash in `payment_links`, bound to one the payment provider transaction and one lead, and expires after `PAYMENT_LINK_TTL_MINUTES` (default 24 h). The slug only brands the page and grants nothing.

* The page calls `GET /api/public/pay/resolve`. The **server** decides from its own records and the provider's payment and returns a state; the browser only draws it. Only `ready` returns the transaction id and opens a checkout.
* Dead links: paid, expired, replaced by a newer link (one live link per lead, enforced by a partial unique index and a per-lead advisory lock; a race test found and fixed a three-live-links bug), or cancelled.
* Refresh, a new tab, the back button or a second click after paying cannot charge again: the state is `paid` and no checkout is created. A refresh does not count as proof of payment either: if our own record is still pending the server asks the payment provider.
* After the checkout reports completion the page polls the server until it confirms; nothing is shown as paid on the browser's say-so.
* Old links (`?txn=` and the payment provider's `?_ptxn=`) resolve through the same checks; a stated agency key must own the payment.
* Resolution is rate-limited per IP. Responses never include other customers' details or raw provider errors.
* Expired links: the payment provider is asked to cancel the unpaid transaction (best effort: the payment provider only allows it for some statuses; the server-side gate is what actually stops a new payment, and the docs do not claim the provider session is invalidated).
* The public base URL comes from `PUBLIC_WEB_BASE_URL` / `FRONTEND_BASE_URL`; a link is only issued when that is reachable from the internet. The ngrok hostname is a development stand-in: set a real HTTPS domain before production.

## Webhooks and reconciliation

`POST /api/stripe/webhook` (the Stripe adapter; the sandbox has none): signature verified; each delivery recorded in `provider_events` by event id; duplicates ignored; a delivery that failed is retried (the provider gets a 500 and the next delivery is processed) and shows up in the Super Admin queue. Handled: `checkout.session.completed` (apply the payment, idempotent per reference) and `charge.dispute.created` (opens a `payment_dispute` case; never auto-answered or auto-refunded). A stale the payment provider event for a travel booking is logged and ignored. `POST /api/paddle/webhook` now handles agency software billing only.

The reconciler (`payment_reconcile.py`, every `PAYMENT_RECONCILE_INTERVAL_SECONDS`, also "Run reconciliation now" for Super Admin) asks the payment provider about payments that were started but not seen to settle, queues paid-but-unfulfilled bookings, re-checks refunds in `processing`, and expires old links. It is idempotent and safe to rerun, and it **never** charges a customer, creates an airline order or issues a refund: a duplicate order or refund is worse than a delay.

## Refunds

1. **A request is opened** by the customer (`/refund?txn=…`, `POST /api/public/booking-refunds`) or by the agency on their behalf (*Start a refund* on a case, `POST /api/agency/booking-cases/{id}/refund`, for example when the ticket could not be issued). Ownership is proven with the email on the booking (wrong email and unknown payment get the same 404). The server checks the payment really cleared, how much is still refundable, and allows one open request per payment (a database unique index). **No money moves.** The agency is told by email and a live toast; the customer is acknowledged by email (and WhatsApp inside the 24-hour window).
2. **The Super Admin decides** (Super Admin → Customer refunds, or the Operations queue). The agency sees the request on Refunds & payments and can reply with information, but cannot decide; another agency's request is a 404. *Start review*, *Reject* and *Ask for information* (the last two need a note) and *Approve* are Super Admin actions. *Approve* needs an explicit confirmation, an amount no larger than what is still refundable, and, if the airline or hotel booking is still live, confirmation that it was cancelled with the supplier.
3. **Execution.** Approval atomically claims the request (`approved` → `processing`), looks for a refund the payment provider already holds for it (matched by a tag in the reason) and adopts it, otherwise creates exactly one, and records the provider id. If the payment provider refuses (4xx) the refund fails at once. If the call times out the outcome is unknown, so it stays `processing` and is re-checked, never re-created; after five attempts it is marked failed for a person. Four simultaneous approvals produce one refund (tested).
4. **Confirmation.** The refund is `succeeded` only when the payment provider reports the adjustment approved (webhook, reconciler or "Check now"). Then the commission is reversed, the case closed and the customer told. Each customer message is sent once per request and event.
5. A refund already made elsewhere at the payment provider (for example the agency's older "cancel booking" action) is noticed before another is created.

The existing agency action **Cancel booking** (cancels the Duffel order and refunds proportionally in one explicit step by an agency admin) is unchanged.

## Commission and accounting

On a successful refund a `reversed` row is added to `booking_ledger_entries`, linked to the earned entry, with every amount scaled by `refunded ÷ paid` (idempotent per refund: `gateway_reference = refund:<ref>`). History is never edited. A booking that never earned (ticketing failed, hotel) has no earned entry and gets none.

**Decision needed, not invented here:** the proportional reversal assumes the agency markup and the platform fee are both returned in proportion, and that the payment provider's own fee is not recoverable. If the contract says otherwise (platform keeps its fee on refunds, supplier penalties reduce the refund, refunds after a payout), set it in `booking_refunds._reverse_ledger`.

## WhatsApp dashboard sync

`whatsapp_gateway` wraps every send function; after Meta accepts a message it records kind, text, conversation and wamid in `whatsapp_outbound` and pushes a live event. The conversation window (`repo.list_whatsapp_timeline`, and the inbox with time-based paging) merges: what the customer wrote, agent replies (shown once), and everything the platform sent. AI transcript rows the sends replace are hidden from the first recorded send onwards; older history still shows. Delivery state comes from Meta's receipts (`sent` / `delivered` / `read` / `failed`), so "accepted" is never shown as "delivered". Failed sends appear in the Super Admin queue.

## Tenancy and security

* The agency is always the signed-in user's own or the one that owns the payment; no endpoint takes an agency id from a body or query. Refund and case endpoints are 404 for another agency; the Super Admin queue is cross-tenant and super-admin only.
* Payment links: hashed, expiring, single-purpose, rate limited, no provider details in responses; checkout is reachable only through the server's `ready` answer.
* Amounts come from the server (order records and the payment provider), never from the browser. A refund cannot exceed paid minus refunded or in flight.
* Money-moving decisions need a Super Admin and an explicit confirmation; every step writes an append-only `financial_audit_events` row (who, when, what).
* Notification failures never change payment, booking or refund state; receipts and refund messages are de-duplicated with `agency_notice_log`.
* Tests use a provider fake and a captured email gateway: no real money or mail.

## Configuration

`PAYMENT_LINK_TTL_MINUTES` (1440), `PAYMENT_RECONCILE_INTERVAL_SECONDS` (120), `PUBLIC_WEB_BASE_URL` (a real HTTPS origin in production), `TRAVEL_PAYMENT_PROVIDER`, `TRAVEL_PAYMENTS_SETTLEMENT_VERIFIED`. For the Stripe adapter: subscribe the webhook to `checkout.session.completed` and `charge.dispute.created`.

## Runbook: agency staff

Open **Refunds & payments**. Items arrive with a live notification and an email.

| You see | What it means | What to do, and when |
|---|---|---|
| **Paid · action needed** (flight not ticketed) | The customer paid; the airline fare changed before ticketing. They have been told an agent will rebook or refund | **Same working day.** Click *I'm on it*, contact them, then either rebook at the current fare (take a new payment link only if the price rose) and resolve as *Rebooked*, or press *Start a refund* (it opens a request on the customer's behalf; nothing is refunded until you approve it as the next step) |
| **Paid · confirm hotel** | Payment received; hotels are confirmed by an agent | Contact the customer, confirm the hotel (send a separate payment link on WhatsApp if one is needed), resolve as *Confirmed* |
| **Refund request** | A customer asked for money back. Nothing is refunded | Open it, read the reason and the booking. If the airline or hotel booking is live, cancel it with the supplier first. Then *Approve* (confirm the amount and tick both boxes), *Ask for information* or *Reject* with a reason the customer will see |
| **Refunding** | Approved and sent to the payment provider | Nothing to do. It is complete when it shows *Refunded*; press *Check now* if it stays for days |
| **Refund failed** | The payment provider refused or could not be reached | Contact the platform with the request number. Do not approve a second one |

## Runbook: Super Admin

Open **Operations queue**. Counters and lists: paid bookings needing action, payments processing over five minutes, refunds awaiting approval, refunds in progress or failed, WhatsApp send failures, webhook problems.

1. **Payment processing for a long time:** press *Run reconciliation now*. If it stays, check the payment in the provider's dashboard; the reconciler applies it as soon as the payment provider says collected.
2. **Paid bookings needing action:** an agency owns each case; chase any older than a day. Resolving a case never moves money.
3. **Refund failed:** read the reason on the request; settle it with the provider by hand if needed, then mark the case resolved. The system will not retry on its own.
4. **Webhook problems:** a failing event id means the payment provider is retrying; look at the error, fix the cause (usually a database or configuration problem) and the next retry is processed.
5. **WhatsApp send failures:** usually the 24-hour window or an expired token; the agency needs to reconnect the channel or send an approved template.

## Known limits and decisions needed

* **Rebooking and refunding a paid-but-unticketed flight is manual.** No automatic re-quote or rebook exists; this is the natural next step.
* The commission policy on refunds (above) needs the business's decision.
* Providers only let some payments be cancelled; an expired link blocks new payment on our side, but the provider's checkout session may stay open until it times out.
* New customer-facing payment and refund screens are in English; the agency dashboard keys and notices are in English and Arabic only where noted.
* The agency-invoice refund flow (agency to platform) and the agency "Cancel booking" action are separate and unchanged.
* In-process rate limits and locks: a multi-instance deployment needs Redis for them (existing limitation).
