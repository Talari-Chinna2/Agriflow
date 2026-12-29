/**
 * FacilityCapacity model: stores publishable delivery slots AND capacity ledger history.
 * Collection name: facility_slots (keeps exact API parity with existing dashboards).
 */

const mongoose = require("mongoose");

const facilityCapacitySchema = new mongoose.Schema(
  {
    slot_id: { type: String, required: true, unique: true, index: true },
    facility_id: { type: String, required: true, index: true },
    facility_ref: { type: mongoose.Schema.Types.ObjectId, ref: "Facility", required: true },
    slot_date: { type: String, required: true, index: true },
    start_time: { type: String, required: true },
    end_time: { type: String, required: true },
    max_capacity_tonnes: { type: Number, required: true, min: 0.1 },
    available_capacity_tonnes: { type: Number, required: true, min: 0 },
    reserved_capacity_tonnes: { type: Number, default: 0, min: 0 },
    accepted_crops: { type: [String], default: [] },
    status: { type: String, enum: ["open", "full", "paused", "closed"], default: "open", index: true },
    notes: { type: String, default: "" },
    unit: { type: String, default: "tonnes" },
    is_simulated: { type: Boolean, default: false },
    created_at: { type: String, required: true },
    updated_at: { type: String, required: true },
  },
  { collection: "facility_capacities", versionKey: false }
);

facilityCapacitySchema.index({ facility_id: 1, slot_date: 1, start_time: 1 });

module.exports = mongoose.model("FacilityCapacity", facilityCapacitySchema);
