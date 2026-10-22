# Platform (B2B layer)

How travel agencies ("tenants") sit on top of the planner: tenancy, roles, credits, billing, packages, proposals, leads, bookings, refunds, WhatsApp, notifications, audit and analytics. Everything here is read from the code; where something is not implemented it says "Not found in code". Rationale and dated decisions live in [HISTORY.md](../HISTORY.md).

Main files: [app/platform/deps.py](../app/platform/deps.py), [app/platform/repo.py](../app/platform/repo.py), [app/platform/routers/](../app/platform/routers/), [app/db/schema.sql](../app/db/schema.sql), [app/config.py](../app/config.py).

## 1. Tenancy model

| Concept | Where | Detail |
|---|---|---|
| Tenant | `agencies` table (`schema.sql`) | `slug` (unique, immutable), `public_key` (unique), `status`, `credits_balance`, `plan_id`, `enabled_features`, branding, `display_currency`, `default_language`, `booking_markup_bps`, `refund_eligible`, `notify_new_leads` |
| Public key | `repo.generate_public_key`, `repo.rotate_public_key` | Publishable (non-secret) key, format `pk_[A-Za-z0-9_-]{16,64}` (`deps._AGENCY_KEY_RE`). Identifies the tenant only; abuse is bounded by the credit balance (comment in `schema.sql`). Rotation is agency-admin only (`POST /api/agency/settings/rotate-key`). |
| Widget identity | `deps.get_widget_context` | Reads headers `X-Agency-Key` and `X-Visitor-Id`. Returns a `WidgetContext(agency, visitor_id)`. No key means direct/marketplace traffic (`agency is None`). |
| Visitor id | `deps.clean_visitor_id` | Ignored unless it matches `^[A-Za-z0-9_-]{8,64}$`. |
| Slug front door | `routers/public.py` `GET /api/public/context` | `?agy=<slug>` resolves once to the real `public_key`, which the frontend then sends as `X-Agency-Key` ([frontend/src/lib/tenant.ts](../frontend/src/lib/tenant.ts)). |
| Visitor privacy | `security.visitor_ref` | The raw visitor id is the credential for a thread, so analytics tables store only an HMAC pseudonym, salted per agency (`activity_events.visitor_ref`). The same browser gets a different ref per agency. |

### How scoping is enforced

1. **Widget requests** (`/api/public/*`, `/api/threads/*`): `resolve_agency_key` returns `(None, "invalid")` for a malformed or unknown key and `(agency, "inactive")` when `status != 'active'`. `get_widget_context` turns both into HTTP 403. So only an `active` agency's widget works.
2. **Dashboard requests** (`/api/agency/*`): the agency id comes from the user's DB row, never from the request. `get_current_user` re-reads role, `agency_id`, `is_active` and `password_changed_at` from the database on every request, so a role change, deactivation or password reset takes effect immediately, and tokens issued before a password change are rejected.
3. **Repository layer**: tenant-owned reads/writes take `agency_id` and put it in the `WHERE` clause, e.g. `repo.get_agency_lead(agency_id, lead_id)` (`l.id = $1 AND l.agency_id = $2`), `get_agency_package`, `get_custom_proposal(proposal_id, agency_id)`, `get_trip_plan(plan_id, agency_id)`, `get_flight_order_request_for_agency`. Cross-tenant listings exist only as separate functions used by super-admin routes (`list_all_leads`, `list_all_bookings`).
4. **Super-admin router**: `APIRouter(prefix="/api/admin", dependencies=[Depends(require_super_admin)])` in `routers/admin.py`.
5. **Dashboard login does not check `agencies.status`**: `get_current_user` and `login` check only the user's `is_active`. Only the traveler widget and the live-package condition (`a.status = 'active'`) gate on agency status. Blocking dashboard login for a pending or suspended agency: Not found in code.
6. **Caching**: `repo.get_agency`, `get_agency_by_public_key` (30 s TTL), `get_agency_by_slug` go through Redis ([app/platform/cache.py](../app/platform/cache.py)); `update_agency` and `_adjust_credits_conn` invalidate the id and slug keys. A rotated key's old cache entry is left to expire.

## 2. Roles and permissions

Roles come from `users.role` (CHECK `super_admin | agency_admin | agency_agent`). A DB constraint ties role to tenant: `CHECK ((role = 'super_admin') = (agency_id IS NULL))`.

Dependencies in [deps.py](../app/platform/deps.py):

| Dependency | Rule | Failure |
|---|---|---|
| `get_current_user` | Valid bearer JWT and active user whose password was not changed after `iat` | 401 |
| `require_super_admin` | `role == 'super_admin'` | 403 |
| `require_agency_user` | role in `AGENCY_ROLES` and `agency_id` set | 403 |
| `require_agency_admin` | `require_agency_user` plus `role == 'agency_admin'` | 403 |

What each role can do (from the `Depends(...)` on routes in `routers/agency.py` and `routers/admin.py`):

| Capability | agency_agent | agency_admin | super_admin |
|---|---|---|---|
| Overview, visitors, activity, leads (list/detail/update/CSV), bookings list/detail/totals, proposals, trip plans, AI planner, WhatsApp panel/reply/resume-AI, billing view, refund quote, settings view, team list | yes | yes | no (own `/api/admin/*` equivalents) |
| Cancel-quote for a booking | yes | yes | no |
| Cancel-confirm for a booking (irreversible) | no | yes | no |
| Create/edit/withdraw packages, package uploads, AI package copy | no | yes | no |
| Billing checkout, pay invoice, cancel own invoice, request refund | no | yes | no |
| Edit settings, rotate public key, WhatsApp test/setup request, add/toggle team members | no | yes | no |
| Create/approve/suspend agencies, adjust credits, set `enabled_features`, `refund_eligible`, `booking_markup_bps`, plan | no | no | yes |
| Review packages, manage plans/invoices, provider switches, payment gateway, refund policy and approvals, audit log, demo requests, connect WhatsApp | no | no | yes |

Self-service fields are deliberately narrower than admin fields: `AgencySettingsUpdate` (`schemas.py`) omits `contact_email`, `enabled_features`, `refund_eligible` and `booking_markup_bps`; `AdminAgencyUpdate` includes them.

Auth hardening in [deps.py](../app/platform/deps.py) / [routers/auth.py](../app/platform/routers/auth.py): in-process sliding-window limiters (10 logins per email+IP per 15 min, 60 per IP per 15 min, 15 signups per IP per hour). The module notes they are single-instance only. JWT is HS256, TTL `jwt_ttl_hours` (12), see [security.py](../app/platform/security.py).

## 3. Agency lifecycle

`agencies.status` CHECK: `pending | active | suspended` (default `pending`).

| Transition | Code | Effect |
|---|---|---|
| Public signup | `POST /api/auth/signup` -> `repo.create_agency_with_owner(status="pending")` | Agency plus first `agency_admin` created in one transaction. Admins are notified (`notifications.notify_agency_signup`). |
| Admin-created | `POST /api/admin/agencies` | Created `pending`; with `activate=true` goes through `repo.approve_agency`. Audit action `agency.create`. |
| Approve / re-activate | `PATCH /api/admin/agencies/{id}` with `status="active"` -> `repo.approve_agency(id, settings.trial_credits)` | Sets `active`. Grants `trial_credits` (default 25) once, guarded by `trial_credits_granted` under `SELECT ... FOR UPDATE`, ledger reason `trial_grant`. Re-approving after a suspension never grants it twice. |
| Suspend | same `PATCH` with `status="suspended"` (or `pending`) | `repo.update_agency(status=...)`. Widget returns 403 "currently unavailable". |

Slug and uniqueness: `repo._unique_slug`; a taken name raises `repo.AgencyNameTaken`.

## 4. Credits and the append-only ledger

- `agencies.credits_balance` (CHECK `>= 0`) is the running total. `credit_transactions` (`delta`, `balance_after`, `reason`, `reference`, `created_at`) is the ledger.
- Single choke point: `repo._adjust_credits_conn` does `UPDATE agencies SET credits_balance = credits_balance + $delta ... WHERE credits_balance + $delta >= 0` and inserts the ledger row in the same transaction. It returns `None` (nothing changes) if a debit would go negative. The code never updates or deletes ledger rows.

Costs from [app/config.py](../app/config.py) (0 disables charging, the event is still tracked):

| Setting | Default | Charged where |
|---|---|---|
| `credit_cost_trip_search` | 1 | `agents/runner.py`: before each AI planner turn that starts a new search, and each "revise" resume. Blocking: with no credits the visitor gets an out-of-credits reply and a `search_blocked_no_credits` event. Refunded as `refund_failed_search` if the graph run throws. |
| `credit_cost_plan_download` | 1 | `routers/chat.py` via `record_billable_event("plan_downloaded", dedupe_key="search:<id>")`. Non-blocking: if the balance cannot cover it, the event is recorded with `credits_charged = 0`. Deduped, so the same plan is charged once (advisory lock on the key). |
| `credit_cost_flight_search` | 0 | `public.py` `/flights/search`, only when results exist. `_guard_search` returns 402 if balance is below cost. |
| `credit_cost_hotel_search` | 0 | same for `/hotels/search` |
| `trial_credits` | 25 | see lifecycle |

Ledger reasons found in code: `trial_grant`, `manual_adjustment` (admin, reference includes the admin email), `invoice_paid`, `trip_search`, `plan_downloaded`, `flight_search`, `hotel_search`, `refund_failed_search`, `refund` (refund clawback).

## 5. Plans, invoices, gateway choice

- `plans` (`billing_type` `monthly | annual | credits`, `price_cents`, `included_credits`). Seeded by [seed.py](../app/platform/seed.py): `starter-monthly` (4900 cents / 300 credits), `growth-monthly` (14900 / 1500), `scale-annual` (149000 / 20000), `credits-500` (3900), `credits-2000` (12900).
- `invoices`: `status` `pending | paid | cancelled | refunded`; `source` `agency` (self-service checkout, agency may cancel) or `admin` (platform-raised, for example a booking-commission invoice). Unique partial index allows one `pending` invoice per (agency, plan).
- Paying: `repo._mark_invoice_paid_conn` flips `pending -> paid` only if still pending (so a double click or redelivered webhook cannot double-grant), grants `invoices.credits`, and for monthly/annual plans sets `plan_id` and extends `current_period_end` by one month or year (`GREATEST(current_period_end, now()) + interval`).
- Gateways: `agency.py::_with_checkout_url` branches on `repo.get_primary_payment_gateway()` (a `platform_settings` row `primary_payment_gateway`, default `paddle`, changed at `PATCH /api/admin/payment-gateway`).
  - Paddle: returns `paddle_transaction_id` for the Paddle.js overlay.
  - Stripe: returns a hosted `checkout_url`.
  - Neither configured: the invoice stays `pending` for an admin to `POST /api/admin/invoices/{id}/mark-paid`.
- Webhooks: [paddle_webhook.py](../app/platform/routers/paddle_webhook.py) (`transaction.completed`, `adjustment.updated`) and [stripe_webhook.py](../app/platform/routers/stripe_webhook.py) (`checkout.session.completed`). Both verify signatures and are 404 when their secret is unset. Invoice payments dedupe by event id (`stripe_events`, `paddle_events`); traveler booking payments are idempotent per gateway reference on the lead. Gateway fallback: the billing page itself reconciles pending Paddle invoices on every load, and `sync-stripe` / `sync-paddle` endpoints exist.
- The traveller-facing payment is a separate provider adapter (`TRAVEL_PAYMENT_PROVIDER`, default `none`), never Paddle: see [TRAVEL_PAYMENT_ARCHITECTURE.md](TRAVEL_PAYMENT_ARCHITECTURE.md) and [FLIGHT_BOOKING.md](FLIGHT_BOOKING.md).
- Legacy commission: marking a lead `booked` with a `booking_value_cents` creates a one-off `source='admin'` invoice for `booking_commission_bps` (default 500 = 5%), only the first time (`leads.commission_invoice_id` set), see `repo.update_agency_lead`.

## 6. Packages, approval and promotion windows

Table `packages`; stored `status` is `pending | approved | rejected | removed`. `effective_status` is derived in SQL (`_PACKAGE_SELECT`): `expired` if approved and `ends_at < now()`, `scheduled` if approved and `starts_at > now()`, `live` if approved otherwise. No background job is needed.

| Step | Code |
|---|---|
| Agency admin creates | `POST /api/agency/packages` -> `pending`; admins notified (`notify_package_submitted`) |
| Any content edit | `repo.update_agency_package` resets to `pending` and clears the review note, so an approved package cannot be changed unreviewed |
| Super admin review | `POST /api/admin/packages/{id}/review` with `action` `approve | reject | remove`; `starts_at`/`ends_at` are applied only on approve, and `PackageReview` requires `ends_at > starts_at`. Audit action `package.review`. |
| Public visibility | `_LIVE_PACKAGE_CONDITION`: approved, agency active, inside the window. On an agency widget only that agency's packages appear; with no key, the marketplace shows all agencies' live packages. Gated by the `packages` feature flag. |
| Ranking | `popularity_score = views + enquiries * 5` from `activity_events` (`package_view`, `package_enquiry`) |
| Cache | live list cached 20 s under prefix `packages:live:`; any create/edit/withdraw/review clears the prefix |

An enquiry (`POST /api/public/packages/{id}/enquiry`, 10 per IP per hour) upserts a lead for the owning agency with `source='package_enquiry'`.

## 7. Proposals and trip plans

| Object | Table | Notes |
|---|---|---|
| AI-drafted proposals | not persisted until sent; `sent_proposals` logs sends (`channel` `email | whatsapp`, price snapshot, `pdf_url`) | `proposals.py`: up to 3 tiers (budget, comfort, premium) from flights/hotels the planner already found; the LLM writes copy only, prices come from fetched options. |
| Custom proposals | `custom_proposals` | Ordered JSONB `blocks` (`text | image | link`), `is_template`, public `share_token` (never the numeric id). PDF via [proposal_pdf.py](../app/platform/proposal_pdf.py). |
| Trip plans | `trip_plans` | Structured itinerary (`flight`/`hotel` JSONB, `itinerary_text`), `source` `manual | ai | ai_chat`, `share_token`. AI drafting in [trip_plans.py](../app/platform/trip_plans.py) is a one-shot draft, nothing persisted until saved. |

Share links are served unauthenticated at `GET /api/public/proposals/{share_token}` and `/api/public/trip-plans/{share_token}` (plus `/pdf`). Sending: `send-email` and `send-whatsapp` routes on each object.

## 8. Leads and lead scoring

`leads` is created by `repository.upsert_lead` from: PDF download (`plan_download`), package enquiry, WhatsApp first message (`whatsapp`), flight/hotel booking (`flight_booking`, `flight_booking_hold`, `hotel_booking`). Pipeline status CHECK: `new | contacted | quoted | booked | lost`. New leads trigger `notifications.notify_new_lead` if `agencies.notify_new_leads` is on.

Score, computed on read in `repo._lead_score` (no stored column; 0-100, capped):

| Component | Points |
|---|---|
| Plans generated (`plans_count`) | `min(count, 5) * 8` (max 40) |
| Status | new 0, contacted 8, quoted 20, booked 35, lost 0 |
| Recency of last plan (or `updated_at`) | at most 2 days 20, at most 7 days 10 |
| Contact info | email and phone 10, one of them 5 |
| `booking_value_cents` set | 15 |

Labels (`_lead_score_label`): `cold` 0-30, `warm` 31-60, `qualified` 61-80, `high_intent` 81+. `is_stale` is also computed live: status in new/contacted/quoted and `updated_at` older than 5 days.

## 9. Bookings dashboard

A "booking" is a lead row with a real purchase, joined to `flight_order_requests` (`repo._BOOKING_SELECT`). Derived `booking_status`: `failed`, `on_hold`, `booked` (flight order booked, or `payment_collected_by` set, or lead `booked`), else `pending`. Routes: `GET /api/agency/bookings`, `/bookings/totals`, `/bookings/{lead_id}`; admin equivalents at `/api/admin/bookings`. Totals are grouped per currency, never summed across currencies, and merge the legacy lead figures with `booking_ledger_entries` (`get_booking_ledger_totals`, net of `reversed` rows). Pricing and lifecycle: [FLIGHT_BOOKING.md](FLIGHT_BOOKING.md).

## 10. Refunds

Policy and state machine are documented in [refunds.py](../app/platform/refunds.py); data in `refund_requests`.

- Eligibility: `agencies.refund_eligible` must be true (default false, super-admin only), invoice `source='agency'`, status `paid`, paid within `refund_window_days` (default 7, `platform_settings`).
- Amount: proportional to unused credits, `min(invoice.credits, agency.credits_balance)`. Two deductions come out of the cash only: gateway pass-through fee (default 500 bps, or an exact prediction when there is a gateway reference) and the platform fee (default 300 bps). Both are `platform_settings` values (`refund_fee_bps`, `refund_platform_fee_bps`), editable at `PATCH /api/admin/refund-policy`.
- States: `pending -> processing` (admin approve, creates the gateway refund) `-> refunded` (confirmed; only now are credits clawed back via ledger reason `refund`, plan reverted if applicable, invoice set `refunded`) or `failed` / `cancelled`; `pending -> rejected`. One open request per invoice (partial unique index).
- Agency routes: `GET .../refund-quote`, `POST .../refund-request` (admin role). Admin routes: approve, reject, sync, cancel, mark-refunded under `/api/admin/refund-requests/{id}/...`.
- Paddle wallet: `paddle_wallet_state`/`paddle_wallet_ledger` is a self-tracked balance estimate; its migration comment states it can drift from Paddle's books.
- Refunds of a traveler's flight booking are a different path (cancellation), see [FLIGHT_BOOKING.md](FLIGHT_BOOKING.md).

## 11. WhatsApp channel and human takeover

- Per-agency channel: `agency_whatsapp_channels` (phone number id, access token and optional app secret stored encrypted with [crypto.py](../app/platform/crypto.py)). Connected only by a super admin (`POST /api/admin/agencies/{id}/whatsapp`); the agency submits a setup request (`whatsapp_setup_requests`, one pending per agency).
- Inbound: `POST /api/whatsapp/webhook`. Signature (`X-Hub-Signature-256`) is verified only when the channel has an app secret; otherwise payloads are trusted (comment in `schema.sql`). Messages are matched to an agency by `phone_number_id` and fed into the same LangGraph planner as the web widget; voice notes are transcribed first.
- Human takeover: `whatsapp_conversations.human_takeover`. Set true when an agent replies (`POST /api/agency/leads/{id}/whatsapp/reply`); while true the AI records the traveler's message but does not answer. Released by: `POST .../whatsapp/resume-ai`; auto-release when the traveler's earlier message went unanswered for `whatsapp_takeover_auto_release_minutes` (5); the proactive sweep `whatsapp_takeover_sweep_loop` (every 60 s, also runs the abandonment nudge after `whatsapp_abandonment_nudge_minutes` = 180, max age 14 days); or a traveler reply that matches a sent proposal choice.
- Live push to the dashboard: WebSocket `/api/agency/ws` via in-process [ws_manager.py](../app/platform/ws_manager.py) (single-process, see the module docstring).

## 12. Demo requests

`POST /api/public/demo-request` (5 per IP per hour) saves to `demo_requests` (`status` `new | contacted | scheduled | completed | dismissed`), then best-effort notifies the platform team and sends the requester a confirmation ([notifications.py](../app/platform/notifications.py), with a Google Calendar quick-add link built from `preferred_at`). Admin: `GET/PATCH /api/admin/demo-requests`.

## 13. Email notifications

Transport: SMTP only ([email_gateway.py](../app/platform/email_gateway.py)), enabled when `smtp_host` and `smtp_from_email` are set. HTML in [email_templates.py](../app/platform/email_templates.py). All sends are best-effort: failures are logged and never fail the originating request. Traveler-facing mail uses the agency name as display name and the agency's contact email as Reply-To; the From address is always the platform's.

Functions in [notifications.py](../app/platform/notifications.py): demo request (team and requester), enquiry confirmation, booking payment confirmation, proposal sent, itinerary ready, new lead (agency, gated by `notify_new_leads`, goes to `lead_notification_email` else `contact_email`), price-alert (traveler and agency lead), invoice paid, refund requested and refund status, WhatsApp setup requested, agency signup, package submitted, booking fulfilment failed (platform alert).

## 14. Audit log

`admin_audit_log` (`admin_user_id`, denormalised `admin_email`, `agency_id` with `ON DELETE SET NULL`, `action`, `details` JSONB). Written by `repo.record_admin_action` after the mutation succeeds, and a write failure is not swallowed. Actions written by `routers/admin.py`: `agency.create`, `agency.update`, `agency.credits_adjust`, `agency.whatsapp_connect`, `agency.whatsapp_disconnect`, `whatsapp_request.dismiss`, `demo_request.status_update`, `user.active_toggle`, `user.password_reset`, `package.review`, `plan.create`, `plan.update`, `invoice.create`, `invoice.mark_paid`, `invoice.cancel`, `provider.status_update`, `payment_gateway.set_primary`, `refund_policy.update`, `refund_request.approve`, `refund_request.reject`, `refund_request.cancel`, `refund_request.refunded_manually` (distinct values are also queryable at `GET /api/admin/audit-log/actions`). Read at `GET /api/admin/audit-log`. `record_admin_action` is called only from `routers/admin.py`; agency-user actions are not audit-logged (Not found in code).

## 15. Feature flags per agency

`agencies.enabled_features` JSONB, default all true for `plan_with_ai`, `flights`, `hotels`, `packages`, `popular_searches` (`deps.AGENCY_FEATURE_KEYS`). Super-admin only (`AdminAgencyUpdate`). `deps.require_feature(ctx, key)` is a no-op for direct traffic, 403 when the flag is false, and treats a missing key as enabled.

Enforced server-side in: `/flights/search`, `/hotels/search`, `/packages`, `/popular-searches`, and the AI chat thread creation (`plan_with_ai`, `routers/chat.py`). Not enforced on the `fare-options`, `extras`, `book`, `hotels/book` routes: Not found in code. The flags are also returned in the branding payload so the UI hides tabs.

Platform-wide kill switches are separate: `provider_status` (for example `duffel_flights`, `duffel_stays`) at `PATCH /api/admin/providers/{provider}`.

## 16. Analytics events (`activity_events`)

Columns: `agency_id` (NULL = direct traffic), `thread_id`, `visitor_ref`, `event_type`, `metadata` JSONB, `created_at`. Written by `repo.record_event` / `record_billable_event` (the latter also debits credits and dedupes). The agency's own internal AI planner is excluded (`internal` flag in `agents/runner.py`).

Event types written in code: `session_started`, `trip_search`, `plan_generated`, `plan_downloaded`, `search_blocked_no_credits`, `flight_search`, `hotel_search`, `trip_combo_viewed`, `package_view`, `package_enquiry`, `flight_booking`, `flight_booking_hold`, `flight_booking_hold_payment`, `hotel_booking`.

Dashboards: [analytics.py](../app/platform/analytics.py) (`agency_overview`, `list_visitors`, `get_visitor`, `platform_overview`, `agency_stats`) with a 60 s in-process TTL cache per (function, args). Funnel counts come from `_FUNNEL_SQL`. Note from the module docstring: the platform-wide unique-visitor count counts (agency, browser) pairs because refs are per agency.

Flight and hotel searches also feed Popular Searches counters in the same transaction, see [POPULAR_SEARCHES.md](POPULAR_SEARCHES.md). Retention: no deletion or retention code for `activity_events` was found; the dashboard `days` query parameter allows 1 to 365 (`agency.py`, `Days`). A retention policy: Not found in code.

## 17. Known single-instance limits (as documented in code)

In-process: login/signup/search limiters (`deps.py`, `public.py`), `ws_manager`, analytics TTL cache, the Popular Searches memory layer. Each module comments that multi-instance would move this to Redis or Postgres.
