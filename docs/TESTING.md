# Testing

State of automated and manual testing, as read from the repo on 2026-10-19. Counts come from `./venv/Scripts/python.exe -m pytest tests --collect-only -q`, which reported **742 tests collected**; all 742 passed when last run (2026-10-19).

## How to run

```bash
# from the repo root, with the project venv (Windows paths as used here)
./venv/Scripts/python.exe -m pip install -r requirements-dev.txt
./venv/Scripts/python.exe -m pytest tests            # all tests
./venv/Scripts/python.exe -m pytest tests/test_platform.py -q
./venv/Scripts/python.exe -m pytest tests --collect-only -q   # list and count
```

- [requirements-dev.txt](../requirements-dev.txt) pulls in `requirements.txt` plus `pytest>=8.3`, `pytest-asyncio>=0.24` and `respx>=0.21`.
- [pytest.ini](../pytest.ini): `asyncio_mode = auto`, `testpaths = tests`. Async tests need no decorator.
- No Postgres, Redis, API key or network access is needed (see the next section).

## Fixtures and test doubles

All shared setup is in [tests/conftest.py](../tests/conftest.py):

- `FakeChatModel`, `StructuredFake` and `_BoundToolsFake` stand in for the LLM. They script the extractor (`ExtractedTripDetails`), the supervisor routing (`SupervisorDecision`) and worker tool calls. The topical-relevance classifier always answers on-topic. The clarify path is simulated as failing so the deterministic fallback is what gets asserted.
- `fake_llm_env` monkeypatches every `get_llm` reference and stubs the geocode, weather, flights and hotels tool coroutines with canned data (`FAKE_*`). `FlightsOverride` and `HotelsOverride` let a test swap in multi-offer results.
- `compiled_graph` builds the LangGraph with an `InMemorySaver`, so there is no database.
- `resume_past_selection()` is a helper that auto-accepts flight and hotel selection interrupts, so tests about later steps can skip them.
- HTTP mocking uses `respx` directly in test modules (for example [tests/test_duffel.py](../tests/test_duffel.py)).
- Platform tests ([tests/test_platform.py](../tests/test_platform.py)) use `monkeypatch` on `settings` and on `repo` functions. Nothing opens a connection pool.

## Test file inventory

| File | Tests | What it covers |
|---|---:|---|
| [tests/test_booking_pricing.py](../tests/test_booking_pricing.py) | 7 | `app/platform/booking_pricing.py`: provider price, agency markup and platform fee kept separate. Markup clamped to the platform range. Platform fee is never a share of the customer total. |
| [tests/test_clarify_llm.py](../tests/test_clarify_llm.py) | 4 | LLM-generated clarifying question: success path, quote stripping and truncation, `None` on LLM failure or empty output. |
| [tests/test_dates.py](../tests/test_dates.py) | 4 | `resolve_dates`: fills start and end dates from duration, keeps explicit dates, default duration. |
| [tests/test_duffel.py](../tests/test_duffel.py) | 25 | Duffel flights and hotels client with `respx`: offer-shape transformation, baggage and terminals, cheapest fare per flight, fare options, IATA lookup skipping, mock fallback when unconfigured, test-mode hotel location. |
| [tests/test_extractor.py](../tests/test_extractor.py) | 7 | Pure domain-scope detection (hotels only, flights only, both, widening on later messages). |
| [tests/test_graph.py](../tests/test_graph.py) | 22 | Compiled LangGraph end to end with fakes: happy path to approval, domain scoping, destination pivot, revise without re-running workers, approve, clarify and selection interrupts, resumability by thread id. |
| [tests/test_guardrails.py](../tests/test_guardrails.py) | 10 | `check_input`: empty, jailbreak, overlong, normal input, PII redaction, topical check failing open. Output guardrail checks. |
| [tests/test_itinerary_prompt.py](../tests/test_itinerary_prompt.py) | 12 | Itinerary prompt builders: sections and rules depend on whether a flight or hotel exists. |
| [tests/test_location.py](../tests/test_location.py) | 20 | IP-based origin auto-fill in the graph, `is_public_ip`, `locate_ip` fallbacks. No live network. |
| [tests/test_platform.py](../tests/test_platform.py) | 40 | Security and platform units: scrypt hash and salting, malformed hashes, JWT roundtrip, tamper and expiry, production secret checks, `clean_visitor_id`, agency key resolution and statuses, public key format, `SlidingWindowLimiter`, CSV formula injection, `_build_update` allowlist and parameterisation, signup normalisation, lead scoring, schema validators (brand color, packages, credits, invoices, plan code, enquiry), `visitor_ref` stability and cross-agency unlinkability. |
| [tests/test_popular_counts.py](../tests/test_popular_counts.py) | 5 | Popular Searches rollup keys per event type (flight, trip, hotel), ignoring malformed events, trending needs a floor and a real jump. |
| [tests/test_popular_swr.py](../tests/test_popular_swr.py) | 4 | Stale-while-revalidate for the Popular Searches bundle: instant serve while building, stale served during refresh, a single background build under concurrency, no refresh when fresh. |
| [tests/test_proposal_pdf.py](../tests/test_proposal_pdf.py) | 10 | Proposal PDF generation: valid bytes, missing flight, hotel or branding, HTML escaping, bad logo bytes, Unicode normalisation, planner link present or absent. |
| [tests/test_proposals.py](../tests/test_proposals.py) | 5 | Proposal tier building (cheapest, middle, priciest, dedupe, flights only, empty) and message formatting. |
| [tests/test_email_templates.py](../tests/test_email_templates.py) | 42 | Every email renders as a complete document, traveler emails carry agency branding and platform emails the platform footer, untrusted input is escaped, hidden preheader, responsive block, hosted-logo override, bulletproof buttons, refund maths. |
| [tests/test_ratelimit.py](../tests/test_ratelimit.py) | 7 | Route classification, 429 with `Retry-After`, per-client isolation, repeat-offender ban, health exemption, multiplier, fail-open on limiter errors. |
| [tests/test_security_hardening.py](../tests/test_security_hardening.py) | 27 | SSRF guard, upload magic bytes, security headers, body cap, proxy IP handling, log redaction, production config gate, payment amount/currency guards and underpayment block, Paddle replay window, passenger PII encryption roundtrip, passenger and password validation, guardrail normalisation, tool-data and output sanitising. |
| [tests/test_wa_lifecycle.py](../tests/test_wa_lifecycle.py) | 48 | Opt-out, goodbye, wrap-up and pause phrases (incl. Arabic); courtesies and normal requests never signal; a bare "stop" in the booking flow is a cancel; consent beats follow-up; the handler records the right state and only replies where needed. |
| [tests/test_whatsapp_lifecycle_db.py](../tests/test_whatsapp_lifecycle_db.py) | 7 | **Real Postgres**: lifecycle transitions with audit rows, opt-out, abandonment query excludes opted-out/closed/outside-the-24h-window chats, delivery status only moves forward, assignment limited to the same agency, keyset paging without gaps or repeats, endpoint isolation. |
| [tests/test_service_gate_db.py](../tests/test_service_gate_db.py) | 6 | **Real Postgres**: the three states (active, 30-day grace, unpublished) incl. a missing clock never unpublishing; an unpublished agency's page, packages and plans still open while all 12 action routes answer 402; the planner stays fully online during the grace; a top-up clears the clock; the main website is never paused; WhatsApp saves messages, does no automated work and notices once. |
| [tests/test_booking_pricing.py](../tests/test_booking_pricing.py) | 18 | The price formula: default 1.8 % + 1.2 % = a 3 % markup (not 6 %), the worked example, the commission base (total or excluding the supplier's tax), rate caps, zero- and three-decimal currencies, rounding, gross-up fee, the total is the exact sum of its parts. |
| [tests/test_commission_policy_db.py](../tests/test_commission_policy_db.py) | 7 | **Real Postgres**: the default policy for every agency and product, agencies can read but never change a rate (no endpoint exists), only a Super Admin can create or end a policy (anonymous, agency admin and agent refused), effective dating and scheduled policies, audit history, server-side validation, exemptions and the base, the last global policy cannot be ended. |
| [tests/test_earnings_db.py](../tests/test_earnings_db.py) | 17 | **Real Postgres**: one accrual per beneficiary however often it is synced, unpaid earns nothing, pending until the supplier confirms, an open refund or dispute holds earnings, hotels wait for the stay, proportional idempotent reversals never exceeding the accrual, settlements (draft, paid only by Super Admin with a reference, cancel, clawback of a paid amount), the platform agency has nothing to settle, an agency sees only its own read-only earnings, the Super Admin finance views, expected vs received, hotel supplier commission, reconciliation findings (read-only), concurrent settlements and refund requests. |
| [tests/test_bookings_invoices_db.py](../tests/test_bookings_invoices_db.py) | 16 | **Real Postgres**: a paid booking gets separate statuses and exactly one invoice (also under concurrency), paid-but-ticketing-failed, unpaid has no invoice, the price snapshot never changes with the policy, refunds add credit notes and update booking and invoice once, signed expiring invoice links, customer lookup by email or our booking reference, the agency-scoped and Super Admin tables, framing headers, hotel prices from the server, invalid pricing is a 409, a reply restarts the review clock. |
| [tests/test_travel_payments_db.py](../tests/test_travel_payments_db.py) | 14 | **Real Postgres, no network**: the sandbox provider end to end (link, test payment, booking, invoice, refund, credit note), sandbox only while configured and never in production, idempotent bounded sandbox refunds, no checkout without a provider, duplicate payment events place one airline order, a short or wrong-currency payment is never ticketed, a payment with no callback is applied by the reconciler, WhatsApp link and main-site attribution, no travel module touches Paddle, Paddle still bills agency software, the live gate and the stated blockers. |
| [tests/test_booking_payments_safety_db.py](../tests/test_booking_payments_safety_db.py) | 30 | **Real Postgres, provider faked, no real email**: a link opens checkout only while the server says it can be paid; expiry and replacement; paid links never reopen; no cross-agency use; one live link under concurrency; the reconciler queues cases and never orders or refunds; case isolation; refund requests moving no money; no agency can decide a refund; the Super Admin review flow with one notice per step; processing until the provider confirms; four simultaneous approvals make one refund; a timeout never creates a second refund; the airline order is cancelled by the approval (and undone if the airline refuses); the airline quote suggests the customer refund; a failed refund can be retried without cancelling again; partial refunds; proportional commission reversal; the customer view hides internals; Stripe webhooks verified, deduplicated, retried, a stale Paddle travel event ignored. |
| [tests/test_wa_timeline_db.py](../tests/test_wa_timeline_db.py) | 2 | **Real Postgres**: every recorded send appears in the dashboard window and replaces the transcript rows; no duplicates; stable paging; tenant isolation; an agent reply is not shown twice; failed delivery visible. |
| [tests/test_paddle_booking_outcome.py](../tests/test_paddle_booking_outcome.py) | 8 | Offline: the provider's `paid` applies a payment and no other status does; each outcome has an honest customer message; the agency is alerted live always and by email only when a person must act. |
| [tests/test_wa_feedback_db.py](../tests/test_wa_feedback_db.py) | 3 | **Real Postgres**: feedback due only after the delay, cancelled by a new message, sent once, agency told live and by email. |
| [tests/test_wa_change_destination.py](../tests/test_wa_change_destination.py) | 24 | Offline: change-city phrases vs hotel/flight answers, the eight-row itinerary menu, PDF names. |
| [tests/test_site_config.py](../tests/test_site_config.py) | 28 | Offline: Brand Studio validation: defaults and every preset validate; dangerous, private and protocol-relative links rejected; markup stripped; colours, fonts and sizes allow-listed and bounded; unknown section types, settings and oversize lists rejected; reserved and malformed slugs; platform legal keys refused; navigation targets; contrast warnings; entitlements. |
| [tests/test_brand_studio_db.py](../tests/test_brand_studio_db.py) | 11 | **Real Postgres**: a new agency is unchanged and shows the legal block; draft invisible until published, versioned publish, restore into the draft only; preview token works only for its own agency and expires; two agencies cannot see or touch each other's site or pages; reserved slugs, sanitising and draft/live page behaviour; invalid config never reaches the live site; the legal block survives hiding all navigation and footer content and agencies cannot write legal documents; legal versioning with one current; the main website unaffected and refused; entitlements switch features off without deleting content; domain uniqueness and DNS verification before it resolves. |
| [tests/test_credits_lifecycle_db.py](../tests/test_credits_lifecycle_db.py) | 14 | **Real Postgres**: a new lead and a booking cost credits once (partial charge down to zero, never negative, never for the main agency); the zero clock starts and clears; charge-up-to rules; plan-tiered platform fee; the day-0, 14/7/1-day and unpublished emails each sent once and retried if sending failed; no instant unpublish for agencies already at zero; low-credit warning once per cycle; renewal invoice and email; missed-activity email once per six hours and per agency; the continue-on-main note; the agency's own AI stops only after the grace; seat limits. |
| [tests/test_main_agency_db.py](../tests/test_main_agency_db.py) | 13 | **Real Postgres**: one stable platform-owned agency found by flag (idempotent, rename-proof, a second row impossible); legacy unowned rows assigned once and independent rows untouched; public context for main / slug / key / independent / unknown; direct traffic owned by main and widget traffic by its agency, a forged owner ignored; a main-site lead owned by main and anonymous visits creating none; the acting session (opens the main dashboard, no admin rights, forged claims and non-admins refused); independent staff blocked from main and admin; main can't be suspended/planned/credited; unmetered credits; no platform fee; reporting that separates main from independent without double counting; payment: the platform owes itself no commission while an agency still owes 5 % (same collecting flow, webhook replay safe), and the main site can start a booking checkout and owns it. |
| [tests/test_wa_booked_followup.py](../tests/test_wa_booked_followup.py) | 13 | A question about an already-booked trip goes to an agent instead of re-drafting the itinerary; new-trip requests and un-booked customers are left alone; a typed change request while "which trip?" is open is acted on. |
| [tests/test_whatsapp_outreach_db.py](../tests/test_whatsapp_outreach_db.py) | 4 | **Real Postgres**: new chat from a number or lead (idempotent, bad input, other agency's lead), no window and a clear 409 on a free-form reply, template settings, template send with the right parameters and stored text, customer reply opens the window, one-placeholder and no-placeholder templates, tenant isolation. |
| [tests/test_whatsapp_receipts_db.py](../tests/test_whatsapp_receipts_db.py) | 2 | **Real Postgres**: a read receipt covers every earlier message but not later ones, status never goes backwards, another agency sees none of it; the profile endpoint's contents, counts, trips and tenant isolation. |
| [tests/test_whatsapp_takeback_db.py](../tests/test_whatsapp_takeback_db.py) | 4 | **Real Postgres + handler**: the agent-idle clock counts only replies in the current takeover; the sweep selects chats whose agent went quiet (not ones active 2 minutes ago); a customer message during an active agent chat is only recorded; after 9 minutes of agent silence the AI takes over and the release is audited. |
| [tests/test_wa_delivery_status.py](../tests/test_wa_delivery_status.py) | 4 | Status parsing, signature check on receipts, stored for the right agency. |
| [tests/test_whatsapp_inbox_scale_db.py](../tests/test_whatsapp_inbox_scale_db.py) | 1 | **Real Postgres**: 1,500 conversations and a 4,000-message history; list, deep page, message page and search stay well under their ceilings (measured about 30 ms, 30 ms, 7 ms, 31 ms). |
| [tests/test_wa_new_trip.py](../tests/test_wa_new_trip.py) | 2 | "Plan a new trip" after an earlier trip resets the planner and never replays an old first message (the Indonesia bug); a brand-new conversation still uses its own first message. |
| [tests/test_wa_selection_message.py](../tests/test_wa_selection_message.py) | 3 | Flight/hotel choices go out as one list message (details + question), sample hotels are labelled, over-long lists fall back. |
| [tests/test_whatsapp_inbox_page_db.py](../tests/test_whatsapp_inbox_page_db.py) | 4 | **Real Postgres**: inbox order, unread counts, filters and search, message paging, mark-read, and agency isolation. |
| [tests/test_paddle_only.py](../tests/test_paddle_only.py) | 9 | Stripe disabled by default, admin cannot select Stripe for billing; travel payments are off by default and can never be Paddle; production refuses the sandbox and an unverified real provider; Paddle has no travel booking code; a payment link is our own token page. |
| [tests/test_wa_arabic.py](../tests/test_wa_arabic.py) | 25 | Language detection, Arabic coverage and WhatsApp length limits for every menu row, button and prompt, dynamic values preserved, hotel and airline names never translated, flight blocks fully localised, passenger prompts and validation in Arabic, send wrappers, Arabic router keywords. |
| [tests/test_wa_booking.py](../tests/test_wa_booking.py) | 39 | Passenger questions and order, per-answer validation (dates, names, passport, email), multi-passenger flow, masked summary, encrypted draft, payment-link choice (never a localhost link). |
| [tests/test_whatsapp_inbox_db.py](../tests/test_whatsapp_inbox_db.py) | 8 | **Real Postgres**: duplicate rejection, never processed twice, 3-attempt limit, replay of stale messages only, no two instances take one message, and through the real webhook: 40 customers sending rapid and duplicated messages stay ordered, complete and unduplicated; a flood from one customer is capped; a saved-but-unprocessed message is replayed after a simulated crash. |
| [tests/test_llm_chain.py](../tests/test_llm_chain.py) | 8 | Model fallback chain: next model on a rate limit, cooldown memory, waiting for a refill, giving up when the wait is too long, other errors never swallowed. |
| [tests/test_hotel_revalidation.py](../tests/test_hotel_revalidation.py) | 6 | Hotel rate re-check outcomes against mocked Duffel Stays responses. |
| [tests/test_tenant_isolation_db.py](../tests/test_tenant_isolation_db.py) | 6 | **Real Postgres** (auto-skipped when none is reachable; cleans up after itself): two agencies each with a lead, conversation and trip; repository calls, dashboard API and WhatsApp trip references all stay inside their own agency, including handoff summaries. |
| [tests/test_intent_and_handoff.py](../tests/test_intent_and_handoff.py) | 40 | Intent rules and risk flags, planning requests not mistaken for commands, optional model classifier (fallback on low confidence or failure), live-fare re-check outcomes, handoff summary content (card numbers masked) and email, stale-menu handling. |
| [tests/test_trip_versions.py](../tests/test_trip_versions.py) | 8 | Version snapshots, change summaries and dependency warnings. |
| [tests/test_scaling.py](../tests/test_scaling.py) | 7 | Redis lock shared by two instances, owner-only release, proceeds after the wait, in-process fallback, independent conversations in parallel, per-customer limit, AI concurrency cap. |
| [tests/test_whatsapp_quality.py](../tests/test_whatsapp_quality.py) | 28 | Flight and hotel detail blocks and rows (real fields only, +1 day, connections, truncation, sample labelling), trip reference uniqueness and parsing, error classification and correlation ids, corrupt-checkpoint detection, loopback-link handling, WhatsApp menu label limits. |
| [tests/test_whatsapp_styles.py](../tests/test_whatsapp_styles.py) | 14 | WhatsApp trip-style menu: row limits, parity with the web planner styles, trip-detail and "surprise me" matchers. |
| [tests/test_whatsapp.py](../tests/test_whatsapp.py) | 49 | WhatsApp: inbound payload parsing (text, button, list, audio), interactive menu payloads, media download, voice transcription, selection list rows, HMAC signature verification, interrupt formatting, reply parsing for selection, approval, booking and review choices, long-reply truncation, Fernet encrypt and decrypt. |
| **Total** | **742** | |

Not in the table: `tests/__init__.py` and `tests/conftest.py` contain no tests.

## What is NOT covered

Verified by listing `tests/` and the frontend tree:

- **No database-backed tests.** No test opens an asyncpg pool or applies [app/db/schema.sql](../app/db/schema.sql). SQL in `repo.py` (about 3,000 lines) is untested apart from the pure `_build_update` helper. Tenant isolation in queries, `activity_events` writes, `_bump_popular_counts` and migrations are not exercised.
- **No HTTP-level API tests.** I found no FastAPI `TestClient` or `httpx.ASGITransport` usage. Auth dependencies (`get_current_user`, role gates), `_require_thread`, upload endpoints and CORS are tested only through their helper functions, if at all.
- Stripe webhook verification, de-duplication, retry and dispute handling are tested with the signature check replaced; Paddle's `verify_webhook_signature` is tested in `test_security_hardening.py`.
- **No live-provider tests.** The Stripe adapter and the Duffel order/cancellation calls are exercised only through fakes; nothing here has been run against a live Stripe or Duffel account.
- **No tests for** storage (`storage.py` type and size checks), `crypto` beyond what `test_whatsapp.py` covers, email templates, notifications, analytics, Google Calendar, Redis caching (`cache.py`), `ws_manager`, or the agent runner and selection modules except through the graph tests.
- **No real LLM or live provider tests.** Everything is faked or mocked (by design).
- **No frontend tests.** There is no Jest, Vitest, Playwright or Cypress config, no `*.test.*` or `*.spec.*` files under `frontend/`, and `package.json` has no `test` script.
- No coverage measurement is configured (no `pytest-cov` in [requirements-dev.txt](../requirements-dev.txt)).
- No load, security or accessibility testing found.

## Frontend quality gates

Configured in [frontend/package.json](../frontend/package.json):

| Gate | Command | Status |
|---|---|---|
| Lint | `npm run lint` (script is `eslint`, config in [frontend/eslint.config.mjs](../frontend/eslint.config.mjs)) | Configured |
| Build | `npm run build` (`next build`, which also type-checks) | Configured |
| Type check | `npx tsc --noEmit` | **Not a script.** `typescript` and a `tsconfig.json` exist, and the `tsc` binary is in `node_modules/.bin`, so the command works but nothing runs it for you. Add it as a script. |
| Unit and e2e tests | none | Not found in code |

## CI

There is **no CI configuration**: `.github/` does not exist, and I found no other pipeline file in the repo root. The Dockerfile defines the backend container only, and runs no tests.

Recommended pipeline (for example GitHub Actions on pull requests and pushes to `master`):

1. **backend-test**: set up Python (match the `venv` version), `pip install -r requirements-dev.txt`, `pytest tests -q`. Add `pytest-cov` with a floor (start low and ratchet up).
2. **backend-security**: `pip-audit -r requirements.txt` and `bandit -r app` (both new additions).
3. **frontend-quality**: `cd frontend && npm ci && npm run lint && npx tsc --noEmit && npm run build`.
4. **frontend-audit**: `npm audit --omit=dev` (non-blocking at first).
5. **db-integration** (new): a Postgres service container, apply `app/db/schema.sql`, run API tests against it using `TestClient`. Start with tenant-isolation and auth tests (see the gaps in [SECURITY.md](SECURITY.md)).
6. **docker-build**: build both Dockerfiles on pull requests, with no push.
7. Gate merges on 1 and 3. Use a secrets-free environment: the tests need no keys.

## Manual verification checklist

Run against a dev stack: backend with Postgres (and Redis if `REDIS_URL` is set), frontend on `http://localhost:3000`, Duffel and Stripe or Paddle in test or sandbox mode. Duffel Stays currently returns 403, so hotel search runs on the mock fallback until access is granted (project memory).

### Booking flow (flights)

- [ ] Search flights on an agency widget (`?agency=<public key>`). Results load and prices show in the expected currency.
- [ ] Open a flight's details page. Fare options, baggage and terminals show.
- [ ] Choose passenger counts: invalid mixes (for example more infants than adults) are rejected with a clear message.
- [ ] Enter passenger details. A route that requires a passport blocks submission without passport number, expiry and country. Bad email and phone are rejected.
- [ ] Price shown at checkout matches the server quote: provider price plus agency markup, and the markup stays inside the platform range even if you edit the request.
- [ ] Instant booking: the checkout opens (Stripe redirect or Paddle overlay). Pay with a test card. The success page appears, the lead is marked booked and a booking reference is stored. Confirmation email arrives.
- [ ] Cancel at checkout: you return to the cancel URL, no booking is created and the lead is not marked paid.
- [ ] Webhook replay: re-send the same Stripe or Paddle event. Nothing is double-applied. Send a request with a bad signature and get 400.
- [ ] Hold order: place a hold, confirm the hold expiry shows, pay it before expiry, and check that an expired hold fails cleanly.
- [ ] Agency dashboard: the booking appears under the right agency only. Cancellation quote, refund request and status emails work. Log in as a second agency and confirm you cannot see the first agency's booking (expect 404).
- [ ] Feature flag: switch off `flights` for an agency as super admin. The widget hides the tab and the API returns 403.
- [ ] Rate limit: hammer the search endpoint and confirm a 429 after the limit.

### Popular Searches

- [ ] Open `/popular-searches` on the platform site and on an agency widget. Cards render quickly (served from rollups while the background build runs).
- [ ] First load with an empty cache: the page shows curated or rollup rows and fills in without a long blank state.
- [ ] Run a few flight, hotel and trip searches, then reload. Counts increase. Trending badges appear only when both the floor and the jump are met.
- [ ] Agency scope: an agency's page shows its own searches. The platform page shows platform-wide data. Counts do not leak between agencies.
- [ ] With Redis down or `REDIS_URL` blank, the page still loads (cache degrades to direct reads).
- [ ] A stale bundle is served immediately and refreshed once in the background. Check the backend log shows one build, not many, under concurrent page loads.
- [ ] Disabling the `popular_searches` feature for an agency hides the page and returns 403 from its API.
- [ ] `/quick` redirects to `/popular-searches`.
- [ ] After a backend restart on Windows, confirm in `backend_err.log` that the restart completed (see project memory on the uvicorn reload stall).


## Scripts

- `python scripts/e2e_whatsapp_full.py [agency_id]` — the whole WhatsApp conversation, **live** (real Groq, Duffel sandbox, Paddle sandbox, real Postgres; only the send to Meta is recorded): hello and menu, planning that asks instead of guessing, one-message flight and hotel choices, itinerary PDF and TRP reference, thanks, My trips, a typed change request, booking with passenger details, Paddle payment link, simulated payment, real sandbox ticket, passport purge, ledger, an agent taking over and the AI taking the chat back, goodbye, return, STOP and the audit trail. 34 checks; last run 34/34. Run against a development agency only; it cleans up after itself.

- `python scripts/load_test_whatsapp.py [customers] [messages_each] [work_ms]` — drives the real webhook with many customers, rapid messages and duplicate deliveries against the configured Postgres (AI turn replaced by a fixed delay) and checks exactly-once, in-order handling. Reference run (200 customers × 5 messages, 50 ms of work, Redis on, one process on a development machine): 1,000/1,000 handled, 0 duplicates, in order, about 160 messages/s of pure overhead; the webhook's 95th-percentile reply time under that 200-at-once burst was about 2 s because the load generator shares the one CPU. Real throughput is bounded by the model provider, not this overhead.
- `python scripts/preview_emails.py` — renders every email template.
