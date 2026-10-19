"use client";

import { useEffect, useRef, useState, type ReactNode } from "react";

/** Renders its children only while they're near the viewport — the page-
 * level "virtualisation" for heavy below-the-fold sections (card carousels
 * with images, the Leaflet map and its library). Until then it holds the
 * section's space with a skeleton so the page height doesn't jump.
 *
 * `once` (default) mounts the section the first time it gets close and
 * keeps it (right for stateful things like the map). `once={false}` also
 * unmounts it again once it has scrolled far away, freeing its images and
 * animations — the last measured height is kept so scrolling back doesn't
 * shift the layout. */
export default function LazyMount({
  children,
  minHeight = 280,
  rootMargin = "500px 0px",
  once = true,
  fallback,
}: {
  children: ReactNode;
  minHeight?: number;
  rootMargin?: string;
  once?: boolean;
  fallback?: ReactNode;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const [heldHeight, setHeldHeight] = useState(minHeight);
  const [visible, setVisible] = useState(false);

  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    if (typeof IntersectionObserver === "undefined") {
      queueMicrotask(() => setVisible(true));
      return;
    }
    const observer = new IntersectionObserver(
      ([entry]) => {
        if (entry.isIntersecting) {
          setVisible(true);
          if (once) observer.disconnect();
        } else if (!once) {
          setHeldHeight(Math.max(minHeight, el.offsetHeight));
          setVisible(false);
        }
      },
      { rootMargin }
    );
    observer.observe(el);
    return () => observer.disconnect();
  }, [once, rootMargin, minHeight]);

  return (
    <div ref={ref} style={visible ? undefined : { minHeight: heldHeight }}>
      {visible
        ? children
        : (fallback ?? <div aria-hidden className="h-60 animate-pulse rounded-3xl border border-border bg-foreground/4" />)}
    </div>
  );
}
