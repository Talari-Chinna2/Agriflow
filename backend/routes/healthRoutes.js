const express = require("express");
const mongoose = require("mongoose");
const { getDbTarget, supportsTransactions } = require("../config/db");
const { apiSuccess, FACILITY_TYPES, SELF_REGISTER_ROLES, SUPPORTED_LANGUAGES, utcNowIso } = require("../utils/helpers");

const router = express.Router();

router.get("/health", (req, res) => {
  const ready = mongoose.connection.readyState === 1;
  return apiSuccess(res, {
    service: "AgriFlow",
    tagline: "From Farm to Facility, Smarter and Faster.",
    version: "2.0.0-mongodb",
    current_phase: 6,
    status: ready ? "healthy" : "degraded",
    data_mode: "mongodb",
    auth_mode: "jwt",
    is_simulated: false,
    mongodb: {
      connected: ready,
      database: mongoose.connection.name,
      target: getDbTarget(),
      transactions_supported: supportsTransactions(),
    },
    realtime: "socket.io",
    timestamp: utcNowIso(),
  }, "AgriFlow API (Node.js + Express + MongoDB) is running.");
});

router.get("/config/public", (req, res) => {
  const mapsKey = (process.env.GOOGLE_MAPS_API_KEY || "").trim();
  return apiSuccess(res, {
    app_name: "AgriFlow",
    tagline: "From Farm to Facility, Smarter and Faster.",
    version: "2.0.0-mongodb",
    current_phase: 6,
    data_mode: "mongodb",
    auth_mode: "jwt",
    is_simulated: false,
    realtime_enabled: true,
    google_maps_configured: Boolean(mapsKey),
    google_maps_api_key: mapsKey || null,
    supported_languages: SUPPORTED_LANGUAGES,
    self_register_roles: SELF_REGISTER_ROLES,
    facility_types: FACILITY_TYPES,
  }, "Public configuration loaded.");
});

module.exports = router;
