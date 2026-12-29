"""Shared utilities: UTC timestamps, ID generation, API responses, audit logging."""

import uuid
from datetime import datetime, timezone
from flask import jsonify


def utc_now_iso() -> str:
    """Return current UTC timestamp as ISO-8601 string."""
    return datetime.now(timezone.utc).isoformat()


def generate_id(prefix: str = "") -> str:
    """Generate a compact unique identifier with optional prefix."""
    token = uuid.uuid4().hex[:16]
    return f"{prefix}_{token}" if prefix else token


def api_success(data=None, message: str = "OK", status_code: int = 200, meta: dict | None = None):
    """Consistent JSON success response envelope."""
    payload = {
        "success": True,
        "message": message,
        "data": data if data is not None else {},
    }
    if meta:
        payload["meta"] = meta
    return jsonify(payload), status_code


def api_error(message: str, status_code: int = 400, code: str = "BAD_REQUEST", details=None):
    """Consistent JSON error response envelope."""
    error_obj = {"code": code, "message": message}
    if details is not None:
        error_obj["details"] = details
    return jsonify({"success": False, "error": error_obj}), status_code


def sanitize_user_record(user: dict) -> dict:
    """Strip sensitive internal fields before returning user data to clients."""
    forbidden = {"password_hash", "internal_notes"}
    return {k: v for k, v in user.items() if k not in forbidden}
