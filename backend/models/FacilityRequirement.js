const mongoose = require("mongoose");

const facilityRequirementSchema = new mongoose.Schema(
  {
    requirement_id: { type: String, required: true, unique: true, index: true },
    facility_id: { type: String, required: true, index: true },
    facility_ref: { type: mongoose.Schema.Types.ObjectId, ref: "Facility", required: true },
    facility_name: { type: String, default: "" },
    owner_uid: { type: String, required: true, index: true },
    owner_ref: { type: mongoose.Schema.Types.ObjectId, ref: "User", required: true },
    crop_id: { type: String, required: true, index: true },
    variety: { type: String, default: "" },
    required_quantity_tonnes: { type: Number, required: true, min: 0.1 },
    accepted_grades: { type: [String], default: [] },
    expected_price_min_per_tonne: { type: Number, default: 0, min: 0 },
    expected_price_max_per_tonne: { type: Number, default: 0, min: 0 },
    delivery_by_date: { type: String, required: true },
    notes: { type: String, default: "" },
    status: { type: String, enum: ["open", "fulfilled", "closed"], default: "open", index: true },
    is_simulated: { type: Boolean, default: false },
    created_at: { type: String, required: true },
    updated_at: { type: String, required: true },
  },
  { collection: "facility_requirements", versionKey: false }
);

module.exports = mongoose.model("FacilityRequirement", facilityRequirementSchema);
