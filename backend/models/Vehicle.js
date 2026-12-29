/**
 * Vehicle model (stores transporters & registered vehicles).
 */

const mongoose = require("mongoose");

const vehicleSchema = new mongoose.Schema(
  {
    transporter_id: { type: String, required: true, unique: true, index: true },
    user_id: { type: String, required: true, index: true },
    owner_ref: { type: mongoose.Schema.Types.ObjectId, ref: "User", required: true },
    driver_ref: { type: mongoose.Schema.Types.ObjectId, ref: "User", default: null },
    driver_uid: { type: String, default: null },
    company_name: { type: String, required: true },
    owner_name: { type: String, default: "" },
    phone: { type: String, default: "" },
    vehicle_type: { type: String, default: "Mini Truck" },
    vehicle_registration: { type: String, default: "", index: true },
    carrying_capacity_tonnes: { type: Number, default: 0, min: 0 },
    service_areas: { type: [String], default: [] },
    base_charge_inr: { type: Number, default: 600, min: 0 },
    rate_per_km: { type: Number, default: 20, min: 0 },
    rate_per_tonne_per_km: { type: Number, default: 15, min: 0 },
    verification_status: { type: String, enum: ["pending", "verified", "rejected"], default: "pending", index: true },
    verified_by: { type: String, default: null },
    verified_at: { type: String, default: null },
    is_available: { type: Boolean, default: true, index: true },
    gps_sharing_enabled: { type: Boolean, default: false },
    current_location: { type: mongoose.Schema.Types.Mixed, default: null },
    average_rating: { type: Number, default: null },
    review_count: { type: Number, default: 0 },
    is_simulated: { type: Boolean, default: false },
    created_at: { type: String, required: true },
    updated_at: { type: String, required: true },
  },
  { collection: "vehicles", versionKey: false }
);

module.exports = mongoose.model("Vehicle", vehicleSchema);
