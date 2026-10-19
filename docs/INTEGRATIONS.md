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
| [Paddle](#paddle) | Agency billing and traveler booking payments | Optional | `app/platform/paddle_gateway.py`, `routers/paddle_webhook.py` |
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

- **Purpose**: merchant-of-record gateway. Default gateway for traveler flight/hotel booking payments (`BOOKING_PAYMENT_GATEWAY`, default `paddle`) and one of two gateways for agency plan/credit invoices (live toggle `PATCH /api/admin/payment-gateway`, not an env flag).
- **Files**: `app/platform/paddle_gateway.py`, `app/platform/routers/paddle_webhook.py`, `app/platform/refunds.py`, `app/platform/booking_payments.py`.
- **Env vars**: `PADDLE_API_KEY`, `PADDLE_CLIENT_SIDE_TOKEN`, `PADDLE_WEBHOOK_SECRET`, `PADDLE_ENVIRONMENT` (`sandbox` default, or `production`; selects `https://sandbox-api.paddle.com` vs `https://api.paddle.com`), `FRONTEND_BASE_URL`.
- **Enabled flags**: `paddle_enabled` needs API key and client-side token. `paddle_webhooks_enabled` needs API key and webhook secret.
- **Flow**: server creates a transaction (`create_transaction` for invoices, `create_lead_booking_transaction` for bookings); the frontend opens the Paddle.js overlay using the client-side token (exposed by `GET /api/public/plans`). Confirmation arrives by webhook, and also proactively via `POST /api/public/bookings/sync-paddle` and `POST /api/agency/billing/invoices/{id}/sync-paddle`.
- **Webhook** (`POST /api/paddle/webhook`): verifies `Paddle-Signature` (`ts=..;h1=..`) as HMAC-SHA256 of `"{ts}:{raw body}"` with the webhook secret, constant-time compare. Handles `transaction.completed` (booking via `custom_data.booking_lead_id`, or invoice via `custom_data.invoice_id`) and `adjustment.updated` (refund status sync). Other events return 200. Idempotent per event/transaction id.
- **Failure**: 404 if webhooks not enabled; 400 on missing/invalid signature; 500 on DB error so Paddle retries; gateway errors surface as `PaddleGatewayError` (routers map to 502). Refunds go through `refund_transaction` and are confirmed via `get_adjustment_details`.
- **Gotchas**: no timestamp-age check on the signature was found in `verify_webhook_signature`. Sandbox and production are separate Paddle accounts, not just different keys. The webhook needs a publicly reachable URL; the sync endpoints exist so local development works without it.

## Stripe

- **Purpose**: alternative gateway for the same two flows. Fully implemented in parallel; selected per flow as described under Paddle.
- **Files**: `app/platform/stripe_gateway.py`, `app/platform/routers/stripe_webhook.py`.
- **Env vars**: `STRIPE_SECRET_KEY`, `STRIPE_PUBLISHABLE_KEY`, `STRIPE_WEBHOOK_SECRET`, `FRONTEND_BASE_URL` (success/cancel URLs).
- **Enabled flags**: `stripe_enabled` needs only the secret key; `stripe_webhooks_enabled` needs key and webhook secret.
- **Behaviour**: Checkout Sessions. `create_checkout_session` reuses an invoice's still-open session instead of creating a duplicate. `sync_invoice_status` confirms payment on return from checkout without the webhook. Refunds via `stripe.Refund.create`. The SDK is blocking and is wrapped in `asyncio.to_thread`.
- **Webhook** (`POST /api/stripe/webhook`): `Stripe-Signature` verified by `stripe.Webhook.construct_event`. Acts only on `checkout.session.completed` with `payment_status == "paid"` and metadata `booking_lead_id` or `invoice_id`/`client_reference_id`. Missing ids return 200 (no retry); DB errors return 500 (retry).
- **Fallback**: with no Stripe key and no Paddle, checkout falls back to creating a pending invoice that the platform team marks paid manually (`POST /api/admin/invoices/{id}/mark-paid`), per the comments in `config.py`.
- **Gotcha**: `booking_payment_gateway` of `stripe` with `STRIPE_SECRET_KEY` unset returns 409 `Online booking isn't set up for this agency yet.` from the booking endpoints.

## WhatsApp Cloud API

- **Purpose**: each agency connects its own WhatsApp Business number; inbound messages drive the same LangGraph planner as the web widget, with menus, voice-note transcription, proposal sending and human takeover.
- **Files**: `app/platform/whatsapp_gateway.py` (Graph API sends, media download, signature check, message parsing), `app/platform/routers/whatsapp.py` (webhook, state machine, background sweeps), `app/platform/crypto.py` (token encryption), `app/platform/ws_manager.py` (dashboard push).
- **Env vars**: `WHATSAPP_WEBHOOK_VERIFY_TOKEN` (also the on/off switch for the webhook), `WHATSAPP_TOKEN_ENCRYPTION_KEY` (Fernet key encrypting each agency's access token and app secret at rest), `WHATSAPP_API_VERSION` (default `v21.0`), `WHATSAPP_TAKEOVER_AUTO_RELEASE_MINUTES` (default 5, 0 disables), `WHATSAPP_ABANDONMENT_NUDGE_MINUTES` (default 180, 0 disables), `WHATSAPP_ABANDONMENT_NUDGE_MAX_AGE_DAYS` (default 14). Platform-level notification sender: `PLATFORM_WHATSAPP_PHONE_NUMBER_ID`, `PLATFORM_WHATSAPP_ACCESS_TOKEN`, `DEMO_REQUEST_NOTIFY_WHATSAPP`.
- **Per-agency config**: stored in the agency WhatsApp channel table via `POST /api/admin/agencies/{id}/whatsapp` (`phone_number_id`, `access_token`, optional `waba_id`, `display_phone_number`, `app_secret`). Messages are routed to an agency by `phone_number_id`; unknown or inactive ids are ignored.
- **Webhook**: `GET /api/whatsapp/webhook` handles Meta's verification (`hub.*`, constant-time token compare, 404 when the token is blank, 403 on mismatch). `POST /api/whatsapp/webhook` verifies `X-Hub-Signature-256` per agency only when that agency stored an app secret (mismatching messages are dropped and logged). It always returns `{"status":"ok"}` once the body parses, so Meta does not retry-storm; per-message errors are only logged. Non-message events (delivery/read status) are logged and ignored.
- **Greeting flow**: a new conversation gets the list menu (plan a trip, edit a trip, book a flight or hotel, offers, proposal, talk to a person). Tapping "Plan a new trip" when no trip details have been typed yet sends a second list menu with the same eight trip styles as the web planner (honeymoon, family, corporate, group, solo, friends, luxury, adventure, plus "Something else"); the chosen style is remembered in `whatsapp_conversations.style_stage`, the traveler is asked for destination, dates and party size (or "surprise me" for a sample plan), and the AI turn is tailored to the style. Typing instead of tapping skips the step.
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
