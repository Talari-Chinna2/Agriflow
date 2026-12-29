const mongoose = require("mongoose");

const cropRequestSchema = new mongoose.Schema(
  {
    request_id: { type: String, required: true, unique: true, index: true },
    farmer_id: { type: String, required: true, index: true },
    farmer_ref: { type: mongoose.Schema.Types.ObjectId, ref: "Farmer", default: null },
    user_ref: { type: mongoose.Schema.Types.ObjectId, ref: "User", required: true },
    farmer_name: { type: String, default: "" },
    crop_id: { type: String, required: true, index: true },
    variety: { type: String, default: "" },
    quantity_tonnes: { type: Number, required: true, min: 0.1 },
    remaining_quantity_tonnes: { type: Number, required: true, min: 0 },
    unit: { type: String, default: "tonnes" },
    harvest_date: { type: String, required: true },
    expected_delivery_date: { type: String, required: true },
    quality_grade: { type: String, default: "Grade A" },
    ripeness: { type: String, default: null },
    crop_condition: { type: String, default: "Good" },
    expected_shelf_life_days: { type: Number, default: 8 },
    urgency: { type: mongoose.Schema.Types.Mixed, default: {} },
    season_info: { type: mongoose.Schema.Types.Mixed, default: null },
    processing_requirements: { type: String, default: "" },
    storage_requirements: { type: String, default: "" },
    preferred_facility_types: { type: [String], default: [] },
    pickup_address: { type: String, default: "" },
    location: { type: mongoose.Schema.Types.Mixed, default: null },
    notes: { type: String, default: "" },
    split_group_id: { type: String, default: null },
    status: {
      type: String,
      enum: ["open", "split_pending", "booked", "completed", "cancelled"],
      default: "open",
      index: true,
    },
    is_simulated: { type: Boolean, default: false },
    created_at: { type: String, required: true },
    updated_at: { type: String, required: true },
  },
  { collection: "crop_requests", versionKey: false }
);

cropRequestSchema.index({ farmer_id: 1, status: 1, created_at: -1 });

module.exports = mongoose.model("CropRequest", cropRequestSchema);
