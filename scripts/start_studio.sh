#!/usr/bin/env sh
# Starts the AI Studio server (Linux / macOS). Needs AI_STUDIO_API_KEY in .env or in the environment.
# Python: AI_STUDIO_PYTHON (environment) or python3 / python from PATH. Port: STUDIO_PORT (default 8999).
set -e
ROOT="$(CDPATH= cd -- "$(dirname -- "$0")/.." && pwd)"
cd "$ROOT"
PY="${AI_STUDIO_PYTHON:-}"
if [ -z "$PY" ]; then
  if command -v python3 >/dev/null 2>&1; then PY=python3; else PY=python; fi
fi
export PYTHONUNBUFFERED=1
export PYTORCH_CUDA_ALLOC_CONF="${PYTORCH_CUDA_ALLOC_CONF:-expandable_segments:True}"
exec "$PY" studio_server.py "$@"
