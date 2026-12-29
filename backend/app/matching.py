"""Smart Two-Way Matching, Google Routes Road Distance, Cost Estimation & Load Splitting Engine."""

import json
import math
import urllib.request
from datetime import datetime, timezone

from .config import Config

DEFAULT_WEIGHTS = {
    "capacity": 0.35,      # C
    "distance": 0.25,      # D
    "waiting_time": 0.20,  # W
    "total_cost": 0.20,    # T
}

# Average agricultural logistics transport rate assumptions (clearly labeled estimated)
ESTIMATED_TRANSPORT_BASE_INR = 600.0
ESTIMATED_TRANSPORT_RATE_PER_KM_PER_TONNE = 18.0
DEFAULT_ROAD_FACTOR = 1.28  # Haversine -> approximate road distance multiplier when Routes API unavailable
DEFAULT_AVG_SPEED_KMH = 42.0


def haversine_km(lat1: float, lng1: float, lat2: float, lng2: float) -> float:
    """Great-circle distance between two GPS coordinates in kilometers."""
    r = 6371.0
    phi1, phi2 = math.radians(lat1), math.radians(lat2)
    dphi = math.radians(lat2 - lat1)
    dlambda = math.radians(lng2 - lng1)
    a = math.sin(dphi / 2.0) ** 2 + math.cos(phi1) * math.cos(phi2) * math.sin(dlambda / 2.0) ** 2
    return r * 2.0 * math.atan2(math.sqrt(a), math.sqrt(1.0 - a))


def compute_road_distance(origin: dict | None, destination: dict | None, use_live_api: bool = True) -> dict:
    """Calculate road distance & travel time.

    Uses Google Routes API when GOOGLE_MAPS_API_KEY is configured and reachable;
    otherwise returns a clearly labeled estimated road fallback.
    """
    if not origin or not destination:
        return {
            "distance_km": 35.0,
            "travel_time_mins": 55,
            "source": "missing_gps_default_estimate",
            "is_estimated": True,
            "note": "Add farmer & facility GPS coordinates for accurate distance.",
        }

    lat1, lng1 = float(origin["lat"]), float(origin["lng"])
    lat2, lng2 = float(destination["lat"]), float(destination["lng"])

    api_key = Config.GOOGLE_MAPS_API_KEY
    if use_live_api and api_key:
        try:
            body = json.dumps({
                "origin": {"location": {"latLng": {"latitude": lat1, "longitude": lng1}}},
                "destination": {"location": {"latLng": {"latitude": lat2, "longitude": lng2}}},
                "travelMode": "DRIVE",
                "routingPreference": "TRAFFIC_AWARE",
            }).encode("utf-8")
            req = urllib.request.Request(
                "https://routes.googleapis.com/directions/v2:computeRoutes",
                data=body,
                headers={
                    "Content-Type": "application/json",
                    "X-Goog-Api-Key": api_key,
                    "X-Goog-FieldMask": "routes.distanceMeters,routes.duration",
                },
                method="POST",
            )
            with urllib.request.urlopen(req, timeout=5) as resp:
                result = json.loads(resp.read().decode("utf-8"))
                route = (result.get("routes") or [{}])[0]
                meters = float(route.get("distanceMeters", 0))
                dur_str = str(route.get("duration", "0s")).rstrip("s")
                dur_mins = max(1, round(float(dur_str) / 60.0)) if dur_str else 1
                if meters > 0:
                    return {
                        "distance_km": round(meters / 1000.0, 2),
                        "travel_time_mins": dur_mins,
                        "source": "google_routes_api",
                        "is_estimated": False,
                        "note": "Live road distance & duration from Google Routes API.",
                    }
        except Exception:
            # Graceful fallback — never fail matching if external API is unreachable
            pass

    straight_km = haversine_km(lat1, lng1, lat2, lng2)
    road_km = max(1.0, round(straight_km * DEFAULT_ROAD_FACTOR, 2))
    travel_mins = max(5, round((road_km / DEFAULT_AVG_SPEED_KMH) * 60.0))
    return {
        "distance_km": road_km,
        "travel_time_mins": travel_mins,
        "source": "estimated_road_fallback",
        "is_estimated": True,
        "note": "Estimated road distance (Haversine × 1.28 factor). Set GOOGLE_MAPS_API_KEY for live Google Routes API.",
    }


def normalize_weights(custom_weights: dict | None = None) -> dict:
    """Validate and normalize scoring weights so they always sum to 1.0."""
    if not custom_weights or not isinstance(custom_weights, dict):
        return dict(DEFAULT_WEIGHTS)
    raw = {}
    for k, default in DEFAULT_WEIGHTS.items():
        try:
            val = float(custom_weights.get(k, default))
            raw[k] = max(0.0, val)
        except (TypeError, ValueError):
            raw[k] = default
    total = sum(raw.values())
    if total <= 0:
        return dict(DEFAULT_WEIGHTS)
    return {k: round(v / total, 4) for k, v in raw.items()}


def estimate_logistics_cost(
    facility: dict,
    quantity_tonnes: float,
    distance_km: float,
    storage_days: int = 1,
    transport_cost_override: float | None = None,
    verified_offer_price_per_tonne: float | None = None,
) -> dict:
    """Transparent logistics cost breakdown (clearly labeled estimated vs confirmed).

    Formula:
      Total Estimated Cost = Transportation + Handling + Storage + Other
      Estimated Net Amount = Expected Crop Value (verified offer ONLY) - Total Estimated Cost
    """
    qty = max(0.0, float(quantity_tonnes))
    ch = facility.get("charges") or {}
    handling = round(qty * float(ch.get("handling_per_tonne") or 0.0), 2)
    processing = round(qty * float(ch.get("processing_per_tonne") or 0.0), 2)
    storage = round(qty * max(0, int(storage_days)) * float(ch.get("storage_per_tonne_per_day") or 0.0), 2)
    other = round(qty * float(ch.get("other_per_tonne") or 0.0), 2)

    if transport_cost_override is not None:
        transport = round(float(transport_cost_override), 2)
        transport_status = "confirmed_quotation"
    else:
        transport = round(
            ESTIMATED_TRANSPORT_BASE_INR + (distance_km * qty * ESTIMATED_TRANSPORT_RATE_PER_KM_PER_TONNE),
            2,
        )
        transport_status = "estimated"

    total_cost = round(transport + handling + processing + storage + other, 2)
    expected_value = None
    estimated_net = None
    if verified_offer_price_per_tonne is not None and verified_offer_price_per_tonne > 0:
        expected_value = round(qty * float(verified_offer_price_per_tonne), 2)
        estimated_net = round(expected_value - total_cost, 2)

    return {
        "currency": "INR",
        "quantity_tonnes": qty,
        "storage_days": max(0, int(storage_days)),
        "transportation_cost": transport,
        "transportation_status": transport_status,
        "handling_charges": handling,
        "processing_charges": processing,
        "storage_charges": storage,
        "other_charges": other,
        "total_estimated_cost": total_cost,
        "cost_per_tonne": round(total_cost / qty, 2) if qty > 0 else 0.0,
        "expected_crop_value": expected_value,
        "estimated_net_amount": estimated_net,
        "is_estimate": transport_status == "estimated",
        "price_disclaimer": (
            "Includes verified offer crop value."
            if expected_value is not None
            else "No verified crop offer linked — expected selling price not assumed."
        ),
    }


def _find_best_open_slot(slots: list[dict], crop_id: str, min_qty: float, target_date: str | None = None) -> dict | None:
    """Return best open slot matching crop compatibility (prefers target_date or earliest)."""
    candidates = []
    for s in slots:
        if s.get("status") != "open":
            continue
        avail = float(s.get("available_capacity_tonnes") or 0.0)
        if avail <= 0:
            continue
        accepted = s.get("accepted_crops") or []
        if accepted and crop_id not in accepted:
            continue
        if avail < min_qty:
            continue
        date_diff = 999
        if target_date and s.get("slot_date"):
            try:
                t_dt = datetime.fromisoformat(target_date).date()
                s_dt = datetime.fromisoformat(s["slot_date"]).date()
                date_diff = abs((s_dt - t_dt).days)
            except ValueError:
                date_diff = 999
        candidates.append((date_diff, s.get("slot_date", ""), s.get("start_time", ""), s))
    if not candidates:
        return None
    candidates.sort(key=lambda x: (x[0], x[1], x[2]))
    return candidates[0][3]


def _check_facility_mandatory_compatibility(facility: dict, crop_doc: dict | None, crop_id: str, variety: str | None) -> tuple[bool, list[str]]:
    """Mandatory pre-filters before scoring — never recommend an incompatible facility."""
    reasons = []
    if not facility.get("is_active") or facility.get("verification_status") != "verified":
        reasons.append("Facility is not active and admin-verified.")
        return False, reasons

    accepted_crops = [c.lower() for c in (facility.get("accepted_crops") or [])]
    if crop_id not in accepted_crops:
        reasons.append(f"Facility does not accept {crop_id}.")
        return False, reasons

    if crop_doc:
        compat_types = set(crop_doc.get("compatible_facility_types") or [])
        if compat_types and facility.get("facility_type") not in compat_types:
            reasons.append(f"Facility type ({facility.get('facility_type')}) is unsuitable for {crop_id}.")
            return False, reasons

    if crop_id == "mango" and variety:
        accepted_vars = [v.lower() for v in (facility.get("accepted_mango_varieties") or [])]
        if accepted_vars and variety.lower() not in accepted_vars:
            reasons.append(f"Facility does not accept mango variety '{variety}'.")
            return False, reasons

    return True, reasons


def _normalize_inverse_scores(values: list[float]) -> list[float]:
    """Normalize lower-is-better values (distance, wait, cost) into 0–100 where higher is better."""
    if not values:
        return []
    lo, hi = min(values), max(values)
    if hi == lo:
        return [100.0 for _ in values]
    return [round(100.0 * (1.0 - (v - lo) / (hi - lo)), 2) for v in values]


def match_farmer_to_facilities(
    crop_request: dict,
    facilities: list[dict],
    all_slots: list[dict],
    crop_doc: dict | None = None,
    weights: dict | None = None,
    storage_days: int = 1,
    verified_offer_map: dict[str, float] | None = None,
) -> dict:
    """Direction 1: Match a farmer's crop request to compatible facilities & score them.

    Also proposes farmer-approved load splits when no single facility can fit the full load!
    """
    w = normalize_weights(weights)
    crop_id = (crop_request.get("crop_id") or "").lower()
    variety = crop_request.get("variety") or ""
    qty = float(crop_request.get("remaining_quantity_tonnes") or crop_request.get("quantity_tonnes") or 0.0)
    origin = crop_request.get("location")
    target_date = crop_request.get("expected_delivery_date")

    slots_by_fac: dict[str, list[dict]] = {}
    for s in all_slots:
        slots_by_fac.setdefault(s.get("facility_id"), []).append(s)

    full_candidates = []
    partial_candidates = []
    filtered_out = []

    for fac in facilities:
        fid = fac["facility_id"]
        ok, fail_reasons = _check_facility_mandatory_compatibility(fac, crop_doc, crop_id, variety)
        if not ok:
            filtered_out.append({"facility_id": fid, "name": fac.get("name"), "reasons": fail_reasons})
            continue

        avail_cap = float(fac.get("available_capacity_tonnes") or 0.0)
        if avail_cap <= 0:
            filtered_out.append({"facility_id": fid, "name": fac.get("name"), "reasons": ["No available capacity."]})
            continue

        fac_slots = slots_by_fac.get(fid, [])
        # Prefer slot with full qty; fallback to any open partial slot
        best_slot = _find_best_open_slot(fac_slots, crop_id, min_qty=qty, target_date=target_date)
        partial_slot = _find_best_open_slot(fac_slots, crop_id, min_qty=0.1, target_date=target_date)

        dist_info = compute_road_distance(origin, fac.get("location"))
        wait_mins = int(fac.get("avg_waiting_time_mins") or 45)
        verified_price = (verified_offer_map or {}).get(fid)

        if avail_cap >= qty and best_slot is not None:
            cost_info = estimate_logistics_cost(
                fac, qty, dist_info["distance_km"], storage_days=storage_days,
                verified_offer_price_per_tonne=verified_price,
            )
            full_candidates.append({
                "facility": fac,
                "slot": best_slot,
                "distance": dist_info,
                "wait_mins": wait_mins,
                "cost": cost_info,
                "avail_cap": avail_cap,
            })
        elif partial_slot is not None:
            max_fit = round(min(qty, avail_cap, float(partial_slot.get("available_capacity_tonnes") or 0.0)), 2)
            if max_fit > 0:
                cost_info = estimate_logistics_cost(
                    fac, max_fit, dist_info["distance_km"], storage_days=storage_days,
                    verified_offer_price_per_tonne=verified_price,
                )
                partial_candidates.append({
                    "facility": fac,
                    "slot": partial_slot,
                    "max_fit_tonnes": max_fit,
                    "distance": dist_info,
                    "wait_mins": wait_mins,
                    "cost": cost_info,
                    "avail_cap": avail_cap,
                })
        else:
            reason = (
                f"Available capacity ({avail_cap}t) is below requested {qty}t and no open slot matches."
                if avail_cap < qty
                else "No open compatible delivery slot available."
            )
            filtered_out.append({"facility_id": fid, "name": fac.get("name"), "reasons": [reason]})

    # Score full candidates using exact formula: Score = 0.35×C + 0.25×D + 0.20×W + 0.20×T
    recommendations = []
    if full_candidates:
        distances = [c["distance"]["distance_km"] for c in full_candidates]
        waits = [float(c["wait_mins"]) for c in full_candidates]
        costs = [c["cost"]["total_estimated_cost"] for c in full_candidates]

        d_scores = _normalize_inverse_scores(distances)
        w_scores = _normalize_inverse_scores(waits)
        t_scores = _normalize_inverse_scores(costs)

        for idx, c in enumerate(full_candidates):
            fac = c["facility"]
            # Capacity suitability score (0–100): healthy headroom without penalizing exact fit
            ratio = c["avail_cap"] / qty if qty > 0 else 1.0
            c_score = round(min(100.0, 60.0 + min(ratio - 1.0, 2.0) * 20.0), 2)
            total_score = round(
                w["capacity"] * c_score
                + w["distance"] * d_scores[idx]
                + w["waiting_time"] * w_scores[idx]
                + w["total_cost"] * t_scores[idx],
                2,
            )
            recommendations.append({
                "facility_id": fac["facility_id"],
                "facility_name": fac["name"],
                "facility_type": fac["facility_type"],
                "address": fac.get("address", ""),
                "district": fac.get("district", ""),
                "location": fac.get("location"),
                "verification_status": fac.get("verification_status"),
                "is_verified": fac.get("verification_status") == "verified",
                "available_capacity_tonnes": c["avail_cap"],
                "total_capacity_tonnes": float(fac.get("total_capacity_tonnes") or 0),
                "last_capacity_updated_at": fac.get("last_capacity_updated_at"),
                "accepted_crops": fac.get("accepted_crops", []),
                "accepted_mango_varieties": fac.get("accepted_mango_varieties", []),
                "recommended_slot": c["slot"],
                "distance": c["distance"],
                "avg_waiting_time_mins": c["wait_mins"],
                "cost_estimate": c["cost"],
                "scores": {
                    "capacity": c_score,
                    "distance": d_scores[idx],
                    "waiting_time": w_scores[idx],
                    "total_cost": t_scores[idx],
                    "overall": total_score,
                },
                "weights_used": w,
                "categories": [],
                "reasons": [
                    f"Accepts {crop_id}" + (f" ({variety})" if variety else ""),
                    f"{c['avail_cap']}t available (covers full {qty}t request)",
                    f"~{c['distance']['distance_km']} km road ({c['distance']['travel_time_mins']} min travel)",
                    f"~{c['wait_mins']} min avg waiting time · Est. ₹{c['cost']['total_estimated_cost']:,.0f}",
                ],
            })

        # Assign recommendation category badges
        recommendations.sort(key=lambda r: r["scores"]["overall"], reverse=True)
        recommendations[0]["categories"].append("Best Overall")

        nearest = min(recommendations, key=lambda r: r["distance"]["distance_km"])
        nearest["categories"].append("Nearest Facility")

        fastest = min(recommendations, key=lambda r: r["distance"]["travel_time_mins"] + r["avg_waiting_time_mins"])
        fastest["categories"].append("Fastest Facility")

        cheapest = min(recommendations, key=lambda r: r["cost_estimate"]["total_estimated_cost"])
        cheapest["categories"].append("Lowest Cost")

        for r in recommendations[1:]:
            if not r["categories"]:
                r["categories"].append("Alternative Facility")

    # Build Farmer-Approved Load Split Proposal whenever needed (or as an explicit alternative)
    split_proposal = build_split_proposal(
        qty,
        full_candidates,
        partial_candidates,
        storage_days=storage_days,
        exclude_facility_ids=set(),
    )

    return {
        "request_id": crop_request.get("request_id"),
        "crop_id": crop_id,
        "variety": variety,
        "quantity_tonnes": qty,
        "weights": w,
        "formula": "Score = w_C × C + w_D × D + w_W × W + w_T × T",
        "recommendations": recommendations,
        "split_proposal": split_proposal if (not recommendations or split_proposal.get("is_viable")) else None,
        "requires_split": len(recommendations) == 0 and bool(split_proposal and split_proposal.get("is_viable")),
        "filtered_out": filtered_out,
    }


def build_split_proposal(
    target_qty: float,
    full_candidates: list[dict],
    partial_candidates: list[dict],
    storage_days: int = 1,
    exclude_facility_ids: set[str] | None = None,
) -> dict:
    """Compute a transparent multi-facility load split proposal.

    NEVER books automatically — the farmer must explicitly approve or reject!
    """
    excluded = exclude_facility_ids or set()
    pool = []
    seen = set()

    for c in partial_candidates + full_candidates:
        fac = c["facility"]
        fid = fac["facility_id"]
        if fid in excluded or fid in seen:
            continue
        seen.add(fid)
        slot_cap = float(c["slot"].get("available_capacity_tonnes") or 0.0)
        fac_cap = float(fac.get("available_capacity_tonnes") or 0.0)
        max_alloc = round(min(fac_cap, slot_cap), 2)
        if max_alloc <= 0:
            continue
        pool.append({
            "facility": fac,
            "slot": c["slot"],
            "distance": c["distance"],
            "wait_mins": c["wait_mins"],
            "max_alloc": max_alloc,
        })

    # Prefer closer + larger-capacity facilities first for fewer trips
    pool.sort(key=lambda item: (item["distance"]["distance_km"], -item["max_alloc"]))

    remaining = round(float(target_qty), 2)
    allocations = []
    combined_cost = 0.0
    combined_distance_km = 0.0

    for item in pool:
        if remaining <= 0:
            break
        alloc = round(min(remaining, item["max_alloc"]), 2)
        if alloc <= 0:
            continue
        fac = item["facility"]
        cost = estimate_logistics_cost(fac, alloc, item["distance"]["distance_km"], storage_days=storage_days)
        allocations.append({
            "facility_id": fac["facility_id"],
            "facility_name": fac["name"],
            "facility_type": fac["facility_type"],
            "verification_status": fac.get("verification_status"),
            "location": fac.get("location"),
            "allocated_tonnes": alloc,
            "slot": item["slot"],
            "distance": item["distance"],
            "avg_waiting_time_mins": item["wait_mins"],
            "cost_estimate": cost,
        })
        combined_cost += cost["total_estimated_cost"]
        combined_distance_km += item["distance"]["distance_km"]
        remaining = round(remaining - alloc, 2)

    is_viable = len(allocations) >= 2 and remaining <= 0.01
    return {
        "is_viable": is_viable,
        "requires_farmer_approval": True,
        "target_quantity_tonnes": round(float(target_qty), 2),
        "allocated_total_tonnes": round(float(target_qty) - max(remaining, 0.0), 2),
        "unallocated_tonnes": max(0.0, remaining),
        "allocations": allocations,
        "combined_estimated_cost": round(combined_cost, 2),
        "combined_road_distance_km": round(combined_distance_km, 2),
        "note": (
            f"Proposed split across {len(allocations)} facilities. Explicit farmer approval required before reserving."
            if is_viable
            else "Insufficient combined compatible capacity to cover the full harvest."
        ),
    }


def match_facility_to_farmers(
    requirement: dict,
    facility: dict,
    crop_requests: list[dict],
) -> list[dict]:
    """Direction 2: Match a facility's procurement requirement to compatible open farmer lots."""
    req_crop = (requirement.get("crop_id") or "").lower()
    req_var = (requirement.get("variety") or "").strip().lower()
    req_qty = float(requirement.get("required_quantity_tonnes") or 0.0)
    req_grades = {g.lower() for g in (requirement.get("accepted_grades") or [])}
    req_date = requirement.get("delivery_by_date")

    matched = []
    for cr in crop_requests:
        if cr.get("status") != "open":
            continue
        if (cr.get("crop_id") or "").lower() != req_crop:
            continue
        if req_var and (cr.get("variety") or "").strip().lower() != req_var:
            continue
        avail_qty = float(cr.get("remaining_quantity_tonnes") or cr.get("quantity_tonnes") or 0.0)
        if avail_qty <= 0:
            continue
        if req_grades and (cr.get("quality_grade") or "").lower() not in req_grades:
            continue

        dist = compute_road_distance(cr.get("location"), facility.get("location"))
        coverage_pct = round(min(100.0, (avail_qty / req_qty) * 100.0), 1) if req_qty > 0 else 100.0
        date_match = True
        if req_date and cr.get("expected_delivery_date"):
            date_match = cr["expected_delivery_date"] <= req_date

        matched.append({
            "request_id": cr["request_id"],
            "farmer_id": cr["farmer_id"],
            "farmer_name": cr.get("farmer_name", "Farmer"),
            "crop_id": cr["crop_id"],
            "variety": cr.get("variety", ""),
            "available_quantity_tonnes": avail_qty,
            "quality_grade": cr.get("quality_grade", ""),
            "ripeness": cr.get("ripeness"),
            "expected_delivery_date": cr.get("expected_delivery_date"),
            "urgency": cr.get("urgency"),
            "pickup_address": cr.get("pickup_address", ""),
            "location": cr.get("location"),
            "distance": dist,
            "coverage_percent": coverage_pct,
            "within_delivery_window": date_match,
            "match_reason": (
                f"{avail_qty}t {cr.get('variety') or cr['crop_id']} ({cr.get('quality_grade')}) — "
                f"covers {coverage_pct}% of {req_qty}t requirement (~{dist['distance_km']} km)."
            ),
        })

    # Prioritize date-matching urgent lots, then larger compatible quantities / closer distance
    matched.sort(key=lambda m: (0 if m["within_delivery_window"] else 1, m["distance"]["distance_km"], -m["available_quantity_tonnes"]))
    return matched
