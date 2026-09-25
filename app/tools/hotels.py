"""Hotel search via Amadeus Self-Service 'Hotel Search' (free sandbox)."""
from app.tools.amadeus_client import AmadeusNotConfigured, amadeus_get
from app.tools.flights import resolve_iata_code


async def search_hotels(
    city: str,
    check_in: str,
    check_out: str,
    adults: int = 1,
    max_results: int = 5,
) -> dict:
    """Search hotel offers in a city for a given date range."""
    try:
        city_code = city if len(city) == 3 and city.isalpha() else await resolve_iata_code(city)
        if not city_code:
            return {"error": f"Could not resolve city code for {city}"}

        hotel_list = await amadeus_get(
            "/v1/reference-data/locations/hotels/by-city",
            {"cityCode": city_code.upper()},
        )
        hotel_ids = [h["hotelId"] for h in hotel_list.get("data", [])[:max_results]]
        if not hotel_ids:
            return {"error": f"No hotels found for {city_code}"}

        offers_data = await amadeus_get(
            "/v3/shopping/hotel-offers",
            {
                "hotelIds": ",".join(hotel_ids),
                "checkInDate": check_in,
                "checkOutDate": check_out,
                "adults": adults,
                "currency": "USD",
            },
        )
    except AmadeusNotConfigured as e:
        return {"error": str(e), "mock": _mock_hotels(city, check_in, check_out)}

    hotels = []
    for entry in offers_data.get("data", []):
        hotel = entry["hotel"]
        offer = entry["offers"][0] if entry.get("offers") else None
        hotels.append({
            "name": hotel.get("name"),
            "hotel_id": hotel.get("hotelId"),
            "price": offer["price"]["total"] if offer else None,
            "currency": offer["price"]["currency"] if offer else None,
            "room_type": offer.get("room", {}).get("typeEstimated", {}).get("category") if offer else None,
            # Amadeus's static hotel content includes a star-rating string
            # for some (not all) properties — passed through as-is when
            # present; select_hotel treats a missing rating as "unrated"
            # rather than guessing one.
            "rating": hotel.get("rating"),
        })

    return {"city": city_code, "hotels": hotels}


def _mock_hotels(city: str, check_in: str, check_out: str) -> dict:
    """Illustrative fallback used only when Amadeus credentials are absent —
    four options spanning price and rating, so select_hotel (app/agents/
    selection.py) has a real "cheapest vs. top-rated" choice to present."""
    name = city.title()
    return {
        "note": "Sample data — configure AMADEUS_API_KEY/SECRET for live prices.",
        "hotels": [
            {"name": f"Budget Inn {name}", "hotel_id": "MOCK1", "price": "79.00", "currency": "USD", "room_type": "STANDARD", "rating": "3"},
            {"name": f"Central Hotel {name}", "hotel_id": "MOCK2", "price": "120.00", "currency": "USD", "room_type": "STANDARD", "rating": "3.5"},
            {"name": f"{name} Grand Plaza", "hotel_id": "MOCK3", "price": "185.00", "currency": "USD", "room_type": "DELUXE", "rating": "4.2"},
            {"name": f"{name} Luxury Suites", "hotel_id": "MOCK4", "price": "265.00", "currency": "USD", "room_type": "SUITE", "rating": "4.8"},
        ],
    }
