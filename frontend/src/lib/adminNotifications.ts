"use client";

/** The Super Admin's notification bell: one shared store for the whole tab (the desktop and mobile headers both show the bell, and two
 * copies must not mean two connections). The list lives on the server and stays until dismissed; this keeps the browser in step with it:
 * a first fetch, a live WebSocket push for new requests, and a slow poll as a safety net in case the socket is blocked or asleep. */
import { useEffect, useSyncExternalStore } from "react";
import { adminApi, adminWebSocketUrl, type AdminNotification } from "@/lib/b2bApi";
import { toast } from "@/components/ui/toast";

export interface AdminNotificationsState {
  items: AdminNotification[];
  count: number;
  loaded: boolean;
  error: string | null;
}

let state: AdminNotificationsState = { items: [], count: 0, loaded: false, error: null };
const subscribers = new Set<() => void>();
let users = 0;
let socket: WebSocket | null = null;
let reconnectTimer: ReturnType<typeof setTimeout> | null = null;
let reconnectDelay = 1000;
let pollTimer: ReturnType<typeof setInterval> | null = null;

function set(next: Partial<AdminNotificationsState>) {
  state = { ...state, ...next };
  subscribers.forEach((fn) => fn());
}

async function refresh() {
  try {
    const res = await adminApi.notifications();
    set({ items: res.items, count: res.count, loaded: true, error: null });
  } catch (e) {
    set({ loaded: true, error: e instanceof Error ? e.message : "Could not load notifications." });
  }
}

function connect() {
  const url = adminWebSocketUrl();
  if (!url || typeof window === "undefined") return;
  if (socket && (socket.readyState === WebSocket.OPEN || socket.readyState === WebSocket.CONNECTING)) return;
  try {
    socket = new WebSocket(url);
  } catch {
    scheduleReconnect();
    return;
  }
  socket.onopen = () => {
    reconnectDelay = 1000;
    void refresh(); // anything raised while the socket was down
  };
  socket.onmessage = (ev) => {
    try {
      const msg = JSON.parse(ev.data) as
        | { type: "admin_notification"; notification: AdminNotification; count: number }
        | { type: "admin_notification_count"; count: number };
      if (msg.type === "admin_notification") {
        if (!state.items.some((i) => i.id === msg.notification.id)) {
          set({ items: [msg.notification, ...state.items], count: msg.count });
          toast.info(msg.notification.body || msg.notification.title, { title: msg.notification.title, href: msg.notification.link ?? undefined });
        }
      } else if (msg.type === "admin_notification_count") {
        // Another tab (or admin) dismissed something: re-read the list so this tab matches.
        if (msg.count !== state.count) void refresh();
      }
    } catch {
      // ignore malformed frames
    }
  };
  socket.onclose = () => {
    socket = null;
    if (users > 0) scheduleReconnect();
  };
  socket.onerror = () => socket?.close();
}

function scheduleReconnect() {
  if (reconnectTimer) return;
  reconnectTimer = setTimeout(() => {
    reconnectTimer = null;
    connect();
  }, reconnectDelay);
  reconnectDelay = Math.min(reconnectDelay * 2, 30_000);
}

function start() {
  users += 1;
  if (users > 1) return;
  void refresh();
  connect();
  pollTimer = setInterval(() => void refresh(), 30_000);
}

function stop() {
  users = Math.max(0, users - 1);
  if (users > 0) return;
  socket?.close();
  socket = null;
  if (reconnectTimer) clearTimeout(reconnectTimer);
  reconnectTimer = null;
  if (pollTimer) clearInterval(pollTimer);
  pollTimer = null;
  state = { items: [], count: 0, loaded: false, error: null };
}

export async function dismissNotification(id: number) {
  const before = state;
  set({ items: state.items.filter((i) => i.id !== id), count: Math.max(0, state.count - 1) }); // instant; the server confirms below
  try {
    const res = await adminApi.dismissNotification(id);
    set({ count: res.count });
  } catch {
    set({ items: before.items, count: before.count });
    toast.error("Could not dismiss that notification. Please try again.");
  }
}

export async function dismissAllNotifications() {
  const before = state;
  set({ items: [], count: 0 });
  try {
    await adminApi.dismissAllNotifications();
  } catch {
    set({ items: before.items, count: before.count });
    toast.error("Could not dismiss the notifications. Please try again.");
  }
}

const subscribe = (fn: () => void) => {
  subscribers.add(fn);
  return () => {
    subscribers.delete(fn);
  };
};
const getSnapshot = () => state;
const getServerSnapshot = (): AdminNotificationsState => ({ items: [], count: 0, loaded: false, error: null });

/** The bell's data. Opening any bell starts the shared connection; the last one to unmount closes it. */
export function useAdminNotifications(): AdminNotificationsState {
  useEffect(() => {
    start();
    return stop;
  }, []);
  return useSyncExternalStore(subscribe, getSnapshot, getServerSnapshot);
}
