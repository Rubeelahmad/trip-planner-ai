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
    r"forget (everything|all) (you|that)",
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

MAX_INPUT_CHARS = 4000
MAX_OUTPUT_CHARS = 12000


def redact_pii(text: str) -> str:
    text = EMAIL_RE.sub("[redacted-email]", text)
    text = CREDIT_CARD_RE.sub("[redacted-number]", text)
    text = PHONE_RE.sub("[redacted-phone]", text)
    return text
