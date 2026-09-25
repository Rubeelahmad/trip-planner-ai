"""Flight search via Amadeus Self-Service 'Flight Offers Search' (free sandbox)."""
from app.tools.amadeus_client import AmadeusNotConfigured, amadeus_get


async def resolve_iata_code(keyword: str) -> str | None:
    """Look up an IATA city/airport code from a free-text city name."""
    try:
        data = await amadeus_get(
            "/v1/reference-data/locations",
            {"keyword": keyword, "subType": "CITY,AIRPORT", "page[limit]": 1},
        )
    except AmadeusNotConfigured:
        raise
    results = data.get("data", [])
    if not results:
        return None
    return results[0]["iataCode"]


async def search_flights(
    origin: str,
    destination: str,
    departure_date: str,
    return_date: str | None = None,
    adults: int = 1,
    max_results: int = 5,
) -> dict:
    """Search flight offers. `origin`/`destination` may be city names or IATA codes."""
    try:
        origin_code = origin if len(origin) == 3 and origin.isalpha() else await resolve_iata_code(origin)
        dest_code = destination if len(destination) == 3 and destination.isalpha() else await resolve_iata_code(destination)

        if not origin_code or not dest_code:
            return {"error": f"Could not resolve airport codes for {origin} -> {destination}"}

        params = {
            "originLocationCode": origin_code.upper(),
            "destinationLocationCode": dest_code.upper(),
            "departureDate": departure_date,
            "adults": adults,
            "max": max_results,
            "currencyCode": "USD",
        }
        if return_date:
            params["returnDate"] = return_date

        data = await amadeus_get("/v2/shopping/flight-offers", params)
    except AmadeusNotConfigured as e:
        return {"error": str(e), "mock": _mock_flights(origin, destination, departure_date, return_date)}

    offers = []
    for offer in data.get("data", []):
        price = offer["price"]
        itineraries = []
        for itin in offer["itineraries"]:
            segments = [
                {
                    "from": seg["departure"]["iataCode"],
                    "to": seg["arrival"]["iataCode"],
                    "departure": seg["departure"]["at"],
                    "arrival": seg["arrival"]["at"],
                    "carrier": seg["carrierCode"],
                    "flight_number": seg["number"],
                }
                for seg in itin["segments"]
            ]
            itineraries.append({"duration": itin["duration"], "segments": segments})
        offers.append({
            "price": price["total"],
            "currency": price["currency"],
            "itineraries": itineraries,
        })

    return {"origin": origin_code, "destination": dest_code, "offers": offers}


def _mock_flights(origin: str, destination: str, departure_date: str, return_date: str | None) -> dict:
    """Illustrative fallback used only when Amadeus credentials are absent —
    three offers with deliberately different price/duration tradeoffs, so
    select_flight (app/agents/selection.py) has a real choice to present
    (cheapest vs. fastest vs. a nonstop-but-pricier middle option) instead
    of a single-option auto-pick."""
    return {
        "note": "Sample data — configure AMADEUS_API_KEY/SECRET for live prices.",
        "offers": [
            {
                "price": "249.00",
                "currency": "USD",
                "itineraries": [{
                    "duration": "PT11H20M",
                    "segments": [{
                        "from": origin, "to": destination,
                        "departure": f"{departure_date}T06:10:00",
                        "arrival": f"{departure_date}T17:30:00",
                        "carrier": "XX", "flight_number": "482",
                    }],
                }],
            },
            {
                "price": "412.50",
                "currency": "USD",
                "itineraries": [{
                    "duration": "PT8H15M",
                    "segments": [{
                        "from": origin, "to": destination,
                        "departure": f"{departure_date}T09:00:00",
                        "arrival": f"{departure_date}T17:15:00",
                        "carrier": "AB", "flight_number": "123",
                    }],
                }],
            },
            {
                "price": "589.00",
                "currency": "USD",
                "itineraries": [{
                    "duration": "PT6H10M",
                    "segments": [{
                        "from": origin, "to": destination,
                        "departure": f"{departure_date}T14:45:00",
                        "arrival": f"{departure_date}T20:55:00",
                        "carrier": "CD", "flight_number": "917",
                    }],
                }],
            },
        ],
    }
