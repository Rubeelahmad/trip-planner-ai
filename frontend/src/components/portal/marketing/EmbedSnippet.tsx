"use client";

import { useState } from "react";
import { Check, Copy } from "lucide-react";
import { toast } from "@/components/ui/toast";
import { useLanguage } from "@/lib/i18n/LanguageProvider";
import { useOrigin } from "./hooks";

const PLACEHOLDER_KEY = "pk_your_key";

/** Syntax-highlighted, copyable `<script>` embed line (theme tokens only). */
export default function EmbedSnippet() {
  const { t } = useLanguage();
  const origin = useOrigin();
  const [copied, setCopied] = useState(false);
  const src = `${origin}/embed.js`;
  const snippet = `<script src="${src}" data-agency="${PLACEHOLDER_KEY}" async></script>`;

  async function copy() {
    try {
      await navigator.clipboard.writeText(snippet);
      setCopied(true);
      toast.success(t("forAgencies.embedSnippet.toastCopied"));
      setTimeout(() => setCopied(false), 2000);
    } catch {
      toast.error(t("forAgencies.embedSnippet.toastCopyFailed"));
    }
  }

  return (
    <div className="overflow-hidden rounded-2xl border border-border bg-surface shadow-xl shadow-brand/5">
      <div className="flex items-center justify-between gap-3 border-b border-border bg-background/70 px-4 py-2.5">
        <div className="flex items-center gap-3">
          <div className="flex gap-1.5" aria-hidden>
            <span className="h-2.5 w-2.5 rounded-full bg-danger/60" />
            <span className="h-2.5 w-2.5 rounded-full bg-warning/60" />
            <span className="h-2.5 w-2.5 rounded-full bg-success/60" />
          </div>
          <span className="font-mono text-[11px] text-muted">your-website.html</span>
        </div>
        <button
          type="button"
          onClick={copy}
          aria-label={copied ? t("forAgencies.embedSnippet.copiedAriaLabel") : t("forAgencies.embedSnippet.copyAriaLabel")}
          className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-border bg-surface px-3 text-xs font-semibold text-foreground transition hover:border-brand/40 hover:text-brand focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand/40 data-[copied=true]:border-success/40 data-[copied=true]:text-success"
          data-copied={copied}
        >
          {copied ? <Check className="h-3.5 w-3.5" aria-hidden /> : <Copy className="h-3.5 w-3.5" aria-hidden />}
          {copied ? t("forAgencies.embedSnippet.copied") : t("forAgencies.embedSnippet.copy")}
        </button>
      </div>

      <div className="flex gap-4 px-4 py-5 font-mono text-[13px] leading-relaxed sm:px-5">
        <span aria-hidden className="select-none text-muted/60">
          1
        </span>
        <code className="min-w-0 flex-1 whitespace-pre-wrap wrap-anywhere">
          <span className="text-muted">&lt;</span>
          <span className="font-semibold text-brand">script</span>{" "}
          <span className="text-accent">src</span>
          <span className="text-muted">=</span>
          <span className="text-success">&quot;{src}&quot;</span>{" "}
          <span className="text-accent">data-agency</span>
          <span className="text-muted">=</span>
          <span className="text-success">&quot;{PLACEHOLDER_KEY}&quot;</span>{" "}
          <span className="text-accent">async</span>
          <span className="text-muted">&gt;&lt;/</span>
          <span className="font-semibold text-brand">script</span>
          <span className="text-muted">&gt;</span>
        </code>
      </div>
    </div>
  );
}

/** The optional attributes embed.js understands (see public/embed.js). */
export const EMBED_OPTIONS: { name: string; value: string; description: string }[] = [
  { name: "data-color", value: "#d6136c", description: "Colour of the floating button (a hex colour)." },
  { name: "data-label", value: "Plan with AI", description: "The button's text." },
  { name: "data-position", value: "right", description: "Which corner it sits in: left or right." },
];
