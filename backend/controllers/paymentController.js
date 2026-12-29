/**
 * Payments Controller (MongoDB Payments collection tracking estimated/confirmed charges & settlements).
 */

const Booking = require("../models/Booking");
const Payment = require("../models/Payment");
const { logAudit } = require("../services/auditService");
const { apiError, apiSuccess, generateId, utcNowIso } = require("../utils/helpers");
const { cleanStr, parseNonNegativeNumber } = require("../utils/validators");

async function listPayments(req, res, next) {
  try {
    const user = req.currentUser;
    const filter = {};
    if (user.role !== "admin") {
      filter.$or = [{ payer_uid: user.uid }, { payee_uid: user.uid }];
    }
    if (req.query.booking_id) filter.booking_id = cleanStr(req.query.booking_id, 60);
    const payments = await Payment.find(filter).sort({ created_at: -1 }).limit(300).lean();
    return apiSuccess(res, { payments, count: payments.length });
  } catch (err) {
    return next(err);
  }
}

async function createPayment(req, res, next) {
  try {
    const bk = await Booking.findOne({ booking_id: cleanStr(req.body?.booking_id, 60) }).lean();
    if (!bk) return apiError(res, "Booking not found.", 404, "NOT_FOUND");
    if (req.currentUser.role !== "admin" && bk.farmer_id !== req.currentUser.uid) return apiError(res, "Access denied.", 403, "FORBIDDEN");

    const [amount, err] = parseNonNegativeNumber(req.body?.amount_inr, "Amount (INR)", 50000000);
    if (err) return apiError(res, err, 400, "VALIDATION_ERROR");

    const now = utcNowIso();
    const doc = await Payment.create({
      payment_id: generateId("pay"),
      booking_id: bk.booking_id,
      booking_ref_id: bk._id,
      transport_booking_id: cleanStr(req.body?.transport_booking_id, 60) || null,
      payer_uid: req.currentUser.uid,
      payer_ref: req.currentUser._id,
      payee_uid: cleanStr(req.body?.payee_uid, 60) || bk.facility_owner_uid,
      payment_type: cleanStr(req.body?.payment_type || "combined_logistics", 40),
      amount_inr: amount,
      is_estimated: Boolean(req.body?.is_estimated ?? false),
      status: req.body?.status === "paid" ? "paid" : "pending",
      payment_method: cleanStr(req.body?.payment_method || "manual_upi_bank", 40),
      reference_no: cleanStr(req.body?.reference_no, 80),
      notes: cleanStr(req.body?.notes, 240),
      paid_at: req.body?.status === "paid" ? now : null,
      created_at: now,
      updated_at: now,
    });
    await logAudit({ actorUid: req.currentUser.uid, actorRole: req.currentUser.role, action: "PAYMENT_RECORDED", targetCollection: "payments", targetId: doc.payment_id, details: `Recorded ₹${amount} (${doc.status}) for ${bk.booking_ref}.` });
    return apiSuccess(res, { payment: doc.toObject() }, "Payment record created.", 201);
  } catch (err) {
    return next(err);
  }
}

async function updatePaymentStatus(req, res, next) {
  try {
    const pay = await Payment.findOne({ payment_id: req.params.payment_id }).lean();
    if (!pay) return apiError(res, "Payment not found.", 404, "NOT_FOUND");
    if (req.currentUser.role !== "admin" && ![pay.payer_uid, pay.payee_uid].includes(req.currentUser.uid)) {
      return apiError(res, "Access denied.", 403, "FORBIDDEN");
    }
    const status = cleanStr(req.body?.status, 20).toLowerCase();
    if (!["estimated", "pending", "paid", "refunded", "cancelled"].includes(status)) {
      return apiError(res, "Invalid payment status.", 400, "INVALID_STATUS");
    }
    const now = utcNowIso();
    const updated = await Payment.findOneAndUpdate(
      { payment_id: pay.payment_id },
      { $set: { status, is_estimated: status === "estimated", paid_at: status === "paid" ? now : pay.paid_at, reference_no: cleanStr(req.body?.reference_no, 80) || pay.reference_no, updated_at: now } },
      { new: true }
    ).lean();
    return apiSuccess(res, { payment: updated }, `Payment updated to ${status}.`);
  } catch (err) {
    return next(err);
  }
}

module.exports = { listPayments, createPayment, updatePaymentStatus };
