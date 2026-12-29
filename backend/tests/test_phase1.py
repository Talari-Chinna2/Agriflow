"""Automated Phase 1 tests: health, config security, registration, login, RBAC, and profile protection."""

import os
import sys
import tempfile
import unittest
from pathlib import Path

# Ensure backend/ is on sys.path
BACKEND_DIR = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(BACKEND_DIR))

from app import create_app


class MangoFlowPhase1TestCase(unittest.TestCase):
    def setUp(self):
        self.tmpdir = tempfile.TemporaryDirectory()
        store_path = Path(self.tmpdir.name) / "test_demo_store.json"
        self.app = create_app(
            {
                "TESTING": True,
                "DATA_MODE": "demo",
                "AUTH_MODE": "demo",
                "APP_SECRET_KEY": "unit-test-secret-key-not-for-production",
                "DEMO_STORE_PATH": store_path,
            }
        )
        self.client = self.app.test_client()

    def tearDown(self):
        self.tmpdir.cleanup()

    def _login(self, email: str, password: str):
        return self.client.post(
            "/api/auth/login",
            json={"email": email, "password": password},
        )

    def test_health_and_public_config_do_not_expose_secrets(self):
        health = self.client.get("/api/health")
        self.assertEqual(health.status_code, 200)
        h_json = health.get_json()
        self.assertTrue(h_json["success"])
        self.assertGreaterEqual(h_json["data"]["current_phase"], 1)
        self.assertTrue(h_json["data"]["is_simulated"])

        pub = self.client.get("/api/config/public")
        self.assertEqual(pub.status_code, 200)
        pub_text = str(pub.get_json())
        self.assertNotIn("APP_SECRET_KEY", pub_text)
        self.assertNotIn("private_key", pub_text)
        self.assertNotIn("unit-test-secret-key", pub_text)

    def test_frontend_pages_served(self):
        for route in (
            "/",
            "/login.html",
            "/register.html",
            "/dashboards/farmer.html",
            "/dashboards/facility.html",
            "/dashboards/transporter.html",
            "/dashboards/admin.html",
        ):
            resp = self.client.get(route)
            self.assertEqual(resp.status_code, 200, f"Route failed: {route}")
            resp.close()

    def test_seed_accounts_login_and_dashboard_access(self):
        cases = [
            ("farmer@mangoflow.demo", "Mango@2026", "farmer"),
            ("facility@mangoflow.demo", "Mango@2026", "facility_operator"),
            ("transporter@mangoflow.demo", "Mango@2026", "transporter"),
            ("admin@mangoflow.demo", "Admin@2026", "admin"),
        ]
        for email, password, role in cases:
            resp = self._login(email, password)
            self.assertEqual(resp.status_code, 200, f"Login failed for {email}")
            data = resp.get_json()["data"]
            self.assertEqual(data["user"]["role"], role)
            self.assertNotIn("password_hash", data["user"])
            token = data["token"]

            dash = self.client.get(
                f"/api/dashboard/{role}",
                headers={"Authorization": f"Bearer {token}"},
            )
            self.assertEqual(dash.status_code, 200)
            self.assertTrue(dash.get_json()["data"]["is_simulated"])

    def test_invalid_credentials_and_missing_token_rejected(self):
        bad_login = self._login("farmer@mangoflow.demo", "WrongPass123")
        self.assertEqual(bad_login.status_code, 401)

        no_token = self.client.get("/api/auth/me")
        self.assertEqual(no_token.status_code, 401)

        fake_token = self.client.get(
            "/api/auth/me",
            headers={"Authorization": "Bearer fake.invalid.token"},
        )
        self.assertEqual(fake_token.status_code, 401)

    def test_rbac_prevents_cross_role_dashboard_access(self):
        farmer_token = self._login("farmer@mangoflow.demo", "Mango@2026").get_json()["data"]["token"]

        for forbidden_role in ("facility_operator", "transporter", "admin"):
            resp = self.client.get(
                f"/api/dashboard/{forbidden_role}",
                headers={"Authorization": f"Bearer {farmer_token}"},
            )
            self.assertEqual(resp.status_code, 403, f"Farmer should not access {forbidden_role}")

        # Admin can monitor any dashboard
        admin_token = self._login("admin@mangoflow.demo", "Admin@2026").get_json()["data"]["token"]
        for role in ("farmer", "facility_operator", "transporter", "admin"):
            resp = self.client.get(
                f"/api/dashboard/{role}",
                headers={"Authorization": f"Bearer {admin_token}"},
            )
            self.assertEqual(resp.status_code, 200)

    def test_cannot_self_register_as_admin(self):
        resp = self.client.post(
            "/api/auth/register",
            json={
                "display_name": "Sneaky User",
                "email": "sneaky@example.com",
                "phone": "+91 98480 99999",
                "password": "Password123",
                "role": "admin",
            },
        )
        self.assertEqual(resp.status_code, 400)
        self.assertIn("role", resp.get_json()["error"]["details"])

    def test_register_facility_operator_and_verify_pending_status(self):
        resp = self.client.post(
            "/api/auth/register",
            json={
                "display_name": "Lakshmi Narayana",
                "email": "lakshmi.facility@example.com",
                "phone": "+91 98480 55667",
                "password": "Password123",
                "role": "facility_operator",
                "facility_name": "Kuppam Cold Hub",
                "facility_type": "cold_storage",
                "village": "Kuppam",
                "district": "Chittoor",
                "state": "Andhra Pradesh",
                "preferred_language": "te",
            },
        )
        self.assertEqual(resp.status_code, 201)
        data = resp.get_json()["data"]
        self.assertEqual(data["user"]["role"], "facility_operator")
        self.assertEqual(data["role_profile"]["verification_status"], "pending")
        self.assertFalse(data["role_profile"]["is_active"])
        self.assertEqual(data["dashboard_url"], "/dashboards/facility.html")

    def test_duplicate_email_rejected(self):
        resp = self.client.post(
            "/api/auth/register",
            json={
                "display_name": "Duplicate Farmer",
                "email": "farmer@mangoflow.demo",
                "phone": "+91 98480 12345",
                "password": "Password123",
                "role": "farmer",
            },
        )
        self.assertEqual(resp.status_code, 409)

    def test_profile_update_blocks_privilege_escalation(self):
        farmer_token = self._login("farmer@mangoflow.demo", "Mango@2026").get_json()["data"]["token"]

        blocked = self.client.patch(
            "/api/auth/me",
            headers={"Authorization": f"Bearer {farmer_token}"},
            json={"role": "admin"},
        )
        self.assertEqual(blocked.status_code, 403)

        allowed = self.client.patch(
            "/api/auth/me",
            headers={"Authorization": f"Bearer {farmer_token}"},
            json={"display_name": "Ravi Kumar Updated", "preferred_language": "te"},
        )
        self.assertEqual(allowed.status_code, 200)
        self.assertEqual(allowed.get_json()["data"]["user"]["preferred_language"], "te")
        self.assertEqual(allowed.get_json()["data"]["user"]["role"], "farmer")


if __name__ == "__main__":
    unittest.main()
