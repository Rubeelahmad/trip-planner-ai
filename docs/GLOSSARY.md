# Glossary

Terms as they are used in this codebase. Where a term maps to code, the file or table is given. Generic computing terms (ASGI, ACID, REST and similar) are deliberately left out.

See also: [ARCHITECTURE_OVERVIEW.md](ARCHITECTURE_OVERVIEW.md), [DATABASE_SCHEMA.md](DATABASE_SCHEMA.md), [AI_AGENTS.md](AI_AGENTS.md), [PLATFORM.md](PLATFORM.md).

## AI planner

**AgentState**
: The single shared state (a `TypedDict`) every graph node reads and writes: messages, `trip_request`, `missing_fields`, worker results, the picked flight and hotel, supervisor hop counter. `app/agents/state.py`.

**Agent trace**
: The list of nodes the graph has run, streamed to the UI as `step` events and shown by `AgentTraceStrip`.

**Checkpointer**
: LangGraph's persistence layer. This project uses `AsyncPostgresSaver` from `langgraph-checkpoint-postgres`, created in `app/agents/graph.py`. It stores per-thread graph state, including a pending interrupt, which is why a conversation survives reloads and restarts.

**Guardrail**
: A safety check. Input guardrails (`app/guardrails/input_guardrails.py`) run before an agent sees a message: length cap, jailbreak and disallowed-content patterns, PII redaction, then an LLM topical check that is fail-open. Output guardrails (`output_guardrails.py`) check the itinerary draft: structural defects trigger a bounded retry, price-grounding mismatches are only flagged.

**Hop limit**
: `max_supervisor_hops` (default 8), the cap on supervisor routing decisions per run so the graph always terminates.

**Interrupt**
: A LangGraph `interrupt()` that pauses the graph and waits for the user. There are four: clarification (`clarify.py`), flight selection and hotel selection (`selection.py`), and approval (`approval.py`). The turn response carries `status: "interrupted"` and the payload; the client resumes with a `resume` body.

**Supervisor**
: The routing node (`supervisor.py`). A structured-output LLM call picks the next worker (`weather_agent`, `flights_agent`, `hotels_agent`, `itinerary_agent`) or approval, with deterministic guards so a finished worker is never re-picked.

**Thread**
: One conversation. `threads.id` is a UUID and is also the LangGraph thread key. A thread belongs to one visitor and one tenant and is reachable only with the same `X-Visitor-Id` (and agency key).

**Tool**
: A function a worker can call, wrapped for LangChain in `app/agents/tools.py` around the clients in `app/tools/`. Workers run a bounded loop (`max_tool_iterations`, default 3).

**Trip details / `trip_request`**
: The structured trip extracted from the conversation by `extractor.py`: origin, destination, dates or duration, travelers. The departure city is auto-filled from the visitor's IP (`app/tools/ip_geolocation.py`, ip-api.com) instead of asking.

**Worker**
: A data-gathering graph node: weather, flights, hotels (`workers.py`), plus `itinerary_agent` which writes the day-by-day draft (`itinerary.py`).

## Travel and flights

**Cabin class**
: Service level on a flight (for example economy, business). A search parameter in the flight flow.

**Fare options**
: The set of fares (brand/cabin/price variants) for one chosen itinerary, fetched by `GET /api/public/flights/fare-options` and shown on `/flights/fare-options`.

**Hold order**
: A Duffel order that reserves seats and price without immediate payment. Only offered when the offer's own payment requirements allow it. `flight_order_requests.order_type = 'hold'`, with a `hold_expires_at` deadline, paid later via `POST /api/public/flights/holds/{id}/pay`.

**Instant order**
: The default: the traveler pays through a gateway first, then the webhook handler creates the real Duffel order (`order_type = 'instant'`).

**Offer**
: A bookable flight or room price returned by Duffel. Flight offers expire quickly, so search cache TTLs are capped at the soonest offer expiry and the booking path re-checks the live price (`revalidated_*` columns).

**Provider**
: An external data source: Duffel (flights, hotel stays), Open-Meteo (weather), OpenStreetMap Nominatim (geocoding), ip-api.com (IP to city), exchange-rate APIs (currency). Provider kill switches live in `provider_status`.

**Sandbox / test mode**
: A Duffel key starting with `duffel_test_` puts requests in test mode (`settings.duffel_test_mode`). A blank key yields illustrative mock data.

**Trip combo**
: A flight-plus-hotel pairing card on the Popular Searches page; a view is recorded by `POST /api/public/trip-combo-viewed` as the `trip_combo_viewed` event.

## B2B platform

**Activity event**
: A row in `activity_events`: a funnel or analytics event (searches, plan generated, download, enquiry, and so on) attributed to an agency and a pseudonymous visitor reference.

**Agency / tenant**
: A travel agency using the platform; one `agencies` row. All its leads, packages, credits, proposals and WhatsApp data hang off `agency_id`.

**Agency admin / agency agent / super admin**
: The three `users.role` values. A super admin has no agency; the other two belong to one. Agents have reduced rights compared with agency admins (for example read-only on billing and team).

**Agency public key**
: The publishable `pk_...` value in `agencies.public_key`, sent as `X-Agency-Key`. It identifies the tenant and is safe to publish. Widgets can also be addressed by the agency's readable slug (`?agy=<slug>`).

**Credit**
: The unit agencies are billed in. Balance is `agencies.credits_balance`, history is the append-only `credit_transactions` ledger. A new AI trip message and a plan download cost credits; flight and hotel searches are free by default.

**Custom proposal**
: An agency-authored page-builder document (`custom_proposals`, blocks of text, image and link), shareable through a public token at `/p/[token]`.

**Display currency**
: `agencies.display_currency`, the currency prices are shown in on that agency's widget. Display only; payments stay in their original currency.

**Enabled features**
: `agencies.enabled_features`, a super-admin entitlement map (`plan_with_ai`, `flights`, `hotels`, `packages`, `popular_searches`) enforced both in the UI (`RequireFeature`) and server-side (`require_feature`).

**Human takeover**
: A WhatsApp conversation state (`whatsapp_conversations.human_takeover`) in which the AI stops auto-replying because an agent replied manually. A stale custom-proposal request can be auto-released to the AI after `WHATSAPP_TAKEOVER_AUTO_RELEASE_MINUTES`.

**Lead**
: A traveler contact (`leads`: name, email, phone) with a pipeline status `new`, `contacted`, `quoted`, `booked`, `lost`. Created from a plan download, a package enquiry, or the first WhatsApp message.

**Package**
: An agency-curated trip offer (`packages`). Statuses `pending`, `approved`, `rejected`, `removed`; "live", "scheduled" and "expired" are derived from `starts_at` and `ends_at`.

**Plan (pricing)**
: A purchasable tier (`plans`) of type `monthly`, `annual` or `credits`. Seeded defaults: `starter-monthly`, `growth-monthly`, `scale-annual`, `credits-500`, `credits-2000` (`app/platform/seed.py`). Not to be confused with a trip plan.

**Sent proposal**
: A log row (`sent_proposals`) of an AI-drafted proposal PDF that an agency sent by email or WhatsApp. The three priced variants (budget, comfort, premium) are generated on demand by `app/platform/proposals.py` and are not stored.

**Trip plan**
: An agency-authored structured itinerary (`trip_plans`), created manually or by AI, shareable at `/tp/[token]`.

**Visitor ID / visitor ref**
: `X-Visitor-Id` is the anonymous per-browser id (stored in `localStorage` as `ptt_visitor_id`) and acts as the credential for a thread. `visitor_ref` is a one-way per-agency pseudonym used in analytics so dashboard staff never see the raw id.

**Widget**
: The traveler-facing planner embedded on an agency's site through `frontend/public/embed.js`, an iframe, or plain links.

## Payments and pricing

**Basis points (bps)**
: One hundredth of a percent (100 bps = 1%). Used for `booking_markup_*`, `booking_platform_fee_bps`, `markup_bps`, `platform_fee_bps`.

**Booking ledger**
: `booking_ledger_entries`, an append-only record of earned and reversed amounts for real bookings. A refund or cancellation writes a `reversed` row instead of editing history.

**Commission (legacy)**
: `booking_commission_bps` (default 500), applied when an agency manually marks a lead "booked" with a deal value (`leads.commission_cents`). Separate from the real-booking markup model below.

**Markup / platform fee**
: For a real flight booking, `booking_pricing.py` computes the customer price as Duffel's provider price plus the agency markup (default 5%, clamped to 3 to 10%). The platform fee (default 1%) is the platform's share of that markup, not an extra charge on the customer.

**Paddle**
: A merchant-of-record payment provider used for **agency software billing only** (plan and credit-pack purchases). Never used for travel: its acceptable-use policy prohibits travel reservation services. `app/platform/paddle_gateway.py`.

**Stripe**
: The alternative gateway, fully implemented (`stripe_gateway.py`). Which gateway is primary for new plan checkouts is the admin-togglable `platform_settings` key `primary_payment_gateway`.

**Refund request**
: An agency's request to refund a paid invoice (`refund_requests`), approved or rejected by a super admin. Statuses: `pending`, `processing`, `refunded`, `rejected`, `failed`, `cancelled`. Only agencies with `refund_eligible = true` can ask.

**Webhook**
: An inbound callback: `POST /api/stripe/webhook`, `POST /api/paddle/webhook`, and `GET`/`POST /api/whatsapp/webhook`. Stripe and Paddle event ids are recorded (`stripe_events`, `paddle_events`) so a redelivery never grants credits twice.

## Popular Searches

**Bundle**
: The full Popular Searches payload for one scope (an agency or the whole platform): rankings plus live preview prices.

**Daily counts**
: `popular_daily_counts`, pre-aggregated per day, event kind, scope and route or city. Rankings are sums over a 30 day window. `scope_agency_id = 0` means platform-wide.

**Pending / stale**
: Flags on a bundle. `pending` means no real build exists yet and only the ranking cards are returned while one is built in the background. `stale` means the last known good bundle is served while it refreshes.

**Snapshot**
: `popular_snapshots`, the durable Postgres copy of the last built bundle, used when Redis is empty.

**Stale-while-revalidate**
: The serving strategy: always answer from the best available copy immediately and refresh in the background. See [POPULAR_SEARCHES.md](POPULAR_SEARCHES.md).

**Warm loop / cold sweep**
: The two background tasks that rebuild bundles ahead of expiry: every 45 minutes for agencies with recent traffic, every 5 hours for all active agencies.

## Frontend

**Dashboard shell**
: `components/dashboard/DashboardShell.tsx`, the shared layout for `/agency` and `/admin`: session check, role redirect, navigation, WhatsApp realtime socket.

**HeroScene**
: Decorative layered-SVG scenery for hero bands. Scenes: `sunset`, `night`, `city`, `dawn`, `ocean`, `flight`.

**LazyMount**
: A wrapper that mounts heavy sections only near the viewport.

**SearchHero**
: The scenic hero used by the search tabs (`components/portal/search/shared.tsx`), with a `compact` variant while results are visible.

**TenantProvider**
: Context in `components/portal/TenantProvider.tsx` that resolves the current agency and its branding for the traveler portal.

**sessionStorage handoff**
: How a search result page passes the clicked flight or hotel to its detail page, since offers have no stable server id (`components/portal/search/detailStorage.ts`).

## Operations

**Backfill**
: `repo.backfill_popular_counts`, which rebuilds `popular_daily_counts` from `activity_events` when the table is empty at startup.

**Idempotent schema**
: `app/db/schema.sql` can be run repeatedly (`IF NOT EXISTS` everywhere) and is applied on every startup. There is no migration framework.

**MCP**
: Model Context Protocol. `fastapi-mcp` exposes selected API operations at `/mcp` for MCP clients; dashboard, auth, public, webhook and WhatsApp routes are excluded by tag.

**Visitor header / tenant header**
: Shorthand for `X-Visitor-Id` and `X-Agency-Key`.
