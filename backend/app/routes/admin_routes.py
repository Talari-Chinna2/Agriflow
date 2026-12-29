"""Phase 6 — Admin Governance, Notifications, Complaints, Reviews & Platform Analytics API."""

from collections import Counter
from flask import Blueprint, current_app, g, request

from ..auth import require_auth, require_roles
from ..utils import api_error, api_success, generate_id, sanitize_user_record, utc_now_iso
from ..validators import clean_str

admin_bp = Blueprint("admin_phase6", __name__, url_prefix="/api")


# ---------------------------------------------------------------------------
# Notifications (In-App + FCM-token registration hook)
# ---------------------------------------------------------------------------

@admin_bp.route("/notifications", methods=["GET"])
@require_auth
def list_notifications():
    db = current_app.extensions["mangoflow_db"]
    items = db.query_docs("notifications", filters={"recipient_uid": g.current_user["uid"]}, limit=100)
    items.sort(key=lambda n: n.get("created_at", ""), reverse=True)
    unread = sum(1 for n in items if not n.get("is_read"))
    return api_success(data={"notifications": items, "unread_count": unread})


@admin_bp.route("/notifications/<notification_id>/read", methods=["POST"])
@require_auth
def mark_notification_read(notification_id: str):
    db = current_app.extensions["mangoflow_db"]
    n = db.get_doc("notifications", notification_id)
    if not n or n.get("recipient_uid") != g.current_user["uid"]:
        return api_error("Notification not found.", 404, "NOT_FOUND")
    updated = db.set_doc("notifications", notification_id, {"is_read": True}, merge=True)
    return api_success(data={"notification": updated})


@admin_bp.route("/notifications/read-all", methods=["POST"])
@require_auth
def mark_all_read():
    db = current_app.extensions["mangoflow_db"]
    items = db.query_docs("notifications", filters={"recipient_uid": g.current_user["uid"]}, limit=200)
    count = 0
    for n in items:
        if not n.get("is_read"):
            db.set_doc("notifications", n["notification_id"], {"is_read": True}, merge=True)
            count += 1
    return api_success(data={"marked_read": count}, message="All notifications marked read.")


@admin_bp.route("/notifications/fcm-token", methods=["POST"])
@require_auth
def save_fcm_token():
    """Store Firebase Cloud Messaging device token for push notifications in live Firebase mode."""
    db = current_app.extensions["mangoflow_db"]
    token = clean_str((request.get_json(silent=True) or {}).get("token"), 512)
    if not token:
        return api_error("FCM token is required.", 400, "VALIDATION_ERROR")
    db.set_doc("users", g.current_user["uid"], {"fcm_token": token, "updated_at": utc_now_iso()}, merge=True)
    return api_success(message="Notification token registered.")


# ---------------------------------------------------------------------------
# Reviews & Ratings
# ---------------------------------------------------------------------------

@admin_bp.route("/reviews", methods=["GET"])
@require_auth
def list_reviews():
    db = current_app.extensions["mangoflow_db"]
    target_type = clean_str(request.args.get("target_type"), 30).lower()
    target_id = clean_str(request.args.get("target_id"), 60)
    reviews = db.query_docs("reviews", limit=300)
    if target_type:
        reviews = [r for r in reviews if r.get("target_type") == target_type]
    if target_id:
        reviews = [r for r in reviews if r.get("target_id") == target_id]
    reviews.sort(key=lambda r: r.get("created_at", ""), reverse=True)
    avg = round(sum(float(r.get("rating") or 0) for r in reviews) / len(reviews), 2) if reviews else None
    return api_success(data={"reviews": reviews, "count": len(reviews), "average_rating": avg})


@admin_bp.route("/reviews", methods=["POST"])
@require_auth
def submit_review():
    db = current_app.extensions["mangoflow_db"]
    payload = request.get_json(silent=True) or {}
    target_type = clean_str(payload.get("target_type"), 30).lower()
    target_id = clean_str(payload.get("target_id"), 60)
    comment = clean_str(payload.get("comment"), 400)
    if target_type not in ("facility", "transporter"):
        return api_error("target_type must be 'facility' or 'transporter'.", 400, "INVALID_TARGET")
    try:
        rating = int(payload.get("rating"))
    except (TypeError, ValueError):
        return api_error("Rating must be an integer between 1 and 5.", 400, "INVALID_RATING")
    if not (1 <= rating <= 5):
        return api_error("Rating must be between 1 and 5.", 400, "INVALID_RATING")

    target_col = "facilities" if target_type == "facility" else "transporters"
    target = db.get_doc(target_col, target_id)
    if not target:
        return api_error(f"{target_type.title()} not found.", 404, "NOT_FOUND")

    rev_id = generate_id("rev")
    record = {
        "review_id": rev_id,
        "author_uid": g.current_user["uid"],
        "author_name": g.current_user.get("display_name"),
        "author_role": g.current_user.get("role"),
        "target_type": target_type,
        "target_id": target_id,
        "target_name": target.get("name") or target.get("company_name"),
        "rating": rating,
        "comment": comment,
        "is_simulated": db.is_simulated,
        "created_at": utc_now_iso(),
    }
    db.set_doc("reviews", rev_id, record)

    # Update rolling average rating on target doc
    all_target = db.query_docs("reviews", filters={"target_type": target_type, "target_id": target_id}, limit=500)
    avg = round(sum(float(r.get("rating") or 0) for r in all_target) / len(all_target), 2)
    db.set_doc(target_col, target_id, {"average_rating": avg, "review_count": len(all_target)}, merge=True)
    return api_success(data={"review": record, "average_rating": avg}, message="Thank you for your review!", status_code=201)


# ---------------------------------------------------------------------------
# Complaints / Cancellations Support Queue
# ---------------------------------------------------------------------------

@admin_bp.route("/complaints", methods=["GET"])
@require_auth
def list_complaints():
    db = current_app.extensions["mangoflow_db"]
    items = db.query_docs("complaints", limit=200)
    if g.current_user["role"] != "admin":
        items = [c for c in items if c.get("reporter_uid") == g.current_user["uid"]]
    items.sort(key=lambda c: c.get("created_at", ""), reverse=True)
    return api_success(data={"complaints": items, "count": len(items)})


@admin_bp.route("/complaints", methods=["POST"])
@require_auth
def file_complaint():
    db = current_app.extensions["mangoflow_db"]
    payload = request.get_json(silent=True) or {}
    subject = clean_str(payload.get("subject"), 120)
    desc = clean_str(payload.get("description"), 600)
    if len(subject) < 3 or len(desc) < 8:
        return api_error("Provide a clear subject and description.", 400, "VALIDATION_ERROR")

    cid = generate_id("cmp")
    record = {
        "complaint_id": cid,
        "reporter_uid": g.current_user["uid"],
        "reporter_name": g.current_user.get("display_name"),
        "reporter_role": g.current_user.get("role"),
        "category": clean_str(payload.get("category") or "general", 40),
        "reference_id": clean_str(payload.get("reference_id"), 60),
        "subject": subject,
        "description": desc,
        "status": "open",
        "admin_notes": "",
        "is_simulated": db.is_simulated,
        "created_at": utc_now_iso(),
        "updated_at": utc_now_iso(),
    }
    db.set_doc("complaints", cid, record)
    db.log_audit(g.current_user["uid"], g.current_user["role"], "COMPLAINT_FILED", "complaints", cid, f"Filed complaint: {subject}")
    return api_success(data={"complaint": record}, message="Complaint submitted to MangoFlow support.", status_code=201)


@admin_bp.route("/complaints/<complaint_id>", methods=["PATCH"])
@require_roles("admin")
def resolve_complaint(complaint_id: str):
    db = current_app.extensions["mangoflow_db"]
    cmp_doc = db.get_doc("complaints", complaint_id)
    if not cmp_doc:
        return api_error("Complaint not found.", 404, "NOT_FOUND")
    payload = request.get_json(silent=True) or {}
    status = clean_str(payload.get("status") or "resolved", 20).lower()
    if status not in ("open", "in_review", "resolved", "dismissed"):
        return api_error("Invalid complaint status.", 400, "INVALID_STATUS")
    notes = clean_str(payload.get("admin_notes"), 400)
    updated = db.set_doc(
        "complaints", complaint_id,
        {"status": status, "admin_notes": notes, "resolved_by": g.current_user["uid"], "updated_at": utc_now_iso()},
        merge=True,
    )
    db.create_notification(
        recipient_uid=cmp_doc["reporter_uid"],
        title=f"Complaint Update: {status.replace('_', ' ').title()}",
        message=f"'{cmp_doc['subject']}' is now {status}. {notes}".strip(),
        category="support",
    )
    return api_success(data={"complaint": updated}, message=f"Complaint marked {status}.")


# ---------------------------------------------------------------------------
# Admin User Management, Audit Logs & Analytics
# ---------------------------------------------------------------------------

@admin_bp.route("/admin/users", methods=["GET"])
@require_roles("admin")
def list_users():
    db = current_app.extensions["mangoflow_db"]
    role_filter = clean_str(request.args.get("role"), 32).lower()
    users = [sanitize_user_record(u) for u in db.query_docs("users", limit=500)]
    if role_filter:
        users = [u for u in users if u.get("role") == role_filter]
    users.sort(key=lambda u: u.get("created_at", ""), reverse=True)
    return api_success(data={"users": users, "count": len(users)})


@admin_bp.route("/admin/users/<target_uid>/status", methods=["PATCH"])
@require_roles("admin")
def update_user_status(target_uid: str):
    db = current_app.extensions["mangoflow_db"]
    if target_uid == g.current_user["uid"]:
        return api_error("Administrators cannot suspend their own active account.", 400, "SELF_ACTION_BLOCKED")
    target = db.get_doc("users", target_uid)
    if not target:
        return api_error("User not found.", 404, "NOT_FOUND")
    status = clean_str((request.get_json(silent=True) or {}).get("status"), 20).lower()
    if status not in ("active", "suspended", "deactivated"):
        return api_error("Status must be active, suspended, or deactivated.", 400, "INVALID_STATUS")
    updated = db.set_doc("users", target_uid, {"status": status, "updated_at": utc_now_iso()}, merge=True)
    db.log_audit(g.current_user["uid"], "admin", f"USER_{status.upper()}", "users", target_uid, f"Set {target.get('email')} status to {status}.")
    return api_success(data={"user": sanitize_user_record(updated)}, message=f"Account status updated to {status}.")


@admin_bp.route("/admin/audit-logs", methods=["GET"])
@require_roles("admin")
def get_audit_logs():
    db = current_app.extensions["mangoflow_db"]
    logs = db.query_docs("audit_logs", limit=300)
    action_filter = clean_str(request.args.get("action"), 60).upper()
    if action_filter:
        logs = [l for l in logs if action_filter in (l.get("action") or "").upper()]
    logs.sort(key=lambda l: l.get("created_at", ""), reverse=True)

    # Suspicious activity heuristic summary
    cancels_by_actor = Counter(l.get("actor_uid") for l in logs if "CANCELLED" in (l.get("action") or ""))
    flagged = [{"actor_uid": uid, "cancellations": cnt, "reason": "Repeated cancellations"} for uid, cnt in cancels_by_actor.items() if cnt >= 3]
    return api_success(data={"logs": logs[:100], "flagged_activity": flagged})


@admin_bp.route("/analytics/overview", methods=["GET"])
@require_auth
def analytics_overview():
    """Role-scoped analytics summary powering visual dashboard bar charts."""
    db = current_app.extensions["mangoflow_db"]
    user = g.current_user
    facilities = db.query_docs("facilities", limit=300)
    bookings = db.query_docs("bookings", limit=500)
    requests_all = db.query_docs("crop_requests", limit=500)
    deliveries = db.query_docs("deliveries", limit=500)
    transporters = db.query_docs("transporters", limit=300)

    total_cap = round(sum(float(f.get("total_capacity_tonnes") or 0) for f in facilities), 1)
    avail_cap = round(sum(float(f.get("available_capacity_tonnes") or 0) for f in facilities), 1)
    used_cap = round(max(0.0, total_cap - avail_cap), 1)

    crop_counts = Counter(r.get("crop_id", "unknown") for r in requests_all)
    booking_status_counts = Counter(b.get("status", "unknown") for b in bookings)
    delivery_status_counts = Counter(d.get("current_status", "unknown") for d in deliveries)
    role_counts = Counter(u.get("role", "unknown") for u in db.query_docs("users", limit=500))

    return api_success(
        data={
            "role": user["role"],
            "capacity": {
                "total_tonnes": total_cap,
                "available_tonnes": avail_cap,
                "used_tonnes": used_cap,
                "utilization_percent": round((used_cap / total_cap) * 100.0, 1) if total_cap > 0 else 0.0,
            },
            "requests_by_crop": [{"label": k, "value": v} for k, v in crop_counts.most_common()],
            "bookings_by_status": [{"label": k.replace("_", " "), "value": v} for k, v in booking_status_counts.items()],
            "deliveries_by_status": [{"label": k, "value": v} for k, v in delivery_status_counts.items()],
            "users_by_role": [{"label": k.replace("_", " "), "value": v} for k, v in role_counts.items()],
            "totals": {
                "facilities_verified": sum(1 for f in facilities if f.get("verification_status") == "verified"),
                "facilities_pending": sum(1 for f in facilities if f.get("verification_status") == "pending"),
                "transporters_verified": sum(1 for t in transporters if t.get("verification_status") == "verified"),
                "transporters_pending": sum(1 for t in transporters if t.get("verification_status") == "pending"),
                "total_bookings": len(bookings),
                "total_deliveries": len(deliveries),
                "open_complaints": db.count_docs("complaints", {"status": "open"}),
            },
            "is_simulated": db.is_simulated,
        },
        message="Analytics loaded.",
    )
