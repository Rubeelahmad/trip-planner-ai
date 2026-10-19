import { API_BASE_URL, ApiError } from "@/lib/api";
import type {
  BudgetResult,
  FlightOfferOption,
  FlightsResult,
  GeocodeResult,
  HotelOfferOption,
  HotelsResult,
  WeatherResult,
} from "@/lib/api";
import { tenantHeaders } from "@/lib/tenant";

export interface ThreadSummary {
  id: string;
  title: string;
  created_at: string;
  updated_at: string;
  last_message_preview: string | null;
}

export interface ChatMessage {
  id: number;
  thread_id: string;
  role: "user" | "assistant" | "system";
  content: string;
  metadata: {
    interrupt?: InterruptPayload;
    data?: TripData;
    trip_request?: TripRequestData;
    agent_trace?: AgentTraceEntry[];
    guardrail_notes?: string[];
    trip_search_id?: number | null;
    /** Client-side-only enrichment (never persisted by the backend) so a
     * flight/hotel pick renders as its full card in the chat instead of a
     * plain "Selected: ..." text bubble. Lost on reload — degrades to
     * plain text then, which is an acceptable trade for not having to
     * thread the full option through backend persistence for a purely
     * cosmetic confirmation message. */
    selectedFlight?: FlightOfferOption;
    selectedHotel?: HotelOfferOption;
    recommendations?: PlaceRecommendation[];
    /** Real hotel offers for the just-finished trip's destination, shown alongside `recommendations`. */
    recommendedHotels?: HotelsResult | null;
  } & Record<string, unknown>;
  created_at: string;
}

export interface PlaceRecommendation {
  name: string;
  reason: string;
}

/** Just enough of the finished trip to ask for recommendations against —
 * dates/adults are optional so a caller with only a destination name
 * still gets the "other places" suggestions, just without real hotels. */
export interface RecommendationContext {
  destination: string;
  start_date?: string | null;
  end_date?: string | null;
  adults?: number | null;
}

export interface RecommendationsResult {
  recommendations: PlaceRecommendation[];
  hotels: HotelsResult | null;
}

export interface AgentTraceEntry {
  agent: string;
  summary: string;
}

export interface TripRequestData {
  origin?: string | null;
  /** True if `origin` was inferred from the traveler's IP rather than
   * something they typed — never asked for explicitly. */
  origin_auto_detected?: boolean;
  destination?: string | null;
  start_date?: string | null;
  end_date?: string | null;
  duration_days?: number | null;
  adults?: number;
  budget?: number | null;
  home_currency?: string | null;
  preferences?: string | null;
  dates_assumed?: boolean;
  /** System-computed from the conversation's own wording (see
   * extractor.py's _domain_scope) — false only when the traveler has so
   * far asked about just one of flights/hotels, never both. */
  wants_flights?: boolean;
  wants_hotels?: boolean;
}

export interface TripData {
  flights?: FlightsResult | null;
  hotels?: HotelsResult | null;
  weather?: WeatherResult | null;
  geocode?: GeocodeResult | null;
  budget?: BudgetResult | null;
  selected_flight?: FlightOfferOption | null;
  selected_hotel?: HotelOfferOption | null;
  /** Every fetched flight/hotel offer (not just the original top-3
   * shortlist), for the "change your pick" UI on an already-selected
   * flight/hotel. */
  all_flight_options?: FlightOfferOption[];
  all_hotel_options?: HotelOfferOption[];
}

export interface ClarificationInterrupt {
  type: "clarification";
  missing_fields: string[];
  question: string;
  trip_request: TripRequestData;
  error?: string;
}

export interface ApprovalInterrupt {
  type: "approval";
  itinerary: string;
  trip_request: TripRequestData;
  trip_search_id?: number | null;
  error?: string;
  guardrail_notes: string[];
  data: TripData;
}

export interface FlightSelectionInterrupt {
  type: "flight_selection";
  question: string;
  options: FlightOfferOption[];
  trip_request: TripRequestData;
  /** Always true today — a traveler can decline to pick one (e.g. they
   * already booked their own flight) and still move on. */
  allow_skip?: boolean;
  error?: string;
}

export interface HotelSelectionInterrupt {
  type: "hotel_selection";
  question: string;
  options: HotelOfferOption[];
  trip_request: TripRequestData;
  allow_skip?: boolean;
  error?: string;
}

export type InterruptPayload =
  | ClarificationInterrupt
  | ApprovalInterrupt
  | FlightSelectionInterrupt
  | HotelSelectionInterrupt;

export interface TripSearch {
  id: number;
  thread_id: string;
  query: string;
  trip_request: TripRequestData | null;
  flights_result: FlightsResult | null;
  hotels_result: HotelsResult | null;
  weather_result: WeatherResult | null;
  itinerary: string | null;
  status: "pending" | "awaiting_human" | "completed" | "failed";
  guardrail_notes: string[];
  created_at: string;
  completed_at: string | null;
}

export interface TurnResult {
  status: "completed" | "interrupted";
  reply?: string | null;
  interrupt?: InterruptPayload | null;
  trip_request?: TripRequestData | null;
  data?: TripData | null;
  agent_trace?: AgentTraceEntry[];
  guardrail_notes?: string[];
  blocked?: boolean;
  error?: boolean;
  trip_search_id?: number | null;
}

export type StreamEvent =
  | { type: "step"; node: string }
  | ({ type: "final" } & TurnResult);

async function handleJsonResponse<T>(res: Response): Promise<T> {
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

function fetchJson(path: string, init?: RequestInit): Promise<Response> {
  return fetch(`${API_BASE_URL}${path}`, {
    ...init,
    headers: { "Content-Type": "application/json", ...tenantHeaders(), ...init?.headers },
  }).catch(() => {
    throw new ApiError(`Could not reach the trip planner API at ${API_BASE_URL}.`);
  });
}

export async function createThread(title?: string): Promise<ThreadSummary> {
  const res = await fetchJson("/api/threads", {
    method: "POST",
    body: JSON.stringify(title ? { title } : {}),
  });
  return handleJsonResponse<ThreadSummary>(res);
}

export async function listThreads(): Promise<ThreadSummary[]> {
  const res = await fetchJson("/api/threads");
  const body = await handleJsonResponse<{ threads: ThreadSummary[] }>(res);
  return body.threads;
}

export async function deleteThread(threadId: string): Promise<void> {
  const res = await fetchJson(`/api/threads/${threadId}`, { method: "DELETE" });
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
}

export async function getMessages(threadId: string): Promise<ChatMessage[]> {
  const res = await fetchJson(`/api/threads/${threadId}/messages`);
  const body = await handleJsonResponse<{ messages: ChatMessage[] }>(res);
  return body.messages;
}

export async function getSearches(threadId: string): Promise<TripSearch[]> {
  const res = await fetchJson(`/api/threads/${threadId}/searches`);
  const body = await handleJsonResponse<{ searches: TripSearch[] }>(res);
  return body.searches;
}

export async function sendTurn(
  threadId: string,
  body: { message?: string; resume?: Record<string, unknown>; language?: string }
): Promise<TurnResult> {
  const res = await fetchJson(`/api/threads/${threadId}/turn`, {
    method: "POST",
    body: JSON.stringify(body),
  });
  return handleJsonResponse<TurnResult>(res);
}

/** Streams NDJSON progress events for one turn (a new message or a resume
 * of a pending interrupt). Yields `{type:"step"}` events live, then exactly
 * one `{type:"final", ...}` event. */
export async function* streamTurn(
  threadId: string,
  body: { message?: string; resume?: Record<string, unknown>; language?: string },
  signal?: AbortSignal
): AsyncGenerator<StreamEvent> {
  let res: Response;
  try {
    res = await fetch(`${API_BASE_URL}/api/threads/${threadId}/turn/stream`, {
      method: "POST",
      headers: { "Content-Type": "application/json", ...tenantHeaders() },
      body: JSON.stringify(body),
      signal,
    });
  } catch (e) {
    if (e instanceof DOMException && e.name === "AbortError") throw e;
    throw new ApiError(`Could not reach the trip planner API at ${API_BASE_URL}.`);
  }

  if (!res.ok || !res.body) {
    let detail = res.statusText;
    try {
      const errBody = await res.json();
      detail = errBody.detail || detail;
    } catch {
      // ignore
    }
    throw new ApiError(detail, res.status);
  }

  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";

  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true });
    let newlineIndex: number;
    while ((newlineIndex = buffer.indexOf("\n")) >= 0) {
      const line = buffer.slice(0, newlineIndex).trim();
      buffer = buffer.slice(newlineIndex + 1);
      if (line) yield JSON.parse(line) as StreamEvent;
    }
  }
  if (buffer.trim()) yield JSON.parse(buffer.trim()) as StreamEvent;
}

export async function submitLead(lead: {
  name: string;
  email: string;
  phone: string;
  trip_search_id?: number | null;
  /** Set once the itinerary PDF upload has actually finished — lets the
   * backend email the traveler a durable backup link to it. */
  pdf_url?: string;
}): Promise<{ lead_id: number }> {
  const res = await fetchJson("/api/leads", {
    method: "POST",
    body: JSON.stringify(lead),
  });
  return handleJsonResponse<{ lead_id: number }>(res);
}

export async function getRecommendations(trip: RecommendationContext): Promise<RecommendationsResult> {
  const res = await fetchJson("/api/recommendations", {
    method: "POST",
    body: JSON.stringify(trip),
  });
  return handleJsonResponse<RecommendationsResult>(res);
}

export const AGENT_LABELS: Record<string, string> = {
  extract_details: "Understanding your request",
  clarify: "Asking a clarifying question",
  supervisor: "Deciding what to do next",
  weather_agent: "Checking the weather",
  flights_agent: "Searching flights",
  select_flight: "Waiting for your flight pick",
  hotels_agent: "Searching hotels",
  select_hotel: "Waiting for your hotel pick",
  itinerary_agent: "Drafting the itinerary",
  output_guardrail: "Reviewing the draft",
  approval: "Preparing for your review",
};
