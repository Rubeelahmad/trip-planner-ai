"use client";

import { Check, Loader2, Mic, Trash2 } from "lucide-react";
import { useLanguage } from "@/lib/i18n/LanguageProvider";
import { toast } from "@/components/ui/toast";
import { useVoiceInput } from "@/lib/useVoiceInput";
import { voiceErrorKey } from "@/components/chat/ChatInput";

/** A compact microphone for any single-line box (the "change / edit" request on a finished plan). Tap to speak, tap the tick to stop;
 * the text is put into the box for the person to check, never sent on its own. */
export default function VoiceMicButton({ value, onText, disabled }: { value: string; onText: (text: string) => void; disabled?: boolean }) {
  const { t, locale } = useLanguage();
  const voice = useVoiceInput({
    lang: locale === "ar" ? "ar" : "en",
    onTranscript: (text) => onText(text),
    onError: (error) => toast.error(t(voiceErrorKey(error))),
  });

  if (!voice.supported) return null;

  if (voice.state === "transcribing") {
    return (
      <span role="status" className="flex h-10 items-center gap-2 rounded-lg border border-brand/30 bg-brand/5 px-3 text-xs text-muted">
        <Loader2 className="h-4 w-4 animate-spin text-brand" aria-hidden />
        {t("chat.voiceTranscribing")}
      </span>
    );
  }

  if (voice.state === "listening") {
    return (
      <span className="flex items-center gap-1.5">
        <span className="flex h-10 items-center gap-2 rounded-lg border border-danger/30 bg-danger/5 px-3 text-xs font-medium tabular-nums text-danger">
          <span className="h-2 w-2 animate-pulse rounded-full bg-danger" aria-hidden />
          {Math.floor(voice.seconds / 60)}:{String(voice.seconds % 60).padStart(2, "0")}
        </span>
        <button type="button" onClick={voice.cancel} aria-label={t("chat.cancelRecording")} className="flex h-10 w-10 items-center justify-center rounded-lg border border-border bg-surface text-muted transition hover:border-danger/50 hover:text-danger">
          <Trash2 className="h-4 w-4" />
        </button>
        <button type="button" onClick={voice.confirm} aria-label={t("chat.voiceStop")} className="flex h-10 w-10 items-center justify-center rounded-lg bg-brand text-brand-foreground transition hover:bg-brand-hover">
          <Check className="h-4 w-4" />
        </button>
      </span>
    );
  }

  return (
    <button
      type="button"
      onClick={() => voice.start(value)}
      disabled={disabled}
      aria-label={t("chat.startVoiceInput")}
      className="flex h-10 w-10 shrink-0 items-center justify-center rounded-lg border border-border bg-surface text-muted transition hover:border-brand/50 hover:text-brand disabled:cursor-not-allowed disabled:opacity-60"
    >
      <Mic className="h-4 w-4" />
    </button>
  );
}
