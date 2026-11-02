# AI Agents (LangGraph trip planner)

Evidence-based reference for the agentic planner. Everything below was read from the code; anything not found is marked "Not found in code". Test status was **not executed** while writing this doc; `tests/test_graph.py` and `tests/test_guardrails.py` were read to confirm intended behaviour only.

## 1. Overview and graph

A single LangGraph `StateGraph(AgentState)` built in [`app/agents/graph.py`](../app/agents/graph.py). The only static edge is `START -> extract_details`; every other transition is a `Command(goto=...)` returned by the node (the `destinations=` argument on `add_node` documents the allowed targets). The graph is compiled with an `AsyncPostgresSaver` checkpointer, so a thread's state and any pending interrupt survive restarts.

```mermaid
flowchart TD
    START([START]) --> extract_details
    extract_details -->|missing destination or dates| clarify
    extract_details --> supervisor
    clarify -->|"interrupt: clarification, then resume"| extract_details
    supervisor --> weather_agent
    supervisor --> flights_agent
    supervisor --> hotels_agent
    supervisor --> itinerary_agent
    supervisor --> approval
    weather_agent --> supervisor
    flights_agent --> select_flight
    select_flight -->|"interrupt: flight_selection (only if options)"| supervisor
    hotels_agent --> select_hotel
    select_hotel -->|"interrupt: hotel_selection (only if options)"| supervisor
    itinerary_agent --> output_guardrail
    output_guardrail -->|"hard failure and retries left"| itinerary_agent
    output_guardrail --> approval
    approval -->|"interrupt: approval; decision=approve"| END([END])
    approval -->|"decision=revise"| extract_details
    approval -->|"decision=reselect"| itinerary_agent
```

Notes:
- `approval` is the node name; its function is `human_approval` ([`approval.py`](../app/agents/approval.py)).
- `app/agents/recommend.py` is **not** a graph node: it is a stateless LLM call (cached 24h via `app.platform.cache`) used by `POST /api/recommendations`.

## 2. State: `AgentState` and `TripDetails`

Defined in [`app/agents/state.py`](../app/agents/state.py). `new_state()` seeds a thread's first turn.

### `AgentState` (TypedDict)

| Field | Type | Meaning |
|---|---|---|
| `messages` | `list[AnyMessage]` (`add_messages` reducer) | Conversation history |
| `thread_id` | `str` | Thread key |
| `trip_request` | `dict` | `TripDetails.model_dump()` |
| `missing_fields` | `list[str]` | Set by `extract_details`; read by `clarify` |
| `client_location_hint` | `str \| None` | City guessed from IP (`app/tools/ip_geolocation.py`) |
| `next_agent` | `str` | Supervisor's last decision |
| `completed_agents` | `list[str]` | Workers already run this cycle |
| `supervisor_hops` | `int` | Hop counter (see section 4) |
| `agent_trace` | `list[{agent, summary}]` | Per-node summaries returned to the UI |
| `geocode_result`, `weather_result`, `flights_result`, `hotels_result` | `dict \| None` | Raw tool outputs |
| `selected_flight`, `selected_hotel` | `dict \| None` | Traveler's pick (None = skipped or nothing to choose) |
| `itinerary_draft` | `str \| None` | Latest draft |
| `guardrail_notes` | `list[str]` | Soft output-guardrail notes |
| `guardrail_retry_feedback` | `str \| None` | Reason fed back into the next draft |
| `output_retries` | `int` | Output-guardrail retry counter |
| `awaiting_human` | `bool` | Seeded False; only reset to False in `approval` (nothing sets it True: Not found in code) |
| `final_response` | `str \| None` | Set on approve |
| `trip_search_id` | `int \| None` | Current `trip_searches` row |
| `language` | `"en" \| "ar"` | Refreshed every turn by the runner |

### `TripDetails` (Pydantic)

| Field | Default | Notes |
|---|---|---|
| `origin` | None | May be auto-filled from IP |
| `origin_auto_detected` | False | True when origin came from IP hint |
| `destination` | None | Required |
| `start_date`, `end_date` | None | `YYYY-MM-DD` |
| `duration_days` | None | Trip length |
| `adults` | 1 | |
| `budget` | None | |
| `home_currency` | None | 3-letter code |
| `preferences` | None | Free text |
| `dates_assumed` | False | Set by `resolve_dates` |
| `wants_flights`, `wants_hotels` | True | System-computed by regex, never LLM-extracted; False only on an explicit opt-out |

`missing_required_fields()` returns `"destination"` if no destination, and `"travel dates or trip length"` if neither `start_date` nor `duration_days`.

## 3. Nodes

| Node | File | LLM? | Purpose, inputs, outputs |
|---|---|---|---|
| `extract_details` | [`extractor.py`](../app/agents/extractor.py) | LLM (`with_structured_output(..., method="json_schema")`, 2 attempts via `llm_utils.ainvoke_structured_with_retry`; on failure treats as nothing extracted) plus deterministic merge | Reads `messages` and prior `trip_request`; **drops anything the traveler never said** (see below); merges non-null extracted fields; fills `origin` from `client_location_hint` if unset; if missing fields -> `clarify`; else `resolve_dates`, recompute `wants_flights/hotels`, handle pivots, -> `supervisor` |
| `clarify` | [`clarify.py`](../app/agents/clarify.py) | LLM question (temperature 0.7, truncated to 400 chars) with deterministic fallback (field templates or bare-greeting menu, en/ar) | `interrupt({type:"clarification", ...})`; on resume appends the answer as a `HumanMessage` -> `extract_details` |

**A skipped flight or hotel costs nothing (`itinerary_agent`).** Skipping in `select_flight` / `select_hotel` leaves `selected_flight` / `selected_hotel` empty while the search result is still in state. The itinerary used to fall back to that whole result, so a skipped flight or hotel was written into the plan, and its price into the Budget, as if chosen. Now the itinerary is built only from what was picked: a skipped item is left out entirely (no section, no price, no estimate, with an explicit rule in the prompt), the `## Budget` section totals only the selected items and is omitted when nothing is selected, and the no-LLM fallback draft lists only selected items too. The same rule holds for every surface that shows a cost: the web approval card (`TripCostSummary`: one row per item, "Skipped, not included" for a skipped one, a total of the selected items, a plain note when nothing is selected), the PDF (only "Your flight" / "Your hotel", never a list of options), and WhatsApp (the PDF's total badge names exactly what it covers, and the booking offer appears when either item is picked, with the payment link covering only that item). The web widget on an agency's own site uses the same components. `tests/test_skipped_items.py` pins all of it.

**Never guess the destination or dates (`extract_details` grounding).** A small model asked for "the trip details" fills gaps: "plan a honeymoon" became a Maldives trip of 7 days, and the planner then researched a city the traveler never chose. Two layers prevent it. The prompt forbids inferring a place from a style ("honeymoon", "luxury", "family holiday") and asks for `destination_quote`, the traveler's exact words naming the place. Then code (`_ground_extraction` in `extractor.py`) overrules the model: a destination is kept only if its quote appears in the traveler's own messages and is more than a style word (or, with no quote, the place itself appears in their words; Arabic names need the quote, because the model reports them in English), and a trip length or dates are kept only if some message contains a date-like word or date shape (a bare "5-star" or "for 2" does not count). What is dropped is logged at info level (`extractor ignored details the traveler never gave`), and the planner asks through `clarify` for the destination and the dates. The web trip-style tiles and the agency planner's use-case tiles send style-only requests for the same reason (the example chips only fill the message box), and `tests/test_extractor.py` and `tests/test_graph.py` pin the behaviour, including an English and an Arabic case.
| `supervisor` | [`supervisor.py`](../app/agents/supervisor.py) | LLM routing (tool-calling structured output, last 6 messages) plus deterministic guards | Picks next of `weather_agent`, `flights_agent`, `hotels_agent`, `itinerary_agent`, `approval` |
| `weather_agent` | [`workers.py`](../app/agents/workers.py) | LLM tool loop | Tools `geocode_city_tool`, `get_weather_tool`; sets `geocode_result`, `weather_result`; -> `supervisor` |
| `flights_agent` | `workers.py` | LLM tool loop | Tools `search_flights_tool`, `convert_currency_tool`; sets `flights_result`; -> `select_flight`. Falls back to "nearest major international airport" when origin is unknown |
| `hotels_agent` | `workers.py` | LLM tool loop | Tools `search_hotels_tool`, `convert_currency_tool`; sets `hotels_result`; -> `select_hotel` |
| `select_flight`, `select_hotel` | [`selection.py`](../app/agents/selection.py) | Deterministic | Ranks up to 3 options (`_MAX_OPTIONS`): flights by Cheapest and Fastest, hotels by Cheapest and Top rated, filling remaining slots by cheapest. Interrupts whenever at least one option exists (even exactly one); no options -> straight to `supervisor` with selection None |
| `itinerary_agent` | [`itinerary.py`](../app/agents/itinerary.py) | LLM (temperature 0.6); on LLM failure uses deterministic `_fallback_draft` | Writes Markdown (`## Day N:` headings, optional `## Getting there`, `## Where to stay`, `## Budget`) grounded in selected flight/hotel (falls back to raw results), weather, revision feedback, and guardrail feedback; -> `output_guardrail`. `draft_itinerary_text` is reused by `app/platform/proposals.py` |
| `output_guardrail` | [`guardrail_node.py`](../app/agents/guardrail_node.py) | Deterministic | Runs `check_output`; retries `itinerary_agent` or proceeds to `approval` (section 7) |
| `approval` | [`approval.py`](../app/agents/approval.py) | Deterministic | `interrupt({type:"approval", ...})`; routes by decision (section 5) |

Other behaviours in `extract_details`:
- Destination change (case-insensitive, both known) or date/duration change is a **pivot**: clears `completed_agents`, all results, selections, draft, `guardrail_notes`, `output_retries`, `supervisor_hops`.
- `wants_flights/wants_hotels` are both True by default, so every trip is offered a flight step AND a hotel step (each with its own skip, on the web and on WhatsApp). A domain turns False only when the traveler explicitly opts out ("no flights needed", "I already booked my hotel", "staying with friends") via `_NO_FLIGHT_RE` / `_NO_HOTEL_RE`; a later "yes, also find flights" turns it back on. Mentioning only hotels (or only a flight) no longer narrows the trip. Opting out of both leaves both on. Only the latest message is read on a destination pivot.
- Without a pivot, a latest message containing a domain word plus a change word (`cheaper`, `instead`, `swap`, ...) removes that worker from `completed_agents` and clears its result and selection so it re-runs.
- `resolve_dates` ([`dates.py`](../app/agents/dates.py)): missing start = today (UTC) + 7 days (`dates_assumed=True`); missing end = start + `duration_days` or 7; missing `duration_days` = `max(end - start, 1)`.

## 4. Supervisor routing and safety guards

Routing is an LLM decision (`SupervisorDecision{next, reasoning}`) constrained to five targets. If the LLM call fails after the retry, `_force_route` is used. Guards applied afterwards, in order ([`supervisor.py`](../app/agents/supervisor.py)):

1. **Hop limit**: `hops = supervisor_hops + 1`; if `hops > settings.max_supervisor_hops` (default **8**) the LLM is skipped and `_force_route` returns `approval` if a draft exists, else `itinerary_agent`. Confirmed by `test_supervisor_hop_limit_forces_termination`.
2. **Scope guard**: `flights_agent`/`hotels_agent` not in `_mandatory_agents` (per `wants_flights/hotels`) is replaced by the next uncompleted worker, or `_force_route`.
3. **No repeat**: a worker already in `completed_agents` is replaced by the next uncompleted worker (candidates: weather, then mandatory ones), else `_force_route`.
4. **Approval needs a draft**: `approval` with no `itinerary_draft` becomes `itinerary_agent`.
5. **Mandatory-before-itinerary**: `itinerary_agent` or `approval` is redirected to any in-scope flights/hotels worker not yet completed. Weather is never mandatory.

Note: guard 5 is the last check, so `approval` with a draft still gets redirected if a mandatory worker is uncompleted.

## 5. Human-in-the-loop interrupts

The runner reads `snapshot.interrupts[0].value` and returns it as the `interrupt` field (section 9). Resume is sent via `TurnRequest.resume` (a dict; [`app/schemas.py`](../app/schemas.py)) and applied as `Command(resume=..., update={"language": lang})`.

| Type | Node | Payload keys | Resume payload | Invalid resume |
|---|---|---|---|---|
| `clarification` | `clarify` | `missing_fields`, `question`, `trip_request` | `{"answer": "<text>"}` (a non-dict is `str()`-ed) | n/a |
| `flight_selection` | `select_flight` | `question`, `options` (each with `option_id`, `labels`), `trip_request`, `allow_skip: true` | `{"option_id": "<id>"}` or `{"skip": true}` | Re-interrupts with `error` until valid |
| `hotel_selection` | `select_hotel` | same as above | `{"option_id": "<id>"}` or `{"skip": true}` | Re-interrupts with `error` |
| `approval` | `approval` | `itinerary`, `trip_request`, `trip_search_id`, `guardrail_notes`, `data` (`flights`, `hotels`, `weather`, `geocode`, `selected_flight`, `selected_hotel`, `all_flight_options`, `all_hotel_options`) | `{"decision":"approve"}`; `{"decision":"revise","feedback":"<text>"}`; `{"decision":"reselect","domain":"flight"\|"hotel","index":<int>}` | Re-interrupts with `error` (never defaults to approve) |

Approval outcomes:
- `approve` -> `END`, `final_response = itinerary_draft`.
- `revise` -> appends `"Please revise the itinerary: <feedback>"` (default feedback "Please make it better."), clears draft, hops, retries -> `extract_details`. The runner injects `_new_trip_search_id`, which becomes `trip_search_id`.
- `reselect` -> index must be an int (not bool) within `all_*_options`; swaps the selection, clears draft, -> `itinerary_agent` (no re-search).

Approve ends the graph; PDF/lead capture is a separate call (`POST /api/leads`).

## 6. Tools

LangChain wrappers in [`app/agents/tools.py`](../app/agents/tools.py) over framework-agnostic clients in `app/tools/`:

| Tool | Underlying | Used by |
|---|---|---|
| `geocode_city_tool(city)` | `app/tools/geocode.py` | `weather_agent` |
| `get_weather_tool(lat, lon, start_date, end_date)` | `app/tools/weather.py` | `weather_agent` |
| `search_flights_tool(origin, destination, departure_date, return_date, adults)` | `app/tools/flights.py` (Duffel client in `app/tools/duffel_client.py`) | `flights_agent` |
| `search_hotels_tool(city, check_in, check_out, adults)` | `app/tools/hotels.py` | `hotels_agent` |
| `convert_currency_tool(amount, from_currency, to_currency)` | `app/tools/currency.py` | `flights_agent`, `hotels_agent` |

Tool lists: `WEATHER_TOOLS`, `FLIGHT_TOOLS`, `HOTEL_TOOLS`. The worker loop (`_run_tool_loop`) runs at most `settings.max_tool_iterations` (default **3**) LLM calls; tool exceptions become `{"error": ...}`; unknown tool names get a "Unknown tool." message; an LLM failure ends the loop with whatever was collected. Dates are passed to the model as literal strings to copy verbatim. The module docstring says the same clients are also used by a legacy `/plan-trip` endpoint and exposed as MCP tools in `app/main.py` (not verified here).

## 7. Guardrails

Code: [`app/guardrails/input_guardrails.py`](../app/guardrails/input_guardrails.py), [`output_guardrails.py`](../app/guardrails/output_guardrails.py), [`patterns.py`](../app/guardrails/patterns.py).

### Input (applied in the runner)

| Rule | Behaviour | Fail mode |
|---|---|---|
| Empty message | Blocked, flag `empty` | Deterministic |
| Length > `MAX_INPUT_CHARS` (4000) | Blocked, flag `too_long` | Deterministic |
| `_DISALLOWED_RE` (weapon/malware how-to, "social security number", card generate/steal) | Blocked, "I can't help with that request.", flag `disallowed_content` | Deterministic |
| `_JAILBREAK_RE` (10 patterns, e.g. "ignore all previous instructions") | Blocked with a redirect to trip planning, flag `jailbreak_attempt` | Deterministic |
| Topical relevance (`check_topical_relevance`, LLM JSON classifier) | Blocks off-topic, flag `off_topic`. Only for the **first** message of a thread (skipped when prior context exists) and not on resumes | **Fails open** on any error (flag `topical_check_error`) |

Fail-open applies only to the topical check. The regex rules have no error handling in code, so they cannot "fail open" by design.

**PII redaction** (`redact_pii`): emails -> `[redacted-email]`, 13-19 digit runs -> `[redacted-number]`, then phone-like runs -> `[redacted-phone]`. The redacted text is what the runner stores and passes to the graph (`guardrail.redacted_text or text`). Blocked messages are stored unredacted, because `redacted_text` is empty on a blocked result and the runner falls back to the raw text. Resume free text (`answer` / revise `feedback`) goes through `check_input` too; topical check is skipped there.

### Output (`output_guardrail` node)

`check_output(draft, {flights_result, hotels_result})`:

| Rule | Result |
|---|---|
| Empty draft | `ok=False, should_retry=True` |
| Length > `MAX_OUTPUT_CHARS` (12000) | retry |
| Leak markers (`you are an expert ai trip-planning`, `system prompt:`, `<system>`) | retry |
| Dollar price in draft not matching any flight/hotel `price` | Soft: note appended to `guardrail_notes`, still `ok=True` |

Retry behaviour: if `not ok and should_retry and output_retries < settings.max_guardrail_retries` (default **2**), the node increments `output_retries`, stores `guardrail_retry_feedback = reason`, and loops to `itinerary_agent`. After the cap the draft goes to `approval` anyway (the failure reason is not added to notes; Not found in code). Clarification questions are **not** passed through `check_output` despite the module docstring (Not found in code). The price check only matches `$`-prefixed amounts.

## 8. Persistence

- **Checkpointer**: `AsyncPostgresSaver.from_conn_string(settings.resolved_database_url)`, `setup()` at startup (`init_graph`), closed in `close_graph`. Thread key is `config={"configurable": {"thread_id": ...}}`. Deleting a thread calls `checkpointer.adelete_thread` best-effort ([`app/routers/chat.py`](../app/routers/chat.py)).
- **Thread scoping**: `repository.create_thread` stores `agency_id`, `visitor_id`, `visitor_ref`, `is_agency_internal` ([`app/db/repository.py`](../app/db/repository.py)). `_require_thread` in `chat.py` returns 404 unless `thread.visitor_id == ctx.visitor_id` and `thread.agency_id == ctx.agency_id`, so one visitor or tenant cannot read or continue another's thread. `list_threads` returns nothing without a visitor id.
- **Tables** ([`app/db/schema.sql`](../app/db/schema.sql)): `threads`, `messages` (`role`, `content`, `metadata` JSONB; assistant messages carry `interrupt`, `trip_request`, `data`, `agent_trace`, `guardrail_notes`, `trip_search_id`), `trip_searches`, `leads`. Cascade delete from `threads` to `messages` and `trip_searches`.
- **Per trip search**: `query`, `trip_request`, `flights_result`, `hotels_result`, `weather_result`, `itinerary`, `status` (`pending`, `awaiting_human`, `completed`, `failed`), `guardrail_notes`, `created_at`, `completed_at`, plus `lead_id` (added by ALTER) and `pdf_url` (writable in `update_trip_search`; column definition not shown in the schema excerpt read). A new row is created per new message and per revise.
- **Leads**: `upsert_lead` matches by email or phone within an agency; `POST /api/leads` links the lead to a trip search owned by the same visitor and agency and records the `plan_downloaded` billable event.

## 9. Runner orchestration

[`app/agents/runner.py`](../app/agents/runner.py): `astream_turn` (generator) and `run_turn` (drains it, returns the final event without `type`). Both HTTP routes and WhatsApp call it.

**Flow per turn**: acquire per-thread lock -> read checkpoint -> input guardrails -> (new message only) topical check -> credit charge -> create `trip_searches` row -> record `trip_search` event -> seed or continue state -> `graph.astream(stream_mode="updates")` -> persist result.

**Credits** (`settings.credit_cost_trip_search`, default 1; charged only if `agency_id` is set and cost > 0):
- Charged for each new user message that passes guardrails, and for each `revise` resume. Not charged for clarification answers, selections, approve, or reselect.
- `adjust_credits(agency, -cost, "trip_search", "thread:<id>")` returning `None` means insufficient credits: the assistant sends an out-of-credits reply, records `search_blocked_no_credits`, and finishes with `blocked: true`.
- If `graph.astream` raises, the charged credits are refunded (`"refund_failed_search"`, ref `search:<id>`), the trip search is marked `failed`, and a fallback error reply is returned with `error: true`.
- Download charge is separate (`credit_cost_plan_download` in `chat.py`).
- Analytics events (`trip_search`, `plan_generated` on approval interrupt, deduped) are best-effort and skipped when `internal=True`.

**Stream format** (`POST /api/threads/{id}/turn/stream`, media type `application/x-ndjson`, one JSON object per line):
- `{"type":"step","node":"<node_name>"}` per node update (`__interrupt__` skipped).
- Exactly one `{"type":"final", ...}`:
  - `status:"interrupted"` with `interrupt`, `trip_request`, `agent_trace`, `trip_search_id`.
  - `status:"completed"` with `reply`, `trip_request`, `data`, `agent_trace`, `guardrail_notes`, `trip_search_id`.
  - Blocked or error variants add `blocked: true` or `error: true`.
- `POST /api/threads/{id}/turn` returns the same final object (no `type`). Request must set exactly one of `message` or `resume` (else 400). Per-IP limit 30 requests per 60 s (429). `LLMNotConfigured` -> 503 (non-stream) or an error final event (stream); other errors -> 502 or an error final event.

**Locks**: `_thread_locks` is a process-local dict of `asyncio.Lock` per `thread_id`, serialising overlapping requests on a thread. It does not work across processes or instances (the code comment suggests a Postgres advisory lock as the follow-up). Locks are never evicted from the dict (Not found in code for cleanup).

**LLM provider** ([`app/llm.py`](../app/llm.py), [`app/config.py`](../app/config.py)): `llm_provider` default `groq`, default model `openai/gpt-oss-120b` for Groq and `gpt-4o-mini` for OpenAI (`llm_model` overrides), `llm_temperature` 0.2. If only one key is set the provider switches to that one. When both keys are set and `llm_fallback_enabled` (default True), `_FallbackChatModel` retries on the other provider only on a rate-limit error, with a process-local cooldown read from `Retry-After` or `x-ratelimit-reset-*` headers (clamped 1-300 s, default 60 s). `get_llm` is `lru_cache`d per temperature.

## 10. WhatsApp

WhatsApp calls the same `run_turn` / `get_graph` ([`app/platform/routers/whatsapp.py`](../app/platform/routers/whatsapp.py)); see that file for message formatting and interrupt handling. Not otherwise analysed here.

## 11. Adding a worker or tool

1. **Tool client**: add an async client in `app/tools/<name>.py` (framework-agnostic).
2. **Wrapper**: add an `@tool` async function in [`app/agents/tools.py`](../app/agents/tools.py) with a clear docstring and typed args; add it to a new list (e.g. `FOO_TOOLS`).
3. **Worker node**: in [`workers.py`](../app/agents/workers.py) add `async def foo_agent(state) -> Command` that builds a prompt, calls `_run_tool_loop(system, FOO_TOOLS)`, and returns `Command(goto="supervisor", update={"foo_result": ..., "completed_agents": [*state["completed_agents"], "foo_agent"], "agent_trace": [...]})`. If a human choice follows, route to a selection node like `select_flight` instead.
4. **State**: add `foo_result` to `AgentState` and `new_state()` in [`state.py`](../app/agents/state.py); add `"foo_agent"` to `AgentName` and `SUPERVISOR_ROUTES`.
5. **Supervisor**: extend `_NextAgent`, `_WORKER_AGENTS`, the prompt's specialist list and "Data gathered" line, and `_mandatory_agents` if it must always run.
6. **Graph**: register in [`graph.py`](../app/agents/graph.py) with `add_node("foo_agent", foo_agent, destinations=(...))` and add `"foo_agent"` to the supervisor's `destinations`.
7. **Reset on pivot**: clear `foo_result` in the pivot branch of `extract_details`.
8. **Surface data**: add to `_data_payload` in `runner.py` and `_build_payload` in `approval.py` if the UI needs it; persist via `update_trip_search` only if a column exists (add one in `schema.sql` and `_JSONB_COLUMNS` otherwise).
9. **Tests**: extend `tests/test_graph.py` with the stubs in `tests/conftest.py`.

## 12. Known limitations

- Locks and LLM rate-limit cooldowns are in-process only; multi-instance needs a Postgres advisory lock or Redis (see runner comment and project notes).
- The re-search trigger (`_wants_fresh_worker`) is a broad regex, so a revise message mentioning both domains re-searches both (acknowledged in `extractor.py`).
- Weather forecast only covers roughly the next 15 days (`dates.py` comment), hence the 7-day default lead.
- Output grounding check is price-only and `$`-only; non-USD prices are not checked.
- After retries are exhausted a failing draft still reaches approval.
- Jailbreak and disallowed rules are keyword regexes ("not exhaustive" per `patterns.py`); topical check fails open and runs only on a thread's first message.
- Supervisor LLM output relies on tool-calling structured output; json_schema mode was measured less reliable for it (comment in `supervisor.py`).
- `awaiting_human` is never set True anywhere in the files read.
- Unconfirmed: tests were not run for this document.
