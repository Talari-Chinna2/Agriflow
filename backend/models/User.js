const mongoose = require("mongoose");

const userSchema = new mongoose.Schema(
  {
    uid: { type: String, required: true, unique: true, index: true },
    email: { type: String, required: true, unique: true, lowercase: true, trim: true, index: true },
    password_hash: { type: String, required: true },
    display_name: { type: String, required: true, trim: true },
    phone: { type: String, default: "", trim: true },
    role: {
      type: String,
      required: true,
      enum: ["admin", "farmer", "facility_operator", "transporter", "driver"],
      index: true,
    },
    preferred_language: { type: String, enum: ["en", "te"], default: "en" },
    village: { type: String, default: "" },
    district: { type: String, default: "" },
    state: { type: String, default: "Andhra Pradesh" },
    license_number: { type: String, default: "" },
    assigned_vehicle_ref: { type: mongoose.Schema.Types.ObjectId, ref: "Vehicle", default: null },
    status: { type: String, enum: ["active", "suspended", "deactivated"], default: "active", index: true },
    is_verified: { type: Boolean, default: false },
    token_version: { type: Number, default: 0 },
    fcm_token: { type: String, default: null },
    is_simulated: { type: Boolean, default: false },
    created_at: { type: String, required: true },
    updated_at: { type: String, required: true },
  },
  { collection: "users", versionKey: false }
);

module.exports = mongoose.model("User", userSchema);
