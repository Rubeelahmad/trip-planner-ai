"use client";

import { useId, useState } from "react";
import clsx from "clsx";
import { CalendarCheck, CalendarClock, Check, CircleX, Eye, RotateCcw, Trash2, TriangleAlert } from "lucide-react";
import { Button, ErrorNotice, Field, Input, Modal, Notice, Textarea } from "@/components/ui";
import { toast } from "@/components/ui/toast";
import { adminApi, type TravelPackage } from "@/lib/b2bApi";
import { useMutation } from "@/lib/useApi";
import { formatDate, formatPrice } from "@/lib/format";
import ConfirmDialog from "@/components/admin/ops/ConfirmDialog";
import {
  currentTime,
  formatDateTimeFull,
  isoToLocalInput,
  localInputDaysFromNow,
  localInputToDate,
} from "@/components/admin/ops/utils";
import PackageImage from "./PackageImage";
import { withdrawnByAgency } from "./meta";

const NOTE_MAX = 1000;
const DAY_MS = 86_400_000;

// --- shared bits ------------------------------------------------------------------

function PackageMini({ pkg }: { pkg: TravelPackage }) {
  return (
    <div className="flex items-center gap-3 rounded-xl border border-border bg-background p-2.5">
      <PackageImage
        key={pkg.image_url ?? "none"}
        imageUrl={pkg.image_url}
        brandColor={pkg.agency_brand_color}
        destination={pkg.destination}
        compact
        className="h-12 w-16 shrink-0 rounded-lg [&>span]:hidden"
      />
      <div className="min-w-0">
        <p className="truncate text-sm font-semibold">{pkg.title}</p>
        <p className="truncate text-xs text-muted">
          {pkg.agency_name} · {pkg.destination} · {pkg.duration_days} {pkg.duration_days === 1 ? "day" : "days"}
        </p>
      </div>
    </div>
  );
}

function NoteCounter({ value }: { value: string }) {
  const n = value.trim().length;
  return (
    <span className={clsx("tabular-nums", n > NOTE_MAX && "font-semibold text-danger")}>
      {n.toLocaleString("en-US")}/{NOTE_MAX.toLocaleString("en-US")}
    </span>
  );
}

// --- approve / change window ----------------------------------------------------------

type Preset = "7" | "14" | "30" | "90" | "none" | "custom";

const PRESETS: { value: Preset; label: string; days: number | null }[] = [
  { value: "7", label: "7 days", days: 7 },
  { value: "14", label: "14 days", days: 14 },
  { value: "30", label: "30 days", days: 30 },
  { value: "90", label: "90 days", days: 90 },
  { value: "none", label: "No end date", days: null },
  { value: "custom", label: "Custom", days: null },
];

interface WindowState {
  preset: Preset;
  /** datetime-local values; an empty start means "as soon as it's approved". */
  start: string;
  end: string;
}

export type ApproveMode = "approve" | "change" | "reapprove";

function initialWindow(pkg: TravelPackage, mode: ApproveMode): WindowState {
  if (mode === "change") {
    if (pkg.starts_at || pkg.ends_at) {
      return { preset: "custom", start: isoToLocalInput(pkg.starts_at), end: isoToLocalInput(pkg.ends_at) };
    }
    return { preset: "none", start: "", end: "" };
  }
  return { preset: "30", start: "", end: localInputDaysFromNow(30) };
}

const MODE_COPY: Record<ApproveMode, { title: string; cta: string }> = {
  approve: { title: "Approve package", cta: "Approve" },
  change: { title: "Change promotion window", cta: "Save window" },
  reapprove: { title: "Re-approve with a new window", cta: "Re-approve" },
};

function TravellerPreview({
  pkg,
  goesLiveNow,
  start,
  end,
}: {
  pkg: TravelPackage;
  goesLiveNow: boolean;
  start: Date | null;
  end: Date | null;
}) {
  return (
    <div className="rounded-2xl border border-dashed border-border bg-background p-3">
      <p className="mb-2.5 flex items-center gap-1.5 text-[11px] font-semibold uppercase tracking-wider text-muted">
        <Eye className="h-3.5 w-3.5" aria-hidden />
        How travellers will see it
      </p>
      <div className="overflow-hidden rounded-xl border border-border bg-surface shadow-sm">
        <PackageImage
          key={pkg.image_url ?? "none"}
          imageUrl={pkg.image_url}
          brandColor={pkg.agency_brand_color}
          destination={pkg.destination}
          compact
          className="h-28 w-full"
        />
        <div className="p-3">
          <p className="truncate text-[11px] font-medium text-muted">
            {pkg.destination} · {pkg.duration_days} {pkg.duration_days === 1 ? "day" : "days"}
          </p>
          <p className="mt-0.5 line-clamp-2 text-sm font-semibold leading-snug">{pkg.title}</p>
          <p className="mt-1 line-clamp-2 text-xs text-muted">{pkg.summary}</p>
          <div className="mt-2.5 flex items-end justify-between gap-2">
            <span className="text-sm font-bold tabular-nums">{formatPrice(pkg.price, pkg.currency)}</span>
            <span className="truncate text-[10px] text-muted">by {pkg.agency_name}</span>
          </div>
        </div>
      </div>
      <p className="mt-2.5 text-[11px] leading-relaxed text-muted">
        <span className={clsx("font-semibold", goesLiveNow ? "text-success" : "text-sky-600 dark:text-sky-400")}>
          {goesLiveNow ? "Live as soon as you approve" : `Goes live ${formatDate(start?.toISOString())}`}
        </span>
        {end ? `, until ${formatDate(end.toISOString())}` : ", with no end date"}. Shown on {pkg.agency_name}&apos;s
        planner and the Plan To Travel marketplace while the agency is active.
      </p>
    </div>
  );
}

export function ApprovePackageModal({
  pkg,
  mode,
  onClose,
  onDone,
}: {
  pkg: TravelPackage;
  mode: ApproveMode;
  onClose: () => void;
  onDone: (updated: TravelPackage) => void;
}) {
  const [win, setWin] = useState<WindowState>(() => initialWindow(pkg, mode));
  // "Now" as of the last interaction — the clock is only read in handlers.
  const [now, setNow] = useState(currentTime);
  const [note, setNote] = useState(() => (mode === "change" ? (pkg.review_note ?? "") : ""));
  const [errors, setErrors] = useState<{ start?: string; end?: string; note?: string }>({});
  const { run, busy, error } = useMutation(adminApi.reviewPackage);
  const startId = useId();
  const endId = useId();
  const noteId = useId();
  const copy = MODE_COPY[mode];

  const startDate = localInputToDate(win.start);
  const endDate = localInputToDate(win.end);
  const effectiveStart = startDate ? startDate.getTime() : now;
  const goesLiveNow = !startDate || startDate.getTime() <= now;
  const windowProblem =
    endDate && endDate.getTime() <= effectiveStart
      ? startDate
        ? "The end must be after the start."
        : "The end must be in the future."
      : null;
  const runDays = endDate && !windowProblem ? Math.max(1, Math.round((endDate.getTime() - effectiveStart) / DAY_MS)) : null;

  function pickPreset(p: (typeof PRESETS)[number]) {
    setNow(currentTime());
    setErrors((e) => ({ ...e, start: undefined, end: undefined }));
    if (p.value === "custom") {
      setWin((w) => ({ ...w, preset: "custom" }));
      return;
    }
    setWin({ preset: p.value, start: "", end: p.days ? localInputDaysFromNow(p.days) : "" });
  }

  function edit(field: "start" | "end", value: string) {
    setNow(currentTime());
    setErrors((e) => ({ ...e, start: undefined, end: undefined }));
    setWin((w) => ({ ...w, preset: "custom", [field]: value }));
  }

  async function submit() {
    const t = currentTime();
    setNow(t);
    const next: typeof errors = {};
    if (win.start && !startDate) next.start = "Enter a valid start date and time.";
    if (win.end && !endDate) next.end = "Enter a valid end date and time.";
    if (endDate && endDate.getTime() <= (startDate ? startDate.getTime() : t)) {
      next.end = startDate ? "The end must be after the start." : "The end must be in the future.";
    }
    const trimmed = note.trim();
    if (trimmed.length > NOTE_MAX) next.note = `Keep the note under ${NOTE_MAX.toLocaleString("en-US")} characters.`;
    setErrors(next);
    if (Object.keys(next).length) return;

    const updated = await run(pkg.id, {
      action: "approve",
      starts_at: startDate ? startDate.toISOString() : null,
      ends_at: endDate ? endDate.toISOString() : null,
      note: trimmed || null,
    });
    if (!updated) return;
    if (mode === "change") toast.success(`Promotion window updated for “${updated.title}”.`);
    else if (updated.effective_status === "scheduled")
      toast.success(`“${updated.title}” is approved — it goes live ${formatDate(updated.starts_at)}.`);
    else toast.success(`“${updated.title}” is approved and live on the marketplace.`);
    onDone(updated);
  }

  const endError = errors.end ?? windowProblem;

  return (
    <Modal
      open
      onClose={busy ? () => undefined : onClose}
      title={copy.title}
      description="Choose when the package is promoted. It leaves the marketplace automatically when the window ends."
      size="lg"
      footer={
        <>
          <Button variant="secondary" onClick={onClose} disabled={busy}>
            Cancel
          </Button>
          <Button
            variant="success"
            icon={mode === "reapprove" ? RotateCcw : mode === "change" ? CalendarCheck : Check}
            loading={busy}
            disabled={!!windowProblem}
            onClick={submit}
          >
            {mode === "approve" && !goesLiveNow ? "Approve & schedule" : copy.cta}
          </Button>
        </>
      }
    >
      <div className="grid gap-5 md:grid-cols-[minmax(0,1fr)_220px]">
        <div className="min-w-0 space-y-5">
          <PackageMini pkg={pkg} />

          {withdrawnByAgency(pkg) && (
            <Notice tone="warning" icon={TriangleAlert} title="The agency withdrew this package">
              Approving puts it back on the marketplace even though {pkg.agency_name} took it down themselves —
              check with them first.
            </Notice>
          )}

          <fieldset>
            <legend className="mb-2 text-xs font-semibold text-foreground/80">Start now and promote for</legend>
            <div className="flex flex-wrap gap-2">
              {PRESETS.map((p) => {
                const active = win.preset === p.value;
                return (
                  <button
                    key={p.value}
                    type="button"
                    aria-pressed={active}
                    onClick={() => pickPreset(p)}
                    className={clsx(
                      "rounded-xl border px-3 py-1.5 text-xs font-semibold transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand/30",
                      active
                        ? "border-brand bg-brand/10 text-brand"
                        : "border-border bg-background text-foreground/75 hover:border-brand/40 hover:text-foreground"
                    )}
                  >
                    {p.label}
                  </button>
                );
              })}
            </div>
          </fieldset>

          <div className="grid gap-4 sm:grid-cols-2">
            <Field
              label="Starts"
              htmlFor={startId}
              error={errors.start}
              hint={win.start ? (goesLiveNow ? "In the past — goes live immediately." : undefined) : "Empty = as soon as you approve."}
            >
              <Input
                id={startId}
                type="datetime-local"
                value={win.start}
                onChange={(e) => edit("start", e.target.value)}
                error={errors.start}
                className="dark:scheme-dark"
              />
            </Field>
            <Field label="Ends" htmlFor={endId} error={endError} hint={win.end ? undefined : "Empty = no end date."}>
              <Input
                id={endId}
                type="datetime-local"
                value={win.end}
                min={win.start || undefined}
                onChange={(e) => edit("end", e.target.value)}
                error={endError}
                className="dark:scheme-dark"
              />
            </Field>
          </div>

          <div className="flex items-start gap-2.5 rounded-xl bg-brand/6 px-3.5 py-3 text-xs text-foreground/80">
            <CalendarClock className="mt-0.5 h-4 w-4 shrink-0 text-brand" aria-hidden />
            <p>
              {goesLiveNow ? (
                <strong>Goes live immediately</strong>
              ) : (
                <>
                  Goes live <strong>{formatDateTimeFull(startDate)}</strong>
                </>
              )}
              {endDate && !windowProblem ? (
                <>
                  {" "}
                  and ends <strong>{formatDateTimeFull(endDate)}</strong>
                  {runDays ? ` — about ${runDays} ${runDays === 1 ? "day" : "days"}` : ""}.
                </>
              ) : endDate ? (
                "."
              ) : (
                <> and stays live until you remove it.</>
              )}{" "}
              Times are in your local time zone.
            </p>
          </div>

          <Field
            label={
              <span className="flex items-center justify-between gap-2">
                <span>Note to the agency (optional)</span>
                <NoteCounter value={note} />
              </span>
            }
            htmlFor={noteId}
            error={errors.note}
            hint="Shown to the agency next to the package in their dashboard."
          >
            <Textarea
              id={noteId}
              value={note}
              onChange={(e) => {
                setNote(e.target.value);
                setErrors((er) => ({ ...er, note: undefined }));
              }}
              placeholder="e.g. Approved for the autumn campaign — great photos!"
              rows={3}
              error={errors.note}
            />
          </Field>

          {error && <ErrorNotice message={error} />}
        </div>

        <TravellerPreview pkg={pkg} goesLiveNow={goesLiveNow} start={startDate} end={endDate} />
      </div>
    </Modal>
  );
}

// --- reject -----------------------------------------------------------------------------

const REJECT_REASONS = [
  "Please add a clear, high-quality cover image.",
  "The summary needs more detail about what's included.",
  "Please double-check the price and currency.",
  "The highlights should describe concrete inclusions.",
];

export function RejectPackageModal({
  pkg,
  onClose,
  onDone,
}: {
  pkg: TravelPackage;
  onClose: () => void;
  onDone: (updated: TravelPackage) => void;
}) {
  const [note, setNote] = useState("");
  const [noteError, setNoteError] = useState<string | null>(null);
  const { run, busy, error } = useMutation(adminApi.reviewPackage);
  const noteId = useId();

  function addReason(reason: string) {
    setNoteError(null);
    setNote((n) => (n.includes(reason) ? n : n.trim() ? `${n.trim()}\n${reason}` : reason));
  }

  async function submit() {
    const trimmed = note.trim();
    if (!trimmed) {
      setNoteError("Tell the agency what to change so they can fix it and resubmit.");
      return;
    }
    if (trimmed.length > NOTE_MAX) {
      setNoteError(`Keep the note under ${NOTE_MAX.toLocaleString("en-US")} characters.`);
      return;
    }
    const updated = await run(pkg.id, { action: "reject", note: trimmed });
    if (!updated) return;
    toast.success(`“${updated.title}” was rejected. ${updated.agency_name} can see your note.`);
    onDone(updated);
  }

  return (
    <ConfirmDialog
      title="Reject package"
      description="The agency sees your note and can edit the package to resubmit it."
      confirmLabel="Reject package"
      confirmIcon={CircleX}
      tone="danger"
      busy={busy}
      error={error}
      onConfirm={submit}
      onClose={onClose}
    >
      <PackageMini pkg={pkg} />
      <Field
        label={
          <span className="flex items-center justify-between gap-2">
            <span>Note to the agency (required)</span>
            <NoteCounter value={note} />
          </span>
        }
        htmlFor={noteId}
        error={noteError}
      >
        <Textarea
          id={noteId}
          value={note}
          onChange={(e) => {
            setNote(e.target.value);
            setNoteError(null);
          }}
          placeholder="Explain what needs to change before this package can be promoted."
          rows={4}
          error={noteError}
          aria-required
        />
      </Field>
      <div>
        <p className="mb-1.5 text-[11px] font-semibold text-muted">Quick add</p>
        <div className="flex flex-wrap gap-1.5">
          {REJECT_REASONS.map((r) => (
            <button
              key={r}
              type="button"
              onClick={() => addReason(r)}
              className="rounded-full border border-border bg-background px-2.5 py-1 text-[11px] font-medium text-foreground/75 transition hover:border-brand/40 hover:text-brand"
            >
              {r}
            </button>
          ))}
        </div>
      </div>
    </ConfirmDialog>
  );
}

// --- remove -------------------------------------------------------------------------------

export function RemovePackageModal({
  pkg,
  onClose,
  onDone,
}: {
  pkg: TravelPackage;
  onClose: () => void;
  onDone: (updated: TravelPackage) => void;
}) {
  const [note, setNote] = useState("");
  const [noteError, setNoteError] = useState<string | null>(null);
  const { run, busy, error } = useMutation(adminApi.reviewPackage);
  const noteId = useId();

  async function submit() {
    const trimmed = note.trim();
    if (trimmed.length > NOTE_MAX) {
      setNoteError(`Keep the note under ${NOTE_MAX.toLocaleString("en-US")} characters.`);
      return;
    }
    const updated = await run(pkg.id, { action: "remove", note: trimmed || null });
    if (!updated) return;
    toast.success(`“${updated.title}” was removed from the marketplace.`);
    onDone(updated);
  }

  return (
    <ConfirmDialog
      title="Remove from the marketplace?"
      confirmLabel="Remove package"
      confirmIcon={Trash2}
      tone="danger"
      busy={busy}
      error={error}
      onConfirm={submit}
      onClose={onClose}
    >
      <PackageMini pkg={pkg} />
      <p className="text-sm text-foreground/80">
        <strong>{pkg.title}</strong> disappears from {pkg.agency_name}&apos;s planner and the marketplace{" "}
        <strong>immediately</strong>, and its promotion window is cleared. Removed packages drop out of the
        agency&apos;s dashboard, so they can&apos;t edit or resubmit it — you can still approve it again later from
        the Removed tab.
      </p>
      <Field
        label={
          <span className="flex items-center justify-between gap-2">
            <span>Internal note (optional)</span>
            <NoteCounter value={note} />
          </span>
        }
        htmlFor={noteId}
        error={noteError}
        hint="Kept with the package for your team."
      >
        <Textarea
          id={noteId}
          value={note}
          onChange={(e) => {
            setNote(e.target.value);
            setNoteError(null);
          }}
          placeholder="e.g. Removed at the agency's request."
          rows={3}
          error={noteError}
        />
      </Field>
    </ConfirmDialog>
  );
}
