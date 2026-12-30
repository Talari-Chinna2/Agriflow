const Booking = require("../models/Booking");
const Crop = require("../models/Crop");
const CropRequest = require("../models/CropRequest");
const Facility = require("../models/Facility");
const FacilityCapacity = require("../models/FacilityCapacity");
const Payment = require("../models/Payment");
const { logAudit } = require("../services/auditService");
const { releaseCapacityAtomic, reserveCapacityAtomic } = require("../services/capacityService");
const { computeRoadDistance, estimateLogisticsCost, matchFarmerToFacilities } = require("../services/matchingService");
const { createNotification } = require("../services/notificationService");
const { emitToUser } = require("../services/realtimeService");
const { apiError, apiSuccess, generateId, makeBookingRef, utcNowIso } = require("../utils/helpers");
const { cleanStr, parsePositiveNumber } = require("../utils/validators");

const DEFAULT_HOLD_MINUTES = 30;

function historyEntry(status, actorUid, note) {
  return { status, actor_uid: actorUid, note, timestamp: utcNowIso() };
}

async function expireStaleHolds() {
  const now = new Date();
  const nowIso = now.toISOString();
  const pending = await Booking.find({ status: "pending_confirmation", hold_expires_at: { $ne: null } }).lean();
  let count = 0;

  for (const bk of pending) {
    const exp = new Date(bk.hold_expires_at);
    if (Number.isNaN(exp.getTime()) || now < exp) continue;

    await releaseCapacityAtomic(bk.facility_id, bk.slot_id, bk.quantity_tonnes);
    const updated = await Booking.findOneAndUpdate(
      { booking_id: bk.booking_id, status: "pending_confirmation" },
      {
        $set: { status: "expired", capacity_released: true, updated_at: nowIso },
        $push: { status_history: historyEntry("expired", "system", "Temporary capacity hold expired automatically.") },
      },
      { new: true }
    ).lean();
    if (!updated) continue;

    await Payment.updateMany({ booking_id: bk.booking_id, status: { $in: ["estimated", "pending"] } }, { $set: { status: "cancelled", updated_at: nowIso } });
    await createNotification({
      recipientUid: bk.farmer_id,
      title: "Booking Hold Expired",
      message: `Reservation ${bk.booking_ref} expired unconfirmed. Capacity was released safely.`,
      category: "booking",
      linkSection: "bookings",
    });
    emitToUser(bk.farmer_id, "booking:updated", updated);
    emitToUser(bk.facility_owner_uid, "booking:updated", updated);
    await logAudit({ actorUid: "system", actorRole: "system", action: "BOOKING_EXPIRED", targetCollection: "bookings", targetId: bk.booking_id, details: `Auto-expired ${bk.booking_ref} and released ${bk.quantity_tonnes}t.` });
    count += 1;
  }
  return count;
}

async function triggerExpireStale(req, res, next) {
  try {
    const count = await expireStaleHolds();
    return apiSuccess(res, { expired_count: count }, `Expired ${count} stale hold(s).`);
  } catch (err) {
    return next(err);
  }
}

async function listBookings(req, res, next) {
  try {
    await expireStaleHolds();
    const role = req.currentUser.role;
    const filter = {};
    if (role === "farmer") filter.farmer_id = req.currentUser.uid;
    else if (role === "facility_operator") filter.facility_owner_uid = req.currentUser.uid;
    else if (role !== "admin") return apiError(res, "Access denied.", 403, "FORBIDDEN_ROLE");
    if (req.query.status) filter.status = String(req.query.status).toLowerCase();

    const bookings = await Booking.find(filter).sort({ created_at: -1 }).limit(300).lean();
    return apiSuccess(res, { bookings, count: bookings.length, is_simulated: false });
  } catch (err) {
    return next(err);
  }
}

async function getBooking(req, res, next) {
  try {
    await expireStaleHolds();
    const bk = await Booking.findOne({ booking_id: req.params.booking_id }).lean();
    if (!bk) return apiError(res, "Booking not found.", 404, "NOT_FOUND");
    if (req.currentUser.role !== "admin" && ![bk.farmer_id, bk.facility_owner_uid].includes(req.currentUser.uid)) {
      return apiError(res, "Access denied.", 403, "FORBIDDEN");
    }
    return apiSuccess(res, { booking: bk });
  } catch (err) {
    return next(err);
  }
}

async function createBooking(req, res, next) {
  try {
    await expireStaleHolds();
    const payload = req.body || {};
    const requestId = cleanStr(payload.request_id, 60);
    const facilityId = cleanStr(payload.facility_id, 60);
    const slotId = cleanStr(payload.slot_id, 60);
    const holdMins = Math.max(5, Math.min(1440, parseInt(payload.hold_minutes ?? DEFAULT_HOLD_MINUTES, 10) || DEFAULT_HOLD_MINUTES));

    const cr = await CropRequest.findOne({ request_id: requestId }).lean();
    if (!cr || cr.farmer_id !== req.currentUser.uid) return apiError(res, "Crop availability request not found.", 404, "NOT_FOUND");

    const fac = await Facility.findOne({ facility_id: facilityId }).lean();
    if (!fac || !fac.is_active || fac.verification_status !== "verified") {
      return apiError(res, "Bookings can only be requested at active, verified facilities.", 400, "FACILITY_UNAVAILABLE");
    }

    const cropId = String(cr.crop_id || "").toLowerCase();
    if (!(fac.accepted_crops || []).map((c) => c.toLowerCase()).includes(cropId)) {
      return apiError(res, `Selected facility does not accept ${cropId}.`, 400, "CROP_INCOMPATIBLE");
    }

    const [qty, qErr] = parsePositiveNumber(payload.quantity_tonnes ?? cr.quantity_tonnes, "Booking quantity (tonnes)", 10000);
    if (qErr) return apiError(res, qErr, 400, "VALIDATION_ERROR");

    const dup = await Booking.findOne({
      request_id: requestId,
      facility_id: facilityId,
      is_split_child: false,
      status: { $in: ["pending_confirmation", "confirmed", "alternative_proposed"] },
    }).lean();
    if (dup) return apiError(res, "An active booking already exists for this crop request and facility.", 409, "DUPLICATE_BOOKING");

    let reserved;
    try {
      reserved = await reserveCapacityAtomic(facilityId, slotId, qty);
    } catch (err) {
      return apiError(res, err.message, 409, "CAPACITY_CONFLICT");
    }

    const now = utcNowIso();
    const holdExpires = new Date(Date.now() + holdMins * 60000).toISOString();
    const distance = await computeRoadDistance(cr.location, fac.location);
    const costEst = estimateLogisticsCost(fac, qty, distance.distance_km, parseInt(payload.storage_days ?? 1, 10) || 1);
    const bookingId = generateId("bk");
    const bookingRef = makeBookingRef();

    const doc = await Booking.create({
      booking_id: bookingId,
      booking_ref: bookingRef,
      request_id: requestId,
      parent_request_id: requestId,
      request_ref: cr._id,
      is_split_child: false,
      farmer_id: req.currentUser.uid,
      farmer_user_ref: req.currentUser._id,
      farmer_name: cr.farmer_name || req.currentUser.display_name,
      facility_id: facilityId,
      facility_ref: fac._id,
      facility_name: fac.name,
      facility_owner_uid: fac.owner_uid,
      facility_verified: true,
      slot_id: slotId,
      slot_ref: reserved.slot._id,
      slot_date: reserved.slot.slot_date,
      slot_time: `${reserved.slot.start_time}-${reserved.slot.end_time}`,
      crop_id: cropId,
      variety: cr.variety || "",
      quantity_tonnes: qty,
      pickup_address: cr.pickup_address || "",
      pickup_location: cr.location,
      destination_address: fac.address || "",
      destination_location: fac.location,
      distance,
      cost_estimate: costEst,
      status: "pending_confirmation",
      hold_expires_at: holdExpires,
      capacity_reserved: true,
      capacity_released: false,
      notes: cleanStr(payload.notes, 240),
      status_history: [historyEntry("pending_confirmation", req.currentUser.uid, `Atomic hold reserved for ${qty}t.`)],
      created_at: now,
      updated_at: now,
    });

    // Create linked estimated payment ledger record
    await Payment.create({
      payment_id: generateId("pay"),
      booking_id: bookingId,
      booking_ref_id: doc._id,
      payer_uid: req.currentUser.uid,
      payer_ref: req.currentUser._id,
      payee_uid: fac.owner_uid,
      payment_type: "facility_charge",
      amount_inr: Number(costEst.handling_charges + costEst.processing_charges + costEst.storage_charges + (costEst.mandi_rent_charges || 0) + costEst.other_charges),
      is_estimated: true,
      status: "estimated",
      notes: `Estimated facility charges for ${bookingRef}`,
      created_at: now,
      updated_at: now,
    });

    await createNotification({
      recipientUid: fac.owner_uid,
      title: `New Booking Request (${bookingRef})`,
      message: `${doc.farmer_name} requested ${qty}t ${doc.variety || cropId} on ${doc.slot_date} (${doc.slot_time}).`,
      category: "booking",
      linkSection: "bookings",
      meta: { booking_id: bookingId },
    });
    emitToUser(fac.owner_uid, "booking:updated", doc.toObject());
    await logAudit({ actorUid: req.currentUser.uid, actorRole: req.currentUser.role, action: "BOOKING_CREATED", targetCollection: "bookings", targetId: bookingId, details: `Created ${bookingRef} reserving ${qty}t at ${fac.name}.` });

    return apiSuccess(res, { booking: doc.toObject() }, `Booking ${bookingRef} created with a ${holdMins}-minute capacity hold. Awaiting facility confirmation.`, 201);
  } catch (err) {
    return next(err);
  }
}

async function approveLoadSplit(req, res, next) {
  try {
    await expireStaleHolds();
    const cr = await CropRequest.findOne({ request_id: req.params.request_id }).lean();
    if (!cr || cr.farmer_id !== req.currentUser.uid) return apiError(res, "Crop request not found.", 404, "NOT_FOUND");
    if (!req.body?.farmer_approved) {
      return apiError(res, "Explicit farmer approval (farmer_approved: true) is required to split a harvest.", 400, "APPROVAL_REQUIRED");
    }

    const allocations = Array.isArray(req.body?.allocations) ? req.body.allocations : [];
    if (allocations.length < 2) return apiError(res, "A split-load booking requires at least 2 facility allocations.", 400, "INVALID_SPLIT");

    const totalAlloc = Math.round(allocations.reduce((s, a) => s + Number(a.allocated_tonnes || 0), 0) * 100) / 100;
    const reqQty = Math.round(Number(cr.quantity_tonnes) * 100) / 100;
    if (Math.abs(totalAlloc - reqQty) > 0.1) {
      return apiError(res, `Split total (${totalAlloc}t) must match crop request quantity (${reqQty}t).`, 400, "SPLIT_MISMATCH");
    }

    const reservedLog = [];
    const prepared = [];
    const splitGroupId = generateId("spl");
    const now = utcNowIso();
    const holdExpires = new Date(Date.now() + DEFAULT_HOLD_MINUTES * 60000).toISOString();

    try {
      for (const alloc of allocations) {
        const fid = cleanStr(alloc.facility_id, 60);
        const sid = cleanStr(alloc.slot_id, 60);
        const qty = Math.round(Number(alloc.allocated_tonnes || 0) * 100) / 100;
        const fac = await Facility.findOne({ facility_id: fid }).lean();
        if (!fac || !fac.is_active || fac.verification_status !== "verified") throw new Error(`Facility ${fid} is unavailable.`);
        if (!(fac.accepted_crops || []).map((c) => c.toLowerCase()).includes(String(cr.crop_id).toLowerCase())) {
          throw new Error(`${fac.name} does not accept ${cr.crop_id}.`);
        }

        const { slot } = await reserveCapacityAtomic(fid, sid, qty);
        reservedLog.push([fid, sid, qty]);

        const distance = await computeRoadDistance(cr.location, fac.location);
        const costEst = estimateLogisticsCost(fac, qty, distance.distance_km);
        prepared.push({
          booking_id: generateId("bk"),
          booking_ref: makeBookingRef(),
          request_id: cr.request_id,
          parent_request_id: cr.request_id,
          request_ref: cr._id,
          is_split_child: true,
          split_group_id: splitGroupId,
          farmer_id: req.currentUser.uid,
          farmer_user_ref: req.currentUser._id,
          farmer_name: cr.farmer_name || req.currentUser.display_name,
          facility_id: fid,
          facility_ref: fac._id,
          facility_name: fac.name,
          facility_owner_uid: fac.owner_uid,
          facility_verified: true,
          slot_id: sid,
          slot_ref: slot._id,
          slot_date: slot.slot_date,
          slot_time: `${slot.start_time}-${slot.end_time}`,
          crop_id: cr.crop_id,
          variety: cr.variety || "",
          quantity_tonnes: qty,
          pickup_address: cr.pickup_address || "",
          pickup_location: cr.location,
          destination_address: fac.address || "",
          destination_location: fac.location,
          distance,
          cost_estimate: costEst,
          status: "pending_confirmation",
          hold_expires_at: holdExpires,
          capacity_reserved: true,
          capacity_released: false,
          notes: `Approved split-load child (${qty}t of ${reqQty}t).`,
          status_history: [historyEntry("pending_confirmation", req.currentUser.uid, `Farmer approved split (${splitGroupId}).`)],
          created_at: now,
          updated_at: now,
        });
      }
    } catch (err) {
      for (const [rfid, rsid, rqty] of reservedLog) {
        await releaseCapacityAtomic(rfid, rsid, rqty);
      }
      return apiError(res, `Split booking failed and all holds were rolled back: ${err.message}`, 409, "SPLIT_RESERVATION_FAILED");
    }

    const created = await Booking.insertMany(prepared);
    for (const rec of created) {
      await createNotification({
        recipientUid: rec.facility_owner_uid,
        title: `Split-Load Booking (${rec.booking_ref})`,
        message: `${rec.farmer_name} approved a split load: ${rec.quantity_tonnes}t ${rec.variety || rec.crop_id} on ${rec.slot_date}.`,
        category: "booking",
        linkSection: "bookings",
        meta: { booking_id: rec.booking_id, split_group_id: splitGroupId },
      });
      emitToUser(rec.facility_owner_uid, "booking:updated", rec.toObject());
    }

    const combinedCost = Math.round(created.reduce((s, b) => s + Number(b.cost_estimate?.total_estimated_cost || 0), 0) * 100) / 100;
    await CropRequest.updateOne({ request_id: cr.request_id }, { $set: { status: "split_pending", split_group_id: splitGroupId, updated_at: now } });
    await logAudit({ actorUid: req.currentUser.uid, actorRole: req.currentUser.role, action: "SPLIT_LOAD_APPROVED", targetCollection: "crop_requests", targetId: cr.request_id, details: `Approved split ${splitGroupId} across ${created.length} facilities.` });

    return apiSuccess(res, { split_group_id: splitGroupId, bookings: created.map((b) => b.toObject()), combined_estimated_cost: combinedCost }, `Split load approved! ${created.length} linked bookings reserved awaiting facility confirmation.`, 201);
  } catch (err) {
    return next(err);
  }
}

async function facilityRespond(req, res, next) {
  try {
    await expireStaleHolds();
    const bk = await Booking.findOne({ booking_id: req.params.booking_id }).lean();
    if (!bk) return apiError(res, "Booking not found.", 404, "NOT_FOUND");
    if (req.currentUser.role !== "admin" && bk.facility_owner_uid !== req.currentUser.uid) {
      return apiError(res, "Access denied.", 403, "FORBIDDEN");
    }
    if (!["pending_confirmation", "alternative_proposed"].includes(bk.status)) {
      return apiError(res, `Booking cannot be modified from status '${bk.status}'.`, 400, "INVALID_TRANSITION");
    }

    const action = cleanStr(req.body?.action, 30).toLowerCase();
    const note = cleanStr(req.body?.notes, 240);
    const now = utcNowIso();
    let updates = {};
    let msg = "";
    let recalcProposal = null;

    if (action === "confirm") {
      updates = {
        $set: { status: "confirmed", hold_expires_at: null, updated_at: now },
        $push: { status_history: historyEntry("confirmed", req.currentUser.uid, note || "Facility confirmed booking slot.") },
      };
      msg = "Booking confirmed.";
    } else if (action === "reject") {
      if (!bk.capacity_released) await releaseCapacityAtomic(bk.facility_id, bk.slot_id, bk.quantity_tonnes);
      const setObj = { status: "rejected", capacity_released: true, rejection_reason: note, updated_at: now };

      if (bk.is_split_child && bk.parent_request_id) {
        const parent = await CropRequest.findOne({ request_id: bk.parent_request_id }).lean();
        if (parent) {
          const [facs, slots, cropDoc] = await Promise.all([
            Facility.find({ facility_id: { $ne: bk.facility_id } }).lean(),
            FacilityCapacity.find({}).lean(),
            Crop.findOne({ crop_id: parent.crop_id }).lean(),
          ]);
          recalcProposal = await matchFarmerToFacilities({
            cropRequest: { ...parent, quantity_tonnes: bk.quantity_tonnes, remaining_quantity_tonnes: bk.quantity_tonnes },
            facilities: facs,
            allSlots: slots,
            cropDoc,
          });
          setObj.recalculation_proposal = recalcProposal;
        }
      }

      updates = { $set: setObj, $push: { status_history: historyEntry("rejected", req.currentUser.uid, note || "Facility rejected booking.") } };
      await Payment.updateMany({ booking_id: bk.booking_id }, { $set: { status: "cancelled", updated_at: now } });
      msg = "Booking rejected and reserved capacity released.";
    } else if (action === "propose_alternative") {
      const altSlot = await FacilityCapacity.findOne({ slot_id: cleanStr(req.body?.alternative_slot_id, 60), facility_id: bk.facility_id }).lean();
      if (!altSlot) return apiError(res, "Select a valid alternative slot at this facility.", 400, "INVALID_SLOT");
      updates = {
        $set: { status: "alternative_proposed", proposed_slot: altSlot, updated_at: now },
        $push: { status_history: historyEntry("alternative_proposed", req.currentUser.uid, `Proposed slot ${altSlot.slot_date} ${altSlot.start_time}-${altSlot.end_time}.`) },
      };
      msg = "Alternative slot proposed to farmer.";
    } else {
      return apiError(res, "Action must be 'confirm', 'reject', or 'propose_alternative'.", 400, "INVALID_ACTION");
    }

    const updated = await Booking.findOneAndUpdate({ booking_id: bk.booking_id }, updates, { new: true }).lean();
    await createNotification({
      recipientUid: bk.farmer_id,
      title: `Booking Update (${bk.booking_ref})`,
      message: `${bk.facility_name} action: ${action.replace(/_/g, " ")}. ${note}`.trim(),
      category: "booking",
      linkSection: "bookings",
    });
    emitToUser(bk.farmer_id, "booking:updated", updated);
    await logAudit({ actorUid: req.currentUser.uid, actorRole: req.currentUser.role, action: `BOOKING_${action.toUpperCase()}`, targetCollection: "bookings", targetId: bk.booking_id, details: `${bk.booking_ref} -> ${updated.status}.` });

    return apiSuccess(res, { booking: updated, recalculation_proposal: recalcProposal }, msg);
  } catch (err) {
    return next(err);
  }
}

async function acceptAlternative(req, res, next) {
  try {
    const bk = await Booking.findOne({ booking_id: req.params.booking_id }).lean();
    if (!bk || bk.farmer_id !== req.currentUser.uid) return apiError(res, "Booking not found.", 404, "NOT_FOUND");
    if (bk.status !== "alternative_proposed" || !bk.proposed_slot) return apiError(res, "No alternative slot proposal exists.", 400, "NO_PROPOSAL");

    const ns = bk.proposed_slot;
    try {
      await reserveCapacityAtomic(bk.facility_id, ns.slot_id, bk.quantity_tonnes);
    } catch (err) {
      return apiError(res, err.message, 409, "CAPACITY_CONFLICT");
    }
    await releaseCapacityAtomic(bk.facility_id, bk.slot_id, bk.quantity_tonnes);

    const updated = await Booking.findOneAndUpdate(
      { booking_id: bk.booking_id },
      {
        $set: { slot_id: ns.slot_id, slot_date: ns.slot_date, slot_time: `${ns.start_time}-${ns.end_time}`, proposed_slot: null, status: "confirmed", hold_expires_at: null, updated_at: utcNowIso() },
        $push: { status_history: historyEntry("confirmed", req.currentUser.uid, `Farmer accepted alternative slot ${ns.slot_date}.`) },
      },
      { new: true }
    ).lean();
    emitToUser(bk.facility_owner_uid, "booking:updated", updated);
    return apiSuccess(res, { booking: updated }, "Alternative slot accepted and booking confirmed.");
  } catch (err) {
    return next(err);
  }
}

async function cancelBooking(req, res, next) {
  try {
    const bk = await Booking.findOne({ booking_id: req.params.booking_id }).lean();
    if (!bk) return apiError(res, "Booking not found.", 404, "NOT_FOUND");
    if (req.currentUser.role !== "admin" && bk.farmer_id !== req.currentUser.uid) return apiError(res, "Access denied.", 403, "FORBIDDEN");
    if (["cancelled", "rejected", "expired", "completed"].includes(bk.status)) return apiError(res, `Booking is already ${bk.status}.`, 400, "ALREADY_CLOSED");

    const reason = cleanStr(req.body?.reason, 240) || "Cancelled by user.";
    if (bk.capacity_reserved && !bk.capacity_released) await releaseCapacityAtomic(bk.facility_id, bk.slot_id, bk.quantity_tonnes);

    const now = utcNowIso();
    const updated = await Booking.findOneAndUpdate(
      { booking_id: bk.booking_id },
      {
        $set: { status: "cancelled", cancellation_reason: reason, capacity_released: true, updated_at: now },
        $push: { status_history: historyEntry("cancelled", req.currentUser.uid, reason) },
      },
      { new: true }
    ).lean();
    await Payment.updateMany({ booking_id: bk.booking_id, status: { $in: ["estimated", "pending"] } }, { $set: { status: "cancelled", updated_at: now } });
    await createNotification({ recipientUid: bk.facility_owner_uid, title: `Booking Cancelled (${bk.booking_ref})`, message: `Cancelled (${bk.quantity_tonnes}t released). Reason: ${reason}`, category: "booking", linkSection: "bookings" });
    emitToUser(bk.facility_owner_uid, "booking:updated", updated);
    await logAudit({ actorUid: req.currentUser.uid, actorRole: req.currentUser.role, action: "BOOKING_CANCELLED", targetCollection: "bookings", targetId: bk.booking_id, details: `Cancelled ${bk.booking_ref}: ${reason}` });
    return apiSuccess(res, { booking: updated }, "Booking cancelled and capacity released.");
  } catch (err) {
    return next(err);
  }
}

async function rescheduleBooking(req, res, next) {
  try {
    const bk = await Booking.findOne({ booking_id: req.params.booking_id }).lean();
    if (!bk || bk.farmer_id !== req.currentUser.uid) return apiError(res, "Booking not found.", 404, "NOT_FOUND");
    if (!["pending_confirmation", "confirmed"].includes(bk.status)) return apiError(res, "Only active bookings can be rescheduled.", 400, "INVALID_TRANSITION");

    const newSlotId = cleanStr(req.body?.new_slot_id, 60);
    if (!newSlotId || newSlotId === bk.slot_id) return apiError(res, "Select a different open slot to reschedule.", 400, "INVALID_SLOT");

    let reserved;
    try {
      reserved = await reserveCapacityAtomic(bk.facility_id, newSlotId, bk.quantity_tonnes);
    } catch (err) {
      return apiError(res, err.message, 409, "CAPACITY_CONFLICT");
    }
    await releaseCapacityAtomic(bk.facility_id, bk.slot_id, bk.quantity_tonnes);

    const updated = await Booking.findOneAndUpdate(
      { booking_id: bk.booking_id },
      {
        $set: {
          slot_id: newSlotId,
          slot_ref: reserved.slot._id,
          slot_date: reserved.slot.slot_date,
          slot_time: `${reserved.slot.start_time}-${reserved.slot.end_time}`,
          status: "pending_confirmation",
          hold_expires_at: new Date(Date.now() + DEFAULT_HOLD_MINUTES * 60000).toISOString(),
          updated_at: utcNowIso(),
        },
        $push: { status_history: historyEntry("pending_confirmation", req.currentUser.uid, `Rescheduled to ${reserved.slot.slot_date}.`) },
      },
      { new: true }
    ).lean();
    emitToUser(bk.facility_owner_uid, "booking:updated", updated);
    return apiSuccess(res, { booking: updated }, "Booking rescheduled and awaits facility confirmation.");
  } catch (err) {
    return next(err);
  }
}

module.exports = {
  expireStaleHolds,
  triggerExpireStale,
  listBookings,
  getBooking,
  createBooking,
  approveLoadSplit,
  facilityRespond,
  acceptAlternative,
  cancelBooking,
  rescheduleBooking,
};
