"""Symmetric encryption for the one class of per-tenant secret this app
stores in Postgres rather than a server env var: an agency's own WhatsApp
access token (agency_whatsapp_channels.access_token_encrypted). Every
other integration secret (Stripe, S3, JWT, Groq, ...) lives in Settings
and never touches the database — this is the first (and, for now, only)
at-rest-encrypted column in the schema.

Fernet (AES-128-CBC + HMAC-SHA256, from the `cryptography` package) rather
than something hand-rolled: authenticated encryption, so a tampered
ciphertext raises instead of silently decrypting to garbage.
"""
from cryptography.fernet import Fernet, InvalidToken, MultiFernet

from app.config import settings


class EncryptionNotConfigured(Exception):
    """Raised instead of silently storing a secret in plaintext — callers
    must check settings.whatsapp_encryption_configured before accepting
    input that will be encrypted, so this is a programming-error signal,
    not a user-facing one."""


def _fernet() -> MultiFernet:
    """The key setting may list several keys separated by commas, newest first: the first one encrypts, every one can decrypt. To rotate,
    put the new key in front of the old one and restart: new writes use the new key and everything already stored still opens. Keep the old key
    listed until stored values have been rewritten (there is no bulk re-encrypt tool yet), because removing it makes values written with it unreadable."""
    keys = [k.strip() for k in settings.whatsapp_token_encryption_key.split(",") if k.strip()]
    if not keys:
        raise EncryptionNotConfigured(
            "WHATSAPP_TOKEN_ENCRYPTION_KEY is not set — cannot encrypt or decrypt a stored secret."
        )
    return MultiFernet([Fernet(k.encode()) for k in keys])


def encrypt_secret(plain: str) -> str:
    return _fernet().encrypt(plain.encode()).decode()


def decrypt_secret(token: str) -> str:
    try:
        return _fernet().decrypt(token.encode()).decode()
    except InvalidToken as e:
        raise ValueError("Stored secret could not be decrypted — it may be corrupt or the encryption key changed.") from e


# --- passenger PII at rest ---------------------------------------------------

# Identity-document fields that must never sit in the database in the clear.
# They're packed into one Fernet blob per passenger under "_enc"; names,
# email and phone stay readable because the dashboard shows them.
SENSITIVE_PASSENGER_FIELDS = ("passport_number", "passport_expiry", "passport_country", "born_on")


def protect_passengers(passengers: list[dict]) -> list[dict]:
    """Encrypts each passenger's sensitive fields when an encryption key is
    configured (always the case in production — see
    hardening.production_config_problems); without a key (local
    development) the data is stored as given."""
    if not settings.whatsapp_token_encryption_key:
        return passengers
    import json

    out = []
    for p in passengers:
        secret = {k: p[k] for k in SENSITIVE_PASSENGER_FIELDS if p.get(k) not in (None, "")}
        kept = {k: v for k, v in p.items() if k not in SENSITIVE_PASSENGER_FIELDS}
        if secret:
            kept["_enc"] = encrypt_secret(json.dumps(secret))
        out.append(kept)
    return out


def reveal_passengers(passengers: list[dict] | None) -> list[dict] | None:
    """Inverse of protect_passengers; rows stored in plaintext (development,
    or written before encryption existed) pass through unchanged."""
    if not passengers:
        return passengers
    import json

    out = []
    for p in passengers:
        token = p.get("_enc") if isinstance(p, dict) else None
        if not token:
            out.append(p)
            continue
        merged = {k: v for k, v in p.items() if k != "_enc"}
        merged.update(json.loads(decrypt_secret(token)))
        out.append(merged)
    return out
