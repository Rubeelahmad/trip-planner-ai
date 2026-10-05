"use client";

import {
  ArrowUpRight,
  Calendar,
  CircleCheck,
  FileDown,
  Mail,
  MapPin,
  MessageCircle,
  Phone,
  PlaneTakeoff,
  Route,
  UserRound,
  Users,
} from "lucide-react";
import { Avatar, Drawer, EmptyState, ErrorNotice, Skeleton } from "@/components/ui";
import { LeadStatusBadge } from "@/components/dashboard/status";
import { agencyApi, type Visitor, type VisitorDetail, type VisitorTrip } from "@/lib/b2bApi";
import { useApi } from "@/lib/useApi";
import { formatDate, formatNumber, visitorLabel } from "@/lib/format";
import { useLanguage } from "@/lib/i18n/LanguageProvider";
import { ActivityTimeline } from "./events";
import {
  ButtonLink,
  ItineraryPreview,
  PlanStatusBadge,
  RelativeTime,
  fullDateTime,
  mailtoHref,
  telHref,
  travellersLabel,
  tripDateRange,
  tripDestination,
  whatsappHref,
} from "./shared";

/** Drawer with one visitor's journey. Mount it with `visitorId=null` to keep it closed. */
export function VisitorDrawer({
  visitorId,
  preview,
  onClose,
}: {
  visitorId: string | null;
  /** The table row, when the drawer was opened from it — shown while the detail loads. */
  preview?: Visitor;
  onClose: () => void;
}) {
  if (!visitorId) return null;
  return <VisitorDrawerContent key={visitorId} visitorId={visitorId} preview={preview} onClose={onClose} />;
}

function countEvents(detail: VisitorDetail) {
  const counts: Record<string, number> = {};
  const threads = new Set<string>();
  for (const e of detail.events) {
    counts[e.event_type] = (counts[e.event_type] ?? 0) + 1;
    if (e.thread_id) threads.add(e.thread_id);
  }
  const n = (k: string) => counts[k] ?? 0;
  return {
    chats: threads.size,
    searches: n("trip_search"),
    plans: n("plan_generated"),
    downloads: n("plan_downloaded"),
    flights: n("flight_search"),
    hotels: n("hotel_search"),
    enquiries: n("package_enquiry"),
  };
}

function VisitorDrawerContent({
  visitorId,
  preview,
  onClose,
}: {
  visitorId: string;
  preview?: Visitor;
  onClose: () => void;
}) {
  const { t } = useLanguage();
  const { data, error, loading, reload } = useApi(() => agencyApi.visitor(visitorId), [visitorId]);

  const leadName = data?.lead?.name ?? preview?.lead_name ?? null;
  const title = leadName || visitorLabel(visitorId);
  const firstSeen = data?.events.length ? data.events[data.events.length - 1].created_at : preview?.first_seen;
  const lastSeen = data?.events[0]?.created_at ?? preview?.last_seen;

  return (
    <Drawer
      open
      onClose={onClose}
      title={title}
      subtitle={
        <span className="flex flex-wrap items-center gap-x-2 gap-y-0.5">
          <span>{leadName ? t("visitors.identifiedTraveller") : t("visitors.anonymousVisitor")}</span>
          {lastSeen && (
            <>
              <span aria-hidden>·</span>
              <span>
                {t("visitors.lastActivePrefix")} <RelativeTime iso={lastSeen} />
              </span>
            </>
          )}
        </span>
      }
    >
      {error && !data ? (
        <ErrorNotice message={error} onRetry={reload} />
      ) : !data ? (
        <DrawerSkeleton />
      ) : (
        <div className="space-y-7" aria-busy={loading}>
          {data.lead ? <LeadCard lead={data.lead} /> : <AnonymousCard />}

          <QuickStats detail={data} firstSeen={firstSeen} />

          <section aria-labelledby="visitor-trips">
            <h3 id="visitor-trips" className="mb-3 flex items-center gap-2 text-sm font-semibold">
              <Route className="h-4 w-4 text-brand" aria-hidden />
              {t("visitors.colTrips")}
              <span className="rounded-full bg-foreground/6 px-1.5 text-[10px] font-semibold text-muted tabular-nums">
                {data.trips.length}
              </span>
            </h3>
            {data.trips.length === 0 ? (
              <p className="rounded-xl border border-dashed border-border px-4 py-5 text-center text-xs text-muted">
                {t("visitors.noTripsYet")}
              </p>
            ) : (
              <ul className="space-y-2.5">
                {data.trips.map((trip) => (
                  <TripRow key={trip.id} trip={trip} />
                ))}
              </ul>
            )}
          </section>

          <section aria-labelledby="visitor-timeline">
            <h3 id="visitor-timeline" className="mb-4 flex items-center gap-2 text-sm font-semibold">
              <Calendar className="h-4 w-4 text-brand" aria-hidden />
              {t("visitors.timelineHeading")}
              <span className="rounded-full bg-foreground/6 px-1.5 text-[10px] font-semibold text-muted tabular-nums">
                {data.events.length}
              </span>
            </h3>
            {data.events.length === 0 ? (
              <EmptyState title={t("visitors.noActivityRecorded")} className="py-8" />
            ) : (
              <>
                <ActivityTimeline events={data.events} />
                {data.events.length >= 200 && (
                  <p className="mt-4 text-center text-[11px] text-muted">{t("visitors.showingLatest200")}</p>
                )}
              </>
            )}
          </section>
        </div>
      )}
    </Drawer>
  );
}

function LeadCard({ lead }: { lead: NonNullable<VisitorDetail["lead"]> }) {
  const { t } = useLanguage();
  const mail = mailtoHref(lead.email);
  const tel = telHref(lead.phone);
  const wa = whatsappHref(lead.phone);
  return (
    <div className="rounded-2xl border border-brand/20 bg-linear-to-br from-brand/7 to-accent/6 p-4">
      <div className="flex items-start gap-3">
        <Avatar name={lead.name} className="h-11 w-11 text-sm" />
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-2">
            <p className="truncate text-sm font-semibold">{lead.name}</p>
            <LeadStatusBadge status={lead.status} />
          </div>
          <div className="mt-1.5 space-y-1 text-xs">
            {lead.email && (
              <a href={mail ?? undefined} className="flex min-w-0 items-center gap-1.5 text-foreground/80 hover:text-brand">
                <Mail className="h-3.5 w-3.5 shrink-0 text-muted" aria-hidden />
                <span className="truncate">{lead.email}</span>
              </a>
            )}
            {lead.phone && (
              <a href={tel ?? undefined} className="flex items-center gap-1.5 text-foreground/80 hover:text-brand">
                <Phone className="h-3.5 w-3.5 shrink-0 text-muted" aria-hidden />
                <span className="tabular-nums">{lead.phone}</span>
              </a>
            )}
          </div>
        </div>
      </div>
      <div className="mt-4 flex flex-wrap gap-2">
        {mail && (
          <ButtonLink href={mail} size="sm" icon={Mail}>
            {t("visitors.email")}
          </ButtonLink>
        )}
        {tel && (
          <ButtonLink href={tel} size="sm" icon={Phone}>
            {t("visitors.call")}
          </ButtonLink>
        )}
        {wa && (
          <ButtonLink href={wa} size="sm" icon={MessageCircle} newTab>
            {t("visitors.whatsapp")}
          </ButtonLink>
        )}
        <ButtonLink href={`/agency/leads?lead=${lead.id}`} size="sm" variant="primary" icon={ArrowUpRight}>
          {t("visitors.openLead")}
        </ButtonLink>
      </div>
    </div>
  );
}

function AnonymousCard() {
  const { t } = useLanguage();
  return (
    <div className="flex items-start gap-3 rounded-2xl border border-dashed border-border bg-background p-4">
      <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-full bg-foreground/6 text-muted">
        <UserRound className="h-5 w-5" aria-hidden />
      </span>
      <div className="text-xs">
        <p className="text-sm font-semibold">{t("visitors.notIdentifiedYet")}</p>
        <p className="mt-0.5 leading-relaxed text-muted">{t("visitors.notIdentifiedDesc")}</p>
      </div>
    </div>
  );
}

function QuickStats({ detail, firstSeen }: { detail: VisitorDetail; firstSeen?: string | null }) {
  const { t } = useLanguage();
  const c = countEvents(detail);
  const stats = [
    { label: t("visitors.colAiSearches"), value: c.searches },
    { label: t("visitors.colPlans"), value: c.plans },
    { label: t("visitors.colDownloads"), value: c.downloads },
    { label: t("visitors.tripChats"), value: c.chats },
  ];
  const other = [
    c.flights
      ? (c.flights === 1 ? t("visitors.flightSearchSingular") : t("visitors.flightSearchPlural")).replace(
          "{count}",
          String(formatNumber(c.flights))
        )
      : null,
    c.hotels
      ? (c.hotels === 1 ? t("visitors.hotelSearchSingular") : t("visitors.hotelSearchPlural")).replace(
          "{count}",
          String(formatNumber(c.hotels))
        )
      : null,
    c.enquiries
      ? (c.enquiries === 1 ? t("visitors.packageEnquirySingular") : t("visitors.packageEnquiryPlural")).replace(
          "{count}",
          String(formatNumber(c.enquiries))
        )
      : null,
  ].filter(Boolean);
  return (
    <div>
      <dl className="grid grid-cols-2 gap-2 sm:grid-cols-4">
        {stats.map((s) => (
          <div key={s.label} className="rounded-xl border border-border bg-background px-3 py-2.5">
            <dt className="text-[11px] font-medium text-muted">{s.label}</dt>
            <dd className="mt-0.5 text-lg font-bold tabular-nums">{formatNumber(s.value)}</dd>
          </div>
        ))}
      </dl>
      <p className="mt-2 flex flex-wrap gap-x-3 gap-y-1 text-[11px] text-muted">
        {firstSeen && (
          <span title={fullDateTime(firstSeen)}>
            {t("visitors.firstSeenPrefix")} {formatDate(firstSeen)}
          </span>
        )}
        {other.length > 0 && <span>{other.join(" · ")}</span>}
      </p>
    </div>
  );
}

function TripRow({ trip }: { trip: VisitorTrip }) {
  const { t } = useLanguage();
  const tr = trip.trip_request;
  const dates = tripDateRange(tr?.start_date, tr?.end_date);
  const travellers = travellersLabel(tr?.adults);
  return (
    <li className="overflow-hidden rounded-xl border border-border bg-surface">
      <div className="p-3.5">
        <div className="flex items-start justify-between gap-3">
          <p className="flex min-w-0 items-center gap-1.5 text-sm font-semibold">
            <MapPin className="h-3.5 w-3.5 shrink-0 text-brand" aria-hidden />
            <span className="truncate">{tripDestination(tr, trip.thread_title)}</span>
          </p>
          <PlanStatusBadge status={trip.status} />
        </div>
        {(dates || travellers || tr?.origin) && (
          <p className="mt-1.5 flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-muted">
            {dates && (
              <span className="flex items-center gap-1">
                <Calendar className="h-3 w-3" aria-hidden />
                {dates}
                {tr?.dates_assumed && <span className="text-muted/80">{t("visitors.flexible")}</span>}
              </span>
            )}
            {travellers && (
              <span className="flex items-center gap-1">
                <Users className="h-3 w-3" aria-hidden />
                {travellers}
              </span>
            )}
            {tr?.origin && (
              <span className="flex items-center gap-1">
                <PlaneTakeoff className="h-3 w-3" aria-hidden />
                {t("visitors.fromPrefix")} {tr.origin}
              </span>
            )}
          </p>
        )}
        {trip.query && (
          <p className="mt-2 line-clamp-2 rounded-lg bg-foreground/4 px-2.5 py-1.5 text-xs text-foreground/75">
            &ldquo;{trip.query}&rdquo;
          </p>
        )}
        <div className="mt-2.5 flex flex-wrap items-center justify-between gap-2 text-[11px] text-muted">
          <span>
            {t("visitors.searchedPrefix")} <RelativeTime iso={trip.created_at} />
          </span>
          <span className="flex flex-wrap items-center gap-2.5">
            {trip.has_itinerary ? (
              <span className="flex items-center gap-1 font-medium text-success">
                <CircleCheck className="h-3.5 w-3.5" aria-hidden />
                {t("visitors.itineraryReady")}
              </span>
            ) : (
              <span>{t("visitors.noItineraryYet")}</span>
            )}
            {trip.lead_id && (
              <span className="flex items-center gap-1 font-medium text-brand">
                <FileDown className="h-3.5 w-3.5" aria-hidden />
                {t("visitors.downloaded")}
              </span>
            )}
          </span>
        </div>
      </div>
      <ItineraryPreview
        itinerary={trip.itinerary}
        pdfUrl={trip.pdf_url}
        label={tripDestination(tr, trip.thread_title)}
        failed={trip.status === "failed"}
      />
    </li>
  );
}

function DrawerSkeleton() {
  return (
    <div className="space-y-6" aria-hidden>
      <Skeleton className="h-28 w-full rounded-2xl" />
      <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
        {[0, 1, 2, 3].map((i) => (
          <Skeleton key={i} className="h-16 rounded-xl" />
        ))}
      </div>
      <div className="space-y-2.5">
        <Skeleton className="h-4 w-24" />
        <Skeleton className="h-24 w-full rounded-xl" />
        <Skeleton className="h-24 w-full rounded-xl" />
      </div>
      <div className="space-y-4">
        <Skeleton className="h-4 w-28" />
        {[0, 1, 2, 3].map((i) => (
          <div key={i} className="flex gap-3">
            <Skeleton className="h-8 w-8 rounded-full" />
            <div className="flex-1 space-y-1.5 pt-1">
              <Skeleton className="h-3.5 w-1/2" />
              <Skeleton className="h-3 w-3/4" />
            </div>
          </div>
        ))}
      </div>
    </div>
  );
}
