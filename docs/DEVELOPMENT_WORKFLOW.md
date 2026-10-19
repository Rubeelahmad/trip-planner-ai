# Development workflow

Companion to [DEPLOYMENT.md](./DEPLOYMENT.md) and [TROUBLESHOOTING.md](./TROUBLESHOOTING.md). Older setup docs: [SETUP.md](./SETUP.md), [QUICKSTART.md](./QUICKSTART.md).

## 1. Local setup in 10 steps

1. Install Python 3.10+ (the Docker image uses 3.12), Node.js, and Docker (for Postgres and Redis).
2. Create the venv: `python -m venv venv`, then `./venv/Scripts/activate` (Windows) or `source venv/bin/activate`.
3. `pip install -r requirements-dev.txt` (includes `requirements.txt`, pytest, pytest-asyncio, respx).
4. Start Postgres 14+ (for example `docker compose up -d db`; the DB itself is auto-created on first start).
5. Optional Redis: `docker run -d -p 6379:6379 redis:7-alpine`, then set `REDIS_URL`.
6. `cp .env.example .env` and set at least `GROQ_API_KEY`, `POSTGRES_*`, `SUPER_ADMIN_EMAIL` and `SUPER_ADMIN_PASSWORD` (10+ characters). `JWT_SECRET` is optional in dev. Variables are listed in [DEPLOYMENT.md](./DEPLOYMENT.md#2-environment-variables).
7. Start the backend: `uvicorn app.main:app --reload`. On Windows without `--reload`, add `--loop app.loop_factory:loop_factory`. Confirm `trip planner ready` in `backend_err.log`, because reload can stall on Windows.
8. `cd frontend && npm ci && npm run dev` (Next.js 16, Turbopack; read [frontend/AGENTS.md](../frontend/AGENTS.md) before coding). API base defaults to `http://127.0.0.1:8000`.
9. Open `http://localhost:3000`. Sign in at `/login` with the super admin to reach `/admin`.
10. Run the checks in sections 4 and 5 before committing.

## 2. Repo layout

| Path | Contents |
|---|---|
| `app/main.py` | FastAPI app, lifespan, `/health`, legacy `/plan-trip` and `/tools/*`, MCP mount |
| `app/agents/` | LangGraph supervisor, workers, approval, `runner.py` |
| `app/tools/` | Duffel client, flights, hotels, weather, geocode, currency, shared HTTP client (`http.py`), `search_cache.py` |
| `app/platform/` | B2B platform: `repo.py` (all SQL), `cache.py`, `seed.py`, gateways, `routers/` (auth, agency, admin, public, webhooks, whatsapp) |
| `app/routers/chat.py` | `/api/threads` chat API |
| `app/db/` | `pool.py`, `schema.sql`, `repository.py` |
| `tests/` | pytest suite (offline, fake LLM, no Postgres needed per [conftest.py](../tests/conftest.py)) |
| `frontend/src/app/` | App Router: `(planner)`, `admin`, `agency`, `for-agencies`, `login`, `signup`, `p`, `tp` |
| `frontend/src/components/` | `ui/` kit, `portal/` (traveler site), `admin/`, `agency/`, `chat/`, `dashboard/` |
| `frontend/src/lib/` | API clients, `i18n/`, currency, storage helpers |
| `docs/` | Documentation |
| `HISTORY.md` | Dated engineering log |

## 3. Branching and commits (from `git log`)

Only `master` exists (plus `origin/master`). History is 8 commits, all by one author, committed straight to `master` with no branches, PRs or prefixes (no Conventional Commits).

- Subject: imperative, capitalised, no trailing period, often listing several areas joined by commas and "and", for example `Add refunds/Paddle billing, end-to-end email automation, Popular Searches scaling, and map UX improvements`. Early commits (`commit change`, `ai-trip-panner`) are not a pattern to follow.
- Body (feature commits): a blank line, then a hyphen bullet list; each bullet names a feature, key files in parentheses, and the reason.
- Docs-only commits describe what was backfilled, for example `Backfill HISTORY.md for the 2026-10-01 through 2026-10-13 work`.
- Recent commits end with a `Co-Authored-By:` trailer.
- Commits are large and squashed per milestone. Smaller focused commits are better for new work.

## 4. Backend tests

```bash
./venv/Scripts/python.exe -m pytest tests -q
```

`pytest.ini` sets `asyncio_mode = auto` and `testpaths = tests`. Files cover graph routing, guardrails, Duffel, booking pricing, popular counts and SWR, proposals/PDF, WhatsApp and platform. HISTORY.md records the suite at about 211 tests, but that number is dated, so do not rely on it. Add or extend a test whenever you touch pricing, webhooks, caching or the graph.

## 5. Frontend checks

Run from `frontend/`:

```bash
npx eslint            # also: npm run lint
npx tsc --noEmit
```

`tsconfig.json` includes `.next/types/**` and `.next/dev/types/**`, so `tsc` can report errors from a stale `.next/types/validator.ts` that still references a deleted page (the deleted `src/app/(planner)/flights/details/page.tsx` is an example). Stop the dev server, delete `frontend/.next` and rerun before treating it as real. Build check: `npm run build`.

## 6. i18n rules

- All user-facing strings live in [`frontend/src/lib/i18n/translations.ts`](../frontend/src/lib/i18n/translations.ts): `const en` (starts at line 15) and `const ar` (line 1697), exported as `TRANSLATIONS`. Keys are dot-paths, such as `t("nav.flights")`.
- **Every new string needs both an EN and an AR key at the same path.** Both dictionaries are loosely typed (`Dict`), so nothing at compile time catches a missing Arabic key. A missing key falls back (per `LanguageProvider.tsx`), so it fails quietly.
- Do not hard-code English in components. Arabic renders RTL (`:root[dir="rtl"]`) and uses the Cairo font.
- HISTORY.md entries say "All new copy in EN + AR" for each UI change; follow that.

## 7. Design-system conventions

- **Hero scenes:** [`HeroScene.tsx`](../frontend/src/components/portal/HeroScene.tsx) is pure SVG artwork (scenes `sunset`, `night`, `city`, `dawn`, `ocean`, `flight`). Swap its output for photos later without changing callers.
- **`SearchHero`** in [`portal/search/shared.tsx`](../frontend/src/components/portal/search/shared.tsx) is the shared hero for Flights, Hotels, Packages, Popular Searches and the planner. Props: `scene`, `compact` (used while results show), `highlights`. Reuse it instead of building a new hero.
- **UI kit:** [`components/ui/index.tsx`](../frontend/src/components/ui/index.tsx) exports `Button`, `Field`, `Input`, `Select`, `Toggle`, `Card`, `PageHeader`, `Badge`, `Tabs`, `Modal`, `Drawer`, `Table`, `Notice`, `EmptyState`, `StatCard` and more. Prefer these over ad-hoc markup. Toasts and charts are in `ui/toast.tsx` and `ui/charts.tsx`.
- **Typography:** `font-display` is the Fraunces serif (`--font-display` in [`globals.css`](../frontend/src/app/globals.css)) for headings and hero titles; body is Inter. In RTL, `font-display` falls back to Cairo.
- **Theme tokens:** `globals.css` defines CSS variables (`--background`, `--surface`, `--foreground`, `--muted`, `--border`, `--brand`, `--brand-hover`, `--accent`, `--success`, `--danger`, `--warning`) for light, plus a dark set (deep plum) both under `[data-theme=dark]` and under the system preference. Use the tokens, not raw hex. Theme and language are applied by inline scripts in `layout.tsx` before hydration.
- Lazy-heavy sections (maps, carousels) go through `portal/LazyMount.tsx`.

## 8. HISTORY.md convention

[HISTORY.md](../HISTORY.md) is a project log kept in version control. Newest entries are at the top, each under a `## YYYY-MM-DD (cont. N) - Title` heading (`cont. N` marks later entries on the same day), separated by `---`. Entries explain what changed, root cause and measured results where applicable, tradeoffs, and a "restart required" note when the backend must be restarted. Add an entry for any non-trivial change, bug root cause or decision. This is where troubleshooting evidence comes from.

## 9. PR checklist

- [ ] Branch is up to date with `master`; commit message follows section 3.
- [ ] `./venv/Scripts/python.exe -m pytest tests -q` passes; new tests added for new logic.
- [ ] `npx eslint` and `npx tsc --noEmit` are clean (clear `.next` first if a stale validator error appears).
- [ ] New UI strings exist in both `en` and `ar`.
- [ ] UI uses the `ui` kit, theme tokens and `font-display`; checked in light, dark and RTL.
- [ ] Schema changes are idempotent in `app/db/schema.sql` (it runs on every start; no migration tool exists).
- [ ] New env vars are added to `app/config.py`, `.env.example` and the table in DEPLOYMENT.md.
- [ ] No secrets or `.env` committed; `*.log` stays ignored.
- [ ] No in-process-only state added without noting the multi-instance limit (see DEPLOYMENT.md section 9).
- [ ] `activity_events` rows are not deleted or pruned.
- [ ] HISTORY.md entry added (newest first, dated) and the backend restart verified in `backend_err.log`.
