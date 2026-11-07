"use client";

import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from "react";
import { publicApi } from "@/lib/b2bApi";

/** Minimal shape of the non-standard (but widely shipped) Web Speech API: no official TS lib defines it. */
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

function speechCtor(): SpeechRecognitionCtor | null {
  const w = window as unknown as { SpeechRecognition?: SpeechRecognitionCtor; webkitSpeechRecognition?: SpeechRecognitionCtor };
  return w.SpeechRecognition ?? w.webkitSpeechRecognition ?? null;
}

/** How voice typing works on this device:
 *  - "browser": the browser's own live speech recognition (desktop Chrome / Edge), words appear as you speak;
 *  - "server":  record a short clip with MediaRecorder and have the server transcribe it. This is what phones use, because the browser's
 *               recognition is missing on iPhones and unreliable on Android (duplicated or cut-off words), and it also works in Firefox;
 *  - "insecure": the page is not on https, where no browser allows a microphone: the button is shown so we can say why;
 *  - "none":    nothing is available, so no button is shown. */
export type VoiceStrategy = "browser" | "server" | "insecure" | "none";

function detect(): VoiceStrategy {
  if (typeof window === "undefined") return "none";
  if (!window.isSecureContext) return "insecure";
  const speech = speechCtor();
  const touch = typeof window.matchMedia === "function" && window.matchMedia("(pointer: coarse)").matches;
  const canRecord = typeof MediaRecorder !== "undefined" && Boolean(navigator.mediaDevices?.getUserMedia);
  if (speech && !touch) return "browser";
  if (canRecord) return "server";
  return speech ? "browser" : "none";
}

const noSubscription = () => () => {};

export type VoiceError = "insecure" | "denied" | "unavailable" | "failed";
export type VoiceMode = "send" | "review";
export type VoiceState = "idle" | "listening" | "transcribing";

const MAX_SECONDS = 90;
const MIME_CANDIDATES = ["audio/webm;codecs=opus", "audio/webm", "audio/mp4", "audio/ogg;codecs=opus", "audio/ogg"];

/** Voice typing, one hook for every text box. `onTranscript(text, "send")` means the person pressed send while speaking (browser mode);
 * "review" means put the text in the box so they can check it before sending (always, in server mode). `base` is whatever was already typed:
 * the transcript is appended to it. */
export function useVoiceInput({ lang, onTranscript, onError }: {
  lang: "en" | "ar";
  onTranscript: (text: string, mode: VoiceMode) => void;
  onError: (error: VoiceError) => void;
}) {
  const strategy = useSyncExternalStore<VoiceStrategy>(noSubscription, detect, () => "none");
  const [state, setState] = useState<VoiceState>("idle");
  const [seconds, setSeconds] = useState(0);
  const [interim, setInterim] = useState("");

  const callbacks = useRef({ onTranscript, onError });
  useEffect(() => {
    callbacks.current = { onTranscript, onError };
  });
  const alive = useRef(true);
  const timer = useRef<ReturnType<typeof setInterval> | null>(null);
  const stopAction = useRef<"confirm" | "cancel" | null>(null);
  const baseRef = useRef("");
  const recognition = useRef<SpeechRecognitionLike | null>(null);
  const recorder = useRef<MediaRecorder | null>(null);
  const stream = useRef<MediaStream | null>(null);
  const chunks = useRef<Blob[]>([]);

  const clearTimer = useCallback(() => {
    if (timer.current) clearInterval(timer.current);
    timer.current = null;
  }, []);

  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
      clearTimer();
      recognition.current?.abort();
      if (recorder.current && recorder.current.state !== "inactive") {
        stopAction.current = "cancel";
        recorder.current.stop();
      }
      stream.current?.getTracks().forEach((track) => track.stop());
    };
  }, [clearTimer]);

  const startTimer = useCallback((onTick?: (s: number) => void) => {
    setSeconds(0);
    clearTimer();
    let elapsed = 0;
    timer.current = setInterval(() => {
      elapsed += 1;
      if (alive.current) setSeconds(elapsed);
      onTick?.(elapsed);
    }, 1000);
  }, [clearTimer]);

  // ---- browser speech recognition (desktop)
  const startBrowser = useCallback((base: string) => {
    const Ctor = speechCtor();
    if (!Ctor) return callbacks.current.onError("unavailable");
    const rec = new Ctor();
    rec.lang = lang === "ar" ? "ar-SA" : "en-US";
    rec.continuous = true;
    rec.interimResults = true;
    baseRef.current = base ? `${base} ` : "";
    setInterim("");
    startTimer();
    rec.onresult = (event) => {
      let finalText = "";
      let interimText = "";
      for (let i = event.resultIndex; i < event.results.length; i++) {
        const result = event.results[i];
        if (result.isFinal) finalText += result[0].transcript;
        else interimText += result[0].transcript;
      }
      if (finalText) baseRef.current += finalText;
      if (alive.current) setInterim(interimText);
    };
    rec.onerror = (event) => {
      if (event.error !== "no-speech" && event.error !== "aborted") {
        stopAction.current = "cancel";
        callbacks.current.onError(event.error === "not-allowed" ? "denied" : "failed");
      }
    };
    rec.onend = () => {
      clearTimer();
      const action = stopAction.current;
      stopAction.current = null;
      const text = baseRef.current.trim();
      if (!alive.current) return;
      setState("idle");
      setInterim("");
      if (action === "cancel") return;
      if (text) callbacks.current.onTranscript(text, action === "confirm" ? "send" : "review");
    };
    recognition.current = rec;
    setState("listening");
    try {
      rec.start();
    } catch {
      clearTimer();
      setState("idle");
      callbacks.current.onError("failed");
    }
  }, [lang, startTimer, clearTimer]);

  // ---- record a clip and have the server transcribe it (phones, Firefox)
  const startServer = useCallback(async (base: string) => {
    baseRef.current = base ? `${base} ` : "";
    let media: MediaStream;
    try {
      media = await navigator.mediaDevices.getUserMedia({ audio: true });
    } catch (e) {
      callbacks.current.onError(e instanceof DOMException && (e.name === "NotAllowedError" || e.name === "SecurityError") ? "denied" : "unavailable");
      return;
    }
    if (!alive.current) {
      media.getTracks().forEach((track) => track.stop());
      return;
    }
    const mimeType = MIME_CANDIDATES.find((m) => MediaRecorder.isTypeSupported(m));
    let rec: MediaRecorder;
    try {
      rec = new MediaRecorder(media, mimeType ? { mimeType } : undefined);
    } catch {
      media.getTracks().forEach((track) => track.stop());
      callbacks.current.onError("unavailable");
      return;
    }
    chunks.current = [];
    stopAction.current = null;
    stream.current = media;
    recorder.current = rec;
    rec.ondataavailable = (e) => {
      if (e.data.size > 0) chunks.current.push(e.data);
    };
    rec.onstop = async () => {
      clearTimer();
      media.getTracks().forEach((track) => track.stop());
      stream.current = null;
      const action = stopAction.current;
      stopAction.current = null;
      const type = rec.mimeType || mimeType || "audio/webm";
      const blob = new Blob(chunks.current, { type });
      chunks.current = [];
      if (!alive.current) return;
      if (action === "cancel" || blob.size < 800) {
        setState("idle");
        if (action !== "cancel") callbacks.current.onError("failed");
        return;
      }
      setState("transcribing");
      try {
        const { text } = await publicApi.transcribe(blob, lang);
        if (!alive.current) return;
        setState("idle");
        callbacks.current.onTranscript(`${baseRef.current}${text}`.trim(), "review");
      } catch {
        if (!alive.current) return;
        setState("idle");
        callbacks.current.onError("failed");
      }
    };
    setState("listening");
    startTimer((s) => {
      if (s >= MAX_SECONDS && rec.state === "recording") {
        stopAction.current = "confirm";
        rec.stop();
      }
    });
    rec.start();
  }, [lang, startTimer, clearTimer]);

  const start = useCallback((base = "") => {
    if (state !== "idle") return;
    if (strategy === "insecure") return callbacks.current.onError("insecure");
    if (strategy === "browser") return startBrowser(base);
    if (strategy === "server") void startServer(base);
    else callbacks.current.onError("unavailable");
  }, [state, strategy, startBrowser, startServer]);

  const confirm = useCallback(() => {
    stopAction.current = "confirm";
    if (strategy === "browser") recognition.current?.stop();
    else if (recorder.current && recorder.current.state === "recording") recorder.current.stop();
  }, [strategy]);

  const cancel = useCallback(() => {
    stopAction.current = "cancel";
    if (strategy === "browser") recognition.current?.stop();
    else if (recorder.current && recorder.current.state === "recording") recorder.current.stop();
  }, [strategy]);

  return { strategy, supported: strategy !== "none", state, seconds, interim, start, confirm, cancel };
}
