"""Comprehensive end-to-end tests for MangoFlow Phases 3, 4, 5 & 6."""

import sys
import tempfile
import threading
import unittest
from datetime import date, datetime, timedelta, timezone
from pathlib import Path

BACKEND_DIR = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(BACKEND_DIR))

from app import create_app


class MangoFlowFullPlatformTestCase(unittest.TestCase):
    def setUp(self):
        self.tmpdir = tempfile.TemporaryDirectory()
        store_path = Path(self.tmpdir.name) / "test_full_store.json"
        self.app = create_app(
            {
                "TESTING": True,
                "DATA_MODE": "demo",
                "AUTH_MODE": "demo",
                "APP_SECRET_KEY": "unit-test-secret-full-platform",
                "DEMO_STORE_PATH": store_path,
            }
        )
        self.client = self.app.test_client()

    def tearDown(self):
        self.tmpdir.cleanup()

    def _token(self, email: str, password: str) -> str:
        r = self.client.post("/api/auth/login", json={"email": email, "password": password})
        self.assertEqual(r.status_code, 200)
        return r.get_json()["data"]["token"]

    def _h(self, token: str) -> dict:
        return {"Authorization": f"Bearer {token}"}

    # ------------------------------------------------------------------
    # Phase 3: Two-Way Matching, Scoring Formula & Cost Estimation
    # ------------------------------------------------------------------
    def test_farmer_to_facility_matching_and_incompatibility_filtering(self):
        farmer = self._token("farmer@mangoflow.demo", "Mango@2026")
        r = self.client.post("/api/matches/recommend/req_demo_01", headers=self._h(farmer), json={})
        self.assertEqual(r.status_code, 200)
        data = r.get_json()["data"]
        recs = data["recommendations"]
        self.assertGreaterEqual(len(recs), 1)

        # Verify weighted formula math on top result
        top = recs[0]
        s = top["scores"]
        w = data["weights"]
        expected_score = round(
            w["capacity"] * s["capacity"]
            + w["distance"] * s["distance"]
            + w["waiting_time"] * s["waiting_time"]
            + w["total_cost"] * s["total_cost"],
            2,
        )
        self.assertAlmostEqual(s["overall"], expected_score, places=1)
        self.assertIn("Best Overall", top["categories"])
        self.assertTrue(top["cost_estimate"]["is_estimate"])
        self.assertIsNone(top["cost_estimate"]["expected_crop_value"])

        # Pending unverified facility fac_demo_05 must NOT be recommended
        rec_ids = {x["facility_id"] for x in recs}
        self.assertNotIn("fac_demo_05", rec_ids)

    def test_facility_to_farmer_30t_totapuri_matching_and_offer_flow(self):
        op = self._token("facility@mangoflow.demo", "Mango@2026")
        farmer = self._token("farmer@mangoflow.demo", "Mango@2026")

        # Seeded proc_demo_01 asks for 30t Totapuri; seeded lots are 10t + 12t + 8t = 30t!
        mr = self.client.get("/api/procurement-requirements/proc_demo_01/matches", headers=self._h(op))
        self.assertEqual(mr.status_code, 200)
        mdata = mr.get_json()["data"]
        self.assertEqual(len(mdata["matched_farmers"]), 3)
        self.assertEqual(mdata["total_matched_tonnes"], 30.0)
        self.assertTrue(mdata["covers_full_requirement"])

        # Send non-binding offer to first matched farmer lot
        offer_resp = self.client.post(
            "/api/matches/offers",
            headers=self._h(op),
            json={
                "requirement_id": "proc_demo_01",
                "request_id": "req_demo_01",
                "offered_quantity_tonnes": 10.0,
                "offered_price_per_tonne": 20500.0,
            },
        )
        self.assertEqual(offer_resp.status_code, 201)
        offer = offer_resp.get_json()["data"]["offer"]
        self.assertFalse(offer["is_binding"])

        # Farmer explicitly accepts offer -> verified price now flows into recommendation net amount!
        acc = self.client.post(
            f"/api/matches/offers/{offer['match_id']}/respond",
            headers=self._h(farmer),
            json={"decision": "accepted"},
        )
        self.assertEqual(acc.status_code, 200)
        self.assertTrue(acc.get_json()["data"]["offer"]["is_binding"])

        rec_after = self.client.post("/api/matches/recommend/req_demo_01", headers=self._h(farmer), json={})
        fac1 = [x for x in rec_after.get_json()["data"]["recommendations"] if x["facility_id"] == "fac_demo_01"][0]
        self.assertEqual(fac1["cost_estimate"]["expected_crop_value"], 205000.0)
        self.assertIsNotNone(fac1["cost_estimate"]["estimated_net_amount"])

    def test_cost_estimate_and_route_distance_endpoints(self):
        farmer = self._token("farmer@mangoflow.demo", "Mango@2026")
        d = self.client.post(
            "/api/routes/distance",
            headers=self._h(farmer),
            json={"origin": {"lat": 12.7485, "lng": 78.3422}, "destination": {"lat": 12.7621, "lng": 78.3568}},
        )
        self.assertEqual(d.status_code, 200)
        self.assertGreater(d.get_json()["data"]["distance_km"], 0)

        c = self.client.post(
            "/api/cost-estimate",
            headers=self._h(farmer),
            json={"facility_id": "fac_demo_01", "quantity_tonnes": 10, "distance_km": 15, "storage_days": 0},
        )
        self.assertEqual(c.status_code, 200)
        self.assertGreater(c.get_json()["data"]["total_estimated_cost"], 0)

    # ------------------------------------------------------------------
    # Phase 4: Atomic Booking, Race Safety, Hold Expiry & Load Splitting
    # ------------------------------------------------------------------
    def test_atomic_concurrent_booking_prevents_overbooking(self):
        db = self.app.extensions["mangoflow_db"]
        # Create tight slot with only 10t available
        today = date.today().isoformat()
        db.set_doc(
            "facility_slots", "slot_tight_01",
            {
                "slot_id": "slot_tight_01",
                "facility_id": "fac_demo_01",
                "slot_date": today,
                "start_time": "16:00",
                "end_time": "18:00",
                "max_capacity_tonnes": 10.0,
                "available_capacity_tonnes": 10.0,
                "accepted_crops": ["mango"],
                "status": "open",
            },
        )

        results = []
        def attempt():
            try:
                db.reserve_capacity_transaction("fac_demo_01", "slot_tight_01", 8.0)
                results.append("ok")
            except ValueError:
                results.append("rejected")

        threads = [threading.Thread(target=attempt) for _ in range(4)]
        for t in threads:
            t.start()
        for t in threads:
            t.join()

        self.assertEqual(results.count("ok"), 1)
        self.assertEqual(results.count("rejected"), 3)
        slot_after = db.get_doc("facility_slots", "slot_tight_01")
        self.assertEqual(slot_after["available_capacity_tonnes"], 2.0)

    def test_booking_lifecycle_confirm_cancel_and_hold_expiry(self):
        farmer = self._token("farmer@mangoflow.demo", "Mango@2026")
        op = self._token("facility@mangoflow.demo", "Mango@2026")
        admin = self._token("admin@mangoflow.demo", "Admin@2026")

        db = self.app.extensions["mangoflow_db"]
        before_cap = db.get_doc("facilities", "fac_demo_01")["available_capacity_tonnes"]

        # Create booking for 10t
        bk_resp = self.client.post(
            "/api/bookings",
            headers=self._h(farmer),
            json={"request_id": "req_demo_01", "facility_id": "fac_demo_01", "slot_id": "slot_demo_01", "quantity_tonnes": 10.0},
        )
        self.assertEqual(bk_resp.status_code, 201)
        bk_id = bk_resp.get_json()["data"]["booking"]["booking_id"]
        self.assertEqual(db.get_doc("facilities", "fac_demo_01")["available_capacity_tonnes"], before_cap - 10.0)

        # Cancel releases exact capacity
        cancel = self.client.post(f"/api/bookings/{bk_id}/cancel", headers=self._h(farmer), json={"reason": "Test release"})
        self.assertEqual(cancel.status_code, 200)
        self.assertEqual(db.get_doc("facilities", "fac_demo_01")["available_capacity_tonnes"], before_cap)

        # Create another booking and force-expire hold timestamp
        bk2_resp = self.client.post(
            "/api/bookings",
            headers=self._h(farmer),
            json={"request_id": "req_demo_04", "facility_id": "fac_demo_01", "slot_id": "slot_demo_02", "quantity_tonnes": 12.0},
        )
        self.assertEqual(bk2_resp.status_code, 201)
        bk2_id = bk2_resp.get_json()["data"]["booking"]["booking_id"]
        past = (datetime.now(timezone.utc) - timedelta(minutes=5)).isoformat()
        db.set_doc("bookings", bk2_id, {"hold_expires_at": past}, merge=True)

        sweep = self.client.post("/api/bookings/expire-stale", headers=self._h(admin))
        self.assertEqual(sweep.status_code, 200)
        self.assertEqual(sweep.get_json()["data"]["expired_count"], 1)
        self.assertEqual(db.get_doc("bookings", bk2_id)["status"], "expired")
        self.assertEqual(db.get_doc("facilities", "fac_demo_01")["available_capacity_tonnes"], before_cap)

        # Facility operator can confirm alternative booking
        bk3_resp = self.client.post(
            "/api/bookings",
            headers=self._h(farmer),
            json={"request_id": "req_demo_05", "facility_id": "fac_demo_01", "slot_id": "slot_demo_01", "quantity_tonnes": 8.0},
        )
        bk3_id = bk3_resp.get_json()["data"]["booking"]["booking_id"]
        conf = self.client.post(f"/api/bookings/{bk3_id}/respond", headers=self._h(op), json={"action": "confirm"})
        self.assertEqual(conf.status_code, 200)
        self.assertEqual(conf.get_json()["data"]["booking"]["status"], "confirmed")

    def test_load_splitting_requires_approval_and_handles_partial_rejection(self):
        farmer = self._token("farmer@mangoflow.demo", "Mango@2026")
        op = self._token("facility@mangoflow.demo", "Mango@2026")

        # req_demo_03 is 10t tomatoes -> split 6t (fac_demo_02) + 4t (fac_demo_03)
        unapproved = self.client.post(
            "/api/crop-requests/req_demo_03/split-approve",
            headers=self._h(farmer),
            json={
                "farmer_approved": False,
                "allocations": [
                    {"facility_id": "fac_demo_02", "slot_id": "slot_demo_03", "allocated_tonnes": 6.0},
                    {"facility_id": "fac_demo_03", "slot_id": "slot_demo_04", "allocated_tonnes": 4.0},
                ],
            },
        )
        self.assertEqual(unapproved.status_code, 400)

        approved = self.client.post(
            "/api/crop-requests/req_demo_03/split-approve",
            headers=self._h(farmer),
            json={
                "farmer_approved": True,
                "allocations": [
                    {"facility_id": "fac_demo_02", "slot_id": "slot_demo_03", "allocated_tonnes": 6.0},
                    {"facility_id": "fac_demo_03", "slot_id": "slot_demo_04", "allocated_tonnes": 4.0},
                ],
            },
        )
        self.assertEqual(approved.status_code, 201)
        children = approved.get_json()["data"]["bookings"]
        self.assertEqual(len(children), 2)

        # Facility rejects one child -> recalculation proposal generated!
        rej = self.client.post(
            f"/api/bookings/{children[0]['booking_id']}/respond",
            headers=self._h(op),
            json={"action": "reject", "notes": "Chamber under maintenance"},
        )
        self.assertEqual(rej.status_code, 200)
        self.assertIsNotNone(rej.get_json()["data"]["recalculation_proposal"])

    # ------------------------------------------------------------------
    # Phase 5: Transport Booking, Capacity Check & All 8 Delivery Stages
    # ------------------------------------------------------------------
    def test_transport_full_8_stage_delivery_and_proofs(self):
        farmer = self._token("farmer@mangoflow.demo", "Mango@2026")
        trn_tok = self._token("transporter@mangoflow.demo", "Mango@2026")

        # Create 10t facility booking
        bk = self.client.post(
            "/api/bookings",
            headers=self._h(farmer),
            json={"request_id": "req_demo_01", "facility_id": "fac_demo_01", "slot_id": "slot_demo_01", "quantity_tonnes": 10.0},
        ).get_json()["data"]["booking"]

        # Reject undersized 6t Reefer Van (trn_demo_02) for 10t load
        too_small = self.client.post(
            "/api/transport-bookings",
            headers=self._h(farmer),
            json={"booking_id": bk["booking_id"], "transporter_id": "trn_demo_02"},
        )
        self.assertEqual(too_small.status_code, 400)

        # Book verified 10t truck (trn_demo_01)
        tb_resp = self.client.post(
            "/api/transport-bookings",
            headers=self._h(farmer),
            json={"booking_id": bk["booking_id"], "transporter_id": "trn_demo_01"},
        )
        self.assertEqual(tb_resp.status_code, 201)
        tb = tb_resp.get_json()["data"]["transport_booking"]
        dlv_id = tb["delivery_id"]

        # Transporter accepts -> stage 2 ("Transporter Assigned")
        acc = self.client.post(
            f"/api/transport-bookings/{tb['transport_booking_id']}/respond",
            headers=self._h(trn_tok),
            json={"decision": "accepted"},
        )
        self.assertEqual(acc.status_code, 200)

        # Advance through remaining stages to Delivery Completed
        for stage in (
            "Vehicle Approaching Pickup",
            "Crop Picked Up",
            "In Transit",
            "Arrived at Facility",
            "Unloading / Weighing",
            "Delivery Completed",
        ):
            sr = self.client.patch(
                f"/api/deliveries/{dlv_id}/status",
                headers=self._h(trn_tok),
                json={"status": stage},
            )
            self.assertEqual(sr.status_code, 200)

        # Record pickup & delivery proofs + review transporter
        p1 = self.client.post(
            f"/api/deliveries/{dlv_id}/proof",
            headers=self._h(trn_tok),
            json={"proof_type": "pickup", "weight_tonnes": 10.0, "verified_person": "Ravi Kumar"},
        )
        p2 = self.client.post(
            f"/api/deliveries/{dlv_id}/proof",
            headers=self._h(trn_tok),
            json={"proof_type": "delivery", "weight_tonnes": 9.95, "verified_person": "Gate Supervisor"},
        )
        self.assertEqual(p1.status_code, 200)
        self.assertEqual(p2.status_code, 200)

        # Turn off GPS sharing -> clears location
        gps_off = self.client.patch(
            f"/api/deliveries/{dlv_id}/location",
            headers=self._h(trn_tok),
            json={"gps_sharing_enabled": False},
        )
        self.assertIsNone(gps_off.get_json()["data"]["delivery"]["current_location"])

        # Linked facility booking is now completed
        self.assertEqual(
            self.client.get(f"/api/bookings/{bk['booking_id']}", headers=self._h(farmer)).get_json()["data"]["booking"]["status"],
            "completed",
        )

    # ------------------------------------------------------------------
    # Phase 6: Admin Governance, Reviews, Complaints, Notifications, Analytics
    # ------------------------------------------------------------------
    def test_admin_governance_notifications_reviews_complaints_and_analytics(self):
        admin = self._token("admin@mangoflow.demo", "Admin@2026")
        farmer = self._token("farmer@mangoflow.demo", "Mango@2026")

        # Transporter verification
        v_trn = self.client.post(
            "/api/transporters/trn_demo_03/verify",
            headers=self._h(admin),
            json={"decision": "verified"},
        )
        self.assertEqual(v_trn.status_code, 200)

        # Review facility
        rev = self.client.post(
            "/api/reviews",
            headers=self._h(farmer),
            json={"target_type": "facility", "target_id": "fac_demo_01", "rating": 5, "comment": "Fast unloading!"},
        )
        self.assertEqual(rev.status_code, 201)
        self.assertEqual(rev.get_json()["data"]["average_rating"], 5.0)

        # Complaint flow
        cmp_r = self.client.post(
            "/api/complaints",
            headers=self._h(farmer),
            json={"subject": "Waiting delay inquiry", "description": "Dock took 90 minutes during peak hour."},
        )
        self.assertEqual(cmp_r.status_code, 201)
        cid = cmp_r.get_json()["data"]["complaint"]["complaint_id"]
        res_cmp = self.client.patch(
            f"/api/complaints/{cid}",
            headers=self._h(admin),
            json={"status": "resolved", "admin_notes": "Follow-up completed with operator."},
        )
        self.assertEqual(res_cmp.status_code, 200)

        # Notifications read-all
        notifs = self.client.get("/api/notifications", headers=self._h(farmer))
        self.assertGreaterEqual(notifs.get_json()["data"]["unread_count"], 1)
        self.client.post("/api/notifications/read-all", headers=self._h(farmer))
        self.assertEqual(self.client.get("/api/notifications", headers=self._h(farmer)).get_json()["data"]["unread_count"], 0)

        # Analytics overview
        an = self.client.get("/api/analytics/overview", headers=self._h(admin))
        self.assertEqual(an.status_code, 200)
        self.assertGreater(an.get_json()["data"]["capacity"]["total_tonnes"], 0)

        # Self-suspend blocked for admin
        self_susp = self.client.patch(
            "/api/admin/users/demo_admin_01/status",
            headers=self._h(admin),
            json={"status": "suspended"},
        )
        self.assertEqual(self_susp.status_code, 400)

        # Suspend & verify blocked login, then reactivate
        susp = self.client.patch(
            "/api/admin/users/demo_farmer_01/status",
            headers=self._h(admin),
            json={"status": "suspended"},
        )
        self.assertEqual(susp.status_code, 200)
        blocked_login = self.client.post("/api/auth/login", json={"email": "farmer@mangoflow.demo", "password": "Mango@2026"})
        self.assertEqual(blocked_login.status_code, 403)
        react = self.client.patch(
            "/api/admin/users/demo_farmer_01/status",
            headers=self._h(admin),
            json={"status": "active"},
        )
        self.assertEqual(react.status_code, 200)


if __name__ == "__main__":
    unittest.main()
