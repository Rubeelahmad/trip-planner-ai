"""What a customer's message says about the conversation itself — not the trip.

Pure text rules (no database), so they can be tested exhaustively:

* opt_out    "STOP", "unsubscribe", "don't message me" — consent withdrawn.
* goodbye    "bye", "talk later" — they are leaving now.
* wrap_up    "that's all", "I'm done" — finished, may still want a summary.
* pause      "I'll decide later", "let me think" — coming back, don't chase.

A bare "thanks" is deliberately NOT a signal: it is a courtesy as often as a
goodbye, so it never closes anything on its own.
"""
import re

_END = r"[\s.!،؟?]*$"
_OPT_OUT = re.compile(
    r"^\s*(?:please\s+)?(?:unsubscribe|opt[\s-]?out|stop\s+(?:messaging|texting|contacting|sending|all)(?:\s+me)?|"
    r"(?:do\s*not|don'?t|dont)\s+(?:contact|message|text|email)\s+me(?:\s+again)?|"
    r"stop\s+(?:the\s+)?(?:messages|notifications|follow[\s-]?ups?)|"
    r"لا\s+تراسلني|إلغاء\s+الاشتراك|الغاء\s+الاشتراك|ايقاف\s+الرسائل|إيقاف\s+الرسائل)" + _END,
    re.IGNORECASE,
)
_BARE_STOP = re.compile(r"^\s*stop" + _END, re.IGNORECASE)
_GOODBYE = re.compile(
    r"^\s*(?:(?:ok(?:ay)?|thanks?(?:\s+you)?|thank\s+you|great|cool)[\s,.!-]*)*"
    r"(?:bye(?:\s*bye)?|good\s*bye|see\s+(?:you|ya)(?:\s+later)?|talk\s+(?:to\s+you\s+)?later|ttyl|مع\s+السلامة|وداعا|وداعاً)" + _END,
    re.IGNORECASE,
)
_WRAP_UP = re.compile(
    r"^\s*(?:(?:ok(?:ay)?|thanks?(?:\s+you)?|thank\s+you|great)[\s,.!-]*)*"
    r"(?:that'?s\s+(?:all|it)(?:\s+for\s+now)?|that\s+is\s+all|i'?m\s+(?:done|all\s+set|good)|all\s+set|nothing\s+else|no\s+more\s+questions)" + _END,
    re.IGNORECASE,
)
_PAUSE = re.compile(
    r"\b(?:i(?:'ll|\s+will)\s+(?:decide|think|let\s+you\s+know|get\s+back(?:\s+to\s+you)?)(?:\s+(?:about\s+it|later|tomorrow))?|"
    r"decide\s+later|let\s+me\s+think(?:\s+about\s+it)?|maybe\s+later|not\s+now|need\s+(?:some\s+)?time\s+to\s+(?:think|decide))\b",
    re.IGNORECASE,
)


def classify(text: str, *, in_booking: bool = False) -> str | None:
    """'opt_out' | 'goodbye' | 'wrap_up' | 'pause' | None. A bare "stop" while
    passenger details are being collected means *cancel the booking*, so it is
    left for that flow and not treated as withdrawing consent."""
    t = (text or "").strip()
    if not t or len(t) > 120:
        return None
    if _OPT_OUT.match(t) or (not in_booking and _BARE_STOP.match(t)):
        return "opt_out"
    if _GOODBYE.match(t):
        return "goodbye"
    if _WRAP_UP.match(t):
        return "wrap_up"
    if _PAUSE.search(t) and len(t.split()) <= 12:
        return "pause"
    return None


def closing_state(*, has_unbooked_trip: bool, opted_out: bool) -> str:
    """Where a finished conversation goes: follow_up_required only if there is
    an unbooked trip worth a nudge AND the customer hasn't withdrawn consent."""
    return "follow_up_required" if has_unbooked_trip and not opted_out else "closed"
