# Plan To Travel — Documentation

Evidence-based documentation for the Plan To Travel platform: an AI travel platform where travellers plan and book trips (flights, hotels, packages) and travel agencies embed the planner on their own site and run their business from a dashboard.

Every document cites the source files it was written from. Where the code does not answer a question, the document says **"Not found in code"** instead of guessing. If code and docs disagree, the code wins — please fix the doc.

## Start here

| If you want to… | Read |
|---|---|
| Run it locally in ten minutes | [QUICKSTART.md](QUICKSTART.md) |
| Understand the whole system | [ARCHITECTURE_OVERVIEW.md](ARCHITECTURE_OVERVIEW.md) |
| Change code (human or AI assistant) | [DEVELOPMENT_WORKFLOW.md](DEVELOPMENT_WORKFLOW.md) and the root [AGENTS.md](../AGENTS.md) |
| Know what changed and why | [../HISTORY.md](../HISTORY.md) and [DECISIONS.md](DECISIONS.md) |
| Put it in production | [GO_LIVE_RUNBOOK.md](GO_LIVE_RUNBOOK.md) (staging, production, CI/CD), then [DEPLOYMENT.md](DEPLOYMENT.md) and [SECURITY.md](SECURITY.md) |

## Documents

### Setup and operations
- [QUICKSTART.md](QUICKSTART.md) — fastest path to a running backend and frontend.
- [SETUP.md](SETUP.md) — detailed setup and configuration.
- [PAYMENTS_AND_REFUNDS.md](PAYMENTS_AND_REFUNDS.md): booking payments end to end: separate payment / booking / refund states, secure payment links, reconciliation, Super Admin-approved customer refunds, WhatsApp dashboard sync, and the runbooks for agency staff and Super Admin.
- [TRAVEL_PAYMENT_ARCHITECTURE.md](TRAVEL_PAYMENT_ARCHITECTURE.md): how a traveller's money is collected and refunded through a provider adapter, why Paddle is not used for travel, what Duffel's payment options actually support (prefunded balance, markup, availability), the blockers and next steps.
- [COMMISSIONS_AND_EARNINGS.md](COMMISSIONS_AND_EARNINGS.md): the centralised commission policy (agency 1.8 % + platform 1.2 %, Super Admin only), the pricing formula and snapshots, the earnings ledger, eligibility, settlements, reconciliation and the refund reversal policy.
- [BOOKING_PAYMENTS_AND_INVOICES.md](BOOKING_PAYMENTS_AND_INVOICES.md): the unified booking record, invoices and credit notes with signed PDF links, the bookings tables, Super Admin refund approval with the airline's cancellation quote, the refund policy and edge cases.
- [BRAND_STUDIO.md](BRAND_STUDIO.md) — the agency Website & Brand Studio: owner guide, what is and is not built, legal control, security, caching, custom-domain readiness.
- [CREDITS_AND_PRICING.md](CREDITS_AND_PRICING.md) — credit costs, the zero-credit service gate, and the recommended pricing model.
- [MAIN_AGENCY.md](MAIN_AGENCY.md) — the main website as a first-class (platform-owned) agency: context resolution, ownership, acting session, reporting.
- [PADDLE_GO_LIVE.md](PADDLE_GO_LIVE.md) — Paddle sandbox → production checklist for agency software billing (Paddle is not used for travel).
- [GO_LIVE_RUNBOOK.md](GO_LIVE_RUNBOOK.md) — step-by-step: domain, VPS, staging and production, Caddy HTTPS, GitHub Actions CI/CD, backups, rollback.
- [DEPLOYMENT.md](DEPLOYMENT.md) — environments, full environment-variable table, first-start behaviour, scaling limits, go-live checklist.
- [TROUBLESHOOTING.md](TROUBLESHOOTING.md) — symptom → cause → fix, drawn from real incidents.
- [DEVELOPMENT_WORKFLOW.md](DEVELOPMENT_WORKFLOW.md) — repo layout, commands, conventions, PR checklist.

### Architecture
- [ARCHITECTURE_OVERVIEW.md](ARCHITECTURE_OVERVIEW.md) — components, data flow, stack.
- [BACKEND_ARCHITECTURE.md](BACKEND_ARCHITECTURE.md) — `app/` modules, lifespan, caching layers.
- [FRONTEND_ARCHITECTURE.md](FRONTEND_ARCHITECTURE.md) — routes, components, state, API clients.
- [DATABASE_SCHEMA.md](DATABASE_SCHEMA.md) — tables, relationships, indexes, schema management.
- [DECISIONS.md](DECISIONS.md) — architecture decision records (the *why*).

### Product and domain
- [AI_AGENTS.md](AI_AGENTS.md) — the LangGraph planner: nodes, state, interrupts, guardrails, persistence.
- [FLIGHT_BOOKING.md](FLIGHT_BOOKING.md) — search → fare options → checkout → booking, pricing and cancellation.
- [POPULAR_SEARCHES.md](POPULAR_SEARCHES.md) — counters, snapshots and the stale-while-revalidate request path.
- [PLATFORM.md](PLATFORM.md) — B2B layer: agencies, roles, credits, billing, packages, proposals, WhatsApp.
- [INTEGRATIONS.md](INTEGRATIONS.md) — Duffel, payments, WhatsApp, Redis, storage and other third parties.
- [API_REFERENCE.md](API_REFERENCE.md) — every HTTP endpoint, auth and conventions.
- [DESIGN_SYSTEM.md](DESIGN_SYSTEM.md) — tokens, hero system, components, accessibility.

### Quality and security
- [SECURITY.md](SECURITY.md) — controls, known gaps and a pre-production checklist.
- [TESTING.md](TESTING.md) — test inventory, how to run, what is not covered.

### Reference
- [GLOSSARY.md](GLOSSARY.md) — domain and technical terms.
- [DOCUMENTATION_PROGRESS.md](DOCUMENTATION_PROGRESS.md) — how this documentation set was produced, validation results and open items.

## Root files
- [../README.md](../README.md) — project overview and setup summary.
- [../HISTORY.md](../HISTORY.md) — dated log of decisions and milestones, newest first.
- [../AGENTS.md](../AGENTS.md) / [../CLAUDE.md](../CLAUDE.md) — rules for AI coding assistants.
- [../.env.example](../.env.example) — every configuration option with defaults.

## Keeping the docs true
1. A change that alters behaviour updates the matching document in the same pull request.
2. Add a dated entry to [../HISTORY.md](../HISTORY.md) for anything meaningful, with the reason.
3. New terms go in [GLOSSARY.md](GLOSSARY.md); new decisions in [DECISIONS.md](DECISIONS.md).
4. Run `python scripts/check_docs.py` (see [DEVELOPMENT_WORKFLOW.md](DEVELOPMENT_WORKFLOW.md)) before merging: it verifies every relative link and heading anchor.
