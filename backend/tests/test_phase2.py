"""Automated Phase 2 tests: mango varieties, multi-crop catalogue, farmer requests, facilities, verification, capacity & slots."""

import sys
import tempfile
import unittest
from datetime import date, timedelta
from pathlib import Path

BACKEND_DIR = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(BACKEND_DIR))

from app import create_app


class MangoFlowPhase2TestCase(unittest.TestCase):
    def setUp(self):
        self.tmpdir = tempfile.TemporaryDirectory()
        store_path = Path(self.tmpdir.name) / "test_phase2_store.json"
        self.app = create_app(
            {
                "TESTING": True,
                "DATA_MODE": "demo",
                "AUTH_MODE": "demo",
                "APP_SECRET_KEY": "unit-test-secret-phase2",
                "DEMO_STORE_PATH": store_path,
            }
        )
        self.client = self.app.test_client()

    def tearDown(self):
        self.tmpdir.cleanup()

    def _token(self, email: str, password: str) -> str:
        resp = self.client.post("/api/auth/login", json={"email": email, "password": password})
        self.assertEqual(resp.status_code, 200)
        return resp.get_json()["data"]["token"]

    def test_catalogue_lists_mango_first_and_all_required_crops(self):
        crops_resp = self.client.get("/api/crops")
        self.assertEqual(crops_resp.status_code, 200)
        crops = crops_resp.get_json()["data"]["crops"]
        self.assertEqual(crops[0]["crop_id"], "mango")
        crop_ids = {c["crop_id"] for c in crops}
        for required in ("mango", "banana", "tomato", "onion", "chilli", "paddy", "wheat", "maize"):
            self.assertIn(required, crop_ids)

        var_resp = self.client.get("/api/mango-varieties")
        self.assertEqual(var_resp.status_code, 200)
        names = {v["name"] for v in var_resp.get_json()["data"]["varieties"]}
        for required in ("Totapuri", "Banganapalli", "Alphonso"):
            self.assertIn(required, names)

    def test_non_admin_cannot_add_crop_or_variety(self):
        farmer_tok = self._token("farmer@mangoflow.demo", "Mango@2026")
        r1 = self.client.post(
            "/api/crops",
            headers={"Authorization": f"Bearer {farmer_tok}"},
            json={"name": "Papaya", "compatible_facility_types": ["warehouse"]},
        )
        self.assertEqual(r1.status_code, 403)
        r2 = self.client.post(
            "/api/mango-varieties",
            headers={"Authorization": f"Bearer {farmer_tok}"},
            json={"name": "Dasheri"},
        )
        self.assertEqual(r2.status_code, 403)

    def test_farmer_creates_mango_request_with_urgency_and_no_auto_booking(self):
        tok = self._token("farmer@mangoflow.demo", "Mango@2026")
        today = date.today()
        resp = self.client.post(
            "/api/crop-requests",
            headers={"Authorization": f"Bearer {tok}"},
            json={
                "crop_id": "mango",
                "variety": "Alphonso",
                "quantity_tonnes": 8.5,
                "harvest_date": (today - timedelta(days=2)).isoformat(),
                "expected_delivery_date": today.isoformat(),
                "quality_grade": "Export / Premium",
                "ripeness": "ripe",
                "crop_condition": "Good",
            },
        )
        self.assertEqual(resp.status_code, 201)
        req = resp.get_json()["data"]["request"]
        self.assertEqual(req["status"], "open")
        self.assertEqual(req["unit"], "tonnes")
        self.assertIn(req["urgency"]["level"], ("critical", "high"))
        self.assertIsNotNone(req["season_info"])

    def test_mango_request_requires_variety_and_rejects_bad_dates(self):
        tok = self._token("farmer@mangoflow.demo", "Mango@2026")
        today = date.today()
        bad = self.client.post(
            "/api/crop-requests",
            headers={"Authorization": f"Bearer {tok}"},
            json={
                "crop_id": "mango",
                "variety": "",
                "quantity_tonnes": 5,
                "harvest_date": today.isoformat(),
                "expected_delivery_date": (today - timedelta(days=1)).isoformat(),
            },
        )
        self.assertEqual(bad.status_code, 400)
        details = bad.get_json()["error"]["details"]
        self.assertIn("variety", details)
        self.assertIn("expected_delivery_date", details)

    def test_farmers_only_see_verified_active_facilities(self):
        farmer_tok = self._token("farmer@mangoflow.demo", "Mango@2026")
        resp = self.client.get("/api/facilities", headers={"Authorization": f"Bearer {farmer_tok}"})
        self.assertEqual(resp.status_code, 200)
        facs = resp.get_json()["data"]["facilities"]
        self.assertGreaterEqual(len(facs), 4)
        for f in facs:
            self.assertEqual(f["verification_status"], "verified")
            self.assertTrue(f["is_active"])

        # Admin approves pending facility fac_demo_05
        admin_tok = self._token("admin@mangoflow.demo", "Admin@2026")
        ver = self.client.post(
            "/api/facilities/fac_demo_05/verify",
            headers={"Authorization": f"Bearer {admin_tok}"},
            json={"decision": "verified", "notes": "Inspected & verified."},
        )
        self.assertEqual(ver.status_code, 200)
        self.assertEqual(ver.get_json()["data"]["facility"]["verification_status"], "verified")

        # Now farmer sees fac_demo_05 too
        resp2 = self.client.get("/api/facilities", headers={"Authorization": f"Bearer {farmer_tok}"})
        ids = {f["facility_id"] for f in resp2.get_json()["data"]["facilities"]}
        self.assertIn("fac_demo_05", ids)

    def test_facility_operator_cannot_self_verify_or_set_negative_capacity(self):
        op_tok = self._token("facility@mangoflow.demo", "Mango@2026")

        tamper = self.client.patch(
            "/api/facilities/fac_demo_05",
            headers={"Authorization": f"Bearer {op_tok}"},
            json={"verification_status": "verified"},
        )
        self.assertEqual(tamper.status_code, 403)

        neg_cap = self.client.patch(
            "/api/facilities/fac_demo_01/capacity",
            headers={"Authorization": f"Bearer {op_tok}"},
            json={"total_capacity_tonnes": 100, "available_capacity_tonnes": -5},
        )
        self.assertEqual(neg_cap.status_code, 400)

        overflow = self.client.patch(
            "/api/facilities/fac_demo_01/capacity",
            headers={"Authorization": f"Bearer {op_tok}"},
            json={"total_capacity_tonnes": 100, "available_capacity_tonnes": 120},
        )
        self.assertEqual(overflow.status_code, 400)

    def test_delivery_slot_publish_toggle_and_validation(self):
        op_tok = self._token("facility@mangoflow.demo", "Mango@2026")
        today = date.today().isoformat()

        # Bad time range rejected
        bad = self.client.post(
            "/api/facilities/fac_demo_01/slots",
            headers={"Authorization": f"Bearer {op_tok}"},
            json={
                "slot_date": today,
                "start_time": "14:00",
                "end_time": "10:00",
                "max_capacity_tonnes": 10,
            },
        )
        self.assertEqual(bad.status_code, 400)

        # Incompatible crop rejected
        bad_crop = self.client.post(
            "/api/facilities/fac_demo_01/slots",
            headers={"Authorization": f"Bearer {op_tok}"},
            json={
                "slot_date": today,
                "start_time": "14:00",
                "end_time": "16:00",
                "max_capacity_tonnes": 10,
                "accepted_crops": ["wheat"],
            },
        )
        self.assertEqual(bad_crop.status_code, 400)

        # Valid slot succeeds
        good = self.client.post(
            "/api/facilities/fac_demo_01/slots",
            headers={"Authorization": f"Bearer {op_tok}"},
            json={
                "slot_date": today,
                "start_time": "14:00",
                "end_time": "17:00",
                "max_capacity_tonnes": 20,
                "notes": "Afternoon intake bay",
            },
        )
        self.assertEqual(good.status_code, 201)
        slot_id = good.get_json()["data"]["slot"]["slot_id"]

        # Pause slot
        paused = self.client.patch(
            f"/api/facilities/fac_demo_01/slots/{slot_id}",
            headers={"Authorization": f"Bearer {op_tok}"},
            json={"status": "paused"},
        )
        self.assertEqual(paused.status_code, 200)
        self.assertEqual(paused.get_json()["data"]["slot"]["status"], "paused")

        # Delete slot
        deleted = self.client.delete(
            f"/api/facilities/fac_demo_01/slots/{slot_id}",
            headers={"Authorization": f"Bearer {op_tok}"},
        )
        self.assertEqual(deleted.status_code, 200)

    def test_admin_adds_new_crop_and_variety(self):
        admin_tok = self._token("admin@mangoflow.demo", "Admin@2026")
        c_resp = self.client.post(
            "/api/crops",
            headers={"Authorization": f"Bearer {admin_tok}"},
            json={
                "name": "Papaya",
                "name_te": "బొప్పాయి",
                "category": "Fruit",
                "compatible_facility_types": ["cold_storage", "procurement_centre"],
                "shelf_life_days_min": 5,
                "shelf_life_days_max": 10,
            },
        )
        self.assertEqual(c_resp.status_code, 201)

        v_resp = self.client.post(
            "/api/mango-varieties",
            headers={"Authorization": f"Bearer {admin_tok}"},
            json={"name": "Dasheri", "name_te": "దశేరి", "usage": "Table Fruit", "shelf_life_days_min": 5, "shelf_life_days_max": 8},
        )
        self.assertEqual(v_resp.status_code, 201)

    def test_farmer_profile_gps_validation(self):
        tok = self._token("farmer@mangoflow.demo", "Mango@2026")
        bad_gps = self.client.put(
            "/api/farmer/profile",
            headers={"Authorization": f"Bearer {tok}"},
            json={
                "full_name": "Ravi Kumar",
                "mobile_number": "+91 98480 11223",
                "village": "Gudupalli",
                "location": {"lat": 140.0, "lng": 78.3, "source": "manual"},
            },
        )
        self.assertEqual(bad_gps.status_code, 400)

        good_gps = self.client.put(
            "/api/farmer/profile",
            headers={"Authorization": f"Bearer {tok}"},
            json={
                "full_name": "Ravi Kumar",
                "mobile_number": "+91 98480 11223",
                "village": "Gudupalli",
                "farm_area_acres": 14.0,
                "location": {"lat": 12.7491, "lng": 78.3435, "source": "manual"},
            },
        )
        self.assertEqual(good_gps.status_code, 200)
        self.assertEqual(good_gps.get_json()["data"]["farmer"]["location"]["lat"], 12.7491)


if __name__ == "__main__":
    unittest.main()
