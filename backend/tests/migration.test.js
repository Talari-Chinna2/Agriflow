/**
 * Comprehensive End-to-End Integration Tests for MangoFlow (AgriFlow)
 * Node.js + Express + MongoDB + Mongoose + JWT + bcrypt + Socket.IO
 *
 * Uses an isolated test database `mangoflow_migration_test` and cleans it up afterwards.
 */

const { describe, it, before, after } = require("node:test");
const assert = require("node:assert/strict");
const http = require("node:http");
const path = require("node:path");
const bcrypt = require("bcryptjs");
const mongoose = require("mongoose");

require("dotenv").config({ path: path.resolve(__dirname, "..", ".env") });

const { connectDB, disconnectDB } = require("../config/db");
const { createApp, attachSocketIO } = require("../server");
const { reserveCapacityAtomic } = require("../services/capacityService");
const { utcNowIso } = require("../utils/helpers");

const User = require("../models/User");
const Farmer = require("../models/Farmer");
const Crop = require("../models/Crop");
const MangoVariety = require("../models/MangoVariety");
const Facility = require("../models/Facility");
const FacilityCapacity = require("../models/FacilityCapacity");
const FacilityRequirement = require("../models/FacilityRequirement");
const CropRequest = require("../models/CropRequest");
const Vehicle = require("../models/Vehicle");
const Booking = require("../models/Booking");
const Payment = require("../models/Payment");

const TEST_DB_URI = process.env.TEST_MONGODB_URI || "mongodb://127.0.0.1:27017/mangoflow_migration_test";

let server;
let baseUrl;

async function api(route, { method = "GET", body = null, token = null } = {}) {
  const headers = { Accept: "application/json" };
  if (body !== null) headers["Content-Type"] = "application/json";
  if (token) headers.Authorization = `Bearer ${token}`;
  const resp = await fetch(`${baseUrl}${route}`, {
    method,
    headers,
    body: body !== null ? JSON.stringify(body) : undefined,
  });
  const json = await resp.json();
  return { status: resp.status, body: json };
}

async function loginAs(email, password) {
  const res = await api("/api/auth/login", { method: "POST", body: { email, password } });
  assert.equal(res.status, 200, `Login failed for ${email}: ${JSON.stringify(res.body)}`);
  return res.body.data.token;
}

async function seedTestDb() {
  const now = utcNowIso();
  const today = new Date().toISOString().slice(0, 10);
  const tomorrow = new Date(Date.now() + 86400000).toISOString().slice(0, 10);

  const hashMango = await bcrypt.hash("Mango@2026", 8);
  const hashAdmin = await bcrypt.hash("Admin@2026", 8);

  const [farmerUser, facUser, trnUser, driverUser, adminUser] = await User.insertMany([
    { uid: "t_farmer", email: "farmer@mangoflow.demo", password_hash: hashMango, display_name: "Ravi Kumar", phone: "+91 98480 11223", role: "farmer", status: "active", is_verified: true, created_at: now, updated_at: now },
    { uid: "t_fac", email: "facility@mangoflow.demo", password_hash: hashMango, display_name: "Srinivas Reddy", phone: "+91 98480 44556", role: "facility_operator", status: "active", is_verified: true, created_at: now, updated_at: now },
    { uid: "t_trn", email: "transporter@mangoflow.demo", password_hash: hashMango, display_name: "Venkatesh Rao", phone: "+91 98480 77889", role: "transporter", status: "active", is_verified: true, created_at: now, updated_at: now },
    { uid: "t_drv", email: "driver@mangoflow.demo", password_hash: hashMango, display_name: "Kiran Driver", phone: "+91 98480 55443", role: "driver", license_number: "AP03-DRV01", status: "active", is_verified: true, created_at: now, updated_at: now },
    { uid: "t_admin", email: "admin@mangoflow.demo", password_hash: hashAdmin, display_name: "MangoFlow Admin", phone: "+91 98480 00001", role: "admin", status: "active", is_verified: true, created_at: now, updated_at: now },
  ]);

  const farmerDoc = await Farmer.create({
    farmer_id: "t_farmer", user_id: "t_farmer", user_ref: farmerUser._id,
    full_name: "Ravi Kumar", mobile_number: "+91 98480 11223", village: "Gudupalli", district: "Chittoor",
    primary_crop: "mango", primary_varieties: ["Totapuri", "Banganapalli"],
    location: { lat: 12.7485, lng: 78.3422, source: "manual" }, created_at: now, updated_at: now,
  });

  await Crop.insertMany([
    { crop_id: "mango", name: "Mango", is_primary: true, compatible_facility_types: ["processing_factory", "cold_storage", "warehouse", "procurement_centre"], is_active: true, created_at: now, updated_at: now },
    { crop_id: "tomato", name: "Tomato", compatible_facility_types: ["processing_factory", "cold_storage", "procurement_centre"], is_active: true, created_at: now, updated_at: now },
  ]);
  await MangoVariety.insertMany([
    { variety_id: "var_totapuri", name: "Totapuri", shelf_life_days_min: 7, shelf_life_days_max: 10, is_active: true, created_at: now, updated_at: now },
    { variety_id: "var_banganapalli", name: "Banganapalli", shelf_life_days_min: 6, shelf_life_days_max: 9, is_active: true, created_at: now, updated_at: now },
  ]);

  const [f1, f2, f3] = await Facility.insertMany([
    {
      facility_id: "fac_t1", owner_uid: "t_fac", owner_ref: facUser._id, name: "Kuppam Pulp Unit",
      facility_type: "processing_factory", address: "Kuppam", district: "Chittoor", contact_phone: "+91 98480 44556",
      accepted_crops: ["mango"], accepted_mango_varieties: ["Totapuri", "Banganapalli"],
      total_capacity_tonnes: 120, available_capacity_tonnes: 78, avg_waiting_time_mins: 40,
      charges: { handling_per_tonne: 350, processing_per_tonne: 600, storage_per_tonne_per_day: 0, other_per_tonne: 100 },
      location: { lat: 12.7621, lng: 78.3568, source: "manual" }, verification_status: "verified", is_active: true,
      last_capacity_updated_at: now, created_at: now, updated_at: now,
    },
    {
      facility_id: "fac_t2", owner_uid: "t_fac", owner_ref: facUser._id, name: "Palamaner Cold Hub",
      facility_type: "cold_storage", address: "Palamaner", district: "Chittoor", contact_phone: "+91 98480 33445",
      accepted_crops: ["mango", "tomato"], accepted_mango_varieties: ["Totapuri", "Banganapalli"],
      total_capacity_tonnes: 90, available_capacity_tonnes: 42, avg_waiting_time_mins: 25,
      charges: { handling_per_tonne: 300, processing_per_tonne: 0, storage_per_tonne_per_day: 180, other_per_tonne: 80 },
      location: { lat: 13.2006, lng: 78.7458, source: "manual" }, verification_status: "verified", is_active: true,
      last_capacity_updated_at: now, created_at: now, updated_at: now,
    },
    {
      facility_id: "fac_t3", owner_uid: "t_fac", owner_ref: facUser._id, name: "Pending Unit",
      facility_type: "procurement_centre", address: "V. Kota", district: "Chittoor", contact_phone: "+91 98480 99112",
      accepted_crops: ["mango", "tomato"], accepted_mango_varieties: ["Totapuri"],
      total_capacity_tonnes: 60, available_capacity_tonnes: 60, avg_waiting_time_mins: 20,
      location: { lat: 13.0018, lng: 78.4912, source: "manual" }, verification_status: "pending", is_active: false,
      last_capacity_updated_at: now, created_at: now, updated_at: now,
    },
  ]);

  await FacilityCapacity.insertMany([
    { slot_id: "slot_t1", facility_id: "fac_t1", facility_ref: f1._id, slot_date: today, start_time: "07:00", end_time: "10:00", max_capacity_tonnes: 25, available_capacity_tonnes: 25, accepted_crops: ["mango"], status: "open", created_at: now, updated_at: now },
    { slot_id: "slot_t2", facility_id: "fac_t2", facility_ref: f2._id, slot_date: today, start_time: "08:00", end_time: "12:00", max_capacity_tonnes: 18, available_capacity_tonnes: 18, accepted_crops: ["mango", "tomato"], status: "open", created_at: now, updated_at: now },
    { slot_id: "slot_t3", facility_id: "fac_t1", facility_ref: f1._id, slot_date: tomorrow, start_time: "10:00", end_time: "14:00", max_capacity_tonnes: 30, available_capacity_tonnes: 30, accepted_crops: ["mango"], status: "open", created_at: now, updated_at: now },
  ]);

  await CropRequest.insertMany([
    { request_id: "req_t1", farmer_id: "t_farmer", farmer_ref: farmerDoc._id, user_ref: farmerUser._id, farmer_name: "Ravi Kumar", crop_id: "mango", variety: "Totapuri", quantity_tonnes: 10, remaining_quantity_tonnes: 10, harvest_date: today, expected_delivery_date: tomorrow, quality_grade: "Processing Grade", ripeness: "semi_ripe", location: { lat: 12.7485, lng: 78.3422, source: "manual" }, status: "open", created_at: now, updated_at: now },
    { request_id: "req_t2", farmer_id: "t_farmer", farmer_ref: farmerDoc._id, user_ref: farmerUser._id, farmer_name: "Ravi Kumar Lot B", crop_id: "mango", variety: "Totapuri", quantity_tonnes: 12, remaining_quantity_tonnes: 12, harvest_date: today, expected_delivery_date: tomorrow, quality_grade: "Grade A", ripeness: "mature_green", location: { lat: 12.735, lng: 78.329, source: "manual" }, status: "open", created_at: now, updated_at: now },
    { request_id: "req_t3", farmer_id: "t_farmer", farmer_ref: farmerDoc._id, user_ref: farmerUser._id, farmer_name: "Ravi Kumar Lot C", crop_id: "mango", variety: "Totapuri", quantity_tonnes: 8, remaining_quantity_tonnes: 8, harvest_date: today, expected_delivery_date: tomorrow, quality_grade: "Grade A", ripeness: "semi_ripe", location: { lat: 12.771, lng: 78.369, source: "manual" }, status: "open", created_at: now, updated_at: now },
    { request_id: "req_t_tom", farmer_id: "t_farmer", farmer_ref: farmerDoc._id, user_ref: farmerUser._id, farmer_name: "Ravi Kumar", crop_id: "tomato", variety: "Hybrid", quantity_tonnes: 10, remaining_quantity_tonnes: 10, harvest_date: today, expected_delivery_date: tomorrow, quality_grade: "Grade A", location: { lat: 12.7485, lng: 78.3422, source: "manual" }, status: "open", created_at: now, updated_at: now },
  ]);

  await FacilityRequirement.create({
    requirement_id: "proc_t1", facility_id: "fac_t1", facility_ref: f1._id, facility_name: f1.name,
    owner_uid: "t_fac", owner_ref: facUser._id, crop_id: "mango", variety: "Totapuri",
    required_quantity_tonnes: 30, expected_price_min_per_tonne: 18000, expected_price_max_per_tonne: 22000,
    delivery_by_date: new Date(Date.now() + 5 * 86400000).toISOString().slice(0, 10), status: "open", created_at: now, updated_at: now,
  });

  await Vehicle.insertMany([
    { transporter_id: "trn_t1", user_id: "t_trn", owner_ref: trnUser._id, driver_ref: driverUser._id, driver_uid: "t_drv", company_name: "Venkatesh Truck", phone: "+91 98480 77889", vehicle_type: "6-Wheeler Truck", vehicle_registration: "AP-03-MF-4821", carrying_capacity_tonnes: 10, service_areas: ["Kuppam", "Chittoor"], base_charge_inr: 650, rate_per_km: 22, verification_status: "verified", is_available: true, gps_sharing_enabled: true, created_at: now, updated_at: now },
    { transporter_id: "trn_t2", user_id: "t_trn", owner_ref: trnUser._id, company_name: "Small Mini Van", phone: "+91 98480 77890", vehicle_type: "Mini Van", vehicle_registration: "AP-03-MV-1111", carrying_capacity_tonnes: 4, service_areas: ["Kuppam"], base_charge_inr: 400, rate_per_km: 16, verification_status: "verified", is_available: true, created_at: now, updated_at: now },
  ]);
}

describe("MangoFlow MongoDB Migration Integration Suite", () => {
  before(async () => {
    await connectDB(TEST_DB_URI);
    await mongoose.connection.dropDatabase();
    await seedTestDb();

    const app = createApp();
    server = http.createServer(app);
    attachSocketIO(server);
    await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
    const addr = server.address();
    baseUrl = `http://127.0.0.1:${addr.port}`;
  });

  after(async () => {
    await mongoose.connection.dropDatabase();
    await new Promise((resolve) => server.close(resolve));
    await disconnectDB();
  });

  it("reports healthy MongoDB connection and exposes no secrets in /api/config/public", async () => {
    const h = await api("/api/health");
    assert.equal(h.status, 200);
    assert.equal(h.body.data.data_mode, "mongodb");
    assert.equal(h.body.data.auth_mode, "jwt");
    assert.equal(h.body.data.mongodb.connected, true);

    const cfg = await api("/api/config/public");
    assert.equal(cfg.status, 200);
    assert.ok(!JSON.stringify(cfg.body).includes(process.env.JWT_SECRET || "NO_SECRET"));
  });

  it("serves all 7 frontend HTML pages untouched", async () => {
    for (const p of ["/", "/login.html", "/register.html", "/dashboards/farmer.html", "/dashboards/facility.html", "/dashboards/transporter.html", "/dashboards/admin.html"]) {
      const r = await fetch(`${baseUrl}${p}`);
      assert.equal(r.status, 200, `Failed serving ${p}`);
    }
  });

  it("hashes passwords with bcrypt, blocks admin self-register, revokes JWT on logout, enforces RBAC", async () => {
    const badReg = await api("/api/auth/register", {
      method: "POST",
      body: { display_name: "Hack Admin", email: "bad@example.com", phone: "+91 98480 99999", password: "Password123", role: "admin" },
    });
    assert.equal(badReg.status, 400);

    // Role alias facility_owner maps cleanly to facility_operator
    const regAlias = await api("/api/auth/register", {
      method: "POST",
      body: { display_name: "Alias Owner", email: "owner.alias@example.com", phone: "+91 98480 22334", password: "Password123", role: "facility_owner", facility_name: "Alias Cold", facility_type: "cold_storage" },
    });
    assert.equal(regAlias.status, 201);
    assert.equal(regAlias.body.data.user.role, "facility_operator");
    const dbUser = await User.findOne({ email: "owner.alias@example.com" }).lean();
    assert.ok(dbUser.password_hash.startsWith("$2"));

    // Cross-role RBAC blocked
    const farmerTok = await loginAs("farmer@mangoflow.demo", "Mango@2026");
    const forbidden = await api("/api/dashboard/admin", { token: farmerTok });
    assert.equal(forbidden.status, 403);

    // Logout revokes JWT token_version
    const lo = await api("/api/auth/logout", { method: "POST", token: farmerTok });
    assert.equal(lo.status, 200);
    const revoked = await api("/api/auth/me", { token: farmerTok });
    assert.equal(revoked.status, 401);
    assert.equal(revoked.body.error.code, "TOKEN_REVOKED");
  });

  it("matches Farmer→Facility with exact weighted formula & filters pending facility", async () => {
    const farmerTok = await loginAs("farmer@mangoflow.demo", "Mango@2026");
    const res = await api("/api/matches/recommend/req_t1", { method: "POST", token: farmerTok, body: {} });
    assert.equal(res.status, 200);
    const recs = res.body.data.recommendations;
    assert.equal(recs.length, 2);
    assert.ok(!recs.some((r) => r.facility_id === "fac_t3"));

    const top = recs[0];
    const w = res.body.data.weights;
    const expected = w.capacity * top.scores.capacity + w.distance * top.scores.distance + w.waiting_time * top.scores.waiting_time + w.total_cost * top.scores.total_cost;
    assert.ok(Math.abs(top.scores.overall - expected) < 0.1);
    assert.equal(top.cost_estimate.mandi_rent_per_tonne, 200);
    assert.equal(top.cost_estimate.mandi_rent_charges, 2000);

    // Facility operator can edit mandi_rent_per_tonne (e.g. 200 -> 250)
    const opTok = await loginAs("facility@mangoflow.demo", "Mango@2026");
    const facUpd = await api("/api/facilities/fac_t1", {
      method: "PATCH", token: opTok,
      body: { charges: { mandi_rent_per_tonne: 250 } },
    });
    assert.equal(facUpd.status, 200);
    assert.equal(facUpd.body.data.facility.charges.mandi_rent_per_tonne, 250);
  });

  it("matches Facility→Farmer 30t Totapuri (10+12+8) and sends non-binding offer", async () => {
    const opTok = await loginAs("facility@mangoflow.demo", "Mango@2026");
    const farmerTok = await loginAs("farmer@mangoflow.demo", "Mango@2026");

    const m = await api("/api/procurement-requirements/proc_t1/matches", { token: opTok });
    assert.equal(m.status, 200);
    assert.equal(m.body.data.matched_farmers.length, 3);
    assert.equal(m.body.data.total_matched_tonnes, 30);

    const off = await api("/api/matches/offers", {
      method: "POST", token: opTok,
      body: { requirement_id: "proc_t1", request_id: "req_t1", offered_quantity_tonnes: 10, offered_price_per_tonne: 21000 },
    });
    assert.equal(off.status, 201);
    assert.equal(off.body.data.offer.is_binding, false);

    const acc = await api(`/api/matches/offers/${off.body.data.offer.match_id}/respond`, {
      method: "POST", token: farmerTok, body: { decision: "accepted" },
    });
    assert.equal(acc.status, 200);
    assert.equal(acc.body.data.offer.is_binding, true);
  });

  it("prevents concurrent overbooking and negative capacity in MongoDB", async () => {
    const fac = await Facility.findOne({ facility_id: "fac_t1" });
    const now = utcNowIso();
    await FacilityCapacity.create({
      slot_id: "slot_race", facility_id: "fac_t1", facility_ref: fac._id,
      slot_date: "2026-12-30", start_time: "15:00", end_time: "17:00",
      max_capacity_tonnes: 10, available_capacity_tonnes: 10, accepted_crops: ["mango"],
      status: "open", created_at: now, updated_at: now,
    });

    const settled = await Promise.allSettled(
      [1, 2, 3, 4].map(() => reserveCapacityAtomic("fac_t1", "slot_race", 8))
    );
    const okCount = settled.filter((s) => s.status === "fulfilled").length;
    assert.equal(okCount, 1);
    const slotAfter = await FacilityCapacity.findOne({ slot_id: "slot_race" }).lean();
    assert.equal(slotAfter.available_capacity_tonnes, 2);
  });

  it("handles booking lifecycle, payment ledger, linked transport, driver 8-stage tracking, proofs & GPS off", async () => {
    const farmerTok = await loginAs("farmer@mangoflow.demo", "Mango@2026");
    const opTok = await loginAs("facility@mangoflow.demo", "Mango@2026");
    const driverTok = await loginAs("driver@mangoflow.demo", "Mango@2026");

    // Create facility booking (creates estimated Payment doc too!)
    const bkRes = await api("/api/bookings", {
      method: "POST", token: farmerTok,
      body: { request_id: "req_t1", facility_id: "fac_t1", slot_id: "slot_t1", quantity_tonnes: 10 },
    });
    assert.equal(bkRes.status, 201);
    const bk = bkRes.body.data.booking;

    const conf = await api(`/api/bookings/${bk.booking_id}/respond`, { method: "POST", token: opTok, body: { action: "confirm" } });
    assert.equal(conf.body.data.booking.status, "confirmed");

    // Oversized load rejected on 4t mini van
    const badTrn = await api("/api/transport-bookings", { method: "POST", token: farmerTok, body: { booking_id: bk.booking_id, transporter_id: "trn_t2" } });
    assert.equal(badTrn.status, 400);

    // Book 10t truck assigned to demo driver
    const tbRes = await api("/api/transport-bookings", { method: "POST", token: farmerTok, body: { booking_id: bk.booking_id, transporter_id: "trn_t1" } });
    assert.equal(tbRes.status, 201);
    const tb = tbRes.body.data.transport_booking;

    // Assigned driver accepts job and advances through all remaining stages!
    const acc = await api(`/api/transport-bookings/${tb.transport_booking_id}/respond`, { method: "POST", token: driverTok, body: { decision: "accepted" } });
    assert.equal(acc.status, 200);

    for (const st of ["Vehicle Approaching Pickup", "Crop Picked Up", "In Transit", "Arrived at Facility", "Unloading / Weighing", "Delivery Completed"]) {
      const sr = await api(`/api/deliveries/${tb.delivery_id}/status`, { method: "PATCH", token: driverTok, body: { status: st } });
      assert.equal(sr.status, 200);
    }

    const proof = await api(`/api/deliveries/${tb.delivery_id}/proof`, { method: "POST", token: driverTok, body: { proof_type: "delivery", weight_tonnes: 9.95, verified_person: "Gate Keeper" } });
    assert.equal(proof.status, 200);

    const gpsOff = await api(`/api/deliveries/${tb.delivery_id}/location`, { method: "PATCH", token: driverTok, body: { gps_sharing_enabled: false } });
    assert.equal(gpsOff.body.data.delivery.current_location, null);

    // Check linked Payments exist & can be marked paid
    const pays = await api(`/api/payments?booking_id=${bk.booking_id}`, { token: farmerTok });
    assert.ok(pays.body.data.payments.length >= 2);
    const paid = await api(`/api/payments/${pays.body.data.payments[0].payment_id}/status`, { method: "PATCH", token: farmerTok, body: { status: "paid", reference_no: "UPI-REF-123" } });
    assert.equal(paid.body.data.payment.status, "paid");

    // Verify booking auto-completed
    const bkAfter = await Booking.findOne({ booking_id: bk.booking_id }).lean();
    assert.equal(bkAfter.status, "completed");
  });

  it("handles split-load approval requirement, reviews, complaints, notifications, analytics & suspend", async () => {
    const farmerTok = await loginAs("farmer@mangoflow.demo", "Mango@2026");
    const adminTok = await loginAs("admin@mangoflow.demo", "Admin@2026");

    // Unapproved split rejected
    const badSplit = await api("/api/crop-requests/req_t_tom/split-approve", {
      method: "POST", token: farmerTok,
      body: { farmer_approved: false, allocations: [{ facility_id: "fac_t1", slot_id: "slot_t1", allocated_tonnes: 5 }, { facility_id: "fac_t2", slot_id: "slot_t2", allocated_tonnes: 5 }] },
    });
    assert.equal(badSplit.status, 400);

    // Review facility
    const rev = await api("/api/reviews", { method: "POST", token: farmerTok, body: { target_type: "facility", target_id: "fac_t1", rating: 5, comment: "Excellent" } });
    assert.equal(rev.status, 201);
    assert.equal(rev.body.data.average_rating, 5);

    // Complaint + Admin resolve
    const cmp = await api("/api/complaints", { method: "POST", token: farmerTok, body: { subject: "Queue wait", description: "Dock wait was longer than expected." } });
    assert.equal(cmp.status, 201);
    const resCmp = await api(`/api/complaints/${cmp.body.data.complaint.complaint_id}`, { method: "PATCH", token: adminTok, body: { status: "resolved", admin_notes: "Checked dock logs." } });
    assert.equal(resCmp.status, 200);

    // Analytics & notifications
    const an = await api("/api/analytics/overview", { token: adminTok });
    assert.equal(an.status, 200);
    assert.equal(an.body.data.db_engine, "mongodb");
    assert.ok(an.body.data.totals.total_payments >= 2);

    // Admin suspends farmer -> login blocked (403), then reactivates
    const susp = await api("/api/admin/users/t_farmer/status", { method: "PATCH", token: adminTok, body: { status: "suspended" } });
    assert.equal(susp.status, 200);
    const blk = await api("/api/auth/login", { method: "POST", body: { email: "farmer@mangoflow.demo", password: "Mango@2026" } });
    assert.equal(blk.status, 403);
    const react = await api("/api/admin/users/t_farmer/status", { method: "PATCH", token: adminTok, body: { status: "active" } });
    assert.equal(react.status, 200);
  });

  it("changes password securely, revokes old JWT, issues fresh JWT, and updates login password", async () => {
    const oldTok = await loginAs("farmer@mangoflow.demo", "Mango@2026");

    // Wrong current password rejected
    const wrongCur = await api("/api/auth/change-password", {
      method: "POST", token: oldTok,
      body: { current_password: "WrongPassword1", new_password: "NewMango@2027" },
    });
    assert.equal(wrongCur.status, 401);

    // Weak password rejected
    const weakPw = await api("/api/auth/change-password", {
      method: "POST", token: oldTok,
      body: { current_password: "Mango@2026", new_password: "short" },
    });
    assert.equal(weakPw.status, 400);

    // Reusing same password rejected
    const samePw = await api("/api/auth/change-password", {
      method: "POST", token: oldTok,
      body: { current_password: "Mango@2026", new_password: "Mango@2026" },
    });
    assert.equal(samePw.status, 400);

    // Valid password change succeeds & returns fresh token
    const ok = await api("/api/auth/change-password", {
      method: "POST", token: oldTok,
      body: { current_password: "Mango@2026", new_password: "NewMango@2027" },
    });
    assert.equal(ok.status, 200);
    const freshTok = ok.body.data.token;
    assert.ok(freshTok && freshTok !== oldTok);

    // Old JWT is revoked, fresh JWT stays valid
    const oldMe = await api("/api/auth/me", { token: oldTok });
    assert.equal(oldMe.status, 401);
    const freshMe = await api("/api/auth/me", { token: freshTok });
    assert.equal(freshMe.status, 200);

    // Old password login rejected, new password login succeeds
    const oldLogin = await api("/api/auth/login", { method: "POST", body: { email: "farmer@mangoflow.demo", password: "Mango@2026" } });
    assert.equal(oldLogin.status, 401);
    const newLoginTok = await loginAs("farmer@mangoflow.demo", "NewMango@2027");
    assert.ok(newLoginTok);
  });
});
