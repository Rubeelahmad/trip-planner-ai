# Integrations

Every third-party service the backend actually talks to, taken from the code in `app/`. Environment variable names are the upper-case form of the `Settings` fields in `app/config.py` (pydantic-settings, `.env`, unknown keys ignored). Endpoint details are in [API_REFERENCE](API_REFERENCE.md).

## Summary

| Integration | Purpose | Required? | Main files |
|---|---|---|---|
| [Duffel](#duffel-flights-places-stays) | Flight search/booking, place autocomplete, hotel (Stays) search | Optional (mock fallback) | `app/tools/duffel_client.py`, `flights.py`, `hotels.py` |
| [Open-Meteo](#open-meteo-weather) | Weather forecast | Keyless | `app/tools/weather.py` |
| [Nominatim](#nominatim-geocoding) | Geocoding | Keyless | `app/tools/geocode.py` |
| [ip-api.com](#ip-geolocation) | IP to city auto-fill | Keyless | `app/tools/ip_geolocation.py` |
| [open.er-api.com](#currency) | FX rates | Keyless | `app/tools/currency.py` |
| [Paddle](#paddle) | Agency software billing only (never travel) | Optional | `app/platform/paddle_gateway.py`, `routers/paddle_webhook.py` |
| [Travel payment provider](#travel-payment-provider) | Traveller flight and hotel payments and refunds | Disabled by default | `app/platform/travel_payments/` |
| [Stripe](#stripe) | Same, alternative gateway | Optional | `app/platform/stripe_gateway.py`, `routers/stripe_webhook.py` |
| [WhatsApp Cloud API](#whatsapp-cloud-api) | Lead channel, AI chat, human takeover | Optional | `app/platform/whatsapp_gateway.py`, `routers/whatsapp.py` |
| [SMTP email](#email-smtp) | Notifications, proposals | Optional | `app/platform/email_gateway.py`, `notifications.py` |
| [Google Calendar](#google-calendar) | Meet link for demo calls | Optional | `app/platform/google_calendar.py` |
| [S3 / R2 storage](#s3--r2-storage) | Uploads and PDFs | Optional (local disk default) | `app/platform/storage.py` |
| [Redis](#redis) | Read-through cache, locks | Optional | `app/platform/cache.py`, `app/tools/search_cache.py` |
| [Groq / OpenAI](#llm-groq--openai) | Chat planner LLM, voice transcription | One key required for AI features | `app/llm.py`, `whatsapp_gateway.py` |
| [Anthropic (legacy)](#anthropic-legacy) | Legacy `/plan-trip` | Optional | `app/agent.py` |

PostgreSQL is also required but is not a third-party API; see [DATABASE_SCHEMA](DATABASE_SCHEMA.md).

## Shared HTTP client (`app/tools/http.py`)

All outbound HTTP calls go through `new_client(timeout=15, **kwargs)`, which returns an `httpx.AsyncClient` with `verify=` a single module-level `ssl.SSLContext` built once at import from `certifi`. Reason (from the module docstring): building a context per client loads the CA bundle (about 0.5 s CPU on the event loop), and a Popular Searches build makes about 28 calls. Each call still gets its own short-lived client; only the SSL context is shared.

Users of `new_client` in the code: Duffel, weather, geocode, ip-geolocation, currency, Paddle, WhatsApp (including media download and Groq transcription), Google Calendar, and `storage.fetch_bytes`.

Not going through it: Stripe (the `stripe` SDK, run via `asyncio.to_thread`), SMTP (`smtplib` in a thread), S3 (`boto3`), Redis (`redis.asyncio`), and the LLM providers (LangChain clients). Gotcha: never construct `httpx.AsyncClient` directly; it reintroduces the event-loop stall.

## Duffel (flights, places, stays)

- **Purpose**: flight offers and orders, place autocomplete and coordinate lookup, hotel search.
- **Files**: `app/tools/duffel_client.py` (bearer client, `suggest_places`, `resolve_place`), `app/tools/flights.py`, `app/tools/hotels.py`, `app/tools/search_cache.py`.
- **Env vars**: `DUFFEL_API_KEY`, `DUFFEL_BASE_URL` (default `https://api.duffel.com`). Headers sent: `Duffel-Version: v2`, bearer auth.
- **Test mode**: `settings.duffel_test_mode` is true when the key starts with `duffel_test_`; there is no separate flag.
  - Flights: any real IATA pair works but offers are simulated ("Duffel Airways"); results carry a `note` saying so.
  - Stays: sandbox inventory exists at one fixed location only. In test mode `hotels.py` always searches lat -24.38, lon -128.32 (radius 2) regardless of the requested city, and adds an explanatory `note`. In live mode it resolves the city with `resolve_place` and searches radius 10.
- **Endpoints used**: `GET /places/suggestions`, `POST /stays/search`, `POST /air/offer_requests` (`return_offers=true`), `GET /air/offers/{id}`, `POST /air/orders`, `POST /air/payments`, `POST /air/order_cancellations` and `.../actions/confirm`.
- **Payments to Duffel**: instant orders pay with `{"type":"balance"}` (Duffel account balance); held orders are paid later through `POST /air/payments` after the traveler pays.
- **Failure and fallback**:
  - No key: `DuffelNotConfigured` is raised by `_headers()`; flight/hotel search catches it and returns `{"error": ..., "mock": ...}` sample data. Place autocomplete returns `{"places": []}`. Extras lookup returns 503.
  - HTTP status error or network error during search: logged, then the same `error` plus `mock` shape. Public search endpoints report `sample: true` when `"mock"` is present.
  - **Stays 403**: Stays is a separately gated Duffel product. A 403 from `/stays/search` is caught as `httpx.HTTPStatusError` and degrades to `_mock_hotels` (four illustrative hotels, ids `MOCK1`-`MOCK4`) with the upstream message in `error`. Hotel search therefore runs on mock data until access is granted; no code change is needed afterwards. (The access request status is noted in the project's own memory file, not in code.)
  - Admin kill switch: `repo.get_provider_status("duffel_flights" | "duffel_stays")`. When disabled, the search returns the admin message with no `mock` key (deliberately not a sample).
  - Mock results are never cached (`is_cacheable` requires no `mock` key and non-empty offers).
- **Caching**: search results are cached 30 min (`DEFAULT_TTL_SECONDS`), flights capped at the soonest offer `expires_at`; `resolve_place` caches 7 days (misses 10 min). See [Redis](#redis).
- **Gotchas**: `create_order` creates a real PNR even in test mode. Flight booking revalidates the offer and tolerates price drift of `BOOKING_PRICE_TOLERANCE_BPS` (default 100 = 1%). `hotels/book` only starts a payment checkout; no Stays order is created in the code. The legacy Amadeus settings (`AMADEUS_*`) are retained only so old `.env` files do not crash; they are not read.

## Open-Meteo (weather)

- **Files**: `app/tools/weather.py`. **Env vars**: none (keyless).
- **Used by**: the LangGraph agents (`app/agents/*`), the legacy planner (`app/agent.py`) and `GET /tools/weather`.
- **Behaviour**: queries `https://api.open-meteo.com/v1/forecast` for daily max/min temperature, precipitation and weather code. Forecast window is capped at `MAX_FORECAST_DAYS_AHEAD = 15` days: a range partly beyond it is clamped with a note; a range wholly beyond it returns the nearest 5 days as a labelled preview (`preview: true`).
- **Failure**: an HTTP error status from the API is logged and returns `{"days": [], "note": ...}`. Network-level exceptions (timeouts, connection errors) are not caught in this module.

## Nominatim (geocoding)

- **Files**: `app/tools/geocode.py`. **Env vars**: none.
- **Behaviour**: `GET https://nominatim.openstreetmap.org/search` (limit 1) with `User-Agent: PlanToTravel-TripPlanner/1.0`; returns `lat`, `lon`, `display_name`, `country`, `country_code`.
- **Failure**: `httpx.HTTPError` returns `{"error": "Geocoding service unavailable: ..."}`; no result returns `{"error": "Could not find location: ..."}`.
- **Gotcha**: Nominatim's usage policy requires a real identifying User-Agent (the code comment says a placeholder contact was rejected with 403). No caching is applied in this module.

## IP geolocation

- **Files**: `app/tools/ip_geolocation.py`. **Env vars**: none.
- **Purpose**: best-effort guess of the traveler's departure city, used by the agent runner (`client_location_hint`) and `GET /api/public/geolocate-origin`.
- **Behaviour**: `http://ip-api.com/json/{ip}` (free tier, plain HTTP, 4 s timeout). Private/loopback IPs are not looked up; instead the keyless "self" endpoint is called, which geolocates the server's own outbound IP (correct for same-machine local dev). Results, including misses, are cached in-process (max 5000 entries, cleared wholesale when full).
- **Failure**: never raises; returns `None` and the form or planner simply gets no auto-fill.
- **Gotchas**: free tier limit is about 45 requests/minute per source IP (per the module docstring); in production behind a proxy, `client_ip()` is `request.client.host`, so a proxy IP would be looked up unless the server is configured to pass real client addresses (no forwarded-header handling found in `deps.py`).

## Currency

- **Files**: `app/tools/currency.py`. **Env vars**: none.
- **Behaviour**: `GET https://open.er-api.com/v6/latest/{base}`; rates cached in Redis 6 h under `fx:rates:{BASE}`. Exposed through `GET /api/public/fx-rates` (USD base) and `GET /tools/currency`.
- **Failure**: `httpx.HTTPError` returns `{}` rates (not cached), which callers treat as "leave prices unconverted". `convert_currency` returns `{"error": "No rate found for ..."}` when the pair is missing. Without Redis every call fetches live.

## Paddle

- **Purpose**: merchant-of-record gateway for **agency software billing only**: plan subscriptions and credit packs (live toggle `PATCH /api/admin/payment-gateway`, not an env flag). **It is never used for travel**: Paddle's acceptable-use policy prohibits travel reservation services, so a traveller's payment, a refund of it and a cancellation do not touch Paddle (see [TRAVEL_PAYMENT_ARCHITECTURE.md](TRAVEL_PAYMENT_ARCHITECTURE.md)).
- **Files**: `app/platform/paddle_gateway.py`, `app/platform/routers/paddle_webhook.py`, `app/platform/refunds.py` (agency plan refunds).
- **Env vars**: `PADDLE_API_KEY`, `PADDLE_CLIENT_SIDE_TOKEN`, `PADDLE_WEBHOOK_SECRET`, `PADDLE_ENVIRONMENT` (`sandbox` default, or `production`; selects `https://sandbox-api.paddle.com` vs `https://api.paddle.com`), `FRONTEND_BASE_URL`.
- **Enabled flags**: `paddle_enabled` needs API key and client-side token. `paddle_webhooks_enabled` needs API key and webhook secret.
- **Flow**: the server creates a transaction for an agency invoice (`create_transaction`); the agency Billing page opens the Paddle.js overlay using the client-side token. Confirmation arrives by webhook, and also proactively via `POST /api/agency/billing/invoices/{id}/sync-paddle`.
- **Webhook** (`POST /api/paddle/webhook`): verifies `Paddle-Signature` (`ts=..;h1=..`) as HMAC-SHA256 of `"{ts}:{raw body}"` with the webhook secret, constant-time compare and a 5-minute replay window. Handles `transaction.completed` / `.paid` for an invoice (`custom_data.invoice_id`) and `adjustment.updated` (agency refund status sync). A transaction that carries `booking_lead_id` (a travel booking from before this rule) is logged and ignored, never applied to a booking. Idempotent per event id.
- **Failure**: 404 if webhooks not enabled; 400 on missing/invalid signature; 500 on DB error so Paddle retries; gateway errors surface as `PaddleGatewayError` (routers map to 502).
- **Gotchas**: sandbox and production are separate Paddle accounts, not just different keys. The webhook needs a publicly reachable URL; the sync endpoint exists so local development works without it.

## Travel payment provider

- **Purpose**: collects and refunds a traveller's flight and hotel payment through a provider-independent adapter ([TRAVEL_PAYMENT_ARCHITECTURE.md](TRAVEL_PAYMENT_ARCHITECTURE.md)). Selected by `TRAVEL_PAYMENT_PROVIDER`: `none` (default, no online travel checkout), `sandbox` (a database-backed test provider, refused in production) or `stripe`.
- **Files**: `app/platform/travel_payments/` (`base.py` contract, `sandbox.py`, `stripe_provider.py`, `service.py`), `app/platform/payment_links.py`, `app/platform/booking_payments.py`, `app/platform/booking_refunds.py`.
- **Live gate**: a real provider is refused in production until `TRAVEL_PAYMENTS_SETTLEMENT_VERIFIED=true`, because no arrangement has been verified that lets the customer pay, the airline be paid without a prefunded Duffel balance and the 3 % markup be collected and split. The statement of what Duffel supports is served by `GET /api/admin/finance/arrangement`.
- **Failure**: no provider enabled gives 409 "Online booking isn't set up for this agency yet."; a provider error surfaces as 502; a refund the provider refuses with a 4xx fails at once, anything unknown stays `processing` and is re-checked, never re-created.

## Stripe

- **Purpose**: alternative gateway for agency billing, and the `stripe` travel payment provider (checkout, refunds with idempotency keys, dispute events). Written against Stripe's documented API and **not verified with live keys**; whether Stripe accepts travel reservations as a business model is the account owner's question to ask.
- **Files**: `app/platform/stripe_gateway.py`, `app/platform/routers/stripe_webhook.py`.
- **Env vars**: `STRIPE_SECRET_KEY`, `STRIPE_PUBLISHABLE_KEY`, `STRIPE_WEBHOOK_SECRET`, `FRONTEND_BASE_URL` (success/cancel URLs).
- **Enabled flags**: `stripe_enabled` needs only the secret key; `stripe_webhooks_enabled` needs key and webhook secret.
- **Behaviour**: Checkout Sessions. `create_checkout_session` reuses an invoice's still-open session instead of creating a duplicate. `sync_invoice_status` confirms payment on return from checkout without the webhook. Refunds via `stripe.Refund.create`. The SDK is blocking and is wrapped in `asyncio.to_thread`.
- **Webhook** (`POST /api/stripe/webhook`): `Stripe-Signature` verified by `stripe.Webhook.construct_event`. Acts only on `checkout.session.completed` with `payment_status == "paid"` and metadata `booking_lead_id` or `invoice_id`/`client_reference_id`. Missing ids return 200 (no retry); DB errors return 500 (retry).
- **Fallback**: with no Stripe key and no Paddle, agency billing checkout falls back to creating a pending invoice that the platform team marks paid manually (`POST /api/admin/invoices/{id}/mark-paid`), per the comments in `config.py`.
- **Gotcha**: `booking_payment_gateway` of `stripe` with `STRIPE_SECRET_KEY` unset returns 409 `Online booking isn't set up for this agency yet.` from the booking endpoints.

## WhatsApp Cloud API

- **Purpose**: each agency connects its own WhatsApp Business number; inbound messages drive the same LangGraph planner as the web widget, with menus, voice-note transcription, proposal sending and human takeover.
- **Files**: `app/platform/whatsapp_gateway.py` (Graph API sends, media download, signature check, message parsing), `app/platform/routers/whatsapp.py` (webhook, state machine, background sweeps), `app/platform/crypto.py` (token encryption), `app/platform/ws_manager.py` (dashboard push).
- **Env vars**: `WHATSAPP_WEBHOOK_VERIFY_TOKEN` (also the on/off switch for the webhook), `WHATSAPP_TOKEN_ENCRYPTION_KEY` (Fernet key encrypting each agency's access token and app secret at rest), `WHATSAPP_API_VERSION` (default `v21.0`), `WHATSAPP_TAKEOVER_AUTO_RELEASE_MINUTES` (default 5, 0 disables), `WHATSAPP_ABANDONMENT_NUDGE_MINUTES` (default 180, 0 disables), `WHATSAPP_ABANDONMENT_NUDGE_MAX_AGE_DAYS` (default 14). Platform-level notification sender: `PLATFORM_WHATSAPP_PHONE_NUMBER_ID`, `PLATFORM_WHATSAPP_ACCESS_TOKEN`, `DEMO_REQUEST_NOTIFY_WHATSAPP`.
- **Per-agency config**: stored in the agency WhatsApp channel table via `POST /api/admin/agencies/{id}/whatsapp` (`phone_number_id`, `access_token`, optional `waba_id`, `display_phone_number`, `app_secret`). Messages are routed to an agency by `phone_number_id`; unknown or inactive ids are ignored.
- **Webhook**: `GET /api/whatsapp/webhook` handles Meta's verification (`hub.*`, constant-time token compare, 404 when the token is blank, 403 on mismatch). `POST /api/whatsapp/webhook` verifies `X-Hub-Signature-256` per agency only when that agency stored an app secret (mismatching messages are dropped and logged). It always returns `{"status":"ok"}` once the body parses, so Meta does not retry-storm; per-message errors are only logged. Non-message events (delivery/read status) are logged and ignored.
- **Greeting flow**: a new conversation gets the list menu (plan a trip, edit a trip, book a flight or hotel, offers, proposal, talk to a person). Tapping "Plan a new trip" when no trip details have been typed yet sends a second list menu with the same eight trip styles as the web planner (honeymoon, family, corporate, group, solo, friends, luxury, adventure, plus "Something else"); the chosen style is remembered in `whatsapp_conversations.style_stage`, the traveler is asked for destination, dates and party size (or "surprise me" for a sample plan), and the AI turn is tailored to the style. Typing instead of tapping skips the step.
- **Flight and hotel detail**: before each pick list the customer receives a message built by `app/platform/wa_format.py` from the provider's own fields: airline and flight number, airports and local times (with +1 day), duration, stops and connection points, cabin, included bags, price (total for all travellers) and fare conditions. Missing fields are left out, never guessed; sample data is labelled as sample. The list rows carry a one-line version (price is never the part that is truncated).
- **Itinerary delivery**: the PDF is sent as a WhatsApp document attachment (works with no public URL) with the trip reference; a link is added only when `PUBLIC_API_BASE_URL` makes it reachable from outside (`storage.is_publicly_reachable`).
- **Trip references**: every trip search has a customer-facing `TRP-XXXXX` reference (`trip_searches.public_ref`, generated from the id by a collision-free mapping). "Edit an existing trip" shows the customer's own trips as a tap list; typing a reference works too, and only trips on the customer's own conversation can be opened.
- **Reliability**: inbound provider message ids are claimed in `whatsapp_processed_messages` so a Meta retry never runs a turn twice; messages are processed in the background (the webhook answers 200 immediately) and in order per conversation (in-process lock, so one instance only); failures are classified (`app/agents/errors.py`) into specific customer messages with a short reference id for internal errors; a conversation whose saved planner state became unreadable is reset automatically (`runner._is_corrupt_checkpoint`) instead of failing every later message.
- **Intent routing** ([app/platform/intent_router.py](../app/platform/intent_router.py)): free-text messages are first matched by deterministic rules (my trips, resend the PDF, what changed, talk to a person, book, cancel/refund, payment trouble, change flight/hotel/dates/budget/travellers), optionally by a schema-validated model classifier (`INTENT_LLM_ENABLED`), and only otherwise go to the planner. Risk is explicit: booking never starts from free text (it shows the confirmation tap), cancel/refund/payment problems go to a person, and change requests on a chat with more than one trip first confirm which trip. While the itinerary-review or booking-offer step is waiting, only operations on stored state are intercepted, so "send the PDF again" is never taken as edit feedback.
- **Stale menus**: a tap on an old itinerary, booking or option menu is answered with "that menu is out of date" and the current menu instead of being guessed at; an old copy of the main menu still works.
- **Trip versions**: every produced itinerary stores a version (`trip_versions`) with a plain-language change summary and dependency warnings ("your flight changed — check hotel check-in"). A revision belongs to the same trip and keeps its `TRP-` reference; a new destination starts a separate trip. Choosing a trip from "My trips" loads its saved flight, hotel and search results back into the planner, so edits never hit the wrong trip.
- **Payment safety on WhatsApp**: before a payment link is made the selected flight is re-checked with the provider (changed fare: new price confirmed first; expired: fresh options; provider down: no payment taken), the agency markup is applied from the server-side quote, the amount is bounded and rate limited, and the message states the total. Only Stripe links are supported over WhatsApp; Paddle's inline checkout needs the web page.
- **Handoff to a person** ([app/platform/handoff.py](../app/platform/handoff.py)): on request, custom proposal, booking by an agent, no price, a cancel/refund/payment message, or three AI failures in a row, the AI pauses and a summary is stored (customer, trip reference, route and dates, travellers, flight, hotel, version and warnings, the open question, last messages with card-like numbers masked, reason and next step). It shows in the lead drawer and is emailed to the agency.
- **Scaling and abuse limits**: a Redis lock orders each conversation across instances; at most `MAX_CONCURRENT_AI_TURNS` AI turns run per process; each customer is capped at `CUSTOMER_MSGS_PER_MINUTE`; the webhook answers immediately, de-duplicates by message id and shows read receipts and the typing indicator.
- **Booking a flight from WhatsApp** ([wa_booking.py](../app/platform/wa_booking.py) + the booking gate in the router): after the customer taps Book now and the live fare is re-checked, the assistant collects each traveller's details one question at a time (email if unknown; title, gender, given and family name in English letters, date of birth; passport number, expiry and country only when the live offer says the airline requires them). Every answer is validated with the web checkout's own rules, the draft is encrypted at rest, expires after 2 hours and is cleared on cancel or once the booking row exists. The customer confirms a summary (passport masked), the fare is re-checked once more, then a Paddle payment link is created, the `flight_order_requests` row is saved (identity fields encrypted), and the existing payment webhook issues the real Duffel order and WhatsApp confirmation, then purges the passenger data. The charge is the flight only (provider price plus the agency markup); the hotel is quoted by the agent. Paddle links use Paddle's hosted link only when it is publicly reachable, otherwise the public `/pay` page (`PUBLIC_WEB_BASE_URL`) that opens Paddle's overlay.
- **Hotel re-check**: `tools/hotels.revalidate_hotel` re-fetches a result's live rates (Duffel Stays) and reports ok / changed / expired / unavailable / unverified; unverified or unavailable rates are never presented as confirmed. Tested against mocked responses only — Stays is not enabled on the dev account (403).
- **Model resilience** ([app/llm.py](../app/llm.py)): calls try the primary model, then the other models in `LLM_FALLBACK_MODELS` (each has its own token bucket), then — with both keys set — the second provider; when everything is rate limited a turn waits (up to `LLM_RATE_LIMIT_MAX_WAIT_SECONDS`) for the first refill instead of failing. Extraction sends only the last `LLM_HISTORY_MESSAGES` messages.
- **Durable inbox**: each inbound message is saved in `whatsapp_inbox` before processing (its message id is the primary key, which also de-duplicates Meta's retries) and marked done afterwards; a recovery loop on every instance replays messages left pending or stuck (a crash or restart mid-turn), up to 3 attempts, and expires anything older than 30 minutes. Delivery is at-least-once: a crash after the reply was sent but before the message was marked done can send that reply twice.
- **Arabic** ([wa_text.py](../app/platform/wa_text.py)): the customer's language is detected from Arabic script in what they type and stored on the conversation; every outgoing message, menu row, button and list label is localised at the send wrappers (exact translations, templates for dynamic messages, a glossary for flight/hotel blocks; names are never translated; unknown text falls back to English), the planner answers in Arabic, passenger questions and validation messages are Arabic, and Arabic keywords reach the intent router. Passport names must still be typed in English letters.
- **Ask, never guess (WhatsApp)**: threads from `wa-` visitors run with `strict_inputs`: before searching, the planner must know the destination, the **departure city** (when flights are wanted), an **explicit departure date**, and a **trip length or return date**; each missing piece is asked for one natural question at a time. The web planner keeps its lenient rule (departure city from IP, assumed dates, labelled). The extractor is told what was just asked, so a bare city after "which city are you flying from?" is the origin, never the destination, and the clarifying question never falls back to a greeting mid-planning. Flight and hotel choices go out as **one** list message (details plus the question) when they fit WhatsApp's 1,024-character body, otherwise the detail text then the list.
- **Conversation lifecycle and consent** ([lifecycle.py](../app/platform/lifecycle.py)): the customer's own words move a chat between `active`, `paused`, `closed` and `follow_up_required` (goodbye or "that's all" with an unbooked trip = follow-up required, due in 24 h; "I'll decide later" = paused; booked or no trip = closed). A bare "thanks" never closes anything. **STOP / unsubscribe / "don't message me"** sets `marketing_opt_out` and closes the chat; the opt-out is kept when they write again (only the lifecycle returns to `active`). A bare "stop" inside the passenger-details flow still means *cancel the booking*. Nothing is sent because a chat closed: the only proactive message is the one-off "still there?" nudge, which now skips opted-out, closed and paused chats and any customer whose last message is older than 23 hours (WhatsApp's free-form window; a template would be needed beyond it). Every change is written to `whatsapp_conversation_events`.
- **The AI takes the chat back after 5 minutes of agent silence** (`WHATSAPP_TAKEOVER_AUTO_RELEASE_MINUTES`, default 5; 0 disables). A reply from an agency user switches the AI off for that customer as before, and each further agent reply renews it. Once the agent has been quiet for 5 minutes the takeover ends: the background sweep (every minute) hands the chat back and answers right away if the customer's last message is still unanswered, and a customer who writes later is answered by the AI at once. While the agent is active (under 5 minutes) the customer's messages are only recorded. If the AI handed over and **no agent has replied yet**, the older rule applies: the AI answers a customer message that has waited 5 minutes. Each automatic release is written to the conversation's history as a `handoff` event (human to ai, `agent_inactive` or `no_agent_reply`).
- **Ticks, "active" and typing in the inbox**: *Ticks* (one grey = sent, two grey = delivered, two blue = read) are shown on everything we sent, the AI's replies included: every send is logged in `whatsapp_outbound` with Meta's message id, receipts update it, and because a read receipt for a later message means the earlier ones were seen, the inbox compares each message's time with the chat's `delivered_through` / `read_through`. Blue ticks only appear if the customer has WhatsApp read receipts switched on. *Online status and customer typing are not available:* the WhatsApp Business API never tells a business whether a customer is online, offline or typing, so "Active now" means "wrote within the last 5 minutes" and "Last active 2 hours ago" is the time of their last message (shown in the list, the header and the profile). *"AI assistant is typing…"* (our own side) shows while the AI is working on a reply, driven by the realtime event that fires when the customer's message arrives and cleared by the event after the reply.
- **Starting a chat from the dashboard, and the 24-hour window**: an agency can open a chat with any lead that has a phone number, or with a new number (WhatsApp Leads, *New chat*; a new number becomes a lead), but WhatsApp allows free-form messages only within **24 hours of the customer's last message**. Before that, the only thing a business may send is a **template approved by Meta**. So the chat composer shows "window closed" with a **Send template message** button (and the reply API returns 409 instead of Meta's raw error). The agency creates the template in its own Meta WhatsApp Manager and enters its name, language and optional text in *Embed & branding, WhatsApp* (`PUT /whatsapp/outreach-template`); `{{1}}` is filled with the customer's first name and `{{2}}` with the agency name (only as many parameters as the stored text has placeholders; 2 if no text is stored). A template does not open the window by itself: when the customer replies, the window opens and the chat continues normally. Chats the agency starts have no `last_inbound_at` (epoch), so they show no "Active now" and are never nudged. The window is counted from the last customer message in the thread.
- **Delivery receipts**: `send_text_message` returns Meta's message id; agent replies store it as `metadata.wamid`, and the webhook's `statuses` events (sent / delivered / read / failed, with Meta's reason) are verified with the same signature check as messages and stored furthest-state-wins, so the inbox shows ticks and "Not delivered" on agent messages. The AI's own replies are not individually ticked (they are stored before the send returns).
- **Sending**: Graph API `POST {graph.facebook.com}/{version}/{phone_number_id}/messages`: text (truncated to 4096 chars), reply-button menus, list menus. Failures raise `WhatsAppSendError`.
- **Voice notes**: audio is downloaded through the Graph media API and transcribed by Groq `whisper-large-v3-turbo` (`https://api.groq.com/openai/v1/audio/transcriptions`) using `GROQ_API_KEY`; without it, or on failure, the traveler is asked to type instead.
- **Human takeover**: `human_takeover` is set when a traveler taps "Talk to a person", when staff reply from the dashboard (`/api/agency/leads/{id}/whatsapp/reply`) or send proposals. While on, AI replies are suppressed. Release paths: staff call `.../whatsapp/resume-ai`; the traveler's next message after `WHATSAPP_TAKEOVER_AUTO_RELEASE_MINUTES` idle; and a proactive sweep (`whatsapp_takeover_sweep_loop`, every 60 s, started in `app/main.py` lifespan) that also auto-sends the lowest-tier proposal for stale custom-proposal requests. The same loop runs the abandonment-nudge sweep.
- **Failure**: staff send/test endpoints surface send failures as errors; webhook-side failures are swallowed with logs.
- **Gotchas**: traveler numbers must be E.164 (schemas enforce this; a bare local number breaks sends). The webhook verify token is one shared value for all agencies. The dashboard WebSocket (`/api/agency/ws`) and the sweep loop are in-process, so multi-instance deployment needs a broker first (see `ws_manager.py` docstring).

## Email (SMTP)

- **Purpose**: demo-request notifications, new-lead and itinerary emails, invoice and refund emails, proposal and trip-plan sending (`app/platform/notifications.py`, `email_templates.py`).
- **Files**: `app/platform/email_gateway.py`.
- **Env vars**: `SMTP_HOST`, `SMTP_PORT` (587), `SMTP_USERNAME`, `SMTP_PASSWORD`, `SMTP_FROM_EMAIL`, `DEMO_REQUEST_NOTIFY_EMAIL` (falls back to `SUPER_ADMIN_EMAIL`).
- **Behaviour**: stdlib `smtplib` in `asyncio.to_thread`, STARTTLS always, login only when `SMTP_USERNAME` is set, 10 s timeout, multipart plain+HTML. `From` is always `SMTP_FROM_EMAIL`; agency emails only change the display name and set `Reply-To` (no spoofing of agency addresses).
- **Templates**: all in `app/platform/email_templates.py` on one shared shell (gradient brand header, serif hero title, bulletproof buttons, info cards, callouts, "what happens next" steps, responsive block, hidden preheader, light-only colour scheme). Emails a traveler receives on an agency's behalf (enquiry, receipt, proposals, itinerary, follow-up) use that agency's name, logo and contact details with a small "Powered by Plan To Travel"; emails to agencies and to the team use the platform header and footer (links, support address, company address). Sent today: demo (team + requester), enquiry confirmation, booking receipt, proposals, itinerary, custom proposal, trip plan, trip follow-up, new lead, price alert, invoice paid, agency signup (team + the agency's own acknowledgement), agency approved, password changed, refund requested and status, WhatsApp setup, package review, booking failed. Preview them all: `python scripts/preview_emails.py` writes HTML to `email_previews/`.
- **Branding env vars**: `EMAIL_LOGO_URL` (hosted PNG/JPG; replaces the built-in badge because email clients block SVG), `EMAIL_SUPPORT_EMAIL` ("Need help?" address, falls back to `SMTP_FROM_EMAIL`), `EMAIL_COMPANY_ADDRESS` (footer line).
- **Domain mailbox checklist**: set `SMTP_*` and `SMTP_FROM_EMAIL` to the domain mailbox; publish SPF, DKIM and DMARC DNS records for the sending domain (without them Gmail and Outlook route the mail to spam); set `EMAIL_SUPPORT_EMAIL`, `EMAIL_LOGO_URL` and `NEXT_PUBLIC_CONTACT_EMAIL`; send yourself `scripts/preview_emails.py` output or a real demo request and check it in Gmail, Outlook and a phone.
- **Failure**: `smtp_enabled` requires host and from-address; when false, notification functions return without sending. Send errors raise `EmailSendError`; most callers log and continue (lead/payment already saved). `POST .../proposals/send-email` checks `smtp_enabled` explicitly.
- **Gotcha**: port 587 with STARTTLS is the only mode implemented (no implicit-TLS port 465 path).

## Google Calendar

- **Purpose**: create a Calendar event with a real Google Meet link when a demo is requested with a preferred time.
- **Files**: `app/platform/google_calendar.py`, called from `notifications.notify_demo_request`.
- **Env vars**: `GOOGLE_CALENDAR_CLIENT_ID`, `GOOGLE_CALENDAR_CLIENT_SECRET`, `GOOGLE_CALENDAR_REFRESH_TOKEN` (all three needed; the one-time consent steps are documented in `app/config.py`).
- **Behaviour**: refresh token to access token at `https://oauth2.googleapis.com/token`, then `POST .../calendars/primary/events` with `conferenceDataVersion=1`, `sendUpdates=all`, 30-minute event, requester as attendee.
- **Failure**: returns `None` (no Meet link) when not configured, no `preferred_at`, or any API failure. The demo request is still saved. The event is created on whichever Google account performed the consent.

## S3 / R2 storage

- **Purpose**: package photos, avatars and itinerary/proposal PDFs. The database stores only URLs.
- **Files**: `app/platform/storage.py`; local files are served by the `/uploads` static mount in `app/main.py`.
- **Env vars**: `STORAGE_PROVIDER` (`local` default or `s3`), `STORAGE_LOCAL_DIR` (`uploads`), `STORAGE_LOCAL_BASE_URL` (`http://127.0.0.1:8000/uploads`), `S3_ENDPOINT_URL`, `S3_REGION` (`auto`), `S3_ACCESS_KEY_ID`, `S3_SECRET_ACCESS_KEY`, `S3_BUCKET`, `S3_PUBLIC_BASE_URL`, `MAX_UPLOAD_MB` (15).
- **Behaviour**: `storage_enabled` is true only when provider is `s3` and all five S3 values are set; otherwise it silently uses local disk. Allowed types: JPEG, PNG, WEBP, GIF, PDF. Keys are `category/YYYY/MM/<random>-<slug>.<ext>` (unguessable). One boto3 client with `s3v4` signing works for R2, B2, AWS S3, Spaces and MinIO.
- **Failure**: `UploadRejected` (type/size) becomes 422; `StorageError` (backend) becomes 502. `delete_url` is best-effort and ignores URLs it did not generate. `fetch_bytes` returns `None` on failure (callers treat a missing logo as no logo).
- **Gotchas**: local storage does not survive redeploys or multiple instances. Upload size is checked against `Content-Length` (limit times 2 for multipart overhead) and again on the bytes.

## Redis

- **Purpose**: optional performance layer; nothing depends on it for correctness.
- **Files**: `app/platform/cache.py` (client, JSON get/set, delete, prefix delete, `SET NX EX` locks), `app/tools/search_cache.py` (`cached_search`), call sites in `app/platform/repo.py`, `app/tools/*`.
- **Env vars**: `REDIS_URL` (blank disables), `REDIS_CACHE_TTL_SECONDS` (default 60, used when no TTL is passed).
- **What is cached**: agency rows by id/public key/slug (short TTLs, invalidated on change), WhatsApp channel credentials, the live package listing (20 s, prefix-invalidated), Duffel flight/hotel searches and fare options (30 min, flights capped by offer expiry), place lookups (7 days), FX rates (6 h), Popular Searches bundle (6 h preview TTL, shorter when every preview failed).
- **Single-flight**: `cached_search` collapses concurrent misses for a key in-process (shared future) and across processes (Redis lock, 45 s TTL, waiters poll up to 30 s then fetch directly).
- **Failure**: blank URL, failed `ping()` at startup (2 s timeouts; sticky disable for the run), or any `RedisError` all degrade to a cache miss. `acquire_lock` returns True when Redis is down. The rate limiters and WebSocket manager are not in Redis; they are in-process.

## LLM (Groq / OpenAI)

- **Purpose**: the LangGraph supervisor and workers, itinerary writing, AI copy and proposal assistance.
- **Files**: `app/llm.py` (`get_llm`, `_FallbackChatModel`); transcription in `whatsapp_gateway.py`.
- **Env vars**: `LLM_PROVIDER` (`groq` default or `openai`), `LLM_MODEL` (override), `LLM_TEMPERATURE` (0.2), `GROQ_API_KEY`, `OPENAI_API_KEY`, `LLM_FALLBACK_ENABLED` (true). Default models: `openai/gpt-oss-120b` on Groq, `gpt-4o-mini` on OpenAI.
- **Behaviour**: if the chosen provider has no key but the other does, it switches to the other. If both keys are set and fallback is enabled, calls try the primary and retry on the other only on a provider `RateLimitError`; the limited provider is put on cooldown (read from `Retry-After` or `x-ratelimit-reset-*` headers, clamped 1-300 s, default 60 s).
- **Failure**: no usable key raises `LLMNotConfigured`, which routers map to 503 (chat turn) or an in-band error event (stream). Unknown provider also raises it. Other exceptions become 502.
- **Gotchas**: `LLM_MODEL` applies to whichever provider is used, including the fallback, so a Groq-specific model name will be sent to OpenAI on fallback. The cooldown map is in-process.

## Anthropic (legacy)

- **Files**: `app/agent.py`. **Env var**: `ANTHROPIC_API_KEY`.
- Used only by `POST /plan-trip`: with the key, a Claude tool loop calls the geocode/weather/flights/hotels/currency tools; without it, a deterministic fallback pipeline runs (`mode: "fallback"`). Not part of the chat planner.

## Other required settings (not integrations)

`DATABASE_URL` or `POSTGRES_*`, `JWT_SECRET` (required in production, ephemeral in development), `SUPER_ADMIN_EMAIL` / `SUPER_ADMIN_PASSWORD` (bootstrap), `CORS_ALLOW_ORIGINS` (must not contain `*`; the app refuses to start), `ENVIRONMENT`. See [SETUP](SETUP.md) and `app/config.py`.
