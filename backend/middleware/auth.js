/**
 * JWT authentication & Role-Based Access Control middleware (replaces Firebase Auth & Rules).
 */

const jwt = require("jsonwebtoken");
const User = require("../models/User");
const { apiError, normalizeRole, sanitizeUser } = require("../utils/helpers");

function getJwtSecret() {
  const secret = (process.env.JWT_SECRET || "").trim();
  if (!secret) {
    if (process.env.NODE_ENV === "production") {
      throw new Error("JWT_SECRET must be set in production.");
    }
    return "mangoflow-dev-fallback-secret-set-jwt-secret-in-env";
  }
  return secret;
}

function signToken(user) {
  return jwt.sign(
    {
      sub: user.uid,
      mongoId: String(user._id),
      email: user.email,
      role: user.role,
      tv: user.token_version || 0,
    },
    getJwtSecret(),
    { expiresIn: process.env.JWT_EXPIRES_IN || "24h", issuer: "mangoflow-api" }
  );
}

function extractBearerToken(req) {
  const header = (req.headers.authorization || "").trim();
  if (!header) return null;
  const [scheme, token] = header.split(" ");
  if (!scheme || scheme.toLowerCase() !== "bearer" || !token) return null;
  return token.trim();
}

function verifyTokenString(token) {
  return jwt.verify(token, getJwtSecret(), { issuer: "mangoflow-api" });
}

async function requireAuth(req, res, next) {
  try {
    const token = extractBearerToken(req);
    if (!token) {
      return apiError(res, "Authentication token is required. Please sign in.", 401, "AUTH_REQUIRED");
    }

    let decoded;
    try {
      decoded = verifyTokenString(token);
    } catch (err) {
      return apiError(res, `Invalid or expired authentication token: ${err.message}`, 401, "INVALID_TOKEN");
    }

    const user = await User.findOne({ uid: decoded.sub });
    if (!user) {
      return apiError(res, "User account not found.", 401, "USER_NOT_FOUND");
    }
    if ((user.token_version || 0) !== (decoded.tv || 0)) {
      return apiError(res, "Session has been revoked. Please sign in again.", 401, "TOKEN_REVOKED");
    }
    if (["suspended", "deactivated"].includes(user.status)) {
      return apiError(res, "Your account has been suspended or deactivated. Contact MangoFlow support.", 403, "ACCOUNT_DISABLED");
    }

    req.authClaims = decoded;
    req.currentUser = user;
    req.safeUser = sanitizeUser(user);
    return next();
  } catch (err) {
    return next(err);
  }
}

function requireRoles(...allowedRoles) {
  const normalizedAllowed = allowedRoles.map(normalizeRole);
  return [
    requireAuth,
    (req, res, next) => {
      const role = normalizeRole(req.currentUser?.role);
      if (!normalizedAllowed.includes(role)) {
        return apiError(
          res,
          `Access denied. Required role: ${normalizedAllowed.join(", ")}.`,
          403,
          "FORBIDDEN_ROLE"
        );
      }
      return next();
    },
  ];
}

module.exports = {
  signToken,
  extractBearerToken,
  verifyTokenString,
  requireAuth,
  requireRoles,
};
