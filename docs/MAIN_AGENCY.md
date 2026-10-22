# The main website is a first-class agency

Plan To Travel's own website (`/`, `/flights`, `/hotels`, the AI planner…) is owned by one **platform-owned agency**. It uses the same agency machinery as an independent agency (leads, bookings, analytics, notifications, WhatsApp, the agency dashboard), so nothing the main site does is unowned or mixed into someone else's data.

## The record

| | |
|---|---|
| Table | `agencies`, one row with `is_platform_owned = TRUE` (a partial unique index allows only one) |
| Found by | the flag, **never** by slug or name (it can be renamed or re-slugged freely) |
| Created by | the startup seed ([seed.py](../app/platform/seed.py) `seed_platform_agency`): idempotent, safe if several workers start at once |
| Preferred slug | `MAIN_AGENCY_SLUG` (default `plan-to-travel`, `-main` is appended if an independent agency already holds it) |
| Status / plan / credits | always `active`, no plan, **unmetered** (usage is recorded, nothing is debited); the admin API refuses to suspend it, put it on a plan, or adjust credits (409) |
| Contact / notifications | `SUPER_ADMIN_EMAIL` at creation; editable like any agency (new-lead emails, lead notification address) |
| Pricing | its bookings use its own `booking_markup_bps`; **no platform fee** (the platform is the seller), so markup is simply platform revenue and is not counted twice |

## Which website is a request on? (resolved on the server)

[deps.get_widget_context](../app/platform/deps.py) is the single place every public route and the planner chat use:

| Request | Owner (`ctx.agency`) |
|---|---|
| No `X-Agency-Key` (any root URL: `/`, `/flights`, `/hotels`, `/trip-planner`…) | the platform-owned agency, `ctx.is_main = True` |
| Valid `X-Agency-Key` (the frontend sends it for `?agy=<slug>` / `?agency=<key>` visits) | that independent agency |
| Malformed or unknown key | 403 "link isn't valid" |
| Suspended / pending agency | 403 "currently unavailable" |

The client never states an owner: an `agency_id` in a request body is ignored, and a made-up key is rejected. `GET /api/public/context` keeps returning **no agency branding** for the main site, and also for `?agy=<main slug>` or the main agency's key, so the main site never becomes a microsite and never needs a query parameter.

`ctx.marketplace_agency_id` is `None` for the main site: it *is* the marketplace, so packages and popular searches stay platform-wide exactly as before. An independent widget sees only its own.

### The browser

[tenant.ts](../frontend/src/lib/tenant.ts): a **full page load without `?agy=` / `?agency=` is the main website**, whatever the tab visited earlier (the stored agency is cleared once per document load). Links inside an agency site always carry the parameter (`tenant.href`), so nothing legitimate relied on the old carry-over. Verified with a small simulation (hard load after an agency visit resolves to no agency; `?agy=` and `?agency=` still win; client-side navigation keeps the resolved agency).

Future custom domains and subdomains only need a new way to arrive at the same `ctx.agency` (a host-to-agency lookup beside the key lookup); ownership of leads, bookings and events is already by agency id.

## Ownership rules

| Record | Owner | Anonymous? | Notes |
|---|---|---|---|
| `threads` (planner sessions) | `ctx.agency_id` at creation | yes (visitor id only) | resuming checks the owner matches the caller's context |
| `leads` | `ctx.agency_id` | never: created only when the visitor submits contact details | an anonymous visit creates **no** lead; dedupe by email/phone within the agency |
| `activity_events` | `ctx.agency_id` | yes (per-agency pseudonymous `visitor_ref`) | not deleted; no retention policy |
| `price_alerts` | `ctx.agency_id` | no (email given) | |
| Bookings (`flight_order_requests`, ledger) | the agency whose context made the booking | no | repriced server-side; ownership never from client input |
| Marketplace package enquiries | the **package's** agency | no | the main site only fronts the marketplace; the lead belongs to whoever sells the package |

Records are never transferable through client input. Ownership never changes after creation (no transfer endpoint exists).

### Migration of existing data

Before this change direct traffic had `agency_id = NULL`, which has only ever meant "direct traffic on the platform's own site". At startup the seed assigns exactly those rows (`threads`, `leads`, `activity_events`, `price_alerts` where `agency_id IS NULL`) to the main agency, once, idempotently. Rows owned by independent agencies are never touched. Nothing is deleted. Rollback: the assignment is a plain `UPDATE`; `UPDATE <table> SET agency_id = NULL WHERE agency_id = <main id>` restores the previous state. Known side effect: events written before and after the change for the same browser have different `visitor_ref` pseudonyms (the pseudonym is per agency), so a returning pre-migration visitor appears as a new visitor in the main dashboard.

## Dashboards and permissions

| Who | Can |
|---|---|
| Public visitor | browse, search, submit inquiries; no dashboard API (401) |
| Independent agency staff | only their own agency's data; `/api/admin/*` is 403 (including the main agency endpoints) |
| Main-agency staff (users created in the main agency, through its Team page) | exactly what independent staff can do, for the main agency; **no super-admin rights** |
| Super admin | the admin console, all agencies, and an explicit way into the main agency's dashboard |

### The acting session (super admin → main agency dashboard)

`POST /api/admin/main-agency/session` (super admin only, audited as `main_agency.session`) returns a **separate, short-lived (≤ 8 h) token** carrying `act = <main agency id>`. [get_current_user](../app/platform/deps.py) honours it only if the user is *still* a super admin in the database and the claim equals the platform-owned agency's id; anything else is a 401. Inside it the user is an **agency_admin of the main agency**: every agency screen works, and **every `/api/admin` route refuses it** (including starting another session). So it widens nothing; leaving it (the banner's *Back to Super Admin*) just drops the token.

The frontend keeps it in `sessionStorage` (this tab only); the admin's own session in `localStorage` and other tabs are untouched. Entry points: the **Open dashboard** button on the main-site card of the admin overview and on the main agency's row in *Agencies*.

The agency dashboard hides what doesn't apply to the platform itself: the credits chip, *Billing & credits*, and plan checkout (`POST /billing/checkout` answers 409).

The main website uses no credits at all (it is never paused, nothing is debited) and its revenue is simply what it sells: booking markup today. The admin overview's main-website card shows that per currency. See [CREDITS_AND_PRICING.md](CREDITS_AND_PRICING.md).

When an independent agency is **unpublished** (credits ran out and the 30-day grace is over), customers on its page are sent to the main website with a *Continue on Plan To Travel* button; what they do there is owned by this agency: its leads, its bookings, its revenue, never the unpublished agency's. See [CREDITS_AND_PRICING.md](CREDITS_AND_PRICING.md).

## Payments: one flow for the main site, agency websites and WhatsApp

Every traveller payment, whichever surface it came from, takes the same route:

1. The server reprices from the revalidated Duffel offer (`provider_base`) and adds the owning agency's markup (3–10 %, default 5 %): the card is charged `customer_facing`.
2. The payment is created with the configured travel payment provider (never Paddle); the lead/booking is owned by the agency of the request context (the main site's is the platform-owned agency, no slug needed).
3. Paddle's `transaction.completed` webhook marks the lead booked (`payment_collected_by = platform_paddle`), then issues the real Duffel order, paying Duffel `provider_base`, and writes a ledger row (`booking_ledger_entries`: provider base, agency markup, platform fee).
4. For an independent agency the platform later owes that agency its markup less the platform fee; this is settled **manually** (see Known limitations). The legacy 5 % `commission_cents` is recorded on the lead.

What differs for the platform's own agency, by design: its **platform fee is 0** and its **legacy commission is 0** (it would be paying itself), no commission invoice is raised if its staff mark a lead booked by hand, nothing is owed out, and there is no credit charge. The whole markup is platform revenue. Before the main agency existed the web booking endpoints answered 400 "Booking isn't available outside an agency's planner" for direct traffic; the main site can now take bookings through the same checkout.

## Reporting

`GET /api/admin/overview` keeps its platform-wide totals (`current`, `series`…) and adds `main_agency`: the main agency's own figures (`overview`) and `independent_current` = platform total minus the main agency, so main + independent = platform with nothing counted twice. Agency counts (`agencies.*`), the agency leaderboard, low-credit and pending lists, MRR and the popular-search warmers **exclude** the platform-owned agency (it is not a customer). `direct_searches` is now the main agency's trip searches. `GET /api/admin/agencies` lists the main agency first, flagged `is_platform_owned`; `GET /api/admin/main-agency` returns its record, team and stats.

## Events and attribution

The existing events (`session_started`, `trip_search`, `plan_generated`, `plan_downloaded`, `flight_search`, `hotel_search`, `package_enquiry`, `trip_combo_viewed`, booking events) are recorded with the context's agency id, so they land in whichever dashboard owns them. A visit is not a lead: leads and customers exist only after contact details are given. Not tracked today (and therefore not invented): generic page views, proposal views and per-product traffic sources; see Known limitations.

## Operating it

* First start after upgrading creates the agency and assigns legacy rows (check the log line `created the Plan To Travel main agency` / `assigned legacy direct-traffic records`).
* Set `SUPER_ADMIN_EMAIL` **before the first start** so new-lead and booking notifications reach someone; otherwise edit the main agency's contact email afterwards.
* Connect the main website's WhatsApp number like any agency's (admin → agency → WhatsApp).
* Booking on the main site needs a travel payment provider enabled exactly like an agency's; the main site is priced by the same commission policy and both halves of the markup are the platform's own revenue.

## Known limitations

* Generic page-view analytics and referrer/landing-page attribution do not exist in the product yet; only the events listed above.
* Hotel bookings are not ticketed through a provider yet (Duffel Stays returns 403), so they appear only as far as the existing flow goes.
* **Payouts to independent agencies are not automated or recorded**: the ledger says what is owed, but there is no payout table, statement or "mark settled" action yet; two overlapping revenue notions exist (the legacy 5 % `commission_cents` on the lead and the ledger's markup/platform fee) and should be consolidated before many agencies sell on the platform.
* Pre-migration visitors have different pseudonyms from post-migration ones (see Migration).
* The popular-search and package views of the main site are platform-wide by design (the marketplace), not main-agency-only.
