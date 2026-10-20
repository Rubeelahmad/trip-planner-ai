"""Human-in-the-loop node: pauses the graph when required trip details are
missing and asks the user directly, resuming once they reply."""
import logging
import re

from langchain_core.messages import HumanMessage, SystemMessage
from langgraph.types import Command, interrupt

from app.agents.state import AgentState

logger = logging.getLogger("trip_planner.clarify")

_FIELD_PROMPTS = {
    "en": {
        "destination": "where you'd like to go",
        "travel dates or trip length": "your travel dates (or how many days)",
        "departure city": "which city you'll be flying from",
        "departure date": "the day you'd like to leave",
        "trip length or return date": "how many days you'll be away (or your return date)",
    },
    "ar": {
        "destination": "إلى أين تودّ الذهاب",
        "travel dates or trip length": "تواريخ سفرك (أو عدد الأيام)",
        "departure city": "من أي مدينة ستسافر",
        "departure date": "اليوم الذي تود المغادرة فيه",
        "trip length or return date": "كم يوماً ستغيب (أو تاريخ العودة)",
    },
}

# A bare "hi"/"hello" (nothing else — no destination, no dates, no domain
# word) has zero travel signal to build a "could you tell me X" question
# around, and jumping straight to "tell me your travel dates" reads as
# robotic rather than a human greeting back. Matched against the WHOLE
# message (anchored), so "hi, can you help me travel somewhere" — which
# does carry intent — still falls through to the normal field-listing
# question below.
_BARE_GREETING_RE = re.compile(
    r"^\s*(hi+|hello+|hey+|yo|hiya|howdy|sup|good\s*(morning|afternoon|evening)"
    r"|مرحبا|مرحباً|اهلا|أهلا|اهلين|أهلين|السلام عليكم|هاي|هلا)[\s!.,،]*$",
    re.IGNORECASE,
)
_GREETING_RESPONSE = {
    "en": (
        "Hi there! I'm your AI trip planner — happy to help. Would you like me to "
        "plan a full trip, search flights, or search hotels? Just tell me a bit more "
        "(e.g. \"plan a trip to Rome\" or \"find flights to Tokyo\") and I'll take it from there."
    ),
    "ar": (
        "مرحبًا! أنا مخطط رحلاتك بالذكاء الاصطناعي — يسعدني مساعدتك. هل تود أن أخطط "
        "لرحلة كاملة، أم أبحث عن رحلات جوية، أم أبحث عن فنادق؟ أخبرني بمزيد من التفاصيل "
        "(مثل \"خطط لي رحلة إلى روما\" أو \"ابحث عن رحلات إلى طوكيو\") وسأتابع من هناك."
    ),
}


def _latest_human_text(messages) -> str:
    for msg in reversed(messages):
        if isinstance(msg, HumanMessage):
            return msg.content if isinstance(msg.content, str) else ""
    return ""


def _question_for(missing_fields: list[str], language: str) -> str:
    """The deterministic fallback — exact same wording every time for a
    given missing-fields combination. Used only when the LLM-generated
    version below fails (rate limit, timeout, empty response); never the
    primary path anymore, since always asking this made the AI feel
    scripted/hardcoded no matter what the traveler actually said."""
    prompts = _FIELD_PROMPTS.get(language, _FIELD_PROMPTS["en"])
    phrases = [prompts.get(f, f) for f in missing_fields]
    and_word = "و" if language == "ar" else " and "
    joined = phrases[0] if len(phrases) == 1 else ", ".join(phrases[:-1]) + and_word + phrases[-1]
    if language == "ar":
        return f"يسعدني مساعدتك في تخطيط هذه الرحلة — هل يمكنك إخباري بـ{joined}؟"
    return f"I'd love to help plan this trip — could you tell me {joined}?"


_LANGUAGE_NAMES = {"en": "English", "ar": "Arabic"}

_GREETING_RULE = (
    "- Their latest message is just a bare greeting with no trip details at all: welcome them and ask "
    "what they'd like help with — planning a full trip, searching flights, or searching hotels — with one "
    "or two concrete examples (e.g. \"plan a trip to Rome\" or \"find flights to Tokyo\").\n"
)
_ASK_RULE = (
    "- Naturally ask for exactly the missing information listed above — specific and conversational, "
    "not a recitation of a form. Vary your phrasing. Do NOT greet them or offer a menu of what you can do; "
    "they are already in the middle of planning.\n"
)

_CLARIFY_SYSTEM_TEMPLATE = """You are a friendly AI trip-planning assistant \
chatting with a traveler over chat/WhatsApp.

Trip details already known (JSON, may be empty): {trip_request}
Still missing before planning can start: {missing_summary}
The traveler's latest message: {latest_text}

Write ONE short, warm, natural reply (1-2 sentences, no more):
{style_rule}- Never ask about something already known, and never invent trip details \
that aren't in the JSON above.
- Write entirely in {language_name}.
- Reply with ONLY the message to send — no preamble, no quotation marks."""


async def _generate_question(
    missing_fields: list[str], language: str, trip_request: dict, latest_text: str
) -> str | None:
    """Best-effort: returns None on any failure so the caller falls back to
    the deterministic template rather than ever blocking the conversation
    on this. Short max length is a safety net against the model rambling
    past the "1-2 sentences" instruction."""
    try:
        from app.llm import get_llm

        prompts = _FIELD_PROMPTS.get(language, _FIELD_PROMPTS["en"])
        missing_summary = ", ".join(prompts.get(f, f) for f in missing_fields) or "nothing — just confirm and proceed"
        prompt = _CLARIFY_SYSTEM_TEMPLATE.format(
            trip_request=trip_request or {},
            missing_summary=missing_summary,
            latest_text=latest_text or "(start of conversation)",
            language_name=_LANGUAGE_NAMES.get(language, "English"),
            style_rule=_GREETING_RULE if _BARE_GREETING_RE.match(latest_text or "") else _ASK_RULE,
        )
        llm = get_llm(temperature=0.7)
        response = await llm.ainvoke([SystemMessage(content=prompt)])
        text = response.content if isinstance(response.content, str) else str(response.content)
        text = text.strip().strip('"')
        return text[:400] if text else None
    except Exception:  # noqa: BLE001 — a flaky LLM call must never block the clarify step
        logger.warning("LLM clarify-question generation failed, using template fallback", exc_info=True)
        return None


async def clarify_missing_info(state: AgentState) -> Command:
    missing = state.get("missing_fields", [])
    language = state.get("language", "en")
    latest_text = _latest_human_text(state["messages"])

    question = await _generate_question(missing, language, state.get("trip_request", {}), latest_text)
    if question is None:
        # Deterministic fallback — same templates as before this node had
        # an LLM in the loop at all.
        if "destination" in missing and _BARE_GREETING_RE.match(latest_text):
            question = _GREETING_RESPONSE.get(language, _GREETING_RESPONSE["en"])
        else:
            question = _question_for(missing, language)

    resume_value = interrupt(
        {
            "type": "clarification",
            "missing_fields": missing,
            "question": question,
            "trip_request": state.get("trip_request", {}),
        }
    )

    if isinstance(resume_value, dict):
        answer_text = resume_value.get("answer", "")
    else:
        answer_text = str(resume_value)

    return Command(
        goto="extract_details",
        update={"messages": [HumanMessage(content=answer_text)]},
    )
