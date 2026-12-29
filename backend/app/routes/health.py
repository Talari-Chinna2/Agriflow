"""Health check and safe public configuration routes."""

from flask import Blueprint, current_app
from ..config import Config
from ..firebase_client import get_firebase_status
from ..utils import api_success, utc_now_iso

health_bp = Blueprint("health", __name__, url_prefix="/api")


@health_bp.route("/health", methods=["GET"])
def health_check():
    """Return API health, active phase, and Firebase/demo mode status."""
    db = current_app.extensions["mangoflow_db"]
    return api_success(
        data={
            "service": Config.APP_NAME,
            "tagline": Config.APP_TAGLINE,
            "version": Config.APP_VERSION,
            "current_phase": Config.CURRENT_PHASE,
            "status": "healthy",
            "data_mode": current_app.config["DATA_MODE"],
            "auth_mode": current_app.config["AUTH_MODE"],
            "is_simulated": db.is_simulated,
            "firebase": get_firebase_status(),
            "timestamp": utc_now_iso(),
        },
        message="MangoFlow API is running.",
    )


@health_bp.route("/config/public", methods=["GET"])
def public_config():
    """Expose ONLY public non-secret configuration to the frontend client."""
    return api_success(
        data={
            "app_name": Config.APP_NAME,
            "tagline": Config.APP_TAGLINE,
            "version": Config.APP_VERSION,
            "current_phase": Config.CURRENT_PHASE,
            "data_mode": current_app.config["DATA_MODE"],
            "auth_mode": current_app.config["AUTH_MODE"],
            "is_simulated": current_app.config["DATA_MODE"] == "demo" or current_app.config["AUTH_MODE"] == "demo",
            "firebase_web_config": Config.FIREBASE_WEB_CONFIG if Config.has_firebase_web_config() else None,
            "google_maps_configured": bool(Config.GOOGLE_MAPS_API_KEY),
            "google_maps_api_key": Config.GOOGLE_MAPS_API_KEY or None,
            "supported_languages": list(Config.SUPPORTED_LANGUAGES),
            "self_register_roles": list(Config.SELF_REGISTER_ROLES),
            "facility_types": list(Config.FACILITY_TYPES),
        },
        message="Public configuration loaded.",
    )
