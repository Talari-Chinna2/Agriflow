/**
 * Idempotent migration & seed script:
 * Reads backend/data/demo_store.json (if present) and migrates all records into MongoDB
 * with bcrypt-hashed passwords and proper MongoDB ObjectId references!
 *
 * Usage: node backend/scripts/seedOrMigrate.js
 */

const fs = require("fs");
const path = require("path");
const bcrypt = require("bcryptjs");
require("dotenv").config({ path: path.resolve(__dirname, "..", ".env") });

const { connectDB, disconnectDB } = require("../config/db");
const User = require("../models/User");
const Farmer = require("../models/Farmer");
const Crop = require("../models/Crop");
const MangoVariety = require("../models/MangoVariety");
const Facility = require("../models/Facility");
const FacilityCapacity = require("../models/FacilityCapacity");
const FacilityRequirement = require("../models/FacilityRequirement");
const CropRequest = require("../models/CropRequest");
const Vehicle = require("../models/Vehicle");
const Notification = require("../models/Notification");
const AuditLog = require("../models/AuditLog");
const { utcNowIso } = require("../utils/helpers");

const DEMO_PASSWORDS = {
  "farmer@mangoflow.demo": "Mango@2026",
  "facility@mangoflow.demo": "Mango@2026",
  "transporter@mangoflow.demo": "Mango@2026",
  "admin@mangoflow.demo": "Admin@2026",
  "driver@mangoflow.demo": "Mango@2026",
};

async function runMigration() {
  const dbInfo = await connectDB();
  console.log(`Migrating data into MongoDB database: ${dbInfo.name}...`);

  const demoPath = path.resolve(__dirname, "..", "data", "demo_store.json");
  if (!fs.existsSync(demoPath)) {
    throw new Error("backend/data/demo_store.json not found — nothing to migrate.");
  }
  const store = JSON.parse(fs.readFileSync(demoPath, "utf8"));
  const now = utcNowIso();

  // 1. Migrate Users (hash passwords using bcryptjs!)
  const userIdMap = new Map();
  for (const u of Object.values(store.users || {})) {
    const plainPw = DEMO_PASSWORDS[u.email] || "Mango@2026";
    const passwordHash = await bcrypt.hash(plainPw, 10);
    const doc = await User.findOneAndUpdate(
      { uid: u.uid },
      {
        $setOnInsert: {
          uid: u.uid,
          email: u.email.toLowerCase(),
          password_hash: passwordHash,
          display_name: u.display_name,
          phone: u.phone || "",
          role: u.role,
          preferred_language: u.preferred_language || "en",
          village: u.village || "",
          district: u.district || "",
          state: u.state || "Andhra Pradesh",
          status: u.status || "active",
          is_verified: Boolean(u.is_verified),
          token_version: 0,
          is_simulated: false,
          created_at: u.created_at || now,
          updated_at: now,
        },
      },
      { new: true, upsert: true }
    );
    userIdMap.set(u.uid, doc._id);
  }

  // Ensure a driver account exists to showcase the new Driver role requested in migration
  const driverDoc = await User.findOneAndUpdate(
    { uid: "demo_driver_01" },
    {
      $setOnInsert: {
        uid: "demo_driver_01",
        email: "driver@mangoflow.demo",
        password_hash: await bcrypt.hash("Mango@2026", 10),
        display_name: "Kiran Driver",
        phone: "+91 98480 55443",
        role: "driver",
        license_number: "AP03-2026-DRV091",
        village: "Kuppam",
        district: "Chittoor (Kuppam)",
        state: "Andhra Pradesh",
        status: "active",
        is_verified: true,
        is_simulated: false,
        created_at: now,
        updated_at: now,
      },
    },
    { new: true, upsert: true }
  );
  userIdMap.set("demo_driver_01", driverDoc._id);

  // 2. Migrate Crops & Mango Varieties
  for (const c of Object.values(store.crops || {})) {
    await Crop.findOneAndUpdate(
      { crop_id: c.crop_id },
      { $setOnInsert: { ...c, is_simulated: false } },
      { upsert: true }
    );
  }
  for (const v of Object.values(store.mango_varieties || {})) {
    await MangoVariety.findOneAndUpdate(
      { variety_id: v.variety_id },
      { $setOnInsert: { ...v, is_simulated: false } },
      { upsert: true }
    );
  }

  // 3. Migrate Farmers
  const farmerIdMap = new Map();
  for (const f of Object.values(store.farmers || {})) {
    const userRef = userIdMap.get(f.user_id);
    if (!userRef) continue;
    const doc = await Farmer.findOneAndUpdate(
      { farmer_id: f.farmer_id },
      { $setOnInsert: { ...f, user_ref: userRef, is_simulated: false } },
      { new: true, upsert: true }
    );
    farmerIdMap.set(f.farmer_id, doc._id);
  }

  // 4. Migrate Facilities
  const facIdMap = new Map();
  for (const fac of Object.values(store.facilities || {})) {
    const ownerRef = userIdMap.get(fac.owner_uid);
    if (!ownerRef) continue;
    const doc = await Facility.findOneAndUpdate(
      { facility_id: fac.facility_id },
      { $setOnInsert: { ...fac, owner_ref: ownerRef, is_simulated: false } },
      { new: true, upsert: true }
    );
    facIdMap.set(fac.facility_id, doc._id);
  }

  // 5. Migrate Facility Slots -> FacilityCapacity
  for (const s of Object.values(store.facility_slots || {})) {
    const facRef = facIdMap.get(s.facility_id);
    if (!facRef) continue;
    await FacilityCapacity.findOneAndUpdate(
      { slot_id: s.slot_id },
      { $setOnInsert: { ...s, facility_ref: facRef, reserved_capacity_tonnes: 0, is_simulated: false } },
      { upsert: true }
    );
  }

  // 6. Migrate Procurement Requirements
  for (const r of Object.values(store.facility_requirements || {})) {
    const facRef = facIdMap.get(r.facility_id);
    const ownerRef = userIdMap.get(r.owner_uid);
    if (!facRef || !ownerRef) continue;
    await FacilityRequirement.findOneAndUpdate(
      { requirement_id: r.requirement_id },
      { $setOnInsert: { ...r, facility_ref: facRef, owner_ref: ownerRef, is_simulated: false } },
      { upsert: true }
    );
  }

  // 7. Migrate Crop Requests
  for (const cr of Object.values(store.crop_requests || {})) {
    const userRef = userIdMap.get(cr.farmer_id);
    if (!userRef) continue;
    await CropRequest.findOneAndUpdate(
      { request_id: cr.request_id },
      { $setOnInsert: { ...cr, user_ref: userRef, farmer_ref: farmerIdMap.get(cr.farmer_id) || null, is_simulated: false } },
      { upsert: true }
    );
  }

  // 8. Migrate Transporters -> Vehicles (assign demo driver to trn_demo_01)
  for (const t of Object.values(store.transporters || {})) {
    const ownerRef = userIdMap.get(t.user_id);
    if (!ownerRef) continue;
    const isPrimary = t.transporter_id === "trn_demo_01";
    const doc = await Vehicle.findOneAndUpdate(
      { transporter_id: t.transporter_id },
      {
        $setOnInsert: {
          ...t,
          owner_ref: ownerRef,
          driver_ref: isPrimary ? driverDoc._id : null,
          driver_uid: isPrimary ? driverDoc.uid : null,
          is_simulated: false,
        },
      },
      { new: true, upsert: true }
    );
    if (isPrimary) {
      await User.updateOne({ uid: driverDoc.uid }, { $set: { assigned_vehicle_ref: doc._id } });
    }
  }

  // 9. Migrate Notifications & Audit Logs
  for (const n of Object.values(store.notifications || {})) {
    await Notification.findOneAndUpdate(
      { notification_id: n.notification_id },
      { $setOnInsert: { ...n, recipient_ref: userIdMap.get(n.recipient_uid) || null, is_simulated: false } },
      { upsert: true }
    );
  }
  await AuditLog.findOneAndUpdate(
    { log_id: "audit_mongo_migration_01" },
    {
      $setOnInsert: {
        log_id: "audit_mongo_migration_01",
        actor_uid: "system",
        actor_role: "system",
        action: "MONGODB_MIGRATION_COMPLETE",
        target_collection: "system",
        target_id: "v2",
        details: "Migrated MangoFlow/AgriFlow records from local store into MongoDB with bcrypt hashes and ObjectId references.",
        is_simulated: false,
        created_at: now,
      },
    },
    { upsert: true }
  );

  console.log("Migration complete! Collection counts:", {
    users: await User.countDocuments(),
    farmers: await Farmer.countDocuments(),
    crops: await Crop.countDocuments(),
    mango_varieties: await MangoVariety.countDocuments(),
    facilities: await Facility.countDocuments(),
    facility_capacities: await FacilityCapacity.countDocuments(),
    facility_requirements: await FacilityRequirement.countDocuments(),
    crop_requests: await CropRequest.countDocuments(),
    vehicles: await Vehicle.countDocuments(),
    notifications: await Notification.countDocuments(),
    audit_logs: await AuditLog.countDocuments(),
  });

  await disconnectDB();
}

runMigration().catch(async (err) => {
  console.error("Migration failed:", err);
  await disconnectDB();
  process.exit(1);
});
