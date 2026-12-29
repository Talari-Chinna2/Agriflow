/**
 * TrackingInfo model: 8-stage delivery tracking, GPS history & pickup/delivery proofs.
 */

const mongoose = require("mongoose");

const trackingHistorySchema = new mongoose.Schema(
  {
    status: { type: String, required: true },
    actor_uid: { type: String, required: true },
    note: { type: String, default: "" },
    timestamp: { type: String, required: true },
  },
  { _id: false }
);

const trackingInfoSchema = new mongoose.Schema(
  {
    delivery_id: { type: String, required: true, unique: true, index: true },
    transport_booking_id: { type: String, required: true, index: true },
    transportation_ref: { type: mongoose.Schema.Types.ObjectId, ref: "Transportation", required: true },
    booking_id: { type: String, required: true, index: true },
    booking_ref_id: { type: mongoose.Schema.Types.ObjectId, ref: "Booking", required: true },
    booking_ref: { type: String, default: "" },
    farmer_id: { type: String, required: true, index: true },
    facility_id: { type: String, required: true },
    facility_name: { type: String, default: "" },
    facility_owner_uid: { type: String, required: true, index: true },
    transporter_id: { type: String, required: true },
    transporter_user_id: { type: String, required: true, index: true },
    driver_uid: { type: String, default: null, index: true },
    vehicle_registration: { type: String, default: "" },
    crop_id: { type: String, default: "" },
    variety: { type: String, default: "" },
    load_tonnes: { type: Number, required: true, min: 0.1 },
    current_status: { type: String, required: true, index: true },
    stage_index: { type: Number, default: 0, min: 0, max: 7 },
    eta_minutes: { type: Number, default: 45 },
    gps_sharing_enabled: { type: Boolean, default: false },
    current_location: { type: mongoose.Schema.Types.Mixed, default: null },
    pickup_proof: { type: mongoose.Schema.Types.Mixed, default: null },
    delivery_proof: { type: mongoose.Schema.Types.Mixed, default: null },
    picked_up_at: { type: String, default: null },
    delivered_at: { type: String, default: null },
    cancellation_reason: { type: String, default: null },
    status_history: { type: [trackingHistorySchema], default: [] },
    is_simulated: { type: Boolean, default: false },
    created_at: { type: String, required: true },
    updated_at: { type: String, required: true },
  },
  { collection: "tracking_info", versionKey: false }
);

module.exports = mongoose.model("TrackingInfo", trackingInfoSchema);
