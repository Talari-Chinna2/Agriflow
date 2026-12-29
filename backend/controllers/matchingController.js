const Crop = require("../models/Crop");
const CropRequest = require("../models/CropRequest");
const Facility = require("../models/Facility");
const FacilityCapacity = require("../models/FacilityCapacity");
const FacilityRequirement = require("../models/FacilityRequirement");
const Match = require("../models/Match");
const { logAudit } = require("../services/auditService");
const { validateOptionalGps } = require("../services/domainService");
const { computeRoadDistance, estimateLogisticsCost, matchFacilityToFarmers, matchFarmerToFacilities } = require("../services/matchingService");
const { createNotification } = require("../services/notificationService");
const { apiError, apiSuccess, generateId, utcNowIso } = require("../utils/helpers");
const { cleanStr, cleanStrList, parseIsoDate, parseNonNegativeNumber, parsePositiveNumber } = require("../utils/validators");

async function recommendFacilities(req, res, next) {
  try {
    const cr = await CropRequest.findOne({ request_id: req.params.request_id }).lean();
    if (!cr) return apiError(res, "Crop availability request not found.", 404, "NOT_FOUND");
    if (req.currentUser.role === "farmer" && cr.farmer_id !== req.currentUser.uid) {
      return apiError(res, "You can only view matches for your own crop requests.", 403, "FORBIDDEN");
    }
    if (["transporter", "driver"].includes(req.currentUser.role)) return apiError(res, "Access denied.", 403, "FORBIDDEN_ROLE");

    const customWeights = req.body?.weights || (req.query.w_c ? {
      capacity: req.query.w_c,
      distance: req.query.w_d,
      waiting_time: req.query.w_w,
      total_cost: req.query.w_t,
    } : null);
    const storageDays = Math.max(0, Math.min(180, parseInt(req.body?.storage_days ?? req.query.storage_days ?? 1, 10) || 1));

    const [facilities, allSlots, cropDoc, offers] = await Promise.all([
      Facility.find({}).lean(),
      FacilityCapacity.find({}).lean(),
      Crop.findOne({ crop_id: cr.crop_id }).lean(),
      Match.find({ request_id: cr.request_id, status: { $in: ["offer_sent", "accepted"] } }).lean(),
    ]);

    const verifiedOfferMap = {};
    for (const o of offers) {
      if (o.offered_price_per_tonne) verifiedOfferMap[o.facility_id] = o.offered_price_per_tonne;
    }

    const result = await matchFarmerToFacilities({
      cropRequest: cr,
      facilities,
      allSlots,
      cropDoc,
      weights: customWeights,
      storageDays,
      verifiedOfferMap,
    });
    result.crop_request = cr;
    result.is_simulated = false;
    return apiSuccess(res, result, "Facility recommendations generated.");
  } catch (err) {
    return next(err);
  }
}

async function routeDistance(req, res, next) {
  try {
    const [origin, e1] = validateOptionalGps(req.body?.origin);
    const [dest, e2] = validateOptionalGps(req.body?.destination);
    if (e1 || e2) return apiError(res, e1 || e2, 400, "VALIDATION_ERROR");
    if (!origin || !dest) return apiError(res, "Both origin and destination GPS coordinates are required.", 400, "MISSING_GPS");
    return apiSuccess(res, await computeRoadDistance(origin, dest), "Route calculated.");
  } catch (err) {
    return next(err);
  }
}

async function calculateCost(req, res, next) {
  try {
    const fac = await Facility.findOne({ facility_id: cleanStr(req.body?.facility_id, 60) }).lean();
    if (!fac) return apiError(res, "Facility not found.", 404, "NOT_FOUND");
    const [qty, qErr] = parsePositiveNumber(req.body?.quantity_tonnes, "Quantity (tonnes)", 10000);
    const [distKm, dErr] = parseNonNegativeNumber(req.body?.distance_km ?? 25, "Distance (km)", 5000);
    if (qErr || dErr) return apiError(res, qErr || dErr, 400, "VALIDATION_ERROR");

    const storageDays = Math.max(0, Math.min(365, parseInt(req.body?.storage_days ?? 1, 10) || 1));
    let tOverride = null;
    if (req.body?.transport_cost_override !== undefined && req.body?.transport_cost_override !== null && req.body?.transport_cost_override !== "") {
      const [v, err] = parseNonNegativeNumber(req.body.transport_cost_override, "Transport quotation");
      if (err) return apiError(res, err, 400, "VALIDATION_ERROR");
      tOverride = v;
    }
    let offerPrice = null;
    if (req.body?.verified_offer_price_per_tonne !== undefined && req.body?.verified_offer_price_per_tonne !== null && req.body?.verified_offer_price_per_tonne !== "") {
      const [v, err] = parsePositiveNumber(req.body.verified_offer_price_per_tonne, "Offer price", 500000);
      if (err) return apiError(res, err, 400, "VALIDATION_ERROR");
      offerPrice = v;
    }
    const est = estimateLogisticsCost(fac, qty, distKm, storageDays, tOverride, offerPrice);
    est.facility_name = fac.name;
    return apiSuccess(res, est, "Logistics cost estimate calculated.");
  } catch (err) {
    return next(err);
  }
}

async function listRequirements(req, res, next) {
  try {
    const filter = {};
    if (req.currentUser.role === "facility_operator") filter.owner_uid = req.currentUser.uid;
    else if (req.currentUser.role === "farmer") filter.status = "open";
    const items = await FacilityRequirement.find(filter).sort({ created_at: -1 }).limit(200).lean();
    return apiSuccess(res, { requirements: items, count: items.length, is_simulated: false });
  } catch (err) {
    return next(err);
  }
}

async function createRequirement(req, res, next) {
  try {
    const fac = await Facility.findOne({ facility_id: cleanStr(req.body?.facility_id, 60) }).lean();
    if (!fac || fac.owner_uid !== req.currentUser.uid) return apiError(res, "Select one of your registered facilities.", 403, "FORBIDDEN");
    const cropId = cleanStr(req.body?.crop_id, 40).toLowerCase();
    if (!(fac.accepted_crops || []).includes(cropId)) {
      return apiError(res, `Your facility does not list '${cropId}' as an accepted crop.`, 400, "CROP_INCOMPATIBLE");
    }
    const [qty, qErr] = parsePositiveNumber(req.body?.required_quantity_tonnes, "Required quantity (tonnes)", 50000);
    if (qErr) return apiError(res, qErr, 400, "VALIDATION_ERROR");
    const [deliveryBy, dErr] = parseIsoDate(req.body?.delivery_by_date, "Delivery by date", true);
    if (dErr) return apiError(res, dErr, 400, "VALIDATION_ERROR");
    const [pMin, e1] = parseNonNegativeNumber(req.body?.expected_price_min_per_tonne ?? 0, "Min price");
    const [pMax, e2] = parseNonNegativeNumber(req.body?.expected_price_max_per_tonne ?? 0, "Max price");
    if (e1 || e2 || (pMin && pMax && pMin > pMax)) return apiError(res, "Enter a valid expected price range (min <= max).", 400, "VALIDATION_ERROR");

    const now = utcNowIso();
    const doc = await FacilityRequirement.create({
      requirement_id: generateId("proc"),
      facility_id: fac.facility_id,
      facility_ref: fac._id,
      facility_name: fac.name,
      owner_uid: req.currentUser.uid,
      owner_ref: req.currentUser._id,
      crop_id: cropId,
      variety: cleanStr(req.body?.variety, 80),
      required_quantity_tonnes: qty,
      accepted_grades: cleanStrList(req.body?.accepted_grades, 10),
      expected_price_min_per_tonne: pMin || 0,
      expected_price_max_per_tonne: pMax || 0,
      delivery_by_date: deliveryBy,
      notes: cleanStr(req.body?.notes, 300),
      status: "open",
      created_at: now,
      updated_at: now,
    });

    const openRequests = await CropRequest.find({ status: "open" }).lean();
    const matched = await matchFacilityToFarmers(doc.toObject(), fac, openRequests);
    const notified = new Set();
    for (const m of matched) {
      if (!notified.has(m.farmer_id)) {
        notified.add(m.farmer_id);
        await createNotification({
          recipientUid: m.farmer_id,
          title: `New ${cropId.toUpperCase()} Demand Match`,
          message: `${fac.name} needs ${qty}t ${doc.variety || cropId}. Suggestion only — no booking created.`,
          category: "match",
          linkSection: "matches",
          meta: { requirement_id: doc.requirement_id },
        });
      }
    }
    await logAudit({ actorUid: req.currentUser.uid, actorRole: req.currentUser.role, action: "PROCUREMENT_PUBLISHED", targetCollection: "facility_requirements", targetId: doc.requirement_id, details: `Published ${qty}t ${cropId} requirement (${matched.length} lots matched).` });
    return apiSuccess(res, { requirement: doc.toObject(), matched_farmers: matched, match_count: matched.length }, `Procurement requirement published. Found ${matched.length} compatible farmer lot(s).`, 201);
  } catch (err) {
    return next(err);
  }
}

async function closeRequirement(req, res, next) {
  try {
    const doc = await FacilityRequirement.findOne({ requirement_id: req.params.req_id }).lean();
    if (!doc) return apiError(res, "Procurement requirement not found.", 404, "NOT_FOUND");
    if (req.currentUser.role !== "admin" && doc.owner_uid !== req.currentUser.uid) return apiError(res, "Access denied.", 403, "FORBIDDEN");
    const updated = await FacilityRequirement.findOneAndUpdate({ requirement_id: doc.requirement_id }, { $set: { status: "closed", updated_at: utcNowIso() } }, { new: true }).lean();
    return apiSuccess(res, { requirement: updated }, "Procurement requirement closed.");
  } catch (err) {
    return next(err);
  }
}

async function getRequirementMatches(req, res, next) {
  try {
    const doc = await FacilityRequirement.findOne({ requirement_id: req.params.req_id }).lean();
    if (!doc) return apiError(res, "Procurement requirement not found.", 404, "NOT_FOUND");
    if (req.currentUser.role !== "admin" && doc.owner_uid !== req.currentUser.uid) return apiError(res, "Access denied.", 403, "FORBIDDEN");
    const [fac, openReqs] = await Promise.all([
      Facility.findOne({ facility_id: doc.facility_id }).lean(),
      CropRequest.find({ status: "open" }).lean(),
    ]);
    const matched = await matchFacilityToFarmers(doc, fac || {}, openReqs);
    const totalTonnes = Math.round(matched.reduce((s, m) => s + m.available_quantity_tonnes, 0) * 100) / 100;
    return apiSuccess(res, {
      requirement: doc,
      matched_farmers: matched,
      total_matched_tonnes: totalTonnes,
      covers_full_requirement: totalTonnes >= doc.required_quantity_tonnes,
    }, "Matched farmers loaded.");
  } catch (err) {
    return next(err);
  }
}

async function sendOffer(req, res, next) {
  try {
    const proc = await FacilityRequirement.findOne({ requirement_id: cleanStr(req.body?.requirement_id, 60) }).lean();
    const cr = await CropRequest.findOne({ request_id: cleanStr(req.body?.request_id, 60) }).lean();
    if (!proc || !cr) return apiError(res, "Requirement or farmer crop request not found.", 404, "NOT_FOUND");
    if (proc.owner_uid !== req.currentUser.uid) return apiError(res, "Access denied.", 403, "FORBIDDEN");

    const [qty, qErr] = parsePositiveNumber(req.body?.offered_quantity_tonnes ?? cr.quantity_tonnes, "Offered quantity");
    const [price, pErr] = parsePositiveNumber(req.body?.offered_price_per_tonne, "Offered price per tonne (INR)", 500000);
    if (qErr || pErr) return apiError(res, qErr || pErr, 400, "VALIDATION_ERROR");

    const fac = await Facility.findOne({ facility_id: proc.facility_id }).lean();
    const now = utcNowIso();
    const offer = await Match.create({
      match_id: generateId("mch"),
      direction: "facility_to_farmer",
      requirement_id: proc.requirement_id,
      requirement_ref: proc._id,
      facility_id: proc.facility_id,
      facility_ref: fac?._id || null,
      facility_name: proc.facility_name,
      facility_owner_uid: req.currentUser.uid,
      facility_verified: fac?.verification_status === "verified",
      request_id: cr.request_id,
      request_ref: cr._id,
      farmer_id: cr.farmer_id,
      farmer_name: cr.farmer_name || "Farmer",
      crop_id: cr.crop_id,
      variety: cr.variety || "",
      offered_quantity_tonnes: qty,
      offered_price_per_tonne: price,
      notes: cleanStr(req.body?.notes, 240),
      status: "offer_sent",
      is_binding: false,
      created_at: now,
      updated_at: now,
    });
    await createNotification({
      recipientUid: cr.farmer_id,
      title: `Procurement Offer from ${proc.facility_name}`,
      message: `Offer: ${qty}t ${cr.variety || cr.crop_id} at ₹${Math.round(price).toLocaleString()}/t. Accept or reject in Matches.`,
      category: "offer",
      linkSection: "matches",
      meta: { match_id: offer.match_id },
    });
    await logAudit({ actorUid: req.currentUser.uid, actorRole: req.currentUser.role, action: "PROCUREMENT_OFFER_SENT", targetCollection: "matches", targetId: offer.match_id, details: `Sent offer ₹${price}/t for ${qty}t.` });
    return apiSuccess(res, { offer: offer.toObject() }, "Procurement offer sent to farmer (non-binding until accepted).", 201);
  } catch (err) {
    return next(err);
  }
}

async function listOffers(req, res, next) {
  try {
    const filter = {};
    if (req.currentUser.role === "farmer") filter.farmer_id = req.currentUser.uid;
    else if (req.currentUser.role === "facility_operator") filter.facility_owner_uid = req.currentUser.uid;
    else if (req.currentUser.role !== "admin") return apiError(res, "Access denied.", 403, "FORBIDDEN_ROLE");
    const offers = await Match.find(filter).sort({ created_at: -1 }).limit(200).lean();
    return apiSuccess(res, { offers, count: offers.length });
  } catch (err) {
    return next(err);
  }
}

async function respondOffer(req, res, next) {
  try {
    const offer = await Match.findOne({ match_id: req.params.match_id }).lean();
    if (!offer || offer.farmer_id !== req.currentUser.uid) return apiError(res, "Offer not found.", 404, "NOT_FOUND");
    if (offer.status !== "offer_sent") return apiError(res, `Offer has already been ${offer.status}.`, 400, "OFFER_CLOSED");
    const decision = cleanStr(req.body?.decision, 20).toLowerCase();
    if (!["accepted", "rejected"].includes(decision)) return apiError(res, "Decision must be 'accepted' or 'rejected'.", 400, "INVALID_DECISION");

    const updated = await Match.findOneAndUpdate(
      { match_id: offer.match_id },
      { $set: { status: decision, is_binding: decision === "accepted", updated_at: utcNowIso() } },
      { new: true }
    ).lean();
    await createNotification({
      recipientUid: offer.facility_owner_uid,
      title: `Offer ${decision.toUpperCase()} by Farmer`,
      message: `${offer.farmer_name} ${decision} your offer for ${offer.offered_quantity_tonnes}t ${offer.variety || offer.crop_id}.`,
      category: "offer",
      linkSection: "procurement",
    });
    return apiSuccess(res, { offer: updated }, `Offer ${decision}.`);
  } catch (err) {
    return next(err);
  }
}

module.exports = {
  recommendFacilities,
  routeDistance,
  calculateCost,
  listRequirements,
  createRequirement,
  closeRequirement,
  getRequirementMatches,
  sendOffer,
  listOffers,
  respondOffer,
};
