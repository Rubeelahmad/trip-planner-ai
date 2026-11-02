/** The sessionStorage contract between a search results page and its
 * detail page — flight/hotel search results have no stable server-side
 * id (they're ephemeral, re-fetched every search), so the clicked offer
 * plus the rest of that search's results (for the "similar options"
 * panel) are handed off this way rather than via a route param. Scoped
 * per-agency like the search-state storage already is, so switching
 * agency tabs in the same browser session never shows another agency's
 * selection. */
import type { FlightOfferOption, HotelOfferOption } from "@/lib/api";
import { readSession, writeSession } from "@/components/portal/search/utils";
import { emptyPassenger, type PassengerForm } from "@/components/portal/search/passengerForm";

export interface SelectedHotelDetail {
  params: { city: string; check_in: string; check_out: string; adults: number };
  hotel: HotelOfferOption;
  allHotels: HotelOfferOption[];
  nights: number;
}

export interface SelectedFlightDetail {
  params: {
    origin: string;
    destination: string;
    departure_date: string;
    return_date?: string | null;
    adults: number;
    children: number;
    infants: number;
    cabin_class: string;
    max_stops?: number;
  };
  flight: FlightOfferOption;
  allFlights: FlightOfferOption[];
}

const HOTEL_KEY = "ptt_hotel_selected";
const FLIGHT_KEY = "ptt_flight_selected";

/** The hotel page's own URL, so it survives a reload and can be shared: the hotel id plus the search it came from (the page
 * re-runs that search when its session hand-off is gone). */
export function hotelDetailsPath(params: SelectedHotelDetail["params"], hotelId: string): string {
  const qs = new URLSearchParams({
    hotel: hotelId, city: params.city, check_in: params.check_in, check_out: params.check_out, adults: String(params.adults),
  });
  return `/hotels/details?${qs.toString()}`;
}

export function stashSelectedHotel(agencyKey: string | null, detail: SelectedHotelDetail): void {
  writeSession(`${HOTEL_KEY}:${agencyKey ?? "direct"}`, detail);
}

export function readSelectedHotel(agencyKey: string | null): SelectedHotelDetail | null {
  return readSession<SelectedHotelDetail>(`${HOTEL_KEY}:${agencyKey ?? "direct"}`);
}

export function stashSelectedFlight(agencyKey: string | null, detail: SelectedFlightDetail): void {
  writeSession(`${FLIGHT_KEY}:${agencyKey ?? "direct"}`, detail);
}

export function readSelectedFlight(agencyKey: string | null): SelectedFlightDetail | null {
  return readSession<SelectedFlightDetail>(`${FLIGHT_KEY}:${agencyKey ?? "direct"}`);
}

// --- fare options -> checkout handoff --------------------------------------

/** The specific fare (offer_id + passenger_ids, from the fare-options
 * step) carried forward to checkout — kept separate from
 * SelectedFlightDetail since the fare chosen there may differ from the
 * cheapest-per-itinerary offer the results list showed (see flights.py's
 * dedupe-to-cheapest on the main list vs. get_fare_options' full set). */
export interface SelectedFareDetail {
  params: SelectedFlightDetail["params"];
  fare: FlightOfferOption;
}

const FARE_KEY = "ptt_flight_fare_selected";

export function stashSelectedFare(agencyKey: string | null, detail: SelectedFareDetail): void {
  writeSession(`${FARE_KEY}:${agencyKey ?? "direct"}`, detail);
}

export function readSelectedFare(agencyKey: string | null): SelectedFareDetail | null {
  return readSession<SelectedFareDetail>(`${FARE_KEY}:${agencyKey ?? "direct"}`);
}

// --- traveler details draft --------------------------------------------------

/** Contact details and per-passenger info, editable from BOTH the
 * fare-options sidebar and checkout, kept in sync via this one stashed
 * draft — so filling it in on fare-options carries straight through, a
 * page refresh or back/forward navigation never loses it, and editing it
 * again at checkout doesn't create a second source of truth. Deliberately
 * NOT the same lifetime as `getStoredLeadInfo` (localStorage, survives
 * forever across trips): this is per-booking-attempt detail (DOB,
 * passport numbers) that shouldn't quietly outlive the search it was
 * entered for, so it's sessionStorage like the rest of this flow's state. */
export interface TravelerDraft {
  email: string;
  phone: string;
  passengers: PassengerForm[];
  // The traveler counts this draft's passengers were sized for — without
  // this, re-entering fare-options after adding a traveler there (or
  // going back from checkout) would re-derive counts from the ORIGINAL
  // search's SelectedFlightDetail (never updated once a count changes),
  // silently reverting to the original count and wiping whatever was
  // just added. Carrying counts alongside the passengers they belong to
  // keeps both in sync regardless of which page last touched them.
  adults: number;
  children: number;
  infants: number;
}

const TRAVELER_KEY = "ptt_flight_travelers_draft";

export function stashTravelerDraft(agencyKey: string | null, draft: TravelerDraft): void {
  writeSession(`${TRAVELER_KEY}:${agencyKey ?? "direct"}`, draft);
}

export function readTravelerDraft(agencyKey: string | null): TravelerDraft | null {
  return readSession<TravelerDraft>(`${TRAVELER_KEY}:${agencyKey ?? "direct"}`);
}

/** A fresh search can have different traveler counts than the draft left
 * over from a previous one — and fare-options prefers the draft's counts, so
 * without this a new search for 3 travelers would still show the old 2.
 * Keeps whatever contact/passenger details still fit, resizing the rest. */
export function syncTravelerDraftCounts(
  agencyKey: string | null,
  counts: { adults: number; children: number; infants: number },
): void {
  const draft = readTravelerDraft(agencyKey);
  if (!draft) return;
  if (draft.adults === counts.adults && draft.children === counts.children && draft.infants === counts.infants) return;
  const total = counts.adults + counts.children + counts.infants;
  const passengers = draft.passengers.slice(0, total);
  while (passengers.length < total) passengers.push(emptyPassenger());
  stashTravelerDraft(agencyKey, { ...draft, ...counts, passengers });
}
