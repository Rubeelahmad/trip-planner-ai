"""Model fallback chain: rate limits move to the next model, a fully limited
chain waits for a refill instead of failing, other errors are never hidden."""
import time

import pytest

from app import llm
from app.config import settings


class RateLimited(Exception):
    status_code = 429

    def __init__(self, retry_after: float = 1.0):
        super().__init__("429")
        self.response = type("R", (), {"headers": {"retry-after": str(retry_after)}})()


class Model:
    def __init__(self, name, fail_times=0, error=None):
        self.name, self.fail_times, self.error, self.calls = name, fail_times, error, 0

    async def ainvoke(self, *_a, **_k):
        self.calls += 1
        if self.error:
            raise self.error
        if self.calls <= self.fail_times:
            raise RateLimited(0.2)
        return f"answer from {self.name}"

    def with_structured_output(self, *_a, **_k):
        return self

    def bind_tools(self, *_a, **_k):
        return self


@pytest.fixture(autouse=True)
def _clean(monkeypatch):
    monkeypatch.setattr(llm, "_rate_limited_until", {})
    monkeypatch.setattr(settings, "llm_rate_limit_max_wait_seconds", 3.0)


async def test_rate_limit_moves_to_the_next_model_and_remembers_the_cooldown():
    a, b = Model("a", fail_times=99), Model("b")
    chain = llm._ChainChatModel([(a, "p:a"), (b, "p:b")])
    assert await chain.ainvoke("x") == "answer from b"
    assert await chain.ainvoke("y") == "answer from b"
    assert a.calls == 1                      # the limited model isn't retried while cooling down


async def test_first_model_is_used_when_healthy():
    a, b = Model("a"), Model("b")
    assert await llm._ChainChatModel([(a, "p:a"), (b, "p:b")]).ainvoke("x") == "answer from a"
    assert b.calls == 0


async def test_all_limited_waits_for_the_first_refill_then_succeeds():
    a, b = Model("a", fail_times=1), Model("b", fail_times=1)
    chain = llm._ChainChatModel([(a, "p:a"), (b, "p:b")])
    start = time.monotonic()
    assert await chain.ainvoke("x") == "answer from a"   # both limited once; a refilled first
    assert 0.1 < time.monotonic() - start < 2.5


async def test_gives_up_when_the_wait_would_be_too_long(monkeypatch):
    monkeypatch.setattr(settings, "llm_rate_limit_max_wait_seconds", 0.5)

    class Long(Model):
        async def ainvoke(self, *_a, **_k):
            self.calls += 1
            raise RateLimited(30)

    with pytest.raises(RateLimited):
        await llm._ChainChatModel([(Long("a"), "p:a")]).ainvoke("x")


async def test_other_errors_are_raised_immediately_not_swallowed():
    a, b = Model("a", error=ValueError("bad schema")), Model("b")
    with pytest.raises(ValueError):
        await llm._ChainChatModel([(a, "p:a"), (b, "p:b")]).ainvoke("x")
    assert b.calls == 0


async def test_structured_and_tool_variants_keep_the_chain():
    a, b = Model("a", fail_times=99), Model("b")
    chain = llm._ChainChatModel([(a, "p:a"), (b, "p:b")])
    assert await chain.with_structured_output(dict).ainvoke("x") == "answer from b"
    assert await chain.bind_tools([]).ainvoke("x") == "answer from b"


def test_fallback_models_exclude_the_primary_and_dedupe(monkeypatch):
    monkeypatch.setattr(settings, "llm_model", "openai/gpt-oss-20b")
    monkeypatch.setattr(settings, "llm_fallback_models", "openai/gpt-oss-120b, openai/gpt-oss-20b ,openai/gpt-oss-120b")
    assert llm._fallback_model_names("groq") == ["openai/gpt-oss-120b"]
    assert llm._fallback_model_names("openai") == []


def test_rate_limit_detection():
    assert llm._is_rate_limit(RateLimited())
    assert not llm._is_rate_limit(ValueError("x"))

    class RateLimitError(Exception):
        pass

    assert llm._is_rate_limit(RateLimitError())
