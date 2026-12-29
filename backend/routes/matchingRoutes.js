const express = require("express");
const ctrl = require("../controllers/matchingController");
const { requireAuth, requireRoles } = require("../middleware/auth");

const router = express.Router();

router.get("/matches/recommend/:request_id", requireAuth, ctrl.recommendFacilities);
router.post("/matches/recommend/:request_id", requireAuth, ctrl.recommendFacilities);
router.post("/routes/distance", requireAuth, ctrl.routeDistance);
router.post("/cost-estimate", requireAuth, ctrl.calculateCost);

router.get("/procurement-requirements", requireAuth, ctrl.listRequirements);
router.post("/procurement-requirements", ...requireRoles("facility_operator"), ctrl.createRequirement);
router.delete("/procurement-requirements/:req_id", ...requireRoles("facility_operator", "admin"), ctrl.closeRequirement);
router.get("/procurement-requirements/:req_id/matches", ...requireRoles("facility_operator", "admin"), ctrl.getRequirementMatches);

router.post("/matches/offers", ...requireRoles("facility_operator"), ctrl.sendOffer);
router.get("/matches/offers", requireAuth, ctrl.listOffers);
router.post("/matches/offers/:match_id/respond", ...requireRoles("farmer"), ctrl.respondOffer);

module.exports = router;
