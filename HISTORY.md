# Project History

A running log of major decisions and milestones for this repo — kept in
version control so it survives machine/session resets, unlike chat
history. Newest entries at the top.

---

## 2026-11-08 — Branches: dev-rubeel, staging, production; master mirrors production

New model: work on **`dev-rubeel`** (CI only), merge it into **`staging`** to deploy staging, merge staging into **`production`** to deploy production (behind the "Required reviewers" approval on the GitHub `production` environment), then fast-forward **`master`** to production so master is always the production codebase. Nothing deploys from `master` or `dev-rubeel`. Production used to deploy from a `v*` tag and staging from `master`; both triggers are gone.

`deploy.yml` now starts on a push to `staging` or `production` and calls `ci.yml` (made reusable with `workflow_call`) before deploying, so the checks run on exactly the commit being deployed. It no longer uses an "after CI" trigger because GitHub reads that only from the default branch, which would have meant a change to the deploy file reached staging only after the next release to `master`. A manual Deploy run still redeploys either environment without CI, for rollbacks. `ci.yml` also runs on pushes to `master` and `dev-*` and on pull requests.

`deploy/deploy.sh` rolled back to the shared server checkout's HEAD, which can be the OTHER environment's commit (staging and production share one checkout), so a failed production deploy could have rolled production back to staging's commit. It now rolls back to the environment's own last healthy commit (`.deployed_<name>`), falling back to HEAD only on a first deploy.

Not done on purpose: the `production` branch is not created yet. Create it only once `production.env` exists on the server.

---

## 2026-11-08 — Main website shows only its own fee; "Super Admin dashboard" button in the main agency's header

**Main website rates.** The main agency's dashboard ("Earnings & fees" / "Your rates") showed the global agency markup (1 %) as "your markup", and showed the agency platform-fee rate instead of the rate the main website really charges (the separate `direct_markup` rule; both happen to be 3 % today). Pricing itself was already right (checked: the quote, every way the agency can be loaded, and the stored main-site booking: markup 0, 3 % fee only), so this was a display fault. `commission_policy.agency_view` and `agency_fee_config` now report 0 % markup and the direct rate for the platform-owned agency (`is_main_site: true`), and the rates card and the notice on that page say so and hide the markup row. A markup set for "every agency" still applies to every independent agency and never to the main website.

**Super Admin dashboard button.** Inside the main agency's dashboard (the acting session) the header now has a **Super Admin dashboard** button (an icon-only version in the phone top bar) that ends the acting session and opens the admin console. The thin "Back to Super Admin" banner stays.

Tests: `test_the_main_agencys_own_rates_never_show_an_agency_markup`; `test_an_agency_traveller_pays_the_fee_and_the_default_agency_markup_is_zero` now reads the global markup in force instead of assuming 0 % (it failed on a database where a global markup had been set).

---

## 2026-11-08 — Pricing fix: staff pricing now holds on every route, and the flight list shows the customer price

Found while testing "Book for a customer": the flight search list showed the airline's raw price while fare options and checkout showed the customer price (supplier + markup + platform fee). Flight search results now carry `customer_price` like fare options and hotels do.

The bigger problem: seven steps in `routers/public.py` (price-change check, hold, checkout recording, fare options, flight booking, hotel list, hotel booking) rebuilt the agency from the database with `repo.get_agency(ctx.agency_id)`, which discarded the staff marker the request carries. With an agency markup above 0 %, that agency's own signed-in staff were charged the markup anyway and their bookings were never recorded as staff bookings. It stayed hidden because the test agency's markup was 0 %, and because the earlier tests called the quote function directly instead of the routes. All of them now go through `_priced_agency(ctx)`. The marker is still only ever set by `deps.get_widget_context` from a verified sign-in.

`tests/test_pricing_end_to_end_db.py` now checks the real HTTP routes with Duffel faked: a 5 % markup and the 3 % fee on 1,000.00 give 1,080.00 for a traveller on the agency site, 1,030.00 for that agency's staff, the main site's own fee-only price for the main site, and no discount for another agency's staff or a staff login on the main site, with the same total at the search list, fare options and hotel list. A guard test fails if a pricing step goes back to a bare agency lookup. Also fixed an order-dependent test (`test_an_email_that_fails_to_send_is_retried_by_the_next_sweep` failed "the first attempt overall" instead of each agency's first).

Duffel's test mode returns a different price on each fresh request for the same flight (measured 169.61, 174.98, 164.99), so in test mode the list and the next step can still differ slightly; live fares do not behave like that, and a price that moves before booking already returns the "price changed, confirm the new price" step.

---

## 2026-11-08 — "Book for a customer" for agency staff

Agency admins and agents now have **Book for a customer** in the dashboard (Customers section; hidden for the main Plan To Travel agency, which has no markup to waive). They enter the customer's name, e-mail and optional phone once and open flight or hotel search on their agency's own planner. The booking forms start with that customer's details so the booking, receipt and one-time-code e-mails go to the customer, and a bar across the top of every planner page says whose booking it is ("airline/hotel price + platform fee, no agency markup") with Change customer and Done. The bookings list marks these with a **Staff** badge (the detail drawer already said who booked).

Nothing about the price moved to the browser: the discount is still decided by the server from the staff sign-in (an active admin or agent of the agency whose site it is; see `deps._agency_staff_member` and `booking_pricing.quote_for_agency`). The customer's details live in `sessionStorage` (`lib/staffBooking.ts`), separate from the long-lived `leadInfo`, so they end with the tab or on sign-out and are never saved for the next person; while it is active `setStoredLeadInfo` does nothing. Limits: it works on the platform-hosted planner (`?agy=slug`) only, not on an agency's own site with the embedded widget (the dashboard sign-in lives on our domain), and only while the staff member is signed in in that tab. English and Arabic strings added.

---

## 2026-11-08 — Security hardening pass: patched dependencies, two-step sign-in, tighter e-mail abuse limits, professional e-mails

**Dependencies.** `npm audit` found 2 critical and 2 high issues in what ships: Next.js 16.3.6 (unauthenticated RCE and SSRF through image optimisation, cache poisoning, a Server Actions DoS), DOMPurify (DOM XSS), sharp and source-map-js. Next.js is now pinned at 16.4.5 (and `eslint-config-next` with it) and the rest patched: `npm audit --omit=dev` reports 0. What remains is one moderate dev-only ESLint-tooling advisory (minimatch), never shipped; its automatic fix is a downgrade, so it was left. `pip-audit -r requirements.txt` found no known vulnerabilities.

**Two-step sign-in (TOTP).** Optional for every dashboard user, offered in Settings (authenticator-app key, 8 single-use recovery codes). With it on, the password alone returns a 5-minute challenge token that opens nothing but the code check (`/api/auth/mfa/verify-login`). The secret is Fernet-encrypted; each code works once (the last accepted 30-second step is stored, compare-and-swap); recovery codes are stored only as HMACs; five wrong codes lock the check for ten minutes, counted in the database (so it holds across instances) and only for failures, so normal use is never locked. Turning it on needs the password; turning it off or making new codes needs the password and a current code, so a stolen session cannot weaken it. No new dependency (RFC 6238 on `hmac`), checked against the RFC's test vectors. It is not forced on anyone, so nobody is locked out; to recover a Super Admin who lost both phone and codes, delete their row in `user_mfa`.

**Sessions.** A token that carries a `typ` (customer pass, two-factor challenge) is refused by the dashboard token decoder whatever it contains. New "Sign out on all devices" (`/api/auth/sessions/revoke-all`) ends every earlier token of the user, using the same `iat` check a password change uses.

**"Email plan" abuse.** The hourly limit was keyed on a client-chosen visitor id, so anyone could rotate it and use the button to mail strangers with their own PDF from our domain. Added limits that do not depend on it: 3 per recipient per day, 10 per IP per hour, 500 a day for the whole site (shared through Redis when configured).

**Encryption key rotation.** `WHATSAPP_TOKEN_ENCRYPTION_KEY` may list several comma-separated keys (newest first): the first encrypts, all decrypt. There is no bulk re-encrypt tool yet, so keep the old key listed until stored values were rewritten.

**`/.well-known/security.txt`** with the reporting address (admin@plantotravel.co).

**E-mails.** The four e-mails that still went out as bare text (admin "Booking paid" and the other booking events, payment dispute, Contact Us, price-alert confirmation) now use the same branded layout, with an exact reason line, a primary button and escaped input. The traveller's payment receipt now leads with "Manage my booking" (the one-time-code portal) and keeps the invoice link as a second button.

Not done, and why: moving the dashboard token from `localStorage` to an `HttpOnly` cookie and a strict script CSP are both larger changes with breakage risk (CSRF handling, Next.js nonces) and remain open; the WebSocket still carries its token in the query string (a one-time ticket is the fix); the rate limiters are per process unless `REDIS_URL` is set; MFA is not enforced for the Super Admin (it is strongly recommended in Settings).

---

## 2026-11-08 — Manage my booking (phase 1): pricing v5, one-time-code access, customer flight cancellation

**Pricing model v5 (replaces last week's "the agency owes the fee").** The traveller pays supplier price + the agency's markup + Plan To Travel's platform fee. The markup is set per agency and product by the Super Admin (policy model `agency_markup`, default 0 %) and is the agency's earning, paid out through the existing settlements; the platform fee (model `platform_fee`, default 3 %) is Plan To Travel's revenue; a direct main-site booking carries the platform fee and no agency (`direct_markup` rate). Bookings snapshot both (`agency_commission_*`, `platform_commission_*`, `calc_version = 5`); ledger kinds are `agency_markup` (beneficiary agency) and `traveller_platform_fee` (platform). Earlier bookings and kinds (legacy, v4 "fee owed") are kept and still readable.

**The platform fee is never refunded.** `pricing.cancellation_breakdown` is the one place that decides what comes back: the supplier's confirmed refund in full, the agency markup and tax in the same proportion, never the platform fee or a payment-processing fee, capped at what was paid less those two; bookings before v5 keep the old proportional rule. Worked examples are tests (agency 500 + 30 markup + 15 fee, supplier refunds 500: customer gets 530, 15 kept; direct 500 + 15 fee: customer gets 500). The ledger reverses the markup (not the fee) against what could be refunded; a booking cancelled by a refund is no longer "voided" (that is only for a supplier failure).

**Manage my booking (`/manage-booking`, `/api/public/manage/*`).** A customer proves ownership with reference + e-mail + a 6-digit one-time code (hashed with the server key, 10 minutes, five tries, newest only, one a minute per booking, rate-limited by IP and e-mail, the same answer for a booking that does not exist). The pass is a 60-minute token with its own type that no dashboard route accepts, and every action re-checks that the booking's e-mail is the verified one. It works on the main site and every agency site (the booking, not the site, decides). Customer view: list with filters, details, price breakdown, refund history, actions. Flight cancellation: read the live Duffel order (`get_order`, available actions), ask for the cancellation quote, show the exact breakdown with a countdown, and only on the customer's confirmation of that same quote cancel with the airline once and refund the original payment, through the existing refund pipeline (`open_self_service_request` / `run_self_service_cancellation`) so one open request per payment, compare-and-swap statuses, provider idempotency and `decide(retry)` all still apply. A definite airline refusal undoes it; an uncertain answer (timeout, 202, no confirmation) is never retried: the order is re-read, and if still unclear the case is held for a person (bell alert), the customer is told we are confirming. Supplier success + payment-refund failure keeps the cancellation and is recoverable by the admin retry without cancelling again. Hotels and tickets the airline will not cancel online become a request a person handles (it can never be approved without the supplier side confirmed), because no Duffel Stays booking API exists in this codebase yet.

**Agency staff booking for their own customer.** A booking placed by the agency's own signed-in staff, for a customer the agency has already charged, carries no agency markup: supplier price + the platform fee only. The server recognises it: the planner forwards the dashboard pass on flight and hotel calls (`staffPass` in `b2bApi.ts`), and `deps.get_widget_context` accepts it only for an active agency admin or agent whose agency is the one whose site is being used (not another agency's staff, a customer pass, the Super Admin, a deactivated user, or the main site, which has no agency). `quote_for_agency` then leaves the markup off, and the booking records `booked_by = 'agency_staff'` and who. A traveller on the same site still pays the markup, and the browser never decides the price.

Not in phase 1 (and why): flight changes (no Duffel order-change calls exist yet), airline schedule-change webhooks (there is no Duffel webhook endpoint or signature check), hotel changes, and an in-app support request form (the page shows the agency's own contact details). `get_order`, the quote and confirm calls follow Duffel's documented endpoints but were exercised only against fakes: they must be tried against Duffel's test mode before live use.

---

## 2026-11-07 — Super Admin notification bell

A request that needs the platform team used to be visible only by opening the right page (an agency asking for WhatsApp showed up on the overview, with no alert and, with mail unconfigured, no e-mail). Every such request now raises an alert recorded in `admin_notifications`, pushed at once to any open Super Admin dashboard over `/api/admin/notifications/ws` (same in-process channel as the agency one; room 0), and kept until the Super Admin crosses it out. The Super Admin header has a bell with a red count, a panel of what is waiting (title, detail, age, open, dismiss, dismiss all), a toast for each new arrival, a 30-second poll as a safety net, and tabs stay in step when one dismisses. The alert is raised from the same notifier functions that send the existing e-mail (`notify_whatsapp_setup_requested`, `notify_agency_signup`, `notify_package_submitted`, `notify_refund_requested`, `notify_admin_refund`, `notify_admin_booking` for failed / needs-a-person only, `notify_booking_fulfillment_failed`, `notify_admin_dispute`, `notify_demo_request`, `notify_contact_message`), before their `smtp_enabled` check, so the bell works without mail and the e-mail and the bell can never disagree. Events are idempotent by `ref_key` (a retried webhook or re-clicked button is one alert). Requests already pending when this shipped are added once at startup (`backfill_pending`); a dismissed alert is never revived. Opening an alert goes to the page that needs action but does not dismiss it, and handling the request does not remove it either: only the Super Admin's cross does. All admin e-mail goes to `admin@plantotravel.co`.

---

## 2026-11-07 — Planner fixes: phone delete, voice, add a skipped step, New trip, Email plan

Trip delete was invisible on phones (the bin only appeared on hover, and a phone has no hover): it is now always shown with a larger tap target. Voice typing used the browser's own speech recognition, which iPhones lack and Android Chrome mangles, so phones now record a short clip and `POST /api/public/transcribe` turns it into text (the same Groq Whisper helper WhatsApp voice notes use; clips are not stored, 5 MB and 20 per 10 minutes per visitor); desktop Chrome/Edge keep live recognition. Both paths share `useVoiceInput`, so the edit/change box has a microphone too, and the phone path explains an http page or a blocked microphone instead of failing silently. A skipped flight or hotel can now be added later: the plan shows an Add a flight / Add a hotel card that opens the same selectable list used to change a pick (the backend already supported the re-selection). A New trip button now sits at the end of the conversation, even mid-plan. Email plan builds the PDF in the browser and `POST /api/public/plans/{id}/email` sends it as an attachment from the agency's brand (the mail gateway gained attachments); it answers honestly if mail is not configured or sending failed. The PDF template gained the brand and contact details, a Trip at a glance panel, a Cost summary (only what was picked, skipped items marked, a total only when the currencies match), a proper footer, and currency symbols the built-in font cannot draw now print as their codes instead of disappearing.

---

## 2026-11-07 — Contact phone, fee settings on the agency page, wording sweep

The public contact phone is +92 308 5851040 (footer, Contact page, For agencies; override with `NEXT_PUBLIC_CONTACT_PHONE`), and every public, support and notification address is `admin@plantotravel.co` (the one mailbox for now; `info@` is no longer used anywhere). Each agency's Super Admin page has a Platform fee configuration card (rate per product, default or custom, who set it and when, what it owes). Booking details and tables show the platform fee and label the old agency/platform commission as legacy; refund, finance and main-agency wording no longer speaks of agency commissions. The Super Admin's e-mail and password were set to the same values on local and staging (the single super admin row was updated, not duplicated).

---

## 2026-11-07 — Agency commission replaced by a configurable platform fee

Business-model change: agencies no longer earn a commission from Plan To Travel. Each agency owes a **platform fee** (default 3 % of the supplier total, set per agency and per flight/hotel by Super Admin) on the bookings it makes, accrued in the existing earnings ledger as `kind = platform_fee` and never added to the traveller's price; direct bookings on the main website carry their own **direct markup** (default 3 %), which is platform revenue and independent of any agency fee. The rates live in `commission_policies`, now with a `model` column (`platform_fee` / `direct_markup` / `legacy`); every old policy row, ledger row, settlement and booking is kept as legacy history, never resolved for a new quote and never counted as platform revenue. Bookings gained `platform_fee_bps/minor/base_minor` snapshots (calc version 4). A refund reverses the fee in proportion, a booking the supplier fails or cancels has its fee taken back with a new row, a repeated webhook adds nothing, and an agency's payments are `platform_receipts` rows with an `agency_id`, so outstanding = charged - reversed - paid. New screens: agency Platform Fees & Charges (read-only, with a CSV statement) and Super Admin Platform fees (revenue by product, agency and month, defaults, per-model rate tables, record an agency payment). Decided with the owner: fee base = supplier total including taxes; refunds reverse the fee proportionally; direct bookings use a separate markup (default 3 %).

Not done, and why it matters: the owner chose that agencies pay their own suppliers and collect from their own travellers, but the platform still has one Duffel account and one payment provider, so agency bookings are still fulfilled and (in the sandbox) paid through the platform. Per-agency supplier funding, "paid by the agency" booking records, an agency-set customer markup, invoicing agencies for fees, and removing the old settlement payout screens are follow-up work. The Super Admin Finance page still shows the legacy settlement tools.

---

## 2026-11-07 — Contact Us page, info@ as the public address, Verona as the location

Added `/contact`: hero, what we do, who we work with, why Plan to Travel, a short agency section, contact details and a message form (EN/AR, in the sitemap, with its own title, description, canonical and social metadata). The form posts to `POST /api/public/contact`, which saves to `contact_messages` first and e-mails the team second (`email_status` records sent / failed / disabled), so a mail failure never loses a message; a hidden honeypot field and a 5-per-hour-per-IP limit guard it. Super Admin sees them under Growth, Contact messages (`GET /api/admin/contact-messages`). The public address is now `admin@plantotravel.co` (footer, contact sections, refund policy, notification recipient `DEMO_REQUEST_NOTIFY_EMAIL`), `admin@` stays internal, the location reads "Verona, Italy", and no phone number is shown unless `NEXT_PUBLIC_CONTACT_PHONE` is set (none was verified, so none is invented). The footer gained Contact us and Book a demo links. An empty `NEXT_PUBLIC_CONTACT_EMAIL` used to leave the footer's e-mail blank on staging (`??` does not treat "" as missing); it now falls back with `||`.

Not built yet: availability read from Google Calendar, double-booking protection, reschedule/cancel, the extra demo-lead fields and statuses, and reminder/follow-up e-mails. The existing demo flow still takes a requested time and creates the Meet event when Google Calendar is configured; staging has no Google Calendar credentials yet.

---

## 2026-11-03 — Forgot-password by e-mail, and exactly one super admin

Dashboard users can now reset a forgotten password themselves: `/forgot-password` asks for the e-mail, `POST /api/auth/forgot-password` sends a one-time link (30 minutes, single use, only a SHA-256 of the token is stored), and `/reset-password` sets the new password through `POST /api/auth/reset-password`. This replaces the "ask an administrator" sentence and the need to run a database script on the server. The endpoint always answers `{ok: true}` and does its work after the response, so neither the body nor the timing shows whether an account exists; one link per account per minute stops inbox flooding; a newer link retires the older one; resetting ends every existing session (same `password_changed_at` mechanism as a normal change). The reset page sends `no-referrer` and is `noindex`. Needs SMTP: with `SMTP_HOST` empty (staging today) nothing is sent and the server logs a warning.

The platform now has exactly one super admin, enforced three ways: `seed_super_admin` creates the env account only when no super admin exists (a different `SUPER_ADMIN_EMAIL` never adds a second one), the API can only create `agency_admin` / `agency_agent`, and a partial unique index `uniq_single_super_admin` makes the database refuse a second row (created only when the table already holds at most one, so a dirty environment still boots). Seven DB tests that each created their own super admin now borrow the existing one (`tests/super_admin_helper.py`). `SUPER_ADMIN_PASSWORD` only matters on the very first start and can be removed from the env file afterwards.

---

## 2026-10-26 — Deployment pack: staging + production on one VPS, CI and CD

Added `deploy/` (a per-environment Compose file, a Caddyfile for HTTPS, `deploy.sh` with health check and automatic rollback, `backup.sh`), GitHub Actions CI (tests, docs check, tsc, eslint, build) and CD (staging deploys after green CI; production only on a version tag after approval), and `docs/GO_LIVE_RUNBOOK.md`. The frontend Dockerfile now takes `NEXT_PUBLIC_SITE_URL` and the contact settings as build arguments, because Next.js bakes `NEXT_PUBLIC_*` into the build, so staging and production need separate builds. Chosen for the budget: one VPS with two isolated Compose projects, moved apart later. The files are syntax-checked but have not run on a real server yet; the first staging deploy is the test. Added env templates (`deploy/env/*.env.example`, staging and production differ only on the `CHANGE-FOR-PROD` lines), a one-time `bootstrap.sh` (Docker, Caddy, firewall, swap, deploy user), and a pre-purchase checklist. ARM64 was chosen for price (Hetzner CAX11): every Python dependency resolves as an aarch64 wheel and the frontend lockfile has the arm64 native binaries; a full emulated image build stalled on Windows and was inconclusive. Found while checking: `TRUSTED_HOSTS` must include `127.0.0.1,localhost` or the deploy health check fails and rolls back.

---

## 2026-10-21 — Legacy Paddle travel refunds, and the last global commission policy is replaced, not ended

A refund for a flight paid through Paddle (before travel moved to the provider adapter) failed after 5 attempts with "couldn't reach the payment provider". Cause: the payment's provider resolves to `paddle`, which the adapter no longer drives, and that was treated as a temporary outage, so nothing ever reached Paddle (the retry button re-ran the same lookup). Now a payment the platform cannot execute fails at once with a clear reason, `retry` refuses it, and Super Admin has **Mark as refunded manually** (provider reference required) to record a refund made in the Paddle dashboard so the booking, credit note, commission reversal and notifications complete. On /admin/commissions the only policy in force for everyone shows **Replace** (a prefilled new policy, then the old one is ended) instead of an End button that could only answer 409.

---

## 2026-11-02 — The API documentation is private

Found: FastAPI's `/docs`, `/redoc` and `/openapi.json` were served to anyone on the internet, on the staging API (and production would have been the same), exposing every endpoint and field. Now they exist in local development only; production refuses to start with them enabled; the Caddyfile refuses the paths on both API sites (applied to the staging server immediately, then verified 404); and Super Admin gets the schema at `GET /api/admin/openapi.json`. The unauthenticated legacy tools and the `/mcp` server now default to development only (they previously counted as "on" for any environment that was not literally `production`, such as staging). The app change needs a deploy to reach staging; the proxy rule already protects it.

---

## 2026-11-02 — A skipped flight or hotel is no longer counted, priced or written into the plan

Reported: skipping the flight or the hotel still added its cost. Cause: after a skip the picked item is empty, but the itinerary writer fell back to the whole list of flights or hotels that had only been found, so the skipped item was written into the plan and its price into the Budget as if chosen; the PDF did the same ("Flights" with every option and price); the web approval card showed no total at all unless BOTH were picked and added supplier prices; the PDF's price badge always said "flight + hotel"; and on WhatsApp the booking offer appeared only when both were picked, so a flight-only or hotel-only plan could not be booked. Now everything covers only what was picked: the itinerary and its Budget (omitted when nothing is picked), the fallback draft, the approval card (new `TripCostSummary`, also used by the widget on an agency's own site, with a currency-aware total), the PDF, the WhatsApp PDF total and message, and the WhatsApp booking offer (either item is enough; the payment link already summed only what exists). Skip buttons now say nothing is added to the cost. Checked with the real model: skipping both gives an itinerary with no flight or hotel content and no Budget; skipping only the flight gives a Budget of the chosen hotel alone.

---

## 2026-11-02 — The planner no longer picks the destination or dates for the traveler

Reported: choosing an option in the trip planner window skipped the questions and planned a trip to a city the user never picked, so itineraries failed. Cause: every trip-style tile (and the agency planner's use-case tiles) sent a complete request with a destination, length and head-count already decided (Honeymoon: "7-night honeymoon for 2 in the Maldives", Family: Dubai, Corporate: Istanbul, Luxury: Paris...), and the extraction model also tends to fill gaps from style words. Fixed at both ends: the tiles now send style-only requests (no city, dates or invented numbers) so the planner asks where and when; the example chips fill the message box for editing instead of sending; and the extractor now overrules the model in code, keeping a destination only when it is quoted from the traveler's own words and dates only when the traveler gave one (logged when it drops something). Checked with the real model: the three tiles tried (Honeymoon, Luxury, Adventure) each ask for destination and dates, and a complete request, in English or Arabic, still goes straight through. Four existing graph tests had a fake model "extracting" dates the message never contained and were corrected to say them. The WhatsApp flow already behaved this way.

---

## 2026-11-02 — Phone layouts, real hotel pages, a shorter agencies page with About and Contact

**Flights (phone):** the results grid had no explicit column, so wide content stretched the page past the screen (cards were cut at the right edge); fixed with `grid-cols-1` and `min-w-0`. The hero banner no longer shrinks after a search (it kept its full size before, but `compact` made it a thin strip beside a large form), the filters collapse behind a "Sort & filter" bar, past searches were unreadable (white text on a light chip) and now scroll in one row, the fare page's route chips and segment lines were tidied. Cards on the list pages showed the supplier price while the next step showed the customer price (a visible jump, e.g. $79 then $81.37); they now show the customer price too.

**Hotels:** each hotel opens its own page (`/hotels/details?hotel=...`, survives reload and sharing) with a banner gallery (swipe carousel on phones, large photo plus grid on desktop, full-screen viewer), key facts, description, your room and rate, amenities with icons, location, policies and a sticky Book-now bar on phones. The data is a new optional `detail` object shaped like what Duffel Stays will provide (documented in INTEGRATIONS.md, not yet verified live); sample hotels carry it without photos and get an illustrated banner. `detail` is stripped from everything the AI planner sees, so it cannot raise AI cost. The check-out field no longer truncates and the max-price row lines up.

**For agencies:** the page was 22,665 px tall on a phone; now about 15,900. New About section (what we do, how we do it) after the hero, new Contact section, the secondary sections (audiences, use cases, problems, reliability, installation) folded into an "Explore more" group, swipeable pricing and WhatsApp rows, tighter spacing. **Contact shows on the main website only**: nothing when an agency tenant is resolved or when served from another host (agency custom domains), verified against a second hostname. All new text has English and Arabic.

---

## 2026-10-30 — Travel off Paddle, a provider adapter, a Super Admin-only commission policy and an earnings ledger

Reverses two earlier decisions on purpose. (1) **Paddle no longer handles travel.** Its acceptable-use policy prohibits travel reservation services, so the traveller checkout, payment application, payment links, reconciliation and refund execution now use a provider-independent adapter (`app/platform/travel_payments`): `none` (default: no online travel checkout), `sandbox` (database-backed test provider, refused in production) and `stripe` (written against Stripe's docs, not verified live). A real provider is refused in production until `TRAVEL_PAYMENTS_SETTLEMENT_VERIFIED=true`. Paddle stays on agency software billing only; `paddle_gateway` has no travel functions, a stale travel event from Paddle is logged and ignored, and a test scans every travel module. The column `paddle_transaction_id` became `payment_reference` on the travel tables (migrated in place). (2) **Agencies can no longer set a commission.** The 0-3 % picker is gone; one centralised, effective-dated, audited policy (default agency 1.8 % + platform 1.2 % = a combined 3 %, per agency and product, with a commission base and exemptions) is created only by a Super Admin, and every booking snapshots the policy id and rates. Added: an append-only earnings ledger (accrued, pending, payable, paid, reversed), eligibility rules, Super Admin settlements marked paid only with a bank reference, receipts for the platform's own commission, a read-only agency Earnings page, a finance dashboard with a read-only reconciliation, hotel supplier commission tracked apart, and refunds that cancel the airline order through Duffel at approval (quote first, undone if the airline refuses, retry without cancelling twice). **Found by a concurrency test:** two simultaneous payment events could each place a Duffel order for one payment; an atomic claim (`ticketing_claimed_at`) now lets exactly one caller spend money with the airline. **Duffel finding (docs read 2026-10-21):** no verified arrangement lets the customer pay, the airline be paid without a prefunded balance and the markup be collected: Duffel Payments is closed to new customers, Duffel Cards cannot carry a markup, the balance needs funding in advance; so live checkout stays off, the blockers are stated in Finance > Payment arrangement, and the next steps are for the business. Not built: a Stays booking call, a Duffel balance read, a verified live Stripe flow.

---

## 2026-10-29 — Booking commissions, booking records, invoices and Super Admin refund approval

Built from a spec for a production-grade booking, payment, commission, invoice and refund system (full write-up in docs/BOOKING_PAYMENTS_AND_INVOICES.md). **Paddle's acceptable-use policy prohibits travel reservation services**, so live (non-sandbox) Paddle travel payments are now blocked in `paddle_gateway` unless `PADDLE_TRAVEL_PAYMENTS_APPROVED=true`; this needs a business decision with Paddle. **Pricing changed:** one Decimal engine (`pricing.py`, integer minor units) builds supplier + agency commission (0, 1, 2 or 3 %, chosen by the agency, DB-enforced) + platform commission (per agency, Super Admin only) + tax + fee; every agency starts at 0 % and the old `booking_markup_bps` values were deliberately not migrated, so agencies that had a markup must choose again. Commission changes are audited (`commission_history`); bookings keep the rates they were quoted. Hotels no longer trust the browser's price (re-checked on the server, 409 with the new price). A unified `bookings` record keeps payment, supplier and refund status separate; paid bookings get exactly one invoice and every completed refund a credit note, as a premium PDF opened only through 15-minute signed links; agency and Super Admin tables show the commission split. Refund approval moved from the agency to the Super Admin (agency can submit, view, reply), with an `under_review` step, a 24-hour promise, a published refund policy and step-by-step emails to customer, agency and Super Admin. Chargebacks open a case instead of being ignored. Not built: combined flight + hotel as one order, automatic rebooking, supplier-penalty calculation; customer screens remain English only.

---

## 2026-10-28 — Booking payments hardened: secure links, reconciliation queue, agency-approved refunds, full WhatsApp window

Review and implementation of the payment, WhatsApp-sync and refund paths after the stuck-payment incident (full write-up in docs/PAYMENTS_AND_REFUNDS.md). Payment, supplier booking and refund are now separate states with guarded transitions. `/pay` links are random expiring tokens stored as hashes; the server decides whether a payment can be made (ready / processing / paid / expired / cancelled / failed / invalid) from our records and Paddle, so refreshing, reopening or pressing back after paying cannot charge again, and a race that left several live links was found by a test and fixed (per-lead lock + unique index). The payment email and WhatsApp text no longer claim "booking confirmed" before ticketing; receipts are sent once. Paid-but-unfulfilled bookings go to a reconciliation queue (agency "Refunds & payments" page, Super Admin "Operations queue") with a reconciler that never charges, orders or refunds on its own. Customers can request a refund; only an agency admin can approve it (explicit confirmation, supplier cancellation confirmed first for live bookings); execution is atomic and idempotent, a timeout never creates a second refund, success is recorded only when Paddle confirms, and commission is reversed proportionally through the ledger. Webhooks are de-duplicated by event id, failed deliveries are retried and visible. The agency's WhatsApp window now shows every message actually sent (menus, PDFs, payment notices, feedback requests...), not only the AI transcript. Open decisions: commission policy on refunds; automatic re-quote/rebook is not built.

---

## 2026-10-27 (later) — A paid Paddle booking no longer gets stuck; paid-but-unfulfilled is handled openly

Test payment `txn_01m5…`: the customer paid, the screen stayed on "Payment received", and nothing happened. Causes: (1) the checkout overlay reports completion when Paddle's transaction is `paid`, but the sync only accepted `completed`, so it did nothing and the booking stayed pending; now both count (invoices too), and `/bookings/status` asks Paddle itself (at most every 6 s per transaction) so a missing webhook can no longer strand a payment; (2) the "confirming" card was a global overlay that survived the redirect; it now closes when the page changes. Once applied, the Duffel order failed ("offer no longer available": the WhatsApp fare had expired) so the customer had paid for nothing, and the WhatsApp message wrongly said "your trip is booked". Now the customer is told the truth per outcome (booked / flight could not be ticketed, an agent will rebook or refund, no second payment / hotel, an agent will confirm and may send a payment link), the confirmation page says the same with a payment reference and next steps, the agency dashboard gets a live toast plus an email when a person must act, and the Bookings list labels such rows "Paid · action needed" or "Paid · confirm hotel". Still manual: rebooking or refunding a paid-but-unticketed flight (no automatic refund or re-quote yet).

---

## 2026-10-27 — WhatsApp: no silent destination, more choices at the end, timed feedback

Fixes from a live test chat. (1) *Surprise me* used to pick the destination from a canned example (Switzerland) without saying so; it now shows the suggestion with *Yes, plan it* / *I'll choose*. (2) Typing "I want to change city" while the hotel or flight question was on screen was read as an unknown option and the same hotels were shown again; it now drops the paused step, keeps origin, dates and group size, and asks for the new destination. (3) The end-of-itinerary menu had four rows; it now also has *Change dates*, *Change destination*, *Plan another trip* and *Not interested* (eight rows, WhatsApp allows ten). (4) The itinerary PDF is named `Destination_TRP-REF.pdf`. (5) Feedback is asked `WHATSAPP_FEEDBACK_DELAY_MINUTES` (default 5) after the trip flow ends (itinerary delivered, *Not interested*, or the customer says goodbye), not instantly, and only if the customer hasn't written again and is still inside WhatsApp's 24-hour window (`whatsapp_conversations.feedback_due_at`, swept every minute). When feedback arrives the agency gets a live toast on the dashboard, an email, and the entry on the Feedback page.

---

## 2026-10-26 (later) — Speed pass

Redis was recreated in Docker (the old container's Windows port-forward had hung; `docker run -d --name trip-planner-redis --restart unless-stopped -p 127.0.0.1:6379:6379 redis:7-alpine`, cache only, so no data to keep). On this Windows machine `localhost` takes ~2 s to connect (it tries IPv6 first) while `127.0.0.1` takes ~1 ms, so `POSTGRES_HOST`, `REDIS_URL` and the frontend `NEXT_PUBLIC_API_URL` now use `127.0.0.1` (`.env.example` and the config default too). API responses are gzip-compressed (event streams excluded). The Billing endpoint runs its four reads concurrently and re-checks a pending Paddle invoice at most once a minute instead of on every page load (that live Paddle call was ~0.4 s). Result: dashboard endpoints 10-50 ms warm. The Next.js dev server is the other big cost: a production build serves pages in 10-60 ms versus 250-1300 ms in dev, so for speed testing run `npm run build && npm start` in `frontend/`.

---

## 2026-10-26 — Slow dashboard: a hung Redis was costing every request 6-10 s

Every API call, even `/api/auth/me`, took 6-10 s while the backend CPU was idle. Cause: Redis (a Docker container) accepted connections but never answered, and `cache.py` only skipped a dead Redis at startup, so each cache call waited its full 2 s socket timeout, several times per request. The cache now has a circuit breaker: after one failure or timeout Redis is skipped for 30 s (then retried, so caching resumes by itself when Redis recovers), and the timeout is 1 s. Endpoints went from 6-10 s to 10-400 ms. Redis itself still needs restarting (`docker restart` the redis container); the app no longer depends on it.

---

## 2026-10-25 (later) — Professional payment result modals

Paddle's plain success screen is replaced by our own result modal (`components/payment/PaymentResultHost.tsx`, `lib/paymentResult.ts`): on `checkout.completed` the overlay is closed and the agency sees invoice number, plan, amount, credits added, date, a copyable reference, a downloadable PDF receipt (`lib/receiptPdf.ts`) and a link to the invoice history; if confirmation is slow it says the payment was received and will update, never "failed". Failed checkouts (`checkout.error` / `checkout.failed`) close the overlay and show a failure modal with the reason, what to do, the reference, Try again and Contact support. Travellers get a "confirming your booking" card before the existing confirmation page. English and Arabic. Not browser-tested against a live Paddle checkout.

---

## 2026-10-25 — New logo, wordmark and the advisors-and-agencies ad

The product mark is now the pin-and-plane logo with the "Plan to Travel" wordmark and the tagline "For Independent Travel Advisors & Agencies" (`components/Logo.tsx`, `app/icon.svg`, `favicon.ico`), drawn as SVG/text rather than the supplied PNG so it stays sharp and works in dark mode. The compact header and mobile bar show the wordmark only (the tagline would crowd the nav); the footer and sign-in/sign-up pages show it. The "Your Brand. Your Website. Your Travel Business." ad is a new `BrandAd` component in a new "For independent travel advisors & agencies" section on `/for-agencies` (English and Arabic); its faint world map is the screenshot's own tint extracted to `public/brand/ad-map.png`. The app's UI colour tokens were not changed to the logo's pink. The wordmark is set in Plus Jakarta Sans ExtraBold, close to the supplied logo lettering (an uppercase spaced version was tried and dropped), and the tagline became "Your travel brand, powered by AI" (the audience wording stays in the for-agencies section). Also fixed the Popular searches map card being cut off at the top of the map, and both Leaflet maps painting over the sticky header when scrolled (each map is now its own stacking context with `isolate`).

---

## 2026-10-24 — Agency Website & Brand Studio

Independent agencies can now brand and build their public website in the dashboard (`/agency/website`): identity, logos and images, theme presets and tokens, an optional homepage built from 19 section types, navigation, footer, custom pages, SEO, their own policies, with a draft, a preview link, atomic publish, version history and restore. Why this shape: one validated JSON document per agency (draft and published copies) instead of free-form HTML or CSS, so a white-label site can be edited freely without becoming an injection or phishing surface, and so an agency that never opens the studio looks exactly as before (defaults come from its existing name, colour and logo). Platform legal documents and notices are versioned, super-admin-only and added by the server to every agency footer, so no navigation or footer setting can remove them. The main website is untouched and cannot use the studio. Custom-domain verification exists but serving a site on a custom domain, server-rendered per-agency SEO, submenus and more section types are not built (see docs/BRAND_STUDIO.md). The AI planner moved to `/plan` only for agencies that turn their own home page on. Also fixed here: new JSONB writes pass Python objects (the pool codec encodes them), not pre-dumped strings.

---

## 2026-10-23 — Credits as a lifecycle: more metered actions, a 30-day grace, emails, tiered plans

Credits now also meter confirmed bookings (5), new leads (1), AI proposals (2) and agency-side AI trip plans (1), on top of AI trip requests and plan downloads; all non-blocking and drained to zero, never charged to the main agency. When an agency's credits reach zero its planner stays **fully online for 30 days** instead of stopping at once: it is emailed at day 0 and with 14, 7 and 1 days left, then **unpublished** (the page opens, nothing runs, customers are offered *Continue on Plan To Travel*, whose bookings belong to the main agency and its revenue) with an email, and another when customers try to use it (at most every six hours, no personal data). A top-up reopens everything. Also: a low-credit warning, renewal invoices with an email a week before a plan's period ends, a tiered platform fee and a seat limit per plan (seeded for fresh installs, not applied to existing plans), and the runner's AI charge no longer refuses at zero during the grace. This replaces the previous day's "stop at zero" rule. Not built: expiring credits, true recurring billing, saved-card auto top-up (see docs/CREDITS_AND_PRICING.md).

---

## 2026-10-22 (later) — Zero-credit agencies are paused

An independent agency with no credits keeps a reachable planner page but nothing does work: search, fare options, extras, booking, price alerts, plan PDFs, AI chat turns, leads, recommendations and package enquiries answer 402 (one server-side dependency on each route), WhatsApp messages are saved with no automated reply (the customer is told once), the public context reports `service_paused`, the portal shows a banner and switches its controls off, and the agency dashboard says so with a buy-credits link. Previously only AI trip requests were blocked (flight and hotel searches cost 0 credits, so they, and bookings, kept working at zero). The main website is never paused and uses no credits; its booking revenue is shown on the admin main-website card. Pricing recommendations (renewing credits, tiered platform fee, a booking-protecting policy) are in docs/CREDITS_AND_PRICING.md, not built.

---

## 2026-10-22 — Payments review for the main agency, and a header shortcut

Reviewed how payments work across the main site, agency websites and WhatsApp: one flow (the platform's Paddle collects `customer_facing`, Duffel is paid `provider_base`, the ledger records markup and platform fee), now documented in docs/MAIN_AGENCY.md. Fixed the one place the main agency would have billed itself: the legacy 5 % booking commission (and the commission invoice for a manually marked booking) is 0 for the platform-owned agency; the main site's checkout return URLs carry no agency key. The super-admin header got an **Open agency dashboard** button (also on mobile). Flagged, not built: payouts to independent agencies are still settled by hand with no payout record.

---

## 2026-10-21 (evening) — The main website is a first-class agency

Direct traffic on Plan To Travel's own site used to belong to nobody (`agency_id = NULL`): its leads, planner sessions, events and bookings were unowned and the main site had no dashboard. Now one platform-owned agency (flag `is_platform_owned`, found by flag, unmetered, no plan, never suspendable) owns them. The server resolves every public request to it when no agency key is sent (`get_widget_context`), so the main site keeps its root URLs and branding and needs no query parameter; independent agencies are unchanged. Legacy NULL-owner rows were assigned to it once (51 threads, 7 leads, 1,339 events here), idempotently. The super admin opens the main agency's dashboard through an explicit, audited acting session (agency_admin inside it, no admin rights); the admin overview gains a main-website card, the agency list flags it, and platform reporting separates main from independent without double counting. The frontend now treats a full page load without `?agy=` as the main website so an earlier agency visit in the same tab never leaks into it. Details in [docs/MAIN_AGENCY.md](docs/MAIN_AGENCY.md). Also fixed the four old lint errors and a flaky encryption assertion.

---

## 2026-10-21 (later) — Full live conversation test and the bugs it found

Ran the whole WhatsApp conversation live (see `scripts/e2e_whatsapp_full.py`, 34 checks, now 34/34).
It found and fixed: (1) after a booking, any question ("can I add baggage?") made the planner draft
and resend the itinerary; a question about a booked trip now goes to an agent; (2) STOP and goodbye
were ignored while an agent had the chat, so consent was not honoured during a takeover; they are now
recorded and acknowledged (STOP) or recorded quietly (goodbye), and a customer writing again reopens
the chat; (3) a typed "I want to change the hotel" right after "My trips" was rejected as a bad trip
reference; it is now acted on.

---

## 2026-10-21 — Start chats from the dashboard (new chat, 24-hour window, templates)

An agency could already open a chat with a lead, but WhatsApp rejects a free-form first message
(or one after 24 hours of silence); only a Meta-approved template is allowed. Added: *New chat* in
the inbox (a lead with a phone number, or any new number, which becomes a lead), a per-agency
outreach template setting (name, language, optional text) in Embed & branding, a *Send template
message* button that replaces the text box while the window is closed (with a clear 409 instead of
Meta's raw error from the reply API), and the window computed from the customer's last message.
Chats the agency starts no longer look "active now" or eligible for nudges.

---

## 2026-10-20 (evening) — Compact dashboard, profile, ticks, presence

**Space.** Dashboard page headers are a slim title row instead of the large gradient card (all
dashboards), the sidebar logo is smaller with tighter nav rows so every item fits without scrolling,
and *credits balance / Buy credits* and *Open AI planner* moved from the bottom of the sidebar into
the top header where they are always visible (the mobile menu keeps its own copy). The WhatsApp page
drops the banner altogether and uses the full height.

**Chat header.** One compact row: avatar (opens the profile), name, lead status, an AI/Agent chip,
opted-out badge, presence line, the **full number** and email, a Details button and a "more actions"
menu (resume AI, close/reopen, follow-up, assign, open lead). The old action row, the always-on
banner and the inline history list are gone; history lives in the profile.

**Profile tab** (first tab of the Details panel): contact details with copy buttons, status, source,
lead-since, first message, last active, message counts, trips, language, follow-up consent, assignee,
notes and the activity trail.

**Ticks and presence.** Delivered / read ticks now cover the AI's replies as well as agent messages
(`whatsapp_outbound` + receipt watermarks). WhatsApp does not expose a customer's online status or
typing to businesses, so "Active now / Last active …" is derived from their last message, and the
inbox shows "AI assistant is typing…" for our own side while a reply is being prepared.

---

## 2026-10-20 (later) — Customer details panel, long-message cards, AI takes the chat back

**Long itineraries in the inbox.** An AI message over about 600 characters (or a headed
itinerary) is now a compact card: title, three-line preview, "Read full text" (rendered with the
itinerary markdown) and "Open plans & PDFs". The customer still gets the PDF and a short summary
on WhatsApp; nothing about that changed.

**Customer details panel** on the WhatsApp Leads page (Details button; a side column on wide
screens, a slide-over on smaller ones): *Plans* (every AI plan with its itinerary preview and PDF,
the same cards as the Leads drawer), *Proposals* (generate the AI budget/comfort/premium options,
preview, save as a trip plan, send one or all as a link into the chat) and *Files & links* (every
PDF and link already sent, read from the whole history by a new `/links` endpoint).

**The AI takes the chat back.** Previously an agent's takeover only ended if the *customer's*
message sat unanswered; once an agent had replied and gone quiet the chat stayed human-only
forever, so a customer writing later got silence. Now 5 minutes without an agent reply ends the
takeover (sweep plus a check when the customer writes), the AI answers any waiting message, and
the inbox banner shows the timer. Audited as a `handoff` event.

---

## 2026-10-20 — WhatsApp: no more stale trips, one-message choices, and the WhatsApp Leads inbox

**Root cause of the "Indonesia" trip.** The test number's thread began with an old message
("5 days to Indonesia"). Tapping *Plan a new trip* later recovered the thread's **first-ever**
message and replayed it, and the planner's saved state still held that trip (JFK to Jakarta). Fixed:
once the planner has answered in a thread, *Plan a new trip* resets its state and asks for the
style and destination; the first message is only reused on a brand-new conversation.

**Also fixed (from the screenshots).** A second "hi" while the menu is waiting no longer re-sends the
greeting; "thanks" while an itinerary is awaiting review no longer regenerates and re-sends the PDF
(it keeps the trip and its pending step); localhost links are never sent (no link when the site is
not publicly reachable); flight and hotel choices are one list message carrying the details and the
question (falls back to detail text + list only when over WhatsApp's 1,024-character body limit).

**New: WhatsApp Leads page** (`/agency/whatsapp`): searchable customer list (newest message first,
unread badges, last-message preview, status, TRP reference, filters), full conversation with paging
of older messages, date separators, optimistic send, take over / hand back to AI, "New messages"
pill instead of yanking the scroll position, mobile list/chat views. Backed by three new tenant-scoped
endpoints (see API_REFERENCE). The realtime event now fires the moment a customer's message arrives
(before the slow AI reply) and carries name, masked phone, email and a preview, so notifications say
who wrote and open the right conversation.

**Follow-up pass (same day), the items first skipped.**
- *Ask, never guess:* WhatsApp threads now require destination, departure city (when flying), an
  explicit departure date and a trip length or return date, asked one at a time. The flight
  worker used to tell the model to use "the nearest major airport", which is where the invented
  JFK came from. The extractor now knows what was just asked (a bare city after "which city are
  you flying from?" is the origin, not a new destination) and the clarifying question no longer
  turns into a greeting mid-planning. Verified live end to end: Rome, skip email, Dubai, December
  12, 5 days gives Dubai to Rome flight options in one message.
- *Lifecycle, consent, follow-up queue:* `lifecycle`, `marketing_opt_out`, due time, assignment and
  an audit table; STOP is honoured; the abandonment nudge skips opted-out, closed and paused chats
  and anything outside WhatsApp's 24-hour window (it previously ignored both). Inbox gets Follow-up
  and Mine filters, close/reopen/flag/assign actions and a history panel.
- *Delivery receipts:* ticks and "Not delivered" on agent messages from Meta's status webhooks.
- *Inbox paging:* keyset cursor ("Load more"); measured about 30 ms on 1,500 conversations.

**Still not done.** A named-state enum for the planner's collection steps (the LangGraph state plus
flags already persist it; only the lifecycle has an audit trail), "More hotels" pagination, an
outbound follow-up *sender* (eligibility and due time are recorded; nothing is sent, which needs
approved templates), the optional customer-context side panel, per-message ticks for the AI's own
replies, and a real-phone check.

---

## 2026-10-19 (cont. 17) — Paddle is the only payment gateway

**Changed.** `ALLOW_STRIPE` (default off) disables Stripe everywhere: `stripe_enabled` is false,
the booking gateway is forced to Paddle, the admin primary-gateway toggle rejects Stripe, and
WhatsApp payments go through one Paddle-only helper (`app/platform/payments.py`) with no Stripe
fallback. Production startup now requires live Paddle credentials. `/pay` also accepts Paddle's
`?_ptxn=`. Added [docs/PADDLE_GO_LIVE.md](docs/PADDLE_GO_LIVE.md).

**Why.** Stripe has no business entity behind it; a silent fallback to it could take a payment
that cannot be settled. **Risk recorded:** Paddle's acceptable-use policy targets software, so
selling airline tickets needs Paddle's written approval before go-live.

---

## 2026-10-19 (cont. 16) — Closing the remaining WhatsApp limits

**Built.** Model fallback chain across models with wait-for-refill (the free tier's 8,000
tokens/minute no longer fails a turn on the first rate limit) and a shorter extraction
history. Durable, de-duplicated WhatsApp inbox with a crash-recovery loop. End-to-end flight
booking from WhatsApp: per-traveller questions with web-grade validation, encrypted draft,
confirmation summary, live fare re-check, Stripe or Paddle link (Paddle via a new public
`/pay` page), booking row saved, then the existing webhook issues the Duffel order and
purges passenger data — verified live on Duffel sandbox (ticket issued, data purged).
Hotel rate re-check (contract-tested; Stays still 403). Arabic for the whole WhatsApp
assistant. Load-test script; concurrency tests on the real database.

**Bugs the live runs caught.** Paddle's default checkout link points at localhost in
development (never sent to a customer now); the glossary rewrote words inside hotel names;
a raw validation message ("String should have at most 1 character") reached customers;
the language wasn't saved when the first message was Arabic.

**Cannot be fixed in code.** Provider token limits (needs a paid plan), Duffel Stays access
(account approval), the final document-message send to a real handset (the upload to Meta
was verified live), and multi-instance soak testing on real infrastructure.

---

## 2026-10-19 (cont. 15) — Finishing the WhatsApp brief: versions, routing, price re-checks, handoff, scale

**Built.** Trip versioning with change summaries and dependency warnings (revisions share
the original trip's `TRP-` reference; a new destination is a new trip; picking a trip loads
it back into the planner). An intent router (rules first, optional model classifier) that
keeps stored-state operations out of the planner and never starts money or irreversible
actions from free text. Live fare re-check before any WhatsApp payment link, with the agency
markup and amount guards applied. Human handoff with a stored, emailed, dashboard-visible
summary (also automatic after three failures). Stale-menu handling. Redis-backed
cross-instance ordering, an AI concurrency cap, a per-customer message limit, read receipts
and typing indicator. Tenant-isolation tests against the real database.

**Bugs the live tests caught.** A new destination typed while an itinerary was waiting for
approval was filed as "version 3" of the old trip; while the itinerary menu was showing,
"send the PDF again" / "what changed" / "book it" were taken as edit feedback and re-ran the
whole AI plan (wasting credits); the old "Your trip is confirmed!" text implied a booking.
All fixed and covered.

**Still open.** Provider token limits, Paddle over WhatsApp, hotel rate re-validation, a real
handset test of the PDF attachment, load testing and multi-instance soak testing.

---

## 2026-10-19 (cont. 14) — WhatsApp reliability and quality pass (from real phone testing)

**Root cause of the "Something went wrong" loop.** A real conversation broke permanently:
every later message failed with LangGraph `InvalidUpdateError: At key 'language': Can
receive only one value per step`. The runner passed `Command(update={"language": ...})` on
every resume; when a run failed part-way (the AI provider was rate-limiting), that pending
write stayed in the saved state and the next resume queued a second one. Fixed by applying a
language change as its own saved step only when it changed, and by self-healing: an
unreadable thread is detected and only its planner state reset (messages, lead and trips kept).
The one corrupt thread in the database was reset.

**Other failures from the test chat.** The itinerary link was `http://127.0.0.1:8000/...`
(opens the customer's own phone): the PDF is now attached as a WhatsApp document, and a link
is only sent when `PUBLIC_API_BASE_URL` makes it reachable. "Request a custom proposa" was cut
by WhatsApp's 24-character limit (now "Custom proposal"; a test checks every menu label).
"Edit an existing trip" asked for a number nobody has: customers now get a tap list of their
own trips, and every trip has a `TRP-XXXXX` reference shown in the itinerary message.

**Quality.** Flight options now show airline and flight number, airports and local times,
duration, stops, cabin, bags, price and fare conditions from the provider's own data; hotels
show rating, guest score, room, address, amenities and price. Missing data is omitted, sample
data is labelled. Duplicate Meta deliveries are ignored (message-id claim), messages are
handled in order per conversation in the background, and errors are classified into specific
messages (busy, timeout, provider down, internal with a reference id).

**Not done from the larger brief** (see the final report in the chat): full trip versioning,
a schema-validated intent router replacing the keyword menus, multi-trip disambiguation
beyond the My trips list, hotel/flight re-validation before booking changes, cross-instance
message ordering (needs Redis), and a delivered-to-handset test of the document attachment.

---

## 2026-10-19 (cont. 13) — Planner always offers flights AND hotels (with skip)

**Why.** "Plan a 7-day luxury trip to Paris with 5-star hotels for 2 people" went hotels-only
because the old rule narrowed a trip to whichever single domain's word appeared in the
message, so the traveler was never asked about flights. Now both steps are always offered
and each has a skip (web buttons; WhatsApp "Skip this step" row). Only an explicit opt-out
("no flights needed", "I already booked my hotel") leaves one out, and a later "yes, also
find flights" turns it back on. Applies to the web planner, WhatsApp and the agency
planner chat (same graph). Verified live through the WhatsApp handler.

---

## 2026-10-19 (cont. 12) — Premium footer, redesigned email templates

**Footer.** New `PortalFooter`: call-to-action card, Explore / For agencies / Legal / Contact
columns, trust strip, utility bar (language, theme, back to top); two columns on phones.
Agencies get their own compact footer (their branding and contact details, only the tabs
they enabled, small "Powered by"). Contact details read from `NEXT_PUBLIC_CONTACT_EMAIL` /
`NEXT_PUBLIC_CONTACT_PHONE` so the domain mailbox can be swapped in without code changes.

**Emails.** One shared shell for all 25 templates: gradient brand header, serif hero title,
bulletproof buttons, info cards, callouts, "what happens next" steps, hidden preheader,
responsive block, light-only colour scheme, real footer (links, support and company
address). Traveler-facing emails now carry the agency's name, logo and contact details with
a small "Powered by"; platform emails keep ours. Content upgraded: receipts show the amount
prominently, lead alerts have reply-by-email and WhatsApp buttons, demo and enquiry emails
say what happens next. Three new emails: agency signup acknowledgement, agency approved,
password-changed security notice (wired into signup, approval and change-password). New
settings `EMAIL_LOGO_URL`, `EMAIL_SUPPORT_EMAIL`, `EMAIL_COMPANY_ADDRESS`; preview every
email with `python scripts/preview_emails.py`.

---

## 2026-10-19 (cont. 11) — Premium header + mobile menu, WhatsApp trip styles, agency use cases

**Header.** Desktop tabs are now a quiet segmented bar with a soft brand-tinted active pill
(the old solid white/black active block and gradient tiles made it look congested); labels
are smaller and medium weight. Phones and tablets lose the horizontal tab strip: a menu
button opens a full-height sheet with gradient glyph tiles, For agencies / Sign in and the
language and theme toggles.

**WhatsApp.** Greeting now says what the planner does. "Plan a new trip" with no trip
details sends the same eight trip-style cards as the web planner as a list menu, asks for
destination/dates/travellers (or "surprise me"), and tailors the AI turn to the style
(`whatsapp_conversations.style_stage`). Verified with a simulated conversation against the
real handler and database (Meta senders stubbed): greeting menu, styles menu, style choice,
email question, then real Duffel flight options.

**Agency planner.** The empty state of the agency AI planner (Trip plans and Proposals) now
offers eight agency use cases — honeymoon, family, corporate and MICE, group tours, Umrah
and pilgrimage, student and educational, luxury and VIP, city breaks — each with a ready
client brief, EN and AR.

---

## 2026-10-19 (cont. 10) — Security hardening, AI/payment guardrails, query indexes, modal redesign

**Why.** The documentation audit (docs/SECURITY.md) listed unauthenticated paid endpoints,
plaintext passport data, an optional webhook signature and no payment amount check. Fixed
them rather than leave a known-gap list.

**Security.** Response security headers, request-body cap, explicit CORS and `TRUSTED_HOSTS`,
log redaction, production start-up gate (`hardening.production_config_problems`), legacy
`/plan-trip`, `/tools/*`, `/mcp` off in production and rate limited, Paddle replay window,
WhatsApp unsigned messages dropped in production, SSRF guard + size cap on server-side
fetches, upload magic-byte checks, `uploads/` untracked, passenger identity fields encrypted
at rest and purged after ticketing, password policy (10+, common list), passenger field
validation, `X-Forwarded-For` only when `TRUST_PROXY_HEADERS`.

**Payment guardrails.** `payment_guards.py`: currency allowlist and amount bounds on every
checkout, webhook underpayment/currency-mismatch blocks ticketing and alerts the team,
per-IP/per-email checkout attempt limits.

**AI guardrails.** Input normalised (NFKC, invisible characters) before injection checks,
broader patterns, pasted secrets redacted; third-party tool data sanitised before it reaches
the model; itinerary output stripped of markdown images, raw HTML, non-https links and
credential-shaped strings.

**Database.** Indexes for `flight_order_requests` (lead, agency+status, holds), ledger by
order, WhatsApp conversation by lead/thread, leads by agency+status; pool size and
statement timeout configurable (bootstrap/backfill exempt).

**UI.** Shared `Modal` redesigned (icon tile, brand accent line, blurred backdrop, entrance
animation, tinted footer, full-width mobile buttons), form fields taller with focus rings,
lead-capture modal rebuilt with icon fields and a privacy line.

**Rate limiting.** Global per-client limiter middleware (`app/platform/ratelimit.py`) on every HTTP route, by route class, Redis-backed with in-process fallback, 429 + `Retry-After`, flood cap, and a 10-minute ban for repeat offenders. Sits inside CORS so browsers can read the 429. Tunable with `RATE_LIMIT_MULTIPLIER`. Limits (per client per minute): login/signup 10, password 10, AI turns 30, bookings 15, billing checkout 15, public writes 40, public reads 500, dashboards 300, WhatsApp webhook 500, Stripe/Paddle webhooks 120, all routes 1000. Scrollbars are now thin brand-coloured with a transparent track app-wide.

**Deploy note.** Production now refuses to start without `TRUSTED_HOSTS`, an https
`FRONTEND_BASE_URL`, real CORS origins and `WHATSAPP_TOKEN_ENCRYPTION_KEY`.

---

## 2026-10-19 (cont. 9) — Documentation set, AGENTS.md, link checker

**Docs.** Full evidence-based documentation under `docs/` (index, quick start, setup,
architecture, API reference, integrations, AI agents, platform, flight booking, Popular
Searches, security, testing, deployment, troubleshooting, workflow, decisions, design
system, glossary). Each document cites source files and says "Not found in code" rather
than guessing. `docs/DOCUMENTATION_PROGRESS.md` is the final report.

**For AI assistants.** Root `AGENTS.md` (rules, commands, gotchas) with `CLAUDE.md`
importing it. README now links to `docs/INDEX.md`.

**Tooling.** `scripts/check_docs.py` verifies every relative link and heading anchor.

**Findings surfaced (not fixed here).** Unauthenticated `/plan-trip`, `/tools/*`, `/mcp`;
optional WhatsApp signature check; plaintext passenger data; no Paddle timestamp
tolerance; in-process rate limits; uploads committed; no CI, frontend or DB tests. See
`docs/SECURITY.md`.

**Also in this batch.** Popular Searches card layout fixed (equal-height cards, code and
city split, clearer empty-price messages).

---

## 2026-10-19 (cont. 8) — Flight-booking hero, logo refresh, planner bot, Popular Searches card fixes

**Flights hero.** New `flight` scene in `HeroScene` (dusk sky in the brand palette, a
plane on a dotted route between two glowing airports with a contrail, soft cloud
banks, sun through the clouds) replaces the generic night landscape for Flights and
for the fare-options / checkout banners (`TripBanner`). `SearchHero` gained a
`highlights` chip row (Live airline fares, Nonstop to multi-stop, Fare rules shown
upfront, Hold fares where offered — each backed by real behaviour) shown on the full
hero only. Scene artwork was rendered to PNG during development to check it.

**Logos.** Brand mark redrawn (pin with a paper plane cut out in negative space on
the brand-gradient squircle, gold spark; favicon `app/icon.svg` matches) and the
wordmark refined ("Plan To" semibold serif, "Travel" italic with a brand→coral
gradient, tagline with a gradient rule). The AI planner mark is now a friendly bot
(white head, visor with glowing eyes, antenna carrying a tiny paper plane) used for
the "Plan with AI" tab, welcome screen and reply avatars — chosen after the globe,
compass and constellation versions read as clip-art or as a stock chart.

**AI planner window.** The scenic background now stays behind the whole chat pane
(it used to vanish once a conversation started, replaced by a header strip, which was
removed); conversation content sits in a frosted panel so it stays readable in both
themes. The empty-state auto-scroll bug (it jumped to the bottom and hid the top of
the welcome screen behind the header) is fixed in `ChatWindow`. Trip-style widgets
(Honeymoon, Family, Corporate, Groups, Solo, Friends, Luxury, Adventure).

**Popular Searches cards.** Cards are equal height with pinned footers; titles show
the airport codes large with the city names beneath instead of truncating
("Dubai (DXB) → Newa…"); a card with no preview price shows a short explanation
instead of an empty "COMBINED FROM —".

---

## 2026-10-19 (cont. 7) — One hero system for every tab, trip-style widgets, premium nav icons

**Consistent heroes.** Flights, Hotels, Packages, Popular Searches and the AI
planner now all sit under the same scenic hero (`SearchHero` + `HeroScene`), each
with its own relevant scene: Flights *night*, Hotels *city*, Packages *ocean* (new,
with per-scene palettes), Popular Searches *sunset*, AI planner *dawn*. Flights used
to drop its hero once results appeared and Popular Searches had a one-off hero;
`SearchHero` gained a `compact` variant (same scene/chip/title, no subtitle, less
height) used while results are showing, and the Flights "Edit search" summary is now a
glass bar inside it. The planner shows its full-bleed scene when empty and a slim
scenic title band once a chat is running.

**AI planner widgets.** "Choose a trip style" grid — Honeymoon, Family, Corporate,
Groups & organisations, Solo, Friends, Luxury, Adventure & nature — each sending a
ready prompt; the old examples became "Or try asking" pills. **Header.** Nav icons
are now gradient tiles (planner mark for "Plan with AI", flame for Popular
searches) instead of thin outline icons. All new copy in EN + AR.

---

## 2026-10-19 (cont. 6) — Popular Searches: precomputed daily counters, durable snapshot, lazy-mounted sections

**Counters.** New `popular_daily_counts` table (day x event type x scope x
route/city; scope 0 = platform-wide). `repo._bump_popular_counts` increments it in
the *same transaction* that records each `flight_search` / `hotel_search` /
`trip_combo_viewed` event, so a counter can't drift from its event. The three
`get_popular_*` rollups now sum a 30-day window of these small rows (trending =
last 7 days vs the 7 before, day granularity) instead of `GROUP BY` over raw
`activity_events` — cost no longer grows with total searches. Verified on the dev
DB: 1,197 events -> 121 rows, rankings identical to the old raw-event query for
every scope, ~1 ms per read. `backfill_popular_counts` seeds the table once at
startup when it is empty (advisory-locked); to rebuild after suspected drift:
`TRUNCATE popular_daily_counts` and restart. Raw events are untouched (still the
source of truth, no retention change).

**Snapshot.** `popular_snapshots` stores the last built bundle per cache key
(durable "last known good" behind Redis). Redis flushed + process restarted:
first response 0.26s with all prices (marked `stale`), refreshed in the background.

**Page.** `LazyMount` renders hotels/trips carousels only near the viewport (and
unmounts them far away, holding their height) and the Leaflet map only when
approached; card photos use `loading="lazy"`.

Restart the backend to activate (it creates the tables and backfills).

---

## 2026-10-19 (cont. 5) — Popular Searches: no more 10-20s loads (stale-while-revalidate) + the real cause, a blocking SSL context per HTTP call

**Diagnosis (measured, not assumed).** The warm endpoint was already ~8ms and the
rollups over `activity_events` take ~0.2s; the 10-20s was a *cache miss*, where
the unlucky visitor's own request ran the whole bundle build (20 live Duffel/
Stays searches, 12-14s) and every section arrived together. Profiling the build
showed why it was so slow: every outbound call created a fresh `httpx.AsyncClient`,
and building its SSL context (loading the CA bundle) costs ~0.5s of CPU **on the
event loop** — 28 clients = ~14s of whole-server stalls, so concurrent requests
(not just this page) waited too.

**Fixes.** (1) `app/tools/http.py`: the SSL context is built once at startup and
shared by `new_client()`; all 19 per-call clients in `app/` now use it (full cold
build 16.2s -> 4.6s, worst event-loop stall 3.1s -> 0.4s; test suite 26s -> 11s).
(2) `routers/public.py`: the request path never builds the bundle any more —
process memory -> fresh Redis copy -> last-known-good Redis copy (7-day TTL,
`popular_previews:<agency>:stale`) -> rollups-only cards flagged `pending`;
anything not fresh triggers a single-flight background refresh
(`_schedule_popular_refresh`). (3) The page shows the cards immediately and
re-checks every 3s (max 8x) while `pending`. Cold start from an empty Redis:
first response 0.6s, prices in ~3s, then 6-10ms. Tests: `tests/test_popular_swr.py`.
Backend restart required. Not done (deliberately, measure first): durable
counters/outbox tables for lifetime counts — the 30-day rollup is cached and cheap
at current volume; revisit when `activity_events` grows into the millions.

---

## 2026-10-19 (cont. 4) — Stops preference sent to Duffel, nonstop flights guaranteed in results, "N flights found"

**Stops.** The flight search form now has a stops control (Nonstop / Up to 1 stop /
Up to 2 stops) passed to Duffel as `max_connections` (`max_stops` on
`/api/public/flights/search`, part of the cache key). Verified against Duffel's
sandbox: omitting the field behaves exactly like `max_connections=1`, so "Up to
1 stop" is the default; `0` returns only nonstop flights. **Result selection.**
`search_flights` used to keep the *first 10 offers Duffel returned* (unsorted),
which could drop both the cheapest fares and the few nonstop flights on a route.
`_select_results` now reserves up to half the list for the cheapest nonstop
flights, fills the rest with the cheapest others, and sorts by price. The
response also carries `total_found`/`nonstop_found` (counted before trimming);
the results header reads e.g. "15 flights found · 4 nonstop · showing 10".
**Travelers field** now shows the cabin class on its own line. Tests added for
the selection and the `max_connections` payload (25 Duffel tests passing).
Backend must be restarted to pick this up (a no-reload dev server keeps old code).

---

## 2026-10-19 (cont. 3) — For-agencies page: WhatsApp 24/7 up top, draggable features, richer tour

WhatsApp automation moved to the first section after the hero and rebuilt as a
dark, highlighted "24/7" block (always-on badge, example night-in-the-life
timeline, chips, the phone mock, four capability cards). Feature rows are now a
JS-driven `DragMarquee` (faster; mouse drag, touch swipe and trackpad scroll
all work, pauses on hover/focus/open dialog; four repeated copies keep the loop
seamless). Problems detail panel now stretches to the rail's height (problem →
fix, big index numeral). Product tour is a dark showcase: per-screen "what you
get" bullets, traveller → you step, autoplay progress bar, and a new Bookings
& payments screen. `SectionHeading` gained `onDark`. EN + AR copy added.

---

## 2026-10-19 (cont. 2) — For-agencies landing redesign, new logo and brand copy, traveler labels, map fix

**Landing page.** Features are now two continuously moving rows of cards
(opposite directions, paused on hover/focus/open dialog, scrollable under
reduced-motion); clicking a card opens a detail dialog ("what it does",
"best for", sign-up CTA). Added a **Use cases** section (agencies, tour
operators, corporate desks, WhatsApp-first agencies, networks, independent
advisors) and a dark **Built for production** section whose claims are all
real (tenant isolation, scrypt/JWT, encrypted WhatsApp tokens, Duffel
inventory, Paddle/Stripe + append-only ledger, guardrails, PostgreSQL
checkpointing, EN/AR + RTL). The placeholder testimonials and "Partner One…"
logo strip were taken off the page (components kept) until real ones exist.
All new copy exists in English and Arabic (`forAgencies.featureDetails`,
`useCases`, `production`).

**Branding.** New logo mark (plum squircle, pin, dotted flight arc, champagne
spark — `Logo.tsx` + `app/icon.svg`), serif wordmark with italic "Travel" and
tagline "AI travel platform"; page title/description and hero/footer copy
reworded around "the AI travel platform for agencies".

**Also.** `travelersPhrase` now drives every traveler label (full
adults/children/infants mix); past searches store children/infants/cabin;
infants capped at adults when adults is lowered; Popular Destinations map no
longer calls `flyTo` during render (setState-in-render error).

---

## 2026-10-19 (cont.) — Premium visual redesign: hero scenery, serif display type, plum dark theme, Popular Searches rebuilt

Design came from a canvas mockup; implemented in the real frontend in layers.
**Foundations:** Fraunces added as the display face (`font-display`; Arabic falls
back to Cairo), warmer light palette, and the dark theme moved from brownish to
deep plum (`globals.css`). **`HeroScene.tsx`:** layered SVG scenery (sunset/night/
city/dawn) used as hero backgrounds — pure artwork, no image files; swap its
output for real photography when available. Applied to the Flights/Hotels/
Packages search heroes (`SearchHero`), the for-agencies hero, the sign-in/
sign-up panel (`AuthLayout`), the fare-options title banner, the chat empty
state, and every dashboard `PageHeader`. **Dashboards:** dark plum sidebar,
serif numerals on `StatCard`/credits. **UI kit:** softer card shadows, pill
tabs, stronger primary button, focus rings, tinted table headers. **Popular
Searches:** new scenic hero with live indicator and counts, titled sections,
flight cards with a gradient route header, hotel cards with image overlay and
gradient fallback, dark gradient trip cards, rounded map container.
**Also:** shared `FlightSearchForm` (used by results and fare-options "Edit
search"), traveler-count draft resync on a new search, and extra-baggage
pricing/labels (per passenger and leg) in the checkout total.

Verified: `tsc --noEmit` clean; every changed public page returns 200 against
the dev server. Not browser-checked: visual result, dark theme, authenticated
dashboards.

---

## 2026-10-19 — Fix: added travelers reverted on navigation; checkout summary enriched to match fare-options

**Root cause of "added travelers disappear when I move between pages".**
`FareOptionsView`'s traveler counts were initialized from the *original*
flight selection (`readSelectedFlight`'s stored `SelectedFlightDetail`),
which is never updated once a count is changed on that page. So
navigating away (to checkout, or back to results) and back to
fare-options remounted the component, re-derived `counts` from that
stale original record, silently reverted the count to the original
search's, and then the passenger-array-resize logic — which keys off a
length match against that (now wrong) count — fell back to a fresh blank
array, wiping whatever had just been added. Fixed by extending
`TravelerDraft` (`detailStorage.ts`) to carry `adults`/`children`/
`infants` alongside the passengers it belongs to, and having
`FareOptionsView` prefer the draft's own counts (when one exists) over
the stale original selection. `FlightCheckoutView` passes its own
(non-editable there) counts through when persisting, so the draft always
reflects whichever page last touched it.

**Checkout's summary sidebar brought up to fare-options' level of
detail**, per request: swapped the compact `SelectedFlightSummary` for
the same rich, collapsible `ItineraryDetail` component fare-options uses
(real carrier logos, terminals, included baggage, per-leg dropdowns —
previously checkout's version was a flatter, less detailed summary of
the same flight). Also added the one-way/round-trip label and full
traveler-count breakdown (adults/children/infants) to the sidebar header,
matching fare-options' header line.

Verified: `tsc --noEmit` and `eslint` clean on every touched file; full
backend suite (211) passing; `/flights/fare-options` and
`/flights/checkout` both render without errors against the running dev
server.

---

## 2026-10-16 (cont. 5) — Fix duplicate-key crash on one-way searches, one-way/round-trip label, adjustable traveler counts

**React "two children with the same key" crash on one-way searches.**
Root cause: the search form keeps whatever return date was last typed
even after switching to "one way" (it just stops sending it to the
backend) — so re-running a one-way search after a round-trip one, same
route/dates/passengers, produced a history entry carrying a leftover
return date identical to the earlier round-trip entry's, and the two
entries only differed in `oneWay`, which the rendered list key
(`FlightSearchHistoryPanel.tsx`) didn't include. Fixed at the source:
`addFlightSearchHistoryEntry` (`flightSearchHistory.ts`) now normalizes
`ret` to empty for a one-way entry before dedup/storage, so a one-way
search is never stored carrying a return date that doesn't apply to it.
Also hardened the list key itself to include `oneWay` and the always-
unique `searchedAt`, so this class of collision can't recur even if some
other field-shape bug shows up later.

**Fare-options page now shows one-way vs. round trip.** Added next to the
route header and in the sidebar summary (`roundTrip` derived from
`flight.itineraries.length > 1`, same check already used elsewhere in
this flow).

**Adjustable traveler counts on fare-options.** Previously the adult/
child/infant counts were fixed from the original search — changing them
meant going all the way back to re-search. Added an Adults/Children/
Infants stepper (`TravelerCountsEditor`) inside the "Edit travelers"
modal, with the lap-infant rule actually enforced (infants capped at the
adult count, since Duffel itself would reject an infant-only booking).
Changing a count **re-fetches fare options for the new passenger count**
(Duffel's availability and pricing both depend on it — this doesn't just
relabel the existing cards) and resizes the passenger-detail form to
match, keeping whichever passenger slots still exist untouched. The
carried-forward `params` (to checkout) now reflects the live counts, not
the original search's.

Verified: `tsc --noEmit` and `eslint` clean (including fixing two
`react-hooks/set-state-in-effect` violations introduced along the way,
using this repo's existing `queueMicrotask`/combined-handler idioms for
that rule); full backend suite (211) passing; `/flights` and
`/flights/fare-options` render without errors against the running dev
server.

## 2026-10-16 (cont. 4) — Fare-options: dedupe double network calls, real carrier icons, selectable fares with a persisted traveler sidebar

**Duplicate `fare-options?...` network calls.** The user's DevTools
screenshot showed two identical requests per page load. Root cause: React
Strict Mode (on by default in Next.js dev) intentionally double-invokes
effects in development to surface side-effect bugs — the fetch itself
isn't idempotent, so each invocation fired its own request. Fixed with a
module-scoped request-dedup cache in `FareOptionsView.tsx`
(`fetchFareOptionsDeduped`): concurrent/rapid calls for the same
route+dates+passengers+itinerary key now share one in-flight promise for
2 minutes, so Strict Mode's double-invocation (and quick back-and-forth
navigation between fare-options and checkout) only ever hits the network
once. This is a short-lived, same-tab guard layered on top of the
backend's own longer-lived Redis cache from the previous entry, not a
replacement for it.

**Real Duffel carrier icons everywhere.** The collapsed itinerary
dropdown's header badge was a hardcoded generic plane icon even when a
real airline logo was available (`ItineraryAccordion` in
`bookingFlowShared.tsx`). Extracted the logo-with-fallback logic that
`ItinerarySegment` already had into a shared `CarrierBadge` component and
used it in both places — the collapsed summary row now shows the actual
airline's logo (Duffel's `carrier_logo_url`), falling back to a generic
icon only for a carrier Duffel has no logo art for.

**Fare-options sidebar rebuilt as a live, persisted summary.** Previously
the sidebar only existed on checkout; fare-options was a flat list of
fare cards with no running summary. Now:
- Fare cards are selectable (not an immediate navigate-away) — clicking
  one highlights it and updates a new sticky sidebar showing that exact
  fare's brand, cabin, change/refund policy, and price, defaulting to
  the cheapest fare so the sidebar is never empty.
- A "Travelers" section in the sidebar shows a one-line summary (name
  once entered, otherwise "N adults") with an **Edit** button opening a
  modal with the full contact + per-passenger form.
- That form is `TravelerDetailsForm`, extracted out of
  `FlightCheckoutView.tsx` into `bookingFlowShared.tsx` so fare-options
  and checkout share one implementation instead of two copies.
- **Persistence**: a new `TravelerDraft` (`detailStorage.ts`,
  sessionStorage-backed like the rest of this flow's state) is written on
  every keystroke from BOTH fare-options' edit modal and checkout's form,
  and read by both on mount. Filling in travelers on fare-options carries
  straight through to checkout pre-filled; a page refresh, browser
  back/forward, or closing and reopening the tab (same session) never
  loses what was typed. Deliberately sessionStorage, not localStorage —
  passport numbers/DOB shouldn't quietly outlive the search they were
  entered for the way a traveler's name/email reasonably can.
- "Continue to checkout" now requires a fare actually be selected (always
  true once fares load, since one is auto-selected) before stashing it
  and navigating — the fare carried to checkout is exactly the one shown
  in the sidebar the traveler was just looking at.

Verified: `tsc --noEmit` and `eslint` clean on every touched file; full
backend suite (211) still passing (no backend changes this round);
`/flights/fare-options` and `/flights/checkout` both render without
errors against the running dev server.

## 2026-10-16 (cont. 3) — Fare-options page speed (Redis caching) + included baggage/terminal info

**Performance.** `get_fare_options` (3 parallel Duffel searches — economy/
premium_economy/business — every single page load) was the actual source
of the page's slowness, not the frontend. It's now wrapped in the same
`search_cache.cached_search` Redis read-through cache `search_flights`
already used — same safety model: TTL is capped at the soonest returned
fare's own `expires_at` (`_soonest_expiry_ttl`, refactored out of the
former `_flight_cache_ttl` so both share it), and `book_flight`'s own
fresh revalidation (`_revalidate_flight_offer`) re-fetches the chosen
offer from Duffel immediately before ever charging anyone regardless of
whether its offer_id came from a cache hit — so this cannot produce an
incorrect booking, only rarely a "this fare just expired" message instead
of a successful one. Measured: **2.35s cold → 0.08s cached** for a repeat
view of the same flight's fare options. Updated a code comment in
flights.py that previously (and now incorrectly) promised fare-options
was "always uncached" — it documents the real, still-safe behavior now.
Also started the project's local Redis (`docker start trip-planner-redis`)
which wasn't running, so this actually takes effect in dev.

**More of Duffel's own offer data surfaced**, per the user's ask to go
through what Duffel actually returns and not leave usable fields out:
- `origin_terminal`/`destination_terminal` on each segment (Duffel: plain
  strings like `"B"`/`"5"`, null where the airport has none) — shown
  next to each departure/arrival in the itinerary detail.
- `included_baggage` — the baggage allowance already INCLUDED in the fare
  (Duffel's `segment.passengers[].baggages`: `{type, quantity}`), shown as
  e.g. "1 checked bag, 1 carry-on included". Verified via Duffel's own
  docs before implementing: Duffel does NOT return a weight figure for
  this (only type+count), so no "x kg" is shown/invented, unlike the
  Emirates reference screenshot's "2 x 23 kg" — that number isn't data
  this API exposes. Kept clearly distinct from the pre-existing
  `baggage_services` (purchasable EXTRA baggage, a different Duffel
  concept entirely).
- New test `test_search_flights_surfaces_terminals_and_included_baggage`;
  existing exact-shape segment assertion updated for the two new fields.

Verified: full backend suite (211 tests, 1 new) passing; `tsc --noEmit`
and `eslint` clean on every touched frontend file; live backend
round-trip confirms both the speedup and the new fields appearing in a
real Duffel response.

## 2026-10-16 (cont. 2) — Fare-options page: collapsible itinerary dropdowns, lowest-price badge

Polish pass on the fare-options page layout, per the user comparing it
to Emirates' own fare-comparison page: the full outbound/return
itinerary cards (added in the previous entry) always rendered fully
expanded, taking up most of the screen before any fare was even visible.

- `bookingFlowShared.tsx`'s `ItineraryDetail` is now a dropdown/accordion
  per leg (`ItineraryAccordion`) — collapsed to one line (route, times,
  duration, stop count) by default, with only the outbound leg open on
  load; clicking expands to the full per-segment breakdown (carrier,
  flight number, aircraft). This was the explicit ask — a dropdown on
  outbound/return showing flight details.
- `FareOptionsView.tsx`'s fare cards now highlight the cheapest option
  with a "Lowest price" badge and a brand-colored ring, and show "Total
  for all travelers" above the price for clarity — comparison cues
  Emirates' own page uses, adapted to this app's existing card layout
  rather than rebuilding it as a side-by-side benefits table (a much
  larger change not requested).

Verified: `tsc --noEmit` and `eslint` clean; `/flights/fare-options`
still renders without errors.

## 2026-10-16 (cont.) — Merged flight details into fare options: booking is now 2 screens, not 3

At the user's request to cut down on steps/screens without losing any
required information or booking correctness: collapsed the separate
"flight details" page into the fare-options page, since it was mostly
re-showing the same itinerary the results list and the fare-options page
already had.

- Clicking a result now goes straight to `/flights/fare-options`
  (`FlightsView.tsx`'s `onViewDetails`), not `/flights/details`.
- `FareOptionsView.tsx` now renders the full per-segment itinerary
  breakdown (carrier, flight number, aircraft, local times — everything
  the old details page showed) above the fare cards, via a new shared
  `ItineraryDetail` component in `bookingFlowShared.tsx`.
- Deleted the now-unreferenced `/flights/details` route and
  `FlightDetailsView.tsx` — nothing else pointed to them (confirmed via
  `tsc --noEmit`, which reported no broken imports after removal).

Booking is now: **Results → Fare options (flight detail + fare tiers) →
Checkout (policies, pay-now/hold, contact, passengers, extras, payment —
all still on one page, per the previous revert)**. Two screens to
complete a booking after picking a flight, three counting the results
list itself — nothing from the old details page was dropped, it moved
up a level.

Verified: `tsc --noEmit` and `eslint` clean; `/flights/details` now
404s, `/flights/fare-options` and `/flights/checkout` still 200 and
render without errors.

## 2026-10-16 — Reverted the review-step split: back to Duffel's single-page checkout layout

The previous entry's `Details → Review → Fare options → Checkout` split
was tried at the user's request, but once seen live it diverged too far
from the reference Duffel screenshot (which keeps policies, pay-now/hold,
contact and full passenger details — including passport fields — all on
one consolidated checkout page). Reverted to
`Details → Fare options → Checkout`:

- Deleted `/flights/review` and `FlightReviewView.tsx`.
- `FlightDetailsView.tsx`'s "Book now" goes straight to `/flights/fare-options` again.
- `FareOptionsView.tsx` reads `SelectedFlightDetail` directly again (no
  intermediate draft) and stashes `{params, fare}` on fare selection.
- `FlightCheckoutView.tsx` is back to the single full-page form: policy
  cards, pay-now/hold toggle, contact details, full passenger forms
  (including conditional passport fields), baggage extras, and the
  fare/tax/total breakdown + pay button — all on one page, matching the
  reference screenshot's layout.
- `detailStorage.ts`'s `FlightReviewDraft`/`stashFlightReview`/
  `readFlightReview` and `SelectedFareDetail`'s extra fields were
  removed; `bookingFlowShared.tsx`'s step indicator is back to 4 steps
  (Search/Results/Fare options/Checkout).
- The shared extraction from that entry (`bookingFlowShared.tsx`,
  `passengerForm.ts`) was kept — it was good cleanup independent of the
  flow-order question, and `FlightCheckoutView.tsx` now imports from
  those rather than duplicating the code inline again.

Also fixed/clarified this round: `/flights/checkout` returning "Booking
isn't available outside an agency's planner" is expected behavior, not a
bug — booking requires an agency tenant context
(`?agy=<slug>`, e.g. `sunshine-holidays`), since there's no "main agency"
entity yet for direct platform-site bookings (tracked as a known gap from
the earlier audit).

Verified: `tsc --noEmit` and `eslint` clean on every touched file;
`/flights/details`, `/flights/fare-options`, `/flights/checkout` all
return 200, `/flights/review` now correctly 404s.

## 2026-10-15 (cont. 6) — Reordered the flight booking flow: a review step now comes before fare selection

At the user's explicit request, changed the booking flow from
`Details → Fare options → Checkout` to `Details → Review → Fare options
→ Checkout`:

- **New `/flights/review` page** (`FlightReviewView.tsx`): right after
  picking a flight, collects contact details, all passenger info, and
  the pay-now/hold choice — evaluated against that flight's own default
  fare (the one the results list already priced), not a separately
  fetched tier. Stashed as a new `FlightReviewDraft`
  (`detailStorage.ts`).
- **Fare options** (`FareOptionsView.tsx`) now requires that draft to
  exist (redirects back if it doesn't) and, once a tier is picked,
  merges the draft's contact/passenger/pay-when choice into
  `SelectedFareDetail` alongside the chosen fare.
- **Checkout** (`FlightCheckoutView.tsx`) is now a final confirm-and-pay
  step only — no more re-asking for contact/passenger details or the
  pay-now/hold choice. It shows a read-only recap (with an "Edit
  traveler details" link back to Review, which now also re-opens
  pre-filled rather than blank), extras, the fare/tax/total breakdown,
  and the pay button. One edge case handled explicitly: if the fare
  tier chosen on the next step requires a passport but the *default*
  fare reviewed earlier didn't, checkout surfaces a small inline
  passport-only form for just that gap, rather than silently submitting
  an incomplete booking request. The pay-now/hold choice is also
  re-validated per the final fare (a pricier tier isn't guaranteed to
  still support holding, even if the default fare did).
- Shared UI (step indicator, policy cards, itinerary summary, baggage
  extras) extracted out of `FlightCheckoutView.tsx` into
  `bookingFlowShared.tsx`; passenger form types/helpers extracted into
  `passengerForm.ts` — both now used by Review and Checkout alike
  instead of being duplicated.

Verified: `tsc --noEmit` and `eslint` clean on every touched file; all
four routes (`/flights/details`, `/flights/review`,
`/flights/fare-options`, `/flights/checkout`) return 200 and render
without build/runtime errors against the running dev server.

## 2026-10-15 (cont. 5) — Fix: fare-options/book_flight rejected real city-name searches with a 422

Root cause of "unable to see the new checkout UI at all" — not a cache/HMR
issue as first suspected. The search form stores whatever the traveler
typed (e.g. `"Dubai (DXB)"`, up to 80 chars per `FlightsView.tsx`), and
`get_fare_options`/`resolve_iata_code` already resolve that to an IATA
code internally (`app/tools/flights.py:301-302`) — but
`GET /flights/fare-options`'s `origin`/`destination` query params, and
`FlightBookingRequest.origin`/`destination`, were both capped at
`max_length=10`, rejecting the request with a 422
("String should have at most 10 characters") before it ever reached that
resolution step. Every other origin/destination field in `schemas.py`
already used 80-200 chars — this pair was the one outlier. Raised both to
80, matching the frontend's own cap. Verified with a live request
(`origin=Dubai (DXB)` → 200, previously 422) and the full backend suite
(210 passing).

## 2026-10-15 (cont. 4) — Flight booking Phases 4-5 wrap-up: hold-payment, cancellations, baggage extras, and checkout UI parity

Finishes the Duffel flight-booking task. Phases 1-3 (price revalidation,
hold orders, Paddle as primary booking gateway, bookings dashboards,
provider/markup/platform-fee split) are covered in the entry below.

**Phase 4 — hold-payment completion, cancellations, real baggage extras.**
- `POST /flights/holds/{order_request_id}/pay` — starts a checkout for the
  amount stored when the hold was created (never recomputed client-side);
  on completion, `pay_held_order_if_pending` calls Duffel's `POST
  /air/payments` and marks the order `booked`.
  `app/platform/booking_payments.py`'s `complete_flight_order_if_pending`
  dispatches between this and the original instant-order path so both
  Stripe and Paddle webhooks (plus the Paddle sync-fallback) share one
  completion routine.
- `POST /agency/bookings/{lead_id}/cancel/quote` and `.../cancel/confirm` —
  a two-step flow. Quote re-fetches Duffel's cancellation quote
  (`POST /air/order_cancellations`); confirm re-quotes immediately before
  confirming (Duffel's quotes go stale fast), then issues a *proportional*
  refund to whatever the traveler actually paid
  (`refund_ratio = duffel_refund / original_provider_base`, applied to the
  customer-facing amount which included agency markup) via
  `paddle_gateway.refund_transaction`/`stripe_gateway.refund_payment`, and
  writes a `reversed` ledger entry referencing the original `earned` row.
  Confirm is gated to `require_agency_admin` (irreversible financial
  action); quote only requires `require_agency_user`.
- Real baggage extras: `GET /flights/offers/{offer_id}/extras` surfaces
  Duffel's `return_available_services` (baggage only — seat selection is
  not a capability Duffel exposes the same way and was never fabricated).
  Selected bags are validated server-side against a *fresh* offer fetch
  and folded into `provider_base` before markup/fee are computed, never
  taken from client input.

**Phase 5 — checkout UI brought in line with the reference screenshots.**
`FlightCheckoutView.tsx` gained: a consumer-facing step indicator (Search →
Results → Fare options → Checkout, deliberately not copying Duffel's own
"Orders > New order" internal-tool breadcrumb onto a traveler page), a
per-itinerary/per-segment "Selected flights" summary, a Fare / Fare taxes /
Total breakdown using the new `base_price`/`tax_price` fields, an "Add
extras" baggage picker (quantity steppers respecting each service's
`maximum_quantity`, submitted as `selected_baggage`), and a "Pay now"
button on the hold-confirmation screen wired to the new hold-payment
endpoint. Added a Cancel-booking UI to `/agency/bookings` (quote-then-confirm
modal, confirm button hidden for non-admins per the backend's role gate).

Hotel real fulfillment remains deliberately out of scope for this round —
Duffel Stays API access is still pending (see prior project notes); hotel
bookings continue to run through the mock fallback until that access is
granted, same as before this task started.

Verified: full backend suite (210 tests) passing, `tsc --noEmit` and
`eslint` clean on every touched frontend file, backend boots and serves
`/health` after restart.

## 2026-10-15 (cont. 3) — Flight booking Phases 2-3: bookings dashboards, and real agency markup + platform fee

Continues directly from the previous entry's Phase 1 (price revalidation,
hold orders, Paddle as primary booking gateway).

**Phase 2 — bookings dashboards (agency + admin).** Previously, a real
booking was only visible as fields on a lead record — no dedicated list,
no financial reporting. Added:
- `repo.list_agency_bookings`/`list_all_bookings` — a "booking" is a lead
  whose `source` is a direct-purchase flow (`flight_booking`/
  `flight_booking_hold`/`hotel_booking`) or manually marked `status='booked'`,
  LEFT JOIN LATERAL'd to its most recent `flight_order_requests` row (a
  hotel booking or a hand-marked one has none — shows as null, not an error).
  A computed `booking_status` (`pending`/`on_hold`/`booked`/`failed`) folds
  together the lead's own payment status and the Duffel order's lifecycle
  into one filterable column.
- Routes: `GET /agency/bookings[/{id}][/totals]`, `GET /admin/bookings[/totals]`
  (admin: cross-agency, `agency_id` optional filter, same convention as
  the existing admin leads list).
- Pages: `/agency/bookings`, `/admin/bookings` — search/filter/paginate,
  by-currency financial totals (never summed across currencies), a
  booking-reference/hold-deadline column. Added to both dashboards' nav.

**Phase 3 — separating provider price, agency markup, and platform fee.**
The single most consequential gap: a traveler was being charged *exactly*
the Duffel price, no markup at all — the business model's actual revenue
mechanism didn't exist yet. Implemented `app/platform/booking_pricing.py`,
a pure, single authoritative pricing function:
- `provider_base` — the real Duffel/airline price, the ONLY amount ever
  sent to Duffel (`create_order`'s `payments`, `pay_for_held_order`).
- `agency_markup` — a percentage of `provider_base` (`agencies.booking_markup_bps`,
  new column; null = platform default), always clamped server-side to
  `[booking_markup_min_bps, booking_markup_max_bps]` (3%-10%) regardless
  of what's stored.
- `platform_fee` — `booking_platform_fee_bps` (1%) of `provider_base`
  specifically (not the customer-facing total, not the agency markup) —
  chosen and documented explicitly since the repo had no existing rule to
  follow here.
- `customer_facing = provider_base + agency_markup` — what Stripe/Paddle
  actually charges.
- `book_flight`/`_hold_flight_offer` now compute this quote right after
  revalidating the offer, charge `customer_facing`, and pass `provider_base`
  through to the Duffel order exactly as before.
- New `booking_ledger_entries` table — an auditable, append-only ledger
  (never edited/deleted; a refund will write a separate `reversed` row
  referencing the original). Written only once a Duffel order is
  genuinely confirmed (`booking_payments.create_duffel_order_if_pending`'s
  success path) — a payment that clears but whose order creation then
  fails has nothing to take a margin on, so no entry is written for it.
- **Caught and fixed before shipping**: the fare-options/checkout pages
  were still displaying the raw provider price while the backend would
  charge the marked-up customer-facing one — a traveler would see one
  number and be charged a different, higher one at checkout. Fixed by
  having `/flights/fare-options` and the 409 "price changed" response
  both surface a separate `customer_price` alongside the provider
  `price` (the latter stays what revalidation/the Duffel order use
  internally), and updating `FareOptionsView`/`FlightCheckoutView` to
  always display `customer_price`.
- `booking_markup_bps` is super-admin-only (`AdminAgencyUpdate`), same
  convention as `refund_eligible`/`enabled_features` in this codebase —
  not agency-self-service, even though the server-side clamp makes that
  safe either way. No dedicated admin UI input yet (settable via the
  existing generic agency-update API) — flagged as a small follow-up.
- 7 new unit tests (`tests/test_booking_pricing.py`) — markup clamping
  (both directions), the platform fee staying pinned to provider_base
  regardless of markup, rounding. Full suite: 207/207 passing.

**Explicitly still deferred** (Phase 4/5, not started this entry):
completing a *held* booking's payment (holding is implemented; there's no
"pay off this hold" checkout flow yet — `pay_for_held_order` the Duffel
tool call exists, unused by any route), cancelling/refunding an actual
Duffel order (Stripe/Paddle money refund exists; nothing voids the PNR
or writes a `reversed` ledger entry yet), hotel real-order fulfillment
and its own markup (hotels have no Duffel order step at all), baggage/
seat extras, and a dedicated admin UI for `booking_markup_bps`.

## 2026-10-15 (cont. 2) — Phase 1 recap (gateway-field bug fix + Paddle sandbox credentials)

Two follow-ups right after Phase 1 shipped: a self-caught bug where the
frontend read `payment_gateway.primary` (the agency-SaaS-billing gateway
toggle) instead of the new `payment_gateway.booking_gateway` for
deciding how to checkout a real flight/hotel purchase — both happened to
be "paddle" so it worked by coincidence, not correctness, fixed by
exposing `booking_gateway` explicitly. And: `PADDLE_WEBHOOK_SECRET` was
blank in `.env`, meaning the webhook route 404s — added a "sync right
after the browser reports completion" fallback
(`paddle_gateway.sync_lead_booking_transaction`, `POST
/bookings/sync-paddle`) so a Paddle booking can still be confirmed
without a configured webhook or a publicly-reachable server, same
pattern the existing agency-billing invoice flow already used.

---

## 2026-10-15 (cont.) — Flight booking Phase 1: server-side price revalidation, hold orders, Paddle as the primary booking-payment gateway

Scoped from a much larger spec (full booking lifecycle: fare selection
through payment, Duffel orders, agency/admin dashboards, commission
ledger, refunds, notifications). An audit found this was NOT greenfield
— flight search, fare-tier selection (`get_fare_options`, already wired
to a real route+page), Stripe-funded real Duffel order creation
(`flights.create_order`, webhook-driven via `flight_order_requests`),
and failure alerting all already existed and worked. Implemented Phase 1
only — the correctness/security fixes to that existing live path, plus
the explicit Paddle-primary directive — and stopped there rather than
attempting the full spec unverified in one pass; see the chat for the
full gap list against the rest of the spec (dashboards, commission
ledger, extras, cancellation/refund-of-order workflow, hotel
fulfillment).

**Server-side price/offer revalidation (was trusting the client).**
`book_flight` previously charged whatever `total_amount` the client
submitted — the docstring claimed otherwise but the code never actually
re-checked it. Added `flights.get_offer()` (`GET /air/offers/:id`,
confirmed against Duffel's own docs) and a `_revalidate_flight_offer`
step that re-fetches the offer before any payment starts: 410 if it's
gone/expired, 409 (with the live price, for the frontend's "price
changed, confirm?" prompt) if it moved beyond
`settings.booking_price_tolerance_bps`, 422 if the (now-current) offer
requires passport details the traveler didn't provide. The ACTUAL
charge now always uses the freshly-revalidated price, never the raw
client value.

**Hold orders — real, not fabricated.** Verified against Duffel's
"Holding Orders and Paying Later" docs that this is a genuine per-offer
capability (`payment_requirements.requires_instant_payment`), not
something to build generically. Added `requires_instant_payment`/
`payment_required_by` to the transformed offer shape, `create_order`'s
`order_type` param (`hold` sends no `payments` array at all — nothing is
charged), and `pay_for_held_order()` (`POST /air/payments`) for the
pay-later step. `book_flight(hold=true)` is rejected with a clear 422 if
the specific offer doesn't support it — never silently downgraded or
silently granted.

**Paddle as the primary traveler-booking gateway.** Per explicit
instruction: Paddle collects real-money flight/hotel payments now
(`settings.booking_payment_gateway`, default `"paddle"`); Stripe stays
fully implemented in parallel as the documented future switch-over —
flipping that one setting is the whole migration. Added
`paddle_gateway.create_lead_booking_transaction` (mirrors
`stripe_gateway.create_lead_booking_checkout_session`), Paddle webhook
handling for `custom_data.booking_lead_id` (routers/paddle_webhook.py),
and factored the "apply a cleared booking payment" logic (mark lead
booked, create the real Duffel order, send confirmations) out of
stripe_webhook.py into a new shared `app/platform/booking_payments.py`
so both gateways' webhooks call the same code, not a duplicate. Frontend:
Paddle's inline checkout overlay (`lib/paddle.ts`, extended to report
`booking_lead_id` alongside the existing `invoice_id` case) is used
instead of a redirect when Paddle is primary, in both `FlightCheckoutView`
and the shared `BookingModal` (hotels) — falling back to Paddle's own
hosted checkout link if the overlay script hasn't loaded yet.

**Schema**: `flight_order_requests` gained `payment_gateway`,
`paddle_transaction_id`, `order_type`, `hold_expires_at`, and a
`revalidated_amount/currency/at` audit trail (proving the charged price
was actually re-checked against Duffel, not just trusted from the
client) — `stripe_checkout_session_id` is now nullable (a hold has
neither reference). `leads.payment_collected_by` gained
`'platform_paddle'` alongside `'platform_stripe'`, plus a
`paddle_transaction_id` column.

**Checkout UI** (`FlightCheckoutView.tsx`) rewritten to match the
provided Duffel screenshots: order change/refund policy cards, a
"Paying now, or later?" toggle (hold disabled with an explanation when
the offer doesn't support it), and a price-changed confirmation banner.
Proposals-page button-layout fix is the entry above this one.

**Tests**: 7 new respx-mocked tests (`tests/test_duffel.py`) —
`get_offer` revalidation (price moved, 404→None, non-404 reraises),
`create_order` instant-vs-hold payload shape, `pay_for_held_order`, and
`requires_instant_payment` surfaced through search. Full suite:
200/200 passing (193 pre-existing + 7 new).

**Explicitly deferred, not forgotten** — see the chat for the full
accounting: agency/admin bookings dashboards, the separate agency-markup
+ platform-fee ledger (today's commission stays the existing flat global
`booking_commission_bps`), hotel real-order fulfillment (still
payment-only), baggage/seat extras, and a Duffel-order-level
cancellation/refund workflow (Stripe/Paddle refund already exists;
nothing cancels the airline PNR itself yet).

## 2026-10-15 — Proposals page header layout fix + return-flight support everywhere a flight is shown

**Layout bug.** The Proposals page header had 3 action buttons crammed
together, one wrapping its own label text across 3 lines inside a
squeezed pill. Root cause: `<Link href=...><Button>...</Button></Link>`
— the `Button` component has `shrink-0` on the `<button>` itself, but the
`<a>` Next's `Link` renders around it had no such sizing, so when three
buttons competed for space in one flex row, that unstyled anchor (not the
button inside it) was what got compressed by the flex layout, wrapping
its text mid-word. Fixed by adding `shrink-0` to each `Link` wrapper and
`flex-wrap` to the actions row, plus clearer, shorter button labels so
each one's purpose is unambiguous: "AI Proposal Chat" (the live
conversational generator), "Generate for a Lead" (from a lead's existing
search), "New Custom Proposal" (the manual block-based editor) — each
also carries a `title` tooltip spelling out what it does.

**Return flights.** `SelectedFlightCard` (the live AI search/approval
flow) already rendered every itinerary a round-trip search returned, so
that path was never missing the return leg. The gap was everywhere a
flight gets converted down to a flat, one-way-shaped record for storage:
`trip_plans._flight_to_detail` (the adapter used both when an AI-drafted
proposal tier is saved as a trip plan, and by the one-shot "Generate with
AI" trip-plan path) only ever read `itineraries[0]` — the outbound leg —
and had nowhere to put a return leg even if it had read it, since
`TripPlanFlightDetail` had no fields for one.

- `TripPlanFlightDetail` (schemas.py + the matching TS interface) gained
  optional `return_airline`/`return_flight_number`/`return_departure`/
  `return_arrival`/`return_depart_at`/`return_arrive_at` fields — blank
  for a one-way flight, same convention as every other optional field
  there.
- `_flight_to_detail` now also extracts `itineraries[1]`'s first segment
  into those fields when a round-trip search result has one.
- `build_proposal_pdf`'s flight section (still working with the raw
  multi-itinerary shape, not the flat one) now also renders a return
  route/departs/arrives/flight-number if the tier's flight has a second
  itinerary.
- `build_trip_plan_pdf`'s flight section renders the new flat
  `return_*` fields when present.
- `TripPlanEditor.tsx`'s manual flight form gained a "Round trip — add a
  return flight" toggle revealing the same return fields, so an agency
  can fill one in by hand for a hand-typed/custom trip plan — unchecking
  it clears any previously-entered return data rather than just hiding
  it, so a plan never silently keeps stale return-flight info underneath.
- The public `/tp/{token}` share page renders the return leg (airline +
  route) under the outbound flight when present.
- Custom proposals (`CustomProposalEditor`) were deliberately left as-is
  — they have no structured flight field at all (free-form text/image/
  link blocks by design), so an agency can already type return-flight
  details into any text block; adding a dedicated structured field there
  would be a different, larger architectural change than what was asked.

## 2026-10-14 (cont. 19) — Shareable links now use the platform's canonical base URL, not whatever host the browser is on

Every "Copy share link" button across the dashboard (trip plans,
proposals, custom proposals, the embed widget snippet, admin's agency
direct link, team/agency invite links) built its URL from
`window.location.origin` — the host the admin's *own browser* currently
happens to be on. That's fine as long as the dashboard is only ever
reached through the one real public domain, but breaks silently the
moment it's reached through anything else — a local dev tunnel, a
staging reverse proxy, an internal/alternate hostname — at which point a
copied link embeds that wrong host instead of the real one, and looks
completely fine to whoever copied it until the recipient tries to open
it.

There's already a canonical base URL meant for exactly this
(`NEXT_PUBLIC_SITE_URL`, used by `layout.tsx`/`robots.ts`/`sitemap.ts` for
canonical page URLs) — it just wasn't used for any of these share links.
Added a small shared helper, `frontend/src/lib/siteUrl.ts`'s
`getSiteUrl()` (reads `NEXT_PUBLIC_SITE_URL`, falls back to
`window.location.origin` only if that's somehow unset), and switched
every share-link builder found via a full `window.location.origin` grep
to use it: `trip-plans/page.tsx`, `proposals/page.tsx`,
`CustomProposalEditor.tsx`, `TripPlanEditor.tsx`, `ProposalTierCard.tsx`
(copy-link + the embed snippet's own `<script src>`,
`EmbedSection.tsx`), admin's agency direct link (`SideCards.tsx`), and
the team/agency invite sign-in links (`AddMemberModal.tsx`,
`CreateAgencyModal.tsx`). Left the public marketing landing page's own
embed-snippet preview (`portal/marketing/hooks.ts`'s `useOrigin`)
untouched — that's rendered on the public marketing site itself, where
the current origin genuinely is the real domain, a different context
from the agency dashboard. Backend email templates were already
consistent (`settings.frontend_base_url`), so no backend change was
needed — this was purely a frontend-side inconsistency.

## 2026-10-14 (cont. 18) — Lead WhatsApp panel's proposals brought up to the same bar as the Proposals page

User asked two things: (1) whether the flight-airline PDF fix was also
live for "Generate proposals" under a lead's WhatsApp panel
(`LeadDrawer.tsx`), and (2) to bring that panel's own proposal UI up to
parity (preview as PDF, copy share link, etc).

On (1): yes, already fixed, no extra work needed — `LeadDrawer.tsx`'s
"Generate proposals"/"Send as link" calls the same `send_lead_proposal`/
`send_all_lead_proposals` routes, which call the exact same
`proposal_pdf.build_proposal_pdf` function fixed in the previous flight-
PDF entry. Confirmed via `DUFFEL_API_KEY=duffel_test_...` in `.env` — a
real (sandbox) Duffel API key, not a locally-faked search; "Duffel
Airways" in the earlier screenshot is literally Duffel's own canonical
test-mode placeholder airline, confirming real API calls are happening,
just against their test environment rather than live production
inventory. Hotels separately still fall back to mock data pending Duffel
Stays API approval (a known, already-tracked, unrelated limitation).

On (2): `LeadDrawer.tsx`'s proposal section had its own duplicated,
older tier-card markup (flight/hotel "included" badges but no real
preview) and a bespoke `ProposalPreviewModal` with a *different*, more
primitive flight/hotel reader than today's shared one — it read
`flight.airline`/`flight.carrier` directly, the exact same dead-field-
name bug just fixed in the PDF builder, just duplicated client-side.
Replaced the whole block with the shared `ProposalTierCard` (same
component the Proposals page's lead-picker modal and live proposal
planner already use) and deleted the bespoke preview modal entirely —
this lead panel now has the same real PDF preview and "Save as trip
plan" → "Copy share link" flow as everywhere else, via the new
`POST /agency/leads/{lead_id}/proposals/save` route from the previous
entry (no further backend work needed, it already supported this exact
use case).

## 2026-10-14 (cont. 17) — Proposals get the same "Copy share link" trip plans already have

Trip plans already have both a PDF preview and a "Copy share link"
button (`/tp/{share_token}`, a public no-auth page); proposals only had
the PDF preview from the previous entry. Since a saved proposal tier
already *is* a `trip_plans` row under the hood (source='ai_chat'), it
already has its own `share_token` and public page — the gap was just
that nothing surfaced it:
- The lead-picker generator (`AiProposalGeneratorModal`) never had a
  "Save as trip plan" action at all — only Email/WhatsApp send, so there
  was nothing to link to. Added it, via a new route
  `POST /agency/leads/{lead_id}/proposals/save` (looks up the lead's own
  stored trip_request server-side, same lookup `generate_lead_proposals`
  already does, so the frontend doesn't need to carry it).
- Factored the previous entry's `save_proposal_tier_from_planner` body
  into a shared `_save_proposal_tier_as_trip_plan` helper, used by both
  that route and the new lead-based one — same conversion either way,
  just a different source for `trip_request`.
- `ProposalTierCard` (shared by the lead-picker modal, the live proposal
  planner's approval card) gained a `savedShareToken` prop — once a tier
  is saved, it shows a "Copy share link" button (same `/tp/{token}`
  pattern as My Trip Plans' own row) right next to "Preview PDF".

## 2026-10-14 (cont. 16) — Fixed: proposal PDF showed blank "Airline: --" for every AI-drafted flight

Found via the new PDF-preview feature from the previous entry — the
preview surfaced a pre-existing bug nothing had rendered visibly before.
`proposal_pdf.build_proposal_pdf`'s flight section read
`flight.get("airline")`/`flight.get("departure_time")` directly, but a
proposal tier's `flight` is the same labeled-option shape used
everywhere else in the app (`label_all_flight_options`) — carrier name,
departure/arrival time and flight number live on the first segment of
the first itinerary (`flight["itineraries"][0]["segments"][0]`), not as
flat top-level keys (that flat shape is only what a *saved* trip plan's
`TripPlanFlightDetail` stores, a different code path). Every AI-drafted
flight was rendering "Airline: --" with no departure/arrival, regardless
of which provider returned the data (real Duffel data or the mock
fallback) — fixed by extracting from the first segment, same pattern
`trip_plans._flight_to_detail` already uses. Hotel section was never
affected — hotel option dicts stay flat.

## 2026-10-14 (cont. 15) — Proposal-generator modal polish: real lead contact info, PDF preview, brand scrollbar

Follow-up fixes from screenshot feedback on the lead-picker generator:
- The lead `<Select>` only showed names — indistinguishable when two leads
  share a name. Options now read "Name — email or phone", and picking a
  lead shows its email/phone/last destination in a small info row below
  the picker (previously invisible until you opened a send modal).
- "View details" was just an inline flight/hotel/itinerary expand — not
  what a traveler would actually receive. Added a real "Preview PDF"
  button (`ProposalTierCard`, shared by both the lead-picker modal and
  the live proposal planner's approval card) that renders and opens the
  *exact* PDF that sending would produce — new route
  `POST /agency/proposals/preview-pdf` reuses `proposal_pdf.build_proposal_pdf`
  directly (no persistence, same payload shape as the send routes), same
  blob-fetch-and-`window.open` pattern as `customProposals.previewPdf`/
  `tripPlans.pdf`.
- The modal's native scrollbar didn't match the app's theme. Added the
  app's existing `.scrollbar-brand` utility class (already used
  elsewhere, just never applied to the shared `Modal` component's
  scrollable body) — fixes it for every modal in the app, not just this one.

## 2026-10-14 (cont. 14) — Live "proposal planner" chat: 3 priced tiers from a real conversational search

The lead-picker generator from the previous entry only works off a lead's
*existing* search — the user asked for a fully conversational flow like
the agency's "Chat with AI planner", but drafting 2-3 priced proposal
tiers instead of saving one trip plan.

Reused as much of the existing architecture as possible rather than
forking it:
- Same thread/turn API (`agencyApi.aiPlanner`), same LangGraph engine,
  same `is_agency_internal`/`internal=True` flags — the conversational
  search itself is identical to the trip-plan chat, so no backend chat
  infra changed at all.
- `AgencyAiPlannerChat.tsx` gained a `variant: "trip-plan" | "proposal"`
  prop (default `"trip-plan"`, fully backward compatible). In "proposal"
  mode, the approval step's "Save to Trip Plans" action is swapped for
  "Generate 3 proposals" (`AgencyApprovalCard.tsx` gained a matching
  `mode` prop) — pulls `all_flight_options`/`all_hotel_options` straight
  off the interrupt payload already in hand client-side, so generating
  tiers needs no DB lookup or re-search.
- New route `POST /agency/proposals/from-planner` — added
  `proposals.generate_proposals_from_labeled_options` (a sibling to the
  existing `generate_proposals`, refactored to share one
  `_generate_priced_tiers` body) that takes already-labeled option lists
  instead of a raw `flights_result`/`hotels_result` dict, since the
  frontend already has the labeled lists and there's no lead/DB row
  behind this conversation to re-fetch them from.
- **Save, reusing Trip Plans wholesale** — rather than inventing a new
  persisted "proposal" entity (the `trip_plans` table only holds one
  flight/hotel/price per row, no tiers), each saved tier becomes its own
  `trip_plans` row (`source='ai_chat'`). New route
  `POST /agency/proposals/from-planner/save` calls the *exact same*
  `trip_plans.trip_plan_fields_from_planner` + `repo.create_trip_plan`
  pipeline `POST /trip-plans/from-planner` already uses, just overriding
  the generically-derived title/summary/price with the tier's own
  authoritative (LLM-written, already-priced) ones. This means sending a
  saved proposal by email or WhatsApp needed zero new code — it's the
  same per-plan action "My trip plans" already has.
- New page `/agency/proposals/planner`, a "Live proposal planner" button
  on the Proposals page page header (alongside the lead-picker's renamed
  "Generate from a lead" button — kept both, since one drafts from a
  lead's past search and the other runs a fresh live one).
- Extracted `ProposalTierCard` (price/pitch/expandable flight-hotel-
  itinerary preview, caller-supplied actions slot) out of the previous
  entry's `AiProposalGeneratorModal` so both places render a tier
  identically instead of duplicating that block a third time.

## 2026-10-14 (cont. 13) — Proposals page: search/sort/pagination parity, plus a live AI proposal generator

**Parity fix.** The Proposals page's two tabs were inconsistent with the
Trip Plans page's established pattern: "My proposals" had its own local
search/sort state (`PAGE_SIZE=20`, no inline row with the tab switcher),
and "Sent (AI-generated)" had no search/sort at all. Lifted both tabs'
search/sort state to the page, put them inline next to the `Tabs`
switcher (same `flex flex-col lg:flex-row` row as trip-plans), and
dropped `PAGE_SIZE` to 5 to match. Added `search`/`sort` support to
`GET /agency/proposals` and `repo.list_sent_proposals` (title/destination/
lead-name search; recent/oldest/price_high/price_low/destination sort) —
the same `conditions`/`values` pattern already used by
`list_agency_generated_trip_searches`.

**New feature: a live AI proposal generator on the Proposals page
itself.** Previously, the AI-drafted (budget/comfort/premium) proposal
flow only existed buried inside a lead's WhatsApp panel
(`LeadDrawer.tsx`), and only ever sent over WhatsApp — reused as-is from
`proposals.generate_proposals`/`send_lead_proposal`/`send_all_lead_proposals`,
no backend change needed for generation itself. Added:
- A "Generate AI proposal" button in the Proposals page header, opening
  `AiProposalGeneratorModal` — pick a lead with a completed search, draft
  tiers, and get a richer preview than the WhatsApp panel ever had: real
  flight/hotel cards (`SelectedFlightCard`/`SelectedHotelCard`, the same
  components the traveler-facing approval screen uses) instead of plain
  text, plus the day-by-day itinerary inline.
- A new email channel for these proposals, which never existed before
  (`POST /agency/leads/{id}/proposals/send-email`, `ProposalSendEmail`
  schema) — reuses `proposal_pdf.build_proposal_pdf` and the existing
  `proposal_sent_html` email template verbatim.
- `sent_proposals` gained `channel` (`email`/`whatsapp`, default
  `'whatsapp'` for existing rows) and `sent_to` columns, so "Sent
  (AI-generated)" now shows which channel and address/number every send
  actually went to — all three send routes (WhatsApp single, WhatsApp
  send-all, new email) now log it.

**Correctness catch during review:** the WhatsApp send route has no
recipient override — it always sends into the lead's own WhatsApp
conversation (`_ensure_whatsapp_conversation`), unlike the email route
which does accept an override address. Initially wired both channels
through the same reusable `SendModal` (free-text recipient picker); for
WhatsApp that would have silently ignored whatever the agency typed in
the box while looking like it was honored. Fixed by only using
`SendModal` for email (where overriding genuinely works) and sending
WhatsApp directly to the selected lead with no picker, matching what the
backend can actually do.

## 2026-10-14 (cont. 12) — Closed the remaining lead-link gap: flight/hotel selection interrupts now carry trip_search_id too

Follow-up to the previous entry's caveat. Turned out smaller than it
first looked: clarify interrupts genuinely have no `trip_search_id` yet
(nothing's been extracted to search for at that point), so the only real
gap was flight_selection/hotel_selection — and those already had
`trip_search_id` available server-side (`values.get("trip_search_id")`
in `app/agents/runner.py`), it just never made it into the yielded "final"
event or the saved message metadata. Added it to both (one line each) —
no interrupt-payload schema change needed in `app/agents/selection.py`
at all.

`ChatWindow.tsx`'s auto-link check (added moments earlier) already reads
`final.trip_search_id` first, so it picks this up for free. Verified
live: a fresh turn landing on `flight_selection` now returns
`trip_search_id` at the top level (previously only "approval"/
"completed" turns had it). Full 193-test backend suite green; frontend
type-checked and linted clean.

---

## 2026-10-14 (cont. 11) — Closing the "no contact info" gap: the 15-second popup now actually creates a lead

Following up on the "many generated trip searches have no lead at all"
finding from the follow-up feature: the user pointed out the site already
asks for name/email/phone 15 seconds into a visit (`RequireLeadInfo.tsx`,
`POPUP_DELAY_MS = 15_000`) and remembers it via localStorage so the
traveler isn't asked again. **Verified against the live code rather than
assuming this already closed the gap** — it didn't: `RequireLeadInfo`'s
submit handler only ever calls `setStoredLeadInfo(info)`, a plain
`localStorage.setItem` with zero backend call. It unlocks the gated page
and pre-fills later modals, but creates no `leads` row and links nothing
to any `trip_search_id`. The only code that ever did that was
`ApprovalCard.handleLeadSubmit`, still gated behind the traveler reaching
an approved itinerary and clicking Book/Enquire — so a visitor who filled
in the 15-second popup, then quietly browsed or abandoned before
Book/Enquire, still left every trip_search with no lead at all.

Fixed in `ChatWindow.tsx` (not a new backend endpoint — the existing
`POST /api/leads` → `upsert_lead` + `link_lead_to_search` already does
exactly what's needed, including the anti-abuse ownership check): the
moment a turn's response carries a real `trip_search_id` — either the
top-level field on a completed turn, or nested in an "approval"
interrupt's own payload, the two shapes that actually reach the frontend
today — and complete contact info is already sitting in localStorage
(from the 15-second popup, or an earlier download), it silently calls
`submitLead` in the background and remembers that search_id so it's
never retried redundantly. Also checked on loading an existing
conversation (`getMessages` on mount), since contact info can be saved
*after* a thread's last turn already happened. Failures are swallowed —
same "a lead-persistence hiccup shouldn't look like a failure" convention
`ApprovalCard` already uses — since the chat turn itself already
succeeded either way.

This doesn't reach every trip_search (clarify/flight_selection/
hotel_selection interrupts don't carry a trip_search_id to the frontend
at all today, so an abandonment before reaching "approval" still leaves
no lead — a real remaining gap, just a smaller one, and fixing it fully
would mean threading trip_search_id through every interrupt type, out of
scope for this pass), but it now closes the gap for every trip that
reaches an itinerary — the single largest bucket of "no lead" rows.

Frontend type-checked and linted clean; backend untouched so the full
193-test suite stays green as-is.

---

## 2026-10-14 (cont. 10) — Agency's own planner usage no longer counted as a visitor; AI planner chat now translates

**Investigated before changing anything**, since the user flagged this as
a "technicality" to get right: could an agency admin using either the
internal AI chat planner or the public website widget ever get
miscategorized as a "lead"? Confirmed clean — a `leads` row is only ever
created via an explicit `POST /api/leads` submission (the lead-capture
modal) or an inbound WhatsApp message; the graph/runner never creates one
on its own, so the internal planner was never at risk there. (Separately
flagged, not fixed: an agency testing their own connected WhatsApp number
*would* become a "lead" on their first inbound message — that's a
pre-existing WhatsApp behavior, not something this session touches, and
there's no reliable way to tell "agency staff testing" from a real
customer there without a new explicit allowlist.)

What *was* real: an agency's own internal AI chat planner sessions were
indistinguishable from genuine website traffic once recorded — they'd
show up as a phantom row in the Visitors tab, in the agency's "Top
destinations" stat, and (worse) directly in the "Generated via website"
trip-plans tab, since that query just joins `trip_searches` to any
thread for the agency with no visitor-vs-admin distinction at all.

Fixed with a new `threads.is_agency_internal` column, set `TRUE` only by
`routers/agency_planner.py`'s own thread creation:
- `app/agents/runner.py`'s `run_turn`/`astream_turn` gained an `internal`
  flag that no-ops `_record_event_best_effort` entirely for these turns —
  credits still charge the real cost (same paid search either way), but
  no `activity_events` row is ever written, which is the only thing the
  Visitors tab reads from — so there's nothing downstream left to filter.
- `repo.list_agency_generated_trip_searches` / `get_agency_trip_search`
  and `analytics._top_destinations` now explicitly exclude
  `is_agency_internal` threads, for the one place (trip_searches itself)
  that still gets written regardless (the graph's own worker nodes create
  it as part of normal operation, flag or no flag).

Verified live: ran two full agency-planner conversations end to end —
the "Generated via website" total stayed at 55 both before and after, and
the Visitors count for the day stayed at 2 after both sessions. Full
193-test backend suite green.

**Arabic translation**: the new AI chat planner was shipped with every
string hardcoded in English, so switching to Arabic only partially
translated it (the reused pieces — ClarifyPrompt, the flight/hotel
selection cards, ItineraryView — already called `t(...)`; my own new
wrapper code didn't), on top of the whole page flipping to `dir="rtl"` —
producing exactly the mixed broken-looking result reported. Wired both
new files (`AgencyAiPlannerChat.tsx`, `AgencyApprovalCard.tsx`) through
`useLanguage()`, reusing already-existing `chat.*`/`approval.*`/
`common.*` keys wherever the phrasing already matched (the client
widget's own "Where shall we plan your trip?", suggestion chips, "Pick a
different flight/hotel", revise placeholder, Send/Cancel, etc.), and
adding a small new `agencyPlanner.*` namespace (EN + AR) for the handful
of genuinely new strings (the header title/subtitle, "Save to Trip
Plans", save/skip/revise status lines).

Also audited the rest of the agency dashboard, since the user asked
specifically: roughly half of it (8 of 16 `agency/*` pages, including the
*entire* trip-plans and proposals areas — most of it built earlier this
session) has zero `useLanguage()`/`t()` calls at all, while leads,
billing, settings, team, packages, visitors, and overview are already
properly translated. That's a real, much larger gap than just the
planner — flagged to the user as a separate decision on how much of it to
tackle now, rather than guessed at silently.

---

## 2026-10-14 (cont. 9) — Follow up with travelers on their drafted/completed website-generated trips

An agency can now reach out — by email or WhatsApp — about any trip a
visitor has planned (or started planning) on the "Generated via website"
tab, whether it's still `awaiting_human` (the visitor never finished) or
`completed`.

- New `trip_search_followups` log table (agency_id, trip_search_id,
  channel, sent_to, sent_by, created_at) — every send is recorded, and
  `list_agency_generated_trip_searches` now aggregates each row's own
  `followups_total`/`followups_email`/`followups_whatsapp`/
  `last_followup_at` via a `LEFT JOIN LATERAL`, shown on the row as
  "Followed up 2× (1 email, 1 WhatsApp) · 3h ago".
- New `POST /agency/trip-plans/generated/{id}/follow-up` — falls back to
  the linked lead's own email/phone when the agency doesn't type an
  override (many of these searches have no lead at all; a lead is only
  captured at PDF-download time), 422s when neither exists. The message
  itself just invites the traveler back to the agency's own planner link
  (`?agency=<public_key>`, the same pattern every other "continue
  planning" link in this app already uses) — there's no PDF/share link
  for an in-progress search the way a finished trip plan has one.
- **Investigated before building anything**, since the request explicitly
  asked for it: does a visitor deleting their thread actually remove the
  underlying `trip_searches` row, or leave it (and would a new follow-up
  log table then need manual cleanup for it)? Confirmed via
  `repository.delete_thread`'s own docstring and the FK chain
  (`trip_searches.thread_id REFERENCES threads(id) ON DELETE CASCADE`):
  deleting a thread already hard-deletes every trip_searches row for it —
  nothing is retained, by design, already. Giving the new
  `trip_search_followups.trip_search_id` the same `ON DELETE CASCADE`
  means a deleted search's follow-up log vanishes with it automatically —
  there's never a dangling "follow up on this" entry for something that
  no longer exists, and no separate cleanup job was needed.

Verified live: a follow-up with no lead and no override correctly 422s;
providing an explicit email sends successfully and the row's
`followups_total`/`followups_email` counts update on the very next list
call. Full 193-test backend suite green; frontend type-checked and linted
clean.

---

## 2026-10-14 (cont. 8) — Trip-plans list: per-tab search, source labels, 5-per-page; chat planner shows real selection cards

- **Selected flight/hotel now render as the real result card in the
  chat**, not a "Selected flight: USD 450.00" text line — mirrors the
  client-facing widget's own MessageBubble exactly (`SelectedFlightCard`/
  `SelectedHotelCard`, same components the approval step already uses).
- **Saving a trip plan from the chat planner now always lands on the main
  Trip Plans list** (where the new plan actually shows up), not back at
  wherever the chat was opened from — Back/Close still return there, only
  the post-save destination changed.
- **Each tab's search/sort is now actually scoped to that tab's own
  data**, not a single shared bar sitting above both: "Generated via
  website" previously had no search at all (new `search`/`sort` params on
  `repo.list_agency_generated_trip_searches`, matching the traveler's own
  typed query or the destination the extractor pulled from it); "My trip
  plans" already had this. Each tab keeps its own independent search/sort
  state, so switching tabs doesn't carry one's filter into the other.
- **Source labels**: every trip-plan row now shows how it was built —
  "Custom" (built by hand), "AI-drafted" (the quick one-shot generator),
  or "AI Chat Planner" (the full conversational flow) — previously only
  the AI cases got a badge at all, and both AI paths looked identical.
  Needed a third `trip_plans.source` value (`ai_chat`); the column's CHECK
  constraint already existed on live databases from the narrower
  `manual`/`ai` version, so it's dropped and re-created (not just edited
  in the inline `CREATE TABLE IF NOT EXISTS`, which only takes effect on a
  brand-new table) — same pattern already used elsewhere in schema.sql
  for exactly this situation (see `invoices.source_check`).
- **Both tabs show 5 per page** (was 20), with pagination already wired
  up from the previous round.

Verified live: the new `source=ai_chat` value round-trips through a real
save; a real-data search for "vietnam" on the generated tab correctly
found both matching rows (English and Arabic query text). Full 193-test
backend suite green; frontend type-checked and linted clean.

---

## 2026-10-14 (cont. 7) — AI planner polish: entry points, a real header, toggles that actually suppress auto-fill

Follow-up to the conversational AI planner shipped moments earlier:

- **Entry points cleaned up.** The "Chat with AI planner" button was
  removed from the trip-plans list page (redundant, cluttered the header)
  and kept only on the "New trip plan" screen, renamed to "Build it live
  by chatting with AI" so it's clear it opens a live back-and-forth, not
  another one-shot generator.
- **"Generate with AI" (one-shot) now actually respects "no hotel".**
  The free-text tab had no flight/hotel toggles at all — the LLM inferred
  `wants_flights`/`wants_hotels` from the sentence alone, defaulting both
  to true, so a plain "Plan a trip to Lahore for 7 days" always got a
  hotel silently auto-filled with no way to say otherwise. Added the same
  "Include flights"/"Include hotels" toggles the structured-fields tab
  already has; they're now an explicit override on
  `TripPlanAiFromTextRequest` that always wins over the sentence's own
  implication. Verified live: toggling hotels off on the exact same
  request now returns `hotel: null`; leaving both on still auto-fills as
  before.
- **The planner page got a real chat-app shell instead of a bare panel in
  a generic editor-page wrapper.** It now has its own header bar (Back
  arrow, title, and an explicit "Close" (✕) button — both navigate the
  same place) instead of relying solely on a plain link above an `<h1>`.
  The empty "Where shall we plan a trip?" state is now vertically
  centered within the full chat panel (it was top-anchored before, with a
  large dead gap of empty scroll area beneath it — what read as
  "misaligned" in the screenshot).
- **Back/Close/Save-and-done all return to wherever the agency actually
  came from**, not a hardcoded page. The planner reads a `?from=` query
  param (`/agency/trip-plans/planner?from=/agency/trip-plans/new` is
  what the "New trip plan" screen's button now links to, validated as a
  same-origin relative path only — never follows an arbitrary external
  `from` value) and both the header's Back/Close buttons and the "Save to
  Trip Plans" success path navigate there, instead of unconditionally
  landing on the trip-plans list or the newly created plan's own detail
  page.

Full 193-test backend suite green; frontend type-checked and linted
clean.

---

## 2026-10-14 (cont. 6) — A real conversational AI trip planner for agencies, with actual flight/hotel selection windows

The one-shot "Generate with AI" built earlier only ever showed a finished
(or silently auto-picked) result — no interactive flight/hotel selection
step like the client-facing chat widget has, which is what an agency
actually wanted: build a trip the same way a traveler does, picking from
real search results along the way, then save it.

Built a second, parallel entry point — a genuine conversational planner —
rather than extending the one-shot path further:

- **Backend** (`app/platform/routers/agency_planner.py`, new): the exact
  same LangGraph engine the client widget runs (`app.agents.runner.
  run_turn`, the exact same clarify/flight_selection/hotel_selection/
  approval interrupts, skip included), reached via `/api/agency/ai-
  planner/threads*` instead of `/api/threads*`. The widget's ownership
  model (`WidgetContext`: anonymous `X-Visitor-Id`/`X-Agency-Key`
  headers) has no concept of a logged-in user at all, so this is a
  parallel set of routes under `require_agency_user` instead — ownership
  is `(agency_id, user.id)`, encoded as a synthetic `visitor_id`
  (`agencyuser-<id>`) so the existing `threads` table needed no schema
  change and one admin's planning threads stay private from teammates.
- Once a conversation reaches its "approval" step, the agency clicks
  "Save to Trip Plans" instead of the client widget's lead-capture-gated
  PDF download — a new `POST /agency/trip-plans/from-planner` endpoint
  converts that interrupt's raw `trip_request`/selected flight/selected
  hotel/itinerary into a `trip_plans` row, reusing the exact same
  `_flight_to_detail`/`_hotel_to_detail` adapters the one-shot path uses
  (`trip_plans.trip_plan_fields_from_planner`), so a plan looks identical
  regardless of which path built it. Routed through `TripPlanCreate` for
  the same date-string coercion fixed earlier (raw interrupt dates are
  plain ISO strings, and asyncpg never implicitly parses those).
- **Frontend**: a new `/agency/trip-plans/planner` page
  (`AgencyAiPlannerChat.tsx`) — reuses every presentational piece from the
  client widget that has no lead-capture/tenant coupling as-is
  (`ChatInput`, `ClarifyPrompt`, `FlightSelectionCard`/`HotelSelectionCard`
  — skip buttons included, `ItineraryView`, the flight/hotel result
  cards), and a new `AgencyApprovalCard` for the final step (same
  itinerary/flight/hotel review and "ask for changes"/reselect UI as the
  client widget's `ApprovalCard`, with "Save to Trip Plans" replacing the
  PDF download). Reachable from both the trip-plans list page and the
  "New trip plan" editor ("Chat with AI planner", next to the existing
  one-shot "Generate with AI", which stays for anyone who'd rather fill a
  quick form than chat).

Verified live end-to-end over raw HTTP: created a thread, got a real
flight_selection interrupt (3 ranked options from live Duffel data), chose
one, got hotel_selection, chose one, reached approval with a real day-by-
day itinerary, and saved it — the resulting trip plan came back with the
correct title/dates/flight/hotel exactly as the chat had built it. Full
193-test backend suite green; frontend type-checked and linted clean.

---

## 2026-10-14 (cont. 5) — Live bug: delete showed an error despite succeeding; list pages gain search/sort/send, editors gain a back link

**Bug**: deleting a trip plan or custom proposal showed `Failed to execute
'json' on 'Response': Unexpected end of json input`, even though the
delete had actually gone through (confirmed by reloading the list — the
item was gone). Root cause: both DELETE routes correctly return HTTP 204
No Content (empty body), but `b2bApi.ts`'s `authJson`/`publicJson` helpers
unconditionally called `res.json()` on every response, which throws on an
empty body. Fixed at the root — a new `parseJsonBody` helper returns
`undefined` for a 204 or any genuinely empty body instead of trying to
parse one — rather than patching each `remove()` call site individually,
since any future `authJson<void>` endpoint would have hit the exact same
bug.

**List pages** (`/agency/proposals`'s "My proposals" tab and
`/agency/trip-plans`'s "My trip plans" tab) gained:
- **Search** (title/destination/origin, debounced) and **sort**
  (recently updated / oldest / price high-low / low-high / destination
  A–Z) — new `search`/`sort` query params on `repo.list_custom_proposals`
  and `repo.list_trip_plans` (ILIKE search, a small shared
  `_LIST_SORT_ORDER` mapping), surfaced via a new shared
  `ListSearchSortBar` component (`components/agency/insights/shared.tsx`).
  Pagination was already there.
- **Send by email/WhatsApp directly from the list row** — previously
  only available after opening a proposal/plan's own editor. Each row now
  has Email/WhatsApp buttons that open the same shared `SendModal` (lead
  picker + PhoneInput) used inside the editors, calling the identical
  send endpoints.

**Editors** (`CustomProposalEditor.tsx`/`TripPlanEditor.tsx`) gained a
"← Back to proposals"/"← Back to trip plans" link above the page title,
for agencies who land on the create/edit page directly and want a way
back to the list without using the browser's back button (the existing
Cancel button at the bottom of the form remains for after they've started
editing).

Verified live: a 204 DELETE no longer throws; `?search=`/`?sort=` on both
list endpoints return correctly filtered/ordered results. Full 193-test
backend suite green; frontend type-checked and linted clean.

---

## 2026-10-14 (cont. 4) — Live bug: flight/hotel selection was silently skipped (web + WhatsApp), now always asks with a skip option

Root cause: `app/agents/selection.py`'s `select_flight`/`select_hotel` nodes
auto-picked the first/only flight or hotel WITHOUT ever interrupting to ask
whenever the ranked shortlist had 0 OR 1 option — "asking a human to pick
from a list of one is just friction" was the original reasoning, but in
practice this meant a traveler regularly never saw a flight (or hotel)
selection step at all and got one silently pre-picked on their behalf,
exactly as reported ("no flight options to select and hotels options to
select were asked and automatically it filled only hotels"). Confirmed
live against the real Duffel-backed search (London → Paris): a genuine
single-flight-offer case now correctly interrupts instead of vanishing.

Fixed by only auto-continuing when there are truly ZERO options (nothing
to ask about) — one real option now still interrupts and asks, same as
multiple. Every ask also now offers an explicit "skip this step" choice
(`allow_skip: true` on the interrupt payload, a `{"skip": true}` resume
value `select_flight`/`select_hotel` both accept) — a traveler may not
want a flight or hotel booked through us at all (already has one, or
wants neither), and previously had no way to say so.

This is the identical LangGraph graph/nodes behind BOTH the web chat
widget and WhatsApp (same `run_turn`/interrupt contract), so both got
fixed together:
- Web: `FlightSelectionCard.tsx`/`HotelSelectionCard.tsx` gained a "Skip —
  I'll sort my own flight/hotel" link beneath the option grid, wired
  through `ChatWindow.tsx`'s new `handleFlightSkip`/`handleHotelSkip` to
  resume with `{skip: true}`.
- WhatsApp: `selection_list_rows` (app/platform/whatsapp_gateway.py) now
  always appends a tappable "Skip this step" row to the list menu; a
  tap on it is translated to `{"skip": true}` in routers/whatsapp.py
  (never treated as a literal option_id). Free-text replies ("skip", "no
  thanks", "I'll sort my own flight") are now also recognized via a new
  `_SKIP_RE`/`parse_resume_value` branch, and the plain-text fallback
  message now mentions the skip option too.

This was a genuinely invasive behavior change for the test suite: many
existing tests relied on the old "single default fake offer ⇒ silent
auto-pick, land straight on approval" shortcut to reach the state they
actually cared about testing. Since flights_agent/hotels_agent run as
separate sequential supervisor hops, and an interrupt now pauses the
*entire* astream (not just its own branch) the moment it's hit, a test
checking anything hotels_agent sets needs to explicitly step past the
now-asked flight question first. Added a `resume_past_selection` test
helper (tests/conftest.py) that fast-forwards through any pending
flight_selection/hotel_selection interrupt (optionally stopping before a
specific leg a test wants to drive itself), updated ~15 call sites across
test_graph.py/test_location.py accordingly, replaced the obsolete
"single-offer auto-selected" test with one asserting it still asks (with
skip offered), and added new tests covering the skip path end-to-end
(flight-only, hotel-only, and both) plus WhatsApp's skip row/keyword
parsing. Full 193-test backend suite green; frontend type-checked and
linted clean.

Also: the agency trip-plan "Generate with AI" panel now shows a fuller
"the flow is going on" screen while the one-shot request is in flight —
a rotating status line through the real stages the pipeline runs
(reading the request, searching flights, searching hotels, writing the
itinerary) instead of a bare button spinner, closer to the feel of the
client-facing chat planner actively working through a request. Per an
explicit check with the user, the draft still lands back in the editor
for review/edit before an explicit Save — it is NOT auto-saved straight
to a detail page, since an AI pick (price, flight, hotel) isn't always
right and deserves a look first.

---

## 2026-10-14 (cont. 3) — Trip plans: free-text "Plan a 7-day trip to Japan" generation

The "Generate with AI" panel previously required filling in a structured
form (destination, dates, adults, etc.) before it would run. Added a
second, now-default mode: type a plain sentence — "Plan a trip to Japan
for 7 days, 2 adults, leaving from Dubai" — and the AI does the rest, the
same way a traveler would type it into the client-facing chat planner.

Considered reusing the actual conversational chat widget (`ChatWindow.tsx`)
for this instead of a one-shot box, but its whole identity model is built
around an anonymous website visitor (`visitor_id`/agency public key
headers, `_require_thread`'s ownership check) — there's no code path
today where a thread is owned by a logged-in agency admin, and the
lead-capture-gated download step makes no sense for an internal user
either. Reworking that would be a multi-day effort touching auth
plumbing on both ends, versus reusing the one-shot `ai-generate`
infrastructure already built for exactly this (agency-authenticated,
`trip_plans`-shaped) use case — went with the latter after checking with
the user.

New `app/platform/trip_plans.py:parse_trip_request_text` does one-shot
structured extraction (destination, origin, dates, adults, budget,
preferences, wants_flights/hotels) via an LLM call, then runs the exact
same `resolve_dates()` the client-side graph uses to fill in a start date
(or compute an end date from a duration) when none was given — so "Japan
for 7 days" resolves identically whether typed into the website chat or
here. `ai_generate_trip_plan_from_text` feeds the parsed fields straight
into the existing `ai_generate_trip_plan` pipeline, so both entry points
produce identically-shaped, identically-sourced drafts. New endpoint:
`POST /agency/trip-plans/ai-generate-from-text` (422 if the text genuinely
doesn't name a destination, 503 if no LLM is configured).

Also fixed a real bug surfaced while wiring this up: the existing
structured "Generate with AI" panel's `onDraft` callback only copied
title/summary/itinerary/currency/flight/hotel/price into the main form —
the destination, dates, origin, adults and budget the agency had just
typed into the panel were silently dropped, leaving those fields blank
on the saved plan unless re-typed a second time. `applyAiDraft` now
copies every field the draft returns.

Verified live: "Plan a trip to Japan for 7 days, 2 adults, leaving from
Dubai" produced a correctly dated (resolved via the default 7-day lead
time), fully priced draft with a real selected flight/hotel and a 7-day
Markdown itinerary; a nonsense request ("hello there") correctly 422s
asking for a destination. Full 190-test backend suite green; frontend
type-checked and linted clean.

---

## 2026-10-14 (cont. 2) — Trip plans: inline itinerary AI-assist, and a full traveler-generated plan history

Two follow-ups to yesterday's trip-plans feature:

- **Inline "AI draft/revise" on the itinerary field itself.** The
  original "Generate with AI" panel only worked in create mode and always
  re-searches flights/hotels from scratch. Added a second, narrower AI
  entry point (`app/platform/trip_plans.py:draft_itinerary_from_fields`,
  `POST /agency/trip-plans/ai-itinerary`) that writes the day-by-day plan
  from whatever is ALREADY on the form — destination, dates, and any
  flight/hotel typed in — with no search at all. Available any time, in
  both create and edit mode, next to the itinerary textarea. If there's
  existing itinerary text, it's passed along as a draft to revise (plus
  an optional one-line brief, e.g. "add a free afternoon on day 2") rather
  than discarded and rewritten blind.
- **"Generated via website" tab.** Agencies previously had no single view
  of what travelers have actually been planning on their own embedded AI
  chat widget — that history only existed scattered across each lead's
  own detail page and each visitor's own detail page (both reading the
  same `trip_searches` table, just narrowly scoped). Added
  `repo.list_agency_generated_trip_searches` (agency-wide, joins
  `trip_searches` → `threads` → `leads`) and a new tab on the Trip Plans
  page showing every one of them — status (completed/awaiting traveler/
  failed), destination/dates, the lead it's linked to (if any), and a
  link to the PDF if one was ever generated — alongside the existing "My
  trip plans" tab for agency-authored/AI-drafted ones.

Verified live: the itinerary-assist endpoint produces a genuine 3-day
Markdown itinerary from just a destination/dates/flight/hotel, and
correctly revises an existing draft (kept the existing day, added a new
snorkeling day) when given a brief; the generated-plans endpoint returns
the real cross-agency `trip_searches` history (52 rows, mixed statuses,
WhatsApp and web-widget threads alike) in one paginated call. Full
190-test backend suite green; frontend type-checked and linted clean.

---

## 2026-10-14 (cont.) — Agency trip plans: manual or AI-drafted structured itineraries, shareable

A new feature parallel to custom proposals but structured rather than
free-form: agencies can now build a "trip plan" with the concrete fields
an itinerary needs — origin/destination, dates, party size, an optional
selected flight and hotel, and a day-by-day Markdown body — either typed
by hand or drafted in one shot by AI.

The AI path (`app/platform/trip_plans.py:ai_generate_trip_plan`,
`POST /agency/trip-plans/ai-generate`) deliberately does NOT reuse the
client-facing chat planner's LangGraph run — that graph is conversational
and interruptible by design (clarifying questions, flight/hotel selection,
human-in-the-loop approval), which has no place in an agency asking for
one finished draft. Instead it composes the same underlying building
blocks directly: `app/tools/flights.py`/`hotels.py` for real search
(Duffel-backed, same mock fallback as everywhere else), then
`app/agents/itinerary.py:draft_itinerary_text` — the exact function the
graph's own itinerary node calls — to write the day-by-day plan. The
result is a draft the agency reviews and edits in the same form a manual
plan uses, before an explicit save; nothing is written to the database by
the generate step itself.

New `trip_plans` table (schema.sql) mirrors `custom_proposals`'
share/send mechanics exactly (share_token, lead_id, is_template) but adds
structured `flight`/`hotel` JSONB columns and an `itinerary_text` column,
plus a `source` field ('manual'|'ai') just to record which path created
it — both are equally editable afterwards. Full CRUD, duplicate, PDF
preview/download, and email/WhatsApp send were built the same way as
custom proposals (`app/platform/proposal_pdf.py:build_trip_plan_pdf`,
routers/agency.py, routers/public.py's `/trip-plans/{token}` +
`/trip-plans/{token}/pdf`), reusing the already-fixed hero price band
layout.

Frontend: `TripPlanEditor.tsx` (new "Trip plans" nav item, between
Proposals and Feedback), a list page, and a public share page at
`/tp/[token]` that renders the itinerary with the same `ItineraryMarkdown`
component already used for AI-generated proposals elsewhere in the
dashboard. The send-to-any-lead modal was extracted from
`CustomProposalEditor.tsx` into a shared `SendModal.tsx` component so both
editors use the exact same picker/PhoneInput logic rather than drifting
apart.

Verified end-to-end over raw HTTP with a minted JWT: create, list, get,
patch, duplicate, delete, both PDF routes, the public unauthenticated GET,
send-email/send-whatsapp validation (422 with no address on file) and a
real send, and the AI-generate endpoint producing a genuine Markdown
itinerary from a plain destination + preferences brief. Full 190-test
backend suite green throughout; frontend type-checked and linted clean.

---

## 2026-10-14 — Custom proposal editor polish: PDF price, Cancel, WhatsApp number input, send-to-any-lead

Four follow-up fixes to the custom proposal editor shipped the day before:

- **PDF preview price was invisible, then overlapping.** The hero band's
  price text (`proposal_pdf.py`) reused `styles["price_tag"]`, whose
  `textColor` is the agency's accent — the SAME color as the hero band's
  own background, so the amount rendered but was invisible. Confirmed by
  generating a real test PDF and visually inspecting it. Fixed by
  overriding `textColor=colors.white` on both `build_proposal_pdf` (the
  original AI-tier function) and the new `build_custom_proposal_pdf`. That
  first fix then exposed a second bug: at the original font size, a price
  like "USD 2,499.99" wrapped onto two lines inside the narrow price
  column and overlapped the "Total price" label beneath it. Fixed by
  shrinking the price font slightly, widening the price column (42mm →
  52mm, narrowing the title column to match), and adding a small spacer
  between the price and its label. Verified across three rounds of
  generating and visually reading real test PDFs.
- **No way to cancel out of the editor.** Added a "Cancel" button next to
  Save/Create that navigates back to `/agency/proposals` without saving.
- **"Link to a lead" was unclear.** Reworded the hint to say plainly what
  it does: pre-fills the Send modal with that person's email/phone so you
  don't have to type it, while still letting you send to anyone else.
- **WhatsApp send had a bare text input — no country code.** Swapped it
  for the existing `PhoneInput` component (country-code dropdown, E.164
  output) already used elsewhere in the app, so a number can't be saved
  without a country code and silently fail downstream the way a bare
  local number does in `whatsapp_gateway.py`.
- **Send was locked to whichever lead the proposal was linked to at
  creation.** `SendModal` now takes the agency's full lead list and a
  "Send to" picker — choosing a lead auto-fills their email/phone (with a
  warning if that lead has none on file), while "Type manually" still
  allows sending to anyone not yet in the pipeline.

Type-checked (`tsc --noEmit`) and linted clean; page verified to render.

---

## 2026-10-13 (cont. 4) — Live bug: custom proposal "valid until" date crashed the backend

A "Could not reach the API" error on the frontend turned out to be a
red herring — the backend was up throughout; the real problem (found in
its logs) was `asyncpg.exceptions.DataError: invalid input for query
argument $9: '2026-01-15' ('str' object has no attribute 'toordinal')`,
thrown while creating/updating a custom proposal with a "valid until"
date set. `CustomProposalCreate`/`CustomProposalUpdate` (schemas.py)
typed `valid_until` as plain `str`, so the ISO date string from the
frontend's `<input type="date">` reached asyncpg completely unconverted
— unlike some drivers, asyncpg needs an actual `date`/`datetime` object
for a DATE column parameter, it never implicitly parses an ISO string.
Changed both fields to Pydantic's `date` type instead, which parses the
same "YYYY-MM-DD" JSON string into a real `date` for free at the request-
validation layer — no frontend change needed. Verified live (create with
a real date now returns 201, not a 500) and the full 190-test backend
suite is still green.

---

## 2026-10-13 (cont. 3) — Custom proposal editor: build-your-own trip proposals, AI-assisted, shareable, sent by email/WhatsApp/link

The existing proposal flow only ever generated a proposal from a lead's
own flight/hotel search (see proposals.py). This is a parallel,
independent path: an agency builds a proposal entirely by hand — a small
page-builder editor (title, destination, price, cover photo, a summary,
then an ordered list of text/image/link blocks it can freely mix) — with
AI help on any text field, a live PDF preview, a public share link, and
send-by-email/WhatsApp, with or without an existing lead attached.

**New table**: `custom_proposals` (schema.sql) — `blocks` is a JSONB
array of `{type: "text"|"image"|"link", ...}` rather than a rigid schema,
so an agency can tell the story in whatever order/mix fits the trip.
`lead_id` is nullable (a proposal can be shared via its public link
before any lead exists for the recipient); `is_template` marks a reusable
starting point to duplicate per traveler instead of rebuilding from
scratch — the "built-in custom plans ... upload them and share them"
ask. `share_token` (not the numeric id) is the public lookup key, same
model as an agency's own `public_key`.

**Backend**: full CRUD + duplicate under `/api/agency/proposals/custom`,
`POST /api/agency/proposals/ai-assist` (a new `proposals.
rewrite_proposal_text` — writes fresh copy from a brief, or improves a
draft while keeping its substance, reusing the same `get_llm()` the rest
of the app already depends on — this codebase had no prior "plain
prompt → plain text" LLM helper, everything else used structured output),
and `send-email`/`send-whatsapp` endpoints that fall back to the linked
lead's email/phone on file but don't require one — sending to a raw
address/number the agency types in works too, including over WhatsApp
with no pre-existing lead or conversation at all (a lower-level send,
bypassing the thread/message bookkeeping the lead-attached flow uses).
`GET /api/public/proposals/{token}` and `.../pdf` in routers/public.py
are fully unauthenticated — the random token itself is the access
control. PDF rendering reuses the existing reportlab-based proposal_pdf.py
chrome (header band, footer, logo) via a new `build_custom_proposal_pdf`
+ a shared async `render_custom_proposal_pdf` helper (fetches cover/block
image bytes, used identically by both the agency-authenticated preview
route and the public share page's PDF, so they're always byte-identical).

**Frontend**: `CustomProposalEditor` (shared by the create and edit
routes), a block editor with up/down reordering and per-type fields, an
"AI assist" popover on every text field, and — once saved — a PDF
preview, copy-share-link, and send-by-email/WhatsApp action bar. The
`/agency/proposals` list page gained a second tab ("My proposals") next
to the existing AI-generated send log. New standalone public route
`app/p/[token]/` (its own minimal metadata-only layout, no dashboard
chrome or tenant context — modeled on the existing `privacy/`/
`refund-policy/` standalone pages) renders the proposal with the
agency's own branding for the traveler who opens the link.

Found and fixed one real bug while testing live: `list_custom_proposals`
built its `WHERE` clause once and reused it against both a plain count
query and a `custom_proposals JOIN leads` query — `agency_id` exists on
both tables, so the unqualified reference in the joined query was
ambiguous (`asyncpg.exceptions.AmbiguousColumnError`). Fixed by qualifying
every condition with the `p.` alias from the start. Verified every
endpoint (create/list/get/update/duplicate/delete/both PDF routes/AI
assist/both send routes/the public GET) against the real database over
raw HTTP with a minted test JWT, then cleaned up the test rows. Full
backend suite (190 tests) still green.

---

## 2026-10-13 (cont. 2) — Three agency-dashboard additions: account settings, feedback, proposal history

Picked from a brainstorm of "what's a good add-on for the agency side" —
all three were chosen because the backend either already had the data or
the gap was concrete, not speculative.

- **Personal account settings** (`/agency/account`) — admin had one
  (`/admin/account`: profile photo, password, language/theme) and agency
  didn't; an agency user had no way to change their own password without
  going through an admin. Turned out the backend (`/api/auth/me*`) was
  already fully role-agnostic (by design — see its own docstrings), so
  this was purely a frontend gap. Extracted the admin page's content into
  a shared `AccountSettingsView` component instead of duplicating it, and
  mounted it at both `/admin/account` and the new `/agency/account`.
- **Feedback** (`/agency/feedback`) — the WhatsApp end-of-chat
  rating/comment collection (`whatsapp_feedback` table) has existed since
  the WhatsApp humanization work, but was write-only: no repo function or
  endpoint ever read it back, so an agency had no way to see what
  travelers said. Added `repo.list_agency_feedback`/
  `agency_feedback_summary`, a new `GET /api/agency/feedback`, and a page
  with a star-rating list, an average-rating summary card, and a link
  back to the originating lead.
- **Proposal history** (`/agency/proposals`) — sending a priced proposal
  PDF over WhatsApp (`send_lead_proposal`/`send_all_lead_proposals`) had
  no durable record at all beyond a chat message with a `pdf_url` buried
  in its metadata — nothing queryable or listable. Added a new
  `sent_proposals` table (a price/label/title *snapshot*, not a foreign
  key into a persisted "proposal" — proposals are generated fresh each
  time and never stored until actually sent), wired both send endpoints
  to log a row, and added `GET /api/agency/proposals` + a list page.

While verifying, ran the full backend suite and found 8 pre-existing
failures in `tests/test_duffel.py` (`search_flights`/`search_hotels` both
check the provider kill switch via a real DB call — `test_duffel.py` is
supposed to be fully offline/HTTP-mocked, never touches Postgres, and
nothing had stubbed that check out since the kill switch was added).
Added an autouse fixture stubbing `repo.get_provider_status` instead of
requiring a live pool. All 190 backend tests pass now.

---

## 2026-10-13 (cont.) — Dashboard shell redesign, mobile/responsive audit and fixes

**Dashboard shell (DashboardShell.tsx) — sidebar/header redesign**, driven by
live feedback against screenshots of the super admin console:
- Added a branded `Tooltip` component (components/ui/index.tsx) — portal-
  rendered so a scrolling ancestor's `overflow-y-auto` can't clip it (the
  sidebar nav would have), replacing plain unstyled browser `title=`
  tooltips on every icon-only sidebar control.
- Collapsed (icon-only) sidebar: every nav icon now reveals its label via
  that tooltip on hover/focus instead of relying on the native tooltip,
  and hovering the whole collapsed rail temporarily widens it exactly like
  clicking the expand toggle does (header/main content are flex siblings,
  so they reposition for free — an earlier version rendered the hover
  state as a floating overlay instead, which looked like an overlap bug
  since the content never actually moved).
- Replaced the generic slate/indigo "Super Admin" badge + a near-duplicate
  full-width "Super Admin Console" banner repeated on every admin page
  with ONE profile card at the top of the sidebar: avatar, the signed-in
  admin's actual name and email, a "Super Admin Console" badge, and
  sign-out — all in the product's own brand color instead of an unrelated
  blue, and clickable through to `/admin/account`. Removed the now-
  redundant "Settings" nav item (pointed at the same page).
- Language/theme toggles moved out of the sidebar entirely into a
  persistent top-right spot in the main content column (matching the
  public site's own Header.tsx) — they previously lived inside the
  sidebar footer, where their position shifted every time the sidebar
  collapsed, expanded or hover-peeked.
- The collapse/expand toggle itself went through two iterations: first a
  small floating circle on the sidebar's border (Notion-style), which
  looked inconsistent and could show its hover tooltip detached from the
  button during the width transition; replaced with a full-width row
  docked to the very bottom of the sidebar — same spot and style whether
  expanded or collapsed, in normal document flow (no more transition-
  timing edge case).

**Mobile/responsive audit** — dispatched a dedicated read-only sweep across
the public portal, both dashboards and auth pages for concrete anti-
patterns (fixed widths, ungated multi-column grids, unwrapped tables,
oversized/undersized modals, sub-32px touch targets). Most of the app was
already solid (every table funnels through a shared `Table` wrapper with
`overflow-x-auto`, every modal through a shared responsive `Modal`
primitive, admin/agency list pages degrade to column-hiding `divide-y`
rows rather than rigid tables). Fixed what wasn't:
- The AI chat planner's trip-history sidebar was `hidden md:flex` with
  *no* mobile equivalent at all — a phone visitor had no way to switch
  trips, browse history, or even start a new one. Added a mobile top bar
  (hamburger + current trip title) and a slide-in drawer reusing
  `ThreadSidebar` itself (new `variant="drawer"` prop).
- The Popular Destinations map's floating detail card used a fixed 190px
  edge margin tuned for a desktop-width map, which could place the card
  partway off a phone-width map's edge. Replaced with a continuous pixel
  clamp against the map's actual measured width.
- The public header's Sign In link was `hidden` below the `sm` breakpoint
  with no mobile equivalent anywhere — now always visible (icon-only on
  the narrowest screens).
- Bumped six icon-only touch targets that were 20-28px (passenger-count
  steppers, the "notify me" bell on search cards, the in-chat "change this
  pick" pencil, the WhatsApp widget's two dismiss buttons, the admin
  account avatar-edit badge) up to 32-36px.

**Follow-up from a live report**: the audit's "every table already scrolls
horizontally via a shared wrapper" finding was half-right — the wrapper's
`overflow-x-auto` genuinely works, but `components/ui/index.tsx`'s shared
`Table` forced every table to an unconditional `min-w-[640px]` floor (plus
two call sites overriding it even higher, to 720-1040px, and one markdown-
rendered itinerary table at 420px) regardless of how little width the
actual columns needed. On a phone that doesn't overflow past the screen
edge exactly, but it does pad every table out with dead blank space and
force more horizontal scrolling than the real content requires — which is
what actually prompted this. Gated all four behind `sm:` instead of
removing them outright, so desktop/tablet keep the wider, more
comfortable minimum and a phone gets each table's own natural
(`whitespace-nowrap`-driven) width. Also added a defensive `min-w-0` to
DashboardShell's `<main>` flex item, belt-and-suspenders against the same
class of bug from any future wide content.

**Second follow-up**: a report that "some modals aren't responsive on
mobile" turned up one genuine bypass of the shared `Modal` primitive —
`components/chat/LeadCaptureModal.tsx` (the delayed lead-capture popup)
is a hand-rolled dialog with no `max-height`/scroll escape hatch at all,
unlike every other modal in the app. On a short viewport, or once the
on-screen keyboard opens while filling one of its three fields, the card
could overflow the screen with the submit button left unreachable. Added
`max-h-[90dvh] overflow-y-auto` to its card, matching the shared Modal's
own pattern. Also found and fixed one ungated `grid-cols-2` inside the
admin Plans modal (`PlanFormModal.tsx` — Included credits/Sort order)
squeezing two labeled number inputs into unreadably narrow columns on a
phone; now `grid-cols-1 sm:grid-cols-2`. Checked every other `<Modal>`/
`<Drawer>` consumer's content for the same ungated-grid or oversized-
fixed-width patterns — nothing else turned up.

**Third follow-up**: a screenshot of `/admin/agencies` showed the whole
PAGE scrolling horizontally (a full-width scrollbar under the sidebar
too, not just the table), on top of the sidebar's own (legitimate)
vertical scroll and the table's own (legitimate) horizontal scroll —
three scrollbars at once reading as broken/cluttered even though two of
them were correct. Root cause: nothing stops a stray wide element
anywhere on a page from dragging the whole document into horizontal
scroll once ANY content exceeds the viewport, including the sidebar
alongside it, which has no reason to ever move sideways. Added
`overflow-x: hidden` on `html`/`body` as a global guard — doesn't affect
any element's own local `overflow-x-auto` (the table keeps scrolling
exactly as before), it only removes the redundant page-level scrollbar.
Also gave the scroll affordances that ARE legitimate (the table's
horizontal scroll, the sidebar nav's vertical scroll when it's taller
than the viewport) a brand-colored scrollbar instead of the default OS
gray — generalized the existing horizontal-only `.h-scroll-visible` CSS
into an axis-agnostic `.scrollbar-brand` class.

**Fourth follow-up**: with the stray scrollbar gone, a follow-up
screenshot on a wide desktop monitor showed the opposite problem — a wide
gutter of unused space on the right of the content column while the
SAME page's table still needed horizontal scrolling to see its last
column or two. The dashboard shell capped every page's content at
`max-w-6xl` (1152px), the same cap the client-facing portal's own
reading-width pages (search results, marketing content) use — reasonable
for text/cards, wasteful for data-dense tables that could easily use
more room on a wide screen. Widened the dashboard shell's cap to 1600px
(portal pages untouched — capping THEIR width is intentional, a search
results page sprawling edge-to-edge on an ultra-wide monitor would be
worse, not better). Audited for the obvious regression risk this
creates — a single-column form page now stretching its cards/inputs
edge-to-edge across the wider column — and found one real instance
(`admin/account`'s profile/security/preferences form), given its own
`max-w-2xl` self-cap.

**Fifth follow-up — removed the collapsible sidebar entirely.** The
collapse/hover-expand rail had gone through three redesigns this session
(a floating border toggle, then a hover-to-peek overlay, then a docked
bottom toggle) chasing a string of visual bugs — a hover tooltip
detaching from the toggle mid-width-transition, header/content not
repositioning during the hover-peek overlay, and finally a live-reported
rendering glitch (garbled, ghosted text in the browser's own scrollbar
gutter) that pointed to the width transition interacting badly with
Chromium's compositing of the sticky sidebar. Rather than chase a fourth
fix for a feature that wasn't load-bearing, removed it outright per
direct instruction: the sidebar is now a plain fixed `w-64` with no
collapse state, no toggle, no hover behavior, and nothing that ever
animates its own width — eliminating the entire class of bug rather than
patching the latest symptom. `DashboardShell.tsx` dropped ~70 lines of
collapse/hover-expand state and conditional rendering as a result.

**Sixth follow-up — the actual root cause of the sidebar misbehaving.**
Removing the collapse feature didn't fully fix it: the sidebar still
scrolled away with the page instead of staying pinned (visible as its top
— logo, profile card, first couple of nav items — disappearing off-screen
while scrolling a long list). Root cause was the "Third follow-up" fix
above: `overflow-x: hidden` had been set on BOTH `html` and `body`. Per
the CSS spec, the root element's overflow governs the actual viewport
scrollport as long as it isn't `visible` — setting it on `body` too turns
`body` into its OWN nested scroll container (a real structural change,
not just styling), which is exactly what broke the sidebar's
`position: sticky`: it started sticking relative to `body`'s own new
scroll context instead of the true viewport. Moved the rule to `html`
only — still catches any stray horizontal overflow at the root, without
turning `body` into an extra scrolling container that didn't exist
before.

**Seventh follow-up**: a report of a list page's search box rendering as
a lone icon with no input box, clipped at the content area's right edge.
Found the general-purpose shape of the bug — every admin/agency list page
follows the same `flex ... lg:justify-between` layout (a `Tabs` group on
the left, a status `Select`/search `Input` group on the right), and NONE
of the six pages using it guarded against the standard flexbox
"automatic minimum size" gotcha: a flex item defaults to never shrinking
below its own content's natural width, so at some `lg:`-range window
width the two groups' combined natural width could exceed the row and
get silently clipped by the surrounding `Card`'s `overflow-hidden`
instead of shrinking the way `flex-1`/`w-64` implied they would. Added
`min-w-0` to both the `Tabs` and the search-field wrapper on all six:
`admin/leads`, `admin/invoices`, `admin/packages`, `admin/agencies`,
`agency/leads`, plus the one other page sharing the same filter-row shape
closely enough to check (`admin/audit-log`, `admin/demo-requests` —
neither actually at risk, since both only have a single fixed-width
`Select`, nothing that needs to shrink).

**Eighth follow-up — tooltip clipping + dashboard overview grid gap +
header/sidebar parity for agency.**
- The Sign out tooltip (and any other `side="top"` tooltip) could render
  partly above the viewport when its trigger sits right under the sticky
  header, with no room left to flip into. `Tooltip` now checks available
  space at show-time and flips to below automatically — general fix, not
  specific to one button.
- `/admin`'s overview page had a large dead gap inside the "Top agencies"
  card: it and `ApprovalsQueue` sit in the same CSS Grid row, and Grid's
  default `align-items: stretch` makes both cells match whichever is
  taller — `ApprovalsQueue`'s empty-state illustration is taller than a
  short 2-row agencies table, so the shorter card got stretched into
  blank space instead of just being its own natural height. Added
  `items-start` to all three of that page's grid rows, and the same two
  on `/agency` (same risk, same fix, pre-emptively).
- Gave the agency dashboard the same header/sidebar restructuring admin
  got two entries up: the tenant badge (agency name + plan) and the
  identity+sign-out block both moved out of the sidebar and into a new
  sticky `/agency` header (tagline, language/theme, avatar+name+role,
  sign-out) — mirroring admin's "Super Admin Console" header exactly,
  just with agency-appropriate copy instead of platform-wide copy. The
  sidebar's `Sidebar` component gained an optional `user`/`onSignOut`
  pair used ONLY by the mobile drawer now (the one surface with no header
  of its own to hold sign-out instead).

**Ninth follow-up**: a report that /admin/providers was missing a kill
switch for flight search — only hotels ("Duffel Stays") had one, and its
own code comment said exactly why: `KNOWN_PROVIDERS` only ever had that
one entry, and flights.py never checked it. Added `duffel_flights` to
`KNOWN_PROVIDERS` (repo.py) and wired the identical enforcement check
into `flights.py`'s `_search_flights_uncached` that hotels.py already had
— disabling it returns a clear traveler-facing message with no silent
mock-data fallback, exactly mirroring the hotels behavior. Live-verified:
disabling blocks real search with the admin's custom message, re-enabling
immediately restores it. Considered (but didn't add) kill switches for
WhatsApp, currency conversion and email — none have an existing
enforcement hook to wire into, and a toggle with nothing listening to it
is the exact anti-pattern `KNOWN_PROVIDERS`'s own comment warns against.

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
