"""Domain constants and transparent rule-based helpers for MangoFlow."""

from datetime import date, datetime, timezone

FACILITY_TYPE_LABELS = {
    "processing_factory": "Processing Factory",
    "warehouse": "Warehouse",
    "cold_storage": "Cold Storage Facility",
    "procurement_centre": "Agricultural Procurement Centre",
}

RIPENESS_STAGES = (
    "raw_green",
    "mature_green",
    "semi_ripe",
    "ripe",
    "over_ripe",
)

RIPENESS_LABELS = {
    "raw_green": "Raw / Unripe Green",
    "mature_green": "Mature Green",
    "semi_ripe": "Semi-Ripe (Breaker)",
    "ripe": "Ripe",
    "over_ripe": "Fully Ripe / Urgent",
}

QUALITY_GRADES = ("Export / Premium", "Grade A", "Grade B", "Grade C", "Processing Grade")

CROP_CONDITIONS = ("Excellent", "Good", "Minor Blemish", "Mixed Lot", "Needs Immediate Processing")

SEASON_NOTES = {
    "early": "Early season (Mar–Apr): higher demand for table fruit; gentler handling advised.",
    "peak": "Peak season (May–Jun): high factory inflow; book processing & cold slots early.",
    "late": "Late season (Jul–Aug): monitor rain damage and ripeness closely before transport.",
    "off_season": "Off-season harvest: verify active facility availability before dispatch.",
}


def get_mango_season(harvest_date_str: str | None) -> dict:
    """Return seasonal guidance derived transparently from harvest month."""
    if not harvest_date_str:
        return {"season": "peak", "note": SEASON_NOTES["peak"]}
    try:
        month = date.fromisoformat(harvest_date_str).month
    except ValueError:
        return {"season": "peak", "note": SEASON_NOTES["peak"]}

    if month in (3, 4):
        return {"season": "early", "note": SEASON_NOTES["early"]}
    if month in (5, 6):
        return {"season": "peak", "note": SEASON_NOTES["peak"]}
    if month in (7, 8):
        return {"season": "late", "note": SEASON_NOTES["late"]}
    return {"season": "off_season", "note": SEASON_NOTES["off_season"]}


def compute_harvest_urgency(
    crop_id: str,
    harvest_date_str: str | None,
    expected_shelf_life_days: int | None,
    ripeness: str | None = None,
    crop_condition: str | None = None,
    reference_date: date | None = None,
) -> dict:
    """Transparent rule-based perishability & harvest urgency calculator.

    NOT a predictive AI model — uses deterministic remaining-shelf-life math.
    """
    today = reference_date or datetime.now(timezone.utc).date()
    shelf_days = int(expected_shelf_life_days or (7 if crop_id == "mango" else 10))
    shelf_days = max(1, min(shelf_days, 365))

    # Ripeness modifier reduces effective remaining shelf life for mangoes / perishables
    ripeness_factor = {
        "raw_green": 1.15,
        "mature_green": 1.0,
        "semi_ripe": 0.65,
        "ripe": 0.35,
        "over_ripe": 0.15,
    }.get((ripeness or "").lower(), 1.0)

    effective_shelf = max(1, round(shelf_days * ripeness_factor))

    days_since_harvest = 0
    if harvest_date_str:
        try:
            h_date = date.fromisoformat(harvest_date_str)
            days_since_harvest = max(0, (today - h_date).days)
        except ValueError:
            days_since_harvest = 0

    remaining_days = max(0, effective_shelf - days_since_harvest)
    if crop_condition == "Needs Immediate Processing":
        remaining_days = min(remaining_days, 1)

    if remaining_days <= 1 or ripeness == "over_ripe":
        level = "critical"
        label = "Critical — Dispatch within 24 hrs"
    elif remaining_days <= 3 or ripeness == "ripe":
        level = "high"
        label = "High — Prioritize slot & transport"
    elif remaining_days <= 7:
        level = "moderate"
        label = "Moderate — Book within 2–3 days"
    else:
        level = "low"
        label = "Low — Standard scheduling"

    return {
        "level": level,
        "label": label,
        "effective_shelf_life_days": effective_shelf,
        "days_since_harvest": days_since_harvest,
        "estimated_remaining_days": remaining_days,
        "method": "rule_based_shelf_life",
    }


def validate_optional_gps(location_obj) -> tuple[dict | None, str | None]:
    """Validate optional GPS object {lat, lng, source, label}."""
    if location_obj is None or location_obj == "":
        return None, None
    if not isinstance(location_obj, dict):
        return None, "Location must be an object containing lat and lng."

    raw_lat = location_obj.get("lat")
    raw_lng = location_obj.get("lng")
    if raw_lat in (None, "") and raw_lng in (None, ""):
        return None, None
    try:
        lat = float(raw_lat)
        lng = float(raw_lng)
    except (TypeError, ValueError):
        return None, "Latitude and longitude must be valid numbers."

    if not (-90.0 <= lat <= 90.0) or not (-180.0 <= lng <= 180.0):
        return None, "Latitude must be between -90 and 90, and longitude between -180 and 180."

    source = str(location_obj.get("source") or "manual").strip().lower()
    if source not in ("gps", "manual", "geocoded", "simulated"):
        source = "manual"

    result = {
        "lat": round(lat, 6),
        "lng": round(lng, 6),
        "source": source,
    }
    label = str(location_obj.get("label") or "").strip()[:160]
    if label:
        result["label"] = label
    return result, None
