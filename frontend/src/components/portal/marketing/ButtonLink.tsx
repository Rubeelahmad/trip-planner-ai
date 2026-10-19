"use client";

import Link from "next/link";
import type { ComponentProps } from "react";
import clsx from "clsx";
import type { LucideIcon } from "lucide-react";

/**
 * A Next <Link> styled like the UI kit's <Button> — the kit's Button renders
 * a <button>, and navigation CTAs on the marketing/auth pages must be real
 * links (middle-click, open in new tab, crawlable).
 */
type Variant = "primary" | "secondary" | "ghost" | "inverse" | "outline-inverse" | "light" | "glass";
type Size = "md" | "lg";

const VARIANTS: Record<Variant, string> = {
  primary: "bg-brand text-brand-foreground shadow-sm hover:bg-brand-hover",
  secondary: "border border-border bg-surface text-foreground hover:border-brand/40 hover:text-brand",
  ghost: "text-muted hover:bg-foreground/5 hover:text-foreground",
  // For use on a solid brand background (CTA band, auth brand panel).
  inverse: "bg-brand-foreground text-brand shadow-sm hover:opacity-90",
  "outline-inverse": "border border-brand-foreground/40 text-brand-foreground hover:bg-brand-foreground/10",
  // For use on a dark scenic section — fixed colours, so they read the same in light and dark themes.
  light: "bg-white font-bold text-[#1a1424] shadow-lg shadow-black/30 hover:-translate-y-0.5 hover:bg-[#ffd9a0]",
  glass: "border-2 border-white/70 bg-white/12 text-white backdrop-blur hover:-translate-y-0.5 hover:bg-white hover:text-[#1a1424]",
};

const SIZES: Record<Size, string> = {
  md: "h-10 gap-2 rounded-xl px-4 text-sm",
  lg: "h-12 gap-2 rounded-xl px-5 text-[15px]",
};

export default function ButtonLink({
  variant = "primary",
  size = "md",
  icon: Icon,
  trailingIcon: TrailingIcon,
  className,
  children,
  ...props
}: ComponentProps<typeof Link> & {
  variant?: Variant;
  size?: Size;
  icon?: LucideIcon;
  trailingIcon?: LucideIcon;
}) {
  return (
    <Link
      className={clsx(
        "inline-flex shrink-0 items-center justify-center font-semibold transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand/40 focus-visible:ring-offset-2 focus-visible:ring-offset-background",
        VARIANTS[variant],
        SIZES[size],
        className
      )}
      {...props}
    >
      {Icon && <Icon className="h-4 w-4" aria-hidden />}
      {children}
      {TrailingIcon && <TrailingIcon className="h-4 w-4" aria-hidden />}
    </Link>
  );
}
