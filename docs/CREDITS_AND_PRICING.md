# Credits, the zero-credit lifecycle, and pricing

## Who pays for what

| Surface | Credits | Revenue |
|---|---|---|
| Plan To Travel main website | none: the platform's own agency is unmetered, never in grace, never unpublished | everything it sells, today the booking markup (no platform fee, no legacy commission, nothing owed out). Shown on the admin overview's main-website card |
| Independent agency website, widget, WhatsApp | per billable action (below) | the agency keeps its markup on bookings; the platform keeps a platform fee per booking and sells plans and credit packs |

## What costs credits

All amounts are settings (`config.py` / `.env`). Every charge **takes what the agency has, down to zero, and never refuses work that already happened**; the platform's own agency is never charged; each charge is recorded as an event and a credit transaction.

| Action | Setting | Default | Charged when |
|---|---|---|---|
| AI trip request (web or WhatsApp, also an agency's own planner chat) | `CREDIT_COST_TRIP_SEARCH` | 1 | each planning turn that starts a search |
| Plan PDF download by a traveller | `CREDIT_COST_PLAN_DOWNLOAD` | 1 | once per plan |
| **Booking** | `CREDIT_COST_BOOKING` | **5** | once per confirmed booking (flight ticketed, hotel paid), safe against webhook replays |
| **New lead** (enquiry, checkout, plan download, WhatsApp first message) | `CREDIT_COST_LEAD` | **1** | once per NEW lead, never for a returning one |
| **AI proposals for a lead** | `CREDIT_COST_PROPOSAL` | **2** | each time the three-tier set is generated |
| **Agency-side AI trip plan** (one-shot generate / from text) | `CREDIT_COST_AGENCY_PLAN` | **1** | after a successful draft |
| Flight and hotel searches | `CREDIT_COST_FLIGHT_SEARCH` / `HOTEL_SEARCH` | 0 | free, but need the planner to be live |
| Manual proposals, manual trip plans, sending, saving | none | | free |

## The zero-credit lifecycle

| Stage | When | Planner | Emails to the agency |
|---|---|---|---|
| **Active** | credits above 0 | fully live | one low-credit warning at `LOW_CREDIT_THRESHOLD` (20) per top-up cycle |
| **Grace** | credits reach 0; 30 days from that moment (`ZERO_CREDIT_GRACE_DAYS`, the clock is `agencies.credits_zero_since`) | **fully online**, searches, plans, enquiries and bookings keep working (nothing left to charge, so they are free) | on day 0 ("credits used up, online until DATE"), then reminders with 14, 7 and 1 days left |
| **Unpublished** | grace over | the URL still opens; nothing that does work runs (402); customers see "Continue on Plan To Travel"; the agency's own AI drafting is off; WhatsApp customer messages are saved but get no automated work | "your planner is unpublished", then "a customer tried to use your planner" (below) |
| **Back to active** | any top-up (plan, pack, admin adjustment) | immediately | |

An agency that was already at zero before this existed gets a **fresh** 30 days from the first sweep; nobody is unpublished by a missing timestamp. Existing, already-paid orders and holds are never blocked, and webhooks still complete a booking that has been paid.

### What happens to customers of an unpublished agency

* The page shows a banner and a **Continue on Plan To Travel** button. It does a full page load of the main website, so whatever the customer then does (search, plan, enquire, **book**) belongs to the **main agency**: its lead, its booking, its revenue; none of it ever reaches the unpublished agency's dashboard.
* Anything a customer tries on the offline page (search, plan, enquiry, booking, download, WhatsApp message, or the button) is noted **without personal data** (`agency_missed_activity`), and the agency is emailed a summary of what happened, at most once per six hours: "someone tried to book / enquire / download / message; add credits to republish". Bookings customers wanted to make went to the main site and are not the agency's.
* WhatsApp: the customer's message is kept in the agency's inbox so a person can answer it, and the customer is told once per six hours that a travel agent will reply personally.

### Emails

Sent by an hourly sweep (`credit_lifecycle.credit_lifecycle_loop`) and, for missed activity, at the moment a customer is turned away. Each email is claimed in `agency_notice_log` first, so none is sent twice, two workers sweeping at once cannot double-send, and an email that failed to send is released and retried on the next sweep. They need SMTP configured (`smtp_enabled`); without it nothing is claimed and nothing is lost: they go out once SMTP works.

## Plans: fees, seats, renewals

* **Tiered platform fee**: `plans.platform_fee_bps` overrides the global `BOOKING_PLATFORM_FEE_BPS` for agencies on that plan (NULL = global). Fresh installs seed Starter 1.5 %, Growth 1.0 %, Scale 0.5 %. **Existing plans are not changed** (edit them in Admin, Plans: *Platform fee (bps)* and *Team seats*), because that would silently change live agencies' economics.
* **Seat limit**: `plans.max_team_seats` (NULL = unlimited) is enforced when adding or reactivating a team member (409 with the limit). Fresh installs seed Starter 2, Growth 5, Scale unlimited.
* **Renewals**: for monthly and annual plans, when the period ends within 7 days the sweep creates a pending renewal invoice (the normal invoice and Paddle checkout) and emails a "pay and renew" link; paying it adds the plan's credits and extends the period through the existing payment flow.

## Not built, and why

* **Credits that expire** (subscription credits lapsing at renewal, packs valid 12 months): needs credit "buckets" with their own balances and consumption order, a larger accounting change. Credits still never expire.
* **True recurring billing and auto top-up with a saved card**: needs Paddle subscriptions or saved payment methods (new webhook flows and a live Paddle account to verify). The renewal invoice and email above is the safe interim.
* **Booking-protecting variants** (for example letting a paid plan keep booking at zero credits indefinitely): the grace period is the policy chosen; changing it is a small edit to `deps.service_state`.

## Suggested ladder (starting point, adjust to your costs)

An AI plan costs the platform about $0.004–0.01 and a credit sells for $0.07–0.16, so credits are comfortably profitable and the larger lever is booking volume: Free trial 25 credits once; Starter $49 / 300 credits / 2 seats / 1.5 % fee; Growth $149 / 1,500 credits / 5 seats / 1.0 % fee; Scale $1,490 per year / 20,000 credits / unlimited seats / 0.5 % fee; packs $19 per 100 and $79 per 500.
