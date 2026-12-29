const Crop = require("../models/Crop");
const CropRequest = require("../models/CropRequest");
const Farmer = require("../models/Farmer");
const MangoVariety = require("../models/MangoVariety");
const User = require("../models/User");
const { logAudit } = require("../services/auditService");
const { computeHarvestUrgency, getMangoSeason } = require("../services/domainService");
const { apiError, apiSuccess, generateId, utcNowIso } = require("../utils/helpers");
const { validateCropRequest, validateFarmerProfile } = require("../utils/validators");

async function activeCropMap() {
  const crops = await Crop.find({ is_active: true }).lean();
  const map = new Map();
  for (const c of crops) map.set(c.crop_id, c);
  return map;
}

async function getFarmerProfile(req, res, next) {
  try {
    const targetId = req.currentUser.role === "admin" && req.query.farmer_id ? req.query.farmer_id : req.currentUser.uid;
    const profile = await Farmer.findOne({ farmer_id: targetId }).lean();
    if (!profile) return apiError(res, "Farmer profile not found.", 404, "NOT_FOUND");
    return apiSuccess(res, { farmer: profile, is_simulated: false }, "Farmer profile loaded.");
  } catch (err) {
    return next(err);
  }
}

async function updateFarmerProfile(req, res, next) {
  try {
    const uid = req.currentUser.uid;
    const existing = (await Farmer.findOne({ farmer_id: uid }).lean()) || {};
    const { cleaned, errors } = validateFarmerProfile({ ...existing, ...(req.body || {}) });
    if (Object.keys(errors).length) {
      return apiError(res, "Please fix the profile validation errors.", 400, "VALIDATION_ERROR", errors);
    }

    const now = utcNowIso();
    const saved = await Farmer.findOneAndUpdate(
      { farmer_id: uid },
      {
        $set: {
          farmer_id: uid,
          user_id: uid,
          user_ref: req.currentUser._id,
          ...cleaned,
          updated_at: now,
        },
        $setOnInsert: { created_at: now, is_simulated: false },
      },
      { new: true, upsert: true }
    ).lean();

    await User.updateOne(
      { uid },
      {
        $set: {
          display_name: cleaned.full_name,
          phone: cleaned.mobile_number,
          village: cleaned.village,
          district: cleaned.district,
          state: cleaned.state,
          updated_at: now,
        },
      }
    );

    await logAudit({ actorUid: uid, actorRole: req.currentUser.role, action: "FARMER_PROFILE_UPDATED", targetCollection: "farmers", targetId: uid, details: "Updated farm & location profile." });
    return apiSuccess(res, { farmer: saved, is_simulated: false }, "Farmer profile saved successfully.");
  } catch (err) {
    return next(err);
  }
}

async function listCropRequests(req, res, next) {
  try {
    const role = req.currentUser.role;
    const filter = {};
    if (role === "farmer") filter.farmer_id = req.currentUser.uid;
    else if (role === "facility_operator") filter.status = "open";
    else if (role !== "admin") return apiError(res, "Access denied for this role.", 403, "FORBIDDEN_ROLE");

    if (req.query.crop_id) filter.crop_id = String(req.query.crop_id).toLowerCase();
    if (req.query.status && role !== "facility_operator") filter.status = String(req.query.status).toLowerCase();

    const requests = await CropRequest.find(filter).sort({ created_at: -1 }).limit(300).lean();
    return apiSuccess(res, { requests, count: requests.length, is_simulated: false }, "Crop availability requests loaded.");
  } catch (err) {
    return next(err);
  }
}

async function getCropRequest(req, res, next) {
  try {
    const item = await CropRequest.findOne({ request_id: req.params.request_id }).lean();
    if (!item) return apiError(res, "Crop request not found.", 404, "NOT_FOUND");
    if (req.currentUser.role === "farmer" && item.farmer_id !== req.currentUser.uid) {
      return apiError(res, "You cannot view another farmer's crop request.", 403, "FORBIDDEN");
    }
    if (["transporter", "driver"].includes(req.currentUser.role)) return apiError(res, "Access denied.", 403, "FORBIDDEN_ROLE");
    return apiSuccess(res, { request: item, is_simulated: false });
  } catch (err) {
    return next(err);
  }
}

async function createCropRequest(req, res, next) {
  try {
    const cMap = await activeCropMap();
    const { cleaned, errors } = validateCropRequest(req.body || {}, new Set(cMap.keys()));
    if (Object.keys(errors).length) return apiError(res, "Please fix the crop request errors.", 400, "VALIDATION_ERROR", errors);

    const uid = req.currentUser.uid;
    const farmer = await Farmer.findOne({ farmer_id: uid }).lean();
    const cropDoc = cMap.get(cleaned.crop_id);
    let shelfDays = cleaned.expected_shelf_life_days || cropDoc.shelf_life_days_max || 7;
    if (cleaned.crop_id === "mango" && cleaned.variety && !cleaned.expected_shelf_life_days) {
      const mv = await MangoVariety.findOne({ name: new RegExp(`^${cleaned.variety}$`, "i") }).lean();
      if (mv?.shelf_life_days_max) shelfDays = mv.shelf_life_days_max;
    }

    const urgency = computeHarvestUrgency(cleaned.crop_id, cleaned.harvest_date, shelfDays, cleaned.ripeness, cleaned.crop_condition);
    const seasonInfo = cleaned.crop_id === "mango" ? getMangoSeason(cleaned.harvest_date) : null;
    const location = cleaned.location || farmer?.location || null;
    const pickupAddress = cleaned.pickup_address || [farmer?.village, farmer?.district, farmer?.state].filter(Boolean).join(", ");
    const now = utcNowIso();

    const doc = await CropRequest.create({
      request_id: generateId("req"),
      farmer_id: uid,
      farmer_ref: farmer?._id || null,
      user_ref: req.currentUser._id,
      farmer_name: farmer?.full_name || req.currentUser.display_name,
      ...cleaned,
      expected_shelf_life_days: parseInt(shelfDays, 10),
      remaining_quantity_tonnes: cleaned.quantity_tonnes,
      urgency,
      season_info: seasonInfo,
      pickup_address: pickupAddress,
      location,
      status: "open",
      is_simulated: false,
      created_at: now,
      updated_at: now,
    });

    await logAudit({ actorUid: uid, actorRole: req.currentUser.role, action: "CROP_REQUEST_CREATED", targetCollection: "crop_requests", targetId: doc.request_id, details: `Published ${doc.quantity_tonnes}t ${doc.crop_id} (${doc.variety || "standard"}) request.` });
    return apiSuccess(res, { request: doc.toObject(), is_simulated: false }, "Crop availability request created. Status is 'open' (not yet booked).", 201);
  } catch (err) {
    return next(err);
  }
}

async function updateCropRequest(req, res, next) {
  try {
    const existing = await CropRequest.findOne({ request_id: req.params.request_id }).lean();
    if (!existing) return apiError(res, "Crop request not found.", 404, "NOT_FOUND");
    if (existing.farmer_id !== req.currentUser.uid) return apiError(res, "You can only edit your own crop requests.", 403, "FORBIDDEN");
    if (existing.status !== "open") return apiError(res, "Only open crop requests can be edited.", 400, "REQUEST_LOCKED");

    const cMap = await activeCropMap();
    const { cleaned, errors } = validateCropRequest({ ...existing, ...(req.body || {}) }, new Set(cMap.keys()));
    if (Object.keys(errors).length) return apiError(res, "Please fix the crop request errors.", 400, "VALIDATION_ERROR", errors);

    const shelfDays = cleaned.expected_shelf_life_days || existing.expected_shelf_life_days || 7;
    const urgency = computeHarvestUrgency(cleaned.crop_id, cleaned.harvest_date, shelfDays, cleaned.ripeness, cleaned.crop_condition);
    const seasonInfo = cleaned.crop_id === "mango" ? getMangoSeason(cleaned.harvest_date) : null;

    const updated = await CropRequest.findOneAndUpdate(
      { request_id: existing.request_id },
      {
        $set: {
          ...cleaned,
          expected_shelf_life_days: parseInt(shelfDays, 10),
          remaining_quantity_tonnes: cleaned.quantity_tonnes,
          urgency,
          season_info: seasonInfo,
          updated_at: utcNowIso(),
        },
      },
      { new: true }
    ).lean();
    return apiSuccess(res, { request: updated }, "Crop request updated.");
  } catch (err) {
    return next(err);
  }
}

async function cancelCropRequest(req, res, next) {
  try {
    const existing = await CropRequest.findOne({ request_id: req.params.request_id }).lean();
    if (!existing) return apiError(res, "Crop request not found.", 404, "NOT_FOUND");
    if (req.currentUser.role === "farmer" && existing.farmer_id !== req.currentUser.uid) {
      return apiError(res, "You can only cancel your own crop requests.", 403, "FORBIDDEN");
    }
    const updated = await CropRequest.findOneAndUpdate(
      { request_id: existing.request_id },
      { $set: { status: "cancelled", updated_at: utcNowIso() } },
      { new: true }
    ).lean();
    await logAudit({ actorUid: req.currentUser.uid, actorRole: req.currentUser.role, action: "CROP_REQUEST_CANCELLED", targetCollection: "crop_requests", targetId: existing.request_id, details: `Cancelled ${existing.quantity_tonnes}t ${existing.crop_id} request.` });
    return apiSuccess(res, { request: updated }, "Crop request cancelled.");
  } catch (err) {
    return next(err);
  }
}

module.exports = { getFarmerProfile, updateFarmerProfile, listCropRequests, getCropRequest, createCropRequest, updateCropRequest, cancelCropRequest };
