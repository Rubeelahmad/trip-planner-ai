/**
 * One shared WebSocket connection to the agency's realtime channel (see
 * app/platform/ws_manager.py) — opened once per browser tab (from
 * DashboardShell), not per component, so ten open lead drawers don't mean
 * ten open sockets. Components subscribe/unsubscribe to get notified of
 * new WhatsApp activity without re-fetching the page.
 */
import { useEffect } from "react";
import { agencyWebSocketUrl } from "@/lib/b2bApi";

export interface WhatsAppRealtimeEvent {
  type: "whatsapp_message";
  wa_id: string;
  /** "received" = fired the moment a customer's message arrives (before the AI replies). */
  phase?: "received" | "status";
  /** Only on "received": who wrote, so a notification can name them. */
  message_id?: string;
  conversation_id?: number | null;
  /** On "received": true when the AI (not a person) is about to answer, i.e. show "typing…". */
  ai_will_reply?: boolean;
  name?: string | null;
  phone?: string | null;
  email?: string | null;
  preview?: string | null;
  trip_ref?: string | null;
}

type Listener = (event: WhatsAppRealtimeEvent) => void;

const listeners = new Set<Listener>();
let socket: WebSocket | null = null;
let reconnectTimer: ReturnType<typeof setTimeout> | null = null;
let reconnectDelay = 1000;

function scheduleReconnect() {
  if (reconnectTimer) return;
  reconnectTimer = setTimeout(() => {
    reconnectTimer = null;
    connect();
  }, reconnectDelay);
  reconnectDelay = Math.min(reconnectDelay * 2, 30_000);
}

function connect() {
  const url = agencyWebSocketUrl();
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
  };
  socket.onmessage = (ev) => {
    try {
      const data = JSON.parse(ev.data) as WhatsAppRealtimeEvent;
      if (data?.type === "whatsapp_message") {
        listeners.forEach((fn) => fn(data));
      }
    } catch {
      // ignore malformed frames
    }
  };
  socket.onclose = () => {
    socket = null;
    if (listeners.size > 0) scheduleReconnect();
  };
  socket.onerror = () => {
    socket?.close();
  };
}

function ensureConnected() {
  if (!socket) connect();
}

/** Opens the shared connection (idempotent) and calls `onEvent` for every
 * WhatsApp activity event for as long as the component is mounted. */
export function useWhatsAppRealtime(onEvent: Listener, enabled: boolean = true) {
  useEffect(() => {
    if (!enabled) return;
    listeners.add(onEvent);
    ensureConnected();
    return () => {
      listeners.delete(onEvent);
      if (listeners.size === 0) {
        socket?.close();
        socket = null;
        if (reconnectTimer) {
          clearTimeout(reconnectTimer);
          reconnectTimer = null;
        }
      }
    };
  }, [onEvent, enabled]);
}
