# Flight booking lifecycle

From search to ticket, hold, payment, cancellation and refund. Backend: [app/tools/flights.py](../app/tools/flights.py), [app/platform/routers/public.py](../app/platform/routers/public.py), [app/platform/booking_pricing.py](../app/platform/booking_pricing.py), [app/platform/booking_payments.py](../app/platform/booking_payments.py), the two webhook routers, and the cancellation routes in [app/platform/routers/agency.py](../app/platform/routers/agency.py). Frontend: [frontend/src/components/portal/search/](../frontend/src/components/portal/search/). Dated rationale: [HISTORY.md](../HISTORY.md). Tenancy, credits and refunds of agency invoices are in [PLATFORM.md](PLATFORM.md).

Flow today (HISTORY.md, 2026-10-16): Results -> Fare options (flight detail plus fare tiers) -> Checkout -> Confirmation. The separate `/flights/details` page was merged into fare options (the page file is deleted in the working tree).

## 1. Search: `GET /api/public/flights/search`

Handler `public.flight_search`. Inputs: `origin`, `destination` (2-80 chars; city names or IATA), `departure_date`, optional `return_date`, `adults` (1-9), `children`, `infants`, `cabin_class` (`economy | premium_economy | business | first`), `max_stops` (0-2).

Checks, in order: `require_feature(ctx, "flights")`, dates not in the past and return not before departure, at most 9 travelers and infants not more than adults, then `_guard_search` (60 searches per IP per 10 minutes; 402 if the agency's credits are below `credit_cost_flight_search`, default 0).

`flights.search_flights` does the work:

| Aspect | Behaviour (source) |
|---|---|
| Stops | `max_stops` goes to Duffel as `max_connections` only when in `(0, 1, 2)` (`_search_offers`). `None` or invalid becomes `DEFAULT_MAX_STOPS = 1`. HISTORY.md records that omitting the field behaves as 1 in Duffel's sandbox, so the UI default is "up to 1 stop". |
| Passengers | `_build_passengers`: adults as `type: adult`; children sent as `age: 8`; infants as `age: 1` (exact ages are collected at checkout). |
| De-duplication | `_dedupe_cheapest_per_itinerary`: one row per physical flight (`itinerary_key` = carrier+number@departure per segment), keeping the cheapest fare. |
| Selection | `_select_results(offers, max_results=10)`: sort by price; if more than 10, reserve `max(1, 10 // 2)` = 5 cheapest nonstop offers, fill the rest with the cheapest others, sort again. This keeps nonstop flights from being trimmed away. |
| Counts | `total_found` = distinct flights before trimming, `nonstop_found` = nonstop among them (`_is_nonstop`: at most one segment per itinerary). The route returns both; for mock data it falls back to what is shown. UI header example from HISTORY.md: "15 flights found, 4 nonstop, showing 10". |
| Kill switch | `provider_status` row `duffel_flights` disabled returns an error with no `mock` key. |
| Fallbacks | Duffel not configured, HTTP error or network error returns `mock` offers (response `sample: true`). Mock results are never cached. |

Route response: `options` (priced, labelled by `label_all_flight_options`, sorted by price), `sample`, `total_found`, `nonstop_found`, `error`. If options exist it records a daily cheapest price sample (live results only) and a billable `flight_search` event, which also feeds Popular Searches counters ([POPULAR_SEARCHES.md](POPULAR_SEARCHES.md)).

### Caching

| Item | Value |
|---|---|
| Search key | `search:flight:{ORIGIN}:{DEST}:{departure}:{return or -}:{adults}:{children}:{infants}:{cabin}:{max_results}:s{max_stops}` (`_flight_cache_key`) |
| Cacheable | only if `offers` is non-empty and the result has no `mock` key |
| TTL | `min(1800 s, seconds until the soonest offer's expires_at)` (`_soonest_expiry_ttl`); `0` means not cached |
| Concurrency | [search_cache.cached_search](../app/tools/search_cache.py): in-process single flight, plus a Redis lock (`lock:<key>`, 45 s TTL, waiters poll up to 30 s then fetch directly) |
| Degradation | if Redis is unset or down, every call is a cache miss ([cache.py](../app/platform/cache.py)) |

The cache is shared by the web widget, the AI planner and WhatsApp. A stale cached `offer_id` cannot cause a bad charge because checkout always revalidates (section 4).

## 2. Fare options: `GET /api/public/flights/fare-options`

Takes the same route and passengers plus `itinerary_key` (from the chosen result). `flights.get_fare_options` runs three Duffel searches in parallel (economy, premium economy, business; `first` is not searched here), keeps only offers whose `_itinerary_key` equals the chosen flight, de-duplicates by `offer_id`, and sorts by price.

- Cache key `search:fare_options:{O}:{D}:{dep}:{ret or -}:{adults}:{children}:{infants}:{itinerary_key}`; no cabin or `max_stops` part. Cached only when `fares` is non-empty, TTL again capped at the soonest `expires_at`.
- Each fare keeps the raw provider `price`/`currency`. When called on an agency widget, the route adds `customer_price`/`customer_currency` from `quote_booking` using that agency's markup, so the UI never shows one price and charges another.
- This route has no `require_feature` check and no credit charge (Not found in code).
- Fare fields from `_transform_offer`: `offer_id`, `passenger_ids`, `base_price`, `tax_price`, `fare_brand_name`, `cabin_class`, `changeable`/`change_fee`, `refundable`/`refund_fee`, `included_baggage` per segment, `passport_required`, `expires_at`, `requires_instant_payment`, `payment_required_by`.

## 3. Extras (baggage): `GET /api/public/flights/offers/{offer_id}/extras`

Fetched on demand at checkout via `get_offer(offer_id, with_services=True)` (`return_available_services`). `_transform_baggage_services` keeps only `type == "baggage"` services; each carries `id`, `price`, `currency`, `maximum_quantity`, `baggage_type`, `segment_ids`, `passenger_ids`, so a bag is priced per passenger and per segment. An expired offer returns an empty list instead of an error. Seat selection is not implemented (stated in `_transform_baggage_services`).

The client sends only `selected_baggage: [{service_id, quantity}]`. `_resolve_selected_baggage` matches each id against the freshly fetched offer, rejects unknown ids (422) and quantities above `maximum_quantity` (422), and prices from the server copy. The extras total is added to the provider base before markup.

## 4. Checkout pricing and revalidation: `POST /api/public/flights/book`

### Pricing ([booking_pricing.py](../app/platform/booking_pricing.py))

`quote_booking(provider_base, currency, agency_markup_bps)`:

| Figure | Formula | Config ([config.py](../app/config.py)) |
|---|---|---|
| `provider_base` | revalidated Duffel `price` plus selected extras | n/a |
| markup bps | `agencies.booking_markup_bps`, or `booking_markup_default_bps` (500) if null, then clamped to `[booking_markup_min_bps, booking_markup_max_bps]` = `[300, 1000]` | `clamp_markup_bps` |
| `agency_markup` | `round(provider_base * bps / 10000, 2)` | |
| `platform_fee` | `round(provider_base * booking_platform_fee_bps / 10000, 2)`, default 100 bps = 1%, same for every agency | base is the provider price, not the customer total and not the markup |
| `customer_facing` | `provider_base + agency_markup` | |

The platform fee is a share of the markup revenue and is not added on top of what the traveler pays (module docstring). Duffel is only ever paid `provider_base`. The agency's markup is editable only by a super admin. Tests: [tests/test_booking_pricing.py](../tests/test_booking_pricing.py).

### Revalidation (`public._revalidate_flight_offer`)

Runs first in `book_flight`, for both instant and hold, before anyone is charged. It calls `get_offer(offer_id)` against Duffel:

| Outcome | HTTP |
|---|---|
| Duffel key missing | 503 |
| Duffel error or network error | 502 |
| Offer gone or expired (404) | 410 "search again" |
| Currency differs, or `abs(actual - quoted) / quoted * 10000 > booking_price_tolerance_bps` (default 100 = 1%) | 409 with `new_total_amount`, `new_currency`, `new_customer_amount`, `new_customer_currency` (markup included); the frontend must show it and get confirmation before retrying |
| Offer needs passport details and a passenger lacks them | 422 |

The submitted `total_amount` is compared to the raw provider price (the one from fare-options), never the marked-up price. The checkout page handles the 409 by showing the new price (`FlightCheckoutView.tsx`).

## 5. Instant vs hold orders

| | Instant (`hold=false`) | Hold (`hold=true`) |
|---|---|---|
| Eligibility | always | only if the freshly revalidated offer has `requires_instant_payment == false`, else 422 (`_hold_flight_offer`) |
| Needs agency key | yes (400 otherwise) | yes |
| Lead source | `flight_booking` | `flight_booking_hold` |
| Duffel order | created only after payment clears (webhook) | created immediately with `type: "hold"` and no payment |
| `flight_order_requests` | row `pending`, written right after the gateway transaction exists | row created then marked `on_hold` with `duffel_order_id`, `booking_reference`, `hold_expires_at` (Duffel `payment_required_by`) |
| Payment | at checkout | later, `POST /api/public/flights/holds/{order_request_id}/pay` |

Why the instant order is created after payment: Duffel offers expire in about 30 minutes, so creating it earlier could book a stale, re-priced offer for someone who has not paid (docstring in `flights.create_order`).

Pay-a-hold route checks: row exists for this agency (404), `status == 'on_hold'` (409), `hold_expires_at` not past (410), `customer_facing_amount` present (409). It charges the amount stored at hold time, so later pricing changes cannot alter it. It attaches the new gateway reference to the same row; the status stays `on_hold` until the webhook completes it. Lead source for that checkout: `flight_booking_hold_payment`.

## 6. Payment and the order-creating webhook

`public._start_offer_checkout` (shared with hotels): requires an agency, uses the configured travel payment provider (`TRAVEL_PAYMENT_PROVIDER`: `none` by default, `sandbox` for development, `stripe`; **never Paddle**, see [TRAVEL_PAYMENT_ARCHITECTURE.md](TRAVEL_PAYMENT_ARCHITECTURE.md)), returns 409 if none is enabled, upserts the lead, creates the provider payment for `customer_facing` (not the provider price), runs the `on_session_created` hook that inserts `flight_order_requests`, records the booking (`booking_records.record_checkout`, with the commission-policy snapshot), mints a secure payment link, records an event named by the lead source, and returns `{provider, reference, redirect_url, pay_url, checkout_url}`. The browser navigates to `redirect_url`: the provider's hosted page or our own `/pay` page.

Completion, gateway-agnostic ([booking_payments.py](../app/platform/booking_payments.py)):

1. [stripe_webhook.py](../app/platform/routers/stripe_webhook.py) (`checkout.session.completed`, `payment_status == paid`, `metadata.booking_lead_id`), the sandbox `/api/public/sandbox/pay`, or the reconciler / status poll (`travel_payments.service.sync_payment`) verify the payment with the provider and call `apply_lead_booking_payment`.
2. `repo.mark_lead_booked_via_provider` is idempotent per provider reference: lead becomes `booked`, `booking_value_cents` = amount paid, `payment_collected_by` = `platform_<provider>`. `commission_cents` is the platform commission from the booking's policy snapshot (0 on the platform's own site); the authoritative figures are the earnings ledger ([COMMISSIONS_AND_EARNINGS.md](COMMISSIONS_AND_EARNINGS.md)).
3. `complete_flight_order_if_pending` tries `create_duffel_order_if_pending` (row `pending` for that reference) and, if none, `pay_held_order_if_pending` (row `on_hold` for that reference). Both pass the provider price (`total_amount`), never the customer price; `create_order` sends `payments: [{type: balance, ...}]` and `services` for baggage.
4. On success: `mark_flight_order_booked`, then `_record_earned_ledger_entry` (a `booking_ledger_entries` row, `event_type = 'earned'`, only when the pricing breakdown exists). On Duffel failure: `mark_flight_order_failed` (error stored, truncated to 2000 chars) and a platform alert `notify_booking_fulfillment_failed`; the function never raises so the webhook still returns 200. Money was taken with no order in that case; the code alerts the platform team and does not issue an automatic refund (Not found in code).
5. WhatsApp confirmation plus post-booking menu (if the lead has a conversation) and an email receipt are sent, best-effort.

Fallback without a webhook: the confirmation page calls `POST /api/public/bookings/sync-payment?reference=...` (best-effort, always 200; the server asks the provider), then the confirmation page polls `GET /api/public/bookings/status?session_id=...` every 2.5 s up to 16 times (`BookingConfirmationView.tsx`). Status returned: `failed` (Duffel order failed), `booked`, or `pending`.

## 7. Statuses

`flight_order_requests.status` (CHECK): `pending`, `on_hold`, `booked`, `failed`, `cancelled`.

```
instant: pending --payment+order ok--> booked
                 \--order error-----> failed
hold:    on_hold --pay (webhook)----> booked
                 \--pay error-------> failed
booked|on_hold --cancel confirm--> cancelled
```

The bookings list derives `booking_status` (`pending | on_hold | booked | failed`) in `repo._BOOKING_STATUS_EXPR`; `cancelled` is a row status only (the list expression does not map it, so a cancelled row reads through the lead fields). Ledger: `booking_ledger_entries` is append-only with `earned` and `reversed` events; channels `flight_booking`, `flight_booking_hold`, `hotel_booking` are allowed by the CHECK (the code writes `flight_booking` for both instant and paid holds).

## 8. Cancellation and refund

Routes (agency dashboard): `POST /api/agency/bookings/{lead_id}/cancel/quote` (any agency user) and `.../cancel/confirm` (agency admin only).

- Quote: `flights.quote_order_cancellation` (`POST /air/order_cancellations`) returns `{id, refund_amount, refund_currency, expires_at}`. A preview only. The order must be `booked` or `on_hold` with a `duffel_order_id` (`repo.get_booked_flight_order_for_agency`).
- Confirm: re-quotes immediately (to avoid Duffel's stale-quote error), then `confirm_order_cancellation`, then `repo.mark_flight_order_cancelled`.
- Cancellation and refund: the agency's "cancel booking" action now only **requests** a cancellation and refund (`POST /api/agency/bookings/{lead}/cancel/confirm` opens a refund request). Only a Super Admin approves it; approval cancels the Duffel order (quote, then confirm) and refunds the customer through the payment provider that collected the payment, with the suggested amount `refund_ratio = min(1, duffel_refund / provider_base)` applied to what the customer paid. See [BOOKING_PAYMENTS_AND_INVOICES.md](BOOKING_PAYMENTS_AND_INVOICES.md#refunds).
- Ledger: a `reversed` row referencing the `earned` one is appended when the order had a markup breakdown.
- Response: `cancelled`, `duffel_cancellation_id`, `refund_amount`, `refund_currency`, `customer_refund_cents`, `refund_error`.

Agency subscription refunds (invoices) are a separate system, see PLATFORM.md section 10.

## 9. Frontend flow

| Step | File | Notes |
|---|---|---|
| Search form | [FlightSearchForm.tsx](../frontend/src/components/portal/search/FlightSearchForm.tsx) | Shared by results and fare-options "Edit search"; stops control Nonstop / Up to 1 / Up to 2 (default 1) |
| Results | [FlightsView.tsx](../frontend/src/components/portal/search/FlightsView.tsx) | Calls `publicApi.searchFlights`; shows `total_found`/`nonstop_found`; deep links `/flights?origin=...&max_stops=...` auto-run once (Popular Searches cards); session snapshot per agency; "view details" stashes the flight, syncs traveler counts, and navigates to `/flights/fare-options` |
| Fare options | [FareOptionsView.tsx](../frontend/src/components/portal/search/FareOptionsView.tsx) | `publicApi.flightFareOptions`; module-level 2-minute same-tab dedupe (`fetchFareOptionsDeduped`) collapses React Strict Mode double calls; editable traveler counts and a persisted traveler sidebar; selecting a fare stashes it and goes to `/flights/checkout` |
| Checkout | [FlightCheckoutView.tsx](../frontend/src/components/portal/search/FlightCheckoutView.tsx) | Pay now vs hold (hold enabled only if `fare.requires_instant_payment === false`), extras via `ExtrasSection`, `bookFlight`, redirect to the provider's page or our `/pay` page, 409 price-change confirmation, hold result panel with "Pay now" (`payFlightHold`) |
| Shared UI | [bookingFlowShared.tsx](../frontend/src/components/portal/search/bookingFlowShared.tsx) | `CheckoutSteps`, `ItineraryDetail`, `PolicyCard`, `ExtrasSection` (calls `flightOfferExtras`), `TravelerDetailsForm`, `TripBanner` |
| Confirmation | [BookingConfirmationView.tsx](../frontend/src/components/portal/search/BookingConfirmationView.tsx) | Polls `bookingStatus` |

State hand-off ([detailStorage.ts](../frontend/src/components/portal/search/detailStorage.ts)): all in `sessionStorage`, keyed per agency (`:<agencyKey or "direct">`) so another agency tab never sees it.

| Key | Content |
|---|---|
| `ptt_flight_selected` | clicked flight, its search params (including `max_stops`) and the full result list |
| `ptt_flight_fare_selected` | the fare chosen on fare-options (may differ from the cheapest-per-itinerary result row) |
| `ptt_flight_travelers_draft` | contact email/phone, per-passenger forms, and the traveler counts they were sized for; edited from both fare-options and checkout; `syncTravelerDraftCounts` resizes it when a new search has different counts |

The draft is session-scoped on purpose because it holds DOB and passport numbers (comment in the file). All API calls go through `publicJson` in [b2bApi.ts](../frontend/src/lib/b2bApi.ts), which adds `X-Agency-Key` and `X-Visitor-Id` ([tenant.ts](../frontend/src/lib/tenant.ts)).

## 10. Sequence diagram

```mermaid
sequenceDiagram
    autonumber
    actor T as Traveler
    participant FE as Next.js (FlightsView / FareOptionsView / FlightCheckoutView)
    participant API as FastAPI /api/public
    participant R as Redis cache
    participant D as Duffel
    participant PG as Payment provider (sandbox or Stripe)
    participant WH as Webhook (/api/stripe) or reconciler
    participant DB as PostgreSQL

    T->>FE: Submit search
    FE->>API: GET /flights/search (max_stops, cabin, pax)
    API->>R: get search:flight key
    alt miss
        API->>D: POST /air/offer_requests (max_connections)
        D-->>API: offers
        API->>R: set (TTL = min 30 min, offer expiry)
    end
    API-->>FE: options, total_found, nonstop_found
    FE->>API: GET /flights/fare-options (itinerary_key)
    API->>D: 3 cabin searches in parallel (on cache miss)
    API-->>FE: fares with customer_price
    FE->>API: GET /flights/offers/{id}/extras
    API->>D: GET /air/offers/{id}?return_available_services
    API-->>FE: baggage_services
    T->>FE: Pay now or Hold
    FE->>API: POST /flights/book
    API->>D: GET /air/offers/{id} (revalidate)
    alt gone 410, price moved 409, passport 422
        API-->>FE: error (409 carries new prices)
    else hold and offer allows it
        API->>D: POST /air/orders (type hold)
        API->>DB: flight_order_requests on_hold
        API-->>FE: held, booking_reference, hold_expires_at
        FE->>API: POST /flights/holds/{id}/pay
    end
    API->>PG: create payment for customer_facing amount (commission policy snapshotted)
    API->>DB: flight_order_requests pending (instant) / attach reference (hold)
    API-->>FE: provider, reference, redirect_url
    FE->>PG: redirect (hosted page, or our /pay page)
    PG-->>WH: checkout.session.completed (or sync_payment)
    WH->>DB: mark lead booked (idempotent)
    alt instant row pending
        WH->>D: POST /air/orders (provider price, services)
    else hold row on_hold
        WH->>D: POST /air/payments (pay held order)
    end
    WH->>DB: status booked + ledger earned (or failed + alert)
    FE->>API: POST /bookings/sync-payment (best effort)
    loop every 2.5 s, max 16
        FE->>API: GET /bookings/status
        API-->>FE: pending, booked or failed
    end
    Note over T,DB: Later, from the agency dashboard
    FE->>API: POST /api/agency/bookings/{lead}/cancel/quote
    FE->>API: POST /api/agency/bookings/{lead}/cancel/confirm (agency admin)
    API->>D: order_cancellations quote then confirm
    API->>PG: refund customer share (ratio of Duffel refund)
    API->>DB: status cancelled + ledger reversed
```

## 11. Tests

[tests/test_duffel.py](../tests/test_duffel.py): offer transform, de-duplication, fare options, `max_connections` payload and default, `_select_results`, `get_offer` (live price, 404 to `None`, other errors re-raised), `create_order` instant vs hold, `pay_for_held_order`, baggage services, cancellation quote/confirm. [tests/test_booking_pricing.py](../tests/test_booking_pricing.py): markup range, clamping, platform-fee base, rounding. Tests for the webhook completion path (`booking_payments`) and `book_flight` revalidation: Not found in code (a grep of `tests/` for `book_flight`, `revalidat`, `apply_lead_booking` and `create_duffel_order` returned nothing).
