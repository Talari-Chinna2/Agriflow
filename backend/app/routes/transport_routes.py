"""Phase 5 — Transporter Fleet, Verification, Linked Transport Bookings & 8-Stage Delivery Tracking API."""

from flask import Blueprint, current_app, g, request

from ..auth import require_auth, require_roles
from ..matching import compute_road_distance
from ..utils import api_error, api_success, generate_id, utc_now_iso
from ..validators import (
    clean_str,
    clean_str_list,
    is_valid_phone,
    parse_non_negative_float,
    parse_positive_float,
    validate_optional_gps,
)

transport_bp = Blueprint("transport", __name__, url_prefix="/api")

# Exact 8 required delivery tracking statuses (Section 10)
DELIVERY_STAGES = [
    "Transport Requested",
    "Transporter Assigned",
    "Vehicle Approaching Pickup",
    "Crop Picked Up",
    "In Transit",
    "Arrived at Facility",
    "Unloading / Weighing",
    "Delivery Completed",
]


def _estimate_trip_charge(transporter: dict, distance_km: float) -> float:
    base = float(transporter.get("base_charge_inr") or 600.0)
    per_km = float(transporter.get("rate_per_km") or 20.0)
    return round(base + distance_km * per_km, 2)


@transport_bp.route("/transporters", methods=["GET"])
@require_auth
def list_transporters():
    """List verified transporters for farmers (with capacity/area filters) or own fleet for operators."""
    db = current_app.extensions["mangoflow_db"]
    user = g.current_user
    mine_only = request.args.get("mine", "false").lower() == "true"
    min_cap = request.args.get("min_capacity")
    area = clean_str(request.args.get("service_area"), 80).lower()
    vtype = clean_str(request.args.get("vehicle_type"), 80).lower()
    distance_km = float(request.args.get("distance_km") or 25.0)

    items = db.query_docs("transporters", limit=200)
    if user["role"] == "transporter" and mine_only:
        items = [t for t in items if t.get("user_id") == user["uid"]]
    elif user["role"] == "admin":
        pass
    else:
        # Farmers see verified available transporters (Rule #4: accurate verification badge)
        items = [
            t for t in items
            if t.get("verification_status") == "verified" and t.get("is_available", True)
        ]

    if min_cap:
        try:
            mc = float(min_cap)
            items = [t for t in items if float(t.get("carrying_capacity_tonnes") or 0) >= mc]
        except ValueError:
            pass
    if area:
        items = [t for t in items if any(area in s.lower() for s in (t.get("service_areas") or []))]
    if vtype:
        items = [t for t in items if vtype in (t.get("vehicle_type") or "").lower()]

    enriched = []
    for t in items:
        copy = dict(t)
        copy["estimated_trip_charge_inr"] = _estimate_trip_charge(t, distance_km)
        enriched.append(copy)

    enriched.sort(key=lambda t: (0 if t.get("verification_status") == "verified" else 1, t["estimated_trip_charge_inr"]))
    return api_success(data={"transporters": enriched, "count": len(enriched), "delivery_stages": DELIVERY_STAGES})


@transport_bp.route("/transporters", methods=["POST"])
@require_roles("transporter")
def add_transporter_vehicle():
    """Register a vehicle/fleet entry (pending admin verification)."""
    db = current_app.extensions["mangoflow_db"]
    payload = request.get_json(silent=True) or {}

    company = clean_str(payload.get("company_name"), 140) or g.current_user.get("display_name")
    phone = clean_str(payload.get("phone"), 20) or g.current_user.get("phone")
    if not is_valid_phone(phone):
        return api_error("Valid contact phone number is required.", 400, "VALIDATION_ERROR")

    reg_no = clean_str(payload.get("vehicle_registration"), 32).upper()
    if len(reg_no) < 4:
        return api_error("Vehicle registration number is required.", 400, "VALIDATION_ERROR")

    cap, c_err = parse_positive_float(payload.get("carrying_capacity_tonnes"), "Carrying capacity (tonnes)", 100)
    if c_err:
        return api_error(c_err, 400, "VALIDATION_ERROR")

    base_inr, e1 = parse_non_negative_float(payload.get("base_charge_inr", 600), "Base charge")
    rate_km, e2 = parse_non_negative_float(payload.get("rate_per_km", 20), "Rate per km")
    if e1 or e2:
        return api_error(e1 or e2, 400, "VALIDATION_ERROR")

    tid = generate_id("trn")
    now = utc_now_iso()
    record = {
        "transporter_id": tid,
        "user_id": g.current_user["uid"],
        "company_name": company,
        "owner_name": g.current_user.get("display_name"),
        "phone": phone,
        "vehicle_type": clean_str(payload.get("vehicle_type") or "Mini Truck", 60),
        "vehicle_registration": reg_no,
        "carrying_capacity_tonnes": cap,
        "service_areas": clean_str_list(payload.get("service_areas"), max_items=20) or ["Kuppam"],
        "base_charge_inr": base_inr,
        "rate_per_km": rate_km,
        "verification_status": "pending",
        "is_available": bool(payload.get("is_available", True)),
        "gps_sharing_enabled": bool(payload.get("gps_sharing_enabled", False)),
        "current_location": None,
        "is_simulated": db.is_simulated,
        "created_at": now,
        "updated_at": now,
    }
    db.set_doc("transporters", tid, record)
    db.log_audit(g.current_user["uid"], g.current_user["role"], "VEHICLE_REGISTERED", "transporters", tid, f"Registered {reg_no} ({cap}t).")
    return api_success(data={"transporter": record}, message="Vehicle registered and awaiting admin verification.", status_code=201)


@transport_bp.route("/transporters/<transporter_id>", methods=["PATCH"])
@require_roles("transporter", "admin")
def update_transporter_vehicle(transporter_id: str):
    db = current_app.extensions["mangoflow_db"]
    existing = db.get_doc("transporters", transporter_id)
    if not existing:
        return api_error("Transporter vehicle not found.", 404, "NOT_FOUND")
    if g.current_user["role"] != "admin" and existing.get("user_id") != g.current_user["uid"]:
        return api_error("Access denied.", 403, "FORBIDDEN")

    payload = request.get_json(silent=True) or {}
    if g.current_user["role"] != "admin" and "verification_status" in payload:
        return api_error("Only admins can modify verification_status.", 403, "PROTECTED_FIELD")

    updates = {}
    for field in ("company_name", "vehicle_type", "vehicle_registration"):
        if field in payload:
            updates[field] = clean_str(payload[field], 120)
    if "carrying_capacity_tonnes" in payload:
        cap, err = parse_positive_float(payload["carrying_capacity_tonnes"], "Carrying capacity", 100)
        if err:
            return api_error(err, 400, "VALIDATION_ERROR")
        updates["carrying_capacity_tonnes"] = cap
    if "service_areas" in payload:
        updates["service_areas"] = clean_str_list(payload["service_areas"], max_items=20)
    if "base_charge_inr" in payload:
        v, err = parse_non_negative_float(payload["base_charge_inr"], "Base charge")
        if err:
            return api_error(err, 400, "VALIDATION_ERROR")
        updates["base_charge_inr"] = v
    if "rate_per_km" in payload:
        v, err = parse_non_negative_float(payload["rate_per_km"], "Rate per km")
        if err:
            return api_error(err, 400, "VALIDATION_ERROR")
        updates["rate_per_km"] = v
    if "is_available" in payload:
        updates["is_available"] = bool(payload["is_available"])
    if "gps_sharing_enabled" in payload:
        updates["gps_sharing_enabled"] = bool(payload["gps_sharing_enabled"])

    updates["updated_at"] = utc_now_iso()
    updated = db.set_doc("transporters", transporter_id, updates, merge=True)
    return api_success(data={"transporter": updated}, message="Vehicle updated.")


@transport_bp.route("/transporters/<transporter_id>/verify", methods=["POST"])
@require_roles("admin")
def verify_transporter(transporter_id: str):
    db = current_app.extensions["mangoflow_db"]
    existing = db.get_doc("transporters", transporter_id)
    if not existing:
        return api_error("Transporter not found.", 404, "NOT_FOUND")
    payload = request.get_json(silent=True) or {}
    decision = clean_str(payload.get("decision"), 20).lower()
    if decision not in ("verified", "rejected"):
        return api_error("Decision must be 'verified' or 'rejected'.", 400, "INVALID_DECISION")
    now = utc_now_iso()
    updated = db.set_doc(
        "transporters", transporter_id,
        {"verification_status": decision, "verified_by": g.current_user["uid"], "verified_at": now, "updated_at": now},
        merge=True,
    )
    db.create_notification(
        recipient_uid=existing["user_id"],
        title=f"Vehicle Verification: {decision.title()}",
        message=f"Vehicle {existing.get('vehicle_registration') or existing.get('company_name')} marked {decision}.",
        category="verification",
        link_section="fleet",
    )
    db.log_audit(g.current_user["uid"], g.current_user["role"], f"TRANSPORTER_{decision.upper()}", "transporters", transporter_id, f"Marked {existing.get('company_name')} as {decision}.")
    return api_success(data={"transporter": updated}, message=f"Transporter marked as {decision}.")


# ---------------------------------------------------------------------------
# Linked Transport Bookings & 8-Stage Delivery Tracking
# ---------------------------------------------------------------------------

@transport_bp.route("/transport-bookings", methods=["POST"])
@require_roles("farmer")
def create_transport_booking():
    """Book a transporter explicitly linked to an existing facility booking (Rule #8)."""
    db = current_app.extensions["mangoflow_db"]
    payload = request.get_json(silent=True) or {}
    booking_id = clean_str(payload.get("booking_id"), 60)
    transporter_id = clean_str(payload.get("transporter_id"), 60)

    bk = db.get_doc("bookings", booking_id)
    if not bk or bk.get("farmer_id") != g.current_user["uid"]:
        return api_error("Linked facility booking not found.", 404, "BOOKING_NOT_FOUND")
    if bk.get("status") not in ("pending_confirmation", "confirmed"):
        return api_error("Transport can only be booked for active facility bookings.", 400, "INVALID_BOOKING_STATUS")

    trn = db.get_doc("transporters", transporter_id)
    if not trn or trn.get("verification_status") != "verified" or not trn.get("is_available", True):
        return api_error("Selected transporter is not verified or currently unavailable.", 400, "TRANSPORTER_UNAVAILABLE")

    load_tonnes = float(bk.get("quantity_tonnes") or 0.0)
    veh_cap = float(trn.get("carrying_capacity_tonnes") or 0.0)
    if veh_cap < load_tonnes:
        return api_error(
            f"Vehicle capacity ({veh_cap}t) is smaller than booked load ({load_tonnes}t). Choose a larger vehicle.",
            400,
            "INSUFFICIENT_VEHICLE_CAPACITY",
        )

    dist_info = bk.get("distance") or compute_road_distance(bk.get("pickup_location"), bk.get("destination_location"))
    quoted_charge = _estimate_trip_charge(trn, dist_info["distance_km"])

    now = utc_now_iso()
    tb_id = generate_id("tbk")
    del_id = generate_id("del")

    tb_record = {
        "transport_booking_id": tb_id,
        "booking_id": booking_id,
        "booking_ref": bk.get("booking_ref"),
        "farmer_id": g.current_user["uid"],
        "farmer_name": bk.get("farmer_name"),
        "facility_id": bk.get("facility_id"),
        "facility_name": bk.get("facility_name"),
        "transporter_id": transporter_id,
        "transporter_user_id": trn.get("user_id"),
        "company_name": trn.get("company_name"),
        "vehicle_type": trn.get("vehicle_type"),
        "vehicle_registration": trn.get("vehicle_registration"),
        "load_tonnes": load_tonnes,
        "pickup_address": bk.get("pickup_address"),
        "pickup_location": bk.get("pickup_location"),
        "destination_address": bk.get("destination_address"),
        "destination_location": bk.get("destination_location"),
        "distance": dist_info,
        "estimated_charge_inr": quoted_charge,
        "delivery_id": del_id,
        "status": "requested",
        "notes": clean_str(payload.get("notes"), 240),
        "is_simulated": db.is_simulated,
        "created_at": now,
        "updated_at": now,
    }
    del_record = {
        "delivery_id": del_id,
        "transport_booking_id": tb_id,
        "booking_id": booking_id,
        "booking_ref": bk.get("booking_ref"),
        "farmer_id": g.current_user["uid"],
        "facility_id": bk.get("facility_id"),
        "facility_name": bk.get("facility_name"),
        "facility_owner_uid": bk.get("facility_owner_uid"),
        "transporter_id": transporter_id,
        "transporter_user_id": trn.get("user_id"),
        "vehicle_registration": trn.get("vehicle_registration"),
        "crop_id": bk.get("crop_id"),
        "variety": bk.get("variety"),
        "load_tonnes": load_tonnes,
        "current_status": DELIVERY_STAGES[0],
        "stage_index": 0,
        "eta_minutes": dist_info.get("travel_time_mins", 45),
        "gps_sharing_enabled": bool(trn.get("gps_sharing_enabled", False)),
        "current_location": trn.get("current_location"),
        "pickup_proof": None,
        "delivery_proof": None,
        "cancellation_reason": None,
        "status_history": [
            {"status": DELIVERY_STAGES[0], "actor_uid": g.current_user["uid"], "note": "Transport requested by farmer.", "timestamp": now}
        ],
        "is_simulated": db.is_simulated,
        "created_at": now,
        "updated_at": now,
    }

    db.set_doc("transport_bookings", tb_id, tb_record)
    db.set_doc("deliveries", del_id, del_record)
    db.create_notification(
        recipient_uid=trn["user_id"],
        title=f"New Transport Request ({bk.get('booking_ref')})",
        message=f"Pickup {load_tonnes}t {bk.get('variety') or bk.get('crop_id')} → {bk.get('facility_name')} (est ₹{quoted_charge:,.0f}).",
        category="transport",
        link_section="jobs",
        meta={"transport_booking_id": tb_id},
    )
    db.log_audit(g.current_user["uid"], g.current_user["role"], "TRANSPORT_REQUESTED", "transport_bookings", tb_id, f"Requested {trn['vehicle_registration']} for {bk.get('booking_ref')}.")
    return api_success(data={"transport_booking": tb_record, "delivery": del_record}, message="Transport request sent and linked to facility booking.", status_code=201)


@transport_bp.route("/transport-bookings", methods=["GET"])
@require_auth
def list_transport_bookings():
    db = current_app.extensions["mangoflow_db"]
    user = g.current_user
    items = db.query_docs("transport_bookings", limit=300)
    if user["role"] == "farmer":
        items = [t for t in items if t.get("farmer_id") == user["uid"]]
    elif user["role"] == "transporter":
        items = [t for t in items if t.get("transporter_user_id") == user["uid"]]
    elif user["role"] == "facility_operator":
        items = [t for t in items if db.get_doc("facilities", t.get("facility_id", "")) and db.get_doc("facilities", t["facility_id"]).get("owner_uid") == user["uid"]]
    items.sort(key=lambda t: t.get("created_at", ""), reverse=True)
    return api_success(data={"transport_bookings": items, "count": len(items)})


@transport_bp.route("/transport-bookings/<tb_id>/respond", methods=["POST"])
@require_roles("transporter", "admin")
def respond_transport_booking(tb_id: str):
    db = current_app.extensions["mangoflow_db"]
    tb = db.get_doc("transport_bookings", tb_id)
    if not tb:
        return api_error("Transport booking not found.", 404, "NOT_FOUND")
    if g.current_user["role"] != "admin" and tb.get("transporter_user_id") != g.current_user["uid"]:
        return api_error("Access denied.", 403, "FORBIDDEN")

    decision = clean_str((request.get_json(silent=True) or {}).get("decision"), 20).lower()
    note = clean_str((request.get_json(silent=True) or {}).get("notes"), 240)
    if decision not in ("accepted", "rejected"):
        return api_error("Decision must be 'accepted' or 'rejected'.", 400, "INVALID_DECISION")

    now = utc_now_iso()
    updated_tb = db.set_doc("transport_bookings", tb_id, {"status": decision, "updated_at": now}, merge=True)

    delivery = db.get_doc("deliveries", tb["delivery_id"])
    if delivery:
        hist = list(delivery.get("status_history") or [])
        if decision == "accepted":
            hist.append({"status": DELIVERY_STAGES[1], "actor_uid": g.current_user["uid"], "note": note or "Transporter accepted job.", "timestamp": now})
            db.set_doc("deliveries", tb["delivery_id"], {"current_status": DELIVERY_STAGES[1], "stage_index": 1, "status_history": hist, "updated_at": now}, merge=True)
        else:
            hist.append({"status": "Cancelled", "actor_uid": g.current_user["uid"], "note": note or "Rejected by transporter.", "timestamp": now})
            db.set_doc("deliveries", tb["delivery_id"], {"current_status": "Cancelled", "cancellation_reason": note or "Rejected by transporter.", "status_history": hist, "updated_at": now}, merge=True)

    db.create_notification(
        recipient_uid=tb["farmer_id"],
        title=f"Transport Request {decision.title()}",
        message=f"{tb.get('company_name')} ({tb.get('vehicle_registration')}) {decision} transport for {tb.get('booking_ref')}.",
        category="transport",
        link_section="transport",
    )
    return api_success(data={"transport_booking": updated_tb}, message=f"Transport booking {decision}.")


@transport_bp.route("/deliveries", methods=["GET"])
@require_auth
def list_deliveries():
    db = current_app.extensions["mangoflow_db"]
    user = g.current_user
    items = db.query_docs("deliveries", limit=300)
    if user["role"] == "farmer":
        items = [d for d in items if d.get("farmer_id") == user["uid"]]
    elif user["role"] == "transporter":
        items = [d for d in items if d.get("transporter_user_id") == user["uid"]]
    elif user["role"] == "facility_operator":
        items = [d for d in items if d.get("facility_owner_uid") == user["uid"]]
    items.sort(key=lambda d: d.get("created_at", ""), reverse=True)
    return api_success(data={"deliveries": items, "stages": DELIVERY_STAGES, "count": len(items)})


@transport_bp.route("/deliveries/<delivery_id>/status", methods=["PATCH"])
@require_roles("transporter", "facility_operator", "admin")
def update_delivery_status(delivery_id: str):
    """Advance delivery across the 8 required tracking stages with timestamp history."""
    db = current_app.extensions["mangoflow_db"]
    dlv = db.get_doc("deliveries", delivery_id)
    if not dlv:
        return api_error("Delivery not found.", 404, "NOT_FOUND")
    user = g.current_user
    if user["role"] != "admin" and user["uid"] not in (dlv.get("transporter_user_id"), dlv.get("facility_owner_uid")):
        return api_error("Access denied.", 403, "FORBIDDEN")

    payload = request.get_json(silent=True) or {}
    new_status = clean_str(payload.get("status"), 60)
    note = clean_str(payload.get("note"), 240)
    if new_status not in DELIVERY_STAGES:
        return api_error(f"Status must be one of: {', '.join(DELIVERY_STAGES)}", 400, "INVALID_STATUS")

    now = utc_now_iso()
    idx = DELIVERY_STAGES.index(new_status)
    hist = list(dlv.get("status_history") or [])
    hist.append({"status": new_status, "actor_uid": user["uid"], "note": note or f"Updated to {new_status}.", "timestamp": now})

    updates = {
        "current_status": new_status,
        "stage_index": idx,
        "status_history": hist,
        "updated_at": now,
    }
    if new_status == "Crop Picked Up":
        updates["picked_up_at"] = now
    if new_status == "Delivery Completed":
        updates["delivered_at"] = now
        updates["eta_minutes"] = 0
        # Mark linked facility & transport booking completed
        db.set_doc("transport_bookings", dlv["transport_booking_id"], {"status": "completed", "updated_at": now}, merge=True)
        db.set_doc("bookings", dlv["booking_id"], {"status": "completed", "updated_at": now}, merge=True)

    updated = db.set_doc("deliveries", delivery_id, updates, merge=True)
    db.create_notification(
        recipient_uid=dlv["farmer_id"],
        title=f"Delivery Update: {new_status}",
        message=f"Booking {dlv.get('booking_ref')} ({dlv.get('vehicle_registration')}) is now '{new_status}'.",
        category="delivery",
        link_section="transport",
        meta={"delivery_id": delivery_id},
    )
    db.log_audit(user["uid"], user["role"], "DELIVERY_STATUS_UPDATED", "deliveries", delivery_id, f"{dlv.get('booking_ref')} -> {new_status}.")
    return api_success(data={"delivery": updated}, message=f"Delivery updated to '{new_status}'.")


@transport_bp.route("/deliveries/<delivery_id>/location", methods=["PATCH"])
@require_roles("transporter")
def update_delivery_gps(delivery_id: str):
    """Update live vehicle GPS coordinates ONLY when sharing permission is enabled (Rule #10)."""
    db = current_app.extensions["mangoflow_db"]
    dlv = db.get_doc("deliveries", delivery_id)
    if not dlv or dlv.get("transporter_user_id") != g.current_user["uid"]:
        return api_error("Delivery not found.", 404, "NOT_FOUND")
    payload = request.get_json(silent=True) or {}
    enabled = bool(payload.get("gps_sharing_enabled", True))
    loc, err = validate_optional_gps(payload.get("location"))
    if err:
        return api_error(err, 400, "VALIDATION_ERROR")

    now = utc_now_iso()
    updates = {"gps_sharing_enabled": enabled, "updated_at": now}
    if enabled and loc:
        loc["updated_at"] = now
        updates["current_location"] = loc
    elif not enabled:
        updates["current_location"] = None

    updated = db.set_doc("deliveries", delivery_id, updates, merge=True)
    return api_success(data={"delivery": updated}, message="GPS sharing updated.")


@transport_bp.route("/deliveries/<delivery_id>/proof", methods=["POST"])
@require_roles("transporter", "facility_operator", "admin")
def record_delivery_proof(delivery_id: str):
    """Record proof-of-pickup or proof-of-delivery metadata (weight, receiver, reference)."""
    db = current_app.extensions["mangoflow_db"]
    dlv = db.get_doc("deliveries", delivery_id)
    if not dlv:
        return api_error("Delivery not found.", 404, "NOT_FOUND")
    user = g.current_user
    if user["role"] != "admin" and user["uid"] not in (dlv.get("transporter_user_id"), dlv.get("facility_owner_uid")):
        return api_error("Access denied.", 403, "FORBIDDEN")

    payload = request.get_json(silent=True) or {}
    proof_type = clean_str(payload.get("proof_type"), 20).lower()
    if proof_type not in ("pickup", "delivery"):
        return api_error("proof_type must be 'pickup' or 'delivery'.", 400, "INVALID_PROOF_TYPE")

    weight, err = parse_non_negative_float(payload.get("weight_tonnes", dlv.get("load_tonnes")), "Weight (tonnes)", 10000)
    if err:
        return api_error(err, 400, "VALIDATION_ERROR")

    now = utc_now_iso()
    proof = {
        "reference_no": clean_str(payload.get("reference_no"), 64) or generate_id("prf").upper(),
        "weight_tonnes": weight,
        "verified_person": clean_str(payload.get("verified_person"), 100),
        "notes": clean_str(payload.get("notes"), 300),
        "recorded_by": user["uid"],
        "recorded_at": now,
    }
    field = "pickup_proof" if proof_type == "pickup" else "delivery_proof"
    updated = db.set_doc("deliveries", delivery_id, {field: proof, "updated_at": now}, merge=True)
    db.log_audit(user["uid"], user["role"], f"PROOF_{proof_type.upper()}_RECORDED", "deliveries", delivery_id, f"Recorded {proof_type} proof ({weight}t, ref {proof['reference_no']}).")
    return api_success(data={"delivery": updated}, message=f"Proof of {proof_type} recorded.")


@transport_bp.route("/deliveries/<delivery_id>/cancel", methods=["POST"])
@require_roles("farmer", "transporter", "admin")
def cancel_delivery(delivery_id: str):
    db = current_app.extensions["mangoflow_db"]
    dlv = db.get_doc("deliveries", delivery_id)
    if not dlv:
        return api_error("Delivery not found.", 404, "NOT_FOUND")
    user = g.current_user
    if user["role"] != "admin" and user["uid"] not in (dlv.get("farmer_id"), dlv.get("transporter_user_id")):
        return api_error("Access denied.", 403, "FORBIDDEN")

    reason = clean_str((request.get_json(silent=True) or {}).get("reason"), 240)
    if not reason:
        return api_error("Cancellation reason is required.", 400, "REASON_REQUIRED")

    now = utc_now_iso()
    hist = list(dlv.get("status_history") or [])
    hist.append({"status": "Cancelled", "actor_uid": user["uid"], "note": reason, "timestamp": now})
    updated = db.set_doc(
        "deliveries", delivery_id,
        {"current_status": "Cancelled", "cancellation_reason": reason, "status_history": hist, "updated_at": now},
        merge=True,
    )
    db.set_doc("transport_bookings", dlv["transport_booking_id"], {"status": "cancelled", "cancellation_reason": reason, "updated_at": now}, merge=True)
    db.log_audit(user["uid"], user["role"], "DELIVERY_CANCELLED", "deliveries", delivery_id, f"Cancelled delivery: {reason}")
    return api_success(data={"delivery": updated}, message="Delivery cancelled and reason recorded.")
