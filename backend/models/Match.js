const mongoose = require("mongoose");

const matchSchema = new mongoose.Schema(
  {
    match_id: { type: String, required: true, unique: true, index: true },
    direction: { type: String, default: "facility_to_farmer" },
    requirement_id: { type: String, required: true, index: true },
    requirement_ref: { type: mongoose.Schema.Types.ObjectId, ref: "FacilityRequirement", default: null },
    facility_id: { type: String, required: true, index: true },
    facility_ref: { type: mongoose.Schema.Types.ObjectId, ref: "Facility", default: null },
    facility_name: { type: String, default: "" },
    facility_owner_uid: { type: String, required: true, index: true },
    facility_verified: { type: Boolean, default: false },
    request_id: { type: String, required: true, index: true },
    request_ref: { type: mongoose.Schema.Types.ObjectId, ref: "CropRequest", default: null },
    farmer_id: { type: String, required: true, index: true },
    farmer_name: { type: String, default: "" },
    crop_id: { type: String, required: true },
    variety: { type: String, default: "" },
    offered_quantity_tonnes: { type: Number, required: true, min: 0.1 },
    offered_price_per_tonne: { type: Number, required: true, min: 0 },
    notes: { type: String, default: "" },
    status: { type: String, enum: ["offer_sent", "accepted", "rejected", "expired"], default: "offer_sent", index: true },
    is_binding: { type: Boolean, default: false },
    is_simulated: { type: Boolean, default: false },
    created_at: { type: String, required: true },
    updated_at: { type: String, required: true },
  },
  { collection: "matches", versionKey: false }
);

module.exports = mongoose.model("Match", matchSchema);
