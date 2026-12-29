/**
 * Authentication, Profile & Role-Protected Dashboard Overview Controller (JWT + bcrypt).
 */

const bcrypt = require("bcryptjs");
const User = require("../models/User");
const Farmer = require("../models/Farmer");
const Facility = require("../models/Facility");
const Vehicle = require("../models/Vehicle");
const MangoVariety = require("../models/MangoVariety");
const CropRequest = require("../models/CropRequest");
const Booking = require("../models/Booking");
const FacilityRequirement = require("../models/FacilityRequirement");
const Transportation = require("../models/Transportation");
const TrackingInfo = require("../models/TrackingInfo");
const AuditLog = require("../models/AuditLog");

const { signToken } = require("../middleware/auth");
const { logAudit } = require("../services/auditService");
const {
  ALL_ROLES,
  apiError,
  apiSuccess,
  cleanDoc,
  generateId,
  getDashboardPathForRole,
  normalizeRole,
  sanitizeUser,
  utcNowIso,
} = require("../utils/helpers");
const { cleanStr, validatePassword, validateProfileUpdate, validateRegistration } = require("../utils/validators");

const BCRYPT_ROUNDS = 10;

async function createRoleStarterProfile(user, cleaned, now) {
  if (user.role === "farmer") {
    return Farmer.create({
      farmer_id: user.uid,
      user_id: user.uid,
      user_ref: user._id,
      full_name: user.display_name,
      mobile_number: user.phone,
      village: cleaned.village || "",
      district: cleaned.district || "",
      state: cleaned.state || "Andhra Pradesh",
      farm_name: `${user.display_name}'s Farm`,
      primary_crop: "mango",
      primary_varieties: ["Totapuri"],
      location: null,
      created_at: now,
      updated_at: now,
    });
  }
  if (user.role === "facility_operator") {
    return Facility.create({
      facility_id: generateId("fac"),
      owner_uid: user.uid,
      owner_ref: user._id,
      name: cleaned.facility_name || `${user.display_name} Facility`,
      facility_type: cleaned.facility_type || "processing_factory",
      address: cleaned.village || "",
      district: cleaned.district || "",
      state: cleaned.state || "Andhra Pradesh",
      contact_phone: user.phone,
      accepted_crops: ["mango"],
      accepted_mango_varieties: [],
      total_capacity_tonnes: 0,
      available_capacity_tonnes: 0,
      verification_status: "pending",
      is_active: false,
      last_capacity_updated_at: now,
      created_at: now,
      updated_at: now,
    });
  }
  if (user.role === "transporter") {
    return Vehicle.create({
      transporter_id: generateId("trn"),
      user_id: user.uid,
      owner_ref: user._id,
      company_name: cleaned.company_name || user.display_name,
      owner_name: user.display_name,
      phone: user.phone,
      vehicle_type: cleaned.vehicle_type || "Mini Truck",
      vehicle_registration: "",
      carrying_capacity_tonnes: 0,
      service_areas: cleaned.district ? [cleaned.district] : [],
      verification_status: "pending",
      is_available: false,
      created_at: now,
      updated_at: now,
    });
  }
  return null;
}

async function getRoleProfile(user) {
  if (!user) return null;
  if (user.role === "farmer") return cleanDoc(await Farmer.findOne({ user_id: user.uid }));
  if (user.role === "facility_operator") return cleanDoc(await Facility.findOne({ owner_uid: user.uid }));
  if (user.role === "transporter") return cleanDoc(await Vehicle.findOne({ user_id: user.uid }));
  if (user.role === "driver") return cleanDoc(await Vehicle.findOne({ driver_uid: user.uid }));
  return null;
}

async function register(req, res, next) {
  try {
    const { cleaned, errors } = validateRegistration(req.body || {});
    if (Object.keys(errors).length) {
      return apiError(res, "Please fix the validation errors and try again.", 400, "VALIDATION_ERROR", errors);
    }

    const existing = await User.findOne({ email: cleaned.email });
    if (existing) {
      return apiError(res, "An account with this email already exists.", 409, "EMAIL_EXISTS");
    }

    const now = utcNowIso();
    const passwordHash = await bcrypt.hash(cleaned.password, BCRYPT_ROUNDS);
    const user = await User.create({
      uid: generateId("usr"),
      email: cleaned.email,
      password_hash: passwordHash,
      display_name: cleaned.display_name,
      phone: cleaned.phone,
      role: cleaned.role,
      preferred_language: cleaned.preferred_language,
      village: cleaned.village,
      district: cleaned.district,
      state: cleaned.state,
      license_number: cleaned.license_number || "",
      status: "active",
      is_verified: cleaned.role === "farmer",
      token_version: 0,
      is_simulated: false,
      created_at: now,
      updated_at: now,
    });

    const roleProfile = await createRoleStarterProfile(user, cleaned, now);
    const token = signToken(user);

    await logAudit({
      actorUid: user.uid,
      actorRole: user.role,
      action: "USER_REGISTERED",
      targetCollection: "users",
      targetId: user.uid,
      details: `Registered ${user.role} account via JWT/MongoDB.`,
    });

    return apiSuccess(
      res,
      {
        token,
        user: sanitizeUser(user),
        role_profile: cleanDoc(roleProfile),
        dashboard_url: getDashboardPathForRole(user.role),
        auth_mode: "jwt",
        is_simulated: false,
      },
      "Account created successfully.",
      201
    );
  } catch (err) {
    return next(err);
  }
}

async function login(req, res, next) {
  try {
    const email = cleanStr(req.body?.email, 160).toLowerCase();
    const password = req.body?.password || "";
    if (!email || !password) {
      return apiError(res, "Email and password are required.", 400, "MISSING_CREDENTIALS");
    }

    const user = await User.findOne({ email });
    if (!user || !(await bcrypt.compare(password, user.password_hash))) {
      return apiError(res, "Invalid email or password.", 401, "INVALID_CREDENTIALS");
    }
    if (["suspended", "deactivated"].includes(user.status)) {
      return apiError(res, "This account has been suspended or deactivated.", 403, "ACCOUNT_DISABLED");
    }

    const token = signToken(user);
    await logAudit({
      actorUid: user.uid,
      actorRole: user.role,
      action: "USER_LOGIN",
      targetCollection: "users",
      targetId: user.uid,
      details: "Signed in via JWT authentication.",
    });

    return apiSuccess(res, {
      token,
      user: sanitizeUser(user),
      role_profile: await getRoleProfile(user),
      dashboard_url: getDashboardPathForRole(user.role),
      auth_mode: "jwt",
      is_simulated: false,
    }, "Signed in successfully.");
  } catch (err) {
    return next(err);
  }
}

async function verifySession(req, res, next) {
  try {
    return apiSuccess(res, {
      user: req.safeUser,
      role_profile: await getRoleProfile(req.currentUser),
      dashboard_url: getDashboardPathForRole(req.currentUser.role),
      auth_mode: "jwt",
      is_simulated: false,
    }, "Session verified.");
  } catch (err) {
    return next(err);
  }
}

async function getMe(req, res, next) {
  try {
    return apiSuccess(res, {
      user: req.safeUser,
      role_profile: await getRoleProfile(req.currentUser),
      dashboard_url: getDashboardPathForRole(req.currentUser.role),
      is_simulated: false,
    }, "Profile loaded.");
  } catch (err) {
    return next(err);
  }
}

async function updateMe(req, res, next) {
  try {
    const payload = req.body || {};
    const forbidden = ["role", "is_verified", "status", "uid", "password_hash", "verification_status", "token_version"];
    const attempted = forbidden.filter((k) => k in payload);
    if (attempted.length) {
      return apiError(res, `You cannot modify protected field(s): ${attempted.join(", ")}.`, 403, "PROTECTED_FIELD");
    }

    const { updates, errors } = validateProfileUpdate(payload);
    if (Object.keys(errors).length) {
      return apiError(res, "Invalid profile update.", 400, "VALIDATION_ERROR", errors);
    }
    if (!Object.keys(updates).length) {
      return apiError(res, "No editable fields provided.", 400, "EMPTY_UPDATE");
    }

    updates.updated_at = utcNowIso();
    const updated = await User.findOneAndUpdate({ uid: req.currentUser.uid }, { $set: updates }, { new: true });

    await logAudit({
      actorUid: req.currentUser.uid,
      actorRole: req.currentUser.role,
      action: "PROFILE_UPDATED",
      targetCollection: "users",
      targetId: req.currentUser.uid,
      details: `Updated account fields: ${Object.keys(updates).filter((k) => k !== "updated_at").join(", ")}.`,
    });

    return apiSuccess(res, { user: sanitizeUser(updated), is_simulated: false }, "Account profile updated.");
  } catch (err) {
    return next(err);
  }
}

async function logoutEvent(req, res, next) {
  try {
    // Bump token_version to revoke existing JWTs securely on logout
    await User.updateOne(
      { uid: req.currentUser.uid },
      { $inc: { token_version: 1 }, $set: { updated_at: utcNowIso() } }
    );
    await logAudit({
      actorUid: req.currentUser.uid,
      actorRole: req.currentUser.role,
      action: "USER_LOGOUT",
      targetCollection: "users",
      targetId: req.currentUser.uid,
      details: "User signed out and JWT revoked.",
    });
    return apiSuccess(res, {}, "Logout recorded and session revoked.");
  } catch (err) {
    return next(err);
  }
}

async function roleDashboardOverview(req, res, next) {
  try {
    const role = normalizeRole(req.params.role);
    if (!ALL_ROLES.includes(role)) {
      return apiError(res, "Unknown dashboard role.", 404, "NOT_FOUND");
    }

    const user = req.currentUser;
    const isDriverViewingTransport = user.role === "driver" && role === "transporter";
    if (user.role !== role && user.role !== "admin" && !isDriverViewingTransport) {
      return apiError(res, `Access denied. Your role (${user.role}) cannot access the ${role} dashboard.`, 403, "FORBIDDEN_DASHBOARD");
    }

    const roleProfile = user.role === role || isDriverViewingTransport ? await getRoleProfile(user) : null;
    const auditQuery = user.role === "admin" ? {} : { actor_uid: user.uid };
    const recentLogs = await AuditLog.find(auditQuery).sort({ created_at: -1 }).limit(8).lean();

    let summaryCards = [];
    if (role === "farmer") {
      const [varCnt, openReqCnt, totalReqCnt, verFacCnt, bkCnt] = await Promise.all([
        MangoVariety.countDocuments({ is_active: true }),
        CropRequest.countDocuments({ farmer_id: user.uid, status: "open" }),
        CropRequest.countDocuments({ farmer_id: user.uid }),
        Facility.countDocuments({ verification_status: "verified" }),
        Booking.countDocuments({ farmer_id: user.uid }),
      ]);
      summaryCards = [
        { id: "mango_varieties", label: "Mango Varieties Ready", value: varCnt, hint: "Totapuri, Banganapalli, Alphonso & more" },
        { id: "active_requests", label: "Open Crop Requests", value: openReqCnt, hint: `${totalReqCnt} total requests` },
        { id: "verified_facilities", label: "Verified Facilities", value: verFacCnt, hint: "Smart match & route ready" },
        { id: "active_bookings", label: "Facility Bookings", value: bkCnt, hint: "Atomic capacity holds active" },
      ];
    } else if (role === "facility_operator") {
      const myFacs = await Facility.find({ owner_uid: user.uid }).lean();
      const availCap = Math.round(myFacs.reduce((s, f) => s + Number(f.available_capacity_tonnes || 0), 0) * 10) / 10;
      const totalCap = Math.round(myFacs.reduce((s, f) => s + Number(f.total_capacity_tonnes || 0), 0) * 10) / 10;
      const [procCnt, bkCnt] = await Promise.all([
        FacilityRequirement.countDocuments({ owner_uid: user.uid }),
        Booking.countDocuments({ facility_owner_uid: user.uid }),
      ]);
      summaryCards = [
        { id: "facilities_registered", label: "Registered Facilities", value: myFacs.length, hint: "4 supported facility types" },
        { id: "available_capacity", label: "Available Capacity (t)", value: availCap, hint: `Of ${totalCap} t total capacity` },
        { id: "open_requirements", label: "Procurement Requests", value: procCnt, hint: "Two-way matching live" },
        { id: "incoming_bookings", label: "Incoming Bookings", value: bkCnt, hint: "Atomic slot confirmation" },
      ];
    } else if (role === "transporter" || role === "driver") {
      const vehFilter = user.role === "driver" ? { driver_uid: user.uid } : { user_id: user.uid };
      const myVeh = await Vehicle.find(vehFilter).lean();
      const totalCap = Math.round(myVeh.reduce((s, v) => s + Number(v.carrying_capacity_tonnes || 0), 0) * 10) / 10;
      const jobFilter = user.role === "driver" ? { driver_uid: user.uid } : { transporter_user_id: user.uid };
      const [jobCnt, dlvCnt] = await Promise.all([
        Transportation.countDocuments(jobFilter),
        TrackingInfo.countDocuments(jobFilter),
      ]);
      summaryCards = [
        { id: "registered_vehicles", label: "Registered Vehicles", value: myVeh.length, hint: "Verified fleet management" },
        { id: "fleet_capacity", label: "Fleet Capacity (t)", value: totalCap, hint: "Carrying capacity registered" },
        { id: "transport_jobs", label: "Transport Bookings", value: jobCnt, hint: "Linked to facility bookings" },
        { id: "active_deliveries", label: "Active Deliveries", value: dlvCnt, hint: "8-stage Socket.IO live tracking" },
      ];
    } else if (role === "admin") {
      const [usrCnt, facCnt, pendFac, trnCnt, pendTrn, audCnt] = await Promise.all([
        User.countDocuments({}),
        Facility.countDocuments({}),
        Facility.countDocuments({ verification_status: "pending" }),
        Vehicle.countDocuments({}),
        Vehicle.countDocuments({ verification_status: "pending" }),
        AuditLog.countDocuments({}),
      ]);
      summaryCards = [
        { id: "total_users", label: "Total Accounts", value: usrCnt, hint: "All platform roles" },
        { id: "total_facilities", label: "Facilities Registered", value: facCnt, hint: `${pendFac} pending verification` },
        { id: "total_transporters", label: "Vehicles Registered", value: trnCnt, hint: `${pendTrn} pending verification` },
        { id: "audit_events", label: "Audit Log Entries", value: audCnt, hint: "Tracked platform actions" },
      ];
    }

    return apiSuccess(res, {
      role,
      current_phase: 6,
      user: req.safeUser,
      role_profile: roleProfile,
      summary_cards: summaryCards,
      recent_activity: recentLogs,
      roadmap: [
        { phase: 1, title: "Project Setup & JWT Authentication", status: "completed" },
        { phase: 2, title: "Farmer, Mango & Facility Management", status: "completed" },
        { phase: 3, title: "Two-Way Smart Matching & Google Maps GPS", status: "completed" },
        { phase: 4, title: "Transactional Bookings & Load Splitting", status: "completed" },
        { phase: 5, title: "Transportation, Vehicles & Live Tracking", status: "completed" },
        { phase: 6, title: "Admin, Payments, Notifications & Analytics", status: "completed" },
      ],
      db_engine: "mongodb",
      is_simulated: false,
    }, `${role.replace(/_/g, " ")} dashboard loaded.`);
  } catch (err) {
    return next(err);
  }
}

async function changePassword(req, res, next) {
  try {
    const currentPassword = req.body?.current_password || "";
    const newPassword = req.body?.new_password || "";

    if (!currentPassword || !newPassword) {
      return apiError(res, "Current password and new password are required.", 400, "MISSING_FIELDS");
    }

    const pwError = validatePassword(newPassword);
    if (pwError) {
      return apiError(res, pwError, 400, "VALIDATION_ERROR", { new_password: pwError });
    }

    const user = await User.findOne({ uid: req.currentUser.uid });
    if (!user || !(await bcrypt.compare(currentPassword, user.password_hash))) {
      return apiError(res, "Current password is incorrect.", 401, "INVALID_CURRENT_PASSWORD");
    }

    if (await bcrypt.compare(newPassword, user.password_hash)) {
      return apiError(res, "New password must be different from your current password.", 400, "SAME_PASSWORD");
    }

    user.password_hash = await bcrypt.hash(newPassword, BCRYPT_ROUNDS);
    user.token_version = (user.token_version || 0) + 1;
    user.updated_at = utcNowIso();
    await user.save();

    // Issue a fresh JWT so the current session stays signed in while old tokens are revoked
    const freshToken = signToken(user);

    await logAudit({
      actorUid: user.uid,
      actorRole: user.role,
      action: "PASSWORD_CHANGED",
      targetCollection: "users",
      targetId: user.uid,
      details: "User updated their account password and revoked previous sessions.",
    });

    return apiSuccess(
      res,
      { token: freshToken, user: sanitizeUser(user) },
      "Password updated successfully."
    );
  } catch (err) {
    return next(err);
  }
}

module.exports = { register, login, verifySession, getMe, updateMe, changePassword, logoutEvent, roleDashboardOverview };
