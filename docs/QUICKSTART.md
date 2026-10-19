# Quick Start

Run the backend and frontend locally and make a first chat request. For explanations and optional services see [SETUP.md](SETUP.md).

## Prerequisites

- Python 3.12 or newer (the Docker image uses 3.12)
- Node.js 22 (the frontend Docker image uses 22)
- PostgreSQL reachable from your machine (a local install, or the Docker command below)
- A free Groq API key from https://console.groq.com/keys

Prefer containers? `docker compose up --build` starts Postgres, Redis, the backend and the frontend; put `GROQ_API_KEY` in `.env` first (see [SETUP.md](SETUP.md)).

## 1. Backend dependencies and environment

```bash
python -m venv venv
./venv/Scripts/activate        # Windows (Git Bash); macOS / Linux: source venv/bin/activate
pip install -r requirements.txt
copy .env.example .env         # macOS / Linux: cp .env.example .env
```

Edit `.env`:

```
GROQ_API_KEY=<your key>
POSTGRES_USER=trip_planner_app
POSTGRES_PASSWORD=trip_planner_app
SUPER_ADMIN_EMAIL=you@example.com
SUPER_ADMIN_PASSWORD=<at least 10 characters>
```

The other defaults in `.env.example` (host `localhost`, port `5432`, database `trip_planner`) work as they are.

## 2. Database

Start any Postgres whose credentials match `.env`. With Docker:

```bash
docker run -d --name trip-planner-db -p 5432:5432 \
  -e POSTGRES_USER=trip_planner_app \
  -e POSTGRES_PASSWORD=trip_planner_app \
  -e POSTGRES_DB=trip_planner \
  postgres:17-alpine
```

The backend applies `app/db/schema.sql` itself on every start and also creates LangGraph's checkpoint tables. There is nothing to migrate by hand.

## 3. Start the backend

```bash
uvicorn app.main:app --reload
```

Wait for the log line `trip planner ready (environment=development, llm_provider=groq)`, then:

```bash
curl http://127.0.0.1:8000/health
# {"status":"ok"}
```

Interactive API docs are at http://127.0.0.1:8000/docs. On Windows, if you run without `--reload`, add `--loop app.loop_factory:loop_factory` (explained in [SETUP.md](SETUP.md)).

## 4. Start the frontend

In a second terminal:

```bash
cd frontend
npm install
npm run dev
```

Open http://localhost:3000. The repo's `frontend/.env.local` already points `NEXT_PUBLIC_API_URL` at `http://localhost:8000`.

## 5. Try it

In the browser, type `Plan for me a trip for 7 days to Japan` into the planner. The graph extracts details, may ask a clarifying question, gathers weather, flights and hotels, asks you to choose a flight and a hotel when there is more than one option, drafts an itinerary, and asks for approval. Flights and hotels use illustrative mock data unless `DUFFEL_API_KEY` is set.

Or call the API directly. Every chat request needs an `X-Visitor-Id` header (8 to 64 characters of `[A-Za-z0-9_-]`); add `X-Agency-Key: pk_...` to act as an agency's widget.

```bash
curl -X POST http://127.0.0.1:8000/api/threads \
  -H "X-Visitor-Id: quickstart-visitor-01"
# {"id": "<thread-id>", "title": "New trip", ...}

curl -X POST http://127.0.0.1:8000/api/threads/<thread-id>/turn \
  -H "X-Visitor-Id: quickstart-visitor-01" \
  -H "Content-Type: application/json" \
  -d '{"message": "Plan for me a trip for 7 days to Japan"}'
```

If the response has `"status": "interrupted"`, resume with the same thread id, for example `{"resume": {"answer": "Tokyo, starting Oct 10"}}`, `{"resume": {"option_id": "0"}}` or `{"resume": {"decision": "approve"}}`. See [API_REFERENCE.md](API_REFERENCE.md).

Sign in as the super admin at http://localhost:3000/login with `SUPER_ADMIN_EMAIL` and `SUPER_ADMIN_PASSWORD` to reach `/admin`. Agencies sign up at `/signup`.

## What is running

| Service | URL |
|---|---|
| Backend API | http://127.0.0.1:8000 |
| Swagger UI | http://127.0.0.1:8000/docs |
| Frontend | http://localhost:3000 |
| PostgreSQL | localhost:5432 |

## If something fails

- Backend exits at startup: Postgres is not reachable or credentials in `.env` do not match.
- Chat turns error: `GROQ_API_KEY` missing or invalid.
- Browser shows network or CORS errors: backend not running, or `CORS_ALLOW_ORIGINS` does not include the frontend origin.
- More cases: [TROUBLESHOOTING.md](TROUBLESHOOTING.md).

## Next steps

- [ARCHITECTURE_OVERVIEW.md](ARCHITECTURE_OVERVIEW.md) for the big picture
- [BACKEND_ARCHITECTURE.md](BACKEND_ARCHITECTURE.md) and [FRONTEND_ARCHITECTURE.md](FRONTEND_ARCHITECTURE.md)
- [DEVELOPMENT_WORKFLOW.md](DEVELOPMENT_WORKFLOW.md) and [TESTING.md](TESTING.md)
- [DEPLOYMENT.md](DEPLOYMENT.md)
