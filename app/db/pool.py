"""Async PostgreSQL connection pool + idempotent schema bootstrap.

Uses asyncpg directly (no ORM) — the application's persistence needs here
are a handful of well-known queries (thread/message/search history), so a
full ORM + migration framework would be more machinery than the problem
needs. `schema.sql` is applied with `CREATE TABLE IF NOT EXISTS`, so it's
safe to run on every startup.
"""
import json
import logging
import re
from pathlib import Path
from urllib.parse import urlparse

import asyncpg

from app.config import settings

logger = logging.getLogger("trip_planner.db")

_pool: asyncpg.Pool | None = None
_SCHEMA_SQL = (Path(__file__).parent / "schema.sql").read_text()

# Postgres identifiers we'll auto-create are always simple names in every
# real deployment (env-supplied, not end-user input) — enforcing this
# closes off unescaped-identifier SQL construction entirely rather than
# relying on quoting/escaping being done correctly.
_SAFE_IDENTIFIER_RE = re.compile(r"^[A-Za-z_][A-Za-z0-9_]*$")


async def _ensure_database_exists(dsn: str) -> None:
    """Auto-provision the target database on first run against a fresh local
    Postgres install, so `docker run postgres` / a stock local install works
    without a manual `createdb` step."""
    parsed = urlparse(dsn)
    target_db = (parsed.path or "/postgres").lstrip("/") or "postgres"
    admin_dsn = parsed._replace(path="/postgres").geturl()

    try:
        conn = await asyncpg.connect(dsn)
        await conn.close()
        return
    except asyncpg.InvalidCatalogNameError:
        pass  # target database doesn't exist yet — create it below

    if not _SAFE_IDENTIFIER_RE.match(target_db):
        raise ValueError(
            f"Refusing to auto-create database {target_db!r}: POSTGRES_DB/DATABASE_URL "
            "must be a simple identifier ([A-Za-z_][A-Za-z0-9_]*). Create it manually instead."
        )

    conn = await asyncpg.connect(admin_dsn)
    try:
        exists = await conn.fetchval("SELECT 1 FROM pg_database WHERE datname = $1", target_db)
        if not exists:
            logger.info("database %s does not exist, creating it", target_db)
            await conn.execute(f'CREATE DATABASE "{target_db}"')
    finally:
        await conn.close()


async def _init_connection(conn: asyncpg.Connection) -> None:
    """Transparently marshal jsonb <-> dict so callers pass/receive plain
    Python objects instead of JSON strings."""
    await conn.set_type_codec(
        "jsonb", encoder=json.dumps, decoder=json.loads, schema="pg_catalog"
    )


async def init_pool() -> asyncpg.Pool:
    global _pool
    if _pool is not None:
        return _pool

    dsn = settings.resolved_database_url
    await _ensure_database_exists(dsn)

    _pool = await asyncpg.create_pool(
        dsn,
        min_size=settings.db_pool_min_size,
        max_size=settings.db_pool_max_size,
        init=_init_connection,
        # Fails a hung statement instead of holding the connection forever.
        server_settings={
            "statement_timeout": str(settings.db_statement_timeout_ms),
            "idle_in_transaction_session_timeout": "60000",
            "application_name": "trip-planner-api",
        },
        # Recycle idle connections so a restarted/failed-over Postgres or a
        # firewall that drops quiet sockets doesn't leave dead ones pooled.
        max_inactive_connection_lifetime=300,
    )
    async with _pool.acquire() as conn:
        # Index builds on large tables can legitimately outlast the normal
        # per-statement ceiling.
        await conn.execute("SET statement_timeout = 0")
        try:
            await conn.execute(_SCHEMA_SQL)
        finally:
            await conn.execute("RESET statement_timeout")
    logger.info("postgres pool ready, schema verified")
    return _pool


async def close_pool() -> None:
    global _pool
    if _pool is not None:
        await _pool.close()
        _pool = None


def get_pool() -> asyncpg.Pool:
    if _pool is None:
        raise RuntimeError("DB pool not initialized — call init_pool() at app startup first.")
    return _pool
