const mongoose = require("mongoose");

const statusHistorySchema = new mongoose.Schema(
  {
    status: { type: String, required: true },
    actor_uid: { type: String, required: true },
    note: { type: String, default: "" },
    timestamp: { type: String, required: true },
  },
  { _id: false }
);

const bookingSchema = new mongoose.Schema(
  {
    booking_id: { type: String, required: true, unique: true, index: true },
    booking_ref: { type: String, required: true, unique: true, index: true },
    request_id: { type: String, required: true, index: true },
    parent_request_id: { type: String, default: null },
    request_ref: { type: mongoose.Schema.Types.ObjectId, ref: "CropRequest", default: null },
    is_split_child: { type: Boolean, default: false },
    split_group_id: { type: String, default: null, index: true },
    farmer_id: { type: String, required: true, index: true },
    farmer_user_ref: { type: mongoose.Schema.Types.ObjectId, ref: "User", required: true },
    farmer_name: { type: String, default: "" },
    facility_id: { type: String, required: true, index: true },
    facility_ref: { type: mongoose.Schema.Types.ObjectId, ref: "Facility", required: true },
    facility_name: { type: String, default: "" },
    facility_owner_uid: { type: String, required: true, index: true },
    facility_verified: { type: Boolean, default: false },
    slot_id: { type: String, required: true },
    slot_ref: { type: mongoose.Schema.Types.ObjectId, ref: "FacilityCapacity", default: null },
    slot_date: { type: String, default: "" },
    slot_time: { type: String, default: "" },
    crop_id: { type: String, required: true },
    variety: { type: String, default: "" },
    quantity_tonnes: { type: Number, required: true, min: 0.1 },
    unit: { type: String, default: "tonnes" },
    pickup_address: { type: String, default: "" },
    pickup_location: { type: mongoose.Schema.Types.Mixed, default: null },
    destination_address: { type: String, default: "" },
    destination_location: { type: mongoose.Schema.Types.Mixed, default: null },
    distance: { type: mongoose.Schema.Types.Mixed, default: null },
    cost_estimate: { type: mongoose.Schema.Types.Mixed, default: null },
    status: {
      type: String,
      enum: ["pending_confirmation", "confirmed", "rejected", "alternative_proposed", "cancelled", "expired", "completed"],
      default: "pending_confirmation",
      index: true,
    },
    hold_expires_at: { type: String, default: null },
    capacity_reserved: { type: Boolean, default: true },
    capacity_released: { type: Boolean, default: false },
    proposed_slot: { type: mongoose.Schema.Types.Mixed, default: null },
    recalculation_proposal: { type: mongoose.Schema.Types.Mixed, default: null },
    rejection_reason: { type: String, default: "" },
    cancellation_reason: { type: String, default: "" },
    notes: { type: String, default: "" },
    status_history: { type: [statusHistorySchema], default: [] },
    is_simulated: { type: Boolean, default: false },
    created_at: { type: String, required: true },
    updated_at: { type: String, required: true },
  },
  { collection: "bookings", versionKey: false }
);

bookingSchema.index({ facility_id: 1, status: 1, slot_date: 1 });

module.exports = mongoose.model("Booking", bookingSchema);
