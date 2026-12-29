/**
 * Transportation model: transport bookings explicitly linked to facility bookings.
 */

const mongoose = require("mongoose");

const transportationSchema = new mongoose.Schema(
  {
    transport_booking_id: { type: String, required: true, unique: true, index: true },
    booking_id: { type: String, required: true, index: true },
    booking_ref_id: { type: mongoose.Schema.Types.ObjectId, ref: "Booking", required: true },
    booking_ref: { type: String, required: true },
    farmer_id: { type: String, required: true, index: true },
    farmer_ref: { type: mongoose.Schema.Types.ObjectId, ref: "User", required: true },
    facility_id: { type: String, required: true },
    facility_ref: { type: mongoose.Schema.Types.ObjectId, ref: "Facility", required: true },
    facility_name: { type: String, default: "" },
    transporter_id: { type: String, required: true },
    vehicle_ref: { type: mongoose.Schema.Types.ObjectId, ref: "Vehicle", required: true },
    transporter_user_id: { type: String, required: true, index: true },
    driver_uid: { type: String, default: null, index: true },
    company_name: { type: String, default: "" },
    vehicle_type: { type: String, default: "" },
    vehicle_registration: { type: String, default: "" },
    load_tonnes: { type: Number, required: true, min: 0.1 },
    pickup_address: { type: String, default: "" },
    pickup_location: { type: mongoose.Schema.Types.Mixed, default: null },
    destination_address: { type: String, default: "" },
    destination_location: { type: mongoose.Schema.Types.Mixed, default: null },
    distance: { type: mongoose.Schema.Types.Mixed, default: null },
    estimated_charge_inr: { type: Number, default: 0, min: 0 },
    delivery_id: { type: String, required: true },
    status: {
      type: String,
      enum: ["requested", "accepted", "rejected", "cancelled", "completed"],
      default: "requested",
      index: true,
    },
    cancellation_reason: { type: String, default: "" },
    notes: { type: String, default: "" },
    is_simulated: { type: Boolean, default: false },
    created_at: { type: String, required: true },
    updated_at: { type: String, required: true },
  },
  { collection: "transportations", versionKey: false }
);

module.exports = mongoose.model("Transportation", transportationSchema);
