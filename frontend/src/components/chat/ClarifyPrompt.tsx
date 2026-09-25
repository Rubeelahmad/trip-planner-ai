"use client";

import { useState } from "react";
import { Loader2, Send } from "lucide-react";
import type { ClarificationInterrupt } from "@/lib/chatApi";

export default function ClarifyPrompt({
  interrupt,
  onAnswer,
  sending,
}: {
  interrupt: ClarificationInterrupt;
  onAnswer: (answer: string) => void;
  sending: boolean;
}) {
  const [value, setValue] = useState("");

  function submit(e: React.FormEvent) {
    e.preventDefault();
    if (!value.trim() || sending) return;
    onAnswer(value.trim());
    setValue("");
  }

  return (
    <form
      onSubmit={submit}
      className="ml-11 flex items-center gap-2 rounded-2xl border border-brand/30 bg-brand/5 p-3"
    >
      <input
        autoFocus
        value={value}
        onChange={(e) => setValue(e.target.value)}
        placeholder={`e.g. ${interrupt.missing_fields.includes("destination") ? "Tokyo, Japan" : "Oct 10 to Oct 17"}`}
        className="flex-1 rounded-lg border border-border bg-background px-3 py-2 text-sm outline-none focus:border-brand focus:ring-2 focus:ring-brand/20"
        disabled={sending}
      />
      <button
        type="submit"
        disabled={sending || !value.trim()}
        className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg bg-brand text-brand-foreground transition hover:bg-brand-hover disabled:cursor-not-allowed disabled:opacity-60"
        aria-label="Send answer"
      >
        {sending ? <Loader2 className="h-4 w-4 animate-spin" /> : <Send className="h-4 w-4" />}
      </button>
    </form>
  );
}
