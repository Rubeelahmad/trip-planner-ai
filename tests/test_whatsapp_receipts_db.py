"""Delivered / read ticks for everything we send (the AI's replies too), and the
customer profile. Real Postgres; skipped when none is reachable."""
import asyncio

from app.db import repository
from app.platform import repo
from app.platform.deps import require_agency_user
from tests.test_tenant_isolation_db import _client_as, tenants  # noqa: F401  (fixture re-used)


async def test_a_read_receipt_covers_every_earlier_message_but_not_later_ones(tenants):
    a, b = tenants
    ag, wa_id = a["agency"]["id"], a["conv"]["wa_id"]
    pool = repo.get_pool()
    await pool.execute("INSERT INTO agency_whatsapp_channels (agency_id, phone_number_id, access_token_encrypted, is_active) "
                       "VALUES ($1, 'PN-RCPT-A', 'x', TRUE) ON CONFLICT DO NOTHING", ag)
    try:
        assert await repo.whatsapp_receipt_watermarks(ag, wa_id) == {"delivered_through": None, "read_through": None}
        for n in range(1, 4):
            await repo.record_whatsapp_outbound(f"wamid.R{n}", "PN-RCPT-A", wa_id)
            await asyncio.sleep(0.02)                                 # distinct send times
        await repo.update_whatsapp_outbound_status("wamid.R2", "delivered")
        w = await repo.whatsapp_receipt_watermarks(ag, wa_id)
        sent = {r["wamid"]: r["sent_at"] for r in await pool.fetch("SELECT wamid, sent_at FROM whatsapp_outbound WHERE wamid LIKE 'wamid.R%'")}
        assert w["delivered_through"] == sent["wamid.R2"] and w["read_through"] is None
        await repo.update_whatsapp_outbound_status("wamid.R2", "read")
        await repo.update_whatsapp_outbound_status("wamid.R2", "delivered")           # never goes backwards
        w = await repo.whatsapp_receipt_watermarks(ag, wa_id)
        assert w["read_through"] == sent["wamid.R2"] and w["read_through"] < sent["wamid.R3"]   # the third is still unread

        # another agency's chat with the same number sees none of it
        assert await repo.whatsapp_receipt_watermarks(b["agency"]["id"], wa_id) == {"delivered_through": None, "read_through": None}
    finally:
        await pool.execute("DELETE FROM whatsapp_outbound WHERE wamid LIKE 'wamid.R%'")
        await pool.execute("DELETE FROM agency_whatsapp_channels WHERE agency_id = $1", ag)


async def test_profile_has_contact_counts_trips_and_stays_in_the_agency(tenants):
    a, b = tenants
    await repository.add_message(a["thread"]["id"], "user", "hello")
    await repository.add_message(a["thread"]["id"], "assistant", "hi!")
    await repository.add_message(a["thread"]["id"], "assistant", "anything else?")
    app, client = _client_as(a["user"])
    try:
        async with client:
            res = await client.get(f"/api/agency/whatsapp/inbox/{a['conv']['id']}/profile")
            assert res.status_code == 200
            p = res.json()
            assert p["wa_id"] == a["conv"]["wa_id"] and p["from_customer"] == 1 and p["to_customer"] == 2
            assert p["email"] and p["lead_status"] == "new" and p["trips"][0]["public_ref"] == a["ref"] and "thread_id" not in p
            msgs = (await client.get(f"/api/agency/whatsapp/inbox/{a['conv']['id']}/messages")).json()
            assert "delivered_through" in msgs and "read_through" in msgs
    finally:
        app.dependency_overrides.pop(require_agency_user, None)
    app, client = _client_as(b["user"])
    try:
        async with client:
            assert (await client.get(f"/api/agency/whatsapp/inbox/{a['conv']['id']}/profile")).status_code == 404
    finally:
        app.dependency_overrides.pop(require_agency_user, None)
