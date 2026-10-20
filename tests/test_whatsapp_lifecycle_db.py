"""Lifecycle, consent, assignment, delivery receipts and keyset paging against
the REAL database. Skipped when no Postgres is reachable."""
from app.db import repository
from app.platform import repo
from app.platform.deps import require_agency_user
from tests.test_tenant_isolation_db import _client_as, tenants  # noqa: F401  (fixture re-used)


async def _lifecycle(conv_id):
    return await repo.get_pool().fetchrow(
        "SELECT lifecycle, lifecycle_reason, follow_up_due_at, marketing_opt_out FROM whatsapp_conversations WHERE id = $1", conv_id
    )


async def test_lifecycle_transitions_are_recorded_with_who_and_why(tenants):
    a, _b = tenants
    ag, cid = a["agency"]["id"], a["conv"]["id"]
    assert (await _lifecycle(cid))["lifecycle"] == "active"
    assert await repo.set_whatsapp_lifecycle(ag, cid, "follow_up_required", reason="goodbye", actor="customer", intent="goodbye") is True
    row = await _lifecycle(cid)
    assert row["lifecycle"] == "follow_up_required" and row["follow_up_due_at"] is not None
    assert await repo.set_whatsapp_lifecycle(ag, cid, "follow_up_required", reason="again", actor="customer") is False   # no-op, no duplicate row
    assert await repo.set_whatsapp_lifecycle(ag, cid, "active", reason="customer_returned", actor="customer") is True
    assert (await _lifecycle(cid))["follow_up_due_at"] is None                     # no stale due time once active
    events = await repo.list_whatsapp_conversation_events(ag, cid)
    assert [(e["from_value"], e["to_value"], e["actor"]) for e in events] == [
        ("follow_up_required", "active", "customer"), ("active", "follow_up_required", "customer"),
    ]


async def test_opt_out_clears_the_follow_up_and_keeps_the_audit_trail(tenants):
    a, _b = tenants
    ag, cid = a["agency"]["id"], a["conv"]["id"]
    await repo.set_whatsapp_lifecycle(ag, cid, "follow_up_required", reason="goodbye", actor="customer")
    assert await repo.set_whatsapp_marketing_opt_out(ag, cid, True, reason="STOP", actor="customer") is True
    row = await _lifecycle(cid)
    assert row["marketing_opt_out"] is True and row["follow_up_due_at"] is None
    assert await repo.set_whatsapp_marketing_opt_out(ag, cid, True, reason="STOP", actor="customer") is False
    kinds = [e["kind"] for e in await repo.list_whatsapp_conversation_events(ag, cid)]
    assert "opt_out" in kinds


async def test_abandonment_sweep_never_selects_opted_out_closed_or_outside_the_window(tenants):
    a, _b = tenants
    ag, cid = a["agency"]["id"], a["conv"]["id"]
    pool = repo.get_pool()
    await pool.execute("INSERT INTO agency_whatsapp_channels (agency_id, phone_number_id, access_token_encrypted, is_active) "
                       "VALUES ($1, $2, 'x', TRUE) ON CONFLICT DO NOTHING", ag, f"PN-{cid}")
    await repository.add_message(a["thread"]["id"], "assistant", "Anything else?")
    await pool.execute("UPDATE messages SET created_at = now() - interval '2 hours' WHERE thread_id = $1", a["thread"]["id"])
    await pool.execute("UPDATE whatsapp_conversations SET last_inbound_at = now() - interval '3 hours' WHERE id = $1", cid)
    try:
        ids = lambda rows: [r["id"] for r in rows]
        assert cid in ids(await repo.list_abandoned_whatsapp_conversations(30, 7))                       # control: eligible

        await repo.set_whatsapp_marketing_opt_out(ag, cid, True, reason="STOP", actor="customer")
        assert cid not in ids(await repo.list_abandoned_whatsapp_conversations(30, 7))                   # opted out
        await repo.set_whatsapp_marketing_opt_out(ag, cid, False, reason="opt_in", actor="customer")

        await repo.set_whatsapp_lifecycle(ag, cid, "closed", reason="goodbye", actor="customer")
        assert cid not in ids(await repo.list_abandoned_whatsapp_conversations(30, 7))                   # said goodbye
        await repo.set_whatsapp_lifecycle(ag, cid, "active", reason="customer_returned", actor="customer")

        await pool.execute("UPDATE whatsapp_conversations SET last_inbound_at = now() - interval '30 hours' WHERE id = $1", cid)
        assert cid not in ids(await repo.list_abandoned_whatsapp_conversations(30, 7))                   # outside the 24h window
    finally:
        await pool.execute("DELETE FROM agency_whatsapp_channels WHERE agency_id = $1", ag)


async def test_delivery_status_only_moves_forward_and_failed_wins(tenants):
    a, b = tenants
    ag = a["agency"]["id"]
    pool = repo.get_pool()
    get = lambda: pool.fetchrow("SELECT status, error FROM whatsapp_message_status WHERE wamid = 'wamid.TEST1'")
    try:
        await repo.record_whatsapp_message_status(ag, "wamid.TEST1", "delivered")
        await repo.record_whatsapp_message_status(ag, "wamid.TEST1", "sent")            # late, must not go backwards
        assert (await get())["status"] == "delivered"
        await repo.record_whatsapp_message_status(ag, "wamid.TEST1", "read")
        assert (await get())["status"] == "read"
        await repo.record_whatsapp_message_status(b["agency"]["id"], "wamid.TEST1", "failed", "other agency")   # not its owner
        assert (await get())["status"] == "read"
        await repo.record_whatsapp_message_status(ag, "wamid.TEST1", "failed", "Re-engagement message")
        row = await get()
        assert row["status"] == "failed" and row["error"] == "Re-engagement message"

        # the receipt shows up on the matching message in the inbox
        await repository.add_message(a["thread"]["id"], "assistant", "hello", metadata={"sent_by": "agent", "wamid": "wamid.TEST1"})
        msgs, _more = await repo.list_whatsapp_inbox_messages(a["thread"]["id"], limit=5)
        assert msgs[-1]["delivery_status"] == "failed" and msgs[-1]["delivery_error"] == "Re-engagement message"
    finally:
        await pool.execute("DELETE FROM whatsapp_message_status WHERE wamid = 'wamid.TEST1'")


async def test_assignment_only_to_a_member_of_the_same_agency(tenants):
    a, b = tenants
    ag, cid = a["agency"]["id"], a["conv"]["id"]
    assert await repo.assign_whatsapp_conversation(ag, cid, a["user"]["id"], actor="agent:1") is True
    assert await repo.assign_whatsapp_conversation(ag, cid, b["user"]["id"], actor="agent:1") is False   # a user of another agency
    assert await repo.assign_whatsapp_conversation(b["agency"]["id"], cid, b["user"]["id"], actor="agent:2") is False   # another agency's chat
    mine = await repo.list_whatsapp_inbox(ag, filter="mine", user_id=a["user"]["id"])
    assert [r["id"] for r in mine] == [cid]
    assert await repo.list_whatsapp_inbox(ag, filter="mine", user_id=b["user"]["id"]) == []


async def test_keyset_paging_has_no_gaps_or_repeats(tenants):
    a, _b = tenants
    ag = a["agency"]["id"]
    pool = repo.get_pool()
    made = []
    try:
        for n in range(5):
            th = await repository.create_thread(f"p{n}", agency_id=ag, visitor_id=f"wa-page{n}")
            lead = await repository.upsert_lead(f"Pager {n}", "", f"+97150011{n}", agency_id=ag, source="whatsapp")
            conv = await repo.create_whatsapp_conversation(ag, f"97150011{n}", th["id"], lead["id"], f"Pager {n}")
            await repository.add_message(th["id"], "user", f"m{n}")
            made.append((th["id"], lead["id"], conv["id"]))
        everything = [r["id"] for r in await repo.list_whatsapp_inbox(ag, limit=100)]
        seen, cursor = [], None
        while True:
            page = await repo.list_whatsapp_inbox(ag, limit=2, **({"before_at": cursor[0], "before_id": cursor[1]} if cursor else {}))
            if not page:
                break
            seen += [r["id"] for r in page]
            cursor = (page[-1]["last_at"], page[-1]["id"])
        assert seen == everything and len(set(seen)) == len(seen)
    finally:
        for th, lead, conv in made:
            await pool.execute("DELETE FROM messages WHERE thread_id = $1", th)
            await pool.execute("DELETE FROM whatsapp_conversations WHERE id = $1", conv)
            await pool.execute("DELETE FROM leads WHERE id = $1", lead)
            await pool.execute("DELETE FROM threads WHERE id = $1", th)


async def test_lifecycle_endpoints_are_tenant_scoped_and_respect_opt_out(tenants):
    a, b = tenants
    app, client = _client_as(b["user"])
    try:
        async with client:
            other = a["conv"]["id"]
            assert (await client.post(f"/api/agency/whatsapp/inbox/{other}/lifecycle", json={"state": "closed"})).status_code == 404
            assert (await client.post(f"/api/agency/whatsapp/inbox/{other}/assign", json={"assign_to_me": True})).status_code == 404
            assert (await client.get(f"/api/agency/whatsapp/inbox/{other}/history")).status_code == 404
            mine = b["conv"]["id"]
            ok = await client.post(f"/api/agency/whatsapp/inbox/{mine}/lifecycle", json={"state": "follow_up_required", "reason": "call back"})
            assert ok.status_code == 200 and ok.json()["lifecycle"] == "follow_up_required" and "thread_id" not in ok.json()
            await repo.set_whatsapp_marketing_opt_out(b["agency"]["id"], mine, True, reason="STOP", actor="customer")
            blocked = await client.post(f"/api/agency/whatsapp/inbox/{mine}/lifecycle", json={"state": "follow_up_required"})
            assert blocked.status_code == 409
            hist = await client.get(f"/api/agency/whatsapp/inbox/{mine}/history")
            assert hist.status_code == 200 and {e["kind"] for e in hist.json()["events"]} >= {"lifecycle", "opt_out"}
    finally:
        app.dependency_overrides.pop(require_agency_user, None)
