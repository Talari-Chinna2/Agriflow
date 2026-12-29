"""Farmer profile management and crop availability request endpoints."""

from flask import Blueprint, current_app, g, request

from ..auth import require_auth, require_roles
from ..domain import compute_harvest_urgency, get_mango_season
from ..utils import api_error, api_success, generate_id, utc_now_iso
from ..validators import validate_crop_request_payload, validate_farmer_profile_payload

farmer_bp = Blueprint("farmer", __name__, url_prefix="/api")


def _active_crop_map(db) -> dict[str, dict]:
    crops = db.query_docs("crops", limit=200)
    return {c["crop_id"]: c for c in crops if c.get("is_active", True)}


@farmer_bp.route("/farmer/profile", methods=["GET"])
@require_roles("farmer", "admin")
def get_farmer_profile():
    """Retrieve the authenticated farmer's full farm profile."""
    db = current_app.extensions["mangoflow_db"]
    farmer_id = request.args.get("farmer_id") if g.current_user["role"] == "admin" else g.current_user["uid"]
    farmer_id = farmer_id or g.current_user["uid"]

    profile = db.get_doc("farmers", farmer_id)
    if not profile:
        return api_error("Farmer profile not found.", 404, "NOT_FOUND")
    return api_success(
        data={"farmer": profile, "is_simulated": db.is_simulated},
        message="Farmer profile loaded.",
    )


@farmer_bp.route("/farmer/profile", methods=["PUT", "PATCH"])
@require_roles("farmer")
def update_farmer_profile():
    """Update authenticated farmer profile including farm details and optional GPS location."""
    db = current_app.extensions["mangoflow_db"]
    uid = g.current_user["uid"]
    existing = db.get_doc("farmers", uid) or {}
    payload = request.get_json(silent=True) or {}

    merged = {**existing, **payload}
    cleaned, errors = validate_farmer_profile_payload(merged)
    if errors:
        return api_error("Please fix the profile validation errors.", 400, "VALIDATION_ERROR", details=errors)

    now = utc_now_iso()
    record = {
        "farmer_id": uid,
        "user_id": uid,
        **cleaned,
        "is_simulated": db.is_simulated,
        "created_at": existing.get("created_at", now),
        "updated_at": now,
    }
    saved = db.set_doc("farmers", uid, record, merge=True)

    # Keep basic contact fields synced on user record
    db.set_doc(
        "users",
        uid,
        {
            "display_name": cleaned["full_name"],
            "phone": cleaned["mobile_number"],
            "village": cleaned["village"],
            "district": cleaned["district"],
            "state": cleaned["state"],
            "updated_at": now,
        },
        merge=True,
    )
    db.log_audit(uid, g.current_user["role"], "FARMER_PROFILE_UPDATED", "farmers", uid, "Updated farm & location profile.")
    return api_success(
        data={"farmer": saved, "is_simulated": db.is_simulated},
        message="Farmer profile saved successfully.",
    )


@farmer_bp.route("/crop-requests", methods=["GET"])
@require_auth
def list_crop_requests():
    """List crop availability requests scoped by role (Farmer sees own; Admin/Facility see open)."""
    db = current_app.extensions["mangoflow_db"]
    user = g.current_user
    role = user["role"]
    crop_filter = (request.args.get("crop_id") or "").strip().lower()
    status_filter = (request.args.get("status") or "").strip().lower()

    if role == "farmer":
        items = db.query_docs("crop_requests", filters={"farmer_id": user["uid"]}, limit=200)
    elif role == "admin":
        items = db.query_docs("crop_requests", limit=300)
    elif role == "facility_operator":
        # Facility operators may discover open requests (Phase 3 matching builds on this)
        items = [r for r in db.query_docs("crop_requests", limit=300) if r.get("status") == "open"]
    else:
        return api_error("Access denied for transporter role.", 403, "FORBIDDEN_ROLE")

    if crop_filter:
        items = [r for r in items if r.get("crop_id") == crop_filter]
    if status_filter:
        items = [r for r in items if r.get("status") == status_filter]

    items.sort(key=lambda r: (0 if r.get("crop_id") == "mango" else 1, r.get("created_at", "")), reverse=False)
    items.sort(key=lambda r: r.get("created_at", ""), reverse=True)
    return api_success(
        data={"requests": items, "count": len(items), "is_simulated": db.is_simulated},
        message="Crop availability requests loaded.",
    )


@farmer_bp.route("/crop-requests/<request_id>", methods=["GET"])
@require_auth
def get_crop_request(request_id: str):
    db = current_app.extensions["mangoflow_db"]
    item = db.get_doc("crop_requests", request_id)
    if not item:
        return api_error("Crop request not found.", 404, "NOT_FOUND")
    user = g.current_user
    if user["role"] == "farmer" and item.get("farmer_id") != user["uid"]:
        return api_error("You cannot view another farmer's crop request.", 403, "FORBIDDEN")
    if user["role"] == "transporter":
        return api_error("Access denied.", 403, "FORBIDDEN_ROLE")
    return api_success(data={"request": item, "is_simulated": db.is_simulated})


@farmer_bp.route("/crop-requests", methods=["POST"])
@require_roles("farmer")
def create_crop_request():
    """Create a mango-first or multi-crop availability request.

    IMPORTANT (Rule #14): Creating a request NEVER creates a confirmed booking automatically.
    """
    db = current_app.extensions["mangoflow_db"]
    crop_map = _active_crop_map(db)
    payload = request.get_json(silent=True) or {}

    cleaned, errors = validate_crop_request_payload(payload, set(crop_map.keys()))
    if errors:
        return api_error("Please fix the crop request errors.", 400, "VALIDATION_ERROR", details=errors)

    uid = g.current_user["uid"]
    farmer_profile = db.get_doc("farmers", uid) or {}
    crop_doc = crop_map[cleaned["crop_id"]]

    shelf_days = cleaned["expected_shelf_life_days"] or crop_doc.get("shelf_life_days_max", 7)
    if cleaned["crop_id"] == "mango" and cleaned["variety"] and not cleaned["expected_shelf_life_days"]:
        # Derive default shelf life from configured mango variety when available
        for v in db.query_docs("mango_varieties", limit=100):
            if v.get("name", "").lower() == cleaned["variety"].lower():
                shelf_days = v.get("shelf_life_days_max", shelf_days)
                break

    urgency = compute_harvest_urgency(
        cleaned["crop_id"],
        cleaned["harvest_date"],
        shelf_days,
        cleaned["ripeness"],
        cleaned["crop_condition"],
    )
    season_info = get_mango_season(cleaned["harvest_date"]) if cleaned["crop_id"] == "mango" else None

    # Fallback to farmer profile GPS/address if not explicitly overridden
    location = cleaned["location"] or farmer_profile.get("location")
    pickup_address = cleaned["pickup_address"] or ", ".join(
        filter(None, [farmer_profile.get("village"), farmer_profile.get("district"), farmer_profile.get("state")])
    )

    now = utc_now_iso()
    request_id = generate_id("req")
    record = {
        "request_id": request_id,
        "farmer_id": uid,
        "farmer_name": farmer_profile.get("full_name") or g.current_user.get("display_name"),
        **cleaned,
        "expected_shelf_life_days": int(shelf_days),
        "remaining_quantity_tonnes": cleaned["quantity_tonnes"],
        "urgency": urgency,
        "season_info": season_info,
        "pickup_address": pickup_address,
        "location": location,
        "status": "open",
        "is_simulated": db.is_simulated,
        "created_at": now,
        "updated_at": now,
    }
    db.set_doc("crop_requests", request_id, record)
    db.log_audit(
        uid,
        g.current_user["role"],
        "CROP_REQUEST_CREATED",
        "crop_requests",
        request_id,
        f"Published {record['quantity_tonnes']}t {record['crop_id']} ({record['variety'] or 'standard'}) availability request.",
    )
    return api_success(
        data={"request": record, "is_simulated": db.is_simulated},
        message="Crop availability request created. Status is 'open' (not yet booked).",
        status_code=201,
    )


@farmer_bp.route("/crop-requests/<request_id>", methods=["PATCH"])
@require_roles("farmer")
def update_crop_request(request_id: str):
    """Update an open crop availability request owned by the farmer."""
    db = current_app.extensions["mangoflow_db"]
    existing = db.get_doc("crop_requests", request_id)
    if not existing:
        return api_error("Crop request not found.", 404, "NOT_FOUND")
    if existing.get("farmer_id") != g.current_user["uid"]:
        return api_error("You can only edit your own crop requests.", 403, "FORBIDDEN")
    if existing.get("status") not in ("open",):
        return api_error("Only open crop requests can be edited.", 400, "REQUEST_LOCKED")

    crop_map = _active_crop_map(db)
    payload = request.get_json(silent=True) or {}
    merged = {**existing, **payload}
    cleaned, errors = validate_crop_request_payload(merged, set(crop_map.keys()))
    if errors:
        return api_error("Please fix the crop request errors.", 400, "VALIDATION_ERROR", details=errors)

    shelf_days = cleaned["expected_shelf_life_days"] or existing.get("expected_shelf_life_days") or 7
    urgency = compute_harvest_urgency(
        cleaned["crop_id"],
        cleaned["harvest_date"],
        shelf_days,
        cleaned["ripeness"],
        cleaned["crop_condition"],
    )
    season_info = get_mango_season(cleaned["harvest_date"]) if cleaned["crop_id"] == "mango" else None

    updated = db.set_doc(
        "crop_requests",
        request_id,
        {
            **cleaned,
            "expected_shelf_life_days": int(shelf_days),
            "remaining_quantity_tonnes": cleaned["quantity_tonnes"],
            "urgency": urgency,
            "season_info": season_info,
            "updated_at": utc_now_iso(),
        },
        merge=True,
    )
    db.log_audit(
        g.current_user["uid"],
        g.current_user["role"],
        "CROP_REQUEST_UPDATED",
        "crop_requests",
        request_id,
        f"Updated crop request to {updated['quantity_tonnes']}t {updated['crop_id']}.",
    )
    return api_success(data={"request": updated}, message="Crop request updated.")


@farmer_bp.route("/crop-requests/<request_id>", methods=["DELETE"])
@require_roles("farmer", "admin")
def cancel_crop_request(request_id: str):
    """Cancel an open crop availability request (soft-cancel preserves audit history)."""
    db = current_app.extensions["mangoflow_db"]
    existing = db.get_doc("crop_requests", request_id)
    if not existing:
        return api_error("Crop request not found.", 404, "NOT_FOUND")
    user = g.current_user
    if user["role"] == "farmer" and existing.get("farmer_id") != user["uid"]:
        return api_error("You can only cancel your own crop requests.", 403, "FORBIDDEN")

    updated = db.set_doc(
        "crop_requests",
        request_id,
        {"status": "cancelled", "updated_at": utc_now_iso()},
        merge=True,
    )
    db.log_audit(
        user["uid"],
        user["role"],
        "CROP_REQUEST_CANCELLED",
        "crop_requests",
        request_id,
        f"Cancelled {existing.get('quantity_tonnes')}t {existing.get('crop_id')} request.",
    )
    return api_success(data={"request": updated}, message="Crop request cancelled.")
