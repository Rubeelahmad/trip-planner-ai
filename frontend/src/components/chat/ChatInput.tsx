"use client";

import { useEffect, useRef, useState } from "react";
import { Check, Loader2, Mic, Send, Trash2 } from "lucide-react";
import { useLanguage } from "@/lib/i18n/LanguageProvider";
import { toast } from "@/components/ui/toast";
import { useVoiceInput, type VoiceError } from "@/lib/useVoiceInput";

function formatTimer(seconds: number): string {
  const m = Math.floor(seconds / 60);
  const s = seconds % 60;
  return `${m}:${String(s).padStart(2, "0")}`;
}

/** The message a person sees for each way voice typing can fail. */
export function voiceErrorKey(error: VoiceError): string {
  return { insecure: "chat.voiceInsecure", denied: "chat.voiceDenied", unavailable: "chat.voiceUnavailable", failed: "chat.voiceFailed" }[error];
}

export default function ChatInput({
  onSend,
  disabled,
  placeholder,
  initialValue,
}: {
  onSend: (text: string) => void;
  disabled: boolean;
  placeholder?: string;
  /** Seeds the draft (never auto-sent) — e.g. a `?q=` hand-off from the Flights/Hotels tabs. */
  initialValue?: string;
}) {
  const { t, locale } = useLanguage();
  const [value, setValue] = useState(initialValue ?? "");
  const textareaRef = useRef<HTMLTextAreaElement>(null);

  function resizeTextarea() {
    const el = textareaRef.current;
    if (!el) return;
    el.style.height = "auto";
    el.style.height = `${Math.min(el.scrollHeight, 160)}px`;
  }

  const voice = useVoiceInput({
    lang: locale === "ar" ? "ar" : "en",
    onTranscript: (text, mode) => {
      if (mode === "send") {
        onSend(text);
        setValue("");
        return;
      }
      // Hand the text back into the box for review rather than sending it unseen.
      setValue(text);
      requestAnimationFrame(() => {
        resizeTextarea();
        textareaRef.current?.focus();
      });
    },
    onError: (error) => toast.error(t(voiceErrorKey(error))),
  });

  // Size a seeded draft to fit and focus it, so the traveller can review it and press send.
  useEffect(() => {
    const el = textareaRef.current;
    if (!el || !initialValue) return;
    el.style.height = "auto";
    el.style.height = `${Math.min(el.scrollHeight, 160)}px`;
    el.focus();
    el.setSelectionRange(el.value.length, el.value.length);
  }, [initialValue]);

  function submit() {
    const trimmed = value.trim();
    if (!trimmed || disabled) return;
    onSend(trimmed);
    setValue("");
    if (textareaRef.current) textareaRef.current.style.height = "auto";
  }

  function handleKeyDown(e: React.KeyboardEvent<HTMLTextAreaElement>) {
    if (e.key === "Enter" && !e.shiftKey) {
      e.preventDefault();
      submit();
    }
  }

  function handleChange(e: React.ChangeEvent<HTMLTextAreaElement>) {
    setValue(e.target.value);
    const el = e.target;
    el.style.height = "auto";
    el.style.height = `${Math.min(el.scrollHeight, 160)}px`;
  }

  if (voice.state === "transcribing") {
    return (
      <div className="mx-auto flex max-w-3xl items-center gap-2" role="status">
        <div className="flex h-11 flex-1 items-center gap-2 rounded-xl border border-brand/30 bg-brand/5 px-4">
          <Loader2 className="h-4 w-4 shrink-0 animate-spin text-brand" aria-hidden />
          <span className="truncate text-sm text-muted">{t("chat.voiceTranscribing")}</span>
        </div>
      </div>
    );
  }

  if (voice.state === "listening") {
    const server = voice.strategy === "server";
    return (
      <div className="mx-auto flex max-w-3xl items-center gap-2">
        <div className="flex h-11 flex-1 items-center gap-2 rounded-xl border border-danger/30 bg-danger/5 px-4">
          <span className="h-2.5 w-2.5 shrink-0 animate-pulse rounded-full bg-danger" aria-hidden />
          <span className="shrink-0 text-sm font-medium tabular-nums text-danger">{formatTimer(voice.seconds)}</span>
          <span className="truncate text-sm text-muted">{voice.interim || t("chat.listening")}</span>
        </div>
        <button
          type="button"
          onClick={voice.cancel}
          aria-label={t("chat.cancelRecording")}
          className="flex h-11 w-11 shrink-0 items-center justify-center rounded-xl border border-border bg-surface text-muted shadow-sm transition hover:border-danger/50 hover:text-danger"
        >
          <Trash2 className="h-4 w-4" />
        </button>
        <button
          type="button"
          onClick={voice.confirm}
          aria-label={server ? t("chat.voiceStop") : t("chat.sendMessage")}
          className="flex h-11 w-11 shrink-0 items-center justify-center rounded-xl bg-brand text-brand-foreground shadow-sm transition hover:bg-brand-hover"
        >
          {server ? <Check className="h-4 w-4" /> : <Send className="h-4 w-4" />}
        </button>
      </div>
    );
  }

  return (
    <div className="mx-auto flex max-w-3xl items-end gap-2">
      <textarea
        ref={textareaRef}
        value={value}
        onChange={handleChange}
        onKeyDown={handleKeyDown}
        disabled={disabled}
        rows={1}
        placeholder={placeholder ?? t("chat.placeholder")}
        className="max-h-40 flex-1 resize-none rounded-2xl border border-border bg-background px-4 py-3.5 text-sm shadow-lg shadow-black/10 outline-none transition focus:border-brand focus:ring-2 focus:ring-brand/20 disabled:cursor-not-allowed disabled:opacity-60"
      />
      {voice.supported && !value.trim() && (
        <button
          type="button"
          onClick={() => voice.start(value)}
          disabled={disabled}
          aria-label={t("chat.startVoiceInput")}
          className="flex h-11 w-11 shrink-0 items-center justify-center rounded-xl border border-border bg-surface text-muted shadow-sm transition hover:border-brand/50 hover:text-brand disabled:cursor-not-allowed disabled:opacity-60"
        >
          <Mic className="h-4 w-4" />
        </button>
      )}
      {(!voice.supported || value.trim()) && (
        <button
          onClick={submit}
          disabled={disabled || !value.trim()}
          aria-label={t("chat.sendMessage")}
          className="flex h-11 w-11 shrink-0 items-center justify-center rounded-xl bg-brand text-brand-foreground shadow-sm transition hover:bg-brand-hover disabled:cursor-not-allowed disabled:opacity-60"
        >
          {disabled ? <Loader2 className="h-4 w-4 animate-spin" /> : <Send className="h-4 w-4" />}
        </button>
      )}
    </div>
  );
}
