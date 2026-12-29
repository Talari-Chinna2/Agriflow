const express = require("express");
const ctrl = require("../controllers/authController");
const { requireAuth } = require("../middleware/auth");

const router = express.Router();

router.post("/auth/register", ctrl.register);
router.post("/auth/login", ctrl.login);
router.post("/auth/verify", requireAuth, ctrl.verifySession);
router.get("/auth/me", requireAuth, ctrl.getMe);
router.patch("/auth/me", requireAuth, ctrl.updateMe);
router.post("/auth/change-password", requireAuth, ctrl.changePassword);
router.post("/auth/logout-event", requireAuth, ctrl.logoutEvent);
router.post("/auth/logout", requireAuth, ctrl.logoutEvent);
router.get("/dashboard/:role", requireAuth, ctrl.roleDashboardOverview);

module.exports = router;
