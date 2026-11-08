# API Reference

> The live interactive docs (`/docs`, `/redoc`, `/openapi.json`) are **off** outside local development. Super Admin can fetch the machine-readable schema at `GET /api/admin/openapi.json`. See [SECURITY.md](SECURITY.md#the-api-documentation-is-private).

Catalogue of every HTTP endpoint exposed by the FastAPI backend (`app/`). Interactive OpenAPI docs are served by FastAPI at `/docs` (see [README](../README.md)). Where this file and the code disagree, the code wins.

Sources: `app/main.py`, `app/routers/chat.py`, `app/platform/routers/*.py`, `app/platform/deps.py`, `app/platform/schemas.py`, `app/schemas.py`.

## Contents

- [Conventions](#conventions)
- [Auth shorthand](#auth-shorthand)
- [Core and legacy (`app/main.py`)](#core-and-legacy-appmainpy)
- [Chat widget API (`/api`)](#chat-widget-api-api)
- [Public API (`/api/public`)](#public-api-apipublic)
- [Auth (`/api/auth`)](#auth-apiauth)
- [Agency dashboard (`/api/agency`)](#agency-dashboard-apiagency)
- [Agency AI planner (`/api/agency/ai-planner`)](#agency-ai-planner-apiagencyai-planner)
- [Super admin (`/api/admin`)](#super-admin-apiadmin)
- [Webhooks](#webhooks)
- [MCP](#mcp)
- [curl examples](#curl-examples)

## Conventions

| Topic | Detail |
|---|---|
| Base URL | No prefix is configured in code. Local dev: `http://127.0.0.1:8000` (README). Routers are mounted at the root with the prefixes shown below (`app/main.py`). The frontend base URL is a separate setting (`FRONTEND_BASE_URL`). |
| `X-Visitor-Id` | Opaque per-browser id. Must match `^[A-Za-z0-9_-]{8,64}$` (`app/platform/deps.py`). A missing or malformed value is silently treated as `None` (not an error), except `POST /api/threads`, which returns 400. The frontend generates it with `crypto.randomUUID`. |
| `X-Agency-Key` | An agency's publishable key, must match `^pk_[A-Za-z0-9_-]{16,64}$`. Absent means direct traffic on the platform's own site (agency `None`, all features on). Malformed or unknown key returns 403 `This planner link isn't valid.`; an agency whose status is not `active` returns 403 `<name>'s AI planner is currently unavailable...`. |
| Tenancy | Widget/public endpoints resolve a `WidgetContext(agency, visitor_id)`. Threads and trip searches are only reachable by the same `(visitor_id, agency_id)` pair that created them (404, not 403, otherwise). Dashboard endpoints take `agency_id` from the user's DB row, never from the request. Per-agency feature flags (`plan_with_ai`, `flights`, `hotels`, `packages`, `popular_searches`) are enforced server-side via `require_feature` and return 403 when switched off. |
| Auth (dashboard) | `Authorization: Bearer <JWT>` from `POST /api/auth/login` or `/signup`. Role, agency, active flag and password-change time are re-read from the DB on every request, so a deactivated user or a password change invalidates tokens immediately (`get_current_user`). Missing or bad token returns 401 with `WWW-Authenticate: Bearer`. |
| Error shape | FastAPI default: `{"detail": "<message>"}` (string, or an object for a few 409s such as price drift in `/flights/book`). Pydantic validation failures return 422 with the standard `detail` list. No custom exception handlers are registered in `app/main.py`. Streaming turns report errors in-band as a final NDJSON event with `"error": true`. |
| Common statuses | 400 bad request / missing header, 401 unauthenticated, 402 agency out of credits (public searches), 403 forbidden / feature off, 404 not found, 409 conflict, 410 gone (expired offer or hold), 422 validation, 429 rate limited, 502 upstream failure, 503 provider not configured. |
| Rate limiting | In-process sliding-window counters, class `SlidingWindowLimiter` in `app/platform/deps.py`, keyed by client IP (`request.client.host`). Single-instance only: state is lost on restart and not shared across processes. Limits are listed below. Exceeding returns 429 (except `trip-combo-viewed`, which silently returns 204 without recording). |
| Credits | Billable widget actions (`trip_search`, `plan_download`, `flight_search`, `hotel_search`) cost credits from `CREDIT_COST_*` settings (`app/config.py`). Public flight/hotel searches return 402 if the agency balance is below cost. |

### Rate limits (all in code)

| Limiter | Limit | Applies to | Defined in |
|---|---|---|---|
| `login_limiter` | 10 / 15 min per `ip|email` | `POST /api/auth/login` | `app/platform/deps.py` |
| `login_ip_limiter` | 60 / 15 min per IP | `POST /api/auth/login` | `app/platform/deps.py` |
| `signup_limiter` | 15 / 1 h per IP | `POST /api/auth/signup` | `app/platform/deps.py` |
| `turn_limiter` | 30 / 1 min per IP | chat `turn` and `turn/stream` | `app/routers/chat.py` |
| `leads_limiter` | 20 / 1 min per IP | `POST /api/leads` | `app/routers/chat.py` |
| `_search_limiter` | 60 / 10 min per IP | public flight and hotel search | `app/platform/routers/public.py` |
| `_places_limiter` | 120 / 1 min per IP | `places/suggestions`, `geolocate-origin` | `app/platform/routers/public.py` |
| `_enquiry_limiter` | 10 / 1 h per IP | `packages/{id}/enquiry` | `app/platform/routers/public.py` |
| `_demo_request_limiter` | 5 / 1 h per IP | `demo-request` | `app/platform/routers/public.py` |
| `_trip_combo_limiter` | 30 / 10 min per IP | `trip-combo-viewed` | `app/platform/routers/public.py` |

No other endpoints (agency, admin, webhooks, legacy `/tools/*`, `/plan-trip`) have a limiter in the code.

## Auth shorthand

| Label | Meaning (from `app/platform/deps.py`) |
|---|---|
| **None** | No credentials required. |
| **Widget** | `get_widget_context`: optional `X-Agency-Key` plus optional `X-Visitor-Id` (rules above). |
| **Widget + visitor** | Widget, and the call 400s/404s without a valid matching `X-Visitor-Id`. |
| **User** | `get_current_user`: any valid bearer JWT (agency staff or super admin). |
| **Agency user** | `require_agency_user`: role `agency_admin` or `agency_agent` with an `agency_id`, else 403 `Agency account required.` |
| **Agency admin** | `require_agency_admin`: role `agency_admin` only, else 403 `Only the agency's admin can do that.` |
| **Super admin** | `require_super_admin`: role `super_admin`, else 403 `Super admin access required.` |
| **Signature** | Webhook trust comes from a provider signature, not a user. |

Pagination: where listed, `limit` is `ge=1, le=100` (or as noted) and `offset` is `ge=0`. `days` is `Query(default=30, ge=1, le=365)`.

## Core and legacy (`app/main.py`)

No prefix. Not rate limited, no auth.

| Method | Path | Auth | Purpose | Params |
|---|---|---|---|---|
| GET | `/health` | None | Liveness probe, returns `{"status":"ok"}`. | none |
| POST | `/plan-trip` | None | Legacy single-shot planner. Uses the Claude tool loop when `ANTHROPIC_API_KEY` is set, otherwise a deterministic fallback (`app/agent.py`). 502 on any exception. | Body `TripRequest`: `origin`, `destination`, `start_date` (YYYY-MM-DD), `end_date?`, `adults` (default 1), `home_currency?` |
| GET | `/tools/geocode` | None | Nominatim geocode. | `city` |
| GET | `/tools/weather` | None | Open-Meteo forecast. | `lat`, `lon`, `start_date`, `end_date` (plain strings, not validated here) |
| GET | `/tools/flights` | None | Duffel flight search (mock fallback on failure). | `origin`, `destination`, `departure_date`, `return_date?`, `adults=1` |
| GET | `/tools/hotels` | None | Duffel Stays search (mock fallback). | `city`, `check_in`, `check_out`, `adults=1` |
| GET | `/tools/currency` | None | Currency conversion. | `amount` (float), `from_currency`, `to_currency` |
| GET | `/uploads/{path}` | None | Static mount of `STORAGE_LOCAL_DIR` (local storage backend only). | path |

## Chat widget API (`/api`)

Source: `app/routers/chat.py`. Router prefix `/api`. All thread routes use **Widget** auth and require the same `(X-Visitor-Id, X-Agency-Key)` pair the thread was created with.

| Method | Path | Auth | Purpose | Params / body |
|---|---|---|---|---|
| POST | `/api/threads` | Widget + visitor (400 if header missing/invalid); feature `plan_with_ai` | Create a chat thread (201). Records a `session_started` event. | Optional body `{title?: string}` |
| GET | `/api/threads` | Widget | List this visitor's threads on this tenant. | none |
| DELETE | `/api/threads/{thread_id}` | Widget + visitor | Delete thread and its LangGraph checkpoint (204). | `thread_id` UUID |
| GET | `/api/threads/{thread_id}/messages` | Widget + visitor | Message history. | `thread_id` UUID |
| GET | `/api/threads/{thread_id}/searches` | Widget + visitor | Trip searches (flights, hotels, weather, itinerary, `pdf_url`) for the thread. | `thread_id` UUID |
| POST | `/api/threads/{thread_id}/turn` | Widget + visitor; 30/min/IP | Run one agent turn. Exactly one of `message` or `resume`, else 400. 503 if no LLM configured, 502 on other failure. | Body `TurnRequest`: `message?`, `resume?` (object, e.g. `{"answer":..}`, `{"option_id":..,"label":..}`, `{"decision":"approve"}` or `{"decision":"revise","feedback":..}`), `language?` (`en`/`ar`) |
| POST | `/api/threads/{thread_id}/turn/stream` | Widget + visitor; 30/min/IP | Same as `turn`, streamed as `application/x-ndjson` (one JSON event per line, e.g. `{"type":"step","node":..}`, ending with `{"type":"final",...}`). | Same body as `turn` |
| POST | `/api/leads` | Widget; 20/min/IP | Capture a lead before a PDF download and link it to a trip search the caller owns (404 otherwise). Bills `plan_downloaded` once per search. | Body `LeadRequest`: `name` (1-140), `email`, `phone` (E.164, 5-40), `trip_search_id` (int), `pdf_url?` (max 2000) |
| POST | `/api/recommendations` | None (no headers needed) | Stateless place recommendations, plus hotels when dates are given. | Body: `destination`, `start_date?`, `end_date?`, `adults?` (`ge=1, le=20`) |

## Public API (`/api/public`)

Source: `app/platform/routers/public.py`. Prefix `/api/public`. Serves both the platform's own site (no agency key) and an agency's embedded widget. Search endpoints are Redis-cached via `app/tools/search_cache.py`.

### Branding, pricing, packages

| Method | Path | Auth | Purpose | Params / body |
|---|---|---|---|---|
| GET | `/api/public/context` | None (header optional, never errors) | Agency branding for the portal header, availability and `public_key`. Resolves `X-Agency-Key` or the `agy` slug (key wins). | Header `X-Agency-Key?`; query `agy` (max 48) |
| GET | `/api/public/fx-rates` | None | USD-based FX table `{base, rates}`; `{}` rates on upstream failure. | none |
| GET | `/api/public/plans` | None | Billing plans, `credit_costs`, `trial_credits`, gateway flags (`payment_gateway.primary`; `booking_gateway` is the travel payment provider, `sandbox`, `stripe` or null when online travel payment is off; `paddle_client_side_token` and `paddle_environment` are for agency software billing only). | none |
| GET | `/api/public/packages` | Widget; feature `packages` | Live promoted packages (agency-scoped, or marketplace). | `destination?` (max 100) |
| GET | `/api/public/packages/{package_id}` | Widget | One live package (404 if not visible on this tenant). | `package_id` int |
| POST | `/api/public/packages/{package_id}/enquiry` | Widget; 10/h/IP | Package enquiry, creates a lead (201). | Body `EnquiryRequest`: `name` (2-120), `email`, `phone` (5-40), `travelers?` (1-50), `travel_date?` (max 40), `message?` (max 2000) |
| POST | `/api/public/transcribe` | None; 20 per 10 min per visitor | Voice typing on phones: a recorded clip (audio, max 5 MB, optional `language=en|ar`) in, `{text}` out. 503 if no speech key, 415 not audio, 413 too big, 422 unintelligible. Audio is not stored. | multipart `audio` |
| POST | `/api/public/plans/{trip_search_id}/email` | Widget visitor who owns the trip; 5 per hour | "Email plan": saves the PDF and e-mails it as an attachment, branded as the agency. 503 if mail is not configured, 502 if sending failed (never a false success). | multipart `file` (PDF), `email`, `name` |
| POST | `/api/public/manage/code` | None; 5 per 15 min per IP+e-mail | Manage my booking: e-mails a one-time code when the reference and e-mail match a booking. Always `{ok:true}` (no enumeration). | `reference`, `email` |
| POST | `/api/public/manage/verify` | None; 10 per 15 min per IP | Checks the code (5 tries, 10 minutes, single use) and returns a 60-minute customer pass. | `reference`, `email`, `code` |
| GET | `/api/public/manage/bookings` | Customer pass | The pass-holder's own bookings, newest first. | `status` = all, upcoming, completed, cancelled, refund_processing, refund_completed |
| GET | `/api/public/manage/bookings/{reference}` | Customer pass; the e-mail must own it | Booking details, price breakdown, refunds, available actions. 404 for anyone else's booking. | path |
| POST | `/api/public/manage/bookings/{reference}/cancel/quote` | Customer pass | Reads the Duffel order, asks the airline for its cancellation quote and returns the exact breakdown and a quote token (10 minutes). Nothing is cancelled. | path |
| POST | `/api/public/manage/bookings/{reference}/cancel/confirm` | Customer pass | Cancels with the airline once and refunds the original payment for the quoted amount; idempotent per quote. | `quote_token` |
| POST | `/api/public/manage/bookings/{reference}/cancel/request` | Customer pass | A cancellation request a person handles (hotels, tickets the airline will not cancel online). | `reason?` |
| POST | `/api/auth/mfa/verify-login` | Challenge token from `/login` | Second sign-in step for an account with two-step sign-in: authenticator or recovery code; 5 wrong codes lock the check 10 minutes. | `mfa_token`, `code` |
| GET | `/api/auth/mfa` | Dashboard token | Whether two-step sign-in is on and recovery codes left. | none |
| POST | `/api/auth/mfa/setup` | Dashboard token | Starts set-up (needs the password); returns the key and `otpauth` URI. | `password` |
| POST | `/api/auth/mfa/enable` | Dashboard token | Confirms a code, turns it on, returns 8 recovery codes once. | `code` |
| POST | `/api/auth/mfa/disable` | Dashboard token | Turns it off (password + code). | `password`, `code` |
| POST | `/api/auth/mfa/recovery-codes` | Dashboard token | Replaces the recovery codes (password + code). | `password`, `code` |
| POST | `/api/auth/sessions/revoke-all` | Dashboard token | Signs the user out on every device. | none |
| POST | `/api/public/contact` | None; 5/h/IP; hidden `website` honeypot | Saves a Contact Us message (201), then e-mails the team; a mail failure never fails the call. | `ContactMessageCreate`: `name`, `email`, `message` (10-3000), optional `company`, `phone`, `business_type`, `interest` |
| POST | `/api/public/demo-request` | None; 5/h/IP | "Request a demo" from the landing page (201). Sends notifications and optional Google Meet link. | Body `DemoRequestCreate`: `name`, `email`, `phone`, `agency_name?`, `preferred_slots[]` (max 10), `preferred_at?`, `timezone?`, `notes?` (max 1000) |
| GET | `/api/public/popular-searches` | Widget; feature `popular_searches` | Top routes, hotel cities and trips (last 30 days) with live prices attached. Sets `Cache-Control` and `Vary: X-Agency-Key`. | none |
| POST | `/api/public/trip-combo-viewed` | Widget; 30/10 min/IP | Fire-and-forget analytics event (204, cost 0). | `origin`, `destination` (query, 2-80) |
| POST | `/api/public/price-alerts` | Widget | Create a price alert (201). Flight needs origin and destination; hotel needs city (422 otherwise). | Body `PriceAlertCreate`: `kind` (`flight`\|`hotel`), `origin?`, `destination?`, `city?`, `email`, `phone?`, `observed_price?`, `currency?` (3) |

### Search and places

| Method | Path | Auth | Purpose | Query params |
|---|---|---|---|---|
| GET | `/api/public/places/suggestions` | Widget; 120/min/IP | Airport/city autocomplete (Duffel Places). Returns `{"places": []}` on any failure. | `query` (min 2, max 80) |
| GET | `/api/public/geolocate-origin` | Widget; 120/min/IP | Best-effort IP-to-IATA origin guess; `{"origin": null}` on any miss. | none |
| GET | `/api/public/flights/search` | Widget; feature `flights`; 60/10 min/IP; 402 if out of credits | Flight search, sorted by price, labelled. `sample: true` when mock data. 502 on upstream error. | `origin`, `destination` (2-80); `departure_date` (`^\d{4}-\d{2}-\d{2}$`, not in the past); `return_date?` (same pattern, not before departure); `adults` (1-9, default 1); `children` (0-8); `infants` (0-8, not more than adults, total max 9); `cabin_class` (`economy`\|`premium_economy`\|`business`\|`first`); `max_stops?` (0-2) |
| GET | `/api/public/hotels/search` | Widget; feature `hotels`; 60/10 min/IP; 402 if out of credits | Hotel search, sorted by price. `sample: true` when mock data. | `city` (2-80), `check_in`, `check_out` (ISO date, check-out after check-in), `adults` (1-9) |
| GET | `/api/public/flights/fare-options` | Widget | Fare tiers for one itinerary. 502 on failure. | `origin`, `destination`, `departure_date`, `return_date?`, `adults`, `children`, `infants` (same constraints as search), `itinerary_key` (1-500) |
| GET | `/api/public/flights/offers/{offer_id}/extras` | None | Bookable baggage services for an offer (empty list if expired). 503 if Duffel not configured, 502 on upstream error. | `offer_id` string |

### Booking and checkout

All booking endpoints except status/sync need an agency context (400 `Booking isn't available outside an agency's planner.` otherwise) and a configured booking gateway (409 if `BOOKING_PAYMENT_GATEWAY` provider is not enabled).

| Method | Path | Auth | Purpose | Body / params |
|---|---|---|---|---|
| POST | `/api/public/flights/book` | Widget (agency key required) | Revalidate the Duffel offer (410 gone, 409 price drift object) then start checkout, or hold the fare when `hold=true`. 201. | Body `FlightBookingRequest`: `name`, `email`, `phone`, `origin`, `destination`, `departure_date`, `return_date?`, `adults` (1-9), `total_amount`, `currency` (3), `offer_id`, `passenger_ids[]` (1-9), `passengers[]` (1-9; each: `title`, `gender` (1 char), `given_name`, `family_name`, `born_on`, `email`, `phone_number`, `passport_number?`, `passport_expiry?`, `passport_country?` (2)), `hold` (default false), `selected_baggage[]` (`service_id`, `quantity` 1-10, max 20 items) |
| POST | `/api/public/flights/holds/{order_request_id}/pay` | Widget (agency key required) | Start checkout to pay a held flight order (404 unknown, 409 not payable, 410 expired). 201. | `order_request_id` int |
| POST | `/api/public/hotels/book` | Widget (agency key required) | Start hotel checkout (201). Creates a lead and a payment session only; no Duffel Stays order is created (comment in `public.py`). | Body `HotelBookingRequest`: `name`, `email`, `phone`, `hotel_name`, `city`, `check_in`, `check_out`, `adults` (1-9), `total_amount`, `currency` (3) |
| POST | `/api/public/bookings/sync-payment` | None | Best-effort: asks the payment provider whether this payment was collected and applies it (idempotent). Always `{"ok": true}`. | `reference` (query, 1-200) |
| GET | `/api/public/bookings/status` | None | Poll booking/payment status for the confirmation page (404 unknown). | `session_id` (query, 8-200) |

### Files and shared links

| Method | Path | Auth | Purpose | Notes |
|---|---|---|---|---|
| POST | `/api/public/plans/{trip_search_id}/pdf` | Widget + visitor (owner check, 404 otherwise) | Upload the client-generated itinerary PDF (201). 422 on type/size, 502 on storage failure. | multipart `file`; max `MAX_UPLOAD_MB` |
| GET | `/api/public/proposals/{share_token}` | None (token) | Shared custom proposal (404 invalid). | `share_token` |
| GET | `/api/public/proposals/{share_token}/pdf` | None (token) | Proposal PDF. | `share_token` |
| GET | `/api/public/trip-plans/{share_token}` | None (token) | Shared trip plan. | `share_token` |
| GET | `/api/public/trip-plans/{share_token}/pdf` | None (token) | Trip plan PDF. | `share_token` |

## Auth (`/api/auth`)

Source: `app/platform/routers/auth.py`.

| Method | Path | Auth | Purpose | Body |
|---|---|---|---|---|
| POST | `/api/auth/login` | None; rate limited (see table) | Returns `{access_token, token_type:"bearer", user, agency}`. 401 bad credentials, 403 deactivated, 429 too many attempts. | `LoginRequest`: `email`, `password` |
| POST | `/api/auth/forgot-password` | None; `password` rate-limit policy plus 1 link/min/account | Always `{ok:true}` (no account enumeration). E-mails a one-time reset link valid 30 minutes when the address belongs to an active user and SMTP is configured. | `ForgotPasswordRequest`: `email` |
| POST | `/api/auth/reset-password` | None; the e-mailed token is the credential | Spends the link, sets the password, ends all earlier sessions. 400 if the link is invalid, used or expired; 422 if the password is too weak. | `ResetPasswordRequest`: `token`, `new_password` (10+ chars, mixed) |
| GET | `/api/agency/platform-fees` | Agent or admin; own agency only | The agency's fee rates (read-only), charged / reversed / paid / outstanding per currency, monthly and yearly totals and payments received. | none |
| GET | `/api/agency/platform-fees/entries` | Same | Fee transactions with booking references. | `limit`, `offset` |
| GET | `/api/agency/platform-fees/statement.csv` | Same | The fee statement as a spreadsheet. | none |
| POST | `/api/auth/signup` | None; 15/h/IP | Self-serve agency signup (201). Creates a `pending` agency plus owner user and returns a session. 409 if email or agency name taken. | `SignupRequest`: `agency_name` (2-120), `website` (3-500), `contact_phone` (5-40), `full_name` (2-120), `email`, `password` |
| GET | `/api/auth/me` | User | Current user and agency. | none |
| PATCH | `/api/auth/me` | User | Update own name/avatar. | `ProfileUpdate`: `full_name?` (2-120), `avatar_url?` |
| POST | `/api/auth/me/avatar` | User | Upload avatar image (201). 422 type/size, 502 storage. | multipart `file` |
| POST | `/api/auth/me/password` | User | Change own password (401 if current is wrong). | `ChangePasswordRequest`: `current_password`, `new_password` |

### Brand Studio (public)

`GET /api/public/site?preview=` the agency's published site configuration, the server-built legal block (platform documents with versions, responsibility and supplier notices) and the live custom pages' navigation entries. With a valid preview token for the same agency it returns the draft instead (403 for a wrong or expired token). The main website and direct traffic get `{"customized": false, "main": true}`. `GET /api/public/site/pages/{slug}?preview=` one live custom page (404 otherwise). `GET /api/public/site/by-domain?host=` the slug for a *verified* custom domain. `GET /api/public/legal/{kind}` the current platform legal document. See [BRAND_STUDIO.md](BRAND_STUDIO.md).

## Agency dashboard (`/api/agency`)

Source: `app/platform/routers/agency.py`. Prefix `/api/agency`. Every route is scoped to the caller's own agency. Auth column: **AU** = Agency user, **AA** = Agency admin.

### Realtime

| Method | Path | Auth | Purpose |
|---|---|---|---|
| WebSocket | `/api/agency/ws` | JWT in `?token=` (query, default `""`); role must be agency staff, else close code 4401 | Server-to-client push of WhatsApp activity (`app/platform/ws_manager.py`, in-process only). Inbound frames are discarded. |

### Overview, visitors, leads, bookings

| Method | Path | Auth | Purpose | Params / body |
|---|---|---|---|---|
| GET | `/api/agency/overview` | AU | Agency row plus analytics overview. | `days` (1-365, default 30) |
| GET | `/api/agency/visitors` | AU | Visitors (pseudonymised refs). | `days`, `limit` (1-100, default 25), `offset` |
| GET | `/api/agency/visitors/{visitor_id}` | AU | One visitor's detail (use the pseudonym from the list). | path |
| GET | `/api/agency/activity` | AU | Recent activity events. | `limit` (1-200, default 50) |
| GET | `/api/agency/feedback` | AU | Traveler feedback. | `limit` (1-100, default 25), `offset` |
| GET | `/api/agency/leads` | AU | Leads with `stale_count` and `whatsapp_needs_reply_count`. | `status?` (`new`\|`contacted`\|`quoted`\|`booked`\|`lost`), `q?` (max 100), `limit`, `offset` |
| GET | `/api/agency/leads/export.csv` | AU | CSV export of leads. | none |
| GET | `/api/agency/leads/{lead_id}` | AU | Lead detail. | path |
| PATCH | `/api/agency/leads/{lead_id}` | AU | Update lead. | `LeadUpdate`: `status?`, `notes?` (max 5000), `phone?` (max 40), `booking_value_cents?` (`ge=0, le=1_000_000_000`), `booking_currency` (3, default `USD`) |
| GET | `/api/agency/bookings` | AU | Real flight/hotel bookings. | `status?` (`pending`\|`on_hold`\|`booked`\|`failed`), `channel?` (`flight_booking`\|`flight_booking_hold`\|`hotel_booking`), `q?`, `limit`, `offset` |
| GET | `/api/agency/bookings/totals` | AU | Financial totals. | none |
| GET | `/api/agency/bookings/{lead_id}` | AU | Booking detail (404). | path |
| POST | `/api/agency/bookings/{lead_id}/cancel/quote` | AU | Preview a Duffel order cancellation refund (nothing cancelled). 404 / 502. | path |
| POST | `/api/agency/bookings/{lead_id}/cancel/confirm` | AA | Confirm cancellation (201). | path |

### Unpublished agencies (public API)

An agency whose credits reached zero stays fully online for 30 days (grace), then is **unpublished**. `GET /api/public/context` adds `service_paused` and `service_message` (true only once unpublished). While unpublished every action route answers **402** with the agency's name in `detail`: flight/hotel search, fare options, baggage extras, flight and hotel booking, price alerts, plan PDFs, chat turns (`/turn`, `/turn/stream`), `/leads`, `/recommendations`, and package enquiries for that agency's packages. Reads still work. `POST /api/public/continue-on-main` (`intent`) notes, without personal data, that a customer chose to continue on the main website and returns its URL. See [CREDITS_AND_PRICING.md](CREDITS_AND_PRICING.md).

Plans (admin) gain `platform_fee_bps` (booking fee for agencies on the plan; null = global) and `max_team_seats` (null = unlimited); `POST /api/agency/team` answers 409 over the limit. The agency's AI drafting routes (`/trip-plans/ai-generate`, `/ai-generate-from-text`, `/ai-itinerary`, `/leads/{id}/proposals`) answer 402 once the agency is unpublished.

### The main agency (admin)

| Method | Path | Auth | Purpose |
|---|---|---|---|
| GET | `/api/admin/main-agency` | SA | The platform-owned agency (Plan To Travel's main website): record, team, stats, WhatsApp channel. |
| POST | `/api/admin/main-agency/session` | SA | An explicit, audited, short-lived acting session in the main agency's dashboard (role `agency_admin`, no admin rights). See [MAIN_AGENCY.md](MAIN_AGENCY.md). |

`GET /api/admin/overview` also returns `main_agency` (its own funnel plus `independent_current`); `GET /api/admin/agencies` lists the main agency first with `is_platform_owned`. The admin PATCH refuses status/plan changes for it and the credits route refuses adjustments (409).

### WhatsApp inbox (the WhatsApp Leads page)

| Method | Path | Auth | Purpose | Params |
|---|---|---|---|---|
| GET | `/api/agency/whatsapp/inbox` | AU | One row per customer of the agency, newest message first: name, email, lead status, last-message preview, unread count, latest TRP reference, handoff flag. | `q?` (name, phone, email or TRP ref), `filter` (`all`\|`unread`\|`open`\|`handoff`\|`closed`\|`follow_up`\|`mine`), `limit`, keyset cursor `before_at` + `before_id` (the last row's `last_at` and `id`); returns `has_more` |
| GET | `/api/agency/whatsapp/inbox/{conversation_id}/messages` | AU | The newest page of one conversation (oldest-first inside the page) plus `has_more`; 404 for another agency's id. Does not mark it read. | `before_id?`, `limit` (1-100) |
| POST | `/api/agency/whatsapp/inbox/{conversation_id}/read` | AU | Clears the unread count (204). | none |
| POST | `/api/agency/whatsapp/inbox/start` | AU | Open (or find) a chat with a lead of this agency, or with a new number (it becomes a lead, source `whatsapp_outreach`). Sends nothing. 404 for another agency's lead, 422 for a bad number. | `lead_id` **or** `phone` (+ `name?`) |
| POST | `/api/agency/whatsapp/inbox/{conversation_id}/template` | AU | Send the agency's approved outreach template (the only message WhatsApp allows outside the 24-hour window). Stores it in the chat and starts a takeover. 409 if no template is configured; 502 with Meta's reason if it rejects it. | none |
| PUT | `/api/agency/whatsapp/outreach-template` | AA | Name, language and (optional) text of the agency's approved template; `{{1}}` = customer's first name, `{{2}}` = agency name. | `name?` (`[a-z0-9_]+`), `language`, `body?` |
| GET | `/api/agency/whatsapp/inbox/{conversation_id}/profile` | AU | The customer's profile: contact details (full number), lead status/source/notes, first message, last inbound time, message counts, recent TRP references with destinations, language, follow-up consent and assignee. | none |
| GET | `/api/agency/whatsapp/inbox/{conversation_id}/links` | AU | Every link and file the AI or an agent sent in this chat (itinerary and proposal PDFs, payment links), newest first, labelled; `is_pdf` marks documents. Read from the whole history, not just the loaded page. | none |
| POST | `/api/agency/whatsapp/inbox/{conversation_id}/lifecycle` | AU | Agent closes, reopens, pauses or flags the chat for follow-up. 409 if the customer opted out of follow-ups. Sends nothing to the customer. | `state` (`active`\|`paused`\|`closed`\|`follow_up_required`), `reason?` |
| POST | `/api/agency/whatsapp/inbox/{conversation_id}/assign` | AU | Assign the chat to yourself or clear it (an id is never taken from the request). | `assign_to_me` (bool) |
| GET | `/api/agency/whatsapp/inbox/{conversation_id}/history` | AU | Audit trail of lifecycle changes, opt-outs and assignments (who, when, why). | none |

The messages endpoint also returns `window_open` / `window_closes_at` (the 24-hour reply window, counted from the customer's last message) and `template_configured`; `POST /api/agency/leads/{id}/whatsapp/reply` answers 409 while the window is closed. It also returns `delivered_through` and `read_through` (every message sent at or before those times has reached / been read on the customer's phone) and `ai_resume_minutes` (how long the AI waits after an agent's last reply before taking the chat back).

Realtime: the `/api/agency/ws` event `{type: "whatsapp_message", wa_id, phase?}` is sent twice per customer message — immediately on arrival (`phase: "received"`, with `name`, full `phone`, `email`, `ai_will_reply`, `preview`, `conversation_id`, `message_id`) and again after the reply; a delivery receipt sends `phase: "status"`. Messages in the inbox carry `delivery_status` (`sent`\|`delivered`\|`read`\|`failed`) and `delivery_error` for messages an agent sent.

### WhatsApp per lead

| Method | Path | Auth | Purpose | Body |
|---|---|---|---|---|
| POST | `/api/agency/leads/{lead_id}/whatsapp/start` | AU | Start a WhatsApp conversation with a lead (201). | none |
| GET | `/api/agency/leads/{lead_id}/whatsapp` | AU | Conversation and `human_takeover` state. | none |
| POST | `/api/agency/leads/{lead_id}/whatsapp/reply` | AU | Send a staff reply (201). Sets `human_takeover` on. | `WhatsAppReplySend`: `text` (1-4000) |
| POST | `/api/agency/leads/{lead_id}/whatsapp/resume-ai` | AU | Hand the conversation back to the AI. Returns `{human_takeover}`. | none |

### Proposals (per lead and custom)

| Method | Path | Auth | Purpose | Body / params |
|---|---|---|---|---|
| POST | `/api/agency/leads/{lead_id}/proposals` | AU | Generate tiered proposals from the lead's latest search (503 if no LLM). | none |
| POST | `/api/agency/leads/{lead_id}/proposals/send` | AU | Send one proposal over WhatsApp (201). | `ProposalSend`: `destination` (1-200), `label` (1-40), `title` (1-200), `pitch` (max 2000), `total_price` (`ge=0`), `currency` (3), `flight?`, `hotel?`, `itinerary_text` (max 20000) |
| POST | `/api/agency/leads/{lead_id}/proposals/send-email` | AU | Send one proposal by email (201). Needs SMTP. | `ProposalSendEmail` (ProposalSend plus `to_email?`) |
| POST | `/api/agency/leads/{lead_id}/proposals/send-all` | AU | Send up to 5 tiers at once (201). | `ProposalSendAll`: `destination`, `proposals[]` (1-5) |
| POST | `/api/agency/leads/{lead_id}/proposals/save` | AU | Save a tier as a custom proposal (201). | `ProposalTierSaveFromLeadRequest` (`is_template`, `label`, `title`, `pitch`, `total_price`, `currency`, `flight?`, `hotel?`, `itinerary_text`) |
| GET | `/api/agency/proposals` | AU | Sent proposals. | `search?` (max 200), `sort` (default `recent`), `limit`, `offset` |
| GET | `/api/agency/proposals/custom` | AU | List custom proposals. | `is_template?`, `search?`, `sort`, `limit`, `offset` |
| POST | `/api/agency/proposals/custom` | AU | Create (201). | `CustomProposalCreate`: `lead_id?`, `title` (1-200), `destination?`, `cover_image_url?`, `price?` (`ge=0`), `currency`, `valid_until?`, `summary?` (max 4000), `blocks[]` (max 60; `type` `text`\|`image`\|`link`), `is_template` |
| GET | `/api/agency/proposals/custom/{proposal_id}` | AU | Get one. | path |
| PATCH | `/api/agency/proposals/custom/{proposal_id}` | AU | Update. | `CustomProposalUpdate` (all optional) |
| DELETE | `/api/agency/proposals/custom/{proposal_id}` | AU | Delete (204). | path |
| POST | `/api/agency/proposals/custom/{proposal_id}/duplicate` | AU | Duplicate (201). | path |
| GET | `/api/agency/proposals/custom/{proposal_id}/pdf` | AU | PDF render. | path |
| POST | `/api/agency/proposals/custom/{proposal_id}/send-email` | AU | Email it. | `ProposalSendEmailRequest`: `to_email?` |
| POST | `/api/agency/proposals/custom/{proposal_id}/send-whatsapp` | AU | WhatsApp it. | `ProposalSendWhatsAppRequest`: `to_phone?` |
| POST | `/api/agency/proposals/ai-assist` | AU | LLM-assisted proposal text (503 if no LLM). | `ProposalAiAssistRequest`: `brief` (1-1000), `current_text?` (max 20000) |
| POST | `/api/agency/proposals/preview-pdf` | AU | Render a PDF preview without saving. | `ProposalSend` |
| POST | `/api/agency/proposals/from-planner` | AU | Generate tiers from planner results. | `ProposalGenerateFromPlannerRequest`: `trip_request`, `flight_options[]` (max 20), `hotel_options[]` (max 20) |
| POST | `/api/agency/proposals/from-planner/save` | AU | Save a planner tier (201). | `ProposalTierSaveRequest` (as above plus `lead_id?`, `trip_request`) |

### Trip plans

| Method | Path | Auth | Purpose | Body / params |
|---|---|---|---|---|
| GET | `/api/agency/trip-plans` | AU | List. | `is_template?`, `source?`, `search?`, `sort`, `limit`, `offset` |
| GET | `/api/agency/trip-plans/generated` | AU | Trip searches generated on the agency's website. | `search?`, `sort`, `limit`, `offset` |
| POST | `/api/agency/trip-plans/generated/{trip_search_id}/follow-up` | AU | Email or WhatsApp a nudge about a visitor's trip. | `TripSearchFollowUpRequest`: `channel` (`email`\|`whatsapp`), `to_email?`, `to_phone?` |
| POST | `/api/agency/trip-plans` | AU | Create (201). | `TripPlanCreate`: `title` (1-200), `origin?`, `destination?`, `start_date?`, `end_date?`, `adults` (1-20), `budget?`, `currency`, `cover_image_url?`, `summary?`, `itinerary_text?` (max 40000), `flight?`, `hotel?`, `total_price?`, `is_template`, `lead_id?` |
| GET | `/api/agency/trip-plans/{plan_id}` | AU | Get. | path |
| PATCH | `/api/agency/trip-plans/{plan_id}` | AU | Update. | `TripPlanUpdate` (all optional) |
| DELETE | `/api/agency/trip-plans/{plan_id}` | AU | Delete (204). | path |
| POST | `/api/agency/trip-plans/{plan_id}/duplicate` | AU | Duplicate (201). | path |
| GET | `/api/agency/trip-plans/{plan_id}/pdf` | AU | PDF. | path |
| POST | `/api/agency/trip-plans/{plan_id}/send-email` | AU | Email it. | `TripPlanSendEmailRequest`: `to_email?` |
| POST | `/api/agency/trip-plans/{plan_id}/send-whatsapp` | AU | WhatsApp it. | `TripPlanSendWhatsAppRequest`: `to_phone?` |
| POST | `/api/agency/trip-plans/ai-generate` | AU | AI-generate a plan (503 if no LLM). | `TripPlanAiGenerateRequest`: `destination` (1-200), `origin?`, dates, `adults` (1-20), `budget?`, `currency`, `preferences?` (max 1000), `wants_flights`, `wants_hotels` |
| POST | `/api/agency/trip-plans/ai-generate-from-text` | AU | AI-generate from a free-text request. | `TripPlanAiFromTextRequest`: `request` (1-1000), `wants_flights`, `wants_hotels` |
| POST | `/api/agency/trip-plans/from-planner` | AU | Save the AI planner's result as a plan (201). | `TripPlanFromPlannerRequest`: `trip_request`, `selected_flight?`, `selected_hotel?`, `itinerary_text?`, `lead_id?`, `is_template` |
| POST | `/api/agency/trip-plans/ai-itinerary` | AU | AI itinerary assist. | `TripPlanItineraryAssistRequest`: `destination` (1-200), `brief?` (max 1000), `current_itinerary?` (max 40000), etc. |

### Packages and uploads

| Method | Path | Auth | Purpose | Body |
|---|---|---|---|---|
| GET | `/api/agency/packages` | AU | The agency's packages. | none |
| POST | `/api/agency/packages` | AA | Create (201). A super admin reviews packages via `/api/admin/packages/{package_id}/review`. | `PackageCreate`: `title` (3-140), `destination` (2-120), `duration_days` (1-90), `price` (`ge=0, le=10_000_000`), `currency`, `summary` (10-2000), `highlights[]` (max 12), `image_url?`, `gallery_urls[]` (max 10) |
| PATCH | `/api/agency/packages/{package_id}` | AA | Update. | `PackageUpdate` (all optional) |
| DELETE | `/api/agency/packages/{package_id}` | AA | Withdraw. | path |
| POST | `/api/agency/packages/ai-copy` | AA | LLM-written package copy (503 if no LLM). | `PackageAiCopyRequest`: `title`, `destination`, `duration_days`, `notes?` (max 500) |
| POST | `/api/agency/uploads` | AA | Upload an image/PDF to storage (201); returns URL. 422 type/size, 502 storage. | multipart `file` |

### Billing

| Method | Path | Auth | Purpose | Body |
|---|---|---|---|---|
| GET | `/api/agency/billing` | AU | Plan, credits, invoices, gateway status. | none |
| POST | `/api/agency/billing/checkout` | AA | Create an invoice and start checkout (201). | `CheckoutRequest`: `plan_id` |
| POST | `/api/agency/billing/invoices/{invoice_id}/checkout` | AA | (Re)start checkout for an existing invoice. | none |
| POST | `/api/agency/billing/invoices/{invoice_id}/sync-stripe` | AU | Reconcile a Stripe invoice. | none |
| POST | `/api/agency/billing/invoices/{invoice_id}/sync-paddle` | AU | Reconcile a Paddle invoice. | none |
| GET | `/api/agency/billing/invoices/{invoice_id}/refund-quote` | AU | Refund quote. | none |
| POST | `/api/agency/billing/invoices/{invoice_id}/refund-request` | AA | Request a refund (201). | `RefundRequestCreate`: `reason` (10-500) |
| GET | `/api/agency/billing/refund-requests` | AU | Own refund requests. | none |
| POST | `/api/agency/billing/invoices/{invoice_id}/cancel` | AA | Cancel an unpaid invoice. | none |

### Settings, WhatsApp channel, team

| Method | Path | Auth | Purpose | Body |
|---|---|---|---|---|
| GET | `/api/agency/settings` | AU | Agency settings. | none |
| PATCH | `/api/agency/settings` | AA | Update. | `AgencySettingsUpdate`: `name?` (2-120), `contact_phone?`, `website?`, `brand_color?`, `logo_url?`, `default_language?` (`en`\|`ar`), `notify_new_leads?`, `lead_notification_email?` (max 254), `display_currency?` (3) |
| POST | `/api/agency/settings/rotate-key` | AA | Rotate the public `pk_` key. | none |
| GET | `/api/agency/whatsapp` | AU | Connected WhatsApp channel status. | none |
| POST | `/api/agency/whatsapp/test` | AA | Send a test message. | `WhatsAppTestMessage`: `to` |
| POST | `/api/agency/whatsapp/request` | AA | Ask the platform team to set up WhatsApp (201). | `WhatsAppRequestCreate`: `note?` (max 1000) |
| GET | `/api/agency/team` | AU | Team members. | none |
| POST | `/api/agency/team` | AA | Add member (201). | `TeamMemberCreate`: `full_name` (2-120), `email`, `password`, `role` (`agency_admin`\|`agency_agent`, default agent) |
| PATCH | `/api/agency/team/{member_id}` | AA | Activate/deactivate. | `ActiveToggle`: `is_active` |

### Brand Studio (agency admin, `/api/agency/site`)

Agency admins only; the main agency gets 403; an entitlement switched off gets 403. `GET /` the draft, publish state, pages, versions, domain, contrast warnings, presets, fonts and the section schema. `PUT /draft` `{config}` validates and saves the draft (422 with a readable message). `POST /preset` `{preset}`, `POST /starter-home`, `POST /publish` `{note}` (atomic, new version), `POST /discard`, `POST /versions/{n}/restore` (into the draft), `POST /preview-token`. Pages: `GET|PUT|DELETE /pages/{slug}`, `POST /pages/{slug}/status?status=draft|live` (draft takes it down at once). Domain: `PUT /domain` `{domain}`, `POST /domain/verify`, `DELETE /domain`.

## Agency AI planner (`/api/agency/ai-planner`)

Source: `app/platform/routers/agency_planner.py`. Same LangGraph engine as the widget chat, owned by `(agency_id, user.id)` through a synthetic visitor id `agencyuser-<id>`. All routes: **Agency user**. Not rate limited here.

| Method | Path | Purpose | Body |
|---|---|---|---|
| POST | `/api/agency/ai-planner/threads` | Create thread (201, `is_agency_internal`). | Optional `{title?}` |
| GET | `/api/agency/ai-planner/threads` | List own threads. | none |
| DELETE | `/api/agency/ai-planner/threads/{thread_id}` | Delete (204). | none |
| GET | `/api/agency/ai-planner/threads/{thread_id}/messages` | Messages. | none |
| POST | `/api/agency/ai-planner/threads/{thread_id}/turn` | Run a turn (`internal=True`). Exactly one of `message`/`resume`, else 400. 503 / 502 as in chat. | `TurnRequest` |

There is no `/searches` or `/turn/stream` variant for this router.

## Super admin (`/api/admin`)

Source: `app/platform/routers/admin.py`. The router has `dependencies=[Depends(require_super_admin)]`, so every route needs a **Super admin** bearer token. Most mutating routes also write to the admin audit log (`repo.record_admin_action`, 23 call sites in this file).

| Method | Path | Purpose | Params / body |
|---|---|---|---|
| GET | `/api/admin/overview` | Platform overview. | `days` (1-365, default 30) |
| GET | `/api/admin/agencies` | List agencies (no pagination params). | `status?` (`pending`\|`active`\|`suspended`), `q?` (max 100) |
| GET | `/api/admin/agencies/export.csv` | CSV export. | same filters |
| POST | `/api/admin/agencies` | Create agency plus owner (201). | `AdminAgencyCreate`: `name` (2-120), `contact_email`, `contact_phone?`, `website?`, `owner_full_name`, `owner_email`, `owner_password`, `activate` (default true) |
| GET | `/api/admin/agencies/{agency_id}` | Agency detail. | path |
| PATCH | `/api/admin/agencies/{agency_id}` | Update. | `AdminAgencyUpdate`: `status?`, `default_language?`, `enabled_features?` (dict of bool; keys `plan_with_ai`, `flights`, `hotels`, `packages`, `popular_searches`), `plan_id?`, `clear_plan`, `refund_eligible?`, `booking_markup_bps?`, plus name/contact fields |
| POST | `/api/admin/agencies/{agency_id}/credits` | Adjust credits. | `CreditAdjust`: `delta` (`ge=-1_000_000, le=1_000_000`), `reason` (3-200) |
| GET | `/api/admin/whatsapp-requests` | Pending WhatsApp setup requests. | none |
| POST | `/api/admin/whatsapp-requests/{agency_id}/dismiss` | Dismiss one. | none |
| POST | `/api/admin/agencies/{agency_id}/whatsapp` | Connect a WhatsApp channel (201). | `WhatsAppChannelConnect`: `phone_number_id` (5-40), `access_token?` (max 4000), `waba_id?`, `display_phone_number?`, `app_secret?` (max 200) |
| DELETE | `/api/admin/agencies/{agency_id}/whatsapp` | Disconnect (204). | none |
| POST | `/api/admin/agencies/{agency_id}/whatsapp/test` | Send a test message. | `WhatsAppTestMessage` |
| GET | `/api/admin/leads` | Cross-agency leads. | `source?` (`plan_download`\|`package_enquiry`\|`whatsapp`\|`flight_booking`\|`flight_booking_hold`\|`hotel_booking`), `status?`, `q?`, `limit` (1-100), `offset` |
| GET | `/api/admin/leads/{lead_id}` | Lead detail. | path |
| GET | `/api/admin/leads/{lead_id}/whatsapp` | WhatsApp transcript. | path |
| GET | `/api/admin/bookings` | Cross-agency bookings. | `agency_id?`, `status?`, `channel?`, `q?`, `limit`, `offset` |
| GET | `/api/admin/bookings/totals` | Totals. | `agency_id?` |
| GET | `/api/admin/platform-fees/defaults` | The default platform fee (new agencies) and the direct-booking markup in force, per product. | none |
| GET | `/api/admin/platform-fees/agencies/{agency_id}` | One agency's fee per product (default or custom, who set it, when), its fee history and what it owes. | path |
| GET | `/api/admin/finance/platform-fees` | Platform revenue from fees and direct markups by product, agency and month, with collected and outstanding fees. Legacy commissions are listed apart. | none |
| GET | `/api/admin/finance/platform-fees/entries` | Fee transactions with booking references. | `agency_id?`, `limit`, `offset` |
| GET | `/api/admin/notifications` | Super Admin: the notification bell. Alerts still waiting, newest first, and how many (`items`, `count`). | `limit` |
| POST | `/api/admin/notifications/{id}/dismiss` | Dismisses one alert (404 if already gone); returns the new `count`. | path |
| POST | `/api/admin/notifications/dismiss-all` | Dismisses everything waiting. | none |
| WS | `/api/admin/notifications/ws?token=` | Live push for the bell (Super Admin token, re-checked in the database): `admin_notification` for a new alert, `admin_notification_count` after a dismissal. | query `token` |
| GET | `/api/admin/contact-messages` | Contact Us messages, newest first; each carries `email_status` (`sent`\|`failed`\|`disabled`). | `limit`, `offset` |
| GET | `/api/admin/demo-requests` | Demo requests. | `status?` (`new`\|`contacted`\|`scheduled`\|`completed`\|`dismissed`), `limit`, `offset` |
| GET | `/api/admin/demo-requests/{request_id}` | Detail. | path |
| PATCH | `/api/admin/demo-requests/{request_id}` | Update status. | `DemoRequestUpdate`: `status` |
| PATCH | `/api/admin/users/{user_id}` | Activate/deactivate a user. | `ActiveToggle` |
| POST | `/api/admin/users/{user_id}/reset-password` | Reset another user's password. | `PasswordReset`: `new_password` |
| GET | `/api/admin/packages` | Packages for review. | `status?` (`pending`\|`live`\|`scheduled`\|`expired`\|`rejected`\|`removed`) |
| POST | `/api/admin/packages/{package_id}/review` | Approve/reject/remove. | `PackageReview`: `action` (`approve`\|`reject`\|`remove`), `starts_at?`, `ends_at?`, `note?` (max 1000) |
| GET | `/api/admin/plans` | List plans. | none |
| POST | `/api/admin/plans` | Create (201). | `PlanCreate`: `code` (2-60, `^[a-z0-9-]+$`), `name` (2-80), `billing_type` (`monthly`\|`annual`\|`credits`), `price_cents` (0-100,000,000), `currency`, `included_credits` (0-10,000,000), `description?`, `features[]` (max 20), `is_active`, `sort_order` |
| PATCH | `/api/admin/plans/{plan_id}` | Update. | `PlanUpdate` (all optional) |
| GET | `/api/admin/invoices` | List invoices. | `status?` (`pending`\|`paid`\|`cancelled`) |
| POST | `/api/admin/invoices` | Create (201). | `InvoiceCreate`: `agency_id`, `plan_id?`, `description?` (max 300), `amount_cents?`, `credits?`, `currency` |
| POST | `/api/admin/invoices/{invoice_id}/mark-paid` | Manually mark paid. | none |
| POST | `/api/admin/invoices/{invoice_id}/cancel` | Cancel. | none |
| GET | `/api/admin/audit-log` | Audit log. | `agency_id?`, `action?`, `limit` (1-200, default 50), `offset` |
| GET | `/api/admin/audit-log/actions` | Distinct action names. | none |
| GET | `/api/admin/providers` | Provider kill-switch status. | none |
| PATCH | `/api/admin/providers/{provider}` | Enable/disable a provider (404 unknown). Known: `duffel_stays`, `duffel_flights` (`repo.KNOWN_PROVIDERS`). | `ProviderStatusUpdate`: `enabled`, `message?` (max 300) |
| GET | `/api/admin/payment-gateway` | Primary SaaS-billing gateway. | none |
| PATCH | `/api/admin/payment-gateway` | Switch primary. | `PaymentGatewayUpdate`: `primary` (`stripe`\|`paddle`) |
| GET | `/api/admin/paddle-wallet` | Paddle wallet transactions. | `limit` (1-200, default 20), `offset` |
| GET | `/api/admin/refund-policy` | Refund policy. | none |
| PATCH | `/api/admin/refund-policy` | Update. | `RefundPolicyUpdate`: `fee_bps` (0-10000), `platform_fee_bps` (0-10000), `window_days` (1-365) |
| GET | `/api/admin/refund-requests` | List. | `status?` (`pending`\|`processing`\|`refunded`\|`rejected`\|`failed`\|`cancelled`), `limit` (1-200, default 50), `offset` |
| GET | `/api/admin/refund-requests/{request_id}` | Detail. | path |
| POST | `/api/admin/refund-requests/{request_id}/approve` | Approve (issues gateway refund). | `RefundReview`: `note?` (max 500) |
| POST | `/api/admin/refund-requests/{request_id}/reject` | Reject. | `RefundReview` |
| POST | `/api/admin/refund-requests/{request_id}/sync` | Re-check gateway status. | none |
| POST | `/api/admin/refund-requests/{request_id}/cancel` | Cancel. | `RefundReview` |
| POST | `/api/admin/refund-requests/{request_id}/mark-refunded` | Manually mark refunded. | none |

### Booking payments, refunds and operations

Public: `GET /api/public/pay/resolve?t=|txn=&agency=` the server's verdict on a payment link (`ready` / `processing` / `paid` / `expired` / `failed` / `cancelled` / `invalid` / `unavailable`; only `ready` returns the transaction id); `POST /api/public/booking-refunds` `{transaction_id, email, reason, amount_cents?}` (request only, no money moves); `POST /api/public/booking-refunds/status` `{transaction_id, email}`. `GET /api/public/bookings/status` also asks Paddle about a payment it has not seen settle. Agency (`/api/agency`): `GET /booking-cases`, `POST /booking-cases/{id}` (admin), `POST /booking-cases/{id}/refund` (admin; opens a refund request on the customer's behalf, no money moves), `GET /customer-refunds`, `GET /customer-refunds/{id}`, `POST /customer-refunds/{id}/respond` (add information; an agency cannot decide). Super admin (`/api/admin`): `GET /operations`, `POST /operations/reconcile`, `GET /customer-refunds?status=`, `GET /customer-refunds/{id}`, `POST /customer-refunds/{id}/decision` (**only Super Admin decides**: `action` start_review | request_info | reject | approve, `confirm`, `supplier_cancellation_done`, `amount_cents`), `POST /customer-refunds/{id}/check`. See [PAYMENTS_AND_REFUNDS.md](PAYMENTS_AND_REFUNDS.md).

### Legal documents (super admin, `/api/admin/legal`)

`GET /` all versions. `POST /` `{kind, title, body, effective_date}` publishes a new version and makes it current (`terms`, `privacy`, `billing`, `acceptable_use`, `responsibility`, `supplier_notice`).

## Webhooks

All three are unauthenticated by design and trust a provider signature. Each returns 404 when its secret is not configured. See [INTEGRATIONS](INTEGRATIONS.md) for setup and behaviour.

| Method | Path | Source | Verification | Notes |
|---|---|---|---|---|
| GET | `/api/whatsapp/webhook` | `app/platform/routers/whatsapp.py` | `hub.mode=subscribe` and `hub.verify_token` equals `WHATSAPP_WEBHOOK_VERIFY_TOKEN` (constant-time). 403 on mismatch. Echoes `hub.challenge` as text/plain. | Query aliases `hub.mode`, `hub.verify_token`, `hub.challenge`. 404 if `WHATSAPP_WEBHOOK_VERIFY_TOKEN` is blank. |
| POST | `/api/whatsapp/webhook` | same | `X-Hub-Signature-256` HMAC checked per agency only if that channel stored an `app_secret`; mismatching messages are dropped. | Always returns `{"status":"ok"}` once the body parses as JSON. |
| POST | `/api/stripe/webhook` | `app/platform/routers/stripe_webhook.py` | `Stripe-Signature` via `stripe.Webhook.construct_event`. 400 on missing/invalid. | Needs `STRIPE_SECRET_KEY` and `STRIPE_WEBHOOK_SECRET`. Acts on `checkout.session.completed` with `payment_status=paid`; 500 on DB error so Stripe retries; 200 `{"received":true}` otherwise. |
| POST | `/api/paddle/webhook` (agency software billing only) | `app/platform/routers/paddle_webhook.py` | `Paddle-Signature` (`ts=..;h1=..`) HMAC-SHA256. 400 on missing/invalid. | Needs `PADDLE_API_KEY` and `PADDLE_WEBHOOK_SECRET`. Acts on `transaction.completed` and `adjustment.updated`. |

## MCP

`app/main.py` mounts `FastApiMCP` (`fastapi_mcp`) at `/mcp` (HTTP/SSE). It exposes the routes above that are not excluded by tag: `exclude_tags=["auth","agency","admin","public","stripe","whatsapp"]`. Observations from the code: the legacy `/plan-trip`, `/tools/*` and `/health` routes are exposed with their `operation_id`s; routes tagged `chat`, `paddle` and `agency-ai-planner` are not in the exclude list. Whether those become MCP tools was not tested.

## curl examples

Header values below are placeholders. Chat examples follow the README "Chat API" section.

```bash
# 1. Create a chat thread (X-Agency-Key optional; omit for the platform's own site)
H='-H X-Visitor-Id:my-test-visitor-01'   # add -H X-Agency-Key:pk_... for an agency widget
curl -X POST $H http://127.0.0.1:8000/api/threads

# 2. Send a turn (reply to an interrupt with {"resume": {...}} instead of "message")
curl -X POST $H http://127.0.0.1:8000/api/threads/<id>/turn \
  -H "Content-Type: application/json" \
  -d '{"message": "Plan for me a trip for 7 days to Japan"}'

# 3. Public flight search (constraints from the Query() signature)
curl -G http://127.0.0.1:8000/api/public/flights/search \
  -H "X-Visitor-Id: my-test-visitor-01" -H "X-Agency-Key: pk_<key>" \
  --data-urlencode "origin=DXB" --data-urlencode "destination=LHR" \
  --data-urlencode "departure_date=2026-12-01" --data-urlencode "adults=1" \
  --data-urlencode "cabin_class=economy"

# 4. Dashboard login, then an authenticated call
TOKEN=$(curl -s -X POST http://127.0.0.1:8000/api/auth/login \
  -H "Content-Type: application/json" \
  -d '{"email":"owner@example.com","password":"<password>"}' | python -c "import sys,json;print(json.load(sys.stdin)['access_token'])")
curl "http://127.0.0.1:8000/api/agency/leads?status=new&limit=25" -H "Authorization: Bearer $TOKEN"
```

## Commissions, earnings, bookings and invoices

See [COMMISSIONS_AND_EARNINGS.md](COMMISSIONS_AND_EARNINGS.md), [BOOKING_PAYMENTS_AND_INVOICES.md](BOOKING_PAYMENTS_AND_INVOICES.md) and [TRAVEL_PAYMENT_ARCHITECTURE.md](TRAVEL_PAYMENT_ARCHITECTURE.md).

Agency (`/api/agency`, read-only for commissions and earnings): `GET /commissions` (the rates that apply now per product and the policy history; `editable: false`; there is no write endpoint), `GET /earnings` (rates, booking value, per-currency accrued / pending / payable / in settlement / paid / reversed / balance), `GET /earnings/entries` (booking-level, filter by status), `GET /earnings/settlements`, `GET /earnings/statement.csv`, `GET /bookings-table` and `GET /bookings-table/{id}` (search `q`; filters `payment_status`, `supplier_status`, `refund_status`, `settlement_status`, `product`, `channel`, `date_from`, `date_to`; `sort`, `descending`, `limit`, `offset`), `GET /booking-invoices`, `POST /booking-invoices/{id}/link` (signed 15-minute PDF link), `POST /customer-refunds/{id}/respond`, `POST /bookings/{lead}/cancel/confirm` (requests a cancellation and refund; decides nothing).

Super admin (`/api/admin`): commission policy `GET/POST /commission-policies`, `POST /commission-policies/{id}/end`, `GET /commission-policies/effective?agency_id=&product=`; finance `GET /finance/agencies`, `/finance/overview`, `/finance/entries`, `/finance/settlements` (`POST` creates a draft, `POST .../{id}/paid {reference}`, `POST .../{id}/cancel`), `POST /finance/receipts`, `GET /finance/reconciliation`, `GET /finance/arrangement`, `PUT /finance/bookings/{id}/supplier-commission`; `GET /bookings-table` (adds `agency_id`, `supplier`, provider, earned amounts, settlement status, net revenue, the quote snapshot) and `/bookings-table/{id}`, `GET /booking-invoices`, `POST /booking-invoices/{id}/link`; refunds `GET /customer-refunds`, `POST /customer-refunds/{id}/decision` (`start_review` | `request_info` | `reject` | `approve` | `retry`; approval cancels a live airline order itself unless `supplier_cancellation_done`), `POST /customer-refunds/{id}/supplier-quote`, `POST /customer-refunds/{id}/check`. Every settlement, receipt and policy action is written to the admin audit log.

Public (`/api/public`, no login): `GET /refund-policy`; `POST /my-booking` `{transaction_id | booking reference, email}`; `POST /booking-invoices/link` `{transaction_id, email, invoice_id}`; `GET /invoices/{token}/pdf` (the signed link; 410 expired, 404 otherwise; `?download=1`); `POST /sandbox/pay {t, outcome}` (test provider only, 404 otherwise); `POST /bookings/sync-payment?reference=`; `GET /bookings/status?session_id=<reference>`. `POST /flights/book`, `/hotels/book` and `/flights/holds/{id}/pay` return `{provider, reference, redirect_url, pay_url, checkout_url}` (409 when no travel payment provider is enabled). `POST /hotels/book` takes `hotel_id`, re-checks the price on the server and returns 409 `{message, new_total_amount, new_currency, new_customer_amount}` when it moved; hotel search options carry `customer_price` and `customer_currency`. An invalid commission, tax or fee configuration returns 409 from any checkout.
