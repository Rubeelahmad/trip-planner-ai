# Security Review

Evidence-based audit of the Plan To Travel codebase as read on 2026-10-19. Every statement cites the file it comes from. Where a control was not found, this document says "Not found in code". It is a code read, not a penetration test: nothing here was exercised against a running deployment.

Contents: [Authentication](#1-authentication) · [Authorization and tenancy](#2-authorization-and-tenancy) · [Rate limiting](#3-rate-limiting) · [CORS](#4-cors) · [Secrets](#5-secrets-handling) · [Webhooks](#6-webhook-verification) · [Input validation](#7-input-validation) · [PII](#8-pii-handling) · [Uploads](#9-file-uploads) · [SSRF and redirects](#10-ssrf-and-redirect-risks) · [Frontend tokens](#11-frontend-token-storage) · [Payment data](#12-payment-data) · [Logging](#13-logging-of-sensitive-data) · [Gaps](#known-gaps-and-recommendations) · [Checklist](#pre-production-checklist)

## 1. Authentication

| Item | Finding | Evidence |
|---|---|---|
| Password hashing | scrypt (`hashlib.scrypt`), N=2^15, r=8, p=1, 16-byte random salt, 32-byte output. Parameters are stored in the hash string, so they can be raised later. Verification uses `hmac.compare_digest`. | [app/platform/security.py](../app/platform/security.py) |
| Hashing off the event loop | `asyncio.to_thread` for hash and verify. | `security.py` |
| User enumeration by timing | Login for an unknown email still spends one scrypt verify (`burn_verify_time`). The error text is a single `_BAD_LOGIN` message. A deactivated account does get a distinct 403, after the password has been verified. | [app/platform/routers/auth.py](../app/platform/routers/auth.py) |
| Access token | HS256 JWT with claims `sub`, `role`, `agency_id`, `iat`, `exp`. Lifetime is `JWT_TTL_HOURS`, default **12 h**. | `security.py`, [app/config.py](../app/config.py) |
| Algorithm pinning | `jwt.decode(..., algorithms=["HS256"])`. | `security.py` |
| Refresh tokens / logout revocation | Not found in code. Logout only clears browser storage. | [frontend/src/lib/b2bApi.ts](../frontend/src/lib/b2bApi.ts) |
| Production secret checks | `resolve_jwt_secret()` raises `RuntimeError` if `JWT_SECRET` is empty or shorter than 32 bytes when `ENVIRONMENT=production`. It is called at startup in `app/main.py`. In development an ephemeral random key is generated with a warning. | `security.py`, [app/main.py](../app/main.py) |
| Other production checks | Not found in code. Nothing validates `SUPER_ADMIN_PASSWORD`, Stripe/Paddle secrets or `CORS_ALLOW_ORIGINS` against production defaults. The one exception is the `*` check in section 4. | `app/config.py` |
| Password policy | Signup passwords need at least 8 characters (`schemas._password`). The bootstrap super admin needs at least 10 (`seed.py`). No complexity rules, breached-password check or MFA found. | [app/platform/schemas.py](../app/platform/schemas.py), [app/platform/seed.py](../app/platform/seed.py) |
| Session invalidation | `get_current_user` re-reads the user row on every request. A deactivated user, a changed role or agency, or a password change after the token's `iat` is rejected immediately. The comparison floors both sides to whole seconds. | [app/platform/deps.py](../app/platform/deps.py) |

## 2. Authorization and tenancy

**Dashboard routes.** Role and `agency_id` come from the database row, not from the token claims. `get_current_user` builds `CurrentUser` from `repo.get_user_auth_state`. The role gates are:

- `require_super_admin` protects the whole admin router through `APIRouter(..., dependencies=[Depends(require_super_admin)])` in [app/platform/routers/admin.py](../app/platform/routers/admin.py).
- `require_agency_user` and `require_agency_admin` are used per endpoint in [app/platform/routers/agency.py](../app/platform/routers/agency.py).
- Agency handlers pass `user.agency_id` into repo calls. One example is `repo.get_agency_booking(user.agency_id, lead_id)`. The agency id is never read from a request body or path. I confirmed this on the handlers I sampled. I did not audit every one of the roughly 1,500 lines of repo queries for a missing `agency_id` filter.

**Widget (traveler) routes.** `get_widget_context` in `deps.py` reads two headers.

- `X-Agency-Key` must match `^pk_[A-Za-z0-9_-]{16,64}$`. It is then resolved to an agency row with `repo.get_agency_by_public_key`. Malformed or unknown keys give 403, and a non-active agency gives 403. An absent key means direct platform traffic (`agency=None`).
- `X-Visitor-Id` must match `^[A-Za-z0-9_-]{8,64}$`. Anything else is dropped to `None`, so it can't carry arbitrary text into the database.
- The public key is a **public identifier, not a secret**. It selects the tenant for traveler traffic and authenticates nothing. Any caller can use any agency's key and spend that agency's credits, subject to the rate limits in section 3.
- `require_feature` enforces per-agency feature flags (`enabled_features`) server side.

**Thread isolation.** `_require_thread` in [app/routers/chat.py](../app/routers/chat.py) returns 404 unless both `thread.visitor_id == ctx.visitor_id` and `thread.agency_id == ctx.agency_id` hold. The raw visitor id is therefore the *only* credential for a traveler's thread. It is a client-generated UUID held in the browser.

**Visitor pseudonymisation.** `security.visitor_ref(agency_id, visitor_id)` computes HMAC-SHA256 keyed by the JWT secret over `visitor-ref:{agency_id|direct}:{visitor_id}`, truncated to 24 hex characters. `repo.record_event` converts the raw id to this ref before writing `activity_events.visitor_ref`. The raw id is not stored in that table, and the schema drops `activity_events.visitor_id`. The effect is that staff dashboards can't replay a traveler's id against `_require_thread`, and the same browser gets unlinkable refs across agencies. Tests are `test_visitor_ref_*` in [tests/test_platform.py](../tests/test_platform.py). A JWT secret rotation changes every ref.

**WebSocket.** `/api/agency/ws?token=<JWT>` passes the token in the query string because browsers can't set headers on a handshake. It re-checks role and active status from the database. Query strings can end up in proxy and access logs.

**Unauthenticated utility routes.** [app/main.py](../app/main.py) exposes `POST /plan-trip` and `GET /tools/{geocode,weather,flights,hotels,currency}` with no dependency on auth, widget context or rate limiting. `FastApiMCP` mounts the same endpoints at `/mcp`. Its `exclude_tags` list does not cover these routes. See gap G1.

## 3. Rate limiting

All limiters are `SlidingWindowLimiter` in `deps.py`: an in-process dict of timestamps, bounded to 50,000 keys with LRU eviction. The code comments say a multi-instance deployment would need Redis or Postgres.

| Limiter | Limit | Key | Location |
|---|---|---|---|
| `login_limiter` | 10 / 15 min | `ip|email` | [auth.py](../app/platform/routers/auth.py) |
| `login_ip_limiter` | 60 / 15 min | IP | auth.py |
| `signup_limiter` | 15 / hour | IP | auth.py |
| `turn_limiter` | 30 / min | IP | [app/routers/chat.py](../app/routers/chat.py) |
| `leads_limiter` | 20 / min | IP | chat.py |
| `_enquiry_limiter` | 10 / hour | IP | [public.py](../app/platform/routers/public.py) |
| `_demo_request_limiter` | 5 / hour | IP | public.py |
| `_search_limiter` | 60 / 10 min | IP | public.py |
| `_places_limiter` | 120 / min | IP | public.py |
| `_trip_combo_limiter` | 30 / 10 min | IP | public.py |

Caveats:

- State is lost on restart and not shared between workers or instances. The effective limit is multiplied by the number of workers.
- `client_ip()` returns `request.client.host`. The Dockerfile starts uvicorn without `--proxy-headers` or `--forwarded-allow-ips`. Behind a reverse proxy every client may therefore share one IP and one bucket, or, if the proxy is misconfigured, may be spoofable. See G4.
- Not found in code: limits on booking endpoints, upload endpoints, password reset, `/plan-trip` and `/tools/*`. I did not enumerate every route in `public.py` against the limiter list, so other public routes may also lack a limit.

## 4. CORS

[app/main.py](../app/main.py) uses `CORSMiddleware` with `allow_origins=settings.cors_origins_list`, `allow_credentials=True`, `allow_methods=["*"]`, `allow_headers=["*"]`. Startup raises `RuntimeError` if the list contains `*`. The default is `http://localhost:3000,http://127.0.0.1:3000`, so production must set `CORS_ALLOW_ORIGINS` explicitly. Methods and headers are fully open, which is a tightening opportunity but not a hole. The widget sends custom headers (`X-Agency-Key`, `X-Visitor-Id`) and auth uses a bearer header, not cookies.

Security response headers (CSP, HSTS, X-Frame-Options, Referrer-Policy): Not found in code, in either [app/main.py](../app/main.py) or [frontend/next.config.ts](../frontend/next.config.ts). Trusted-host middleware: Not found in code.

## 5. Secrets handling

- Secrets are read through pydantic `Settings` from the environment or `.env` ([app/config.py](../app/config.py)). The `.gitignore` excludes `.env` and `.env.*` but keeps `.env.example`. `git ls-files` shows only `.env.example` tracked.
- [.env.example](../.env.example) has blank values for `JWT_SECRET`, `STRIPE_*`, `PADDLE_*`, `S3_*` and `WHATSAPP_*`. I checked only the variable names and the first few characters of values, and saw no real-looking credentials. `SUPER_ADMIN_PASSWORD` and the Postgres password appear in the file. Review them before treating the file as safe to publish.
- Integration secrets (Stripe, Paddle, S3, Groq, Duffel and so on) are env-only and never stored in the database.
- **Per-agency WhatsApp credentials** are stored in `agency_whatsapp_channels`. The access token and app secret are encrypted with Fernet (AES-128-CBC with HMAC-SHA256, authenticated) in [app/platform/crypto.py](../app/platform/crypto.py), keyed by `WHATSAPP_TOKEN_ENCRYPTION_KEY`. If the key is missing, `encrypt_secret` raises `EncryptionNotConfigured` rather than storing plaintext. A tampered ciphertext raises `ValueError`. Tests are in [tests/test_whatsapp.py](../tests/test_whatsapp.py) (`test_encrypt_*`, `test_decrypt_tampered_ciphertext_raises`). Key rotation or multi-key support (`MultiFernet`): Not found in code. Losing the key makes stored tokens unreadable.
- The JWT secret doubles as the HMAC key for `visitor_ref`. That is documented in the code as a deliberate simplicity trade-off.
- The repository working directory contains `*.log` files, `cloudflared.exe` and ngrok logs. `*.log` is git-ignored. I did not read those logs for secrets.

## 6. Webhook verification

| Webhook | Verification | Gaps |
|---|---|---|
| Stripe `POST /api/stripe/webhook` | `stripe.Webhook.construct_event` with `STRIPE_WEBHOOK_SECRET`, which also enforces Stripe's default timestamp tolerance. The route returns 404 if no secret is configured (fail closed). Mark-paid is idempotent per event id. Source: [stripe_webhook.py](../app/platform/routers/stripe_webhook.py), [stripe_gateway.py](../app/platform/stripe_gateway.py). | None observed. |
| Paddle `POST` webhook (agency software billing only) | HMAC-SHA256 over `ts:body` with `PADDLE_WEBHOOK_SECRET`, compared with `hmac.compare_digest`. Source: `paddle_gateway.verify_webhook_signature` in [paddle_gateway.py](../app/platform/paddle_gateway.py). | **No timestamp tolerance check**, so a captured valid request can be replayed. Mitigated by per-transaction idempotency (the code comments say apply is idempotent per transaction id). Also, a header with a non-UTF-8 body would raise from `payload.decode`, since only `KeyError` and `ValueError` are caught. The route returns 404 when `paddle_webhooks_enabled` is false (secret unset), so it fails closed. |
| WhatsApp `GET /webhook` | Meta's `hub.verify_token` compared with `hmac.compare_digest`. 404 when disabled. | One shared token for all agencies, by design. |
| WhatsApp `POST /webhook` | `X-Hub-Signature-256` HMAC-SHA256 over the raw body, keyed by the **per-agency** Meta app secret, `compare_digest` ([whatsapp_gateway.py](../app/platform/whatsapp_gateway.py), [whatsapp.py](../app/platform/routers/whatsapp.py)). Tests: `test_verify_signature_*`. | **The signature check runs only `if channel["app_secret_encrypted"]`.** `app_secret` is optional in the schema (`schemas.py`, default `None`). A channel saved without it accepts unsigned requests from anyone who knows a valid `phone_number_id`. See G2. |

## 7. Input validation

- Request bodies are pydantic models in [app/platform/schemas.py](../app/platform/schemas.py) with `Field(min_length/max_length)`, `Literal` enums, regexes and validators. Examples: `_optional_url` caps URLs at 500 characters and rejects spaces, brand color must be hex, the passenger phone has min and max length, and the passport country is exactly 2 characters. Query strings such as `q` have `max_length=100`.
- `_optional_url` prepends `https://` when no scheme is present, but its regex `^https?://` only accepts http(s), so a `javascript:` value becomes `https://javascript:...`. This is not a script-injection path, but URLs are not checked beyond shape.
- **Dynamic UPDATE allowlist.** `repo._build_update(table, allowed, fields, jsonb=...)` raises `ValueError` for any key outside the allowlist. Values are bound as `$n` parameters, and only allowlisted column names are interpolated. It is used for agencies, users, plans, packages and one more call site. Tests: `test_build_update_rejects_unknown_columns` and `test_build_update_parameterizes_values_and_casts_jsonb`.
- **CSV injection.** `_csv_safe` prefixes `'` to values starting with `=`, `+`, `-`, `@`, tab or CR. It is implemented separately in [admin.py](../app/platform/routers/admin.py) and [agency.py](../app/platform/routers/agency.py), so two copies must be kept in sync. Tests: `test_csv_formula_injection_is_neutralized` and `test_csv_safe_leaves_normal_values_alone`.
- SQL: asyncpg parameterised queries are used throughout the code I read. Some queries use f-strings for fixed SQL fragments (for example `f"{_ADMIN_LEAD_SELECT} WHERE l.id = $1"`), which are constants, not user input. I did not audit every f-string query.
- Chat input: `check_input` in [app/guardrails/input_guardrails.py](../app/guardrails/input_guardrails.py) applies a 4,000-character cap, regex jailbreak heuristics and a topical classifier that fails open when the LLM errors (`test_topical_check_fails_open_on_llm_error`). The code states these are a first line of defence only. `check_output` caps length at 12,000 characters and checks prices against known data.

## 8. PII handling

- **Redaction.** `redact_pii` ([app/guardrails/patterns.py](../app/guardrails/patterns.py)) replaces emails, 13-19 digit runs and phone-like digit runs. `app/agents/runner.py` uses `guardrail.redacted_text` for the free text it persists and feeds to the model. The patterns are heuristic regexes, so non-Latin or unusually formatted numbers can slip through.
- **`activity_events`** (schema in [app/db/schema.sql](../app/db/schema.sql)) stores `agency_id`, `thread_id`, `visitor_ref` (pseudonym), `event_type`, a JSONB `metadata` blob and a timestamp. The raw visitor id and IP are not columns. What callers put in `metadata` is free-form. The Popular Searches code reads `origin`, `destination` and `city` from it. I did not audit every `record_event` call site for what else it writes. The table has no retention policy (see project memory: agency analytics needs up to 365 days, so nothing should be deleted without asking).
- **Stored in other tables.** Leads (name, email, phone), `messages` (redacted chat text), and `threads.visitor_id` in raw form (it is the thread credential). `flight_order_requests.passengers` is JSONB holding full passenger details **including passport number, expiry and country**. It is **plaintext and never scrubbed**: a grep of `repo.py` finds no clearing of `passengers` after booking. See G3.
- **Not stored.** No card number, CVV or card expiry. See section 12. IP addresses: the client IP is passed to `run_turn` for origin auto-fill, but I found no column that stores it. I did not trace this fully.
- Subject access, deletion and export tooling: Not found in code, apart from `DELETE /threads/{id}`, which removes the thread and its LangGraph checkpoint.

## 9. File uploads

Handled by [app/platform/storage.py](../app/platform/storage.py) and several upload endpoints (`agency.py`, `auth.py` avatar, `public.py`).

- Allowlist of content types: JPEG, PNG, WEBP, GIF and PDF. Anything else gives `UploadRejected` (422).
- Size limit: `MAX_UPLOAD_MB`, default 15. Endpoints reject a declared `Content-Length` over twice the limit, then read the whole file into memory, then `save_bytes` enforces the real limit. A request with no or a false `Content-Length` is still fully buffered before rejection.
- Object keys are `category/YYYY/MM/<random 12 bytes>-<slug>.ext`. The slug is sanitised with `[^A-Za-z0-9._-]`, and the extension comes from the allowlist map, not from the filename. Path traversal is not possible through the filename.
- **The content type is the client-supplied header.** There is no magic-byte or image decoding check, so a file labelled `image/png` can contain any bytes. The extension is forced, which limits browser sniffing risk, but there is no malware scanning. Local files are served by `StaticFiles` at `/uploads` with no auth or `nosniff` header added by the app.
- The local backend stores under `uploads/`. **Four files under `uploads/` are tracked in git** (`git ls-files uploads`), and the directory is not in `.gitignore`.

## 10. SSRF and redirect risks

- `storage.fetch_bytes(url)` makes a server-side GET to a URL that can be an **agency-supplied `logo_url`** (validated only by `_optional_url`) when it is not a URL this app generated. It is used to embed logos in PDFs. There is no block on private, loopback or link-local addresses, and httpx follows redirects only if the caller enables it (not set here). The response size is not capped. Impact is limited to blind GET to internal hosts with the body embedded in a PDF only if it is a valid image. See G6.
- `app/tools/ip_geolocation.py` has an `is_public_ip` check (tested in `tests/test_location.py`) before looking up an IP.
- Checkout redirect URLs are built from `settings.frontend_base_url` plus fixed paths and the agency public key, not from request input. I did not find a user-controlled redirect target. `success_path` and `cancel_path` in the public booking route are parameters of an internal helper. I did not trace whether any caller derives them from request data.
- Open redirect in the frontend: not examined beyond `next.config.ts`, which has one static permanent redirect.

### Booking payments and refunds

Payment links are random 256-bit tokens stored only as hashes, expiring and single-purpose; the server (not the browser, a redirect or an email) decides whether a payment can be made or has been made; refunds need a Super Admin's explicit approval (an agency can only submit, view and reply) and are idempotent and recorded in an append-only audit trail; webhooks are signature-verified, de-duplicated and replay-safe. Details: [PAYMENTS_AND_REFUNDS.md](PAYMENTS_AND_REFUNDS.md#tenancy-and-security).

### Pricing, commissions, invoices

The customer price is built only on the server from a revalidated supplier price (hotels included: `/hotels/book` re-reads the offer and ignores the browser's total except to detect a stale page); commission rates are validated in the API and by database `CHECK` constraints, role-checked and audited; a booking's price is a snapshot. Invoice PDFs open only through signed 15-minute single-invoice links, with `Cache-Control: no-store`, and only our web app may frame them. Customer lookups need the booking's email and answer unknown and mismatched identically. Paddle is never used for travel (its policy prohibits it); a real travel payment provider is refused in production until `TRAVEL_PAYMENTS_SETTLEMENT_VERIFIED` is set, and the sandbox provider is refused in production. Details: [BOOKING_PAYMENTS_AND_INVOICES.md](BOOKING_PAYMENTS_AND_INVOICES.md#security-notes), [TRAVEL_PAYMENT_ARCHITECTURE.md](TRAVEL_PAYMENT_ARCHITECTURE.md#security) and [COMMISSIONS_AND_EARNINGS.md](COMMISSIONS_AND_EARNINGS.md). Commission rates are set only by a Super Admin (an agency has no endpoint to change one); the earnings ledger is append-only and written only by the server's payment and refund paths and Super Admin settlement endpoints; an airline order is placed only by the one caller that wins an atomic claim, so duplicate or concurrent payment events cannot order twice.

### Agency website content (Brand Studio)

Agency-authored website content is typed, bounded and sanitised on write (markup stripped, https/in-site links only, hex colours, allow-listed fonts and section types, reserved slugs) and rendered as React elements, never as HTML; the preview token is agency-bound, constant-time compared and expires after two hours; platform legal text cannot be part of an agency document. Details in [BRAND_STUDIO.md](BRAND_STUDIO.md#security).

## 11. Frontend token storage

[frontend/src/lib/b2bApi.ts](../frontend/src/lib/b2bApi.ts) keeps the JWT and the user object in `localStorage` (`TOKEN_KEY`, `USER_KEY`) and sends `Authorization: Bearer`. Trade-offs:

- Any XSS can read the token. Cookies with `HttpOnly` would prevent that. The cost is CSRF handling and CORS credential changes.
- The upside is no CSRF exposure for the API.
- XSS surface: `dangerouslySetInnerHTML` appears only for two fixed theme/language init scripts in `frontend/src/app/layout.tsx`. The grep found no other raw-HTML sinks. Chat markdown is rendered with `react-markdown`, which does not render raw HTML by default. No CSP is set to back this up.
- The token has a 12-hour life, with no refresh and no server-side revocation other than the user-row checks in section 1. The WebSocket URL carries the token in its query string (`b2bApi.ts`, `?token=`).
- The traveler `X-Visitor-Id` and lead info are also in `localStorage` or `sessionStorage`. The visitor id is a bearer secret for that traveler's threads.

## 12. Payment data

No card data reaches the server. Stripe uses hosted Checkout (the server creates sessions with `success_url` and `cancel_url` and the browser redirects). Paddle (agency software billing only) uses a client-side overlay (`PADDLE_CLIENT_SIDE_TOKEN`); travel payments use the provider's hosted page or the sandbox test page, never Paddle. A grep of `app/` and `frontend/src` for `cvv`, `card_number` and similar finds only guardrail patterns (`CREDIT_CARD_RE` and a disallowed-request regex). The server stores only gateway ids (session id, payment intent id, transaction id), amounts and currency. The remaining PII in the booking flow is passenger and passport data (section 8). The server amount is computed in [booking_pricing.py](../app/platform/booking_pricing.py), with the agency markup clamped server side (`tests/test_booking_pricing.py`).

## 13. Logging of sensitive data

I grepped `logger.*` calls in `app/`. No call logs passwords, JWTs or API keys. Most failure logs use ids (`lead_id`, `invoice_id`) and `exc_info=True`. Findings:

- `app/platform/routers/whatsapp.py` logs the **full non-message webhook payload** (truncated to 2,000 characters) at INFO: `json.dumps(payload)[:2000]`. Status updates carry phone numbers (`recipient_id`).
- `app/platform/routers/auth.py` logs the agency name at INFO on signup. It does not log emails.
- `seed.py` logs the super admin email at startup.
- `email_gateway.py` logs `Email send failed: %s` with the exception text, which can include recipient addresses depending on the provider.
- `exc_info=True` tracebacks may include request values. I did not review log retention or shipping. Structured logging or log scrubbing: Not found in code.
- `public.py` (around line 676) stores or logs the first 500 characters of an upstream provider error response.

## Known gaps and recommendations

### WhatsApp chat security (added 2026-10-19)
Webhook signatures are required in production and replays are ignored by message id. Each customer is rate limited, conversations are ordered by a Redis lock, and the AI turn count is capped. Money and irreversible actions never start from free text: booking needs a confirmation tap, the fare is re-checked live before a payment link is created, and cancel/refund/payment problems go to a person. Handoff summaries mask card-like numbers. Tenant isolation is tested against the real database ([test_tenant_isolation_db.py](../tests/test_tenant_isolation_db.py)): another agency gets 404 for a lead, its WhatsApp conversation and its handoff summary, cannot take over or resume it, and a trip reference only opens on its own conversation.

Passenger details collected over WhatsApp are validated, held only in an encrypted draft (2-hour expiry, cleared on cancel or when the booking row exists), shown back with the passport masked, stored encrypted on the booking record, and purged once the airline order exists. The inbound message queue is durable and de-duplicated, so a retried or replayed message is never acted on twice.

WhatsApp consent: a customer's STOP/unsubscribe is honoured immediately and permanently for follow-ups (`marketing_opt_out`), enforced in the proactive-message query itself, not only in the UI; an agent cannot flag an opted-out customer for follow-up (409). Delivery receipts are signature-verified like messages. Inbox endpoints, lifecycle, assignment (yourself only, same agency only) and history are scoped by agency in SQL; another agency's id is a 404.

The main website's agency: ownership of direct traffic is resolved on the server (`get_widget_context`), never from client input. The super admin reaches the main agency's dashboard only through an explicit, audited acting token that is honoured solely for a user who is still a super admin and solely for the platform-owned agency, and inside which every `/api/admin` route is refused. See [MAIN_AGENCY.md](MAIN_AGENCY.md).

### Status after the hardening pass (2026-10-19)

| Gap | Status |
|---|---|
| G1 | Fixed — legacy routes are 404 in production unless `LEGACY_TOOLS_ENABLED=true`, always rate limited, and `/mcp` is only mounted when they are on. |
| G2 | Fixed — in production a channel without a stored app secret drops unsigned messages; webhook logs no longer include payloads. |
| G3 | Fixed — passport number/expiry/country and date of birth are Fernet-encrypted at rest and purged once the Duffel order exists. |
| G4 | Fixed — a global limiter ([ratelimit.py](../app/platform/ratelimit.py)) covers every HTTP route by class (login and signup 10/min, password change/reset 10/min, AI chat turns 30/min, bookings and hold payments 15/min, billing checkout 15/min, public writes 40/min, public reads 500/min, dashboards 300/min, WhatsApp webhook 500/min, Stripe/Paddle webhooks 120/min, all routes combined 1000/min), shares counters through Redis when configured, returns 429 with `Retry-After`, and bans clients that keep hitting limits for 10 minutes. `TRUST_PROXY_HEADERS` makes it use the proxy-appended client IP. Without Redis it is per process. |
| G5 | Partly fixed — security headers and `frame-ancestors 'none'` on dashboard routes ship in `next.config.ts`. No strict script CSP; tokens still in `localStorage`. |
| G6 | Fixed — external fetches resolve and block non-public addresses, don't follow redirects, and cap at 10 MB. |
| G7 | Fixed — uploads are validated by magic bytes, `uploads/` is gitignored and untracked. Body size is capped by middleware. |
| G8 | Fixed — 5-minute timestamp tolerance, decode errors handled. |
| G9 | Fixed — production start-up fails on localhost CORS/frontend URL, missing encryption key, webhook secrets or `TRUSTED_HOSTS`. |
| G11 | Fixed — a redaction filter masks emails, phone numbers and credentials in all log lines. |
| G12 | Partly fixed — minimum 10 characters, common and low-variety passwords rejected. No MFA or reset flow yet. |
| G14 | Fixed — explicit CORS methods/headers, `TrustedHostMiddleware`, response security headers. |

New controls: [payment_guards.py](../app/platform/payment_guards.py) (amount bounds, currency allowlist, underpayment check before ticketing, per-IP and per-email checkout limits), [hardening.py](../app/platform/hardening.py), AI guardrails (Unicode-normalised injection checks, secret redaction, third-party tool data sanitised, output stripped of markdown images, raw HTML, non-https links and credentials). Remaining open: G10, G13, G15, MFA, a strict script CSP. Set `REDIS_URL` in production so limits are shared across instances.

The table below is the original audit, kept for the evidence trail.

Severity is my judgement from the code only.

| # | Severity | Gap | Evidence | Suggested fix |
|---|---|---|---|---|
| G1 | **High** | `/plan-trip` and `/tools/*` are unauthenticated and unrate-limited. They drive paid or quota-limited LLM and Duffel and weather calls. `/mcp` re-exposes them. | [app/main.py](../app/main.py) lines near `plan_trip_endpoint` and `FastApiMCP(... exclude_tags=...)` | Remove the legacy routes, or require auth and a rate limit. Add them to the MCP exclusion list or disable `/mcp` in production. |
| G2 | **High** | WhatsApp POST webhook skips signature verification when a channel has no stored app secret, and the secret is optional. | [whatsapp.py](../app/platform/routers/whatsapp.py) `receive_webhook`, [schemas.py](../app/platform/schemas.py) `app_secret: ... = None` | Make `app_secret` mandatory for an active channel. Reject unsigned requests, and log and drop when no secret is stored. |
| G3 | **High** | Passport number, expiry and date of birth are stored as plaintext JSONB in `flight_order_requests.passengers` and not purged after booking. | [schema.sql](../app/db/schema.sql), [repo.py](../app/platform/repo.py) | Encrypt the sensitive fields with Fernet, or null them once the order is issued. Define retention. |
| G4 | **Medium** | Rate limits are per process and keyed on `request.client.host`. Uvicorn runs without proxy-header handling, and the limits don't survive restarts or scale-out. | [deps.py](../app/platform/deps.py), [Dockerfile](../Dockerfile) | Back the limiter with Redis (it is already optional in config). Run uvicorn with `--proxy-headers` and a restricted `--forwarded-allow-ips`, or use a trusted real-IP header. |
| G5 | **Medium** | Auth tokens live in `localStorage` for 12 h with no revocation list and no CSP. Any XSS means account takeover. | [b2bApi.ts](../frontend/src/lib/b2bApi.ts), [next.config.ts](../frontend/next.config.ts) | Add CSP and security headers. Consider `HttpOnly` cookie sessions, shorter TTL plus refresh, and a WebSocket ticket instead of a URL token. |
| G6 | **Medium** | `fetch_bytes` fetches agency-supplied URLs server-side with no private-IP block and no size cap. | [storage.py](../app/platform/storage.py), [schemas.py](../app/platform/schemas.py) `logo_url` | Resolve and block private, loopback and link-local ranges. Cap response size, use a content-type check, or accept only uploaded logos. |
| G7 | **Medium** | Uploads trust the client content type, and are fully buffered before the size check. Four uploaded files are committed to git. | [storage.py](../app/platform/storage.py), `git ls-files uploads` | Verify magic bytes (decode images with Pillow). Stream with a hard cap. Add `uploads/` to `.gitignore` and remove the tracked files. Serve uploads with `X-Content-Type-Options: nosniff`. |
| G8 | **Medium** | Paddle webhook has no timestamp tolerance (replay window unbounded). | [paddle_gateway.py](../app/platform/paddle_gateway.py) `verify_webhook_signature` | Reject if `abs(now - ts) > 5 min`. Catch `UnicodeDecodeError`. |
| G9 | **Medium** | Production config checks cover only `JWT_SECRET`. `CORS_ALLOW_ORIGINS` still defaults to localhost, and a default or empty `FRONTEND_BASE_URL` builds checkout redirects. | [config.py](../app/config.py), [main.py](../app/main.py) | Fail startup in production when CORS, `FRONTEND_BASE_URL`, `WHATSAPP_TOKEN_ENCRYPTION_KEY` or webhook secrets are unset or point to localhost. |
| G10 | **Low** | Widget public key is treated as the tenant selector, and anyone holding it can spend an agency's credits (bounded only by IP limits). Visitor id is a bearer secret held in browser storage. | [deps.py](../app/platform/deps.py) | Add per-agency quotas and anomaly alerts. Optionally bind keys to allowed origins. |
| G11 | **Low** | Logs may contain phone numbers (WhatsApp payload at INFO) and email text in provider errors. | [whatsapp.py](../app/platform/routers/whatsapp.py) | Log event types and ids only. Add a redaction filter. |
| G12 | **Low** | Password policy is 8 characters, with no MFA, no lockout beyond the rate limit, and no password-reset flow found. | [schemas.py](../app/platform/schemas.py) | Raise the minimum to 12 or check against a breached list. Add MFA for super admin. |
| G13 | **Low** | No automated security tests for tenant isolation against a real database. See [TESTING.md](TESTING.md). | `tests/` | Add DB-backed tests that call agency endpoints with two tenants and assert 404 or 403. |
| G14 | **Low** | CORS `allow_methods` and `allow_headers` are `*`. No security headers, no `TrustedHostMiddleware`. | [main.py](../app/main.py) | List the exact methods and headers. Add the standard security headers. |
| G15 | **Low** | Fernet key has no rotation path. | [crypto.py](../app/platform/crypto.py) | Use `MultiFernet` with an ordered key list. |

## Pre-production checklist

- [ ] `ENVIRONMENT=production`, and `JWT_SECRET` is a random value of at least 32 bytes.
- [ ] `CORS_ALLOW_ORIGINS` and `FRONTEND_BASE_URL` set to the real HTTPS origin.
- [ ] `WHATSAPP_TOKEN_ENCRYPTION_KEY` generated and backed up. Every WhatsApp channel has an app secret stored (G2).
- [ ] Stripe and Paddle webhook secrets set and endpoints reachable over HTTPS. Switch `PADDLE_ENVIRONMENT` to production deliberately.
- [ ] Change or unset `SUPER_ADMIN_PASSWORD` after the first boot. Confirm `.env` is not committed.
- [x] `/plan-trip`, `/tools/*` and `/mcp` are off in production by default (G1); leave `LEGACY_TOOLS_ENABLED` unset.
- [x] Passenger identity data is encrypted and purged after ticketing (G3) — needs `WHATSAPP_TOKEN_ENCRYPTION_KEY`.
- [ ] Run behind TLS with proxy headers configured. Rate limiter backed by Redis if more than one instance (G4).
- [ ] Switch `STORAGE_PROVIDER` to `s3`. Remove `uploads/` from git (G7).
- [x] Security headers ship in the API and `next.config.ts`; add a strict script CSP at the proxy if wanted (G5).
- [ ] Postgres and Redis not publicly exposed. Backups taken. `activity_events` retention agreed.
- [ ] Dependency audit (`pip-audit`, `npm audit`) run. Not found in code: no automated check exists today.
- [ ] Log shipping reviewed for PII (G11).
- [ ] Run the full test suite and the manual checklist in [TESTING.md](TESTING.md).

## The API documentation is private

FastAPI's interactive docs (`/docs`, `/redoc`) and `/openapi.json` list every endpoint and field, so they are **served in local development only** (`settings.api_docs_active`: on only when `ENVIRONMENT=development` or `API_DOCS_ENABLED=true`, and `API_DOCS_ENABLED=true` is refused at start-up in production). Staging and production return 404 for them, and the Caddyfile ([deploy/Caddyfile](../deploy/Caddyfile)) refuses the same paths on both API sites as a second layer. Staff (QA, integrations) fetch the schema signed in as Super Admin from `GET /api/admin/openapi.json` (`Authorization: Bearer <token>`); an agency or anonymous caller is refused. The written reference, [API_REFERENCE.md](API_REFERENCE.md), is a file in the private repository and is not served by the app. The unauthenticated legacy tool routes and the `/mcp` tool server follow the same rule: on only in development unless `LEGACY_TOOLS_ENABLED=true`. Pinned by `tests/test_api_docs_private.py`. Found live on 2026-11-02: staging served `/docs` to the whole internet until this was added.

## Password reset and the single super admin

- **Forgot password:** `POST /api/auth/forgot-password` returns `{ok: true}` for every address and does the lookup and e-mailing as a background task, so response content and timing do not reveal which e-mails are registered. It is covered by the shared `password` rate-limit policy plus a 60-second cooldown per account. The link holds a random 256-bit token; only its SHA-256 is stored (`password_reset_tokens`). It expires in 30 minutes, works once, and a newer request retires the older link. `POST /api/auth/reset-password` spends it atomically, applies the normal password rules, bumps `password_changed_at` (all earlier sessions stop working) and sends the "password changed" notice. Deactivated users get no link, and a link used after deactivation is refused. The page `/reset-password` is `noindex` with `Referrer-Policy: no-referrer` because the secret sits in its query string.
- **Dependency:** the link is only e-mailed when SMTP is configured (`SMTP_HOST`, `SMTP_FROM_EMAIL`). Otherwise nothing is sent and a warning is logged.
- **Risk to know:** whoever controls the super admin's mailbox can reset the platform owner's password. Use a mailbox with two-factor sign-in.
- **One super admin:** the env account is only created when none exists; API roles cannot be `super_admin`; and the partial unique index `uniq_single_super_admin` rejects a second row at the database. Changing the owner's address is a deliberate database update, not a new account.

## Manage my booking and agency-staff bookings

- **Customer access:** reference + e-mail + a 6-digit one-time code (HMAC-hashed with the server key, 10 minutes, 5 tries, newest only, one per minute per booking, rate-limited per IP and e-mail, identical answers whether or not the booking exists). The result is a 60-minute pass whose token type no dashboard route accepts, and every action re-checks that the booking's e-mail is the verified one; a booking id from the browser is never trusted.
- **Cancellation:** the airline quote is read live, the customer confirms that exact quote once, the airline is cancelled once and the original payment refunded through the existing guarded refund pipeline; an uncertain airline answer is never retried blindly (the order is re-read, then a person decides).
- **Agency staff recognition:** the discount (no agency markup) is decided on the server from the dashboard token of an active agency admin or agent of the agency whose site is used; no other token, header or request field can claim it.


## Two-step sign-in, sessions and the 2026-11-08 hardening pass

- **Two-step sign-in (TOTP, optional).** `app/platform/mfa.py`, routes under `/api/auth/mfa/*`. With it on, a correct password returns only a 5-minute `mfa_challenge` token (`typ` claim; dashboard routes refuse any token that has a `typ`). The code step accepts an authenticator code (±1 step of clock drift, each 30-second step usable once) or a single-use recovery code. The secret is Fernet-encrypted in `user_mfa`; recovery codes are stored as HMACs. Five wrong codes lock the check for ten minutes (`failed_attempts` / `locked_until`, in Postgres, failures only), plus a per-IP cap. Setup needs the password; disabling or regenerating needs password + code. Not available if `WHATSAPP_TOKEN_ENCRYPTION_KEY` is unset (503). Not enforced for any role. Recovery of a locked-out owner is a deliberate database action (delete the `user_mfa` row).
- **Sign out everywhere:** `POST /api/auth/sessions/revoke-all` stamps `password_changed_at`, so every earlier token is refused.
- **Email plan:** limited per recipient (3/day), per IP (10/hour) and site-wide (500/day) independent of the browser-chosen visitor id; a visitor-id limit alone was bypassable.
- **Key rotation:** `WHATSAPP_TOKEN_ENCRYPTION_KEY` accepts several comma-separated keys (`MultiFernet`): first encrypts, all decrypt. No bulk re-encrypt tool yet.
- **Dependencies:** audited with `npm audit` and `pip-audit`; Next.js 16.4.5. Re-run both before every release (`npm audit --omit=dev`, `pip-audit -r requirements.txt`).
- **Reporting:** `/.well-known/security.txt`.
- **Still open:** `HttpOnly` cookie sessions and a strict script CSP; WebSocket ticket instead of a query-string token; Redis for shared limiter state; mandatory two-step for the Super Admin; a bulk re-encrypt tool; automated dependency audit in CI.
