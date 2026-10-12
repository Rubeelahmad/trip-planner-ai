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

-- Paddle equivalents of the two Stripe-specific columns/table above (see
-- app/platform/paddle_gateway.py) — kept as its own column pair rather than
-- generalizing stripe_checkout_session_id, so an invoice can show exactly
-- which gateway it was actually paid through without a separate column.
ALTER TABLE invoices ADD COLUMN IF NOT EXISTS payment_gateway TEXT CHECK (payment_gateway IN ('stripe', 'paddle'));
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
ALTER TABLE leads ADD COLUMN IF NOT EXISTS payment_collected_by TEXT CHECK (payment_collected_by IS NULL OR payment_collected_by IN ('agency', 'platform_stripe'));
ALTER TABLE leads ADD COLUMN IF NOT EXISTS stripe_checkout_session_id TEXT;
ALTER TABLE leads ADD COLUMN IF NOT EXISTS stripe_payment_intent_id TEXT;
CREATE UNIQUE INDEX IF NOT EXISTS idx_leads_stripe_checkout_session ON leads (stripe_checkout_session_id) WHERE stripe_checkout_session_id IS NOT NULL;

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
    stripe_checkout_session_id TEXT NOT NULL UNIQUE,
    offer_id TEXT NOT NULL,
    passenger_ids JSONB NOT NULL,
    total_amount TEXT NOT NULL,
    currency TEXT NOT NULL,
    passengers JSONB NOT NULL,
    status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'booked', 'failed')),
    duffel_order_id TEXT,
    booking_reference TEXT,
    error_message TEXT,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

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
