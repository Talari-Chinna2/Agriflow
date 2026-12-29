"""Phase 3 — Two-Way Smart Matching, Road Distance, Cost Estimation & Procurement Offers API."""

from flask import Blueprint, current_app, g, request

from ..auth import require_auth, require_roles
from ..matching import (
    compute_road_distance,
    estimate_logistics_cost,
    match_facility_to_farmers,
    match_farmer_to_facilities,
)
from ..utils import api_error, api_success, generate_id, utc_now_iso
from ..validators import (
    clean_str,
    clean_str_list,
    parse_iso_date,
    parse_non_negative_float,
    parse_positive_float,
    validate_optional_gps,
)

matching_bp = Blueprint("matching", __name__, url_prefix="/api")


def _get_verified_offer_map(db, request_id: str) -> dict[str, float]:
    """Return {facility_id: verified_price_per_tonne} ONLY for accepted/sent verified facility offers."""
    offers = db.query_docs("matches", filters={"request_id": request_id}, limit=50)
    price_map = {}
    for o in offers:
        if o.get("status") in ("offer_sent", "accepted") and o.get("offered_price_per_tonne"):
            price_map[o["facility_id"]] = float(o["offered_price_per_tonne"])
    return price_map


@matching_bp.route("/matches/recommend/<request_id>", methods=["GET", "POST"])
@require_auth
def recommend_facilities(request_id: str):
    """Direction 1: Recommend & score compatible facilities for a farmer's crop request."""
    db = current_app.extensions["mangoflow_db"]
    cr = db.get_doc("crop_requests", request_id)
    if not cr:
        return api_error("Crop availability request not found.", 404, "NOT_FOUND")

    user = g.current_user
    if user["role"] == "farmer" and cr.get("farmer_id") != user["uid"]:
        return api_error("You can only view matches for your own crop requests.", 403, "FORBIDDEN")
    if user["role"] == "transporter":
        return api_error("Access denied.", 403, "FORBIDDEN_ROLE")

    payload = request.get_json(silent=True) or {} if request.method == "POST" else {}
    custom_weights = payload.get("weights")
    if not custom_weights and request.args.get("w_c"):
        custom_weights = {
            "capacity": request.args.get("w_c", 0.35),
            "distance": request.args.get("w_d", 0.25),
            "waiting_time": request.args.get("w_w", 0.20),
            "total_cost": request.args.get("w_t", 0.20),
        }

    storage_days = int(payload.get("storage_days") or request.args.get("storage_days") or 1)
    facilities = db.query_docs("facilities", limit=300)
    slots = db.query_docs("facility_slots", limit=500)
    crop_doc = db.get_doc("crops", cr.get("crop_id", ""))
    offer_map = _get_verified_offer_map(db, request_id)

    result = match_farmer_to_facilities(
        crop_request=cr,
        facilities=facilities,
        all_slots=slots,
        crop_doc=crop_doc,
        weights=custom_weights,
        storage_days=max(0, min(storage_days, 180)),
        verified_offer_map=offer_map,
    )
    result["crop_request"] = cr
    result["is_simulated"] = db.is_simulated
    return api_success(data=result, message="Facility recommendations generated.")


@matching_bp.route("/routes/distance", methods=["POST"])
@require_auth
def route_distance():
    """Calculate road distance & travel time (Google Routes API or transparent road fallback)."""
    payload = request.get_json(silent=True) or {}
    origin, e1 = validate_optional_gps(payload.get("origin"))
    dest, e2 = validate_optional_gps(payload.get("destination"))
    if e1 or e2:
        return api_error(e1 or e2, 400, "VALIDATION_ERROR")
    if not origin or not dest:
        return api_error("Both origin and destination GPS coordinates are required.", 400, "MISSING_GPS")
    return api_success(data=compute_road_distance(origin, dest), message="Route calculated.")


@matching_bp.route("/cost-estimate", methods=["POST"])
@require_auth
def calculate_cost():
    """Transparent logistics cost estimator separating estimates from confirmed quotations."""
    db = current_app.extensions["mangoflow_db"]
    payload = request.get_json(silent=True) or {}
    facility_id = clean_str(payload.get("facility_id"), 60)
    fac = db.get_doc("facilities", facility_id)
    if not fac:
        return api_error("Facility not found.", 404, "NOT_FOUND")

    qty, q_err = parse_positive_float(payload.get("quantity_tonnes"), "Quantity (tonnes)", 10000)
    dist_km, d_err = parse_non_negative_float(payload.get("distance_km", 25), "Distance (km)", 5000)
    if q_err or d_err:
        return api_error(q_err or d_err, 400, "VALIDATION_ERROR")

    storage_days = max(0, min(int(payload.get("storage_days") or 1), 365))
    transport_override = payload.get("transport_cost_override")
    verified_price = payload.get("verified_offer_price_per_tonne")

    if transport_override not in (None, ""):
        transport_override, err = parse_non_negative_float(transport_override, "Transport quotation")
        if err:
            return api_error(err, 400, "VALIDATION_ERROR")
    else:
        transport_override = None

    if verified_price not in (None, ""):
        verified_price, err = parse_positive_float(verified_price, "Offer price per tonne", 500000)
        if err:
            return api_error(err, 400, "VALIDATION_ERROR")
    else:
        verified_price = None

    estimate = estimate_logistics_cost(
        fac, qty, dist_km, storage_days=storage_days,
        transport_cost_override=transport_override,
        verified_offer_price_per_tonne=verified_price,
    )
    estimate["facility_name"] = fac.get("name")
    return api_success(data=estimate, message="Logistics cost estimate calculated.")


# ---------------------------------------------------------------------------
# Direction 2: Facility Procurement Requirements & Non-Binding Offers
# ---------------------------------------------------------------------------

@matching_bp.route("/procurement-requirements", methods=["GET"])
@require_auth
def list_procurement_requirements():
    db = current_app.extensions["mangoflow_db"]
    user = g.current_user
    items = db.query_docs("facility_requirements", limit=200)
    if user["role"] == "facility_operator":
        items = [r for r in items if r.get("owner_uid") == user["uid"]]
    elif user["role"] == "farmer":
        items = [r for r in items if r.get("status") == "open"]
    items.sort(key=lambda r: r.get("created_at", ""), reverse=True)
    return api_success(data={"requirements": items, "count": len(items), "is_simulated": db.is_simulated})


@matching_bp.route("/procurement-requirements", methods=["POST"])
@require_roles("facility_operator")
def create_procurement_requirement():
    db = current_app.extensions["mangoflow_db"]
    payload = request.get_json(silent=True) or {}
    fac_id = clean_str(payload.get("facility_id"), 60)
    fac = db.get_doc("facilities", fac_id)
    if not fac or fac.get("owner_uid") != g.current_user["uid"]:
        return api_error("Select one of your registered facilities.", 403, "FORBIDDEN")

    crop_id = clean_str(payload.get("crop_id"), 40).lower()
    if crop_id not in set(fac.get("accepted_crops") or []):
        return api_error(f"Your facility does not list '{crop_id}' as an accepted crop.", 400, "CROP_INCOMPATIBLE")

    qty, q_err = parse_positive_float(payload.get("required_quantity_tonnes"), "Required quantity (tonnes)", 50000)
    if q_err:
        return api_error(q_err, 400, "VALIDATION_ERROR")

    delivery_by, d_err = parse_iso_date(payload.get("delivery_by_date"), "Delivery by date", required=True)
    if d_err:
        return api_error(d_err, 400, "VALIDATION_ERROR")

    p_min, e1 = parse_non_negative_float(payload.get("expected_price_min_per_tonne", 0), "Min price")
    p_max, e2 = parse_non_negative_float(payload.get("expected_price_max_per_tonne", 0), "Max price")
    if e1 or e2 or (p_min and p_max and p_min > p_max):
        return api_error("Enter a valid expected price range (min <= max).", 400, "VALIDATION_ERROR")

    req_id = generate_id("proc")
    now = utc_now_iso()
    record = {
        "requirement_id": req_id,
        "facility_id": fac_id,
        "facility_name": fac.get("name"),
        "owner_uid": g.current_user["uid"],
        "crop_id": crop_id,
        "variety": clean_str(payload.get("variety"), 80),
        "required_quantity_tonnes": qty,
        "accepted_grades": clean_str_list(payload.get("accepted_grades"), max_items=10),
        "expected_price_min_per_tonne": p_min or 0.0,
        "expected_price_max_per_tonne": p_max or 0.0,
        "delivery_by_date": delivery_by,
        "notes": clean_str(payload.get("notes"), 300),
        "status": "open",
        "is_simulated": db.is_simulated,
        "created_at": now,
        "updated_at": now,
    }
    db.set_doc("facility_requirements", req_id, record)

    # Immediately run Direction-2 automatic discovery & notify relevant farmers (suggestion only!)
    matched_farmers = match_facility_to_farmers(record, fac, db.query_docs("crop_requests", limit=300))
    notified = set()
    for mf in matched_farmers:
        fid = mf["farmer_id"]
        if fid not in notified:
            notified.add(fid)
            db.create_notification(
                recipient_uid=fid,
                title=f"New {crop_id.title()} Demand Match",
                message=f"{fac['name']} needs {qty}t {record['variety'] or crop_id}. This is a match suggestion — no booking was created.",
                category="match",
                link_section="matches",
                meta={"requirement_id": req_id},
            )

    db.log_audit(
        g.current_user["uid"], g.current_user["role"], "PROCUREMENT_PUBLISHED",
        "facility_requirements", req_id,
        f"Published {qty}t {crop_id} requirement ({len(matched_farmers)} farmer lots matched).",
    )
    return api_success(
        data={"requirement": record, "matched_farmers": matched_farmers, "match_count": len(matched_farmers)},
        message=f"Procurement requirement published. Found {len(matched_farmers)} compatible farmer lot(s).",
        status_code=201,
    )


@matching_bp.route("/procurement-requirements/<req_id>", methods=["DELETE"])
@require_roles("facility_operator", "admin")
def close_procurement_requirement(req_id: str):
    db = current_app.extensions["mangoflow_db"]
    req_doc = db.get_doc("facility_requirements", req_id)
    if not req_doc:
        return api_error("Procurement requirement not found.", 404, "NOT_FOUND")
    if g.current_user["role"] != "admin" and req_doc.get("owner_uid") != g.current_user["uid"]:
        return api_error("Access denied.", 403, "FORBIDDEN")
    updated = db.set_doc("facility_requirements", req_id, {"status": "closed", "updated_at": utc_now_iso()}, merge=True)
    return api_success(data={"requirement": updated}, message="Procurement requirement closed.")


@matching_bp.route("/procurement-requirements/<req_id>/matches", methods=["GET"])
@require_roles("facility_operator", "admin")
def get_procurement_matches(req_id: str):
    db = current_app.extensions["mangoflow_db"]
    req_doc = db.get_doc("facility_requirements", req_id)
    if not req_doc:
        return api_error("Procurement requirement not found.", 404, "NOT_FOUND")
    if g.current_user["role"] != "admin" and req_doc.get("owner_uid") != g.current_user["uid"]:
        return api_error("Access denied.", 403, "FORBIDDEN")
    fac = db.get_doc("facilities", req_doc["facility_id"])
    matched = match_facility_to_farmers(req_doc, fac or {}, db.query_docs("crop_requests", limit=300))
    total_available = round(sum(m["available_quantity_tonnes"] for m in matched), 2)
    return api_success(
        data={
            "requirement": req_doc,
            "matched_farmers": matched,
            "total_matched_tonnes": total_available,
            "covers_full_requirement": total_available >= float(req_doc.get("required_quantity_tonnes") or 0),
        },
        message="Matched farmers loaded.",
    )


@matching_bp.route("/matches/offers", methods=["POST"])
@require_roles("facility_operator")
def send_procurement_offer():
    """Facility sends a non-binding procurement offer/invitation to a matched farmer (Rule #15)."""
    db = current_app.extensions["mangoflow_db"]
    payload = request.get_json(silent=True) or {}
    req_id = clean_str(payload.get("requirement_id"), 60)
    request_id = clean_str(payload.get("request_id"), 60)

    proc = db.get_doc("facility_requirements", req_id)
    cr = db.get_doc("crop_requests", request_id)
    if not proc or not cr:
        return api_error("Requirement or farmer crop request not found.", 404, "NOT_FOUND")
    if proc.get("owner_uid") != g.current_user["uid"]:
        return api_error("Access denied.", 403, "FORBIDDEN")

    offered_qty, q_err = parse_positive_float(payload.get("offered_quantity_tonnes") or cr.get("quantity_tonnes"), "Offered quantity")
    price, p_err = parse_positive_float(payload.get("offered_price_per_tonne"), "Offered price per tonne (INR)", 500000)
    if q_err or p_err:
        return api_error(q_err or p_err, 400, "VALIDATION_ERROR")

    match_id = generate_id("mch")
    now = utc_now_iso()
    fac = db.get_doc("facilities", proc["facility_id"]) or {}
    offer = {
        "match_id": match_id,
        "direction": "facility_to_farmer",
        "requirement_id": req_id,
        "facility_id": proc["facility_id"],
        "facility_name": proc["facility_name"],
        "facility_owner_uid": g.current_user["uid"],
        "facility_verified": fac.get("verification_status") == "verified",
        "request_id": request_id,
        "farmer_id": cr["farmer_id"],
        "farmer_name": cr.get("farmer_name", "Farmer"),
        "crop_id": cr["crop_id"],
        "variety": cr.get("variety", ""),
        "offered_quantity_tonnes": offered_qty,
        "offered_price_per_tonne": price,
        "notes": clean_str(payload.get("notes"), 240),
        "status": "offer_sent",
        "is_binding": False,
        "is_simulated": db.is_simulated,
        "created_at": now,
        "updated_at": now,
    }
    db.set_doc("matches", match_id, offer)
    db.create_notification(
        recipient_uid=cr["farmer_id"],
        title=f"Procurement Offer from {proc['facility_name']}",
        message=f"Offer: {offered_qty}t {cr.get('variety') or cr['crop_id']} at ₹{price:,.0f}/t. Accept or reject in Matches.",
        category="offer",
        link_section="matches",
        meta={"match_id": match_id},
    )
    db.log_audit(
        g.current_user["uid"], g.current_user["role"], "PROCUREMENT_OFFER_SENT",
        "matches", match_id,
        f"Sent non-binding offer of ₹{price:,.0f}/t for {offered_qty}t to {cr.get('farmer_name')}.",
    )
    return api_success(data={"offer": offer}, message="Procurement offer sent to farmer (non-binding until accepted).", status_code=201)


@matching_bp.route("/matches/offers", methods=["GET"])
@require_auth
def list_procurement_offers():
    db = current_app.extensions["mangoflow_db"]
    user = g.current_user
    offers = db.query_docs("matches", limit=200)
    if user["role"] == "farmer":
        offers = [o for o in offers if o.get("farmer_id") == user["uid"]]
    elif user["role"] == "facility_operator":
        offers = [o for o in offers if o.get("facility_owner_uid") == user["uid"]]
    elif user["role"] != "admin":
        return api_error("Access denied.", 403, "FORBIDDEN_ROLE")
    offers.sort(key=lambda o: o.get("created_at", ""), reverse=True)
    return api_success(data={"offers": offers, "count": len(offers)})


@matching_bp.route("/matches/offers/<match_id>/respond", methods=["POST"])
@require_roles("farmer")
def respond_to_offer(match_id: str):
    """Farmer explicitly accepts or rejects a facility procurement offer."""
    db = current_app.extensions["mangoflow_db"]
    offer = db.get_doc("matches", match_id)
    if not offer or offer.get("farmer_id") != g.current_user["uid"]:
        return api_error("Offer not found.", 404, "NOT_FOUND")
    if offer.get("status") != "offer_sent":
        return api_error(f"Offer has already been {offer.get('status')}.", 400, "OFFER_CLOSED")

    decision = clean_str((request.get_json(silent=True) or {}).get("decision"), 20).lower()
    if decision not in ("accepted", "rejected"):
        return api_error("Decision must be 'accepted' or 'rejected'.", 400, "INVALID_DECISION")

    updated = db.set_doc(
        "matches", match_id,
        {"status": decision, "is_binding": decision == "accepted", "updated_at": utc_now_iso()},
        merge=True,
    )
    db.create_notification(
        recipient_uid=offer["facility_owner_uid"],
        title=f"Offer {decision.title()} by Farmer",
        message=f"{offer.get('farmer_name')} {decision} your offer for {offer['offered_quantity_tonnes']}t {offer.get('variety') or offer['crop_id']}.",
        category="offer",
        link_section="procurement",
        meta={"match_id": match_id},
    )
    db.log_audit(
        g.current_user["uid"], g.current_user["role"], f"OFFER_{decision.upper()}",
        "matches", match_id, f"Farmer {decision} offer from {offer['facility_name']}.",
    )
    return api_success(data={"offer": updated}, message=f"Offer {decision}.")
