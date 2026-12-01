"""LoRAs por proyecto para AI Studio: se entrenan con ai-toolkit (ostris) y se prueban en ComfyUI.

Cada proyecto es una instancia separada: sus LoRAs viven en <local_dir>/loras/<nombre>/ y no se comparten.

  <local_dir>/loras/<nombre>/meta.json                palabra de activacion, ajustes, dataset, versiones, pruebas
  <local_dir>/loras/<nombre>/dataset/NNN_x.png + .txt  imagenes (lado maximo 1024) y su descripcion
  <local_dir>/loras/<nombre>/entrenamiento/           config_vN.json, train.log y la carpeta de ai-toolkit
                                                      (<nombre>_vN/: checkpoints cada N pasos y samples/)
  <local_dir>/loras/<nombre>/<nombre>_vN.safetensors  el LoRA de cada entrenamiento terminado (formato ComfyUI)
  <local_dir>/imagenes/lora_<nombre>_<fecha>.png      las imagenes de prueba

Entrenamiento: perfil "Qwen-Image-2.1 Turbo (w/ Training Adapter)" de ai-toolkit sobre el MISMO archivo que usa el
estudio para generar (MODELS_DIR/diffusion_models/<IMAGE_MODEL>, ver studio_models.py). ai-toolkit vive en
AI_TOOLKIT_DIR con su propio venv y corre como un proceso aparte a traves de scripts/lora_aitk_guard.py, que rechaza
cualquier descarga de Hugging Face de mas de 50 MB: si le faltara un modelo, falla en vez de bajarlo. (No se usa
HF_HUB_OFFLINE=1: con algunas versiones de transformers el processor de Qwen no carga offline.) Es un trabajo en segundo
plano, uno a la vez en todo el servidor:
  1. se niega si hay otros trabajos (episodios, lotes de voces, cola de ComfyUI u otro entrenamiento);
  2. toma el gpu_lock del servidor y lo guarda hasta el final; mientras tanto las rutas que usan la GPU responden 503;
  3. descarga el TTS, libera y PARA ComfyUI (anota su linea de comandos), y lanza ai-toolkit;
  4. al terminar (o al pararlo) vuelve a arrancar ComfyUI como estaba y suelta el gpu_lock.
scripts/studio_server.ps1 lo ve en GET /api/studio/loras/trabajo, asi que `reiniciar` se niega mientras entrena.

Generar: hardlink del LoRA a <COMFYUI_DIR>/models/loras/_studio/<proyecto>/ y el workflow de /image con un
LoraLoaderModelOnly entre el UNETLoader y el CFGGuider.

Rutas (todas bajo /api/studio, misma autenticacion que el resto de la web):
  GET    /loras/trabajo                              el entrenamiento en marcha (global)
  GET    /projects/{pid}/loras                       LoRAs del proyecto + trabajo + si ai-toolkit esta instalado
  GET    /projects/{pid}/loras/fuentes               imagenes elegibles: personajes del proyecto e <local_dir>/imagenes
  POST   /projects/{pid}/loras                       crear: {nombre, trigger, imagenes:[{fuente, archivo, descripcion}],
                                                     ajustes, entrenar}
  GET    /projects/{pid}/loras/{nombre}              ficha: dataset, checkpoints, muestras y pruebas
  PATCH  /projects/{pid}/loras/{nombre}              cambiar trigger, descripciones o ajustes
  DELETE /projects/{pid}/loras/{nombre}              borrar el LoRA (no mientras entrena)
  POST   /projects/{pid}/loras/{nombre}/entrenar     lanzar el entrenamiento {ajustes?, continuar?}
  POST   /projects/{pid}/loras/{nombre}/parar        pararlo (los checkpoints ya guardados se quedan)
  GET    /projects/{pid}/loras/{nombre}/registro     ultimas lineas del registro de ai-toolkit
  POST   /projects/{pid}/loras/{nombre}/generar      probar: {prompt, fuerza, ancho, alto, semilla, checkpoint, cfg}
"""

from __future__ import annotations

import hashlib
import json
import os
import re
import shutil
import subprocess
import threading
import time
import urllib.request
import uuid
from pathlib import Path
from typing import Any, Callable, Dict, List, Optional, Tuple

from fastapi import APIRouter, Header, HTTPException, Query, Request
from fastapi.responses import JSONResponse
from pydantic import BaseModel

import studio_paths as paths
import studio_web_api as web
from studio_env import env_value
from studio_models import MODEL_FILES

AITK_ROOT = paths.AI_TOOLKIT_DIR
AITK_PY = next((AITK_ROOT / rel for rel in ("venv/Scripts/python.exe", ".venv/Scripts/python.exe", "venv/bin/python", ".venv/bin/python")
                if (AITK_ROOT / rel).exists()), AITK_ROOT / ("venv/Scripts/python.exe" if os.name == "nt" else "venv/bin/python"))
MODELS_PATH = Path(env_value("AITK_MODELS_PATH") or paths.MODELS_DIR)
HF_HOME = Path(os.getenv("HF_HOME") or paths.HF_HOME)
DIT_FILE = MODELS_PATH / "diffusion_models" / MODEL_FILES["IMAGE_MODEL"]
TE_FILE = MODELS_PATH / "text_encoders" / MODEL_FILES["IMAGE_TEXT_ENCODER"]
VAE_FILE = MODELS_PATH / "vae" / MODEL_FILES["IMAGE_VAE"]
AITK_GUARD = Path(__file__).resolve().parent / "scripts" / "lora_aitk_guard.py"   # run.py con un guardia de descargas
ADAPTER_REPO = "ostris/qwen_image_2_turbo_training_adapter"
ADAPTER_FILE = "qwen_image_2_turbo_training_adapter_v1.safetensors"
CONFIG_REPO = "Qwen/Qwen-Image-2.1"

COMFY_URL = paths.COMFY_URL
COMFY_LORAS = paths.COMFY_DIR / "models" / "loras" / "_studio"
COMFY_OUTPUT = paths.COMFY_OUTPUT

LORAS_SUBDIR = "loras"
IMAGES_SUBDIR = "imagenes"
IMG_EXT = (".png", ".jpg", ".jpeg", ".webp")
MAX_SIDE = 1024
MAX_IMAGES = 80
CREATE_NO_WINDOW = 0x08000000 if os.name == "nt" else 0
NEG_DEFAULT = "low quality, blurry, text, watermark, deformed limbs, extra fingers"
TURBO_SIGMAS = "1.0, 0.978453, 0.95418, 0.926626, 0.89508, 0.845148, 0.704534, 0.414568, 0"
RESERVADOS = {"fuentes", "trabajo", "_studio"}

DEFAULT_AJUSTES: Dict[str, Any] = {
    "pasos": 1500,            # 1000-2500 para un personaje
    "resolucion": [512],      # [512], [512, 768] o [768]: en 16 GB, 1024 es lento y puede dar OOM
    "rango": 16,              # linear = linear_alpha
    "lr": 1e-4,
    "guardar_cada": 250,      # checkpoint (y muestras) cada N pasos
    "muestras": True,         # que ai-toolkit genere imagenes de muestra en cada checkpoint
    "descarga_capas": 0.3,    # parte del DiT que vive en la RAM (layer_offloading_transformer_percent); subir si da OOM
}

# Rutas que usan la GPU: mientras entrena un LoRA responden 503 en vez de quedarse esperando el gpu_lock una hora.
_GPU_POST = re.compile(
    r"^/(tts|image|video|free)$"
    r"|^/api/studio/(benchmark/run|chat|gpu-mode|free-vram)$"
    r"|^/api/studio/projects/[^/]+/(batch-produce|characters/[^/]+/(ensure|regenerate)|modeling/generate"
    r"|voices/design|cast/[^/]+/sample|lines|clips|loras/[^/]+/(generar|entrenar)|pruebas/video)$"
)

_RX_STEP = re.compile(r"(\d+)/(\d+) \[(\d+:\d{2}(?::\d{2})?)<(\d+:\d{2}(?::\d{2})?|\?)")
_RX_LOSS = re.compile(r"loss: ([0-9.]+(?:e[-+]?\d+)?)")
_RX_SAMPLE = re.compile(r"__(\d{9})_(\d+)\.(?:jpg|jpeg|png|webp)$", re.I)
_RX_CKPT = re.compile(r"_(\d{9})\.safetensors$")
_FASES = (  # (texto del registro, fase) en el orden en que salen
    ("Loading transformer", "cargando el modelo"),
    ("Loading assistant LoRA", "cargando el adaptador Turbo"),
    ("Loading text encoder", "cargando el codificador de texto"),
    ("Loading VAE", "cargando el VAE"),
    ("Caching latents", "preparando las imágenes"),
    ("caching latents", "preparando las imágenes"),
    ("text embeddings", "preparando las descripciones"),
    ("Generating baseline samples", "generando muestras"),
    ("Generating Images", "generando muestras"),
    ("Generating Samples", "generando muestras"),
    ("Saving at step", "guardando"),
    ("Saved checkpoint", "guardando"),
)


# --------------------------------------------------------------------------------------------- utilidades
def _now() -> str:
    return time.strftime("%Y-%m-%d %H:%M:%S")


def _read_json(p: Path, default: Any) -> Any:
    try:
        return json.loads(p.read_text(encoding="utf-8"))
    except Exception:
        return default


def _write_json(p: Path, data: Any) -> None:
    p.parent.mkdir(parents=True, exist_ok=True)
    tmp = p.with_suffix(p.suffix + ".tmp")
    tmp.write_text(json.dumps(data, ensure_ascii=False, indent=2), encoding="utf-8")
    os.replace(tmp, p)


def slug(s: str, maxlen: int = 40) -> str:
    import unicodedata
    s = unicodedata.normalize("NFKD", (s or "").lower().strip())
    s = "".join(c for c in s if not unicodedata.combining(c))
    return re.sub(r"[^a-z0-9]+", "_", s).strip("_")[:maxlen].strip("_")


def _check_nombre(nombre: str) -> str:
    n = slug(nombre)
    if not n or n in RESERVADOS or n.startswith("_"):
        raise HTTPException(status_code=400, detail="Nombre de LoRA no valido: usa letras, numeros y _")
    return n


def _check_trigger(trigger: str) -> str:
    t = (trigger or "").strip()
    if not re.fullmatch(r"[A-Za-z][A-Za-z0-9_]{2,31}", t):
        raise HTTPException(status_code=400, detail="La palabra de activacion debe ser una sola palabra rara de 3-32 letras o numeros (p. ej. ohwxchar)")
    return t


def _hms(s: str) -> int:
    if not s or s == "?":
        return 0
    parts = [int(x) for x in s.split(":")]
    sec = 0
    for x in parts:
        sec = sec * 60 + x
    return sec


def _vram_used_mb() -> int:
    try:
        out = subprocess.check_output(
            ["nvidia-smi", "--query-gpu=memory.used", "--format=csv,noheader,nounits"],
            timeout=4, creationflags=CREATE_NO_WINDOW,
        ).decode("utf-8", "ignore").strip().splitlines()[0]
        return int(float(out))
    except Exception:
        return 0


def _clean_ajustes(a: Optional[Dict[str, Any]], base: Optional[Dict[str, Any]] = None) -> Dict[str, Any]:
    out = dict(base or DEFAULT_AJUSTES)
    a = a or {}
    if a.get("pasos") is not None:
        out["pasos"] = max(10, min(6000, int(a["pasos"])))
    if a.get("resolucion") is not None:
        r = a["resolucion"]
        r = [r] if isinstance(r, (int, float, str)) else list(r)
        res = sorted({int(x) for x in r if int(x) in (512, 640, 768, 1024)})
        out["resolucion"] = res or [512]
    if a.get("rango") is not None:
        out["rango"] = int(a["rango"]) if int(a["rango"]) in (4, 8, 16, 32, 64) else 16
    if a.get("lr") is not None:
        out["lr"] = max(1e-6, min(1e-3, float(a["lr"])))
    if a.get("guardar_cada") is not None:
        out["guardar_cada"] = max(10, min(2000, int(a["guardar_cada"])))
    if a.get("muestras") is not None:
        out["muestras"] = bool(a["muestras"])
    if a.get("descarga_capas") is not None:
        out["descarga_capas"] = max(0.0, min(1.0, float(a["descarga_capas"])))
    return out


# --------------------------------------------------------------------------------------------- instalacion
def _adapter_path() -> Optional[Path]:
    base = HF_HOME / "hub" / f"models--{ADAPTER_REPO.replace('/', '--')}" / "snapshots"
    found = sorted(base.glob(f"*/{ADAPTER_FILE}")) if base.exists() else []
    return found[0] if found else None


def _configs_cached() -> bool:
    base = HF_HOME / "hub" / f"models--{CONFIG_REPO.replace('/', '--')}" / "snapshots"
    return base.exists() and any(base.glob("*/transformer/config.json")) and any(base.glob("*/processor/*"))


def _aitk_commit() -> str:
    head = AITK_ROOT / ".git" / "HEAD"
    try:
        h = head.read_text(encoding="utf-8").strip()
        if h.startswith("ref:"):
            ref = AITK_ROOT / ".git" / h[4:].strip()
            h = ref.read_text(encoding="utf-8").strip() if ref.exists() else h
        return h[:12]
    except Exception:
        return ""


def install_status() -> Dict[str, Any]:
    faltan = []
    if not AITK_PY.exists():
        faltan.append(f"el venv de ai-toolkit ({AITK_PY})")
    for f in (DIT_FILE, TE_FILE, VAE_FILE):
        if not f.exists():
            faltan.append(str(f))
    if not _adapter_path():
        faltan.append(f"el adaptador Turbo ({ADAPTER_REPO}) en {HF_HOME}")
    if not _configs_cached():
        faltan.append(f"los configs de {CONFIG_REPO} en {HF_HOME}")
    return {"ok": not faltan, "faltan": faltan, "ai_toolkit": str(AITK_ROOT), "commit": _aitk_commit(),
            "modelo_base": DIT_FILE.name}


# --------------------------------------------------------------------------------------------- ComfyUI
def _comfy_get(path: str, timeout: float = 3.0) -> Any:
    with urllib.request.urlopen(f"{COMFY_URL}{path}", timeout=timeout) as r:
        return json.loads(r.read().decode("utf-8"))


def _comfy_online() -> bool:
    try:
        _comfy_get("/queue", 2.0)
        return True
    except Exception:
        return False


def _comfy_queue() -> Optional[Tuple[int, int]]:
    try:
        q = _comfy_get("/queue", 2.0)
        return len(q.get("queue_running", [])), len(q.get("queue_pending", []))
    except Exception:
        return None


def _comfy_procs() -> List[Any]:
    import psutil
    out = []
    for p in psutil.process_iter(["pid", "name", "cmdline"]):
        try:
            if not (p.info.get("name") or "").lower().startswith("python"):
                continue
            cmd = " ".join(p.info.get("cmdline") or [])
            if "ComfyUI" in cmd and "main.py" in cmd:
                out.append(p)
        except Exception:
            pass
    return out


def _parar_comfy() -> List[Dict[str, Any]]:
    """Para ComfyUI (todas sus instancias) y devuelve como estaba lanzado para volver a arrancarlo igual."""
    procs = _comfy_procs()
    pids = {p.pid for p in procs}
    antes = []
    for p in procs:
        try:
            if p.ppid() in pids:
                continue  # el interprete real que cuelga del lanzador del venv: basta con el de arriba
            antes.append({"cmdline": p.cmdline(), "cwd": p.cwd()})
        except Exception:
            pass
    for p in procs:
        try:
            p.terminate()
        except Exception:
            pass
    for p in procs:
        try:
            p.wait(timeout=10)
        except Exception:
            try:
                p.kill()
            except Exception:
                pass
    return antes


def _arrancar_comfy(antes: List[Dict[str, Any]]) -> bool:
    if not antes or _comfy_online():
        return True
    env = os.environ.copy()
    env["PYTORCH_CUDA_ALLOC_CONF"] = "expandable_segments:True"
    for a in antes[:1]:
        try:
            subprocess.Popen(a["cmdline"], cwd=a.get("cwd") or str(paths.COMFY_DIR), env=env, creationflags=CREATE_NO_WINDOW,
                             stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, stdin=subprocess.DEVNULL)
        except Exception:
            return False
    for _ in range(45):
        time.sleep(2)
        if _comfy_online():
            return True
    return False


def _comfy_lora_name(project_id: str, filename: str) -> Optional[str]:
    """El nombre exacto con el que ComfyUI lista el LoRA (en Windows usa barras invertidas)."""
    want = f"_studio/{project_id}/{filename}".lower()
    for _ in range(6):
        try:
            info = _comfy_get("/object_info/LoraLoaderModelOnly", 10.0)
            names = info["LoraLoaderModelOnly"]["input"]["required"]["lora_name"][0]
            for n in names:
                if str(n).replace("\\", "/").lower() == want:
                    return n
        except Exception:
            pass
        time.sleep(1.5)
    return None


def _enlazar_comfy(project_id: str, src: Path, filename: str) -> Path:
    """Hardlink (sin copiar bytes si esta en el mismo disco) en <COMFYUI_DIR>/models/loras/_studio/<proyecto>/. Si no, copia."""
    d = COMFY_LORAS / project_id
    d.mkdir(parents=True, exist_ok=True)
    dst = d / filename
    if dst.exists():
        try:
            if os.path.samefile(dst, src):
                return dst
        except Exception:
            pass
        try:
            dst.unlink()
        except Exception:
            dst = d / f"{Path(filename).stem}_{uuid.uuid4().hex[:6]}.safetensors"
    try:
        os.link(src, dst)
    except OSError:
        shutil.copy2(src, dst)
    return dst


# --------------------------------------------------------------------------------------------- carpetas y meta
def _loras_root(proj: Dict[str, Any]) -> Path:
    return Path(proj["local_dir"]) / LORAS_SUBDIR


def _lora_dir(proj: Dict[str, Any], nombre: str) -> Path:
    return _loras_root(proj) / _check_nombre(nombre)


def _meta(d: Path) -> Optional[Dict[str, Any]]:
    m = _read_json(d / "meta.json", None)
    return m if isinstance(m, dict) else None


def _save_meta(d: Path, m: Dict[str, Any]) -> None:
    m["actualizado"] = _now()
    _write_json(d / "meta.json", m)


def _job_name(nombre: str, version: int) -> str:
    return f"{nombre}_v{version}"


def _save_root(d: Path, nombre: str, version: int) -> Path:
    return d / "entrenamiento" / _job_name(nombre, version)


def _checkpoints(d: Path, nombre: str, version: int) -> List[Dict[str, Any]]:
    root = _save_root(d, nombre, version)
    out = []
    if root.exists():
        for f in root.glob(f"{_job_name(nombre, version)}_*.safetensors"):
            m = _RX_CKPT.search(f.name)
            if m:
                out.append({"archivo": f.name, "paso": int(m.group(1)), "mb": round(f.stat().st_size / 1048576, 1)})
    out.sort(key=lambda c: c["paso"])
    return out


def _muestras(d: Path, nombre: str, version: int, token: str, limite: int = 12) -> List[Dict[str, Any]]:
    sdir = _save_root(d, nombre, version) / "samples"
    out = []
    if sdir.exists():
        for f in sdir.iterdir():
            m = _RX_SAMPLE.search(f.name)
            if m and f.is_file():
                out.append({"paso": int(m.group(1)), "indice": int(m.group(2)), "url": web._media_url(f, token), "_t": f.stat().st_mtime})
    out.sort(key=lambda s: (s["paso"], s["indice"]))
    out = out[-limite:]
    for s in out:
        s.pop("_t", None)
    return out


def _estado(d: Path, m: Dict[str, Any]) -> str:
    st = _trabajo.state
    if st.get("running") and st.get("dir") == str(d):
        return "entrenando"
    e = m.get("estado") or "nuevo"
    if e == "entrenando":
        return "interrumpido"
    return e


def _lora_out(proj: Dict[str, Any], d: Path, m: Dict[str, Any], token: str, detalle: bool = False) -> Dict[str, Any]:
    nombre = d.name
    archivo = m.get("archivo") or ""
    f = d / archivo if archivo else None
    ds = m.get("dataset") or []
    portada = None
    pruebas = m.get("pruebas") or []
    imgdir = Path(proj["local_dir"]) / IMAGES_SUBDIR
    if pruebas:
        portada = web._media_url(imgdir / pruebas[0]["archivo"], token)
    if not portada and ds:
        portada = web._media_url(d / "dataset" / ds[0]["archivo"], token)
    version = int(m.get("version") or 0)
    out = {
        "nombre": nombre, "trigger": m.get("trigger", ""), "estado": _estado(d, m), "creado": m.get("creado", ""),
        "actualizado": m.get("actualizado", ""), "imagenes": len(ds), "ajustes": m.get("ajustes") or DEFAULT_AJUSTES,
        "version": version, "archivo": archivo if f and f.exists() else None,
        "mb": round(f.stat().st_size / 1048576, 1) if f and f.exists() else None,
        "portada_url": portada, "personaje": m.get("personaje", ""),
        "ultimo_entrenamiento": (m.get("entrenamientos") or [None])[-1],
        "checkpoints": _checkpoints(d, nombre, version) if version else [],
        "pruebas_n": len(pruebas),
    }
    if detalle:
        out["dataset"] = [{**x, "url": web._media_url(d / "dataset" / x["archivo"], token)} for x in ds]
        out["muestras"] = _muestras(d, nombre, version, token) if version else []
        out["pruebas"] = [{**p, "url": web._media_url(imgdir / p["archivo"], token)} for p in pruebas[:24]]
        out["entrenamientos"] = m.get("entrenamientos") or []
        out["dir"] = str(d)
    return out


# --------------------------------------------------------------------------------------------- fuentes y dataset
def _sugerencia(stem: str, cslug: str) -> str:
    """Descripcion de partida a partir del nombre del archivo: lo que cambia (pose, accion), no el personaje."""
    drop = {cslug.lower(), "master", "variant", "variante", "final", "img", "image", "ref", "lamina"}
    words = []
    for t in re.split(r"[_\-\s.]+", stem.lower()):
        if not t or t.isdigit() or t in drop or re.fullmatch(r"v\d+|\d{6,}|\d+x\d+", t):
            continue
        words.append(t)
    return " ".join(words)


def _imagenes_de(base: Path, cslug: str, token: str) -> List[Dict[str, Any]]:
    from PIL import Image
    out, vistos = [], {}
    if not base.exists():
        return out
    for f in sorted(base.iterdir(), key=lambda p: (0 if p.name.startswith("master.") else 1, p.name.lower())):
        if not f.is_file() or f.suffix.lower() not in IMG_EXT:
            continue
        try:
            with Image.open(f) as im:
                w, h = im.size
        except Exception:
            continue
        h1 = hashlib.sha1(f.read_bytes()).hexdigest()
        low = f.name.lower()
        out.append({
            "archivo": f.name, "url": web._media_url(f, token), "ancho": w, "alto": h,
            "sugerencia": _sugerencia(f.stem, cslug), "master": f.name.startswith("master."),
            "mosaico": any(k in low for k in ("mosaico", "grid", "sheet", "turnaround", "collage")),
            "duplicada_de": vistos.get(h1, ""),
        })
        vistos.setdefault(h1, f.name)
    return out


def _fuentes(proj: Dict[str, Any], token: str) -> List[Dict[str, Any]]:
    grupos = []
    cdir = Path(proj.get("characters_dir") or "")
    if cdir.exists():
        for d in sorted(cdir.iterdir(), key=lambda p: p.name.lower()):
            if d.is_dir() and not d.name.startswith((".", "_")):
                imgs = _imagenes_de(d, d.name, token)
                if imgs:
                    grupos.append({"fuente": f"personaje:{d.name}", "tipo": "personaje", "nombre": d.name.capitalize(),
                                   "personaje": d.name, "imagenes": imgs})
    idir = Path(proj["local_dir"]) / IMAGES_SUBDIR
    imgs = _imagenes_de(idir, "", token)
    if imgs:
        grupos.append({"fuente": "imagenes", "tipo": "imagenes", "nombre": "Imágenes del proyecto", "personaje": "", "imagenes": imgs})
    return grupos


def _resolver_fuente(proj: Dict[str, Any], fuente: str, archivo: str) -> Path:
    archivo = Path(archivo or "").name
    if fuente.startswith("personaje:"):
        cslug = fuente.split(":", 1)[1]
        if not re.fullmatch(r"[A-Za-z0-9_\-]+", cslug):
            raise HTTPException(status_code=400, detail=f"Personaje no valido: {cslug}")
        base = Path(proj["characters_dir"]) / cslug
    elif fuente == "imagenes":
        base = Path(proj["local_dir"]) / IMAGES_SUBDIR
    else:
        raise HTTPException(status_code=400, detail=f"Fuente no valida: {fuente}")
    p = (base / archivo).resolve()
    if p.parent != base.resolve() or not p.is_file() or p.suffix.lower() not in IMG_EXT:
        raise HTTPException(status_code=404, detail=f"Imagen no encontrada: {fuente}/{archivo}")
    return p


def _caption(trigger: str, desc: str) -> str:
    desc = (desc or "").strip().strip(",").strip()
    if desc.lower().startswith(trigger.lower()):
        desc = desc[len(trigger):].lstrip(" ,")
    return f"{trigger}, {desc}" if desc else trigger


def _escribir_dataset(ds_dir: Path, items: List[Tuple[Path, str, str]], trigger: str) -> List[Dict[str, Any]]:
    """Copia las imagenes elegidas (RGB, lado maximo 1024, PNG) con su .txt. El original no se toca."""
    from PIL import Image, ImageOps
    if ds_dir.exists():
        shutil.rmtree(ds_dir)
    ds_dir.mkdir(parents=True)
    out = []
    for i, (src, desc, origen) in enumerate(items, 1):
        stem = f"{i:03d}_{slug(src.stem, 40) or 'img'}"
        with Image.open(src) as im0:
            im = ImageOps.exif_transpose(im0)
            if im.mode in ("RGBA", "LA", "P"):
                rgba = im.convert("RGBA")
                bg = Image.new("RGB", rgba.size, (255, 255, 255))
                bg.paste(rgba, mask=rgba.split()[-1])
                im = bg
            else:
                im = im.convert("RGB")
            w, h = im.size
            k = MAX_SIDE / float(max(w, h))
            if k < 1:
                im = im.resize((max(1, round(w * k)), max(1, round(h * k))), Image.LANCZOS)
            im.save(ds_dir / f"{stem}.png")
            size = im.size
        (ds_dir / f"{stem}.txt").write_text(_caption(trigger, desc), encoding="utf-8")
        out.append({"archivo": f"{stem}.png", "origen": origen, "descripcion": (desc or "").strip(), "ancho": size[0], "alto": size[1]})
    return out


def _reescribir_captions(d: Path, m: Dict[str, Any]) -> None:
    for x in m.get("dataset") or []:
        p = d / "dataset" / x["archivo"]
        if p.exists():
            p.with_suffix(".txt").write_text(_caption(m["trigger"], x.get("descripcion", "")), encoding="utf-8")


# --------------------------------------------------------------------------------------------- entrenamiento
class _Trabajo:
    def __init__(self) -> None:
        self.lock = threading.Lock()
        self.state: Dict[str, Any] = {"running": False}
        self.proc: Optional[subprocess.Popen] = None
        self.stop = threading.Event()


_trabajo = _Trabajo()


class _Parado(Exception):
    pass


def _procesos_entrenador() -> List[Any]:
    """Procesos de ai-toolkit vivos (incluidos los que quedaran huerfanos si el servidor se reinicio con -Forzar)."""
    import psutil
    root = str(AITK_ROOT).lower()
    out = []
    for p in psutil.process_iter(["pid", "name", "cmdline"]):
        try:
            if not (p.info.get("name") or "").lower().startswith("python"):
                continue
            cmd = " ".join(p.info.get("cmdline") or []).lower()
            if AITK_GUARD.name in cmd or ("run.py" in cmd and (root in cmd or ("\\loras\\" in cmd and "entrenamiento" in cmd))):
                out.append(p)
        except Exception:
            pass
    return out


def _matar_arbol(pid: int) -> None:
    import psutil
    try:
        parent = psutil.Process(pid)
        procs = parent.children(recursive=True) + [parent]
    except Exception:
        return
    for p in procs:
        try:
            p.terminate()
        except Exception:
            pass
    _, vivos = psutil.wait_procs(procs, timeout=15)
    for p in vivos:
        try:
            p.kill()
        except Exception:
            pass


def _otros_trabajos() -> List[str]:
    why = []
    try:
        j = web.eng.get_job_status()
        if j.get("running"):
            why.append(f"produccion de episodios (etapa '{j.get('stage')}')")
    except Exception:
        pass
    try:
        import studio_voices
        for pid, job in list(studio_voices._jobs.items()):
            if job.state.get("running"):
                why.append(f"lote de voces en '{pid}'")
    except Exception:
        pass
    q = _comfy_queue()
    if q and (q[0] or q[1]):
        why.append(f"ComfyUI tiene {q[0]} trabajo(s) en marcha y {q[1]} en cola")
    vivos = _procesos_entrenador()
    if vivos:
        why.append(f"ya hay un proceso de ai-toolkit en marcha (PID {', '.join(str(p.pid) for p in vivos)})")
    return why


def _tail(path: Path, nbytes: int = 96 * 1024) -> str:
    try:
        with open(path, "rb") as f:
            f.seek(0, os.SEEK_END)
            size = f.tell()
            f.seek(max(0, size - nbytes))
            return f.read().decode("utf-8", "replace")
    except Exception:
        return ""


def _log_lines(text: str) -> List[str]:
    """Lineas del registro; de cada linea con retornos de carro (la barra de tqdm) se queda la ultima version."""
    out = []
    for ln in text.replace("\r\n", "\n").split("\n"):
        segs = [s for s in ln.split("\r") if s.strip()]
        if segs:
            out.append(segs[-1].rstrip())
    return out


def _leer_progreso(st: Dict[str, Any], log_path: Path) -> None:
    text = _tail(log_path)
    if not text:
        return
    segs = [s for s in re.split(r"[\r\n]+", text) if s.strip()]
    for s in reversed(segs):
        m = _RX_STEP.search(s)
        if m and int(m.group(2)) == int(st.get("pasos") or 0):
            st["paso"] = int(m.group(1))
            st["transcurrido"] = m.group(3)
            st["restante_seg"] = _hms(m.group(4))
            lm = _RX_LOSS.search(s)
            if lm:
                st["perdida"] = float(lm.group(1))
            break
    fase = None
    for s in reversed(segs[-60:]):
        if _RX_STEP.search(s):
            fase = "entrenando"
            break
        hit = next((f for k, f in _FASES if k in s), None)
        if hit:
            fase = hit
            break
    if fase:
        st["fase"] = fase


def _msg_ocupada() -> str:
    st = _trabajo.state
    paso = f"paso {st.get('paso', 0)}/{st.get('pasos', 0)}"
    rest = st.get("restante_seg") or 0
    eta = f", quedan ~{max(1, round(rest / 60))} min" if rest else ""
    return (f"GPU ocupada entrenando el LoRA '{st.get('nombre')}' del proyecto '{st.get('proyecto')}' ({st.get('fase')}, "
            f"{paso}{eta}). Vuelve a intentarlo al terminar o paralo desde Estudio > LoRAs.")


def _env_entrenador() -> Dict[str, str]:
    env = os.environ.copy()
    for k in ("STUDIO_PORT", "STUDIO_WEB_DIST", "STUDIO_NO_DAEMONS", "AI_STUDIO_API_KEY", "HF_HUB_OFFLINE", "TRANSFORMERS_OFFLINE"):
        env.pop(k, None)
    env.update({
        "MODELS_PATH": str(MODELS_PATH),
        "HF_HOME": str(HF_HOME),
        # Con red (el processor de Qwen no carga offline con transformers 5.5.3), pero lora_aitk_guard.py rechaza
        # cualquier descarga de mas de 50 MB: solo configs, nunca modelos
        "AISTUDIO_HF_MAX_MB": "50",
        "HF_HUB_DISABLE_TELEMETRY": "1",
        "PYTORCH_CUDA_ALLOC_CONF": "backend:native,expandable_segments:True",
        "PYTHONUNBUFFERED": "1",
        "PYTHONIOENCODING": "utf-8",
        "NO_ALBUMENTATIONS_UPDATE": "1",
    })
    return env


def _config(d: Path, nombre: str, version: int, trigger: str, a: Dict[str, Any], prompts: List[str]) -> Dict[str, Any]:
    adapter = _adapter_path()
    res = list(a["resolucion"])
    sample_side = 768 if max(res) >= 768 else 512
    return {
        "job": "extension",
        "config": {
            "name": _job_name(nombre, version),
            "process": [{
                "type": "sd_trainer",
                "training_folder": str(d / "entrenamiento"),
                "device": "cuda:0",
                "trigger_word": trigger,
                "network": {"type": "lora", "linear": a["rango"], "linear_alpha": a["rango"]},
                "save": {"dtype": "bf16", "save_every": a["guardar_cada"], "max_step_saves_to_keep": 8},
                "datasets": [{
                    "folder_path": str(d / "dataset"),
                    "caption_ext": "txt",
                    "caption_dropout_rate": 0.05,
                    "shuffle_tokens": False,
                    "cache_latents_to_disk": True,
                    "resolution": res,
                }],
                "train": {
                    "batch_size": 1,
                    "steps": a["pasos"],
                    "gradient_accumulation": 1,
                    "train_unet": True,
                    "train_text_encoder": False,
                    "gradient_checkpointing": True,
                    "noise_scheduler": "flowmatch",
                    "timestep_type": "shift",
                    "optimizer": "adamw8bit",
                    "lr": a["lr"],
                    "dtype": "bf16",
                    "cache_text_embeddings": True,
                    "unload_text_encoder": False,
                    "skip_first_sample": True,
                    "disable_sampling": not a["muestras"],
                },
                "model": {
                    "arch": "qwen_image_2",
                    "name_or_path": str(DIT_FILE),       # el archivo local: el perfil de la UI lo bajaria de Hugging Face
                    "assistant_lora_path": str(adapter) if adapter else f"{ADAPTER_REPO}/{ADAPTER_FILE}",
                    "model_kwargs": {"turbo": True, "rgba": False},
                    "quantize": True,
                    "qtype": "convrot8",
                    "quantize_te": True,
                    "qtype_te": "convrot8",
                    "low_vram": True,
                    "layer_offloading": True,
                    "layer_offloading_text_encoder_percent": 1.0,
                    "layer_offloading_transformer_percent": a["descarga_capas"],
                },
                "sample": {
                    "sampler": "flowmatch",
                    "sample_every": a["guardar_cada"],
                    "width": sample_side,
                    "height": sample_side,
                    "prompts": prompts,
                    "neg": "",
                    "seed": 42,
                    "walk_seed": True,
                    "guidance_scale": 1.0,
                    "sample_steps": 8,
                },
            }],
        },
        "meta": {"name": "[name]", "version": "1.0", "ai_studio": {"proyecto_dir": str(d.parent.parent), "lora": nombre}},
    }


def _publicar(d: Path, nombre: str, version: int) -> Optional[Path]:
    """El LoRA final (o el ultimo checkpoint) pasa a <lora>\\<nombre>_vN.safetensors (hardlink, o copia)."""
    root = _save_root(d, nombre, version)
    src = root / f"{_job_name(nombre, version)}.safetensors"
    if not src.exists():
        ck = _checkpoints(d, nombre, version)
        if not ck:
            return None
        src = root / ck[-1]["archivo"]
    dst = d / f"{_job_name(nombre, version)}.safetensors"
    if dst.exists():
        dst.unlink()
    try:
        os.link(src, dst)
    except OSError:
        shutil.copy2(src, dst)
    return dst


def _run(proj: Dict[str, Any], d: Path, version: int, cfg_path: Path, gpu_lock: threading.Lock,
         unload_tts: Callable[[], None], free_comfy: Callable[[], None]) -> None:
    st = _trabajo.state
    nombre = d.name
    log_path = d / "entrenamiento" / "train.log"
    comfy_antes: List[Dict[str, Any]] = []
    t0 = time.time()
    resultado, error = "error", ""
    try:
        st.update(fase="liberando la GPU", mensaje="Descargando el TTS y parando ComfyUI")
        try:
            unload_tts()
        except Exception as e:
            st.setdefault("avisos", []).append(f"No se pudo descargar el TTS: {e}")
        try:
            free_comfy()
        except Exception:
            pass
        comfy_antes = _parar_comfy()
        st["comfy_parado"] = bool(comfy_antes)
        time.sleep(3)
        if _trabajo.stop.is_set():
            raise _Parado()
        st["vram_base_mb"] = _vram_used_mb()
        st["vram_pico_mb"] = st["vram_base_mb"]
        log_path.parent.mkdir(parents=True, exist_ok=True)
        with open(log_path, "ab") as logf:
            logf.write(f"\n===== AI Studio {_now()}: {nombre} v{version} ({cfg_path.name}) =====\n".encode("utf-8"))
            logf.flush()
            proc = subprocess.Popen([str(AITK_PY), str(AITK_GUARD), str(cfg_path)], cwd=str(AITK_ROOT), env=_env_entrenador(),
                                    stdout=logf, stderr=subprocess.STDOUT, stdin=subprocess.DEVNULL,
                                    creationflags=CREATE_NO_WINDOW)
            _trabajo.proc = proc
            st.update(pid=proc.pid, fase="cargando el modelo", mensaje="")
            t_meta = 0.0
            while proc.poll() is None:
                time.sleep(2)
                _leer_progreso(st, log_path)
                v = _vram_used_mb()
                if v:
                    st["vram_pico_mb"] = max(st.get("vram_pico_mb") or 0, v)
                    st["vram_mb"] = v
                st["segundos"] = int(time.time() - t0)
                if _trabajo.stop.is_set():
                    st["fase"] = "parando"
                    _matar_arbol(proc.pid)
                    break
                if time.time() - t_meta > 20:
                    _write_json(d / "entrenamiento" / "estado.json", st)
                    t_meta = time.time()
            rc = proc.wait()
        _leer_progreso(st, log_path)
        if _trabajo.stop.is_set():
            raise _Parado()
        if rc != 0:
            lineas = [ln.strip() for ln in _log_lines(_tail(log_path, 32768)) if ln.strip()]
            exc = [ln for ln in lineas if re.match(r"^[A-Za-z_.]*(Error|Exception)\b", ln) or ln.startswith("Error running job")]
            detalle = exc[-1] if exc else " | ".join(lineas[-3:])
            raise RuntimeError(f"ai-toolkit termino con el codigo {rc}: {detalle[:600]} (mira el registro)")
        st["fase"] = "guardando"
        final = _publicar(d, nombre, version)
        if not final:
            raise RuntimeError("ai-toolkit termino pero no dejo ningun archivo .safetensors")
        st["archivo"] = final.name
        resultado = "listo"
    except _Parado:
        resultado = "parado"
    except Exception as e:
        error = str(e)[:800]
        resultado = "error"
    finally:
        _trabajo.proc = None
        if comfy_antes:
            st["fase"] = "reanudando ComfyUI"
            if not _arrancar_comfy(comfy_antes):
                st.setdefault("avisos", []).append("ComfyUI no volvio a arrancar: arrancalo desde el panel")
        try:
            gpu_lock.release()
        except RuntimeError:
            pass
        seg = int(time.time() - t0)
        st.update(running=False, fase=resultado, fin=_now(), segundos=seg, resultado=resultado, error=error)
        try:
            m = _meta(d) or {}
            reg = {"version": version, "inicio": st.get("inicio"), "fin": st["fin"], "segundos": seg,
                   "pasos": st.get("pasos"), "pasos_hechos": st.get("paso", 0), "resolucion": st.get("resolucion"),
                   "vram_base_mb": st.get("vram_base_mb"), "vram_pico_mb": st.get("vram_pico_mb"),
                   "perdida": st.get("perdida"), "resultado": resultado, "error": error, "commit_ai_toolkit": _aitk_commit()}
            m.setdefault("entrenamientos", []).append(reg)
            m["estado"] = resultado
            if resultado == "listo":
                m["archivo"] = st.get("archivo")
                m["version_lista"] = version
            _save_meta(d, m)
            _write_json(d / "entrenamiento" / "estado.json", st)
        except Exception:
            pass


def _estado_trabajo() -> Dict[str, Any]:
    st = dict(_trabajo.state)
    st.pop("dir", None)
    if not st.get("running"):
        vivos = _procesos_entrenador()
        if vivos:  # huerfano: el servidor se reinicio mientras entrenaba
            st = {"running": True, "huerfano": True, "fase": "entrenando (proceso suelto)", "pids": [p.pid for p in vivos],
                  "nombre": "?", "proyecto": "?", "mensaje": "Hay un ai-toolkit en marcha que este servidor no lanzo; paralo o espera a que acabe."}
    return st


# --------------------------------------------------------------------------------------------- HTTP
class ImagenSel(BaseModel):
    fuente: str              # "personaje:<slug>" o "imagenes"
    archivo: str
    descripcion: str = ""    # lo que cambia en la imagen (pose, accion, fondo, encuadre); sin el personaje


class CrearReq(BaseModel):
    nombre: str
    trigger: str
    imagenes: List[ImagenSel]
    ajustes: Optional[Dict[str, Any]] = None
    entrenar: bool = False
    reemplazar: bool = False
    prompts_muestra: Optional[List[str]] = None


class PatchReq(BaseModel):
    trigger: Optional[str] = None
    descripciones: Optional[Dict[str, str]] = None   # {archivo del dataset: descripcion}
    ajustes: Optional[Dict[str, Any]] = None
    prompts_muestra: Optional[List[str]] = None


class EntrenarReq(BaseModel):
    ajustes: Optional[Dict[str, Any]] = None
    continuar: bool = False   # seguir el ultimo entrenamiento parado desde su ultimo checkpoint


class GenerarReq(BaseModel):
    prompt: str
    fuerza: float = 0.9          # 0 = sin LoRA (para comparar con la misma semilla)
    ancho: Optional[int] = None
    alto: Optional[int] = None
    semilla: int = 0
    checkpoint: str = ""         # "" = el LoRA de la ultima version lista; o un checkpoint del ultimo entrenamiento
    negativo: Optional[str] = None
    cfg: float = 4.0             # el mismo que usa /image en el estudio
    anadir_trigger: bool = True


def build_lora_router(gpu_lock: threading.Lock, unload_tts: Callable[[], None], free_comfy: Callable[[], None],
                      queue_comfy: Callable[[Dict[str, Any], int], Dict[str, Any]]) -> APIRouter:
    router = APIRouter(prefix="/api/studio", tags=["AI Studio LoRAs"])

    def token_of(x_api_key: Optional[str], key: Optional[str] = None) -> str:
        return (x_api_key or key or "").strip()

    def lora_or_404(proj: Dict[str, Any], nombre: str) -> Tuple[Path, Dict[str, Any]]:
        d = _lora_dir(proj, nombre)
        m = _meta(d)
        if not m:
            raise HTTPException(status_code=404, detail=f"LoRA '{nombre}' no encontrado en este proyecto")
        return d, m

    def prompts_por_defecto(trigger: str) -> List[str]:
        return [f"{trigger}, de cuerpo entero, fondo liso", f"{trigger} caminando por un bosque, ilustracion"]

    def lanzar(proj: Dict[str, Any], d: Path, m: Dict[str, Any], continuar: bool) -> Dict[str, Any]:
        st = install_status()
        if not st["ok"]:
            raise HTTPException(status_code=503, detail="ai-toolkit no esta listo: falta " + "; ".join(st["faltan"]))
        if not (m.get("dataset") or []):
            raise HTTPException(status_code=400, detail="El LoRA no tiene imagenes")
        with _trabajo.lock:
            if _trabajo.state.get("running"):
                raise HTTPException(status_code=409, detail=_msg_ocupada())
            why = _otros_trabajos()
            if why:
                raise HTTPException(status_code=409, detail="No entreno ahora: hay otros trabajos en marcha (" + "; ".join(why) + ")")
            if not gpu_lock.acquire(timeout=3):
                raise HTTPException(status_code=409, detail="La GPU esta ocupada ahora mismo (imagen, video o voz): prueba en un momento")
            try:
                ultimo = (m.get("entrenamientos") or [None])[-1]
                version = int(m.get("version") or 0)
                if not (continuar and ultimo and ultimo.get("resultado") in ("parado", "error") and version):
                    version += 1
                a = _clean_ajustes(None, m.get("ajustes"))
                prompts = m.get("prompts_muestra") or prompts_por_defecto(m["trigger"])
                cfg = _config(d, d.name, version, m["trigger"], a, prompts)
                cfg_path = d / "entrenamiento" / f"config_v{version}.json"
                _write_json(cfg_path, cfg)
                m["version"] = version
                m["estado"] = "entrenando"
                _save_meta(d, m)
            except Exception:
                gpu_lock.release()
                raise
            _trabajo.stop.clear()
            _trabajo.state = {
                "running": True, "proyecto": proj["id"], "nombre": d.name, "dir": str(d), "version": version,
                "fase": "preparando", "paso": 0, "pasos": a["pasos"], "resolucion": a["resolucion"], "perdida": None,
                "restante_seg": 0, "inicio": _now(), "fin": "", "segundos": 0, "vram_base_mb": 0, "vram_pico_mb": 0,
                "mensaje": "", "avisos": [], "continuar": continuar,
            }
        threading.Thread(target=_run, args=(proj, d, version, cfg_path, gpu_lock, unload_tts, free_comfy),
                         name=f"lora-{d.name}", daemon=True).start()
        return _estado_trabajo()

    @router.get("/loras/trabajo")
    def trabajo(x_api_key: Optional[str] = Header(default=None), key: Optional[str] = Query(default=None)):
        web._check_web_auth(x_api_key, key)
        return _estado_trabajo()

    @router.get("/projects/{project_id}/loras")
    def listar(project_id: str, x_api_key: Optional[str] = Header(default=None), key: Optional[str] = Query(default=None)):
        web._check_web_auth(x_api_key, key)
        token = token_of(x_api_key, key)
        proj = web.get_project(project_id)
        root = _loras_root(proj)
        out = []
        if root.exists():
            for d in sorted(root.iterdir(), key=lambda p: p.name):
                m = _meta(d) if d.is_dir() else None
                if m:
                    out.append(_lora_out(proj, d, m, token))
        out.sort(key=lambda x: x.get("actualizado") or "", reverse=True)
        return {"project_id": project_id, "dir": str(root), "loras": out, "trabajo": _estado_trabajo(),
                "instalacion": install_status(), "ajustes_por_defecto": DEFAULT_AJUSTES, "aspecto": proj.get("aspect", "9:16")}

    @router.get("/projects/{project_id}/loras/fuentes")
    def fuentes(project_id: str, x_api_key: Optional[str] = Header(default=None), key: Optional[str] = Query(default=None)):
        web._check_web_auth(x_api_key, key)
        proj = web.get_project(project_id)
        return {"project_id": project_id, "grupos": _fuentes(proj, token_of(x_api_key, key))}

    @router.post("/projects/{project_id}/loras")
    def crear(project_id: str, req: CrearReq, x_api_key: Optional[str] = Header(default=None)):
        web._check_web_auth(x_api_key)
        proj = web.get_project(project_id)
        nombre = _check_nombre(req.nombre)
        trigger = _check_trigger(req.trigger)
        if not req.imagenes:
            raise HTTPException(status_code=400, detail="Elige al menos una imagen")
        if len(req.imagenes) > MAX_IMAGES:
            raise HTTPException(status_code=400, detail=f"Como mucho {MAX_IMAGES} imagenes")
        d = _loras_root(proj) / nombre
        st = _trabajo.state
        if st.get("running") and st.get("dir") == str(d):
            raise HTTPException(status_code=409, detail="Ese LoRA esta entrenando ahora")
        if _meta(d) and not req.reemplazar:
            raise HTTPException(status_code=409, detail=f"Ya hay un LoRA '{nombre}' en este proyecto: elige otro nombre")
        items, vistos = [], set()
        for x in req.imagenes:
            src = _resolver_fuente(proj, x.fuente, x.archivo)
            if src in vistos:
                continue
            vistos.add(src)
            items.append((src, x.descripcion, f"{x.fuente}/{src.name}"))
        prev = _meta(d) or {}
        dataset = _escribir_dataset(d / "dataset", items, trigger)
        personajes = sorted({x.fuente.split(":", 1)[1] for x in req.imagenes if x.fuente.startswith("personaje:")})
        m = {
            "nombre": nombre, "trigger": trigger, "personaje": personajes[0] if len(personajes) == 1 else "",
            "creado": prev.get("creado") or _now(), "proyecto": project_id, "estado": "nuevo",
            "ajustes": _clean_ajustes(req.ajustes), "dataset": dataset, "version": prev.get("version", 0),
            "archivo": prev.get("archivo", ""), "entrenamientos": prev.get("entrenamientos", []),
            "pruebas": prev.get("pruebas", []), "modelo_base": DIT_FILE.name,
            "prompts_muestra": [p for p in (req.prompts_muestra or []) if p.strip()][:4],
        }
        if prev.get("archivo"):
            m["estado"] = "listo"
        _save_meta(d, m)
        out: Dict[str, Any] = {"ok": True, "lora": _lora_out(proj, d, m, token_of(x_api_key), detalle=True)}
        avisos = []
        if len(dataset) < 10:
            avisos.append(f"Solo {len(dataset)} imagenes: para un personaje conviene tener 15-30 variadas")
        out["avisos"] = avisos
        if req.entrenar:
            out["trabajo"] = lanzar(proj, d, m, continuar=False)
        return out

    @router.get("/projects/{project_id}/loras/{nombre}")
    def ficha(project_id: str, nombre: str, x_api_key: Optional[str] = Header(default=None), key: Optional[str] = Query(default=None)):
        web._check_web_auth(x_api_key, key)
        proj = web.get_project(project_id)
        d, m = lora_or_404(proj, nombre)
        return {"lora": _lora_out(proj, d, m, token_of(x_api_key, key), detalle=True), "trabajo": _estado_trabajo()}

    @router.patch("/projects/{project_id}/loras/{nombre}")
    def cambiar(project_id: str, nombre: str, req: PatchReq, x_api_key: Optional[str] = Header(default=None)):
        web._check_web_auth(x_api_key)
        proj = web.get_project(project_id)
        d, m = lora_or_404(proj, nombre)
        st = _trabajo.state
        if st.get("running") and st.get("dir") == str(d):
            raise HTTPException(status_code=409, detail="Ese LoRA esta entrenando ahora")
        if req.trigger is not None:
            m["trigger"] = _check_trigger(req.trigger)
        if req.descripciones:
            for x in m.get("dataset") or []:
                if x["archivo"] in req.descripciones:
                    x["descripcion"] = (req.descripciones[x["archivo"]] or "").strip()
        if req.ajustes is not None:
            m["ajustes"] = _clean_ajustes(req.ajustes, m.get("ajustes"))
        if req.prompts_muestra is not None:
            m["prompts_muestra"] = [p for p in req.prompts_muestra if p.strip()][:4]
        _reescribir_captions(d, m)
        _save_meta(d, m)
        return {"ok": True, "lora": _lora_out(proj, d, m, token_of(x_api_key), detalle=True)}

    @router.delete("/projects/{project_id}/loras/{nombre}")
    def borrar(project_id: str, nombre: str, x_api_key: Optional[str] = Header(default=None)):
        web._check_web_auth(x_api_key)
        proj = web.get_project(project_id)
        d, m = lora_or_404(proj, nombre)
        st = _trabajo.state
        if st.get("running") and st.get("dir") == str(d):
            raise HTTPException(status_code=409, detail="Ese LoRA esta entrenando: paralo antes de borrarlo")
        shutil.rmtree(d, ignore_errors=True)
        cdir = COMFY_LORAS / project_id
        if cdir.exists():
            for f in cdir.glob(f"{d.name}_v*.safetensors"):
                try:
                    f.unlink()
                except Exception:
                    pass
        return {"ok": True, "borrado": d.name}

    @router.post("/projects/{project_id}/loras/{nombre}/entrenar")
    def entrenar(project_id: str, nombre: str, req: EntrenarReq, x_api_key: Optional[str] = Header(default=None)):
        web._check_web_auth(x_api_key)
        proj = web.get_project(project_id)
        d, m = lora_or_404(proj, nombre)
        if req.ajustes:
            m["ajustes"] = _clean_ajustes(req.ajustes, m.get("ajustes"))
            _save_meta(d, m)
        return {"ok": True, "trabajo": lanzar(proj, d, m, continuar=req.continuar)}

    @router.post("/projects/{project_id}/loras/{nombre}/parar")
    def parar(project_id: str, nombre: str, x_api_key: Optional[str] = Header(default=None)):
        web._check_web_auth(x_api_key)
        st = _trabajo.state
        if st.get("running"):
            if st.get("proyecto") != project_id or st.get("nombre") != slug(nombre):
                raise HTTPException(status_code=409, detail=f"Lo que entrena ahora es '{st.get('nombre')}' de '{st.get('proyecto')}'")
            _trabajo.stop.set()
            return {"ok": True, "parando": True}
        vivos = _procesos_entrenador()
        for p in vivos:  # huerfano de un reinicio
            _matar_arbol(p.pid)
        return {"ok": True, "parando": bool(vivos), "huerfanos": [p.pid for p in vivos]}

    @router.get("/projects/{project_id}/loras/{nombre}/registro")
    def registro(project_id: str, nombre: str, lineas: int = Query(default=150, ge=10, le=2000),
                 x_api_key: Optional[str] = Header(default=None), key: Optional[str] = Query(default=None)):
        web._check_web_auth(x_api_key, key)
        proj = web.get_project(project_id)
        d, _ = lora_or_404(proj, nombre)
        log_path = d / "entrenamiento" / "train.log"
        lines = _log_lines(_tail(log_path, 256 * 1024))[-lineas:]
        return {"archivo": str(log_path), "lineas": lines, "trabajo": _estado_trabajo()}

    @router.post("/projects/{project_id}/loras/{nombre}/generar")
    def generar(project_id: str, nombre: str, req: GenerarReq, x_api_key: Optional[str] = Header(default=None)):
        web._check_web_auth(x_api_key)
        if _trabajo.state.get("running"):
            raise HTTPException(status_code=503, detail=_msg_ocupada())
        proj = web.get_project(project_id)
        d, m = lora_or_404(proj, nombre)
        if not (req.prompt or "").strip():
            raise HTTPException(status_code=400, detail="Escribe el prompt")
        version = int(m.get("version") or 0)
        if req.checkpoint:
            ck = Path(req.checkpoint).name
            src = _save_root(d, d.name, version) / ck
            if not _RX_CKPT.search(ck) or not src.exists():
                raise HTTPException(status_code=404, detail=f"Checkpoint no encontrado: {ck}")
            link_name = f"{d.name}_v{version}_paso{int(_RX_CKPT.search(ck).group(1))}.safetensors"
        else:
            if not m.get("archivo") or not (d / m["archivo"]).exists():
                raise HTTPException(status_code=400, detail="Este LoRA aun no tiene una version entrenada: entrenalo o elige un checkpoint")
            src = d / m["archivo"]
            link_name = m["archivo"]
        linked = _enlazar_comfy(project_id, src, link_name)
        if not _comfy_online():
            if not web.eng.restart_comfy_adaptive("Probar un LoRA (Estudio > LoRAs)"):
                raise HTTPException(status_code=503, detail="ComfyUI no arranca: revisa el panel")
        lora_name = _comfy_lora_name(project_id, linked.name)
        if not lora_name:
            raise HTTPException(status_code=500, detail=f"ComfyUI no ve el LoRA en loras\\_studio\\{project_id}\\{linked.name}")
        aspect = proj.get("aspect", "9:16")
        dw, dh = {"9:16": (768, 1344), "16:9": (1344, 768), "1:1": (1024, 1024), "4:5": (896, 1120)}.get(aspect, (768, 1344))
        w = max(256, min(2048, int(req.ancho or dw))) // 16 * 16
        h = max(256, min(2048, int(req.alto or dh))) // 16 * 16
        trig = m.get("trigger", "")
        prompt = req.prompt.strip()
        if req.anadir_trigger and trig and trig.lower() not in prompt.lower():
            prompt = f"{trig}, {prompt}"
        fuerza = max(0.0, min(2.0, float(req.fuerza)))
        seed = int(req.semilla) if req.semilla else int(time.time() * 1000) % 2147483647
        prefix = f"{web.eng.COMFY_PREFIX}lora_{uuid.uuid4().hex[:10]}"
        workflow = {
            "1": {"class_type": "UNETLoader", "inputs": {"unet_name": DIT_FILE.name, "weight_dtype": "default"}},
            "2": {"class_type": "CLIPLoader", "inputs": {"clip_name": TE_FILE.name, "type": "qwen_image", "device": "default"}},
            "3": {"class_type": "VAELoader", "inputs": {"vae_name": VAE_FILE.name}},
            "4": {"class_type": "LoraLoaderModelOnly", "inputs": {"model": ["1", 0], "lora_name": lora_name, "strength_model": fuerza}},
            "5": {"class_type": "TextEncodeQwenImage21", "inputs": {"clip": ["2", 0], "prompt": prompt,
                                                                    "negative_prompt": req.negativo if req.negativo is not None else NEG_DEFAULT,
                                                                    "vae": ["3", 0], "resolution": 1024}},
            "6": {"class_type": "EmptyLatentImage", "inputs": {"width": w, "height": h, "batch_size": 1}},
            "7": {"class_type": "ManualSigmas", "inputs": {"sigmas": TURBO_SIGMAS}},
            "8": {"class_type": "KSamplerSelect", "inputs": {"sampler_name": "euler"}},
            "9": {"class_type": "RandomNoise", "inputs": {"noise_seed": seed}},
            "10": {"class_type": "CFGGuider", "inputs": {"model": ["4", 0], "positive": ["5", 0], "negative": ["5", 1], "cfg": float(req.cfg)}},
            "11": {"class_type": "SamplerCustomAdvanced", "inputs": {"noise": ["9", 0], "guider": ["10", 0], "sampler": ["8", 0], "sigmas": ["7", 0], "latent_image": ["6", 0]}},
            "12": {"class_type": "VAEDecode", "inputs": {"samples": ["11", 0], "vae": ["3", 0]}},
            "13": {"class_type": "SaveImage", "inputs": {"images": ["12", 0], "filename_prefix": prefix}},
        }
        with gpu_lock:
            unload_tts()
            t0 = time.time()
            entry = queue_comfy(workflow, 300)
            gen_sec = round(time.time() - t0, 1)
            free_comfy()
        item = next((img for out in (entry.get("outputs") or {}).values() for img in out.get("images", [])), None)
        if not item:
            raise HTTPException(status_code=500, detail="ComfyUI no devolvio ninguna imagen")
        idir = Path(proj["local_dir"]) / IMAGES_SUBDIR
        idir.mkdir(parents=True, exist_ok=True)
        archivo = f"lora_{d.name}_{time.strftime('%Y%m%d_%H%M%S')}.png"
        web.eng.comfy_fetch_output(item, idir / archivo)
        (COMFY_OUTPUT / item.get("subfolder", "") / item["filename"]).unlink(missing_ok=True)
        prueba = {"archivo": archivo, "prompt": prompt, "fuerza": fuerza, "semilla": seed, "ancho": w, "alto": h,
                  "cfg": float(req.cfg), "checkpoint": req.checkpoint or m.get("archivo", ""), "gen_sec": gen_sec, "creado": _now()}
        m = _meta(d) or m
        m["pruebas"] = [prueba] + (m.get("pruebas") or [])[:39]
        _save_meta(d, m)
        return {"ok": True, "imagen": {**prueba, "url": web._media_url(idir / archivo, token_of(x_api_key)), "ruta": str(idir / archivo)}}

    return router


def install(app: Any, gpu_lock: threading.Lock, unload_tts: Callable[[], None], free_comfy: Callable[[], None],
            queue_comfy: Callable[[Dict[str, Any], int], Dict[str, Any]]) -> None:
    """Monta las rutas y el guardia que responde 503 en las rutas de GPU mientras entrena un LoRA."""
    app.include_router(build_lora_router(gpu_lock, unload_tts, free_comfy, queue_comfy))

    @app.middleware("http")
    async def _lora_gpu_guard(request: Request, call_next):
        if request.method == "POST" and _trabajo.state.get("running") and _GPU_POST.match(request.url.path):
            return JSONResponse(status_code=503, content={"detail": _msg_ocupada()})
        return await call_next(request)
