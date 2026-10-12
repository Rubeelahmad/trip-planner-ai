# Project History

A running log of major decisions and milestones for this repo — kept in
version control so it survives machine/session resets, unlike chat
history. Newest entries at the top.

---

## 2026-10-13 — Refunds/Paddle billing, end-to-end email automation, Popular Searches scaling, map UX

A long session covering several independent arcs, committed together as
`462e18d` (the prior four arcs below had accumulated uncommitted on top of
`613bd6b` across earlier sessions; this entry documents all of it at once,
plus the work done live in this session).

**Refunds, Paddle billing, Google Calendar, new admin pages** (built in an
earlier uncommitted session, documented here for the first time):
- `app/platform/refunds.py` — the refund engine: only agencies a super
  admin has explicitly allowlisted (`agencies.refund_eligible`, default
  FALSE) can request one at all; only a PAID agency-source invoice,
  within a 7-day window; refundable amount is proportional to *unused*
  credits (`min(invoice.credits, agency.credits_balance)`), never a flat
  full refund. New admin refunds dashboard, agency-side request modal,
  and a public `/refund-policy` page.
- `app/platform/paddle_gateway.py` + `routers/paddle_webhook.py` — Paddle
  Billing as a merchant-of-record alternative to Stripe for agency plan/
  credit-pack purchases, for running real checkouts before the platform
  has a registered business entity Stripe would require. Which gateway is
  live is an admin-togglable setting (new `/admin/providers` page), not a
  `.env` flag — both can be configured at once.
- `app/platform/google_calendar.py` — fully automatic Google Meet link
  generation for demo request confirmations (OAuth refresh token mints
  short-lived access tokens, creates a Calendar event with
  `conferenceData.createRequest`), falling back to a manual "Add to
  Google Calendar" quick-add link when unconfigured.
- `lib/currency.ts` / `lib/useFormatPrice.ts` — display-only currency
  conversion so traveler-facing prices render in the agency's configured
  `display_currency`, independent of whatever currency a search result
  came back in (never touches what a booking actually charges).
- New admin pages: account settings, audit log, payment provider status.

**End-to-end email automation** (also built in an earlier uncommitted
session): agency notifications for WhatsApp leads (de-duplicated per
conversation so an active AI-planner chat doesn't spam one email per
message), enquiries, price alerts, bookings and refunds/fulfillment
failures (with a large-refund flag); super-admin notifications for agency
signups, WhatsApp setup requests, package submissions; traveler-facing
confirmations (enquiry, booking payment, itinerary-ready, proposal-sent)
sent under the agency's own branding via a new Reply-To mechanism
(`email_gateway.send_email`'s `from_name`/`reply_to` kwargs — never
spoofs the actual From address, so SPF/DKIM stay intact) so a traveler's
reply routes to the agency's real inbox, not the platform's.

**Popular Searches performance overhaul** (built across this session):
the page was taking 6-10s to load with hotel destinations frequently
missing entirely. Root-caused to two issues:
1. `_build_popular_previews` fans out up to ~24 concurrent Duffel-backed
   preview searches per request — with Duffel Stays still returning 403
   (access pending) and falling back to mock hotel data, every single
   fallback re-geocoded the city from scratch via a live Duffel Places
   call, roughly doubling Duffel call volume on the hotel side and
   pushing several previews past the per-item fetch timeout under load.
   Fixed by caching `resolve_place()`'s result in Redis for 7 days (a
   city's coordinates don't change) — city coordinates are also used by
   `flights.py`, so this cuts Duffel call volume platform-wide, not just
   here. Verified live: concurrent hotel-search wall time roughly halved,
   and a cold bundle build went from 0/6 hotels resolving to 6/6.
2. Added two-tier proactive cache warming so a visitor's own request
   almost never pays for a live fetch at all: a 45-minute "hot" pass for
   agencies with search activity in the last 24h, and a 5-hour "cold
   sweep" floor pass covering every active agency (closes a gap a user
   caught: the hot-only loop would leave a quiet-but-active or
   brand-new agency facing an empty/stale cache). Bundle TTL raised from
   1h to 6h to match the cold-sweep cadence, and the per-preview fetch
   timeout retuned from 15s -> 8s -> 12s (once the warm loops meant a
   slower background build no longer costs any real visitor latency).
- Fixed the AI Planner's `?q=<text>` deep-link handoff (from the
  Flights/Hotels/Packages tabs and Popular Searches' "Plan with AI"
  cards) sometimes landing with the message box empty until a hard
  refresh — Next.js's client-side router cache can reuse an
  already-mounted `/` instance for a soft navigation, so a mount-only
  `useState(() => window.location.search...)` read never saw the new
  `q`. Fixed by reading it via `useSearchParams()` (reactive to
  client-side navigation) and syncing it through a `useEffect`.
- Popular Destinations map: markers are now an animated "in motion"
  price tag (continuous bob + pulse ring) sitting on a real teardrop
  map-pin glyph anchored at its exact tip, instead of a static floating
  label. The destination card now opens on hover (not just click), as a
  custom React overlay positioned via the marker's live screen
  coordinates (`map.latLngToContainerPoint`, recomputed every pan/zoom/
  flyTo frame) rather than Leaflet's own `Popup` — which was getting
  clipped by the map container's rounded-corner `overflow:hidden` — and
  flips above/below/left/right to stay fully in view. A shared close
  timer with the card's own `onMouseEnter`/`onMouseLeave` means the
  cursor can travel from the pin to the card (e.g. to click "View
  hotels") without it vanishing first. The sidebar list now bumps
  whichever destination was last hovered/clicked on the map (or
  explicitly clicked in the list) to the top — deliberately not
  triggered by merely hovering a list row, which would make the row jump
  out from under the cursor.

---

## 2026-10-11 — Duffel migration, Redis caching, Popular Searches overhaul, multi-tenant admin controls

Squashed commit `613bd6b`. Major areas: replaced the decommissioned
Amadeus sandbox with Duffel for flight/hotel search (`duffel_client.py`,
`flights.py`, `hotels.py`) plus an LLM provider fallback (Groq -> OpenAI)
for rate-limited requests; introduced a Redis read-through cache
(`app/platform/cache.py`) for hot lookups and a shared search cache
(`app/tools/search_cache.py`) with in-process AND cross-process
(distributed-lock) single-flight coalescing so concurrent identical
searches never stampede the upstream API; rebuilt Popular Searches around
server-computed cached preview bundles instead of dozens of per-visitor
client-side searches; WhatsApp abandoned-conversation recovery sweep and
an admin-only connect/edit/disconnect/test-message flow (agency side
stayed view/request/test only, by design); a non-blocking delayed
lead-capture popup; human-readable `?agy=<slug>` branding URLs; a
per-agency `enabled_features` gating system enforced both client- and
server-side; and IP-based geolocation to pre-fill the Flights form's
origin on first visit.

---

## 2026-10-05 — i18n, humanized WhatsApp AI chat, agency dashboard improvements

Squashed commit `8a2fcca`. Added English/Arabic i18n with RTL support and
locale auto-detection; made WhatsApp conversations feel less robotic
(tap-to-choose menus, a new-booking follow-up, an auto-generated
lowest-tier proposal when an agent goes silent, numbered
send-all-proposals with reply-to-select, end-of-chat feedback
collection); fixed human takeover getting stuck forever by auto-releasing
it after inactivity, and a "hi"/greeting reply looping the itinerary
flow; persisted WhatsApp-originated itinerary PDFs so dashboard links
work; added a Links & Files tab to the Leads WhatsApp panel.

---

## 2026-10-01 — WhatsApp AI automation, proposals, demo requests, landing page redesign

Squashed commit `4c62c21`. Backend: WhatsApp Cloud API integration so an
agency's own WhatsApp Business number runs the same AI planner, with
human takeover/handback; AI-drafted trip proposals generated from
already-found flights/hotels, sent as a branded PDF over WhatsApp;
real-time WebSocket updates for the agency dashboard; E.164 phone
validation everywhere a phone number is collected; a new "Request a demo"
flow (public submission, best-effort email + WhatsApp notification, admin
list/detail/status). Frontend: a PhoneInput component, the full itinerary
shown expanded by default in "Plan with AI," and an agency landing page
redesign (scroll-reveal animations, product-tour slider, tabbed
pain-points explorer, stats counter, testimonials carousel). Backend test
suite: 160/160 passing.

---

## 2026-09-24 (cont. 11) — Fixed origin auto-detection always resolving to JFK in local dev

Live bug report: a traveler in the UAE always got "JFK" as their departure
airport with no way to override it short of stating an origin explicitly.
Root cause — `app/tools/ip_geolocation.py`'s `_is_public_ip` correctly
refuses to geolocate a private/loopback address, and when the browser, the
Next.js frontend and the FastAPI backend are all the same machine (true
for any local dev/demo setup, including this one), the backend only ever
sees `127.0.0.1` as the connecting IP — never the developer's real one. So
`client_location_hint` silently stayed `None`, `origin` was left unset,
and `flights_agent`'s prompt fell back to asking the LLM to guess "the
nearest major international airport to the user" with zero actual
location info — which an LLM, with no better option, resolves to
whichever airport shows up most in its training data for that kind of
prompt (JFK, overwhelmingly).

Fixed by using ip-api.com's own self-lookup mode (its API geolocates
whoever calls it when no IP is given in the URL) as a fallback whenever
the connecting IP is private/loopback: the *server's own* outbound
internet connection is geolocated instead, which is exactly the
traveler's real location in the same-machine case this bug report came
from, and essentially never fires in a real multi-host production
deployment (a genuine remote client's IP is basically never
private/loopback). Live-verified from this machine: resolves to "Dubai,
United Arab Emirates" — correct. Updated the two tests that previously
(incorrectly) asserted a private IP short-circuits with no HTTP call, and
added two new ones for the fallback itself (including that all private
IPs share one cached self-lookup rather than one request each). 88/88
backend tests pass (68 → 86 → 88 across today's entries).

---

## 2026-09-24 (cont. 10) — Stripe: secret-key-only activation, and a real response-staleness bug fixed

Went live with the user's real Stripe **test** secret key. Two follow-ups
from that:

- **Relaxed `stripe_enabled`** (`app/config.py`) — it originally required
  *both* `STRIPE_SECRET_KEY` and `STRIPE_WEBHOOK_SECRET`, but the
  sync-on-return path (`stripe_gateway.sync_invoice_status`, called
  automatically when the billing page detects a Stripe redirect) already
  confirms payment by asking Stripe directly with the secret key — it
  never needed the webhook. The webhook secret is now its own optional
  flag (`stripe_webhooks_enabled`), gating only `/api/stripe/webhook`
  itself; it's still useful in production (confirms a payment even if the
  buyer never returns to the success page) but the secret key alone is
  enough to get a real "pay by card" flow working end-to-end, which
  matters for anyone trying this out without wanting to install/run the
  Stripe CLI to get a webhook secret first (getting one requires either
  the CLI or a publicly-reachable webhook URL, neither trivial from a
  local dev box).
- **Fixed a real bug found while verifying this live**: `checkout()`'s
  `_with_checkout_url` helper (`agency.py`) returned `stripe_checkout_session_id:
  null` in its response even though `create_checkout_session` had already
  persisted the real session id to the database as a side effect — it was
  merging `checkout_url` onto the *pre-checkout* invoice snapshot instead
  of re-fetching. The `checkout_url` itself was always correct (that part
  came straight from the fresh Stripe API response), so this never broke
  the actual payment flow, but it meant the API response's
  `stripe_checkout_session_id` field was stale on a brand-new checkout.
  Fixed by re-fetching the invoice after `create_checkout_session` returns.
  Live-verified afterward: a real `https://checkout.stripe.com/...` URL is
  returned, the session id is correct on the very first response, and
  clicking "Choose plan" again for the same pending invoice reuses the
  identical session/URL instead of creating a duplicate.
- Also hit the same stale-background-process issue as earlier restarts in
  this session (a `--reload` cycle that looked clean in the process list
  but was still serving old code) — resolved the same way: kill every
  `python.exe`/`uvicorn.exe` process, confirm nothing's listening on 8000,
  start exactly one fresh process via `Start-Process` (not the bash
  `nohup &` pattern), then re-verify. Worth remembering if a code change
  in this project ever seems to "not take effect" after a `--reload`.

---

## 2026-09-24 (cont. 9) — Package automation, IP-based origin, Stripe Checkout, package popularity, flight+hotel combos

Five features, all live-verified against the running server (23 checks
across two scripts, all passing; DB schema migrated live via the app's own
idempotent `schema.sql`).

**1. Package creation automation** (`app/platform/package_copy.py`,
`app/platform/storage.py`, new endpoints on `agency.py`):
- **"Generate with AI"** — a button at the bottom-left of the package
  form's summary textarea (`PackageFormModal.tsx`) calls
  `POST /api/agency/packages/ai-copy`, which drafts a 2-3 sentence summary
  and 4-6 highlights from the title/destination/duration already typed
  (never invents price/dates — those stay agency-controlled). Uses the
  same LLM provider as the trip planner; returns 503 with a clear message
  if no `GROQ_API_KEY`/`OPENAI_API_KEY` is configured.
- **Photo upload from the traveler's computer** — `POST /api/agency/uploads`
  accepts a file (JPEG/PNG/WEBP/GIF/PDF only, 15 MB default cap, checked
  both by declared `Content-Length` before reading and by actual decoded
  size after) and returns a public URL. The form supports up to 10 photos
  per package (new `packages.gallery_urls` column), with a click-to-set
  cover photo and remove buttons; pasting a URL still works as a fallback.
- **Cloud file storage** (`app/platform/storage.py`) — a small backend
  abstraction, not a big new dependency surface: `storage_provider=local`
  (default) saves to `./uploads` served via a `/uploads` static mount,
  zero setup; `storage_provider=s3` targets *any* S3-compatible bucket
  (boto3) — Cloudflare R2 (10GB free, no egress fees), Backblaze B2 (10GB
  free), AWS S3 (5GB free/12mo), or DigitalOcean Spaces/MinIO all work
  through the same client. Only the URL is ever stored in Postgres, never
  file bytes — see `.env.example`'s new "File storage" section for exact
  R2 setup steps. The same upload path now also stores the *generated
  itinerary PDF*: after a traveler downloads their PDF (still generated
  entirely client-side, unchanged), the browser also POSTs it to
  `POST /api/public/plans/{trip_search_id}/pdf` (ownership-checked the same
  way lead capture is), and the link is saved to a new
  `trip_searches.pdf_url` column — best-effort, fire-and-forget, never
  blocks or fails the download itself.

**2. Origin auto-filled from IP, never asked for** (`app/tools/ip_geolocation.py`,
`app/agents/extractor.py`, `app/agents/state.py`, `app/agents/runner.py`):
"Plan a trip to Japan for 7 days" (no origin mentioned) no longer needs a
follow-up question — `runner.py` resolves the request's IP (best-effort,
via the free ip-api.com, in-process cached, gracefully skips
private/loopback IPs so local dev is a silent no-op) once per new thread
and seeds it as `client_location_hint`; `extract_details` falls back to it
only when the LLM extracted no origin from the conversation itself, and
sets a new `origin_auto_detected` flag so the UI can label it ("From
Dubai, United Arab Emirates · detected") rather than presenting a guess as
something the traveler said — visible now in the itinerary header
(`ItineraryView.tsx`). A later explicit mention (e.g. "actually I'm flying
from London") correctly overrides it and clears the flag. `origin` still
isn't a *required* field — this only ever fills a gap, never blocks
anything. 18 new tests (`tests/test_location.py`): the extractor wiring
end-to-end via the compiled graph, and the geolocation tool fully offline
via `respx`-mocked HTTP (new dev dependency).

**3. Stripe Checkout, replacing manual-only invoicing, with real
idempotency** (`app/platform/stripe_gateway.py`,
`app/platform/routers/stripe_webhook.py`, `repo.py`, `agency.py`):
Choosing a plan now creates a Checkout Session (when `STRIPE_SECRET_KEY` +
`STRIPE_WEBHOOK_SECRET` are set — otherwise unchanged: a pending invoice
the platform team confirms manually) and redirects the browser to Stripe's
hosted payment page. The idempotency/resumability the request specifically
asked about, concretely:
- **A dropped connection mid-payment doesn't lose anything** — Stripe's
  hosted page is what the buyer is actually interacting with once
  redirected there; a lost connection to *our* server after that point
  doesn't affect Stripe's side. Stripe completes (or doesn't) on its own
  and tells us via a webhook whenever the buyer (or their browser) is next
  reachable — there's nothing to "resume" on our end because nothing on
  our end was ever mid-flight.
- **Re-clicking "Choose plan" before paying** reuses the same still-open
  Stripe session (checked via `stripe.checkout.Session.retrieve`) instead
  of creating a duplicate — covers a double-click or navigating back and
  retrying. The pending-invoices banner on `/agency/billing` also grew a
  **"Pay now"** button for exactly this case.
- **Webhook idempotency** — a new `stripe_events` table records each
  processed Stripe event id; `repo.mark_invoice_paid_via_stripe` inserts
  that id and applies the payment effect (credits, plan, period) in the
  *same* transaction, so Stripe's documented at-least-once delivery (a
  retried/redelivered event) can never grant credits twice. Refactored the
  original `mark_invoice_paid` to share this same core logic.
- **The success redirect syncs immediately** rather than waiting on the
  webhook to happen to arrive first — `POST .../invoices/{id}/sync-stripe`
  (called automatically on return, with a short poll) checks the real
  Stripe status and applies it right away; the webhook still arrives
  independently and redundantly, harmlessly, through the same idempotent
  path. The billing page shows a "Confirming your payment…" notice during
  this brief window.
- Invoices already carried a `source` (`agency`/`admin`) from the earlier
  security pass — unaffected; a Stripe-paid invoice is always
  agency-sourced.

**4. Packages ranked by popularity** (`repo.py`'s `_PACKAGE_SELECT`,
`public.py`): `GET /api/public/packages` now orders by a weighted
popularity score (views + enquiries×5 — an enquiry is a much stronger
signal) instead of just newest-first; ties (the common "brand new, no
views yet" case) fall back to newest first so nothing gets stuck at the
bottom with an all-zero score. Viewing a package's detail
(`GET /api/public/packages/{id}`) now records a `package_view` event
(best-effort, mirrors the existing `package_enquiry` tracking). The
marketplace UI shows a "Popular" badge on the top 3 packages that have
*real* engagement (`popularity_score > 0`) — never label everything
"Popular" on a marketplace with no traffic yet — and a "most popular
first" note in the results summary.

**5. Recommended flights + hotels, side by side** (new
`GET /api/public/trip-recommendations` endpoint; `TripComboCard.tsx` on
the Flights tab): rather than double-charging a flight search to build a
new combined view, the Flights tab's *existing* results now show a
"Complete your trip" card right above the flight list — the cheapest fare
already found, paired with a freshly-fetched cheapest hotel for the same
destination and dates (hotel searches are free by default, so this never
costs anything extra under the standard pricing), with a combined total
and one "Plan this whole trip with AI" hand-off for both. The
`/api/public/trip-recommendations` endpoint itself (flights + hotels
fetched together, plus a computed best-value combo) is also available as
a standalone building block for a future dedicated "recommended trips"
view — built and tested, not yet surfaced as its own page in this pass.

**Verification**: 86/86 backend unit tests pass (68 from before this
entry + 18 new in `test_location.py`). Frontend `tsc --noEmit` and
`eslint` are clean across the entire app (re-ran project-wide, not just
touched files). Two live scripts against the running server and real
Postgres: a 17-check pass covering AI-copy generation (genuinely
LLM-generated, not stubbed), photo upload + retrieval + content-type
rejection, package creation with the new gallery field, popularity
ordering (a 3-times-viewed package outranks an unviewed one, `view_count`
correct), the Stripe graceful-fallback path (`checkout_url: null`,
`sync-stripe` a safe no-op), and `trip-recommendations` returning both
option lists plus a real combo total; a separate 5-check pass for the
itinerary-PDF upload endpoint (ownership enforcement — a nonexistent or
someone-else's trip search is rejected — successful upload, byte-identical
retrieval, and the link landing on the `trip_searches` row). All
throwaway data cleaned up afterward.

**Config added** (all optional, all default to the pre-existing
behavior — see `.env.example`): `STRIPE_SECRET_KEY`,
`STRIPE_WEBHOOK_SECRET`, `FRONTEND_BASE_URL`; `STORAGE_PROVIDER` (`local`/
`s3`), `STORAGE_LOCAL_DIR`, `STORAGE_LOCAL_BASE_URL`, `S3_ENDPOINT_URL`,
`S3_REGION`, `S3_ACCESS_KEY_ID`, `S3_SECRET_ACCESS_KEY`, `S3_BUCKET`,
`S3_PUBLIC_BASE_URL`, `MAX_UPLOAD_MB`. New dependencies: `stripe`, `boto3`
(runtime), `respx` (dev/test only).

**Known gaps / not done in this pass**: the `/api/public/trip-recommendations`
endpoint isn't yet surfaced as its own portal page (only embedded in
Flights results); no automatic cleanup of a package's old photo files in
cloud/local storage when it's replaced or the package withdrawn
(`storage.delete_url` exists for this but isn't wired in everywhere yet —
an orphaned-but-harmless object, not a correctness bug); this pass wasn't
run through a fresh adversarial security review the way the previous B2B
pass was — worth one before this goes live with real Stripe keys,
particularly the new file-upload and webhook surfaces.

---

## 2026-09-24 (cont. 8) — B2B platform: agencies, dashboards, credits, and a security hardening pass

Pivoted the product to B2B: travel agencies and companies can now register,
embed the AI planner on their own website, and run their business through
two new dashboards, on top of the existing chat planner (unchanged for
direct/platform-site use). See the new **B2B platform** section in
`README.md` for the full user-facing tour (lifecycle, URLs, config, API).

**Backend** (`app/platform/`): `security.py` (scrypt passwords, HS256 JWT),
`deps.py` (auth dependencies, role checks, widget tenancy via
`X-Agency-Key`/`X-Visitor-Id`, rate limiting), `repo.py` (all platform SQL —
agencies/users/plans/credits/invoices/packages/events/leads),
`analytics.py` (dashboard aggregates), `seed.py` (default pricing plans +
bootstrap super admin), `schemas.py`, and four routers (`auth`, `agency`,
`admin`, `public`). New tables in `schema.sql`: `plans`, `agencies`,
`users`, `credit_transactions`, `invoices`, `packages`, `activity_events`,
plus tenant columns on `threads`/`leads`. Existing chat endpoints
(`app/routers/chat.py`, `app/agents/runner.py`, `app/db/repository.py`)
were extended — not replaced — to scope threads by visitor+agency, charge
credits per AI trip search and per plan download, and record analytics
events; the legacy `/plan-trip` + MCP tools are untouched (`main.py`
excludes the new platform routes from MCP's tool list).

**Frontend**: a shared dashboard/portal UI kit (`components/ui/*` —
buttons, fields, cards, tables, modals, toasts, hand-rolled SVG charts with
no chart library dependency), a typed API client (`lib/b2bApi.ts`)
covering every platform endpoint, `PortalShell`/`TenantProvider` (agency
branding + header tabs on every traveler-facing page) and `DashboardShell`
(auth-guarded sidebar shell for `/agency/*` and `/admin/*`). New pages:
the portal's Flights/Hotels/Packages tabs and a `?q=` hand-off from them
into the chat planner; `/for-agencies` (B2B landing + pricing), `/login`,
`/signup`; the full agency dashboard (overview, visitors, leads, packages,
billing & credits, embed & branding, team); the full super-admin dashboard
(overview, agencies, package requests, invoices, plans). `public/embed.js`
is a dependency-free floating "Plan with AI" launcher agencies drop onto
their own site with one `<script>` tag.

**Build process note**: the frontend pages were built by six parallel
subagents plus an integration/verification agent, orchestrated via a
Workflow script. All seven agent calls hit the session's token limit mid-run
and reported as failed — but the six page-building agents had already
finished writing their files to disk before erroring on their final
structured-output call, so nothing was actually lost; only the
integration/verification agent produced no output at all. Recovered by
verifying directly: `tsc --noEmit` and `eslint` came back completely clean
across the whole frontend, and every one of the 20 routes loaded
successfully — except `/agency/team`, whose supporting components had been
written but whose `page.tsx` itself was never reached before the limit hit.
Wrote that one page by hand, matching the sibling pages' established
pattern (`useDashboard()`, `useApi`/`useMutation`, the `ConfirmModal`
helper), and reconfirmed clean `tsc`/`eslint`/route-load afterward.

**Adversarial security review**: ran a 5-lens review (security,
credits/billing correctness, SQL/analytics, API contract, chat-planner
regressions) with every finding independently verified by a skeptic agent
before being trusted. The security and money lenses completed fully — 16
findings survived verification (3 high, 5 medium, 8 low); the SQL,
contract, and chat-regression lenses did not get to run before hitting the
same session token limit, so those angles are **still unreviewed** and
worth a follow-up pass. Findings and fixes:

- **High — cross-tenant session hijack via visitor id. Fixed.** An
  agency's dashboard (`/api/agency/visitors`, activity feeds) returned
  travelers' raw `X-Visitor-Id` values, which double as the *sole*
  credential `_require_thread` accepts for reading/continuing/deleting a
  thread and billing against it. Any agency (or its agents) could copy a
  visitor id off their own dashboard and replay it — with no key, or with
  a *different* agency's public key — to read that traveler's private
  itineraries and conversations on the platform site or on another
  tenant's widget, spend that other tenant's credits, and delete their
  threads. Proved live against the running server. Fixed with a new
  `security.visitor_ref(agency_id, visitor_id)` — an HMAC-SHA256 pseudonym
  (truncated to 24 hex chars), salted per agency so the *same* browser gets
  an unlinkable, different-looking ref for every agency it touches (the
  actual property that closes the replay, not just obscuring the value).
  `activity_events.visitor_id` was dropped and replaced with
  `visitor_ref`; `threads.visitor_ref` was added alongside the existing
  (unchanged, still-raw, still auth-critical) `threads.visitor_id`, purely
  so analytics can join threads↔events by the safe value. Every
  `analytics.py` query, `repo.record_event`/`record_billable_event`, and
  `repo.list_recent_events` now write/read `visitor_ref`; the JSON key
  returned to the dashboard stays `"visitor_id"` (just aliased in SQL) so
  the frontend needed **zero changes** — confirmed every frontend usage
  was already purely opaque (grouping key, truncated display label, a
  path-param/query-param round-trip), never anything requiring the real
  value. `_require_thread`, thread creation/listing, and lead-ownership
  checks are untouched — they still correctly use the raw
  `threads.visitor_id`, which is the actual browser-held secret and is
  never returned by any API response. Verified live with a script that
  reproduces the exact original attack (an agency's own dashboard visitor
  id replayed against a *different* agency's widget and the direct site)
  and confirms it now 404s, while the true raw id still legitimately works
  on its own thread and the dashboard's opaque ref still works correctly
  for its real purpose (listing, detail lookup, cross-agency isolation).
  Also added `tests/test_platform.py::test_visitor_ref_is_stable_and_unlinkable_across_agencies`.
  (Hit one unrelated snag applying this: the schema migration briefly
  blocked on a stale lock — traced to an open pgAdmin session that had
  browsed the affected table — which cleared on its own; the app's own
  wedged connection needed the dev server restarted afterward. Not a code
  issue, just a note for next time a `DROP COLUMN`/`ALTER TABLE` hangs on
  this box: check `pg_locks` before assuming the app is broken.)
- **High — unlimited free re-searches via "revise".** Approving a
  human-in-the-loop revision (`decision: "revise"`) routed back through
  `extract_details` — which can trigger a brand-new weather/flights/hotels/
  itinerary run, the same paid work as a fresh message — without ever
  charging a credit, and reused the original `trip_search_id`, so a
  revised plan's download shared (and silently skipped) the original
  plan's download charge. Fixed: `runner.py` now charges
  `credit_cost_trip_search` on a revise exactly like a new message
  (blocking with the same friendly reply if the balance can't cover it,
  refunded if the run then fails), and gives each revise its own
  `trip_search_id` — threaded from the runner through `resume_value` into
  `approval.py`'s revise branch — so it's tracked and downloadable (and
  billed) independently. Graph-driven callers that don't go through the
  runner (the test suite) are unaffected: the new id is only present when
  the runner put it there.
- **High — lead contact info could be overwritten by anyone with an
  agency's (intentionally public) widget key.** `LeadRequest.trip_search_id`
  was optional; without it, `/api/leads` upserted purely by email/phone
  with no proof the caller had ever actually run that trip, so anyone
  could silently rewrite an existing customer's saved name/email/phone.
  Fixed: `trip_search_id` is now required and validated as an int, matched
  against the caller's *own* visitor/agency headers (404 otherwise); email
  is now validated as a real address and phone/name get length limits (was
  unvalidated free text) — mirrors the existing `EnquiryRequest` pattern in
  `app/platform/schemas.py`. Confirmed the two real frontend call sites
  (`ApprovalCard.tsx`, `MessageBubble.tsx`) always already pass a real
  `trip_search_id`, so this is not a behavior change for legitimate use.
- **Medium — package `PATCH` with an empty body was an IDOR.**
  `update_agency_package`'s "nothing to change" early return called the
  *unscoped* `get_package(package_id)` instead of an agency-scoped lookup,
  so `PATCH /api/agency/packages/{id}` with `{}` returned *any* agency's
  package by id. Fixed with a new `get_agency_package(agency_id, id)`
  helper used on that path (repo.py's three sibling update functions were
  checked and are all correctly scoped already).
- **Medium — login rate limiter didn't enforce under concurrency, and
  never bounded its own memory.** The check (`is_limited`) and the record
  (`hit`) were separate calls with `await`s (a DB lookup, a scrypt verify)
  in between, so a burst of concurrent requests could all pass the check
  before any of them registered — the expensive scrypt work ran for all of
  them regardless. Separately, the limiter's dict of per-key counters only
  self-prunes a key when *that exact key* is looked up again, so many
  distinct one-off keys (e.g. cycling emails from one IP) would accumulate
  forever. Fixed: a new `SlidingWindowLimiter.hit_and_check()` records and
  evaluates atomically in one synchronous call (no `await` can land in the
  middle), called unconditionally before any DB/CPU work in `login()`;
  added a coarser per-IP bucket (60/15min) alongside the existing
  per-`ip|email` one (10/15min) so cycling emails from one IP no longer
  bypasses the limit; and the limiter is now capped at 50,000 tracked keys
  via LRU eviction (`OrderedDict` + `move_to_end`/`popitem`).
- **Medium — resetting a password didn't revoke already-issued tokens.**
  JWTs are stateless with a 12h TTL; a stolen token kept working for up to
  12h after the very reset meant to invalidate it. Fixed the same way
  deactivation already worked: added `users.password_changed_at`, checked
  on every request in `get_current_user` against the token's `iat`. Took
  three iterations to get the comparison right — worth recording: (1) an
  initial 10s "clock skew" grace window defeated the fix for any reset
  happening within 10s of the login it should revoke; (2) removing the
  grace window broke *brand new* tokens (signup, or login right after a
  reset), because `password_changed_at` was stamped via SQL `now()`
  (Postgres's clock) while a token's `iat` comes from the app server's
  clock — any skew between them, even microseconds, could make a
  same-instant password-set look "later" than the token minted from it;
  (3) fixed properly by stamping `password_changed_at` from the *same* app
  clock as `iat` everywhere a password is set (`create_user`,
  `create_agency_with_owner`'s inline insert, `set_user_password`), then
  comparing both values **floored to whole seconds** (matching a JWT
  `iat`'s actual integer-second precision exactly) instead of using any
  magic-number grace window. Verified live: an old token stops working
  immediately after a reset, while a fresh post-reset login keeps working.
- **Low, fixed:** concurrent checkout clicks could create duplicate
  pending invoices for the same plan (the app-level "already pending?"
  check wasn't atomic with the insert) — closed with a DB-level partial
  unique index (`idx_invoices_one_pending_per_plan`) and graceful
  `UniqueViolationError` handling that returns the existing invoice
  instead of erroring. Dashboard "credits used" summed *every* negative
  ledger entry, including manual admin corrections that aren't feature
  usage — narrowed to the actual usage reasons. Agency admins could cancel
  invoices the *super admin* had issued directly (e.g. a custom platform
  fee) — invoices now carry a `source` (`agency` vs `admin`), and
  self-service cancellation is restricted to invoices the agency itself
  created via checkout.
- **Low, deferred (documented, not fixed this pass):** an agency admin can
  reactivate a team member the *super admin* specifically deactivated
  (needs a way to distinguish who deactivated whom); revenue/MRR/pending-
  invoice totals sum `amount_cents` across differently-`currency`'d
  invoices with no FX conversion (plans/invoices allow any currency
  string today — real fix needs either live FX-normalization at query time
  or a product decision to standardize on one currency); paying a
  subscription invoice for a *different* plan than the agency's current
  one relabels their already-paid period (bounded to the super admin's own
  manual mistake, since there's no payment gateway yet — needs an
  invoice-supersession model to fix properly); the flight/hotel search
  credit check can let a concurrent request through for free when the
  balance is nearly exhausted (already-documented, deliberate
  non-blocking-billing design for that specific low-stakes action, whose
  cost defaults to 0 credits anyway).

**Verification**: 68/68 backend unit tests pass (30 existing graph/
guardrail tests, 38 in `tests/test_platform.py` covering auth
primitives/tenancy/rate-limiting/CSV-injection/SQL-allowlisting/request
validation/visitor-ref unlinkability). Frontend `tsc --noEmit` and `eslint`
are clean across the whole app; all 20 routes load. A live end-to-end
smoke test against the real running server and Postgres (agency signup →
approval → widget threads → AI trip search → billed PDF download → lead
capture → package promotion → invoicing → team roles → analytics) passes;
a second, fix-specific live test proves each of the 14 checked
security/money fixes actually behaves correctly against the running
server; a third live test reproduces the original cross-tenant hijack
attack end-to-end and proves it's closed while legitimate dashboard use
still works (9/9). All throwaway data cleaned up afterward.

**Not done in this pass** — next follow-ups, roughly in priority order:
(1) the three review lenses that never ran (SQL/analytics correctness
against the live DB, the frontend API-contract vs. actual JSON shapes, and
chat-planner regressions from the tenancy changes) — none of their
prospective findings are known bugs, just unreviewed surface; (2) a
frontend-focused adversarial review pass (only the backend was reviewed
this session); (3) the 3 deferred low-severity findings above; (4) Stripe
(or similar) to replace the manual mark-invoice-paid flow.

---

## 2026-09-24 (cont. 6) — Weather forecast fills the layout gap instead of sitting below it

A screenshot showed an empty cell next to the "Budget" card, with the
weather forecast rendered as its own separate full-width section below
it instead. Root cause: `ItineraryView.tsx`'s info-card grid
(Getting there / Where to stay / Budget, parsed from the itinerary
markdown) is a 2-column grid — 3 items always leaves one gap in the last
row — while `ApprovalCard.tsx` rendered the *structured* weather data
(`WeatherSection`, a completely separate component reading `data.weather`
rather than parsed markdown) in its own block entirely outside that grid.

Fixed by giving `ItineraryView` a new `extraInfoCard` prop — a slot
rendered as one more cell in that same grid, so whatever's passed
naturally flows into the next empty cell instead of getting its own
full-width block. `ApprovalCard.tsx` now passes
`<WeatherSection result={data.weather} />` there and no longer renders it
separately. Also handles the (rare) unstructured-itinerary fallback case,
where there's no grid to join — weather still shows there, just stacked
below instead of gap-filling, since there's nothing to fill a gap in.

Also added, per the request: a visibly-styled horizontal scrollbar
(`.h-scroll-visible` in `globals.css`, using `scrollbar-color`/
`::-webkit-scrollbar`) on the weather forecast's day-card row, since
default OS scrollbars are often too thin or invisible (especially on
macOS) to make clear there's more to scroll to when the row overflows —
relevant both in its new narrower grid-cell home and wherever else
`WeatherSection` is shown.

Frontend `tsc`/`eslint`/`next build` clean.

With several same-destination trips in the sidebar (a few "Trip to Lahore"
entries from earlier live testing this session), there was no way to tell
them apart or know when each was last active. `ThreadSidebar.tsx`: each
row now shows a timestamp top-right of the title — time-only if today,
"Yesterday, 3:15 PM", or "Sep 20, 3:15 PM" further back — using
`updated_at`, which was already being fetched but never displayed. Also
added a defensive client-side sort by `updated_at` descending (the backend
already orders this way via `ORDER BY t.updated_at DESC` in
`repository.list_threads()`, so this is a belt-and-suspenders guarantee
against the list ever looking out of order, not a fix for a found bug).
Pure frontend change, no backend/API changes needed — `updated_at` was
already part of `ThreadSummary`. Verified the formatting logic (today/
yesterday/older/invalid-date cases) and the sort comparator directly;
frontend `tsc`/`eslint`/`next build` clean.

---

## 2026-09-24 (cont. 4) — Empty "Getting there" card fixed; instant flight/hotel re-pick

A screenshot showed the "Getting there" info card rendering completely
empty, and a garbled extra card with literal `**` asterisks visible in its
title.

**Root cause, traced precisely**: `lib/itinerary.ts`'s "standalone bold
line = pseudo-heading" heuristic (`BOLD_LINE_RE`) used `.+?` (matches
anything, including more `*` characters) for its capture group. A body
line with two separate bold spans — e.g. `**Flight:** AB 123, ... -
**USD 412.50**` — starts and ends with `**` too, so the regex matched
from the *first* `**` to the very *last* one, swallowing the entire line
as a bogus heading. That both emptied the section the line actually
belonged to ("Getting there") and spawned a garbled extra "other" card
from the leftover title text. A second, related case: a standalone bold
"punchline" at the end of a section (`**Estimated total: $965**`) was
*also* misread as a new heading, silently dropping it (and everything
after it) out of the Budget section.

**Fixed with two changes**, both verified against reconstructions of the
exact reported case plus a full regression sweep (11 checks: well-formed
itineraries, the plain-day fallback, bold-day headings, multi-bold-span
lines, standalone punchlines, table flattening) — all pass:
- `BOLD_LINE_RE`'s capture group excludes `*` (`[^*]+?` instead of `.+?`),
  so it can only ever match a line that's a single, genuine bold span end
  to end — a line with multiple bold spans simply fails to match at all
  and stays as ordinary body text, which is what it actually was.
- A bold-line match is now only trusted as a heading if it actually
  classifies as one of the itinerary's four real section types (day/
  getting-there/where-to-stay/budget) — a `#`-heading doesn't need this
  (unambiguous by construction), but an inferred bold-line one does, since
  a closing punchline classifies as "other" and now correctly stays put.
- Added a defensive fallback too: an `InfoCard` with a genuinely empty
  body now shows "No details provided." instead of rendering blank.

**Also added, per the request**: an "Edit" (pencil) button on the "Your
flight"/"Your hotel" cards in the approval review. Clicking it reopens
*every* originally-fetched option (not just the curated top-3 shortlist
shown during the first pick) and lets the traveler swap directly —
no re-search, no new search-agent run, just an instant itinerary redraft
around the new pick. New backend support: `app/agents/selection.py` gained
`label_all_flight_options`/`label_all_hotel_options` (labels every fetched
offer in original array order, so the frontend can reference one by plain
index) and `flight_offers_from_result`/`hotel_offers_from_result` (shared
extraction helpers, also now used by `select_flight`/`select_hotel`
instead of duplicating the same "offers or mock.offers" logic).
`app/agents/approval.py`'s `human_approval` gained a third resume shape —
`{"decision": "reselect", "domain": "flight"|"hotel", "index": N}` —
validated against the actual fetched-offer count (an out-of-range index
re-prompts with an error, same safety pattern as the existing approve/
revise validation loop) and routed straight to `itinerary_agent` (skipping
supervisor/the search agent entirely, since nothing needs re-fetching).
`graph.py`'s `approval` node destinations updated to include
`itinerary_agent`. Two new regression tests
(`test_approval_reselect_swaps_hotel_without_resatching`,
`test_approval_reselect_rejects_out_of_range_index`) — 30/30 backend tests
pass. Verified live: reselected a hotel that wasn't even in the original
3-option shortlist (Lahore Grand Plaza, index 2 of 4 fetched) — no
hotels_agent/select_hotel re-run, itinerary correctly regenerated
mentioning the new hotel and no longer the old one, flight price
unchanged throughout.

Frontend `tsc`/`eslint`/`next build` clean.

---

## 2026-09-24 (cont. 3) — Revise flow actually re-searches now; itinerary parsing hardened further

Two more real bugs from live usage.

**1. "Change / Edit" couldn't actually change the flight, hotel, or dates.**
Root-caused to two separate issues in the revise path:
- `human_approval`'s revise branch (`app/agents/approval.py`) routed
  straight to `"supervisor"`, skipping `extract_details` entirely — so a
  date change mentioned in the feedback ("actually make it Oct 5-10")
  never got parsed into `trip_request` at all.
- `supervisor.py` has a hard guard that never lets the model re-select a
  worker already in `completed_agents` (added earlier this session to stop
  infinite loops) — but by the time you reach approval, flights/hotels are
  *always* in there, so "give me a cheaper hotel" was unconditionally
  blocked regardless of what the feedback said.

Fixed by routing revise through `extract_details` (graph.py's `approval`
node destinations updated to match), and adding two things there:
`_dates_changed()` (mirrors the existing `_destination_changed()` — a
genuine date change invalidates weather/flights/hotels exactly like a
destination pivot does, so it gets the same full reset) and a keyword
heuristic (`_wants_fresh_worker`, deliberately not a second LLM call) that
clears just `flights_agent`/`hotels_agent` from `completed_agents` — plus
their stale result/selection — when the latest message combines a domain
word ("flight"/"hotel"/...) with a change word ("cheaper"/"different"/...).
Imprecise by design (a message mentioning both domains re-searches both,
even if only one was in question) but the failure mode is "one extra
search," not "silently does nothing," which is the actual bug. Added two
regression tests (`test_revise_with_cheaper_hotel_request_reselects_hotel_only`,
`test_revise_with_date_change_resets_all_gathered_data`) — 28/28 backend
tests pass. Verified live against the exact reported case: picked the
expensive "Top rated" hotel ($265), sent "Help me Update more cheap
Hotel" as a revise, and got a fresh `hotel_selection` interrupt with all 3
options again — picked the cheap one ($79), reached approval with the
flight correctly untouched ($249, unchanged) and the hotel updated.

**2. Itinerary sometimes rendered as one giant unstructured block.** Even
with the stricter prompt from two rounds ago, the model occasionally wrote
"Day 1: ..." as plain text with no `#`/`**` markup at all — which
`parseItinerary()`'s heading detection didn't catch, so the *entire*
itinerary (all days, "Getting there," "Where to stay," "Budget") fell into
one undivided "intro" section instead of separate day cards. Added a
fallback heading pattern (`lib/itinerary.ts`) for a plain-text line
starting with "Day N" (title text can follow, e.g. "Day 1: Arrival"), plus
the other three section markers when they're the *whole* line (stricter,
since "Getting there"/"Budget" are common enough words in ordinary prose
that requiring the full line keeps false positives low — verified a
"Budget travelers will love this stop" sentence correctly stays inline
instead of being misread as a section start). Verified against the exact
reported text (plain "Day 1"/"Day 2"/"Day 3" lines, no markup) — now
parses into 3 proper day sections plus Getting there/Where to stay/Budget,
and against a normal well-formed `##` itinerary (parses identically to
before, zero regression).

**Also added**: an estimated-budget highlight in the trip header banner
(`extractBudgetHighlight` — pulls the "total" line's currency amount out
of the itinerary's Budget section) per the request to make the header
"more understandable" — verified against real output, correctly extracted
"$565.00" from a "Total estimated cost: $565.00 USD" line.

Frontend `tsc`/`eslint`/`next build` clean; all 28 backend tests pass.

Four more requests from live usage of the previous round's features:

**1. Full flight/hotel cards in chat instead of "Selected: ..." text.**
Picking a flight/hotel from the selection cards used to just echo a plain
text confirmation bubble. `ChatWindow.tsx`'s `handleFlightSelect`/
`handleHotelSelect` now attach the full picked option as message metadata
(`selectedFlight`/`selectedHotel` — client-side-only enrichment, not
persisted by the backend with this shape, so it degrades to plain text
after a reload, which is an accepted trade-off); `MessageBubble.tsx` renders
the actual `SelectedFlightCard`/`SelectedHotelCard` when present.

**1b. Itinerary header redesigned.** The plain destination/dates pill row
at the top of `ItineraryView.tsx` is now a proper gradient hero banner
(brand-colored, "Your trip itinerary" eyebrow label, big destination
title, dates/duration/traveler count) — matches the PDF cover's framing
and makes it immediately clear what the block below it is.

**2. `<br>` tags no longer leak into the chat view.** The previous round
fixed this for the PDF only. Moved the table-flattening + `<br>`-to-newline
cleanup (`flattenStrayTables`, in `lib/itinerary.ts`) into `parseItinerary()`
itself as a preprocessing step, so both the PDF *and* the web
`ItineraryView` benefit — including its "not structured" fallback branch,
which previously rendered the raw, uncleaned markdown directly.
`pdf.ts`'s `stripMarkdown` now calls the shared function instead of
duplicating the logic.

**3. Recommendation agent after download.** New `app/agents/recommend.py`
— deliberately *not* a LangGraph node (it's triggered client-side after a
PDF download, not during the planning conversation, so a plain stateless
LLM call is the right shape). `get_place_recommendations(destination)`
suggests 4 real, related destinations with a one-line reason each, behind
a new `POST /api/recommendations` endpoint. On the frontend,
`ChatWindow.handleDownloaded()` fetches these right after a successful
download and appends a synthetic assistant message rendered by the new
`RecommendationsPanel.tsx`. Each recommendation has a "Plan this trip"
button — deliberately kept simple: it sends `"Plan a trip to {place}"` as
a normal chat message in the *same* thread rather than spinning up a new
one, relying on the destination-pivot-reset logic `extractor.py` already
has (and already had a regression test for) — "from our chat planner as
well" is satisfied without new thread-creation/prefill machinery.
Verified live: `/api/recommendations` for "Rome, Italy" returned Florence,
Naples, Assisi, and Siena with real, relevant reasons.

**4. Leads now persisted to Postgres, upserted by email/phone.** Previously
name/email/phone only lived in `localStorage`. New `leads` table
(`app/db/schema.sql`, plus an idempotent `ALTER TABLE trip_searches ADD
COLUMN IF NOT EXISTS lead_id` for databases that predate this column) and
`repository.upsert_lead()` — matches an existing lead by email **or**
phone (whichever hits) and updates it in place instead of inserting a
duplicate; a plain unique constraint can't express "match on either of two
optional columns," so this is done as an application-level query instead.
New `POST /api/leads` endpoint upserts and links the lead to a
`trip_search_id` when given one. `trip_search_id` is now threaded all the
way through — `approval.py`'s interrupt payload, `runner.py`'s final turn
response and persisted message metadata, `TurnResponse`/`ApprovalInterrupt`
schemas on both sides — so the frontend's lead-capture submit handlers
(`ApprovalCard`/`MessageBubble`) can pass it along. Verified live: upserted
the same lead 3 times (by email match, then by phone match) — one row
throughout, `id=1`, latest values won; linked a lead to a real
`trip_search_id` from an actual planning run and confirmed the FK via a
direct query.

All 26 backend tests still pass; frontend `tsc`/`eslint`/`next build`
clean. Ran a 4-dimension Workflow-based adversarial code review (backend
correctness, frontend React/state correctness, backend<->frontend contract
consistency, itinerary-cleanup regression risk) over this round's diff —
5 candidate findings, all 5 independently confirmed (2 of them were the
same bug found by two different reviewers), all fixed and re-verified:

1. **`upsert_lead` TOCTOU race** (`app/db/repository.py`) — the
   existence-check and the insert were two separate, unlocked round-trips;
   two overlapping submits for the same brand-new email/phone (a
   double-click, a client retry) could both see "no match" and both
   insert, silently splitting one person across two lead rows — no DB
   constraint could catch it, since "match on either of two optional
   columns" isn't expressible as a single `ON CONFLICT` target. Fixed with
   an in-process `asyncio.Lock` serializing the whole function — the same
   pattern `runner.py` already uses for per-thread_id serialization, and
   just as appropriate here since lead submissions are rare (one per PDF
   download click). Verified live: fired 8 truly concurrent submissions
   for the same new email — all 8 resolved to the same `lead_id`, and the
   table has exactly one row for that email afterward.
2. **`trip_search_id` missing from the live post-approval message**
   (`ChatWindow.tsx`'s `applyFinal`) — found independently by two
   reviewers. The itinerary message that appears immediately after
   approval (in the same session, before any reload) has its own
   "Download PDF" button (`MessageBubble`'s `isFinalItinerary` branch), but
   `applyFinal`'s "completed" branch never copied `final.trip_search_id`
   into that message's metadata — so downloading from *that* button
   silently upserted the lead but never linked it to the trip (requirement
   4, for a very reachable path: it's the itinerary you just approved). A
   page reload masked it, since the backend's own persisted copy of that
   message does include `trip_search_id` (only the live, same-session
   client-built one was missing it). Fixed: one added field.
3. **`flattenStrayTables()` had two real bugs**, both introduced by using
   multiline regexes with greedy `\s*` spanning `\n` instead of processing
   line-by-line:
   - The delimiter-row-removal regex left a blank line (two `\n`s) between
     the header and first data row; the row-flattening regex's `\s*$`/`^\s*`
     on the two adjacent matches each independently consumed one of those
     newlines, fusing the header directly onto the first data row with no
     separator (`"Activity9:00 AM"`) — every row after the first was fine,
     only the header/first-row boundary broke, which is exactly why it
     wasn't caught by eye in the earlier verification pass.
   - The row regex required *both* a leading and trailing `|`, so GFM's
     equally-valid outer-pipe-less table syntax (`Time | Activity` with no
     surrounding pipes) was left completely untouched — raw `|` characters
     still rendered, the exact bug this function exists to prevent.
   Rewritten to work line-by-line: a table block is now recognized by its
   real GFM signature (a row immediately followed by a delimiter row),
   which is both more robust (handles the outer-pipe-optional form) and
   safer (a heading/bullet/prose line that merely *contains* a `|` no
   longer risks misdetection, since it also needs a delimiter row right
   after it). Verified against both reported failure cases, a well-formed
   itinerary (confirmed byte-for-byte unchanged, including a bullet line
   with a literal `|` in it), and idempotency (`pdf.ts` calls it a second
   time on already-flattened text).

---

## 2026-09-24 (cont.) — Itinerary format fix, PDF hardening, lead capture, chat accordion

A screenshot showed the exported PDF rendering a raw, unparsed Markdown
table with literal `<br>` tags and a corrupted emoji heading (garbage
bytes like "Ø=ÜÅ") instead of day cards. Root cause: `itinerary_agent`'s
prompt only loosely asked for "a day-by-day plan" — sometimes the model
produced a single Markdown table for the whole trip instead of one
`## Day N` heading per day, which the frontend/PDF parser has no way to
split into individual days, and jsPDF's base font can't render an emoji
codepoint at all (it doesn't just drop it, it corrupts the surrounding
text).

**Fixed at the source** (`app/agents/itinerary.py`): the prompt now
mandates an exact structure — one `## Day N: <title>` heading per day
(never a table for the day breakdown), `## Getting there`/`## Where to
stay`/`## Budget` headings, plain ASCII/Latin punctuation, no emoji, no
`<br>`. Verified live against a real Groq call: 4/4 days got their own
heading, zero table rows, zero `<br>` tags.

**Hardened defensively anyway** (`lib/pdf.ts`, since a prompt is a request,
not a guarantee): `stripMarkdown()` now flattens a stray Markdown table
into readable `cell - cell - cell` text instead of raw pipes, and
`sanitizePdfText()` normalizes typographic Unicode the model still uses
despite the instruction (non-breaking hyphens, en/em dashes, curly quotes,
a right arrow → "->", narrow no-break spaces) to ASCII, then hard-drops
anything still outside printable ASCII/Latin-1 (catching emoji and
anything else jsPDF's WinAnsi-only font can't represent) — applied to
every text-emitting call in the PDF, including cover text and the
traveler's own name. Verified against both the exact reported bad input
and the real (typography-heavy but structurally correct) Groq output — both
render clean now.

**PDF itinerary section also got more "eye-catching"**: each day is now a
tinted background panel (`dayPanel()` — computes wrapped-text height
first, draws the fill, then layers the badge/title/body on top) instead of
just an accent bar, matching the "professional template" ask more
directly.

**Mandatory contact capture before download**: `LeadCaptureModal.tsx` (new)
collects name/email/phone — all required, validated (email format, phone
digit count) — before the PDF actually generates. Wired into both
`ApprovalCard`'s "Download PDF" and the standalone re-download button on a
finalized itinerary message. Replaces the earlier session's simpler
"traveler name" field (`lib/leadInfo.ts` supersedes `lib/travelerName.ts`,
which is removed) — still stored client-side only (`localStorage`), no
backend/accounts.

**Chat itinerary redesigned as a single-open accordion** (`ItineraryView.tsx`,
substantially rewritten): days are now connected by a dotted vertical line
(a timeline, badge-to-badge) and only one day's content is expanded at a
time — opening Day 2 closes Day 1. Each expanded day gets an "Edit this
day" action: a handful of quick one-click suggestion chips ("make this day
more relaxed", "add more culture", etc.) plus a free-text field, either of
which sends a targeted revision request. In `ApprovalCard` (itinerary not
yet finalized) this reuses the existing, already-tested revise/interrupt
flow directly; on an already-finalized itinerary message it sends a new
chat turn phrased to match the same revision-detection the backend already
uses. Scoped deliberately: the "options recommended by AI" are a small
curated set of generic prompts rather than a new backend call that
generates day-specific alternatives — the actual AI reasoning still
happens where the instruction is applied (the itinerary rewrite), just the
menu of one-click phrasings is fixed rather than dynamically generated.

**Weather**: unrelated to the PDF bug but same session — was already fixed
in the previous entry (nearest-days preview instead of a dead-end
message); re-verified still correct here.

All 26 backend tests still pass; frontend `tsc`/`eslint`/`next build`
clean; new behavior verified live against a real Groq call and by
rendering actual PDFs (read back and visually inspected) for the reported
bad case, a deliberately-adversarial case, and real captured model output.

---

## 2026-09-24 — Rebrand, human-style logo, weather fallback, PDF redesign

Four more requests from live usage, all shipped together:

- **Weather "too far out" message replaced with real data.** Instead of a
  dead-end note when travel dates are beyond Open-Meteo's ~15-day horizon,
  `get_weather_forecast()` (`app/tools/weather.py`) now fetches and returns
  the nearest 5 upcoming days as a labeled `"preview"` (`preview: true` +
  an explanatory note), so there's always something useful to show instead
  of nothing. `WeatherResult`'s frontend type/`WeatherSection` (`ResultCards.tsx`)
  picks up `preview` and retitles the card "Nearest forecast preview".
  Verified live against the exact reported case (Rome, dates ~17 days out)
  — 5 real days of data returned, no dead end.
- **Rebrand to "Plan To Travel"** — every user-facing "Voyager AI"
  reference updated: page metadata/title (`layout.tsx`), the header logo
  wordmark, the `/quick` legacy page's hero/footer copy, the README title,
  and the Nominatim User-Agent string (`app/tools/geocode.py`, not
  user-facing but kept consistent).
- **New "human-made" logo** (`components/Logo.tsx` + `app/icon.svg`) —
  replaced the previous geometric paper-plane-in-a-square badge with a
  warmer, organic mark: a soft irregular blob (not a perfect circle/square),
  a hand-placed map pin tilted off-axis, a dotted footprint trail leading
  up to it (a personal journey, not just a location marker), and a small
  sparkle accent. Colors still theme-aware via CSS custom properties in the
  live component; the static favicon uses fixed hex equivalents.
- **PDF redesign** (`lib/pdf.ts`, substantially rewritten) — "maximum
  images" was scoped (with the user's confirmation) to a rich vector-icon
  and lining treatment rather than embedded network photos, to keep every
  export reliable and dependency-free:
  - Vector icon badges (plane, building, calendar-ish itinerary mark,
    condition-differentiated weather glyphs — sun with rays, puffy cloud,
    rain/snow/storm variants) drawn with jsPDF's primitive shape API
    (`circle`/`triangle`/`roundedRect`/`line`), no raster assets.
  - A recurring "lining" motif: a colored accent bar down the left of every
    flight/hotel card and itinerary section/day (`withAccentBar`), bordered
    day-cards for the weather forecast, a colored rule under every section
    header, and a footer rule + page numbers on every page.
  - Colored "Cheapest"/"Fastest"/"Top rated" pill badges on flight/hotel
    entries (mirroring the in-app selection cards), and a 5-dot rating
    meter for hotels (not a star glyph — the base PDF fonts don't reliably
    support one).
  - A cover band with a small drawn logo mark, the trip title/dates, and —
    new — an optional **"Prepared for {name}"** line.
  - Flight departure times now formatted (`Oct 10, 2:45 PM`) instead of
    raw ISO strings.
  - Verified by rendering an actual PDF standalone (via `tsx`, bypassing
    the browser) and visually reading it back — confirmed no runtime
    errors and a correctly laid-out multi-section document.
- **"Add user"**, clarified with the user as light personalization (no
  accounts): a `travelerName` field, entered once in `ApprovalCard` (or
  reused from whatever was last entered, for the standalone re-download
  button on a past itinerary message), persisted to `localStorage`
  (`lib/travelerName.ts`) and passed through to `downloadTripPdf` as the
  cover's "Prepared for" line.

All 26 backend tests still pass; frontend `tsc`/`eslint`/`next build` clean.

---

## 2026-09-23 (cont. 3) — Sequential flight/hotel selection + weather tool-call hardening

Two more issues from live usage: the "still getting a 400" report turned out
to be stale data cached in an existing thread from *before* the previous
fix (confirmed by timestamp — the thread's weather was fetched at 12:34pm,
the fix landed at 4:43pm); new threads were already unaffected. Separately,
live testing while verifying this surfaced a real, previously-unknown bug:
the weather worker's tool-calling LLM occasionally garbled the `start_date`/
`end_date` strings it passed to `get_weather_tool` (e.g. a corrupted
`"2024-07\xa0\xa0??"`), which Groq's own function-calling validation
rejects with a 400 before our code even runs — silently leaving weather
empty. Fixed by making `weather_agent`'s system prompt (`app/agents/
workers.py`) hand the LLM the exact date strings with an explicit
"copy verbatim, don't reformat" instruction, instead of asking it to
restate "the date range" itself. Verified live across several fresh runs
post-fix: zero tool-call failures, real forecast data returned.

**Feature: sequential flight → hotel → itinerary selection.** Previously
the supervisor gathered all data automatically and only asked for human
input once, at the end (approve/revise the finished itinerary). Now, if a
data-gathering step turns up more than one real option, the graph pauses
and asks the traveler to pick before moving on — exactly the "select one,
then move to the next" flow requested:

- New `app/agents/selection.py`: `select_flight`/`select_hotel` — two more
  `interrupt()`-based human-in-the-loop nodes (same pattern as `clarify.py`/
  `approval.py`). Each ranks up to 3 options, always guaranteeing the
  cheapest is included, plus the fastest flight / top-rated hotel (by
  Amadeus's star-rating field when present) — each tagged with `labels`
  (`"Cheapest"`, `"Fastest"`, `"Top rated"`) the UI renders as badges. If
  there's 0 or 1 option, it auto-picks and continues without interrupting —
  nothing to actually choose. An invalid resume (bad `option_id`) re-prompts
  rather than silently accepting garbage, mirroring `approval.py`'s existing
  safety pattern.
- `app/agents/workers.py`: `flights_agent`/`hotels_agent` now hand off to
  `select_flight`/`select_hotel` (not straight back to `supervisor`) —
  the supervisor still freely decides *when* to run each agent (or whether
  to at all), but once it does, a selection step is mandatory before
  anything downstream sees that data.
- `app/agents/itinerary.py`: the drafting prompt is now grounded in the
  traveler's actual `selected_flight`/`selected_hotel` (falling back to the
  raw multi-offer results only if nothing was ever selected), and
  explicitly told to write "Getting there"/"Where to stay" around that one
  choice, not a list of alternatives.
- `app/tools/flights.py`/`hotels.py`: expanded the mock fallback data (used
  automatically whenever `AMADEUS_API_KEY` is unset, which is this
  deployment's actual state) from 1–2 static options to 3–4 with genuinely
  different price/speed/rating tradeoffs, so the selection UI has something
  real to demonstrate. Also passes through Amadeus's `rating` field for
  real hotel data when present.
- `app/agents/state.py`: added `selected_flight`/`selected_hotel` to
  `AgentState`; reset on a genuine destination pivot in `extractor.py`
  alongside the other gathered-data fields.
- `app/agents/runner.py`: `_data_payload` now includes the selections (so
  the frontend/PDF can show "Your flight"/"Your hotel" instead of the full
  shortlist after the fact); resume handling recognizes the new
  `{option_id, label}` resume shape for the persisted chat-log text.
- Frontend: `FlightSelectionCard.tsx`/`HotelSelectionCard.tsx` (new) render
  the ranked shortlist as selectable cards with badges (star rating shown
  for hotels); `SelectedFlightCard`/`SelectedHotelCard` (in `ResultCards.tsx`)
  show the confirmed pick everywhere afterward (approval screen, the final
  chat message, the exported PDF) instead of the full list. `ChatWindow.tsx`
  wires the two new interrupt types the same way `clarify`/`approval`
  already work.
- Tests: `tests/conftest.py` got an overridable fake flights/hotels result
  (`FlightsOverride`/`HotelsOverride`) so a test can opt into multi-offer
  data without touching the default single-offer fixtures every other test
  relies on (which is also *why* every pre-existing test kept passing
  unmodified — one offer auto-selects, no new interrupt in their path).
  Added 3 new tests in `test_graph.py` covering: auto-select-without-
  interrupt on the default single-offer data, the full multi-offer
  select-flight-then-select-hotel-then-approval sequence (asserting the
  right offer gets labeled "Cheapest"/"Fastest"/"Top rated"), and rejection
  of an invalid `option_id` with a re-prompt. 26/26 tests passing.
- Verified live end-to-end against real Postgres + real Groq + the mock
  travel data: flight_selection interrupt (3 labeled options) → resume →
  hotel_selection interrupt (3 labeled options, star ratings) → resume →
  approval interrupt, with the drafted itinerary correctly citing the
  *specific* flight/hotel that was picked (not a generic summary of all
  options).

---

## 2026-09-23 (cont. 2) — Weather date-range fix + full UI redesign

Two requests from live usage: the weather forecast was surfacing a raw
Open-Meteo 400 error whenever travel dates fell outside its ~15-day
forecast horizon (common — most trips are planned more than 2 weeks out),
and a full visual redesign of the chat product.

**Weather fix (`app/tools/weather.py`):** previously any date range outside
Open-Meteo's forecast window bubbled up as an unhandled `httpx.HTTPStatusError`
inside the worker's tool loop, shown to the user as a raw technical error in
the weather card. Now: dates entirely beyond the window return a friendly
note (no forecast, no error) instead of calling the API at all; dates
partially beyond it get the request clamped to the supported range with a
note explaining the rest of the trip is too far out to forecast yet; an
unexpected 4xx from the API itself is now caught and degrades to the same
friendly note rather than propagating. Verified live against the exact
failing case from the bug report (Rome, dates ~17 days out).

**UI redesign (frontend):**
- New color system in `globals.css` — a pink/magenta brand palette (Foodpanda-
  inspired: `#d6136c` light / `#ff2e88` dark) replacing the prior blue, with
  matching warm neutral backgrounds instead of cool slate. Both light and
  dark variants updated.
- New hand-drawn SVG logo (`components/Logo.tsx` + `app/icon.svg` favicon) —
  a paper-plane mark in a rounded gradient badge, original artwork (not
  based on any existing brand's actual logo).
- Dark/light mode toggle in the header (`components/ThemeToggle.tsx`),
  persisted to `localStorage`, applied via a blocking inline script in
  `layout.tsx` (`THEME_INIT_SCRIPT`) so there's no flash-of-wrong-theme on
  load. The toggle's own state sync from `document.documentElement.dataset`
  is a deliberate, commented exception to the "no setState in effects" lint
  rule — SSR genuinely can't know the persisted theme, so this has to
  resolve client-side after the init script has already applied it.
- Sidebar trip deletion: `DELETE /api/threads/{id}` (new endpoint, cascades
  to messages/trip_searches via existing FK, plus a best-effort
  `checkpointer.adelete_thread()` call to also clear the LangGraph
  checkpoint rows for that thread) wired to a hover-reveal trash icon per
  thread row with an inline (non-native-`confirm()`) confirmation step.
  Verified live: create → appears in list → delete → 404s → gone from list.
- Itinerary rendering overhaul: `lib/itinerary.ts` parses the LLM's
  markdown itinerary into day/flights/hotels/budget sections (best-effort,
  based on the heading structure the itinerary prompt already asks for),
  and `components/chat/ItineraryView.tsx` renders it as a proper template
  — a destination/dates ribbon, one card per day, and info cards for
  getting-there/where-to-stay/budget — falling back to plain markdown in a
  card if the draft doesn't parse as day-structured (so an off-format LLM
  response never looks broken, just less fancy). Used both in the approval
  interrupt and for the final approved-itinerary chat message (the latter
  detected via a reliable backend signal — `metadata.data` is only ever set
  on that one message type, never on blocked/interrupted replies).
- Approval step relabeled: "Approve" → "Download PDF" (generates and
  downloads a PDF of the flights/hotels/weather/itinerary via `jspdf`,
  client-side, then still sends the `approve` decision — so it's the same
  finalization action, just paired with a tangible takeaway) and "Request
  changes" → "Change / Edit" (same revise flow, relabeled). The finalized
  itinerary message in the chat also got its own standalone "Download PDF"
  button for re-downloading after the fact.

All 23 backend tests still pass unchanged; frontend `tsc --noEmit`, `eslint`,
and `next build` all clean.

---

## 2026-09-23 — LangGraph multi-agent rebuild

Rebuilt the trip planner around a LangGraph supervisor architecture,
replacing the single Claude tool-loop with a multi-agent, session-aware
chat product. Kept the original free-API tool clients (`app/tools/`) and
the legacy `/plan-trip` endpoint unchanged.

**What was added:**
- LangGraph `StateGraph` with `Command(goto=...)`-based routing: a
  supervisor (real LLM routing decision, not hardcoded) dispatches to
  `weather_agent` / `flights_agent` / `hotels_agent` / `itinerary_agent`.
- Two human-in-the-loop `interrupt()` points: clarify missing trip details,
  and approve/revise the drafted itinerary.
- Custom guardrails (input: jailbreak/off-topic/PII/length; output:
  structural + best-effort price-grounding) — deliberately lightweight and
  dependency-free rather than the `guardrails-ai` package, to avoid its
  heavy dependency tree and hub-auth requirements.
- Groq (`openai/gpt-oss-120b`, free tier) as the default LLM via
  `langchain-groq`, with OpenAI as a one-env-var swap.
- PostgreSQL for two things: the LangGraph checkpointer (per-`thread_id`
  conversation + interrupt state, via `langgraph-checkpoint-postgres`) and
  the app's own `threads`/`messages`/`trip_searches` tables (via asyncpg,
  no ORM — see `app/db/`).
- A chat UI (`frontend/src/app/page.tsx` + `frontend/src/components/chat/`)
  replacing the form as the primary experience; the original form moved to
  `/quick`.
- `tests/` — pytest suite exercising the full graph (routing, both
  interrupts, the revise loop, the hop-limit safety net) with a fake LLM
  and stubbed tool calls, fully offline.

**Key bugs found and fixed during build/verification (see git history /
diffs for detail, not repeated here as they're already fixed):**
- Supervisor could re-select an already-completed worker forever if the
  LLM didn't perfectly follow the "don't repeat" instruction — added a
  deterministic override in `app/agents/supervisor.py` so the hop-limit
  isn't the only thing preventing infinite loops.
- `resolve_dates()` skipped backfilling `duration_days` when the user gave
  exact start/end dates — fixed in `app/agents/dates.py`.
- **Windows-specific:** psycopg's async mode (used by the Postgres
  checkpointer) can't run on Windows' default `ProactorEventLoop`.
  uvicorn 0.36+ hardcodes that loop for its built-in `--loop auto`/
  `--loop asyncio` choices on Windows regardless of the ambient asyncio
  event-loop policy — setting the policy in code has no effect. Fixed by
  adding `app/loop_factory.py`, a custom uvicorn loop factory
  (`--loop app.loop_factory:loop_factory`) that forces `SelectorEventLoop`.
  Not needed when running with `--reload` (its reload subprocess picks the
  compatible loop automatically) or on Linux/macOS (Docker/production).

---

## 2026-09-23 (cont.) — Full code review + live end-to-end verification

Got Postgres and a real Groq key working, then ran a 5-dimension automated
code review (graph correctness, security/guardrails, async/concurrency,
backend↔frontend contract consistency, frontend runtime) with independent
adversarial verification of every finding. 23/23 findings confirmed real;
fixed all of them. Then ran the *actual* app against live Postgres + live
Groq, which surfaced several more real bugs no amount of code review would
catch. Full list:

**From the code review (all fixed):**
- **Critical:** every plain follow-up message on an existing thread was
  silently re-seeding the whole LangGraph state via `new_state()`, wiping
  `trip_request`/gathered data/`completed_agents` back to blank — thread
  continuity didn't actually work past the first message. Fixed in
  `app/agents/runner.py`: only seed fresh state for a genuinely new thread
  (checked via `graph.aget_state`); continuations now send only
  `{"messages": [...], + per-turn bookkeeping resets}`, letting the
  checkpoint's real state persist and `extract_details`'s merge logic do
  its job. A genuine destination pivot (`app/agents/extractor.py`) still
  resets the gathering/drafting fields, since old-destination data
  shouldn't silently carry over to a new one.
- **Safety:** `human_approval` treated *any* resume payload that wasn't
  exactly `{"decision": "revise"}` as approval — a stale/malformed resume
  (e.g. two browser tabs on the same thread) could silently finalize a
  trip the user never saw. Fixed in `app/agents/approval.py`: now loops
  (via repeated `interrupt()` calls) until it gets an explicit
  `approve`/`revise`, re-prompting with an error otherwise.
- PII redaction was applied to the `messages` table but not to
  `trip_searches.query` (raw text stored) — fixed in `runner.py`.
- The resume path (clarify answers, revise feedback) completely bypassed
  `check_input`/PII redaction — jailbreak strings or unredacted PII could
  reach the LLM/DB once *any* interrupt was reached. Fixed: resume free
  text now goes through the same guardrail as regular messages.
- No per-`thread_id` serialization — two concurrent requests for the same
  thread could race on the same checkpoint. Added an in-process
  `asyncio.Lock` per thread_id in `runner.py` (single-process fix; a
  multi-instance deployment would need a Postgres advisory lock instead).
- Supervisor had a hard guard against re-picking a completed *worker* but
  none against picking `"approval"` before an itinerary draft exists —
  added the equivalent guard.
- `extractor._merge()` used a blanket "overwrite if not None" rule, which
  silently reset `adults`/`dates_assumed` to their schema defaults on any
  turn where the extraction pass didn't re-emit them (both fields had
  non-`None` defaults, so they never looked "unmentioned"). Fixed by
  giving the LLM-extraction output its own model (`ExtractedTripDetails`)
  with every field nullable and `dates_assumed` removed entirely (it's
  system-computed, never something to extract).
- `itinerary_agent` was the one LLM-calling node with no try/except —
  added one, falling back to a deterministic draft built straight from
  already-gathered data rather than losing that work.
- `init_graph()`/`lifespan()` leaked the Postgres pool/checkpointer
  connection on a partial startup failure — added try/except/finally.
- `POST /api/threads`'s `response_model` omitted `last_message_preview`
  that the frontend's TypeScript type claimed was always present — fixed
  by using the same `ThreadSummary` model as the list endpoint.
- `_ensure_database_exists`'s `CREATE DATABASE` used unescaped f-string
  interpolation of the db name — low severity (deployer-config-only, not
  reachable via HTTP input) but fixed with an identifier allow-list regex.
- Frontend: switching threads mid-stream let an abandoned turn's result
  land on the newly-opened thread (no cancellation, shared component
  state). Fixed by giving `<ChatWindow key={activeThreadId}>` in
  `page.tsx` (remounts per thread, so stale state can't leak across) plus
  a real `AbortController` wired through `chatApi.ts`'s `streamTurn` so
  an abandoned stream actually stops instead of continuing to burn
  LLM/API calls for a client that's moved on.
- Regression tests added for all of the above in `tests/test_graph.py`.

**From live end-to-end testing against real Postgres + real Groq (found
*after* the code review — these needed an actual running system):**
- **Groq deprecated `llama-3.3-70b-versatile`** on this account (404 —
  confirmed via `GET /v1/models`) sometime after this assistant's
  knowledge cutoff. Swapped the default to `openai/gpt-oss-120b` (an
  open-weight 120B model Groq hosts) — see `app/config.py`. If Groq's
  catalog moves on again, check `https://api.groq.com/openai/v1/models`.
- **`with_structured_output`'s default mode (tool-call forcing) is
  unreliable per-node, in *opposite* directions** — measured live, not
  guessed:
  - `extractor.py`'s prompt sometimes wants to respond conversationally
    (ask a clarifying question) rather than force a tool call →
    `function_calling` mode 400s ("model did not call a tool") ~50% of
    the time. Fixed by using `method="json_schema"` there (4/4 reliable).
  - `supervisor.py`'s prompt is a forced single-choice task with no
    "ask a question" escape valve → `json_schema` mode measured only 1/4
    reliable with the real prompt (the model echoed the JSON *schema*
    itself instead of an instance the other 3 times); `function_calling`
    was 5/5 reliable. Kept the `with_structured_output` default there.
  - Added `app/agents/llm_utils.py`'s `ainvoke_structured_with_retry`
    (one retry before falling back to the deterministic route) as
    additional hardening against transient flakes either way.
- Nominatim (OpenStreetMap geocoding) now actively **403s** the
  `example@example.com` placeholder contact that was in the User-Agent
  header (confirmed live: same request with no contact info at all
  succeeds) — fixed in `app/tools/geocode.py`.
- Open-Meteo's free forecast endpoint only covers ~15 days out from today
  (confirmed live: a 30-days-out request errors as "out of allowed
  range"), but `resolve_dates()`'s default lead time was 30 days — meaning
  weather silently failed for the *common* no-dates-given case. Reduced
  `DEFAULT_LEAD_DAYS` to 7 in `app/agents/dates.py`.

After all of the above, ran the full flow live end-to-end multiple times
(the "Plan for me a trip for 7 days to Japan" example, the clarify path,
the approval/revise path, guardrail blocking) and verified via direct DB
queries that threads/messages/trip_searches all persist correctly.

**Deliberately not built** (kept out of scope / avoided over-engineering):
- No Alembic migrations — `app/db/schema.sql` is applied idempotently
  (`CREATE TABLE IF NOT EXISTS`) on startup, which is sufficient at this
  scale; swap in Alembic if the schema needs versioned migrations later.
- No user auth/multi-tenancy — `thread_id` is the whole session model, as
  asked for. Adding real accounts would be a separate feature. **Known
  limitation, flagged by the code review:** anyone who obtains a
  `thread_id` (shared link, shared machine, log/proxy access) can read or
  continue that conversation — there's no ownership check. UUID4
  `thread_id`s aren't practically guessable, but this is not the same
  guarantee real auth gives. Worth real auth before this handles anything
  sensitive or is exposed beyond trusted users.
- Docker Compose is provided (`docker-compose.yml`) but the backend image
  build wasn't fully verified end-to-end in this environment (slow network
  + a Docker Desktop hiccup mid-session) — the Dockerfile itself got
  through most of a real `pip install` cleanly before that, and the
  frontend image built successfully. Worth a real `docker compose up
  --build` run to confirm before relying on it.
