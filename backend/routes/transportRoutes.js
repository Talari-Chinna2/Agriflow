const express = require("express");
const ctrl = require("../controllers/transportController");
const { requireAuth, requireRoles } = require("../middleware/auth");

const router = express.Router();

router.get("/transporters", requireAuth, ctrl.listTransporters);
router.post("/transporters", ...requireRoles("transporter"), ctrl.addTransporterVehicle);
router.patch("/transporters/:transporter_id", ...requireRoles("transporter", "admin"), ctrl.updateTransporterVehicle);
router.post("/transporters/:transporter_id/verify", ...requireRoles("admin"), ctrl.verifyTransporter);

router.post("/transport-bookings", ...requireRoles("farmer"), ctrl.createTransportBooking);
router.get("/transport-bookings", requireAuth, ctrl.listTransportBookings);
router.post("/transport-bookings/:tb_id/respond", ...requireRoles("transporter", "driver", "admin"), ctrl.respondTransportBooking);

router.get("/deliveries", requireAuth, ctrl.listDeliveries);
router.patch("/deliveries/:delivery_id/status", ...requireRoles("transporter", "driver", "facility_operator", "admin"), ctrl.updateDeliveryStatus);
router.patch("/deliveries/:delivery_id/location", ...requireRoles("transporter", "driver"), ctrl.updateDeliveryGps);
router.post("/deliveries/:delivery_id/proof", ...requireRoles("transporter", "driver", "facility_operator", "admin"), ctrl.recordProof);
router.post("/deliveries/:delivery_id/cancel", ...requireRoles("farmer", "transporter", "driver", "admin"), ctrl.cancelDelivery);

module.exports = router;
