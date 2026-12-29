const Booking = require("../models/Booking");
const Facility = require("../models/Facility");
const Payment = require("../models/Payment");
const TrackingInfo = require("../models/TrackingInfo");
const Transportation = require("../models/Transportation");
const User = require("../models/User");
const Vehicle = require("../models/Vehicle");
const { logAudit } = require("../services/auditService");
const { validateOptionalGps } = require("../services/domainService");
const { computeRoadDistance } = require("../services/matchingService");
const { createNotification } = require("../services/notificationService");
const { emitToDelivery, emitToUser } = require("../services/realtimeService");
const { saveBase64Proof } = require("../services/storageService");
const { apiError, apiSuccess, generateId, utcNowIso } = require("../utils/helpers");
const { cleanStr, cleanStrList, isValidPhone, parseNonNegativeNumber, parsePositiveNumber } = require("../utils/validators");

const DELIVERY_STAGES = [
  "Transport Requested",
  "Transporter Assigned",
  "Vehicle Approaching Pickup",
  "Crop Picked Up",
  "In Transit",
  "Arrived at Facility",
  "Unloading / Weighing",
  "Delivery Completed",
];

function estimateTripCharge(vehicle, distanceKm) {
  return Math.round((Number(vehicle.base_charge_inr || 600) + distanceKm * Number(vehicle.rate_per_km || 20)) * 100) / 100;
}

async function listTransporters(req, res, next) {
  try {
    const user = req.currentUser;
    const mine = String(req.query.mine || "false").toLowerCase() === "true";
    const filter = {};
    if (user.role === "transporter" && mine) filter.user_id = user.uid;
    else if (user.role === "driver" && mine) filter.driver_uid = user.uid;
    else if (user.role !== "admin") {
      filter.verification_status = "verified";
      filter.is_available = true;
    }

    let items = await Vehicle.find(filter).limit(200).lean();
    if (req.query.min_capacity) {
      const mc = Number(req.query.min_capacity);
      if (Number.isFinite(mc)) items = items.filter((t) => Number(t.carrying_capacity_tonnes || 0) >= mc);
    }
    if (req.query.service_area) {
      const a = String(req.query.service_area).toLowerCase();
      items = items.filter((t) => (t.service_areas || []).some((s) => s.toLowerCase().includes(a)));
    }
    if (req.query.vehicle_type) {
      const vt = String(req.query.vehicle_type).toLowerCase();
      items = items.filter((t) => String(t.vehicle_type || "").toLowerCase().includes(vt));
    }

    const distKm = Number(req.query.distance_km || 25) || 25;
    const enriched = items.map((t) => ({ ...t, estimated_trip_charge_inr: estimateTripCharge(t, distKm) }));
    enriched.sort((a, b) => (a.verification_status === "verified" ? 0 : 1) - (b.verification_status === "verified" ? 0 : 1) || a.estimated_trip_charge_inr - b.estimated_trip_charge_inr);
    return apiSuccess(res, { transporters: enriched, count: enriched.length, delivery_stages: DELIVERY_STAGES });
  } catch (err) {
    return next(err);
  }
}

async function addTransporterVehicle(req, res, next) {
  try {
    const payload = req.body || {};
    const company = cleanStr(payload.company_name, 140) || req.currentUser.display_name;
    const phone = cleanStr(payload.phone, 20) || req.currentUser.phone;
    if (!isValidPhone(phone)) return apiError(res, "Valid contact phone number is required.", 400, "VALIDATION_ERROR");
    const regNo = cleanStr(payload.vehicle_registration, 32).toUpperCase();
    if (regNo.length < 4) return apiError(res, "Vehicle registration number is required.", 400, "VALIDATION_ERROR");
    const [cap, cErr] = parsePositiveNumber(payload.carrying_capacity_tonnes, "Carrying capacity (tonnes)", 100);
    if (cErr) return apiError(res, cErr, 400, "VALIDATION_ERROR");
    const [baseInr, e1] = parseNonNegativeNumber(payload.base_charge_inr ?? 600, "Base charge");
    const [rateKm, e2] = parseNonNegativeNumber(payload.rate_per_km ?? 20, "Rate per km");
    if (e1 || e2) return apiError(res, e1 || e2, 400, "VALIDATION_ERROR");

    let driverRef = null;
    let driverUid = null;
    if (payload.driver_email) {
      const drv = await User.findOne({ email: cleanStr(payload.driver_email, 160).toLowerCase(), role: "driver" }).lean();
      if (drv) { driverRef = drv._id; driverUid = drv.uid; }
    }

    const now = utcNowIso();
    const areas = cleanStrList(payload.service_areas, 20);
    const doc = await Vehicle.create({
      transporter_id: generateId("trn"),
      user_id: req.currentUser.uid,
      owner_ref: req.currentUser._id,
      driver_ref: driverRef,
      driver_uid: driverUid,
      company_name: company,
      owner_name: req.currentUser.display_name,
      phone,
      vehicle_type: cleanStr(payload.vehicle_type || "Mini Truck", 60),
      vehicle_registration: regNo,
      carrying_capacity_tonnes: cap,
      service_areas: areas.length ? areas : ["Kuppam"],
      base_charge_inr: baseInr,
      rate_per_km: rateKm,
      verification_status: "pending",
      is_available: payload.is_available !== false,
      gps_sharing_enabled: Boolean(payload.gps_sharing_enabled),
      created_at: now,
      updated_at: now,
    });
    await logAudit({ actorUid: req.currentUser.uid, actorRole: req.currentUser.role, action: "VEHICLE_REGISTERED", targetCollection: "vehicles", targetId: doc.transporter_id, details: `Registered ${regNo} (${cap}t).` });
    return apiSuccess(res, { transporter: doc.toObject() }, "Vehicle registered and awaiting admin verification.", 201);
  } catch (err) {
    return next(err);
  }
}

async function updateTransporterVehicle(req, res, next) {
  try {
    const existing = await Vehicle.findOne({ transporter_id: req.params.transporter_id }).lean();
    if (!existing) return apiError(res, "Transporter vehicle not found.", 404, "NOT_FOUND");
    if (req.currentUser.role !== "admin" && existing.user_id !== req.currentUser.uid) return apiError(res, "Access denied.", 403, "FORBIDDEN");

    const payload = req.body || {};
    if (req.currentUser.role !== "admin" && "verification_status" in payload) {
      return apiError(res, "Only admins can modify verification_status.", 403, "PROTECTED_FIELD");
    }

    const updates = { updated_at: utcNowIso() };
    for (const f of ["company_name", "vehicle_type", "vehicle_registration"]) {
      if (f in payload) updates[f] = cleanStr(payload[f], 120);
    }
    if ("carrying_capacity_tonnes" in payload) {
      const [cap, err] = parsePositiveNumber(payload.carrying_capacity_tonnes, "Carrying capacity", 100);
      if (err) return apiError(res, err, 400, "VALIDATION_ERROR");
      updates.carrying_capacity_tonnes = cap;
    }
    if ("service_areas" in payload) updates.service_areas = cleanStrList(payload.service_areas, 20);
    if ("base_charge_inr" in payload) {
      const [v, err] = parseNonNegativeNumber(payload.base_charge_inr, "Base charge");
      if (err) return apiError(res, err, 400, "VALIDATION_ERROR");
      updates.base_charge_inr = v;
    }
    if ("rate_per_km" in payload) {
      const [v, err] = parseNonNegativeNumber(payload.rate_per_km, "Rate per km");
      if (err) return apiError(res, err, 400, "VALIDATION_ERROR");
      updates.rate_per_km = v;
    }
    if ("is_available" in payload) updates.is_available = Boolean(payload.is_available);
    if ("gps_sharing_enabled" in payload) updates.gps_sharing_enabled = Boolean(payload.gps_sharing_enabled);

    const updated = await Vehicle.findOneAndUpdate({ transporter_id: existing.transporter_id }, { $set: updates }, { new: true }).lean();
    return apiSuccess(res, { transporter: updated }, "Vehicle updated.");
  } catch (err) {
    return next(err);
  }
}

async function verifyTransporter(req, res, next) {
  try {
    const existing = await Vehicle.findOne({ transporter_id: req.params.transporter_id }).lean();
    if (!existing) return apiError(res, "Transporter not found.", 404, "NOT_FOUND");
    const decision = cleanStr(req.body?.decision, 20).toLowerCase();
    if (!["verified", "rejected"].includes(decision)) return apiError(res, "Decision must be 'verified' or 'rejected'.", 400, "INVALID_DECISION");

    const now = utcNowIso();
    const updated = await Vehicle.findOneAndUpdate(
      { transporter_id: existing.transporter_id },
      { $set: { verification_status: decision, verified_by: req.currentUser.uid, verified_at: now, updated_at: now } },
      { new: true }
    ).lean();
    await createNotification({ recipientUid: existing.user_id, title: `Vehicle Verification: ${decision.toUpperCase()}`, message: `${existing.vehicle_registration || existing.company_name} marked ${decision}.`, category: "verification", linkSection: "fleet" });
    await logAudit({ actorUid: req.currentUser.uid, actorRole: "admin", action: `TRANSPORTER_${decision.toUpperCase()}`, targetCollection: "vehicles", targetId: existing.transporter_id, details: `Marked ${existing.company_name} as ${decision}.` });
    return apiSuccess(res, { transporter: updated }, `Transporter marked as ${decision}.`);
  } catch (err) {
    return next(err);
  }
}

async function createTransportBooking(req, res, next) {
  try {
    const bk = await Booking.findOne({ booking_id: cleanStr(req.body?.booking_id, 60) }).lean();
    if (!bk || bk.farmer_id !== req.currentUser.uid) return apiError(res, "Linked facility booking not found.", 404, "BOOKING_NOT_FOUND");
    if (!["pending_confirmation", "confirmed"].includes(bk.status)) return apiError(res, "Transport can only be booked for active facility bookings.", 400, "INVALID_BOOKING_STATUS");

    const trn = await Vehicle.findOne({ transporter_id: cleanStr(req.body?.transporter_id, 60) }).lean();
    if (!trn || trn.verification_status !== "verified" || !trn.is_available) {
      return apiError(res, "Selected transporter is not verified or currently unavailable.", 400, "TRANSPORTER_UNAVAILABLE");
    }
    if (Number(trn.carrying_capacity_tonnes || 0) < Number(bk.quantity_tonnes || 0)) {
      return apiError(res, `Vehicle capacity (${trn.carrying_capacity_tonnes}t) is smaller than booked load (${bk.quantity_tonnes}t).`, 400, "INSUFFICIENT_VEHICLE_CAPACITY");
    }

    const distance = bk.distance || (await computeRoadDistance(bk.pickup_location, bk.destination_location));
    const charge = estimateTripCharge(trn, distance.distance_km);
    const now = utcNowIso();
    const tbId = generateId("tbk");
    const delId = generateId("del");

    const tbDoc = await Transportation.create({
      transport_booking_id: tbId,
      booking_id: bk.booking_id,
      booking_ref_id: bk._id,
      booking_ref: bk.booking_ref,
      farmer_id: req.currentUser.uid,
      farmer_ref: req.currentUser._id,
      facility_id: bk.facility_id,
      facility_ref: bk.facility_ref,
      facility_name: bk.facility_name,
      transporter_id: trn.transporter_id,
      vehicle_ref: trn._id,
      transporter_user_id: trn.user_id,
      driver_uid: trn.driver_uid || null,
      company_name: trn.company_name,
      vehicle_type: trn.vehicle_type,
      vehicle_registration: trn.vehicle_registration,
      load_tonnes: bk.quantity_tonnes,
      pickup_address: bk.pickup_address,
      pickup_location: bk.pickup_location,
      destination_address: bk.destination_address,
      destination_location: bk.destination_location,
      distance,
      estimated_charge_inr: charge,
      delivery_id: delId,
      status: "requested",
      notes: cleanStr(req.body?.notes, 240),
      created_at: now,
      updated_at: now,
    });

    const dlvDoc = await TrackingInfo.create({
      delivery_id: delId,
      transport_booking_id: tbId,
      transportation_ref: tbDoc._id,
      booking_id: bk.booking_id,
      booking_ref_id: bk._id,
      booking_ref: bk.booking_ref,
      farmer_id: req.currentUser.uid,
      facility_id: bk.facility_id,
      facility_name: bk.facility_name,
      facility_owner_uid: bk.facility_owner_uid,
      transporter_id: trn.transporter_id,
      transporter_user_id: trn.user_id,
      driver_uid: trn.driver_uid || null,
      vehicle_registration: trn.vehicle_registration,
      crop_id: bk.crop_id,
      variety: bk.variety,
      load_tonnes: bk.quantity_tonnes,
      current_status: DELIVERY_STAGES[0],
      stage_index: 0,
      eta_minutes: distance.travel_time_mins || 45,
      gps_sharing_enabled: Boolean(trn.gps_sharing_enabled),
      current_location: trn.current_location || null,
      status_history: [{ status: DELIVERY_STAGES[0], actor_uid: req.currentUser.uid, note: "Transport requested by farmer.", timestamp: now }],
      created_at: now,
      updated_at: now,
    });

    await Payment.create({
      payment_id: generateId("pay"),
      booking_id: bk.booking_id,
      booking_ref_id: bk._id,
      transport_booking_id: tbId,
      payer_uid: req.currentUser.uid,
      payer_ref: req.currentUser._id,
      payee_uid: trn.user_id,
      payment_type: "transport_charge",
      amount_inr: charge,
      is_estimated: true,
      status: "estimated",
      notes: `Transport estimate for ${bk.booking_ref} (${trn.vehicle_registration})`,
      created_at: now,
      updated_at: now,
    });

    await createNotification({ recipientUid: trn.user_id, title: `New Transport Request (${bk.booking_ref})`, message: `Pickup ${bk.quantity_tonnes}t → ${bk.facility_name} (est ₹${Math.round(charge).toLocaleString()}).`, category: "transport", linkSection: "jobs" });
    emitToUser(trn.user_id, "delivery:updated", dlvDoc.toObject());
    await logAudit({ actorUid: req.currentUser.uid, actorRole: req.currentUser.role, action: "TRANSPORT_REQUESTED", targetCollection: "transportations", targetId: tbId, details: `Requested ${trn.vehicle_registration} for ${bk.booking_ref}.` });

    return apiSuccess(res, { transport_booking: tbDoc.toObject(), delivery: dlvDoc.toObject() }, "Transport request sent and linked to facility booking.", 201);
  } catch (err) {
    return next(err);
  }
}

async function listTransportBookings(req, res, next) {
  try {
    const user = req.currentUser;
    const filter = {};
    if (user.role === "farmer") filter.farmer_id = user.uid;
    else if (user.role === "transporter") filter.transporter_user_id = user.uid;
    else if (user.role === "driver") filter.driver_uid = user.uid;
    else if (user.role === "facility_operator") {
      const facs = await Facility.find({ owner_uid: user.uid }).select("facility_id").lean();
      filter.facility_id = { $in: facs.map((f) => f.facility_id) };
    }
    const items = await Transportation.find(filter).sort({ created_at: -1 }).limit(300).lean();
    return apiSuccess(res, { transport_bookings: items, count: items.length });
  } catch (err) {
    return next(err);
  }
}

async function respondTransportBooking(req, res, next) {
  try {
    const tb = await Transportation.findOne({ transport_booking_id: req.params.tb_id }).lean();
    if (!tb) return apiError(res, "Transport booking not found.", 404, "NOT_FOUND");
    if (req.currentUser.role !== "admin" && ![tb.transporter_user_id, tb.driver_uid].includes(req.currentUser.uid)) {
      return apiError(res, "Access denied.", 403, "FORBIDDEN");
    }

    const decision = cleanStr(req.body?.decision, 20).toLowerCase();
    const note = cleanStr(req.body?.notes, 240);
    if (!["accepted", "rejected"].includes(decision)) return apiError(res, "Decision must be 'accepted' or 'rejected'.", 400, "INVALID_DECISION");

    const now = utcNowIso();
    const updatedTb = await Transportation.findOneAndUpdate({ transport_booking_id: tb.transport_booking_id }, { $set: { status: decision, updated_at: now } }, { new: true }).lean();

    const dlvUpdate = decision === "accepted"
      ? { $set: { current_status: DELIVERY_STAGES[1], stage_index: 1, updated_at: now }, $push: { status_history: { status: DELIVERY_STAGES[1], actor_uid: req.currentUser.uid, note: note || "Transporter accepted job.", timestamp: now } } }
      : { $set: { current_status: "Cancelled", cancellation_reason: note || "Rejected by transporter.", updated_at: now }, $push: { status_history: { status: "Cancelled", actor_uid: req.currentUser.uid, note: note || "Rejected by transporter.", timestamp: now } } };
    const updatedDlv = await TrackingInfo.findOneAndUpdate({ delivery_id: tb.delivery_id }, dlvUpdate, { new: true }).lean();

    if (decision === "accepted") {
      await Payment.updateMany({ transport_booking_id: tb.transport_booking_id }, { $set: { is_estimated: false, status: "pending", updated_at: now } });
    } else {
      await Payment.updateMany({ transport_booking_id: tb.transport_booking_id }, { $set: { status: "cancelled", updated_at: now } });
    }

    await createNotification({ recipientUid: tb.farmer_id, title: `Transport Request ${decision.toUpperCase()}`, message: `${tb.company_name} (${tb.vehicle_registration}) ${decision} transport for ${tb.booking_ref}.`, category: "transport", linkSection: "transport" });
    if (updatedDlv) {
      emitToDelivery(updatedDlv.delivery_id, "delivery:updated", updatedDlv);
      emitToUser(tb.farmer_id, "delivery:updated", updatedDlv);
    }
    return apiSuccess(res, { transport_booking: updatedTb }, `Transport booking ${decision}.`);
  } catch (err) {
    return next(err);
  }
}

async function listDeliveries(req, res, next) {
  try {
    const user = req.currentUser;
    const filter = {};
    if (user.role === "farmer") filter.farmer_id = user.uid;
    else if (user.role === "transporter") filter.transporter_user_id = user.uid;
    else if (user.role === "driver") filter.driver_uid = user.uid;
    else if (user.role === "facility_operator") filter.facility_owner_uid = user.uid;
    const deliveries = await TrackingInfo.find(filter).sort({ created_at: -1 }).limit(300).lean();
    return apiSuccess(res, { deliveries, stages: DELIVERY_STAGES, count: deliveries.length });
  } catch (err) {
    return next(err);
  }
}

async function updateDeliveryStatus(req, res, next) {
  try {
    const dlv = await TrackingInfo.findOne({ delivery_id: req.params.delivery_id }).lean();
    if (!dlv) return apiError(res, "Delivery not found.", 404, "NOT_FOUND");
    const user = req.currentUser;
    if (user.role !== "admin" && ![dlv.transporter_user_id, dlv.driver_uid, dlv.facility_owner_uid].includes(user.uid)) {
      return apiError(res, "Access denied.", 403, "FORBIDDEN");
    }

    const newStatus = cleanStr(req.body?.status, 60);
    const note = cleanStr(req.body?.note, 240);
    const idx = DELIVERY_STAGES.indexOf(newStatus);
    if (idx === -1) return apiError(res, `Status must be one of: ${DELIVERY_STAGES.join(", ")}`, 400, "INVALID_STATUS");

    const now = utcNowIso();
    const setObj = { current_status: newStatus, stage_index: idx, updated_at: now };
    if (newStatus === "Crop Picked Up") setObj.picked_up_at = now;
    if (newStatus === "Delivery Completed") {
      setObj.delivered_at = now;
      setObj.eta_minutes = 0;
      await Transportation.updateOne({ transport_booking_id: dlv.transport_booking_id }, { $set: { status: "completed", updated_at: now } });
      await Booking.updateOne({ booking_id: dlv.booking_id }, { $set: { status: "completed", updated_at: now } });
    }

    const updated = await TrackingInfo.findOneAndUpdate(
      { delivery_id: dlv.delivery_id },
      { $set: setObj, $push: { status_history: { status: newStatus, actor_uid: user.uid, note: note || `Updated to ${newStatus}.`, timestamp: now } } },
      { new: true }
    ).lean();

    await createNotification({ recipientUid: dlv.farmer_id, title: `Delivery Update: ${newStatus}`, message: `Booking ${dlv.booking_ref} (${dlv.vehicle_registration}) is now '${newStatus}'.`, category: "delivery", linkSection: "transport", meta: { delivery_id: dlv.delivery_id } });
    emitToDelivery(dlv.delivery_id, "delivery:updated", updated);
    emitToUser(dlv.farmer_id, "delivery:updated", updated);
    emitToUser(dlv.facility_owner_uid, "delivery:updated", updated);
    await logAudit({ actorUid: user.uid, actorRole: user.role, action: "DELIVERY_STATUS_UPDATED", targetCollection: "tracking_info", targetId: dlv.delivery_id, details: `${dlv.booking_ref} -> ${newStatus}.` });
    return apiSuccess(res, { delivery: updated }, `Delivery updated to '${newStatus}'.`);
  } catch (err) {
    return next(err);
  }
}

async function updateDeliveryGps(req, res, next) {
  try {
    const dlv = await TrackingInfo.findOne({ delivery_id: req.params.delivery_id }).lean();
    if (!dlv || ![dlv.transporter_user_id, dlv.driver_uid].includes(req.currentUser.uid)) {
      return apiError(res, "Delivery not found.", 404, "NOT_FOUND");
    }
    const enabled = req.body?.gps_sharing_enabled !== false;
    const [loc, err] = validateOptionalGps(req.body?.location);
    if (err) return apiError(res, err, 400, "VALIDATION_ERROR");

    const now = utcNowIso();
    const setObj = { gps_sharing_enabled: enabled, updated_at: now };
    if (enabled && loc) {
      loc.updated_at = now;
      setObj.current_location = loc;
    } else if (!enabled) {
      setObj.current_location = null;
    }

    const updated = await TrackingInfo.findOneAndUpdate({ delivery_id: dlv.delivery_id }, { $set: setObj }, { new: true }).lean();
    emitToDelivery(dlv.delivery_id, "delivery:location", { delivery_id: dlv.delivery_id, gps_sharing_enabled: enabled, current_location: updated.current_location });
    return apiSuccess(res, { delivery: updated }, "GPS sharing updated.");
  } catch (err) {
    return next(err);
  }
}

async function recordProof(req, res, next) {
  try {
    const dlv = await TrackingInfo.findOne({ delivery_id: req.params.delivery_id }).lean();
    if (!dlv) return apiError(res, "Delivery not found.", 404, "NOT_FOUND");
    const user = req.currentUser;
    if (user.role !== "admin" && ![dlv.transporter_user_id, dlv.driver_uid, dlv.facility_owner_uid].includes(user.uid)) {
      return apiError(res, "Access denied.", 403, "FORBIDDEN");
    }
    const proofType = cleanStr(req.body?.proof_type, 20).toLowerCase();
    if (!["pickup", "delivery"].includes(proofType)) return apiError(res, "proof_type must be 'pickup' or 'delivery'.", 400, "INVALID_PROOF_TYPE");

    const [weight, err] = parseNonNegativeNumber(req.body?.weight_tonnes ?? dlv.load_tonnes, "Weight (tonnes)", 10000);
    if (err) return apiError(res, err, 400, "VALIDATION_ERROR");

    let fileInfo = null;
    if (req.body?.image_data_url) {
      try {
        fileInfo = saveBase64Proof(req.body.image_data_url, proofType);
      } catch (fErr) {
        return apiError(res, fErr.message, 400, "INVALID_FILE");
      }
    }

    const now = utcNowIso();
    const proof = {
      reference_no: cleanStr(req.body?.reference_no, 64) || generateId("prf").toUpperCase(),
      weight_tonnes: weight,
      verified_person: cleanStr(req.body?.verified_person, 100),
      notes: cleanStr(req.body?.notes, 300),
      attachment: fileInfo,
      recorded_by: user.uid,
      recorded_at: now,
    };
    const field = proofType === "pickup" ? "pickup_proof" : "delivery_proof";
    const updated = await TrackingInfo.findOneAndUpdate({ delivery_id: dlv.delivery_id }, { $set: { [field]: proof, updated_at: now } }, { new: true }).lean();
    await logAudit({ actorUid: user.uid, actorRole: user.role, action: `PROOF_${proofType.toUpperCase()}_RECORDED`, targetCollection: "tracking_info", targetId: dlv.delivery_id, details: `Recorded ${proofType} proof (${weight}t).` });
    return apiSuccess(res, { delivery: updated }, `Proof of ${proofType} recorded.`);
  } catch (err) {
    return next(err);
  }
}

async function cancelDelivery(req, res, next) {
  try {
    const dlv = await TrackingInfo.findOne({ delivery_id: req.params.delivery_id }).lean();
    if (!dlv) return apiError(res, "Delivery not found.", 404, "NOT_FOUND");
    const user = req.currentUser;
    if (user.role !== "admin" && ![dlv.farmer_id, dlv.transporter_user_id, dlv.driver_uid].includes(user.uid)) {
      return apiError(res, "Access denied.", 403, "FORBIDDEN");
    }
    const reason = cleanStr(req.body?.reason, 240);
    if (!reason) return apiError(res, "Cancellation reason is required.", 400, "REASON_REQUIRED");

    const now = utcNowIso();
    const updated = await TrackingInfo.findOneAndUpdate(
      { delivery_id: dlv.delivery_id },
      { $set: { current_status: "Cancelled", cancellation_reason: reason, updated_at: now }, $push: { status_history: { status: "Cancelled", actor_uid: user.uid, note: reason, timestamp: now } } },
      { new: true }
    ).lean();
    await Transportation.updateOne({ transport_booking_id: dlv.transport_booking_id }, { $set: { status: "cancelled", cancellation_reason: reason, updated_at: now } });
    emitToDelivery(dlv.delivery_id, "delivery:updated", updated);
    await logAudit({ actorUid: user.uid, actorRole: user.role, action: "DELIVERY_CANCELLED", targetCollection: "tracking_info", targetId: dlv.delivery_id, details: `Cancelled delivery: ${reason}` });
    return apiSuccess(res, { delivery: updated }, "Delivery cancelled and reason recorded.");
  } catch (err) {
    return next(err);
  }
}

module.exports = {
  DELIVERY_STAGES,
  listTransporters,
  addTransporterVehicle,
  updateTransporterVehicle,
  verifyTransporter,
  createTransportBooking,
  listTransportBookings,
  respondTransportBooking,
  listDeliveries,
  updateDeliveryStatus,
  updateDeliveryGps,
  recordProof,
  cancelDelivery,
};
