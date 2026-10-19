"use client";

/** The agency-authored trip plan editor — create and edit share the same
 * component (`planId` undefined = create mode). Unlike the custom
 * proposal editor's loose content blocks, a trip plan has the concrete
 * fields an itinerary needs (route, dates, party size, an optional
 * flight/hotel), plus a day-by-day Markdown body either typed by hand or
 * drafted once via "Generate with AI" — the same itinerary-writing step
 * the client-facing chat planner uses, just triggered on demand instead
 * of through a conversation. Once saved, sharing (PDF preview, link,
 * email/WhatsApp) works exactly like the custom-proposal editor. */
import { useEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import NextLink from "next/link";
import {
  ArrowLeft, Copy, FileText, Mail, MessageCircle, MessageSquareText, Plus, Sparkles, Trash2, Wand2,
} from "lucide-react";
import {
  Button, Card, CardHeader, ErrorNotice, Field, Input, Select, Spinner, Tabs, Textarea, Toggle,
} from "@/components/ui";
import { toast } from "@/components/ui/toast";
import { agencyApi, type Lead, type TripPlan, type TripPlanFlightDetail, type TripPlanHotelDetail } from "@/lib/b2bApi";
import { useApi } from "@/lib/useApi";
import { getSiteUrl } from "@/lib/siteUrl";
import { SendModal } from "./SendModal";

/** "AI assist" scoped to just the itinerary field — unlike the full
 * "Generate with AI" panel (which searches flights/hotels from scratch,
 * create-mode only), this drafts the day-by-day plan from whatever is
 * ALREADY on the form: destination, dates, flight/hotel if filled in. If
 * there's existing itinerary text, it's sent along to be revised rather
 * than thrown away. Available any time, not just before the first save. */
function ItineraryAiAssistButton({
  tripFields, currentText, onResult,
}: {
  tripFields: {
    title: string; origin: string; destination: string; start_date: string; end_date: string;
    adults: number; summary: string; flight: TripPlanFlightDetail | null; hotel: TripPlanHotelDetail | null;
  };
  currentText: string;
  onResult: (text: string) => void;
}) {
  const [open, setOpen] = useState(false);
  const [brief, setBrief] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function generate() {
    if (!tripFields.destination.trim()) {
      setError("Add a destination above first.");
      return;
    }
    setBusy(true);
    setError(null);
    try {
      const { itinerary_text } = await agencyApi.tripPlans.aiItinerary({
        title: tripFields.title, origin: tripFields.origin, destination: tripFields.destination,
        start_date: tripFields.start_date || null, end_date: tripFields.end_date || null,
        adults: tripFields.adults, summary: tripFields.summary, flight: tripFields.flight, hotel: tripFields.hotel,
        brief: brief.trim(), current_itinerary: currentText,
      });
      onResult(itinerary_text);
      setOpen(false);
      setBrief("");
    } catch (err) {
      setError(err instanceof Error ? err.message : "Couldn't draft the itinerary — please try again.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="relative inline-block">
      <Button type="button" size="sm" variant="secondary" icon={Sparkles} onClick={() => setOpen((o) => !o)}>
        {currentText.trim() ? "AI revise" : "AI draft"}
      </Button>
      {open && (
        <div className="absolute right-0 top-full z-20 mt-1 w-80 rounded-xl border border-border bg-surface p-3 shadow-xl">
          <p className="mb-1.5 text-xs font-semibold">
            {currentText.trim()
              ? "Revise the current draft using the dates/flight/hotel above"
              : "Draft the day-by-day plan from the dates/flight/hotel above"}
          </p>
          <Textarea
            value={brief}
            onChange={(e) => setBrief(e.target.value)}
            placeholder="Optional — e.g. add a free afternoon on day 2 for shopping"
            className="min-h-[60px] text-xs"
            autoFocus
          />
          {error && <p className="mt-1 text-[11px] text-danger">{error}</p>}
          <div className="mt-2 flex justify-end gap-1.5">
            <Button size="sm" variant="ghost" onClick={() => setOpen(false)}>
              Cancel
            </Button>
            <Button size="sm" loading={busy} onClick={generate}>
              {busy ? "Thinking…" : currentText.trim() ? "Revise" : "Generate"}
            </Button>
          </div>
        </div>
      )}
    </div>
  );
}

const CURRENCIES = ["USD", "EUR", "GBP", "AED", "SAR", "PKR", "INR"];

/** The full TripPlanAiDraft shape, so a generated draft can populate
 * every field on the form — not just the itinerary/flight/hotel/price
 * (an earlier version of this panel silently dropped the destination/
 * dates/adults/budget it had just asked for, leaving them blank on the
 * main form even though the agency had just typed them in here). */
type AiDraft = {
  title: string; origin: string; destination: string; start_date: string | null; end_date: string | null;
  adults: number; budget: number | null; currency: string; summary: string; itinerary_text: string;
  flight: TripPlanFlightDetail | null; hotel: TripPlanHotelDetail | null; total_price: number | null;
};

const AI_FLOW_STEPS = [
  "Reading your request…",
  "Searching real flights…",
  "Searching real hotels…",
  "Writing your day-by-day plan…",
];

/** A fuller "the flow is going on" view for the one-shot AI generate call
 * — replaces the form while busy, rotating through the real stages this
 * pipeline runs (search flights, search hotels, draft itinerary — see
 * trip_plans.ai_generate_trip_plan) rather than a bare spinner, closer to
 * the feel of the client-facing chat planner actually working through a
 * request live. This is a single blocking request under the hood (no
 * real per-step events to listen for), so the rotation is a steady timer,
 * not a progress bar tied to real backend milestones. */
function AiFlowProgress() {
  const [stepIndex, setStepIndex] = useState(0);
  useEffect(() => {
    const id = setInterval(() => setStepIndex((i) => Math.min(i + 1, AI_FLOW_STEPS.length - 1)), 1800);
    return () => clearInterval(id);
  }, []);
  return (
    <div className="flex flex-col items-center gap-4 py-10 text-center">
      <div className="flex h-14 w-14 items-center justify-center rounded-2xl bg-brand/10 text-brand">
        <Sparkles className="h-7 w-7 animate-pulse" />
      </div>
      <div>
        <p className="text-sm font-semibold">Planning your trip…</p>
        <p className="mt-1 text-xs text-muted">{AI_FLOW_STEPS[stepIndex]}</p>
      </div>
      <div className="flex gap-1.5">
        {AI_FLOW_STEPS.map((step, i) => (
          <span
            key={step}
            className={`h-1.5 w-6 rounded-full transition-colors ${i <= stepIndex ? "bg-brand" : "bg-border"}`}
          />
        ))}
      </div>
    </div>
  );
}

function AiGeneratePanel({ onDraft }: { onDraft: (draft: AiDraft) => void }) {
  const [open, setOpen] = useState(false);
  const [mode, setMode] = useState<"text" | "fields">("text");

  const [request, setRequest] = useState("");
  const [wantsFlightsText, setWantsFlightsText] = useState(true);
  const [wantsHotelsText, setWantsHotelsText] = useState(true);
  const [textBusy, setTextBusy] = useState(false);
  const [textError, setTextError] = useState<string | null>(null);

  const [origin, setOrigin] = useState("");
  const [destination, setDestination] = useState("");
  const [startDate, setStartDate] = useState("");
  const [endDate, setEndDate] = useState("");
  const [adults, setAdults] = useState("2");
  const [preferences, setPreferences] = useState("");
  const [wantsFlights, setWantsFlights] = useState(true);
  const [wantsHotels, setWantsHotels] = useState(true);
  const [fieldsBusy, setFieldsBusy] = useState(false);
  const [fieldsError, setFieldsError] = useState<string | null>(null);

  async function generateFromText() {
    if (!request.trim()) {
      setTextError("Tell it where (and roughly when) you want to go.");
      return;
    }
    setTextBusy(true);
    setTextError(null);
    try {
      const draft = await agencyApi.tripPlans.aiGenerateFromText({
        request: request.trim(), wants_flights: wantsFlightsText, wants_hotels: wantsHotelsText,
      });
      onDraft(draft);
      toast.success("Draft generated — review and edit below, then save.");
      setOpen(false);
    } catch (err) {
      setTextError(err instanceof Error ? err.message : "Couldn't generate a draft — please try again.");
    } finally {
      setTextBusy(false);
    }
  }

  async function generateFromFields() {
    if (!destination.trim()) {
      setFieldsError("Give it a destination first.");
      return;
    }
    setFieldsBusy(true);
    setFieldsError(null);
    try {
      const draft = await agencyApi.tripPlans.aiGenerate({
        origin: origin.trim(), destination: destination.trim(),
        start_date: startDate || null, end_date: endDate || null,
        adults: Number(adults) || 1, preferences: preferences.trim(),
        wants_flights: wantsFlights, wants_hotels: wantsHotels,
      });
      onDraft(draft);
      toast.success("Draft generated — review and edit below, then save.");
      setOpen(false);
    } catch (err) {
      setFieldsError(err instanceof Error ? err.message : "Couldn't generate a draft — please try again.");
    } finally {
      setFieldsBusy(false);
    }
  }

  if (!open) {
    return (
      <Button type="button" variant="secondary" icon={Wand2} onClick={() => setOpen(true)}>
        Generate with AI
      </Button>
    );
  }

  const busy = textBusy || fieldsBusy;

  return (
    <Card className="border-brand/30 bg-brand/5">
      <CardHeader
        title="Generate a draft with AI"
        description="The same trip-planning engine behind your client-facing chat planner — searches real flights/hotels and writes a day-by-day plan you can edit before saving."
      />
      {busy ? (
        <AiFlowProgress />
      ) : (
        <>
      <div className="mb-3">
        <Tabs
          value={mode}
          onChange={setMode}
          options={[
            { value: "text", label: "Describe it" },
            { value: "fields", label: "Fill in details" },
          ]}
        />
      </div>

      {mode === "text" ? (
        <div className="space-y-3">
          <Field label="What trip should it plan?" htmlFor="ai-request">
            <Textarea
              id="ai-request"
              value={request}
              onChange={(e) => setRequest(e.target.value)}
              placeholder='e.g. "Plan a 7-day trip to Japan for 2 adults, leaving from Dubai, mid-range budget"'
              className="min-h-[80px]"
              autoFocus
            />
          </Field>
          <div className="flex flex-wrap gap-4">
            <Toggle checked={wantsFlightsText} onChange={setWantsFlightsText} label="Include flights" />
            <Toggle checked={wantsHotelsText} onChange={setWantsHotelsText} label="Include hotels" />
          </div>
          {textError && <ErrorNotice message={textError} />}
          <div className="flex justify-end gap-2">
            <Button type="button" variant="ghost" onClick={() => setOpen(false)}>
              Cancel
            </Button>
            <Button type="button" icon={Sparkles} loading={textBusy} onClick={generateFromText}>
              {textBusy ? "Planning…" : "Generate draft"}
            </Button>
          </div>
        </div>
      ) : (
        <div className="space-y-3">
          <div className="grid gap-3 sm:grid-cols-2">
            <Field label="From (origin)" htmlFor="ai-origin" hint="Optional — skip flights if left blank">
              <Input id="ai-origin" value={origin} onChange={(e) => setOrigin(e.target.value)} placeholder="Dubai" />
            </Field>
            <Field label="Destination" htmlFor="ai-destination">
              <Input id="ai-destination" value={destination} onChange={(e) => setDestination(e.target.value)} placeholder="Maldives" />
            </Field>
          </div>
          <div className="grid gap-3 sm:grid-cols-3">
            <Field label="Start date" htmlFor="ai-start">
              <Input id="ai-start" type="date" value={startDate} onChange={(e) => setStartDate(e.target.value)} />
            </Field>
            <Field label="End date" htmlFor="ai-end">
              <Input id="ai-end" type="date" value={endDate} onChange={(e) => setEndDate(e.target.value)} />
            </Field>
            <Field label="Adults" htmlFor="ai-adults">
              <Input id="ai-adults" type="number" min={1} max={20} value={adults} onChange={(e) => setAdults(e.target.value)} />
            </Field>
          </div>
          <Field label="Preferences" htmlFor="ai-preferences" hint="Optional — e.g. romantic, museums, budget-friendly">
            <Input id="ai-preferences" value={preferences} onChange={(e) => setPreferences(e.target.value)} />
          </Field>
          <div className="flex flex-wrap gap-4">
            <Toggle checked={wantsFlights} onChange={setWantsFlights} label="Include flights" />
            <Toggle checked={wantsHotels} onChange={setWantsHotels} label="Include hotels" />
          </div>
          {fieldsError && <ErrorNotice message={fieldsError} />}
          <div className="flex justify-end gap-2">
            <Button type="button" variant="ghost" onClick={() => setOpen(false)}>
              Cancel
            </Button>
            <Button type="button" icon={Sparkles} loading={fieldsBusy} onClick={generateFromFields}>
              {fieldsBusy ? "Generating…" : "Generate draft"}
            </Button>
          </div>
        </div>
      )}
        </>
      )}
    </Card>
  );
}

const RETURN_FLIGHT_FIELDS: (keyof TripPlanFlightDetail)[] = [
  "return_airline", "return_flight_number", "return_departure", "return_arrival", "return_depart_at", "return_arrive_at",
];

function FlightFields({ value, onChange }: { value: TripPlanFlightDetail | null; onChange: (v: TripPlanFlightDetail | null) => void }) {
  const v = value ?? {};
  const hasReturnData = RETURN_FLIGHT_FIELDS.some((k) => (v[k] ?? "") !== "");
  const [showReturn, setShowReturn] = useState(hasReturnData);

  function set(patch: Partial<TripPlanFlightDetail>) {
    onChange({ ...v, ...patch });
  }

  function toggleReturn(next: boolean) {
    setShowReturn(next);
    if (!next) {
      // Clears any previously-entered return leg rather than just hiding
      // it — otherwise unchecking "round trip" would silently leave stale
      // return-flight data saved underneath.
      set(Object.fromEntries(RETURN_FLIGHT_FIELDS.map((k) => [k, ""])));
    }
  }

  return (
    <div className="space-y-3">
      <div className="grid gap-3 sm:grid-cols-2">
        <Field label="Airline" htmlFor="flight-airline">
          <Input id="flight-airline" value={v.airline ?? ""} onChange={(e) => set({ airline: e.target.value })} placeholder="Emirates" />
        </Field>
        <Field label="Flight number" htmlFor="flight-number">
          <Input id="flight-number" value={v.flight_number ?? ""} onChange={(e) => set({ flight_number: e.target.value })} placeholder="EK203" />
        </Field>
      </div>
      <div className="grid gap-3 sm:grid-cols-2">
        <Field label="Departure airport/city" htmlFor="flight-departure">
          <Input id="flight-departure" value={v.departure ?? ""} onChange={(e) => set({ departure: e.target.value })} />
        </Field>
        <Field label="Arrival airport/city" htmlFor="flight-arrival">
          <Input id="flight-arrival" value={v.arrival ?? ""} onChange={(e) => set({ arrival: e.target.value })} />
        </Field>
      </div>
      <div className="grid gap-3 sm:grid-cols-3">
        <Field label="Departs at" htmlFor="flight-depart-at">
          <Input id="flight-depart-at" value={v.depart_at ?? ""} onChange={(e) => set({ depart_at: e.target.value })} placeholder="2026-12-01 09:40" />
        </Field>
        <Field label="Arrives at" htmlFor="flight-arrive-at">
          <Input id="flight-arrive-at" value={v.arrive_at ?? ""} onChange={(e) => set({ arrive_at: e.target.value })} placeholder="2026-12-01 14:10" />
        </Field>
        <Field label="Price" htmlFor="flight-price">
          <Input
            id="flight-price" type="number" min={0} step="0.01" value={v.price ?? ""}
            onChange={(e) => set({ price: e.target.value ? Number(e.target.value) : null })}
          />
        </Field>
      </div>
      <Field label="Notes" htmlFor="flight-notes" hint="Optional">
        <Input id="flight-notes" value={v.notes ?? ""} onChange={(e) => set({ notes: e.target.value })} />
      </Field>

      <div className="flex items-center justify-between border-t border-border pt-3">
        <span className="text-xs font-medium text-foreground/80">Round trip — add a return flight</span>
        <Toggle checked={showReturn} onChange={toggleReturn} />
      </div>
      {showReturn && (
        <div className="space-y-3 rounded-xl border border-dashed border-border bg-background p-3">
          <div className="grid gap-3 sm:grid-cols-2">
            <Field label="Return airline" htmlFor="flight-return-airline">
              <Input
                id="flight-return-airline" value={v.return_airline ?? ""}
                onChange={(e) => set({ return_airline: e.target.value })} placeholder="Emirates"
              />
            </Field>
            <Field label="Return flight number" htmlFor="flight-return-number">
              <Input
                id="flight-return-number" value={v.return_flight_number ?? ""}
                onChange={(e) => set({ return_flight_number: e.target.value })} placeholder="EK204"
              />
            </Field>
          </div>
          <div className="grid gap-3 sm:grid-cols-2">
            <Field label="Return departure airport/city" htmlFor="flight-return-departure">
              <Input
                id="flight-return-departure" value={v.return_departure ?? ""}
                onChange={(e) => set({ return_departure: e.target.value })}
              />
            </Field>
            <Field label="Return arrival airport/city" htmlFor="flight-return-arrival">
              <Input
                id="flight-return-arrival" value={v.return_arrival ?? ""}
                onChange={(e) => set({ return_arrival: e.target.value })}
              />
            </Field>
          </div>
          <div className="grid gap-3 sm:grid-cols-2">
            <Field label="Return departs at" htmlFor="flight-return-depart-at">
              <Input
                id="flight-return-depart-at" value={v.return_depart_at ?? ""}
                onChange={(e) => set({ return_depart_at: e.target.value })} placeholder="2026-12-08 20:00"
              />
            </Field>
            <Field label="Return arrives at" htmlFor="flight-return-arrive-at">
              <Input
                id="flight-return-arrive-at" value={v.return_arrive_at ?? ""}
                onChange={(e) => set({ return_arrive_at: e.target.value })} placeholder="2026-12-08 23:00"
              />
            </Field>
          </div>
        </div>
      )}
    </div>
  );
}

function HotelFields({ value, onChange }: { value: TripPlanHotelDetail | null; onChange: (v: TripPlanHotelDetail | null) => void }) {
  const v = value ?? {};
  function set(patch: Partial<TripPlanHotelDetail>) {
    onChange({ ...v, ...patch });
  }
  return (
    <div className="space-y-3">
      <Field label="Hotel name" htmlFor="hotel-name">
        <Input id="hotel-name" value={v.name ?? ""} onChange={(e) => set({ name: e.target.value })} placeholder="Sun Island Resort" />
      </Field>
      <Field label="Address" htmlFor="hotel-address" hint="Optional">
        <Input id="hotel-address" value={v.address ?? ""} onChange={(e) => set({ address: e.target.value })} />
      </Field>
      <div className="grid gap-3 sm:grid-cols-3">
        <Field label="Nights" htmlFor="hotel-nights">
          <Input
            id="hotel-nights" type="number" min={0} value={v.nights ?? ""}
            onChange={(e) => set({ nights: e.target.value ? Number(e.target.value) : null })}
          />
        </Field>
        <Field label="Price / night" htmlFor="hotel-price">
          <Input
            id="hotel-price" type="number" min={0} step="0.01" value={v.price_per_night ?? ""}
            onChange={(e) => set({ price_per_night: e.target.value ? Number(e.target.value) : null })}
          />
        </Field>
        <Field label="Rating" htmlFor="hotel-rating" hint="Out of 5">
          <Input
            id="hotel-rating" type="number" min={0} max={5} step="0.1" value={v.rating ?? ""}
            onChange={(e) => set({ rating: e.target.value ? Number(e.target.value) : null })}
          />
        </Field>
      </div>
      <Field label="Notes" htmlFor="hotel-notes" hint="Optional">
        <Input id="hotel-notes" value={v.notes ?? ""} onChange={(e) => set({ notes: e.target.value })} />
      </Field>
    </div>
  );
}

export default function TripPlanEditor({ planId }: { planId?: number }) {
  const router = useRouter();
  const isEdit = planId !== undefined;
  const existing = useApi(() => (isEdit ? agencyApi.tripPlans.get(planId) : Promise.resolve(null)), [planId]);
  const leadsQuery = useApi(() => agencyApi.leads({ limit: 100 }), []);

  const [title, setTitle] = useState("");
  const [origin, setOrigin] = useState("");
  const [destination, setDestination] = useState("");
  const [startDate, setStartDate] = useState("");
  const [endDate, setEndDate] = useState("");
  const [adults, setAdults] = useState("1");
  const [budget, setBudget] = useState("");
  const [currency, setCurrency] = useState("USD");
  const [coverImageUrl, setCoverImageUrl] = useState("");
  const [summary, setSummary] = useState("");
  const [itineraryText, setItineraryText] = useState("");
  const [flight, setFlight] = useState<TripPlanFlightDetail | null>(null);
  const [hotel, setHotel] = useState<TripPlanHotelDetail | null>(null);
  const [totalPrice, setTotalPrice] = useState("");
  const [leadId, setLeadId] = useState<number | "">("");
  const [isTemplate, setIsTemplate] = useState(false);
  const [coverUploading, setCoverUploading] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [saved, setSaved] = useState<TripPlan | null>(null);
  const [sendModal, setSendModal] = useState<"email" | "whatsapp" | null>(null);
  const coverInputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    const p = existing.data;
    if (!p) return;
    // Hydrates the local editable form from the fetched plan — an
    // external-data sync, not state derivable from props/state alone.
    // eslint-disable-next-line react-hooks/set-state-in-effect
    setTitle(p.title);
    setOrigin(p.origin);
    setDestination(p.destination);
    setStartDate(p.start_date ?? "");
    setEndDate(p.end_date ?? "");
    setAdults(String(p.adults));
    setBudget(p.budget != null ? String(p.budget) : "");
    setCurrency(p.currency);
    setCoverImageUrl(p.cover_image_url ?? "");
    setSummary(p.summary);
    setItineraryText(p.itinerary_text);
    setFlight(p.flight);
    setHotel(p.hotel);
    setTotalPrice(p.total_price != null ? String(p.total_price) : "");
    setLeadId(p.lead_id ?? "");
    setIsTemplate(p.is_template);
    setSaved(p);
  }, [existing.data]);

  function applyAiDraft(draft: {
    title: string; origin: string; destination: string; start_date: string | null; end_date: string | null;
    adults: number; budget: number | null; currency: string; summary: string; itinerary_text: string;
    flight: TripPlanFlightDetail | null; hotel: TripPlanHotelDetail | null; total_price: number | null;
  }) {
    setTitle(draft.title);
    setOrigin(draft.origin);
    setDestination(draft.destination);
    setStartDate(draft.start_date ?? "");
    setEndDate(draft.end_date ?? "");
    setAdults(String(draft.adults || 1));
    setBudget(draft.budget != null ? String(draft.budget) : "");
    setSummary(draft.summary);
    setItineraryText(draft.itinerary_text);
    setCurrency(draft.currency);
    setFlight(draft.flight);
    setHotel(draft.hotel);
    setTotalPrice(draft.total_price != null ? String(draft.total_price) : "");
  }

  async function handleCoverSelect(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    e.target.value = "";
    if (!file) return;
    setCoverUploading(true);
    try {
      const { url } = await agencyApi.uploadFile(file);
      setCoverImageUrl(url);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Could not upload that image.");
    } finally {
      setCoverUploading(false);
    }
  }

  function buildPayload() {
    return {
      lead_id: leadId === "" ? null : leadId,
      title: title.trim(),
      origin: origin.trim(),
      destination: destination.trim(),
      start_date: startDate || null,
      end_date: endDate || null,
      adults: Number(adults) || 1,
      budget: budget.trim() ? Number(budget) : null,
      currency,
      cover_image_url: coverImageUrl,
      summary: summary.trim(),
      itinerary_text: itineraryText,
      flight: flight && (flight.airline || flight.flight_number || flight.price != null) ? flight : null,
      hotel: hotel && (hotel.name || hotel.price_per_night != null) ? hotel : null,
      total_price: totalPrice.trim() ? Number(totalPrice) : null,
      is_template: isTemplate,
    };
  }

  async function save() {
    if (!title.trim()) {
      setError("Give this trip plan a title first.");
      return;
    }
    setSaving(true);
    setError(null);
    try {
      const payload = buildPayload();
      const result = isEdit || saved
        ? await agencyApi.tripPlans.update((saved?.id ?? planId)!, payload)
        : await agencyApi.tripPlans.create(payload);
      setSaved(result);
      toast.success("Trip plan saved.");
      if (!isEdit && !saved) router.replace(`/agency/trip-plans/${result.id}`);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not save — please try again.");
    } finally {
      setSaving(false);
    }
  }

  async function duplicate() {
    if (!saved) return;
    try {
      const copy = await agencyApi.tripPlans.duplicate(saved.id);
      toast.success("Duplicated — opening the copy.");
      router.push(`/agency/trip-plans/${copy.id}`);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Could not duplicate this trip plan.");
    }
  }

  async function remove() {
    if (!saved) return;
    if (!window.confirm("Delete this trip plan? This can't be undone.")) return;
    try {
      await agencyApi.tripPlans.remove(saved.id);
      toast.success("Trip plan deleted.");
      router.push("/agency/trip-plans");
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Could not delete this trip plan.");
    }
  }

  function copyShareLink() {
    if (!saved) return;
    const url = `${getSiteUrl()}/tp/${saved.share_token}`;
    navigator.clipboard.writeText(url).then(
      () => toast.success("Share link copied."),
      () => toast.error("Could not copy the link.")
    );
  }

  if (isEdit && existing.loading && !existing.data) {
    return (
      <div className="flex justify-center py-16">
        <Spinner />
      </div>
    );
  }

  return (
    <div className="max-w-3xl space-y-6">
      <div className="mb-2">
        <NextLink
          href="/agency/trip-plans"
          className="mb-2 inline-flex items-center gap-1.5 text-sm font-medium text-muted transition hover:text-foreground"
        >
          <ArrowLeft className="h-4 w-4" aria-hidden />
          Back to trip plans
        </NextLink>
        <h1 className="text-xl font-bold tracking-tight">{isEdit ? "Edit trip plan" : "New trip plan"}</h1>
        <p className="mt-1 text-sm text-muted">
          Build a structured itinerary by hand, or generate a first draft with AI and edit it from there.
        </p>
      </div>

      {!isEdit && !saved && (
        <div className="flex flex-wrap items-center gap-2">
          <AiGeneratePanel onDraft={applyAiDraft} />
          <NextLink href="/agency/trip-plans/planner?from=/agency/trip-plans/new">
            <Button type="button" variant="secondary" icon={MessageSquareText}>
              Build it live by chatting with AI
            </Button>
          </NextLink>
        </div>
      )}

      {saved && (
        <Card className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
          <div className="flex flex-wrap gap-2">
            <Button size="sm" variant="secondary" icon={FileText} onClick={() => agencyApi.tripPlans.previewPdf(saved.id)}>
              Preview PDF
            </Button>
            <Button size="sm" variant="secondary" icon={Copy} onClick={copyShareLink}>
              Copy share link
            </Button>
            <Button size="sm" variant="secondary" icon={Mail} onClick={() => setSendModal("email")}>
              Send by email
            </Button>
            <Button size="sm" variant="secondary" icon={MessageCircle} onClick={() => setSendModal("whatsapp")}>
              Send on WhatsApp
            </Button>
          </div>
          <div className="flex gap-2">
            <Button size="sm" variant="ghost" onClick={duplicate}>
              Duplicate
            </Button>
            <Button size="sm" variant="danger" icon={Trash2} onClick={remove}>
              Delete
            </Button>
          </div>
        </Card>
      )}

      <Card>
        <CardHeader title="Trip details" description="Route, dates and party size." />
        <div className="space-y-4">
          <Field label="Title" htmlFor="plan-title">
            <Input id="plan-title" value={title} onChange={(e) => setTitle(e.target.value)} maxLength={200} placeholder="Maldives Family Getaway" />
          </Field>
          <div className="grid gap-4 sm:grid-cols-2">
            <Field label="Origin" htmlFor="plan-origin" hint="Optional">
              <Input id="plan-origin" value={origin} onChange={(e) => setOrigin(e.target.value)} maxLength={200} placeholder="Dubai" />
            </Field>
            <Field label="Destination" htmlFor="plan-destination">
              <Input id="plan-destination" value={destination} onChange={(e) => setDestination(e.target.value)} maxLength={200} placeholder="Maldives" />
            </Field>
          </div>
          <div className="grid gap-4 sm:grid-cols-3">
            <Field label="Start date" htmlFor="plan-start">
              <Input id="plan-start" type="date" value={startDate} onChange={(e) => setStartDate(e.target.value)} />
            </Field>
            <Field label="End date" htmlFor="plan-end">
              <Input id="plan-end" type="date" value={endDate} onChange={(e) => setEndDate(e.target.value)} />
            </Field>
            <Field label="Adults" htmlFor="plan-adults">
              <Input id="plan-adults" type="number" min={1} max={20} value={adults} onChange={(e) => setAdults(e.target.value)} />
            </Field>
          </div>
          <div className="grid gap-4 sm:grid-cols-[2fr_1fr_1fr]">
            <Field label="Budget" htmlFor="plan-budget" hint="Optional — the traveler's own ceiling, not this plan's price">
              <Input id="plan-budget" type="number" min={0} step="0.01" value={budget} onChange={(e) => setBudget(e.target.value)} />
            </Field>
            <Field label="Total price" htmlFor="plan-total-price" hint="Optional">
              <Input id="plan-total-price" type="number" min={0} step="0.01" value={totalPrice} onChange={(e) => setTotalPrice(e.target.value)} />
            </Field>
            <Field label="Currency" htmlFor="plan-currency">
              <Select id="plan-currency" value={currency} onChange={(e) => setCurrency(e.target.value)}>
                {CURRENCIES.map((c) => (
                  <option key={c} value={c}>
                    {c}
                  </option>
                ))}
              </Select>
            </Field>
          </div>
          <Field
            label="Link to a lead"
            htmlFor="plan-lead"
            hint="Optional. Pre-fills the Send modal with this person's email/phone so you don't have to type it — you can still send to anyone else when you're ready."
          >
            <Select id="plan-lead" value={leadId} onChange={(e) => setLeadId(e.target.value ? Number(e.target.value) : "")}>
              <option value="">No lead — share link only</option>
              {leadsQuery.data?.leads.map((l: Lead) => (
                <option key={l.id} value={l.id}>
                  {l.name}
                </option>
              ))}
            </Select>
          </Field>
          <div>
            <p className="mb-1.5 text-xs font-medium text-muted">Cover image</p>
            {coverImageUrl ? (
              // eslint-disable-next-line @next/next/no-img-element -- an uploaded image, not a known/optimizable local asset
              <img src={coverImageUrl} alt="" className="mb-2 h-40 w-full rounded-xl object-cover" />
            ) : null}
            <input ref={coverInputRef} type="file" accept="image/jpeg,image/png,image/webp,image/gif" hidden onChange={handleCoverSelect} />
            <Button type="button" variant="secondary" size="sm" loading={coverUploading} onClick={() => coverInputRef.current?.click()}>
              {coverImageUrl ? "Replace cover image" : "Upload cover image"}
            </Button>
          </div>
          <Field label="Summary" htmlFor="plan-summary">
            <Textarea
              id="plan-summary"
              value={summary}
              onChange={(e) => setSummary(e.target.value)}
              placeholder="A one-paragraph pitch for this trip."
              className="min-h-[70px]"
            />
          </Field>
          <Toggle checked={isTemplate} onChange={setIsTemplate} label="Save as a reusable template (not tied to one traveler)" />
        </div>
      </Card>

      <Card>
        <CardHeader title="Flight" description="Optional — leave blank if this plan has no selected flight yet." />
        <FlightFields value={flight} onChange={setFlight} />
      </Card>

      <Card>
        <CardHeader title="Hotel" description="Optional — leave blank if this plan has no selected hotel yet." />
        <HotelFields value={hotel} onChange={setHotel} />
      </Card>

      <Card>
        <CardHeader
          title="Day-by-day itinerary"
          description="Markdown — use ## Day 1: ... headings per day, same as the AI planner's own output."
          action={
            <ItineraryAiAssistButton
              tripFields={{ title, origin, destination, start_date: startDate, end_date: endDate, adults: Number(adults) || 1, summary, flight, hotel }}
              currentText={itineraryText}
              onResult={setItineraryText}
            />
          }
        />
        <Textarea
          value={itineraryText}
          onChange={(e) => setItineraryText(e.target.value)}
          placeholder={"## Day 1: Arrival\n- Settle in, explore the resort\n\n## Day 2: ..."}
          className="min-h-[220px] font-mono text-xs"
        />
      </Card>

      {error && <ErrorNotice message={error} />}

      <div className="flex justify-end gap-2">
        <Button variant="secondary" onClick={() => router.push("/agency/trip-plans")}>
          Cancel
        </Button>
        <Button onClick={save} loading={saving} icon={Plus}>
          {isEdit ? "Save changes" : "Create trip plan"}
        </Button>
      </div>

      {saved && (
        <SendModal
          open={sendModal !== null}
          onClose={() => setSendModal(null)}
          kind={sendModal ?? "email"}
          leads={leadsQuery.data?.leads ?? []}
          defaultLeadId={leadId}
          onSend={async (value) => {
            if (sendModal === "email") {
              const res = await agencyApi.tripPlans.sendEmail(saved.id, { to_email: value || null });
              toast.success(`Sent to ${res.sent_to}.`);
            } else {
              const res = await agencyApi.tripPlans.sendWhatsApp(saved.id, { to_phone: value || null });
              toast.success(`Sent to ${res.sent_to}.`);
            }
          }}
        />
      )}
    </div>
  );
}
