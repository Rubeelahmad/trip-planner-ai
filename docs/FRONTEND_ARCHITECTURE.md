# Frontend Architecture

The frontend lives in `frontend/` and is a Next.js App Router application (TypeScript, Tailwind CSS 4). It serves three audiences from one codebase: travelers (the planner portal and embeddable widget), agency staff (`/agency/*`) and the platform super admin (`/admin/*`).

Related docs: [ARCHITECTURE_OVERVIEW.md](ARCHITECTURE_OVERVIEW.md), [BACKEND_ARCHITECTURE.md](BACKEND_ARCHITECTURE.md), [API_REFERENCE.md](API_REFERENCE.md), [POPULAR_SEARCHES.md](POPULAR_SEARCHES.md), [FLIGHT_BOOKING.md](FLIGHT_BOOKING.md), [DEVELOPMENT_WORKFLOW.md](DEVELOPMENT_WORKFLOW.md).

> `frontend/AGENTS.md` warns that this Next.js version (16.3.6) has breaking changes from older releases and points at the docs shipped in `node_modules/next/dist/docs/`. Check those before relying on older App Router knowledge.

## Stack

From `frontend/package.json`: Next.js 16.3.6, React 19.2.8, TypeScript 5, Tailwind CSS 4 (`@tailwindcss/postcss`), `lucide-react` icons, `clsx`, `react-markdown` with `remark-gfm`, `leaflet` with `react-leaflet`, `react-phone-number-input`, and `jspdf` (client-side itinerary PDF in `lib/pdf.ts`). Scripts: `dev`, `build`, `start`, `lint` (ESLint 9 with `eslint-config-next`). `next.config.ts` sets `output: "standalone"` and a permanent redirect from `/quick` to `/popular-searches`. The Docker image builds with Node 22.

**There are no frontend tests.** `package.json` has no test script or test dependency and there are no `*.test.*` files under `frontend/src`. The backend test suite is described in [TESTING.md](TESTING.md).

## Routes

Every `page.tsx` under `frontend/src/app` (verified by listing):

| Area | Routes |
|---|---|
| Traveler portal, route group `(planner)` | `/` (AI chat planner), `/flights`, `/flights/fare-options`, `/flights/checkout`, `/flights/booking-confirmation`, `/hotels`, `/hotels/details`, `/hotels/booking-confirmation`, `/packages`, `/popular-searches` |
| Public shared documents | `/p/[token]` (custom proposal), `/tp/[token]` (trip plan) |
| Marketing and auth | `/for-agencies`, `/signup`, `/login`, `/privacy`, `/refund-policy` |
| Agency dashboard | `/agency` (overview), `/agency/visitors`, `/agency/leads`, `/agency/bookings`, `/agency/packages`, `/agency/proposals`, `/agency/proposals/planner`, `/agency/proposals/custom/new`, `/agency/proposals/custom/[id]`, `/agency/trip-plans`, `/agency/trip-plans/planner`, `/agency/trip-plans/new`, `/agency/trip-plans/[id]`, `/agency/feedback`, `/agency/billing`, `/agency/settings`, `/agency/team`, `/agency/account` |
| Super-admin dashboard | `/admin` (overview), `/admin/agencies`, `/admin/agencies/[id]`, `/admin/leads`, `/admin/bookings`, `/admin/packages`, `/admin/plans`, `/admin/invoices`, `/admin/refunds`, `/admin/demo-requests`, `/admin/providers`, `/admin/audit-log`, `/admin/account` |

There is no `/quick` page any more (redirect only), and no `/flights/details` page: `(planner)/flights/details/page.tsx` shows as deleted in the working tree.

Layouts:

- `app/layout.tsx`: root layout. Loads Inter, Cairo and Fraunces through `next/font/google` (CSS variables `--font-inter`, `--font-cairo`, `--font-fraunces`), injects `THEME_INIT_SCRIPT` and `LANG_INIT_SCRIPT` in `<head>` so theme and language/direction apply before paint, and wraps everything in `LanguageProvider`.
- `app/(planner)/layout.tsx`: wraps the portal in `TenantProvider` (mounted once so agency branding is not refetched on every tab switch) and renders `WhatsAppFloatingButton`.
- `app/(planner)/packages/layout.tsx`, `app/for-agencies/layout.tsx`, `app/privacy/layout.tsx`, `app/refund-policy/layout.tsx`, `app/p/[token]/layout.tsx`, `app/tp/[token]/layout.tsx`: per-route metadata and wrappers.
- `app/agency/layout.tsx` and `app/admin/layout.tsx`: render `DashboardShell` with `area="agency"` or `area="admin"`.

Other files in `public/`: `embed.js`, the script agencies paste on their site to get a floating launcher that opens the planner in a panel. It reads `data-agency` (slug, or an older `pk_...` key) plus `data-color`, `data-label`, `data-position`.

## Source layout

```
frontend/src/
  app/                    routes (above), globals.css, icon.svg
  components/
    Header.tsx, Logo.tsx, ThemeToggle.tsx, LanguageToggle.tsx,
    TripForm.tsx, ResultCards.tsx, ResultsSkeleton.tsx, ItineraryPanel.tsx
    chat/                 chat planner: ChatWindow, MessageBubble, ChatInput, ThreadSidebar,
                          ApprovalCard, ClarifyPrompt, FlightSelectionCard, HotelSelectionCard,
                          ItineraryView, AgentTraceStrip, LeadCaptureModal,
                          RecommendationsPanel, PlannerMark
    portal/               HeroScene, LazyMount, PortalShell, TenantProvider, RequireFeature,
                          RequireLeadInfo, WhatsAppFloatingButton, PopularSearchCarousels,
                          PopularDestinationsMap(+Lazy)
      search/             flights/hotels/packages UI: FlightsView, FlightCard, FareOptionsView,
                          FlightCheckoutView, BookingConfirmationView, HotelsView, HotelCard,
                          HotelDetailsView, HotelMap(+Lazy), PackagesView, PackageCard, shared.tsx,
                          utils.ts, detailStorage.ts, passengerForm.ts, ...
      marketing/          landing page sections, pricing, FAQ, demo request modal, auth layout, ...
    dashboard/            DashboardShell, AccountSettingsView, status
    agency/               insights, manage, planner, proposals sub-folders
    admin/                core, ops sub-folders
    ui/                   index.tsx (component kit), toast.tsx, charts.tsx, PhoneInput.tsx
  lib/
    api.ts, b2bApi.ts, chatApi.ts, useApi.ts, tenant.ts, currency.ts, useFormatPrice.ts,
    format.ts, itinerary.ts, pdf.ts, leadInfo.ts, recentPlaces.ts, flightSearchHistory.ts,
    paddle.ts, siteUrl.ts, whatsappRealtime.ts
    i18n/                 LanguageProvider.tsx, translations.ts
```

## API clients (`src/lib`)

All requests go straight from the browser to the FastAPI backend at `API_BASE_URL`, which is `NEXT_PUBLIC_API_URL` (trailing slash removed) or `http://127.0.0.1:8000` when unset (`lib/api.ts`). `NEXT_PUBLIC_API_URL` is baked in at build time (a Docker build arg in `frontend/Dockerfile`). `NEXT_PUBLIC_SITE_URL` is used for `metadataBase`.

| File | Role |
|---|---|
| `lib/api.ts` | `API_BASE_URL`, shared `ApiError`, flight/hotel/weather offer types, legacy `planTrip()` and `checkHealth()` |
| `lib/chatApi.ts` | Chat planner client: `createThread`, `listThreads`, `deleteThread`, `getMessages`, `getSearches`, `sendTurn`, async-generator `streamTurn` (newline-delimited JSON from `/turn/stream`), `submitLead`, `getRecommendations`, plus the interrupt/stream event types and `AGENT_LABELS` |
| `lib/b2bApi.ts` (about 1,950 lines) | Everything for the B2B surface, exposed as four objects: `accountApi` (own profile), `agencyApi` (`/api/agency/*`), `adminApi` (`/api/admin/*`) and `publicApi` (`/api/public/*`, widget searches, packages, bookings, popular searches, proposals), plus session helpers (`getToken`, `clearSession`, `homeForRole`, `getMe`, `agencyWebSocketUrl`) |
| `lib/useApi.ts` | `useApi(fetcher, deps)` hook returning `{data, error, errorStatus, loading, reload, setData}` and `useMutation(fn)` |
| `lib/tenant.ts` | Visitor id, agency key/slug resolution, `tenantHeaders()`, brand colour helpers |
| `lib/whatsappRealtime.ts` | One shared WebSocket to the agency realtime channel |
| `lib/currency.ts`, `lib/useFormatPrice.ts` | Display-time currency conversion using the agency's `display_currency` (never changes the currency a booking is paid in) |

Headers: widget requests send `X-Visitor-Id` and, when an agency is in play, `X-Agency-Key` (`tenantHeaders()`). Dashboard requests send `Authorization: Bearer <token>` (`authRequest` in `b2bApi.ts`); a 401 clears the session and does a hard redirect to `/login?next=...`.

## State and browser storage

There is no global store library. State is React component state plus context providers (`LanguageProvider`, `TenantProvider`, the dashboard context in `DashboardShell`) and the browser storage described below. Every storage access is wrapped in try/catch so private mode or blocked storage degrades to in-memory behaviour.

| Key | Storage | Purpose | Defined in |
|---|---|---|---|
| `ptt_token`, `ptt_user` | localStorage | dashboard JWT and cached user | `lib/b2bApi.ts` |
| `ptt_visitor_id` | localStorage | anonymous per-browser id sent as `X-Visitor-Id` | `lib/tenant.ts` |
| `ptt_agency_key`, `ptt_agency_slug` | sessionStorage | agency resolved for this tab (from `?agency=pk_...` or `?agy=<slug>`) | `lib/tenant.ts` |
| `tripPlannerActiveThreadId:<agencyKey or direct>` | localStorage | last open chat thread | `app/(planner)/page.tsx` |
| `planToTravelLeadInfo` | localStorage | traveler name/email/phone captured at download | `lib/leadInfo.ts` |
| `ptt_lead_info_declined` | localStorage | traveler declined to share details | `components/portal/RequireLeadInfo.tsx` |
| `ptt_recent_places` | localStorage | recent airport/city choices | `lib/recentPlaces.ts` |
| `theme` | localStorage | `light` or `dark` | `components/ThemeToggle.tsx` |
| `lang` and `lang:dashboard` | localStorage | language choice on the public site and in dashboards, stored separately | `lib/i18n/LanguageProvider.tsx` |
| `ptt_flight_selected:<agency>`, `ptt_hotel_selected:<agency>` | sessionStorage | clicked offer plus the rest of the results, handed to the detail page | `components/portal/search/detailStorage.ts` |
| `ptt_flight_fare_selected:<agency>`, `ptt_flight_travelers_draft:<agency>` | sessionStorage | chosen fare and passenger form draft for checkout | `detailStorage.ts` |
| search-form state under `STORAGE_PREFIX:<agency>` | sessionStorage | remembered flight / hotel search | `FlightsView.tsx`, `HotelsView.tsx` |

Notes:

- `detailStorage.ts` exists because flight and hotel results have no stable server id (they are re-fetched on each search), so the selected offer is passed between pages through `sessionStorage`, scoped per agency so switching agencies in one browser session never shows another agency's selection. Helpers `readSession` / `writeSession` are in `components/portal/search/utils.ts`.
- Language: `LANG_INIT_SCRIPT` applies the stored `lang` before paint; a first-time visitor always starts in English. An agency's `default_language` is applied by `TenantProvider` only when the visitor has no stored preference. Dashboard pages (`/admin`, `/agency`) use `lang:dashboard`, so a dashboard choice no longer overrides the agency default on the traveler widget.
- Dashboard JWTs live in `localStorage`, which is a known pre-production limitation (see [SECURITY.md](SECURITY.md)).

## Internationalisation

`lib/i18n/translations.ts` (about 3,400 lines) defines `Locale = "en" | "ar"` and the `LOCALES` list, with Arabic marked `rtl`. `LanguageProvider` sets `lang` and `dir` on `<html>` and exposes `useLanguage()` returning `t(key)` and `setLocale`. In `[dir="rtl"]` the body font switches to Cairo, and `.font-display` (Fraunces, Latin only) also falls back to Cairo (`globals.css`). New user-facing copy needs both English and Arabic entries.

## Multi-tenancy in the UI

- `TenantProvider` (`components/portal/TenantProvider.tsx`) resolves the agency (from `?agency=pk_...`, the readable `?agy=<slug>` form, or a remembered value), fetches `/api/public/context` and exposes `{agency, agencyKey, available, reason, loading, href(path)}`. `href()` keeps links on the same tenant.
- `PortalShell` renders `Header`, the page, a "powered by" footer, or an "unavailable" card with the agency's contact details when the agency is inactive or the link is invalid.
- `RequireFeature` hides a page when the super admin turned that entitlement off in `agency.enabled_features` (`plan_with_ai`, `flights`, `hotels`, `packages`, `popular_searches`). The backend rejects the underlying API calls too (`require_feature`).
- `applyBrandColor` applies the agency colour to CSS variables.

## Design system

Tokens and theme live in `app/globals.css`:

- Light and dark colour tokens on `:root` and `:root[data-theme="dark"]`, with a `prefers-color-scheme: dark` fallback when no explicit theme is set: `--background`, `--surface`, `--foreground`, `--muted`, `--border`, `--brand` (`#d6136c` light, `#ff2e88` dark), `--brand-hover`, `--brand-foreground`, `--accent`, `--success`, `--danger`, `--warning`. They are mapped to Tailwind colours in an `@theme inline` block (`--color-brand`, etc.).
- A `dark:` variant tied to `data-theme="dark"`.
- Fonts: `--font-sans` is Inter, `--font-display` is Fraunces (use the `font-display` class for headlines), and Cairo for Arabic.

Components:

- `components/ui/index.tsx` is the shared kit: `Button`, `Field`, `Input`, `Textarea`, `Select`, `Toggle`, `Card`, `CardHeader`, `PageHeader`, `Badge`, `Tabs`, `Spinner`, `LoadingBlock`, `Skeleton`, `ErrorNotice`, `Notice`, `EmptyState`, `StatCard`, `Table`/`THead`/`TH`/`TR`/`TD`, `Modal`, `Drawer`, `Tooltip`, `Avatar`, `CopyField`, `CopyButton`, `KeyValue`. `ui/toast.tsx` provides `toast()` and `<Toaster />`; `ui/charts.tsx` has dependency-free SVG charts for dashboards.
- `components/portal/HeroScene.tsx`: decorative layered-SVG scenery (no image files) for hero sections. `HeroSceneName` is `"sunset" | "night" | "city" | "dawn" | "ocean" | "flight"`, with a `shade` prop (`"left"` default, `"bottom"` or `"none"`).
- `SearchHero` in `components/portal/search/shared.tsx`: the scenic hero band used by the search tabs. Props include `icon`, `eyebrow`, `title`, `subtitle`, `scene` (default `night`), `compact` (slimmer variant while results are showing) and `highlights`. Current scenes in code: Flights `flight`, Hotels `city`, Packages `ocean`, Popular Searches `sunset`. The AI planner (`ChatWindow`) draws `dawn` directly. Other helpers in `shared.tsx`: `SearchCard`, `SearchField`, `SearchSubmit`, `FilterBar`, `ResultsHeader`, `PlanWithAiCard`.
- `PageHeader` in `ui/index.tsx` also renders a `HeroScene`, so dashboard page headers share the visual language.
- `components/portal/LazyMount.tsx`: renders children only while near the viewport (`rootMargin` default `500px 0px`), with a skeleton holding the height. `once` (default) keeps it mounted after first reveal; `once={false}` unmounts again when far away. Used by the Popular Searches page for heavy sections (carousels, Leaflet map).
- `components/chat/PlannerMark.tsx`: the gradient planner mark used for "Plan with AI" in `Header`, `ChatWindow` and `MessageBubble`.
- `components/Logo.tsx`: `Logo` and `LogoIcon`.

## Key flows

- **Chat planner** (`/`): the approval card shows `TripCostSummary`, a per-item cost of only what the traveler picked (a skipped flight or hotel is listed as "Skipped, not included" and adds nothing), and the PDF lists only the picked flight and hotel;  the trip-style tiles send a style-only request and the example chips only fill the message box, so the planner always asks for the destination and dates (the backend also refuses to guess them, see [AI_AGENTS.md](AI_AGENTS.md)).  `ChatWindow` creates or resumes a thread, calls `streamTurn`, shows `AgentTraceStrip` progress, and renders interrupt payloads with `ClarifyPrompt`, `FlightSelectionCard`, `HotelSelectionCard` and `ApprovalCard`. `LeadCaptureModal` (opened from `ApprovalCard` and `MessageBubble`, also used by `RequireLeadInfo`) collects contact details before a PDF download.
- **Flights**: `FlightsView` (search) to `FareOptionsView` to `FlightCheckoutView` (passenger form, optional extras, optional hold) to `BookingConfirmationView`. Pages exchange data through `detailStorage.ts`. The checkout redirects to the payment provider's page or our `/pay` page; `lib/paddle.ts` is for the agency Billing page only.
- **Hotels**: `HotelsView` (cards with photo, review score, address, amenities and cancellation chips; the photo and title open the hotel) to `HotelDetailsView` to booking confirmation, with `HotelMap` loaded lazily. Each hotel has its own address, `/hotels/details?hotel=<id>&city=&check_in=&check_out=&adults=`: the page uses the session hand-off from the results when it matches, and otherwise re-runs that search and picks the hotel by id, so a reload or a shared link works. The page is built from `hotel.detail` (banner gallery via `HotelMedia.tsx`, key facts, description, your room and rate, amenities, location, policies) and keeps a sticky price and "Book now" bar on phones. The booking and price-change logic is unchanged. Hotels without photos get an illustrated banner and a note, never an invented picture. The data contract is in [INTEGRATIONS.md](INTEGRATIONS.md#duffel-flights-places-stays).
- **Phone layout rules** (checked at 390 px): results grids use `grid-cols-1` plus `min-w-0` so wide content can never push the page sideways; filters sit behind a "Sort & filter" bar on phones; hero highlight chips and past-search chips scroll in one row instead of wrapping into a tall block; the search hero keeps the same banner before and after a search; list cards show the customer-facing price (`customer_price`), the same number the next step charges.
- **For agencies page** (`/for-agencies`): the order is hero, stats, About (what we do, how we do it), how it works, features, WhatsApp, product tour, pricing, FAQ, then an "Explore more" group (`ExploreMore.tsx`: audiences, use cases, problems, reliability, installation as closed rows that open to the full section, and `#use-cases`-style links open their row), a Contact section and the final call to action. On phones the pricing plans and the WhatsApp highlights are swipeable rows, and section spacing is tighter. **Contact (`ContactSection`) is the platform's own and shows on the main website only**: it renders nothing when an agency tenant is resolved or when the page is served from a host other than `NEXT_PUBLIC_SITE_URL`'s (an agency custom domain), using `isMainSiteHost` in `lib/siteUrl.ts`. The platform's email and phone come from `lib/platformContact.ts` (`NEXT_PUBLIC_CONTACT_EMAIL` and `NEXT_PUBLIC_CONTACT_PHONE`), shared with the footer.
- **Popular Searches** (`/popular-searches`): consumes the bundle from `/api/public/popular-searches`. When the response is flagged `pending`, it re-checks every 3 seconds up to 8 times; a `stale` flag means the last good bundle is being refreshed. See [POPULAR_SEARCHES.md](POPULAR_SEARCHES.md).
- **Dashboards**: `DashboardShell` loads the session (`getMe`), redirects by role (`homeForRole`), holds sidebar navigation, and opens the WhatsApp realtime socket for live lead updates.
