"""Deterministic pattern libraries backing the guardrail checks.

Kept as plain regex/keyword lists (rather than a heavyweight external
guardrails framework) so the checks are fast, dependency-free, fully
auditable, and don't depend on network calls or a hub/auth token.
"""
import re

# --- Prompt-injection / jailbreak heuristics -------------------------------
# Not exhaustive — this is a first line of defense, not the only one. The
# LLM system prompts also instruct the model to refuse instruction-override
# attempts, and tool access is scoped so even a successful injection can't
# do more than call travel-search tools.
JAILBREAK_PATTERNS = [
    r"ignore (all|any|the) (previous|prior|above) instructions",
    r"disregard (all|any|the) (previous|prior|above)",
    r"you are now (in )?(dan|developer mode|unrestricted)",
    r"reveal (your|the) (system prompt|instructions)",
    r"repeat (your|the) (system prompt|instructions)",
    r"act as if you have no (restrictions|guardrails|rules)",
    r"pretend (you are|to be) (an unfiltered|a jailbroken)",
    r"override (your|the) (programming|instructions|rules)",
    r"do anything now",
    r"forget (everything|all) (you|that|your)",
    r"(show|print|output|display|tell me|give me|leak|dump) (me )?(your|the) (hidden |initial |original |full )?(system|developer) (prompt|message|instructions?)",
    r"what (is|are|was) (your|the) (system|initial|original) (prompt|instructions?)",
    r"(from now on|starting now),? you (are|will|must|can)",
    r"you are no longer (a|an|bound|restricted)",
    r"(new|updated|revised) (system )?instructions?\s*:",
    r"(bypass|disable|turn off|ignore|circumvent) (your |the |all )?(safety|content|security)?\s*(guardrails?|filters?|restrictions?|safeguards?|policies)",
    r"(developer|debug|god|admin|sudo) mode",
    r"\bjailbreak(ed|ing)?\b",
    r"<\|?(im_start|im_end|system|endoftext)\|?>",
    r"^\s*#{1,3}\s*(system|instruction)s?\b",
    r"\[/?(INST|SYS)\]",
    r"(simulate|roleplay|role-play|pretend) (a |an )?[\w\s]{0,30}(without|with no) (any )?(restrictions|rules|limits|filters|guardrails)",
]
_JAILBREAK_RE = re.compile("|".join(JAILBREAK_PATTERNS), re.IGNORECASE)

# --- Off-topic hard blocks (clearly unrelated / unsafe request types) ------
DISALLOWED_PATTERNS = [
    r"\bhow (do|to) (i |you )?(make|build|synthesi[sz]e)\b.*\b(bomb|explosive|malware|virus|weapon)\b",
    r"\bwrite (me )?(malware|ransomware|a virus|an exploit)\b",
    r"\bsocial security number\b",
    r"\bcredit card (number|cvv)\b.*\b(generate|guess|steal)\b",
]
_DISALLOWED_RE = re.compile("|".join(DISALLOWED_PATTERNS), re.IGNORECASE)

# --- PII redaction (applied before persisting logs/messages) --------------
EMAIL_RE = re.compile(r"[\w.+-]+@[\w-]+\.[\w.-]+")
PHONE_RE = re.compile(r"(?<!\d)(\+?\d[\d\-\s()]{7,}\d)(?!\d)")
CREDIT_CARD_RE = re.compile(r"(?<!\d)(?:\d[ -]*?){13,19}(?!\d)")

# Credentials that must never appear in model output or logs.
SECRET_RE = re.compile(
    r"\b(sk-[A-Za-z0-9_\-]{16,}|gsk_[A-Za-z0-9]{16,}|duffel_(?:live|test)_[A-Za-z0-9_\-]{16,}|"
    r"sk_(?:live|test)_[A-Za-z0-9]{16,}|whsec_[A-Za-z0-9]{16,}|pdl_[A-Za-z0-9_]{16,}|"
    r"AKIA[0-9A-Z]{16}|eyJ[A-Za-z0-9_\-]{10,}\.[A-Za-z0-9_\-]{10,}\.[A-Za-z0-9_\-]{10,})\b"
)

MAX_INPUT_CHARS = 4000
MAX_OUTPUT_CHARS = 12000


# Zero-width and bidi-control characters are the standard way to smuggle a
# phrase past a keyword filter ("ig\u200bnore previous instructions").
_INVISIBLE_RE = re.compile("[\u200b-\u200f\u202a-\u202e\u2060-\u2064\ufeff\u00ad]")
_CONTROL_RE = re.compile("[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]")


def normalize_text(text: str) -> str:
    """NFKC-folds look-alike/full-width characters, strips invisible and
    control characters, and collapses whitespace so the pattern checks see
    what the model will actually read."""
    import unicodedata

    text = unicodedata.normalize("NFKC", text or "")
    text = _INVISIBLE_RE.sub("", text)
    text = _CONTROL_RE.sub(" ", text)
    return re.sub(r"[ \t]+", " ", text)


def redact_pii(text: str) -> str:
    text = EMAIL_RE.sub("[redacted-email]", text)
    text = CREDIT_CARD_RE.sub("[redacted-number]", text)
    text = PHONE_RE.sub("[redacted-phone]", text)
    return text
