"""Reads values from the .env file next to this module (KEY=value lines), without dependencies.

The API key (AI_STUDIO_API_KEY) lives only in .env or in the environment: no default key exists in the code, the web
app or the MCP server. Without one the server refuses to start, so the API is never left open.
"""

from __future__ import annotations

import os
from pathlib import Path
from typing import Optional

ENV_FILE = Path(__file__).resolve().parent / ".env"


def env_file_value(name: str) -> Optional[str]:
    try:
        for line in ENV_FILE.read_text(encoding="utf-8-sig").splitlines():
            line = line.strip()
            if line and not line.startswith("#") and "=" in line:
                k, v = line.split("=", 1)
                if k.strip() == name:
                    return v.strip().strip('"').strip("'") or None
    except OSError:
        pass
    return None


def env_value(name: str) -> Optional[str]:
    """First .env (the source of truth), then the environment variable."""
    return env_file_value(name) or (os.getenv(name) or "").strip() or None


def api_key() -> str:
    k = env_value("AI_STUDIO_API_KEY")
    if not k or len(k) < 16:
        raise SystemExit(
            f"Missing AI_STUDIO_API_KEY (16+ characters) in {ENV_FILE} or the environment. Generate one with: "
            'python -c "import secrets; print(secrets.token_urlsafe(32))"'
        )
    return k
