/**
 * Notification service: persists to MongoDB AND pushes live via Socket.IO.
 */

const Notification = require("../models/Notification");
const User = require("../models/User");
const { generateId, utcNowIso } = require("../utils/helpers");
const { emitToUser } = require("./realtimeService");

async function createNotification({ recipientUid, title, message, category = "general", linkSection = "overview", meta = {} }) {
  try {
    const user = await User.findOne({ uid: recipientUid }).select("_id").lean();
    const doc = await Notification.create({
      notification_id: generateId("notif"),
      recipient_uid: recipientUid,
      recipient_ref: user ? user._id : null,
      title,
      message,
      category,
      link_section: linkSection,
      meta,
      is_read: false,
      is_simulated: false,
      created_at: utcNowIso(),
    });
    emitToUser(recipientUid, "notification:new", doc.toObject());
    return doc;
  } catch (err) {
    console.error("[NotificationService]", err.message);
    return null;
  }
}

module.exports = { createNotification };
