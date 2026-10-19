/** Shared between the flight-review step (where these are first
 * collected) and checkout (where they're confirmed/finalized, and
 * passport fields may need filling in if the chosen fare turns out to
 * require them when the default fare reviewed earlier didn't). */
export interface PassengerForm {
  title: string;
  gender: string;
  given_name: string;
  family_name: string;
  born_on: string;
  passport_number: string;
  passport_expiry: string;
  passport_country: string;
}

export function emptyPassenger(): PassengerForm {
  return { title: "mr", gender: "m", given_name: "", family_name: "", born_on: "", passport_number: "", passport_expiry: "", passport_country: "" };
}

/** Which age band a passenger slot is, by position — the backend always
 * orders the Duffel passenger request as adults, then children, then
 * infants (see flights.py's _build_passengers), so the matching
 * passenger_ids/checkout slots come back in that same order. */
export function passengerType(index: number, params: { adults: number; children: number }): "adult" | "child" | "infant" {
  if (index < params.adults) return "adult";
  if (index < params.adults + params.children) return "child";
  return "infant";
}
