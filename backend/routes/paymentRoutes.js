const express = require("express");
const ctrl = require("../controllers/paymentController");
const { requireAuth, requireRoles } = require("../middleware/auth");

const router = express.Router();

router.get("/payments", requireAuth, ctrl.listPayments);
router.post("/payments", ...requireRoles("farmer", "admin"), ctrl.createPayment);
router.patch("/payments/:payment_id/status", requireAuth, ctrl.updatePaymentStatus);

module.exports = router;
