"""Chat-model factory.

Defaults to Groq's free tier (fast, genuinely free for moderate volume,
and strong enough for tool-use/routing/extraction). Set LLM_PROVIDER=openai
(+ OPENAI_API_KEY) to swap providers without touching any agent code,
since every node only depends on the `.ainvoke`/`.bind_tools`/
`.with_structured_output` interface returned here.

When BOTH GROQ_API_KEY and OPENAI_API_KEY are set, get_llm() returns a
_FallbackChatModel instead of a single provider: every call tries the
configured primary provider (LLM_PROVIDER) first and only reaches for the
paid one on an actual rate-limit error from the free one — so normal
operation costs nothing extra, and a Groq rate-limit mid-production
degrades to "a bit more expensive for a minute" instead of a failed turn.
Set LLM_FALLBACK_ENABLED=false to disable this and hard-fail instead (e.g.
if you deliberately don't want to risk incurring any OpenAI cost).
"""
import logging
import re
import time
from functools import lru_cache

from langchain_core.language_models import BaseChatModel

from app.config import settings

logger = logging.getLogger("trip_planner.llm")


class LLMNotConfigured(RuntimeError):
    pass


def _model_for(provider: str) -> str:
    if settings.llm_model:
        return settings.llm_model
    return "openai/gpt-oss-120b" if provider == "groq" else "gpt-4o-mini"


def _build_model(provider: str, temperature: float) -> BaseChatModel:
    if provider == "groq":
        from langchain_groq import ChatGroq

        return ChatGroq(api_key=settings.groq_api_key, model=_model_for("groq"), temperature=temperature)
    from langchain_openai import ChatOpenAI

    return ChatOpenAI(api_key=settings.openai_api_key, model=_model_for("openai"), temperature=temperature)


# Process-local — which provider recently rate-limited, and until when to
# skip straight past it rather than re-trying (and losing a few hundred ms
# to another 429) before its per-minute window has had a chance to reset.
_rate_limited_until: dict[str, float] = {}
# Only used when the error response doesn't tell us the real reset time
# (see _cooldown_seconds below) — a conservative guess, not the normal case.
_RATE_LIMIT_FALLBACK_COOLDOWN_SECONDS = 60

_DURATION_RE = re.compile(r"(?:(\d+)h)?(?:(\d+)m)?(?:(\d+(?:\.\d+)?)s)?(?:(\d+)ms)?$")


def _parse_duration_header(value: str) -> float | None:
    """Groq/OpenAI's own rate-limit headers (`x-ratelimit-reset-tokens` /
    `-requests`) spell out exactly how long until that specific bucket
    refills — e.g. "2m52.8s" or "577ms" — far more precise than a blind
    guess, since the real wait ranges from under a second (barely over
    the limit) to minutes (truly exhausted). Returns None for a value
    that doesn't match this format at all, so the caller can fall through
    to retry-after or the flat guess."""
    match = _DURATION_RE.match(value.strip())
    if not match or not any(match.groups()):
        return None
    hours, minutes, seconds, millis = match.groups()
    return (
        (float(hours) if hours else 0.0) * 3600
        + (float(minutes) if minutes else 0.0) * 60
        + (float(seconds) if seconds else 0.0)
        + (float(millis) if millis else 0.0) / 1000
    )


def _cooldown_seconds(exc: Exception) -> float:
    """Reads the real wait time off the 429 response when it's there —
    `Retry-After` first (the HTTP-standard header), then Groq/OpenAI's own
    reset-time headers — and only falls back to a flat guess if neither is
    present or parseable."""
    headers = getattr(getattr(exc, "response", None), "headers", None)
    if headers:
        retry_after = headers.get("retry-after")
        if retry_after is not None:
            try:
                return _clamp(float(retry_after))
            except ValueError:
                pass
        for key in ("x-ratelimit-reset-tokens", "x-ratelimit-reset-requests"):
            parsed = _parse_duration_header(headers.get(key, ""))
            if parsed is not None:
                return _clamp(parsed)
    return _RATE_LIMIT_FALLBACK_COOLDOWN_SECONDS


def _clamp(seconds: float) -> float:
    # A near-zero reset (we were barely over the limit) isn't worth
    # retrying the same provider for — still costs a cooldown so the next
    # call doesn't immediately re-hit the same 429. A multi-minute reset
    # (daily/hourly cap, not a per-minute bucket) is capped so one unlucky
    # header value can't strand a provider for an unreasonable stretch.
    return min(max(seconds, 1.0), 300.0)


def _provider_on_cooldown(name: str) -> bool:
    return time.monotonic() < _rate_limited_until.get(name, 0.0)


def _mark_rate_limited(name: str, exc: Exception) -> None:
    wait = _cooldown_seconds(exc)
    _rate_limited_until[name] = time.monotonic() + wait
    logger.info("%s rate-limited — cooling down for %.1fs before retrying it", name, wait)


def _is_rate_limit(exc: BaseException) -> bool:
    if getattr(exc, "status_code", None) == 429:
        return True
    return any(c.__name__ == "RateLimitError" for c in type(exc).__mro__)


class _ChainChatModel:
    """An ordered list of equivalent chat models (different models of one
    provider, and/or a second provider). Every call goes to the first
    candidate that isn't cooling down after a rate limit; on a 429 the call
    moves to the next. If all are limited it waits (up to
    LLM_RATE_LIMIT_MAX_WAIT_SECONDS) for the soonest to refill and retries
    once, so a burst slows down instead of failing.

    Only the three methods this codebase's nodes call are proxied: ainvoke,
    bind_tools, with_structured_output — the latter two return another chain
    over each candidate's equivalently configured result."""

    def __init__(self, candidates: list[tuple[BaseChatModel, str]]):
        self._candidates = candidates

    async def _call(self, method_name: str, *args, **kwargs):
        import asyncio

        last_exc: Exception | None = None
        for attempt in (1, 2):
            available = [(m, n) for m, n in self._candidates if not _provider_on_cooldown(n)]
            for model, name in available:
                try:
                    return await getattr(model, method_name)(*args, **kwargs)
                except Exception as exc:  # noqa: BLE001
                    if not _is_rate_limit(exc):
                        raise
                    logger.warning("%s rate-limited — trying the next configured model", name)
                    _mark_rate_limited(name, exc)
                    last_exc = exc
            if attempt == 2:
                break
            # Everything is limited right now: wait for the soonest refill.
            soonest = min((_rate_limited_until.get(n, 0.0) - time.monotonic() for _m, n in self._candidates), default=0.0)
            if soonest <= 0 or soonest > settings.llm_rate_limit_max_wait_seconds:
                break
            logger.info("all models rate-limited — waiting %.1fs for the first to refill", soonest)
            await asyncio.sleep(soonest + 0.25)
        if last_exc is not None:
            raise last_exc
        raise LLMNotConfigured("no chat model is available")

    async def ainvoke(self, *args, **kwargs):
        return await self._call("ainvoke", *args, **kwargs)

    def bind_tools(self, *args, **kwargs):
        return _ChainChatModel([(m.bind_tools(*args, **kwargs), n) for m, n in self._candidates])

    def with_structured_output(self, *args, **kwargs):
        return _ChainChatModel([(m.with_structured_output(*args, **kwargs), n) for m, n in self._candidates])


_FallbackChatModel = _ChainChatModel  # older name, kept for any caller/test that imports it


def _fallback_model_names(provider: str) -> list[str]:
    primary = _model_for(provider)
    names = [n.strip() for n in settings.llm_fallback_models.split(",") if n.strip()]
    return [n for n in dict.fromkeys(names) if n != primary] if provider == "groq" else []


def _build_named(provider: str, model: str, temperature: float) -> BaseChatModel:
    from langchain_groq import ChatGroq

    return ChatGroq(api_key=settings.groq_api_key, model=model, temperature=temperature)


@lru_cache
def get_llm(temperature: float | None = None) -> BaseChatModel:
    temp = settings.llm_temperature if temperature is None else temperature
    provider = settings.llm_provider.lower()

    if provider == "groq" and not settings.groq_api_key and settings.openai_api_key:
        provider = "openai"
    elif provider == "openai" and not settings.openai_api_key and settings.groq_api_key:
        provider = "groq"

    if provider not in ("groq", "openai"):
        raise LLMNotConfigured(f"Unknown LLM_PROVIDER: {settings.llm_provider!r}")
    if provider == "groq" and not settings.groq_api_key:
        raise LLMNotConfigured(
            "GROQ_API_KEY is not set. Get a free key at https://console.groq.com/keys "
            "and set it in .env (or set LLM_PROVIDER=openai + OPENAI_API_KEY)."
        )
    if provider == "openai" and not settings.openai_api_key:
        raise LLMNotConfigured(
            "OPENAI_API_KEY is not set. Set it in .env, or set "
            "LLM_PROVIDER=groq + GROQ_API_KEY for a free alternative."
        )

    candidates: list[tuple[BaseChatModel, str]] = [(_build_model(provider, temp), f"{provider}:{_model_for(provider)}")]
    if settings.llm_fallback_enabled:
        if provider == "groq" and settings.groq_api_key:
            for model in _fallback_model_names("groq"):
                candidates.append((_build_named("groq", model, temp), f"groq:{model}"))
        if settings.groq_api_key and settings.openai_api_key:
            secondary = "openai" if provider == "groq" else "groq"
            candidates.append((_build_model(secondary, temp), f"{secondary}:{_model_for(secondary)}"))
    return candidates[0][0] if len(candidates) == 1 else _ChainChatModel(candidates)
