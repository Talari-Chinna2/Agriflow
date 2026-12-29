const AuditLog = require("../models/AuditLog");
const Booking = require("../models/Booking");
const Complaint = require("../models/Complaint");
const CropRequest = require("../models/CropRequest");
const Facility = require("../models/Facility");
const Notification = require("../models/Notification");
const Payment = require("../models/Payment");
const Review = require("../models/Review");
const TrackingInfo = require("../models/TrackingInfo");
const User = require("../models/User");
const Vehicle = require("../models/Vehicle");
const { logAudit } = require("../services/auditService");
const { createNotification } = require("../services/notificationService");
const { apiError, apiSuccess, generateId, sanitizeUser, utcNowIso } = require("../utils/helpers");
const { cleanStr } = require("../utils/validators");

async function listNotifications(req, res, next) {
  try {
    const notifications = await Notification.find({ recipient_uid: req.currentUser.uid }).sort({ created_at: -1 }).limit(100).lean();
    const unreadCount = notifications.filter((n) => !n.is_read).length;
    return apiSuccess(res, { notifications, unread_count: unreadCount });
  } catch (err) {
    return next(err);
  }
}

async function markRead(req, res, next) {
  try {
    const updated = await Notification.findOneAndUpdate(
      { notification_id: req.params.notification_id, recipient_uid: req.currentUser.uid },
      { $set: { is_read: true } },
      { new: true }
    ).lean();
    if (!updated) return apiError(res, "Notification not found.", 404, "NOT_FOUND");
    return apiSuccess(res, { notification: updated });
  } catch (err) {
    return next(err);
  }
}

async function markAllRead(req, res, next) {
  try {
    const resDb = await Notification.updateMany({ recipient_uid: req.currentUser.uid, is_read: false }, { $set: { is_read: true } });
    return apiSuccess(res, { marked_read: resDb.modifiedCount || 0 }, "All notifications marked read.");
  } catch (err) {
    return next(err);
  }
}

async function savePushToken(req, res, next) {
  try {
    const token = cleanStr(req.body?.token, 512);
    if (!token) return apiError(res, "Notification token is required.", 400, "VALIDATION_ERROR");
    await User.updateOne({ uid: req.currentUser.uid }, { $set: { fcm_token: token, updated_at: utcNowIso() } });
    return apiSuccess(res, {}, "Notification token registered.");
  } catch (err) {
    return next(err);
  }
}

async function listReviews(req, res, next) {
  try {
    const filter = {};
    if (req.query.target_type) filter.target_type = cleanStr(req.query.target_type, 30).toLowerCase();
    if (req.query.target_id) filter.target_id = cleanStr(req.query.target_id, 60);
    const reviews = await Review.find(filter).sort({ created_at: -1 }).limit(300).lean();
    const avg = reviews.length ? Math.round((reviews.reduce((s, r) => s + Number(r.rating || 0), 0) / reviews.length) * 100) / 100 : null;
    return apiSuccess(res, { reviews, count: reviews.length, average_rating: avg });
  } catch (err) {
    return next(err);
  }
}

async function submitReview(req, res, next) {
  try {
    const targetType = cleanStr(req.body?.target_type, 30).toLowerCase();
    const targetId = cleanStr(req.body?.target_id, 60);
    const comment = cleanStr(req.body?.comment, 400);
    if (!["facility", "transporter"].includes(targetType)) return apiError(res, "target_type must be 'facility' or 'transporter'.", 400, "INVALID_TARGET");
    const rating = Number(req.body?.rating);
    if (!Number.isInteger(rating) || rating < 1 || rating > 5) return apiError(res, "Rating must be an integer between 1 and 5.", 400, "INVALID_RATING");

    const Model = targetType === "facility" ? Facility : Vehicle;
    const idField = targetType === "facility" ? "facility_id" : "transporter_id";
    const target = await Model.findOne({ [idField]: targetId }).lean();
    if (!target) return apiError(res, `${targetType} not found.`, 404, "NOT_FOUND");

    const doc = await Review.create({
      review_id: generateId("rev"),
      author_uid: req.currentUser.uid,
      author_ref: req.currentUser._id,
      author_name: req.currentUser.display_name,
      author_role: req.currentUser.role,
      target_type: targetType,
      target_id: targetId,
      target_name: target.name || target.company_name,
      rating,
      comment,
      created_at: utcNowIso(),
    });

    const allTarget = await Review.find({ target_type: targetType, target_id: targetId }).lean();
    const avg = Math.round((allTarget.reduce((s, r) => s + Number(r.rating || 0), 0) / allTarget.length) * 100) / 100;
    await Model.updateOne({ [idField]: targetId }, { $set: { average_rating: avg, review_count: allTarget.length } });
    return apiSuccess(res, { review: doc.toObject(), average_rating: avg }, "Thank you for your review!", 201);
  } catch (err) {
    return next(err);
  }
}

async function listComplaints(req, res, next) {
  try {
    const filter = req.currentUser.role === "admin" ? {} : { reporter_uid: req.currentUser.uid };
    const complaints = await Complaint.find(filter).sort({ created_at: -1 }).limit(200).lean();
    return apiSuccess(res, { complaints, count: complaints.length });
  } catch (err) {
    return next(err);
  }
}

async function fileComplaint(req, res, next) {
  try {
    const subject = cleanStr(req.body?.subject, 120);
    const description = cleanStr(req.body?.description, 600);
    if (subject.length < 3 || description.length < 8) return apiError(res, "Provide a clear subject and description.", 400, "VALIDATION_ERROR");

    const now = utcNowIso();
    const doc = await Complaint.create({
      complaint_id: generateId("cmp"),
      reporter_uid: req.currentUser.uid,
      reporter_ref: req.currentUser._id,
      reporter_name: req.currentUser.display_name,
      reporter_role: req.currentUser.role,
      category: cleanStr(req.body?.category || "general", 40),
      reference_id: cleanStr(req.body?.reference_id, 60),
      subject,
      description,
      status: "open",
      created_at: now,
      updated_at: now,
    });
    await logAudit({ actorUid: req.currentUser.uid, actorRole: req.currentUser.role, action: "COMPLAINT_FILED", targetCollection: "complaints", targetId: doc.complaint_id, details: `Filed complaint: ${subject}` });
    return apiSuccess(res, { complaint: doc.toObject() }, "Complaint submitted to MangoFlow support.", 201);
  } catch (err) {
    return next(err);
  }
}

async function resolveComplaint(req, res, next) {
  try {
    const cmp = await Complaint.findOne({ complaint_id: req.params.complaint_id }).lean();
    if (!cmp) return apiError(res, "Complaint not found.", 404, "NOT_FOUND");
    const status = cleanStr(req.body?.status || "resolved", 20).toLowerCase();
    if (!["open", "in_review", "resolved", "dismissed"].includes(status)) return apiError(res, "Invalid complaint status.", 400, "INVALID_STATUS");
    const notes = cleanStr(req.body?.admin_notes, 400);
    const updated = await Complaint.findOneAndUpdate(
      { complaint_id: cmp.complaint_id },
      { $set: { status, admin_notes: notes, resolved_by: req.currentUser.uid, updated_at: utcNowIso() } },
      { new: true }
    ).lean();
    await createNotification({ recipientUid: cmp.reporter_uid, title: `Complaint Update: ${status.replace(/_/g, " ")}`, message: `'${cmp.subject}' is now ${status}. ${notes}`.trim(), category: "support" });
    return apiSuccess(res, { complaint: updated }, `Complaint marked ${status}.`);
  } catch (err) {
    return next(err);
  }
}

async function listUsers(req, res, next) {
  try {
    const filter = req.query.role ? { role: cleanStr(req.query.role, 32).toLowerCase() } : {};
    const users = await User.find(filter).sort({ created_at: -1 }).limit(500);
    return apiSuccess(res, { users: users.map(sanitizeUser), count: users.length });
  } catch (err) {
    return next(err);
  }
}

async function updateUserStatus(req, res, next) {
  try {
    const targetUid = req.params.target_uid;
    if (targetUid === req.currentUser.uid) return apiError(res, "Administrators cannot suspend their own active account.", 400, "SELF_ACTION_BLOCKED");
    const status = cleanStr(req.body?.status, 20).toLowerCase();
    if (!["active", "suspended", "deactivated"].includes(status)) return apiError(res, "Status must be active, suspended, or deactivated.", 400, "INVALID_STATUS");

    const updated = await User.findOneAndUpdate(
      { uid: targetUid },
      { $set: { status, updated_at: utcNowIso() }, $inc: status === "active" ? {} : { token_version: 1 } },
      { new: true }
    );
    if (!updated) return apiError(res, "User not found.", 404, "NOT_FOUND");
    await logAudit({ actorUid: req.currentUser.uid, actorRole: "admin", action: `USER_${status.toUpperCase()}`, targetCollection: "users", targetId: targetUid, details: `Set ${updated.email} status to ${status}.` });
    return apiSuccess(res, { user: sanitizeUser(updated) }, `Account status updated to ${status}.`);
  } catch (err) {
    return next(err);
  }
}

async function getAuditLogs(req, res, next) {
  try {
    const filter = req.query.action ? { action: new RegExp(cleanStr(req.query.action, 60), "i") } : {};
    const logs = await AuditLog.find(filter).sort({ created_at: -1 }).limit(150).lean();
    const cancelCounts = {};
    for (const l of logs) {
      if (String(l.action || "").includes("CANCELLED")) {
        cancelCounts[l.actor_uid] = (cancelCounts[l.actor_uid] || 0) + 1;
      }
    }
    const flagged = Object.entries(cancelCounts).filter(([, c]) => c >= 3).map(([actor_uid, cancellations]) => ({ actor_uid, cancellations, reason: "Repeated cancellations" }));
    return apiSuccess(res, { logs: logs.slice(0, 100), flagged_activity: flagged });
  } catch (err) {
    return next(err);
  }
}

function countBy(items, keyFn) {
  const counts = new Map();
  for (const it of items) {
    const k = keyFn(it) || "unknown";
    counts.set(k, (counts.get(k) || 0) + 1);
  }
  return [...counts.entries()].map(([label, value]) => ({ label: String(label).replace(/_/g, " "), value })).sort((a, b) => b.value - a.value);
}

async function analyticsOverview(req, res, next) {
  try {
    const [facilities, bookings, requestsAll, deliveries, vehicles, users, openComplaints, totalPayments] = await Promise.all([
      Facility.find({}).lean(),
      Booking.find({}).lean(),
      CropRequest.find({}).lean(),
      TrackingInfo.find({}).lean(),
      Vehicle.find({}).lean(),
      User.find({}).select("role").lean(),
      Complaint.countDocuments({ status: "open" }),
      Payment.countDocuments({}),
    ]);

    const totalCap = Math.round(facilities.reduce((s, f) => s + Number(f.total_capacity_tonnes || 0), 0) * 10) / 10;
    const availCap = Math.round(facilities.reduce((s, f) => s + Number(f.available_capacity_tonnes || 0), 0) * 10) / 10;
    const usedCap = Math.round(Math.max(0, totalCap - availCap) * 10) / 10;

    return apiSuccess(res, {
      role: req.currentUser.role,
      capacity: {
        total_tonnes: totalCap,
        available_tonnes: availCap,
        used_tonnes: usedCap,
        utilization_percent: totalCap > 0 ? Math.round((usedCap / totalCap) * 1000) / 10 : 0,
      },
      requests_by_crop: countBy(requestsAll, (r) => r.crop_id),
      bookings_by_status: countBy(bookings, (b) => b.status),
      deliveries_by_status: countBy(deliveries, (d) => d.current_status),
      users_by_role: countBy(users, (u) => u.role),
      totals: {
        facilities_verified: facilities.filter((f) => f.verification_status === "verified").length,
        facilities_pending: facilities.filter((f) => f.verification_status === "pending").length,
        transporters_verified: vehicles.filter((v) => v.verification_status === "verified").length,
        transporters_pending: vehicles.filter((v) => v.verification_status === "pending").length,
        total_bookings: bookings.length,
        total_deliveries: deliveries.length,
        total_payments: totalPayments,
        open_complaints: openComplaints,
      },
      db_engine: "mongodb",
      is_simulated: false,
    }, "Analytics loaded.");
  } catch (err) {
    return next(err);
  }
}

module.exports = {
  listNotifications,
  markRead,
  markAllRead,
  savePushToken,
  listReviews,
  submitReview,
  listComplaints,
  fileComplaint,
  resolveComplaint,
  listUsers,
  updateUserStatus,
  getAuditLogs,
  analyticsOverview,
};
