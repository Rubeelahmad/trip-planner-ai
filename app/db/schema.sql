-- Travel payments no longer go through Paddle (see docs/TRAVEL_PAYMENT_ARCHITECTURE.md): the column that held the payment
-- provider's reference is renamed to the provider-neutral `payment_reference` on the travel tables. This runs before anything
-- else so a database created by an earlier version is migrated in place (invoices.paddle_transaction_id is agency SaaS billing
-- and keeps its name). Safe to re-run.
DO $$
DECLARE t text;
BEGIN
    FOREACH t IN ARRAY ARRAY['leads', 'flight_order_requests', 'payment_links', 'booking_cases', 'booking_refund_requests', 'bookings']
    LOOP
        IF EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema = current_schema() AND table_name = t AND column_name = 'paddle_transaction_id')
           AND NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema = current_schema() AND table_name = t AND column_name = 'payment_reference') THEN
            EXECUTE format('ALTER TABLE %I RENAME COLUMN paddle_transaction_id TO payment_reference', t);
        END IF;
    END LOOP;
END $$;
ALTER INDEX IF EXISTS idx_leads_paddle_transaction RENAME TO idx_leads_payment_reference;

-- Application tables for the trip-planner chat product.
-- LangGraph's Postgres checkpointer (langgraph-checkpoint-postgres) manages
-- its own `checkpoints` / `checkpoint_writes` / `checkpoint_blobs` tables
-- separately via AsyncPostgresSaver.setup() — this file only owns the
-- application-level "what did the user search for, and what did we return"
-- history, which is what the product/UI queries directly.

CREATE TABLE IF NOT EXISTS threads (
    id UUID PRIMARY KEY,
    title TEXT NOT NULL DEFAULT 'New trip',
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS messages (
    id BIGSERIAL PRIMARY KEY,
    thread_id UUID NOT NULL REFERENCES threads(id) ON DELETE CASCADE,
    role TEXT NOT NULL CHECK (role IN ('user', 'assistant', 'system')),
    content TEXT NOT NULL,
    metadata JSONB NOT NULL DEFAULT '{}'::jsonb,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_messages_thread_created
    ON messages (thread_id, created_at);

CREATE TABLE IF NOT EXISTS trip_searches (
    id BIGSERIAL PRIMARY KEY,
    thread_id UUID NOT NULL REFERENCES threads(id) ON DELETE CASCADE,
    query TEXT NOT NULL,
    trip_request JSONB,
    flights_result JSONB,
    hotels_result JSONB,
    weather_result JSONB,
    itinerary TEXT,
    status TEXT NOT NULL DEFAULT 'pending'
        CHECK (status IN ('pending', 'awaiting_human', 'completed', 'failed')),
    guardrail_notes JSONB NOT NULL DEFAULT '[]'::jsonb,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    completed_at TIMESTAMPTZ
);

CREATE INDEX IF NOT EXISTS idx_trip_searches_thread_created
    ON trip_searches (thread_id, created_at);

-- A lead is captured once (name/email/phone, all required client-side)
-- right before a PDF download. Matched by email OR phone on every submit
-- (see repository.upsert_lead) so a returning visitor's new trips link to
-- their existing record instead of creating a duplicate person.
CREATE TABLE IF NOT EXISTS leads (
    id BIGSERIAL PRIMARY KEY,
    name TEXT NOT NULL,
    email TEXT,
    phone TEXT,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_leads_email ON leads (email);
CREATE INDEX IF NOT EXISTS idx_leads_phone ON leads (phone);

-- ADD COLUMN IF NOT EXISTS rather than folding this into the CREATE TABLE
-- above, since CREATE TABLE IF NOT EXISTS is a no-op (doesn't add columns)
-- against a database that already has trip_searches from before this
-- column existed.
ALTER TABLE trip_searches ADD COLUMN IF NOT EXISTS lead_id BIGINT REFERENCES leads(id);
CREATE INDEX IF NOT EXISTS idx_trip_searches_lead ON trip_searches (lead_id);

-- =============================================================================
-- B2B platform: travel agencies (tenants) embed the planner on their own
-- site; every visitor session, search, generated plan, and PDF download is
-- attributed to the agency, billed against its credits, and surfaced in its
-- dashboard. The platform operator (super admin) manages agencies, pricing,
-- invoices, and package-promotion requests.
-- =============================================================================

CREATE TABLE IF NOT EXISTS plans (
    id BIGSERIAL PRIMARY KEY,
    code TEXT NOT NULL UNIQUE,
    name TEXT NOT NULL,
    billing_type TEXT NOT NULL CHECK (billing_type IN ('monthly', 'annual', 'credits')),
    price_cents INTEGER NOT NULL DEFAULT 0 CHECK (price_cents >= 0),
    currency TEXT NOT NULL DEFAULT 'USD',
    included_credits INTEGER NOT NULL DEFAULT 0 CHECK (included_credits >= 0),
    description TEXT NOT NULL DEFAULT '',
    features JSONB NOT NULL DEFAULT '[]'::jsonb,
    is_active BOOLEAN NOT NULL DEFAULT TRUE,
    sort_order INTEGER NOT NULL DEFAULT 0,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS agencies (
    id BIGSERIAL PRIMARY KEY,
    name TEXT NOT NULL,
    slug TEXT NOT NULL UNIQUE,
    contact_email TEXT NOT NULL,
    contact_phone TEXT,
    website TEXT,
    status TEXT NOT NULL DEFAULT 'pending'
        CHECK (status IN ('pending', 'active', 'suspended')),
    -- Publishable (non-secret) key embedded in the agency's widget snippet,
    -- same model as a Stripe publishable key: it only identifies the tenant,
    -- abuse is bounded by the agency's credit balance.
    public_key TEXT NOT NULL UNIQUE,
    brand_color TEXT NOT NULL DEFAULT '#d6136c',
    logo_url TEXT,
    -- What language a first-time traveler sees on this agency's widget
    -- before they've ever picked one themselves (see LanguageProvider.tsx —
    -- an explicit later choice, stored client-side, always overrides this).
    -- Settable by the agency itself (agency.py's /settings) or by a super
    -- admin (admin.py's agency update) — not detected from the visitor's
    -- own region, which the product deliberately doesn't do.
    default_language TEXT NOT NULL DEFAULT 'en' CHECK (default_language IN ('en', 'ar')),
    -- Which traveler-facing sections of this agency's widget are actually
    -- turned on — a super-admin-only entitlement (see admin.py's agency
    -- update; deliberately NOT agency-self-service), not a cosmetic
    -- preference: an agency that doesn't sell hotels, say, gets "hotels"
    -- set false so that tab/search is hidden AND rejected server-side
    -- (see deps.require_feature) rather than just quietly not working,
    -- which would read as the platform itself being broken. Every key
    -- defaults true so existing/new agencies keep full functionality
    -- unless a super admin deliberately turns something off.
    enabled_features JSONB NOT NULL DEFAULT
        '{"plan_with_ai": true, "flights": true, "hotels": true, "packages": true, "popular_searches": true}'::jsonb,
    plan_id BIGINT REFERENCES plans(id) ON DELETE SET NULL,
    credits_balance INTEGER NOT NULL DEFAULT 0 CHECK (credits_balance >= 0),
    trial_credits_granted BOOLEAN NOT NULL DEFAULT FALSE,
    current_period_end TIMESTAMPTZ,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- This agency's own customer-facing markup on a real flight booking's
-- provider price, in basis points (500 = 5%) — NULL means "use
-- settings.booking_markup_default_bps". Always clamped server-side to
-- [settings.booking_markup_min_bps, booking_markup_max_bps] regardless of
-- what's submitted here (see booking_pricing.quote_booking) — this column
-- can never itself put a booking outside the platform-wide range, even if
-- written directly. Distinct from the platform's own fee
-- (settings.booking_platform_fee_bps, not configurable per agency) and
-- from the legacy flat booking_commission_bps a manually-marked-booked
-- lead still uses (see leads.commission_cents) — see HISTORY.md for why
-- these three stayed separate rather than one combined field.
ALTER TABLE agencies ADD COLUMN IF NOT EXISTS booking_markup_bps SMALLINT;

CREATE TABLE IF NOT EXISTS users (
    id BIGSERIAL PRIMARY KEY,
    email TEXT NOT NULL UNIQUE,
    password_hash TEXT NOT NULL,
    full_name TEXT NOT NULL DEFAULT '',
    role TEXT NOT NULL CHECK (role IN ('super_admin', 'agency_admin', 'agency_agent')),
    agency_id BIGINT REFERENCES agencies(id) ON DELETE CASCADE,
    is_active BOOLEAN NOT NULL DEFAULT TRUE,
    last_login_at TIMESTAMPTZ,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    -- Bumped whenever this user's password is set/reset. Compared against
    -- a bearer token's `iat` claim on every request (see get_current_user)
    -- so resetting a password immediately invalidates any tokens issued
    -- before the reset, the same way deactivating a user does — without
    -- this, a stolen token would keep working for up to JWT_TTL_HOURS
    -- after the password that (presumably) leaked it was rotated.
    password_changed_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    -- A super admin belongs to no agency; every other role belongs to one.
    CHECK ((role = 'super_admin') = (agency_id IS NULL))
);

CREATE INDEX IF NOT EXISTS idx_users_agency ON users (agency_id);

-- Exactly one platform owner: the database refuses a second super_admin row. Created only when the table is already
-- clean, so an environment that somehow has several still starts (and logs it) instead of failing to boot.
DO $$
BEGIN
    IF (SELECT count(*) FROM users WHERE role = 'super_admin') <= 1 THEN
        CREATE UNIQUE INDEX IF NOT EXISTS uniq_single_super_admin ON users ((role)) WHERE role = 'super_admin';
    END IF;
END $$;

-- One-time "forgot password" links. Only a SHA-256 of the token is stored, so a database read can't be replayed
-- as a reset link; a token is single-use and short-lived.
CREATE TABLE IF NOT EXISTS password_reset_tokens (
    id BIGSERIAL PRIMARY KEY,
    user_id BIGINT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    token_hash TEXT NOT NULL UNIQUE,
    expires_at TIMESTAMPTZ NOT NULL,
    used_at TIMESTAMPTZ,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_password_reset_user ON password_reset_tokens (user_id);

-- ADD COLUMN IF NOT EXISTS for a database that already has `users` from
-- before this column existed — see its definition above for why it exists.
ALTER TABLE users ADD COLUMN IF NOT EXISTS password_changed_at TIMESTAMPTZ NOT NULL DEFAULT now();

-- Append-only ledger; agencies.credits_balance is the running total and is
-- only ever changed in the same transaction that writes a row here.
CREATE TABLE IF NOT EXISTS credit_transactions (
    id BIGSERIAL PRIMARY KEY,
    agency_id BIGINT NOT NULL REFERENCES agencies(id) ON DELETE CASCADE,
    delta INTEGER NOT NULL,
    balance_after INTEGER NOT NULL,
    reason TEXT NOT NULL,
    reference TEXT,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_credit_tx_agency_created
    ON credit_transactions (agency_id, created_at DESC);

CREATE TABLE IF NOT EXISTS invoices (
    id BIGSERIAL PRIMARY KEY,
    agency_id BIGINT NOT NULL REFERENCES agencies(id) ON DELETE CASCADE,
    plan_id BIGINT REFERENCES plans(id) ON DELETE SET NULL,
    description TEXT NOT NULL,
    amount_cents INTEGER NOT NULL CHECK (amount_cents >= 0),
    currency TEXT NOT NULL DEFAULT 'USD',
    credits INTEGER NOT NULL DEFAULT 0,
    status TEXT NOT NULL DEFAULT 'pending'
        CHECK (status IN ('pending', 'paid', 'cancelled')),
    -- 'agency' = the agency's own admin created it via self-service
    -- checkout, so they may also cancel it themselves; 'admin' = the
    -- platform team billed the agency directly (e.g. a custom invoice) —
    -- only the platform team can cancel one of those.
    source TEXT NOT NULL DEFAULT 'agency' CHECK (source IN ('agency', 'admin')),
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    paid_at TIMESTAMPTZ
);

CREATE INDEX IF NOT EXISTS idx_invoices_agency_created ON invoices (agency_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_invoices_status ON invoices (status);
ALTER TABLE invoices ADD COLUMN IF NOT EXISTS source TEXT NOT NULL DEFAULT 'agency';
-- Constraint can't be added inline via ADD COLUMN IF NOT EXISTS on repeat
-- runs, so it's added separately, itself guarded against re-creation.
DO $$ BEGIN
    ALTER TABLE invoices ADD CONSTRAINT invoices_source_check CHECK (source IN ('agency', 'admin'));
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

-- Stripe checkout state on an invoice. session_id is set the moment a
-- Checkout Session is created (before payment); payment_intent_id is
-- filled in once Stripe reports one (from the session or the webhook).
-- The unique index on session_id is what makes creating a session for an
-- already-in-progress invoice idempotent (see stripe_gateway.py).
ALTER TABLE invoices ADD COLUMN IF NOT EXISTS stripe_checkout_session_id TEXT;
ALTER TABLE invoices ADD COLUMN IF NOT EXISTS stripe_payment_intent_id TEXT;
CREATE UNIQUE INDEX IF NOT EXISTS idx_invoices_stripe_session
    ON invoices (stripe_checkout_session_id) WHERE stripe_checkout_session_id IS NOT NULL;

-- Every Stripe webhook event id we've successfully processed. Stripe
-- guarantees *at-least-once* delivery and explicitly recommends this exact
-- pattern (https://stripe.com/docs/webhooks#handle-duplicate-events) — a
-- webhook can be redelivered (retry after a slow/crashed handler, a
-- duplicate send) and must never grant credits or flip an invoice to paid
-- twice. Recorded in the same transaction as the effect it caused, so a
-- crash between "processed" and "recorded" can't happen.
CREATE TABLE IF NOT EXISTS stripe_events (
    event_id TEXT PRIMARY KEY,
    event_type TEXT NOT NULL,
    processed_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- Paddle equivalents of the two Stripe-specific columns/table above (see
-- app/platform/paddle_gateway.py) — kept as its own column pair rather than
-- generalizing stripe_checkout_session_id, so an invoice can show exactly
-- which gateway it was actually paid through without a separate column.
ALTER TABLE invoices ADD COLUMN IF NOT EXISTS payment_gateway TEXT CHECK (payment_gateway IN ('stripe', 'paddle', 'sandbox'));
ALTER TABLE invoices ADD COLUMN IF NOT EXISTS paddle_transaction_id TEXT;
CREATE UNIQUE INDEX IF NOT EXISTS idx_invoices_paddle_transaction
    ON invoices (paddle_transaction_id) WHERE paddle_transaction_id IS NOT NULL;

CREATE TABLE IF NOT EXISTS paddle_events (
    event_id TEXT PRIMARY KEY,
    event_type TEXT NOT NULL,
    processed_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- One pending invoice per (agency, plan) at a time — the DB-level backstop
-- against two concurrent checkout clicks both passing the "any pending
-- invoice for this plan already?" read-then-write check in the app and
-- inserting a duplicate. A custom (plan_id IS NULL) invoice isn't bounded
-- by this, since there's nothing meaningfully "duplicate" about two
-- distinct custom invoices.
CREATE UNIQUE INDEX IF NOT EXISTS idx_invoices_one_pending_per_plan
    ON invoices (agency_id, plan_id) WHERE status = 'pending' AND plan_id IS NOT NULL;

-- An agency's own curated travel package, submitted for promotion on the
-- platform. "expired"/"scheduled" aren't stored — they're derived from
-- starts_at/ends_at at read time, so a package drops off the public list
-- the moment its window closes without needing a background job.
CREATE TABLE IF NOT EXISTS packages (
    id BIGSERIAL PRIMARY KEY,
    agency_id BIGINT NOT NULL REFERENCES agencies(id) ON DELETE CASCADE,
    title TEXT NOT NULL,
    destination TEXT NOT NULL,
    duration_days INTEGER NOT NULL CHECK (duration_days > 0),
    price NUMERIC(12, 2) NOT NULL CHECK (price >= 0),
    currency TEXT NOT NULL DEFAULT 'USD',
    summary TEXT NOT NULL,
    highlights JSONB NOT NULL DEFAULT '[]'::jsonb,
    image_url TEXT,
    status TEXT NOT NULL DEFAULT 'pending'
        CHECK (status IN ('pending', 'approved', 'rejected', 'removed')),
    starts_at TIMESTAMPTZ,
    ends_at TIMESTAMPTZ,
    review_note TEXT,
    reviewed_at TIMESTAMPTZ,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_packages_agency ON packages (agency_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_packages_status ON packages (status);

-- Additional photos beyond the single `image_url` cover shot, uploaded to
-- cloud/local file storage (see app/platform/storage.py) — each entry is a
-- public URL, never file bytes, so the database stays small regardless of
-- how many/large the images are.
ALTER TABLE packages ADD COLUMN IF NOT EXISTS gallery_urls JSONB NOT NULL DEFAULT '[]'::jsonb;

-- The generated itinerary, uploaded to file storage as a PDF once a
-- traveler downloads it, so the link (not the file) is what's stored and
-- can be reopened/shared later (e.g. from the agency's leads CRM) without
-- regenerating it client-side.
ALTER TABLE trip_searches ADD COLUMN IF NOT EXISTS pdf_url TEXT;

-- Funnel/analytics event stream (session_started, trip_search,
-- flight_search, hotel_search, plan_generated, plan_downloaded,
-- package_enquiry). agency_id is NULL for direct (non-widget) traffic.
--
-- No raw visitor id column here on purpose: this table backs agency- and
-- admin-facing dashboard queries, and the raw X-Visitor-Id is also the
-- sole credential that authorizes reading/continuing/deleting a thread
-- (see app/routers/chat.py's _require_thread) — displaying it here would
-- let dashboard staff replay it to hijack that traveler's session, on the
-- platform site or on a *different* agency's widget. `visitor_ref` is a
-- one-way, per-agency pseudonym instead (see security.visitor_ref) —
-- stable enough to group/attribute by, useless for authenticating as that
-- browser. The real id lives only on `threads.visitor_id` below, which is
-- never surfaced through any agency/admin-facing API response.
CREATE TABLE IF NOT EXISTS activity_events (
    id BIGSERIAL PRIMARY KEY,
    agency_id BIGINT REFERENCES agencies(id) ON DELETE CASCADE,
    thread_id UUID REFERENCES threads(id) ON DELETE SET NULL,
    visitor_ref TEXT,
    event_type TEXT NOT NULL,
    metadata JSONB NOT NULL DEFAULT '{}'::jsonb,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_events_agency_created ON activity_events (agency_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_events_type_created ON activity_events (event_type, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_events_agency_visitor_ref ON activity_events (agency_id, visitor_ref, created_at DESC);
-- Matches repo.py's get_popular_flight_routes/hotel_cities/trip_destinations
-- WHERE clause exactly (event_type = X AND (agency_id = Y OR platform-wide)
-- AND created_at > window) — at a handful of agencies the two 2-column
-- indexes above are plenty, but once this table holds millions of rows
-- across thousands of agencies, a per-agency rollup benefits from
-- narrowing by event_type+agency_id together before the time-range scan
-- rather than residually filtering one of the two after using the other.
CREATE INDEX IF NOT EXISTS idx_events_type_agency_created ON activity_events (event_type, agency_id, created_at DESC);
-- Backs repo.record_billable_event's "already recorded/charged?" check.
CREATE INDEX IF NOT EXISTS idx_events_dedupe
    ON activity_events (event_type, (metadata->>'dedupe_key'));

-- Pre-aggregated popularity (Popular Searches page): one row per day, event
-- type, scope and route/city, bumped in the SAME transaction that records the
-- search event (repo._bump_popular_counts). The page reads a 30-day window of
-- these small rows instead of GROUP BY-ing every raw search event, so its cost
-- no longer grows with how many searches have ever been made. scope_agency_id
-- 0 = the whole platform (the public marketplace site); otherwise one agency.
-- key_a = origin (flights/trips) or city (hotels); key_b = destination ('' for
-- hotels). Raw events are untouched and remain the source of truth: this
-- table can always be rebuilt from them (repo.backfill_popular_counts).
CREATE TABLE IF NOT EXISTS popular_daily_counts (
    day DATE NOT NULL,
    kind TEXT NOT NULL,
    scope_agency_id BIGINT NOT NULL,
    key_a TEXT NOT NULL,
    key_b TEXT NOT NULL DEFAULT '',
    search_count BIGINT NOT NULL DEFAULT 0 CHECK (search_count >= 0),
    PRIMARY KEY (day, kind, scope_agency_id, key_a, key_b)
);
CREATE INDEX IF NOT EXISTS idx_popular_counts_lookup
    ON popular_daily_counts (kind, scope_agency_id, day DESC);

-- The last fully-built Popular Searches bundle per cache key (a durable
-- "last known good" behind Redis): if Redis is flushed or restarts, visitors
-- still get the previous bundle instantly while a fresh one builds, instead
-- of an empty page. One row per key, overwritten on every rebuild.
CREATE TABLE IF NOT EXISTS popular_snapshots (
    cache_key TEXT PRIMARY KEY,
    payload JSONB NOT NULL,
    generated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- "Notify me if this gets cheaper" subscriptions from the Popular Searches
-- page's flight/hotel preview cards (see repo.py's create_price_alert).
-- Storage + confirmation only today — a recurring job that re-checks
-- get_price_trend and actually dispatches a "price dropped" email isn't
-- part of this table, just the subscriber list it would read from.
CREATE TABLE IF NOT EXISTS price_alerts (
    id BIGSERIAL PRIMARY KEY,
    kind TEXT NOT NULL CHECK (kind IN ('flight', 'hotel')),
    origin TEXT,
    destination TEXT,
    city TEXT,
    email TEXT NOT NULL,
    phone TEXT,
    agency_id BIGINT REFERENCES agencies(id) ON DELETE SET NULL,
    observed_price NUMERIC(12, 2),
    currency TEXT,
    status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'notified', 'cancelled')),
    created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_price_alerts_pending ON price_alerts (kind, status, created_at DESC);

-- A database from before visitor_ref existed had a raw `visitor_id`
-- column here instead — drop it (its rows predate per-tenant pseudonyms
-- entirely, so there's nothing to migrate forward) and add the new one.
ALTER TABLE activity_events DROP COLUMN IF EXISTS visitor_id;
ALTER TABLE activity_events ADD COLUMN IF NOT EXISTS visitor_ref TEXT;

-- Tenant + visitor attribution on pre-existing tables. threads.visitor_id
-- stays the *raw* id (it's the actual auth check in _require_thread, only
-- ever compared against the same header the requesting browser sends —
-- never returned by any list/detail API response); visitor_ref is added
-- alongside it purely so agency-facing analytics can join threads to
-- activity_events by the same safe pseudonym instead of the raw id.
ALTER TABLE threads ADD COLUMN IF NOT EXISTS agency_id BIGINT REFERENCES agencies(id) ON DELETE SET NULL;
ALTER TABLE threads ADD COLUMN IF NOT EXISTS visitor_id TEXT;
ALTER TABLE threads ADD COLUMN IF NOT EXISTS visitor_ref TEXT;
-- True only for a thread created by routers/agency_planner.py (a logged-
-- in agency admin using their OWN internal AI chat planner, not a real
-- website visitor) — keyed off a synthetic visitor_id ("agencyuser-<id>")
-- that would otherwise be indistinguishable from genuine customer traffic
-- once hashed into visitor_ref. Excluded from the "Generated via website"
-- trip-plans tab (repo.list_agency_generated_trip_searches) and from
-- analytics event recording (app/agents/runner.py's `internal` param) so
-- an agency testing their own planner never inflates their own Visitors
-- count, funnel stats, or (per the same concern) ever gets miscounted as
-- a lead — though a lead never could be created from this path anyway,
-- since lead creation only ever happens via an explicit POST /api/leads
-- submission or an inbound WhatsApp message, neither of which this flow
-- triggers.
ALTER TABLE threads ADD COLUMN IF NOT EXISTS is_agency_internal BOOLEAN NOT NULL DEFAULT FALSE;
CREATE INDEX IF NOT EXISTS idx_threads_visitor ON threads (visitor_id, agency_id, updated_at DESC);
CREATE INDEX IF NOT EXISTS idx_threads_agency_visitor_ref ON threads (agency_id, visitor_ref);

ALTER TABLE agencies ADD COLUMN IF NOT EXISTS default_language TEXT NOT NULL DEFAULT 'en'
    CHECK (default_language IN ('en', 'ar'));
ALTER TABLE agencies ADD COLUMN IF NOT EXISTS enabled_features JSONB NOT NULL DEFAULT
    '{"plan_with_ai": true, "flights": true, "hotels": true, "packages": true, "popular_searches": true}'::jsonb;

ALTER TABLE leads ADD COLUMN IF NOT EXISTS agency_id BIGINT REFERENCES agencies(id) ON DELETE CASCADE;
ALTER TABLE leads ADD COLUMN IF NOT EXISTS status TEXT NOT NULL DEFAULT 'new'
    CHECK (status IN ('new', 'contacted', 'quoted', 'booked', 'lost'));
ALTER TABLE leads ADD COLUMN IF NOT EXISTS notes TEXT NOT NULL DEFAULT '';
ALTER TABLE leads ADD COLUMN IF NOT EXISTS source TEXT NOT NULL DEFAULT 'plan_download';
CREATE INDEX IF NOT EXISTS idx_leads_agency_updated ON leads (agency_id, updated_at DESC);

-- Booking value + platform commission, recorded once when an agency marks
-- a lead "booked" with a deal value (see repo.update_agency_lead). A
-- commission is only ever charged the first time — commission_invoice_id
-- being non-null is what blocks a re-save of the same lead from billing
-- twice. amount_cents on the linked invoice is the actual commission
-- charged; commission_cents here is a denormalized copy for the leads UI.
ALTER TABLE leads ADD COLUMN IF NOT EXISTS booking_value_cents INTEGER CHECK (booking_value_cents IS NULL OR booking_value_cents >= 0);
ALTER TABLE leads ADD COLUMN IF NOT EXISTS booking_currency TEXT;
ALTER TABLE leads ADD COLUMN IF NOT EXISTS commission_cents INTEGER CHECK (commission_cents IS NULL OR commission_cents >= 0);
ALTER TABLE leads ADD COLUMN IF NOT EXISTS commission_invoice_id BIGINT REFERENCES invoices(id) ON DELETE SET NULL;

-- Set when a traveler pays for their trip directly through the platform's
-- own Stripe Checkout (the WhatsApp "Book Now" flow — see
-- routers/whatsapp.py and stripe_gateway.create_lead_booking_checkout_session),
-- as opposed to the agency reporting a booking value it collected itself
-- through its own channels. Money direction is the OPPOSITE of the
-- commission-invoice case above: here the platform holds the full
-- payment and owes the agency a payout of booking_value_cents minus
-- commission_cents — settled manually outside the app for now, not via
-- an invoice. stripe_checkout_session_id is idempotency key for the
-- webhook (a retried event must not double-book the same session).
-- 'platform_paddle' added alongside 'platform_stripe' once Paddle became
-- the primary gateway for this traveler-booking charge too (previously
-- Stripe-only) — see settings.booking_payment_gateway.
ALTER TABLE leads DROP CONSTRAINT IF EXISTS leads_payment_collected_by_check;
ALTER TABLE leads ADD COLUMN IF NOT EXISTS payment_collected_by TEXT;
ALTER TABLE leads ADD CONSTRAINT leads_payment_collected_by_check
    CHECK (payment_collected_by IS NULL OR payment_collected_by IN ('agency', 'platform_stripe', 'platform_paddle', 'platform_sandbox'));
ALTER TABLE leads ADD COLUMN IF NOT EXISTS stripe_checkout_session_id TEXT;
ALTER TABLE leads ADD COLUMN IF NOT EXISTS stripe_payment_intent_id TEXT;
ALTER TABLE leads ADD COLUMN IF NOT EXISTS payment_reference TEXT;
CREATE UNIQUE INDEX IF NOT EXISTS idx_leads_stripe_checkout_session ON leads (stripe_checkout_session_id) WHERE stripe_checkout_session_id IS NOT NULL;
CREATE UNIQUE INDEX IF NOT EXISTS idx_leads_payment_reference ON leads (payment_reference) WHERE payment_reference IS NOT NULL;

-- =============================================================================
-- WhatsApp channel: an agency connects its own WhatsApp Business (Cloud
-- API) phone number so travelers can message it directly. Each inbound
-- message is fed into the same LangGraph supervisor a web-widget turn
-- uses (see app/platform/whatsapp_gateway.py) — WhatsApp is a new
-- transport onto the existing conversation engine, not a separate bot.
-- =============================================================================

-- One row per agency's connected number. access_token is a real bearer
-- credential (lets anyone holding it send messages as that agency's
-- WhatsApp number), so it's stored encrypted at rest — see
-- app/platform/crypto.py — never as plaintext, unlike the other
-- integration secrets in this app (those all live in server env vars,
-- not per-tenant rows in the database). app_secret is optional: when an
-- agency provides it, inbound webhook payloads are verified against it
-- (X-Hub-Signature-256); when absent, payloads are trusted on
-- phone_number_id alone — documented, not silently assumed.
CREATE TABLE IF NOT EXISTS agency_whatsapp_channels (
    id BIGSERIAL PRIMARY KEY,
    agency_id BIGINT NOT NULL UNIQUE REFERENCES agencies(id) ON DELETE CASCADE,
    phone_number_id TEXT NOT NULL UNIQUE,
    waba_id TEXT,
    display_phone_number TEXT,
    access_token_encrypted TEXT NOT NULL,
    app_secret_encrypted TEXT,
    is_active BOOLEAN NOT NULL DEFAULT TRUE,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_wa_channels_phone_number_id ON agency_whatsapp_channels (phone_number_id) WHERE is_active;

-- An agency's ask for the platform team to set up its WhatsApp number,
-- instead of the agency navigating Meta's developer console itself (see
-- WhatsAppChannelConnect for the self-service path, which still exists
-- alongside this). One pending request per agency at a time — the same
-- "no duplicate while one's already open" pattern as
-- idx_invoices_one_pending_per_plan. Fulfilling it is just an admin
-- connecting the channel (routers/admin.py marks it fulfilled then).
CREATE TABLE IF NOT EXISTS whatsapp_setup_requests (
    id BIGSERIAL PRIMARY KEY,
    agency_id BIGINT NOT NULL REFERENCES agencies(id) ON DELETE CASCADE,
    note TEXT,
    status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'fulfilled', 'dismissed')),
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    resolved_at TIMESTAMPTZ
);

CREATE UNIQUE INDEX IF NOT EXISTS idx_wa_requests_one_pending_per_agency
    ON whatsapp_setup_requests (agency_id) WHERE status = 'pending';
CREATE INDEX IF NOT EXISTS idx_wa_requests_status_created ON whatsapp_setup_requests (status, created_at DESC);

-- One row per traveler-agency WhatsApp conversation, mapping the
-- traveler's WhatsApp id (their phone number, Meta's `wa_id`) to a
-- regular `threads` row — so the LangGraph checkpointer, message
-- history, and credit charging all work exactly as they do for the web
-- widget. lead_id links to the leads CRM the same way a plan download
-- does (see repository.upsert_lead), captured once when the
-- conversation starts.
CREATE TABLE IF NOT EXISTS whatsapp_conversations (
    id BIGSERIAL PRIMARY KEY,
    agency_id BIGINT NOT NULL REFERENCES agencies(id) ON DELETE CASCADE,
    wa_id TEXT NOT NULL,
    thread_id UUID NOT NULL REFERENCES threads(id) ON DELETE CASCADE,
    lead_id BIGINT REFERENCES leads(id) ON DELETE SET NULL,
    contact_name TEXT,
    last_inbound_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    UNIQUE (agency_id, wa_id)
);

CREATE INDEX IF NOT EXISTS idx_wa_conversations_agency ON whatsapp_conversations (agency_id, last_inbound_at DESC);

-- Set the moment an agency sends its own manual reply — from then on the
-- webhook stops auto-running the AI graph on this conversation (see
-- routers/whatsapp._handle_message), so the human agent and the AI can't
-- both reply to the same inbound message. An agency can hand it back to
-- the AI explicitly (see repo.set_whatsapp_conversation_takeover).
ALTER TABLE whatsapp_conversations ADD COLUMN IF NOT EXISTS human_takeover BOOLEAN NOT NULL DEFAULT FALSE;

-- True right after a brand-new conversation's greeting menu (Plan with AI /
-- Search Hotels / Search Flights) is sent, until the traveler taps a
-- button or just types instead — see routers/whatsapp._handle_message.
-- Defaults FALSE so it doesn't retroactively re-greet conversations that
-- already existed before this column was added.
ALTER TABLE whatsapp_conversations ADD COLUMN IF NOT EXISTS menu_pending BOOLEAN NOT NULL DEFAULT FALSE;

-- True right after the greeting resolves, when the lead has no email yet
-- — the traveler is asked for one once before the AI graph actually runs.
-- pending_ai_message holds the message that was about to be sent to the
-- graph so it isn't lost while we wait for their reply (a real email, or
-- them just moving on, which is treated as skipping the ask).
ALTER TABLE whatsapp_conversations ADD COLUMN IF NOT EXISTS awaiting_email BOOLEAN NOT NULL DEFAULT FALSE;
ALTER TABLE whatsapp_conversations ADD COLUMN IF NOT EXISTS pending_ai_message TEXT;

-- Permanent "we already asked" memory, separate from awaiting_email (which
-- clears the moment they reply, whatever they said). Without this, a
-- traveler who skips the email ask (or whose conversation later falls
-- through to the generic dispatch path again — e.g. right after a
-- flight/hotel-selection interrupt resolves, which isn't gated by any of
-- these columns) gets asked for their email again on every subsequent
-- un-gated message, since `not lead.get("email")` alone is still true.
ALTER TABLE whatsapp_conversations ADD COLUMN IF NOT EXISTS email_asked BOOLEAN NOT NULL DEFAULT FALSE;

-- True right after the AI sends a finished, approved itinerary — the next
-- inbound message is checked against "book now" / "talk to an agent"
-- before falling through to the graph as an ordinary turn (see
-- routers/whatsapp._handle_message and whatsapp_gateway.parse_booking_choice).
ALTER TABLE whatsapp_conversations ADD COLUMN IF NOT EXISTS booking_offer_pending BOOLEAN NOT NULL DEFAULT FALSE;

-- True right after the AI sends the itinerary PDF link at the approval
-- stage (before the traveler has confirmed) — the next inbound message is
-- checked against "confirm / change flight / change hotel / custom
-- proposal" before falling through as an ordinary turn (see
-- routers/whatsapp._handle_message and whatsapp_gateway.parse_itinerary_review_choice).
-- Distinct from booking_offer_pending, which only applies AFTER the trip
-- is confirmed.
ALTER TABLE whatsapp_conversations ADD COLUMN IF NOT EXISTS itinerary_review_pending BOOLEAN NOT NULL DEFAULT FALSE;

-- When the agency last actually looked at this conversation (opened the
-- lead's WhatsApp panel — see repo.mark_whatsapp_conversation_read).
-- last_inbound_at > last_read_at is what drives the per-lead "new
-- message" badge on the Leads list, instead of a single generic banner.
-- Defaults to now() so existing conversations don't retroactively show as
-- unread the moment this column is added — only a genuinely new inbound
-- message after that does.
ALTER TABLE whatsapp_conversations ADD COLUMN IF NOT EXISTS last_read_at TIMESTAMPTZ NOT NULL DEFAULT now();

-- True right after a traveler taps "Edit an existing trip" from the
-- greeting menu — the next inbound message is read as a trip reference
-- number (a trip_searches.id) rather than a new trip request. See
-- routers/whatsapp._resolve_edit_reference.
ALTER TABLE whatsapp_conversations ADD COLUMN IF NOT EXISTS awaiting_reference BOOLEAN NOT NULL DEFAULT FALSE;

-- True right after a traveler taps "Offers & packages" — the next inbound
-- message is read as a destination to search packages for, rather than a
-- new trip request. See routers/whatsapp._resolve_offers_packages.
ALTER TABLE whatsapp_conversations ADD COLUMN IF NOT EXISTS awaiting_packages_destination BOOLEAN NOT NULL DEFAULT FALSE;

-- True right after a traveler asks for a custom proposal (see
-- parse_itinerary_review_choice's "custom" choice) and the conversation is
-- handed to a human agent — if no agent replies before
-- settings.whatsapp_takeover_auto_release_minutes elapses, the AI
-- generates and sends a real priced proposal itself instead of leaving
-- the traveler waiting indefinitely. See
-- routers/whatsapp._auto_send_lowest_proposal / run_whatsapp_takeover_sweep.
ALTER TABLE whatsapp_conversations ADD COLUMN IF NOT EXISTS awaiting_custom_proposal BOOLEAN NOT NULL DEFAULT FALSE;

-- When human_takeover last turned on — distinct from last_inbound_at
-- (which moves on every inbound message) and from "the traveler's last
-- message is unanswered" (which the AI's own automated "an agent will be
-- with you shortly" confirmation already satisfies, even though no human
-- has actually done anything yet). Used to measure genuine staleness for
-- awaiting_custom_proposal specifically — see
-- repo.list_stale_custom_proposal_requests.
ALTER TABLE whatsapp_conversations ADD COLUMN IF NOT EXISTS human_takeover_at TIMESTAMPTZ;

-- Set when an agent sends a priced proposal (or a bundle of them) from the
-- dashboard, alongside pending_proposals (the sent options, so a reply can
-- be matched back to one). An agent sending a proposal also sets
-- human_takeover, since the traveler is now mid-conversation with that
-- agent — but a reply that's clearly just picking one of the options
-- ("1", "comfort", ...) is handled by the AI immediately rather than
-- sitting unanswered until the agent gets to it (see
-- whatsapp.py's _match_proposal_selection).
ALTER TABLE whatsapp_conversations ADD COLUMN IF NOT EXISTS awaiting_proposal_selection BOOLEAN NOT NULL DEFAULT FALSE;
ALTER TABLE whatsapp_conversations ADD COLUMN IF NOT EXISTS pending_proposals JSONB;

-- Asked once per conversation, at a clear sign-off (a closing phrase like
-- "thanks, that's all" — see whatsapp_gateway.is_closing_message — or
-- tapping "I'm all set" on the post-booking follow-up). feedback_requested
-- prevents asking again later in the same conversation once answered or
-- skipped; awaiting_feedback is the actual gate the next reply resolves
-- (see whatsapp.py's _resolve_feedback). Feedback itself lives in
-- whatsapp_feedback below, not on this row, since a traveler could in
-- theory be asked and answer more than once across a long-lived thread.
ALTER TABLE whatsapp_conversations ADD COLUMN IF NOT EXISTS awaiting_feedback BOOLEAN NOT NULL DEFAULT FALSE;
ALTER TABLE whatsapp_conversations ADD COLUMN IF NOT EXISTS feedback_requested BOOLEAN NOT NULL DEFAULT FALSE;
-- When the end-of-chat feedback request is due (a few minutes after the trip flow ends). Cleared whenever the customer writes again.
ALTER TABLE whatsapp_conversations ADD COLUMN IF NOT EXISTS feedback_due_at TIMESTAMPTZ;

-- When the last abandoned-chat "still there?" nudge was sent (see
-- repo.list_abandoned_whatsapp_conversations) — compared against the
-- AI's own last message timestamp so a fresh idle period (the traveler
-- came back, then went quiet again) is eligible for exactly one more
-- nudge, not silence forever after the first one.
ALTER TABLE whatsapp_conversations ADD COLUMN IF NOT EXISTS abandonment_nudge_sent_at TIMESTAMPTZ;

-- Traveler satisfaction captured at the end of a WhatsApp conversation —
-- feeds the agency ranking/quality score planned for the future (see
-- repo.compute_lead_score for the existing lead-value scoring this will
-- sit alongside). rating is nullable since a traveler can reply with just
-- a comment and no number, or vice versa.
CREATE TABLE IF NOT EXISTS whatsapp_feedback (
    id BIGSERIAL PRIMARY KEY,
    agency_id BIGINT NOT NULL REFERENCES agencies(id) ON DELETE CASCADE,
    lead_id BIGINT REFERENCES leads(id) ON DELETE SET NULL,
    thread_id UUID REFERENCES threads(id) ON DELETE SET NULL,
    rating SMALLINT CHECK (rating IS NULL OR (rating BETWEEN 1 AND 5)),
    comment TEXT NOT NULL DEFAULT '',
    created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_whatsapp_feedback_agency ON whatsapp_feedback (agency_id, created_at DESC);

-- A durable log of every proposal PDF an agency has actually sent a
-- traveler over WhatsApp (routers/agency.py's send_lead_proposal /
-- send_all_lead_proposals) — until this table, a sent proposal's only
-- trace was a chat message with a `proposal_pdf_url` in its metadata,
-- which can't be listed/aggregated per agency. A price/label/title
-- snapshot is stored here (not just a foreign key into some "proposal"
-- definition) because proposals themselves are never persisted —
-- proposals.generate_proposals computes them fresh each time and nothing
-- about a tier has an id of its own until it's actually sent.
CREATE TABLE IF NOT EXISTS sent_proposals (
    id BIGSERIAL PRIMARY KEY,
    agency_id BIGINT NOT NULL REFERENCES agencies(id) ON DELETE CASCADE,
    lead_id BIGINT REFERENCES leads(id) ON DELETE SET NULL,
    sent_by BIGINT REFERENCES users(id) ON DELETE SET NULL,
    label TEXT NOT NULL,
    title TEXT NOT NULL,
    destination TEXT NOT NULL,
    currency TEXT NOT NULL,
    total_price NUMERIC(12, 2) NOT NULL,
    pdf_url TEXT NOT NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_sent_proposals_agency ON sent_proposals (agency_id, created_at DESC);

-- Which channel a proposal was actually sent over, and the exact address/
-- number it went to (not just whichever lead it's linked to, since an
-- agency can override the recipient at send time) — added once email
-- sending joined WhatsApp as a channel for AI-drafted proposals (see
-- routers/agency.py's send_lead_proposal_email). Existing rows predate
-- the email channel and were always WhatsApp, hence the default.
ALTER TABLE sent_proposals ADD COLUMN IF NOT EXISTS channel TEXT NOT NULL DEFAULT 'whatsapp' CHECK (channel IN ('email', 'whatsapp'));
ALTER TABLE sent_proposals ADD COLUMN IF NOT EXISTS sent_to TEXT;

-- An agency-authored custom proposal — built in the agency dashboard's
-- own editor rather than generated from a lead's flight/hotel search
-- (contrast with proposals.generate_proposals + sent_proposals above,
-- which log an AI-drafted proposal's send). `blocks` is an ordered JSONB
-- array of {"type": "text"|"image"|"link", ...} — a small page-builder
-- shape rather than a rigid schema, so an agency can freely mix prose,
-- photos and links (flight/hotel details included as plain blocks, not
-- their own structured fields, since a custom proposal isn't tied to any
-- live search result). `is_template` marks a reusable starting point an
-- agency duplicates rather than a one-off sent to a specific traveler;
-- `lead_id` is optional — a proposal can be drafted and shared via its
-- public link before any lead row exists for the recipient.
-- `share_token` is the public, unauthenticated lookup key (see
-- routers/public.py) — never the numeric id, so a link can't be
-- enumerated to find other agencies' proposals.
CREATE TABLE IF NOT EXISTS custom_proposals (
    id BIGSERIAL PRIMARY KEY,
    agency_id BIGINT NOT NULL REFERENCES agencies(id) ON DELETE CASCADE,
    lead_id BIGINT REFERENCES leads(id) ON DELETE SET NULL,
    created_by BIGINT REFERENCES users(id) ON DELETE SET NULL,
    title TEXT NOT NULL,
    destination TEXT NOT NULL DEFAULT '',
    cover_image_url TEXT,
    price NUMERIC(12, 2),
    currency TEXT NOT NULL DEFAULT 'USD',
    valid_until DATE,
    summary TEXT NOT NULL DEFAULT '',
    blocks JSONB NOT NULL DEFAULT '[]',
    is_template BOOLEAN NOT NULL DEFAULT FALSE,
    share_token TEXT NOT NULL UNIQUE,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_custom_proposals_agency ON custom_proposals (agency_id, created_at DESC);

-- An agency-authored trip plan — the structured counterpart to
-- custom_proposals above. Where a custom proposal is a loose page-builder
-- (free-form text/image/link blocks, no fixed shape), a trip plan has the
-- concrete fields an actual itinerary needs: route, dates, party size,
-- an optional selected flight/hotel (JSONB, same offer shape the AI
-- planner already produces — see app/agents/selection.py — so a hand-typed
-- plan and an AI-generated one are interchangeable), and `itinerary_text`,
-- a day-by-day Markdown body either typed by the agency or produced by
-- `app/platform/trip_plans.py:ai_generate_trip_plan`, which reuses the
-- same `app/agents/itinerary.py:draft_itinerary_text` the client-facing
-- chat planner uses — the AI path is a one-shot draft into this table,
-- never a live conversational graph run. `source` just records which path
-- created it; both are equally editable afterwards. Share/send mechanics
-- (share_token, lead_id, is_template) mirror custom_proposals exactly.
CREATE TABLE IF NOT EXISTS trip_plans (
    id BIGSERIAL PRIMARY KEY,
    agency_id BIGINT NOT NULL REFERENCES agencies(id) ON DELETE CASCADE,
    lead_id BIGINT REFERENCES leads(id) ON DELETE SET NULL,
    created_by BIGINT REFERENCES users(id) ON DELETE SET NULL,
    source TEXT NOT NULL DEFAULT 'manual' CHECK (source IN ('manual', 'ai', 'ai_chat')),
    title TEXT NOT NULL,
    origin TEXT NOT NULL DEFAULT '',
    destination TEXT NOT NULL DEFAULT '',
    start_date DATE,
    end_date DATE,
    adults INTEGER NOT NULL DEFAULT 1,
    budget NUMERIC(12, 2),
    currency TEXT NOT NULL DEFAULT 'USD',
    cover_image_url TEXT,
    summary TEXT NOT NULL DEFAULT '',
    itinerary_text TEXT NOT NULL DEFAULT '',
    flight JSONB,
    hotel JSONB,
    total_price NUMERIC(12, 2),
    is_template BOOLEAN NOT NULL DEFAULT FALSE,
    share_token TEXT NOT NULL UNIQUE,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_trip_plans_agency ON trip_plans (agency_id, created_at DESC);

-- 'ai_chat' (the conversational agency-ai-planner, see routers/
-- agency_planner.py) added after the table already existed on some
-- databases with the narrower 'manual'/'ai' CHECK — re-created rather
-- than left to the inline CREATE TABLE clause above, which only takes
-- effect on a brand-new table.
ALTER TABLE trip_plans DROP CONSTRAINT IF EXISTS trip_plans_source_check;
ALTER TABLE trip_plans ADD CONSTRAINT trip_plans_source_check CHECK (source IN ('manual', 'ai', 'ai_chat'));

-- A log of "we reached out about this" for a traveler-generated
-- trip_searches row shown on the agency's "Generated via website" tab —
-- many of those are incomplete (status 'awaiting_human', the visitor
-- just never finished) and worth a nudge, and even completed ones can be
-- worth following up on. `trip_search_id` cascades: if the visitor
-- deletes their thread, Postgres' ON DELETE CASCADE on
-- trip_searches.thread_id already hard-deletes the trip_searches row
-- (see repository.delete_thread's docstring) — cascading from there too
-- means a follow-up log for a search that no longer exists can't be
-- orphaned or need separate cleanup; there's never anything to "stop
-- following up on" for a deleted search; it's just gone, by design,
-- already, with nothing more needed here.
CREATE TABLE IF NOT EXISTS trip_search_followups (
    id BIGSERIAL PRIMARY KEY,
    trip_search_id BIGINT NOT NULL REFERENCES trip_searches(id) ON DELETE CASCADE,
    agency_id BIGINT NOT NULL REFERENCES agencies(id) ON DELETE CASCADE,
    sent_by BIGINT REFERENCES users(id) ON DELETE SET NULL,
    channel TEXT NOT NULL CHECK (channel IN ('email', 'whatsapp')),
    sent_to TEXT NOT NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_trip_search_followups_search ON trip_search_followups (trip_search_id, created_at DESC);

-- An agency owner asking the platform team for a live walkthrough (the
-- "Request a demo" button on the /for-agencies landing page) — not tied
-- to any agencies row, since the person submitting it doesn't have an
-- account yet. preferred_slots (legacy, kept for old rows) was a small
-- set of checkbox labels chosen client-side (e.g. "Mon-Fri mornings");
-- preferred_at is the real calendar+time slot the visitor now picks
-- instead (see notifications.py's Google Calendar quick-add link, which
-- turns this into an actual Google Meet invite once a super admin clicks
-- it — no Calendar API/OAuth setup needed).
CREATE TABLE IF NOT EXISTS demo_requests (
    id BIGSERIAL PRIMARY KEY,
    name TEXT NOT NULL,
    email TEXT NOT NULL,
    phone TEXT NOT NULL,
    agency_name TEXT,
    preferred_slots JSONB NOT NULL DEFAULT '[]'::jsonb,
    preferred_at TIMESTAMPTZ,
    timezone TEXT,
    notes TEXT,
    status TEXT NOT NULL DEFAULT 'new' CHECK (status IN ('new', 'contacted', 'scheduled', 'completed', 'dismissed')),
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_demo_requests_status_created ON demo_requests (status, created_at DESC);

-- --- Performance: indexes for filters that were previously unindexed ---
-- list_agency_leads/list_all_leads (repo.py) filter by status and source —
-- idx_leads_agency_updated covers agency_id+recency but not a status/source
-- filter on its own, which the cross-tenant admin list (no agency_id at
-- all) especially needs to avoid a full table scan.
CREATE INDEX IF NOT EXISTS idx_leads_status ON leads (status);
CREATE INDEX IF NOT EXISTS idx_leads_source ON leads (source);

-- list_live_packages (repo.py) filters by agency_id + status together for
-- an agency's own widget — idx_packages_agency and idx_packages_status
-- exist separately, but Postgres can only use one of them per scan without
-- a combined index covering both.
CREATE INDEX IF NOT EXISTS idx_packages_agency_status ON packages (agency_id, status);

-- Bridges the gap between "traveler paid us via Stripe" and "we actually
-- issued a real Duffel flight order" — written at /flights/book time
-- (before the Stripe redirect, so the exact offer_id/passengers are still
-- on hand), consumed by the Stripe webhook's success handler (routers/
-- stripe_webhook.py) once payment clears, since the real airline booking
-- only happens then: Duffel offers expire in ~30 minutes and re-pricing a
-- stale offer_id isn't meaningful before the traveler has actually paid.
CREATE TABLE IF NOT EXISTS flight_order_requests (
    id BIGSERIAL PRIMARY KEY,
    agency_id BIGINT NOT NULL REFERENCES agencies(id) ON DELETE CASCADE,
    lead_id BIGINT REFERENCES leads(id) ON DELETE SET NULL,
    -- Nullable now that a hold order has no payment/checkout session at
    -- all at creation time (see order_type/hold_expires_at below) — only
    -- one of stripe_checkout_session_id/paddle_transaction_id is ever set
    -- for an 'instant' row, and neither is set for a 'hold' row until it's
    -- actually paid.
    stripe_checkout_session_id TEXT UNIQUE,
    offer_id TEXT NOT NULL,
    passenger_ids JSONB NOT NULL,
    total_amount TEXT NOT NULL,
    currency TEXT NOT NULL,
    passengers JSONB NOT NULL,
    status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'booked', 'on_hold', 'failed')),
    duffel_order_id TEXT,
    booking_reference TEXT,
    error_message TEXT,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- Existing installations: the column predates payment-gateway choice and
-- hold orders, so it's NOT NULL UNIQUE from the original CREATE TABLE
-- above — relax that for a table that already exists, rather than only
-- applying to a fresh one.
ALTER TABLE flight_order_requests ALTER COLUMN stripe_checkout_session_id DROP NOT NULL;
ALTER TABLE flight_order_requests DROP CONSTRAINT IF EXISTS flight_order_requests_status_check;
ALTER TABLE flight_order_requests ADD CONSTRAINT flight_order_requests_status_check
    CHECK (status IN ('pending', 'booked', 'on_hold', 'failed', 'cancelled'));
-- Which gateway actually collected payment for an 'instant' row (Paddle
-- is primary for traveler bookings today — see
-- settings.booking_payment_gateway — Stripe stays fully implemented as
-- the documented future switch-over). Existing rows predate this column
-- and were all Stripe, hence the default.
ALTER TABLE flight_order_requests ADD COLUMN IF NOT EXISTS payment_gateway TEXT NOT NULL DEFAULT 'stripe' CHECK (payment_gateway IN ('stripe', 'paddle', 'sandbox'));
ALTER TABLE flight_order_requests ADD COLUMN IF NOT EXISTS payment_reference TEXT UNIQUE;
-- 'instant' (pay now, ticket immediately) or 'hold' (reserve space/price,
-- pay later — only offered when Duffel's own payment_requirements say
-- this specific offer supports it). See app/tools/flights.create_order.
ALTER TABLE flight_order_requests ADD COLUMN IF NOT EXISTS order_type TEXT NOT NULL DEFAULT 'instant' CHECK (order_type IN ('instant', 'hold'));
-- Duffel's own payment_required_by for a held order — the deadline
-- pay_for_held_order must beat, surfaced to the traveler/agency so a
-- hold doesn't silently lapse.
ALTER TABLE flight_order_requests ADD COLUMN IF NOT EXISTS hold_expires_at TIMESTAMPTZ;
-- An auditable snapshot of the price this row was ACTUALLY checked
-- against at booking time (via flights.get_offer), distinct from
-- total_amount/currency above (what the traveler was quoted/agreed to
-- pay) — lets a later dispute or financial review confirm the server
-- re-verified Duffel's live price before charging, rather than trusting
-- whatever the client submitted.
ALTER TABLE flight_order_requests ADD COLUMN IF NOT EXISTS revalidated_amount TEXT;
ALTER TABLE flight_order_requests ADD COLUMN IF NOT EXISTS revalidated_currency TEXT;
ALTER TABLE flight_order_requests ADD COLUMN IF NOT EXISTS revalidated_at TIMESTAMPTZ;

-- The pricing breakdown this specific booking was actually quoted at
-- (app/platform/booking_pricing.py), snapshotted at checkout time so a
-- later change to platform/agency markup settings never retroactively
-- changes what an already-placed booking looks like in reports. provider
-- base is the figure actually owed to Duffel/the airline (what
-- total_amount/currency above already were, unchanged) — customer_facing
-- is what the traveler was actually charged (provider base + agency
-- markup); the platform fee is the platform's own share of that markup,
-- not an amount added on top of what the customer pays. All NULL for a
-- booking placed before this pricing model existed (no markup was ever
-- applied) and for a hotel booking (no markup model yet — see HISTORY.md).
ALTER TABLE flight_order_requests ADD COLUMN IF NOT EXISTS customer_facing_amount TEXT;
ALTER TABLE flight_order_requests ADD COLUMN IF NOT EXISTS agency_markup_amount TEXT;
ALTER TABLE flight_order_requests ADD COLUMN IF NOT EXISTS platform_fee_amount TEXT;
ALTER TABLE flight_order_requests ADD COLUMN IF NOT EXISTS markup_bps INTEGER;
ALTER TABLE flight_order_requests ADD COLUMN IF NOT EXISTS platform_fee_bps INTEGER;

-- Extra baggage the traveler selected at checkout (see
-- flights.get_offer's available_services, create_order's `services`
-- param) — a snapshot of what was actually ordered, not re-derived from
-- Duffel later. NULL/empty for a booking placed before extras existed.
ALTER TABLE flight_order_requests ADD COLUMN IF NOT EXISTS selected_services JSONB;

-- Cancellation tracking — see flights.quote_order_cancellation/
-- confirm_order_cancellation and routers/agency.py's cancellation
-- routes. `refund_amount`/`refund_currency` are Duffel's own quoted
-- refund for the PROVIDER portion (never assumed to equal the full
-- customer-facing amount the traveler paid — an airline cancellation
-- penalty can make them lower, see booking_payments.py's refund policy).
ALTER TABLE flight_order_requests ADD COLUMN IF NOT EXISTS duffel_cancellation_id TEXT;
ALTER TABLE flight_order_requests ADD COLUMN IF NOT EXISTS cancellation_refund_amount TEXT;
ALTER TABLE flight_order_requests ADD COLUMN IF NOT EXISTS cancellation_refund_currency TEXT;
ALTER TABLE flight_order_requests ADD COLUMN IF NOT EXISTS cancelled_at TIMESTAMPTZ;

-- Auditable, append-only financial ledger for real bookings — one row
-- per actually-earned event (see app/platform/booking_pricing.py and
-- booking_payments.py's recording point: only written once a booking is
-- genuinely confirmed, i.e. the real Duffel order was created, never
-- merely once payment cleared — a payment that clears but whose order
-- creation then fails has nothing to take a margin on). A cancellation/
-- refund writes a 'reversed' row referencing the original rather than
-- editing or deleting it, so historical reporting always reflects what
-- was true at the time, not what a later refund made it retroactively.
CREATE TABLE IF NOT EXISTS booking_ledger_entries (
    id BIGSERIAL PRIMARY KEY,
    lead_id BIGINT NOT NULL REFERENCES leads(id) ON DELETE CASCADE,
    agency_id BIGINT NOT NULL REFERENCES agencies(id) ON DELETE CASCADE,
    flight_order_request_id BIGINT REFERENCES flight_order_requests(id) ON DELETE SET NULL,
    channel TEXT NOT NULL CHECK (channel IN ('flight_booking', 'flight_booking_hold', 'hotel_booking')),
    event_type TEXT NOT NULL CHECK (event_type IN ('earned', 'reversed')),
    -- NULL for a 'reversed' row referencing an earlier 'earned' one — see reversed_entry_id.
    reversed_entry_id BIGINT REFERENCES booking_ledger_entries(id) ON DELETE SET NULL,
    provider_base_amount NUMERIC(12, 2) NOT NULL,
    agency_markup_amount NUMERIC(12, 2) NOT NULL,
    platform_fee_amount NUMERIC(12, 2) NOT NULL,
    customer_facing_amount NUMERIC(12, 2) NOT NULL,
    currency TEXT NOT NULL,
    markup_bps INTEGER NOT NULL,
    platform_fee_bps INTEGER NOT NULL,
    payment_gateway TEXT,
    gateway_reference TEXT,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_booking_ledger_agency ON booking_ledger_entries (agency_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_booking_ledger_lead ON booking_ledger_entries (lead_id);

-- The real calendar+time slot a demo request picks (replaces the old
-- vague "Mon-Fri mornings" checkboxes — see notifications.py).
ALTER TABLE demo_requests ADD COLUMN IF NOT EXISTS preferred_at TIMESTAMPTZ;

-- Agency-editable: email the agency the moment a brand-new lead comes in
-- (web widget download, package enquiry, or first WhatsApp message) —
-- see notifications.notify_new_lead. Defaults to on since missing a hot
-- lead is worse than an unwanted email; lead_notification_email overrides
-- where it's sent (falls back to contact_email when blank).
ALTER TABLE agencies ADD COLUMN IF NOT EXISTS notify_new_leads BOOLEAN NOT NULL DEFAULT TRUE;
ALTER TABLE agencies ADD COLUMN IF NOT EXISTS lead_notification_email TEXT;

-- Agency-editable: what currency travelers see flight/hotel/package prices
-- in on this agency's planner — purely a display-time conversion (see
-- app/tools/currency.py, frontend/src/lib/currency.ts); never changes what
-- currency a booking/payment actually happens in.
ALTER TABLE agencies ADD COLUMN IF NOT EXISTS display_currency TEXT NOT NULL DEFAULT 'USD';

-- Trail of who (which super admin) changed what on the platform — agency
-- status/features/plan/credits, user access, package review decisions,
-- invoices, provider kill switches. admin_email is denormalized (kept even
-- if the admin user is later deleted) since an audit trail that loses the
-- actor's identity on account deletion defeats its own purpose — see
-- repo.record_admin_action. Deliberately no agencies(...) ON DELETE CASCADE
-- for the same reason: a deleted agency's audit history should survive.
CREATE TABLE IF NOT EXISTS admin_audit_log (
    id BIGSERIAL PRIMARY KEY,
    admin_user_id BIGINT REFERENCES users(id) ON DELETE SET NULL,
    admin_email TEXT NOT NULL,
    agency_id BIGINT REFERENCES agencies(id) ON DELETE SET NULL,
    action TEXT NOT NULL,
    details JSONB NOT NULL DEFAULT '{}'::jsonb,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_admin_audit_log_created ON admin_audit_log (created_at DESC);
CREATE INDEX IF NOT EXISTS idx_admin_audit_log_agency ON admin_audit_log (agency_id, created_at DESC);

-- Platform-wide provider kill switches (e.g. Duffel Stays, which is 403ing
-- for this account as of this writing) — flips every agency's hotel search
-- to a clear "temporarily unavailable" message instead of each one quietly
-- degrading to mock data. No row for a provider = enabled (default) — see
-- repo.get_provider_status.
CREATE TABLE IF NOT EXISTS provider_status (
    provider TEXT PRIMARY KEY,
    enabled BOOLEAN NOT NULL DEFAULT TRUE,
    message TEXT,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_by BIGINT REFERENCES users(id) ON DELETE SET NULL
);

-- Generic single-value platform settings, admin-togglable without a
-- restart — the first (and so far only) use is "primary_payment_gateway"
-- ('stripe' or 'paddle', see repo.get_primary_payment_gateway /
-- /admin/payment-gateway) since Stripe needs a registered business entity
-- the platform doesn't have yet, so Paddle (a merchant of record) runs
-- live checkouts while the Stripe integration stays in place, dormant,
-- for whenever that registration happens. Unlike provider_status (a map of
-- independent booleans keyed by name), this is a plain key/value store for
-- settings that don't fit that shape — e.g. "which ONE of several options
-- is currently active," not "is each one on or off."
CREATE TABLE IF NOT EXISTS platform_settings (
    key TEXT PRIMARY KEY,
    value TEXT NOT NULL,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_by BIGINT REFERENCES users(id) ON DELETE SET NULL
);

-- Self-service "my account" page (any signed-in user — super admin or
-- agency staff — see /api/auth/me/* and /admin/account). Theme and
-- language are deliberately NOT columns here — they already live in the
-- browser (localStorage / ThemeToggle.tsx, LanguageProvider) and apply
-- before a user even has an account in some flows (the public planner),
-- so duplicating them server-side would just create a second source of
-- truth to keep in sync for no real benefit.
ALTER TABLE users ADD COLUMN IF NOT EXISTS avatar_url TEXT;

-- Refunds — see app/platform/refunds.py for the full policy/engine this
-- schema supports. An agency requests a refund on a paid invoice; a super
-- admin must approve or reject it (never auto-approved on our side, even
-- though Paddle/Stripe separately run their own fraud review on the
-- gateway side). Approving claws back the unused credits and, if this
-- invoice is still the one backing the agency's current plan, reverts the
-- plan — all inside one transaction with marking the invoice 'refunded'.
DO $$ BEGIN
    ALTER TABLE invoices DROP CONSTRAINT invoices_status_check;
EXCEPTION WHEN undefined_object THEN NULL;
END $$;
ALTER TABLE invoices ADD CONSTRAINT invoices_status_check CHECK (status IN ('pending', 'paid', 'cancelled', 'refunded'));

CREATE TABLE IF NOT EXISTS refund_requests (
    id BIGSERIAL PRIMARY KEY,
    invoice_id BIGINT NOT NULL REFERENCES invoices(id) ON DELETE CASCADE,
    agency_id BIGINT NOT NULL REFERENCES agencies(id) ON DELETE CASCADE,
    requested_by BIGINT REFERENCES users(id) ON DELETE SET NULL,
    reason TEXT NOT NULL,
    -- pending: awaiting admin decision. processing: admin approved and (if
    -- there's a gateway reference) a real refund/adjustment was created,
    -- but not yet confirmed complete — no credits/invoice/plan change has
    -- happened yet at this point (see repo.mark_refund_processing).
    -- refunded: gateway (or admin, for a manually-paid invoice) confirmed
    -- it actually completed — only now are credits clawed back and the
    -- invoice marked refunded (repo.finalize_refund). failed: the gateway
    -- reported it did NOT go through. rejected: admin declined outright,
    -- no gateway call ever made. cancelled: admin abandoned a 'processing'
    -- request (see repo.cancel_refund_request's real-world caveat about
    -- what this can and can't undo).
    status TEXT NOT NULL DEFAULT 'pending'
        CHECK (status IN ('pending', 'processing', 'refunded', 'rejected', 'failed', 'cancelled')),
    -- Computed at request time, shown to both the agency (before they
    -- submit) and the admin (before they approve) — see refunds.quote().
    -- Credits are never partially "fee'd" — both fees below only ever come
    -- out of the cash refund, so credits_clawback is exact, never reduced.
    credits_clawback INTEGER NOT NULL,
    gross_refund_cents INTEGER NOT NULL,
    -- Pass-through of the payment gateway's own non-refundable transaction
    -- fee (Paddle/Stripe never return it to us on a refund) — see
    -- repo.get_refund_fee_bps.
    fee_cents INTEGER NOT NULL,
    -- Plan To Travel's own service fee on a refund, separate from the
    -- gateway pass-through above — see repo.get_refund_platform_fee_bps.
    platform_fee_cents INTEGER NOT NULL DEFAULT 0,
    net_refund_cents INTEGER NOT NULL,
    -- A breakdown of net_refund_cents for display, not a separate
    -- deduction — how much of that already-final amount is attributable
    -- to tax (Paddle's own tax_rate on the original sale, applied to the
    -- refunded total). NULL when unknown (Stripe exposes no equivalent
    -- via its API, a manually-paid invoice, or a failed gateway lookup at
    -- quote time) — see refunds.quote_refund.
    tax_in_net_cents INTEGER,
    -- Set once a gateway refund/adjustment is actually created (moving to
    -- 'processing') — NULL when the invoice had no gateway reference at
    -- all (paid manually), which still moves to 'processing' so the admin
    -- has a record to manually confirm via repo.finalize_refund later.
    gateway_refund_id TEXT,
    -- The REAL fee the gateway kept for itself on this refund, set once
    -- confirmed 'refunded' (repo.finalize_refund) — purely for accounting
    -- transparency against the ESTIMATE in fee_cents above; never used to
    -- change what was actually refunded. Paddle: a prorated share of its
    -- original fee; Stripe: its entire original fee, un-prorated. NULL for
    -- a manually-paid invoice (no gateway at all) or a request still
    -- awaiting confirmation. See app/platform/paddle_gateway.py's
    -- get_adjustment_details and stripe_gateway.get_original_charge_fee_cents.
    actual_gateway_fee_cents INTEGER,
    review_note TEXT,
    reviewed_by BIGINT REFERENCES users(id) ON DELETE SET NULL,
    reviewed_at TIMESTAMPTZ,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_refund_requests_agency ON refund_requests (agency_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_refund_requests_status ON refund_requests (status, created_at DESC);
-- One open request per invoice at a time — the agency can re-request after
-- a rejection/failure/cancellation (circumstances may have changed), just
-- not stack a second one on top of a 'pending' OR 'processing' one (a
-- 'processing' request means a real refund attempt may already be in
-- flight with the gateway).
DROP INDEX IF EXISTS idx_refund_requests_one_pending_per_invoice;
CREATE UNIQUE INDEX IF NOT EXISTS idx_refund_requests_one_open_per_invoice
    ON refund_requests (invoice_id) WHERE status IN ('pending', 'processing');
-- Added after the table above already existed in some deployments —
-- separate migration line, same pattern as elsewhere in this file.
ALTER TABLE refund_requests ADD COLUMN IF NOT EXISTS platform_fee_cents INTEGER NOT NULL DEFAULT 0;
ALTER TABLE refund_requests ADD COLUMN IF NOT EXISTS actual_gateway_fee_cents INTEGER;
ALTER TABLE refund_requests ADD COLUMN IF NOT EXISTS tax_in_net_cents INTEGER;

-- Widen the status CHECK for existing databases that still have the
-- original 3-value constraint (see the inline CHECK above for the
-- current, full set and what each status means). The old 'approved'
-- meant "fully completed" in that 3-value model, which maps directly
-- onto the new terminal 'refunded' state — rewrite any such rows before
-- the new, narrower constraint would otherwise reject them.
DO $$ BEGIN
    ALTER TABLE refund_requests DROP CONSTRAINT refund_requests_status_check;
EXCEPTION WHEN undefined_object THEN NULL;
END $$;
UPDATE refund_requests SET status = 'refunded' WHERE status = 'approved';
ALTER TABLE refund_requests ADD CONSTRAINT refund_requests_status_check
    CHECK (status IN ('pending', 'processing', 'refunded', 'rejected', 'failed', 'cancelled'));

-- Agency-editable only by a super admin: whether this agency is allowed to
-- request refunds at all. Defaults to FALSE (an explicit allowlist, not an
-- opt-out) — see app/platform/routers/agency.py's refund endpoints, which
-- check this before even quoting a refund.
ALTER TABLE agencies ADD COLUMN IF NOT EXISTS refund_eligible BOOLEAN NOT NULL DEFAULT FALSE;

-- A SELF-TRACKED running total of what's actually in Plan To Travel's
-- Paddle wallet — Paddle's API has no "get current balance" endpoint (only
-- an async Payout Reconciliation Report and historical payout records), so
-- this is our own best estimate: every Paddle transaction we confirm paid
-- credits its real `payout_totals.earnings`, every Paddle refund we confirm
-- debits its real `totals.earnings` (see repo.mark_invoice_paid_via_paddle
-- and repo.finalize_refund). It only tracks movements from the point this
-- feature shipped forward — not a full historical reconstruction — and can
-- drift from Paddle's own books if something happens on their side outside
-- our system (e.g. a chargeback we don't separately record). Singleton row
-- (id is always 1), mirroring agencies.credits_balance's pattern.
CREATE TABLE IF NOT EXISTS paddle_wallet_state (
    id SMALLINT PRIMARY KEY DEFAULT 1 CHECK (id = 1),
    balance_cents BIGINT NOT NULL DEFAULT 0,
    currency TEXT NOT NULL DEFAULT 'USD',
    updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
INSERT INTO paddle_wallet_state (id, balance_cents) VALUES (1, 0) ON CONFLICT (id) DO NOTHING;

CREATE TABLE IF NOT EXISTS paddle_wallet_ledger (
    id BIGSERIAL PRIMARY KEY,
    delta_cents BIGINT NOT NULL,
    balance_after_cents BIGINT NOT NULL,
    reason TEXT NOT NULL,
    reference TEXT,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_paddle_wallet_ledger_created ON paddle_wallet_ledger (created_at DESC);


-- --- Query-path indexes (added after a query audit) -----------------------------
-- Payment webhooks and the leads dashboard read flight_order_requests by lead
-- and by agency; only the two gateway-reference columns were indexed (via
-- UNIQUE). The leads list runs a per-row "latest order for this lead"
-- subquery, which this makes an index lookup instead of a scan.
CREATE INDEX IF NOT EXISTS idx_flight_orders_lead ON flight_order_requests (lead_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_flight_orders_agency_status ON flight_order_requests (agency_id, status, created_at DESC);
-- The hold-expiry views only ever look at rows still on hold.
CREATE INDEX IF NOT EXISTS idx_flight_orders_on_hold ON flight_order_requests (hold_expires_at) WHERE status = 'on_hold';
-- get_earned_ledger_entry_for_order looks the ledger up by order id.
CREATE INDEX IF NOT EXISTS idx_booking_ledger_order ON booking_ledger_entries (flight_order_request_id);
-- "the WhatsApp conversation for this lead" (leads drawer, takeover, booking
-- confirmation) filters on lead_id alone.
CREATE INDEX IF NOT EXISTS idx_wa_conversations_lead ON whatsapp_conversations (lead_id) WHERE lead_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_wa_conversations_thread ON whatsapp_conversations (thread_id) WHERE thread_id IS NOT NULL;
-- Pipeline filter on the agency leads list: tenant first, then status,
-- newest first — the single-column status/source indexes above can't serve
-- a tenant-scoped, sorted query.
CREATE INDEX IF NOT EXISTS idx_leads_agency_status ON leads (agency_id, status, updated_at DESC);

-- Trip-style step of the WhatsApp greeting flow: NULL = not in it,
-- 'ask' = the style list menu was sent and a tap is awaited, 'style_<key>'
-- = a style was picked and the traveler's destination/dates are awaited.
ALTER TABLE whatsapp_conversations ADD COLUMN IF NOT EXISTS style_stage TEXT;

-- Customer-facing trip reference ("TRP-7K42M"), distinct from the numeric id,
-- an airline PNR and any provider order id. Generated from the id by a
-- bijective mapping (see repository.ref_for_id) so it can never collide.
ALTER TABLE trip_searches ADD COLUMN IF NOT EXISTS public_ref TEXT;
CREATE UNIQUE INDEX IF NOT EXISTS idx_trip_searches_public_ref ON trip_searches (public_ref) WHERE public_ref IS NOT NULL;

-- WhatsApp message ids already handled, so Meta's retried deliveries never
-- run a conversation turn twice.
CREATE TABLE IF NOT EXISTS whatsapp_processed_messages (
    message_id TEXT PRIMARY KEY,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_wa_processed_created ON whatsapp_processed_messages (created_at);

-- Trip versions. A revision of a plan (new hotel, new dates, ...) creates a
-- new trip_searches row for billing, but for the CUSTOMER it is the same trip:
-- root_search_id points at the original, and only the root carries the public
-- TRP- reference. Each time an itinerary is produced a snapshot is stored here.
ALTER TABLE trip_searches ADD COLUMN IF NOT EXISTS root_search_id BIGINT REFERENCES trip_searches(id) ON DELETE SET NULL;
CREATE INDEX IF NOT EXISTS idx_trip_searches_root ON trip_searches (root_search_id) WHERE root_search_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_trip_searches_thread_roots ON trip_searches (thread_id, id DESC) WHERE root_search_id IS NULL;
CREATE TABLE IF NOT EXISTS trip_versions (
    id BIGSERIAL PRIMARY KEY,
    trip_search_id BIGINT NOT NULL REFERENCES trip_searches(id) ON DELETE CASCADE,  -- the ROOT trip
    version INT NOT NULL,
    source_search_id BIGINT,
    change_summary TEXT NOT NULL,
    notes JSONB NOT NULL DEFAULT '[]'::jsonb,
    snapshot JSONB NOT NULL,
    pdf_url TEXT,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    UNIQUE (trip_search_id, version)
);

-- Human handoff: the summary built when a conversation passes from the AI to a
-- person (see app/platform/handoff.py), why, and how many AI failures in a row
-- this conversation has had (3 triggers an automatic handoff).
ALTER TABLE whatsapp_conversations ADD COLUMN IF NOT EXISTS handoff_summary JSONB;
ALTER TABLE whatsapp_conversations ADD COLUMN IF NOT EXISTS handoff_reason TEXT;
ALTER TABLE whatsapp_conversations ADD COLUMN IF NOT EXISTS failure_count INT NOT NULL DEFAULT 0;

-- Durable WhatsApp inbox: every inbound message is saved BEFORE it is
-- processed and marked done afterwards, so a restart or crash mid-turn never
-- loses a customer's message (a recovery loop replays anything unfinished).
-- The message id is the primary key, which is also what de-duplicates Meta's
-- retried deliveries.
CREATE TABLE IF NOT EXISTS whatsapp_inbox (
    message_id TEXT PRIMARY KEY,
    payload JSONB NOT NULL,
    status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'processing', 'done', 'failed')),
    attempts INT NOT NULL DEFAULT 0,
    last_error TEXT,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_wa_inbox_unfinished ON whatsapp_inbox (status, updated_at) WHERE status IN ('pending', 'processing');

-- WhatsApp flight booking: the passenger details being collected in chat.
-- booking_draft is ENCRYPTED (identity details) and cleared as soon as the
-- booking row exists or the customer cancels; stale drafts expire after 2h.
ALTER TABLE whatsapp_conversations ADD COLUMN IF NOT EXISTS booking_stage TEXT;
ALTER TABLE whatsapp_conversations ADD COLUMN IF NOT EXISTS booking_draft TEXT;
ALTER TABLE whatsapp_conversations ADD COLUMN IF NOT EXISTS booking_stage_at TIMESTAMPTZ;

-- The customer's language on WhatsApp ('en' | 'ar'), detected from what they type.
ALTER TABLE whatsapp_conversations ADD COLUMN IF NOT EXISTS language TEXT NOT NULL DEFAULT 'en';

-- Conversation lifecycle (separate from the lead's sales status and from the
-- in-flight step flags): active | paused | closed | follow_up_required.
-- Customer consent to follow-up messages is its own flag (marketing_opt_out)
-- and is never cleared by the customer writing again.
ALTER TABLE whatsapp_conversations ADD COLUMN IF NOT EXISTS lifecycle TEXT NOT NULL DEFAULT 'active';
ALTER TABLE whatsapp_conversations ADD COLUMN IF NOT EXISTS lifecycle_reason TEXT;
ALTER TABLE whatsapp_conversations ADD COLUMN IF NOT EXISTS lifecycle_at TIMESTAMPTZ;
ALTER TABLE whatsapp_conversations ADD COLUMN IF NOT EXISTS follow_up_due_at TIMESTAMPTZ;
ALTER TABLE whatsapp_conversations ADD COLUMN IF NOT EXISTS marketing_opt_out BOOLEAN NOT NULL DEFAULT FALSE;
ALTER TABLE whatsapp_conversations ADD COLUMN IF NOT EXISTS last_intent TEXT;
ALTER TABLE whatsapp_conversations ADD COLUMN IF NOT EXISTS assigned_user_id BIGINT REFERENCES users(id) ON DELETE SET NULL;
CREATE INDEX IF NOT EXISTS idx_wa_conversations_lifecycle ON whatsapp_conversations (agency_id, lifecycle) WHERE lifecycle <> 'active';

-- Audit trail of every lifecycle / consent / assignment change.
CREATE TABLE IF NOT EXISTS whatsapp_conversation_events (
    id BIGSERIAL PRIMARY KEY,
    conversation_id BIGINT NOT NULL REFERENCES whatsapp_conversations(id) ON DELETE CASCADE,
    agency_id BIGINT NOT NULL,
    kind TEXT NOT NULL,             -- lifecycle | opt_out | opt_in | assignment
    from_value TEXT,
    to_value TEXT,
    reason TEXT,
    actor TEXT NOT NULL,            -- customer | ai | system | agent:<user id>
    created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_wa_conv_events ON whatsapp_conversation_events (conversation_id, id DESC);

-- Delivery receipts from Meta's status webhooks, keyed by the message id the
-- send returned (stored in messages.metadata->>'wamid' for agent replies).
CREATE TABLE IF NOT EXISTS whatsapp_message_status (
    wamid TEXT PRIMARY KEY,
    agency_id BIGINT NOT NULL,
    status TEXT NOT NULL,           -- sent | delivered | read | failed
    error TEXT,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- Every message we send to a customer, with Meta's furthest receipt for it. Lets the
-- inbox show delivered / read ticks for the AI's replies too (a read receipt for a later
-- message means the earlier ones were seen), not just for messages an agent typed.
CREATE TABLE IF NOT EXISTS whatsapp_outbound (
    wamid TEXT PRIMARY KEY,
    phone_number_id TEXT NOT NULL,
    wa_id TEXT NOT NULL,
    sent_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    status TEXT NOT NULL DEFAULT 'sent'
);
CREATE INDEX IF NOT EXISTS idx_wa_outbound_chat ON whatsapp_outbound (phone_number_id, wa_id, sent_at DESC);
-- What was actually sent (so the agency dashboard shows every message the customer received, not only AI turns).
ALTER TABLE whatsapp_outbound ADD COLUMN IF NOT EXISTS id BIGSERIAL;
CREATE UNIQUE INDEX IF NOT EXISTS idx_wa_outbound_id ON whatsapp_outbound (id);
ALTER TABLE whatsapp_outbound ADD COLUMN IF NOT EXISTS agency_id BIGINT;
ALTER TABLE whatsapp_outbound ADD COLUMN IF NOT EXISTS thread_id UUID;
ALTER TABLE whatsapp_outbound ADD COLUMN IF NOT EXISTS kind TEXT;
ALTER TABLE whatsapp_outbound ADD COLUMN IF NOT EXISTS body TEXT;
CREATE INDEX IF NOT EXISTS idx_wa_outbound_thread ON whatsapp_outbound (thread_id, sent_at);

-- The approved WhatsApp template an agency uses to start a conversation (or reopen one after the
-- 24-hour window). Templates live in each agency's own Meta account, so the name is per channel.
-- outreach_template_body is only our copy of the approved text ({{1}} = customer, {{2}} = agency)
-- so the chat can show what was sent.
ALTER TABLE agency_whatsapp_channels ADD COLUMN IF NOT EXISTS outreach_template_name TEXT;
ALTER TABLE agency_whatsapp_channels ADD COLUMN IF NOT EXISTS outreach_template_lang TEXT NOT NULL DEFAULT 'en';
ALTER TABLE agency_whatsapp_channels ADD COLUMN IF NOT EXISTS outreach_template_body TEXT;

-- The platform's own business: Plan To Travel's main website is a first-class agency. Exactly one
-- row may be platform-owned (the partial unique index enforces it); it is found by this flag, never
-- by slug or name, so it can be renamed or re-slugged freely. Unmetered (no credits), never
-- suspendable, and its bookings carry no platform fee (the platform is the seller).
ALTER TABLE agencies ADD COLUMN IF NOT EXISTS is_platform_owned BOOLEAN NOT NULL DEFAULT FALSE;
CREATE UNIQUE INDEX IF NOT EXISTS idx_agencies_one_platform_owned ON agencies (is_platform_owned) WHERE is_platform_owned;
CREATE INDEX IF NOT EXISTS idx_leads_agency_created ON leads (agency_id, created_at DESC);

-- Credits: the 30-day grace at zero, tiered platform fee and seat limits per plan, and the email trail.
-- credits_zero_since is set the moment an agency's balance reaches 0 and cleared by any top-up; the planner
-- is unpublished once it is older than the grace period.
ALTER TABLE agencies ADD COLUMN IF NOT EXISTS credits_zero_since TIMESTAMPTZ;
-- NULL = use the global booking_platform_fee_bps / unlimited seats.
ALTER TABLE plans ADD COLUMN IF NOT EXISTS platform_fee_bps INTEGER CHECK (platform_fee_bps IS NULL OR (platform_fee_bps >= 0 AND platform_fee_bps <= 2000));
ALTER TABLE plans ADD COLUMN IF NOT EXISTS max_team_seats INTEGER CHECK (max_team_seats IS NULL OR max_team_seats >= 1);

-- One row per lifecycle email already sent (kind + a reference for the cycle it belongs to), so a sweep that
-- runs every hour never sends the same warning twice.
CREATE TABLE IF NOT EXISTS agency_notice_log (
    agency_id BIGINT NOT NULL REFERENCES agencies(id) ON DELETE CASCADE,
    kind TEXT NOT NULL,
    ref TEXT NOT NULL,
    sent_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    PRIMARY KEY (agency_id, kind, ref)
);

-- Something a customer tried to do on an unpublished agency's planner (no personal details stored).
CREATE TABLE IF NOT EXISTS agency_missed_activity (
    id BIGSERIAL PRIMARY KEY,
    agency_id BIGINT NOT NULL REFERENCES agencies(id) ON DELETE CASCADE,
    kind TEXT NOT NULL,                    -- search | plan | enquiry | booking | download | message | redirected
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    notified_at TIMESTAMPTZ
);
CREATE INDEX IF NOT EXISTS idx_missed_activity_agency ON agency_missed_activity (agency_id, notified_at, created_at DESC);

-- Brand Studio: one editable draft and one published copy of an agency's website configuration, immutable
-- snapshots for history and restore, custom pages, and the platform's own versioned legal documents.
CREATE TABLE IF NOT EXISTS agency_site_configs (
    agency_id BIGINT PRIMARY KEY REFERENCES agencies(id) ON DELETE CASCADE,
    draft JSONB NOT NULL DEFAULT '{}'::jsonb,
    published JSONB,                       -- NULL until first publish: the public site uses the agency defaults
    version INTEGER NOT NULL DEFAULT 0,    -- number of the live (published) version
    draft_updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    published_at TIMESTAMPTZ,
    published_by TEXT,
    preview_token TEXT,
    preview_expires_at TIMESTAMPTZ,
    custom_domain TEXT,
    domain_token TEXT,
    domain_verified_at TIMESTAMPTZ
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_site_custom_domain ON agency_site_configs (lower(custom_domain)) WHERE custom_domain IS NOT NULL;
CREATE UNIQUE INDEX IF NOT EXISTS idx_site_preview_token ON agency_site_configs (preview_token) WHERE preview_token IS NOT NULL;

CREATE TABLE IF NOT EXISTS agency_site_versions (
    id BIGSERIAL PRIMARY KEY,
    agency_id BIGINT NOT NULL REFERENCES agencies(id) ON DELETE CASCADE,
    version INTEGER NOT NULL,
    config JSONB NOT NULL,
    pages JSONB NOT NULL DEFAULT '[]'::jsonb,   -- the live custom pages at that moment
    note TEXT,
    published_by TEXT,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    UNIQUE (agency_id, version)
);

CREATE TABLE IF NOT EXISTS agency_site_pages (
    id BIGSERIAL PRIMARY KEY,
    agency_id BIGINT NOT NULL REFERENCES agencies(id) ON DELETE CASCADE,
    slug TEXT NOT NULL,
    status TEXT NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'live')),
    draft JSONB NOT NULL,
    published JSONB,                       -- the copy visitors see; set when the site is published
    updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    UNIQUE (agency_id, slug)
);

-- Platform-controlled legal text. Agencies cannot edit these. A new version is a new row; exactly one is current.
CREATE TABLE IF NOT EXISTS platform_legal_documents (
    id BIGSERIAL PRIMARY KEY,
    kind TEXT NOT NULL CHECK (kind IN ('terms', 'privacy', 'billing', 'acceptable_use', 'responsibility', 'supplier_notice')),
    version INTEGER NOT NULL,
    title TEXT NOT NULL,
    body TEXT NOT NULL,
    effective_date DATE NOT NULL,
    is_current BOOLEAN NOT NULL DEFAULT FALSE,
    created_by TEXT,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    UNIQUE (kind, version)
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_legal_one_current ON platform_legal_documents (kind) WHERE is_current;

-- ===========================================================================================================
-- Booking payments: secure payment links, the reconciliation queue, customer refund requests and the audit trail.
-- Payment state, supplier-booking state and refund state are kept apart (see docs/PAYMENTS_AND_REFUNDS.md).
-- ===========================================================================================================

-- A payment link a customer opens (/pay?t=<token>). Only a hash of the token is stored. A link is single-purpose: it
-- belongs to one Paddle transaction and one lead, expires, and dies once the payment settles or a newer link replaces it.
CREATE TABLE IF NOT EXISTS payment_links (
    id BIGSERIAL PRIMARY KEY,
    token_hash TEXT NOT NULL UNIQUE,
    agency_id BIGINT NOT NULL REFERENCES agencies(id) ON DELETE CASCADE,
    lead_id BIGINT REFERENCES leads(id) ON DELETE SET NULL,
    payment_reference TEXT NOT NULL,
    amount_cents BIGINT,
    currency TEXT,
    status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'paid', 'expired', 'cancelled', 'superseded')),
    expires_at TIMESTAMPTZ NOT NULL,
    opened_count INTEGER NOT NULL DEFAULT 0,
    last_opened_at TIMESTAMPTZ,
    paid_at TIMESTAMPTZ,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_payment_links_txn ON payment_links (payment_reference);
CREATE INDEX IF NOT EXISTS idx_payment_links_lead ON payment_links (lead_id, status);
-- At most one live link per lead: a newer link always replaces the older one.
CREATE UNIQUE INDEX IF NOT EXISTS idx_payment_links_one_active ON payment_links (lead_id) WHERE status = 'active';

-- The reconciliation queue: a customer has paid but a person still has to act (the flight could not be ticketed, a hotel
-- needs confirming, a payment is unconfirmed). One open case per kind and transaction.
CREATE TABLE IF NOT EXISTS booking_cases (
    id BIGSERIAL PRIMARY KEY,
    agency_id BIGINT NOT NULL REFERENCES agencies(id) ON DELETE CASCADE,
    lead_id BIGINT REFERENCES leads(id) ON DELETE SET NULL,
    flight_order_request_id BIGINT REFERENCES flight_order_requests(id) ON DELETE SET NULL,
    payment_reference TEXT NOT NULL,
    kind TEXT NOT NULL CHECK (kind IN ('ticketing_failed', 'hotel_confirmation', 'payment_unconfirmed')),
    status TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'in_progress', 'resolved')),
    resolution TEXT CHECK (resolution IN ('rebooked', 'refunded', 'confirmed', 'cancelled', 'other')),
    detail TEXT,
    note TEXT,
    opened_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    resolved_at TIMESTAMPTZ,
    resolved_by BIGINT,
    UNIQUE (kind, payment_reference)
);
CREATE INDEX IF NOT EXISTS idx_booking_cases_agency ON booking_cases (agency_id, status, opened_at DESC);

-- A customer's request to be refunded for a booking payment. A request is NOT a refund: it moves money only after an
-- explicit approval by the agency, and only to the original payment method, through Paddle.
CREATE TABLE IF NOT EXISTS booking_refund_requests (
    id BIGSERIAL PRIMARY KEY,
    public_ref TEXT NOT NULL UNIQUE,
    agency_id BIGINT NOT NULL REFERENCES agencies(id) ON DELETE CASCADE,
    lead_id BIGINT REFERENCES leads(id) ON DELETE SET NULL,
    flight_order_request_id BIGINT REFERENCES flight_order_requests(id) ON DELETE SET NULL,
    payment_reference TEXT NOT NULL,
    currency TEXT NOT NULL,
    paid_cents BIGINT NOT NULL,
    requested_cents BIGINT NOT NULL CHECK (requested_cents > 0),
    approved_cents BIGINT CHECK (approved_cents IS NULL OR approved_cents > 0),
    reason TEXT NOT NULL,
    requester_email TEXT,
    status TEXT NOT NULL DEFAULT 'requested'
        CHECK (status IN ('requested', 'needs_info', 'approved', 'rejected', 'processing', 'succeeded', 'failed', 'cancelled')),
    -- Refunding the payment does not cancel the airline / hotel booking; that is tracked separately.
    supplier_cancellation TEXT NOT NULL DEFAULT 'not_required'
        CHECK (supplier_cancellation IN ('not_required', 'required', 'confirmed', 'failed')),
    decision_note TEXT,
    reviewed_by BIGINT,
    reviewed_at TIMESTAMPTZ,
    provider_refund_id TEXT,
    provider_status TEXT,
    failure_reason TEXT,
    attempts INTEGER NOT NULL DEFAULT 0,
    requested_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    completed_at TIMESTAMPTZ
);
-- At most one refund in flight per payment, enforced by the database, so a double click or a retry can never produce two.
CREATE UNIQUE INDEX IF NOT EXISTS idx_booking_refund_one_open
    ON booking_refund_requests (payment_reference) WHERE status IN ('requested', 'needs_info', 'approved', 'processing');
CREATE INDEX IF NOT EXISTS idx_booking_refund_agency ON booking_refund_requests (agency_id, status, requested_at DESC);

-- Append-only record of every financial decision and transition.
CREATE TABLE IF NOT EXISTS financial_audit_events (
    id BIGSERIAL PRIMARY KEY,
    agency_id BIGINT,
    entity_type TEXT NOT NULL,
    entity_id TEXT NOT NULL,
    event TEXT NOT NULL,
    actor_type TEXT NOT NULL DEFAULT 'system',
    actor_id BIGINT,
    detail JSONB NOT NULL DEFAULT '{}'::jsonb,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_financial_audit_entity ON financial_audit_events (entity_type, entity_id, created_at);

-- Provider (Paddle) webhook deliveries: deduplicated by event id, kept for diagnosis, failures visible to operators.
CREATE TABLE IF NOT EXISTS provider_events (
    event_id TEXT PRIMARY KEY,
    provider TEXT NOT NULL DEFAULT 'paddle',
    event_type TEXT NOT NULL,
    reference TEXT,
    received_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    processed_at TIMESTAMPTZ,
    error TEXT
);
CREATE INDEX IF NOT EXISTS idx_provider_events_problem ON provider_events (received_at DESC) WHERE error IS NOT NULL;

-- ===========================================================================================================
-- Booking commissions, booking records and booking invoices (see docs/BOOKING_PAYMENTS_AND_INVOICES.md)
-- ===========================================================================================================

-- Commission rates in basis points. The agency chooses its own (0, 1, 2 or 3 %, enforced here as well as in the API);
-- the platform rate is set by a Super Admin per agency (default 0, capped by config). Both default to 0.
ALTER TABLE agencies ADD COLUMN IF NOT EXISTS agency_commission_bps SMALLINT NOT NULL DEFAULT 0;
ALTER TABLE agencies DROP CONSTRAINT IF EXISTS agencies_agency_commission_bps_check;
ALTER TABLE agencies ADD CONSTRAINT agencies_agency_commission_bps_check CHECK (agency_commission_bps IN (0, 100, 200, 300));
ALTER TABLE agencies ADD COLUMN IF NOT EXISTS platform_commission_bps INTEGER NOT NULL DEFAULT 0;
ALTER TABLE agencies DROP CONSTRAINT IF EXISTS agencies_platform_commission_bps_check;
ALTER TABLE agencies ADD CONSTRAINT agencies_platform_commission_bps_check CHECK (platform_commission_bps >= 0 AND platform_commission_bps <= 5000);
ALTER TABLE agencies ADD COLUMN IF NOT EXISTS commissions_updated_at TIMESTAMPTZ;

-- Every change to either rate: who, when, old and new. Bookings keep their own snapshot, so a change here never
-- touches a booking that already exists.
CREATE TABLE IF NOT EXISTS commission_history (
    id BIGSERIAL PRIMARY KEY,
    agency_id BIGINT NOT NULL REFERENCES agencies(id) ON DELETE CASCADE,
    kind TEXT NOT NULL CHECK (kind IN ('agency', 'platform')),
    old_bps INTEGER NOT NULL,
    new_bps INTEGER NOT NULL,
    changed_by BIGINT,
    changed_by_role TEXT NOT NULL,
    reason TEXT,
    effective_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_commission_history_agency ON commission_history (agency_id, created_at DESC);

-- The unified booking record: one row per booking attempt, with the price breakdown snapshotted at checkout, the
-- ownership, channel and references, and SEPARATE payment / supplier / refund statuses. Money is in integer minor units.
CREATE TABLE IF NOT EXISTS bookings (
    id BIGSERIAL PRIMARY KEY,
    public_ref TEXT NOT NULL UNIQUE,
    agency_id BIGINT NOT NULL REFERENCES agencies(id) ON DELETE CASCADE,
    lead_id BIGINT REFERENCES leads(id) ON DELETE SET NULL,
    flight_order_request_id BIGINT REFERENCES flight_order_requests(id) ON DELETE SET NULL,
    channel TEXT NOT NULL DEFAULT 'agency_site' CHECK (channel IN ('main_site', 'agency_site', 'whatsapp', 'dashboard')),
    product TEXT NOT NULL CHECK (product IN ('flight', 'hotel', 'combined')),
    currency TEXT NOT NULL,
    supplier_minor BIGINT NOT NULL CHECK (supplier_minor >= 0),
    agency_commission_bps INTEGER NOT NULL DEFAULT 0,
    agency_commission_minor BIGINT NOT NULL DEFAULT 0,
    platform_commission_bps INTEGER NOT NULL DEFAULT 0,
    platform_commission_minor BIGINT NOT NULL DEFAULT 0,
    tax_bps INTEGER NOT NULL DEFAULT 0,
    tax_minor BIGINT NOT NULL DEFAULT 0,
    payment_fee_minor BIGINT NOT NULL DEFAULT 0,
    total_minor BIGINT NOT NULL CHECK (total_minor >= 0),
    calc_version TEXT NOT NULL DEFAULT '2',
    pricing JSONB NOT NULL DEFAULT '{}'::jsonb,
    details JSONB NOT NULL DEFAULT '{}'::jsonb,
    customer JSONB NOT NULL DEFAULT '{}'::jsonb,
    payment_reference TEXT UNIQUE,
    payment_status TEXT NOT NULL DEFAULT 'awaiting_payment'
        CHECK (payment_status IN ('awaiting_payment', 'processing', 'succeeded', 'failed', 'expired')),
    supplier_status TEXT NOT NULL DEFAULT 'pending'
        CHECK (supplier_status IN ('pending', 'confirmed', 'failed', 'on_hold', 'cancelled', 'manual_review')),
    refund_status TEXT NOT NULL DEFAULT 'none'
        CHECK (refund_status IN ('none', 'requested', 'under_review', 'approved', 'processing', 'partially_refunded', 'refunded', 'rejected', 'failed')),
    supplier_reference TEXT,
    paid_minor BIGINT NOT NULL DEFAULT 0 CHECK (paid_minor >= 0),
    refunded_minor BIGINT NOT NULL DEFAULT 0 CHECK (refunded_minor >= 0),
    paid_at TIMESTAMPTZ,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_bookings_agency ON bookings (agency_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_bookings_lead ON bookings (lead_id);
CREATE UNIQUE INDEX IF NOT EXISTS idx_bookings_flight_order ON bookings (flight_order_request_id) WHERE flight_order_request_id IS NOT NULL;

-- Invoices and credit notes issued for bookings. An invoice is a snapshot taken when the payment cleared and is never
-- edited; a refund adds a credit note and leaves the invoice intact. Numbers come from sequences (unique, gap-tolerant).
CREATE SEQUENCE IF NOT EXISTS booking_invoice_seq;
CREATE SEQUENCE IF NOT EXISTS booking_credit_note_seq;
CREATE TABLE IF NOT EXISTS booking_invoices (
    id BIGSERIAL PRIMARY KEY,
    invoice_number TEXT NOT NULL UNIQUE,
    kind TEXT NOT NULL DEFAULT 'invoice' CHECK (kind IN ('invoice', 'credit_note')),
    booking_id BIGINT NOT NULL REFERENCES bookings(id) ON DELETE CASCADE,
    agency_id BIGINT NOT NULL REFERENCES agencies(id) ON DELETE CASCADE,
    related_invoice_id BIGINT REFERENCES booking_invoices(id) ON DELETE SET NULL,
    refund_request_id BIGINT,
    currency TEXT NOT NULL,
    total_minor BIGINT NOT NULL,
    status TEXT NOT NULL DEFAULT 'issued' CHECK (status IN ('issued', 'partially_refunded', 'refunded', 'void')),
    snapshot JSONB NOT NULL,
    issued_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_booking_invoice_one_per_booking ON booking_invoices (booking_id) WHERE kind = 'invoice';
CREATE UNIQUE INDEX IF NOT EXISTS idx_booking_credit_note_per_refund ON booking_invoices (refund_request_id) WHERE kind = 'credit_note';
CREATE INDEX IF NOT EXISTS idx_booking_invoices_agency ON booking_invoices (agency_id, issued_at DESC);

-- Refunds are reviewed by the platform: a request waits for a Super Admin, who can mark it under review first.
ALTER TABLE booking_refund_requests DROP CONSTRAINT IF EXISTS booking_refund_requests_status_check;
ALTER TABLE booking_refund_requests ADD CONSTRAINT booking_refund_requests_status_check
    CHECK (status IN ('requested', 'under_review', 'needs_info', 'approved', 'rejected', 'processing', 'succeeded', 'failed', 'cancelled'));
ALTER TABLE booking_refund_requests ADD COLUMN IF NOT EXISTS booking_id BIGINT REFERENCES bookings(id) ON DELETE SET NULL;
ALTER TABLE booking_refund_requests ADD COLUMN IF NOT EXISTS review_due_at TIMESTAMPTZ;
DROP INDEX IF EXISTS idx_booking_refund_one_open;
CREATE UNIQUE INDEX IF NOT EXISTS idx_booking_refund_one_open
    ON booking_refund_requests (payment_reference) WHERE status IN ('requested', 'under_review', 'needs_info', 'approved', 'processing');

-- The extra price components snapshotted on a flight order (tax and the disclosed payment fee).
ALTER TABLE flight_order_requests ADD COLUMN IF NOT EXISTS tax_amount TEXT;
ALTER TABLE flight_order_requests ADD COLUMN IF NOT EXISTS payment_fee_amount TEXT;

-- A card-network dispute (chargeback) reported by the payment provider is a reconciliation case like any other unresolved payment.
ALTER TABLE booking_cases DROP CONSTRAINT IF EXISTS booking_cases_kind_check;
ALTER TABLE booking_cases ADD CONSTRAINT booking_cases_kind_check
    CHECK (kind IN ('ticketing_failed', 'hotel_confirmation', 'payment_unconfirmed', 'payment_dispute'));

-- ===========================================================================================================
-- Travel payment providers (see docs/TRAVEL_PAYMENT_ARCHITECTURE.md)
-- ===========================================================================================================

-- The sandbox provider's own payments and refunds: a stand-in for a real provider in development and tests. Never used in production.
CREATE TABLE IF NOT EXISTS sandbox_payments (
    reference TEXT PRIMARY KEY,
    amount_minor BIGINT NOT NULL,
    currency TEXT NOT NULL,
    description TEXT,
    status TEXT NOT NULL DEFAULT 'requires_payment' CHECK (status IN ('requires_payment', 'processing', 'paid', 'failed', 'cancelled', 'expired')),
    attempt_failed BOOLEAN NOT NULL DEFAULT false,
    success_url TEXT,
    cancel_url TEXT,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    paid_at TIMESTAMPTZ
);
CREATE TABLE IF NOT EXISTS sandbox_refunds (
    id TEXT PRIMARY KEY,
    reference TEXT NOT NULL,
    amount_minor BIGINT NOT NULL,
    tag TEXT,
    idempotency_key TEXT UNIQUE,
    status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'succeeded', 'failed')),
    settle_after TIMESTAMPTZ NOT NULL DEFAULT now(),
    created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_sandbox_refunds_reference ON sandbox_refunds (reference);

-- Which provider collected a booking's payment, and the hosted checkout URL a payment link may open (if the provider has one).
ALTER TABLE bookings ADD COLUMN IF NOT EXISTS payment_provider TEXT;
ALTER TABLE payment_links ADD COLUMN IF NOT EXISTS provider TEXT;
ALTER TABLE payment_links ADD COLUMN IF NOT EXISTS checkout_url TEXT;
ALTER TABLE payment_links ADD COLUMN IF NOT EXISTS success_url TEXT;
ALTER TABLE payment_links ADD COLUMN IF NOT EXISTS cancel_url TEXT;
ALTER TABLE flight_order_requests DROP CONSTRAINT IF EXISTS flight_order_requests_payment_gateway_check;
ALTER TABLE flight_order_requests ADD CONSTRAINT flight_order_requests_payment_gateway_check CHECK (payment_gateway IN ('stripe', 'paddle', 'sandbox'));

-- ===========================================================================================================
-- Centralised commission policy, earnings ledger and settlements (see docs/COMMISSIONS_AND_EARNINGS.md)
-- ===========================================================================================================

-- The single source of truth for the markup on a booking. ONLY a Super Admin creates or ends a policy; an agency cannot change
-- any rate. A policy is never edited: a change is a new row (its id is the policy version), so history is the table itself.
-- A booking snapshots the policy id and the rates it was quoted at, so changing the policy never touches an existing booking.
CREATE TABLE IF NOT EXISTS commission_policies (
    id BIGSERIAL PRIMARY KEY,
    agency_id BIGINT REFERENCES agencies(id) ON DELETE CASCADE,        -- NULL: applies to every agency
    product TEXT NOT NULL DEFAULT 'all' CHECK (product IN ('flight', 'hotel', 'all')),
    agency_bps INTEGER NOT NULL CHECK (agency_bps >= 0 AND agency_bps <= 5000),
    platform_bps INTEGER NOT NULL CHECK (platform_bps >= 0 AND platform_bps <= 5000),
    -- supplier_total: the supplier's quoted total (taxes included); supplier_base_excl_tax: the supplier base fare without its taxes
    commission_base TEXT NOT NULL DEFAULT 'supplier_total' CHECK (commission_base IN ('supplier_total', 'supplier_base_excl_tax')),
    is_exemption BOOLEAN NOT NULL DEFAULT false,                        -- a special rule for one agency (for example a reduced rate)
    effective_from TIMESTAMPTZ NOT NULL DEFAULT now(),
    effective_to TIMESTAMPTZ,
    status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'cancelled')),
    reason TEXT,
    created_by BIGINT,
    created_by_email TEXT,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_commission_policies_lookup ON commission_policies (agency_id, product, effective_from DESC);
-- The first policy: agency 1.8 % + platform 1.2 % = a combined 3 % markup, for every agency and both products.
INSERT INTO commission_policies (agency_id, product, agency_bps, platform_bps, commission_base, reason, created_by_email, effective_from)
SELECT NULL, 'all', 180, 120, 'supplier_total', 'Initial default policy', 'system', '2000-01-01'
WHERE NOT EXISTS (SELECT 1 FROM commission_policies);

-- What a booking was priced with, and hotel supplier commission (estimated / actually confirmed, never counted as cash until confirmed).
ALTER TABLE bookings ADD COLUMN IF NOT EXISTS policy_id BIGINT;
ALTER TABLE bookings ADD COLUMN IF NOT EXISTS supplier_commission_estimated_minor BIGINT;
ALTER TABLE bookings ADD COLUMN IF NOT EXISTS supplier_commission_actual_minor BIGINT;

-- Earnings: an append-only ledger of what each booking earns the agency and the platform. An accrual is written when the payment
-- succeeds, a reversal when a refund completes (in the refunded proportion); neither is cash. Settlement is separate: an agency
-- payout is a row in earnings_settlements that Super Admin marks paid with the bank reference, and only then is it "paid".
CREATE TABLE IF NOT EXISTS earnings_settlements (
    id BIGSERIAL PRIMARY KEY,
    agency_id BIGINT NOT NULL REFERENCES agencies(id) ON DELETE CASCADE,
    currency TEXT NOT NULL,
    total_minor BIGINT NOT NULL,
    status TEXT NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'paid', 'cancelled')),
    reference TEXT,                       -- the external payment reference (bank transfer id) once paid
    note TEXT,
    created_by BIGINT,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    paid_at TIMESTAMPTZ,
    paid_by BIGINT
);
CREATE INDEX IF NOT EXISTS idx_earnings_settlements_agency ON earnings_settlements (agency_id, created_at DESC);

CREATE TABLE IF NOT EXISTS earnings_ledger (
    id BIGSERIAL PRIMARY KEY,
    booking_id BIGINT NOT NULL REFERENCES bookings(id) ON DELETE CASCADE,
    agency_id BIGINT NOT NULL REFERENCES agencies(id) ON DELETE CASCADE,
    beneficiary TEXT NOT NULL CHECK (beneficiary IN ('agency', 'platform')),
    entry_type TEXT NOT NULL CHECK (entry_type IN ('accrual', 'reversal')),
    amount_minor BIGINT NOT NULL,         -- accrual positive, reversal negative
    currency TEXT NOT NULL,
    rate_bps INTEGER,
    policy_id BIGINT,
    refund_request_id BIGINT,
    settlement_id BIGINT REFERENCES earnings_settlements(id) ON DELETE SET NULL,
    idempotency_key TEXT NOT NULL UNIQUE,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_earnings_ledger_agency ON earnings_ledger (agency_id, beneficiary, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_earnings_ledger_booking ON earnings_ledger (booking_id);

-- Money actually received by the platform for its commission (recorded by Super Admin against a bank statement), so the platform's
-- earnings can be reconciled with cash instead of being assumed.
CREATE TABLE IF NOT EXISTS platform_receipts (
    id BIGSERIAL PRIMARY KEY,
    currency TEXT NOT NULL,
    amount_minor BIGINT NOT NULL CHECK (amount_minor > 0),
    reference TEXT NOT NULL,
    note TEXT,
    received_on DATE NOT NULL DEFAULT CURRENT_DATE,
    created_by BIGINT,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- Refunds: the supplier's cancellation quote and what it implies, kept on the request.
ALTER TABLE booking_refund_requests ADD COLUMN IF NOT EXISTS supplier_quote JSONB;
ALTER TABLE booking_refund_requests ADD COLUMN IF NOT EXISTS supplier_refund_minor BIGINT;
ALTER TABLE booking_refund_requests ADD COLUMN IF NOT EXISTS suggested_cents BIGINT;
ALTER TABLE booking_refund_requests ADD COLUMN IF NOT EXISTS supplier_cancellation_id TEXT;

-- The one-shot claim that guards the airline call: set atomically before an order is created or a hold is paid, so duplicate or
-- concurrent payment events can never place two airline orders (or pay one hold twice) for the same payment.
ALTER TABLE flight_order_requests ADD COLUMN IF NOT EXISTS ticketing_claimed_at TIMESTAMPTZ;

-- Messages from the public Contact Us page (/contact). Saved before anything is e-mailed, so a mail failure never
-- loses one. email_status records whether the team notification went out.
CREATE TABLE IF NOT EXISTS contact_messages (
    id BIGSERIAL PRIMARY KEY,
    name TEXT NOT NULL,
    email TEXT NOT NULL,
    company TEXT,
    phone TEXT,
    business_type TEXT,
    interest TEXT,
    message TEXT NOT NULL,
    email_status TEXT NOT NULL DEFAULT 'pending' CHECK (email_status IN ('pending', 'sent', 'failed', 'disabled')),
    created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_contact_messages_created ON contact_messages (created_at DESC);

-- --- Platform fee model (replaces agency commission) -----------------------------------------------------------------------
-- Agencies no longer earn a commission from the platform. Plan To Travel charges each agency a PLATFORM FEE on the bookings it
-- makes (a percentage of the supplier total, accrued against the agency and never added to the traveller's price), and direct
-- bookings on the main website carry a separate DIRECT MARKUP that is platform revenue. Both rates live in commission_policies
-- (append-only, effective-dated, audited), told apart by `model`. Every row written before this change stays as 'legacy' history
-- and is never resolved for a new quote and never counted as a platform fee.
ALTER TABLE commission_policies ADD COLUMN IF NOT EXISTS model TEXT NOT NULL DEFAULT 'legacy';
ALTER TABLE commission_policies DROP CONSTRAINT IF EXISTS commission_policies_model_check;
ALTER TABLE commission_policies ADD CONSTRAINT commission_policies_model_check CHECK (model IN ('legacy', 'platform_fee', 'direct_markup', 'agency_markup'));
CREATE INDEX IF NOT EXISTS idx_commission_policies_model ON commission_policies (model, agency_id, product, effective_from DESC);
INSERT INTO commission_policies (agency_id, product, agency_bps, platform_bps, commission_base, model, reason, created_by_email, effective_from)
SELECT NULL, 'all', 0, 300, 'supplier_total', 'platform_fee', 'Default platform fee charged to agencies (3%)', 'system', '2000-01-01'
WHERE NOT EXISTS (SELECT 1 FROM commission_policies WHERE model = 'platform_fee');
INSERT INTO commission_policies (agency_id, product, agency_bps, platform_bps, commission_base, model, reason, created_by_email, effective_from)
SELECT NULL, 'all', 0, 300, 'supplier_total', 'direct_markup', 'Default markup on direct bookings made on the main website (3%)', 'system', '2000-01-01'
WHERE NOT EXISTS (SELECT 1 FROM commission_policies WHERE model = 'direct_markup');

-- The platform fee a booking owes Plan To Travel, snapshotted when it is quoted. It is NOT part of total_minor: the traveller is
-- never charged it. fee_base_minor is the amount the rate was applied to.
ALTER TABLE bookings ADD COLUMN IF NOT EXISTS platform_fee_bps INTEGER NOT NULL DEFAULT 0;
ALTER TABLE bookings ADD COLUMN IF NOT EXISTS platform_fee_minor BIGINT NOT NULL DEFAULT 0;
ALTER TABLE bookings ADD COLUMN IF NOT EXISTS platform_fee_base_minor BIGINT NOT NULL DEFAULT 0;

-- What an earnings_ledger row is: 'platform_fee' (owed by the agency), 'direct_markup' (revenue from a direct booking), or NULL for a
-- row written under the old commission model ('legacy'). Reversals carry the kind of the accrual they reverse.
ALTER TABLE earnings_ledger ADD COLUMN IF NOT EXISTS kind TEXT;
CREATE INDEX IF NOT EXISTS idx_earnings_ledger_kind ON earnings_ledger (kind, agency_id);

-- Money an agency has paid Plan To Travel towards its platform fees (agency_id set), as opposed to other platform receipts.
ALTER TABLE platform_receipts ADD COLUMN IF NOT EXISTS agency_id BIGINT REFERENCES agencies(id);
CREATE INDEX IF NOT EXISTS idx_platform_receipts_agency ON platform_receipts (agency_id, received_on DESC);

-- The Super Admin's notification bell: every request that needs the platform team stays here until it is dismissed. ref_key makes the
-- same event (a retried webhook, a re-clicked button) one row.
CREATE TABLE IF NOT EXISTS admin_notifications (
    id BIGSERIAL PRIMARY KEY,
    kind TEXT NOT NULL,
    title TEXT NOT NULL,
    body TEXT NOT NULL DEFAULT '',
    link TEXT,
    agency_id BIGINT REFERENCES agencies(id) ON DELETE SET NULL,
    ref_key TEXT UNIQUE,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    dismissed_at TIMESTAMPTZ,
    dismissed_by BIGINT
);
CREATE INDEX IF NOT EXISTS idx_admin_notifications_active ON admin_notifications (created_at DESC) WHERE dismissed_at IS NULL;

-- Pricing model v5: the TRAVELLER pays the platform fee (non-refundable) and, on an agency booking, the agency's markup (set per agency by the
-- Super Admin, default 0 %, refunded in proportion to the supplier refund). 'agency_markup' joins the two earlier rate models.
INSERT INTO commission_policies (agency_id, product, agency_bps, platform_bps, commission_base, model, reason, created_by_email, effective_from)
SELECT NULL, 'all', 0, 0, 'supplier_total', 'agency_markup', 'Default agency markup: none until the Super Admin sets one for an agency', 'system', '2000-01-01'
WHERE NOT EXISTS (SELECT 1 FROM commission_policies WHERE model = 'agency_markup');

-- Manage my booking: one-time e-mailed codes (only a keyed hash is stored; short-lived; limited attempts) ...
CREATE TABLE IF NOT EXISTS booking_access_codes (
    id BIGSERIAL PRIMARY KEY,
    email TEXT NOT NULL,
    booking_id BIGINT NOT NULL REFERENCES bookings(id) ON DELETE CASCADE,
    code_hash TEXT NOT NULL,
    expires_at TIMESTAMPTZ NOT NULL,
    attempts INTEGER NOT NULL DEFAULT 0,
    used_at TIMESTAMPTZ,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_booking_access_codes_email ON booking_access_codes (email, created_at DESC);

-- ... and the cancellation quote a customer was shown. The supplier's own quote is what is confirmed; this row remembers the exact breakdown the
-- customer accepted, so what they confirm is what they were shown, and a quote can be accepted only once.
CREATE TABLE IF NOT EXISTS customer_cancellation_quotes (
    id BIGSERIAL PRIMARY KEY,
    token TEXT NOT NULL UNIQUE,
    booking_id BIGINT NOT NULL REFERENCES bookings(id) ON DELETE CASCADE,
    supplier_cancellation_id TEXT NOT NULL,
    supplier_refund_minor BIGINT NOT NULL,
    currency TEXT NOT NULL,
    breakdown JSONB NOT NULL,
    expires_at TIMESTAMPTZ NOT NULL,
    status TEXT NOT NULL DEFAULT 'offered' CHECK (status IN ('offered', 'accepted', 'superseded', 'failed')),
    refund_request_id BIGINT,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    accepted_at TIMESTAMPTZ
);
CREATE INDEX IF NOT EXISTS idx_customer_cancellation_quotes_booking ON customer_cancellation_quotes (booking_id, created_at DESC);

-- Who placed a booking: the traveller themselves ('customer') or a signed-in staff member of the agency booking for a customer the agency has
-- already charged ('agency_staff'). A staff booking carries no agency markup (the agency set its own price), only the platform fee.
ALTER TABLE bookings ADD COLUMN IF NOT EXISTS booked_by TEXT NOT NULL DEFAULT 'customer';
ALTER TABLE bookings ADD COLUMN IF NOT EXISTS booked_by_user_id BIGINT;

-- Two-factor sign-in (TOTP). The secret is encrypted; `last_counter` is the last accepted 30-second step (a code cannot be replayed);
-- recovery codes are stored only as HMACs and removed when used. A row without `enabled_at` is an unfinished set-up and has no effect.
CREATE TABLE IF NOT EXISTS user_mfa (
    user_id BIGINT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
    secret_encrypted TEXT NOT NULL,
    enabled_at TIMESTAMPTZ,
    last_counter BIGINT NOT NULL DEFAULT 0,
    recovery_hashes TEXT[] NOT NULL DEFAULT '{}',
    created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- Wrong-code lockout for two-factor: five wrong codes lock the account's code check for ten minutes (counted in the database, so it holds across instances).
ALTER TABLE user_mfa ADD COLUMN IF NOT EXISTS failed_attempts INT NOT NULL DEFAULT 0;
ALTER TABLE user_mfa ADD COLUMN IF NOT EXISTS locked_until TIMESTAMPTZ;
