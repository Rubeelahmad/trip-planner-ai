# Design System

How the traveller portal, agency dashboards and marketing pages stay visually consistent. Everything here lives in `frontend/src`.

## Principles
- **Premium and calm:** warm ivory (light) or deep plum (dark) surfaces, generous radius, soft shadows, one accent (brand magenta) plus a gold highlight.
- **Every tab has a hero:** Flights, Hotels, Packages, Popular searches and the AI planner share one hero structure with their own scene.
- **Both themes always:** use theme tokens, never one-off colours, except fixed dark-scene colours on hero sections.
- **Bilingual:** English and Arabic (RTL). Every string needs both ([DEVELOPMENT_WORKFLOW.md](DEVELOPMENT_WORKFLOW.md)).

## Tokens (`app/globals.css`)
| Token | Light | Dark |
|---|---|---|
| `--background` | `#fbf7f4` | `#0e0a1a` |
| `--surface` | `#ffffff` | `#181127` |
| `--foreground` | `#1a1424` | `#f5eefb` |
| `--muted` | `#5e566b` | `#a99dbd` |
| `--border` | `#ebdfd6` | `#2b2142` |
| `--brand` | `#d6136c` | `#ff2e88` |

`--brand` is overridden per agency on their embedded widget. Tailwind utilities: `bg-background`, `bg-surface`, `text-muted`, `border-border`, `bg-brand`, `text-brand-foreground`, etc.

## Typography
- Body: Inter. Arabic: Cairo (applied under `dir="rtl"`).
- Display: **Fraunces** via `font-display` — hero titles, section titles, big numerals (prices, KPIs). Latin-only; Arabic falls back to Cairo automatically.

## Hero system
- **`HeroScene`** (`components/portal/HeroScene.tsx`) — layered SVG artwork, `aria-hidden`, clips itself so popovers can overflow the host. Scenes: `sunset`, `night`, `city`, `dawn`, `ocean`, `flight`. `shade` = `left | bottom | none` keeps text legible.
- **`SearchHero`** (`components/portal/search/shared.tsx`) — chip (icon + label), serif title, optional subtitle, optional `highlights` chips, children (e.g. the search card). `compact` gives a slimmer variant for result views.
- **Assignment:** Flights → `flight` (compact once results show), Hotels → `city`, Packages → `ocean`, Popular searches → `sunset`, AI planner → `dawn` (full-bleed behind the chat), booking banners (`TripBanner`) → `flight`.
- Hero popovers (traveller picker, date picker) need the hero to stack above content: `SearchHero` is `relative isolate z-10` and does **not** use `overflow-hidden`.

## Components
| Component | File | Notes |
|---|---|---|
| UI kit (Button, Card, Tabs, Table, Modal, StatCard, PageHeader …) | `components/ui/index.tsx` | Button variants include `glass` for dark scenes; `PageHeader` is a scenic banner |
| `ButtonLink` | `components/portal/marketing/ButtonLink.tsx` | variants `light` and `glass` for dark sections |
| `DatePicker` | `components/portal/search/DatePicker.tsx` | past dates disabled, range shading, en-US fixed locale (SSR-safe) |
| `FlightSearchForm` | `components/portal/search/FlightSearchForm.tsx` | shared by results, hero and fare-options edit; two-row layout |
| `PassengersCabinPicker` | `components/portal/search/PassengersCabinPicker.tsx` | exports `CABIN_LABELS` |
| `LazyMount` | `components/portal/LazyMount.tsx` | renders heavy sections only near the viewport |
| `Logo` / `LogoIcon` | `components/Logo.tsx` | pin + cut-out plane mark, serif wordmark |
| `PlannerMark` | `components/chat/PlannerMark.tsx` | the AI planner bot; header, welcome screen, reply avatars |
| `TripBanner` | `components/portal/search/bookingFlowShared.tsx` | route + date + traveller + class chips |

## Navigation icons
On desktop the header is one segmented pill bar: quiet muted text and a thin line icon per tab, with the active tab shown as a soft brand-tinted pill (not a solid block). Below `lg` there is no horizontal strip: a menu button opens a full-height sheet (`MobileMenu` in `components/Header.tsx`, portalled to `<body>`) with a gradient glyph tile per destination — planner mark for "Plan with AI", blue plane, amber→rose bed, green box, orange flame — plus For agencies, Sign in, language and theme. The sheet closes on navigation, Escape or backdrop tap. Unicode emoji are deliberately not used — they render differently per OS.

Scrollbars are global: 5px, brand-coloured thumb, transparent track (see `globals.css`).

## Footer
`components/portal/PortalFooter.tsx`. The platform site gets a gradient call-to-action card, five columns (brand, Explore, For agencies, Legal, Contact), a trust strip (secure payments, live fares, real people) and a utility bar with language, theme and back-to-top. Columns collapse to two on phones. An agency's own planner gets a compact footer instead: their name and logo, only the tabs they have enabled, their contact details, and a quiet "Powered by Plan To Travel". Contact email and phone come from `NEXT_PUBLIC_CONTACT_EMAIL` and `NEXT_PUBLIC_CONTACT_PHONE`.

## Accessibility
Decorative art is `aria-hidden`; icon-only buttons have labels; popovers close on Escape/outside click; reduced-motion disables auto-scrolling marquees and tours. Contrast of hero text relies on the `shade` overlay — check it when adding a scene.

## Adding a page hero
1. Pick or add a scene in `HeroScene` (palette in the `SKY` map).
2. Wrap the page head in `SearchHero` with an icon, serif title and (optionally) `highlights`.
3. Keep the body in `mx-auto max-w-6xl px-4 sm:px-6`.
4. Add EN + AR strings, then check light, dark, mobile and RTL.
