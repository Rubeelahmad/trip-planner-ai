"""After an agent has gone quiet for 5 minutes the AI takes the chat back, so a
customer who writes later is never left unanswered. Real Postgres + handler."""
from app.db import repository
from app.platform import repo
from app.platform.routers import whatsapp as wa
from tests.test_tenant_isolation_db import tenants  # noqa: F401  (fixture re-used)


async def _agent_says(a, minutes_ago: float):
    """An agent reply `minutes_ago` minutes ago; takeover (re)started at the same moment."""
    pool = repo.get_pool()
    await repository.add_message(a["thread"]["id"], "assistant", "On it!", metadata={"sent_by": "agent", "agent_user_id": 1})
    await pool.execute(
        "UPDATE messages SET created_at = now() - make_interval(secs => $2) WHERE thread_id = $1 AND metadata->>'sent_by' = 'agent'",
        a["thread"]["id"], minutes_ago * 60,
    )
    await pool.execute(
        "UPDATE whatsapp_conversations SET human_takeover = TRUE, human_takeover_at = now() - make_interval(secs => $2) WHERE id = $1",
        a["conv"]["id"], minutes_ago * 60,
    )


async def test_agent_idle_clock_only_counts_replies_in_this_takeover(tenants):
    a, _b = tenants
    cid = a["conv"]["id"]
    await repo.set_whatsapp_conversation_takeover(a["agency"]["id"], a["lead"]["id"], True)
    assert await repo.whatsapp_agent_idle_minutes(cid) is None            # handed over, nobody answered yet
    await _agent_says(a, 7)
    idle = await repo.whatsapp_agent_idle_minutes(cid)
    assert idle is not None and 6.5 < idle < 7.5


async def test_sweep_selects_chats_whose_agent_went_quiet_and_only_those(tenants):
    a, _b = tenants
    ag, cid = a["agency"]["id"], a["conv"]["id"]
    pool = repo.get_pool()
    await pool.execute("INSERT INTO agency_whatsapp_channels (agency_id, phone_number_id, access_token_encrypted, is_active) "
                       "VALUES ($1, $2, 'x', TRUE) ON CONFLICT DO NOTHING", ag, f"PN-tb-{cid}")
    ids = lambda rows: [r["id"] for r in rows]
    await _agent_says(a, 2)
    assert cid not in ids(await repo.list_agent_inactive_takeovers(5))     # agent replied 2 minutes ago: still theirs
    await _agent_says(a, 6)
    rows = await repo.list_agent_inactive_takeovers(5)
    assert cid in ids(rows)                                                # 6 minutes of silence: AI takes it back
    await repository.add_message(a["thread"]["id"], "user", "are you there?")
    row = next(r for r in await repo.list_agent_inactive_takeovers(5) if r["id"] == cid)
    assert row["last_message_role"] == "user" and row["last_message_content"] == "are you there?"


async def test_customer_message_during_an_active_agent_chat_is_only_recorded(monkeypatch):
    saved, ran = [], []

    async def get_conv(*_a):
        return {"id": 1, "agency_id": 5, "wa_id": "9", "thread_id": "t", "lead_id": None, "menu_pending": False, "language": "en",
                "human_takeover": True, "awaiting_proposal_selection": False}

    async def noop(*_a, **_k): return None
    async def idle(_cid): return 2.0
    async def add(_t, role, content, **_k): saved.append((role, content))
    async def run_ai(*a, **k): ran.append(a)

    monkeypatch.setattr(wa.repo, "get_whatsapp_conversation", get_conv)
    monkeypatch.setattr(wa.repo, "touch_whatsapp_conversation", noop)
    monkeypatch.setattr(wa.repo, "whatsapp_agent_idle_minutes", idle)
    monkeypatch.setattr(wa.repository, "add_message", add)
    monkeypatch.setattr(wa, "_run_ai_and_reply", run_ai)
    msg = {"kind": "text", "text": "hello?", "wa_id": "9", "contact_name": "A", "phone_number_id": "1"}
    await wa._handle_message_for_channel(msg, {"agency_id": 5})
    assert saved == [("user", "hello?")] and ran == []                    # the agent is mid-conversation: the AI stays out


async def test_customer_message_after_agent_silence_is_answered_by_the_ai(monkeypatch):
    released, events = [], []
    seen_by_ai = []

    async def get_conv(*_a):
        return {"id": 1, "agency_id": 5, "wa_id": "9", "thread_id": "t", "lead_id": 3, "menu_pending": False, "language": "en",
                "human_takeover": True, "awaiting_proposal_selection": False, "lifecycle": "active", "marketing_opt_out": False}

    async def noop(*_a, **_k): return None
    async def idle(_cid): return 9.0
    async def release(agency_id, lead_id, takeover): released.append(takeover)
    async def event(*a): events.append(a[2:])
    async def boom(*_a, quiet=False, **_k):
        if quiet:
            return False                                                  # the takeover branch's own lifecycle check
        seen_by_ai.append(True)
        raise RuntimeError("reached the AI path")                         # proof we got past the takeover gate

    monkeypatch.setattr(wa.repo, "get_whatsapp_conversation", get_conv)
    monkeypatch.setattr(wa.repo, "touch_whatsapp_conversation", noop)
    monkeypatch.setattr(wa.repo, "whatsapp_agent_idle_minutes", idle)
    monkeypatch.setattr(wa.repo, "set_whatsapp_conversation_takeover", release)
    monkeypatch.setattr(wa.repo, "record_whatsapp_conversation_event", lambda *a: event(*a))
    monkeypatch.setattr(wa, "_apply_lifecycle", boom)
    msg = {"kind": "text", "text": "hello again", "wa_id": "9", "contact_name": "A", "phone_number_id": "1"}
    try:
        await wa._handle_message_for_channel(msg, {"agency_id": 5})
    except RuntimeError:
        pass
    assert released == [False] and seen_by_ai and events and events[0][0:3] == ("handoff", "human", "ai")
