/**
 * Input validation and sanitization helpers (complete parity with MangoFlow spec).
 */

const { FACILITY_TYPES, SELF_REGISTER_ROLES, SUPPORTED_LANGUAGES, normalizeRole } = require("./helpers");
const { CROP_CONDITIONS, QUALITY_GRADES, RIPENESS_STAGES, validateOptionalGps } = require("../services/domainService");

const EMAIL_REGEX = /^[A-Za-z0-9._%+\-]+@[A-Za-z0-9.\-]+\.[A-Za-z]{2,}$/;
const PHONE_REGEX = /^\+?[0-9][0-9\-\s]{7,14}$/;
const TIME_REGEX = /^([01]\d|2[0-3]):[0-5]\d$/;
const SLUG_REGEX = /^[a-z0-9_]+$/;
const DATE_REGEX = /^\d{4}-\d{2}-\d{2}$/;

function cleanStr(value, maxLen = 200) {
  if (value === null || value === undefined) return "";
  return String(value).trim().slice(0, maxLen);
}

function cleanStrList(value, maxItems = 40, itemMaxLen = 80) {
  if (!value) return [];
  const raw = Array.isArray(value)
    ? value.map((x) => cleanStr(x, itemMaxLen))
    : typeof value === "string"
    ? value.split(",").map((x) => x.trim().slice(0, itemMaxLen))
    : [];
  const seen = new Set();
  const out = [];
  for (const item of raw) {
    if (item && !seen.has(item)) {
      seen.add(item);
      out.push(item);
    }
    if (out.length >= maxItems) break;
  }
  return out;
}

function isValidEmail(email) {
  return Boolean(email && email.length <= 160 && EMAIL_REGEX.test(email));
}

function isValidPhone(phone) {
  if (!phone) return false;
  const digits = phone.replace(/\D/g, "");
  return Boolean(PHONE_REGEX.test(phone) && digits.length >= 8 && digits.length <= 15);
}

function validatePassword(password) {
  if (!password || typeof password !== "string") return "Password is required.";
  if (password.length < 8) return "Password must be at least 8 characters long.";
  if (password.length > 128) return "Password must be 128 characters or fewer.";
  if (!/[A-Za-z]/.test(password) || !/[0-9]/.test(password)) {
    return "Password must include at least one letter and one number.";
  }
  return null;
}

function parseNonNegativeNumber(value, label, maxVal = 1000000) {
  if (value === null || value === undefined || value === "") return [0, null];
  const num = Number(value);
  if (!Number.isFinite(num)) return [null, `${label} must be a valid number.`];
  if (num < 0) return [null, `${label} cannot be negative.`];
  if (num > maxVal) return [null, `${label} exceeds allowed maximum (${maxVal}).`];
  return [Math.round(num * 100) / 100, null];
}

function parsePositiveNumber(value, label, maxVal = 100000) {
  const num = Number(value);
  if (value === null || value === undefined || value === "" || !Number.isFinite(num)) {
    return [null, `${label} must be a valid number.`];
  }
  if (num <= 0) return [null, `${label} must be greater than 0.`];
  if (num > maxVal) return [null, `${label} exceeds allowed maximum (${maxVal}).`];
  return [Math.round(num * 100) / 100, null];
}

function parseIsoDate(value, label, required = false) {
  const s = cleanStr(value, 20);
  if (!s) return required ? [null, `${label} is required.`] : [null, null];
  if (!DATE_REGEX.test(s) || Number.isNaN(new Date(`${s}T00:00:00Z`).getTime())) {
    return [null, `${label} must use YYYY-MM-DD format.`];
  }
  return [s, null];
}

function validateRegistration(payload) {
  const errors = {};
  const cleaned = {};

  cleaned.display_name = cleanStr(payload.display_name, 100);
  if (cleaned.display_name.length < 2) errors.display_name = "Full name must be at least 2 characters.";

  cleaned.email = cleanStr(payload.email, 160).toLowerCase();
  if (!isValidEmail(cleaned.email)) errors.email = "Enter a valid email address.";

  cleaned.phone = cleanStr(payload.phone, 20);
  if (!isValidPhone(cleaned.phone)) errors.phone = "Enter a valid mobile number (8-15 digits).";

  const role = normalizeRole(payload.role);
  if (role === "admin") {
    errors.role = "Administrator accounts cannot be self-registered.";
  } else if (!SELF_REGISTER_ROLES.includes(role)) {
    errors.role = `Role must be one of: ${SELF_REGISTER_ROLES.join(", ")}.`;
  }
  cleaned.role = role;

  const lang = cleanStr(payload.preferred_language || "en", 5).toLowerCase();
  cleaned.preferred_language = SUPPORTED_LANGUAGES.includes(lang) ? lang : "en";
  cleaned.village = cleanStr(payload.village, 100);
  cleaned.district = cleanStr(payload.district, 100);
  cleaned.state = cleanStr(payload.state || "Andhra Pradesh", 100);

  if (role === "facility_operator") {
    cleaned.facility_name = cleanStr(payload.facility_name, 140);
    cleaned.facility_type = cleanStr(payload.facility_type, 40).toLowerCase();
    if (!cleaned.facility_name) errors.facility_name = "Facility name is required for facility operators.";
    if (!FACILITY_TYPES.includes(cleaned.facility_type)) {
      errors.facility_type = `Facility type must be one of: ${FACILITY_TYPES.join(", ")}.`;
    }
  } else if (role === "transporter") {
    cleaned.company_name = cleanStr(payload.company_name, 140) || cleaned.display_name;
    cleaned.vehicle_type = cleanStr(payload.vehicle_type, 60) || "Mini Truck";
  } else if (role === "driver") {
    cleaned.license_number = cleanStr(payload.license_number, 60);
  }

  const pwErr = validatePassword(payload.password);
  if (pwErr) errors.password = pwErr;
  cleaned.password = payload.password || "";

  return { cleaned, errors };
}

function validateProfileUpdate(payload) {
  const errors = {};
  const updates = {};

  if ("display_name" in payload) {
    const v = cleanStr(payload.display_name, 100);
    if (v.length < 2) errors.display_name = "Full name must be at least 2 characters.";
    else updates.display_name = v;
  }
  if ("phone" in payload) {
    const v = cleanStr(payload.phone, 20);
    if (!isValidPhone(v)) errors.phone = "Enter a valid mobile number (8-15 digits).";
    else updates.phone = v;
  }
  if ("preferred_language" in payload) {
    const v = cleanStr(payload.preferred_language, 5).toLowerCase();
    if (!SUPPORTED_LANGUAGES.includes(v)) errors.preferred_language = "Language must be 'en' or 'te'.";
    else updates.preferred_language = v;
  }
  for (const field of ["village", "district", "state"]) {
    if (field in payload) updates[field] = cleanStr(payload[field], 100);
  }
  return { updates, errors };
}

function validateFarmerProfile(payload) {
  const errors = {};
  const cleaned = {};

  cleaned.full_name = cleanStr(payload.full_name, 100);
  if (cleaned.full_name.length < 2) errors.full_name = "Full name must be at least 2 characters.";

  cleaned.mobile_number = cleanStr(payload.mobile_number, 20);
  if (!isValidPhone(cleaned.mobile_number)) errors.mobile_number = "Enter a valid mobile number (8-15 digits).";

  cleaned.village = cleanStr(payload.village, 100);
  if (!cleaned.village) errors.village = "Village or area is required.";

  cleaned.district = cleanStr(payload.district, 100);
  cleaned.state = cleanStr(payload.state || "Andhra Pradesh", 100);
  cleaned.farm_name = cleanStr(payload.farm_name, 140);
  cleaned.farm_notes = cleanStr(payload.farm_notes, 400);

  if (payload.farm_area_acres === null || payload.farm_area_acres === undefined || payload.farm_area_acres === "") {
    cleaned.farm_area_acres = null;
  } else {
    const [area, err] = parsePositiveNumber(payload.farm_area_acres, "Farm area (acres)", 50000);
    if (err) errors.farm_area_acres = err;
    cleaned.farm_area_acres = area;
  }

  cleaned.primary_crop = cleanStr(payload.primary_crop || "mango", 40).toLowerCase();
  cleaned.primary_varieties = cleanStrList(payload.primary_varieties, 15);

  const [loc, locErr] = validateOptionalGps(payload.location);
  if (locErr) errors.location = locErr;
  cleaned.location = loc;

  return { cleaned, errors };
}

function validateCropPayload(payload, requireId = true) {
  const errors = {};
  const cleaned = {};

  if (requireId) {
    let cid = cleanStr(payload.crop_id || payload.name, 40).toLowerCase().replace(/\s+/g, "_");
    cid = cid.replace(/[^a-z0-9_]/g, "");
    if (!cid || !SLUG_REGEX.test(cid)) errors.crop_id = "Crop ID must use lowercase letters, numbers, or underscores.";
    cleaned.crop_id = cid;
  }

  cleaned.name = cleanStr(payload.name, 80);
  if (cleaned.name.length < 2) errors.name = "Crop name is required.";
  cleaned.name_te = cleanStr(payload.name_te, 80);
  cleaned.category = cleanStr(payload.category || "Other", 40);
  cleaned.is_primary = Boolean(payload.is_primary);
  cleaned.unit = "tonnes";
  cleaned.handling_requirements = cleanStr(payload.handling_requirements, 400);
  cleaned.storage_requirements = cleanStr(payload.storage_requirements, 400);
  cleaned.temperature_range_c = cleanStr(payload.temperature_range_c, 40);
  const grades = cleanStrList(payload.quality_grades, 10);
  cleaned.quality_grades = grades.length ? grades : [...QUALITY_GRADES];

  const compat = cleanStrList(payload.compatible_facility_types, 4).filter((ft) => FACILITY_TYPES.includes(ft));
  if (!compat.length) errors.compatible_facility_types = "Select at least one compatible facility type.";
  cleaned.compatible_facility_types = compat;

  const [sMin, e1] = parseNonNegativeNumber(payload.shelf_life_days_min ?? 5, "Minimum shelf life (days)", 365);
  const [sMax, e2] = parseNonNegativeNumber(payload.shelf_life_days_max ?? 14, "Maximum shelf life (days)", 365);
  if (e1) errors.shelf_life_days_min = e1;
  if (e2) errors.shelf_life_days_max = e2;
  if (sMin !== null && sMax !== null && sMin > sMax) errors.shelf_life_days_max = "Max shelf life must be >= min shelf life.";
  cleaned.shelf_life_days_min = Math.floor(sMin || 1);
  cleaned.shelf_life_days_max = Math.floor(sMax || 7);
  cleaned.is_active = payload.is_active !== false;

  return { cleaned, errors };
}

function validateMangoVarietyPayload(payload) {
  const errors = {};
  const cleaned = {};
  cleaned.name = cleanStr(payload.name, 80);
  if (cleaned.name.length < 2) errors.name = "Mango variety name is required.";
  cleaned.name_te = cleanStr(payload.name_te, 80);
  cleaned.usage = cleanStr(payload.usage || "Fresh & Processing", 120);
  cleaned.processing_requirements = cleanStr(payload.processing_requirements, 300);
  cleaned.storage_requirements = cleanStr(payload.storage_requirements, 300);
  cleaned.peak_months = cleanStr(payload.peak_months || "May–Jun", 60);

  const [sMin, e1] = parseNonNegativeNumber(payload.shelf_life_days_min ?? 5, "Min shelf life", 60);
  const [sMax, e2] = parseNonNegativeNumber(payload.shelf_life_days_max ?? 10, "Max shelf life", 60);
  if (e1) errors.shelf_life_days_min = e1;
  if (e2) errors.shelf_life_days_max = e2;
  if (sMin !== null && sMax !== null && sMin > sMax) errors.shelf_life_days_max = "Max shelf life must be >= min shelf life.";
  cleaned.shelf_life_days_min = Math.floor(sMin || 4);
  cleaned.shelf_life_days_max = Math.floor(sMax || 8);
  cleaned.is_active = payload.is_active !== false;

  return { cleaned, errors };
}

function validateCropRequest(payload, activeCropIds) {
  const errors = {};
  const cleaned = {};

  cleaned.crop_id = cleanStr(payload.crop_id, 40).toLowerCase();
  if (!activeCropIds.has(cleaned.crop_id)) errors.crop_id = "Select a valid active crop from the catalogue.";

  cleaned.variety = cleanStr(payload.variety, 80);
  if (cleaned.crop_id === "mango" && !cleaned.variety) {
    errors.variety = "Please select a mango variety (e.g., Totapuri, Banganapalli, Alphonso).";
  }

  const [qty, qErr] = parsePositiveNumber(payload.quantity_tonnes, "Quantity (tonnes)", 10000);
  if (qErr) errors.quantity_tonnes = qErr;
  cleaned.quantity_tonnes = qty;
  cleaned.unit = "tonnes";

  const [hDate, hErr] = parseIsoDate(payload.harvest_date, "Harvest date", true);
  if (hErr) errors.harvest_date = hErr;
  cleaned.harvest_date = hDate;

  const [dDate, dErr] = parseIsoDate(payload.expected_delivery_date, "Expected delivery date", true);
  if (dErr) errors.expected_delivery_date = dErr;
  cleaned.expected_delivery_date = dDate;

  if (hDate && dDate && dDate < hDate) errors.expected_delivery_date = "Expected delivery date cannot be before harvest date.";

  const grade = cleanStr(payload.quality_grade, 50);
  cleaned.quality_grade = QUALITY_GRADES.includes(grade) ? grade : "Grade A";

  const ripeness = cleanStr(payload.ripeness || (cleaned.crop_id === "mango" ? "mature_green" : ""), 30).toLowerCase();
  if (cleaned.crop_id === "mango" && !RIPENESS_STAGES.includes(ripeness)) {
    errors.ripeness = `Ripeness must be one of: ${RIPENESS_STAGES.join(", ")}.`;
  }
  cleaned.ripeness = RIPENESS_STAGES.includes(ripeness) ? ripeness : null;

  const cond = cleanStr(payload.crop_condition || "Good", 50);
  cleaned.crop_condition = CROP_CONDITIONS.includes(cond) ? cond : "Good";

  if (payload.expected_shelf_life_days === null || payload.expected_shelf_life_days === undefined || payload.expected_shelf_life_days === "") {
    cleaned.expected_shelf_life_days = null;
  } else {
    const [shelf, sErr] = parsePositiveNumber(payload.expected_shelf_life_days, "Expected shelf life (days)", 365);
    if (sErr) errors.expected_shelf_life_days = sErr;
    cleaned.expected_shelf_life_days = shelf !== null ? Math.floor(shelf) : null;
  }

  cleaned.processing_requirements = cleanStr(payload.processing_requirements, 300);
  cleaned.storage_requirements = cleanStr(payload.storage_requirements, 300);
  cleaned.notes = cleanStr(payload.notes, 400);
  cleaned.preferred_facility_types = cleanStrList(payload.preferred_facility_types, 4).filter((ft) => FACILITY_TYPES.includes(ft));
  cleaned.pickup_address = cleanStr(payload.pickup_address, 200);

  const [loc, locErr] = validateOptionalGps(payload.location);
  if (locErr) errors.location = locErr;
  cleaned.location = loc;

  return { cleaned, errors };
}

function validateFacility(payload, activeCropIds) {
  const errors = {};
  const cleaned = {};

  cleaned.name = cleanStr(payload.name, 140);
  if (cleaned.name.length < 2) errors.name = "Facility name must be at least 2 characters.";

  cleaned.facility_type = cleanStr(payload.facility_type, 40).toLowerCase();
  if (!FACILITY_TYPES.includes(cleaned.facility_type)) {
    errors.facility_type = `Facility type must be one of: ${FACILITY_TYPES.join(", ")}.`;
  }

  cleaned.address = cleanStr(payload.address, 240);
  if (!cleaned.address) errors.address = "Facility address is required.";
  cleaned.district = cleanStr(payload.district, 100);
  cleaned.state = cleanStr(payload.state || "Andhra Pradesh", 100);

  cleaned.contact_phone = cleanStr(payload.contact_phone, 20);
  if (!isValidPhone(cleaned.contact_phone)) errors.contact_phone = "Enter a valid contact mobile number.";

  cleaned.contact_email = cleanStr(payload.contact_email, 160).toLowerCase();
  if (cleaned.contact_email && !isValidEmail(cleaned.contact_email)) errors.contact_email = "Enter a valid contact email.";

  cleaned.operating_hours = cleanStr(payload.operating_hours || "06:00 - 20:00", 80);
  cleaned.handling_notes = cleanStr(payload.handling_notes, 400);
  const grades = cleanStrList(payload.accepted_grades, 10);
  cleaned.accepted_grades = grades.length ? grades : ["Grade A", "Grade B", "Processing Grade"];

  const crops = cleanStrList(payload.accepted_crops, 25).map((c) => c.toLowerCase()).filter((c) => activeCropIds.has(c));
  if (!crops.length) errors.accepted_crops = "Select at least one accepted crop from the catalogue.";
  cleaned.accepted_crops = crops;

  cleaned.accepted_mango_varieties = cleanStrList(payload.accepted_mango_varieties, 20);
  if (crops.includes("mango") && !cleaned.accepted_mango_varieties.length) {
    errors.accepted_mango_varieties = "Specify accepted mango varieties when Mango is selected.";
  }

  const [totCap, eTot] = parseNonNegativeNumber(payload.total_capacity_tonnes, "Total capacity (tonnes)", 500000);
  const [availCap, eAv] = parseNonNegativeNumber(payload.available_capacity_tonnes, "Available capacity (tonnes)", 500000);
  if (eTot) errors.total_capacity_tonnes = eTot;
  if (eAv) errors.available_capacity_tonnes = eAv;
  if (totCap !== null && availCap !== null && availCap > totCap) {
    errors.available_capacity_tonnes = "Available capacity cannot exceed total capacity.";
  }
  cleaned.total_capacity_tonnes = totCap ?? 0;
  cleaned.available_capacity_tonnes = availCap ?? 0;
  cleaned.unit = "tonnes";

  const [wait, eWait] = parseNonNegativeNumber(payload.avg_waiting_time_mins ?? 45, "Average waiting time (mins)", 1440);
  if (eWait) errors.avg_waiting_time_mins = eWait;
  cleaned.avg_waiting_time_mins = Math.floor(wait || 0);

  const rawCh = payload.charges && typeof payload.charges === "object" ? payload.charges : {};
  const charges = {};
  for (const [k, label, defVal] of [
    ["handling_per_tonne", "Handling charge", 0],
    ["processing_per_tonne", "Processing charge", 0],
    ["storage_per_tonne_per_day", "Storage charge per day", 0],
    ["mandi_rent_per_tonne", "Mandi place rent per tonne", 200],
    ["other_per_tonne", "Other charges", 0],
  ]) {
    const [val, err] = parseNonNegativeNumber(rawCh[k] ?? defVal, label, 100000);
    if (err) errors[`charges.${k}`] = err;
    charges[k] = val ?? defVal;
  }
  cleaned.charges = charges;

  const [loc, locErr] = validateOptionalGps(payload.location);
  if (locErr) errors.location = locErr;
  cleaned.location = loc;

  return { cleaned, errors };
}

function validateSlot(payload, facility) {
  const errors = {};
  const cleaned = {};

  const [slotDate, dErr] = parseIsoDate(payload.slot_date, "Slot date", true);
  if (dErr) errors.slot_date = dErr;
  cleaned.slot_date = slotDate;

  const startTime = cleanStr(payload.start_time, 10);
  const endTime = cleanStr(payload.end_time, 10);
  if (!TIME_REGEX.test(startTime)) errors.start_time = "Start time must use HH:MM (24-hour) format.";
  if (!TIME_REGEX.test(endTime)) errors.end_time = "End time must use HH:MM (24-hour) format.";
  if (TIME_REGEX.test(startTime) && TIME_REGEX.test(endTime) && endTime <= startTime) {
    errors.end_time = "End time must be after start time.";
  }
  cleaned.start_time = startTime;
  cleaned.end_time = endTime;

  const [maxCap, capErr] = parsePositiveNumber(payload.max_capacity_tonnes, "Slot capacity (tonnes)", 50000);
  if (capErr) errors.max_capacity_tonnes = capErr;
  const facTotal = Number(facility.total_capacity_tonnes || 0);
  if (maxCap !== null && facTotal > 0 && maxCap > facTotal) {
    errors.max_capacity_tonnes = `Slot capacity cannot exceed facility total capacity (${facTotal} t).`;
  }
  cleaned.max_capacity_tonnes = maxCap;

  if (payload.available_capacity_tonnes === null || payload.available_capacity_tonnes === undefined || payload.available_capacity_tonnes === "") {
    cleaned.available_capacity_tonnes = maxCap;
  } else {
    const [avCap, avErr] = parseNonNegativeNumber(payload.available_capacity_tonnes, "Available slot capacity", 50000);
    if (avErr) errors.available_capacity_tonnes = avErr;
    else if (maxCap !== null && avCap !== null && avCap > maxCap) {
      errors.available_capacity_tonnes = "Available slot capacity cannot exceed slot max capacity.";
    }
    cleaned.available_capacity_tonnes = avCap;
  }

  const facCrops = new Set(facility.accepted_crops || []);
  const reqCrops = cleanStrList(payload.accepted_crops, 20).map((c) => c.toLowerCase());
  if (reqCrops.length) {
    const invalid = reqCrops.filter((c) => !facCrops.has(c));
    if (invalid.length) errors.accepted_crops = `Facility does not accept: ${invalid.join(", ")}.`;
    cleaned.accepted_crops = reqCrops;
  } else {
    cleaned.accepted_crops = [...facCrops];
  }

  const status = cleanStr(payload.status || "open", 20).toLowerCase();
  cleaned.status = ["open", "full", "paused", "closed"].includes(status) ? status : "open";
  cleaned.notes = cleanStr(payload.notes, 240);
  cleaned.unit = "tonnes";

  return { cleaned, errors };
}

module.exports = {
  cleanStr,
  cleanStrList,
  isValidEmail,
  isValidPhone,
  parseNonNegativeNumber,
  parsePositiveNumber,
  parseIsoDate,
  validatePassword,
  validateRegistration,
  validateProfileUpdate,
  validateFarmerProfile,
  validateCropPayload,
  validateMangoVarietyPayload,
  validateCropRequest,
  validateFacility,
  validateSlot,
};
