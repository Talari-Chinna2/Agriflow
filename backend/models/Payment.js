/**
 * Payment model: tracks estimated vs confirmed logistics charges and crop settlement status.
 */

const mongoose = require("mongoose");

const paymentSchema = new mongoose.Schema(
  {
    payment_id: { type: String, required: true, unique: true, index: true },
    booking_id: { type: String, required: true, index: true },
    booking_ref_id: { type: mongoose.Schema.Types.ObjectId, ref: "Booking", default: null },
    transport_booking_id: { type: String, default: null },
    payer_uid: { type: String, required: true, index: true },
    payer_ref: { type: mongoose.Schema.Types.ObjectId, ref: "User", required: true },
    payee_uid: { type: String, default: null },
    payment_type: {
      type: String,
      enum: ["facility_charge", "transport_charge", "crop_settlement", "combined_logistics"],
      default: "combined_logistics",
    },
    currency: { type: String, default: "INR" },
    amount_inr: { type: Number, required: true, min: 0 },
    is_estimated: { type: Boolean, default: true },
    status: {
      type: String,
      enum: ["estimated", "pending", "paid", "refunded", "cancelled"],
      default: "estimated",
      index: true,
    },
    payment_method: { type: String, default: "manual_upi_bank" },
    reference_no: { type: String, default: "" },
    notes: { type: String, default: "" },
    paid_at: { type: String, default: null },
    is_simulated: { type: Boolean, default: false },
    created_at: { type: String, required: true },
    updated_at: { type: String, required: true },
  },
  { collection: "payments", versionKey: false }
);

module.exports = mongoose.model("Payment", paymentSchema);
