from functools import lru_cache
from typing import Literal

from pydantic import model_validator
from pydantic_settings import BaseSettings, SettingsConfigDict


class Settings(BaseSettings):
    model_config = SettingsConfigDict(env_file=".env", extra="ignore")

    environment: str = "development"

    # --- Hardening ---
    # The legacy single-shot /plan-trip and /tools/* routes (and their /mcp
    # exposure) spend paid LLM/Duffel quota with no authentication. None =
    # follow the environment (on in development, off in production); set
    # explicitly to override either way.
    legacy_tools_enabled: bool | None = None
    # The interactive API documentation (/docs, /redoc, /openapi.json) lists every endpoint and field, so it is only served in
    # local development. None = follow the environment (development only); never allowed on in production. Staff fetch the
    # schema, signed in as Super Admin, from GET /api/admin/openapi.json instead.
    api_docs_enabled: bool | None = None
    # Only honour X-Forwarded-For when this app really sits behind a
    # reverse proxy you control — otherwise any client can spoof its IP
    # and walk around every rate limit.
    trust_proxy_headers: bool = False
    # Comma-separated Host headers to accept (e.g. "api.example.com").
    # Empty = accept any (development).
    trusted_hosts: str = ""
    max_request_body_mb: int = 20
    # The website's PUBLIC https origin, used for links sent to customers
    # (e.g. the Paddle payment page). Falls back to FRONTEND_BASE_URL; a
    # localhost value is never sent to a customer.
    public_web_base_url: str = ""
    # Optional model-based intent classifier for WhatsApp messages the
    # deterministic rules don't recognise. Off by default: it adds one model
    # call per such message, which matters on a rate-limited provider tier.
    intent_llm_enabled: bool = False
    # Chat scaling. At most this many AI turns run at once in one process, so
    # a burst of customers queues instead of tripping the LLM provider's rate
    # limit (each turn makes several model calls).
    max_concurrent_ai_turns: int = 8
    # One customer can't flood a conversation: past this many WhatsApp
    # messages a minute, extra messages are dropped (with one polite notice).
    customer_msgs_per_minute: int = 20
    # Global per-client API rate limiting (see app/platform/ratelimit.py).
    # The multiplier scales every limit at once (0.5 = twice as strict).
    rate_limit_enabled: bool = True
    rate_limit_multiplier: float = 1.0
    # A client that keeps hitting 429s is blocked outright for this long.
    rate_limit_ban_seconds: int = 600
    # Postgres pool sizing and a ceiling on any single statement, so one
    # runaway query can't pin a connection (and with it the whole API).
    # Schema bootstrap and the one-off popular-counts backfill are exempt.
    db_pool_min_size: int = 2
    db_pool_max_size: int = 10
    db_statement_timeout_ms: int = 60_000
    # Hard ceiling on any single online booking charge, in the booking's
    # own currency — a sanity bound against a tampered or typo'd amount.
    max_booking_amount: float = 100_000.0

    # --- Legacy single-shot planner (kept for backward compat / MCP) ---
    anthropic_api_key: str = ""
    # Amadeus's free Self-Service sandbox (what these pointed at) was
    # permanently decommissioned on 2026-07-17 — kept here only so an old
    # .env with these set doesn't crash on startup; app/tools/flights.py
    # and hotels.py no longer read them. See duffel_* below.
    amadeus_api_key: str = ""
    amadeus_api_secret: str = ""
    amadeus_base_url: str = "https://test.api.amadeus.com"

    # --- Duffel (flights + hotels search; Amadeus's replacement) ---
    # A free "test mode" key (prefixed duffel_test_) works indefinitely
    # with no time limit and no credit card — sign up at
    # https://app.duffel.com/join. Flights test-mode data is a simulated
    # "Duffel Airways" offer for any real route; hotels test-mode data
    # only exists at one fixed sandbox location (see hotels.py), not
    # wherever the traveler actually asked about — both are clearly
    # labeled as such in the tool's own response, same convention as the
    # old _mock_flights/_mock_hotels fallback notes.
    duffel_api_key: str = ""
    duffel_base_url: str = "https://api.duffel.com"

    # --- LangGraph multi-agent chat planner ---
    # "groq" (free, fast — Llama 3.3 70B) or "openai". Groq is the default
    # because it has a genuinely free tier suitable for a demo/production
    # hobby deployment; swap to openai by setting LLM_PROVIDER=openai.
    llm_provider: str = "groq"
    llm_model: str = ""  # override; defaults per-provider if empty
    llm_temperature: float = 0.2
    # When both GROQ_API_KEY and OPENAI_API_KEY are set, automatically
    # retry on the other provider if the primary one rate-limits mid-call
    # — see app/llm.py's _FallbackChatModel. Set to false to hard-fail on
    # a rate limit instead (e.g. to guarantee zero OpenAI spend even with
    # both keys configured).
    llm_fallback_enabled: bool = True
    # Extra models of the SAME provider to try, in order, when the primary
    # model is rate limited. Providers meter tokens per model, so each one is
    # a separate bucket — this multiplies free-tier capacity without a second
    # provider. Must support JSON-schema structured output (the gpt-oss models
    # do). Blank = none.
    llm_fallback_models: str = "openai/gpt-oss-120b,openai/gpt-oss-20b"
    # When EVERY model is rate limited, wait up to this long for the soonest
    # one to refill and retry once, instead of failing the customer's turn.
    llm_rate_limit_max_wait_seconds: float = 25.0
    # Longest history sent to the extraction model (older turns add tokens but
    # almost never change the extracted trip details).
    llm_history_messages: int = 14

    groq_api_key: str = ""
    openai_api_key: str = ""

    # --- PostgreSQL (chat/session persistence + LangGraph checkpointer) ---
    database_url: str = ""
    postgres_host: str = "127.0.0.1"
    postgres_port: int = 5432
    postgres_db: str = "trip_planner"
    postgres_user: str = "postgres"
    postgres_password: str = ""

    # --- Redis (read-through cache for hot, rarely-changing lookups) ---
    # Blank = disabled, same convention as Stripe/WhatsApp below — every
    # cache.py call degrades to a direct DB read rather than erroring, so
    # this is purely a performance optimization, never a hard dependency.
    redis_url: str = ""
    redis_cache_ttl_seconds: int = 60

    # --- CORS ---
    cors_allow_origins: str = "http://localhost:3000,http://127.0.0.1:3000"

    # --- Graph safety limits ---
    max_supervisor_hops: int = 8
    max_tool_iterations: int = 3
    max_guardrail_retries: int = 2

    # --- B2B platform: auth ---
    # HS256 signing key for dashboard login tokens. Required in production;
    # in development an ephemeral key is generated at startup if unset (so
    # every restart logs everyone out — set it in .env to avoid that).
    jwt_secret: str = ""
    jwt_ttl_hours: int = 12
    # Bootstraps the first super admin on startup if no user with this
    # email exists yet. Leave blank to skip.
    super_admin_email: str = ""
    super_admin_password: str = ""

    # --- B2B platform: credits charged per billable action on an agency's
    # widget. 0 disables charging for that action (it's still tracked).
    credit_cost_trip_search: int = 1
    credit_cost_plan_download: int = 1
    credit_cost_flight_search: int = 0
    credit_cost_hotel_search: int = 0
    # Revenue-bearing actions are metered too (all are non-blocking: they take what the agency has, down to 0,
    # and are recorded either way; the platform's own agency is never charged).
    credit_cost_booking: int = 5            # a booking is confirmed (flight ticketed / hotel paid)
    credit_cost_lead: int = 1               # a NEW lead is captured (enquiry, checkout, plan download, WhatsApp)
    credit_cost_proposal: int = 2           # an AI proposal set is generated for a lead
    credit_cost_agency_plan: int = 1        # an AI trip plan is generated from the agency dashboard (one-shot)
    # When an agency's credits reach 0 its planner stays fully online for this many days (it can still sell),
    # with emails along the way; after that it is unpublished until it tops up.
    zero_credit_grace_days: int = 30
    low_credit_threshold: int = 20          # email the agency once when its balance falls to this or below
    # Granted automatically when a super admin approves a new agency that
    # has no credits yet, so it can try the widget before buying a plan.
    trial_credits: int = 25
    # --- B2B platform: booking commission (legacy — manually-marked-booked leads) ---
    # Charged as a one-off invoice the first time an agency records a
    # booking value against a lead (see repo.update_agency_lead) — this is
    # the platform's cut of the actual sale, on top of search credits.
    # Basis points: 500 = 5%. 0 disables commission invoicing entirely.
    # Unrelated to booking_platform_fee_bps/booking_markup_* below, which
    # govern a REAL flight purchase's own pricing (app/platform/
    # booking_pricing.py) — this one stays scoped to a lead an agency
    # marks "booked" by hand (a sale made entirely outside the platform).
    booking_commission_bps: int = 500

    # --- B2B platform: real-booking pricing (provider price / agency markup / platform fee) ---
    # Three distinct financial concepts, modeled separately per the
    # product's own business rules — never combined into one ambiguous
    # field. See app/platform/booking_pricing.py for the actual
    # calculation and its docstring for why the platform fee's base was
    # chosen explicitly (provider price) rather than assumed.
    #
    # The platform's own cut of a real flight booking, in basis points of
    # the PROVIDER's own price (not the customer-facing total, and not
    # the agency's markup) — charged on every independent agency's
    # bookings today; there's no "main agency" concept yet to exempt (see
    # HISTORY.md), so this applies uniformly until that's built.
    booking_platform_fee_bps: int = 100  # 1%
    # An agency's own customer-facing markup when it hasn't configured one
    # itself (agencies.booking_markup_bps) — the middle of the permitted
    # range below, matching this project's pre-existing flat 5% default
    # so existing pricing behavior doesn't silently jump to the edge of
    # the range the first time this ships.
    booking_markup_default_bps: int = 500  # 5%
    booking_markup_min_bps: int = 300  # 3%
    booking_markup_max_bps: int = 1000  # 10%

    # --- Booking price components (see platform/pricing.py) ---
    # Tax added to the booking subtotal (basis points), "taxes if any": default 0. Paddle, as merchant of record, may also
    # collect tax on its own side; this is only for tax the seller itself must add. Confirm the rule for your jurisdiction.
    booking_tax_bps: int = 0
    # A disclosed payment-processing fee passed to the customer (default off). Whether this is allowed depends on the
    # payment provider's terms and local law; the fee is grossed up so it covers itself. Paddle's own fee is a share
    # of the total plus a fixed amount.
    booking_payment_fee_bps: int = 0
    booking_payment_fee_fixed_minor: int = 0
    # Hours a Super Admin has to review a customer's refund request before it is flagged overdue (shown to customers).
    refund_review_hours: int = 24
    # --- Travel payments (flights, hotels): NEVER Paddle. See docs/TRAVEL_PAYMENT_ARCHITECTURE.md ---
    # Paddle's acceptable-use policy prohibits travel reservation services, so Paddle is used for the platform's own software
    # subscriptions and credit packs only. Traveller payments go through a provider adapter (platform/travel_payments):
    #   none     no online travel checkout (the default: the live arrangement is not decided, see the document above)
    #   sandbox  an in-database test provider for development and automated tests; refused when ENVIRONMENT=production
    #   stripe   a candidate real provider (implemented against Stripe's documented API, not verified with live keys)
    travel_payment_provider: Literal["none", "sandbox", "stripe"] = "none"
    # A real provider is refused in production until someone confirms the complete money flow works for the chosen Duffel
    # arrangement: the customer pays, the supplier is paid without a prefunded balance, and the agency and platform
    # commissions are attributable and settleable. Set only after that has been verified with the providers.
    travel_payments_settlement_verified: bool = False
    # Policy defaults for the Super Admin's commission policy (basis points): agency 1.8 %, platform 1.2 %, combined 3 %.
    # Used only to seed the first policy row; after that the policy table is the single source of truth.
    platform_fee_default_bps: int = 300           # the platform fee / direct markup if the policy table were ever empty
    commission_default_agency_bps: int = 180
    commission_default_platform_bps: int = 120
    # The highest single rate (agency or platform, basis points) the pricing engine accepts: a guard against a mistyped policy.
    commission_max_bps: int = 1000
    # How long a quote stays valid before the supplier price must be re-checked (minutes); a Duffel offer lasts about 30.
    quote_ttl_minutes: int = 30
    # When an agency's commission becomes payable. Flights: once the ticket is issued. Hotels: once the stay is over.
    earnings_hotel_after_checkout: bool = True

    # Stripe code stays in the project but is dormant unless this is on: it is a candidate travel payment provider
    # (TRAVEL_PAYMENT_PROVIDER=stripe) and the alternative for agency SaaS billing.
    allow_stripe: bool = False

    # Preferred slug for Plan To Travel's own (platform-owned) agency. Only a starting value: the agency is
    # identified by its is_platform_owned flag, never by this slug.
    main_agency_slug: str = "plan-to-travel"

    # How far a freshly-revalidated Duffel offer price may drift from what
    # the traveler saw on the fare-options page before checkout refuses to
    # proceed and asks them to confirm the new price instead (see
    # public.py's book_flight) — covers ordinary quote-to-quote cent
    # rounding noise, not a real fare change. 100 = 1%.
    booking_price_tolerance_bps: int = 100

    # --- B2B platform: Stripe (plan/credit-pack checkout) ---
    # Get a free TEST secret key at https://dashboard.stripe.com/test/apikeys
    # — no real payment gateway is required to run the rest of the app;
    # leaving it blank keeps the pre-Stripe "checkout creates a pending
    # invoice, the platform team marks it paid" flow working exactly as
    # before. Setting just this key is enough to turn on real Checkout: the
    # billing page confirms payment itself the moment the buyer is
    # redirected back (see stripe_gateway.sync_invoice_status), by asking
    # Stripe directly with this key — no webhook required for that path.
    stripe_secret_key: str = ""
    stripe_publishable_key: str = ""
    # Optional, and only needed for the belt-and-suspenders case: a buyer
    # who pays but never returns to the success page (closes the tab, the
    # browser crashes) — the webhook is what still confirms that payment
    # without them ever coming back. From the Stripe CLI
    # (`stripe listen --forward-to ...`) in dev, or the dashboard's webhook
    # endpoint settings in production. An unverified webhook body is never
    # trusted, so /api/stripe/webhook simply stays off until this is set —
    # nothing else about the payment flow depends on it.
    stripe_webhook_secret: str = ""
    # Used to build the Checkout Session's success/cancel redirect URLs.
    frontend_base_url: str = "http://localhost:3000"

    # --- B2B platform: Paddle (merchant-of-record alternative to Stripe) ---
    # Paddle is a "merchant of record" — it sells on your behalf and
    # absorbs the business-registration/global-tax-compliance burden that
    # Stripe requires you to handle yourself, at the cost of a higher
    # per-transaction fee. Free sandbox account: https://sandbox-login.paddle.com/signup
    # Which of Stripe/Paddle is actually used for new checkouts is a live,
    # admin-togglable setting (repo.get_primary_payment_gateway /
    # /admin/payment-gateway), not a .env flag — both can be configured at
    # once, with the unused one just sitting dormant until switched to.
    #
    # 1. Paddle dashboard > Developer tools > Authentication > API keys >
    #    create one with "Full access" — that's paddle_api_key.
    # 2. Developer tools > Authentication > Client-side tokens > create one
    #    — that's paddle_client_side_token (safe to expose to the browser;
    #    it's what Paddle.js uses to open the checkout overlay, analogous
    #    to Stripe's publishable key above).
    # 3. Notifications > create a notification destination (webhook),
    #    pointed at https://<your-api-domain>/api/paddle/webhook, subscribed
    #    to at least "transaction.completed" — copy its signing secret as
    #    paddle_webhook_secret. Same belt-and-suspenders role as Stripe's
    #    webhook: the billing page confirms payment itself on return from
    #    the checkout overlay (see paddle_gateway), this just catches the
    #    "closed the tab before returning" case.
    # Start with paddle_environment=sandbox (a completely separate Paddle
    # account/dashboard from production, not just a different key prefix
    # like Stripe's sk_test_/sk_live_) and flip to "production" once you've
    # registered as a Paddle seller for real.
    paddle_api_key: str = ""
    paddle_client_side_token: str = ""
    paddle_webhook_secret: str = ""
    paddle_environment: str = "sandbox"

    # --- B2B platform: cloud file storage (package photos, itinerary PDFs) ---
    # "s3" targets any S3-compatible bucket — Cloudflare R2, Backblaze B2,
    # AWS S3, DigitalOcean Spaces, MinIO all work via the same boto3 client.
    # Leave as "local" (the default) to store uploads on this server's own
    # disk instead — fine for development, not for a multi-instance or
    # ephemeral-filesystem deployment. See README.md's "File storage"
    # section for how to get a free bucket.
    storage_provider: str = "local"
    storage_local_dir: str = "uploads"
    # Base URL this server's own /uploads static mount is reachable at,
    # used only when storage_provider="local".
    storage_local_base_url: str = "http://127.0.0.1:8000/uploads"
    # The API's PUBLIC https origin (your domain, or the tunnel URL in
    # development) — what a link sent to a customer must be built from. A
    # loopback address like 127.0.0.1 points at the customer's own phone, so
    # it is never valid in anything sent to them. When set, local uploads are
    # served from here; when blank, WhatsApp sends the PDF as a document
    # attachment instead of a link.
    public_api_base_url: str = ""
    s3_endpoint_url: str = ""
    s3_region: str = "auto"
    s3_access_key_id: str = ""
    s3_secret_access_key: str = ""
    s3_bucket: str = ""
    # Public base URL files are reachable at once uploaded — a bucket's own
    # public dev URL (R2), a custom domain mapped to the bucket, or a CDN in
    # front of it. Required for storage_provider="s3".
    s3_public_base_url: str = ""
    max_upload_mb: int = 15

    # --- B2B platform: WhatsApp (Cloud API) lead channel ---
    # Each agency connects its own WhatsApp Business phone number (see
    # agency_whatsapp_channels) — these settings are platform-level, not
    # per-agency: the shared webhook endpoint every agency's Meta App
    # points its callback at, and the key that encrypts each agency's own
    # access token at rest (a real bearer credential, unlike the other
    # per-tenant fields already in Postgres). Generate one with
    # `python -c "from cryptography.fernet import Fernet; print(Fernet.generate_key().decode())"`.
    whatsapp_webhook_verify_token: str = ""
    whatsapp_token_encryption_key: str = ""
    whatsapp_api_version: str = "v21.0"
    # A staff member handing a WhatsApp conversation to themselves (tapping
    # "Talk to an agent", or taking over from the dashboard) is meant to be
    # temporary — but if nobody actually follows up, the traveler is left
    # talking to permanent silence with no way back to the AI. After this
    # many minutes with the traveler's latest message still unanswered by a
    # human, the conversation is automatically handed back to the AI — both
    # reactively (their next message triggers it) and proactively (a
    # background sweep checks every minute, so even a traveler who never
    # follows up still eventually gets a reply). Set to 0 to disable and
    # require a human to always hand it back manually. This does not affect
    # a human's own ability to reply — they can always respond manually at
    # any time regardless of this setting.
    whatsapp_takeover_auto_release_minutes: int = 5

    # A traveler who just stops replying mid-conversation (no pending
    # gate, no human takeover — just went quiet after a normal AI turn)
    # gets one gentle "still there?" nudge once the AI's last message has
    # gone unanswered this long — real drop-off recovery, not just the
    # takeover-release sweep above (which only covers conversations
    # already stuck waiting on a human). Set to 0 to disable. Never
    # re-nudges for the same idle period, and never fires for a
    # conversation quieter than whatsapp_abandonment_nudge_max_age_days
    # (so turning this on doesn't suddenly message months-old abandoned
    # threads in one go) — see repo.list_abandoned_whatsapp_conversations.
    whatsapp_abandonment_nudge_minutes: int = 180
    # Customer payment links (/pay?t=...) stop working after this long, and sooner once paid or replaced.
    payment_link_ttl_minutes: int = 1440
    # How often the reconciler asks Paddle about payments it has not seen settle, and re-checks refunds in progress.
    payment_reconcile_interval_seconds: int = 120
    # How long after the trip-planning flow ends (itinerary delivered, customer declined or said goodbye) the
    # customer is asked for feedback, if they haven't written again in the meantime. 0 turns the request off.
    whatsapp_feedback_delay_minutes: int = 5
    whatsapp_abandonment_nudge_max_age_days: int = 14

    # --- B2B platform: demo-request notifications ---
    # Fires when an agency submits "Request a demo" on the landing page.
    # Email is plain SMTP (no third-party API account needed — any real
    # mailbox works, e.g. Gmail with an app password). WhatsApp reuses the
    # same Cloud API as agency channels (whatsapp_gateway.send_text_message)
    # but needs its own phone_number_id + access_token: there's no agency to
    # look one up from for a platform-level notification. Both independently
    # optional — blank disables just that channel, same "blank = disabled"
    # convention as Stripe/WhatsApp above; a demo request is still saved and
    # visible in /admin either way.
    smtp_host: str = ""
    smtp_port: int = 587
    smtp_username: str = ""
    smtp_password: str = ""
    smtp_from_email: str = ""
    # Email branding. EMAIL_LOGO_URL: a hosted PNG/JPG (email clients block
    # SVG) shown in every email header instead of the built-in badge — set it
    # once the production domain serves the logo. EMAIL_SUPPORT_EMAIL is the
    # "need help?" address in platform emails (falls back to smtp_from_email).
    email_logo_url: str = ""
    email_support_email: str = ""
    email_company_address: str = "Plan To Travel · Dubai, United Arab Emirates"
    # Defaults to super_admin_email if left blank (see resolved_demo_notify_email).
    demo_request_notify_email: str = ""
    # E.164, e.g. +971501234567 — the admin's own WhatsApp number to notify.
    demo_request_notify_whatsapp: str = ""
    platform_whatsapp_phone_number_id: str = ""
    platform_whatsapp_access_token: str = ""

    # --- Google Calendar (automatic Google Meet links for demo calls) ---
    # Fully automates what used to be a manual "click to add to Google
    # Calendar" link: with these three set, a real Calendar event (with a
    # real meet.google.com link) is created server-side the instant a demo
    # is requested, and that link goes straight into both notification
    # emails — no one has to click anything. Blank = falls back to the old
    # manual quick-add link in the admin email. One-time setup (free, no
    # credit card):
    #   1. https://console.cloud.google.com/projectcreate — create a project.
    #   2. APIs & Services > Enabled APIs > search "Google Calendar API" > Enable.
    #   3. APIs & Services > OAuth consent screen > User Type "External" >
    #      fill app name/support email > Save. Add your own Google account
    #      under "Test users" (consent screen stays in "Testing" — fine for
    #      this, no Google review needed since only you ever authorize it).
    #   4. APIs & Services > Credentials > Create Credentials > OAuth client
    #      ID > Application type "Desktop app" > Create. Copy the Client ID
    #      and Client Secret into GOOGLE_CALENDAR_CLIENT_ID/_SECRET below.
    #   5. One-time consent to get a refresh token — run this (fills in your
    #      own client id/secret first), open the printed URL, approve, then
    #      paste the "code" query param it redirects you to back into the
    #      terminal:
    #        python -c "
    #        import httpx, urllib.parse
    #        cid = 'YOUR_CLIENT_ID'
    #        print('Open:', 'https://accounts.google.com/o/oauth2/v2/auth?' + urllib.parse.urlencode({
    #            'client_id': cid, 'redirect_uri': 'urn:ietf:wg:oauth:2.0:oob',
    #            'response_type': 'code', 'access_type': 'offline', 'prompt': 'consent',
    #            'scope': 'https://www.googleapis.com/auth/calendar.events'}))
    #        code = input('Paste the code: ')
    #        r = httpx.post('https://oauth2.googleapis.com/token', data={
    #            'client_id': cid, 'client_secret': 'YOUR_CLIENT_SECRET', 'code': code,
    #            'grant_type': 'authorization_code', 'redirect_uri': 'urn:ietf:wg:oauth:2.0:oob'})
    #        print(r.json())
    #        "
    #      Copy the "refresh_token" from the printed JSON into
    #      GOOGLE_CALENDAR_REFRESH_TOKEN below — it doesn't expire until you
    #      revoke it (myaccount.google.com/permissions), so this is one-time.
    # The event is created on whichever Google account did that consent
    # (dev.rubeel@gmail.com for now) — swap accounts later by repeating step
    # 5 with the new account.
    google_calendar_client_id: str = ""
    google_calendar_client_secret: str = ""
    google_calendar_refresh_token: str = ""

    @property
    def smtp_enabled(self) -> bool:
        return bool(self.smtp_host and self.smtp_from_email)

    @property
    def google_calendar_enabled(self) -> bool:
        return bool(
            self.google_calendar_client_id
            and self.google_calendar_client_secret
            and self.google_calendar_refresh_token
        )

    @property
    def resolved_demo_notify_email(self) -> str:
        return self.demo_request_notify_email or self.super_admin_email

    @property
    def platform_whatsapp_enabled(self) -> bool:
        return bool(
            self.platform_whatsapp_phone_number_id
            and self.platform_whatsapp_access_token
            and self.demo_request_notify_whatsapp
        )

    @property
    def whatsapp_webhook_enabled(self) -> bool:
        """False leaves the webhook returning 404 to Meta's verification
        challenge — the endpoint stays inert until the platform team sets
        this up, same "blank = disabled" convention as Stripe."""
        return bool(self.whatsapp_webhook_verify_token)

    @property
    def whatsapp_encryption_configured(self) -> bool:
        return bool(self.whatsapp_token_encryption_key)

    @property
    def resolved_database_url(self) -> str:
        if self.database_url:
            return self.database_url
        auth = self.postgres_user
        if self.postgres_password:
            auth = f"{self.postgres_user}:{self.postgres_password}"
        return (
            f"postgresql://{auth}@{self.postgres_host}:{self.postgres_port}"
            f"/{self.postgres_db}"
        )

    @property
    def legacy_tools_active(self) -> bool:
        if self.legacy_tools_enabled is not None:
            return self.legacy_tools_enabled
        return self.environment == "development"

    @property
    def api_docs_active(self) -> bool:
        if self.api_docs_enabled is not None:
            return self.api_docs_enabled
        return self.environment == "development"

    @property
    def trusted_hosts_list(self) -> list[str]:
        return [h.strip() for h in self.trusted_hosts.split(",") if h.strip()]

    @property
    def cors_origins_list(self) -> list[str]:
        return [o.strip() for o in self.cors_allow_origins.split(",") if o.strip()]

    @model_validator(mode="after")
    def _api_docs_stay_private(self):
        if self.environment == "production" and self.api_docs_enabled:
            raise ValueError("API_DOCS_ENABLED cannot be true in production: /docs and /openapi.json would be public. "
                             "Use GET /api/admin/openapi.json (Super Admin sign-in) instead.")
        return self

    @model_validator(mode="after")
    def _travel_provider_is_safe(self):
        if self.environment == "production":
            if self.travel_payment_provider == "sandbox":
                raise ValueError("TRAVEL_PAYMENT_PROVIDER=sandbox is a test provider and cannot be used in production.")
            if self.travel_payment_provider != "none" and not self.travel_payments_settlement_verified:
                raise ValueError("A real travel payment provider needs TRAVEL_PAYMENTS_SETTLEMENT_VERIFIED=true in production "
                                 "(see docs/TRAVEL_PAYMENT_ARCHITECTURE.md).")
        return self

    @property
    def stripe_enabled(self) -> bool:
        """The secret key alone is enough for real Checkout + the
        sync-on-return confirmation path — see the comment on
        stripe_webhook_secret above for why the webhook is a separate,
        optional concern."""
        return bool(self.allow_stripe and self.stripe_secret_key)

    @property
    def stripe_webhooks_enabled(self) -> bool:
        return bool(self.allow_stripe and self.stripe_secret_key and self.stripe_webhook_secret)

    @property
    def paddle_enabled(self) -> bool:
        """Both the API key (server-side transaction creation) and the
        client-side token (Paddle.js checkout overlay) are needed for a
        working checkout, unlike Stripe where the one secret key covers
        both the server call and the redirect-based checkout."""
        return bool(self.paddle_api_key and self.paddle_client_side_token)

    @property
    def paddle_webhooks_enabled(self) -> bool:
        return bool(self.paddle_api_key and self.paddle_webhook_secret)

    @property
    def paddle_api_base(self) -> str:
        return "https://api.paddle.com" if self.paddle_environment == "production" else "https://sandbox-api.paddle.com"

    @property
    def redis_enabled(self) -> bool:
        return bool(self.redis_url)

    @property
    def duffel_enabled(self) -> bool:
        return bool(self.duffel_api_key)

    @property
    def duffel_test_mode(self) -> bool:
        return self.duffel_api_key.startswith("duffel_test_")

    @property
    def storage_enabled(self) -> bool:
        """True once cloud storage is actually configured; storage.py falls
        back to local disk otherwise so upload endpoints always work."""
        return self.storage_provider == "s3" and bool(
            self.s3_endpoint_url and self.s3_access_key_id and self.s3_secret_access_key
            and self.s3_bucket and self.s3_public_base_url
        )

    @property
    def resolved_llm_model(self) -> str:
        if self.llm_model:
            return self.llm_model
        # Groq's free-tier model lineup changes over time — this is
        # whatever's currently the strongest free general-purpose model
        # with real structured-output support (verified against the live
        # API; see HISTORY.md). Override via LLM_MODEL if Groq's catalog
        # has moved on again.
        return "openai/gpt-oss-120b" if self.llm_provider == "groq" else "gpt-4o-mini"


@lru_cache
def get_settings() -> Settings:
    return Settings()


settings = get_settings()
