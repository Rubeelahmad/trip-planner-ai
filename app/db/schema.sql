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
    plan_id BIGINT REFERENCES plans(id) ON DELETE SET NULL,
    credits_balance INTEGER NOT NULL DEFAULT 0 CHECK (credits_balance >= 0),
    trial_credits_granted BOOLEAN NOT NULL DEFAULT FALSE,
    current_period_end TIMESTAMPTZ,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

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
-- Backs repo.record_billable_event's "already recorded/charged?" check.
CREATE INDEX IF NOT EXISTS idx_events_dedupe
    ON activity_events (event_type, (metadata->>'dedupe_key'));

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
CREATE INDEX IF NOT EXISTS idx_threads_visitor ON threads (visitor_id, agency_id, updated_at DESC);
CREATE INDEX IF NOT EXISTS idx_threads_agency_visitor_ref ON threads (agency_id, visitor_ref);

ALTER TABLE leads ADD COLUMN IF NOT EXISTS agency_id BIGINT REFERENCES agencies(id) ON DELETE CASCADE;
ALTER TABLE leads ADD COLUMN IF NOT EXISTS status TEXT NOT NULL DEFAULT 'new'
    CHECK (status IN ('new', 'contacted', 'quoted', 'booked', 'lost'));
ALTER TABLE leads ADD COLUMN IF NOT EXISTS notes TEXT NOT NULL DEFAULT '';
ALTER TABLE leads ADD COLUMN IF NOT EXISTS source TEXT NOT NULL DEFAULT 'plan_download';
CREATE INDEX IF NOT EXISTS idx_leads_agency_updated ON leads (agency_id, updated_at DESC);
