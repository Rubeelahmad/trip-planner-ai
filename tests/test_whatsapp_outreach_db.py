"""Starting a chat from the dashboard: new chat, the 24-hour window and the approved
template that opens it. Real Postgres; skipped when none is reachable."""
import pytest

from app.db import repository
from app.platform import repo
from app.platform.deps import require_agency_user
from app.platform.routers import agency as agency_router
from tests.test_tenant_isolation_db import _client_as, tenants  # noqa: F401  (fixture re-used)


@pytest.fixture
async def channel(tenants, monkeypatch):
    a, _b = tenants
    pool = repo.get_pool()
    await pool.execute(
        "INSERT INTO agency_whatsapp_channels (agency_id, phone_number_id, access_token_encrypted, is_active) "
        "VALUES ($1, $2, 'x', TRUE) ON CONFLICT DO NOTHING", a["agency"]["id"], f"PN-OUT-{a['agency']['id']}",
    )
    monkeypatch.setattr(agency_router.crypto, "decrypt_secret", lambda _v: "token")
    await repo.invalidate_whatsapp_channel_cache(a["agency"]["id"], f"PN-OUT-{a['agency']['id']}")
    yield
    await pool.execute("DELETE FROM agency_whatsapp_channels WHERE agency_id = $1", a["agency"]["id"])
    await repo.invalidate_whatsapp_channel_cache(a["agency"]["id"], f"PN-OUT-{a['agency']['id']}")


async def test_new_chat_from_a_number_creates_a_lead_and_a_chat_with_no_window(tenants, channel):
    a, b = tenants
    app, client = _client_as(a["user"])
    try:
        async with client:
            made = await client.post("/api/agency/whatsapp/inbox/start", json={"phone": "+971 50 987 6543", "name": "Nadia Khan"})
            assert made.status_code == 201
            cid = made.json()["conversation_id"]
            again = await client.post("/api/agency/whatsapp/inbox/start", json={"phone": "971509876543"})
            assert again.json()["conversation_id"] == cid                       # same number, same chat

            chat = (await client.get(f"/api/agency/whatsapp/inbox/{cid}/messages")).json()
            assert chat["conversation"]["wa_id"] == "971509876543" and chat["conversation"]["name"] == "Nadia Khan"
            assert chat["window_open"] is False and chat["window_closes_at"] is None and chat["template_configured"] is False
            assert chat["messages"] == []

            # an agency can't push a free-form message into a closed window: a clear 409, not Meta's error
            lead_id = made.json()["lead_id"]
            blocked = await client.post(f"/api/agency/leads/{lead_id}/whatsapp/reply", json={"text": "hello"})
            assert blocked.status_code == 409 and "template" in blocked.json()["detail"].lower()

            # bad input
            assert (await client.post("/api/agency/whatsapp/inbox/start", json={"phone": "123"})).status_code == 422
            assert (await client.post("/api/agency/whatsapp/inbox/start", json={})).status_code == 422
            assert (await client.post("/api/agency/whatsapp/inbox/start", json={"lead_id": 1, "phone": "+971501112233"})).status_code == 422
            # another agency's lead is invisible
            assert (await client.post("/api/agency/whatsapp/inbox/start", json={"lead_id": b["lead"]["id"]})).status_code == 404
    finally:
        app.dependency_overrides.pop(require_agency_user, None)
        pool = repo.get_pool()
        await pool.execute("DELETE FROM whatsapp_conversations WHERE agency_id = $1 AND wa_id = '971509876543'", a["agency"]["id"])
        await pool.execute("DELETE FROM leads WHERE agency_id = $1 AND phone = '+971509876543'", a["agency"]["id"])


async def test_template_opens_the_chat_and_the_customers_reply_opens_the_window(tenants, channel, monkeypatch):
    a, _b = tenants
    sent = []

    async def fake_template(**kw):
        sent.append(kw)
        return "wamid.TPL1"

    async def fake_text(**kw):
        return "wamid.TXT1"

    monkeypatch.setattr(agency_router, "send_template_message", fake_template)
    monkeypatch.setattr(agency_router, "send_text_message", fake_text)
    cid = a["conv"]["id"]
    await repo.mark_whatsapp_conversation_never_wrote(cid)
    app, client = _client_as(a["user"])
    try:
        async with client:
            # nothing configured yet
            assert (await client.post(f"/api/agency/whatsapp/inbox/{cid}/template")).status_code == 409
            saved = await client.put("/api/agency/whatsapp/outreach-template", json={
                "name": "trip_followup", "language": "en", "body": "Hi {{1}}, this is {{2}}. Shall we plan your trip?"})
            assert saved.status_code == 200 and saved.json()["outreach_template_name"] == "trip_followup"
            assert (await client.put("/api/agency/whatsapp/outreach-template", json={"name": "Bad Name!"})).status_code == 422

            res = await client.post(f"/api/agency/whatsapp/inbox/{cid}/template")
            assert res.status_code == 201
            assert sent[0]["template_name"] == "trip_followup" and sent[0]["language_code"] == "en"
            assert sent[0]["body_params"] == ["Customer", a["agency"]["name"]]            # first name, agency name
            assert res.json()["content"] == f"Hi Customer, this is {a['agency']['name']}. Shall we plan your trip?"
            assert res.json()["metadata"]["template"] == "trip_followup"

            chat = (await client.get(f"/api/agency/whatsapp/inbox/{cid}/messages")).json()
            assert chat["template_configured"] is True and chat["window_open"] is False    # a template doesn't open the window
            assert (await repo.get_whatsapp_conversation_by_lead(a["agency"]["id"], a["lead"]["id"]))["human_takeover"] is True

            # the customer answers: the window opens and free-form replies work
            await repository.add_message(a["thread"]["id"], "user", "yes please")
            chat = (await client.get(f"/api/agency/whatsapp/inbox/{cid}/messages")).json()
            assert chat["window_open"] is True and chat["window_closes_at"]
            ok = await client.post(f"/api/agency/leads/{a['lead']['id']}/whatsapp/reply", json={"text": "Great, when?"})
            assert ok.status_code == 201
    finally:
        app.dependency_overrides.pop(require_agency_user, None)
        await repo.get_pool().execute("DELETE FROM whatsapp_outbound WHERE wamid = 'wamid.TPL1'")


async def test_a_template_with_one_placeholder_gets_one_parameter(tenants, channel, monkeypatch):
    a, _b = tenants
    sent = []

    async def fake_template(**kw):
        sent.append(kw["body_params"])

    monkeypatch.setattr(agency_router, "send_template_message", fake_template)
    app, client = _client_as(a["user"])
    try:
        async with client:
            await client.put("/api/agency/whatsapp/outreach-template", json={"name": "hello_you", "body": "Hello {{1}}!"})
            assert (await client.post(f"/api/agency/whatsapp/inbox/{a['conv']['id']}/template")).status_code == 201
            await client.put("/api/agency/whatsapp/outreach-template", json={"name": "plain_hello", "body": "Hello!"})
            assert (await client.post(f"/api/agency/whatsapp/inbox/{a['conv']['id']}/template")).status_code == 201
    finally:
        app.dependency_overrides.pop(require_agency_user, None)
    assert sent == [["Customer"], []]


async def test_another_agency_cannot_send_a_template_or_change_the_template(tenants, channel):
    a, b = tenants
    app, client = _client_as(b["user"])
    try:
        async with client:
            assert (await client.post(f"/api/agency/whatsapp/inbox/{a['conv']['id']}/template")).status_code == 404
            # b has no channel connected, so it cannot save a template either (and never touches a's)
            assert (await client.put("/api/agency/whatsapp/outreach-template", json={"name": "x_y"})).status_code == 409
    finally:
        app.dependency_overrides.pop(require_agency_user, None)
    assert (await repo.get_whatsapp_channel_by_agency(a["agency"]["id"]))["outreach_template_name"] is None
