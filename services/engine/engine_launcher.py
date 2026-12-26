"""Frozen Standalone Entrypoint for OpenTerminal macOS .app Embedded Python Engine."""

from __future__ import annotations

import multiprocessing
import os
import sys


def _configure_frozen_ssl() -> None:
    """Ensure HTTPS requests (FRED, SEC EDGAR, Yahoo, CBOE, Finnhub, Gemini) find bundled CA certs inside .app."""
    try:
        import certifi

        ca_path = certifi.where()
        if ca_path and os.path.exists(ca_path):
            os.environ.setdefault("SSL_CERT_FILE", ca_path)
            os.environ.setdefault("REQUESTS_CA_BUNDLE", ca_path)
            os.environ.setdefault("CURL_CA_BUNDLE", ca_path)
    except Exception:
        pass


def main() -> None:
    multiprocessing.freeze_support()
    _configure_frozen_ssl()

    # Keep numba/vectorbt cache inside writable user directory when running frozen inside read-only .app
    if getattr(sys, "frozen", False):
        cache_dir = os.path.expanduser("~/Library/Caches/OpenTerminal/numba")
        try:
            os.makedirs(cache_dir, exist_ok=True)
            os.environ.setdefault("NUMBA_CACHE_DIR", cache_dir)
        except OSError:
            pass

    import uvicorn
    from app.main import app

    host = os.getenv("ENGINE_HOST", "127.0.0.1")
    port = int(os.getenv("ENGINE_PORT", "8765"))
    uvicorn.run(
        app,
        host=host,
        port=port,
        loop="asyncio",
        http="h11",
        ws="websockets",
        log_level="warning",
    )


if __name__ == "__main__":
    main()
