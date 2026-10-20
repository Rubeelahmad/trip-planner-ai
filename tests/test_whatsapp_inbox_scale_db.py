"""Inbox scale against the REAL database: thousands of conversations and a
conversation with thousands of messages must stay quick and paged. Skipped
when no Postgres is reachable."""
import time

from app.platform import repo
from tests.test_tenant_isolation_db import tenants  # noqa: F401  (fixture re-used)

CONVERSATIONS = 1500
MESSAGES = 4000


async def test_thousands_of_conversations_and_a_huge_history_stay_fast(tenants):
    a, _b = tenants
    ag = a["agency"]["id"]
    pool = repo.get_pool()
    tag = f"scale{ag}"
    try:
        # one long conversation
        await pool.execute(
            "INSERT INTO messages (thread_id, role, content, created_at) "
            "SELECT $1, CASE WHEN g % 2 = 0 THEN 'user' ELSE 'assistant' END, 'message ' || g, now() - make_interval(secs => $3 - g) "
            "FROM generate_series(1, $2) g",
            a["thread"]["id"], MESSAGES, MESSAGES,
        )
        # many customers, each with a thread, a lead, a conversation and a message
        await pool.execute(
            "INSERT INTO threads (id, title, agency_id, visitor_id) "
            "SELECT gen_random_uuid(), 'bulk ' || g, $1, $2 || '-' || g FROM generate_series(1, $3) g",
            ag, tag, CONVERSATIONS,
        )
        await pool.execute(
            "INSERT INTO leads (agency_id, name, phone, source) SELECT $1, 'Bulk ' || g, '+9715' || $2 || g, 'whatsapp' FROM generate_series(1, $3) g",
            ag, tag, CONVERSATIONS,
        )
        await pool.execute(
            """
            INSERT INTO whatsapp_conversations (agency_id, wa_id, thread_id, lead_id, contact_name)
            SELECT $1, '9715' || $2 || g, t.id, l.id, 'Bulk ' || g
            FROM generate_series(1, $3) g
            JOIN threads t ON t.visitor_id = $2 || '-' || g AND t.agency_id = $1
            JOIN leads l ON l.name = 'Bulk ' || g AND l.agency_id = $1
            """,
            ag, tag, CONVERSATIONS,
        )
        await pool.execute(
            "INSERT INTO messages (thread_id, role, content) SELECT thread_id, 'user', 'hello from ' || contact_name "
            "FROM whatsapp_conversations WHERE agency_id = $1 AND wa_id LIKE '9715' || $2 || '%'",
            ag, tag,
        )

        t0 = time.perf_counter()
        first = await repo.list_whatsapp_inbox(ag, limit=50)
        list_s = time.perf_counter() - t0
        assert len(first) == 50 and first[0]["last_content"]

        t0 = time.perf_counter()
        deep = await repo.list_whatsapp_inbox(ag, limit=50, before_at=first[-1]["last_at"], before_id=first[-1]["id"])
        deep_s = time.perf_counter() - t0
        assert len(deep) == 50 and deep[0]["id"] != first[-1]["id"]

        t0 = time.perf_counter()
        page, more = await repo.list_whatsapp_inbox_messages(a["thread"]["id"], limit=40)
        msgs_s = time.perf_counter() - t0
        assert len(page) == 40 and more is True and page[-1]["content"] == f"message {MESSAGES}"

        t0 = time.perf_counter()
        searched = await repo.list_whatsapp_inbox(ag, q="bulk 77", limit=50)
        search_s = time.perf_counter() - t0
        assert any(r["name"] == "Bulk 77" for r in searched)

        print(f"inbox timings: list {list_s*1000:.0f} ms, deep page {deep_s*1000:.0f} ms, messages {msgs_s*1000:.0f} ms, search {search_s*1000:.0f} ms")
        # generous ceilings: they catch an accidental full scan or N+1, not machine noise
        assert list_s < 1.5 and deep_s < 1.5 and msgs_s < 0.5 and search_s < 2.0, (list_s, deep_s, msgs_s, search_s)
    finally:
        await pool.execute("DELETE FROM messages WHERE thread_id IN (SELECT id FROM threads WHERE agency_id = $1 AND visitor_id LIKE $2 || '-%')", ag, tag)
        await pool.execute("DELETE FROM messages WHERE thread_id = $1", a["thread"]["id"])
        await pool.execute("DELETE FROM whatsapp_conversations WHERE agency_id = $1 AND wa_id LIKE '9715' || $2 || '%'", ag, tag)
        await pool.execute("DELETE FROM leads WHERE agency_id = $1 AND name LIKE 'Bulk %'", ag)
        await pool.execute("DELETE FROM threads WHERE agency_id = $1 AND visitor_id LIKE $2 || '-%'", ag, tag)
