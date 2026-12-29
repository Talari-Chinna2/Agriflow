const express = require("express");
const ctrl = require("../controllers/farmerController");
const { requireAuth, requireRoles } = require("../middleware/auth");

const router = express.Router();

router.get("/farmer/profile", ...requireRoles("farmer", "admin"), ctrl.getFarmerProfile);
router.put("/farmer/profile", ...requireRoles("farmer"), ctrl.updateFarmerProfile);
router.patch("/farmer/profile", ...requireRoles("farmer"), ctrl.updateFarmerProfile);

router.get("/crop-requests", requireAuth, ctrl.listCropRequests);
router.get("/crop-requests/:request_id", requireAuth, ctrl.getCropRequest);
router.post("/crop-requests", ...requireRoles("farmer"), ctrl.createCropRequest);
router.patch("/crop-requests/:request_id", ...requireRoles("farmer"), ctrl.updateCropRequest);
router.delete("/crop-requests/:request_id", ...requireRoles("farmer", "admin"), ctrl.cancelCropRequest);

module.exports = router;
