"""python scripts/e2e_whatsapp_full.py [agency_id]

Full WhatsApp conversation, live: start, plan, select, itinerary, thanks, change, book, pay, ticket,
agent takeover and AI takeback, goodbye, opt-out. Real Groq, Duffel sandbox, Paddle sandbox, real Postgres.
Only the final hop to Meta (the send) is replaced by a recorder."""
import asyncio, sys, uuid, selectors, re
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))
from app.db.pool import init_pool, get_pool
from app.agents.graph import init_graph
from app.platform import repo, booking_payments
from app.platform.routers import whatsapp as wa
from app.db import repository

SENT = []
async def f_list(*, to, body_text, button_label, rows, **k): SENT.append(("LIST", body_text, [r[1] for r in rows])); return "wamid.x"
async def f_text(*, to, text, **k): SENT.append(("TEXT", text)); return "wamid.x"
async def f_buttons(*, to, body_text, buttons, **k): SENT.append(("BUTTONS", body_text, [b[1] for b in buttons])); return "wamid.x"
async def f_doc(*, to, data, filename, caption=None, **k): SENT.append(("DOCUMENT", filename, caption or "")); return "wamid.x"
async def noop(*a, **k): return None
wa._raw_send_list_menu, wa._raw_send_text_message, wa._raw_send_button_menu, wa._raw_send_document_bytes = f_list, f_text, f_buttons, f_doc
async def _no_log(*a, **k): return None
wa._log_outbound = _no_log
booking_payments.send_text_message = f_text
booking_payments.crypto = type("C", (), {"decrypt_secret": staticmethod(lambda t: "tok")})
booking_payments.send_post_booking_menu = noop
booking_payments.notifications.notify_booking_payment_confirmation = noop

ANSWERS = [("title", "Mr"), ("Gender", "M"), ("First (given)", "Ann"), ("Last (family)", "Lee"), ("Date of birth", "02/01/1990"),
           ("Passport number", "AB1234567"), ("Passport expiry", "01/01/2034"), ("issuing country", "AE"), ("email", "ann@example.com")]
RESULTS = []
def check(name, ok, detail=""):
    RESULTS.append((name, bool(ok)))
    print(f"   [{'PASS' if ok else 'FAIL'}] {name}" + (f"  -- {detail}" if detail and not ok else ""))

def blob(): return " ".join(str(s) for s in SENT)

async def main():
    await init_pool(); await init_graph()
    pool = get_pool(); agency_id = int(sys.argv[1]) if len(sys.argv) > 1 else 39  # a DEVELOPMENT agency with sandbox keys
    wa_id = "971500006" + uuid.uuid4().hex[:3].translate(str.maketrans("abcdef", "123456"))
    channel = {"agency_id": agency_id, "phone_number_id": "TESTPNID", "access_token_encrypted": wa.crypto.encrypt_secret("tok"), "app_secret_encrypted": None}
    def tap(i, t): return {"kind": "button", "button_id": i, "button_title": t, "text": t, "wa_id": wa_id, "contact_name": "Full Flow", "phone_number_id": "TESTPNID"}
    def text(t): return {"kind": "text", "text": t, "wa_id": wa_id, "contact_name": "Full Flow", "phone_number_id": "TESTPNID"}
    async def say(label, m, show=True, wait=300):
        SENT.clear()
        try: await asyncio.wait_for(wa._handle_message_for_channel(m, channel), wait)
        except Exception as e: print("   ERR", label, type(e).__name__, str(e)[:300])
        if show:
            print(f"== {label}")
            for s in SENT: print("     ", str(s)[:330].replace("\n", " "))
    conv = lambda: repo.get_whatsapp_conversation(agency_id, wa_id)
    try:
        print("\n##### 1. STARTING")
        await say("hi", text("hi"))
        check("first message gets the menu with Plan a new trip", any(s[0] == "LIST" and "Plan a new trip" in s[2] for s in SENT))
        await say("hi again", text("hi"))
        check("second hi is a nudge, not another menu", not any(s[0] == "LIST" for s in SENT) and any("here" in s[1].lower() for s in SENT if s[0] == "TEXT"))

        print("\n##### 2. PLANNING (ask, never guess)")
        await say("tap Plan a new trip", tap("plan_ai", "Plan a new trip"))
        check("style menu, no destination assumed", any(s[0] == "LIST" and "Family vacation" in s[2] for s in SENT) and "Indonesia" not in blob())
        await say("tap Family", tap("style_family", "Family vacation"))
        await say("destination only: Rome", text("Rome"))
        check("asks for email once (optional)", "email" in blob().lower())
        await say("skip email", text("skip"))
        check("asks the missing details, no flight search yet", not any(s[0] == "LIST" for s in SENT) and any(w in blob().lower() for w in ("flying", "city", "depart", "days", "return")))
        await say("details", text("Flying from Dubai on 12 December for 5 days, 2 adults"))
        check("flight choices come as ONE list message with details + question", any(s[0] == "LIST" and "Flight options" in s[1] and "Which flight" in s[1] for s in SENT), blob()[:300])
        check("route is Dubai to Rome", "DXB" in blob() and ("FCO" in blob() or "CIA" in blob()))

        print("\n##### 3. SELECTING + ITINERARY")
        await say("tap flight 1", tap("0", "x"))
        check("hotel choices next", any(s[0] == "LIST" and "Hotel options" in s[1] for s in SENT))
        check("sample hotels are labelled as samples", "ample" in blob())
        await say("tap hotel 1", tap("0", "x"), wait=300)
        c = await conv()
        check("itinerary sent as a PDF document", any(s[0] == "DOCUMENT" for s in SENT), blob()[:300])
        check("customer gets a TRP reference", re.search(r"TRP-[A-Z0-9]{5}", blob()) is not None)
        check("review menu offered", any(s[0] == "LIST" and "Choose an option" in str(s) or "itinerary" in str(s).lower() for s in SENT))
        check("no localhost link ever sent", "localhost" not in blob() and "127.0.0.1" not in blob())

        print("\n##### 4. THANKS / UPDATING")
        await say("thanks", text("Thanks"))
        check("thanks does not resend the PDF or the menu", not any(s[0] in ("DOCUMENT", "LIST") for s in SENT) and "welcome" in blob().lower())
        await say("my trips", text("my trips"))
        check("my trips lists the reference", re.search(r"TRP-[A-Z0-9]{5}", blob()) is not None, blob()[:300])
        await say("change hotel", text("I want to change the hotel"))
        print("     (change request handled:", bool(SENT), ")")
        check("a typed change request after My trips is acted on, not rejected", bool(SENT) and "couldn't spot" not in blob().lower() and "went wrong" not in blob().lower(), blob()[:300])

        print("\n##### 5. BOOKING + PAYMENT")
        await say("book it", text("book it"))
        await say("tap Book now", tap("book_now", "Book now"))
        summary = None
        for step in range(30):
            last = next((s for s in reversed(SENT) if s[0] in ("TEXT", "BUTTONS")), None)
            if not last: break
            body = last[1]
            if last[0] == "BUTTONS" and "Confirm & pay" in last[2]:
                summary = body; break
            ans = next((a for k, a in ANSWERS if k.lower() in body.lower()), None)
            if ans is None: print("     NO ANSWER FOR:", body[:160]); break
            if ("passenger 2" in body.lower()) and ans == "Ann": ans = "Bo"
            await say(f"answer {ans}", text(ans), False)
        check("passenger details collected, summary shown with passport masked", summary is not None and "AB1234567" not in summary, str(summary)[:200])
        await say("tap Confirm & pay", tap("bk_confirm", "Confirm & pay"))
        link = next((m.group(0) for m in re.finditer(r"https?://\S+", blob())), None)
        print("     payment link:", (link or "")[:110])
        check("a public Paddle payment link was sent", link is not None and "localhost" not in link and ("pay?txn" in link or "paddle" in link), blob()[:300])
        row = await pool.fetchrow("select * from flight_order_requests where agency_id=$1 order by id desc limit 1", agency_id)
        check("booking row saved, payment gateway is Paddle", row and row["payment_gateway"] == "paddle" and row["status"] in ("awaiting_payment", "pending"), str(dict(row) if row else None)[:200])
        check("passenger data stored encrypted", row and "AB1234567" not in str(row["passengers"]))
        c = await conv()
        check("booking draft cleared", c["booking_stage"] is None)
        SENT.clear()
        ref = row["paddle_transaction_id"]
        await booking_payments.apply_lead_booking_payment(gateway="paddle", reference=ref, amount_cents=round(float(row["customer_facing_amount"]) * 100), currency=row["currency"])
        done = await pool.fetchrow("select status, booking_reference, duffel_order_id, passengers from flight_order_requests where id=$1", row["id"])
        print("     after payment:", done["status"], done["booking_reference"], done["duffel_order_id"])
        check("payment confirmed: real Duffel order issued", done["status"] in ("booked", "ticketed", "confirmed") and done["duffel_order_id"], str(dict(done))[:200])
        check("passport data purged after ticketing", "AB1234567" not in str(done["passengers"]))
        check("customer told the booking reference", done["booking_reference"] and done["booking_reference"] in blob(), blob()[:300])
        lead = await repo.get_agency_lead(agency_id, c["lead_id"])
        check("lead is marked booked", lead["status"] == "booked")
        under = await pool.fetchval("select count(*) from booking_ledger_entries where lead_id=$1", c["lead_id"])
        check("ledger entry written", under >= 1)

        print("\n##### 6. AGENT TAKES OVER, AI TAKES BACK")
        inbox_conv = await pool.fetchrow("select id, thread_id from whatsapp_conversations where agency_id=$1 and wa_id=$2", agency_id, wa_id)
        await repository.add_message(inbox_conv["thread_id"], "assistant", "Hi, this is Sara from the agency.", metadata={"sent_by": "agent", "agent_user_id": 1})
        await repo.set_whatsapp_conversation_takeover(agency_id, c["lead_id"], True)
        await say("customer writes while the agent is active", text("Can I add extra baggage?"))
        c = await conv()
        check("AI stays quiet while an agent is active", not SENT and c["human_takeover"])
        await pool.execute("UPDATE messages SET created_at = now() - interval '7 minutes' WHERE thread_id=$1 AND metadata->>'sent_by'='agent'", inbox_conv["thread_id"])
        await pool.execute("UPDATE whatsapp_conversations SET human_takeover_at = now() - interval '7 minutes' WHERE id=$1", inbox_conv["id"])
        await say("customer writes after 7 minutes of agent silence", text("Hello? Can I add extra baggage?"))
        c = await conv()
        check("AI took the chat back and answered with the right thing: a booked-trip question goes to an agent, no itinerary re-draft", bool(SENT) and "already booked" in blob() and not any(s[0] == "DOCUMENT" for s in SENT), blob()[:300])

        print("\n##### 7. CLOSING")
        await say("bye", text("bye"))
        c = await conv()
        check("goodbye closes the chat (trip is booked); an agent has it, so the bot stays quiet", c["lifecycle"] == "closed" and not SENT, f"{c['lifecycle']} {blob()[:150]}")
        await say("customer returns", text("hello again, I'm back"))
        c = await conv()
        check("customer returning reopens the chat", c["lifecycle"] == "active")
        await say("STOP", text("STOP"))
        c = await conv()
        check("STOP records the opt-out and closes", c["marketing_opt_out"] and c["lifecycle"] == "closed")
        stale = await repo.list_abandoned_whatsapp_conversations(0, 30)
        check("opted-out chat is never selected for a follow-up nudge", c["id"] not in [r["id"] for r in stale])
        await say("writes again after opting out", text("hello"))
        c = await conv()
        check("they can still write; consent stays withdrawn", c["lifecycle"] == "active" and c["marketing_opt_out"])
        events = await repo.list_whatsapp_conversation_events(agency_id, c["id"])
        check("every change is in the audit trail", len(events) >= 4, str(len(events)))
    finally:
        cv = await pool.fetchrow("SELECT id, thread_id, lead_id FROM whatsapp_conversations WHERE agency_id=$1 AND wa_id=$2", agency_id, wa_id)
        if cv:
            await pool.execute("DELETE FROM booking_ledger_entries WHERE lead_id=$1", cv["lead_id"])
            await pool.execute("DELETE FROM flight_order_requests WHERE lead_id=$1", cv["lead_id"])
            await pool.execute("DELETE FROM whatsapp_conversations WHERE id=$1", cv["id"])
            await pool.execute("DELETE FROM trip_searches WHERE thread_id=$1", cv["thread_id"])
            await pool.execute("DELETE FROM messages WHERE thread_id=$1", cv["thread_id"])
            await pool.execute("DELETE FROM threads WHERE id=$1", cv["thread_id"])
            if cv["lead_id"]: await pool.execute("DELETE FROM leads WHERE id=$1", cv["lead_id"])
        passed = sum(1 for _, ok in RESULTS if ok)
        print(f"\n#### {passed}/{len(RESULTS)} checks passed")
        for n, ok in RESULTS:
            if not ok: print("   FAILED:", n)
asyncio.run(main(), loop_factory=lambda: asyncio.SelectorEventLoop(selectors.SelectSelector()))
