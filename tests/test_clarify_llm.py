"""Unit tests for clarify.py's LLM-generated question path — the fix for
the AI feeling "hardcoded" (same fixed question text every time for a
given missing-fields combination). Direct unit tests of _generate_question
rather than going through the compiled graph (see test_graph.py for that),
since these need precise control over what the fake LLM returns/raises."""
from unittest.mock import AsyncMock, patch

from langchain_core.messages import AIMessage

from app.agents.clarify import _generate_question


async def test_uses_the_llm_generated_text_when_it_succeeds():
    fake_llm = AsyncMock()
    fake_llm.ainvoke.return_value = AIMessage(content='"Where are you headed, and for how long?"')
    with patch("app.llm.get_llm", return_value=fake_llm):
        question = await _generate_question(
            ["destination", "travel dates or trip length"], "en", {}, "I want to travel somewhere"
        )
    assert question == "Where are you headed, and for how long?"


async def test_strips_wrapping_quotes_and_truncates_overlong_output():
    fake_llm = AsyncMock()
    fake_llm.ainvoke.return_value = AIMessage(content='"' + ("x" * 500) + '"')
    with patch("app.llm.get_llm", return_value=fake_llm):
        question = await _generate_question(["destination"], "en", {}, "hi")
    assert question is not None
    assert not question.startswith('"')
    assert len(question) <= 400


async def test_returns_none_on_llm_failure_so_caller_can_fall_back():
    fake_llm = AsyncMock()
    fake_llm.ainvoke.side_effect = RuntimeError("rate limited")
    with patch("app.llm.get_llm", return_value=fake_llm):
        question = await _generate_question(["destination"], "en", {}, "hi")
    assert question is None


async def test_returns_none_on_empty_llm_response():
    fake_llm = AsyncMock()
    fake_llm.ainvoke.return_value = AIMessage(content="   ")
    with patch("app.llm.get_llm", return_value=fake_llm):
        question = await _generate_question(["destination"], "en", {}, "hi")
    assert question is None
