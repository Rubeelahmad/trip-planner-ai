"""Intent routing for free-text WhatsApp messages.

Sits in front of the (expensive) planning graph and decides what a message
is actually asking for. The planner is still the right place for "plan a
trip to Rome" — but "show my trips", "send the PDF again", "cancel my
booking" or "book it" are operations on stored state, and must never be
left to a language model to improvise.

Layers:
1. Deterministic rules (instant, free, auditable) — handle the common cases.
2. An optional model classifier (INTENT_LLM_ENABLED), schema-validated, used
   only when the rules found nothing; any failure or low confidence falls
   back to UNKNOWN, which simply continues to the planner as before.

Risk is part of the result: money-moving or irreversible intents are never
executed from free text. BOOK_TRIP asks for an explicit confirmation tap;
CANCEL_OR_REFUND and PAYMENT_ISSUE go to a human.
"""
import logging
import re
from enum import Enum
from typing import Literal

from pydantic import BaseModel, Field, ValidationError

logger = logging.getLogger("trip_planner.platform.intent_router")


class Intent(str, Enum):
    MY_TRIPS = "my_trips"
    RESEND_ITINERARY = "resend_itinerary"
    VERSION_HISTORY = "version_history"
    HUMAN_HANDOFF = "human_handoff"
    BOOK_TRIP = "book_trip"
    CANCEL_OR_REFUND = "cancel_or_refund"
    PAYMENT_ISSUE = "payment_issue"
    CHANGE_FLIGHT = "change_flight"
    CHANGE_HOTEL = "change_hotel"
    CHANGE_DATES = "change_dates"
    CHANGE_BUDGET = "change_budget"
    CHANGE_TRAVELLERS = "change_travellers"
    NEW_TRIP = "new_trip"
    UNKNOWN = "unknown"


CHANGE_INTENTS = {
    Intent.CHANGE_FLIGHT, Intent.CHANGE_HOTEL, Intent.CHANGE_DATES, Intent.CHANGE_BUDGET, Intent.CHANGE_TRAVELLERS,
}
HIGH_RISK = {Intent.BOOK_TRIP, Intent.CANCEL_OR_REFUND, Intent.PAYMENT_ISSUE}


class RoutedIntent(BaseModel):
    intent: Intent = Intent.UNKNOWN
    confidence: float = Field(default=0.0, ge=0.0, le=1.0)
    risk: Literal["low", "medium", "high"] = "low"
    needs_confirmation: bool = False
    source: Literal["rules", "llm", "none"] = "none"


def _routed(intent: Intent, source: str = "rules", confidence: float = 0.95) -> RoutedIntent:
    risk = "high" if intent in HIGH_RISK else "medium" if intent in CHANGE_INTENTS else "low"
    return RoutedIntent(
        intent=intent, confidence=confidence, risk=risk, source=source,
        needs_confirmation=intent in HIGH_RISK,
    )


_RULES: list[tuple[Intent, re.Pattern]] = [
    # Order matters: the riskiest, most specific intents first.
    (Intent.CANCEL_OR_REFUND, re.compile(r"\b(cancel|cancell?ation|refund|chargeback|money back|reimburse)\b|إلغاء|الغاء|استرداد|استرجاع|رد المبلغ", re.I)),
    (Intent.PAYMENT_ISSUE, re.compile(
        r"\b(payment|paid|charged|card|checkout|transaction)\b.{0,40}\b(failed|fail|problem|issue|declined|not working|twice|double|error)\b"
        r"|\b(failed|declined|double|twice)\b.{0,30}\b(payment|charge|charged)\b", re.I)),
    (Intent.HUMAN_HANDOFF, re.compile(
        r"\b(human|real person|talk to (?:a|an|the|someone)|speak to (?:a|an|the|someone)|call me|"
        r"(?:travel )?agent|consultant|representative)\b|موظف|وكيل سفر|شخص حقيقي|التحدث مع|اتصل بي", re.I)),
    (Intent.VERSION_HISTORY, re.compile(
        r"ماذا تغير|النسخة السابقة|النسخة القديمة|"
        r"\b(what changed|what did (?:i|you) change|previous version|earlier version|older version|version history|"
        r"go back to (?:the )?(?:old|previous|earlier|first)|undo)\b", re.I)),
    (Intent.MY_TRIPS, re.compile(r"رحلاتي|رحلاتي المحفوظة|رحلاتي السابقة|\b(my (?:saved |recent |previous |earlier )?trips?|saved trips?|previous trips?|earlier trips?|all my trips?|trip list)\b", re.I)),
    (Intent.RESEND_ITINERARY, re.compile(
        r"أرسل.{0,12}(الملف|البرنامج|الخطة)|ارسل.{0,12}(الملف|البرنامج|الخطة)|"
        r"\b(send|share|resend|re-send|give|get|download|show)\b.{0,25}\b(pdf|itinerary|document|trip plan)\b.{0,20}\b(again|latest|last|once more)?\b"
        r"|\b(pdf|itinerary)\b.{0,15}\b(again|please|link)\b", re.I)),
    (Intent.BOOK_TRIP, re.compile(
        r"احجزها|احجز الآن|أريد الحجز|ادفع الآن|"
        r"\b(book (?:it|this|that|the trip|now)|pay now|proceed to (?:payment|checkout)|confirm and pay|i(?:'| a)?m ready to (?:book|pay)|let'?s book|take my payment)\b", re.I)),
    (Intent.CHANGE_FLIGHT, re.compile(r"\b(change|different|another|other|swap|cheaper|earlier|later|nonstop|direct)\b.{0,25}\b(flight|flights|airline|fare)\b|\b(flight|flights|airline)\b.{0,25}\b(change|different|cheaper|swap)\b", re.I)),
    (Intent.CHANGE_HOTEL, re.compile(r"\b(change|different|another|other|swap|cheaper|better|nicer|closer)\b.{0,25}\b(hotel|hotels|room|stay|accommodation)\b|\b(hotel|hotels|room)\b.{0,25}\b(change|different|cheaper|swap)\b", re.I)),
    (Intent.CHANGE_DATES, re.compile(r"\b(change|move|shift|push|postpone|reschedule|extend|shorten)\b.{0,25}\b(dates?|days?|return|departure|check-?in|check-?out|nights?)\b", re.I)),
    (Intent.CHANGE_BUDGET, re.compile(r"\b(change|reduce|lower|increase|raise|update|adjust)\b.{0,20}\bbudget\b|\b(too expensive|cheaper overall|reduce the cost)\b", re.I)),
    (Intent.CHANGE_TRAVELLERS, re.compile(r"\b(?:for|add|more|another)\b.{0,12}\b(\d+|one|two|three|four|five|six)\b.{0,12}\b(people|persons|adults?|travell?ers?|kids?|children|infants?)\b", re.I)),
]


_NEW_TRIP_RE = re.compile(
    r"\b(plan|planning|organi[sz]e|arrange|prepare|book me)\b.{0,40}\b(trip|holiday|vacation|getaway|tour)\b"
    r"|\b(trip|holiday|vacation|getaway|weekend)\b.{0,12}\b(to|in)\b", re.I,
)
_EDIT_VERB_RE = re.compile(r"\b(change|swap|instead|update|actually|switch|make it|modify|different|another)\b", re.I)


def classify_rules(text: str) -> RoutedIntent | None:
    """Deterministic first pass. None when no rule applies."""
    stripped = (text or "").strip()
    if not stripped or len(stripped) > 500:
        return None  # an empty or essay-length message is a planning request, not a command
    for intent, pattern in _RULES:
        if pattern.search(stripped):
            # "Plan a trip for 4 people" mentions travellers/dates but is a
            # new request, not an edit — unless it also says it's a change.
            if intent in CHANGE_INTENTS and _NEW_TRIP_RE.search(stripped) and not _EDIT_VERB_RE.search(stripped):
                return _routed(Intent.NEW_TRIP, confidence=0.8)
            return _routed(intent)
    return None


class _LlmChoice(BaseModel):
    intent: Intent
    confidence: float = Field(ge=0.0, le=1.0)


_LLM_PROMPT = """Classify the customer's WhatsApp message for a travel-planning assistant.
Intents: {intents}.
Use new_trip only when they describe a trip to plan. Use unknown when unsure.
Answer ONLY with JSON: {{"intent": "<one of the intents>", "confidence": <0..1>}}."""


async def classify(text: str, llm=None, *, min_confidence: float = 0.75) -> RoutedIntent:
    """Rules first, then the optional model. Never raises."""
    ruled = classify_rules(text)
    if ruled is not None:
        return ruled
    if llm is None:
        return RoutedIntent()
    try:
        from langchain_core.messages import HumanMessage, SystemMessage

        structured = llm.with_structured_output(_LlmChoice)
        choice = await structured.ainvoke([
            SystemMessage(content=_LLM_PROMPT.format(intents=", ".join(i.value for i in Intent))),
            HumanMessage(content=text[:500]),
        ])
        if not isinstance(choice, _LlmChoice):
            choice = _LlmChoice.model_validate(choice)
    except (ValidationError, Exception):  # noqa: BLE001 — a classifier failure must never block a customer
        logger.warning("intent classifier failed; continuing to the planner", exc_info=True)
        return RoutedIntent()
    if choice.confidence < min_confidence or choice.intent == Intent.UNKNOWN:
        return RoutedIntent(confidence=choice.confidence)
    return _routed(choice.intent, source="llm", confidence=choice.confidence)
