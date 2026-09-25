"""Shared OAuth2 client for Amadeus Self-Service APIs (free sandbox tier).

Sign up for free test credentials at https://developers.amadeus.com/register
"""
import time

import httpx

from app.config import settings

_token_cache: dict = {"access_token": None, "expires_at": 0}


class AmadeusNotConfigured(Exception):
    pass


async def _get_token() -> str:
    if not settings.amadeus_api_key or not settings.amadeus_api_secret:
        raise AmadeusNotConfigured(
            "AMADEUS_API_KEY / AMADEUS_API_SECRET are not set. "
            "Get free sandbox credentials at https://developers.amadeus.com/register"
        )

    now = time.time()
    if _token_cache["access_token"] and now < _token_cache["expires_at"] - 30:
        return _token_cache["access_token"]

    url = f"{settings.amadeus_base_url}/v1/security/oauth2/token"
    payload = {
        "grant_type": "client_credentials",
        "client_id": settings.amadeus_api_key,
        "client_secret": settings.amadeus_api_secret,
    }
    async with httpx.AsyncClient(timeout=15) as client:
        resp = await client.post(url, data=payload)
        resp.raise_for_status()
        data = resp.json()

    _token_cache["access_token"] = data["access_token"]
    _token_cache["expires_at"] = now + data["expires_in"]
    return _token_cache["access_token"]


async def amadeus_get(path: str, params: dict) -> dict:
    token = await _get_token()
    url = f"{settings.amadeus_base_url}{path}"
    headers = {"Authorization": f"Bearer {token}"}
    async with httpx.AsyncClient(timeout=20) as client:
        resp = await client.get(url, params=params, headers=headers)
        resp.raise_for_status()
        return resp.json()
