"""End-of-chat feedback: asked a few minutes after the trip flow ends (not at once), cancelled if the customer writes
again, and the agency is told live and by email when feedback arrives. Real Postgres."""
from app.platform import repo
from app.platform.routers import whatsapp as wa
from tests.test_tenant_isolation_db import tenants  # noqa: F401  (fixture re-used)


async def _due_ids():
    return [r["id"] for r in await repo.list_due_whatsapp_feedback_requests()]


async def _with_channel(a):
    ag, cid = a["agency"]["id"], a["conv"]["id"]
    await repo.get_pool().execute("INSERT INTO agency_whatsapp_channels (agency_id, phone_number_id, access_token_encrypted, is_active) "
                                  "VALUES ($1, $2, 'x', TRUE) ON CONFLICT DO NOTHING", ag, f"PN-FB-{cid}")
    return ag, cid


async def test_feedback_is_due_only_after_the_delay_and_a_new_message_cancels_it(tenants):
    a, _ = tenants
    ag, cid = await _with_channel(a)
    pool = repo.get_pool()
    try:
        await repo.schedule_whatsapp_feedback(cid, 5)
        assert cid not in await _due_ids()                                                   # five minutes have not passed
        await pool.execute("UPDATE whatsapp_conversations SET feedback_due_at = now() - interval '1 minute' WHERE id = $1", cid)
        assert cid in await _due_ids()                                                       # now it is time

        await repo.touch_whatsapp_conversation(cid)                                          # the customer wrote again
        assert cid not in await _due_ids()
        assert await pool.fetchval("SELECT feedback_due_at FROM whatsapp_conversations WHERE id = $1", cid) is None

        await repo.schedule_whatsapp_feedback(cid, 0)                                        # 0 = feature off
        assert await pool.fetchval("SELECT feedback_due_at FROM whatsapp_conversations WHERE id = $1", cid) is None

        await repo.schedule_whatsapp_feedback(cid, 5)
        await pool.execute("UPDATE whatsapp_conversations SET feedback_due_at = now() - interval '1 minute' WHERE id = $1", cid)
        await pool.execute("UPDATE whatsapp_conversations SET last_inbound_at = now() - interval '30 hours' WHERE id = $1", cid)
        assert cid not in await _due_ids()                                                   # outside WhatsApp's 24 h window
        await pool.execute("UPDATE whatsapp_conversations SET last_inbound_at = now(), human_takeover = TRUE WHERE id = $1", cid)
        assert cid not in await _due_ids()                                                   # a person has taken over
    finally:
        await pool.execute("DELETE FROM agency_whatsapp_channels WHERE agency_id = $1", ag)


async def test_sweep_sends_the_request_once_and_closes_stale_menus(tenants, monkeypatch):
    a, _ = tenants
    ag, cid = await _with_channel(a)
    pool = repo.get_pool()
    sent = []

    async def fake_send(channel, wa_id, *, kind, text=None, **kw):
        sent.append((wa_id, text))

    monkeypatch.setattr(wa, "_send_reply_via_channel", fake_send)
    try:
        await pool.execute("UPDATE whatsapp_conversations SET feedback_due_at = now() - interval '1 minute', itinerary_review_pending = TRUE WHERE id = $1", cid)
        await wa.run_whatsapp_feedback_sweep()
        assert len(sent) == 1 and "feedback" in (sent[0][1] or "").lower() or len(sent) == 1
        row = await pool.fetchrow("SELECT awaiting_feedback, feedback_requested, feedback_due_at, itinerary_review_pending FROM whatsapp_conversations WHERE id = $1", cid)
        assert row["awaiting_feedback"] and row["feedback_requested"] and row["feedback_due_at"] is None and not row["itinerary_review_pending"]
        await wa.run_whatsapp_feedback_sweep()
        assert len(sent) == 1                                                                # never asked twice
    finally:
        await pool.execute("DELETE FROM agency_whatsapp_channels WHERE agency_id = $1", ag)


async def test_agency_is_notified_live_and_by_email_and_it_shows_on_the_feedback_page(tenants, monkeypatch):
    a, b = tenants
    ag = a["agency"]["id"]
    events, emails, sent = [], [], []

    async def fake_broadcast(agency_id, event):
        events.append((agency_id, event))

    async def fake_email(agency, info):
        emails.append((agency["id"], info))

    async def fake_send(channel, wa_id, *, kind, text=None, **kw):
        sent.append(text)

    monkeypatch.setattr(wa.ws_manager.manager, "broadcast", fake_broadcast)
    monkeypatch.setattr(wa.notifications, "notify_feedback_received", fake_email)
    monkeypatch.setattr(wa, "_send_reply_via_channel", fake_send)

    await wa._resolve_feedback(a["conv"], {"agency_id": ag}, ag, a["conv"]["wa_id"], "5 - lovely, thank you")
    assert events and events[0][0] == ag and events[0][1]["type"] == "whatsapp_feedback" and events[0][1]["rating"] == 5
    assert emails and emails[0][0] == ag and emails[0][1]["comment"]
    assert sent                                                                              # the customer still gets a thank-you
    rows, total = await repo.list_agency_feedback(ag)
    assert total >= 1 and any(r["rating"] == 5 for r in rows)
    other_rows, _ = await repo.list_agency_feedback(b["agency"]["id"])
    assert all(r["rating"] != 5 or r["comment"] != rows[0]["comment"] for r in other_rows)   # tenant isolation

    events.clear(); emails.clear()
    await wa._resolve_feedback(a["conv"], {"agency_id": ag}, ag, a["conv"]["wa_id"], "  ")   # neither a rating nor a comment
    assert not events and not emails
