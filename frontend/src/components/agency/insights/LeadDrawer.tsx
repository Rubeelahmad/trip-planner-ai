"use client";

import { useId, useState } from "react";
import clsx from "clsx";
import {
  ChevronDown,
  FileText,
  Mail,
  MapPin,
  MessageCircle,
  NotebookPen,
  Phone,
  Save,
  ScrollText,
} from "lucide-react";
import { Avatar, Button, Drawer, ErrorNotice, Field, KeyValue, Select, Skeleton, Spinner, Textarea } from "@/components/ui";
import { toast } from "@/components/ui/toast";
import { LEAD_STATUSES, LEAD_STATUS_META, LeadStatusBadge } from "@/components/dashboard/status";
import { agencyApi, type Lead, type LeadDetail, type LeadPlan, type LeadStatus } from "@/lib/b2bApi";
import { useApi, useMutation } from "@/lib/useApi";
import { formatDate, formatPrice } from "@/lib/format";
import { ItineraryMarkdown } from "./ItineraryMarkdown";
import {
  ButtonLink,
  LeadSourceBadge,
  PlanStatusBadge,
  RelativeTime,
  fullDateTime,
  mailtoHref,
  telHref,
  travellersLabel,
  tripDateRange,
  tripDestination,
  updateLeadWithToast,
  whatsappHref,
} from "./shared";

const NOTES_MAX = 5000;

/** Drawer with one lead's details. Mount it with `leadId=null` to keep it closed. */
export function LeadDrawer({
  leadId,
  preview,
  onClose,
  onUpdated,
}: {
  leadId: number | null;
  /** The table row, when opened from it — used for the title while the detail loads. */
  preview?: Lead;
  onClose: () => void;
  /** Called after a successful save with the fresh lead and the status it had before. */
  onUpdated: (lead: LeadDetail, previousStatus: LeadStatus) => void;
}) {
  if (leadId === null) return null;
  return (
    <LeadDrawerContent key={leadId} leadId={leadId} preview={preview} onClose={onClose} onUpdated={onUpdated} />
  );
}

function LeadDrawerContent({
  leadId,
  preview,
  onClose,
  onUpdated,
}: {
  leadId: number;
  preview?: Lead;
  onClose: () => void;
  onUpdated: (lead: LeadDetail, previousStatus: LeadStatus) => void;
}) {
  const { data, error, reload, setData } = useApi(() => agencyApi.lead(leadId), [leadId]);
  const statusMutation = useMutation(updateLeadWithToast);
  const statusSelectId = useId();
  const lead: Lead | undefined = data ?? preview;

  async function changeStatus(next: LeadStatus) {
    if (!data || next === data.status) return;
    const previous = data.status;
    const updated = await statusMutation.run(leadId, { status: next });
    if (updated) {
      setData(updated);
      onUpdated(updated, previous);
      toast.success(`${updated.name} moved to ${LEAD_STATUS_META[next].label}.`);
    }
  }

  function handleNotesSaved(updated: LeadDetail) {
    setData(updated);
    onUpdated(updated, updated.status);
  }

  return (
    <Drawer
      open
      onClose={onClose}
      title={lead?.name ?? "Lead"}
      subtitle={
        lead ? (
          <span className="flex flex-wrap items-center gap-x-2 gap-y-1">
            <LeadStatusBadge status={lead.status} />
            <LeadSourceBadge source={lead.source} />
            <span title={fullDateTime(lead.created_at)}>Lead since {formatDate(lead.created_at)}</span>
          </span>
        ) : undefined
      }
    >
      {error && !data ? (
        <ErrorNotice message={error} onRetry={reload} />
      ) : !data ? (
        <DrawerSkeleton />
      ) : (
        <div className="space-y-7">
          <ContactCard lead={data} />

          <section aria-labelledby={`${statusSelectId}-heading`} className="space-y-5">
            <h3 id={`${statusSelectId}-heading`} className="sr-only">
              Follow-up
            </h3>
            <Field
              label="Pipeline status"
              htmlFor={statusSelectId}
              hint="Changes are saved as soon as you pick a new status."
            >
              <div className="relative">
                <Select
                  id={statusSelectId}
                  value={data.status}
                  disabled={statusMutation.busy}
                  onChange={(e) => changeStatus(e.target.value as LeadStatus)}
                >
                  {LEAD_STATUSES.map((s) => (
                    <option key={s} value={s}>
                      {LEAD_STATUS_META[s].label}
                    </option>
                  ))}
                </Select>
                {statusMutation.busy && (
                  <Spinner className="absolute right-8 top-1/2 h-4 w-4 -translate-y-1/2 text-brand" />
                )}
              </div>
            </Field>

            <NotesEditor leadId={data.id} saved={data.notes ?? ""} onSaved={handleNotesSaved} />
          </section>

          <section aria-labelledby="lead-plans">
            <h3 id="lead-plans" className="mb-3 flex items-center gap-2 text-sm font-semibold">
              <FileText className="h-4 w-4 text-brand" aria-hidden />
              Plans
              <span className="rounded-full bg-foreground/6 px-1.5 text-[10px] font-semibold text-muted tabular-nums">
                {data.plans.length}
              </span>
            </h3>
            {data.plans.length === 0 ? (
              <p className="rounded-xl border border-dashed border-border px-4 py-5 text-center text-xs leading-relaxed text-muted">
                {data.source === "package_enquiry"
                  ? "No AI plans are linked to this lead — they reached you through a package enquiry. Their message is in the notes above."
                  : "No AI plans are linked to this lead yet."}
              </p>
            ) : (
              <ul className="space-y-3">
                {data.plans.map((plan) => (
                  <PlanCard key={plan.id} plan={plan} />
                ))}
              </ul>
            )}
          </section>

          <section aria-label="Record details" className="rounded-2xl border border-border px-4 py-1.5">
            <div className="divide-y divide-border/70">
              <KeyValue label="Source">
                <LeadSourceBadge source={data.source} />
              </KeyValue>
              <KeyValue label="Created">
                <span title={fullDateTime(data.created_at)}>{formatDate(data.created_at)}</span>
              </KeyValue>
              <KeyValue label="Last activity">
                <RelativeTime iso={data.updated_at} />
              </KeyValue>
            </div>
          </section>
        </div>
      )}
    </Drawer>
  );
}

function ContactCard({ lead }: { lead: LeadDetail }) {
  const mail = mailtoHref(lead.email, lead.last_destination ? `Your trip to ${lead.last_destination}` : undefined);
  const tel = telHref(lead.phone);
  const wa = whatsappHref(lead.phone);
  return (
    <div className="rounded-2xl border border-brand/20 bg-linear-to-br from-brand/7 to-accent/6 p-4">
      <div className="flex items-start gap-3">
        <Avatar name={lead.name} className="h-11 w-11 text-sm" />
        <div className="min-w-0 flex-1 space-y-1 text-xs">
          <p className="truncate text-sm font-semibold">{lead.name}</p>
          {lead.email ? (
            <a href={`mailto:${lead.email}`} className="flex min-w-0 items-center gap-1.5 text-foreground/80 hover:text-brand">
              <Mail className="h-3.5 w-3.5 shrink-0 text-muted" aria-hidden />
              <span className="truncate">{lead.email}</span>
            </a>
          ) : (
            <p className="flex items-center gap-1.5 text-muted">
              <Mail className="h-3.5 w-3.5 shrink-0" aria-hidden />
              No email shared
            </p>
          )}
          {lead.phone ? (
            <a href={tel ?? undefined} className="flex items-center gap-1.5 text-foreground/80 hover:text-brand">
              <Phone className="h-3.5 w-3.5 shrink-0 text-muted" aria-hidden />
              <span className="tabular-nums">{lead.phone}</span>
            </a>
          ) : (
            <p className="flex items-center gap-1.5 text-muted">
              <Phone className="h-3.5 w-3.5 shrink-0" aria-hidden />
              No phone shared
            </p>
          )}
        </div>
      </div>
      <div className="mt-4 grid grid-cols-3 gap-2">
        <ButtonLink
          href={mail ?? "#"}
          size="sm"
          icon={Mail}
          disabled={!mail}
          title={mail ? `Email ${lead.email}` : "No email address"}
        >
          Email
        </ButtonLink>
        <ButtonLink
          href={tel ?? "#"}
          size="sm"
          icon={Phone}
          disabled={!tel}
          title={tel ? `Call ${lead.phone}` : "No phone number"}
        >
          Call
        </ButtonLink>
        <ButtonLink
          href={wa ?? "#"}
          size="sm"
          icon={MessageCircle}
          newTab
          disabled={!wa}
          title={wa ? "Message on WhatsApp (needs the number in international format)" : "No phone number"}
        >
          WhatsApp
        </ButtonLink>
      </div>
    </div>
  );
}

function NotesEditor({
  leadId,
  saved,
  onSaved,
}: {
  leadId: number;
  saved: string;
  onSaved: (lead: LeadDetail) => void;
}) {
  const id = useId();
  const [draft, setDraft] = useState(saved);
  const mutation = useMutation(updateLeadWithToast);
  const trimmed = draft.trim();
  const dirty = trimmed !== saved.trim();
  const tooLong = trimmed.length > NOTES_MAX;
  const tooLongMessage = tooLong
    ? `Notes can be at most ${NOTES_MAX.toLocaleString("en-US")} characters.`
    : null;

  async function save() {
    if (!dirty || tooLong || mutation.busy) return;
    const updated = await mutation.run(leadId, { notes: trimmed });
    if (updated) {
      setDraft(updated.notes ?? "");
      onSaved(updated);
      toast.success("Notes saved.");
    }
  }

  return (
    <div>
      <Field
        label={
          <span className="flex items-center gap-1.5">
            <NotebookPen className="h-3.5 w-3.5 text-muted" aria-hidden />
            Notes
          </span>
        }
        htmlFor={id}
        error={tooLongMessage}
        hint="Visible to your team only. Package enquiries include the traveller's message here."
      >
        <Textarea
          id={id}
          value={draft}
          rows={6}
          error={tooLongMessage}
          placeholder="Add call notes, quotes sent, preferences…"
          onChange={(e) => setDraft(e.target.value)}
          onKeyDown={(e) => {
            if ((e.metaKey || e.ctrlKey) && e.key === "Enter") {
              e.preventDefault();
              void save();
            }
          }}
          className="min-h-35 resize-y leading-relaxed"
        />
      </Field>
      <div className="mt-2 flex flex-wrap items-center justify-between gap-2">
        <span className={clsx("text-[11px] tabular-nums", tooLong ? "font-semibold text-danger" : "text-muted")}>
          {trimmed.length.toLocaleString("en-US")} / {NOTES_MAX.toLocaleString("en-US")}
        </span>
        <div className="flex items-center gap-2">
          {dirty && (
            <Button variant="ghost" size="sm" onClick={() => setDraft(saved)} disabled={mutation.busy}>
              Discard
            </Button>
          )}
          <Button size="sm" icon={Save} loading={mutation.busy} disabled={!dirty || tooLong} onClick={save}>
            Save notes
          </Button>
        </div>
      </div>
    </div>
  );
}

function PlanCard({ plan }: { plan: LeadPlan }) {
  const [open, setOpen] = useState(false);
  const panelId = useId();
  const tr = plan.trip_request;
  const dates = tripDateRange(tr?.start_date, tr?.end_date);
  const duration = tr?.duration_days ? `${tr.duration_days} day${tr.duration_days === 1 ? "" : "s"}` : null;
  const travellers = travellersLabel(tr?.adults);
  const budget =
    typeof tr?.budget === "number" && tr.budget > 0 ? formatPrice(tr.budget, tr.home_currency || "USD") : null;

  const facts = [
    { label: "Dates", value: dates ?? duration, wide: true },
    { label: "Travellers", value: travellers },
    { label: "Budget", value: budget },
  ];

  return (
    <li className="overflow-hidden rounded-2xl border border-border bg-surface">
      <div className="p-4">
        <div className="flex items-start justify-between gap-3">
          <div className="min-w-0">
            <p className="flex min-w-0 items-center gap-1.5 text-sm font-semibold">
              <MapPin className="h-3.5 w-3.5 shrink-0 text-brand" aria-hidden />
              <span className="truncate">{tripDestination(tr)}</span>
            </p>
            <p className="mt-0.5 text-[11px] text-muted">
              Planned <RelativeTime iso={plan.created_at} />
              {tr?.origin ? ` · from ${tr.origin}` : ""}
            </p>
          </div>
          <PlanStatusBadge status={plan.status} />
        </div>

        <dl className="mt-3 grid grid-cols-2 gap-2 text-xs sm:grid-cols-4">
          {facts.map((f) => (
            <div key={f.label} className={clsx("rounded-lg bg-foreground/4 px-2.5 py-2", f.wide && "col-span-2")}>
              <dt className="text-[10px] font-semibold uppercase tracking-wide text-muted">{f.label}</dt>
              <dd className="mt-0.5 font-medium tabular-nums">
                {f.value ?? <span className="text-muted">—</span>}
                {f.label === "Dates" && tr?.dates_assumed && (
                  <span className="ml-1 font-normal text-muted">(flexible)</span>
                )}
              </dd>
            </div>
          ))}
        </dl>

        {plan.query && (
          <div className="mt-3">
            <p className="text-[10px] font-semibold uppercase tracking-wider text-muted">Original request</p>
            <p className="mt-1 whitespace-pre-line rounded-lg border-l-2 border-brand/40 bg-foreground/4 px-3 py-2 text-xs leading-relaxed text-foreground/80">
              {plan.query}
            </p>
          </div>
        )}
      </div>

      {plan.itinerary ? (
        <>
          <button
            type="button"
            aria-expanded={open}
            aria-controls={panelId}
            onClick={() => setOpen((o) => !o)}
            className="flex w-full items-center justify-between gap-2 border-t border-border bg-background/60 px-4 py-2.5 text-xs font-semibold text-brand transition hover:bg-brand/5 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-brand/40"
          >
            <span className="flex items-center gap-1.5">
              <ScrollText className="h-3.5 w-3.5" aria-hidden />
              {open ? "Hide itinerary" : "Preview itinerary"}
            </span>
            <ChevronDown className={clsx("h-4 w-4 transition-transform", open && "rotate-180")} aria-hidden />
          </button>
          {open && (
            <div
              id={panelId}
              className="max-h-110 overflow-y-auto border-t border-border bg-background px-4 py-4"
              tabIndex={0}
              aria-label={`Itinerary for ${tripDestination(tr)}`}
            >
              <ItineraryMarkdown markdown={plan.itinerary} />
            </div>
          )}
        </>
      ) : (
        <p className="border-t border-border px-4 py-2.5 text-[11px] text-muted">
          {plan.status === "failed"
            ? "This search failed before an itinerary was drafted."
            : "No itinerary has been drafted for this search yet."}
        </p>
      )}
    </li>
  );
}

function DrawerSkeleton() {
  return (
    <div className="space-y-6" aria-hidden>
      <Skeleton className="h-36 w-full rounded-2xl" />
      <div className="space-y-2">
        <Skeleton className="h-3 w-24" />
        <Skeleton className="h-10 w-full rounded-xl" />
      </div>
      <div className="space-y-2">
        <Skeleton className="h-3 w-16" />
        <Skeleton className="h-36 w-full rounded-xl" />
      </div>
      <Skeleton className="h-44 w-full rounded-2xl" />
    </div>
  );
}
