const Crop = require("../models/Crop");
const Facility = require("../models/Facility");
const FacilityCapacity = require("../models/FacilityCapacity");
const { logAudit } = require("../services/auditService");
const { createNotification } = require("../services/notificationService");
const { apiError, apiSuccess, generateId, utcNowIso } = require("../utils/helpers");
const { cleanStr, parseNonNegativeNumber, validateFacility, validateSlot } = require("../utils/validators");

async function activeCropIds() {
  const crops = await Crop.find({ is_active: true }).select("crop_id").lean();
  return new Set(crops.map((c) => c.crop_id));
}

function isOwnerOrAdmin(user, fac) {
  return user.role === "admin" || fac.owner_uid === user.uid;
}

async function listFacilities(req, res, next) {
  try {
    const user = req.currentUser;
    const mine = String(req.query.mine || "false").toLowerCase() === "true";
    const filter = {};

    if (user.role === "facility_operator" && mine) {
      filter.owner_uid = user.uid;
    } else if (user.role === "admin") {
      // see all
    } else if (user.role === "facility_operator") {
      filter.$or = [{ owner_uid: user.uid }, { is_active: true }];
    } else {
      filter.is_active = true;
      filter.verification_status = "verified";
    }

    if (req.query.crop_id) filter.accepted_crops = String(req.query.crop_id).toLowerCase();
    if (req.query.facility_type) filter.facility_type = String(req.query.facility_type).toLowerCase();
    if (req.query.verification_status) filter.verification_status = String(req.query.verification_status).toLowerCase();

    const facilities = await Facility.find(filter).limit(200).lean();
    facilities.sort((a, b) => (a.verification_status === "verified" ? 0 : 1) - (b.verification_status === "verified" ? 0 : 1) || Number(b.available_capacity_tonnes || 0) - Number(a.available_capacity_tonnes || 0));
    return apiSuccess(res, { facilities, count: facilities.length, is_simulated: false }, "Facilities loaded.");
  } catch (err) {
    return next(err);
  }
}

async function getFacility(req, res, next) {
  try {
    const fac = await Facility.findOne({ facility_id: req.params.facility_id }).lean();
    if (!fac) return apiError(res, "Facility not found.", 404, "NOT_FOUND");
    if (!isOwnerOrAdmin(req.currentUser, fac) && !(fac.is_active && fac.verification_status === "verified")) {
      return apiError(res, "Facility is not currently verified or active.", 403, "FORBIDDEN");
    }
    const slots = await FacilityCapacity.find({ facility_id: fac.facility_id }).sort({ slot_date: 1, start_time: 1 }).lean();
    return apiSuccess(res, { facility: fac, slots, is_simulated: false }, "Facility details loaded.");
  } catch (err) {
    return next(err);
  }
}

async function createFacility(req, res, next) {
  try {
    const { cleaned, errors } = validateFacility(req.body || {}, await activeCropIds());
    if (Object.keys(errors).length) return apiError(res, "Please fix facility validation errors.", 400, "VALIDATION_ERROR", errors);
    const now = utcNowIso();
    const doc = await Facility.create({
      facility_id: generateId("fac"),
      owner_uid: req.currentUser.uid,
      owner_ref: req.currentUser._id,
      ...cleaned,
      verification_status: "pending",
      is_active: false,
      last_capacity_updated_at: now,
      created_at: now,
      updated_at: now,
    });
    await logAudit({ actorUid: req.currentUser.uid, actorRole: req.currentUser.role, action: "FACILITY_REGISTERED", targetCollection: "facilities", targetId: doc.facility_id, details: `Registered '${doc.name}' awaiting admin verification.` });
    return apiSuccess(res, { facility: doc.toObject(), is_simulated: false }, "Facility registered and submitted for admin verification.", 201);
  } catch (err) {
    return next(err);
  }
}

async function updateFacility(req, res, next) {
  try {
    const existing = await Facility.findOne({ facility_id: req.params.facility_id }).lean();
    if (!existing) return apiError(res, "Facility not found.", 404, "NOT_FOUND");
    if (!isOwnerOrAdmin(req.currentUser, existing)) return apiError(res, "You can only modify your own facility.", 403, "FORBIDDEN");

    const payload = req.body || {};
    if (req.currentUser.role !== "admin") {
      const attempted = ["verification_status", "is_verified", "owner_uid"].filter((k) => k in payload);
      if (attempted.length) return apiError(res, `Only administrators can modify: ${attempted.join(", ")}.`, 403, "PROTECTED_FIELD");
    }

    const merged = { ...existing, ...payload };
    if (payload.charges && typeof payload.charges === "object") merged.charges = { ...(existing.charges || {}), ...payload.charges };
    const { cleaned, errors } = validateFacility(merged, await activeCropIds());
    if (Object.keys(errors).length) return apiError(res, "Please fix facility validation errors.", 400, "VALIDATION_ERROR", errors);

    const now = utcNowIso();
    const updates = { ...cleaned, updated_at: now };
    if (cleaned.total_capacity_tonnes !== existing.total_capacity_tonnes || cleaned.available_capacity_tonnes !== existing.available_capacity_tonnes) {
      updates.last_capacity_updated_at = now;
    }

    const updated = await Facility.findOneAndUpdate({ facility_id: existing.facility_id }, { $set: updates }, { new: true }).lean();
    await logAudit({ actorUid: req.currentUser.uid, actorRole: req.currentUser.role, action: "FACILITY_UPDATED", targetCollection: "facilities", targetId: existing.facility_id, details: `Updated '${updated.name}'.` });
    return apiSuccess(res, { facility: updated }, "Facility updated successfully.");
  } catch (err) {
    return next(err);
  }
}

async function updateFacilityCapacity(req, res, next) {
  try {
    const existing = await Facility.findOne({ facility_id: req.params.facility_id }).lean();
    if (!existing) return apiError(res, "Facility not found.", 404, "NOT_FOUND");
    if (!isOwnerOrAdmin(req.currentUser, existing)) return apiError(res, "Access denied.", 403, "FORBIDDEN");

    const [totCap, e1] = parseNonNegativeNumber(req.body?.total_capacity_tonnes ?? existing.total_capacity_tonnes, "Total capacity (tonnes)", 500000);
    const [availCap, e2] = parseNonNegativeNumber(req.body?.available_capacity_tonnes ?? existing.available_capacity_tonnes, "Available capacity (tonnes)", 500000);
    if (e1 || e2) return apiError(res, e1 || e2, 400, "VALIDATION_ERROR");
    if (availCap > totCap) return apiError(res, "Available capacity cannot exceed total capacity.", 400, "CAPACITY_OVERFLOW");

    const now = utcNowIso();
    const updated = await Facility.findOneAndUpdate(
      { facility_id: existing.facility_id },
      { $set: { total_capacity_tonnes: totCap, available_capacity_tonnes: availCap, last_capacity_updated_at: now, updated_at: now } },
      { new: true }
    ).lean();
    await logAudit({ actorUid: req.currentUser.uid, actorRole: req.currentUser.role, action: "CAPACITY_UPDATED", targetCollection: "facilities", targetId: existing.facility_id, details: `Capacity updated: ${availCap}t / ${totCap}t available.` });
    return apiSuccess(res, { facility: updated }, "Facility capacity updated.");
  } catch (err) {
    return next(err);
  }
}

async function submitForVerification(req, res, next) {
  try {
    const existing = await Facility.findOne({ facility_id: req.params.facility_id }).lean();
    if (!existing) return apiError(res, "Facility not found.", 404, "NOT_FOUND");
    if (existing.owner_uid !== req.currentUser.uid) return apiError(res, "Access denied.", 403, "FORBIDDEN");
    const updated = await Facility.findOneAndUpdate(
      { facility_id: existing.facility_id },
      { $set: { verification_status: "pending", verification_notes: "", updated_at: utcNowIso() } },
      { new: true }
    ).lean();
    return apiSuccess(res, { facility: updated }, "Submitted for admin verification.");
  } catch (err) {
    return next(err);
  }
}

async function adminVerifyFacility(req, res, next) {
  try {
    const existing = await Facility.findOne({ facility_id: req.params.facility_id }).lean();
    if (!existing) return apiError(res, "Facility not found.", 404, "NOT_FOUND");
    const decision = cleanStr(req.body?.decision, 20).toLowerCase();
    const notes = cleanStr(req.body?.notes, 300);
    if (!["verified", "rejected"].includes(decision)) return apiError(res, "Decision must be 'verified' or 'rejected'.", 400, "INVALID_DECISION");

    const now = utcNowIso();
    const updated = await Facility.findOneAndUpdate(
      { facility_id: existing.facility_id },
      { $set: { verification_status: decision, is_active: decision === "verified", verification_notes: notes, verified_by: req.currentUser.uid, verified_at: now, updated_at: now } },
      { new: true }
    ).lean();

    await createNotification({
      recipientUid: existing.owner_uid,
      title: `Facility Verification: ${decision.toUpperCase()}`,
      message: `${existing.name} has been marked ${decision}. ${notes}`.trim(),
      category: "verification",
      linkSection: "facility-profile",
    });
    await logAudit({ actorUid: req.currentUser.uid, actorRole: "admin", action: `FACILITY_${decision.toUpperCase()}`, targetCollection: "facilities", targetId: existing.facility_id, details: `Admin marked '${existing.name}' as ${decision}. ${notes}`.trim() });
    return apiSuccess(res, { facility: updated }, `Facility marked as ${decision}.`);
  } catch (err) {
    return next(err);
  }
}

async function listSlots(req, res, next) {
  try {
    const fac = await Facility.findOne({ facility_id: req.params.facility_id }).lean();
    if (!fac) return apiError(res, "Facility not found.", 404, "NOT_FOUND");
    if (!isOwnerOrAdmin(req.currentUser, fac) && !(fac.is_active && fac.verification_status === "verified")) {
      return apiError(res, "Facility is not active/verified.", 403, "FORBIDDEN");
    }
    const slots = await FacilityCapacity.find({ facility_id: fac.facility_id }).sort({ slot_date: 1, start_time: 1 }).lean();
    return apiSuccess(res, { slots, count: slots.length, is_simulated: false }, "Delivery slots loaded.");
  } catch (err) {
    return next(err);
  }
}

async function createSlot(req, res, next) {
  try {
    const fac = await Facility.findOne({ facility_id: req.params.facility_id }).lean();
    if (!fac) return apiError(res, "Facility not found.", 404, "NOT_FOUND");
    if (!isOwnerOrAdmin(req.currentUser, fac)) return apiError(res, "Access denied.", 403, "FORBIDDEN");

    const { cleaned, errors } = validateSlot(req.body || {}, fac);
    if (Object.keys(errors).length) return apiError(res, "Please fix delivery slot errors.", 400, "VALIDATION_ERROR", errors);
    const now = utcNowIso();
    const doc = await FacilityCapacity.create({
      slot_id: generateId("slot"),
      facility_id: fac.facility_id,
      facility_ref: fac._id,
      ...cleaned,
      reserved_capacity_tonnes: 0,
      created_at: now,
      updated_at: now,
    });
    await logAudit({ actorUid: req.currentUser.uid, actorRole: req.currentUser.role, action: "SLOT_PUBLISHED", targetCollection: "facility_capacities", targetId: doc.slot_id, details: `Published slot ${doc.slot_date} ${doc.start_time}-${doc.end_time} (${doc.max_capacity_tonnes}t).` });
    return apiSuccess(res, { slot: doc.toObject() }, "Delivery slot published.", 201);
  } catch (err) {
    return next(err);
  }
}

async function updateSlot(req, res, next) {
  try {
    const fac = await Facility.findOne({ facility_id: req.params.facility_id }).lean();
    if (!fac) return apiError(res, "Facility not found.", 404, "NOT_FOUND");
    if (!isOwnerOrAdmin(req.currentUser, fac)) return apiError(res, "Access denied.", 403, "FORBIDDEN");

    const existing = await FacilityCapacity.findOne({ slot_id: req.params.slot_id, facility_id: fac.facility_id }).lean();
    if (!existing) return apiError(res, "Delivery slot not found.", 404, "NOT_FOUND");

    const { cleaned, errors } = validateSlot({ ...existing, ...(req.body || {}) }, fac);
    if (Object.keys(errors).length) return apiError(res, "Please fix delivery slot errors.", 400, "VALIDATION_ERROR", errors);
    cleaned.updated_at = utcNowIso();
    const updated = await FacilityCapacity.findOneAndUpdate({ slot_id: existing.slot_id }, { $set: cleaned }, { new: true }).lean();
    return apiSuccess(res, { slot: updated }, "Delivery slot updated.");
  } catch (err) {
    return next(err);
  }
}

async function deleteSlot(req, res, next) {
  try {
    const fac = await Facility.findOne({ facility_id: req.params.facility_id }).lean();
    if (!fac) return apiError(res, "Facility not found.", 404, "NOT_FOUND");
    if (!isOwnerOrAdmin(req.currentUser, fac)) return apiError(res, "Access denied.", 403, "FORBIDDEN");
    const deleted = await FacilityCapacity.findOneAndDelete({ slot_id: req.params.slot_id, facility_id: fac.facility_id });
    if (!deleted) return apiError(res, "Delivery slot not found.", 404, "NOT_FOUND");
    return apiSuccess(res, {}, "Delivery slot removed.");
  } catch (err) {
    return next(err);
  }
}

module.exports = {
  listFacilities,
  getFacility,
  createFacility,
  updateFacility,
  updateFacilityCapacity,
  submitForVerification,
  adminVerifyFacility,
  listSlots,
  createSlot,
  updateSlot,
  deleteSlot,
};
