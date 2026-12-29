"""Entry point for running the MangoFlow Flask REST API server via Waitress WSGI."""

import os
import sys
from app import create_app

app = create_app()

if __name__ == "__main__":
    host = os.getenv("HOST", "127.0.0.1")
    port = int(os.getenv("PORT", "5000"))
    use_dev_reloader = (
        "--reload" in sys.argv
        or os.getenv("USE_FLASK_DEV_SERVER", "false").lower() == "true"
    )

    if use_dev_reloader:
        print(f"MangoFlow Flask dev server starting on http://{host}:{port} [mode={app.config['DATA_MODE']}]")
        app.run(host=host, port=port, debug=True)
    else:
        try:
            from waitress import serve

            print(f"MangoFlow server (Waitress WSGI) running at http://{host}:{port} [mode={app.config['DATA_MODE']}]")
            print("Press Ctrl+C to stop.")
            serve(app, host=host, port=port, threads=8)
        except ImportError:
            debug = os.getenv("FLASK_DEBUG", "false").lower() == "true"
            print(
                f"Waitress not installed; falling back to Flask server on http://{host}:{port} "
                f"[mode={app.config['DATA_MODE']}]. Install with: pip install waitress"
            )
            app.run(host=host, port=port, debug=debug)
