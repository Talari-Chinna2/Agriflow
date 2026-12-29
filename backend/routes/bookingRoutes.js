const express = require("express");
const ctrl = require("../controllers/bookingController");
const { requireAuth, requireRoles } = require("../middleware/auth");

const router = express.Router();

router.post("/bookings/expire-stale", ...requireRoles("admin"), ctrl.triggerExpireStale);
router.get("/bookings", requireAuth, ctrl.listBookings);
router.get("/bookings/:booking_id", requireAuth, ctrl.getBooking);
router.post("/bookings", ...requireRoles("farmer"), ctrl.createBooking);
router.post("/crop-requests/:request_id/split-approve", ...requireRoles("farmer"), ctrl.approveLoadSplit);
router.post("/bookings/:booking_id/respond", ...requireRoles("facility_operator", "admin"), ctrl.facilityRespond);
router.post("/bookings/:booking_id/accept-alternative", ...requireRoles("farmer"), ctrl.acceptAlternative);
router.post("/bookings/:booking_id/cancel", ...requireRoles("farmer", "admin"), ctrl.cancelBooking);
router.post("/bookings/:booking_id/reschedule", ...requireRoles("farmer"), ctrl.rescheduleBooking);

module.exports = router;
