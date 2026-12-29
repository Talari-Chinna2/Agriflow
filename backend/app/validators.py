"""Input validation and sanitization helpers for MangoFlow API (Phases 1 & 2)."""

import re
from datetime import date
from .config import Config
from .domain import (
    CROP_CONDITIONS,
    QUALITY_GRADES,
    RIPENESS_STAGES,
    validate_optional_gps,
)

EMAIL_REGEX = re.compile(r"^[A-Za-z0-9._%+\-]+@[A-Za-z0-9.\-]+\.[A-Za-z]{2,}$")
PHONE_REGEX = re.compile(r"^\+?[0-9][0-9\-\s]{7,14}$")
TIME_REGEX = re.compile(r"^([01]\d|2[0-3]):[0-5]\d$")
SLUG_REGEX = re.compile(r"^[a-z0-9_]+$")


def clean_str(value, max_len: int = 200) -> str:
    if value is None:
        return ""
    if not isinstance(value, str):
        value = str(value)
    return value.strip()[:max_len]


def clean_str_list(value, max_items: int = 40, item_max_len: int = 80) -> list[str]:
    if not value:
        return []
    if isinstance(value, str):
        raw_items = [x.strip() for x in value.split(",")]
    elif isinstance(value, list):
        raw_items = [clean_str(x, item_max_len) for x in value]
    else:
        return []
    seen = set()
    cleaned = []
    for item in raw_items:
        item = item[:item_max_len]
        if item and item not in seen:
            seen.add(item)
            cleaned.append(item)
        if len(cleaned) >= max_items:
            break
    return cleaned


def parse_non_negative_float(value, field_label: str, max_value: float = 1000000.0) -> tuple[float | None, str | None]:
    if value in (None, ""):
        return 0.0, None
    try:
        num = float(value)
    except (TypeError, ValueError):
        return None, f"{field_label} must be a valid number."
    if num < 0:
        return None, f"{field_label} cannot be negative."
    if num > max_value:
        return None, f"{field_label} exceeds allowed maximum ({max_value})."
    return round(num, 2), None


def parse_positive_float(value, field_label: str, max_value: float = 100000.0) -> tuple[float | None, str | None]:
    try:
        num = float(value)
    except (TypeError, ValueError):
        return None, f"{field_label} must be a valid number."
    if num <= 0:
        return None, f"{field_label} must be greater than 0."
    if num > max_value:
        return None, f"{field_label} exceeds allowed maximum ({max_value})."
    return round(num, 2), None


def parse_iso_date(value, field_label: str, required: bool = False) -> tuple[str | None, str | None]:
    s = clean_str(value, 20)
    if not s:
        if required:
            return None, f"{field_label} is required."
        return None, None
    try:
        parsed = date.fromisoformat(s)
        return parsed.isoformat(), None
    except ValueError:
        return None, f"{field_label} must use YYYY-MM-DD format."


def is_valid_email(email: str) -> bool:
    return bool(email and len(email) <= 160 and EMAIL_REGEX.match(email))


def is_valid_phone(phone: str) -> bool:
    if not phone:
        return False
    digits = re.sub(r"\D", "", phone)
    return bool(PHONE_REGEX.match(phone) and 8 <= len(digits) <= 15)


def validate_password(password: str) -> str | None:
    if not password or not isinstance(password, str):
        return "Password is required."
    if len(password) < 8:
        return "Password must be at least 8 characters long."
    if len(password) > 128:
        return "Password must be 128 characters or fewer."
    if not re.search(r"[A-Za-z]", password) or not re.search(r"[0-9]", password):
        return "Password must include at least one letter and one number."
    return None


def validate_registration_payload(payload: dict, auth_mode: str) -> tuple[dict, dict]:
    """Validate and normalize registration payload. Returns (cleaned, errors)."""
    errors: dict[str, str] = {}
    cleaned: dict = {}

    display_name = clean_str(payload.get("display_name"), 100)
    if len(display_name) < 2:
        errors["display_name"] = "Full name must be at least 2 characters."
    cleaned["display_name"] = display_name

    email = clean_str(payload.get("email"), 160).lower()
    if not is_valid_email(email):
        errors["email"] = "Enter a valid email address."
    cleaned["email"] = email

    phone = clean_str(payload.get("phone"), 20)
    if not is_valid_phone(phone):
        errors["phone"] = "Enter a valid mobile number (8-15 digits)."
    cleaned["phone"] = phone

    role = clean_str(payload.get("role"), 32).lower()
    if role == "admin":
        errors["role"] = "Administrator accounts cannot be self-registered."
    elif role not in Config.SELF_REGISTER_ROLES:
        errors["role"] = f"Role must be one of: {', '.join(Config.SELF_REGISTER_ROLES)}."
    cleaned["role"] = role

    lang = clean_str(payload.get("preferred_language") or "en", 5).lower()
    cleaned["preferred_language"] = lang if lang in Config.SUPPORTED_LANGUAGES else "en"

    cleaned["village"] = clean_str(payload.get("village"), 100)
    cleaned["district"] = clean_str(payload.get("district"), 100)
    cleaned["state"] = clean_str(payload.get("state") or "Andhra Pradesh", 100)

    if role == "facility_operator":
        facility_name = clean_str(payload.get("facility_name"), 140)
        facility_type = clean_str(payload.get("facility_type"), 40).lower()
        if not facility_name:
            errors["facility_name"] = "Facility name is required for facility operators."
        if facility_type not in Config.FACILITY_TYPES:
            errors["facility_type"] = f"Facility type must be one of: {', '.join(Config.FACILITY_TYPES)}."
        cleaned["facility_name"] = facility_name
        cleaned["facility_type"] = facility_type
    elif role == "transporter":
        company_name = clean_str(payload.get("company_name"), 140)
        vehicle_type = clean_str(payload.get("vehicle_type"), 60)
        cleaned["company_name"] = company_name or display_name
        cleaned["vehicle_type"] = vehicle_type or "Mini Truck"

    if auth_mode == "demo":
        password = payload.get("password") or ""
        pw_err = validate_password(password)
        if pw_err:
            errors["password"] = pw_err
        cleaned["password"] = password

    return cleaned, errors


def validate_profile_update(payload: dict) -> tuple[dict, dict]:
    """Validate self-service account profile update fields. Blocks role/status tampering."""
    errors: dict[str, str] = {}
    updates: dict = {}

    if "display_name" in payload:
        name = clean_str(payload.get("display_name"), 100)
        if len(name) < 2:
            errors["display_name"] = "Full name must be at least 2 characters."
        else:
            updates["display_name"] = name

    if "phone" in payload:
        phone = clean_str(payload.get("phone"), 20)
        if not is_valid_phone(phone):
            errors["phone"] = "Enter a valid mobile number (8-15 digits)."
        else:
            updates["phone"] = phone

    if "preferred_language" in payload:
        lang = clean_str(payload.get("preferred_language"), 5).lower()
        if lang not in Config.SUPPORTED_LANGUAGES:
            errors["preferred_language"] = "Language must be 'en' or 'te'."
        else:
            updates["preferred_language"] = lang

    for field in ("village", "district", "state"):
        if field in payload:
            updates[field] = clean_str(payload.get(field), 100)

    return updates, errors


# ---------------------------------------------------------------------------
# Phase 2 Validators
# ---------------------------------------------------------------------------

def validate_farmer_profile_payload(payload: dict) -> tuple[dict, dict]:
    errors: dict[str, str] = {}
    cleaned: dict = {}

    full_name = clean_str(payload.get("full_name"), 100)
    if len(full_name) < 2:
        errors["full_name"] = "Full name must be at least 2 characters."
    cleaned["full_name"] = full_name

    mobile = clean_str(payload.get("mobile_number"), 20)
    if not is_valid_phone(mobile):
        errors["mobile_number"] = "Enter a valid mobile number (8-15 digits)."
    cleaned["mobile_number"] = mobile

    cleaned["village"] = clean_str(payload.get("village"), 100)
    if not cleaned["village"]:
        errors["village"] = "Village or area is required."

    cleaned["district"] = clean_str(payload.get("district"), 100)
    cleaned["state"] = clean_str(payload.get("state") or "Andhra Pradesh", 100)
    cleaned["farm_name"] = clean_str(payload.get("farm_name"), 140)
    cleaned["farm_notes"] = clean_str(payload.get("farm_notes"), 400)

    if payload.get("farm_area_acres") in (None, ""):
        cleaned["farm_area_acres"] = None
    else:
        area, err = parse_positive_float(payload.get("farm_area_acres"), "Farm area (acres)", max_value=50000)
        if err:
            errors["farm_area_acres"] = err
        cleaned["farm_area_acres"] = area

    cleaned["primary_crop"] = clean_str(payload.get("primary_crop") or "mango", 40).lower()
    cleaned["primary_varieties"] = clean_str_list(payload.get("primary_varieties"), max_items=15)

    location, loc_err = validate_optional_gps(payload.get("location"))
    if loc_err:
        errors["location"] = loc_err
    cleaned["location"] = location

    return cleaned, errors


def validate_crop_payload(payload: dict, require_id: bool = True) -> tuple[dict, dict]:
    errors: dict[str, str] = {}
    cleaned: dict = {}

    if require_id:
        crop_id = clean_str(payload.get("crop_id") or payload.get("name"), 40).lower().replace(" ", "_")
        crop_id = re.sub(r"[^a-z0-9_]", "", crop_id)
        if not crop_id or not SLUG_REGEX.match(crop_id):
            errors["crop_id"] = "Crop ID must use lowercase letters, numbers, or underscores."
        cleaned["crop_id"] = crop_id

    name = clean_str(payload.get("name"), 80)
    if len(name) < 2:
        errors["name"] = "Crop name is required."
    cleaned["name"] = name

    cleaned["name_te"] = clean_str(payload.get("name_te"), 80)
    cleaned["category"] = clean_str(payload.get("category") or "Other", 40)
    cleaned["is_primary"] = bool(payload.get("is_primary", False))
    cleaned["unit"] = "tonnes"
    cleaned["handling_requirements"] = clean_str(payload.get("handling_requirements"), 400)
    cleaned["storage_requirements"] = clean_str(payload.get("storage_requirements"), 400)
    cleaned["temperature_range_c"] = clean_str(payload.get("temperature_range_c"), 40)
    cleaned["quality_grades"] = clean_str_list(payload.get("quality_grades"), max_items=10) or list(QUALITY_GRADES)

    compat = clean_str_list(payload.get("compatible_facility_types"), max_items=4)
    valid_compat = [ft for ft in compat if ft in Config.FACILITY_TYPES]
    if not valid_compat:
        errors["compatible_facility_types"] = "Select at least one compatible facility type."
    cleaned["compatible_facility_types"] = valid_compat

    s_min, e1 = parse_non_negative_float(payload.get("shelf_life_days_min", 5), "Minimum shelf life (days)", 365)
    s_max, e2 = parse_non_negative_float(payload.get("shelf_life_days_max", 14), "Maximum shelf life (days)", 365)
    if e1:
        errors["shelf_life_days_min"] = e1
    if e2:
        errors["shelf_life_days_max"] = e2
    if s_min is not None and s_max is not None and s_min > s_max:
        errors["shelf_life_days_max"] = "Max shelf life must be >= min shelf life."
    cleaned["shelf_life_days_min"] = int(s_min or 1)
    cleaned["shelf_life_days_max"] = int(s_max or 7)
    cleaned["is_active"] = bool(payload.get("is_active", True))

    return cleaned, errors


def validate_mango_variety_payload(payload: dict) -> tuple[dict, dict]:
    errors: dict[str, str] = {}
    cleaned: dict = {}

    name = clean_str(payload.get("name"), 80)
    if len(name) < 2:
        errors["name"] = "Mango variety name is required."
    cleaned["name"] = name
    cleaned["name_te"] = clean_str(payload.get("name_te"), 80)
    cleaned["usage"] = clean_str(payload.get("usage") or "Fresh & Processing", 120)
    cleaned["processing_requirements"] = clean_str(payload.get("processing_requirements"), 300)
    cleaned["storage_requirements"] = clean_str(payload.get("storage_requirements"), 300)
    cleaned["peak_months"] = clean_str(payload.get("peak_months") or "May–Jun", 60)

    s_min, e1 = parse_non_negative_float(payload.get("shelf_life_days_min", 5), "Min shelf life", 60)
    s_max, e2 = parse_non_negative_float(payload.get("shelf_life_days_max", 10), "Max shelf life", 60)
    if e1:
        errors["shelf_life_days_min"] = e1
    if e2:
        errors["shelf_life_days_max"] = e2
    if s_min is not None and s_max is not None and s_min > s_max:
        errors["shelf_life_days_max"] = "Max shelf life must be >= min shelf life."
    cleaned["shelf_life_days_min"] = int(s_min or 4)
    cleaned["shelf_life_days_max"] = int(s_max or 8)
    cleaned["is_active"] = bool(payload.get("is_active", True))

    return cleaned, errors


def validate_crop_request_payload(payload: dict, active_crop_ids: set[str]) -> tuple[dict, dict]:
    errors: dict[str, str] = {}
    cleaned: dict = {}

    crop_id = clean_str(payload.get("crop_id"), 40).lower()
    if crop_id not in active_crop_ids:
        errors["crop_id"] = "Select a valid active crop from the catalogue."
    cleaned["crop_id"] = crop_id

    variety = clean_str(payload.get("variety"), 80)
    if crop_id == "mango" and not variety:
        errors["variety"] = "Please select a mango variety (e.g., Totapuri, Banganapalli, Alphonso)."
    cleaned["variety"] = variety

    qty, qty_err = parse_positive_float(payload.get("quantity_tonnes"), "Quantity (tonnes)", max_value=10000)
    if qty_err:
        errors["quantity_tonnes"] = qty_err
    cleaned["quantity_tonnes"] = qty
    cleaned["unit"] = "tonnes"

    h_date, h_err = parse_iso_date(payload.get("harvest_date"), "Harvest date", required=True)
    if h_err:
        errors["harvest_date"] = h_err
    cleaned["harvest_date"] = h_date

    d_date, d_err = parse_iso_date(payload.get("expected_delivery_date"), "Expected delivery date", required=True)
    if d_err:
        errors["expected_delivery_date"] = d_err
    cleaned["expected_delivery_date"] = d_date

    if h_date and d_date and d_date < h_date:
        errors["expected_delivery_date"] = "Expected delivery date cannot be before harvest date."

    quality_grade = clean_str(payload.get("quality_grade"), 50)
    cleaned["quality_grade"] = quality_grade if quality_grade in QUALITY_GRADES else "Grade A"

    ripeness = clean_str(payload.get("ripeness") or ("mature_green" if crop_id == "mango" else ""), 30).lower()
    if crop_id == "mango" and ripeness not in RIPENESS_STAGES:
        errors["ripeness"] = f"Ripeness must be one of: {', '.join(RIPENESS_STAGES)}."
    cleaned["ripeness"] = ripeness if ripeness in RIPENESS_STAGES else None

    condition = clean_str(payload.get("crop_condition") or "Good", 50)
    cleaned["crop_condition"] = condition if condition in CROP_CONDITIONS else "Good"

    if payload.get("expected_shelf_life_days") in (None, ""):
        cleaned["expected_shelf_life_days"] = None
    else:
        shelf, s_err = parse_positive_float(payload.get("expected_shelf_life_days"), "Expected shelf life (days)", 365)
        if s_err:
            errors["expected_shelf_life_days"] = s_err
        cleaned["expected_shelf_life_days"] = int(shelf) if shelf is not None else None

    cleaned["processing_requirements"] = clean_str(payload.get("processing_requirements"), 300)
    cleaned["storage_requirements"] = clean_str(payload.get("storage_requirements"), 300)
    cleaned["notes"] = clean_str(payload.get("notes"), 400)
    cleaned["preferred_facility_types"] = [
        ft for ft in clean_str_list(payload.get("preferred_facility_types"), max_items=4)
        if ft in Config.FACILITY_TYPES
    ]
    cleaned["pickup_address"] = clean_str(payload.get("pickup_address"), 200)

    loc, loc_err = validate_optional_gps(payload.get("location"))
    if loc_err:
        errors["location"] = loc_err
    cleaned["location"] = loc

    return cleaned, errors


def validate_facility_payload(payload: dict, active_crop_ids: set[str]) -> tuple[dict, dict]:
    errors: dict[str, str] = {}
    cleaned: dict = {}

    name = clean_str(payload.get("name"), 140)
    if len(name) < 2:
        errors["name"] = "Facility name must be at least 2 characters."
    cleaned["name"] = name

    ftype = clean_str(payload.get("facility_type"), 40).lower()
    if ftype not in Config.FACILITY_TYPES:
        errors["facility_type"] = f"Facility type must be one of: {', '.join(Config.FACILITY_TYPES)}."
    cleaned["facility_type"] = ftype

    cleaned["address"] = clean_str(payload.get("address"), 240)
    if not cleaned["address"]:
        errors["address"] = "Facility address is required."

    cleaned["district"] = clean_str(payload.get("district"), 100)
    cleaned["state"] = clean_str(payload.get("state") or "Andhra Pradesh", 100)

    phone = clean_str(payload.get("contact_phone"), 20)
    if not is_valid_phone(phone):
        errors["contact_phone"] = "Enter a valid contact mobile number."
    cleaned["contact_phone"] = phone
    cleaned["contact_email"] = clean_str(payload.get("contact_email"), 160).lower()
    if cleaned["contact_email"] and not is_valid_email(cleaned["contact_email"]):
        errors["contact_email"] = "Enter a valid contact email."

    cleaned["operating_hours"] = clean_str(payload.get("operating_hours") or "06:00 - 20:00", 80)
    cleaned["handling_notes"] = clean_str(payload.get("handling_notes"), 400)
    cleaned["accepted_grades"] = clean_str_list(payload.get("accepted_grades"), max_items=10) or ["Grade A", "Grade B", "Processing Grade"]

    accepted_crops = [c.lower() for c in clean_str_list(payload.get("accepted_crops"), max_items=25)]
    valid_crops = [c for c in accepted_crops if c in active_crop_ids]
    if not valid_crops:
        errors["accepted_crops"] = "Select at least one accepted crop from the catalogue."
    cleaned["accepted_crops"] = valid_crops

    cleaned["accepted_mango_varieties"] = clean_str_list(payload.get("accepted_mango_varieties"), max_items=20)
    if "mango" in valid_crops and not cleaned["accepted_mango_varieties"]:
        errors["accepted_mango_varieties"] = "Specify accepted mango varieties when Mango is selected."

    total_cap, e_tot = parse_non_negative_float(payload.get("total_capacity_tonnes"), "Total capacity (tonnes)", 500000)
    avail_cap, e_av = parse_non_negative_float(payload.get("available_capacity_tonnes"), "Available capacity (tonnes)", 500000)
    if e_tot:
        errors["total_capacity_tonnes"] = e_tot
    if e_av:
        errors["available_capacity_tonnes"] = e_av
    if total_cap is not None and avail_cap is not None and avail_cap > total_cap:
        errors["available_capacity_tonnes"] = "Available capacity cannot exceed total capacity."
    cleaned["total_capacity_tonnes"] = total_cap if total_cap is not None else 0.0
    cleaned["available_capacity_tonnes"] = avail_cap if avail_cap is not None else 0.0
    cleaned["unit"] = "tonnes"

    wait_mins, e_wait = parse_non_negative_float(payload.get("avg_waiting_time_mins", 45), "Average waiting time (mins)", 1440)
    if e_wait:
        errors["avg_waiting_time_mins"] = e_wait
    cleaned["avg_waiting_time_mins"] = int(wait_mins or 0)

    # Estimated / standard tariff charges (INR per tonne)
    raw_charges = payload.get("charges") if isinstance(payload.get("charges"), dict) else {}
    charges = {}
    for key, label in (
        ("handling_per_tonne", "Handling charge"),
        ("processing_per_tonne", "Processing charge"),
        ("storage_per_tonne_per_day", "Storage charge per day"),
        ("other_per_tonne", "Other charges"),
    ):
        val, err = parse_non_negative_float(raw_charges.get(key, 0), label, 100000)
        if err:
            errors[f"charges.{key}"] = err
        charges[key] = val or 0.0
    cleaned["charges"] = charges

    loc, loc_err = validate_optional_gps(payload.get("location"))
    if loc_err:
        errors["location"] = loc_err
    cleaned["location"] = loc

    return cleaned, errors


def validate_slot_payload(payload: dict, facility: dict) -> tuple[dict, dict]:
    errors: dict[str, str] = {}
    cleaned: dict = {}

    slot_date, d_err = parse_iso_date(payload.get("slot_date"), "Slot date", required=True)
    if d_err:
        errors["slot_date"] = d_err
    cleaned["slot_date"] = slot_date

    start_time = clean_str(payload.get("start_time"), 10)
    end_time = clean_str(payload.get("end_time"), 10)
    if not TIME_REGEX.match(start_time):
        errors["start_time"] = "Start time must use HH:MM (24-hour) format."
    if not TIME_REGEX.match(end_time):
        errors["end_time"] = "End time must use HH:MM (24-hour) format."
    if TIME_REGEX.match(start_time) and TIME_REGEX.match(end_time) and end_time <= start_time:
        errors["end_time"] = "End time must be after start time."
    cleaned["start_time"] = start_time
    cleaned["end_time"] = end_time

    max_cap, cap_err = parse_positive_float(payload.get("max_capacity_tonnes"), "Slot capacity (tonnes)", 50000)
    if cap_err:
        errors["max_capacity_tonnes"] = cap_err
    fac_total = float(facility.get("total_capacity_tonnes") or 0)
    if max_cap is not None and fac_total > 0 and max_cap > fac_total:
        errors["max_capacity_tonnes"] = f"Slot capacity cannot exceed facility total capacity ({fac_total} t)."
    cleaned["max_capacity_tonnes"] = max_cap

    avail_raw = payload.get("available_capacity_tonnes")
    if avail_raw in (None, ""):
        cleaned["available_capacity_tonnes"] = max_cap
    else:
        av_cap, av_err = parse_non_negative_float(avail_raw, "Available slot capacity", 50000)
        if av_err:
            errors["available_capacity_tonnes"] = av_err
        elif max_cap is not None and av_cap is not None and av_cap > max_cap:
            errors["available_capacity_tonnes"] = "Available slot capacity cannot exceed slot max capacity."
        cleaned["available_capacity_tonnes"] = av_cap

    accepted_crops = [c.lower() for c in clean_str_list(payload.get("accepted_crops"), max_items=20)]
    fac_crops = set(facility.get("accepted_crops") or [])
    if accepted_crops:
        invalid = [c for c in accepted_crops if c not in fac_crops]
        if invalid:
            errors["accepted_crops"] = f"Facility does not accept: {', '.join(invalid)}."
        cleaned["accepted_crops"] = accepted_crops
    else:
        cleaned["accepted_crops"] = list(fac_crops)

    cleaned["status"] = clean_str(payload.get("status") or "open", 20).lower()
    if cleaned["status"] not in ("open", "full", "paused", "closed"):
        cleaned["status"] = "open"
    cleaned["notes"] = clean_str(payload.get("notes"), 240)
    cleaned["unit"] = "tonnes"

    return cleaned, errors
