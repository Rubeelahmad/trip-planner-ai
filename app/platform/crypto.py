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
from cryptography.fernet import Fernet, InvalidToken

from app.config import settings


class EncryptionNotConfigured(Exception):
    """Raised instead of silently storing a secret in plaintext — callers
    must check settings.whatsapp_encryption_configured before accepting
    input that will be encrypted, so this is a programming-error signal,
    not a user-facing one."""


def _fernet() -> Fernet:
    if not settings.whatsapp_token_encryption_key:
        raise EncryptionNotConfigured(
            "WHATSAPP_TOKEN_ENCRYPTION_KEY is not set — cannot encrypt or decrypt a stored secret."
        )
    return Fernet(settings.whatsapp_token_encryption_key.encode())


def encrypt_secret(plain: str) -> str:
    return _fernet().encrypt(plain.encode()).decode()


def decrypt_secret(token: str) -> str:
    try:
        return _fernet().decrypt(token.encode()).decode()
    except InvalidToken as e:
        raise ValueError("Stored secret could not be decrypted — it may be corrupt or the encryption key changed.") from e
