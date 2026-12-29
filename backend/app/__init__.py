"""MangoFlow Flask application factory."""

from flask import Flask, send_from_directory
from flask_cors import CORS

from .config import Config
from .db import DatabaseRepository
from .firebase_client import init_firebase
from .routes.admin_routes import admin_bp
from .routes.auth_routes import auth_bp
from .routes.booking_routes import booking_bp
from .routes.catalogue_routes import catalogue_bp
from .routes.facility_routes import facility_bp
from .routes.farmer_routes import farmer_bp
from .routes.health import health_bp
from .routes.matching_routes import matching_bp
from .routes.transport_routes import transport_bp
from .utils import api_error


def create_app(test_config: dict | None = None) -> Flask:
    app = Flask(
        __name__,
        static_folder=str(Config.FRONTEND_DIR),
        static_url_path="",
    )

    # Apply base config values
    app.config["APP_SECRET_KEY"] = Config.APP_SECRET_KEY
    app.config["DATA_MODE"] = Config.DATA_MODE
    app.config["AUTH_MODE"] = Config.AUTH_MODE
    app.config["DEMO_STORE_PATH"] = Config.DEMO_STORE_PATH
    app.config["DEMO_TOKEN_TTL_SECONDS"] = Config.DEMO_TOKEN_TTL_SECONDS
    app.config["TESTING"] = False
    app.config["MAX_CONTENT_LENGTH"] = 2 * 1024 * 1024  # 2 MB request limit

    if test_config:
        app.config.update(test_config)

    # Configure CORS for API endpoints
    CORS(
        app,
        resources={r"/api/*": {"origins": Config.ALLOWED_ORIGINS}},
        supports_credentials=False,
        allow_headers=["Content-Type", "Authorization"],
        methods=["GET", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"],
    )

    # Initialize Firebase Admin only when not in pure demo mode
    if not (app.config["DATA_MODE"] == "demo" and app.config["AUTH_MODE"] == "demo"):
        init_firebase(Config)

    # Attach database repository facade
    app.extensions["mangoflow_db"] = DatabaseRepository(
        data_mode=app.config["DATA_MODE"],
        demo_store_path=app.config["DEMO_STORE_PATH"],
    )

    # Register API blueprints
    app.register_blueprint(health_bp)
    app.register_blueprint(auth_bp)
    app.register_blueprint(catalogue_bp)
    app.register_blueprint(farmer_bp)
    app.register_blueprint(facility_bp)
    app.register_blueprint(matching_bp)
    app.register_blueprint(booking_bp)
    app.register_blueprint(transport_bp)
    app.register_blueprint(admin_bp)

    # Security headers
    @app.after_request
    def apply_security_headers(response):
        response.headers.setdefault("X-Content-Type-Options", "nosniff")
        response.headers.setdefault("X-Frame-Options", "DENY")
        response.headers.setdefault("Referrer-Policy", "strict-origin-when-cross-origin")
        return response

    # Serve frontend pages cleanly
    @app.route("/", methods=["GET"])
    def serve_index():
        return send_from_directory(app.static_folder, "index.html")

    @app.route("/<path:filename>", methods=["GET"])
    def serve_frontend(filename: str):
        if filename.startswith("api/"):
            return api_error("API endpoint not found.", status_code=404, code="NOT_FOUND")
        return send_from_directory(app.static_folder, filename)

    # JSON error handlers for API routes
    @app.errorhandler(404)
    def handle_404(err):
        return api_error("Requested resource was not found.", status_code=404, code="NOT_FOUND")

    @app.errorhandler(405)
    def handle_405(err):
        return api_error("HTTP method not allowed for this endpoint.", status_code=405, code="METHOD_NOT_ALLOWED")

    @app.errorhandler(413)
    def handle_413(err):
        return api_error("Request payload too large.", status_code=413, code="PAYLOAD_TOO_LARGE")

    @app.errorhandler(500)
    def handle_500(err):
        return api_error("An unexpected server error occurred.", status_code=500, code="INTERNAL_ERROR")

    return app
