const mongoose = require("mongoose");

const mangoVarietySchema = new mongoose.Schema(
  {
    variety_id: { type: String, required: true, unique: true, index: true },
    name: { type: String, required: true },
    name_te: { type: String, default: "" },
    usage: { type: String, default: "Fresh & Processing" },
    processing_requirements: { type: String, default: "" },
    storage_requirements: { type: String, default: "" },
    peak_months: { type: String, default: "May–Jun" },
    shelf_life_days_min: { type: Number, default: 5 },
    shelf_life_days_max: { type: Number, default: 10 },
    is_active: { type: Boolean, default: true, index: true },
    is_simulated: { type: Boolean, default: false },
    created_at: { type: String, required: true },
    updated_at: { type: String, required: true },
  },
  { collection: "mango_varieties", versionKey: false }
);

module.exports = mongoose.model("MangoVariety", mangoVarietySchema);
