"""Crop catalogue and Mango variety management endpoints."""

from flask import Blueprint, current_app, g, request

from ..auth import require_roles
from ..domain import CROP_CONDITIONS, FACILITY_TYPE_LABELS, QUALITY_GRADES, RIPENESS_LABELS
from ..utils import api_error, api_success, generate_id, utc_now_iso
from ..validators import clean_str, validate_crop_payload, validate_mango_variety_payload

catalogue_bp = Blueprint("catalogue", __name__, url_prefix="/api")


@catalogue_bp.route("/catalogue/meta", methods=["GET"])
def catalogue_metadata():
    """Return shared dropdown constants for mango-first multi-crop forms."""
    return api_success(
        data={
            "facility_types": [
                {"id": k, "label": v} for k, v in FACILITY_TYPE_LABELS.items()
            ],
            "ripeness_stages": [
                {"id": k, "label": v} for k, v in RIPENESS_LABELS.items()
            ],
            "quality_grades": list(QUALITY_GRADES),
            "crop_conditions": list(CROP_CONDITIONS),
            "consistent_unit": "tonnes",
        },
        message="Catalogue metadata loaded.",
    )


@catalogue_bp.route("/crops", methods=["GET"])
def list_crops():
    """List configurable multi-crop catalogue (Mango always listed first)."""
    db = current_app.extensions["mangoflow_db"]
    include_inactive = request.args.get("include_inactive", "false").lower() == "true"
    crops = db.query_docs("crops", limit=200)
    if not include_inactive:
        crops = [c for c in crops if c.get("is_active", True)]
    crops.sort(key=lambda c: (0 if c.get("crop_id") == "mango" or c.get("is_primary") else 1, c.get("name", "")))
    return api_success(
        data={"crops": crops, "count": len(crops), "is_simulated": db.is_simulated},
        message="Crop catalogue loaded.",
    )


@catalogue_bp.route("/crops", methods=["POST"])
@require_roles("admin")
def create_crop():
    """Admin-only: add a new crop to the configurable catalogue."""
    db = current_app.extensions["mangoflow_db"]
    payload = request.get_json(silent=True) or {}
    cleaned, errors = validate_crop_payload(payload, require_id=True)
    if errors:
        return api_error("Invalid crop data.", 400, "VALIDATION_ERROR", details=errors)

    crop_id = cleaned["crop_id"]
    if db.get_doc("crops", crop_id):
        return api_error(f"Crop '{crop_id}' already exists.", 409, "CROP_EXISTS")

    now = utc_now_iso()
    record = {
        **cleaned,
        "is_simulated": db.is_simulated,
        "created_at": now,
        "updated_at": now,
    }
    db.set_doc("crops", crop_id, record)
    db.log_audit(
        g.current_user["uid"],
        g.current_user["role"],
        "CROP_CREATED",
        "crops",
        crop_id,
        f"Added crop '{record['name']}' to catalogue.",
    )
    return api_success(data={"crop": record}, message="Crop added to catalogue.", status_code=201)


@catalogue_bp.route("/crops/<crop_id>", methods=["PATCH"])
@require_roles("admin")
def update_crop(crop_id: str):
    """Admin-only: update or activate/deactivate a catalogue crop."""
    db = current_app.extensions["mangoflow_db"]
    existing = db.get_doc("crops", crop_id)
    if not existing:
        return api_error("Crop not found.", 404, "NOT_FOUND")

    payload = request.get_json(silent=True) or {}
    merged_input = {**existing, **payload, "crop_id": crop_id}
    cleaned, errors = validate_crop_payload(merged_input, require_id=True)
    if errors:
        return api_error("Invalid crop update.", 400, "VALIDATION_ERROR", details=errors)

    cleaned["updated_at"] = utc_now_iso()
    updated = db.set_doc("crops", crop_id, cleaned, merge=True)
    db.log_audit(
        g.current_user["uid"],
        g.current_user["role"],
        "CROP_UPDATED",
        "crops",
        crop_id,
        f"Updated crop '{updated['name']}' (active={updated.get('is_active')}).",
    )
    return api_success(data={"crop": updated}, message="Crop updated.")


@catalogue_bp.route("/mango-varieties", methods=["GET"])
def list_mango_varieties():
    """List configurable mango varieties (Totapuri, Banganapalli, Alphonso, etc.)."""
    db = current_app.extensions["mangoflow_db"]
    include_inactive = request.args.get("include_inactive", "false").lower() == "true"
    varieties = db.query_docs("mango_varieties", limit=100)
    if not include_inactive:
        varieties = [v for v in varieties if v.get("is_active", True)]
    priority = {"Totapuri": 0, "Banganapalli": 1, "Alphonso": 2}
    varieties.sort(key=lambda v: (priority.get(v.get("name"), 10), v.get("name", "")))
    return api_success(
        data={"varieties": varieties, "count": len(varieties), "is_simulated": db.is_simulated},
        message="Mango varieties loaded.",
    )


@catalogue_bp.route("/mango-varieties", methods=["POST"])
@require_roles("admin")
def create_mango_variety():
    """Admin-only: add a new configurable mango variety."""
    db = current_app.extensions["mangoflow_db"]
    payload = request.get_json(silent=True) or {}
    cleaned, errors = validate_mango_variety_payload(payload)
    if errors:
        return api_error("Invalid mango variety data.", 400, "VALIDATION_ERROR", details=errors)

    slug = clean_str(cleaned["name"], 40).lower().replace(" ", "_")
    variety_id = f"var_{slug}"
    if db.get_doc("mango_varieties", variety_id):
        variety_id = generate_id("var")

    now = utc_now_iso()
    record = {
        "variety_id": variety_id,
        **cleaned,
        "is_simulated": db.is_simulated,
        "created_at": now,
        "updated_at": now,
    }
    db.set_doc("mango_varieties", variety_id, record)
    db.log_audit(
        g.current_user["uid"],
        g.current_user["role"],
        "MANGO_VARIETY_CREATED",
        "mango_varieties",
        variety_id,
        f"Added mango variety '{record['name']}'.",
    )
    return api_success(data={"variety": record}, message="Mango variety added.", status_code=201)


@catalogue_bp.route("/mango-varieties/<variety_id>", methods=["PATCH"])
@require_roles("admin")
def update_mango_variety(variety_id: str):
    """Admin-only: edit or toggle a mango variety."""
    db = current_app.extensions["mangoflow_db"]
    existing = db.get_doc("mango_varieties", variety_id)
    if not existing:
        return api_error("Mango variety not found.", 404, "NOT_FOUND")

    payload = request.get_json(silent=True) or {}
    merged = {**existing, **payload}
    cleaned, errors = validate_mango_variety_payload(merged)
    if errors:
        return api_error("Invalid mango variety update.", 400, "VALIDATION_ERROR", details=errors)

    cleaned["updated_at"] = utc_now_iso()
    updated = db.set_doc("mango_varieties", variety_id, cleaned, merge=True)
    db.log_audit(
        g.current_user["uid"],
        g.current_user["role"],
        "MANGO_VARIETY_UPDATED",
        "mango_varieties",
        variety_id,
        f"Updated mango variety '{updated['name']}' (active={updated.get('is_active')}).",
    )
    return api_success(data={"variety": updated}, message="Mango variety updated.")
