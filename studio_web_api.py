"""AI Studio web API (/api/studio/*): projects, episodes, characters, director chat, media, benchmark and modeling.

Mounted by studio_server.py; the built web app (WEB_DIST) is served at /. Every route needs the API key
(X-API-Key header or ?key=), a Google session (only if GOOGLE_CLIENT_ID and allowed emails are configured) or the
user's PIN (auth_pin in the config, only while Google login is off).
"""

from __future__ import annotations

import base64
import csv
import hashlib
import hmac
import io
import json
import mimetypes
import os
import re
import secrets
import shutil
import subprocess
import threading
import time
import urllib.parse
import urllib.request
from pathlib import Path
from typing import Any, Callable, Dict, List, Optional

from fastapi import APIRouter, File, Header, HTTPException, Query, UploadFile
from fastapi.responses import FileResponse
from pydantic import BaseModel

import studio_engine as eng
import studio_env
from studio_paths import COMFY_DIR, COMFY_OUTPUT, COMFY_URL, CONFIG_FILE, DATA_DIR, MODELS_DIR, OUTPUTS_DIR, PROJECTS_DIR, WEB_DIST
from studio_models import MODEL_FILES

PROJECTS_ROOT = PROJECTS_DIR
PROJECTS_CONFIG_PATH = CONFIG_FILE
STUDIO_WEB_DIST = WEB_DIST
DEFAULT_API_KEY = studio_env.api_key()

_gpu_cache: Dict[str, Any] = {"ts": 0.0, "data": {}}
_cfg_lock = threading.RLock()


def _slug(s: str) -> str:
    s = eng._slug(s)
    return "proyecto" if s == "x" else s


# ============================================================================================== config
PROJECT_MODULES = ("tts", "image", "video", "subtitles", "modeling")


def _clean_modules(m: Optional[Dict[str, bool]]) -> Dict[str, bool]:
    """Project modules. Not given: everything but modeling."""
    if not m:
        return {"tts": True, "image": True, "video": True, "subtitles": True, "modeling": False}
    return {k: bool(m.get(k, False)) for k in PROJECT_MODULES}


def _project_record(pid: str, name: str, tagline: str, pdir: Path, voice: str = "", aspect: str = "9:16",
                    style: str = "", modulos: Optional[Dict[str, bool]] = None) -> Dict[str, Any]:
    return {
        "id": pid,
        "name": name,
        "tagline": tagline,
        "local_dir": str(pdir),
        "episodes_dir": str(pdir / "episodios"),
        "characters_dir": str(pdir / "personajes"),
        "catalog_path": str(pdir / "episodes.json"),
        "voice": voice,
        "aspect": aspect if aspect in eng.ASPECTS else "9:16",
        "style_prompt": style or eng.STYLE_BASE,
        "modulos": _clean_modules(modulos),
        "created_at": time.strftime("%Y-%m-%d"),
    }


def _demo_project() -> Dict[str, Any]:
    return _project_record("demo", "Demo", "Proyecto de ejemplo con 3 episodios", PROJECTS_DIR / "demo")


def _env_emails() -> List[str]:
    raw = studio_env.env_value("GOOGLE_ALLOWED_EMAILS") or ""
    return [e.strip().lower() for e in re.split(r"[,;\s]+", raw) if "@" in e]


def _google_client_id(cfg: Dict[str, Any]) -> str:
    return str(cfg.get("google_client_id") or studio_env.env_value("GOOGLE_CLIENT_ID") or "").strip()


def _allowed_emails(cfg: Dict[str, Any]) -> List[str]:
    return [e.lower().strip() for e in (cfg.get("allowed_emails") or _env_emails()) if str(e).strip()]


def _google_enabled(cfg: Dict[str, Any]) -> bool:
    return bool(_google_client_id(cfg) and _allowed_emails(cfg))


def _default_projects_config() -> Dict[str, Any]:
    return {
        "auth_pin": "",            # optional PIN set in Settings; the API key always works
        "google_client_id": "",
        "allowed_emails": [],
        "session_secret": secrets.token_hex(32),
        "domain": "",
        "projects": [],
    }


def save_studio_config(cfg: Dict[str, Any]) -> None:
    with _cfg_lock:
        PROJECTS_CONFIG_PATH.parent.mkdir(parents=True, exist_ok=True)
        tmp = PROJECTS_CONFIG_PATH.with_name(PROJECTS_CONFIG_PATH.name + ".tmp")
        tmp.write_text(json.dumps(cfg, ensure_ascii=False, indent=2), encoding="utf-8")
        os.replace(tmp, PROJECTS_CONFIG_PATH)


def load_studio_config() -> Dict[str, Any]:
    """The config (projects, login, sections). First run: random session secret and a sample project 'demo'."""
    with _cfg_lock:
        changed = False
        if PROJECTS_CONFIG_PATH.exists():
            try:
                cfg = json.loads(PROJECTS_CONFIG_PATH.read_text(encoding="utf-8"))
            except Exception as e:
                print(f"[AI Studio] {PROJECTS_CONFIG_PATH} is not valid JSON ({e}): using defaults without saving")
                return {**_default_projects_config(), "projects": [_demo_project()]}
        else:
            cfg, changed = _default_projects_config(), True
        if not cfg.get("session_secret"):
            cfg["session_secret"] = secrets.token_hex(32)
            changed = True
        if not cfg.get("projects"):
            demo = _demo_project()
            cfg["projects"] = [demo]
            Path(demo["local_dir"]).mkdir(parents=True, exist_ok=True)
            eng.load_catalog(demo)  # seeds the 3 sample episodes
            changed = True
        for p in cfg["projects"]:
            pdir = Path(p.get("local_dir") or (PROJECTS_DIR / p["id"]))
            for k, v in (("local_dir", pdir), ("episodes_dir", pdir / "episodios"), ("characters_dir", pdir / "personajes"),
                         ("catalog_path", pdir / "episodes.json")):
                if not p.get(k):
                    p[k] = str(v)
                    changed = True
        if changed:
            save_studio_config(cfg)
        return cfg


def get_project(project_id: str) -> Dict[str, Any]:
    for p in load_studio_config().get("projects", []):
        if p["id"] == project_id:
            return p
    raise HTTPException(status_code=404, detail=f"Proyecto '{project_id}' no encontrado")


# ============================================================================================== auth
def _sign_session(payload: Dict[str, Any], secret: str) -> str:
    raw = json.dumps(payload, separators=(",", ":"), ensure_ascii=False).encode("utf-8")
    b64 = base64.urlsafe_b64encode(raw).decode("ascii").rstrip("=")
    sig = hmac.new(secret.encode("utf-8"), b64.encode("ascii"), hashlib.sha256).hexdigest()
    return f"gsess.{b64}.{sig}"


def _verify_session(token: str, cfg: Dict[str, Any]) -> Optional[Dict[str, Any]]:
    if not token.startswith("gsess.") or not _google_enabled(cfg):
        return None
    parts = token.split(".")
    if len(parts) != 3:
        return None
    _, b64, sig = parts
    secret = str(cfg.get("session_secret") or "")
    expected = hmac.new(secret.encode("utf-8"), b64.encode("ascii"), hashlib.sha256).hexdigest()
    if not secret or not hmac.compare_digest(sig, expected):
        return None
    try:
        payload = json.loads(base64.urlsafe_b64decode(b64 + "=" * (-len(b64) % 4)).decode("utf-8"))
    except Exception:
        return None
    if payload.get("exp", 0) < time.time():
        return None
    if str(payload.get("email") or "").lower().strip() not in set(_allowed_emails(cfg)):
        return None
    return payload


def _same(a: str, b: str) -> bool:
    return bool(a) and bool(b) and hmac.compare_digest(a.encode("utf-8"), b.encode("utf-8"))


def _check_web_auth(x_api_key: Optional[str] = None, key: Optional[str] = None) -> None:
    token = (x_api_key or key or "").strip()
    if not token:
        raise HTTPException(status_code=401, detail="Sesión requerida")
    if _same(token, DEFAULT_API_KEY):
        return
    cfg = load_studio_config()
    if _verify_session(token, cfg) is not None:
        return
    pin = str(cfg.get("auth_pin") or "").strip()
    if not _google_enabled(cfg) and len(pin) >= 4 and _same(token, pin):
        return
    raise HTTPException(status_code=401, detail="Sesión inválida o expirada")


# ============================================================================================== media
def _media_roots() -> List[Path]:
    roots = [DATA_DIR, OUTPUTS_DIR, MODELS_DIR, COMFY_OUTPUT]
    try:
        roots += [Path(p["local_dir"]) for p in load_studio_config().get("projects", []) if p.get("local_dir")]
    except Exception:
        pass
    out = []
    for r in roots:
        try:
            out.append(r.resolve())
        except Exception:
            pass
    return out


def _is_allowed_media(target: Path) -> bool:
    t = target.resolve()
    return any(t == r or r in t.parents for r in _media_roots())


def _media_url(path: Optional[Path], key: str = "") -> Optional[str]:
    if not path or not path.exists():
        return None
    q = urllib.parse.urlencode({"path": str(path), "v": str(int(path.stat().st_mtime)), **({"key": key} if key else {})})
    return f"/api/studio/media?{q}"


def _count_voice_audios(pdir: Path) -> int:
    """Voice audios made in a project (studio_voices): batch lines (audios/index.json) + loose lines."""
    n = 0
    for f, per_lang in ((pdir / "audios" / "index.json", True), (pdir / "audios" / "sueltas" / "clips.json", False)):
        try:
            d = json.loads(f.read_text(encoding="utf-8"))
            n += sum(len(v) for v in d.values() if isinstance(v, dict)) if per_lang else len(d)
        except Exception:
            pass
    return n


# ============================================================================================== episodes on disk
def _find_episode_dir(proj: Dict[str, Any], ep_num: int, titulo: str = "") -> Optional[Path]:
    d = eng.episode_dir(proj, {"numero": ep_num, "titulo": titulo})
    return d if d.exists() else None


def _episode_disk_stats(proj: Dict[str, Any], ep_num: int, titulo: str) -> Dict[str, Any]:
    ep_dir = _find_episode_dir(proj, ep_num, titulo)
    if not ep_dir:
        return {"exists": False, "audios": 0, "laminas": 0, "clips": 0, "scenes_total": 0, "has_master_video": False,
                "has_master_audio": False, "has_title_card": False, "has_mosaic": False}
    sb = eng._read_json(ep_dir / "storyboard.json", [])
    audios = len(list((ep_dir / "audios").glob("para_*.wav"))) if (ep_dir / "audios").exists() else 0
    laminas = len(list((ep_dir / "laminas").glob("lamina_*.png"))) if (ep_dir / "laminas").exists() else 0
    clips = len(list((ep_dir / "clips").glob("clip_*.mp4"))) if (ep_dir / "clips").exists() else 0
    return {
        "exists": True,
        "ep_dir": str(ep_dir),
        "audios": audios,
        "laminas": laminas,
        "clips": clips,
        "scenes_total": (len(sb) if isinstance(sb, list) else 0) or max(audios, laminas, clips, 0),
        "has_master_video": any(ep_dir.glob("*_MASTER.mp4")),
        "has_master_audio": any(ep_dir.glob("*AUDIO_MASTER*.mp3")),
        "has_title_card": (ep_dir / "work" / f"title_card_{ep_num:03d}.jpg").exists(),
        "has_mosaic": (ep_dir / f"QA_MOSAICO_EP{ep_num:03d}.jpg").exists(),
    }


def _effective_state(x: Dict[str, Any], job: Dict[str, Any], project_id: str) -> str:
    st = x.get("estado", "PENDIENTE")
    if job.get("running") and job.get("project_id") == project_id and job.get("current_episode") == int(x["numero"]):
        return "EN_PROGRESO"
    if st in ("HECHA", "EN_REVISION"):
        return st
    return "PENDIENTE"


def _merge_catalog_rows(proj: Dict[str, Any], rows: List[Dict[str, Any]], replace: bool = False) -> Dict[str, Any]:
    """Imports episodes (numero, titulo, guion, nota, personajes, estado). Sample episodes are dropped on import."""
    current = eng.load_catalog(proj)
    existing = [] if replace else [x for x in current if not x.get("ejemplo")]
    by_num = {int(x["numero"]): x for x in existing}
    imported = 0
    next_num = max(by_num.keys(), default=0) + 1
    for r in rows:
        if not isinstance(r, dict):
            continue
        r = {str(k or "").strip().lower(): ("" if v is None else str(v).strip()) for k, v in r.items()}
        raw_num = r.get("numero") or r.get("number") or r.get("id") or ""
        try:
            num = int(float(raw_num))
        except Exception:
            num = next_num
        next_num = max(next_num, num + 1)
        prev = by_num.get(num, {})
        est_raw = (r.get("estado") or prev.get("estado") or "PENDIENTE").upper()
        by_num[num] = {
            "numero": num,
            "titulo": r.get("titulo") or r.get("title") or prev.get("titulo") or f"Episodio {num}",
            "estado": est_raw if est_raw in ("PENDIENTE", "EN_REVISION", "HECHA") else ("HECHA" if est_raw == "DONE" else "PENDIENTE"),
            "personajes_texto": r.get("personajes") or r.get("personajes_texto") or r.get("characters") or prev.get("personajes_texto", ""),
            "guion": r.get("guion") or r.get("script") or prev.get("guion", ""),
            "nota": r.get("nota") or r.get("note") or prev.get("nota", ""),
        }
        imported += 1
    merged = [by_num[k] for k in sorted(by_num)]
    eng.save_catalog(proj, merged)
    if imported and any(x.get("ejemplo") for x in current):
        eng.drop_sample_characters(proj)
    return {"ok": True, "imported": imported, "total": len(merged)}


# ============================================================================================== GPU
def _read_gpu_stats() -> Dict[str, Any]:
    now = time.time()
    if now - _gpu_cache["ts"] < 2.0 and _gpu_cache["data"]:
        return _gpu_cache["data"]
    info: Dict[str, Any] = {
        "gpu_name": "", "vram_used_mb": 0, "vram_total_mb": 0, "vram_pct": 0, "gpu_util_pct": 0, "temp_c": 0, "power_w": 0.0,
        "ram_used_gb": 0.0, "ram_total_gb": 0.0, "ram_pct": 0.0, "comfy_online": False, "comfy_queue_running": 0,
        "comfy_queue_pending": 0,
    }
    try:
        out = subprocess.check_output(
            ["nvidia-smi", "--query-gpu=name,memory.used,memory.total,utilization.gpu,temperature.gpu,power.draw",
             "--format=csv,noheader,nounits"], text=True, timeout=3, creationflags=eng.CREATE_NO_WINDOW,
        ).strip().splitlines()[0]
        parts = [x.strip() for x in out.split(",")]
        if len(parts) >= 6:
            used, tot = float(parts[1]), max(1.0, float(parts[2]))
            info.update(gpu_name=parts[0], vram_used_mb=int(used), vram_total_mb=int(tot), vram_pct=round(used * 100.0 / tot, 1),
                        gpu_util_pct=int(float(parts[3])), temp_c=int(float(parts[4])))
            try:
                info["power_w"] = round(float(parts[5]), 1)
            except ValueError:
                pass
    except Exception:
        pass
    try:
        import psutil
        vm = psutil.virtual_memory()
        info.update(ram_used_gb=round(vm.used / 1024**3, 1), ram_total_gb=round(vm.total / 1024**3, 1), ram_pct=round(vm.percent, 1))
    except Exception:
        pass
    try:
        with urllib.request.urlopen(f"{COMFY_URL}/queue", timeout=2) as r:
            q = json.loads(r.read().decode())
        info.update(comfy_online=True, comfy_queue_running=len(q.get("queue_running", [])),
                    comfy_queue_pending=len(q.get("queue_pending", [])))
    except Exception:
        pass
    _gpu_cache.update(ts=now, data=info)
    return info


def _disk_stats() -> Dict[str, Any]:
    p = DATA_DIR
    while not p.exists() and p.parent != p:
        p = p.parent
    try:
        du = shutil.disk_usage(str(p))
        return {"free_gb": round(du.free / 1024**3, 1), "total_gb": round(du.total / 1024**3, 1),
                "used_pct": round(du.used / max(1, du.total) * 100.0, 1), "path": str(DATA_DIR)}
    except Exception:
        return {"free_gb": 0.0, "total_gb": 0.0, "used_pct": 0.0, "path": str(DATA_DIR)}


def _detect_comfy_gpu_mode() -> str:
    try:
        with urllib.request.urlopen(f"{COMFY_URL}/system_stats", timeout=2) as r:
            argv = json.loads(r.read().decode()).get("system", {}).get("argv", [])
        if "--reserve-vram" in argv:
            i = argv.index("--reserve-vram")
            return "full" if i + 1 < len(argv) and float(argv[i + 1]) <= 3.2 else "light"
    except Exception:
        pass
    return str(load_studio_config().get("gpu_mode") or "full")


def _restart_comfy_with_mode(mode: str) -> Dict[str, Any]:
    mode = "light" if mode == "light" else "full"
    reserve = 4.8 if mode == "light" else 3.0
    if not eng.comfy_start_command():
        raise HTTPException(status_code=400, detail="No sé cómo arrancar ComfyUI: define COMFYUI_DIR o COMFYUI_START_CMD en .env")
    threading.Thread(target=eng.restart_comfy, args=(reserve, False, f"modo {mode}"), daemon=True).start()
    cfg = load_studio_config()
    cfg["gpu_mode"] = mode
    save_studio_config(cfg)
    return {"ok": True, "mode": mode, "reserve_vram_gb": reserve}


# ============================================================================================== request models
class BenchmarkRunReq(BaseModel):
    prompt: str
    negative_prompt: str = ""
    model_ids: List[str] = []
    use_style_anchor: bool = True
    width: int = 768
    height: int = 1024
    seed: Optional[int] = None
    project_id: Optional[str] = None  # active project in the web app: history and style references
    seccion: str = "benchmark"        # "pruebas": Tests > Image (one model); its history is kept apart


class SaveBenchCharReq(BaseModel):
    image_path: str
    slug: str
    prompt: str = ""
    project_id: Optional[str] = None


class SetCharMasterReq(BaseModel):
    filename: str


class ModelingGenReq(BaseModel):
    prompt: str
    title: str = ""
    view_preset: str = "turnaround"
    use_style_anchor: bool = True


class AuthRequest(BaseModel):
    pin: str


class GoogleAuthRequest(BaseModel):
    credential: str


class ProjectCreate(BaseModel):
    name: str
    tagline: str = ""
    voice: str = ""                          # narrator: a voice of the project's own library (chosen later)
    aspect: str = "9:16"
    style_prompt: str = ""
    local_dir: Optional[str] = None          # optional folder chosen by the user (default PROJECTS_DIR/<id>)
    # What the project produces: tts, image, video, subtitles, modeling. A voice-only project: {"tts": true}.
    modulos: Optional[Dict[str, bool]] = None


class ProjectUpdate(BaseModel):
    name: Optional[str] = None
    tagline: Optional[str] = None
    voice: Optional[str] = None
    aspect: Optional[str] = None
    style_prompt: Optional[str] = None
    idioma: Optional[str] = None             # narration language: es | en
    bgm: Optional[str] = None                # optional background music file for the episodes ("" removes it)
    auth_pin: Optional[str] = None
    domain: Optional[str] = None
    google_client_id: Optional[str] = None
    allowed_emails: Optional[List[str]] = None
    modulos: Optional[Dict[str, bool]] = None


class EpisodeActionReq(BaseModel):
    action: str  # produce | resume | approve | revise_scene | retry_scene | discard | generate_storyboard
    scene_num: Optional[int] = None
    feedback: str = ""
    scope: str = "all"  # discard: videos | images | audio | subs | all


class CatalogItemsReq(BaseModel):
    items: List[Dict[str, Any]]
    replace: bool = False


class CharacterRegenReq(BaseModel):
    feedback: str = ""
    descripcion: Optional[str] = None
    categoria: Optional[str] = None


class CharacterInfoReq(BaseModel):
    nombre: Optional[str] = None
    descripcion: Optional[str] = None
    categoria: Optional[str] = None          # person | animal | creature | object
    referencia_estilo: Optional[bool] = None  # use its master as style reference for the project's images


class WebChatReq(BaseModel):
    message: str
    project_id: Optional[str] = None


class SubtitleStyleReq(BaseModel):
    estilo: Dict[str, Any]  # fuente, tamano, color, contorno, grosor, sombra, negrita, margen, max_caracteres, max_lineas


class StudioModulesReq(BaseModel):
    tts: Optional[bool] = None
    image: Optional[bool] = None
    video: Optional[bool] = None
    subtitles: Optional[bool] = None


class SceneUpdateReq(BaseModel):
    narration: Optional[str] = None
    image_prompt: Optional[str] = None
    video_prompt: Optional[str] = None


class BatchProduceReq(BaseModel):
    count: int = 0  # 0 = all pending


class GpuModeReq(BaseModel):
    mode: str  # "full" (--reserve-vram 3.0) | "light" (--reserve-vram 4.8)


# ============================================================================================== router
def build_studio_router(
    enabled_modules: Dict[str, bool],
    tts_cb: Callable[..., Dict[str, Any]],
    img_cb: Callable[..., Dict[str, Any]],
    vid_cb: Callable[..., Dict[str, Any]],
    free_vram_cb: Callable[[], Dict[str, Any]],
) -> APIRouter:
    router = APIRouter(prefix="/api/studio", tags=["AI Studio Web"])

    def _modules_out() -> Dict[str, bool]:
        return {"tts": enabled_modules.get("tts", True), "image": enabled_modules.get("image", True),
                "video": not eng.FAST_IMAGES_AUDIO_ONLY, "subtitles": eng.BURN_SUBTITLES}

    def _start(fn: Callable[[], Dict[str, Any]]) -> Dict[str, Any]:
        try:
            return fn()
        except eng.Busy as e:
            raise HTTPException(status_code=409, detail=str(e))
        except eng.NeedsSetup as e:
            raise HTTPException(status_code=400, detail=str(e))
        except KeyError as e:
            raise HTTPException(status_code=404, detail=str(e).strip("'\""))

    # ---------------- auth
    @router.get("/auth/config")
    def studio_auth_config():
        cfg = load_studio_config()
        enabled = _google_enabled(cfg)
        return {
            "google_enabled": enabled,
            "google_client_id": _google_client_id(cfg) if enabled else "",
            "pin_enabled": not enabled,
            "domain": cfg.get("domain", ""),
        }

    @router.post("/auth/google")
    def studio_auth_google(req: GoogleAuthRequest):
        cfg = load_studio_config()
        if not _google_enabled(cfg):
            raise HTTPException(status_code=400, detail="El acceso con Google no está configurado (GOOGLE_CLIENT_ID y correos permitidos)")
        cid = _google_client_id(cfg)
        cred = (req.credential or "").strip()
        if not cred:
            raise HTTPException(status_code=400, detail="Token de Google vacío")
        try:
            url = f"https://oauth2.googleapis.com/tokeninfo?id_token={urllib.parse.quote(cred)}"
            with urllib.request.urlopen(url, timeout=10) as r:
                info = json.loads(r.read().decode("utf-8"))
        except Exception:
            raise HTTPException(status_code=401, detail="Token de Google inválido o expirado")
        if info.get("aud") != cid:
            raise HTTPException(status_code=401, detail="El token de Google no corresponde a esta aplicación")
        if str(info.get("email_verified", "")).lower() != "true":
            raise HTTPException(status_code=403, detail="La cuenta de Google no tiene correo verificado")
        email = str(info.get("email") or "").lower().strip()
        if email not in set(_allowed_emails(cfg)):
            raise HTTPException(status_code=403, detail=f"Acceso denegado para {email}: no está en la lista de correos permitidos.")
        user = {"email": email, "name": info.get("name") or email.split("@")[0], "picture": info.get("picture") or ""}
        token = _sign_session({**user, "exp": int(time.time()) + 30 * 86400}, str(cfg.get("session_secret") or ""))
        return {"ok": True, "token": token, "user": user, "domain": cfg.get("domain", "")}

    @router.post("/auth")
    def studio_auth(req: AuthRequest):
        cfg = load_studio_config()
        pin = (req.pin or "").strip()
        if _same(pin, DEFAULT_API_KEY):
            return {"ok": True, "token": pin, "domain": cfg.get("domain", "")}
        if _google_enabled(cfg):
            raise HTTPException(status_code=403, detail="Usa Iniciar sesión con Google (o la clave de la API)")
        own = str(cfg.get("auth_pin") or "").strip()
        if len(own) >= 4 and _same(pin, own):
            return {"ok": True, "token": pin, "domain": cfg.get("domain", "")}
        raise HTTPException(status_code=401, detail="PIN o clave incorrectos")

    # ---------------- system
    @router.get("/telemetry")
    def studio_telemetry(x_api_key: Optional[str] = Header(default=None), key: Optional[str] = Query(default=None)):
        _check_web_auth(x_api_key, key)
        return {
            "gpu": _read_gpu_stats(),
            "gpu_mode": _detect_comfy_gpu_mode(),
            "disk_e": _disk_stats(),   # the disk that holds DATA_DIR (the field name is the one the web reads)
            "auto_heal": eng.get_adaptive_health_status(),
            "job": eng.get_job_status(),
            "logs": eng.get_job_logs(40),
            "modules": _modules_out(),
            "models": MODEL_FILES,
        }

    @router.post("/cleanup-scratch")
    def studio_cleanup_scratch(x_api_key: Optional[str] = Header(default=None)):
        """Deletes loose generations older than 6 h: OUTPUTS_DIR and the studio's own files in ComfyUI's output."""
        _check_web_auth(x_api_key)
        removed, freed = eng.clean_scratch(6 * 3600)
        return {"ok": True, "removed": removed, "freed_mb": round(freed / 1024**2, 1)}

    @router.post("/gpu-mode")
    def studio_set_gpu_mode(req: GpuModeReq, x_api_key: Optional[str] = Header(default=None)):
        _check_web_auth(x_api_key)
        if eng.get_job_status().get("running"):
            raise HTTPException(status_code=409, detail="Hay un episodio en producción. Espera a que termine o pulsa Detener antes de cambiar el modo de GPU.")
        return _restart_comfy_with_mode(req.mode)

    @router.post("/modules")
    def studio_set_modules(req: StudioModulesReq, x_api_key: Optional[str] = Header(default=None)):
        _check_web_auth(x_api_key)
        if req.tts is not None:
            enabled_modules["tts"] = req.tts
        if req.image is not None:
            enabled_modules["image"] = req.image
        if req.video is not None:
            enabled_modules["video"] = req.video
            eng.FAST_IMAGES_AUDIO_ONLY = not req.video
        if req.subtitles is not None:
            eng.BURN_SUBTITLES = req.subtitles
        return {"ok": True, "modules": _modules_out()}

    @router.post("/free-vram")
    def studio_free_vram(x_api_key: Optional[str] = Header(default=None)):
        _check_web_auth(x_api_key)
        return free_vram_cb()

    @router.post("/stop")
    def studio_stop(x_api_key: Optional[str] = Header(default=None)):
        _check_web_auth(x_api_key)
        eng.stop_jobs()
        return {"ok": True, "stopping": True}

    # ---------------- projects
    @router.get("/projects")
    def list_projects(x_api_key: Optional[str] = Header(default=None), key: Optional[str] = Query(default=None)):
        _check_web_auth(x_api_key, key)
        cfg = load_studio_config()
        out = []
        for p in cfg.get("projects", []):
            cat = eng.load_catalog(p)
            pdir = Path(p.get("local_dir") or "")
            mdir = pdir / "modelado"
            model_n = len([f for f in mdir.iterdir() if f.is_file() and f.suffix.lower() in (".png", ".jpg", ".webp")]) if mdir.exists() else 0
            char_n = sum(1 for c in eng.project_character_slugs(p) if eng.get_character_path(p, c))
            out.append({
                **p,
                "modulos": _clean_modules(p.get("modulos")),
                "stats": {
                    "total": len(cat),
                    "hechas": sum(1 for x in cat if x.get("estado") == "HECHA"),
                    "en_revision": sum(1 for x in cat if x.get("estado") == "EN_REVISION"),
                    "pendientes": sum(1 for x in cat if x.get("estado") == "PENDIENTE"),
                    "voices": _count_voice_audios(pdir),
                    "modeling": model_n,
                    "characters": char_n,
                },
            })
        return {
            "projects": out,
            "domain": cfg.get("domain", ""),
            "google_client_id": _google_client_id(cfg),
            "allowed_emails": _allowed_emails(cfg),
        }

    @router.post("/projects")
    def create_project(req: ProjectCreate, x_api_key: Optional[str] = Header(default=None)):
        _check_web_auth(x_api_key)
        name = (req.name or "").strip()
        if not name:
            raise HTTPException(status_code=400, detail="El proyecto necesita un nombre")
        cfg = load_studio_config()
        pid = _slug(name)
        if any(p["id"] == pid for p in cfg.get("projects", [])):
            raise HTTPException(status_code=409, detail=f"Ya existe un proyecto con ID '{pid}'")
        if req.local_dir and req.local_dir.strip():
            pdir = Path(req.local_dir.strip()).expanduser()
            if not pdir.is_absolute() or pdir == Path(pdir.anchor):
                raise HTTPException(status_code=400, detail="La carpeta del proyecto debe ser una ruta completa y no la raíz de un disco")
        else:
            pdir = PROJECTS_ROOT / pid
        if req.aspect and req.aspect not in eng.ASPECTS:
            raise HTTPException(status_code=400, detail=f"Formato no válido: usa {', '.join(eng.ASPECTS)}")
        (pdir / "episodios").mkdir(parents=True, exist_ok=True)
        (pdir / "personajes").mkdir(parents=True, exist_ok=True)
        new_proj = _project_record(pid, name, req.tagline.strip() or f"Proyecto audiovisual {req.aspect or '9:16'}", pdir,
                                   voice=(req.voice or "").strip(), aspect=req.aspect or "9:16",
                                   style=req.style_prompt.strip(), modulos=req.modulos)
        cfg["projects"].append(new_proj)
        save_studio_config(cfg)
        return {"ok": True, "project": new_proj}

    @router.patch("/projects/{project_id}")
    def update_project(project_id: str, req: ProjectUpdate, x_api_key: Optional[str] = Header(default=None)):
        _check_web_auth(x_api_key)
        cfg = load_studio_config()
        if req.auth_pin is not None:
            pin = req.auth_pin.strip()
            if pin and len(pin) < 4:
                raise HTTPException(status_code=400, detail="El PIN necesita al menos 4 caracteres")
            cfg["auth_pin"] = pin
        if req.domain is not None:
            cfg["domain"] = req.domain.strip()
        if req.google_client_id is not None:
            cfg["google_client_id"] = req.google_client_id.strip()
        if req.allowed_emails is not None:
            cfg["allowed_emails"] = [e.strip().lower() for e in req.allowed_emails if "@" in e]
        target = next((p for p in cfg.get("projects", []) if p["id"] == project_id), None)
        if not target:
            raise HTTPException(status_code=404, detail="Proyecto no encontrado")
        if req.voice:
            import studio_voices
            if not studio_voices.VoiceLibrary(studio_voices.project_voices_dir(target)).get(req.voice.strip()):
                raise HTTPException(status_code=400, detail=f"La voz '{req.voice}' no está en la biblioteca de este proyecto")
        if req.aspect is not None and req.aspect not in eng.ASPECTS:
            raise HTTPException(status_code=400, detail=f"Formato no válido: usa {', '.join(eng.ASPECTS)}")
        if req.bgm and not Path(req.bgm).is_file():
            raise HTTPException(status_code=400, detail="No encuentro ese archivo de música")
        for fld in ("name", "tagline", "voice", "aspect", "style_prompt", "bgm"):
            val = getattr(req, fld)
            if val is not None:
                target[fld] = val.strip()
        if req.idioma is not None:
            target["idioma"] = "en" if req.idioma == "en" else "es"
        if req.modulos is not None:
            target["modulos"] = _clean_modules(req.modulos)
        save_studio_config(cfg)
        return {"ok": True, "project": target}

    # ---------------- subtitle style: <local_dir>/subtitulos.json (read by the engine when burning subtitles)
    @router.get("/projects/{project_id}/subtitles")
    def get_subtitle_style(project_id: str, x_api_key: Optional[str] = Header(default=None)):
        _check_web_auth(x_api_key)
        proj = get_project(project_id)
        return {"project_id": project_id, "estilo": eng.load_subtitle_style(Path(proj["local_dir"])),
                "por_defecto": eng.SUB_STYLE_DEFAULT, "fuentes": eng.SUB_FONTS}

    @router.put("/projects/{project_id}/subtitles")
    def put_subtitle_style(project_id: str, req: SubtitleStyleReq, x_api_key: Optional[str] = Header(default=None)):
        _check_web_auth(x_api_key)
        proj = get_project(project_id)
        st = eng.clean_subtitle_style(req.estilo)
        eng._write_json(Path(proj["local_dir"]) / "subtitulos.json", st)
        return {"ok": True, "estilo": st}

    # ---------------- catalog import
    @router.post("/projects/{project_id}/upload-catalog")
    async def upload_catalog(project_id: str, file: UploadFile = File(...), x_api_key: Optional[str] = Header(default=None)):
        """CSV, XLSX or JSON with the columns numero, titulo, guion, nota (and optionally personajes, estado)."""
        _check_web_auth(x_api_key)
        proj = get_project(project_id)
        raw = await file.read()
        fname = (file.filename or "catalog.csv").lower()
        rows: List[Dict[str, Any]] = []
        if fname.endswith(".xlsx"):
            import openpyxl
            ws = openpyxl.load_workbook(io.BytesIO(raw), data_only=True).active
            headers = [str(ws.cell(1, c).value or "").strip().lower() for c in range(1, ws.max_column + 1)]
            for r in range(2, ws.max_row + 1):
                vals = [ws.cell(r, c).value for c in range(1, ws.max_column + 1)]
                if any(v not in (None, "") for v in vals):
                    rows.append({headers[i]: vals[i] for i in range(len(headers)) if headers[i]})
        elif fname.endswith(".csv"):
            text = raw.decode("utf-8-sig", errors="replace")
            dialect = csv.excel
            try:
                dialect = csv.Sniffer().sniff(text[:4096], delimiters=",;\t")
            except Exception:
                pass
            rows = list(csv.DictReader(io.StringIO(text), dialect=dialect))
        elif fname.endswith(".json"):
            parsed = json.loads(raw.decode("utf-8-sig"))
            rows = parsed if isinstance(parsed, list) else parsed.get("items", [])
        else:
            raise HTTPException(status_code=400, detail="Formato no soportado. Usa .xlsx, .csv o .json (columnas numero, titulo, guion, nota)")
        return _merge_catalog_rows(proj, rows)

    @router.post("/projects/{project_id}/catalog-items")
    def import_catalog_items(project_id: str, req: CatalogItemsReq, x_api_key: Optional[str] = Header(default=None)):
        """Same as upload-catalog with a JSON list (for automation and the MCP server)."""
        _check_web_auth(x_api_key)
        return _merge_catalog_rows(get_project(project_id), req.items, replace=req.replace)

    # ---------------- episodes
    @router.get("/projects/{project_id}/episodes")
    def list_episodes(project_id: str, status: Optional[str] = None, q: Optional[str] = None,
                      x_api_key: Optional[str] = Header(default=None), key: Optional[str] = Query(default=None)):
        _check_web_auth(x_api_key, key)
        proj = get_project(project_id)
        cat = eng.load_catalog(proj)
        job = eng.get_job_status()
        ready = {c for c in eng.project_character_slugs(proj) if eng.get_character_path(proj, c)}
        q_low = (q or "").strip().lower()
        items = []
        counts = {"total": len(cat), "PENDIENTE": 0, "EN_REVISION": 0, "HECHA": 0, "EN_PROGRESO": 0}
        for x in cat:
            num = int(x["numero"])
            eff = _effective_state(x, job, proj["id"])
            counts[eff] = counts.get(eff, 0) + 1
            if status and status != "ALL" and eff != status:
                continue
            if q_low and q_low not in f"{num} {x.get('titulo', '')} {x.get('personajes_texto', '')}".lower():
                continue
            req_chars = eng.extract_character_slugs(proj, x)
            items.append({
                "numero": num,
                "titulo": x.get("titulo", ""),
                "estado": eff,
                "personajes_texto": x.get("personajes_texto", ""),
                "personajes_requeridos": req_chars,
                "personajes_faltantes": [c for c in req_chars if c not in ready],
                "nota": x.get("nota", ""),
                "ejemplo": bool(x.get("ejemplo")),
                "disk": _episode_disk_stats(proj, num, x.get("titulo", "")),
            })
        return {"counts": counts, "episodes": items, "job": job}

    @router.get("/projects/{project_id}/episodes/{ep_num}")
    def get_episode_detail(project_id: str, ep_num: int, x_api_key: Optional[str] = Header(default=None),
                           key: Optional[str] = Query(default=None)):
        _check_web_auth(x_api_key, key)
        token = (x_api_key or key or "").strip()
        proj = get_project(project_id)
        ep = eng.find_episode(eng.load_catalog(proj), ep_num)
        if not ep:
            raise HTTPException(status_code=404, detail=f"Episodio #{ep_num} no encontrado")
        ep_dir = _find_episode_dir(proj, ep_num, ep.get("titulo", ""))
        scenes_out: List[Dict[str, Any]] = []
        subtitles_out: List[Dict[str, Any]] = []
        urls: Dict[str, Optional[str]] = {"master_video_url": None, "master_audio_url": None, "title_card_url": None,
                                          "qa_mosaic_url": None, "subtitles_ass_url": None}
        if ep_dir:
            vids = sorted(ep_dir.glob("*_MASTER.mp4"))
            auds = sorted(ep_dir.glob("*AUDIO_MASTER*.mp3"))
            urls["master_video_url"] = _media_url(vids[0], token) if vids else None
            urls["master_audio_url"] = _media_url(auds[0], token) if auds else None
            urls["title_card_url"] = _media_url(ep_dir / "work" / f"title_card_{ep_num:03d}.jpg", token)
            urls["qa_mosaic_url"] = _media_url(ep_dir / f"QA_MOSAICO_EP{ep_num:03d}.jpg", token)
            ass_p = ep_dir / "work" / f"ep{ep_num:03d}_subtitles.ass"
            if ass_p.exists():
                urls["subtitles_ass_url"] = _media_url(ass_p, token)
                for line in ass_p.read_text(encoding="utf-8", errors="ignore").splitlines():
                    if line.startswith("Dialogue:"):
                        parts = line.split(",", 9)
                        if len(parts) >= 10:
                            subtitles_out.append({"start": parts[1].strip(), "end": parts[2].strip(),
                                                  "text": parts[9].replace("\\N", " ").strip()})
            sb = eng._read_json(ep_dir / "storyboard.json", [])
            sb = sb if isinstance(sb, list) else []
            durs = eng._read_json(ep_dir / "audios" / "para_durs.json", [])
            if not subtitles_out and sb:
                t_cur = 0.0
                for i, sc in enumerate(sb):
                    d_i = float(durs[i]) if i < len(durs) else 5.0
                    subtitles_out.append({"start": f"{int(t_cur // 60):02d}:{t_cur % 60:04.1f}",
                                          "end": f"{int((t_cur + d_i) // 60):02d}:{(t_cur + d_i) % 60:04.1f}",
                                          "text": sc.get("narration", "")})
                    t_cur += d_i
            for i, sc in enumerate(sb, start=1):
                idx = int(sc.get("index", i))
                lp = ep_dir / "laminas" / f"lamina_{idx:02d}.png"
                cp = ep_dir / "clips" / f"clip_{idx:02d}.mp4"
                ap = ep_dir / "audios" / f"para_{idx:02d}.wav"
                scenes_out.append({
                    "index": idx,
                    "narration": sc.get("narration", ""),
                    "characters": sc.get("characters", []),
                    "is_dialogue": sc.get("is_dialogue", False),
                    "image_prompt": sc.get("image_prompt", ""),
                    "video_prompt": sc.get("video_prompt", ""),
                    "duration_s": round(float(durs[idx - 1]), 2) if 0 < idx <= len(durs) else None,
                    "has_lamina": lp.exists(),
                    "has_clip": cp.exists(),
                    "has_audio": ap.exists(),
                    "lamina_url": _media_url(lp, token),
                    "clip_url": _media_url(cp, token),
                    "audio_url": _media_url(ap, token),
                })
        disk = _episode_disk_stats(proj, ep_num, ep.get("titulo", ""))
        return {
            "numero": ep_num,
            "titulo": ep.get("titulo", ""),
            "estado": _effective_state(ep, eng.get_job_status(), proj["id"]),
            "guion": ep.get("guion", ""),
            "nota": ep.get("nota", ""),
            "personajes_texto": ep.get("personajes_texto", ""),
            "personajes_requeridos": eng.extract_character_slugs(proj, ep),
            **urls,
            "subtitles": subtitles_out,
            "video_is_animated": bool(disk["scenes_total"] > 0 and disk["clips"] >= disk["scenes_total"]),
            "scenes": scenes_out,
            "disk": disk,
            "job": eng.get_job_status(),
        }

    @router.post("/projects/{project_id}/episodes/{ep_num}/action")
    def episode_action(project_id: str, ep_num: int, req: EpisodeActionReq, x_api_key: Optional[str] = Header(default=None)):
        _check_web_auth(x_api_key)
        proj = get_project(project_id)
        ep = eng.find_episode(eng.load_catalog(proj), ep_num)
        if not ep:
            raise HTTPException(status_code=404, detail=f"Episodio #{ep_num} no encontrado")
        act = req.action.strip().lower()

        if act in ("produce", "resume"):
            res = _start(lambda: eng.start_episode(proj, ep_num, tts_cb, img_cb, vid_cb))
            return {"ok": True, "action": "produce", "result": res}

        if act == "approve":
            res = eng.approve_episode(proj, ep_num)
            ep_dir = _find_episode_dir(proj, ep_num, ep.get("titulo", ""))
            return {"ok": True, "action": "approve", "estado": "HECHA", "result": res,
                    "message": f"Episodio #{ep_num:03d} aprobado. El video final queda en {ep_dir or 'la carpeta del episodio'}."}

        if act in ("revise_scene", "retry_scene"):
            if not req.scene_num:
                raise HTTPException(status_code=400, detail="Falta scene_num")
            sn = int(req.scene_num)
            if act == "revise_scene":
                res = _start(lambda: eng.start_episode(proj, ep_num, tts_cb, img_cb, vid_cb, only_scene=sn,
                                                       revision_note=req.feedback or ""))
            else:
                ep_dir = _find_episode_dir(proj, ep_num, ep.get("titulo", ""))
                if ep_dir:
                    for old in (ep_dir / "laminas" / f"lamina_{sn:02d}.png", ep_dir / "clips" / f"clip_{sn:02d}.mp4",
                                ep_dir / "work" / "last_frames" / f"last_frame_{sn:02d}.png"):
                        old.unlink(missing_ok=True)
                # Resumes the whole episode: intact scenes are skipped, scene sn is made again and the video reassembled
                res = _start(lambda: eng.start_episode(proj, ep_num, tts_cb, img_cb, vid_cb))
            return {"ok": True, "action": act, "scene_num": sn, "result": res}

        if act == "discard":
            scope = (req.scope or "all").strip().lower()
            if scope not in ("videos", "images", "audio", "subs", "all"):
                scope = "all"
            if eng.get_job_status().get("running") and eng.get_job_status().get("project_id") == project_id \
                    and eng.get_job_status().get("current_episode") == ep_num:
                raise HTTPException(status_code=409, detail="Ese episodio se está produciendo: detenlo antes de desechar")
            summary = eng.discard_episode_assets(proj, ep, scope)
            if scope != "all" and ep.get("estado") == "EN_REVISION":
                eng.set_episode_state(proj, ep_num, "PENDIENTE")
            return {"ok": True, "action": "discard", "scope": scope, "summary": summary}

        if act == "generate_storyboard":
            scenes = eng.generate_ai_storyboard(proj, ep, force=True)
            return {"ok": True, "action": "generate_storyboard", "scenes_count": len(scenes)}

        raise HTTPException(status_code=400, detail=f"Acción desconocida: {act}")

    @router.post("/projects/{project_id}/batch-produce")
    def batch_produce_project(project_id: str, req: BatchProduceReq, x_api_key: Optional[str] = Header(default=None)):
        _check_web_auth(x_api_key)
        proj = get_project(project_id)
        res = _start(lambda: eng.start_batch(proj, tts_cb, img_cb, vid_cb, count=max(0, int(req.count or 0))))
        return {"ok": True, "action": "produce_batch", "count": req.count, "result": res}

    @router.patch("/projects/{project_id}/episodes/{ep_num}/scenes/{scene_num}")
    def update_episode_scene(project_id: str, ep_num: int, scene_num: int, req: SceneUpdateReq,
                             x_api_key: Optional[str] = Header(default=None)):
        _check_web_auth(x_api_key)
        proj = get_project(project_id)
        ep = eng.find_episode(eng.load_catalog(proj), ep_num)
        if not ep:
            raise HTTPException(status_code=404, detail=f"Episodio #{ep_num} no encontrado")
        ep_dir = _find_episode_dir(proj, ep_num, ep.get("titulo", ""))
        if not ep_dir or not (ep_dir / "storyboard.json").exists():
            raise HTTPException(status_code=404, detail="Este episodio aún no tiene storyboard.json")
        sb_path = ep_dir / "storyboard.json"
        sb = json.loads(sb_path.read_text(encoding="utf-8"))
        target = next((s for s in sb if int(s.get("index", 0)) == scene_num), None)
        if not target:
            raise HTTPException(status_code=404, detail=f"Escena #{scene_num} no encontrada")
        for fld in ("narration", "image_prompt", "video_prompt"):
            val = getattr(req, fld)
            if val is not None:
                target[fld] = val.strip()
        eng._write_json(sb_path, sb)
        return {"ok": True, "scene": target}

    # ---------------- characters (per project: <local_dir>/personajes/<slug>/)
    def _char_dir_or_404(proj: Dict[str, Any], slug: str) -> Path:
        cdir = eng.character_dir(proj, slug)
        if not cdir.exists():
            raise HTTPException(status_code=404, detail=f"Personaje '{eng._slug(slug)}' no encontrado")
        return cdir

    @router.get("/projects/{project_id}/characters")
    def list_characters(project_id: str, x_api_key: Optional[str] = Header(default=None), key: Optional[str] = Query(default=None)):
        _check_web_auth(x_api_key, key)
        token = (x_api_key or key or "").strip()
        proj = get_project(project_id)
        cat = eng.load_catalog(proj)
        usage: Dict[str, int] = {}
        for x in cat:
            for c in eng.extract_character_slugs(proj, x):
                usage[c] = usage.get(c, 0) + 1
        chars = []
        with_master = set()
        for cslug in eng.project_character_slugs(proj):
            d = eng.character_dir(proj, cslug)
            master = eng.get_character_path(proj, cslug)
            if master:
                with_master.add(cslug)
            info = eng.load_character_info(proj, cslug)
            chars.append({
                "slug": cslug,
                "name": info["nombre"],
                "descripcion": info["descripcion"],
                "categoria": info["categoria"],
                "has_master": master is not None,
                "image_url": _media_url(master, token),
                "episodes_count": usage.get(cslug, 0),
                "variants_count": len([f for f in d.iterdir() if f.is_file() and f.suffix.lower() in eng.IMG_EXT]),
                "is_style_anchor": info["referencia_estilo"],
            })
        missing, seen = [], set()
        for x in cat:
            if x.get("estado") == "HECHA":
                continue
            for c in eng.extract_character_slugs(proj, x):
                if c not in with_master and c not in seen:
                    seen.add(c)
                    missing.append({"slug": c, "name": eng.load_character_info(proj, c)["nombre"],
                                    "first_episode": x.get("numero"), "episodes_count": usage.get(c, 0)})
        return {"characters": chars, "missing_characters": missing[:24], "categorias": list(eng.CHARACTER_CATEGORIES)}

    @router.get("/projects/{project_id}/characters/{slug}")
    def get_character_detail(project_id: str, slug: str, x_api_key: Optional[str] = Header(default=None),
                             key: Optional[str] = Query(default=None)):
        _check_web_auth(x_api_key, key)
        token = (x_api_key or key or "").strip()
        proj = get_project(project_id)
        cdir = _char_dir_or_404(proj, slug)
        cslug = cdir.name
        meta = eng._read_json(cdir / "meta.json", {})
        info = eng.load_character_info(proj, cslug)
        default_prompt = eng.character_prompt(proj, cslug)
        images = []
        for f in sorted(cdir.iterdir(), key=lambda p: (0 if p.name.startswith("master.") else 1, -p.stat().st_mtime)):
            if not f.is_file() or f.suffix.lower() not in eng.IMG_EXT:
                continue
            m = meta.get(f.name) or {}
            images.append({
                "filename": f.name,
                "is_master": f.name.startswith("master."),
                "image_url": _media_url(f, token),
                "prompt": m.get("prompt") or default_prompt,
                "has_recorded_prompt": bool(m.get("prompt")),
                "source": m.get("source") or "image_model",
                "created_at": m.get("created_at") or time.strftime("%Y-%m-%d %H:%M:%S", time.localtime(f.stat().st_mtime)),
                "size_kb": round(f.stat().st_size / 1024.0, 1),
            })
        return {"slug": cslug, "name": info["nombre"], "category": info["categoria"], "descripcion": info["descripcion"],
                "is_style_anchor": info["referencia_estilo"], "default_prompt": default_prompt, "images": images}

    @router.put("/projects/{project_id}/characters/{slug}")
    def put_character(project_id: str, slug: str, req: CharacterInfoReq, x_api_key: Optional[str] = Header(default=None)):
        """Creates or changes a character: name, description, category and whether it is a style reference."""
        _check_web_auth(x_api_key)
        proj = get_project(project_id)
        cslug = eng._slug(slug)
        if cslug == "x":
            raise HTTPException(status_code=400, detail="Nombre de personaje no válido")
        if req.categoria is not None and req.categoria not in eng.CHARACTER_CATEGORIES:
            raise HTTPException(status_code=400, detail=f"Categoría no válida: usa {', '.join(eng.CHARACTER_CATEGORIES)}")
        info = eng.save_character_info(proj, cslug, nombre=(req.nombre or "").strip() or None, descripcion=req.descripcion,
                                       categoria=req.categoria, referencia_estilo=req.referencia_estilo)
        return {"ok": True, "slug": cslug, **info}

    @router.post("/projects/{project_id}/characters/{slug}/set-master")
    def set_character_master(project_id: str, slug: str, req: SetCharMasterReq, x_api_key: Optional[str] = Header(default=None)):
        _check_web_auth(x_api_key)
        cdir = _char_dir_or_404(get_project(project_id), slug)
        target = (cdir / Path(req.filename).name).resolve()
        if not target.exists() or target.parent != cdir.resolve():
            raise HTTPException(status_code=404, detail="Imagen no encontrada")
        if target.name.startswith("master."):
            return {"ok": True, "slug": cdir.name, "master": target.name}
        meta = eng._read_json(cdir / "meta.json", {})
        ts = time.strftime("%Y%m%d_%H%M%S")
        for old in list(cdir.glob("master.*")):
            var_name = f"variant_{ts}{old.suffix.lower()}"
            shutil.copy2(old, cdir / var_name)
            if old.name in meta:
                meta[var_name] = meta[old.name]
            old.unlink(missing_ok=True)
        new_master = cdir / f"master{target.suffix.lower()}"
        shutil.copy2(target, new_master)
        if target.name in meta:
            meta[new_master.name] = meta[target.name]
        eng._write_json(cdir / "meta.json", meta)
        return {"ok": True, "slug": cdir.name, "master": new_master.name}

    @router.delete("/projects/{project_id}/characters/{slug}/images/{filename}")
    def delete_character_image(project_id: str, slug: str, filename: str, x_api_key: Optional[str] = Header(default=None)):
        _check_web_auth(x_api_key)
        cdir = _char_dir_or_404(get_project(project_id), slug)
        target = (cdir / Path(filename).name).resolve()
        if not target.exists() or target.parent != cdir.resolve() or target.suffix.lower() not in eng.IMG_EXT:
            raise HTTPException(status_code=404, detail="Imagen no encontrada")
        target.unlink(missing_ok=True)
        meta = eng._read_json(cdir / "meta.json", {})
        if meta.pop(target.name, None) is not None:
            eng._write_json(cdir / "meta.json", meta)
        return {"ok": True, "slug": cdir.name, "deleted": target.name}

    @router.delete("/projects/{project_id}/characters/{slug}")
    def delete_character(project_id: str, slug: str, x_api_key: Optional[str] = Header(default=None)):
        _check_web_auth(x_api_key)
        cdir = _char_dir_or_404(get_project(project_id), slug)
        shutil.rmtree(cdir, ignore_errors=True)
        return {"ok": True, "slug": cdir.name,
                "message": f"Personaje '{cdir.name}' eliminado. Los episodios ya hechos conservan sus imágenes; si vuelve a "
                           "aparecer en un episodio, se creará de nuevo."}

    @router.post("/projects/{project_id}/characters/{slug}/ensure")
    def ensure_character_endpoint(project_id: str, slug: str, x_api_key: Optional[str] = Header(default=None)):
        _check_web_auth(x_api_key)
        proj = get_project(project_id)
        path = eng.ensure_character(proj, slug, img_cb)
        return {"ok": True, "slug": eng._slug(slug), "path": str(path)}

    @router.post("/projects/{project_id}/characters/{slug}/regenerate")
    def regenerate_character(project_id: str, slug: str, req: CharacterRegenReq, x_api_key: Optional[str] = Header(default=None)):
        _check_web_auth(x_api_key)
        proj = get_project(project_id)
        if req.categoria is not None and req.categoria not in eng.CHARACTER_CATEGORIES:
            raise HTTPException(status_code=400, detail=f"Categoría no válida: usa {', '.join(eng.CHARACTER_CATEGORIES)}")
        if req.descripcion is not None or req.categoria is not None:
            eng.save_character_info(proj, slug, descripcion=req.descripcion, categoria=req.categoria)
        path = eng.ensure_character(proj, slug, img_cb, custom_note=req.feedback or "", force=True)
        return {"ok": True, "slug": eng._slug(slug), "path": str(path)}

    # ---------------- director chat
    @router.get("/chat")
    def get_chat_history(x_api_key: Optional[str] = Header(default=None), key: Optional[str] = Query(default=None)):
        _check_web_auth(x_api_key, key)
        return {"messages": eng.load_chat_memory(30)}

    @router.post("/chat")
    def send_web_chat(req: WebChatReq, x_api_key: Optional[str] = Header(default=None)):
        _check_web_auth(x_api_key)
        msg = (req.message or "").strip()
        if not msg:
            raise HTTPException(status_code=400, detail="Mensaje vacío")
        projects = load_studio_config().get("projects", [])
        proj = get_project(req.project_id) if req.project_id else (projects[0] if projects else None)
        if not proj:
            raise HTTPException(status_code=404, detail="No hay proyectos")
        res = eng.handle_chat(proj, msg, tts_cb, img_cb, vid_cb)
        eng.append_chat_memory(msg, res["reply"], proj["id"])
        return {"ok": True, **res, "messages": eng.load_chat_memory(30)}

    # ---------------- media (only inside the studio's folders and the project folders)
    @router.get("/media")
    def serve_media(path: str = Query(...), x_api_key: Optional[str] = Header(default=None), key: Optional[str] = Query(default=None)):
        _check_web_auth(x_api_key, key)
        target = Path(path)
        if not _is_allowed_media(target):
            raise HTTPException(status_code=403, detail="Ruta fuera de las carpetas del estudio")
        target = target.resolve()
        if not target.is_file():
            raise HTTPException(status_code=404, detail="Archivo no encontrado")
        mime, _ = mimetypes.guess_type(str(target))
        return FileResponse(str(target), media_type=mime or "application/octet-stream")

    # =========================================================================
    # MODEL BENCHMARK / STYLE LAB
    # =========================================================================
    # Each run is a "prueba": benchmarks/pruebas/<id>.json with date, prompt, models, results (image and time per
    # model) and the active project. Images are benchmarks/bench_<id>_<n>_<engine>.png. Older runs may come from
    # history.json and, if an image is in no record, its run is rebuilt from the file name (no prompt or times).
    BENCH_DIR = Path(os.getenv("STUDIO_BENCH_DIR") or (DATA_DIR / "benchmarks"))
    BENCH_HISTORY = BENCH_DIR / "history.json"
    BENCH_TESTS_DIR = BENCH_DIR / "pruebas"
    _BENCH_ID_RE = re.compile(r"\d{8}_\d{6}(?:_\d+)?")
    _BENCH_IMG_RE = re.compile(r"^bench_(\d{8}_\d{6}(?:_\d+)?)_(\d+)_([a-z0-9_]+)\.png$", re.IGNORECASE)
    _BENCH_ENGINE_NAMES = {"qwen_image": "Modelo de imagen del estudio", "sdxl": "SDXL", "flux_ckpt": "FLUX"}
    _bench_lock = threading.Lock()
    _bench_state: Dict[str, Any] = {"id": None}  # id of the running test (one at a time)

    BENCHMARK_PRESETS = [
        {
            "id": "portrait",
            "label": "Retrato de un personaje",
            "category": "character",
            "prompt": (
                "Character portrait of a friendly young woman with short curly brown hair and a yellow raincoat, "
                "three-quarter view, soft natural light, clean plain background, clear readable shapes, no text."
            ),
        },
        {
            "id": "landscape",
            "label": "Paisaje",
            "category": "scene",
            "prompt": (
                "Wide landscape of a quiet mountain valley at sunrise with a winding river, pine trees and soft morning mist, "
                "rich natural colors, detailed background, no people, no text."
            ),
        },
        {
            "id": "product",
            "label": "Foto de producto",
            "category": "object",
            "prompt": (
                "Product shot of a ceramic coffee mug on a wooden table, soft studio lighting, shallow depth of field, "
                "clean neutral background, crisp details, no text, no logo."
            ),
        },
    ]

    def _model_file(folder: str, name: str) -> Optional[Path]:
        for root in (MODELS_DIR, COMFY_DIR / "models"):
            p = root / folder / name
            if p.exists():
                return p
        return None

    def _discover_image_models() -> List[Dict[str, Any]]:
        """The studio's image model (IMAGE_MODEL, through /image) and every checkpoint (SDXL / FLUX) ComfyUI can load."""
        models: List[Dict[str, Any]] = []
        img = _model_file("diffusion_models", MODEL_FILES["IMAGE_MODEL"])
        if img:
            models.append({
                "id": f"qwen:{img.name}",
                "name": f"Modelo de imagen del estudio ({img.stem})",
                "engine": "qwen_image",
                "filename": img.name,
                "size_gb": round(img.stat().st_size / 1024**3, 2),
                "supports_ref": True,
                "notes": "El que usan los personajes y las escenas; admite imágenes de referencia de estilo",
            })
        seen = set()
        for root in (MODELS_DIR / "checkpoints", COMFY_DIR / "models" / "checkpoints"):
            if not root.exists():
                continue
            for f in sorted(root.glob("*.safetensors")):
                if f.name in seen:
                    continue
                seen.add(f.name)
                low = f.name.lower()
                is_turbo = any(k in low for k in ("turbo", "lightning", "lcm", "schnell"))
                is_flux = "flux" in low
                models.append({
                    "id": f"{'flux_ckpt' if is_flux else 'sdxl'}:{f.name}",
                    "name": f.stem.replace("_", " "),
                    "engine": "flux_ckpt" if is_flux else "sdxl",
                    "filename": f.name,
                    "size_gb": round(f.stat().st_size / 1024**3, 2),
                    "supports_ref": False,
                    "is_turbo": is_turbo,
                    "notes": "Turbo (6 pasos)" if is_turbo and not is_flux else ("Checkpoint FLUX" if is_flux else "Checkpoint SDXL (20 pasos)"),
                })
        return models

    def _run_sdxl_comfy(ckpt_name: str, prompt: str, neg_prompt: str, width: int, height: int, seed: int, prefix: str, is_turbo: bool = False) -> Dict[str, Any]:
        steps = 6 if is_turbo else 20
        cfg = 2.0 if is_turbo else 6.5
        sampler = "dpmpp_sde" if is_turbo else "dpmpp_2m"
        wf = {
            "1": {"class_type": "CheckpointLoaderSimple", "inputs": {"ckpt_name": ckpt_name}},
            "2": {"class_type": "CLIPTextEncode", "inputs": {"text": prompt, "clip": ["1", 1]}},
            "3": {"class_type": "CLIPTextEncode", "inputs": {"text": neg_prompt, "clip": ["1", 1]}},
            "4": {"class_type": "EmptyLatentImage", "inputs": {"width": width, "height": height, "batch_size": 1}},
            "5": {"class_type": "KSampler", "inputs": {
                "model": ["1", 0], "positive": ["2", 0], "negative": ["3", 0], "latent_image": ["4", 0],
                "seed": seed, "steps": steps, "cfg": cfg, "sampler_name": sampler, "scheduler": "karras", "denoise": 1.0,
            }},
            "6": {"class_type": "VAEDecode", "inputs": {"samples": ["5", 0], "vae": ["1", 2]}},
            "7": {"class_type": "SaveImage", "inputs": {"images": ["6", 0], "filename_prefix": eng.COMFY_PREFIX + prefix}},
        }
        t0 = time.time()
        req = urllib.request.Request(f"{COMFY_URL}/prompt", data=json.dumps({"prompt": wf}).encode("utf-8"),
                                     headers={"Content-Type": "application/json"})
        with urllib.request.urlopen(req, timeout=30) as resp:
            pid = json.loads(resp.read().decode("utf-8"))["prompt_id"]
        while time.time() - t0 < 300:
            time.sleep(1.5)
            with urllib.request.urlopen(f"{COMFY_URL}/history/{pid}", timeout=15) as r:
                hist = json.loads(r.read().decode("utf-8"))
            if pid in hist:
                entry = hist[pid]
                if entry.get("status", {}).get("status_str") != "success":
                    raise RuntimeError(f"ComfyUI: {entry.get('status')}")
                for out in entry.get("outputs", {}).values():
                    for img in out.get("images", []):
                        dst = eng.comfy_fetch_output(img, BENCH_DIR / f"{prefix}.png")
                        return {"path": str(dst), "gen_sec": round(time.time() - t0, 2), "seed": seed}
        raise RuntimeError("La prueba del checkpoint tardó demasiado")

    def _bench_date_from_id(test_id: str) -> str:
        try:
            return time.strftime("%Y-%m-%d %H:%M:%S", time.strptime(test_id[:15], "%Y%m%d_%H%M%S"))
        except Exception:
            return ""

    def _bench_read_json(p: Path) -> Any:
        # Con reintento: en Windows, escribir (os.replace) y leer a la vez pueden chocar un instante
        for i in range(3):
            try:
                return json.loads(p.read_text(encoding="utf-8"))
            except FileNotFoundError:
                return None
            except Exception:
                if i == 2:
                    return None
                time.sleep(0.05)
        return None

    def _bench_write_json(p: Path, data: Any) -> None:
        p.parent.mkdir(parents=True, exist_ok=True)
        tmp = p.with_name(p.name + ".tmp")
        tmp.write_text(json.dumps(data, ensure_ascii=False, indent=2), encoding="utf-8")
        for i in range(5):
            try:
                os.replace(tmp, p)
                return
            except PermissionError:
                if i == 4:
                    raise
                time.sleep(0.1)

    def _bench_legacy_runs() -> List[Dict[str, Any]]:
        raw = _bench_read_json(BENCH_HISTORY)
        return [r for r in raw if isinstance(r, dict) and r.get("id")] if isinstance(raw, list) else []

    def _bench_normalize(run: Dict[str, Any], origen: Optional[str] = None) -> Dict[str, Any]:
        """Misma forma para pruebas nuevas, viejas y reconstruidas. Nunca conserva image_url: lleva la sesión."""
        test_id = str(run.get("id"))
        results = [{k: v for k, v in it.items() if k != "image_url"} for it in (run.get("results") or []) if isinstance(it, dict)]
        models = run.get("models") or [
            {"id": it.get("model_id"), "name": it.get("model_name") or it.get("engine") or "?", "engine": it.get("engine")}
            for it in results
        ]
        estado = run.get("estado") or "terminada"
        if estado == "en_curso" and _bench_state["id"] != test_id:
            estado = "interrumpida"  # el servidor se reinició a mitad
        tiempos = [it["gen_sec"] for it in results if isinstance(it.get("gen_sec"), (int, float))]
        return {
            "id": test_id,
            "created_at": run.get("created_at") or _bench_date_from_id(test_id),
            "finished_at": run.get("finished_at"),
            "estado": estado,
            "origen": run.get("origen") or origen,  # None, «anterior» (history.json) o «reconstruida» (solo imágenes)
            "seccion": run.get("seccion") or "benchmark",
            "prompt": run.get("prompt") or "",
            "negative_prompt": run.get("negative_prompt") or "",
            "seed": run.get("seed"),
            "use_style_anchor": run.get("use_style_anchor"),
            "width": run.get("width"),
            "height": run.get("height"),
            "project_id": run.get("project_id"),
            "project_name": run.get("project_name"),
            "models": models,
            "results": results,
            "actual": run.get("actual") if estado == "en_curso" else None,
            "error": run.get("error"),
            "total_sec": round(sum(tiempos), 2) if tiempos else None,
        }

    def _bench_all() -> List[Dict[str, Any]]:
        """Todas las pruebas, la más reciente primero: las nuevas, las de history.json y las reconstruidas."""
        runs: Dict[str, Dict[str, Any]] = {}
        if BENCH_TESTS_DIR.exists():
            for f in BENCH_TESTS_DIR.glob("*.json"):
                d = _bench_read_json(f)
                if isinstance(d, dict) and d.get("id"):
                    runs[str(d["id"])] = _bench_normalize(d)
        for r in _bench_legacy_runs():
            if str(r["id"]) not in runs:
                runs[str(r["id"])] = _bench_normalize(r, "anterior")
        known = {os.path.normcase(os.path.abspath(it["path"])) for r in runs.values() for it in r["results"] if it.get("path")}
        sueltas: Dict[str, List[Any]] = {}
        if BENCH_DIR.exists():
            for f in BENCH_DIR.glob("bench_*.png"):
                m = _BENCH_IMG_RE.match(f.name)
                if m and m.group(1) not in runs and os.path.normcase(os.path.abspath(f)) not in known:
                    sueltas.setdefault(m.group(1), []).append((int(m.group(2)), m.group(3).lower(), f))
        for test_id, items in sueltas.items():
            items.sort(key=lambda x: x[0])
            results = [
                {"model_id": None, "model_name": _BENCH_ENGINE_NAMES.get(motor, motor), "engine": motor, "ok": True, "gen_sec": None, "path": str(f)}
                for _, motor, f in items
            ]
            runs[test_id] = _bench_normalize({"id": test_id, "results": results}, "reconstruida")
        return sorted(runs.values(), key=lambda r: (r["created_at"], r["id"]), reverse=True)

    def _bench_find(test_id: str) -> Dict[str, Any]:
        if not _BENCH_ID_RE.fullmatch(test_id or ""):
            raise HTTPException(status_code=404, detail="Prueba no encontrada")
        d = _bench_read_json(BENCH_TESTS_DIR / f"{test_id}.json")
        if isinstance(d, dict) and d.get("id"):
            return _bench_normalize(d)
        for r in _bench_all():
            if r["id"] == test_id:
                return r
        raise HTTPException(status_code=404, detail="Prueba no encontrada")

    def _bench_public(run: Dict[str, Any], token: str) -> Dict[str, Any]:
        """La prueba para la web: cada resultado con su image_url (con la sesión de quien la pide)."""
        out = dict(run)
        out["results"] = [{**it, "image_url": _media_url(Path(it["path"]), token) if it.get("path") else None} for it in run["results"]]
        return out

    def _bench_summary(run: Dict[str, Any]) -> Dict[str, Any]:
        keys = ("id", "created_at", "finished_at", "estado", "origen", "seccion", "prompt", "project_id", "project_name", "seed", "use_style_anchor", "total_sec")
        return {
            **{k: run[k] for k in keys},
            "models": [m.get("name") or m.get("engine") or "?" for m in run["models"]],
            "n_total": len(run["models"]),
            "n_ok": sum(1 for it in run["results"] if it.get("ok")),
        }

    def _bench_worker(record: Dict[str, Any], selected: List[Dict[str, Any]], neg: str, anchors: List[str], width: int, height: int) -> None:
        """Runs the test model by model and saves the record after each step, so the web app sees the progress."""
        tf = BENCH_TESTS_DIR / f"{record['id']}.json"
        prompt = record["prompt"]
        seed = record["seed"]
        try:
            if not eng.comfy_online():
                record["actual"] = "Arrancando ComfyUI"
                _bench_write_json(tf, record)
                eng.restart_comfy_adaptive("Benchmark")

            for idx, m in enumerate(selected):
                record["actual"] = m["name"]
                _bench_write_json(tf, record)
                eng.comfy_free()  # free VRAM between models
                time.sleep(1.5)
                prefix = f"bench_{record['id']}_{idx}_{_slug(m['engine'])}"
                base = {"model_id": m["id"], "model_name": m["name"], "engine": m["engine"]}
                t0 = time.time()
                try:
                    if m["engine"] == "qwen_image":
                        r = img_cb(prompt, anchors, neg, prefix, width=width, height=height)
                        dst = BENCH_DIR / f"{prefix}.png"
                        BENCH_DIR.mkdir(parents=True, exist_ok=True)
                        shutil.copy2(r["path"], dst)
                        item = {**base, "ok": True, "gen_sec": r.get("gen_sec") or round(time.time() - t0, 2),
                                "seed": r.get("seed", seed), "used_anchor": bool(anchors), "path": str(dst)}
                    else:
                        r = _run_sdxl_comfy(m["filename"], prompt, neg, width, height, seed, prefix, is_turbo=bool(m.get("is_turbo")))
                        item = {**base, "ok": True, "gen_sec": r["gen_sec"], "seed": seed, "used_anchor": False, "path": r["path"]}
                except Exception as e:
                    item = {**base, "ok": False, "error": str(e), "gen_sec": round(time.time() - t0, 2)}
                record["results"].append(item)
                _bench_write_json(tf, record)
        except Exception as e:
            record["error"] = str(e)
        finally:
            record["estado"] = "terminada"
            record["actual"] = None
            record["finished_at"] = time.strftime("%Y-%m-%d %H:%M:%S")
            try:
                _bench_write_json(tf, record)
            finally:
                _bench_state["id"] = None

    @router.get("/benchmark/models")
    def list_benchmark_models(project_id: Optional[str] = Query(default=None), x_api_key: Optional[str] = Header(default=None),
                              key: Optional[str] = Query(default=None)):
        """Image models, preset prompts and the style references of the project (if given). History: /benchmark/pruebas."""
        _check_web_auth(x_api_key, key)
        proj = None
        if project_id:
            try:
                proj = get_project(project_id)
            except HTTPException:
                proj = None
        return {
            "models": _discover_image_models(),
            "presets": BENCHMARK_PRESETS,
            "style_anchors": [Path(p).name for p in eng.get_style_references(proj)],
        }

    @router.post("/benchmark/run")
    def run_benchmark(req: BenchmarkRunReq, x_api_key: Optional[str] = Header(default=None)):
        """Lanza la prueba en segundo plano y responde al momento; la web sigue el progreso en /benchmark/pruebas/{id}."""
        _check_web_auth(x_api_key)
        token = (x_api_key or "").strip()
        if eng.get_job_status().get("running"):
            raise HTTPException(status_code=409, detail="Hay una producción de episodio activa. Espera a que termine o pausa antes de correr el benchmark.")
        prompt = (req.prompt or "").strip()
        if not prompt:
            raise HTTPException(status_code=400, detail="Escribe el prompt de la prueba")
        available = {m["id"]: m for m in _discover_image_models()}
        selected = [available[mid] for mid in req.model_ids if mid in available]
        if not selected:
            selected = list(available.values())
        if not selected:
            raise HTTPException(status_code=400, detail=f"No hay modelos de imagen en {MODELS_DIR} (diffusion_models o checkpoints)")
        proyecto: Optional[Dict[str, Any]] = None
        if req.project_id:
            try:
                proyecto = get_project(req.project_id)
            except HTTPException:
                proyecto = None

        seed = req.seed or int(time.time() * 1000) % 2147483647
        neg = req.negative_prompt.strip() or eng.NEG_IMG
        anchors = eng.get_style_references(proyecto) if req.use_style_anchor else []
        with _bench_lock:
            if _bench_state["id"]:
                raise HTTPException(status_code=409, detail="Ya hay una prueba en marcha. Espera a que termine.")
            base_id = time.strftime("%Y%m%d_%H%M%S")
            taken = {str(r["id"]) for r in _bench_legacy_runs()}
            test_id, n = base_id, 2
            while test_id in taken or (BENCH_TESTS_DIR / f"{test_id}.json").exists():
                test_id, n = f"{base_id}_{n}", n + 1
            record: Dict[str, Any] = {
                "id": test_id,
                "created_at": time.strftime("%Y-%m-%d %H:%M:%S"),
                "finished_at": None,
                "estado": "en_curso",
                "prompt": prompt,
                "negative_prompt": req.negative_prompt.strip(),
                "seed": seed,
                "use_style_anchor": req.use_style_anchor,
                "width": req.width,
                "height": req.height,
                "project_id": proyecto["id"] if proyecto else None,
                "project_name": (proyecto.get("name") or proyecto["id"]) if proyecto else None,
                "seccion": "pruebas" if req.seccion == "pruebas" else "benchmark",
                "models": [{"id": m["id"], "name": m["name"], "engine": m["engine"]} for m in selected],
                "results": [],
                "actual": "Preparando",
            }
            BENCH_DIR.mkdir(parents=True, exist_ok=True)
            _bench_write_json(BENCH_TESTS_DIR / f"{test_id}.json", record)
            _bench_state["id"] = test_id
            respuesta = _bench_public(_bench_normalize(record), token)
            try:
                threading.Thread(
                    target=_bench_worker, args=(record, selected, neg, anchors, req.width, req.height),
                    name=f"benchmark-{test_id}", daemon=True,
                ).start()
            except Exception:
                _bench_state["id"] = None
                raise
        return {"ok": True, "prueba": respuesta}

    @router.get("/benchmark/pruebas")
    def list_benchmark_tests(
        page: int = Query(default=1, ge=1),
        per_page: int = Query(default=20, ge=1, le=100),
        seccion: Optional[str] = Query(default=None),
        proyecto: Optional[str] = Query(default=None),
        x_api_key: Optional[str] = Header(default=None),
        key: Optional[str] = Query(default=None),
    ):
        """Historial de pruebas, la más reciente primero, paginado. «en_curso» es el id de la que está corriendo.
        seccion=benchmark|pruebas filtra por dónde se lanzó; proyecto, por el proyecto activo de entonces."""
        _check_web_auth(x_api_key, key)
        runs = _bench_all()
        if seccion:
            runs = [r for r in runs if r["seccion"] == seccion]
        if proyecto:
            runs = [r for r in runs if r["project_id"] == proyecto]
        total = len(runs)
        start = (page - 1) * per_page
        token = (x_api_key or key or "").strip()

        def portada(r: Dict[str, Any]) -> Optional[str]:
            return next((_media_url(Path(it["path"]), token) for it in r["results"] if it.get("ok") and it.get("path")), None)

        return {
            "pruebas": [{**_bench_summary(r), "portada_url": portada(r)} for r in runs[start:start + per_page]],
            "total": total,
            "page": page,
            "per_page": per_page,
            "pages": max(1, -(-total // per_page)),
            "en_curso": _bench_state["id"],
        }

    @router.get("/benchmark/pruebas/{test_id}")
    def get_benchmark_test(test_id: str, x_api_key: Optional[str] = Header(default=None), key: Optional[str] = Query(default=None)):
        _check_web_auth(x_api_key, key)
        return {"prueba": _bench_public(_bench_find(test_id), (x_api_key or key or "").strip())}

    @router.delete("/benchmark/pruebas/{test_id}")
    def delete_benchmark_test(test_id: str, x_api_key: Optional[str] = Header(default=None)):
        """Borra la prueba y sus imágenes (solo las de la carpeta de benchmarks; los personajes guardados son copias)."""
        _check_web_auth(x_api_key)
        run = _bench_find(test_id)
        if _bench_state["id"] == test_id:
            raise HTTPException(status_code=409, detail="La prueba sigue en marcha: espera a que termine para borrarla.")
        root = os.path.normcase(os.path.abspath(BENCH_DIR))
        files = {Path(it["path"]) for it in run["results"] if it.get("path")}
        if BENCH_DIR.exists():
            for f in BENCH_DIR.glob("bench_*.png"):
                m = _BENCH_IMG_RE.match(f.name)
                if m and m.group(1) == test_id:
                    files.add(f)
        borradas = 0
        for f in files:
            if os.path.normcase(os.path.dirname(os.path.abspath(f))) == root and f.name.lower().startswith("bench_") and f.is_file():
                f.unlink()
                borradas += 1
        (BENCH_TESTS_DIR / f"{test_id}.json").unlink(missing_ok=True)
        if run["origen"] == "anterior":
            # Se quita de history.json; al reescribirlo ya no se guardan los image_url viejos (llevaban la sesión)
            raw = _bench_read_json(BENCH_HISTORY)
            if isinstance(raw, list):
                resto = [
                    {**r, "results": [{k: v for k, v in it.items() if k != "image_url"} for it in (r.get("results") or []) if isinstance(it, dict)]}
                    for r in raw
                    if isinstance(r, dict) and str(r.get("id")) != test_id
                ]
                if resto:
                    _bench_write_json(BENCH_HISTORY, resto)
                else:
                    BENCH_HISTORY.unlink(missing_ok=True)
        return {"ok": True, "id": test_id, "imagenes_borradas": borradas}

    @router.post("/benchmark/save-as-character")
    def save_benchmark_as_character(req: SaveBenchCharReq, x_api_key: Optional[str] = Header(default=None)):
        """Makes a test image the master of a character of a project (project_id; by default the test's project)."""
        _check_web_auth(x_api_key)
        src = Path(req.image_path)
        if not src.is_file() or not _is_allowed_media(src):
            raise HTTPException(status_code=400, detail="Imagen de prueba inválida")
        pid = req.project_id
        if not pid:
            key_src = os.path.normcase(str(src.resolve()))
            for r in _bench_all():
                if any(it.get("path") and os.path.normcase(str(Path(it["path"]).resolve())) == key_src for it in r["results"]):
                    pid = r.get("project_id")
                    break
        projects = load_studio_config().get("projects", [])
        proj = get_project(pid) if pid else (projects[0] if projects else None)
        if not proj:
            raise HTTPException(status_code=400, detail="Indica el proyecto (project_id)")
        slug = eng._slug(req.slug)
        if slug == "x":
            raise HTTPException(status_code=400, detail="Indica un nombre de personaje válido")
        cdir = eng.character_dir(proj, slug)
        cdir.mkdir(parents=True, exist_ok=True)
        if not (cdir / eng.CHAR_INFO).exists():
            eng.save_character_info(proj, slug, nombre=req.slug.strip())
        ts = time.strftime("%Y%m%d_%H%M%S")
        for old in list(cdir.glob("master.*")):
            shutil.copy2(old, cdir / f"variant_{ts}{old.suffix.lower()}")
            old.unlink(missing_ok=True)
        dst = cdir / "master.png"
        shutil.copy2(src, dst)
        eng.save_character_image_meta(cdir, dst.name, req.prompt or eng.character_prompt(proj, slug), source="benchmark")
        return {"ok": True, "slug": slug, "project_id": proj["id"], "path": str(dst)}

    # =========================================================================
    # DEDICATED 3D MODELING / TURNAROUND REFERENCE STUDIO
    # =========================================================================
    @router.get("/projects/{project_id}/modeling")
    def list_project_modeling(
        project_id: str,
        x_api_key: Optional[str] = Header(default=None),
        key: Optional[str] = Query(default=None),
    ):
        _check_web_auth(x_api_key, key)
        token = (x_api_key or key or "").strip()
        proj = get_project(project_id)
        mdir = Path(proj["local_dir"]) / "modelado"
        mdir.mkdir(parents=True, exist_ok=True)
        meta_p = mdir / "meta.json"
        meta = json.loads(meta_p.read_text(encoding="utf-8")) if meta_p.exists() else {}
        assets = []
        for f in sorted(mdir.iterdir(), key=lambda p: -p.stat().st_mtime):
            if not f.is_file() or f.suffix.lower() not in (".png", ".jpg", ".webp"):
                continue
            m = meta.get(f.name) or {}
            assets.append({
                "filename": f.name,
                "title": m.get("title") or f.stem,
                "prompt": m.get("prompt") or "",
                "view_preset": m.get("view_preset") or "turnaround",
                "created_at": m.get("created_at") or time.strftime("%Y-%m-%d %H:%M:%S", time.localtime(f.stat().st_mtime)),
                "size_kb": round(f.stat().st_size / 1024.0, 1),
                "image_url": _media_url(f, token),
            })
        return {"assets": assets}

    @router.post("/projects/{project_id}/modeling/generate")
    def generate_project_modeling(
        project_id: str,
        req: ModelingGenReq,
        x_api_key: Optional[str] = Header(default=None),
    ):
        _check_web_auth(x_api_key)
        token = (x_api_key or "").strip()
        proj = get_project(project_id)
        raw_p = (req.prompt or "").strip()
        if not raw_p:
            raise HTTPException(status_code=400, detail="Describe el objeto o personaje a modelar")
        if not eng.comfy_online():
            eng.restart_comfy_adaptive("Modelado")

        view_map = {
            "turnaround": "Clean orthographic 3D modeling reference turnaround sheet showing front view, side profile view, and back view aligned horizontally on a neutral light studio background, even flat lighting, clear silhouette and proportions, no dramatic shadows.",
            "isometric": "Clean 3D game asset concept sheet, crisp isometric three-quarter view on a neutral light studio background, clear geometry and clean materials, ideal reference for Blender / Three.js modeling.",
            "clay": "Smooth matte clay sculpt render reference, front and three-quarter orthographic views, clean topology silhouette, neutral studio background.",
        }
        full_prompt = f"{view_map.get(req.view_preset, view_map['turnaround'])} Subject: {raw_p}"
        anchors = eng.get_style_references(proj) if req.use_style_anchor else []
        mdir = Path(proj["local_dir"]) / "modelado"
        mdir.mkdir(parents=True, exist_ok=True)
        ts = time.strftime("%Y%m%d_%H%M%S")
        slug_t = _slug(req.title or raw_p[:24]) or "asset"
        r = img_cb(full_prompt, anchors, eng.NEG_IMG, f"model_{proj['id']}_{ts}_{slug_t}", width=1344, height=768)
        dst = mdir / f"{slug_t}_{ts}.png"
        shutil.copy2(r["path"], dst)
        meta_p = mdir / "meta.json"
        meta = json.loads(meta_p.read_text(encoding="utf-8")) if meta_p.exists() else {}
        meta[dst.name] = {
            "title": (req.title or slug_t).strip(),
            "prompt": full_prompt,
            "view_preset": req.view_preset,
            "created_at": time.strftime("%Y-%m-%d %H:%M:%S"),
        }
        meta_p.write_text(json.dumps(meta, ensure_ascii=False, indent=2), encoding="utf-8")
        return {
            "ok": True,
            "asset": {
                "filename": dst.name,
                **meta[dst.name],
                "size_kb": round(dst.stat().st_size / 1024.0, 1),
                "image_url": _media_url(dst, token),
            },
        }

    @router.delete("/projects/{project_id}/modeling/{filename}")
    def delete_project_modeling(
        project_id: str,
        filename: str,
        x_api_key: Optional[str] = Header(default=None),
    ):
        _check_web_auth(x_api_key)
        proj = get_project(project_id)
        mdir = Path(proj["local_dir"]) / "modelado"
        target = (mdir / Path(filename).name).resolve()
        if not target.exists() or target.parent != mdir.resolve():
            raise HTTPException(status_code=404, detail="Referencia no encontrada")
        target.unlink(missing_ok=True)
        return {"ok": True, "deleted": target.name}

    # STUDIO_NO_DAEMONS=1: a second test instance (another port) that must not watch ComfyUI
    if os.getenv("STUDIO_NO_DAEMONS") != "1":
        eng.start_comfy_self_heal_daemon(poll_sec=20)
    return router
