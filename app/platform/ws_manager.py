"""In-process WebSocket fan-out for agency dashboards — pushes a small
event whenever a lead's WhatsApp conversation changes, so the dashboard
can refetch and show a notification instead of the agency having to
refresh the page to see a new message.

Same single-process tradeoff as app/agents/runner.py's `_thread_locks`: a
plain in-memory dict of live connections only reaches clients connected to
*this* server process. A multi-instance deployment would need a pub/sub
broker (Redis, Postgres LISTEN/NOTIFY) fanning events out across
processes instead — noted as a scaling follow-up, not needed for a single
uvicorn worker.
"""
import asyncio
import logging

from fastapi import WebSocket

logger = logging.getLogger("trip_planner.platform.ws")


class ConnectionManager:
    def __init__(self) -> None:
        self._connections: dict[int, set[WebSocket]] = {}
        self._lock = asyncio.Lock()

    async def connect(self, agency_id: int, ws: WebSocket) -> None:
        await ws.accept()
        async with self._lock:
            self._connections.setdefault(agency_id, set()).add(ws)

    async def disconnect(self, agency_id: int, ws: WebSocket) -> None:
        async with self._lock:
            sockets = self._connections.get(agency_id)
            if sockets is not None:
                sockets.discard(ws)
                if not sockets:
                    del self._connections[agency_id]

    async def broadcast(self, agency_id: int, event: dict) -> None:
        async with self._lock:
            sockets = list(self._connections.get(agency_id, ()))
        for ws in sockets:
            try:
                await ws.send_json(event)
            except Exception:  # noqa: BLE001 — a dead/slow socket must not break the broadcast for everyone else
                logger.info("dropping a stale agency websocket connection", exc_info=True)
                await self.disconnect(agency_id, ws)


manager = ConnectionManager()
