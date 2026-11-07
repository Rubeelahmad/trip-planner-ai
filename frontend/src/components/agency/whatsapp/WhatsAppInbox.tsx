"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import Link from "next/link";
import clsx from "clsx";
import { AlertCircle, Archive, Check, CheckCheck, MoreVertical, PanelRight, ScrollText, ArrowLeft, ArrowDown, Bot, ExternalLink, FileText, Flag, RotateCcw, Search, Send, SquarePen, UserCheck, UserRound, X } from "lucide-react";
import { Avatar, Badge, Button, EmptyState, ErrorNotice, Skeleton, Spinner } from "@/components/ui";
import type { LucideIcon } from "lucide-react";
import { toast } from "@/components/ui/toast";
import { LeadStatusBadge } from "@/components/dashboard/status";
import { ItineraryMarkdown } from "@/components/agency/insights/ItineraryMarkdown";
import { presence } from "@/components/agency/whatsapp/presence";
import { NewChatModal } from "@/components/agency/whatsapp/NewChatModal";
import { ConversationContextPanel, type PanelTab } from "@/components/agency/whatsapp/ConversationContextPanel";
import {
  agencyApi,
  type WhatsAppInboxFilter,
  type WhatsAppInboxItem,
  type WhatsAppInboxPage,
  type WhatsAppMessage,
} from "@/lib/b2bApi";
import { useLanguage } from "@/lib/i18n/LanguageProvider";
import { useWhatsAppRealtime, type WhatsAppRealtimeEvent } from "@/lib/whatsappRealtime";

const PAGE = 40;
const NEAR_BOTTOM_PX = 140;
const FILTERS: { key: WhatsAppInboxFilter; label: string }[] = [
  { key: "all", label: "waInbox.filterAll" },
  { key: "unread", label: "waInbox.filterUnread" },
  { key: "open", label: "waInbox.filterOpen" },
  { key: "mine", label: "waInbox.filterMine" },
  { key: "follow_up", label: "waInbox.filterFollowUp" },
  { key: "handoff", label: "waInbox.filterHandoff" },
  { key: "closed", label: "waInbox.filterClosed" },
];

type ChatMessage = WhatsAppMessage & { pending?: boolean; failed?: boolean };

const LONG_MESSAGE_CHARS = 600;

/** An itinerary or other long AI text: shown as a compact card, not a wall of text. */
function isLongMessage(m: WhatsAppMessage): boolean {
  if (m.role !== "assistant" || m.metadata?.sent_by === "agent") return false;
  return m.content.length > LONG_MESSAGE_CHARS || (m.content.length > 350 && /^#{1,3}\s/m.test(m.content));
}

function plainPreview(content: string, max = 170): string {
  const text = content.replace(/^#{1,6}\s*/gm, "").replace(/[*_`>]/g, "").replace(/\s+/g, " ").trim();
  return text.length > max ? `${text.slice(0, max).trimEnd()}…` : text;
}

function LongMessageCard({ message, onOpenPlans }: { message: WhatsAppMessage; onOpenPlans: () => void }) {
  const { t } = useLanguage();
  const [open, setOpen] = useState(false);
  const heading = /^#{1,3}\s*(.+)$/m.exec(message.content)?.[1]?.replace(/[*_`]/g, "").trim();
  return (
    <div className="w-full">
      <div className="flex items-start gap-2.5">
        <span className="grid h-9 w-9 shrink-0 place-items-center rounded-lg bg-brand/10 text-brand"><ScrollText className="h-4 w-4" /></span>
        <div className="min-w-0 flex-1">
          <p className="truncate text-xs font-bold">{t("waInbox.longTitle")}{heading ? ` · ${heading}` : ""}</p>
          <p className="mt-0.5 text-xs text-foreground/80">{plainPreview(message.content)}</p>
          <p className="mt-1 text-[11px] text-muted">{t("waInbox.longHint")}</p>
        </div>
      </div>
      <div className="mt-2 flex flex-wrap gap-1.5">
        <button onClick={() => setOpen((o) => !o)} className="rounded-lg border border-border bg-background px-2.5 py-1 text-[11px] font-semibold hover:border-brand/40" aria-expanded={open}>
          {open ? t("waInbox.hideFull") : t("waInbox.viewFull")}
        </button>
        <button onClick={onOpenPlans} className="rounded-lg bg-brand px-2.5 py-1 text-[11px] font-semibold text-white">{t("waInbox.viewPlans")}</button>
      </div>
      {open && (
        <div className="mt-2 max-h-80 overflow-y-auto rounded-lg border border-border bg-background p-3">
          <ItineraryMarkdown markdown={message.content} />
        </div>
      )}
    </div>
  );
}

/** Newest id wins; ids from the server are unique, optimistic ones are negative. */
function mergeMessages(current: ChatMessage[], incoming: ChatMessage[]): ChatMessage[] {
  const byId = new Map<number, ChatMessage>();
  for (const m of current) byId.set(m.id, m);
  for (const m of incoming) byId.set(m.id, m);
  return [...byId.values()].sort((a, b) => (a.created_at === b.created_at ? a.id - b.id : a.created_at < b.created_at ? -1 : 1));
}

function dayKey(iso: string): string {
  const d = new Date(iso);
  return `${d.getFullYear()}-${d.getMonth()}-${d.getDate()}`;
}

function clock(iso: string, locale: string): string {
  return new Date(iso).toLocaleTimeString(locale, { hour: "numeric", minute: "2-digit" });
}

function listTime(iso: string, locale: string, labels: { today: string; yesterday: string }): string {
  const d = new Date(iso);
  const now = new Date();
  if (dayKey(iso) === dayKey(now.toISOString())) return clock(iso, locale);
  const y = new Date(now);
  y.setDate(now.getDate() - 1);
  if (dayKey(iso) === dayKey(y.toISOString())) return labels.yesterday;
  return d.toLocaleDateString(locale, { month: "short", day: "numeric" });
}

type Tick = "pending" | "sent" | "delivered" | "read" | "failed";

function tickFor(m: ChatMessage, deliveredThrough: string | null | undefined, readThrough: string | null | undefined): Tick {
  if (m.pending) return "pending";
  if (m.delivery_status === "failed") return "failed";
  const at = Date.parse(m.created_at);
  if (m.delivery_status === "read" || (readThrough && at <= Date.parse(readThrough))) return "read";
  if (m.delivery_status === "delivered" || (deliveredThrough && at <= Date.parse(deliveredThrough))) return "delivered";
  return "sent";
}

function Ticks({ tick, error, onBrand }: { tick: Tick; error?: string | null; onBrand: boolean }) {
  const { t } = useLanguage();
  if (tick === "pending") return <span className="ms-1">…</span>;
  const label = tick === "failed" ? (error ?? t("waInbox.deliveryFailed")) : t(`waInbox.delivery${tick[0].toUpperCase()}${tick.slice(1)}`);
  return (
    <span className="ms-1 inline-flex align-middle" title={label} aria-label={label}>
      {tick === "failed" ? <AlertCircle className="h-3.5 w-3.5 text-danger" />
        : tick === "sent" ? <Check className="h-3.5 w-3.5" />
        : <CheckCheck className={clsx("h-3.5 w-3.5", tick === "read" && (onBrand ? "text-sky-300" : "text-sky-500"))} />}
    </span>
  );
}

interface MenuItem { key: string; label: string; icon: LucideIcon; onClick?: () => void; href?: string; hidden?: boolean }

function ActionMenu({ label, items, open, onOpenChange }: { label: string; items: MenuItem[]; open: boolean; onOpenChange: (o: boolean) => void }) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const close = (e: MouseEvent) => { if (!ref.current?.contains(e.target as Node)) onOpenChange(false); };
    const esc = (e: KeyboardEvent) => { if (e.key === "Escape") onOpenChange(false); };
    document.addEventListener("mousedown", close);
    document.addEventListener("keydown", esc);
    return () => { document.removeEventListener("mousedown", close); document.removeEventListener("keydown", esc); };
  }, [open, onOpenChange]);
  return (
    <div ref={ref} className="relative">
      <button onClick={() => onOpenChange(!open)} className="rounded-lg p-2 text-muted hover:bg-background" aria-haspopup="menu" aria-expanded={open} aria-label={label} title={label}>
        <MoreVertical className="h-4 w-4" />
      </button>
      {open && (
        <div role="menu" className="absolute end-0 top-full z-30 mt-1 w-56 overflow-hidden rounded-xl border border-border bg-surface py-1 shadow-lg">
          {items.filter((i) => !i.hidden).map((i) => {
            const body = <><i.icon className="h-4 w-4 text-muted" /> {i.label}</>;
            const cls = "flex w-full items-center gap-2.5 px-3 py-2 text-start text-sm hover:bg-background";
            return i.href ? (
              <Link key={i.key} role="menuitem" href={i.href} className={cls} onClick={() => onOpenChange(false)}>{body}</Link>
            ) : (
              <button key={i.key} role="menuitem" className={cls} onClick={() => { onOpenChange(false); i.onClick?.(); }}>{body}</button>
            );
          })}
        </div>
      )}
    </div>
  );
}

export function WhatsAppInbox({ heightClassName = "h-[calc(100dvh-6.5rem)]" }: { heightClassName?: string } = {}) {
  const { t, locale } = useLanguage();
  const [filter, setFilter] = useState<WhatsAppInboxFilter>("all");
  const [search, setSearch] = useState("");
  const [query, setQuery] = useState("");
  const [items, setItems] = useState<WhatsAppInboxItem[] | null>(null);
  const [listHasMore, setListHasMore] = useState(false);
  const [loadingMore, setLoadingMore] = useState(false);
  const [menuOpen, setMenuOpen] = useState(false);
  const [newChatOpen, setNewChatOpen] = useState(false);
  const [sendingTemplate, setSendingTemplate] = useState(false);
  const [aiTyping, setAiTyping] = useState(false);
  const [panelOpen, setPanelOpen] = useState(false);
  const [panelTab, setPanelTab] = useState<PanelTab>("profile");
  const itemsRef = useRef<WhatsAppInboxItem[] | null>(null);
  const [listError, setListError] = useState<string | null>(null);
  const [selectedId, setSelectedId] = useState<number | null>(null);

  const [page, setPage] = useState<WhatsAppInboxPage | null>(null);
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [hasMore, setHasMore] = useState(false);
  const [chatLoading, setChatLoading] = useState(false);
  const [chatError, setChatError] = useState<string | null>(null);
  const [loadingOlder, setLoadingOlder] = useState(false);
  const [newBelow, setNewBelow] = useState(false);
  const [draft, setDraft] = useState("");
  const [sending, setSending] = useState(false);

  const scroller = useRef<HTMLDivElement>(null);
  const selectedRef = useRef<number | null>(null);
  const pendingScroll = useRef<"bottom" | "keep" | null>(null);
  const tempId = useRef(-1);
  const localeCode = locale === "ar" ? "ar" : "en";

  // Debounce the search box so typing doesn't fire a request per keystroke.
  useEffect(() => {
    const id = setTimeout(() => setQuery(search.trim()), 300);
    return () => clearTimeout(id);
  }, [search]);

  const loadList = useCallback(async () => {
    try {
      const res = await agencyApi.whatsappInbox({ q: query || undefined, filter, limit: 50 });
      // Refresh the newest page but keep any older pages already loaded below it.
      const prev = itemsRef.current;
      const ids = new Set(res.conversations.map((c) => c.id));
      const lastAt = res.conversations.at(-1)?.last_at;
      const tail = prev && res.has_more && lastAt ? prev.filter((c) => !ids.has(c.id) && c.last_at < lastAt) : [];
      const next = [...res.conversations, ...tail];
      itemsRef.current = next;
      setItems(next);
      setListHasMore((h) => (tail.length ? h : res.has_more));
      setListError(null);
    } catch (e) {
      setListError(e instanceof Error ? e.message : t("waInbox.loadFailed"));
    }
  }, [query, filter, t]);

  useEffect(() => {
    // A new search or filter starts a fresh list (no older pages from the previous one).
    itemsRef.current = null;
    queueMicrotask(() => void loadList());
  }, [loadList]);

  const atBottom = useCallback(() => {
    const el = scroller.current;
    return !el || el.scrollHeight - el.scrollTop - el.clientHeight < NEAR_BOTTOM_PX;
  }, []);

  const markRead = useCallback(async (id: number) => {
    try {
      await agencyApi.whatsappInboxMarkRead(id);
      const next = itemsRef.current && itemsRef.current.map((c) => (c.id === id ? { ...c, unread_count: 0 } : c));
      itemsRef.current = next;
      setItems(next);
    } catch {
      // Read state is a convenience; never interrupt the conversation for it.
    }
  }, []);

  /** Loads the newest page of one conversation. `follow` = this is a live
   * update of the open chat, so keep the reader's place unless they're at the bottom. */
  const loadLatest = useCallback(
    async (id: number, follow: boolean) => {
      try {
        const res = await agencyApi.whatsappInboxMessages(id, { limit: PAGE });
        if (selectedRef.current !== id) return; // the user moved on while this was loading
        const wasAtBottom = atBottom();
        setPage(res);
        setChatError(null);
        if (follow) {
          setMessages((cur) => {
            const merged = mergeMessages(cur.filter((m) => !(m.pending && m.id < 0 && res.messages.some((r) => r.role === m.role && r.content === m.content))), res.messages);
            if (merged.length > cur.length) {
              if (wasAtBottom) pendingScroll.current = "bottom";
              else setNewBelow(true);
            }
            return merged;
          });
          if (wasAtBottom && document.visibilityState === "visible") void markRead(id);
        } else {
          setMessages(res.messages);
          setHasMore(res.has_more);
          pendingScroll.current = "bottom";
          void markRead(id);
        }
      } catch (e) {
        if (selectedRef.current === id && !follow) setChatError(e instanceof Error ? e.message : t("waInbox.loadFailed"));
      } finally {
        if (selectedRef.current === id) setChatLoading(false);
      }
    },
    [atBottom, markRead, t]
  );

  const select = useCallback(
    (id: number) => {
      selectedRef.current = id;
      setSelectedId(id);
      setPage(null);
      setMessages([]);
      setHasMore(false);
      setNewBelow(false);
      setMenuOpen(false);
      setAiTyping(false);
      setChatError(null);
      setChatLoading(true);
      void loadLatest(id, false);
    },
    [loadLatest]
  );

  const loadOlder = useCallback(async () => {
    const id = selectedRef.current;
    const first = messages.find((m) => m.id > 0);
    if (!id || !first || loadingOlder) return;
    setLoadingOlder(true);
    try {
      const res = await agencyApi.whatsappInboxMessages(id, { before_id: first.id, limit: PAGE });
      if (selectedRef.current !== id) return;
      pendingScroll.current = "keep";
      setMessages((cur) => mergeMessages(cur, res.messages));
      setHasMore(res.has_more);
    } catch (e) {
      toast.error(e instanceof Error ? e.message : t("waInbox.loadFailed"));
    } finally {
      setLoadingOlder(false);
    }
  }, [messages, loadingOlder, t]);

  // Live updates: refresh the list and, if it's the open chat, its newest page.
  // The early event fires before the message is saved, so wait a beat first.
  const timers = useRef<ReturnType<typeof setTimeout>[]>([]);
  const onRealtime = useCallback(
    (event: WhatsAppRealtimeEvent) => {
      const delay = event.phase === "received" ? 700 : 150;
      if (event.phase === "received" && event.ai_will_reply && event.conversation_id === selectedRef.current) {
        setAiTyping(true);
        timers.current.push(setTimeout(() => setAiTyping(false), 120_000)); // never stuck on if the reply fails
      } else if (!event.phase) {
        setAiTyping(false); // the turn finished
      }
      const id = setTimeout(() => {
        void loadList();
        const open = selectedRef.current;
        if (open != null) void loadLatest(open, true);
      }, delay);
      timers.current.push(id);
      if (timers.current.length > 20) timers.current.splice(0, 10).forEach(clearTimeout);
    },
    [loadList, loadLatest]
  );
  useWhatsAppRealtime(onRealtime, true);
  useEffect(() => () => timers.current.forEach(clearTimeout), []);

  // Resynchronise after a dropped connection or a sleeping tab: whenever the
  // tab becomes visible again, and as a slow safety net.
  useEffect(() => {
    const resync = () => {
      if (document.visibilityState !== "visible") return;
      void loadList();
      if (selectedRef.current != null) void loadLatest(selectedRef.current, true);
    };
    document.addEventListener("visibilitychange", resync);
    const id = setInterval(resync, 60_000);
    return () => {
      document.removeEventListener("visibilitychange", resync);
      clearInterval(id);
    };
  }, [loadList, loadLatest]);

  // Opening from a notification (/agency/whatsapp?c=<id>) lands on that chat.
  const deepLinked = useRef(false);
  useEffect(() => {
    if (deepLinked.current) return;
    deepLinked.current = true;
    const id = Number(new URLSearchParams(window.location.search).get("c"));
    if (Number.isInteger(id) && id > 0) queueMicrotask(() => select(id));
  }, [select]);

  // Apply the scroll decision made when messages changed.
  const prevHeight = useRef(0);
  useEffect(() => {
    const el = scroller.current;
    const mode = pendingScroll.current;
    if (!el || !mode) return;
    pendingScroll.current = null;
    if (mode === "bottom") {
      el.scrollTop = el.scrollHeight;
      queueMicrotask(() => setNewBelow(false));
    } else {
      el.scrollTop = el.scrollHeight - prevHeight.current;
    }
  }, [messages]);

  const onScroll = () => {
    const el = scroller.current;
    if (!el) return;
    prevHeight.current = el.scrollHeight;
    if (newBelow && atBottom()) {
      setNewBelow(false);
      if (selectedRef.current != null) void markRead(selectedRef.current);
    }
  };

  const jumpToLatest = () => {
    const el = scroller.current;
    if (el) el.scrollTo({ top: el.scrollHeight, behavior: "smooth" });
    setNewBelow(false);
    if (selectedRef.current != null) void markRead(selectedRef.current);
  };

  const conversation = page?.conversation;
  const leadId = conversation?.lead_id ?? null;

  const send = async () => {
    const text = draft.trim();
    if (!text || sending || leadId == null || selectedRef.current == null) return;
    const id = selectedRef.current;
    const pendingMsg: ChatMessage = {
      id: tempId.current--, thread_id: "", role: "assistant", content: text,
      metadata: { sent_by: "agent" }, created_at: new Date().toISOString(), pending: true,
    };
    setDraft("");
    setSending(true);
    pendingScroll.current = "bottom";
    setMessages((cur) => [...cur, pendingMsg]);
    try {
      const saved = await agencyApi.sendLeadWhatsAppReply(leadId, text);
      if (selectedRef.current === id) {
        setMessages((cur) => mergeMessages(cur.filter((m) => m.id !== pendingMsg.id), [saved]));
        pendingScroll.current = "bottom";
        setPage((p) => (p ? { ...p, conversation: { ...p.conversation, human_takeover: true } } : p));
      }
      void loadList();
    } catch {
      setMessages((cur) => cur.map((m) => (m.id === pendingMsg.id ? { ...m, pending: false, failed: true } : m)));
      setDraft(text);
      toast.error(t("waInbox.sendFailed"));
    } finally {
      setSending(false);
    }
  };

  const sendTemplate = async () => {
    const id = selectedRef.current;
    if (id == null || sendingTemplate) return;
    setSendingTemplate(true);
    try {
      const saved = await agencyApi.whatsappInboxSendTemplate(id);
      if (selectedRef.current === id) {
        setMessages((cur) => mergeMessages(cur, [saved]));
        pendingScroll.current = "bottom";
        setPage((p) => (p ? { ...p, conversation: { ...p.conversation, human_takeover: true } } : p));
      }
      toast.success(t("waInbox.templateSent"));
      void loadList();
    } catch (e) {
      toast.error(e instanceof Error && e.message ? e.message : t("waInbox.templateFailed"));
    } finally {
      setSendingTemplate(false);
    }
  };

  const resumeAi = async () => {
    if (leadId == null || selectedRef.current == null) return;
    try {
      await agencyApi.resumeLeadWhatsAppAi(leadId);
      setPage((p) => (p ? { ...p, conversation: { ...p.conversation, human_takeover: false } } : p));
      void loadList();
    } catch {
      toast.error(t("waInbox.resumeFailed"));
    }
  };

  const loadMoreConversations = async () => {
    const last = itemsRef.current?.at(-1);
    if (!last || loadingMore) return;
    setLoadingMore(true);
    try {
      const res = await agencyApi.whatsappInbox({ q: query || undefined, filter, limit: 50, before_at: last.last_at, before_id: last.id });
      const have = new Set((itemsRef.current ?? []).map((c) => c.id));
      const next = [...(itemsRef.current ?? []), ...res.conversations.filter((c) => !have.has(c.id))];
      itemsRef.current = next;
      setItems(next);
      setListHasMore(res.has_more);
    } catch {
      toast.error(t("waInbox.loadFailed"));
    } finally {
      setLoadingMore(false);
    }
  };

  const applyConversation = (updated: WhatsAppInboxPage["conversation"]) => {
    setPage((p) => (p ? { ...p, conversation: { ...p.conversation, ...updated } } : p));
    void loadList();
  };

  const setLifecycle = async (state: "active" | "closed" | "follow_up_required") => {
    if (selectedRef.current == null) return;
    try {
      applyConversation(await agencyApi.whatsappInboxSetLifecycle(selectedRef.current, state));
    } catch (e) {
      toast.error(e instanceof Error && state === "follow_up_required" ? t("waInbox.followUpBlocked") : t("waInbox.actionFailed"));
    }
  };

  const assign = async (toMe: boolean) => {
    if (selectedRef.current == null) return;
    try {
      applyConversation(await agencyApi.whatsappInboxAssign(selectedRef.current, toMe));
    } catch {
      toast.error(t("waInbox.actionFailed"));
    }
  };

  const back = () => {
    selectedRef.current = null;
    setSelectedId(null);
  };

  const listLabels = { today: t("waInbox.today"), yesterday: t("waInbox.yesterday") };

  return (
    <div className={clsx("flex min-h-[480px] overflow-hidden rounded-2xl border border-border bg-surface shadow-sm", heightClassName)}>
      {/* Customer list */}
      <aside className={clsx("flex w-full flex-col border-border md:w-[270px] md:shrink-0 md:border-e lg:w-[300px]", selectedId != null && "hidden md:flex")}>
        <div className="space-y-2 border-b border-border p-2.5">
          <div className="flex items-center justify-between gap-2">
            <h1 className="font-display text-lg leading-none">{t("waInbox.title")}</h1>
            <button
              onClick={() => setNewChatOpen(true)}
              className="flex items-center gap-1.5 rounded-lg bg-brand px-2.5 py-1.5 text-xs font-semibold text-white hover:opacity-90"
            >
              <SquarePen className="h-3.5 w-3.5" /> {t("waInbox.newChat")}
            </button>
          </div>
          <div className="relative">
            <Search className="pointer-events-none absolute start-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted" />
            <input
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder={t("waInbox.search")}
              aria-label={t("waInbox.search")}
              className="w-full rounded-xl border border-border bg-background py-2 pe-9 ps-9 text-sm outline-none focus:border-brand"
            />
            {search && (
              <button
                type="button"
                onClick={() => setSearch("")}
                className="absolute end-2 top-1/2 -translate-y-1/2 rounded-full p-1 text-muted hover:bg-foreground/10 hover:text-foreground"
                aria-label={t("waInbox.clearSearch")}
                title={t("waInbox.clearSearch")}
              >
                <X className="h-4 w-4" />
              </button>
            )}
          </div>
          <div className="scrollbar-brand -mx-1 flex gap-1 overflow-x-auto px-1 pb-0.5" role="tablist">
            {FILTERS.map((f) => (
              <button
                key={f.key}
                role="tab"
                aria-selected={filter === f.key}
                onClick={() => setFilter(f.key)}
                className={clsx(
                  "whitespace-nowrap rounded-full px-3 py-1 text-xs font-semibold transition-colors",
                  filter === f.key ? "bg-brand text-white" : "bg-background text-muted hover:text-foreground"
                )}
              >
                {t(f.label)}
              </button>
            ))}
          </div>
        </div>

        <div className="scrollbar-brand flex-1 overflow-y-auto">
          {listError && items === null ? (
            <div className="p-4"><ErrorNotice message={listError} onRetry={() => void loadList()} /></div>
          ) : items === null ? (
            <div className="space-y-2 p-3">{Array.from({ length: 6 }, (_, i) => <Skeleton key={i} className="h-16 w-full" />)}</div>
          ) : items.length === 0 ? (
            <EmptyState title={query || filter !== "all" ? t("waInbox.emptyFiltered") : t("waInbox.empty")} />
          ) : (
            <ul>
              {items.map((c) => {
                const active = c.id === selectedId;
                const name = c.name || t("waInbox.customer");
                return (
                  <li key={c.id}>
                    <button
                      onClick={() => select(c.id)}
                      aria-current={active}
                      className={clsx(
                        "flex w-full items-start gap-2.5 border-b border-border/60 px-2.5 py-2 text-start transition-colors",
                        active ? "bg-brand/10" : "hover:bg-background"
                      )}
                    >
                      <span className="relative shrink-0">
                        <Avatar name={name} className="h-9 w-9" />
                        {presence(c.last_inbound_at, localeCode)?.online && (
                          <span className="absolute -bottom-0.5 -end-0.5 h-3 w-3 rounded-full border-2 border-surface bg-success" title={t("waInbox.activeNow")} />
                        )}
                      </span>
                      <span className="min-w-0 flex-1">
                        <span className="flex items-center justify-between gap-2">
                          <span className={clsx("truncate text-[13px]", c.unread_count > 0 ? "font-bold" : "font-semibold")}>{name}</span>
                          <time className="shrink-0 text-[11px] text-muted" dateTime={c.last_at}>{listTime(c.last_at, localeCode, listLabels)}</time>
                        </span>
                        <span className="mt-0.5 flex items-center gap-2">
                          <span className={clsx("line-clamp-1 flex-1 text-xs", c.unread_count > 0 ? "text-foreground" : "text-muted")}>
                            {c.last_role === "assistant" && <span className="text-muted">{c.human_takeover ? `${t("waInbox.you")}: ` : `${t("waInbox.ai")}: `}</span>}
                            {c.last_content ?? ""}
                          </span>
                          {c.unread_count > 0 && (
                            <span className="grid h-5 min-w-5 shrink-0 place-items-center rounded-full bg-brand px-1.5 text-[11px] font-bold text-white">
                              {c.unread_count > 99 ? "99+" : c.unread_count}
                            </span>
                          )}
                        </span>
                        <span className="mt-1 flex flex-wrap items-center gap-1">
                          <LeadStatusBadge status={c.lead_status} />
                          {c.trip_ref && <Badge tone="info">{c.trip_ref}</Badge>}
                          {c.human_takeover && <Badge tone="warning" dot>{t("waInbox.filterHandoff")}</Badge>}
                          {c.lifecycle === "follow_up_required" && <Badge tone="warning">{t("waInbox.stateFollowUp")}</Badge>}
                          {c.lifecycle === "paused" && <Badge tone="neutral">{t("waInbox.statePaused")}</Badge>}
                          {c.lifecycle === "closed" && <Badge tone="neutral">{t("waInbox.stateClosed")}</Badge>}
                          {c.marketing_opt_out && <Badge tone="danger">{t("waInbox.optedOut")}</Badge>}
                        </span>
                      </span>
                    </button>
                  </li>
                );
              })}
            </ul>
          )}
          {listHasMore && items && items.length > 0 && (
            <div className="flex justify-center p-3">
              <Button variant="secondary" size="sm" onClick={() => void loadMoreConversations()} disabled={loadingMore}>
                {loadingMore ? <Spinner className="h-4 w-4" /> : t("waInbox.loadMore")}
              </Button>
            </div>
          )}
        </div>
      </aside>

      {/* Conversation */}
      <section className={clsx("min-w-0 flex-1 flex-col", selectedId == null ? "hidden md:flex" : "flex")}>
        {selectedId == null ? (
          <div className="grid flex-1 place-items-center p-6 text-center text-sm text-muted">{t("waInbox.selectPrompt")}</div>
        ) : (
          <>
            <header className="flex items-center gap-2.5 border-b border-border px-3 py-2">
              <button onClick={back} className="rounded-lg p-2 text-muted hover:bg-background md:hidden" aria-label={t("waInbox.back")}>
                <ArrowLeft className="h-5 w-5 rtl:rotate-180" />
              </button>
              {conversation ? (
                <>
                  <button onClick={() => { setPanelTab("profile"); setPanelOpen(true); }} className="relative shrink-0 rounded-full" aria-label={t("waInbox.viewProfile")} title={t("waInbox.viewProfile")}>
                    <Avatar name={conversation.name || t("waInbox.customer")} className="h-10 w-10" />
                    {presence(conversation.last_inbound_at, localeCode)?.online && (
                      <span className="absolute -bottom-0.5 -end-0.5 h-3 w-3 rounded-full border-2 border-surface bg-success" />
                    )}
                  </button>
                  <div className="min-w-0 flex-1">
                    <div className="flex min-w-0 items-center gap-1.5">
                      <p className="truncate text-sm font-bold">{conversation.name || t("waInbox.customer")}</p>
                      <LeadStatusBadge status={conversation.lead_status} />
                      <span
                        className={clsx("hidden items-center gap-1 rounded-full px-2 py-0.5 text-[11px] font-semibold sm:inline-flex", conversation.human_takeover ? "bg-warning/15 text-warning" : "bg-foreground/6 text-muted")}
                        title={conversation.human_takeover ? t("waInbox.handoffOnTimer").replace("{n}", String(page?.ai_resume_minutes ?? 5)) : t("waInbox.handoffOff")}
                      >
                        {conversation.human_takeover ? <UserRound className="h-3 w-3" /> : <Bot className="h-3 w-3" />}
                        {conversation.human_takeover ? t("waInbox.chipAgent") : t("waInbox.chipAi")}
                      </span>
                      {conversation.marketing_opt_out && <Badge tone="danger">{t("waInbox.optedOut")}</Badge>}
                    </div>
                    <p className="flex min-w-0 items-center gap-1.5 truncate text-xs text-muted">
                      {(() => {
                        const p = presence(conversation.last_inbound_at, localeCode);
                        return p ? (
                          <span className={clsx("shrink-0", p.online && "font-semibold text-success")}>
                            {p.online ? t("waInbox.activeNow") : t("waInbox.lastActive").replace("{when}", p.when)}
                          </span>
                        ) : null;
                      })()}
                      <span aria-hidden>·</span>
                      <span dir="ltr" className="tabular-nums">+{conversation.wa_id}</span>
                      {conversation.email && <><span aria-hidden>·</span><span className="truncate">{conversation.email}</span></>}
                    </p>
                  </div>
                  <button
                    onClick={() => setPanelOpen((o) => !o)}
                    className={clsx("flex items-center gap-1.5 rounded-lg px-2.5 py-1.5 text-xs font-semibold", panelOpen ? "bg-brand text-white" : "text-muted hover:bg-background")}
                    aria-pressed={panelOpen}
                  >
                    <PanelRight className="h-4 w-4" /> <span className="hidden lg:inline">{t("waInbox.panelOpen")}</span>
                  </button>
                  <ActionMenu
                    label={t("waInbox.moreActions")}
                    open={menuOpen}
                    onOpenChange={setMenuOpen}
                    items={[
                      { key: "resume", label: t("waInbox.resumeAi"), icon: Bot, onClick: () => void resumeAi(), hidden: !conversation.human_takeover || leadId == null },
                      { key: "close", label: t("waInbox.close"), icon: Archive, onClick: () => void setLifecycle("closed"), hidden: conversation.lifecycle === "closed" || conversation.lifecycle === "paused" },
                      { key: "reopen", label: t("waInbox.reopen"), icon: RotateCcw, onClick: () => void setLifecycle("active"), hidden: conversation.lifecycle !== "closed" && conversation.lifecycle !== "paused" },
                      { key: "follow", label: t("waInbox.markFollowUp"), icon: Flag, onClick: () => void setLifecycle("follow_up_required"), hidden: conversation.lifecycle === "follow_up_required" || conversation.marketing_opt_out },
                      { key: "assign", label: conversation.assigned_user_id == null ? t("waInbox.assignMe") : t("waInbox.unassign"), icon: UserCheck, onClick: () => void assign(conversation.assigned_user_id == null) },
                      { key: "lead", label: t("waInbox.openLead"), icon: ExternalLink, href: `/agency/leads?lead=${leadId}`, hidden: leadId == null },
                    ]}
                  />
                </>
              ) : (
                <Skeleton className="h-10 w-56" />
              )}
            </header>

            <div className="relative min-h-0 flex-1">
              <div ref={scroller} onScroll={onScroll} className="scrollbar-brand absolute inset-0 overflow-y-auto bg-background px-3 py-4 sm:px-6">
                {chatLoading && messages.length === 0 ? (
                  <div className="space-y-3">{Array.from({ length: 5 }, (_, i) => <Skeleton key={i} className={clsx("h-12 w-2/3", i % 2 && "ms-auto")} />)}</div>
                ) : chatError && messages.length === 0 ? (
                  <ErrorNotice message={chatError} onRetry={() => selectedId != null && select(selectedId)} />
                ) : (
                  <>
                    {hasMore && (
                      <div className="mb-3 flex justify-center">
                        <Button variant="secondary" size="sm" onClick={() => void loadOlder()} disabled={loadingOlder}>
                          {loadingOlder ? <Spinner className="h-4 w-4" /> : t("waInbox.loadOlder")}
                        </Button>
                      </div>
                    )}
                    {messages.map((m, i) => {
                      const prev = messages[i - 1];
                      const newDay = !prev || dayKey(prev.created_at) !== dayKey(m.created_at);
                      const mine = m.role === "assistant";
                      const byAgent = m.metadata?.sent_by === "agent";
                      const pdf = typeof m.metadata?.proposal_pdf_url === "string" ? m.metadata.proposal_pdf_url : null;
                      return (
                        <div key={m.id}>
                          {newDay && (
                            <div className="my-3 flex justify-center">
                              <span className="rounded-full bg-surface px-3 py-1 text-[11px] font-semibold text-muted shadow-sm">
                                {listTime(m.created_at, localeCode, listLabels) === clock(m.created_at, localeCode)
                                  ? t("waInbox.today")
                                  : new Date(m.created_at).toLocaleDateString(localeCode, { weekday: "short", month: "short", day: "numeric" })}
                              </span>
                            </div>
                          )}
                          <div className={clsx("mb-1.5 flex", mine ? "justify-end" : "justify-start")}>
                            <div
                              className={clsx(
                                "max-w-[85%] whitespace-pre-wrap break-words rounded-2xl px-3.5 py-2 text-sm shadow-sm sm:max-w-[70%]",
                                mine ? (byAgent ? "bg-brand text-white" : "bg-brand/15 text-foreground") : "bg-surface text-foreground",
                                m.failed && "ring-2 ring-danger"
                              )}
                            >
                              {mine && <p className="mb-0.5 text-[10px] font-bold uppercase tracking-wide opacity-70">{byAgent ? t("waInbox.you") : t("waInbox.ai")}</p>}
                              {isLongMessage(m) ? (
                                <LongMessageCard message={m} onOpenPlans={() => { setPanelTab("plans"); setPanelOpen(true); }} />
                              ) : m.content}
                              {pdf && (
                                <a href={pdf} target="_blank" rel="noreferrer" className="mt-1.5 flex items-center gap-1.5 text-xs font-semibold underline">
                                  <FileText className="h-3.5 w-3.5" /> PDF
                                </a>
                              )}
                              <p className={clsx("mt-1 text-end text-[10px]", mine && byAgent ? "text-white/70" : "text-muted")}>
                                {m.pending ? null : clock(m.created_at, localeCode)}
                                {mine && <Ticks tick={tickFor(m, page?.delivered_through, page?.read_through)} error={m.delivery_error} onBrand={byAgent} />}
                              </p>
                            </div>
                          </div>
                        </div>
                      );
                    })}
                    {aiTyping && (
                      <div className="mb-1.5 flex justify-end" role="status" aria-label={t("waInbox.aiTyping")}>
                        <div className="flex items-center gap-2 rounded-2xl bg-brand/15 px-3.5 py-2 text-xs text-muted shadow-sm">
                          <span className="flex gap-1" aria-hidden>
                            <span className="h-1.5 w-1.5 animate-bounce rounded-full bg-muted [animation-delay:-0.3s]" />
                            <span className="h-1.5 w-1.5 animate-bounce rounded-full bg-muted [animation-delay:-0.15s]" />
                            <span className="h-1.5 w-1.5 animate-bounce rounded-full bg-muted" />
                          </span>
                          {t("waInbox.aiTyping")}
                        </div>
                      </div>
                    )}
                  </>
                )}
              </div>
              {newBelow && (
                <button onClick={jumpToLatest} className="absolute bottom-3 start-1/2 flex -translate-x-1/2 items-center gap-1.5 rounded-full bg-brand px-4 py-1.5 text-xs font-bold text-white shadow-lg rtl:translate-x-1/2">
                  <ArrowDown className="h-3.5 w-3.5" /> {t("waInbox.newMessages")}
                </button>
              )}
            </div>

            <footer className="border-t border-border p-3">
              {conversation && leadId == null ? (
                <p className="text-center text-xs text-muted">{t("waInbox.noLead")}</p>
              ) : (
                page && !page.window_open ? (
                  <div className="space-y-2 rounded-xl border border-warning/40 bg-warning/10 p-3">
                    <p className="text-sm font-semibold">{t("waInbox.windowClosedTitle")}</p>
                    <p className="text-xs leading-relaxed text-muted">{t("waInbox.windowClosedBody")}</p>
                    {page.template_configured ? (
                      <Button size="sm" icon={Send} loading={sendingTemplate} onClick={() => void sendTemplate()}>
                        {t("waInbox.sendTemplate")}
                      </Button>
                    ) : (
                      <p className="text-xs">
                        {t("waInbox.windowNoTemplate")}{" "}
                        <Link href="/agency/settings" className="font-semibold text-brand underline">{t("waInbox.windowSetup")}</Link>
                      </p>
                    )}
                  </div>
                ) : (
                <form
                  onSubmit={(e) => {
                    e.preventDefault();
                    void send();
                  }}
                  className="flex items-end gap-2"
                >
                  <textarea
                    value={draft}
                    onChange={(e) => setDraft(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === "Enter" && !e.shiftKey) {
                        e.preventDefault();
                        void send();
                      }
                    }}
                    rows={1}
                    maxLength={4000}
                    placeholder={conversation && !conversation.human_takeover ? t("waInbox.takeOver") : t("waInbox.composer")}
                    aria-label={t("waInbox.composer")}
                    className="max-h-32 min-h-[42px] flex-1 resize-none rounded-xl border border-border bg-background px-3 py-2.5 text-sm outline-none focus:border-brand"
                  />
                  <Button type="submit" disabled={!draft.trim() || sending || !conversation} aria-label={t("waInbox.send")}>
                    <Send className="h-4 w-4 rtl:-scale-x-100" />
                  </Button>
                </form>
                )
              )}
            </footer>
          </>
        )}
      </section>

      <NewChatModal
        open={newChatOpen}
        onClose={() => setNewChatOpen(false)}
        onStarted={(id) => { void loadList(); select(id); }}
      />

      {panelOpen && selectedId != null && (
        <div className="fixed inset-0 z-40 flex justify-end bg-black/40 xl:static xl:z-auto xl:inset-auto xl:bg-transparent" onClick={() => setPanelOpen(false)}>
          <div className="h-full w-full max-w-md xl:w-auto xl:max-w-none" onClick={(e) => e.stopPropagation()}>
            <ConversationContextPanel
              conversationId={selectedId}
              leadId={leadId}
              tab={panelTab}
              onTab={setPanelTab}
              onClose={() => setPanelOpen(false)}
              onChatChanged={() => { void loadLatest(selectedId, true); void loadList(); }}
              refreshKey={messages.length}
            />
          </div>
        </div>
      )}
    </div>
  );
}
