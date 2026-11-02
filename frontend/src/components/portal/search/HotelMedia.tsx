"use client";

import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import clsx from "clsx";
import { Award, BadgePercent, BedDouble, ChevronLeft, ChevronRight, Images, X } from "lucide-react";
import { lockBodyScroll } from "@/components/ui";
import HeroScene, { type HeroSceneName } from "@/components/portal/HeroScene";

const GRADIENTS = [
  "bg-linear-to-br from-brand to-accent",
  "bg-linear-to-tr from-brand via-brand to-accent",
  "bg-linear-to-bl from-accent to-brand",
  "bg-linear-to-tl from-brand-hover to-accent",
];

const HOTEL_SCENES: HeroSceneName[] = ["sunset", "ocean", "city", "dawn"];

function hash(s: string): number {
  let h = 0;
  for (let i = 0; i < s.length; i++) h = (h * 31 + s.charCodeAt(i)) | 0;
  return Math.abs(h);
}

/** A hotel's picture: its first photo when there is one, otherwise a generated brand cover (no stock photos): a gradient, a
 * soft dot pattern and light orbs placed deterministically per hotel. `labels` are the "Cheapest" / "Top rated" chips. */
export function HotelCover({
  seed,
  labels = [],
  photoUrl,
  className = "aspect-video",
}: {
  seed: string;
  labels?: string[];
  photoUrl?: string | null;
  className?: string;
}) {
  const [broken, setBroken] = useState(false);
  const h = hash(seed);
  const orbA = { left: `${10 + (h % 50)}%`, top: `${-30 + ((h >> 3) % 40)}%` };
  const orbB = { right: `${-10 + ((h >> 5) % 30)}%`, bottom: `${-40 + ((h >> 7) % 30)}%` };
  const showPhoto = !!photoUrl && !broken;
  return (
    <div className={clsx("relative overflow-hidden", className, !showPhoto && GRADIENTS[h % GRADIENTS.length])}>
      {showPhoto ? (
        // eslint-disable-next-line @next/next/no-img-element -- hotel photos come from the supplier's CDN, which can be any host
        <img
          src={photoUrl ?? undefined}
          alt=""
          loading="lazy"
          className="absolute inset-0 h-full w-full object-cover transition duration-300 group-hover:scale-105"
          onError={() => setBroken(true)}
        />
      ) : (
        <>
          <div
            aria-hidden
            className="absolute inset-0 opacity-60"
            style={{
              backgroundImage: "radial-gradient(circle at 1px 1px, rgba(255,255,255,0.28) 1px, transparent 0)",
              backgroundSize: "18px 18px",
            }}
          />
          <span aria-hidden className="absolute h-40 w-40 rounded-full bg-white/15 blur-2xl" style={orbA} />
          <span aria-hidden className="absolute h-48 w-48 rounded-full bg-white/10 blur-xl" style={orbB} />
          <div className="absolute inset-0 flex items-center justify-center">
            <span className="flex h-14 w-14 items-center justify-center rounded-2xl bg-white/20 text-white shadow-lg ring-1 ring-white/35 backdrop-blur-sm transition duration-300 group-hover:scale-110">
              <BedDouble className="h-7 w-7" />
            </span>
          </div>
        </>
      )}
      {labels.length > 0 && (
        <div className="absolute left-3 top-3 flex flex-wrap gap-1.5">
          {labels.map((label) => (
            <span
              key={label}
              className={clsx(
                "inline-flex items-center gap-1 rounded-full bg-surface/95 px-2.5 py-1 text-[11px] font-semibold shadow-sm",
                label === "Cheapest" ? "text-success" : "text-brand"
              )}
            >
              {label === "Cheapest" ? <BadgePercent className="h-3 w-3" /> : <Award className="h-3 w-3" />}
              {label}
            </span>
          ))}
        </div>
      )}
    </div>
  );
}

function Photo({ url, onFail, className }: { url: string; onFail: (url: string) => void; className?: string }) {
  return (
    // eslint-disable-next-line @next/next/no-img-element -- hotel photos come from the supplier's CDN, which can be any host
    <img src={url} alt="" loading="lazy" referrerPolicy="no-referrer" onError={() => onFail(url)} className={clsx("h-full w-full object-cover", className)} />
  );
}

function Lightbox({ photos, index, onIndex, onClose, name }: { photos: string[]; index: number; onIndex: (i: number) => void; onClose: () => void; name: string }) {
  useEffect(() => {
    const unlock = lockBodyScroll();
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
      if (e.key === "ArrowRight") onIndex((index + 1) % photos.length);
      if (e.key === "ArrowLeft") onIndex((index - 1 + photos.length) % photos.length);
    };
    window.addEventListener("keydown", onKey);
    return () => {
      window.removeEventListener("keydown", onKey);
      unlock();
    };
  }, [index, photos.length, onClose, onIndex]);

  return createPortal(
    <div className="fixed inset-0 z-70 flex flex-col bg-black/95 text-white" role="dialog" aria-modal="true" aria-label={`${name} photos`} onClick={onClose}>
      <div className="flex items-center justify-between px-4 py-3 text-sm" onClick={(e) => e.stopPropagation()}>
        <span className="font-semibold tabular-nums">{index + 1} / {photos.length}</span>
        <button type="button" onClick={onClose} aria-label="Close photos" className="flex h-10 w-10 items-center justify-center rounded-full bg-white/10 hover:bg-white/20">
          <X className="h-5 w-5" />
        </button>
      </div>
      <div className="relative flex min-h-0 flex-1 items-center justify-center px-2 pb-6">
        {/* eslint-disable-next-line @next/next/no-img-element -- supplier CDN, any host */}
        <img src={photos[index]} alt={`${name}, photo ${index + 1}`} onClick={(e) => e.stopPropagation()} className="max-h-full max-w-full rounded-lg object-contain" />
        {photos.length > 1 && (
          <>
            <button type="button" aria-label="Previous photo" onClick={(e) => { e.stopPropagation(); onIndex((index - 1 + photos.length) % photos.length); }} className="absolute left-2 flex h-11 w-11 items-center justify-center rounded-full bg-white/15 hover:bg-white/25">
              <ChevronLeft className="h-6 w-6" />
            </button>
            <button type="button" aria-label="Next photo" onClick={(e) => { e.stopPropagation(); onIndex((index + 1) % photos.length); }} className="absolute right-2 flex h-11 w-11 items-center justify-center rounded-full bg-white/15 hover:bg-white/25">
              <ChevronRight className="h-6 w-6" />
            </button>
          </>
        )}
      </div>
    </div>,
    document.body
  );
}

/** The banner at the top of a hotel page. With photos: a swipeable carousel on phones, a large photo plus a 2x2 grid on wider
 * screens, and a full-screen viewer. Without: the generated cover with a plain note about why there are no pictures. */
export function HotelGallery({ name, seed, photos, sample }: { name: string; seed: string; photos: string[]; sample: boolean }) {
  const [failed, setFailed] = useState<Set<string>>(() => new Set());
  const [index, setIndex] = useState(0);
  const [viewer, setViewer] = useState<number | null>(null);
  const track = useRef<HTMLDivElement>(null);
  const shown = photos.filter((u) => !failed.has(u));
  const fail = (u: string) => setFailed((prev) => new Set(prev).add(u));

  if (shown.length === 0) {
    // No photos: an illustrated scene (the same art as the page headers), a different one per hotel, never a fake photo.
    const scene = HOTEL_SCENES[hash(seed) % HOTEL_SCENES.length];
    return (
      <div className="relative isolate aspect-4/3 overflow-hidden rounded-2xl bg-[#0f0824] sm:aspect-21/9">
        <HeroScene scene={scene} shade="bottom" />
        <div className="absolute inset-0 flex items-center justify-center">
          <span className="flex h-16 w-16 items-center justify-center rounded-2xl bg-white/20 text-white shadow-lg ring-1 ring-white/35 backdrop-blur-sm">
            <BedDouble className="h-8 w-8" />
          </span>
        </div>
        <p className="absolute inset-x-0 bottom-0 px-4 pb-3 pt-10 text-xs font-medium text-white">
          {sample ? "Sample hotel: real photos appear once live hotel data is connected." : "This property has not provided photos yet."}
        </p>
      </div>
    );
  }

  const thumbs = shown.slice(1, 5);
  const more = shown.length - 5;
  return (
    <>
      {/* phones: swipe through the photos */}
      <div className="relative sm:hidden">
        <div
          ref={track}
          onScroll={() => {
            const el = track.current;
            if (el && el.clientWidth) setIndex(Math.round(el.scrollLeft / el.clientWidth));
          }}
          className="flex snap-x snap-mandatory overflow-x-auto rounded-2xl [scrollbar-width:none] [&::-webkit-scrollbar]:hidden"
        >
          {shown.map((u, i) => (
            <button key={u} type="button" onClick={() => setViewer(i)} aria-label={`Open photo ${i + 1} of ${shown.length}`} className="aspect-4/3 w-full shrink-0 snap-center">
              <Photo url={u} onFail={fail} />
            </button>
          ))}
        </div>
        {shown.length > 1 && (
          <span className="pointer-events-none absolute bottom-3 right-3 inline-flex items-center gap-1 rounded-full bg-black/60 px-2.5 py-1 text-xs font-semibold text-white">
            <Images className="h-3.5 w-3.5" aria-hidden />
            {Math.min(index, shown.length - 1) + 1} / {shown.length}
          </span>
        )}
      </div>

      {/* wider screens: one large photo and up to four smaller */}
      <div className={clsx("hidden h-104 gap-2 overflow-hidden rounded-2xl sm:grid", thumbs.length > 0 ? "grid-cols-4 grid-rows-2" : "grid-cols-1")}>
        <button type="button" onClick={() => setViewer(0)} aria-label="Open the main photo" className={clsx("overflow-hidden", thumbs.length > 0 && "col-span-2 row-span-2")}>
          <Photo url={shown[0]} onFail={fail} className="transition duration-300 hover:scale-105" />
        </button>
        {thumbs.map((u, i) => (
          <button key={u} type="button" onClick={() => setViewer(i + 1)} aria-label={`Open photo ${i + 2}`} className="relative overflow-hidden">
            <Photo url={u} onFail={fail} className="transition duration-300 hover:scale-105" />
            {i === thumbs.length - 1 && more > 0 && (
              <span className="absolute inset-0 flex items-center justify-center bg-black/50 text-sm font-bold text-white">+{more} photos</span>
            )}
          </button>
        ))}
      </div>

      {viewer !== null && <Lightbox photos={shown} index={Math.min(viewer, shown.length - 1)} onIndex={setViewer} onClose={() => setViewer(null)} name={name} />}
    </>
  );
}
