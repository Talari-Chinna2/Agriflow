const express = require("express");
const ctrl = require("../controllers/facilityController");
const { requireAuth, requireRoles } = require("../middleware/auth");

const router = express.Router();

router.get("/facilities", requireAuth, ctrl.listFacilities);
router.get("/facilities/:facility_id", requireAuth, ctrl.getFacility);
router.post("/facilities", ...requireRoles("facility_operator"), ctrl.createFacility);
router.put("/facilities/:facility_id", ...requireRoles("facility_operator", "admin"), ctrl.updateFacility);
router.patch("/facilities/:facility_id", ...requireRoles("facility_operator", "admin"), ctrl.updateFacility);
router.patch("/facilities/:facility_id/capacity", ...requireRoles("facility_operator", "admin"), ctrl.updateFacilityCapacity);
router.post("/facilities/:facility_id/submit-verification", ...requireRoles("facility_operator"), ctrl.submitForVerification);
router.post("/facilities/:facility_id/verify", ...requireRoles("admin"), ctrl.adminVerifyFacility);

router.get("/facilities/:facility_id/slots", requireAuth, ctrl.listSlots);
router.post("/facilities/:facility_id/slots", ...requireRoles("facility_operator", "admin"), ctrl.createSlot);
router.patch("/facilities/:facility_id/slots/:slot_id", ...requireRoles("facility_operator", "admin"), ctrl.updateSlot);
router.delete("/facilities/:facility_id/slots/:slot_id", ...requireRoles("facility_operator", "admin"), ctrl.deleteSlot);

module.exports = router;
