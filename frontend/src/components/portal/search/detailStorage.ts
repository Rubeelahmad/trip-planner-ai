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
  };
  flight: FlightOfferOption;
  allFlights: FlightOfferOption[];
}

const HOTEL_KEY = "ptt_hotel_selected";
const FLIGHT_KEY = "ptt_flight_selected";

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
