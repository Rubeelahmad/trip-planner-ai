"use client";

import { useState, type InputHTMLAttributes } from "react";
import clsx from "clsx";
import { Eye, EyeOff, Lock } from "lucide-react";
import { Input } from "@/components/ui";
import { useLanguage } from "@/lib/i18n/LanguageProvider";
import { passwordStrength } from "./validation";

/** The kit's <Input> with a lock icon and a show/hide toggle. */
export function PasswordInput({
  id,
  error,
  ...props
}: Omit<InputHTMLAttributes<HTMLInputElement>, "type"> & { id: string; error?: string | null }) {
  const { t } = useLanguage();
  const [visible, setVisible] = useState(false);
  return (
    <div className="relative">
      <Input
        id={id}
        type={visible ? "text" : "password"}
        icon={Lock}
        error={error}
        className="pr-11"
        spellCheck={false}
        autoCapitalize="none"
        {...props}
      />
      <button
        type="button"
        onClick={() => setVisible((v) => !v)}
        aria-label={visible ? t("team.hidePassword") : t("team.showPassword")}
        aria-pressed={visible}
        aria-controls={id}
        title={visible ? t("team.hidePassword") : t("team.showPassword")}
        className="absolute right-1.5 top-1/2 flex h-7 w-7 -translate-y-1/2 items-center justify-center rounded-lg text-muted transition hover:bg-foreground/5 hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand/40"
      >
        {visible ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
      </button>
    </div>
  );
}

const TONE_BAR = {
  danger: "bg-danger",
  warning: "bg-warning",
  success: "bg-success",
} as const;

const TONE_TEXT = {
  danger: "text-danger",
  warning: "text-warning",
  success: "text-success",
} as const;

/** Four-segment strength meter shown under a new-password field. */
export function PasswordStrengthMeter({ value, id }: { value: string; id?: string }) {
  const { t } = useLanguage();
  const strength = passwordStrength(t, value);
  return (
    <div id={id} className="mt-2">
      <div className="flex gap-1" aria-hidden>
        {[1, 2, 3, 4].map((i) => (
          <span
            key={i}
            className={clsx(
              "h-1.5 flex-1 rounded-full transition-colors",
              i <= strength.score ? TONE_BAR[strength.tone] : "bg-foreground/10"
            )}
          />
        ))}
      </div>
      <p className="mt-1.5 flex items-center justify-between gap-3 text-[11px]" aria-live="polite">
        <span className="text-muted">{t("forAgencies.validation.passwordHint")}</span>
        {strength.label && (
          <span className={clsx("shrink-0 font-semibold", TONE_TEXT[strength.tone])}>
            <span className="sr-only">{t("forAgencies.validation.passwordStrengthSr")}</span>
            {strength.label}
          </span>
        )}
      </p>
    </div>
  );
}
