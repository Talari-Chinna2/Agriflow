const mongoose = require("mongoose");

const auditLogSchema = new mongoose.Schema(
  {
    log_id: { type: String, required: true, unique: true, index: true },
    actor_uid: { type: String, required: true, index: true },
    actor_role: { type: String, default: "system" },
    action: { type: String, required: true, index: true },
    target_collection: { type: String, default: "" },
    target_id: { type: String, default: "" },
    details: { type: String, default: "" },
    is_simulated: { type: Boolean, default: false },
    created_at: { type: String, required: true, index: true },
  },
  { collection: "audit_logs", versionKey: false }
);

auditLogSchema.index({ actor_uid: 1, created_at: -1 });

module.exports = mongoose.model("AuditLog", auditLogSchema);
