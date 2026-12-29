const mongoose = require("mongoose");

const complaintSchema = new mongoose.Schema(
  {
    complaint_id: { type: String, required: true, unique: true, index: true },
    reporter_uid: { type: String, required: true, index: true },
    reporter_ref: { type: mongoose.Schema.Types.ObjectId, ref: "User", default: null },
    reporter_name: { type: String, default: "" },
    reporter_role: { type: String, default: "" },
    category: { type: String, default: "general" },
    reference_id: { type: String, default: "" },
    subject: { type: String, required: true },
    description: { type: String, required: true },
    status: { type: String, enum: ["open", "in_review", "resolved", "dismissed"], default: "open", index: true },
    admin_notes: { type: String, default: "" },
    resolved_by: { type: String, default: null },
    is_simulated: { type: Boolean, default: false },
    created_at: { type: String, required: true },
    updated_at: { type: String, required: true },
  },
  { collection: "complaints", versionKey: false }
);

module.exports = mongoose.model("Complaint", complaintSchema);
