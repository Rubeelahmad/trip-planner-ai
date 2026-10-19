"use client";

import { useEffect, useState } from "react";
import clsx from "clsx";
import { MapPin, Package, X } from "lucide-react";
import { publicApi, type PublicPackage } from "@/lib/b2bApi";
import { useApi } from "@/lib/useApi";
import { useTenant } from "@/components/portal/TenantProvider";
import { Button, Card, EmptyState, ErrorNotice, Skeleton, Spinner } from "@/components/ui";
import PackageCard, { PackageCardSkeleton } from "@/components/portal/search/PackageCard";
import PackageDetailModal from "@/components/portal/search/PackageDetailModal";
import EnquiryModal from "@/components/portal/search/EnquiryModal";
import {
  BOX_CONTROL,
  CtaLink,
  PlanWithAiCard,
  ResultsHeader,
  SearchField,
  SearchHero,
} from "@/components/portal/search/shared";
import { plannerPath, plural } from "@/components/portal/search/utils";

const FILTER_ID = "package-destination";
const DEBOUNCE_MS = 350;

export default function PackagesView() {
  const tenant = useTenant();
  const agencyName = tenant.agency?.name ?? null;
  const [query, setQuery] = useState("");
  const [destination, setDestination] = useState("");
  const [viewing, setViewing] = useState<PublicPackage | null>(null);
  const [enquiring, setEnquiring] = useState<PublicPackage | null>(null);

  // Debounce the filter so typing "Bali" doesn't fire four requests.
  useEffect(() => {
    const timer = setTimeout(() => setDestination(query.trim().slice(0, 100)), DEBOUNCE_MS);
    return () => clearTimeout(timer);
  }, [query]);

  const { data, error, loading, reload } = useApi(
    () => publicApi.packages(destination || undefined),
    [destination]
  );

  function clearFilter() {
    setQuery("");
    setDestination("");
    document.getElementById(FILTER_ID)?.focus();
  }

  const packages = data?.packages ?? [];
  const filtered = Boolean(destination);

  let content;
  if (!data && !error) {
    content = (
      <div className="space-y-5" aria-hidden>
        <div className="space-y-2">
          <Skeleton className="h-6 w-48" />
          <Skeleton className="h-4 w-32" />
        </div>
        <div className="grid gap-5 sm:grid-cols-2 lg:grid-cols-3">
          {[0, 1, 2, 3, 4, 5].map((i) => (
            <PackageCardSkeleton key={i} />
          ))}
        </div>
      </div>
    );
  } else if (!data) {
    content = <ErrorNotice message={error ?? "Could not load packages."} onRetry={reload} />;
  } else {
    content = (
      <div className="space-y-5">
        <ResultsHeader
          title={agencyName ? `Packages from ${agencyName}` : "Packages on offer"}
          summary={
            <span className="tabular-nums">
              {plural(packages.length, "package")}
              {filtered ? ` matching “${destination}”` : ""}
              {!filtered && packages.some((p) => p.popularity_score > 0) ? " · most popular first" : ""}
            </span>
          }
          controls={
            loading ? (
              <span className="inline-flex items-center gap-2 text-xs font-medium text-muted" role="status">
                <Spinner className="h-3.5 w-3.5" />
                Updating…
              </span>
            ) : undefined
          }
        />

        {error && <ErrorNotice message={error} onRetry={reload} />}

        {packages.length === 0 ? (
          <Card>
            <EmptyState
              icon={Package}
              title={filtered ? `No packages for “${destination}”` : "No packages on offer right now"}
              description={
                filtered
                  ? "Try another destination — or let the AI planner design a trip there just for you."
                  : agencyName
                  ? `${agencyName} hasn't published any packages at the moment. The AI planner can put together a tailor-made trip instead.`
                  : "There are no agency packages on offer at the moment. The AI planner can put together a tailor-made trip instead."
              }
              action={
                <div className="flex flex-wrap justify-center gap-2">
                  {filtered && (
                    <Button variant="secondary" onClick={clearFilter}>
                      Clear filter
                    </Button>
                  )}
                  <CtaLink href={tenant.href(filtered ? plannerPath(`Plan a trip to ${destination}`) : "/")}>
                    Plan it with AI
                  </CtaLink>
                </div>
              }
            />
          </Card>
        ) : (
          <ul
            className={clsx(
              "grid gap-5 transition-opacity sm:grid-cols-2 lg:grid-cols-3",
              loading && "opacity-60"
            )}
            aria-label="Travel packages"
          >
            {packages.map((pkg, i) => (
              <li key={pkg.id}>
                <PackageCard
                  pkg={pkg}
                  showAgency={!tenant.agency}
                  // Not filtered (the list is in the backend's popularity
                  // order), among the top 3, and has real engagement — a
                  // brand-new marketplace with no views yet shouldn't
                  // label everything "Popular".
                  popular={!filtered && i < 3 && pkg.popularity_score > 0}
                  onView={() => setViewing(pkg)}
                  onEnquire={() => setEnquiring(pkg)}
                />
              </li>
            ))}
          </ul>
        )}
      </div>
    );
  }

  return (
    <div className="flex-1">
      <SearchHero
        scene="ocean"
        icon={Package}
        eyebrow="Packages"
        title={agencyName ? `Travel packages by ${agencyName}` : "Curated travel packages from trusted agencies"}
        subtitle={
          agencyName
            ? `Ready-made trips put together by the ${agencyName} team. Found one you like? Send an enquiry and they'll take care of the details with you.`
            : "Ready-made trips from travel agencies on Plan To Travel. Send an enquiry and the agency will get back to you with availability and pricing."
        }
      >
        <div className="max-w-xl">
          <SearchField id={FILTER_ID} label="Destination" icon={MapPin} boxClassName="bg-surface shadow-lg shadow-brand/5">
            <div className="flex items-center gap-2">
              <input
                id={FILTER_ID}
                type="search"
                className={clsx(BOX_CONTROL, "[&::-webkit-search-cancel-button]:hidden")}
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                placeholder="Filter by destination, e.g. Bali"
                autoComplete="off"
                maxLength={100}
              />
              {query && (
                <button
                  type="button"
                  onClick={clearFilter}
                  aria-label="Clear destination filter"
                  className="mt-1 flex h-6 w-6 shrink-0 items-center justify-center rounded-full text-muted transition hover:bg-foreground/5 hover:text-foreground"
                >
                  <X className="h-3.5 w-3.5" />
                </button>
              )}
            </div>
          </SearchField>
        </div>
      </SearchHero>

      <section aria-label="Travel packages" aria-busy={loading} className="mx-auto w-full max-w-6xl space-y-10 px-4 py-8 sm:px-6 sm:py-10">
        {content}

        {data && packages.length > 0 && (
          <PlanWithAiCard
            href={tenant.href("/")}
            title="Want something tailor-made? Plan it with AI"
            description={`Describe your ideal trip — where, when, who's coming and what you love — and ${
              agencyName ? `${agencyName}'s` : "our"
            } AI planner drafts a personal day-by-day itinerary for you.`}
            cta="Plan with AI"
          />
        )}
      </section>

      {viewing && (
        <PackageDetailModal
          pkg={viewing}
          onClose={() => setViewing(null)}
          onEnquire={() => {
            setEnquiring(viewing);
            setViewing(null);
          }}
        />
      )}
      {enquiring && (
        <EnquiryModal
          key={enquiring.id}
          pkg={enquiring}
          onClose={() => setEnquiring(null)}
          onUnavailable={() => {
            setEnquiring(null);
            reload();
          }}
        />
      )}
    </div>
  );
}
