/**
 * Audit logging service writing immutable trail entries to MongoDB.
 */

const AuditLog = require("../models/AuditLog");
const { generateId, utcNowIso } = require("../utils/helpers");

async function logAudit({ actorUid, actorRole, action, targetCollection, targetId, details }) {
  try {
    return await AuditLog.create({
      log_id: generateId("audit"),
      actor_uid: actorUid || "system",
      actor_role: actorRole || "system",
      action,
      target_collection: targetCollection || "",
      target_id: targetId || "",
      details: details || "",
      is_simulated: false,
      created_at: utcNowIso(),
    });
  } catch (err) {
    console.error("[AuditService]", err.message);
    return null;
  }
}

module.exports = { logAudit };
