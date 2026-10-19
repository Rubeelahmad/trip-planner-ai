"""One place to create outbound HTTP clients.

`httpx.AsyncClient(...)` builds a fresh SSL context on construction, which
means loading the whole CA bundle — measured at ~0.5s of pure CPU each time
on this setup, executed on the event loop. Creating a client per Duffel /
weather / geocoding call therefore stalled the entire server (every other
request included) for half a second per call: a Popular Searches build,
which makes ~28 such calls, blocked the loop for ~14s in total.

The context is built once, at import (i.e. at startup), and shared. Sharing
an `ssl.SSLContext` between clients is safe; each call still gets its own
short-lived client, so nothing about connection or lifecycle handling changes.
"""
import ssl

import certifi
import httpx

_SSL_CONTEXT = ssl.create_default_context(cafile=certifi.where())


def new_client(timeout: float = 15, **kwargs) -> httpx.AsyncClient:
    return httpx.AsyncClient(timeout=timeout, verify=_SSL_CONTEXT, **kwargs)
