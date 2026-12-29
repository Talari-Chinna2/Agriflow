"""Firebase Admin SDK initialization (backend-only credentials)."""

from pathlib import Path
from .config import Config

_firebase_app = None
_firestore_client = None
_firebase_status = {
    "initialized": False,
    "mode": Config.DATA_MODE,
    "error": None,
}


def init_firebase(config_cls=Config) -> dict:
    """Initialize Firebase Admin SDK when running in firebase mode."""
    global _firebase_app, _firestore_client, _firebase_status

    if config_cls.DATA_MODE == "demo" and config_cls.AUTH_MODE == "demo":
        _firebase_status = {
            "initialized": False,
            "mode": "demo",
            "error": None,
            "note": "Running in explicit local demo mode (simulated data).",
        }
        return _firebase_status

    try:
        import firebase_admin
        from firebase_admin import credentials, firestore
    except ImportError as exc:
        _firebase_status = {
            "initialized": False,
            "mode": "firebase",
            "error": f"firebase-admin package is not installed: {exc}",
        }
        raise RuntimeError(
            "DATA_MODE=firebase or AUTH_MODE=firebase requires firebase-admin. "
            "Install dependencies with: pip install -r backend/requirements.txt"
        ) from exc

    cred_path = config_cls.FIREBASE_CREDENTIALS_PATH
    if not cred_path:
        raise RuntimeError(
            "FIREBASE_CREDENTIALS_PATH is required when running in firebase mode. "
            "Set it in backend/.env or switch DATA_MODE=demo for local development."
        )

    resolved = Path(cred_path)
    if not resolved.is_absolute():
        resolved = config_cls.BACKEND_DIR / resolved
    if not resolved.exists():
        raise FileNotFoundError(
            f"Firebase service account file not found at: {resolved}. "
            "Keep this file outside Git and verify FIREBASE_CREDENTIALS_PATH in backend/.env."
        )

    if not firebase_admin._apps:
        cred = credentials.Certificate(str(resolved))
        options = {}
        if config_cls.FIREBASE_PROJECT_ID:
            options["projectId"] = config_cls.FIREBASE_PROJECT_ID
        _firebase_app = firebase_admin.initialize_app(cred, options or None)
    else:
        _firebase_app = firebase_admin.get_app()

    db_id = getattr(config_cls, "FIREBASE_DATABASE_ID", "(default)") or "(default)"
    if db_id and db_id != "(default)":
        _firestore_client = firestore.client(app=_firebase_app, database_id=db_id)
    else:
        _firestore_client = firestore.client(app=_firebase_app)

    _firebase_status = {
        "initialized": True,
        "mode": "firebase",
        "project_id": _firebase_app.project_id,
        "database_id": db_id,
        "error": None,
    }
    return _firebase_status


def get_firestore_client():
    return _firestore_client


def get_firebase_status() -> dict:
    return dict(_firebase_status)


def verify_firebase_id_token(id_token: str) -> dict:
    """Verify a Firebase Auth ID token using Firebase Admin SDK."""
    from firebase_admin import auth as fb_auth

    return fb_auth.verify_id_token(id_token, check_revoked=True)


def set_firebase_custom_role(uid: str, role: str) -> None:
    """Assign role custom claim in Firebase Auth so Firestore rules can enforce RBAC."""
    from firebase_admin import auth as fb_auth

    fb_auth.set_custom_user_claims(uid, {"role": role})
