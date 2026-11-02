export const API_BASE_URL =
  process.env.NEXT_PUBLIC_API_URL?.replace(/\/$/, "") || "http://127.0.0.1:8000";

export interface TripRequest {
  origin: string;
  destination: string;
  start_date: string;
  end_date?: string;
  adults: number;
  home_currency?: string;
}

/** Baggage INCLUDED in the fare for this leg (Duffel's
 * segment.passengers[].baggages) — no weight is given by the API, only a
 * type and a count, so none is displayed/invented here. Distinct from
 * FlightOffer.baggage_services, which is PURCHASABLE extra baggage. */
export interface IncludedBaggage {
  type: string;
  quantity: number;
}

export interface FlightSegment {
  id?: string | null;
  from: string;
  to: string;
  from_country?: string | null;
  to_country?: string | null;
  origin_terminal?: string | null;
  destination_terminal?: string | null;
  departure: string;
  arrival: string;
  carrier: string;
  carrier_name?: string;
  carrier_logo_url?: string | null;
  flight_number: string;
  aircraft?: string | null;
  included_baggage?: IncludedBaggage[];
}

export interface FlightItinerary {
  duration: string;
  segments: FlightSegment[];
}

export interface FlightOffer {
  offer_id: string;
  passenger_ids: string[];
  price: string;
  currency: string;
  itineraries: FlightItinerary[];
  itinerary_key: string;
  fare_brand_name: string | null;
  cabin_class: string | null;
  cabin_class_marketing_name: string | null;
  changeable: boolean;
  change_fee: string | null;
  refundable: boolean;
  refund_fee: string | null;
  fee_currency: string | null;
  passport_required: boolean;
  expires_at: string | null;
  /** Whether Duffel requires this specific offer to be paid immediately
   * — false only on offers that genuinely support "hold price & space,
   * pay later" (see "Holding Orders and Paying Later" in Duffel's docs).
   * Defaults true-shaped when absent (mock data never sets it). */
  requires_instant_payment?: boolean;
  payment_required_by?: string | null;
  /** What a traveler will actually be charged — `price`/`currency` above
   * stay the raw provider price (what book_flight's revalidation checks
   * against), this is that same offer plus the booking agency's own
   * markup (see booking_pricing.py). Absent outside an agency context
   * (booking isn't possible there anyway) or for mock/sample data. */
  customer_price?: string | null;
  customer_currency?: string | null;
  /** The fare/tax split behind `price` — for display only (Fare / Fare
   * taxes / Total breakdown), never used in any calculation. */
  base_price?: string | null;
  tax_price?: string | null;
  baggage_services?: BaggageService[];
}

/** Extra checked/carry-on baggage this specific offer supports (Duffel's
 * `return_available_services` — the one ancillary it exposes this way;
 * seat selection is a separate, unimplemented capability, never faked
 * here). Fetched on demand at checkout via
 * publicApi.flightOfferExtras, not bundled into the offer itself. */
export interface BaggageService {
  id: string;
  price: string;
  currency: string;
  maximum_quantity: number;
  baggage_type: string | null;
  segment_ids: string[];
  passenger_ids: string[];
}

export interface FlightsResult {
  error?: string;
  mock?: { note: string; offers: FlightOffer[] };
  origin?: string;
  destination?: string;
  offers?: FlightOffer[];
}

/** A photo of a property (Duffel Stays: accommodation.photos[]). */
export interface HotelPhoto {
  url: string;
  caption?: string | null;
}

/** The room and rate facts shown on the hotel page. Duffel Stays supplies these from its rates call (not from search), so
 * live data fills them in once Stays access is approved; sample hotels already carry them. Everything is optional. */
export interface HotelRoomDetail {
  name: string;
  beds?: { type: string; count: number }[];
  /** room_only | breakfast | half_board | full_board | all_inclusive */
  board_type?: string | null;
  /** pay_now | guarantee | deposit */
  payment_type?: string | null;
  cancellation?: { refundable: boolean; free_until?: string | null };
}

/** Page-only detail for a hotel (see app/tools/hotels.py `_detail_from_accommodation`). Never sent to the AI planner. */
export interface HotelDetail {
  description?: string;
  photos?: HotelPhoto[];
  chain?: string;
  brand?: string;
  check_in_after?: string;
  check_in_before?: string;
  check_out_before?: string;
  phone?: string;
  email?: string;
  address?: { line_one?: string; city?: string; region?: string; postal_code?: string; country_code?: string };
  amenities?: { type?: string | null; description: string }[];
  room?: HotelRoomDetail;
}

export interface HotelOffer {
  name: string;
  hotel_id: string;
  price: string | null;
  currency: string | null;
  room_type: string | null;
  rating?: string | null;
  review_score?: number | null;
  review_count?: number | null;
  address?: string | null;
  latitude?: number | null;
  longitude?: number | null;
  amenities?: string[];
  photo_url?: string | null;
  /** What the traveler is actually charged (price + this agency's and the
   * platform's commission, tax and fee); `price`/`currency` stay the supplier
   * figure the booking endpoint re-checks. Absent outside an agency context. */
  customer_price?: string | null;
  customer_currency?: string | null;
  detail?: HotelDetail;
}

export interface FlightOfferOption extends FlightOffer {
  option_id: string;
  labels: string[];
}

export interface HotelOfferOption extends HotelOffer {
  option_id: string;
  labels: string[];
}

export interface HotelsResult {
  error?: string;
  mock?: { note: string; hotels: HotelOffer[] };
  city?: string;
  hotels?: HotelOffer[];
}

export interface WeatherDay {
  date: string;
  temp_max_c: number;
  temp_min_c: number;
  precipitation_mm: number;
  condition: string;
}

export interface WeatherResult {
  error?: string;
  note?: string;
  /** True when `days` is a "nearest available days" preview rather than
   * the forecast for the traveler's actual dates (too far out to forecast
   * yet). */
  preview?: boolean;
  days?: WeatherDay[];
}

export interface GeocodeResult {
  error?: string;
  query?: string;
  display_name?: string;
  lat?: number;
  lon?: number;
  country?: string;
  country_code?: string;
}

export interface BudgetResult {
  error?: string;
  amount?: number;
  from?: string;
  to?: string;
  rate?: number;
  converted?: number;
}

export interface TripPlanData {
  geocode?: GeocodeResult;
  weather?: WeatherResult;
  flights?: FlightsResult;
  hotels?: HotelsResult;
  budget?: BudgetResult | null;
}

export interface ToolCall {
  tool: string;
  input: Record<string, unknown>;
}

export interface TripResponse {
  itinerary: string;
  tool_calls: ToolCall[];
  mode: "agentic" | "fallback";
  data?: TripPlanData | null;
}

export class ApiError extends Error {
  status?: number;
  /** Set when the backend's `detail` was a structured object rather than
   * a plain string — e.g. book_flight's 409 "price changed" response
   * also carries `new_total_amount`/`new_currency` for the caller to act
   * on, not just a human-readable message. */
  data?: Record<string, unknown>;
  constructor(message: string, status?: number, data?: Record<string, unknown>) {
    super(message);
    this.name = "ApiError";
    this.status = status;
    this.data = data;
  }
}

export async function planTrip(req: TripRequest): Promise<TripResponse> {
  let res: Response;
  try {
    res = await fetch(`${API_BASE_URL}/plan-trip`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(req),
    });
  } catch {
    throw new ApiError(
      `Could not reach the trip planner API at ${API_BASE_URL}. Is the backend running?`
    );
  }

  if (!res.ok) {
    let detail = res.statusText;
    try {
      const body = await res.json();
      detail = body.detail || detail;
    } catch {
      // ignore parse errors
    }
    throw new ApiError(detail, res.status);
  }

  return res.json();
}

export async function checkHealth(): Promise<boolean> {
  try {
    const res = await fetch(`${API_BASE_URL}/health`, { cache: "no-store" });
    return res.ok;
  } catch {
    return false;
  }
}
