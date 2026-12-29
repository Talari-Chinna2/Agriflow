const mongoose = require("mongoose");

const cropSchema = new mongoose.Schema(
  {
    crop_id: { type: String, required: true, unique: true, index: true },
    name: { type: String, required: true },
    name_te: { type: String, default: "" },
    category: { type: String, default: "Other" },
    is_primary: { type: Boolean, default: false },
    unit: { type: String, default: "tonnes" },
    handling_requirements: { type: String, default: "" },
    storage_requirements: { type: String, default: "" },
    temperature_range_c: { type: String, default: "" },
    quality_grades: { type: [String], default: [] },
    compatible_facility_types: { type: [String], default: [] },
    shelf_life_days_min: { type: Number, default: 5 },
    shelf_life_days_max: { type: Number, default: 14 },
    is_active: { type: Boolean, default: true, index: true },
    is_simulated: { type: Boolean, default: false },
    created_at: { type: String, required: true },
    updated_at: { type: String, required: true },
  },
  { collection: "crops", versionKey: false }
);

module.exports = mongoose.model("Crop", cropSchema);
