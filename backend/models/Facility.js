const mongoose = require("mongoose");

const chargesSchema = new mongoose.Schema(
  {
    handling_per_tonne: { type: Number, default: 0, min: 0 },
    processing_per_tonne: { type: Number, default: 0, min: 0 },
    storage_per_tonne_per_day: { type: Number, default: 0, min: 0 },
    mandi_rent_per_tonne: { type: Number, default: 200, min: 0 },
    other_per_tonne: { type: Number, default: 0, min: 0 },
  },
  { _id: false }
);

const locationSchema = new mongoose.Schema(
  {
    lat: { type: Number, required: true },
    lng: { type: Number, required: true },
    source: { type: String, default: "manual" },
    label: { type: String, default: "" },
  },
  { _id: false }
);

const facilitySchema = new mongoose.Schema(
  {
    facility_id: { type: String, required: true, unique: true, index: true },
    owner_uid: { type: String, required: true, index: true },
    owner_ref: { type: mongoose.Schema.Types.ObjectId, ref: "User", required: true },
    name: { type: String, required: true },
    facility_type: {
      type: String,
      required: true,
      enum: ["processing_factory", "warehouse", "cold_storage", "procurement_centre"],
      index: true,
    },
    address: { type: String, default: "" },
    district: { type: String, default: "" },
    state: { type: String, default: "Andhra Pradesh" },
    contact_phone: { type: String, default: "" },
    contact_email: { type: String, default: "" },
    operating_hours: { type: String, default: "06:00 - 20:00" },
    handling_notes: { type: String, default: "" },
    accepted_grades: { type: [String], default: [] },
    accepted_crops: { type: [String], default: ["mango"], index: true },
    accepted_mango_varieties: { type: [String], default: [] },
    total_capacity_tonnes: { type: Number, default: 0, min: 0 },
    available_capacity_tonnes: { type: Number, default: 0, min: 0 },
    avg_waiting_time_mins: { type: Number, default: 45, min: 0 },
    unit: { type: String, default: "tonnes" },
    charges: { type: chargesSchema, default: () => ({}) },
    location: { type: locationSchema, default: null },
    verification_status: { type: String, enum: ["pending", "verified", "rejected"], default: "pending", index: true },
    verification_notes: { type: String, default: "" },
    verified_by: { type: String, default: null },
    verified_at: { type: String, default: null },
    is_active: { type: Boolean, default: false, index: true },
    average_rating: { type: Number, default: null },
    review_count: { type: Number, default: 0 },
    last_capacity_updated_at: { type: String, required: true },
    is_simulated: { type: Boolean, default: false },
    created_at: { type: String, required: true },
    updated_at: { type: String, required: true },
  },
  { collection: "facilities", versionKey: false }
);

facilitySchema.index({ verification_status: 1, is_active: 1, available_capacity_tonnes: -1 });

module.exports = mongoose.model("Facility", facilitySchema);
