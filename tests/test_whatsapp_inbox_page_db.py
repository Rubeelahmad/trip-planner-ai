"""The agency WhatsApp inbox API against the REAL database: ordering, unread
counts, search, pagination, mark-read and tenant isolation. Skipped when no
Postgres is reachable."""
from app.db import repository
from app.platform import repo
from app.platform.deps import require_agency_user
from tests.test_tenant_isolation_db import _client_as, tenants  # noqa: F401  (fixture re-used)


async def test_inbox_lists_newest_first_with_unread_preview_and_reference(tenants):
    a, b = tenants
    other_thread = await repository.create_thread("second", agency_id=a["agency"]["id"], visitor_id="wa-second-inbox")
    lead2 = await repository.upsert_lead("Second Customer", "", "+971500099999", agency_id=a["agency"]["id"], source="whatsapp")
    conv2 = await repo.create_whatsapp_conversation(a["agency"]["id"], "971500099999", other_thread["id"], lead2["id"], "Second Customer")
    try:
        await repository.add_message(a["thread"]["id"], "user", "older question")
        await repository.add_message(other_thread["id"], "user", "newest question")
        await repository.add_message(other_thread["id"], "user", "and one more")
        await repo.mark_whatsapp_inbox_read(a["agency"]["id"], a["conv"]["id"])
        await repository.add_message(other_thread["id"], "user", "unread again")

        rows = await repo.list_whatsapp_inbox(a["agency"]["id"])
        ids = [r["id"] for r in rows]
        assert ids[0] == conv2["id"] and a["conv"]["id"] in ids       # most recent message first
        top = rows[0]
        assert top["last_content"] == "unread again" and top["unread_count"] >= 1 and top["name"] == "Second Customer"
        first = next(r for r in rows if r["id"] == a["conv"]["id"])
        assert first["unread_count"] == 0 and first["trip_ref"] == a["ref"]

        assert [r["id"] for r in await repo.list_whatsapp_inbox(a["agency"]["id"], filter="unread")] == [conv2["id"]]
        assert [r["id"] for r in await repo.list_whatsapp_inbox(a["agency"]["id"], q=a["ref"].lower())] == [a["conv"]["id"]]
        assert await repo.list_whatsapp_inbox(a["agency"]["id"], q="nobody-by-this-name") == []
    finally:
        pool = repo.get_pool()
        await pool.execute("DELETE FROM messages WHERE thread_id = $1", other_thread["id"])
        await pool.execute("DELETE FROM whatsapp_conversations WHERE id = $1", conv2["id"])
        await pool.execute("DELETE FROM leads WHERE id = $1", lead2["id"])
        await pool.execute("DELETE FROM threads WHERE id = $1", other_thread["id"])


async def test_messages_are_paged_newest_first_without_downloading_everything(tenants):
    a, _b = tenants
    for n in range(25):
        await repository.add_message(a["thread"]["id"], "user" if n % 2 == 0 else "assistant", f"m{n}")
    page, more = await repo.list_whatsapp_inbox_messages(a["thread"]["id"], limit=10)
    assert [m["content"] for m in page] == [f"m{n}" for n in range(15, 25)] and more is True   # newest 10, oldest-first
    older, more2 = await repo.list_whatsapp_inbox_messages(a["thread"]["id"], before_id=page[0]["id"], limit=20)
    assert [m["content"] for m in older] == [f"m{n}" for n in range(0, 15)] and more2 is False


async def test_inbox_api_isolates_agencies(tenants):
    a, b = tenants
    await repository.add_message(a["thread"]["id"], "user", "secret from A's customer")
    app, client = _client_as(b["user"])
    try:
        async with client:
            listing = await client.get("/api/agency/whatsapp/inbox")
            assert listing.status_code == 200
            assert all(c["id"] != a["conv"]["id"] for c in listing.json()["conversations"])
            assert "secret" not in listing.text
            assert (await client.get(f"/api/agency/whatsapp/inbox/{a['conv']['id']}/messages")).status_code == 404
            assert (await client.post(f"/api/agency/whatsapp/inbox/{a['conv']['id']}/read")).status_code == 404
            own = await client.get(f"/api/agency/whatsapp/inbox/{b['conv']['id']}/messages")
            assert own.status_code == 200 and "thread_id" not in own.json()["conversation"]
    finally:
        app.dependency_overrides.pop(require_agency_user, None)


async def test_links_and_files_cover_the_whole_history_and_stay_in_the_agency(tenants):
    a, b = tenants
    await repository.add_message(a["thread"]["id"], "assistant", "Your itinerary: https://files.example.com/trip-1.pdf\nEnjoy!")
    await repository.add_message(a["thread"]["id"], "assistant", "Here is the Comfort option", metadata={"proposal_pdf_url": "https://files.example.com/prop.pdf"})
    await repository.add_message(a["thread"]["id"], "assistant", "Pay here:\nhttps://pay.example.com/pay?txn=txn_1")
    await repository.add_message(a["thread"]["id"], "user", "I sent https://evil.example.com/not-ours")      # customers' links are not "sent files"
    app, client = _client_as(a["user"])
    try:
        async with client:
            res = await client.get(f"/api/agency/whatsapp/inbox/{a['conv']['id']}/links")
            assert res.status_code == 200
            links = res.json()["links"]
            urls = [l["url"] for l in links]
            assert urls == ["https://pay.example.com/pay?txn=txn_1", "https://files.example.com/prop.pdf", "https://files.example.com/trip-1.pdf"]
            assert links[0]["label"] == "Pay here" and links[2]["label"] == "Your itinerary" and links[2]["is_pdf"] and not links[0]["is_pdf"]
    finally:
        app.dependency_overrides.pop(require_agency_user, None)
    app, client = _client_as(b["user"])
    try:
        async with client:
            assert (await client.get(f"/api/agency/whatsapp/inbox/{a['conv']['id']}/links")).status_code == 404
    finally:
        app.dependency_overrides.pop(require_agency_user, None)
