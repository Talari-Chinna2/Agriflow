const mongoose = require("mongoose");

const locationSchema = new mongoose.Schema(
  {
    lat: { type: Number, required: true },
    lng: { type: Number, required: true },
    source: { type: String, default: "manual" },
    label: { type: String, default: "" },
  },
  { _id: false }
);

const farmerSchema = new mongoose.Schema(
  {
    farmer_id: { type: String, required: true, unique: true, index: true },
    user_id: { type: String, required: true, unique: true, index: true },
    user_ref: { type: mongoose.Schema.Types.ObjectId, ref: "User", required: true },
    full_name: { type: String, required: true },
    mobile_number: { type: String, required: true },
    village: { type: String, default: "" },
    district: { type: String, default: "" },
    state: { type: String, default: "Andhra Pradesh" },
    farm_name: { type: String, default: "" },
    farm_area_acres: { type: Number, default: null },
    farm_notes: { type: String, default: "" },
    primary_crop: { type: String, default: "mango" },
    primary_varieties: { type: [String], default: [] },
    location: { type: locationSchema, default: null },
    is_simulated: { type: Boolean, default: false },
    created_at: { type: String, required: true },
    updated_at: { type: String, required: true },
  },
  { collection: "farmers", versionKey: false }
);

module.exports = mongoose.model("Farmer", farmerSchema);
