"use client";

import { useState } from "react";
import clsx from "clsx";
import { Code, ExternalLink, MessageCircle, Package, Plane, UserRound, Users } from "lucide-react";
import {
  Avatar,
  Badge,
  Button,
  Card,
  EmptyState,
  ErrorNotice,
  PageHeader,
  Skeleton,
  Spinner,
  TD,
  TH,
  THead,
  TR,
  Table,
} from "@/components/ui";
import { useDashboard } from "@/components/dashboard/DashboardShell";
import { LeadStatusBadge } from "@/components/dashboard/status";
import { VisitorDrawer } from "@/components/agency/insights/VisitorDrawer";
import {
  ButtonLink,
  DestinationChips,
  Pagination,
  PeriodTabs,
  RelativeTime,
  fullDateTime,
  plannerUrl,
  replaceQueryParam,
  useInitialQueryParam,
  type Period,
} from "@/components/agency/insights/shared";
import { agencyApi, type Visitor } from "@/lib/b2bApi";
import { useApi } from "@/lib/useApi";
import { formatDate, formatNumber, visitorLabel } from "@/lib/format";
import { useLanguage } from "@/lib/i18n/LanguageProvider";

const PAGE_SIZE = 25;

export default function VisitorsPage() {
  const { t } = useLanguage();
  const { agency, isAgencyAdmin } = useDashboard();
  const [days, setDays] = useState<Period>(30);
  const [offset, setOffset] = useState(0);
  const { data, error, loading, reload } = useApi(
    () => agencyApi.visitors({ days, limit: PAGE_SIZE, offset }),
    [days, offset]
  );

  // Deep link (?v=<visitor_id>) opens that visitor's drawer on arrival;
  // after that, row clicks / closing the drawer take over.
  const deepLinkedId = useInitialQueryParam("v");
  const [picked, setPicked] = useState<string | null | undefined>(undefined);
  const selectedId = picked !== undefined ? picked : deepLinkedId || null;
  const selectedRow = data?.visitors.find((v) => v.visitor_id === selectedId);

  function openVisitor(id: string) {
    setPicked(id);
    replaceQueryParam("v", id);
  }

  function closeVisitor() {
    setPicked(null);
    replaceQueryParam("v", null);
  }

  function changePeriod(next: Period) {
    setDays(next);
    setOffset(0);
  }

  const visitors = data?.visitors ?? [];
  const total = data?.total ?? 0;
  const refreshing = loading && !!data;

  return (
    <div>
      <PageHeader
        title={t("visitors.title")}
        description={t("visitors.description")}
        actions={<PeriodTabs value={days} onChange={changePeriod} />}
      />

      {error && (
        <div className="mb-4">
          <ErrorNotice message={error} onRetry={reload} />
        </div>
      )}

      <Card padded={false} className="overflow-hidden">
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-border px-5 py-4">
          <div className="flex items-center gap-2.5">
            <span className="flex h-7 w-7 items-center justify-center rounded-lg bg-brand/10 text-brand">
              <Users className="h-4 w-4" aria-hidden />
            </span>
            <div>
              <h2 className="text-sm font-semibold">{t("visitors.journeysTitle")}</h2>
              <p className="text-xs text-muted tabular-nums">
                {data
                  ? `${formatNumber(total)} ${total === 1 ? t("visitors.visitorSingular") : t("visitors.visitorPlural")} ${t(
                      "visitors.activeInLast"
                    ).replace("{days}", String(days))}`
                  : t("visitors.loadingVisitors")}
              </p>
            </div>
          </div>
          {refreshing && <Spinner className="h-4 w-4" />}
        </div>

        {!data ? (
          error ? (
            <EmptyState title={t("visitors.couldntLoadTitle")} description={t("visitors.couldntLoadDesc")} />
          ) : (
            <TableSkeleton />
          )
        ) : visitors.length === 0 ? (
          <EmptyState
            icon={Users}
            title={offset > 0 ? t("visitors.noMoreTitle") : t("visitors.noneInLast").replace("{days}", String(days))}
            description={offset > 0 ? t("visitors.noMoreDesc") : t("visitors.emptyDesc")}
            action={
              <div className="flex flex-wrap items-center justify-center gap-2">
                {offset > 0 ? (
                  <Button variant="secondary" size="sm" onClick={() => setOffset(0)}>
                    {t("visitors.backToFirstPage")}
                  </Button>
                ) : (
                  <>
                    {days !== 90 && (
                      <Button variant="secondary" size="sm" onClick={() => changePeriod(90)}>
                        {t("visitors.show90Days")}
                      </Button>
                    )}
                    {isAgencyAdmin ? (
                      <ButtonLink href="/agency/settings" size="sm" variant="primary" icon={Code}>
                        {t("visitors.addPlannerToWebsite")}
                      </ButtonLink>
                    ) : (
                      agency && (
                        <ButtonLink href={plannerUrl(agency.public_key)} newTab size="sm" icon={ExternalLink}>
                          {t("visitors.openMyPlanner")}
                        </ButtonLink>
                      )
                    )}
                  </>
                )}
              </div>
            }
          />
        ) : (
          <div className={clsx("transition-opacity", refreshing && "opacity-60")} aria-busy={refreshing}>
            <Table>
              <THead>
                <TH>{t("visitors.colVisitor")}</TH>
                <TH>{t("visitors.colDestinations")}</TH>
                <TH className="text-right">{t("visitors.colTrips")}</TH>
                <TH className="text-right">{t("visitors.colAiSearches")}</TH>
                <TH className="text-right">{t("visitors.colPlans")}</TH>
                <TH className="text-right">{t("visitors.colDownloads")}</TH>
                <TH>{t("visitors.colOther")}</TH>
                <TH>{t("visitors.colFirstSeen")}</TH>
                <TH>{t("visitors.colLastActive")}</TH>
                <TH>{t("visitors.colStatus")}</TH>
              </THead>
              <tbody>
                {visitors.map((v) => (
                  <VisitorRow
                    key={v.visitor_id}
                    visitor={v}
                    selected={v.visitor_id === selectedId}
                    onOpen={() => openVisitor(v.visitor_id)}
                  />
                ))}
              </tbody>
            </Table>
            <Pagination
              offset={offset}
              limit={PAGE_SIZE}
              total={total}
              onChange={setOffset}
              busy={loading}
              noun={total === 1 ? t("visitors.visitorSingular") : t("visitors.visitorPlural")}
            />
          </div>
        )}
      </Card>

      <VisitorDrawer visitorId={selectedId} preview={selectedRow} onClose={closeVisitor} />
    </div>
  );
}

function VisitorRow({ visitor: v, selected, onOpen }: { visitor: Visitor; selected: boolean; onOpen: () => void }) {
  const { t } = useLanguage();
  const name = v.lead_name?.trim() || visitorLabel(v.visitor_id);
  return (
    <TR onClick={onOpen} className={clsx(selected && "bg-brand/5")}>
      <TD>
        <div className="flex min-w-50 items-center gap-3">
          {v.lead_name ? (
            <Avatar name={v.lead_name} />
          ) : (
            <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-foreground/6 text-muted">
              <UserRound className="h-4 w-4" aria-hidden />
            </span>
          )}
          <div className="min-w-0">
            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation();
                onOpen();
              }}
              className="flex max-w-55 items-center gap-1.5 truncate rounded text-left text-sm font-semibold hover:text-brand focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand/40"
            >
              <span className="truncate">{name}</span>
              {v.whatsapp_unread && (
                <span
                  title={t("visitors.newWhatsappMessage")}
                  className="inline-flex h-2 w-2 shrink-0 animate-pulse rounded-full bg-success"
                />
              )}
            </button>
            <p className="flex max-w-55 items-center gap-1.5 truncate text-xs text-muted">
              <span className="truncate">
                {v.lead_email || (v.lead_name ? v.lead_phone || t("visitors.leadFallback") : t("visitors.anonymous"))}
              </span>
              {v.whatsapp_unread && (
                <span className="inline-flex shrink-0 items-center gap-1 rounded-full bg-success/12 px-1.5 py-0.5 text-[10px] font-semibold text-success">
                  <MessageCircle className="h-2.5 w-2.5" aria-hidden />
                  {t("visitors.newMessageBadge")}
                </span>
              )}
            </p>
          </div>
        </div>
      </TD>
      <TD>
        <DestinationChips destinations={v.destinations} />
      </TD>
      <TD className="text-right tabular-nums">{formatNumber(v.trips)}</TD>
      <TD className="text-right tabular-nums">{formatNumber(v.searches)}</TD>
      <TD className="text-right tabular-nums">{formatNumber(v.plans_generated)}</TD>
      <TD className="text-right tabular-nums">
        <span className={clsx(v.downloads > 0 && "font-semibold text-success")}>{formatNumber(v.downloads)}</span>
      </TD>
      <TD>
        <OtherCell toolSearches={v.tool_searches} enquiries={v.enquiries} />
      </TD>
      <TD className="whitespace-nowrap text-xs text-muted">
        <span title={fullDateTime(v.first_seen)}>{formatDate(v.first_seen, { year: undefined })}</span>
      </TD>
      <TD className="text-xs text-muted">
        <RelativeTime iso={v.last_seen} />
      </TD>
      <TD>{v.lead_status ? <LeadStatusBadge status={v.lead_status} /> : <Badge>{t("visitors.anonymous")}</Badge>}</TD>
    </TR>
  );
}

function OtherCell({ toolSearches, enquiries }: { toolSearches: number; enquiries: number }) {
  const { t } = useLanguage();
  if (!toolSearches && !enquiries) return <span className="text-xs text-muted">—</span>;
  return (
    <div className="flex items-center gap-3 whitespace-nowrap text-xs tabular-nums">
      {toolSearches > 0 && (
        <span
          className="flex items-center gap-1"
          title={(toolSearches === 1 ? t("visitors.flightHotelSearchSingular") : t("visitors.flightHotelSearchPlural")).replace(
            "{count}",
            String(toolSearches)
          )}
        >
          <Plane className="h-3.5 w-3.5 text-accent" aria-hidden />
          {formatNumber(toolSearches)}
          <span className="sr-only">{t("visitors.flightHotelSearchesSr")}</span>
        </span>
      )}
      {enquiries > 0 && (
        <span
          className="flex items-center gap-1"
          title={(enquiries === 1 ? t("visitors.packageEnquirySingular") : t("visitors.packageEnquiryPlural")).replace(
            "{count}",
            String(enquiries)
          )}
        >
          <Package className="h-3.5 w-3.5 text-warning" aria-hidden />
          {formatNumber(enquiries)}
          <span className="sr-only">{t("visitors.packageEnquiriesSr")}</span>
        </span>
      )}
    </div>
  );
}

function TableSkeleton() {
  return (
    <div className="divide-y divide-border/70" aria-hidden>
      {Array.from({ length: 8 }, (_, i) => (
        <div key={i} className="flex items-center gap-4 px-5 py-3.5">
          <Skeleton className="h-8 w-8 rounded-full" />
          <div className="w-44 space-y-1.5">
            <Skeleton className="h-3.5 w-32" />
            <Skeleton className="h-3 w-20" />
          </div>
          <Skeleton className="hidden h-5 w-28 rounded-full sm:block" />
          <div className="hidden flex-1 items-center justify-end gap-6 md:flex">
            <Skeleton className="h-3.5 w-8" />
            <Skeleton className="h-3.5 w-8" />
            <Skeleton className="h-3.5 w-8" />
            <Skeleton className="h-3.5 w-16" />
          </div>
          <Skeleton className="ml-auto h-5 w-20 rounded-full md:ml-0" />
        </div>
      ))}
    </div>
  );
}
