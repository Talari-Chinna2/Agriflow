"""Phase 4 — Transactional Facility Bookings, Temporary Holds, Expiry & Load Splitting API."""

from datetime import datetime, timedelta, timezone
from flask import Blueprint, current_app, g, request

from ..auth import require_auth, require_roles
from ..matching import compute_road_distance, estimate_logistics_cost, match_farmer_to_facilities
from ..utils import api_error, api_success, generate_id, utc_now_iso
from ..validators import clean_str, parse_positive_float

booking_bp = Blueprint("bookings", __name__, url_prefix="/api")

DEFAULT_HOLD_MINUTES = 30


def _make_booking_ref() -> str:
    return f"MF-BK-{datetime.now(timezone.utc).strftime('%y%m')}-{generate_id().upper()[:5]}"


def _history_entry(status: str, actor_uid: str, note: str) -> dict:
    return {
        "status": status,
        "actor_uid": actor_uid,
        "note": note,
        "timestamp": utc_now_iso(),
    }


def expire_stale_holds(db) -> int:
    """Automatically expire unconfirmed reservations past hold_expires_at & release capacity."""
    now = datetime.now(timezone.utc)
    now_iso = now.isoformat()
    expired_count = 0
    for bk in db.query_docs("bookings", filters={"status": "pending_confirmation"}, limit=500):
        exp_str = bk.get("hold_expires_at")
        if not exp_str:
            continue
        try:
            exp_dt = datetime.fromisoformat(exp_str)
            if exp_dt.tzinfo is None:
                exp_dt = exp_dt.replace(tzinfo=timezone.utc)
        except ValueError:
            continue
        if now >= exp_dt:
            db.release_capacity_transaction(bk["facility_id"], bk["slot_id"], bk["quantity_tonnes"])
            history = list(bk.get("status_history") or [])
            history.append(_history_entry("expired", "system", "Temporary capacity hold expired automatically."))
            db.set_doc(
                "bookings", bk["booking_id"],
                {"status": "expired", "status_history": history, "capacity_released": True, "updated_at": now_iso},
                merge=True,
            )
            db.create_notification(
                recipient_uid=bk["farmer_id"],
                title="Booking Hold Expired",
                message=f"Reservation {bk['booking_ref']} expired unconfirmed. Capacity was released safely.",
                category="booking",
                link_section="bookings",
            )
            db.log_audit("system", "system", "BOOKING_EXPIRED", "bookings", bk["booking_id"], f"Auto-expired {bk['booking_ref']} and released {bk['quantity_tonnes']}t.")
            expired_count += 1
    return expired_count


@booking_bp.route("/bookings/expire-stale", methods=["POST"])
@require_roles("admin")
def trigger_expire_stale():
    db = current_app.extensions["mangoflow_db"]
    count = expire_stale_holds(db)
    return api_success(data={"expired_count": count}, message=f"Expired {count} stale hold(s).")


@booking_bp.route("/bookings", methods=["GET"])
@require_auth
def list_bookings():
    db = current_app.extensions["mangoflow_db"]
    expire_stale_holds(db)
    user = g.current_user
    role = user["role"]

    if role == "farmer":
        items = db.query_docs("bookings", filters={"farmer_id": user["uid"]}, limit=300)
    elif role == "facility_operator":
        items = db.query_docs("bookings", filters={"facility_owner_uid": user["uid"]}, limit=300)
    elif role == "admin":
        items = db.query_docs("bookings", limit=500)
    else:
        return api_error("Access denied.", 403, "FORBIDDEN_ROLE")

    status_filter = clean_str(request.args.get("status"), 40).lower()
    if status_filter:
        items = [b for b in items if b.get("status") == status_filter]
    items.sort(key=lambda b: b.get("created_at", ""), reverse=True)
    return api_success(data={"bookings": items, "count": len(items), "is_simulated": db.is_simulated})


@booking_bp.route("/bookings/<booking_id>", methods=["GET"])
@require_auth
def get_booking(booking_id: str):
    db = current_app.extensions["mangoflow_db"]
    expire_stale_holds(db)
    bk = db.get_doc("bookings", booking_id)
    if not bk:
        return api_error("Booking not found.", 404, "NOT_FOUND")
    user = g.current_user
    if user["role"] not in ("admin",) and user["uid"] not in (bk.get("farmer_id"), bk.get("facility_owner_uid")):
        return api_error("Access denied.", 403, "FORBIDDEN")
    return api_success(data={"booking": bk})


@booking_bp.route("/bookings", methods=["POST"])
@require_roles("farmer")
def create_booking():
    """Atomically reserve capacity & create a single-facility booking request (awaits facility confirmation)."""
    db = current_app.extensions["mangoflow_db"]
    expire_stale_holds(db)
    payload = request.get_json(silent=True) or {}

    request_id = clean_str(payload.get("request_id"), 60)
    facility_id = clean_str(payload.get("facility_id"), 60)
    slot_id = clean_str(payload.get("slot_id"), 60)
    hold_mins = max(5, min(int(payload.get("hold_minutes") or DEFAULT_HOLD_MINUTES), 1440))

    cr = db.get_doc("crop_requests", request_id)
    if not cr or cr.get("farmer_id") != g.current_user["uid"]:
        return api_error("Crop availability request not found.", 404, "NOT_FOUND")

    fac = db.get_doc("facilities", facility_id)
    if not fac or not fac.get("is_active") or fac.get("verification_status") != "verified":
        return api_error("Bookings can only be requested at active, verified facilities.", 400, "FACILITY_UNAVAILABLE")

    # Mandatory crop compatibility guard
    crop_id = cr.get("crop_id", "").lower()
    if crop_id not in [c.lower() for c in (fac.get("accepted_crops") or [])]:
        return api_error(f"Selected facility does not accept {crop_id}.", 400, "CROP_INCOMPATIBLE")

    qty_val = payload.get("quantity_tonnes") or cr.get("quantity_tonnes")
    qty, q_err = parse_positive_float(qty_val, "Booking quantity (tonnes)", 10000)
    if q_err:
        return api_error(q_err, 400, "VALIDATION_ERROR")

    # Prevent duplicate active booking on same request & facility
    existing_bks = db.query_docs("bookings", filters={"request_id": request_id, "facility_id": facility_id}, limit=20)
    for eb in existing_bks:
        if eb.get("status") in ("pending_confirmation", "confirmed", "alternative_proposed") and not eb.get("is_split_child"):
            return api_error("An active booking already exists for this crop request and facility.", 409, "DUPLICATE_BOOKING")

    # Atomic capacity reservation transaction (Firestore or Demo locked store)
    try:
        fac_after, slot_after = db.reserve_capacity_transaction(facility_id, slot_id, qty)
    except ValueError as exc:
        return api_error(str(exc), 409, "CAPACITY_CONFLICT")

    now = utc_now_iso()
    hold_expires = (datetime.now(timezone.utc) + timedelta(minutes=hold_mins)).isoformat()
    dist_info = compute_road_distance(cr.get("location"), fac.get("location"))
    cost_est = estimate_logistics_cost(fac, qty, dist_info["distance_km"], storage_days=int(payload.get("storage_days") or 1))

    booking_id = generate_id("bk")
    booking_ref = _make_booking_ref()
    record = {
        "booking_id": booking_id,
        "booking_ref": booking_ref,
        "request_id": request_id,
        "parent_request_id": request_id,
        "is_split_child": False,
        "split_group_id": None,
        "farmer_id": g.current_user["uid"],
        "farmer_name": cr.get("farmer_name") or g.current_user.get("display_name"),
        "facility_id": facility_id,
        "facility_name": fac.get("name"),
        "facility_owner_uid": fac.get("owner_uid"),
        "facility_verified": fac.get("verification_status") == "verified",
        "slot_id": slot_id,
        "slot_date": slot_after.get("slot_date"),
        "slot_time": f"{slot_after.get('start_time')}-{slot_after.get('end_time')}",
        "crop_id": crop_id,
        "variety": cr.get("variety", ""),
        "quantity_tonnes": qty,
        "unit": "tonnes",
        "pickup_address": cr.get("pickup_address", ""),
        "pickup_location": cr.get("location"),
        "destination_address": fac.get("address", ""),
        "destination_location": fac.get("location"),
        "distance": dist_info,
        "cost_estimate": cost_est,
        "status": "pending_confirmation",
        "hold_expires_at": hold_expires,
        "capacity_reserved": True,
        "capacity_released": False,
        "notes": clean_str(payload.get("notes"), 240),
        "status_history": [_history_entry("pending_confirmation", g.current_user["uid"], f"Atomic hold reserved for {qty}t.")],
        "is_simulated": db.is_simulated,
        "created_at": now,
        "updated_at": now,
    }
    db.set_doc("bookings", booking_id, record)
    db.create_notification(
        recipient_uid=fac["owner_uid"],
        title=f"New Booking Request ({booking_ref})",
        message=f"{record['farmer_name']} requested {qty}t {record['variety'] or crop_id} on {record['slot_date']} ({record['slot_time']}).",
        category="booking",
        link_section="bookings",
        meta={"booking_id": booking_id},
    )
    db.log_audit(
        g.current_user["uid"], g.current_user["role"], "BOOKING_CREATED",
        "bookings", booking_id,
        f"Created {booking_ref} reserving {qty}t at {fac['name']} (remaining avail: {fac_after['available_capacity_tonnes']}t).",
    )
    return api_success(
        data={"booking": record},
        message=f"Booking {booking_ref} created with a {hold_mins}-minute capacity hold. Awaiting facility confirmation.",
        status_code=201,
    )


@booking_bp.route("/crop-requests/<request_id>/split-approve", methods=["POST"])
@require_roles("farmer")
def approve_load_split(request_id: str):
    """Farmer explicitly approves a proposed split allocation and reserves all child bookings atomically."""
    db = current_app.extensions["mangoflow_db"]
    expire_stale_holds(db)
    cr = db.get_doc("crop_requests", request_id)
    if not cr or cr.get("farmer_id") != g.current_user["uid"]:
        return api_error("Crop request not found.", 404, "NOT_FOUND")

    payload = request.get_json(silent=True) or {}
    if not payload.get("farmer_approved", False):
        return api_error("Explicit farmer approval (farmer_approved: true) is required to split a harvest.", 400, "APPROVAL_REQUIRED")

    allocations = payload.get("allocations") or []
    if len(allocations) < 2:
        return api_error("A split-load booking requires at least 2 facility allocations.", 400, "INVALID_SPLIT")

    total_alloc = round(sum(float(a.get("allocated_tonnes") or 0) for a in allocations), 2)
    req_qty = round(float(cr.get("quantity_tonnes") or 0), 2)
    if abs(total_alloc - req_qty) > 0.1:
        return api_error(f"Split total ({total_alloc}t) must match crop request quantity ({req_qty}t).", 400, "SPLIT_MISMATCH")

    # Reserve each child allocation atomically — rollback all reserved slots on any failure (Rule #16!)
    reserved_log: list[tuple[str, str, float]] = []
    created_bookings = []
    split_group_id = generate_id("spl")
    now = utc_now_iso()
    hold_expires = (datetime.now(timezone.utc) + timedelta(minutes=DEFAULT_HOLD_MINUTES)).isoformat()

    try:
        for alloc in allocations:
            fid = clean_str(alloc.get("facility_id"), 60)
            sid = clean_str(alloc.get("slot_id"), 60)
            qty = round(float(alloc.get("allocated_tonnes") or 0), 2)
            fac = db.get_doc("facilities", fid)
            if not fac or not fac.get("is_active") or fac.get("verification_status") != "verified":
                raise ValueError(f"Facility {fid} is unavailable.")
            if cr.get("crop_id", "").lower() not in [c.lower() for c in (fac.get("accepted_crops") or [])]:
                raise ValueError(f"{fac.get('name')} does not accept {cr.get('crop_id')}.")

            _, slot_after = db.reserve_capacity_transaction(fid, sid, qty)
            reserved_log.append((fid, sid, qty))

            dist_info = compute_road_distance(cr.get("location"), fac.get("location"))
            cost_est = estimate_logistics_cost(fac, qty, dist_info["distance_km"])
            bid = generate_id("bk")
            bref = _make_booking_ref()
            rec = {
                "booking_id": bid,
                "booking_ref": bref,
                "request_id": request_id,
                "parent_request_id": request_id,
                "is_split_child": True,
                "split_group_id": split_group_id,
                "farmer_id": g.current_user["uid"],
                "farmer_name": cr.get("farmer_name") or g.current_user.get("display_name"),
                "facility_id": fid,
                "facility_name": fac["name"],
                "facility_owner_uid": fac["owner_uid"],
                "facility_verified": True,
                "slot_id": sid,
                "slot_date": slot_after.get("slot_date"),
                "slot_time": f"{slot_after.get('start_time')}-{slot_after.get('end_time')}",
                "crop_id": cr["crop_id"],
                "variety": cr.get("variety", ""),
                "quantity_tonnes": qty,
                "unit": "tonnes",
                "pickup_address": cr.get("pickup_address", ""),
                "pickup_location": cr.get("location"),
                "destination_address": fac.get("address", ""),
                "destination_location": fac.get("location"),
                "distance": dist_info,
                "cost_estimate": cost_est,
                "status": "pending_confirmation",
                "hold_expires_at": hold_expires,
                "capacity_reserved": True,
                "capacity_released": False,
                "notes": f"Approved split-load child ({qty}t of {req_qty}t).",
                "status_history": [_history_entry("pending_confirmation", g.current_user["uid"], f"Farmer approved split ({split_group_id}).")],
                "is_simulated": db.is_simulated,
                "created_at": now,
                "updated_at": now,
            }
            created_bookings.append(rec)
    except ValueError as exc:
        # Roll back every successful reservation so no capacity stays stranded!
        for rfid, rsid, rqty in reserved_log:
            db.release_capacity_transaction(rfid, rsid, rqty)
        return api_error(f"Split booking failed and all holds were rolled back: {exc}", 409, "SPLIT_RESERVATION_FAILED")

    for rec in created_bookings:
        db.set_doc("bookings", rec["booking_id"], rec)
        db.create_notification(
            recipient_uid=rec["facility_owner_uid"],
            title=f"Split-Load Booking ({rec['booking_ref']})",
            message=f"{rec['farmer_name']} approved a split load: {rec['quantity_tonnes']}t {rec['variety'] or rec['crop_id']} on {rec['slot_date']}.",
            category="booking",
            link_section="bookings",
            meta={"booking_id": rec["booking_id"], "split_group_id": split_group_id},
        )

    combined_cost = round(sum(b["cost_estimate"]["total_estimated_cost"] for b in created_bookings), 2)
    db.set_doc(
        "crop_requests", request_id,
        {"status": "split_pending", "split_group_id": split_group_id, "updated_at": now},
        merge=True,
    )
    db.log_audit(
        g.current_user["uid"], g.current_user["role"], "SPLIT_LOAD_APPROVED",
        "crop_requests", request_id,
        f"Farmer approved split group {split_group_id} across {len(created_bookings)} facilities (combined est ₹{combined_cost:,.0f}).",
    )
    return api_success(
        data={
            "split_group_id": split_group_id,
            "bookings": created_bookings,
            "combined_estimated_cost": combined_cost,
        },
        message=f"Split load approved! {len(created_bookings)} linked bookings reserved awaiting facility confirmation.",
        status_code=201,
    )


@booking_bp.route("/bookings/<booking_id>/respond", methods=["POST"])
@require_roles("facility_operator", "admin")
def facility_respond_booking(booking_id: str):
    """Facility confirms, rejects, or proposes an alternative slot."""
    db = current_app.extensions["mangoflow_db"]
    expire_stale_holds(db)
    bk = db.get_doc("bookings", booking_id)
    if not bk:
        return api_error("Booking not found.", 404, "NOT_FOUND")
    if g.current_user["role"] != "admin" and bk.get("facility_owner_uid") != g.current_user["uid"]:
        return api_error("Access denied.", 403, "FORBIDDEN")
    if bk.get("status") not in ("pending_confirmation", "alternative_proposed"):
        return api_error(f"Booking cannot be modified from status '{bk.get('status')}'.", 400, "INVALID_TRANSITION")

    payload = request.get_json(silent=True) or {}
    action = clean_str(payload.get("action"), 30).lower()
    note = clean_str(payload.get("notes"), 240)
    history = list(bk.get("status_history") or [])
    now = utc_now_iso()
    recalc_proposal = None

    if action == "confirm":
        history.append(_history_entry("confirmed", g.current_user["uid"], note or "Facility confirmed booking slot."))
        updated = db.set_doc(
            "bookings", booking_id,
            {"status": "confirmed", "hold_expires_at": None, "status_history": history, "updated_at": now},
            merge=True,
        )
        msg = "Booking confirmed."
    elif action == "reject":
        if not bk.get("capacity_released"):
            db.release_capacity_transaction(bk["facility_id"], bk["slot_id"], bk["quantity_tonnes"])
        history.append(_history_entry("rejected", g.current_user["uid"], note or "Facility rejected booking."))
        updated = db.set_doc(
            "bookings", booking_id,
            {"status": "rejected", "capacity_released": True, "rejection_reason": note, "status_history": history, "updated_at": now},
            merge=True,
        )
        # If this was part of a farmer-approved split, recalculate alternatives & ask farmer before changing plan!
        if bk.get("is_split_child") and bk.get("parent_request_id"):
            parent_req = db.get_doc("crop_requests", bk["parent_request_id"])
            if parent_req:
                alt_req = {**parent_req, "quantity_tonnes": bk["quantity_tonnes"], "remaining_quantity_tonnes": bk["quantity_tonnes"]}
                facs = [f for f in db.query_docs("facilities", limit=200) if f["facility_id"] != bk["facility_id"]]
                recalc_proposal = match_farmer_to_facilities(
                    alt_req, facs, db.query_docs("facility_slots", limit=400),
                    crop_doc=db.get_doc("crops", parent_req.get("crop_id", "")),
                )
                db.set_doc("bookings", booking_id, {"recalculation_proposal": recalc_proposal}, merge=True)
                updated["recalculation_proposal"] = recalc_proposal
                db.create_notification(
                    recipient_uid=bk["farmer_id"],
                    title=f"Split Plan Needs Re-Approval ({bk['booking_ref']})",
                    message=f"{bk['facility_name']} rejected {bk['quantity_tonnes']}t. MangoFlow prepared alternative options requiring your approval.",
                    category="booking",
                    link_section="bookings",
                )
        msg = "Booking rejected and reserved capacity released."
    elif action == "propose_alternative":
        alt_slot_id = clean_str(payload.get("alternative_slot_id"), 60)
        alt_slot = db.get_doc("facility_slots", alt_slot_id)
        if not alt_slot or alt_slot.get("facility_id") != bk["facility_id"]:
            return api_error("Select a valid alternative slot at this facility.", 400, "INVALID_SLOT")
        history.append(_history_entry("alternative_proposed", g.current_user["uid"], f"Proposed slot {alt_slot['slot_date']} {alt_slot['start_time']}-{alt_slot['end_time']}."))
        updated = db.set_doc(
            "bookings", booking_id,
            {
                "status": "alternative_proposed",
                "proposed_slot": alt_slot,
                "status_history": history,
                "updated_at": now,
            },
            merge=True,
        )
        msg = "Alternative slot proposed to farmer."
    else:
        return api_error("Action must be 'confirm', 'reject', or 'propose_alternative'.", 400, "INVALID_ACTION")

    db.create_notification(
        recipient_uid=bk["farmer_id"],
        title=f"Booking Update ({bk['booking_ref']})",
        message=f"{bk['facility_name']} action: {action.replace('_', ' ')}. {note}".strip(),
        category="booking",
        link_section="bookings",
    )
    db.log_audit(
        g.current_user["uid"], g.current_user["role"], f"BOOKING_{action.upper()}",
        "bookings", booking_id, f"{bk['booking_ref']} -> {updated['status']}.",
    )
    return api_success(data={"booking": updated, "recalculation_proposal": recalc_proposal}, message=msg)


@booking_bp.route("/bookings/<booking_id>/accept-alternative", methods=["POST"])
@require_roles("farmer")
def accept_alternative_slot(booking_id: str):
    """Farmer accepts an alternative slot proposed by the facility (swaps reserved slots atomically)."""
    db = current_app.extensions["mangoflow_db"]
    bk = db.get_doc("bookings", booking_id)
    if not bk or bk.get("farmer_id") != g.current_user["uid"]:
        return api_error("Booking not found.", 404, "NOT_FOUND")
    if bk.get("status") != "alternative_proposed" or not bk.get("proposed_slot"):
        return api_error("No alternative slot proposal exists for this booking.", 400, "NO_PROPOSAL")

    old_slot_id = bk["slot_id"]
    new_slot = bk["proposed_slot"]
    try:
        db.reserve_capacity_transaction(bk["facility_id"], new_slot["slot_id"], bk["quantity_tonnes"])
    except ValueError as exc:
        return api_error(str(exc), 409, "CAPACITY_CONFLICT")
    db.release_capacity_transaction(bk["facility_id"], old_slot_id, bk["quantity_tonnes"])

    history = list(bk.get("status_history") or [])
    history.append(_history_entry("confirmed", g.current_user["uid"], f"Farmer accepted alternative slot {new_slot['slot_date']}."))
    updated = db.set_doc(
        "bookings", booking_id,
        {
            "slot_id": new_slot["slot_id"],
            "slot_date": new_slot["slot_date"],
            "slot_time": f"{new_slot['start_time']}-{new_slot['end_time']}",
            "proposed_slot": None,
            "status": "confirmed",
            "hold_expires_at": None,
            "status_history": history,
            "updated_at": utc_now_iso(),
        },
        merge=True,
    )
    return api_success(data={"booking": updated}, message="Alternative slot accepted and booking confirmed.")


@booking_bp.route("/bookings/<booking_id>/cancel", methods=["POST"])
@require_roles("farmer", "admin")
def cancel_booking(booking_id: str):
    """Cancel a booking and atomically release capacity."""
    db = current_app.extensions["mangoflow_db"]
    bk = db.get_doc("bookings", booking_id)
    if not bk:
        return api_error("Booking not found.", 404, "NOT_FOUND")
    if g.current_user["role"] != "admin" and bk.get("farmer_id") != g.current_user["uid"]:
        return api_error("Access denied.", 403, "FORBIDDEN")
    if bk.get("status") in ("cancelled", "rejected", "expired", "completed"):
        return api_error(f"Booking is already {bk.get('status')}.", 400, "ALREADY_CLOSED")

    reason = clean_str((request.get_json(silent=True) or {}).get("reason"), 240) or "Cancelled by user."
    if bk.get("capacity_reserved") and not bk.get("capacity_released"):
        db.release_capacity_transaction(bk["facility_id"], bk["slot_id"], bk["quantity_tonnes"])

    history = list(bk.get("status_history") or [])
    history.append(_history_entry("cancelled", g.current_user["uid"], reason))
    updated = db.set_doc(
        "bookings", booking_id,
        {
            "status": "cancelled",
            "cancellation_reason": reason,
            "capacity_released": True,
            "status_history": history,
            "updated_at": utc_now_iso(),
        },
        merge=True,
    )
    db.create_notification(
        recipient_uid=bk["facility_owner_uid"],
        title=f"Booking Cancelled ({bk['booking_ref']})",
        message=f"Cancelled ({bk['quantity_tonnes']}t released). Reason: {reason}",
        category="booking",
        link_section="bookings",
    )
    db.log_audit(g.current_user["uid"], g.current_user["role"], "BOOKING_CANCELLED", "bookings", booking_id, f"Cancelled {bk['booking_ref']}: {reason}")
    return api_success(data={"booking": updated}, message="Booking cancelled and capacity released.")


@booking_bp.route("/bookings/<booking_id>/reschedule", methods=["POST"])
@require_roles("farmer")
def reschedule_booking(booking_id: str):
    """Reschedule booking to a new open slot at the same facility atomically."""
    db = current_app.extensions["mangoflow_db"]
    bk = db.get_doc("bookings", booking_id)
    if not bk or bk.get("farmer_id") != g.current_user["uid"]:
        return api_error("Booking not found.", 404, "NOT_FOUND")
    if bk.get("status") not in ("pending_confirmation", "confirmed"):
        return api_error("Only active bookings can be rescheduled.", 400, "INVALID_TRANSITION")

    new_slot_id = clean_str((request.get_json(silent=True) or {}).get("new_slot_id"), 60)
    if not new_slot_id or new_slot_id == bk.get("slot_id"):
        return api_error("Select a different open slot to reschedule.", 400, "INVALID_SLOT")

    try:
        _, new_slot = db.reserve_capacity_transaction(bk["facility_id"], new_slot_id, bk["quantity_tonnes"])
    except ValueError as exc:
        return api_error(str(exc), 409, "CAPACITY_CONFLICT")
    db.release_capacity_transaction(bk["facility_id"], bk["slot_id"], bk["quantity_tonnes"])

    history = list(bk.get("status_history") or [])
    history.append(_history_entry("pending_confirmation", g.current_user["uid"], f"Rescheduled to {new_slot['slot_date']} {new_slot['start_time']}-{new_slot['end_time']}."))
    updated = db.set_doc(
        "bookings", booking_id,
        {
            "slot_id": new_slot_id,
            "slot_date": new_slot["slot_date"],
            "slot_time": f"{new_slot['start_time']}-{new_slot['end_time']}",
            "status": "pending_confirmation",
            "hold_expires_at": (datetime.now(timezone.utc) + timedelta(minutes=DEFAULT_HOLD_MINUTES)).isoformat(),
            "status_history": history,
            "updated_at": utc_now_iso(),
        },
        merge=True,
    )
    db.log_audit(g.current_user["uid"], g.current_user["role"], "BOOKING_RESCHEDULED", "bookings", booking_id, f"Rescheduled {bk['booking_ref']} to {new_slot['slot_date']}.")
    return api_success(data={"booking": updated}, message="Booking rescheduled and awaits facility confirmation.")
