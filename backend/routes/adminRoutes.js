const express = require("express");
const ctrl = require("../controllers/adminController");
const { requireAuth, requireRoles } = require("../middleware/auth");

const router = express.Router();

router.get("/notifications", requireAuth, ctrl.listNotifications);
router.post("/notifications/read-all", requireAuth, ctrl.markAllRead);
router.post("/notifications/:notification_id/read", requireAuth, ctrl.markRead);
router.post("/notifications/fcm-token", requireAuth, ctrl.savePushToken);

router.get("/reviews", requireAuth, ctrl.listReviews);
router.post("/reviews", requireAuth, ctrl.submitReview);

router.get("/complaints", requireAuth, ctrl.listComplaints);
router.post("/complaints", requireAuth, ctrl.fileComplaint);
router.patch("/complaints/:complaint_id", ...requireRoles("admin"), ctrl.resolveComplaint);

router.get("/admin/users", ...requireRoles("admin"), ctrl.listUsers);
router.patch("/admin/users/:target_uid/status", ...requireRoles("admin"), ctrl.updateUserStatus);
router.get("/admin/audit-logs", ...requireRoles("admin"), ctrl.getAuditLogs);

router.get("/analytics/overview", requireAuth, ctrl.analyticsOverview);

module.exports = router;
