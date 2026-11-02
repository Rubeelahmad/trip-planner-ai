"""Extraction node: turns the free-text conversation into a structured
`TripDetails` object, merging with whatever was already known from earlier
turns in this thread."""
import logging
import re
import unicodedata
from datetime import datetime, timezone

from langchain_core.messages import HumanMessage, SystemMessage
from langgraph.types import Command
from pydantic import BaseModel, Field

from app.agents.dates import resolve_dates
from app.agents.llm_utils import ainvoke_structured_with_retry
from app.agents.state import AgentState, TripDetails
from app.config import settings
from app.llm import get_llm

logger = logging.getLogger("trip_planner.extractor")

_SYSTEM_TEMPLATE = """You extract structured trip-planning details from a \
conversation between a user and a travel-planning assistant. Today's date is \
{today}.

Currently known trip details (JSON): {known}

Read the conversation and output the FULL updated set of trip details:
- Keep any previously known field the user hasn't contradicted.
- Fill in or overwrite fields mentioned anywhere in the conversation, \
especially the latest message.
- Resolve relative dates/durations against today's date where possible \
(e.g. "next month for a week" -> concrete start_date + duration_days).
- Only set a field if you're reasonably confident; otherwise leave it null \
— including `adults`: leave it null if the traveler count wasn't mentioned \
in this conversation, don't guess a default.
{asked}"""


class ExtractedTripDetails(BaseModel):
    """What the LLM extracts from raw text: every field nullable, since
    "not mentioned this turn" (None) must stay distinguishable from "the
    user said 1 adult" (1) so `_merge` doesn't clobber previously-known
    values with the model's own field defaults. `dates_assumed` is
    deliberately absent — it's a system-computed flag from
    `resolve_dates`, never something to extract from user text."""

    origin: str | None = None
    destination: str | None = None
    destination_quote: str | None = Field(
        None,
        description="The exact words, copied verbatim from the TRAVELER's own messages, that name the destination place. "
        "null unless the traveler named a place (a trip style such as 'honeymoon' is not a place).",
    )
    start_date: str | None = None
    end_date: str | None = None
    duration_days: int | None = None
    adults: int | None = Field(None, description="Number of travelers, only if explicitly mentioned")
    budget: float | None = None
    home_currency: str | None = None
    preferences: str | None = None


def _merge(prior: TripDetails, extracted: ExtractedTripDetails) -> TripDetails:
    merged = prior.model_copy()
    for field in ExtractedTripDetails.model_fields:
        if field not in TripDetails.model_fields:
            continue                      # extraction-only helper fields (destination_quote)
        new_value = getattr(extracted, field)
        if new_value is not None and new_value != "":
            setattr(merged, field, new_value)
    return merged


# --- grounding: the model may only use what the traveler actually said ----------------------------------
# A small model asked for "the trip details" will happily fill a destination from a style word ("honeymoon" -> Maldives) or
# invent a trip length. These checks run in code, after the model, so a hallucinated place or date can never reach the
# searches: the destination must be quoted from the traveler's own words, and dates need a date-like word to exist at all.

_COMBINING = re.compile("[̀-ًͯ-ٰٟ]")      # Latin accents and Arabic diacritics
_LATIN_LETTER = re.compile(r"[a-z]")
_ARABIC_LETTER = re.compile("[؀-ۿ]")
_NOT_A_PLACE = {
    # trip styles, occasions and filler: never a destination on their own
    "honeymoon", "family", "corporate", "group", "solo", "friends", "luxury", "adventure", "beach", "city", "trip", "holiday",
    "holidays", "vacation", "getaway", "retreat", "tour", "travel", "somewhere", "anywhere", "abroad", "weekend", "romantic",
    "budget", "backpacking", "a", "an", "the", "for", "to", "in", "of", "my", "our", "plan", "me", "us",
    "شهر", "عسل", "عائلية", "عائلة", "رحلة", "اجازة", "إجازة", "عطلة", "مغامرات", "فاخرة", "مكان", "اي", "أي",
}
_DATE_CUE = re.compile(
    # real date shapes only: a bare digit ("5-star", "for 2") is not a date. Unit words ("7-day", "two weeks") are matched below.
    r"\b\d{1,2}\s*[/.\-]\s*\d{1,2}\b|\b\d{1,2}(?:st|nd|rd|th)\b|\b(?:19|20)\d{2}\b|[٠-٩]{1,2}\s*[/.\-]\s*[٠-٩]{1,2}"
    r"|\b(?:january|february|march|april|may|june|july|august|september|october|november|december"
    r"|jan|feb|mar|apr|jun|jul|aug|sep|sept|oct|nov|dec"
    r"|monday|tuesday|wednesday|thursday|friday|saturday|sunday"
    r"|day|days|night|nights|week|weeks|weekend|weekends|month|months|year|tomorrow|tonight|today|next"
    r"|christmas|easter|ramadan|eid|summer|winter|spring|autumn|fall)\b"
    r"|يوم|أيام|ايام|ليلة|ليالي|ليال|أسبوع|اسبوع|الأسبوع|شهر(?!\s*عسل)|غدا|غدًا|بكرة|اليوم|رمضان|عيد|صيف|شتاء|ربيع|خريف"
    r"|يناير|فبراير|مارس|أبريل|ابريل|مايو|يونيو|يوليو|أغسطس|اغسطس|سبتمبر|أكتوبر|اكتوبر|نوفمبر|ديسمبر",
    re.I,
)


def _norm(text: str) -> str:
    """Case-folded, accent- and punctuation-free text, so "São Paulo" matches "sao paulo" and Arabic diacritics never matter."""
    text = _COMBINING.sub("", unicodedata.normalize("NFKD", text.casefold()))
    return re.sub(r"\s+", " ", re.sub(r"[^\w\s]", " ", text)).strip()


def _tokens(norm: str) -> list[str]:
    return [t for t in norm.split() if len(t) >= 3]


def _is_latin(norm: str) -> bool:
    return bool(_LATIN_LETTER.search(norm)) and not _ARABIC_LETTER.search(norm)


def _typed_as_proper_noun(quote: str | None, human_text: str) -> bool:
    """True when the traveler wrote the quoted name capitalised ("Tokyo"), as opposed to a lower-case common word."""
    wanted = (quote or "").strip()
    match = re.search(re.escape(wanted), human_text, re.I) if wanted else None
    return bool(match and match.group(0)[:1].isupper())


def _grounded_destination(destination: str | None, quote: str | None, human_text: str) -> bool:
    """True only when `destination` is something the traveler actually wrote. The model must quote the traveler's words naming
    it; the quote must be present in what they wrote and be more than a trip-style word. With no quote, the destination itself
    must appear in their words (it cannot, for a translated Arabic place name, so Arabic needs the quote)."""
    if not destination or not destination.strip():
        return False
    text = _norm(human_text)
    q = _norm(quote or "")
    if q:
        if q not in text or all(t in _NOT_A_PLACE for t in q.split()):
            return False
        d = _norm(destination)
        if _is_latin(q) and _is_latin(d):
            # The reported destination must be, or contain, what they quoted ("Tokyo" -> "Tokyo, Japan"). A model that turns
            # the quoted city into its country is still fine when the traveler typed the name as a proper noun ("Tokyo").
            return any(t in q for t in _tokens(d)) or any(t in d for t in _tokens(q)) or _typed_as_proper_noun(quote, human_text)
        return True
    return any(t in text for t in _tokens(_norm(destination)))


def _ground_extraction(extracted: ExtractedTripDetails, human_text: str) -> tuple[ExtractedTripDetails, list[str]]:
    """The extraction with anything the traveler did not actually say removed, plus what was removed (for the log)."""
    out = extracted.model_copy()
    dropped: list[str] = []
    if out.destination and not _grounded_destination(out.destination, out.destination_quote, human_text):
        dropped.append(f"destination={out.destination!r}")
        out.destination = None
    out.destination_quote = None
    if (out.start_date or out.end_date or out.duration_days) and not _DATE_CUE.search(human_text):
        dropped.append("dates/trip length")
        out.start_date = out.end_date = out.duration_days = None
    return out, dropped


def _destination_changed(prior: TripDetails, merged: TripDetails) -> bool:
    """True only for a genuine pivot to a different destination (both known,
    both different) — not for a first-time fill-in."""
    if not prior.destination or not merged.destination:
        return False
    return prior.destination.strip().lower() != merged.destination.strip().lower()


def _dates_changed(prior: TripDetails, merged: TripDetails) -> bool:
    """True only if a start/end date or duration actually differs from a
    previously-known value (not a first-time fill-in) — same reasoning as
    _destination_changed. A genuine date change invalidates weather,
    flights, and hotels just as much as a destination pivot does (all
    three are date-dependent searches), so it gets the same full reset."""
    if prior.start_date and merged.start_date and prior.start_date != merged.start_date:
        return True
    if prior.end_date and merged.end_date and prior.end_date != merged.end_date:
        return True
    if prior.duration_days and merged.duration_days and prior.duration_days != merged.duration_days:
        return True
    return False


_FLIGHT_WORDS = re.compile(r"\b(flight|flights|fly|airfare|airline)\b", re.I)
_HOTEL_WORDS = re.compile(r"\b(hotel|hotels|stay|accommodation|room|resort)\b", re.I)
# Deliberately a broad, imprecise heuristic rather than a second LLM call:
# it can occasionally re-search a domain the user didn't strictly ask about
# (e.g. "the hotel's great but the flight is too expensive" mentions both
# domain words, so both get re-searched even though only the flight was in
# question) — an acceptable tradeoff, since the failure mode is "one extra
# search," not "silently does nothing," which is the bug this fixes.
_CHANGE_WORDS = re.compile(
    r"\b(cheap|cheaper|cheapest|expensive|budget|different|another|other|change|swap|"
    r"alternative|instead|redo|re-?search|update|upgrade|downgrade|better)\b",
    re.I,
)


def _latest_human_text(messages) -> str:
    for msg in reversed(messages):
        if isinstance(msg, HumanMessage):
            return msg.content if isinstance(msg.content, str) else ""
    return ""


def _all_human_text(messages) -> str:
    return " ".join(
        msg.content for msg in messages if isinstance(msg, HumanMessage) and isinstance(msg.content, str)
    )


# Flights and hotels are BOTH offered for every trip — a traveler who only
# mentions "5-star hotels" still gets the flight step, and one who only
# mentions a flight still gets the hotel step; each step has an explicit
# "skip" so nobody is forced to pick. A domain is left out only when the
# traveler explicitly says they don't want it ("no flights needed", "I
# already booked my hotel", "without a hotel").
_NO_FLIGHT_RE = re.compile(
    r"\b(?:no|without|skip|not need(?:ed)?|don'?t need|do not need|don'?t want|do not want|already (?:have|booked|got|sorted|bought)|have my own|own)\b[^.;!?,\n]{0,30}\b(?:flights?|airfare|plane tickets?|air tickets?)\b"
    r"|\b(?:flights?|airfare|plane tickets?)\b[^.;!?,\n]{0,25}\b(?:not needed|not required|unnecessary|already (?:booked|sorted|bought))\b",
    re.I,
)
_NO_HOTEL_RE = re.compile(
    r"\b(?:no|without|skip|not need(?:ed)?|don'?t need|do not need|don'?t want|do not want|already (?:have|booked|got|sorted)|have my own|own)\b[^.;!?,\n]{0,30}\b(?:hotels?|accommodation|lodging)\b"
    r"|\b(?:hotels?|accommodation|lodging)\b[^.;!?,\n]{0,25}\b(?:not needed|not required|unnecessary|already (?:booked|sorted))\b"
    r"|\b(?:staying|stay) with (?:friends|family|relatives)\b",
    re.I,
)


_ADD_RE = re.compile(r"\b(add|also|include|yes|too|as well|show|find|search|need|want|book)\b", re.I)


def _domain_scope_from_text(text: str) -> tuple[bool, bool]:
    """(wants_flights, wants_hotels): True for both unless the text
    explicitly opts one out. Opting out of both leaves both on — there
    would be nothing left to plan around."""
    wants_flights = not _NO_FLIGHT_RE.search(text)
    wants_hotels = not _NO_HOTEL_RE.search(text)
    if not wants_flights and not wants_hotels:
        return True, True
    return wants_flights, wants_hotels


def _domain_scope(messages) -> tuple[bool, bool]:
    """(wants_flights, wants_hotels) — recomputed from the conversation's
    own wording every turn (see TripDetails.wants_flights' docstring).
    Both are True by default; a domain turns False only when the traveler
    explicitly opts out of it (see _domain_scope_from_text). Because it
    scans the whole thread, an explicit opt-out stays in force for later
    turns of the same trip.

    Scans the WHOLE thread's human messages, not just the latest one —
    deliberately, so "show me hotels" then later "what about flights"
    (same trip, two turns) correctly widens to both. The caller resets
    this to just the newest message on a genuine destination/date pivot
    (see extract_details) so an earlier, unrelated trip's wording in the
    same thread ("find me hotels in rome") doesn't leak into and narrow a
    completely different later trip ("plan a trip to Muscat, Oman")."""
    wants_flights = wants_hotels = True
    for msg in messages:
        if not (isinstance(msg, HumanMessage) and isinstance(msg.content, str)):
            continue
        text = msg.content
        if _NO_FLIGHT_RE.search(text):
            wants_flights = False
        elif not wants_flights and _FLIGHT_WORDS.search(text) and _ADD_RE.search(text):
            wants_flights = True  # "yes, also find flights" after an opt-out
        if _NO_HOTEL_RE.search(text):
            wants_hotels = False
        elif not wants_hotels and _HOTEL_WORDS.search(text) and _ADD_RE.search(text):
            wants_hotels = True
    if not wants_flights and not wants_hotels:
        return True, True
    return wants_flights, wants_hotels


def _wants_fresh_worker(text: str, domain_re: re.Pattern) -> bool:
    return bool(domain_re.search(text) and _CHANGE_WORDS.search(text))


async def extract_details(state: AgentState) -> Command:
    llm = get_llm()
    # method="json_schema" (native structured-output / response_format mode)
    # rather than the with_structured_output default of tool-call-forcing —
    # some models (notably Groq's gpt-oss family) will just answer in plain
    # text instead of calling a forced tool, which errors instead of
    # extracting anything. json_schema mode doesn't have that failure mode.
    structured_llm = llm.with_structured_output(ExtractedTripDetails, method="json_schema")

    prior = TripDetails(**(state.get("trip_request") or {}))
    today = datetime.now(timezone.utc).strftime("%Y-%m-%d")
    asked = state.get("missing_fields") or []
    asked_note = (
        "- The assistant's last message asked the traveler for: " + ", ".join(asked) + ". A short reply "
        "(a bare city, a date, a number of days) answers THAT question — a bare city name given for "
        "'departure city' is the ORIGIN, never the destination. Never replace a destination that is "
        "already known unless the traveler clearly says they want to go somewhere else.\n"
        if asked else ""
    )
    system = SystemMessage(
        content=_SYSTEM_TEMPLATE.format(today=today, known=prior.model_dump_json(), asked=asked_note)
    )

    try:
        extracted = await ainvoke_structured_with_retry(structured_llm, [system, *state["messages"][-settings.llm_history_messages:]])
    except Exception:  # noqa: BLE001 - never let extraction crash the turn
        logger.exception("trip-detail extraction failed after retry, treating as nothing extracted")
        extracted = ExtractedTripDetails()

    extracted, dropped = _ground_extraction(extracted, _all_human_text(state["messages"]))
    if dropped:
        logger.info("extractor ignored details the traveler never gave: %s", ", ".join(dropped))
    merged = _merge(prior, extracted)

    if extracted.origin:
        # The traveler (or an earlier auto-fill) genuinely stated an origin
        # this turn — no longer just a guess.
        merged.origin_auto_detected = False
    elif not merged.origin and state.get("client_location_hint") and not state.get("strict_inputs"):
        # Never asked for — filled in silently from their IP so the
        # traveler is never interrupted with "where are you flying from?"
        # when they didn't mention it. Surfaced to the UI via
        # `origin_auto_detected` so the itinerary can label it rather than
        # presenting a guess as something the traveler said.
        merged.origin = state["client_location_hint"]
        merged.origin_auto_detected = True

    strict = bool(state.get("strict_inputs"))
    missing = merged.missing_required_fields(
        strict=strict, wants_flights=_domain_scope(state["messages"])[0] if strict else True,
    )

    if missing:
        return Command(
            goto="clarify",
            update={"trip_request": merged.model_dump(), "missing_fields": missing},
        )

    merged = resolve_dates(merged)
    destination_pivot = _destination_changed(prior, merged)
    pivoted = destination_pivot or _dates_changed(prior, merged)
    merged.wants_flights, merged.wants_hotels = (
        # Re-anchor scope to just this turn's own wording ONLY on a genuine
        # destination pivot — an earlier, unrelated trip's "find me hotels
        # in rome" must not narrow a later, different "plan a trip to
        # Muscat, Oman" just because they're in the same thread. Deliberately
        # NOT keyed off _dates_changed too: re-extracting the same trip's
        # dates on every turn can shift by a day/duration purely from LLM
        # non-determinism (see the regression this caused — "add a flight"
        # on an already-hotel-selected trip spuriously looked like a dates
        # pivot, which narrowed scope down to just "flight" from that one
        # revise message and permanently locked hotels_agent out of scope).
        # A same-destination trip's scope should stay cumulative regardless
        # of a same-trip date wobble.
        _domain_scope_from_text(_latest_human_text(state["messages"]))
        if destination_pivot
        else _domain_scope(state["messages"])
    )
    update: dict = {"trip_request": merged.model_dump(), "missing_fields": []}

    if pivoted:
        # The user pivoted to a different trip, or changed the dates —
        # either way, any previously gathered weather/flights/hotels/
        # itinerary data described the old trip and would otherwise be
        # silently reused. Reset the gathering/drafting cycle; trip_request
        # (and the conversation history) still carries forward.
        update.update(
            {
                "completed_agents": [],
                "geocode_result": None,
                "weather_result": None,
                "flights_result": None,
                "hotels_result": None,
                "selected_flight": None,
                "selected_hotel": None,
                "itinerary_draft": None,
                "guardrail_notes": [],
                "output_retries": 0,
                "supervisor_hops": 0,
            }
        )
    else:
        # No date/destination pivot — but the user might still be asking
        # for different flight/hotel options within the same trip (e.g.
        # "show me a cheaper hotel" during a revise). supervisor.py has a
        # hard guard against ever re-selecting an already-completed
        # worker, so clearing just that worker's completed-agent entry
        # (and its stale result/selection) is what actually makes that
        # request possible instead of silently doing nothing.
        latest_text = _latest_human_text(state["messages"])
        workers_to_redo = set()
        if _wants_fresh_worker(latest_text, _FLIGHT_WORDS):
            workers_to_redo.add("flights_agent")
        if _wants_fresh_worker(latest_text, _HOTEL_WORDS):
            workers_to_redo.add("hotels_agent")

        if workers_to_redo:
            update["completed_agents"] = [
                a for a in state.get("completed_agents", []) if a not in workers_to_redo
            ]
            update["itinerary_draft"] = None
            update["supervisor_hops"] = 0
            update["output_retries"] = 0
            if "flights_agent" in workers_to_redo:
                update["flights_result"] = None
                update["selected_flight"] = None
            if "hotels_agent" in workers_to_redo:
                update["hotels_result"] = None
                update["selected_hotel"] = None

    return Command(goto="supervisor", update=update)
