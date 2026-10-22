"""The agency dashboard's WhatsApp window shows every message the customer actually received (menus, PDFs, payment
notices…), not only AI transcript rows. Real Postgres."""
from app.db import repository
from app.platform import repo, wa_outbox
from tests.test_tenant_isolation_db import tenants  # noqa: F401  (fixture re-used)


async def _channel(a):
    ag = a["agency"]["id"]
    pn = f"PN-TL-{a['conv']['id']}"
    await repo.get_pool().execute(
        "INSERT INTO agency_whatsapp_channels (agency_id, phone_number_id, access_token_encrypted, is_active) VALUES ($1, $2, 'x', TRUE) "
        "ON CONFLICT DO NOTHING", ag, pn)
    return ag, pn


async def test_every_recorded_send_appears_in_the_window_and_replaces_the_transcript_rows(tenants):
    a, b = tenants
    ag, pn = await _channel(a)
    thread, wa_id = a["conv"]["thread_id"], a["conv"]["wa_id"]
    pool = repo.get_pool()
    try:
        await repository.add_message(thread, "user", "Hi, I want a trip")                       # the customer's own message
        await repository.add_message(thread, "assistant", "OLD transcript row before sends were recorded")
        await pool.execute("UPDATE messages SET created_at = now() - interval '10 minutes' WHERE thread_id = $1", thread)

        await wa_outbox.record_sent("text", "wamid.TL1", {"phone_number_id": pn, "to": wa_id, "text": "Payment received ✅"})
        await wa_outbox.record_sent("list", "wamid.TL2", {"phone_number_id": pn, "to": wa_id, "body_text": "What next?", "button_label": "Choose",
                                                          "rows": [("a", "Confirm this trip", ""), ("b", "Not interested", "")]})
        await wa_outbox.record_sent("document", "wamid.TL3", {"phone_number_id": pn, "to": wa_id, "filename": "Switzerland_TRP-1.pdf", "caption": "Your trip"})
        await wa_outbox.record_sent("text", "wamid.TL1", {"phone_number_id": pn, "to": wa_id, "text": "Payment received ✅"})   # a retry: no duplicate
        await repository.add_message(thread, "assistant", "AI transcript text that was never sent as such")   # same turn as the sends above

        rows = await repo.list_whatsapp_timeline(thread)
        texts = [r["content"] for r in rows]
        assert "Payment received ✅" in texts and texts.count("Payment received ✅") == 1
        assert any("Confirm this trip" in t and "Not interested" in t for t in texts)               # the menu, with its options
        assert any("Switzerland_TRP-1.pdf" in t for t in texts)
        assert "Hi, I want a trip" in texts and "OLD transcript row before sends were recorded" in texts    # history kept
        assert "AI transcript text that was never sent as such" not in texts                               # replaced by what was sent
        assert [r["created_at"] for r in rows] == sorted(r["created_at"] for r in rows)

        page, more = await repo.list_whatsapp_inbox_messages(thread, limit=2)
        assert len(page) == 2 and more is True
        older, _ = await repo.list_whatsapp_inbox_messages(thread, before_id=page[0]["id"], limit=10)
        assert {r["id"] for r in older}.isdisjoint({r["id"] for r in page})                                # stable paging across id spaces

        # another tenant's conversation never sees these
        assert not any("Payment received" in r["content"] for r in await repo.list_whatsapp_timeline(b["conv"]["thread_id"]))
    finally:
        await pool.execute("DELETE FROM whatsapp_outbound WHERE wamid LIKE 'wamid.TL%'")
        await pool.execute("DELETE FROM agency_whatsapp_channels WHERE agency_id = $1", ag)


async def test_an_agent_reply_is_not_shown_twice_and_failed_delivery_is_visible(tenants):
    a, _ = tenants
    ag, pn = await _channel(a)
    thread, wa_id = a["conv"]["thread_id"], a["conv"]["wa_id"]
    pool = repo.get_pool()
    try:
        await wa_outbox.record_sent("text", "wamid.TL9", {"phone_number_id": pn, "to": wa_id, "text": "Hello from the agent"})
        await repository.add_message(thread, "assistant", "Hello from the agent", metadata={"sent_by": "agent", "wamid": "wamid.TL9"})
        rows = await repo.list_whatsapp_timeline(thread)
        assert [r["content"] for r in rows].count("Hello from the agent") == 1                       # the agent row wins, the log row is hidden
        await repo.update_whatsapp_outbound_status("wamid.TL9", "failed")
        rows = await repo.list_whatsapp_timeline(thread)
        assert next(r for r in rows if r["content"] == "Hello from the agent")["delivery_status"] == "failed"
    finally:
        await pool.execute("DELETE FROM whatsapp_outbound WHERE wamid LIKE 'wamid.TL%'")
        await pool.execute("DELETE FROM agency_whatsapp_channels WHERE agency_id = $1", ag)
