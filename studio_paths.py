"""Where AI Studio keeps everything. / Dónde guarda todo AI Studio.

Every path hangs from AI_STUDIO_ROOT (default: this repository's folder) and can be moved with an environment variable
or a line in .env. Nothing is hard-coded to a drive letter.
Todas las rutas cuelgan de AI_STUDIO_ROOT (por defecto, la carpeta de este repositorio) y se pueden mover con una
variable de entorno o una línea en .env. Nada está atado a una letra de disco.
"""

from __future__ import annotations

import shutil
from pathlib import Path

from studio_env import env_value


def _p(name: str, default: Path) -> Path:
    v = env_value(name)
    return Path(v).expanduser() if v else default


ROOT = _p("AI_STUDIO_ROOT", Path(__file__).resolve().parent)
DATA_DIR = _p("AI_STUDIO_DATA", ROOT / "data")                # projects, outputs and state / proyectos, salidas y estado
PROJECTS_DIR = DATA_DIR / "projects"                           # default folder for new projects / carpeta de proyectos nuevos
OUTPUTS_DIR = DATA_DIR / "outputs"                             # raw generations / generaciones sueltas
CONFIG_FILE = DATA_DIR / "studio_projects.json"                # projects, login and sections / proyectos, login y secciones
MODELS_DIR = _p("AI_STUDIO_MODELS", ROOT / "models")           # what ComfyUI reads (extra_model_paths.yaml)
CACHE_DIR = _p("AI_STUDIO_CACHE", ROOT / "cache")              # Hugging Face and torch caches
COMFY_DIR = _p("COMFYUI_DIR", ROOT / "ComfyUI")
COMFY_URL = env_value("COMFY_URL") or "http://127.0.0.1:8188"
COMFY_INPUT = COMFY_DIR / "input"
COMFY_OUTPUT = COMFY_DIR / "output"
AI_TOOLKIT_DIR = _p("AI_TOOLKIT_DIR", ROOT / "trainers" / "ai-toolkit")
LOGS_DIR = ROOT / "logs"
WEB_DIST = _p("STUDIO_WEB_DIST", ROOT / "studio_web" / "dist")

HF_HOME = CACHE_DIR / "huggingface"
TORCH_HOME = CACHE_DIR / "torch"

# ffmpeg / ffprobe: from PATH unless FFMPEG_BIN / FFPROBE_BIN point to them
FFMPEG_BIN = env_value("FFMPEG_BIN") or shutil.which("ffmpeg") or "ffmpeg"
FFPROBE_BIN = env_value("FFPROBE_BIN") or shutil.which("ffprobe") or "ffprobe"
