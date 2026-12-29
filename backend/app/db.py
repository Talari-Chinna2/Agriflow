"""Unified database layer for Cloud Firestore (production) and local Demo JSON store (dev only)."""

import json
import threading
from datetime import date, timedelta
from pathlib import Path
from typing import Any
from werkzeug.security import generate_password_hash

from .config import Config
from .domain import compute_harvest_urgency, get_mango_season
from .firebase_client import get_firestore_client
from .utils import generate_id, utc_now_iso

# All core MangoFlow Firestore collections (Section 14 + audit_logs)
COLLECTIONS = (
    "users",
    "farmers",
    "facilities",
    "crops",
    "mango_varieties",
    "facility_requirements",
    "facility_slots",
    "crop_requests",
    "matches",
    "bookings",
    "transporters",
    "transport_bookings",
    "deliveries",
    "notifications",
    "reviews",
    "complaints",
    "audit_logs",
)


class DemoJSONStore:
    """Thread-safe local JSON document store mimicking core Firestore operations.

    USED ONLY when DATA_MODE=demo. All records are clearly flagged as simulated data.
    """

    def __init__(self, path: Path):
        self.path = path
        self._lock = threading.RLock()
        self.path.parent.mkdir(parents=True, exist_ok=True)
        if not self.path.exists():
            self._data = {name: {} for name in COLLECTIONS}
            self._seed_demo_data()
            self._seed_phase2_data()
            self._seed_phase3_to_6_data()
            self._save()
        else:
            self._data = self._load()
            self._ensure_collections()
            if self._seed_phase2_data():
                self._save()
            if self._seed_phase3_to_6_data():
                self._save()

    def _load(self) -> dict[str, dict[str, dict]]:
        with self._lock:
            with self.path.open("r", encoding="utf-8") as fh:
                return json.load(fh)

    def _save(self) -> None:
        with self._lock:
            tmp_path = self.path.with_suffix(".tmp")
            with tmp_path.open("w", encoding="utf-8") as fh:
                json.dump(self._data, fh, indent=2, ensure_ascii=False)
            tmp_path.replace(self.path)

    def _ensure_collections(self) -> None:
        changed = False
        for name in COLLECTIONS:
            if name not in self._data:
                self._data[name] = {}
                changed = True
        if changed:
            self._save()

    def _seed_demo_data(self) -> None:
        """Seed realistic Kuppam-region sample accounts (clearly labeled simulated)."""
        now = utc_now_iso()

        demo_users = [
            {
                "uid": "demo_farmer_01",
                "email": "farmer@mangoflow.demo",
                "password_hash": generate_password_hash("Mango@2026"),
                "display_name": "Ravi Kumar",
                "phone": "+91 98480 11223",
                "role": "farmer",
                "preferred_language": "en",
                "village": "Gudupalli",
                "district": "Chittoor (Kuppam)",
                "state": "Andhra Pradesh",
                "status": "active",
                "is_verified": True,
                "is_simulated": True,
                "created_at": now,
                "updated_at": now,
            },
            {
                "uid": "demo_facility_01",
                "email": "facility@mangoflow.demo",
                "password_hash": generate_password_hash("Mango@2026"),
                "display_name": "Srinivas Reddy",
                "phone": "+91 98480 44556",
                "role": "facility_operator",
                "preferred_language": "en",
                "village": "Kuppam Industrial Estate",
                "district": "Chittoor (Kuppam)",
                "state": "Andhra Pradesh",
                "status": "active",
                "is_verified": True,
                "is_simulated": True,
                "created_at": now,
                "updated_at": now,
            },
            {
                "uid": "demo_transporter_01",
                "email": "transporter@mangoflow.demo",
                "password_hash": generate_password_hash("Mango@2026"),
                "display_name": "Venkatesh Rao",
                "phone": "+91 98480 77889",
                "role": "transporter",
                "preferred_language": "en",
                "village": "Palamaner Road, Kuppam",
                "district": "Chittoor (Kuppam)",
                "state": "Andhra Pradesh",
                "status": "active",
                "is_verified": True,
                "is_simulated": True,
                "created_at": now,
                "updated_at": now,
            },
            {
                "uid": "demo_admin_01",
                "email": "admin@mangoflow.demo",
                "password_hash": generate_password_hash("Admin@2026"),
                "display_name": "MangoFlow Admin",
                "phone": "+91 98480 00001",
                "role": "admin",
                "preferred_language": "en",
                "village": "Kuppam HQ",
                "district": "Chittoor (Kuppam)",
                "state": "Andhra Pradesh",
                "status": "active",
                "is_verified": True,
                "is_simulated": True,
                "created_at": now,
                "updated_at": now,
            },
        ]

        for user in demo_users:
            self._data["users"][user["uid"]] = user

        # Role-specific starter profiles (expanded in Phase 2 & Phase 5)
        self._data["farmers"]["demo_farmer_01"] = {
            "farmer_id": "demo_farmer_01",
            "user_id": "demo_farmer_01",
            "full_name": "Ravi Kumar",
            "mobile_number": "+91 98480 11223",
            "village": "Gudupalli",
            "district": "Chittoor (Kuppam)",
            "state": "Andhra Pradesh",
            "farm_name": "Sri Sai Mango Orchards (Demo)",
            "farm_area_acres": 12.5,
            "primary_crop": "mango",
            "primary_varieties": ["Totapuri", "Banganapalli"],
            "location": {"lat": 12.7485, "lng": 78.3422, "source": "simulated"},
            "is_simulated": True,
            "created_at": now,
            "updated_at": now,
        }

        self._data["facilities"]["fac_demo_01"] = {
            "facility_id": "fac_demo_01",
            "owner_uid": "demo_facility_01",
            "name": "Kuppam Mango Pulp & Processing Ltd. (Demo)",
            "facility_type": "processing_factory",
            "address": "Plot 14, Kuppam Industrial Park, Andhra Pradesh",
            "contact_phone": "+91 98480 44556",
            "location": {"lat": 12.7621, "lng": 78.3568, "source": "simulated"},
            "accepted_crops": ["mango"],
            "accepted_mango_varieties": ["Totapuri", "Banganapalli", "Alphonso"],
            "total_capacity_tonnes": 120.0,
            "available_capacity_tonnes": 78.0,
            "verification_status": "verified",
            "is_active": True,
            "is_simulated": True,
            "last_capacity_updated_at": now,
            "created_at": now,
            "updated_at": now,
        }

        self._data["transporters"]["trn_demo_01"] = {
            "transporter_id": "trn_demo_01",
            "user_id": "demo_transporter_01",
            "company_name": "Venkatesh Agro Logistics (Demo)",
            "owner_name": "Venkatesh Rao",
            "phone": "+91 98480 77889",
            "vehicle_type": "6-Wheeler Open Truck",
            "vehicle_registration": "AP-03-MF-4821",
            "carrying_capacity_tonnes": 10.0,
            "service_areas": ["Kuppam", "Palamaner", "Chittoor", "Krishnagiri"],
            "verification_status": "verified",
            "is_available": True,
            "is_simulated": True,
            "created_at": now,
            "updated_at": now,
        }

        # Seed baseline mango varieties & crops preview (full management in Phase 2)
        varieties = [
            ("var_totapuri", "Totapuri", "Processing & Fresh", 7, 10),
            ("var_banganapalli", "Banganapalli", "Table Fruit & Export", 6, 9),
            ("var_alphonso", "Alphonso", "Premium Fresh & Pulp", 5, 8),
        ]
        for vid, name, usage, shelf_min, shelf_max in varieties:
            self._data["mango_varieties"][vid] = {
                "variety_id": vid,
                "name": name,
                "usage": usage,
                "shelf_life_days_min": shelf_min,
                "shelf_life_days_max": shelf_max,
                "is_simulated": True,
                "created_at": now,
                "updated_at": now,
            }

        self._data["audit_logs"]["audit_seed_01"] = {
            "log_id": "audit_seed_01",
            "actor_uid": "system",
            "actor_role": "system",
            "action": "DEMO_STORE_INITIALIZED",
            "target_collection": "system",
            "target_id": "phase1",
            "details": "Seeded local simulated Phase 1 demo accounts (Kuppam region).",
            "is_simulated": True,
            "created_at": now,
        }

    def _seed_phase2_data(self) -> bool:
        """Idempotently seed Phase 2 mango varieties, multi-crop catalogue, facilities, slots & requests."""
        changed = False
        now = utc_now_iso()
        today = date.today()

        # 1. Configurable Mango Varieties
        varieties = [
            {
                "variety_id": "var_totapuri",
                "name": "Totapuri",
                "name_te": "తోతాపురి",
                "usage": "Processing (Pulp/Juice) & Fresh",
                "processing_requirements": "Mature green to semi-ripe; wash & grade before pulping line.",
                "storage_requirements": "10–13°C ventilated crates; avoid stacking over 5 layers.",
                "peak_months": "May–Jul",
                "shelf_life_days_min": 7,
                "shelf_life_days_max": 10,
                "is_active": True,
            },
            {
                "variety_id": "var_banganapalli",
                "name": "Banganapalli",
                "name_te": "బంగినపల్లి",
                "usage": "Table Fruit, Retail & Export",
                "processing_requirements": "Gentle hand sorting; blemish-free skin for Grade A/Export.",
                "storage_requirements": "12–13°C with 85–90% RH; cushioned crates required.",
                "peak_months": "Apr–Jun",
                "shelf_life_days_min": 6,
                "shelf_life_days_max": 9,
                "is_active": True,
            },
            {
                "variety_id": "var_alphonso",
                "name": "Alphonso",
                "name_te": "అల్ఫాన్సో",
                "usage": "Premium Fresh, Export & Pulp",
                "processing_requirements": "Strict ripeness sorting; zero bruising tolerance.",
                "storage_requirements": "12–14°C cold room or rapid dispatch within 48 hours.",
                "peak_months": "Apr–May",
                "shelf_life_days_min": 5,
                "shelf_life_days_max": 8,
                "is_active": True,
            },
            {
                "variety_id": "var_imam_pasand",
                "name": "Imam Pasand",
                "name_te": "ఇమామ్ పసంద్",
                "usage": "Premium Table Fruit",
                "processing_requirements": "Careful cushioning; direct retail packing preferred.",
                "storage_requirements": "12–13°C; avoid ethylene exposure until retail display.",
                "peak_months": "May–Jun",
                "shelf_life_days_min": 5,
                "shelf_life_days_max": 7,
                "is_active": True,
            },
            {
                "variety_id": "var_neelum",
                "name": "Neelum",
                "name_te": "నీలం",
                "usage": "Late-Season Fresh & Pickling/Pulp",
                "processing_requirements": "Sort by maturity; good transport resilience.",
                "storage_requirements": "10–12°C ventilated storage crates.",
                "peak_months": "Jun–Aug",
                "shelf_life_days_min": 8,
                "shelf_life_days_max": 12,
                "is_active": True,
            },
        ]
        for v in varieties:
            existing = self._data["mango_varieties"].get(v["variety_id"])
            if not existing or "processing_requirements" not in existing:
                v.update({"is_simulated": True, "created_at": existing["created_at"] if existing else now, "updated_at": now})
                self._data["mango_varieties"][v["variety_id"]] = v
                changed = True

        # 2. Configurable Multi-Crop Catalogue (Mango is Primary)
        crops = [
            {
                "crop_id": "mango",
                "name": "Mango",
                "name_te": "మామిడి",
                "category": "Fruit (Primary)",
                "is_primary": True,
                "unit": "tonnes",
                "handling_requirements": "Ventilated plastic crates; avoid direct sun and deep stacking to prevent sap burn and bruising.",
                "storage_requirements": "Cool shaded dock or 10–13°C cold storage depending on variety and ripeness.",
                "temperature_range_c": "10–13°C",
                "quality_grades": ["Export / Premium", "Grade A", "Grade B", "Processing Grade"],
                "compatible_facility_types": ["processing_factory", "warehouse", "cold_storage", "procurement_centre"],
                "shelf_life_days_min": 5,
                "shelf_life_days_max": 12,
                "is_active": True,
            },
            {
                "crop_id": "banana",
                "name": "Banana",
                "name_te": "అరటి",
                "category": "Fruit",
                "is_primary": False,
                "unit": "tonnes",
                "handling_requirements": "Foam-padded bunches or cartons; minimize mechanical shock during loading.",
                "storage_requirements": "13–14°C ripening/cold chamber; avoid chilling below 12°C.",
                "temperature_range_c": "13–14°C",
                "quality_grades": ["Export / Premium", "Grade A", "Grade B"],
                "compatible_facility_types": ["cold_storage", "warehouse", "procurement_centre"],
                "shelf_life_days_min": 5,
                "shelf_life_days_max": 10,
                "is_active": True,
            },
            {
                "crop_id": "tomato",
                "name": "Tomato",
                "name_te": "టమోటా",
                "category": "Vegetable",
                "is_primary": False,
                "unit": "tonnes",
                "handling_requirements": "Shallow rigid crates; separate cracked fruit immediately before pulping or sale.",
                "storage_requirements": "10–12°C for breaker/pink stage; rapid dispatch for ripe processing lots.",
                "temperature_range_c": "10–12°C",
                "quality_grades": ["Grade A", "Grade B", "Processing Grade"],
                "compatible_facility_types": ["processing_factory", "cold_storage", "procurement_centre"],
                "shelf_life_days_min": 3,
                "shelf_life_days_max": 7,
                "is_active": True,
            },
            {
                "crop_id": "onion",
                "name": "Onion",
                "name_te": "ఉల్లిపాయ",
                "category": "Vegetable",
                "is_primary": False,
                "unit": "tonnes",
                "handling_requirements": "Cured dry bulbs packed in breathable mesh sacks; keep free of moisture.",
                "storage_requirements": "Dry ventilated warehouse with low humidity (60–70% RH).",
                "temperature_range_c": "25–30°C (dry) or 0–2°C",
                "quality_grades": ["Export / Premium", "Grade A", "Grade B", "Grade C"],
                "compatible_facility_types": ["warehouse", "cold_storage", "procurement_centre"],
                "shelf_life_days_min": 30,
                "shelf_life_days_max": 120,
                "is_active": True,
            },
            {
                "crop_id": "chilli",
                "name": "Chilli",
                "name_te": "మిర్చి",
                "category": "Spice / Vegetable",
                "is_primary": False,
                "unit": "tonnes",
                "handling_requirements": "Dry gunny/jute bags for red dry chilli; ventilated crates for green chilli.",
                "storage_requirements": "Cold storage (4–7°C) for dry red chilli colour retention.",
                "temperature_range_c": "4–7°C",
                "quality_grades": ["Export / Premium", "Grade A", "Grade B", "Processing Grade"],
                "compatible_facility_types": ["cold_storage", "warehouse", "processing_factory", "procurement_centre"],
                "shelf_life_days_min": 7,
                "shelf_life_days_max": 180,
                "is_active": True,
            },
            {
                "crop_id": "paddy",
                "name": "Paddy",
                "name_te": "వరి",
                "category": "Grain",
                "is_primary": False,
                "unit": "tonnes",
                "handling_requirements": "Moisture check <= 14%; clean jute/HDPE bags away from floor dampness.",
                "storage_requirements": "Palletized dry warehouse with pest control.",
                "temperature_range_c": "Ambient dry",
                "quality_grades": ["Grade A", "Grade B", "Grade C"],
                "compatible_facility_types": ["warehouse", "procurement_centre"],
                "shelf_life_days_min": 90,
                "shelf_life_days_max": 365,
                "is_active": True,
            },
            {
                "crop_id": "wheat",
                "name": "Wheat",
                "name_te": "గోధుమ",
                "category": "Grain",
                "is_primary": False,
                "unit": "tonnes",
                "handling_requirements": "Moisture check <= 12%; clean dry sacks free of foreign matter.",
                "storage_requirements": "Airtight or well-ventilated dry warehouse.",
                "temperature_range_c": "Ambient dry",
                "quality_grades": ["Grade A", "Grade B", "Grade C"],
                "compatible_facility_types": ["warehouse", "procurement_centre"],
                "shelf_life_days_min": 120,
                "shelf_life_days_max": 365,
                "is_active": True,
            },
            {
                "crop_id": "maize",
                "name": "Maize",
                "name_te": "మొక్కజొన్న",
                "category": "Grain",
                "is_primary": False,
                "unit": "tonnes",
                "handling_requirements": "Shelled dry kernels <= 13.5% moisture; check for aflatoxin/mold.",
                "storage_requirements": "Dry ventilated grain warehouse.",
                "temperature_range_c": "Ambient dry",
                "quality_grades": ["Grade A", "Grade B", "Processing Grade"],
                "compatible_facility_types": ["warehouse", "processing_factory", "procurement_centre"],
                "shelf_life_days_min": 90,
                "shelf_life_days_max": 270,
                "is_active": True,
            },
        ]
        for c in crops:
            if c["crop_id"] not in self._data["crops"]:
                c.update({"is_simulated": True, "created_at": now, "updated_at": now})
                self._data["crops"][c["crop_id"]] = c
                changed = True

        # 3. Enrich starter demo facility + seed 4 additional Kuppam-region facilities across all 4 types
        if "fac_demo_01" in self._data["facilities"] and "charges" not in self._data["facilities"]["fac_demo_01"]:
            self._data["facilities"]["fac_demo_01"].update({
                "district": "Chittoor (Kuppam)",
                "state": "Andhra Pradesh",
                "contact_email": "intake@kuppammangopulp.demo",
                "operating_hours": "06:00 - 22:00",
                "handling_notes": "Automated washing & aseptic pulp line. Crate weighing bridge at Gate 2.",
                "accepted_grades": ["Grade A", "Grade B", "Processing Grade"],
                "avg_waiting_time_mins": 40,
                "unit": "tonnes",
                "charges": {
                    "handling_per_tonne": 350.0,
                    "processing_per_tonne": 600.0,
                    "storage_per_tonne_per_day": 0.0,
                    "other_per_tonne": 100.0,
                },
                "updated_at": now,
            })
            changed = True

        extra_facilities = [
            {
                "facility_id": "fac_demo_02",
                "owner_uid": "demo_facility_01",
                "name": "Palamaner Agro Cold Storage Hub (Demo)",
                "facility_type": "cold_storage",
                "address": "NH-42 Logistics Zone, Palamaner, Andhra Pradesh",
                "district": "Chittoor",
                "state": "Andhra Pradesh",
                "contact_phone": "+91 98480 33445",
                "contact_email": "bookings@palamanercold.demo",
                "operating_hours": "24 Hours",
                "handling_notes": "Multi-chamber temperature-controlled rooms (2°C to 14°C).",
                "accepted_grades": ["Export / Premium", "Grade A", "Grade B"],
                "accepted_crops": ["mango", "banana", "tomato", "chilli"],
                "accepted_mango_varieties": ["Banganapalli", "Alphonso", "Imam Pasand", "Totapuri"],
                "total_capacity_tonnes": 90.0,
                "available_capacity_tonnes": 42.0,
                "avg_waiting_time_mins": 25,
                "unit": "tonnes",
                "charges": {
                    "handling_per_tonne": 300.0,
                    "processing_per_tonne": 0.0,
                    "storage_per_tonne_per_day": 180.0,
                    "other_per_tonne": 80.0,
                },
                "location": {"lat": 13.2006, "lng": 78.7458, "source": "simulated"},
                "verification_status": "verified",
                "is_active": True,
                "is_simulated": True,
                "last_capacity_updated_at": now,
                "created_at": now,
                "updated_at": now,
            },
            {
                "facility_id": "fac_demo_03",
                "owner_uid": "demo_facility_01",
                "name": "Krishnagiri Mango & Tomato Processing Unit (Demo)",
                "facility_type": "processing_factory",
                "address": "SIDCO Food Park, Krishnagiri, Tamil Nadu",
                "district": "Krishnagiri",
                "state": "Tamil Nadu",
                "contact_phone": "+91 94430 22334",
                "contact_email": "procurement@krishnagirifoods.demo",
                "operating_hours": "05:30 - 21:00",
                "handling_notes": "Dual line for Totapuri pulp and ripe tomato paste.",
                "accepted_grades": ["Grade A", "Grade B", "Processing Grade"],
                "accepted_crops": ["mango", "tomato"],
                "accepted_mango_varieties": ["Totapuri", "Alphonso", "Neelum"],
                "total_capacity_tonnes": 150.0,
                "available_capacity_tonnes": 64.0,
                "avg_waiting_time_mins": 55,
                "unit": "tonnes",
                "charges": {
                    "handling_per_tonne": 320.0,
                    "processing_per_tonne": 520.0,
                    "storage_per_tonne_per_day": 0.0,
                    "other_per_tonne": 90.0,
                },
                "location": {"lat": 12.5186, "lng": 78.2137, "source": "simulated"},
                "verification_status": "verified",
                "is_active": True,
                "is_simulated": True,
                "last_capacity_updated_at": now,
                "created_at": now,
                "updated_at": now,
            },
            {
                "facility_id": "fac_demo_04",
                "owner_uid": "demo_facility_01",
                "name": "Chittoor Grain & Multi-Crop Warehouse (Demo)",
                "facility_type": "warehouse",
                "address": "Market Yard Road, Chittoor, Andhra Pradesh",
                "district": "Chittoor",
                "state": "Andhra Pradesh",
                "contact_phone": "+91 98480 66778",
                "contact_email": "desk@chittoorwarehouse.demo",
                "operating_hours": "07:00 - 19:00",
                "handling_notes": "Dry palletized bays with moisture meters & digital weighbridge.",
                "accepted_grades": ["Grade A", "Grade B", "Grade C", "Processing Grade"],
                "accepted_crops": ["onion", "paddy", "wheat", "maize", "chilli", "mango"],
                "accepted_mango_varieties": ["Totapuri", "Neelum"],
                "total_capacity_tonnes": 220.0,
                "available_capacity_tonnes": 135.0,
                "avg_waiting_time_mins": 30,
                "unit": "tonnes",
                "charges": {
                    "handling_per_tonne": 220.0,
                    "processing_per_tonne": 0.0,
                    "storage_per_tonne_per_day": 95.0,
                    "other_per_tonne": 50.0,
                },
                "location": {"lat": 13.2172, "lng": 79.1003, "source": "simulated"},
                "verification_status": "verified",
                "is_active": True,
                "is_simulated": True,
                "last_capacity_updated_at": now,
                "created_at": now,
                "updated_at": now,
            },
            {
                "facility_id": "fac_demo_05",
                "owner_uid": "demo_facility_01",
                "name": "V. Kota Agri Procurement Centre (Demo — Pending)",
                "facility_type": "procurement_centre",
                "address": "APMC Annex, Venkatagirikota, Andhra Pradesh",
                "district": "Chittoor (Kuppam)",
                "state": "Andhra Pradesh",
                "contact_phone": "+91 98480 99112",
                "contact_email": "vkota.centre@mangoflow.demo",
                "operating_hours": "06:30 - 18:30",
                "handling_notes": "Direct farm-gate aggregation centre awaiting admin verification.",
                "accepted_grades": ["Grade A", "Grade B", "Grade C"],
                "accepted_crops": ["mango", "tomato", "banana", "onion"],
                "accepted_mango_varieties": ["Totapuri", "Banganapalli", "Neelum"],
                "total_capacity_tonnes": 60.0,
                "available_capacity_tonnes": 60.0,
                "avg_waiting_time_mins": 20,
                "unit": "tonnes",
                "charges": {
                    "handling_per_tonne": 180.0,
                    "processing_per_tonne": 0.0,
                    "storage_per_tonne_per_day": 60.0,
                    "other_per_tonne": 40.0,
                },
                "location": {"lat": 13.0018, "lng": 78.4912, "source": "simulated"},
                "verification_status": "pending",
                "is_active": False,
                "is_simulated": True,
                "last_capacity_updated_at": now,
                "created_at": now,
                "updated_at": now,
            },
        ]
        for fac in extra_facilities:
            if fac["facility_id"] not in self._data["facilities"]:
                self._data["facilities"][fac["facility_id"]] = fac
                changed = True

        # 4. Published Delivery Slots (linked to facilities)
        if not self._data["facility_slots"]:
            slot_specs = [
                ("slot_demo_01", "fac_demo_01", 0, "07:00", "10:00", 25.0, 25.0, ["mango"], "Morning pulp intake bay"),
                ("slot_demo_02", "fac_demo_01", 1, "10:00", "14:00", 30.0, 30.0, ["mango"], "Midday Totapuri intake"),
                ("slot_demo_03", "fac_demo_02", 0, "08:00", "12:00", 18.0, 18.0, ["mango", "banana", "tomato", "chilli"], "Cold chamber bay A"),
                ("slot_demo_04", "fac_demo_03", 1, "06:00", "11:00", 20.0, 20.0, ["mango", "tomato"], "Dual-line morning slot"),
                ("slot_demo_05", "fac_demo_04", 2, "09:00", "15:00", 40.0, 40.0, ["onion", "paddy", "wheat", "maize", "chilli", "mango"], "Dry warehouse bay 3"),
            ]
            for sid, fid, day_offset, st, et, mcap, acap, acrops, notes in slot_specs:
                self._data["facility_slots"][sid] = {
                    "slot_id": sid,
                    "facility_id": fid,
                    "slot_date": (today + timedelta(days=day_offset)).isoformat(),
                    "start_time": st,
                    "end_time": et,
                    "max_capacity_tonnes": mcap,
                    "available_capacity_tonnes": acap,
                    "accepted_crops": acrops,
                    "status": "open",
                    "notes": notes,
                    "unit": "tonnes",
                    "is_simulated": True,
                    "created_at": now,
                    "updated_at": now,
                }
            changed = True

        # 5. Seed Farmer Crop Availability Requests (including Mango urgency metadata)
        if not self._data["crop_requests"]:
            req_specs = [
                {
                    "request_id": "req_demo_01",
                    "crop_id": "mango",
                    "variety": "Totapuri",
                    "quantity_tonnes": 10.0,
                    "harvest_offset": -1,
                    "delivery_offset": 1,
                    "quality_grade": "Processing Grade",
                    "ripeness": "semi_ripe",
                    "crop_condition": "Good",
                    "shelf_days": 8,
                    "processing_requirements": "Suitable for mango pulp extraction.",
                    "storage_requirements": "Shaded ventilated crates until dispatch.",
                    "notes": "Demo Totapuri harvest ready near Gudupalli, Kuppam.",
                },
                {
                    "request_id": "req_demo_02",
                    "crop_id": "mango",
                    "variety": "Banganapalli",
                    "quantity_tonnes": 6.5,
                    "harvest_offset": 0,
                    "delivery_offset": 2,
                    "quality_grade": "Export / Premium",
                    "ripeness": "mature_green",
                    "crop_condition": "Excellent",
                    "shelf_days": 9,
                    "processing_requirements": "Fresh table fruit packing — avoid bruising.",
                    "storage_requirements": "Cold storage 12–13°C preferred.",
                    "notes": "Demo Banganapalli premium orchard lot.",
                },
                {
                    "request_id": "req_demo_03",
                    "crop_id": "tomato",
                    "variety": "Hybrid Local",
                    "quantity_tonnes": 10.0,
                    "harvest_offset": 0,
                    "delivery_offset": 1,
                    "quality_grade": "Grade A",
                    "ripeness": "semi_ripe",
                    "crop_condition": "Good",
                    "shelf_days": 5,
                    "processing_requirements": "Suitable for paste or fresh market.",
                    "storage_requirements": "Rigid shallow crates.",
                    "notes": "Demo multi-crop lot — ideal for testing 6+4 tonne load splitting in Phase 4.",
                },
            ]
            for spec in req_specs:
                h_iso = (today + timedelta(days=spec["harvest_offset"])).isoformat()
                d_iso = (today + timedelta(days=spec["delivery_offset"])).isoformat()
                urgency = compute_harvest_urgency(
                    spec["crop_id"],
                    h_iso,
                    spec["shelf_days"],
                    spec["ripeness"],
                    spec["crop_condition"],
                    reference_date=today,
                )
                season = get_mango_season(h_iso) if spec["crop_id"] == "mango" else None
                self._data["crop_requests"][spec["request_id"]] = {
                    "request_id": spec["request_id"],
                    "farmer_id": "demo_farmer_01",
                    "farmer_name": "Ravi Kumar",
                    "crop_id": spec["crop_id"],
                    "variety": spec["variety"],
                    "quantity_tonnes": spec["quantity_tonnes"],
                    "remaining_quantity_tonnes": spec["quantity_tonnes"],
                    "unit": "tonnes",
                    "harvest_date": h_iso,
                    "expected_delivery_date": d_iso,
                    "quality_grade": spec["quality_grade"],
                    "ripeness": spec["ripeness"],
                    "crop_condition": spec["crop_condition"],
                    "expected_shelf_life_days": spec["shelf_days"],
                    "urgency": urgency,
                    "season_info": season,
                    "processing_requirements": spec["processing_requirements"],
                    "storage_requirements": spec["storage_requirements"],
                    "preferred_facility_types": [],
                    "pickup_address": "Gudupalli, Kuppam, Chittoor District",
                    "location": {"lat": 12.7485, "lng": 78.3422, "source": "simulated"},
                    "notes": spec["notes"],
                    "status": "open",
                    "is_simulated": True,
                    "created_at": now,
                    "updated_at": now,
                }
            changed = True

        return changed

    def _seed_phase3_to_6_data(self) -> bool:
        """Idempotently seed sample procurement requirement, transporters with tariffs & demo notification."""
        changed = False
        now = utc_now_iso()
        today = date.today()

        # Enrich starter transporter with rates & GPS
        if "trn_demo_01" in self._data["transporters"] and "rate_per_km" not in self._data["transporters"]["trn_demo_01"]:
            self._data["transporters"]["trn_demo_01"].update({
                "base_charge_inr": 650.0,
                "rate_per_km": 22.0,
                "rate_per_tonne_per_km": 15.0,
                "gps_sharing_enabled": True,
                "current_location": {"lat": 12.7520, "lng": 78.3480, "source": "simulated"},
                "updated_at": now,
            })
            changed = True

        # Add a second verified transporter (Reefer / Cold van) and a pending transporter for admin queue
        extra_transporters = [
            {
                "transporter_id": "trn_demo_02",
                "user_id": "demo_transporter_01",
                "company_name": "Kuppam Fresh Reefer Fleet (Demo)",
                "owner_name": "Venkatesh Rao",
                "phone": "+91 98480 77890",
                "vehicle_type": "Refrigerated Van",
                "vehicle_registration": "AP-03-RF-9012",
                "carrying_capacity_tonnes": 6.0,
                "service_areas": ["Kuppam", "Palamaner", "Chittoor", "Bengaluru"],
                "base_charge_inr": 1100.0,
                "rate_per_km": 32.0,
                "rate_per_tonne_per_km": 21.0,
                "verification_status": "verified",
                "is_available": True,
                "gps_sharing_enabled": False,
                "current_location": {"lat": 12.7600, "lng": 78.3610, "source": "simulated"},
                "is_simulated": True,
                "created_at": now,
                "updated_at": now,
            },
            {
                "transporter_id": "trn_demo_03",
                "user_id": "demo_transporter_01",
                "company_name": "Baireddipalle Mini Trucks (Demo — Pending)",
                "owner_name": "Venkatesh Rao",
                "phone": "+91 98480 77891",
                "vehicle_type": "Mini Truck",
                "vehicle_registration": "AP-03-MT-2231",
                "carrying_capacity_tonnes": 3.0,
                "service_areas": ["Kuppam", "V. Kota", "Baireddipalle"],
                "base_charge_inr": 450.0,
                "rate_per_km": 16.0,
                "rate_per_tonne_per_km": 14.0,
                "verification_status": "pending",
                "is_available": True,
                "gps_sharing_enabled": False,
                "current_location": None,
                "is_simulated": True,
                "created_at": now,
                "updated_at": now,
            },
        ]
        for trn in extra_transporters:
            if trn["transporter_id"] not in self._data["transporters"]:
                self._data["transporters"][trn["transporter_id"]] = trn
                changed = True

        # Add extra farmer requests to demonstrate Facility-to-Farmer 30t Totapuri matching (10t + 12t + 8t)
        if "req_demo_04" not in self._data["crop_requests"]:
            extra_reqs = [
                ("req_demo_04", "Totapuri", 12.0, "Processing Grade", "mature_green", 12.7350, 78.3290, "Santhipuram, Kuppam"),
                ("req_demo_05", "Totapuri", 8.0, "Grade A", "semi_ripe", 12.7710, 78.3690, "Ramakuppam, Chittoor"),
            ]
            for rid, var, qty, grade, ripe, lat, lng, addr in extra_reqs:
                h_iso = today.isoformat()
                d_iso = (today + timedelta(days=2)).isoformat()
                self._data["crop_requests"][rid] = {
                    "request_id": rid,
                    "farmer_id": "demo_farmer_01",
                    "farmer_name": f"Ravi Kumar ({addr.split(',')[0]} Lot)",
                    "crop_id": "mango",
                    "variety": var,
                    "quantity_tonnes": qty,
                    "remaining_quantity_tonnes": qty,
                    "unit": "tonnes",
                    "harvest_date": h_iso,
                    "expected_delivery_date": d_iso,
                    "quality_grade": grade,
                    "ripeness": ripe,
                    "crop_condition": "Good",
                    "expected_shelf_life_days": 8,
                    "urgency": compute_harvest_urgency("mango", h_iso, 8, ripe, "Good", reference_date=today),
                    "season_info": get_mango_season(h_iso),
                    "processing_requirements": "Suitable for Totapuri pulp extraction.",
                    "storage_requirements": "Ventilated crates.",
                    "preferred_facility_types": [],
                    "pickup_address": addr,
                    "location": {"lat": lat, "lng": lng, "source": "simulated"},
                    "notes": "Demo multi-farmer lot for 30t procurement matching example.",
                    "status": "open",
                    "is_simulated": True,
                    "created_at": now,
                    "updated_at": now,
                }
            changed = True

        # Seed sample Facility Procurement Requirement (30 tonnes Totapuri mango!)
        if not self._data["facility_requirements"]:
            self._data["facility_requirements"]["proc_demo_01"] = {
                "requirement_id": "proc_demo_01",
                "facility_id": "fac_demo_01",
                "facility_name": "Kuppam Mango Pulp & Processing Ltd. (Demo)",
                "owner_uid": "demo_facility_01",
                "crop_id": "mango",
                "variety": "Totapuri",
                "required_quantity_tonnes": 30.0,
                "accepted_grades": ["Grade A", "Grade B", "Processing Grade"],
                "expected_price_min_per_tonne": 18000.0,
                "expected_price_max_per_tonne": 22000.0,
                "delivery_by_date": (today + timedelta(days=5)).isoformat(),
                "notes": "Demo pulp season requirement — MangoFlow automatically finds matching Totapuri lots.",
                "status": "open",
                "is_simulated": True,
                "created_at": now,
                "updated_at": now,
            }
            changed = True

        # Seed welcome notification for each role if empty
        if not self._data["notifications"]:
            self._data["notifications"]["notif_seed_01"] = {
                "notification_id": "notif_seed_01",
                "recipient_uid": "demo_farmer_01",
                "title": "Welcome to MangoFlow",
                "message": "Your Kuppam demo requests are ready. Open 'Facility Matches & Map' to compare verified facilities and try load splitting!",
                "category": "system",
                "is_read": False,
                "is_simulated": True,
                "created_at": now,
            }
            changed = True

        return changed

    def atomic_reserve_capacity(self, facility_id: str, slot_id: str, qty_tonnes: float, now_iso: str) -> tuple[dict, dict]:
        """Thread-safe atomic reservation ensuring neither facility nor slot capacity goes negative."""
        with self._lock:
            fac = self._data["facilities"].get(facility_id)
            slot = self._data["facility_slots"].get(slot_id)
            if not fac:
                raise ValueError("Facility not found.")
            if not slot or slot.get("facility_id") != facility_id:
                raise ValueError("Delivery slot not found for this facility.")
            if slot.get("status") != "open":
                raise ValueError("Selected delivery slot is not open.")

            fac_avail = float(fac.get("available_capacity_tonnes") or 0.0)
            slot_avail = float(slot.get("available_capacity_tonnes") or 0.0)
            qty = round(float(qty_tonnes), 2)
            if qty <= 0:
                raise ValueError("Booking quantity must be greater than 0.")
            if fac_avail < qty:
                raise ValueError(f"Insufficient facility capacity ({fac_avail}t available, {qty}t requested).")
            if slot_avail < qty:
                raise ValueError(f"Insufficient slot capacity ({slot_avail}t available, {qty}t requested).")

            new_fac_avail = round(fac_avail - qty, 2)
            new_slot_avail = round(slot_avail - qty, 2)

            fac["available_capacity_tonnes"] = new_fac_avail
            fac["last_capacity_updated_at"] = now_iso
            fac["updated_at"] = now_iso

            slot["available_capacity_tonnes"] = new_slot_avail
            slot["status"] = "full" if new_slot_avail <= 0.001 else "open"
            slot["updated_at"] = now_iso
            self._save()
            return dict(fac), dict(slot)

    def atomic_release_capacity(self, facility_id: str, slot_id: str, qty_tonnes: float, now_iso: str) -> None:
        """Thread-safe atomic release clamped safely to total/max capacity."""
        with self._lock:
            fac = self._data["facilities"].get(facility_id)
            slot = self._data["facility_slots"].get(slot_id)
            qty = round(float(qty_tonnes), 2)
            if fac and qty > 0:
                total_cap = float(fac.get("total_capacity_tonnes") or 0.0)
                cur = float(fac.get("available_capacity_tonnes") or 0.0)
                fac["available_capacity_tonnes"] = round(min(total_cap, cur + qty), 2)
                fac["last_capacity_updated_at"] = now_iso
                fac["updated_at"] = now_iso
            if slot and qty > 0:
                max_cap = float(slot.get("max_capacity_tonnes") or 0.0)
                cur_s = float(slot.get("available_capacity_tonnes") or 0.0)
                new_s = round(min(max_cap, cur_s + qty), 2)
                slot["available_capacity_tonnes"] = new_s
                if slot.get("status") == "full" and new_s > 0:
                    slot["status"] = "open"
                slot["updated_at"] = now_iso
            self._save()

    def get_doc(self, collection: str, doc_id: str) -> dict | None:
        with self._lock:
            doc = self._data.get(collection, {}).get(doc_id)
            return dict(doc) if doc is not None else None

    def set_doc(self, collection: str, doc_id: str, data: dict, merge: bool = False) -> dict:
        with self._lock:
            col = self._data.setdefault(collection, {})
            if merge and doc_id in col:
                updated = dict(col[doc_id])
                updated.update(data)
                col[doc_id] = updated
            else:
                col[doc_id] = dict(data)
            self._save()
            return dict(col[doc_id])

    def delete_doc(self, collection: str, doc_id: str) -> bool:
        with self._lock:
            col = self._data.get(collection, {})
            if doc_id in col:
                del col[doc_id]
                self._save()
                return True
            return False

    def query_docs(self, collection: str, filters: dict[str, Any] | None = None, limit: int = 100) -> list[dict]:
        with self._lock:
            col = self._data.get(collection, {})
            results = []
            for doc in col.values():
                if filters:
                    if not all(doc.get(k) == v for k, v in filters.items()):
                        continue
                results.append(dict(doc))
                if len(results) >= limit:
                    break
            return results

    def count_docs(self, collection: str, filters: dict[str, Any] | None = None) -> int:
        return len(self.query_docs(collection, filters=filters, limit=100000))


class DatabaseRepository:
    """Facade providing unified access to Cloud Firestore or DemoJSONStore."""

    def __init__(self, data_mode: str, demo_store_path: Path):
        self.data_mode = data_mode
        self._demo = DemoJSONStore(demo_store_path) if data_mode == "demo" else None

    @property
    def is_simulated(self) -> bool:
        return self.data_mode == "demo"

    def _fs(self):
        client = get_firestore_client()
        if client is None:
            raise RuntimeError("Firestore client is not initialized.")
        return client

    def get_doc(self, collection: str, doc_id: str) -> dict | None:
        if self._demo is not None:
            return self._demo.get_doc(collection, doc_id)
        snap = self._fs().collection(collection).document(doc_id).get()
        return snap.to_dict() if snap.exists else None

    def set_doc(self, collection: str, doc_id: str, data: dict, merge: bool = False) -> dict:
        if self._demo is not None:
            return self._demo.set_doc(collection, doc_id, data, merge=merge)
        self._fs().collection(collection).document(doc_id).set(data, merge=merge)
        snap = self._fs().collection(collection).document(doc_id).get()
        return snap.to_dict() or data

    def delete_doc(self, collection: str, doc_id: str) -> bool:
        if self._demo is not None:
            return self._demo.delete_doc(collection, doc_id)
        ref = self._fs().collection(collection).document(doc_id)
        if not ref.get().exists:
            return False
        ref.delete()
        return True

    def query_docs(self, collection: str, filters: dict[str, Any] | None = None, limit: int = 100) -> list[dict]:
        if self._demo is not None:
            return self._demo.query_docs(collection, filters=filters, limit=limit)
        ref = self._fs().collection(collection)
        if filters:
            for field, value in filters.items():
                ref = ref.where(field, "==", value)
        return [doc.to_dict() for doc in ref.limit(limit).stream()]

    def find_user_by_email(self, email: str) -> dict | None:
        results = self.query_docs("users", filters={"email": email.lower()}, limit=1)
        return results[0] if results else None

    def count_docs(self, collection: str, filters: dict[str, Any] | None = None) -> int:
        if self._demo is not None:
            return self._demo.count_docs(collection, filters=filters)
        return len(self.query_docs(collection, filters=filters, limit=5000))

    def log_audit(
        self,
        actor_uid: str,
        actor_role: str,
        action: str,
        target_collection: str,
        target_id: str,
        details: str,
    ) -> dict:
        log_id = generate_id("audit")
        record = {
            "log_id": log_id,
            "actor_uid": actor_uid,
            "actor_role": actor_role,
            "action": action,
            "target_collection": target_collection,
            "target_id": target_id,
            "details": details,
            "is_simulated": self.is_simulated,
            "created_at": utc_now_iso(),
        }
        return self.set_doc("audit_logs", log_id, record)

    def create_notification(
        self,
        recipient_uid: str,
        title: str,
        message: str,
        category: str = "general",
        link_section: str = "overview",
        meta: dict | None = None,
    ) -> dict:
        notif_id = generate_id("notif")
        record = {
            "notification_id": notif_id,
            "recipient_uid": recipient_uid,
            "title": title,
            "message": message,
            "category": category,
            "link_section": link_section,
            "meta": meta or {},
            "is_read": False,
            "is_simulated": self.is_simulated,
            "created_at": utc_now_iso(),
        }
        return self.set_doc("notifications", notif_id, record)

    def reserve_capacity_transaction(self, facility_id: str, slot_id: str, qty_tonnes: float) -> tuple[dict, dict]:
        """Atomically reserve facility & slot capacity using Firestore Transaction or DemoJSONStore lock."""
        now_iso = utc_now_iso()
        if self._demo is not None:
            return self._demo.atomic_reserve_capacity(facility_id, slot_id, qty_tonnes, now_iso)

        # Live Cloud Firestore transaction preventing race-condition overbooking
        from google.cloud import firestore as gc_firestore

        client = self._fs()
        fac_ref = client.collection("facilities").document(facility_id)
        slot_ref = client.collection("facility_slots").document(slot_id)
        transaction = client.transaction()
        qty = round(float(qty_tonnes), 2)

        @gc_firestore.transactional
        def _txn(txn):
            fac_snap = fac_ref.get(transaction=txn)
            slot_snap = slot_ref.get(transaction=txn)
            if not fac_snap.exists:
                raise ValueError("Facility not found.")
            if not slot_snap.exists:
                raise ValueError("Delivery slot not found.")
            fac = fac_snap.to_dict()
            slot = slot_snap.to_dict()
            if slot.get("facility_id") != facility_id or slot.get("status") != "open":
                raise ValueError("Delivery slot is not open for this facility.")
            fac_avail = float(fac.get("available_capacity_tonnes") or 0.0)
            slot_avail = float(slot.get("available_capacity_tonnes") or 0.0)
            if fac_avail < qty:
                raise ValueError(f"Insufficient facility capacity ({fac_avail}t available).")
            if slot_avail < qty:
                raise ValueError(f"Insufficient slot capacity ({slot_avail}t available).")
            new_fac = round(fac_avail - qty, 2)
            new_slot = round(slot_avail - qty, 2)
            txn.update(fac_ref, {
                "available_capacity_tonnes": new_fac,
                "last_capacity_updated_at": now_iso,
                "updated_at": now_iso,
            })
            txn.update(slot_ref, {
                "available_capacity_tonnes": new_slot,
                "status": "full" if new_slot <= 0.001 else "open",
                "updated_at": now_iso,
            })
            fac["available_capacity_tonnes"] = new_fac
            slot["available_capacity_tonnes"] = new_slot
            return fac, slot

        return _txn(transaction)

    def release_capacity_transaction(self, facility_id: str, slot_id: str, qty_tonnes: float) -> None:
        """Atomically release previously reserved capacity without exceeding total capacity."""
        now_iso = utc_now_iso()
        if self._demo is not None:
            self._demo.atomic_release_capacity(facility_id, slot_id, qty_tonnes, now_iso)
            return

        from google.cloud import firestore as gc_firestore

        client = self._fs()
        fac_ref = client.collection("facilities").document(facility_id)
        slot_ref = client.collection("facility_slots").document(slot_id)
        transaction = client.transaction()
        qty = round(float(qty_tonnes), 2)

        @gc_firestore.transactional
        def _txn(txn):
            fac_snap = fac_ref.get(transaction=txn)
            slot_snap = slot_ref.get(transaction=txn)
            if fac_snap.exists and qty > 0:
                fac = fac_snap.to_dict()
                total_cap = float(fac.get("total_capacity_tonnes") or 0.0)
                cur = float(fac.get("available_capacity_tonnes") or 0.0)
                txn.update(fac_ref, {
                    "available_capacity_tonnes": round(min(total_cap, cur + qty), 2),
                    "last_capacity_updated_at": now_iso,
                    "updated_at": now_iso,
                })
            if slot_snap.exists and qty > 0:
                slot = slot_snap.to_dict()
                max_cap = float(slot.get("max_capacity_tonnes") or 0.0)
                cur_s = float(slot.get("available_capacity_tonnes") or 0.0)
                new_s = round(min(max_cap, cur_s + qty), 2)
                txn.update(slot_ref, {
                    "available_capacity_tonnes": new_s,
                    "status": "open" if slot.get("status") == "full" and new_s > 0 else slot.get("status"),
                    "updated_at": now_iso,
                })

        _txn(transaction)
