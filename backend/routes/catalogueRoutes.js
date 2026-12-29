const express = require("express");
const ctrl = require("../controllers/catalogueController");
const { requireRoles } = require("../middleware/auth");

const router = express.Router();

router.get("/catalogue/meta", ctrl.catalogueMetadata);
router.get("/crops", ctrl.listCrops);
router.post("/crops", ...requireRoles("admin"), ctrl.createCrop);
router.patch("/crops/:crop_id", ...requireRoles("admin"), ctrl.updateCrop);
router.get("/mango-varieties", ctrl.listMangoVarieties);
router.post("/mango-varieties", ...requireRoles("admin"), ctrl.createMangoVariety);
router.patch("/mango-varieties/:variety_id", ...requireRoles("admin"), ctrl.updateMangoVariety);

module.exports = router;
