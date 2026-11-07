"""The Super Admin's notification bell: what is waiting (REST), and a push channel so a new request shows up without a refresh.

The REST endpoints sit behind `require_super_admin` like the rest of /api/admin. The WebSocket cannot send an Authorization header, so,
as for the agency channel, the dashboard's own token is passed as a query parameter and the user is re-checked against the database."""
import jwt
from fastapi import APIRouter, Depends, HTTPException, Query, WebSocket, WebSocketDisconnect

from app.platform import admin_alerts, repo, ws_manager
from app.platform.deps import CurrentUser, require_super_admin
from app.platform.security import decode_access_token

router = APIRouter(prefix="/api/admin/notifications", tags=["admin-notifications"], dependencies=[Depends(require_super_admin)])
ws_router = APIRouter(prefix="/api/admin/notifications", tags=["admin-notifications"])


@router.get("")
async def list_notifications(limit: int = Query(default=100, ge=1, le=200)):
    items, count = await admin_alerts.list_active(limit)
    return {"items": items, "count": count}


@router.post("/dismiss-all")
async def dismiss_all(admin: CurrentUser = Depends(require_super_admin)):
    return {"dismissed": await admin_alerts.dismiss_all(admin.id), "count": 0}


@router.post("/{notification_id}/dismiss")
async def dismiss_notification(notification_id: int, admin: CurrentUser = Depends(require_super_admin)):
    if not await admin_alerts.dismiss(notification_id, admin.id):
        raise HTTPException(status_code=404, detail="Notification not found or already dismissed.")
    return {"ok": True, "count": await admin_alerts.count_active()}


@ws_router.websocket("/ws")
async def admin_ws(ws: WebSocket, token: str = Query(default="")):
    try:
        user_id = int(decode_access_token(token)["sub"])
    except (jwt.PyJWTError, KeyError, ValueError, TypeError):
        await ws.close(code=4401)
        return
    user = await repo.get_user_auth_state(user_id)
    if user is None or not user["is_active"] or user["role"] != "super_admin":
        await ws.close(code=4401)
        return
    await ws_manager.manager.connect(admin_alerts.PLATFORM_CHANNEL, ws)
    try:
        while True:
            await ws.receive_text()        # server -> client only; this just waits for the browser to go away
    except WebSocketDisconnect:
        pass
    finally:
        await ws_manager.manager.disconnect(admin_alerts.PLATFORM_CHANNEL, ws)
