const mongoose = require("mongoose");

const notificationSchema = new mongoose.Schema(
  {
    notification_id: { type: String, required: true, unique: true, index: true },
    recipient_uid: { type: String, required: true, index: true },
    recipient_ref: { type: mongoose.Schema.Types.ObjectId, ref: "User", default: null },
    title: { type: String, required: true },
    message: { type: String, required: true },
    category: { type: String, default: "general" },
    link_section: { type: String, default: "overview" },
    meta: { type: mongoose.Schema.Types.Mixed, default: {} },
    is_read: { type: Boolean, default: false, index: true },
    is_simulated: { type: Boolean, default: false },
    created_at: { type: String, required: true },
  },
  { collection: "notifications", versionKey: false }
);

notificationSchema.index({ recipient_uid: 1, is_read: 1, created_at: -1 });

module.exports = mongoose.model("Notification", notificationSchema);
