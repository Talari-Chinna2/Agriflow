/**
 * Centralized Express error & 404 handlers matching consistent JSON envelope.
 */

const { apiError } = require("../utils/helpers");

function notFoundHandler(req, res) {
  if (req.path.startsWith("/api/")) {
    return apiError(res, "API endpoint not found.", 404, "NOT_FOUND");
  }
  return apiError(res, "Requested resource was not found.", 404, "NOT_FOUND");
}

function errorHandler(err, req, res, next) {
  if (res.headersSent) return next(err);

  if (err && err.type === "entity.parse.failed") {
    return apiError(res, "Invalid JSON payload.", 400, "INVALID_JSON");
  }
  if (err && err.type === "entity.too.large") {
    return apiError(res, "Request payload too large.", 413, "PAYLOAD_TOO_LARGE");
  }
  if (err && err.code === 11000) {
    const field = Object.keys(err.keyPattern || {})[0] || "field";
    return apiError(res, `Duplicate value for ${field}.`, 409, "DUPLICATE_KEY");
  }
  if (err && err.name === "ValidationError") {
    const details = {};
    for (const [k, v] of Object.entries(err.errors || {})) {
      details[k] = v.message;
    }
    return apiError(res, "Validation failed.", 400, "VALIDATION_ERROR", details);
  }

  console.error("[MangoFlow API Error]", err);
  return apiError(res, "An unexpected server error occurred.", 500, "INTERNAL_ERROR");
}

module.exports = { notFoundHandler, errorHandler };
