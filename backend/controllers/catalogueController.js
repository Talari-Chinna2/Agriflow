const Crop = require("../models/Crop");
const MangoVariety = require("../models/MangoVariety");
const { logAudit } = require("../services/auditService");
const { CROP_CONDITIONS, FACILITY_TYPE_LABELS, QUALITY_GRADES, RIPENESS_LABELS } = require("../services/domainService");
const { apiError, apiSuccess, generateId, utcNowIso } = require("../utils/helpers");
const { cleanStr, validateCropPayload, validateMangoVarietyPayload } = require("../utils/validators");

async function catalogueMetadata(req, res) {
  return apiSuccess(res, {
    facility_types: Object.entries(FACILITY_TYPE_LABELS).map(([id, label]) => ({ id, label })),
    ripeness_stages: Object.entries(RIPENESS_LABELS).map(([id, label]) => ({ id, label })),
    quality_grades: QUALITY_GRADES,
    crop_conditions: CROP_CONDITIONS,
    consistent_unit: "tonnes",
  }, "Catalogue metadata loaded.");
}

async function listCrops(req, res, next) {
  try {
    const includeInactive = String(req.query.include_inactive || "false").toLowerCase() === "true";
    const filter = includeInactive ? {} : { is_active: true };
    const crops = await Crop.find(filter).lean();
    crops.sort((a, b) => {
      const pa = a.crop_id === "mango" || a.is_primary ? 0 : 1;
      const pb = b.crop_id === "mango" || b.is_primary ? 0 : 1;
      return pa - pb || String(a.name).localeCompare(String(b.name));
    });
    return apiSuccess(res, { crops, count: crops.length, is_simulated: false }, "Crop catalogue loaded.");
  } catch (err) {
    return next(err);
  }
}

async function createCrop(req, res, next) {
  try {
    const { cleaned, errors } = validateCropPayload(req.body || {}, true);
    if (Object.keys(errors).length) return apiError(res, "Invalid crop data.", 400, "VALIDATION_ERROR", errors);
    if (await Crop.findOne({ crop_id: cleaned.crop_id })) {
      return apiError(res, `Crop '${cleaned.crop_id}' already exists.`, 409, "CROP_EXISTS");
    }
    const now = utcNowIso();
    const doc = await Crop.create({ ...cleaned, created_at: now, updated_at: now });
    await logAudit({ actorUid: req.currentUser.uid, actorRole: req.currentUser.role, action: "CROP_CREATED", targetCollection: "crops", targetId: doc.crop_id, details: `Added crop '${doc.name}' to catalogue.` });
    return apiSuccess(res, { crop: doc.toObject() }, "Crop added to catalogue.", 201);
  } catch (err) {
    return next(err);
  }
}

async function updateCrop(req, res, next) {
  try {
    const existing = await Crop.findOne({ crop_id: req.params.crop_id }).lean();
    if (!existing) return apiError(res, "Crop not found.", 404, "NOT_FOUND");
    const { cleaned, errors } = validateCropPayload({ ...existing, ...(req.body || {}), crop_id: existing.crop_id }, true);
    if (Object.keys(errors).length) return apiError(res, "Invalid crop update.", 400, "VALIDATION_ERROR", errors);
    cleaned.updated_at = utcNowIso();
    const updated = await Crop.findOneAndUpdate({ crop_id: existing.crop_id }, { $set: cleaned }, { new: true }).lean();
    await logAudit({ actorUid: req.currentUser.uid, actorRole: req.currentUser.role, action: "CROP_UPDATED", targetCollection: "crops", targetId: existing.crop_id, details: `Updated crop '${updated.name}' (active=${updated.is_active}).` });
    return apiSuccess(res, { crop: updated }, "Crop updated.");
  } catch (err) {
    return next(err);
  }
}

async function listMangoVarieties(req, res, next) {
  try {
    const includeInactive = String(req.query.include_inactive || "false").toLowerCase() === "true";
    const filter = includeInactive ? {} : { is_active: true };
    const varieties = await MangoVariety.find(filter).lean();
    const priority = { Totapuri: 0, Banganapalli: 1, Alphonso: 2 };
    varieties.sort((a, b) => (priority[a.name] ?? 10) - (priority[b.name] ?? 10) || String(a.name).localeCompare(String(b.name)));
    return apiSuccess(res, { varieties, count: varieties.length, is_simulated: false }, "Mango varieties loaded.");
  } catch (err) {
    return next(err);
  }
}

async function createMangoVariety(req, res, next) {
  try {
    const { cleaned, errors } = validateMangoVarietyPayload(req.body || {});
    if (Object.keys(errors).length) return apiError(res, "Invalid mango variety data.", 400, "VALIDATION_ERROR", errors);
    const slug = cleanStr(cleaned.name, 40).toLowerCase().replace(/\s+/g, "_").replace(/[^a-z0-9_]/g, "");
    let varietyId = `var_${slug}`;
    if (await MangoVariety.findOne({ variety_id: varietyId })) varietyId = generateId("var");
    const now = utcNowIso();
    const doc = await MangoVariety.create({ variety_id: varietyId, ...cleaned, created_at: now, updated_at: now });
    await logAudit({ actorUid: req.currentUser.uid, actorRole: req.currentUser.role, action: "MANGO_VARIETY_CREATED", targetCollection: "mango_varieties", targetId: varietyId, details: `Added mango variety '${doc.name}'.` });
    return apiSuccess(res, { variety: doc.toObject() }, "Mango variety added.", 201);
  } catch (err) {
    return next(err);
  }
}

async function updateMangoVariety(req, res, next) {
  try {
    const existing = await MangoVariety.findOne({ variety_id: req.params.variety_id }).lean();
    if (!existing) return apiError(res, "Mango variety not found.", 404, "NOT_FOUND");
    const { cleaned, errors } = validateMangoVarietyPayload({ ...existing, ...(req.body || {}) });
    if (Object.keys(errors).length) return apiError(res, "Invalid mango variety update.", 400, "VALIDATION_ERROR", errors);
    cleaned.updated_at = utcNowIso();
    const updated = await MangoVariety.findOneAndUpdate({ variety_id: existing.variety_id }, { $set: cleaned }, { new: true }).lean();
    await logAudit({ actorUid: req.currentUser.uid, actorRole: req.currentUser.role, action: "MANGO_VARIETY_UPDATED", targetCollection: "mango_varieties", targetId: existing.variety_id, details: `Updated mango variety '${updated.name}'.` });
    return apiSuccess(res, { variety: updated }, "Mango variety updated.");
  } catch (err) {
    return next(err);
  }
}

module.exports = { catalogueMetadata, listCrops, createCrop, updateCrop, listMangoVarieties, createMangoVariety, updateMangoVariety };
