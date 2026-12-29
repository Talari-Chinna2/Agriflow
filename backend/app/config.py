"""Environment-driven configuration for MangoFlow."""

import os
import secrets
from pathlib import Path
from dotenv import load_dotenv

BACKEND_DIR = Path(__file__).resolve().parent.parent
PROJECT_ROOT = BACKEND_DIR.parent
FRONTEND_DIR = PROJECT_ROOT / "frontend"

# Load backend/.env if present
load_dotenv(BACKEND_DIR / ".env")


class Config:
    APP_NAME = "MangoFlow"
    APP_TAGLINE = "From Farm to Facility, Smarter and Faster."
    APP_VERSION = "1.0.0"
    CURRENT_PHASE = 6

    FLASK_ENV = os.getenv("FLASK_ENV", "development").lower()
    DEBUG = os.getenv("FLASK_DEBUG", "false").lower() == "true"

    # Never fall back to a static secret silently in production
    _env_secret = os.getenv("APP_SECRET_KEY", "").strip()
    APP_SECRET_KEY = _env_secret if _env_secret and "change-this" not in _env_secret else secrets.token_hex(32)
    SECRET_IS_EPHEMERAL = not bool(_env_secret and "change-this" not in _env_secret)

    # firebase (production / live) or demo (explicit local simulation only)
    DATA_MODE = os.getenv("DATA_MODE", "demo").strip().lower()
    AUTH_MODE = os.getenv("AUTH_MODE", DATA_MODE).strip().lower()

    if DATA_MODE not in ("firebase", "demo"):
        raise ValueError(f"Unsupported DATA_MODE '{DATA_MODE}'. Must be 'firebase' or 'demo'.")
    if AUTH_MODE not in ("firebase", "demo"):
        raise ValueError(f"Unsupported AUTH_MODE '{AUTH_MODE}'. Must be 'firebase' or 'demo'.")

    # Production safety guard: disallow demo mode in production
    if FLASK_ENV == "production" and (DATA_MODE == "demo" or AUTH_MODE == "demo"):
        raise RuntimeError("Demo mode is strictly forbidden when FLASK_ENV=production.")

    ALLOWED_ORIGINS = [
        origin.strip()
        for origin in os.getenv(
            "ALLOWED_ORIGINS",
            "http://127.0.0.1:5000,http://localhost:5000,http://127.0.0.1:5500,http://localhost:5500",
        ).split(",")
        if origin.strip()
    ]

    # Paths
    BACKEND_DIR = BACKEND_DIR
    PROJECT_ROOT = PROJECT_ROOT
    FRONTEND_DIR = FRONTEND_DIR
    DEMO_DATA_DIR = BACKEND_DIR / "data"
    DEMO_STORE_PATH = DEMO_DATA_DIR / "demo_store.json"

    # Firebase Admin (backend-only secrets)
    FIREBASE_CREDENTIALS_PATH = os.getenv("FIREBASE_CREDENTIALS_PATH", "").strip()
    FIREBASE_PROJECT_ID = os.getenv("FIREBASE_PROJECT_ID", "").strip()
    FIREBASE_DATABASE_ID = os.getenv("FIREBASE_DATABASE_ID", "(default)").strip() or "(default)"

    # Firebase Web SDK (public client configuration only)
    FIREBASE_WEB_CONFIG = {
        "apiKey": os.getenv("FIREBASE_WEB_API_KEY", "").strip(),
        "authDomain": os.getenv("FIREBASE_WEB_AUTH_DOMAIN", "").strip(),
        "projectId": os.getenv("FIREBASE_WEB_PROJECT_ID", "").strip(),
        "storageBucket": os.getenv("FIREBASE_WEB_STORAGE_BUCKET", "").strip(),
        "messagingSenderId": os.getenv("FIREBASE_WEB_MESSAGING_SENDER_ID", "").strip(),
        "appId": os.getenv("FIREBASE_WEB_APP_ID", "").strip(),
    }

    # Google Maps (Phase 3)
    GOOGLE_MAPS_API_KEY = os.getenv("GOOGLE_MAPS_API_KEY", "").strip()

    # Demo token expiry (seconds)
    DEMO_TOKEN_TTL_SECONDS = int(os.getenv("DEMO_TOKEN_TTL_SECONDS", "86400"))

    # Role constants
    SELF_REGISTER_ROLES = ("farmer", "facility_operator", "transporter")
    ALL_ROLES = ("farmer", "facility_operator", "transporter", "admin")

    ROLE_DASHBOARD_PATHS = {
        "farmer": "/dashboards/farmer.html",
        "facility_operator": "/dashboards/facility.html",
        "transporter": "/dashboards/transporter.html",
        "admin": "/dashboards/admin.html",
    }

    FACILITY_TYPES = (
        "processing_factory",
        "warehouse",
        "cold_storage",
        "procurement_centre",
    )

    SUPPORTED_LANGUAGES = ("en", "te")

    @classmethod
    def has_firebase_web_config(cls) -> bool:
        return bool(cls.FIREBASE_WEB_CONFIG["apiKey"] and cls.FIREBASE_WEB_CONFIG["projectId"])

    @classmethod
    def is_simulated(cls) -> bool:
        return cls.DATA_MODE == "demo" or cls.AUTH_MODE == "demo"
