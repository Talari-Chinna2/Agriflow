"""Authentication, profile, and role-protected dashboard overview endpoints."""

from flask import Blueprint, current_app, g, request
from werkzeug.security import check_password_hash, generate_password_hash

from ..auth import (
    extract_bearer_token,
    get_dashboard_path_for_role,
    issue_demo_token,
    require_auth,
    verify_incoming_token,
)
from ..config import Config
from ..firebase_client import set_firebase_custom_role
from ..utils import api_error, api_success, generate_id, sanitize_user_record, utc_now_iso
from ..validators import clean_str, validate_profile_update, validate_registration_payload

auth_bp = Blueprint("auth", __name__, url_prefix="/api")


def _create_role_starter_doc(db, user: dict, cleaned: dict, now: str) -> dict:
    """Create the initial role-specific profile document linked to the user."""
    uid = user["uid"]
    role = user["role"]
    is_sim = db.is_simulated

    if role == "farmer":
        profile = {
            "farmer_id": uid,
            "user_id": uid,
            "full_name": user["display_name"],
            "mobile_number": user["phone"],
            "village": cleaned.get("village", ""),
            "district": cleaned.get("district", ""),
            "state": cleaned.get("state", "Andhra Pradesh"),
            "farm_name": f"{user['display_name']}'s Farm",
            "farm_area_acres": None,
            "primary_crop": "mango",
            "primary_varieties": ["Totapuri"],
            "location": None,
            "is_simulated": is_sim,
            "created_at": now,
            "updated_at": now,
        }
        return db.set_doc("farmers", uid, profile)

    if role == "facility_operator":
        facility_id = generate_id("fac")
        profile = {
            "facility_id": facility_id,
            "owner_uid": uid,
            "name": cleaned.get("facility_name", f"{user['display_name']} Facility"),
            "facility_type": cleaned.get("facility_type", "processing_factory"),
            "address": cleaned.get("village", ""),
            "district": cleaned.get("district", ""),
            "state": cleaned.get("state", "Andhra Pradesh"),
            "contact_phone": user["phone"],
            "location": None,
            "accepted_crops": ["mango"],
            "accepted_mango_varieties": [],
            "total_capacity_tonnes": 0.0,
            "available_capacity_tonnes": 0.0,
            "verification_status": "pending",
            "is_active": False,
            "is_simulated": is_sim,
            "last_capacity_updated_at": now,
            "created_at": now,
            "updated_at": now,
        }
        return db.set_doc("facilities", facility_id, profile)

    if role == "transporter":
        transporter_id = generate_id("trn")
        profile = {
            "transporter_id": transporter_id,
            "user_id": uid,
            "company_name": cleaned.get("company_name", user["display_name"]),
            "owner_name": user["display_name"],
            "phone": user["phone"],
            "vehicle_type": cleaned.get("vehicle_type", "Mini Truck"),
            "vehicle_registration": "",
            "carrying_capacity_tonnes": 0.0,
            "service_areas": [cleaned["district"]] if cleaned.get("district") else [],
            "verification_status": "pending",
            "is_available": False,
            "is_simulated": is_sim,
            "created_at": now,
            "updated_at": now,
        }
        return db.set_doc("transporters", transporter_id, profile)

    return {}


def _get_role_profile(db, user: dict) -> dict | None:
    uid = user["uid"]
    role = user.get("role")
    if role == "farmer":
        return db.get_doc("farmers", uid)
    if role == "facility_operator":
        items = db.query_docs("facilities", filters={"owner_uid": uid}, limit=1)
        return items[0] if items else None
    if role == "transporter":
        items = db.query_docs("transporters", filters={"user_id": uid}, limit=1)
        return items[0] if items else None
    return None


@auth_bp.route("/auth/register", methods=["POST"])
def register():
    """Register a new Farmer, Facility Operator, or Transporter account."""
    payload = request.get_json(silent=True) or {}
    auth_mode = current_app.config["AUTH_MODE"]
    db = current_app.extensions["mangoflow_db"]

    cleaned, errors = validate_registration_payload(payload, auth_mode=auth_mode)
    if errors:
        return api_error(
            "Please fix the validation errors and try again.",
            status_code=400,
            code="VALIDATION_ERROR",
            details=errors,
        )

    now = utc_now_iso()

    if auth_mode == "firebase":
        token = extract_bearer_token()
        if not token:
            return api_error(
                "Firebase ID token is required to complete registration.",
                status_code=401,
                code="AUTH_REQUIRED",
            )
        try:
            claims = verify_incoming_token(token)
        except Exception as exc:
            return api_error(
                f"Invalid Firebase ID token: {exc}",
                status_code=401,
                code="INVALID_TOKEN",
            )
        uid = claims["uid"]
        existing = db.get_doc("users", uid)
        if existing:
            return api_error(
                "An account profile already exists for this user.",
                status_code=409,
                code="USER_EXISTS",
            )
        # Ensure email matches Firebase authenticated user when present
        token_email = (claims.get("email") or "").lower()
        if token_email and token_email != cleaned["email"]:
            cleaned["email"] = token_email

        user_doc = {
            "uid": uid,
            "email": cleaned["email"],
            "display_name": cleaned["display_name"],
            "phone": cleaned["phone"],
            "role": cleaned["role"],
            "preferred_language": cleaned["preferred_language"],
            "village": cleaned["village"],
            "district": cleaned["district"],
            "state": cleaned["state"],
            "status": "active",
            "is_verified": cleaned["role"] == "farmer",
            "is_simulated": False,
            "created_at": now,
            "updated_at": now,
        }
        set_firebase_custom_role(uid, cleaned["role"])
        db.set_doc("users", uid, user_doc)
        role_profile = _create_role_starter_doc(db, user_doc, cleaned, now)
        db.log_audit(
            actor_uid=uid,
            actor_role=cleaned["role"],
            action="USER_REGISTERED",
            target_collection="users",
            target_id=uid,
            details=f"Registered {cleaned['role']} account via Firebase Auth.",
        )
        return api_success(
            data={
                "user": sanitize_user_record(user_doc),
                "role_profile": role_profile,
                "dashboard_url": get_dashboard_path_for_role(cleaned["role"]),
                "auth_mode": "firebase",
                "is_simulated": False,
            },
            message="Account created successfully.",
            status_code=201,
        )

    # Explicit demo mode registration
    if db.find_user_by_email(cleaned["email"]):
        return api_error(
            "An account with this email already exists.",
            status_code=409,
            code="EMAIL_EXISTS",
        )

    uid = generate_id("usr")
    user_doc = {
        "uid": uid,
        "email": cleaned["email"],
        "password_hash": generate_password_hash(cleaned["password"]),
        "display_name": cleaned["display_name"],
        "phone": cleaned["phone"],
        "role": cleaned["role"],
        "preferred_language": cleaned["preferred_language"],
        "village": cleaned["village"],
        "district": cleaned["district"],
        "state": cleaned["state"],
        "status": "active",
        "is_verified": cleaned["role"] == "farmer",
        "is_simulated": True,
        "created_at": now,
        "updated_at": now,
    }
    db.set_doc("users", uid, user_doc)
    role_profile = _create_role_starter_doc(db, user_doc, cleaned, now)
    db.log_audit(
        actor_uid=uid,
        actor_role=cleaned["role"],
        action="USER_REGISTERED",
        target_collection="users",
        target_id=uid,
        details=f"Registered {cleaned['role']} account in local demo mode.",
    )
    token = issue_demo_token(
        uid=uid,
        email=user_doc["email"],
        role=user_doc["role"],
        secret_key=current_app.config["APP_SECRET_KEY"],
        ttl_seconds=current_app.config["DEMO_TOKEN_TTL_SECONDS"],
    )
    return api_success(
        data={
            "token": token,
            "user": sanitize_user_record(user_doc),
            "role_profile": role_profile,
            "dashboard_url": get_dashboard_path_for_role(cleaned["role"]),
            "auth_mode": "demo",
            "is_simulated": True,
        },
        message="Account created successfully (local demo mode).",
        status_code=201,
    )


@auth_bp.route("/auth/login", methods=["POST"])
def login():
    """Authenticate a user in demo mode. In firebase mode, client signs in via Firebase SDK."""
    auth_mode = current_app.config["AUTH_MODE"]
    if auth_mode != "demo":
        return api_error(
            "In Firebase mode, authenticate using the Firebase Authentication Web SDK "
            "and send the ID token to POST /api/auth/verify.",
            status_code=400,
            code="USE_FIREBASE_SDK",
        )

    payload = request.get_json(silent=True) or {}
    email = clean_str(payload.get("email"), 160).lower()
    password = payload.get("password") or ""

    if not email or not password:
        return api_error("Email and password are required.", status_code=400, code="MISSING_CREDENTIALS")

    db = current_app.extensions["mangoflow_db"]
    user = db.find_user_by_email(email)
    if not user or not check_password_hash(user.get("password_hash", ""), password):
        return api_error("Invalid email or password.", status_code=401, code="INVALID_CREDENTIALS")

    if user.get("status") in ("suspended", "deactivated"):
        return api_error(
            "This account has been suspended or deactivated.",
            status_code=403,
            code="ACCOUNT_DISABLED",
        )

    token = issue_demo_token(
        uid=user["uid"],
        email=user["email"],
        role=user["role"],
        secret_key=current_app.config["APP_SECRET_KEY"],
        ttl_seconds=current_app.config["DEMO_TOKEN_TTL_SECONDS"],
    )
    db.log_audit(
        actor_uid=user["uid"],
        actor_role=user["role"],
        action="USER_LOGIN",
        target_collection="users",
        target_id=user["uid"],
        details="Signed in via demo authentication.",
    )
    return api_success(
        data={
            "token": token,
            "user": sanitize_user_record(user),
            "role_profile": _get_role_profile(db, user),
            "dashboard_url": get_dashboard_path_for_role(user["role"]),
            "auth_mode": "demo",
            "is_simulated": True,
        },
        message="Signed in successfully.",
    )


@auth_bp.route("/auth/verify", methods=["POST"])
@require_auth
def verify_session():
    """Verify current bearer token and return user profile & target dashboard."""
    db = current_app.extensions["mangoflow_db"]
    user = g.current_user
    return api_success(
        data={
            "user": sanitize_user_record(user),
            "role_profile": _get_role_profile(db, user),
            "dashboard_url": get_dashboard_path_for_role(user["role"]),
            "auth_mode": current_app.config["AUTH_MODE"],
            "is_simulated": db.is_simulated,
        },
        message="Session verified.",
    )


@auth_bp.route("/auth/me", methods=["GET"])
@require_auth
def get_me():
    """Return currently authenticated user account and role starter profile."""
    db = current_app.extensions["mangoflow_db"]
    user = g.current_user
    return api_success(
        data={
            "user": sanitize_user_record(user),
            "role_profile": _get_role_profile(db, user),
            "dashboard_url": get_dashboard_path_for_role(user["role"]),
            "is_simulated": db.is_simulated,
        },
        message="Profile loaded.",
    )


@auth_bp.route("/auth/me", methods=["PATCH"])
@require_auth
def update_me():
    """Update safe account profile fields (cannot change role, status, or verification)."""
    payload = request.get_json(silent=True) or {}

    # Explicitly reject privilege-escalation attempts
    forbidden_fields = {"role", "is_verified", "status", "uid", "password_hash", "verification_status"}
    attempted = forbidden_fields.intersection(payload.keys())
    if attempted:
        return api_error(
            f"You cannot modify protected field(s): {', '.join(sorted(attempted))}.",
            status_code=403,
            code="PROTECTED_FIELD",
        )

    updates, errors = validate_profile_update(payload)
    if errors:
        return api_error("Invalid profile update.", status_code=400, code="VALIDATION_ERROR", details=errors)
    if not updates:
        return api_error("No editable fields provided.", status_code=400, code="EMPTY_UPDATE")

    db = current_app.extensions["mangoflow_db"]
    user = g.current_user
    updates["updated_at"] = utc_now_iso()
    updated_user = db.set_doc("users", user["uid"], updates, merge=True)

    db.log_audit(
        actor_uid=user["uid"],
        actor_role=user["role"],
        action="PROFILE_UPDATED",
        target_collection="users",
        target_id=user["uid"],
        details=f"Updated account fields: {', '.join(k for k in updates if k != 'updated_at')}.",
    )
    return api_success(
        data={"user": sanitize_user_record(updated_user), "is_simulated": db.is_simulated},
        message="Account profile updated.",
    )


@auth_bp.route("/auth/logout-event", methods=["POST"])
@require_auth
def logout_event():
    """Record user sign-out event in the audit trail."""
    db = current_app.extensions["mangoflow_db"]
    user = g.current_user
    db.log_audit(
        actor_uid=user["uid"],
        actor_role=user["role"],
        action="USER_LOGOUT",
        target_collection="users",
        target_id=user["uid"],
        details="User signed out.",
    )
    return api_success(message="Logout recorded.")


@auth_bp.route("/dashboard/<role>", methods=["GET"])
@require_auth
def role_dashboard_overview(role: str):
    """Protected dashboard summary enforcing strict role-based isolation."""
    if role not in Config.ALL_ROLES:
        return api_error("Unknown dashboard role.", status_code=404, code="NOT_FOUND")

    user = g.current_user
    if user["role"] != role and user["role"] != "admin":
        return api_error(
            f"Access denied. Your role ({user['role']}) cannot access the {role} dashboard.",
            status_code=403,
            code="FORBIDDEN_DASHBOARD",
        )

    db = current_app.extensions["mangoflow_db"]
    role_profile = _get_role_profile(db, user) if user["role"] == role else None

    recent_logs = [
        log
        for log in db.query_docs("audit_logs", limit=50)
        if user["role"] == "admin" or log.get("actor_uid") == user["uid"]
    ]
    recent_logs.sort(key=lambda item: item.get("created_at", ""), reverse=True)
    recent_logs = recent_logs[:8]

    summary_cards = []
    if role == "farmer":
        summary_cards = [
            {"id": "mango_varieties", "label": "Mango Varieties Ready", "value": db.count_docs("mango_varieties", {"is_active": True}), "hint": "Totapuri, Banganapalli, Alphonso & more"},
            {"id": "active_requests", "label": "Open Crop Requests", "value": db.count_docs("crop_requests", {"farmer_id": user["uid"], "status": "open"}), "hint": f"{db.count_docs('crop_requests', {'farmer_id': user['uid']})} total requests"},
            {"id": "verified_facilities", "label": "Verified Facilities", "value": db.count_docs("facilities", {"verification_status": "verified"}), "hint": "Smart match & route ready"},
            {"id": "active_bookings", "label": "Facility Bookings", "value": db.count_docs("bookings", {"farmer_id": user["uid"]}), "hint": "Atomic capacity holds active"},
        ]
    elif role == "facility_operator":
        my_facilities = db.query_docs("facilities", filters={"owner_uid": user["uid"]}, limit=10)
        avail_cap = sum(float(f.get("available_capacity_tonnes") or 0) for f in my_facilities)
        total_cap = sum(float(f.get("total_capacity_tonnes") or 0) for f in my_facilities)
        summary_cards = [
            {"id": "facilities_registered", "label": "Registered Facilities", "value": len(my_facilities), "hint": "4 supported facility types"},
            {"id": "available_capacity", "label": "Available Capacity (t)", "value": round(avail_cap, 1), "hint": f"Of {round(total_cap, 1)} t total capacity"},
            {"id": "open_requirements", "label": "Procurement Requests", "value": db.count_docs("facility_requirements"), "hint": "Two-way matching in Phase 3"},
            {"id": "incoming_bookings", "label": "Incoming Bookings", "value": db.count_docs("bookings"), "hint": "Slot confirmation in Phase 4"},
        ]
    elif role == "transporter":
        my_trucks = db.query_docs("transporters", filters={"user_id": user["uid"]}, limit=10)
        total_cap = sum(float(t.get("carrying_capacity_tonnes") or 0) for t in my_trucks)
        summary_cards = [
            {"id": "registered_vehicles", "label": "Registered Vehicles", "value": len(my_trucks), "hint": "Manage fleet in Phase 5"},
            {"id": "fleet_capacity", "label": "Fleet Capacity (t)", "value": round(total_cap, 1), "hint": "Carrying capacity registered"},
            {"id": "transport_jobs", "label": "Transport Bookings", "value": db.count_docs("transport_bookings"), "hint": "Linked to facility bookings"},
            {"id": "active_deliveries", "label": "Active Deliveries", "value": db.count_docs("deliveries"), "hint": "8-stage status tracking"},
        ]
    elif role == "admin":
        summary_cards = [
            {"id": "total_users", "label": "Total Accounts", "value": db.count_docs("users"), "hint": "All 4 platform roles"},
            {"id": "total_facilities", "label": "Facilities Registered", "value": db.count_docs("facilities"), "hint": f"{db.count_docs('facilities', {'verification_status': 'pending'})} pending verification"},
            {"id": "total_transporters", "label": "Transporters Registered", "value": db.count_docs("transporters"), "hint": f"{db.count_docs('transporters', {'verification_status': 'pending'})} pending verification"},
            {"id": "audit_events", "label": "Audit Log Entries", "value": db.count_docs("audit_logs"), "hint": "Tracked platform actions"},
        ]

    return api_success(
        data={
            "role": role,
            "current_phase": Config.CURRENT_PHASE,
            "user": sanitize_user_record(user),
            "role_profile": role_profile,
            "summary_cards": summary_cards,
            "recent_activity": recent_logs,
            "roadmap": [
                {"phase": 1, "title": "Project Setup & Authentication", "status": "completed"},
                {"phase": 2, "title": "Farmer, Mango & Facility Management", "status": "completed"},
                {"phase": 3, "title": "Two-Way Smart Matching & Google Maps GPS", "status": "completed"},
                {"phase": 4, "title": "Transactional Bookings & Load Splitting", "status": "completed"},
                {"phase": 5, "title": "Transportation Booking & Delivery Tracking", "status": "completed"},
                {"phase": 6, "title": "Admin Controls, Notifications & Analytics", "status": "completed"},
            ],
            "is_simulated": db.is_simulated,
        },
        message=f"{role.replace('_', ' ').title()} dashboard loaded.",
    )
