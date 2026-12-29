"""Facility registration, crop compatibility, capacity, verification & delivery slots endpoints."""

from flask import Blueprint, current_app, g, request

from ..auth import require_auth, require_roles
from ..utils import api_error, api_success, generate_id, utc_now_iso
from ..validators import (
    clean_str,
    parse_non_negative_float,
    validate_facility_payload,
    validate_slot_payload,
)

facility_bp = Blueprint("facility", __name__, url_prefix="/api")


def _active_crop_ids(db) -> set[str]:
    return {c["crop_id"] for c in db.query_docs("crops", limit=200) if c.get("is_active", True)}


def _is_facility_owner_or_admin(user: dict, facility: dict) -> bool:
    return user["role"] == "admin" or facility.get("owner_uid") == user["uid"]


@facility_bp.route("/facilities", methods=["GET"])
@require_auth
def list_facilities():
    """List facilities scoped by role and optional query filters."""
    db = current_app.extensions["mangoflow_db"]
    user = g.current_user
    mine_only = request.args.get("mine", "false").lower() == "true"
    crop_filter = (request.args.get("crop_id") or "").strip().lower()
    ftype_filter = (request.args.get("facility_type") or "").strip().lower()
    status_filter = (request.args.get("verification_status") or "").strip().lower()

    if user["role"] == "facility_operator" and mine_only:
        facilities = db.query_docs("facilities", filters={"owner_uid": user["uid"]}, limit=100)
    elif user["role"] == "admin":
        facilities = db.query_docs("facilities", limit=200)
    elif user["role"] == "facility_operator":
        # Operators see their own facilities (including pending) plus active verified public ones
        all_fac = db.query_docs("facilities", limit=200)
        facilities = [f for f in all_fac if f.get("owner_uid") == user["uid"] or f.get("is_active")]
    else:
        # Farmers & transporters see active verified facilities (Rule #4: only verified get verified label)
        facilities = [
            f
            for f in db.query_docs("facilities", limit=200)
            if f.get("is_active") and f.get("verification_status") == "verified"
        ]

    if crop_filter:
        facilities = [f for f in facilities if crop_filter in (f.get("accepted_crops") or [])]
    if ftype_filter:
        facilities = [f for f in facilities if f.get("facility_type") == ftype_filter]
    if status_filter:
        facilities = [f for f in facilities if f.get("verification_status") == status_filter]

    facilities.sort(
        key=lambda f: (
            0 if f.get("verification_status") == "verified" else 1,
            -float(f.get("available_capacity_tonnes") or 0),
        )
    )
    return api_success(
        data={"facilities": facilities, "count": len(facilities), "is_simulated": db.is_simulated},
        message="Facilities loaded.",
    )


@facility_bp.route("/facilities/<facility_id>", methods=["GET"])
@require_auth
def get_facility(facility_id: str):
    db = current_app.extensions["mangoflow_db"]
    fac = db.get_doc("facilities", facility_id)
    if not fac:
        return api_error("Facility not found.", 404, "NOT_FOUND")
    user = g.current_user
    if not _is_facility_owner_or_admin(user, fac) and not (
        fac.get("is_active") and fac.get("verification_status") == "verified"
    ):
        return api_error("Facility is not currently verified or active.", 403, "FORBIDDEN")
    slots = db.query_docs("facility_slots", filters={"facility_id": facility_id}, limit=100)
    slots.sort(key=lambda s: (s.get("slot_date", ""), s.get("start_time", "")))
    return api_success(
        data={"facility": fac, "slots": slots, "is_simulated": db.is_simulated},
        message="Facility details loaded.",
    )


@facility_bp.route("/facilities", methods=["POST"])
@require_roles("facility_operator")
def create_facility():
    """Register a new facility (starts pending admin verification)."""
    db = current_app.extensions["mangoflow_db"]
    payload = request.get_json(silent=True) or {}
    cleaned, errors = validate_facility_payload(payload, _active_crop_ids(db))
    if errors:
        return api_error("Please fix facility validation errors.", 400, "VALIDATION_ERROR", details=errors)

    now = utc_now_iso()
    facility_id = generate_id("fac")
    record = {
        "facility_id": facility_id,
        "owner_uid": g.current_user["uid"],
        **cleaned,
        "verification_status": "pending",
        "is_active": False,
        "is_simulated": db.is_simulated,
        "last_capacity_updated_at": now,
        "created_at": now,
        "updated_at": now,
    }
    db.set_doc("facilities", facility_id, record)
    db.log_audit(
        g.current_user["uid"],
        g.current_user["role"],
        "FACILITY_REGISTERED",
        "facilities",
        facility_id,
        f"Registered '{record['name']}' ({record['facility_type']}) awaiting admin verification.",
    )
    return api_success(
        data={"facility": record, "is_simulated": db.is_simulated},
        message="Facility registered and submitted for admin verification.",
        status_code=201,
    )


@facility_bp.route("/facilities/<facility_id>", methods=["PUT", "PATCH"])
@require_roles("facility_operator", "admin")
def update_facility(facility_id: str):
    """Update facility details, crop compatibility, charges, GPS, and capacity."""
    db = current_app.extensions["mangoflow_db"]
    existing = db.get_doc("facilities", facility_id)
    if not existing:
        return api_error("Facility not found.", 404, "NOT_FOUND")
    if not _is_facility_owner_or_admin(g.current_user, existing):
        return api_error("You can only modify your own facility.", 403, "FORBIDDEN")

    payload = request.get_json(silent=True) or {}
    # Block non-admin self-verification tampering
    if g.current_user["role"] != "admin":
        forbidden = {"verification_status", "is_verified", "owner_uid"}
        attempted = forbidden.intersection(payload.keys())
        if attempted:
            return api_error(
                f"Only administrators can modify: {', '.join(sorted(attempted))}.",
                403,
                "PROTECTED_FIELD",
            )

    merged = {**existing, **payload}
    if "charges" in payload and isinstance(payload["charges"], dict):
        merged["charges"] = {**(existing.get("charges") or {}), **payload["charges"]}

    cleaned, errors = validate_facility_payload(merged, _active_crop_ids(db))
    if errors:
        return api_error("Please fix facility validation errors.", 400, "VALIDATION_ERROR", details=errors)

    now = utc_now_iso()
    cap_changed = (
        cleaned["total_capacity_tonnes"] != existing.get("total_capacity_tonnes")
        or cleaned["available_capacity_tonnes"] != existing.get("available_capacity_tonnes")
    )
    updates = {
        **cleaned,
        "updated_at": now,
    }
    if cap_changed:
        updates["last_capacity_updated_at"] = now

    updated = db.set_doc("facilities", facility_id, updates, merge=True)
    db.log_audit(
        g.current_user["uid"],
        g.current_user["role"],
        "FACILITY_UPDATED",
        "facilities",
        facility_id,
        f"Updated '{updated['name']}' details & crop compatibility.",
    )
    return api_success(data={"facility": updated}, message="Facility updated successfully.")


@facility_bp.route("/facilities/<facility_id>/capacity", methods=["PATCH"])
@require_roles("facility_operator", "admin")
def update_facility_capacity(facility_id: str):
    """Quickly update facility total/available capacity (never negative, updates timestamp)."""
    db = current_app.extensions["mangoflow_db"]
    existing = db.get_doc("facilities", facility_id)
    if not existing:
        return api_error("Facility not found.", 404, "NOT_FOUND")
    if not _is_facility_owner_or_admin(g.current_user, existing):
        return api_error("You can only update capacity for your own facility.", 403, "FORBIDDEN")

    payload = request.get_json(silent=True) or {}
    total_raw = payload.get("total_capacity_tonnes", existing.get("total_capacity_tonnes", 0))
    avail_raw = payload.get("available_capacity_tonnes", existing.get("available_capacity_tonnes", 0))

    total_cap, e1 = parse_non_negative_float(total_raw, "Total capacity (tonnes)", 500000)
    avail_cap, e2 = parse_non_negative_float(avail_raw, "Available capacity (tonnes)", 500000)
    if e1 or e2:
        return api_error(e1 or e2, 400, "VALIDATION_ERROR")
    if avail_cap > total_cap:
        return api_error("Available capacity cannot exceed total capacity.", 400, "CAPACITY_OVERFLOW")

    now = utc_now_iso()
    updated = db.set_doc(
        "facilities",
        facility_id,
        {
            "total_capacity_tonnes": total_cap,
            "available_capacity_tonnes": avail_cap,
            "last_capacity_updated_at": now,
            "updated_at": now,
        },
        merge=True,
    )
    db.log_audit(
        g.current_user["uid"],
        g.current_user["role"],
        "CAPACITY_UPDATED",
        "facilities",
        facility_id,
        f"Capacity updated: {avail_cap}t / {total_cap}t available.",
    )
    return api_success(data={"facility": updated}, message="Facility capacity updated.")


@facility_bp.route("/facilities/<facility_id>/submit-verification", methods=["POST"])
@require_roles("facility_operator")
def submit_for_verification(facility_id: str):
    """Allow facility operator to re-submit a rejected or pending facility for admin verification."""
    db = current_app.extensions["mangoflow_db"]
    existing = db.get_doc("facilities", facility_id)
    if not existing:
        return api_error("Facility not found.", 404, "NOT_FOUND")
    if existing.get("owner_uid") != g.current_user["uid"]:
        return api_error("Access denied.", 403, "FORBIDDEN")

    now = utc_now_iso()
    updated = db.set_doc(
        "facilities",
        facility_id,
        {"verification_status": "pending", "verification_notes": "", "updated_at": now},
        merge=True,
    )
    db.log_audit(
        g.current_user["uid"],
        g.current_user["role"],
        "FACILITY_SUBMITTED_FOR_VERIFICATION",
        "facilities",
        facility_id,
        f"Submitted '{existing.get('name')}' for admin verification.",
    )
    return api_success(data={"facility": updated}, message="Submitted for admin verification.")


@facility_bp.route("/facilities/<facility_id>/verify", methods=["POST"])
@require_roles("admin")
def admin_verify_facility(facility_id: str):
    """Admin-only: approve or reject a facility verification request."""
    db = current_app.extensions["mangoflow_db"]
    existing = db.get_doc("facilities", facility_id)
    if not existing:
        return api_error("Facility not found.", 404, "NOT_FOUND")

    payload = request.get_json(silent=True) or {}
    decision = clean_str(payload.get("decision"), 20).lower()
    notes = clean_str(payload.get("notes"), 300)
    if decision not in ("verified", "rejected"):
        return api_error("Decision must be 'verified' or 'rejected'.", 400, "INVALID_DECISION")

    now = utc_now_iso()
    is_active = decision == "verified"
    updated = db.set_doc(
        "facilities",
        facility_id,
        {
            "verification_status": decision,
            "is_active": is_active,
            "verification_notes": notes,
            "verified_by": g.current_user["uid"],
            "verified_at": now,
            "updated_at": now,
        },
        merge=True,
    )
    db.log_audit(
        g.current_user["uid"],
        g.current_user["role"],
        f"FACILITY_{decision.upper()}",
        "facilities",
        facility_id,
        f"Admin marked '{existing.get('name')}' as {decision}. {notes}".strip(),
    )
    return api_success(data={"facility": updated}, message=f"Facility marked as {decision}.")


# ---------------------------------------------------------------------------
# Delivery Slots
# ---------------------------------------------------------------------------

@facility_bp.route("/facilities/<facility_id>/slots", methods=["GET"])
@require_auth
def list_facility_slots(facility_id: str):
    db = current_app.extensions["mangoflow_db"]
    fac = db.get_doc("facilities", facility_id)
    if not fac:
        return api_error("Facility not found.", 404, "NOT_FOUND")
    if not _is_facility_owner_or_admin(g.current_user, fac) and not (
        fac.get("is_active") and fac.get("verification_status") == "verified"
    ):
        return api_error("Facility is not active/verified.", 403, "FORBIDDEN")

    slots = db.query_docs("facility_slots", filters={"facility_id": facility_id}, limit=200)
    slots.sort(key=lambda s: (s.get("slot_date", ""), s.get("start_time", "")))
    return api_success(
        data={"slots": slots, "count": len(slots), "is_simulated": db.is_simulated},
        message="Delivery slots loaded.",
    )


@facility_bp.route("/facilities/<facility_id>/slots", methods=["POST"])
@require_roles("facility_operator", "admin")
def create_facility_slot(facility_id: str):
    db = current_app.extensions["mangoflow_db"]
    fac = db.get_doc("facilities", facility_id)
    if not fac:
        return api_error("Facility not found.", 404, "NOT_FOUND")
    if not _is_facility_owner_or_admin(g.current_user, fac):
        return api_error("You can only publish slots for your own facility.", 403, "FORBIDDEN")

    payload = request.get_json(silent=True) or {}
    cleaned, errors = validate_slot_payload(payload, fac)
    if errors:
        return api_error("Please fix delivery slot errors.", 400, "VALIDATION_ERROR", details=errors)

    now = utc_now_iso()
    slot_id = generate_id("slot")
    record = {
        "slot_id": slot_id,
        "facility_id": facility_id,
        **cleaned,
        "is_simulated": db.is_simulated,
        "created_at": now,
        "updated_at": now,
    }
    db.set_doc("facility_slots", slot_id, record)
    db.log_audit(
        g.current_user["uid"],
        g.current_user["role"],
        "SLOT_PUBLISHED",
        "facility_slots",
        slot_id,
        f"Published slot {record['slot_date']} {record['start_time']}-{record['end_time']} ({record['max_capacity_tonnes']}t) at {fac.get('name')}.",
    )
    return api_success(data={"slot": record}, message="Delivery slot published.", status_code=201)


@facility_bp.route("/facilities/<facility_id>/slots/<slot_id>", methods=["PATCH"])
@require_roles("facility_operator", "admin")
def update_facility_slot(facility_id: str, slot_id: str):
    db = current_app.extensions["mangoflow_db"]
    fac = db.get_doc("facilities", facility_id)
    if not fac:
        return api_error("Facility not found.", 404, "NOT_FOUND")
    if not _is_facility_owner_or_admin(g.current_user, fac):
        return api_error("Access denied.", 403, "FORBIDDEN")

    existing = db.get_doc("facility_slots", slot_id)
    if not existing or existing.get("facility_id") != facility_id:
        return api_error("Delivery slot not found.", 404, "NOT_FOUND")

    payload = request.get_json(silent=True) or {}
    merged = {**existing, **payload}
    cleaned, errors = validate_slot_payload(merged, fac)
    if errors:
        return api_error("Please fix delivery slot errors.", 400, "VALIDATION_ERROR", details=errors)

    cleaned["updated_at"] = utc_now_iso()
    updated = db.set_doc("facility_slots", slot_id, cleaned, merge=True)
    db.log_audit(
        g.current_user["uid"],
        g.current_user["role"],
        "SLOT_UPDATED",
        "facility_slots",
        slot_id,
        f"Updated slot {updated['slot_date']} ({updated['status']}).",
    )
    return api_success(data={"slot": updated}, message="Delivery slot updated.")


@facility_bp.route("/facilities/<facility_id>/slots/<slot_id>", methods=["DELETE"])
@require_roles("facility_operator", "admin")
def delete_facility_slot(facility_id: str, slot_id: str):
    db = current_app.extensions["mangoflow_db"]
    fac = db.get_doc("facilities", facility_id)
    if not fac:
        return api_error("Facility not found.", 404, "NOT_FOUND")
    if not _is_facility_owner_or_admin(g.current_user, fac):
        return api_error("Access denied.", 403, "FORBIDDEN")

    existing = db.get_doc("facility_slots", slot_id)
    if not existing or existing.get("facility_id") != facility_id:
        return api_error("Delivery slot not found.", 404, "NOT_FOUND")

    db.delete_doc("facility_slots", slot_id)
    db.log_audit(
        g.current_user["uid"],
        g.current_user["role"],
        "SLOT_DELETED",
        "facility_slots",
        slot_id,
        f"Deleted slot {existing.get('slot_date')} {existing.get('start_time')}-{existing.get('end_time')}.",
    )
    return api_success(message="Delivery slot removed.")
