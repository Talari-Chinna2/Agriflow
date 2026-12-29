/**
 * Shared helpers: IDs, UTC ISO timestamps, API response envelopes, role aliases & user sanitizer.
 */

const crypto = require("crypto");

const FACILITY_TYPES = [
  "processing_factory",
  "warehouse",
  "cold_storage",
  "procurement_centre",
];

const SUPPORTED_LANGUAGES = ["en", "te"];

const SELF_REGISTER_ROLES = [
  "farmer",
  "facility_operator",
  "transporter",
  "driver",
];

const ALL_ROLES = [
  "farmer",
  "facility_operator",
  "transporter",
  "driver",
  "admin",
];

const ROLE_ALIASES = {
  facility_owner: "facility_operator",
  transport_provider: "transporter",
};

const ROLE_DASHBOARD_PATHS = {
  farmer: "/dashboards/farmer.html",
  facility_operator: "/dashboards/facility.html",
  transporter: "/dashboards/transporter.html",
  driver: "/dashboards/transporter.html",
  admin: "/dashboards/admin.html",
};

function normalizeRole(role) {
  const r = String(role || "").trim().toLowerCase();
  return ROLE_ALIASES[r] || r;
}

function utcNowIso() {
  return new Date().toISOString();
}

function generateId(prefix = "") {
  const token = crypto.randomBytes(8).toString("hex");
  return prefix ? `${prefix}_${token}` : token;
}

function makeBookingRef() {
  const d = new Date();
  const ym = `${String(d.getUTCFullYear()).slice(2)}${String(d.getUTCMonth() + 1).padStart(2, "0")}`;
  return `MF-BK-${ym}-${crypto.randomBytes(3).toString("hex").toUpperCase().slice(0, 5)}`;
}

function apiSuccess(res, data = {}, message = "OK", statusCode = 200, meta = null) {
  const payload = {
    success: true,
    message,
    data: data ?? {},
  };
  if (meta) payload.meta = meta;
  return res.status(statusCode).json(payload);
}

function apiError(res, message, statusCode = 400, code = "BAD_REQUEST", details = null) {
  const error = { code, message };
  if (details !== null && details !== undefined) error.details = details;
  return res.status(statusCode).json({ success: false, error });
}

function sanitizeUser(userDoc) {
  if (!userDoc) return null;
  const obj = typeof userDoc.toObject === "function" ? userDoc.toObject({ virtuals: false }) : { ...userDoc };
  delete obj.password_hash;
  delete obj.password;
  delete obj.internal_notes;
  delete obj.__v;
  return obj;
}

function cleanDoc(doc) {
  if (!doc) return null;
  const obj = typeof doc.toObject === "function" ? doc.toObject({ virtuals: false }) : { ...doc };
  delete obj.__v;
  return obj;
}

function getDashboardPathForRole(role) {
  return ROLE_DASHBOARD_PATHS[normalizeRole(role)] || "/login.html";
}

module.exports = {
  FACILITY_TYPES,
  SUPPORTED_LANGUAGES,
  SELF_REGISTER_ROLES,
  ALL_ROLES,
  ROLE_DASHBOARD_PATHS,
  normalizeRole,
  utcNowIso,
  generateId,
  makeBookingRef,
  apiSuccess,
  apiError,
  sanitizeUser,
  cleanDoc,
  getDashboardPathForRole,
};
