"""Best-effort IP -> city geolocation, used only to fill in a traveler's
departure city when they don't mention one in the conversation — this is
strictly a convenience auto-fill, never a blocking step: any failure (the
free API being unreachable, an unrecognized IP) just means no auto-fill
happens, exactly as if this feature didn't exist.

Uses ip-api.com's free tier (no API key, ~45 requests/minute per source
IP — generous for this use case since results are also cached in-process).
"""
import ipaddress
import logging
from typing import TypedDict

import httpx
from app.tools.http import new_client

logger = logging.getLogger("trip_planner.tools.geolocation")

_IP_API_URL = "http://ip-api.com/json/{ip}"
# No `{ip}` at all — ip-api.com geolocates whoever is making *this* HTTP
# request instead. Used as the fallback below.
_IP_API_SELF_URL = "http://ip-api.com/json/"
_FIELDS = "status,city,regionName,country,countryCode,lat,lon"
_SELF_CACHE_KEY = "__self__"  # never a valid IP string, so it can't collide

# Small in-process cache — a given deployment sees the same handful of
# visitor IPs repeatedly within a session; no need to hit the free API (or
# its rate limit) again for each new thread from the same traveler. Capped
# and cleared wholesale rather than LRU-evicted: simplest thing that can't
# grow unbounded, and this is a low-stakes convenience cache, not
# correctness-critical state.
_CACHE: dict[str, "GeoLocation | None"] = {}
_CACHE_MAX = 5000


class GeoLocation(TypedDict):
    city: str | None
    region: str | None
    country: str | None
    country_code: str | None
    lat: float | None
    lon: float | None


def _is_public_ip(ip: str) -> bool:
    try:
        addr = ipaddress.ip_address(ip)
    except ValueError:
        return False
    # Loopback/private/link-local/reserved covers 127.0.0.1, 10.x/172.16.x/
    # 192.168.x, ::1, etc. — every case where there's no real public
    # location to look up (any local/dev deployment, most CI, a LAN).
    return not (addr.is_private or addr.is_loopback or addr.is_link_local or addr.is_reserved or addr.is_multicast)


def _parse(data: dict) -> GeoLocation | None:
    if data.get("status") != "success":
        return None
    return {
        "city": data.get("city") or None,
        "region": data.get("regionName") or None,
        "country": data.get("country") or None,
        "country_code": (data.get("countryCode") or None),
        "lat": data.get("lat"),
        "lon": data.get("lon"),
    }


async def _fetch(url: str) -> GeoLocation | None:
    try:
        async with new_client(timeout=4) as client:
            resp = await client.get(url, params={"fields": _FIELDS})
            resp.raise_for_status()
            return _parse(resp.json())
    except (httpx.HTTPError, ValueError) as e:  # ValueError: bad JSON
        logger.info("IP geolocation lookup failed for this request (falling back to no auto-fill): %s", e)
        return None


async def locate_ip(ip: str | None) -> GeoLocation | None:
    """Returns a best-effort location for the given IP, or None if it
    can't be determined (never raises).

    When `ip` is private/loopback (127.0.0.1, 192.168.x.x, ...) — meaning
    the browser, frontend and backend are almost certainly all the same
    machine, as in local development — there's no real "client IP" to look
    up at all. Rather than giving up (which previously left `origin`
    completely unset, and the flight-search LLM would then guess a
    plausible-sounding airport out of thin air instead of asking), this
    falls back to asking ip-api.com to geolocate whoever is making *this*
    request — i.e. this server's own outbound connection — which in that
    exact same-machine situation correctly resolves to where the developer
    actually is. In a real multi-host production deployment this branch
    essentially never triggers: a genuine remote client's IP is basically
    never private/loopback."""
    if not ip:
        return None
    if _is_public_ip(ip):
        cache_key, url = ip, _IP_API_URL.format(ip=ip)
    else:
        cache_key, url = _SELF_CACHE_KEY, _IP_API_SELF_URL

    if cache_key in _CACHE:
        return _CACHE[cache_key]

    result = await _fetch(url)

    if len(_CACHE) >= _CACHE_MAX:
        _CACHE.clear()
    _CACHE[cache_key] = result
    return result


def display_label(loc: GeoLocation) -> str | None:
    """'Dubai, United Arab Emirates' — the kind of free-text city name the
    flight-search tool already expects as an origin."""
    parts = [p for p in (loc.get("city"), loc.get("country")) if p]
    return ", ".join(parts) if parts else None
