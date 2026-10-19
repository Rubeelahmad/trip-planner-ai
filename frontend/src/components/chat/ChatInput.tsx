"use client";

import { useEffect, useRef, useState } from "react";
import { Loader2, Mic, Send, Trash2 } from "lucide-react";
import { useLanguage } from "@/lib/i18n/LanguageProvider";
import { toast } from "@/components/ui/toast";

/** Minimal shape of the non-standard (but widely shipped) Web Speech API —
 * no official TS lib defines these, and pulling a whole types package just
 * for this one interface isn't worth it. Only the bits this component
 * actually uses are declared. */
interface SpeechRecognitionResultLike {
  isFinal: boolean;
  0: { transcript: string };
}
interface SpeechRecognitionEventLike extends Event {
  resultIndex: number;
  results: ArrayLike<SpeechRecognitionResultLike>;
}
interface SpeechRecognitionLike extends EventTarget {
  lang: string;
  continuous: boolean;
  interimResults: boolean;
  start(): void;
  stop(): void;
  abort(): void;
  onresult: ((event: SpeechRecognitionEventLike) => void) | null;
  onerror: ((event: Event & { error?: string }) => void) | null;
  onend: (() => void) | null;
}
type SpeechRecognitionCtor = new () => SpeechRecognitionLike;

function getSpeechRecognitionCtor(): SpeechRecognitionCtor | null {
  if (typeof window === "undefined") return null;
  const w = window as unknown as {
    SpeechRecognition?: SpeechRecognitionCtor;
    webkitSpeechRecognition?: SpeechRecognitionCtor;
  };
  return w.SpeechRecognition ?? w.webkitSpeechRecognition ?? null;
}

function formatTimer(seconds: number): string {
  const m = Math.floor(seconds / 60);
  const s = seconds % 60;
  return `${m}:${String(s).padStart(2, "0")}`;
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
  const [listening, setListening] = useState(false);
  const [voiceSupported, setVoiceSupported] = useState(false);
  const [recordingSeconds, setRecordingSeconds] = useState(0);
  // Live partial transcript, shown in the recording bar as it's recognized
  // (cleared and folded into `value` once a phrase is finalized).
  const [interim, setInterim] = useState("");
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const recognitionRef = useRef<SpeechRecognitionLike | null>(null);
  // Whichever of send/cancel the traveler tapped — read inside onend to
  // decide what happens once recognition actually stops (it's async).
  const stopActionRef = useRef<"send" | "cancel" | null>(null);
  // The text already committed (from typing, or earlier finalized phrases
  // this same recording session) that new recognized phrases append onto.
  const baseValueRef = useRef("");
  const timerRef = useRef<ReturnType<typeof setInterval> | null>(null);

  // Size a seeded draft to fit and focus it, so the traveller can review it and press send.
  useEffect(() => {
    const el = textareaRef.current;
    if (!el || !initialValue) return;
    el.style.height = "auto";
    el.style.height = `${Math.min(el.scrollHeight, 160)}px`;
    el.focus();
    el.setSelectionRange(el.value.length, el.value.length);
  }, [initialValue]);

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- feature detection needs `window`, unknowable at SSR time
    setVoiceSupported(getSpeechRecognitionCtor() !== null);
    return () => {
      recognitionRef.current?.abort();
      if (timerRef.current) clearInterval(timerRef.current);
    };
  }, []);

  function resizeTextarea() {
    const el = textareaRef.current;
    if (!el) return;
    el.style.height = "auto";
    el.style.height = `${Math.min(el.scrollHeight, 160)}px`;
  }

  function startListening() {
    const Ctor = getSpeechRecognitionCtor();
    if (!Ctor || disabled) return;
    const recognition = new Ctor();
    recognition.lang = locale === "ar" ? "ar-SA" : "en-US";
    recognition.continuous = true;
    recognition.interimResults = true;
    baseValueRef.current = value ? `${value} ` : "";
    setInterim("");
    setRecordingSeconds(0);
    timerRef.current = setInterval(() => setRecordingSeconds((s) => s + 1), 1000);

    recognition.onresult = (event) => {
      let finalText = "";
      let interimText = "";
      for (let i = event.resultIndex; i < event.results.length; i++) {
        const result = event.results[i];
        if (result.isFinal) finalText += result[0].transcript;
        else interimText += result[0].transcript;
      }
      if (finalText) baseValueRef.current += finalText;
      setInterim(interimText);
    };
    recognition.onerror = (event) => {
      if (event.error !== "no-speech" && event.error !== "aborted") {
        toast.error(t("chat.voiceError"));
        stopActionRef.current = "cancel";
      }
    };
    recognition.onend = () => {
      if (timerRef.current) {
        clearInterval(timerRef.current);
        timerRef.current = null;
      }
      setListening(false);
      const action = stopActionRef.current;
      stopActionRef.current = null;
      const transcript = baseValueRef.current.trim();
      setInterim("");
      if (action === "cancel") {
        // Discard — leave `value` exactly as it was before recording started.
        return;
      }
      if (action === "send" && transcript) {
        onSend(transcript);
        setValue("");
        return;
      }
      // Stopped some other way (e.g. the API itself timed out) — hand the
      // transcript back into the box for review rather than losing it.
      setValue(transcript);
      requestAnimationFrame(resizeTextarea);
    };

    recognitionRef.current = recognition;
    setListening(true);
    try {
      recognition.start();
    } catch {
      setListening(false);
      if (timerRef.current) {
        clearInterval(timerRef.current);
        timerRef.current = null;
      }
      toast.error(t("chat.voiceError"));
    }
  }

  function confirmRecording() {
    stopActionRef.current = "send";
    recognitionRef.current?.stop();
  }

  function cancelRecording() {
    stopActionRef.current = "cancel";
    recognitionRef.current?.stop();
  }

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

  if (listening) {
    return (
      <div className="mx-auto flex max-w-3xl items-center gap-2">
        <div className="flex h-11 flex-1 items-center gap-2 rounded-xl border border-danger/30 bg-danger/5 px-4">
          <span className="h-2.5 w-2.5 shrink-0 animate-pulse rounded-full bg-danger" aria-hidden />
          <span className="shrink-0 text-sm font-medium tabular-nums text-danger">{formatTimer(recordingSeconds)}</span>
          <span className="truncate text-sm text-muted">{interim || t("chat.listening")}</span>
        </div>
        <button
          type="button"
          onClick={cancelRecording}
          aria-label={t("chat.cancelRecording")}
          className="flex h-11 w-11 shrink-0 items-center justify-center rounded-xl border border-border bg-surface text-muted shadow-sm transition hover:border-danger/50 hover:text-danger"
        >
          <Trash2 className="h-4 w-4" />
        </button>
        <button
          type="button"
          onClick={confirmRecording}
          aria-label={t("chat.sendMessage")}
          className="flex h-11 w-11 shrink-0 items-center justify-center rounded-xl bg-brand text-brand-foreground shadow-sm transition hover:bg-brand-hover"
        >
          <Send className="h-4 w-4" />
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
      {voiceSupported && !value.trim() && (
        <button
          type="button"
          onClick={startListening}
          disabled={disabled}
          aria-label={t("chat.startVoiceInput")}
          className="flex h-11 w-11 shrink-0 items-center justify-center rounded-xl border border-border bg-surface text-muted shadow-sm transition hover:border-brand/50 hover:text-brand disabled:cursor-not-allowed disabled:opacity-60"
        >
          <Mic className="h-4 w-4" />
        </button>
      )}
      {(!voiceSupported || value.trim()) && (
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
