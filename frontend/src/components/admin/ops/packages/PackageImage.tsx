"use client";

import { useState } from "react";
import clsx from "clsx";
import { MapPin, TreePalm } from "lucide-react";
import { brandGradient } from "@/components/admin/ops/utils";

/**
 * A package's cover image. Agency-supplied URLs can be missing or broken,
 * so both cases fall back to artwork in the agency's brand colour.
 * Render with `key={imageUrl}` so a changed URL gets a fresh attempt.
 */
export default function PackageImage({
  imageUrl,
  brandColor,
  destination,
  className,
  compact = false,
}: {
  imageUrl: string | null;
  brandColor: string;
  destination: string;
  className?: string;
  compact?: boolean;
}) {
  const [failed, setFailed] = useState(false);

  if (!imageUrl || failed) {
    return (
      <div
        className={clsx("relative flex items-end overflow-hidden text-white", compact ? "p-3" : "p-4", className)}
        style={{ background: brandGradient(brandColor) }}
        aria-hidden
      >
        <TreePalm
          className={clsx(
            "absolute text-white/20",
            compact ? "-right-2 -top-2 h-20 w-20" : "-right-4 -top-3 h-32 w-32"
          )}
          strokeWidth={1.25}
        />
        <span
          className={clsx(
            "relative inline-flex max-w-full items-center gap-1 rounded-full bg-black/20 px-2.5 py-1 font-semibold backdrop-blur-sm",
            compact ? "text-[10px]" : "text-xs"
          )}
        >
          <MapPin className="h-3 w-3 shrink-0" />
          <span className="truncate">{destination}</span>
        </span>
      </div>
    );
  }

  return (
    // eslint-disable-next-line @next/next/no-img-element
    <img
      src={imageUrl}
      alt=""
      loading="lazy"
      onError={() => setFailed(true)}
      className={clsx("bg-foreground/5 object-cover", className)}
    />
  );
}
