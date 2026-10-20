# Website & Brand Studio

White-label branding and a small CMS for independent agencies. An agency edits a **draft** of its public website in the dashboard (**Website & brand**, `/agency/website`), previews it, and **publishes** it; visitors only ever see the published copy. Plan To Travel's own website is not an agency microsite and is never affected.

Contents: [Owner guide](#owner-guide) · [What is built](#what-is-built-and-what-is-not) · [Architecture](#architecture) · [Legal control](#legal-control) · [Security](#security) · [Caching](#caching) · [Custom domains](#custom-domains) · [Entitlements](#entitlements) · [Deployment requirements](#deployment-requirements)

## Owner guide

1. Open **Website & brand** in your dashboard. Everything you change is saved to a **draft**; nothing is public until you press **Publish**.
2. **Identity**: your website name, tagline, about text, contact details, social links and your own registration note (the platform does not verify licences).
3. **Logo & images**: upload a logo (and optional light/dark/icon variants), favicon, social-sharing image and hero image. JPEG, PNG, WEBP and GIF only.
4. **Colours & fonts**: start from a style (Luxury, Modern minimal, Editorial, Adventure, Family, Corporate, Tropical, Boutique, Classic, Bold), then adjust colours, fonts, corner radius, spacing and card/button style. The studio warns when text would be hard to read (contrast below 4.5:1); warnings refresh when you save.
5. **Home page**: leave it off and visitors land on the AI planner as before. Turn it on to build your own home page from sections (hero, intro, destinations, packages, offers, why-us, services, testimonials, trust numbers, FAQ, gallery, video, contact / WhatsApp / final call to action, partners, inspiration, rich text). Reorder, hide, duplicate or delete each section. The AI planner then lives at `/plan`.
6. **Navigation** and **Footer**: rename, reorder and hide menu items, add links to your pages or to other sites, add a header button and an announcement bar, add footer columns and links.
7. **Pages**: create pages like About or Contact at `/pages/your-address`. A page is a draft until you mark it live and publish. Taking a page down is immediate.
8. **SEO & social**: default title and description, social title and description, "do not index", and search titles for the built-in pages.
9. **Your policies**: your cancellation / refund policy, booking conditions, additional terms and privacy notice, shown on `/policies`. Have your own text reviewed for the countries you sell in.
10. **Preview** opens your website in a new tab with the draft applied (a banner says so). The link carries a secret token: anyone who has it can see your draft until it expires after two hours (opening Preview again issues a new token and ends the old one), so don't share it publicly.
11. **Publish & history**: every publish is a numbered version. **Restore to draft** brings an old version back into the draft; it goes live only when you publish. **Discard changes** returns the draft to what is live.

What you cannot change: the platform's Terms of Service, Privacy Policy, billing terms, the "who is responsible for what" statement, the supplier fare-rules notice and the "Booking technology by Plan To Travel" credit. They are added by the platform to every agency footer and cannot be hidden, removed or edited. Flight and hotel fare rules are shown exactly as the supplier returns them.

Your existing `?agy=` link, widget embed and brand colour keep working. Until you publish, your website looks exactly as before.

## What is built, and what is not

Built (backend, frontend, tests):

| Area | Status |
|---|---|
| Identity, assets, contact, socials | Built. Name, tagline, intro, about, story, mission, category, hours, licence note, logo variants, favicon, social image |
| Theme | Built. 10 presets, 17 colour tokens, 21 allow-listed fonts, weights, radius, spacing, content width, card/button/shadow styles, header height; contrast warnings |
| Homepage builder | Built. 19 section types, reorder / hide / duplicate / delete, optional (off by default) |
| Header, navigation, footer | Built. Built-in, page, custom and external links; show/hide; header button; announcement bar; footer columns; mandatory legal block |
| Custom pages | Built. Up to 30, reserved slugs, draft/live, per-page SEO, in navigation and footer |
| Draft, preview, publish, history, restore | Built. Atomic publish, 50 versions kept, expiring preview token |
| SEO and social | Built, applied in the browser (see limits below) |
| Agency policies and the legal block | Built |
| Custom-domain readiness | Built: domain storage, DNS TXT verification, host lookup endpoint. **Not** built: serving on the domain (see [Custom domains](#custom-domains)) |
| Entitlements | Built as switches; no plan-based pricing yet |

Not built, deliberately:

* **34 section types.** 19 were built; the registry in `site_config.py` makes adding more a small change. There is no free-form HTML, script or CSS section by design.
* **Submenus** in the header: the data model and validation accept children; the header does not render dropdowns yet.
* **Per-page content overrides** beyond search title and description. The model stores heading, subtitle, intro and button fields for the built-in pages, but they are not rendered, so the editor does not show them.
* **Per-section colour overrides** other than the background style, **device-specific visibility**, **scheduled publish**, **A/B tests**, and a **live drag-and-drop canvas**: reorder uses arrows.
* **Server-rendered SEO.** Titles, descriptions, social tags, favicon and `noindex` are set by JavaScript in the browser, because the portal is client-rendered. Crawlers and link previews that do not run JavaScript see the platform defaults. Real per-agency SEO needs server rendering (or per-host metadata) and is part of the custom-domain work. Custom pages are not in `sitemap.xml`.
* **Per-section Arabic copy.** The studio chrome and the public notices are in English and Arabic; section text is whatever the agency writes (one language per field). The studio's field labels for sections are generated from field names and are English only.
* Brand colours do not follow the visitor's dark-mode toggle: an agency colour applies as chosen in both.
* **Logo background** is stored and validated but not rendered.

## Architecture

* Table `agency_site_configs` (one row per agency): `draft` and `published` JSONB, `version`, preview token and expiry, domain fields. `agency_site_versions`: immutable snapshots (config and live pages). `agency_site_pages`: custom pages with `draft`, `published`, `status` (`draft` | `live`). `platform_legal_documents`: platform legal text. See [DATABASE_SCHEMA.md](DATABASE_SCHEMA.md).
* [app/platform/site_config.py](../app/platform/site_config.py): the typed, validated document (defaults, presets, section registry, link/colour/font/slug rules, contrast, entitlements). The editor draws its section forms from `section_schema()`, so the form and the validator cannot drift.
* [app/platform/site_repo.py](../app/platform/site_repo.py): persistence, atomic publish and restore, the public payload, domain verification, legal documents.
* [app/platform/routers/site.py](../app/platform/routers/site.py): `/api/agency/site/*`, `/api/public/site*`, `/api/public/legal/{kind}`, `/api/admin/legal`.
* Frontend: `SiteProvider` loads the published config for the resolved agency and applies the theme as one `<style>` of CSS variables plus one allow-listed Google Fonts stylesheet. `SectionRenderer` renders sections; `RichText` renders the markdown subset as React elements (never HTML). `Header`, `PortalFooter` and the `(planner)` routes read the config; `/plan`, `/pages/[slug]`, `/policies` and `/legal/[kind]` are new routes.
* Defaults: an agency that never opens the studio gets `default_config(agency)`, built from its existing name, brand colour and logo, so nothing changes until it publishes.

## Legal control

* Platform documents (terms, privacy, billing, acceptable use) plus two footer notices (responsibility, supplier fares) live in `platform_legal_documents`, versioned with an effective date, edited only by a super admin at `/admin/legal` (`/api/admin/legal`). Publishing creates a new version and makes it current; old versions stay.
* The server adds the legal block to every public payload and the frontend renders it from that block in `LegalBlock`, not from the agency's configuration. A configuration containing a `legal`, `required_notices`, `platform_terms` or `platform_privacy` key is rejected. Hiding every navigation item and footer column leaves the block in place (tested).
* Until a Terms of Service is published the footer shows no Terms link (only the existing static `/privacy`); the responsibility and supplier notices use built-in default text. **That default wording is a starting point and has not been reviewed by a lawyer.** Review all legal text per jurisdiction before relying on it.
* Agencies edit only four approved policy fields and a privacy contact.

## Security

* Every value is typed and bounded. Markup is stripped on input; rich text is a markdown subset rendered as React elements.
* Links: https, `mailto:`, `tel:` and in-site paths only. `javascript:`, `data:`, `vbscript:`, protocol-relative (`//`) and backslash links are rejected, as are links into `/agency`, `/admin`, `/api`, `/login`, `/signup`, `/_next` and `/uploads` (a menu item cannot become a way around authentication). The frontend re-checks every href it renders.
* Colours must be `#rrggbb`; fonts must be in the allow-list (the stylesheet URL is built by the frontend from that list, never from stored text); numbers are range-checked; the theme `<style>` is built only from re-validated values.
* Video sections allow YouTube and Vimeo ids only (`[A-Za-z0-9_-]`), embedded sandboxed.
* Reserved slugs (system routes, payment and booking flow, dashboards, API, static paths) can't be used for pages.
* Tenant isolation: no endpoint takes an agency id. The editor resolves the agency from the signed-in admin; public reads resolve it from the agency key. A preview token only works for its own agency, is compared in constant time and expires after two hours. Draft content is never in the cached public payload.
* Publishing re-validates the draft against today's rules inside the transaction.
* The main agency cannot use the studio (403) and `/api/public/site` returns no customization for it.
* Images must be https URLs (uploads from the existing validated upload endpoint, JPEG/PNG/WEBP/GIF, no SVG); local-development uploads on `http://localhost` are accepted too.

## Caching

The public payload is cached in Redis under `site:pub:{agency_id}` for 5 minutes, and cleared on publish, page take-down, page delete, and any agency edit (`invalidate_agency_cache`), and for all agencies when a legal document is published. Previews are never cached. Without Redis it simply recomputes.

## Custom domains

What exists: an agency stores a domain, is given a TXT record (`_ptt-verify.<domain>` = token), and **Check DNS record** verifies it over DNS-over-HTTPS. `GET /api/public/site/by-domain?host=` resolves a *verified* domain to the agency's slug. Domains under the platform's own hostnames are refused; a domain can belong to one agency only.

What does not exist, and is a deployment task: a host-based entry point (Next.js middleware or the reverse proxy) that turns a request for the custom domain into `?agy=<slug>`, wildcard/custom TLS certificates and their renewal, CORS and cookie settings for the extra origins, and canonical URLs. Until that is done, a verified domain is recorded but does not serve the site.

## Entitlements

`site_entitlements(agency)` reads the existing super-admin feature switches in `agencies.enabled_features`: `brand_studio`, `custom_pages`, `advanced_sections`, `custom_fonts`, `custom_domain`, `advanced_seo`. A missing key means allowed. Switching one off blocks new edits (403) and, for `brand_studio`, serves the default look; **saved content is kept**, so re-enabling restores it. Only `brand_studio`, `custom_pages`, `custom_fonts` and `custom_domain` are enforced today; `advanced_sections` and `advanced_seo` are reserved. There is no UI for these switches yet and no plan-based source: replace `site_entitlements` to drive them from plans.

## Deployment requirements

1. Run the backend so `schema.sql` creates the four new tables (automatic at startup).
2. A super admin should publish the platform legal documents at `/admin/legal` after legal review.
3. For custom domains: middleware or proxy mapping, TLS and CORS as above.
4. For crawler-visible SEO: server-side rendering of the agency head tags.
5. Redis is optional but recommended for the public-site cache.
