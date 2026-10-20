"""Turns an exception into something a traveler can act on, plus a short
correlation id that ties their message to the exact log entry.

A generic "something went wrong" hides whether to wait a minute (the AI
provider is busy), try again (a flight provider hiccup), or give up (a bug
on our side) — and gives support nothing to search for.
"""
import asyncio
import logging
import uuid
from dataclasses import dataclass

logger = logging.getLogger("trip_planner.errors")


@dataclass(frozen=True)
class ErrorInfo:
    code: str
    retryable: bool
    en: str
    ar: str

    def reply(self, lang: str, cid: str) -> str:
        text = self.ar if lang == "ar" else self.en
        return f"{text} (ref {cid})" if self.code == "INTERNAL" else text


_RATE_LIMIT = ErrorInfo(
    "LLM_RATE_LIMIT", True,
    "I'm getting a lot of requests right now, so I couldn't finish that. Your trip details are saved — please send your message again in a minute.",
    "لدي عدد كبير من الطلبات الآن ولم أتمكن من إكمال ذلك. تفاصيل رحلتك محفوظة — يرجى إرسال رسالتك مرة أخرى بعد دقيقة.",
)
_TIMEOUT = ErrorInfo(
    "TIMEOUT", True,
    "That took longer than expected. Your trip details are saved — please try again, or type *menu* to see your options.",
    "استغرق ذلك وقتاً أطول من المتوقع. تفاصيل رحلتك محفوظة — يرجى المحاولة مرة أخرى أو اكتب *menu* لعرض الخيارات.",
)
_PROVIDER = ErrorInfo(
    "PROVIDER_UNAVAILABLE", True,
    "I couldn't reach the flight or hotel provider just now. Your trip details are safe — would you like me to try again? Just reply *retry*, or type *menu*.",
    "تعذر الوصول إلى مزود الرحلات أو الفنادق الآن. تفاصيل رحلتك آمنة — هل تريد أن أحاول مرة أخرى؟",
)
_STATE_RESET = ErrorInfo(
    "STATE_RESET", False,
    "I had to restart our planning session because it got out of sync — your earlier messages are still saved. "
    "Tell me about the trip you'd like to plan and we'll pick up from there. 😊",
    "اضطررت إلى إعادة بدء جلسة التخطيط لأنها فقدت التزامن — رسائلك السابقة محفوظة. أخبرني عن الرحلة التي تريد تخطيطها.",
)
_DATABASE = ErrorInfo(
    "DATABASE", True,
    "I'm having trouble saving your progress right now. Please try again in a moment.",
    "أواجه صعوبة في حفظ تقدمك الآن. يرجى المحاولة بعد قليل.",
)
_INTERNAL = ErrorInfo(
    "INTERNAL", False,
    "Something unexpected happened on my side. Your trip details are saved — please try again, or type *menu* to start from the options.",
    "حدث خطأ غير متوقع من جانبي. تفاصيل رحلتك محفوظة — يرجى المحاولة مرة أخرى أو اكتب *menu*.",
)


def classify(exc: BaseException) -> ErrorInfo:
    names = {c.__name__ for c in type(exc).__mro__}
    module = type(exc).__module__ or ""
    if "RateLimitError" in names:
        return _RATE_LIMIT
    if "InvalidUpdateError" in names:
        return _STATE_RESET
    if isinstance(exc, (asyncio.TimeoutError, TimeoutError)) or names & {"APITimeoutError", "ReadTimeout", "ConnectTimeout", "TimeoutException"}:
        return _TIMEOUT
    if module.startswith(("httpx", "httpcore")) or names & {"HTTPStatusError", "RequestError", "APIConnectionError", "APIStatusError"}:
        return _PROVIDER
    if module.startswith(("asyncpg", "psycopg")):
        return _DATABASE
    return _INTERNAL


def describe(exc: BaseException, lang: str = "en") -> tuple[str, str, ErrorInfo]:
    """(customer message, correlation id, info). Logs the failure with the id."""
    info = classify(exc)
    cid = uuid.uuid4().hex[:8].upper()
    logger.error("failure cid=%s code=%s type=%s", cid, info.code, type(exc).__name__, exc_info=exc)
    return info.reply(lang, cid), cid, info
