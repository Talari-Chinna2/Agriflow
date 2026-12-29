"""Authentication token verification & role-based authorization decorators."""

import base64
import hashlib
import hmac
import json
import time
from functools import wraps
from flask import current_app, g, request

from .config import Config
from .firebase_client import verify_firebase_id_token
from .utils import api_error


def _b64url_encode(raw: bytes) -> str:
    return base64.urlsafe_b64encode(raw).rstrip(b"=").decode("ascii")


def _b64url_decode(encoded: str) -> bytes:
    padding = "=" * (-len(encoded) % 4)
    return base64.urlsafe_b64decode(encoded + padding)


def issue_demo_token(uid: str, email: str, role: str, secret_key: str, ttl_seconds: int) -> str:
    """Create an HMAC-SHA256 signed local session token (DEMO MODE ONLY)."""
    now = int(time.time())
    header = {"alg": "HS256", "typ": "MF-DEMO"}
    payload = {
        "sub": uid,
        "email": email,
        "role": role,
        "iat": now,
        "exp": now + ttl_seconds,
        "iss": "mangoflow-demo",
    }
    h_b64 = _b64url_encode(json.dumps(header, separators=(",", ":")).encode("utf-8"))
    p_b64 = _b64url_encode(json.dumps(payload, separators=(",", ":")).encode("utf-8"))
    signing_input = f"{h_b64}.{p_b64}".encode("ascii")
    sig = hmac.new(secret_key.encode("utf-8"), signing_input, hashlib.sha256).digest()
    return f"{h_b64}.{p_b64}.{_b64url_encode(sig)}"


def verify_demo_token(token: str, secret_key: str) -> dict:
    """Verify HMAC-SHA256 demo token signature and expiration."""
    parts = token.split(".")
    if len(parts) != 3:
        raise ValueError("Malformed authentication token.")
    h_b64, p_b64, s_b64 = parts
    signing_input = f"{h_b64}.{p_b64}".encode("ascii")
    expected_sig = hmac.new(secret_key.encode("utf-8"), signing_input, hashlib.sha256).digest()
    actual_sig = _b64url_decode(s_b64)
    if not hmac.compare_digest(expected_sig, actual_sig):
        raise ValueError("Invalid token signature.")
    payload = json.loads(_b64url_decode(p_b64).decode("utf-8"))
    if payload.get("iss") != "mangoflow-demo":
        raise ValueError("Invalid token issuer.")
    if int(payload.get("exp", 0)) < int(time.time()):
        raise ValueError("Authentication token has expired.")
    return payload


def extract_bearer_token() -> str | None:
    auth_header = request.headers.get("Authorization", "").strip()
    if not auth_header:
        return None
    parts = auth_header.split(" ", 1)
    if len(parts) != 2 or parts[0].lower() != "bearer":
        return None
    token = parts[1].strip()
    return token or None


def verify_incoming_token(token: str) -> dict:
    """Verify token according to configured AUTH_MODE. Returns decoded claims with 'uid'."""
    auth_mode = current_app.config["AUTH_MODE"]
    if auth_mode == "firebase":
        decoded = verify_firebase_id_token(token)
        return {
            "uid": decoded["uid"],
            "email": decoded.get("email", ""),
            "role": decoded.get("role"),
            "auth_mode": "firebase",
        }

    # Explicit demo mode verification
    payload = verify_demo_token(token, current_app.config["APP_SECRET_KEY"])
    return {
        "uid": payload["sub"],
        "email": payload.get("email", ""),
        "role": payload.get("role"),
        "auth_mode": "demo",
    }


def require_auth(fn):
    """Ensure request carries a valid verified token and resolves to an active user."""

    @wraps(fn)
    def wrapper(*args, **kwargs):
        token = extract_bearer_token()
        if not token:
            return api_error(
                "Authentication token is required. Please sign in.",
                status_code=401,
                code="AUTH_REQUIRED",
            )
        try:
            claims = verify_incoming_token(token)
        except Exception as exc:
            return api_error(
                f"Invalid or expired authentication token: {exc}",
                status_code=401,
                code="INVALID_TOKEN",
            )

        db = current_app.extensions["mangoflow_db"]
        user = db.get_doc("users", claims["uid"])
        if not user:
            return api_error(
                "User profile not found. Complete registration first.",
                status_code=401,
                code="USER_NOT_FOUND",
            )
        if user.get("status") in ("suspended", "deactivated"):
            return api_error(
                "Your account has been suspended or deactivated. Contact MangoFlow support.",
                status_code=403,
                code="ACCOUNT_DISABLED",
            )

        g.auth_claims = claims
        g.current_user = user
        return fn(*args, **kwargs)

    return wrapper


def require_roles(*allowed_roles: str):
    """Enforce role-based authorization on a Flask route."""

    def decorator(fn):
        @wraps(fn)
        @require_auth
        def wrapper(*args, **kwargs):
            user_role = g.current_user.get("role")
            if user_role not in allowed_roles:
                return api_error(
                    f"Access denied. Required role: {', '.join(allowed_roles)}.",
                    status_code=403,
                    code="FORBIDDEN_ROLE",
                )
            return fn(*args, **kwargs)

        return wrapper

    return decorator


def get_dashboard_path_for_role(role: str) -> str:
    return Config.ROLE_DASHBOARD_PATHS.get(role, "/login.html")
