"""Custom uvicorn event-loop factory for Windows.

psycopg's async mode (used by the LangGraph Postgres checkpointer) requires
a `SelectorEventLoop`. uvicorn's built-in "auto"/"asyncio" loop choices
hardcode `ProactorEventLoop` on Windows regardless of the ambient asyncio
event-loop policy, so plain `uvicorn app.main:app` fails at startup on
Windows. Point uvicorn at this instead: `--loop app.loop_factory:loop_factory`.
Not needed (and not used) on Linux/macOS, where the default loop already
works — see the two run commands in README.md.
"""
import asyncio


def loop_factory() -> asyncio.AbstractEventLoop:
    return asyncio.SelectorEventLoop()
