"""Human-in-the-loop node: pauses the graph when required trip details are
missing and asks the user directly, resuming once they reply."""
import re

from langchain_core.messages import HumanMessage
from langgraph.types import Command, interrupt

from app.agents.state import AgentState

_FIELD_PROMPTS = {
    "en": {
        "destination": "where you'd like to go",
        "travel dates or trip length": "your travel dates (or how many days)",
    },
    "ar": {
        "destination": "إلى أين تودّ الذهاب",
        "travel dates or trip length": "تواريخ سفرك (أو عدد الأيام)",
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
    prompts = _FIELD_PROMPTS.get(language, _FIELD_PROMPTS["en"])
    phrases = [prompts.get(f, f) for f in missing_fields]
    and_word = "و" if language == "ar" else " and "
    joined = phrases[0] if len(phrases) == 1 else ", ".join(phrases[:-1]) + and_word + phrases[-1]
    if language == "ar":
        return f"يسعدني مساعدتك في تخطيط هذه الرحلة — هل يمكنك إخباري بـ{joined}؟"
    return f"I'd love to help plan this trip — could you tell me {joined}?"


async def clarify_missing_info(state: AgentState) -> Command:
    missing = state.get("missing_fields", [])
    language = state.get("language", "en")
    latest_text = _latest_human_text(state["messages"])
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
