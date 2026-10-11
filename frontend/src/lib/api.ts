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

export interface FlightSegment {
  from: string;
  to: string;
  from_country?: string | null;
  to_country?: string | null;
  departure: string;
  arrival: string;
  carrier: string;
  carrier_name?: string;
  carrier_logo_url?: string | null;
  flight_number: string;
  aircraft?: string | null;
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
}

export interface FlightsResult {
  error?: string;
  mock?: { note: string; offers: FlightOffer[] };
  origin?: string;
  destination?: string;
  offers?: FlightOffer[];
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
  constructor(message: string, status?: number) {
    super(message);
    this.name = "ApiError";
    this.status = status;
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
