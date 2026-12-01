"""Pruebas y Modelos (barra lateral > Pruebas).

Modelos instalados: lo que hay en MODELS_DIR por carpeta (lo que ComfyUI usa por extra_model_paths.yaml, o su propia
carpeta models), los modelos de voz y de apoyo de la caché de Hugging Face y los LoRAs de los proyectos. «Agregar
modelo»: el usuario pega un enlace de Hugging Face o Civitai, o la ruta de un archivo de este equipo, y el servidor lo
descarga o lo copia a su carpeta en segundo plano, sin pisar nada (se escribe en <nombre>.part y se renombra al acabar y
comprobarse). Las claves (HF_TOKEN, CIVITAI_TOKEN) viven solo en .env o en el entorno: nunca pasan por la web.

Prueba de video: una imagen del proyecto + un prompt -> modelo de video (VIDEO_MODEL_*), en segundo plano. Se guarda en
<local_dir>/pruebas/video/<id>.json/.mp4 con su historial. Las pruebas de imagen son pruebas del Benchmark con un solo
modelo (studio_web_api, seccion «pruebas») y las de voz son clips (studio_voices, prueba=1).

Rutas (bajo /api/studio, misma autenticación que el resto de la web):
  GET    /modelos                               modelos instalados por tipo y carpetas de destino
  POST   /modelos/revisar {origen}              qué archivos hay en el enlace o la ruta, su tamaño y la carpeta sugerida
  POST   /modelos/agregar {origen, archivo, carpeta, nombre?}   lanza la descarga o la copia
  GET    /modelos/descargas                     descargas en curso y recientes
  DELETE /modelos/descargas/{id}                cancela una en curso, o la quita de la lista (el modelo no se borra)
  GET    /projects/{pid}/pruebas/video          historial de pruebas de video del proyecto
  POST   /projects/{pid}/pruebas/video          lanza una {fuente, archivo, prompt, negativo?, duracion}
  GET    /projects/{pid}/pruebas/video/{id}     una prueba (la web sigue así su progreso)
  DELETE /projects/{pid}/pruebas/video/{id}     borrarla con su video
  GET    /pruebas/trabajo                       lo que está en marcha (lo mira studio_server.ps1 antes de reiniciar)
"""

from __future__ import annotations

import hashlib
import json
import os
import re
import secrets
import shutil
import struct
import threading
import time
import urllib.error
import urllib.parse
import urllib.request
from pathlib import Path
from typing import Any, Callable, Dict, List, Optional

from fastapi import APIRouter, Header, HTTPException, Query
from pydantic import BaseModel

import studio_lora as lora
import studio_paths as paths
import studio_web_api as web
from studio_env import env_value
from studio_models import MODEL_FILES

MODELS_ROOT = paths.MODELS_DIR
STATE_DIR = Path(os.getenv("STUDIO_MODELOS_STATE") or (paths.DATA_DIR / "modelos"))
HF_HUB = Path(os.getenv("HF_HOME") or paths.HF_HOME) / "hub"
COMFY_LORAS_STUDIO = lora.COMFY_LORAS

# Las carpetas que ComfyUI lee de MODELS_DIR (extra_model_paths.yaml de ComfyUI). Solo se descarga a estas.
CARPETAS: Dict[str, Dict[str, str]] = {
    "checkpoints": {"titulo": "Checkpoints", "detalle": "Modelos completos de imagen (SDXL, FLUX…)"},
    "diffusion_models": {"titulo": "Modelos de difusión", "detalle": "Solo el modelo, sin texto ni VAE (Qwen-Image, FLUX…)"},
    "unet": {"titulo": "UNet / GGUF", "detalle": "Modelos cuantizados .gguf (Wan, FLUX…)"},
    "loras": {"titulo": "LoRAs", "detalle": "Ajustes ligeros que se aplican sobre un modelo"},
    "text_encoders": {"titulo": "Codificadores de texto", "detalle": "T5, UMT5, Qwen-VL…"},
    "clip": {"titulo": "CLIP", "detalle": "Codificadores CLIP"},
    "clip_vision": {"titulo": "CLIP Vision", "detalle": "Para referencias por imagen"},
    "vae": {"titulo": "VAE", "detalle": "Codifica y decodifica las imágenes"},
    "upscale_models": {"titulo": "Escalado", "detalle": "Modelos para agrandar imágenes"},
}
EXT_OK = {".safetensors", ".sft", ".gguf"}
EXT_CARPETA = {"upscale_models": {".pth"}}  # ComfyUI los carga con weights_only; en el resto, solo formatos sin código
EXT_LISTA = EXT_OK | {".pth", ".ckpt", ".pt", ".bin"}  # lo que se muestra como instalado
MARGEN_DISCO = 2 * 1024**3
MAX_ACTIVAS = 2
UA = "AI-Studio/1.0"

# Nombres y uso de los modelos que ya usa el estudio
CONOCIDOS: Dict[str, tuple] = {
    "qwen_image_2.1_turbo_int8_convrot.safetensors": ("Qwen-Image 2.1 Turbo INT8", "Personajes, láminas, LoRAs y Benchmark"),
    "dreamshaperxl_turbo_v2_1.safetensors": ("DreamShaper XL Turbo v2.1", "Benchmark"),
    "wan2.2_i2v_high_noise_14b_q4_k_m.gguf": ("Wan 2.2 I2V 14B · ruido alto (Q4_K_M)", "Video de las escenas"),
    "wan2.2_i2v_low_noise_14b_q4_k_m.gguf": ("Wan 2.2 I2V 14B · ruido bajo (Q4_K_M)", "Video de las escenas"),
    "wan2.2_i2v_lightx2v_4steps_lora_v1_high_noise.safetensors": ("Wan 2.2 Lightx2v 4 pasos · alto", "Acelera el video (4 pasos)"),
    "wan2.2_i2v_lightx2v_4steps_lora_v1_low_noise.safetensors": ("Wan 2.2 Lightx2v 4 pasos · bajo", "Acelera el video (4 pasos)"),
    "umt5_xxl_fp8_e4m3fn_scaled.safetensors": ("UMT5-XXL FP8", "Lee el prompt del video (Wan)"),
    "qwen3vl_8b_int8_convrot.safetensors": ("Qwen3-VL 8B INT8", "Lee el prompt de la imagen (Qwen-Image)"),
    "qwen_image_2.1_vae_bf16.safetensors": ("VAE de Qwen-Image 2.1", "Imagen"),
    "wan_2.1_vae.safetensors": ("VAE de Wan 2.1", "Video"),
}
HF_CONOCIDOS: Dict[str, tuple] = {
    "Qwen/Qwen3-TTS-12Hz-1.7B-Base": ("Qwen3-TTS 1.7B Base", "voz", "Clonar voces y generar el audio"),
    "Qwen/Qwen3-TTS-12Hz-1.7B-VoiceDesign": ("Qwen3-TTS 1.7B VoiceDesign", "voz", "Diseñar voces desde una descripción"),
    "Systran/faster-whisper-small": ("Faster-Whisper small", "componente", "Transcribe audios (subtítulos y voces)"),
    "Qwen/Qwen-Image-2.1": ("Qwen-Image 2.1 (diffusers)", "componente", "Entrenar LoRAs (ai-toolkit)"),
    "ostris/qwen_image_2_turbo_training_adapter": ("Adaptador Turbo de ostris", "componente", "Entrenar LoRAs (ai-toolkit)"),
}
TIPOS = [
    ("imagen", "Imagen"),
    ("video", "Video"),
    ("voz", "Voz"),
    ("lora", "LoRAs"),
    ("componente", "Componentes"),
]


def _now() -> str:
    return time.strftime("%Y-%m-%d %H:%M:%S")


def _gb(n: Optional[int]) -> Optional[float]:
    return round(n / 1024**3, 2) if n else None


def _read_json(p: Path, default: Any) -> Any:
    for _ in range(3):
        try:
            return json.loads(p.read_text(encoding="utf-8"))
        except FileNotFoundError:
            return default
        except Exception:
            time.sleep(0.05)
    return default


def _write_json(p: Path, data: Any) -> None:
    p.parent.mkdir(parents=True, exist_ok=True)
    tmp = p.with_name(p.name + f".{secrets.token_hex(3)}.tmp")
    tmp.write_text(json.dumps(data, ensure_ascii=False, indent=2), encoding="utf-8")
    os.replace(tmp, p)


# ------------------------------------------------------------------------------------------ modelos instalados
def _tipo_archivo(carpeta: str, nombre: str) -> str:
    low = nombre.lower()
    if carpeta == "loras":
        return "lora"
    if carpeta in ("checkpoints", "diffusion_models", "unet"):
        return "video" if re.search(r"wan2|wan_2|hunyuan.?video|ltx|mochi|cogvideo|i2v|t2v", low) else "imagen"
    return "componente"


def _dir_bytes(d: Path) -> int:
    total = 0
    for f in d.rglob("*"):
        try:
            if f.is_file() and not f.is_symlink():
                total += f.stat().st_size
        except OSError:
            pass
    return total


def _escanear() -> List[Dict[str, Any]]:
    items: List[Dict[str, Any]] = []
    for carpeta, meta in CARPETAS.items():
        base = MODELS_ROOT / carpeta
        if not base.exists():
            continue
        for f in sorted(base.rglob("*"), key=lambda p: str(p).lower()):
            if not f.is_file() or f.suffix.lower() not in EXT_LISTA:
                continue
            rel = f.relative_to(base).as_posix()
            nombre, uso = CONOCIDOS.get(f.name.lower(), (f.stem.replace("_", " "), ""))
            st = f.stat()
            items.append({
                "id": f"{carpeta}/{rel}", "nombre": nombre, "archivo": rel, "carpeta": carpeta,
                "carpeta_titulo": meta["titulo"], "tipo": _tipo_archivo(carpeta, f.name), "gb": _gb(st.st_size),
                "modificado": time.strftime("%Y-%m-%d", time.localtime(st.st_mtime)), "uso": uso,
            })
    # LoRAs entrenados en los proyectos (Personajes > LoRAs): ComfyUI los ve en loras\_studio\<proyecto>
    if COMFY_LORAS_STUDIO.exists():
        for f in sorted(COMFY_LORAS_STUDIO.glob("*/*.safetensors"), key=lambda p: str(p).lower()):
            st = f.stat()
            items.append({
                "id": f"_studio/{f.parent.name}/{f.name}", "nombre": f.stem.replace("_", " "), "archivo": f.name,
                "carpeta": "_studio", "carpeta_titulo": f"Proyecto {f.parent.name}", "tipo": "lora", "gb": _gb(st.st_size),
                "modificado": time.strftime("%Y-%m-%d", time.localtime(st.st_mtime)),
                "uso": "Entrenado en Personajes › LoRAs (se prueba allí)", "proyecto": f.parent.name,
            })
    # Caché de Hugging Face: voz (Qwen3-TTS) y apoyo (transcripción, entrenamiento de LoRAs)
    if HF_HUB.exists():
        for d in sorted(HF_HUB.glob("models--*")):
            repo = d.name[len("models--"):].replace("--", "/")
            nombre, tipo, uso = HF_CONOCIDOS.get(repo, (repo, "voz" if "tts" in repo.lower() else "componente", "Caché de Hugging Face"))
            items.append({
                "id": f"hf/{repo}", "nombre": nombre, "archivo": repo, "carpeta": "hf", "carpeta_titulo": "Caché de Hugging Face",
                "tipo": tipo, "gb": _gb(_dir_bytes(d / "blobs") if (d / "blobs").exists() else _dir_bytes(d)),
                "modificado": time.strftime("%Y-%m-%d", time.localtime(d.stat().st_mtime)), "uso": uso,
            })
    return items


# ------------------------------------------------------------------------------------------ enlaces y descargas
class _Redir(urllib.request.HTTPRedirectHandler):
    """La clave va como cabecera «no redirigida»: solo se reenvía si la redirección sigue en el mismo host."""

    def redirect_request(self, req, fp, code, msg, headers, newurl):
        new = super().redirect_request(req, fp, code, msg, headers, newurl)
        if new is not None:
            auth = req.unredirected_hdrs.get("Authorization")
            if auth and urllib.parse.urlsplit(newurl).hostname == urllib.parse.urlsplit(req.full_url).hostname:
                new.add_unredirected_header("Authorization", auth)
        return new


_opener = urllib.request.build_opener(_Redir)
_HOSTS = {"huggingface.co": "huggingface", "hf.co": "huggingface", "civitai.com": "civitai"}


def _token(fuente: str) -> str:
    if fuente == "huggingface":
        return env_value("HF_TOKEN") or env_value("HUGGING_FACE_HUB_TOKEN") or ""
    if fuente == "civitai":
        return env_value("CIVITAI_TOKEN") or ""
    return ""


def _abrir(url: str, fuente: str, timeout: int = 30):
    host = (urllib.parse.urlsplit(url).hostname or "").lower().removeprefix("www.")
    if urllib.parse.urlsplit(url).scheme != "https" or _HOSTS.get(host) != fuente:
        raise HTTPException(status_code=400, detail="Enlace no permitido")
    r = urllib.request.Request(url, headers={"User-Agent": UA})
    tok = _token(fuente)
    if tok:
        r.add_unredirected_header("Authorization", f"Bearer {tok}")
    return _opener.open(r, timeout=timeout)


def _msg_http(code: int, fuente: str) -> str:
    if code in (401, 403):
        if fuente == "civitai":
            return ("Civitai pide una clave para descargar este modelo: crea una en civitai.com (Account Settings > API Keys) "
                    "y ponla en .env como CIVITAI_TOKEN; luego reinicia el servidor.")
        return ("Hugging Face pide permiso para este modelo: acepta su licencia en la página del modelo y pon tu clave "
                "en .env como HF_TOKEN; luego reinicia el servidor.")
    if code == 404:
        return "Ese enlace no existe (404). Revisa que esté completo."
    if code == 429:
        return "El sitio pide esperar un poco (demasiadas peticiones). Prueba en unos minutos."
    return f"El sitio respondió con un error {code}."


def _get_json(url: str, fuente: str) -> Any:
    try:
        with _abrir(url, fuente, 20) as r:
            return json.loads(r.read().decode("utf-8"))
    except HTTPException:
        raise
    except urllib.error.HTTPError as e:
        raise HTTPException(status_code=502 if e.code >= 500 else 400, detail=_msg_http(e.code, fuente))
    except Exception as e:
        raise HTTPException(status_code=502, detail=f"No se pudo consultar {fuente}: {e}")


_RX_PARTE = re.compile(r"-\d{5}-of-\d{5}\.", re.I)


def _sugerir(nombre: str, tipo_civitai: str = "") -> str:
    low = Path(nombre).name.lower()
    t = (tipo_civitai or "").lower()
    # Repos preparados para ComfyUI (Comfy-Org: split_files/<carpeta>/…): la carpeta del repo manda
    dirs = [x.lower() for x in Path(nombre).parts[:-1]]
    for x in reversed(dirs):
        if x in CARPETAS:
            return x
    if low == "ae.safetensors":
        return "vae"
    if t in ("lora", "locon", "dora", "lycoris"):
        return "loras"
    if t == "vae":
        return "vae"
    if t == "upscaler":
        return "upscale_models"
    if low.endswith(".gguf"):
        return "text_encoders" if re.search(r"t5|umt5|qwen.?(2|3).?vl|clip|text.?enc", low) else "unet"
    if low.endswith(".pth") or re.search(r"esrgan|upscal|\dx[-_]|[-_]x\d", low):
        return "upscale_models"
    if "lora" in low:
        return "loras"
    if re.search(r"(^|[-_.])vae([-_.]|$)", low):
        return "vae"
    if "clip_vision" in low or "clip-vision" in low or "siglip" in low:
        return "clip_vision"
    if re.search(r"t5xxl|umt5|text.?enc|qwen.?(2|2\.5|3).?vl|llava|gemma|llama", low):
        return "text_encoders"
    if re.search(r"clip_[lg]|clip-[lg]", low):
        return "clip"
    if t == "checkpoint" or re.search(r"sdxl|sd_xl|pony|illustrious|dreamshaper|juggernaut|realvis", low):
        return "checkpoints"
    return "diffusion_models"


def _revisar_hf(u: urllib.parse.SplitResult) -> Dict[str, Any]:
    parts = [urllib.parse.unquote(p) for p in u.path.split("/") if p]
    if len(parts) < 2 or parts[0] in ("api", "datasets", "spaces", "docs", "models", "settings", "collections"):
        raise HTTPException(status_code=400, detail="Pega el enlace de un modelo de Hugging Face (huggingface.co/<autor>/<modelo>/…)")
    repo = f"{parts[0]}/{parts[1]}"
    if not re.fullmatch(r"[A-Za-z0-9][A-Za-z0-9._-]*/[A-Za-z0-9][A-Za-z0-9._-]*", repo):
        raise HTTPException(status_code=400, detail="Ese enlace de Hugging Face no es válido")
    rev, ruta, modo = "main", "", ""
    if len(parts) >= 4 and parts[2] in ("blob", "resolve", "tree"):
        modo, rev, ruta = parts[2], parts[3], "/".join(parts[4:])
    info = _get_json(f"https://huggingface.co/api/models/{repo}/revision/{urllib.parse.quote(rev, safe='')}?blobs=true", "huggingface")
    archivos, partes = [], 0
    for s in info.get("siblings") or []:
        name = s.get("rfilename") or ""
        if Path(name).suffix.lower() not in (EXT_OK | {".pth"}):
            continue
        if modo in ("blob", "resolve") and name != ruta:
            continue
        if modo == "tree" and ruta and not name.startswith(ruta.rstrip("/") + "/"):
            continue
        if _RX_PARTE.search(name):
            partes += 1
            continue
        base = Path(name).name.lower()
        if "/" in name and (base.startswith("diffusion_pytorch_model") or base.startswith("model.")):
            partes += 1  # piezas de un modelo en formato diffusers (vae/, text_encoder/, transformer/…): ComfyUI no las usa así
            continue
        lfs = s.get("lfs") or {}
        archivos.append({
            "archivo": name, "bytes": s.get("size") or lfs.get("size"), "sha256": lfs.get("sha256"),
            "url": f"https://huggingface.co/{repo}/resolve/{urllib.parse.quote(rev, safe='')}/{urllib.parse.quote(name)}",
            "carpeta_sugerida": _sugerir(name),
        })
    if not archivos:
        if partes:
            raise HTTPException(status_code=400, detail=(
                "Ese modelo viene en partes (formato diffusers) y ComfyUI necesita un solo archivo. "
                "Busca una versión «single file» o para ComfyUI (por ejemplo en huggingface.co/Comfy-Org)."))
        raise HTTPException(status_code=400, detail="No hay archivos .safetensors ni .gguf en ese enlace")
    card = info.get("cardData") or {}
    lic = card.get("license") or next((t.split(":", 1)[1] for t in info.get("tags") or [] if t.startswith("license:")), None)
    if lic == "other" and card.get("license_name"):
        lic = card["license_name"]
    return {"fuente": "huggingface", "titulo": repo, "pagina": f"https://huggingface.co/{repo}", "licencia": lic,
            "base": card.get("base_model") if isinstance(card.get("base_model"), str) else None,
            "protegido": bool(info.get("gated")), "archivos": archivos[:200]}


def _revisar_civitai(u: urllib.parse.SplitResult) -> Dict[str, Any]:
    parts = [p for p in u.path.split("/") if p]
    q = urllib.parse.parse_qs(u.query)
    vid = (q.get("modelVersionId") or [""])[0]
    mid = ""
    if len(parts) >= 2 and parts[0] == "models" and parts[1].isdigit():
        mid = parts[1]
    elif len(parts) >= 4 and parts[:3] == ["api", "download", "models"] and parts[3].isdigit():
        vid = parts[3]
    if vid and not vid.isdigit():
        vid = ""
    if not vid and not mid:
        raise HTTPException(status_code=400, detail="Pega el enlace de un modelo de Civitai (civitai.com/models/<número>…)")
    if vid:
        ver = _get_json(f"https://civitai.com/api/v1/model-versions/{vid}", "civitai")
        mid = str(ver.get("modelId") or mid or "")
        model = _get_json(f"https://civitai.com/api/v1/models/{mid}", "civitai") if mid else (ver.get("model") or {})
    else:
        model = _get_json(f"https://civitai.com/api/v1/models/{mid}", "civitai")
        vers = model.get("modelVersions") or []
        if not vers:
            raise HTTPException(status_code=400, detail="Ese modelo de Civitai no tiene versiones para descargar")
        ver = vers[0]
    tipo = model.get("type") or (ver.get("model") or {}).get("type") or ""
    archivos = []
    for f in ver.get("files") or []:
        name = f.get("name") or ""
        url = f.get("downloadUrl") or ""
        if Path(name).suffix.lower() not in (EXT_OK | {".pth"}) or f.get("type") == "Training Data":
            continue
        if not url.startswith("https://civitai.com/"):
            continue
        sha = ((f.get("hashes") or {}).get("SHA256") or "").lower() or None
        archivos.append({"archivo": Path(name).name, "bytes": int(float(f.get("sizeKB") or 0) * 1024) or None, "sha256": sha,
                         "url": url, "carpeta_sugerida": _sugerir(name, tipo), "principal": bool(f.get("primary"))})
    if not archivos:
        raise HTTPException(status_code=400, detail="Esa versión de Civitai no tiene archivos .safetensors ni .gguf")
    archivos.sort(key=lambda a: not a.get("principal"))
    comercial = model.get("allowCommercialUse")
    if isinstance(comercial, list):
        comercial = ", ".join(comercial) if comercial else "None"
    return {"fuente": "civitai", "titulo": f"{model.get('name') or ver.get('model', {}).get('name') or 'Modelo'} · {ver.get('name') or ''}".strip(" ·"),
            "pagina": f"https://civitai.com/models/{mid}?modelVersionId={ver.get('id')}" if mid else None,
            "licencia": f"Uso comercial: {comercial}" if comercial else None, "base": ver.get("baseModel"), "tipo_civitai": tipo,
            "protegido": False, "archivos": archivos}


def _revisar_local(origen: str) -> Dict[str, Any]:
    p = Path(origen).expanduser()
    if not p.is_absolute():
        raise HTTPException(status_code=400, detail="Escribe la ruta completa del archivo (p. ej. /home/usuario/Descargas/modelo.safetensors)")
    try:
        p = p.resolve(strict=True)
    except Exception:
        raise HTTPException(status_code=404, detail="No existe esa ruta en este equipo")
    if p.is_dir():
        files = sorted((f for f in p.iterdir() if f.is_file() and f.suffix.lower() in (EXT_OK | {".pth"})), key=lambda f: f.name.lower())
    elif p.suffix.lower() in (EXT_OK | {".pth"}):
        files = [p]
    else:
        raise HTTPException(status_code=400, detail="Solo archivos .safetensors o .gguf (o .pth para modelos de escalado)")
    if not files:
        raise HTTPException(status_code=400, detail="No hay archivos .safetensors ni .gguf en esa carpeta")
    return {"fuente": "local", "titulo": str(p), "pagina": None, "licencia": None, "base": None, "protegido": False,
            "archivos": [{"archivo": f.name, "bytes": f.stat().st_size, "ruta": str(f), "carpeta_sugerida": _sugerir(f.name)} for f in files[:200]]}


def _revisar(origen: str) -> Dict[str, Any]:
    origen = (origen or "").strip().strip('"').strip("'")
    if not origen:
        raise HTTPException(status_code=400, detail="Pega un enlace de Hugging Face o Civitai, o la ruta de un archivo")
    if re.match(r"^[a-z]+://", origen, re.I):
        u = urllib.parse.urlsplit(origen)
        if u.scheme.lower() != "https":
            raise HTTPException(status_code=400, detail="Usa un enlace https")
        fuente = _HOSTS.get((u.hostname or "").lower().removeprefix("www."))
        if not fuente:
            raise HTTPException(status_code=400, detail="Solo enlaces de huggingface.co o civitai.com, o la ruta de un archivo de este equipo")
        return _revisar_hf(u) if fuente == "huggingface" else _revisar_civitai(u)
    return _revisar_local(origen)


def _publico(info: Dict[str, Any]) -> Dict[str, Any]:
    return {**info, "archivos": [{k: v for k, v in a.items() if k not in ("url", "sha256", "ruta")} | {"gb": _gb(a.get("bytes"))}
                                 for a in info["archivos"]]}


def _validar_archivo(p: Path, ext: str) -> None:
    with open(p, "rb") as f:
        if ext in (".safetensors", ".sft"):
            head = f.read(8)
            n = struct.unpack("<Q", head)[0] if len(head) == 8 else 0
            if n <= 1 or n > 200 * 1024 * 1024:
                raise RuntimeError("El archivo no es un .safetensors válido")
            json.loads(f.read(n).decode("utf-8"))
        elif ext == ".gguf":
            if f.read(4) != b"GGUF":
                raise RuntimeError("El archivo no es un .gguf válido")
        elif ext == ".pth":
            if f.read(4)[:2] not in (b"PK", b"\x80\x02", b"\x80\x03", b"\x80\x04", b"\x80\x05"):
                raise RuntimeError("El archivo no es un .pth válido")


class _Cancelada(Exception):
    pass


_desc_lock = threading.Lock()
_descargas: Dict[str, Dict[str, Any]] = {}
_cancelar: Dict[str, threading.Event] = {}


def _desc_file() -> Path:
    return STATE_DIR / "descargas.json"


def _desc_guardar() -> None:
    with _desc_lock:
        items = sorted(_descargas.values(), key=lambda d: d["creado"], reverse=True)[:50]
        _descargas.clear()
        _descargas.update({d["id"]: d for d in items})
        data = [dict(d) for d in items]
    _write_json(_desc_file(), {"descargas": data})


def _desc_cargar() -> None:
    for d in (_read_json(_desc_file(), {}) or {}).get("descargas", []):
        if not isinstance(d, dict) or not d.get("id"):
            continue
        if d.get("estado") == "en_curso":
            d["estado"] = "interrumpida"
            d["error"] = "El servidor se reinició a mitad: vuelve a lanzarla"
            part = Path(d.get("destino") or "")
            part = part.with_name(part.name + ".part") if part.name else None
            try:
                if part and part.exists() and MODELS_ROOT.resolve() in part.resolve().parents:
                    part.unlink()
            except Exception:
                pass
        _descargas[d["id"]] = d


def _activas() -> List[Dict[str, Any]]:
    return [d for d in _descargas.values() if d.get("estado") == "en_curso"]


def _worker_descarga(job: Dict[str, Any], cand: Dict[str, Any], fuente: str) -> None:
    dest = Path(job["destino"])
    part = dest.with_name(dest.name + ".part")
    ext = dest.suffix.lower()
    stop = _cancelar[job["id"]]
    sha = (cand.get("sha256") or "").lower() or None
    h = hashlib.sha256() if sha else None
    ultimo = 0.0
    t0 = time.time()
    try:
        dest.parent.mkdir(parents=True, exist_ok=True)
        if fuente == "local":
            src = open(cand["ruta"], "rb")
            total = os.path.getsize(cand["ruta"])
        else:
            try:
                src = _abrir(cand["url"], fuente, 60)
            except urllib.error.HTTPError as e:
                raise RuntimeError(_msg_http(e.code, fuente))
            if "text/html" in (src.headers.get("Content-Type") or "").lower():
                src.close()
                raise RuntimeError("El enlace devolvió una página web en vez del archivo (¿pide iniciar sesión o una clave?)")
            total = int(src.headers.get("Content-Length") or 0) or int(cand.get("bytes") or 0)
        job["bytes_total"] = total or job.get("bytes_total")
        with src, open(part, "wb") as out:
            while True:
                if stop.is_set():
                    raise _Cancelada()
                chunk = src.read(8 << 20)
                if not chunk:
                    break
                out.write(chunk)
                if h:
                    h.update(chunk)
                job["bytes"] += len(chunk)
                now = time.time()
                job["mb_s"] = round(job["bytes"] / 1048576 / max(0.1, now - t0), 1)
                if now - ultimo > 5:
                    ultimo = now
                    _desc_guardar()
        if total and job["bytes"] != total:
            raise RuntimeError(f"Descarga incompleta ({_gb(job['bytes'])} de {_gb(total)} GB): vuelve a lanzarla")
        job["fase"] = "Comprobando"
        if h and h.hexdigest().lower() != sha:
            raise RuntimeError("El archivo no coincide con su huella SHA-256: se descartó")
        _validar_archivo(part, ext)
        if dest.exists():
            raise RuntimeError(f"Mientras tanto apareció otro {dest.name} en {job['carpeta']}: no se pisa")
        os.replace(part, dest)
        job.update(estado="terminada", verificado="sha256" if h else "cabecera")
    except _Cancelada:
        job.update(estado="cancelada")
    except Exception as e:
        job.update(estado="error", error=str(e))
    finally:
        job["fase"] = None
        job["terminado"] = _now()
        job["seg"] = round(time.time() - t0, 1)
        if job["estado"] != "terminada":
            try:
                part.unlink(missing_ok=True)
            except Exception:
                pass
        _cancelar.pop(job["id"], None)
        _desc_guardar()


# ------------------------------------------------------------------------------------------ prueba de video
_video_lock = threading.Lock()
_video_estado: Dict[str, Optional[str]] = {"id": None, "proyecto": None}
_RX_ID = re.compile(r"\d{8}_\d{6}_[0-9a-f]{4}")
DURACIONES = {33: "1,6 s", 49: "2,5 s", 65: "3,2 s", 81: "4 s", 97: "4,8 s"}


class VideoPruebaReq(BaseModel):
    fuente: str
    archivo: str
    prompt: str
    negativo: str = ""
    duracion: int = 81  # fotogramas a 20 fps (Wan pide 4k+1)


class RevisarReq(BaseModel):
    origen: str


class AgregarReq(BaseModel):
    origen: str
    archivo: str
    carpeta: str
    nombre: str = ""


def _video_dir(proj: Dict[str, Any]) -> Path:
    return Path(proj["local_dir"]) / "pruebas" / "video"


def _video_out(proj: Dict[str, Any], rec: Dict[str, Any], token: str) -> Dict[str, Any]:
    d = _video_dir(proj)
    out = dict(rec)
    if out.get("estado") == "en_curso" and _video_estado["id"] != out.get("id"):
        out["estado"] = "interrumpida"
        out["fase"] = None
    out["video_url"] = web._media_url(d / out["video"], token) if out.get("video") else None
    out["imagen_url"] = web._media_url(d / out["imagen"], token) if out.get("imagen") else None
    return out


def build_pruebas_router(video_fn: Callable[..., Dict[str, Any]]) -> APIRouter:
    router = APIRouter(prefix="/api/studio", tags=["AI Studio Pruebas y Modelos"])
    _desc_cargar()

    # ---------------- modelos
    @router.get("/modelos")
    def modelos(x_api_key: Optional[str] = Header(default=None)):
        web._check_web_auth(x_api_key)
        items = _escanear()
        try:
            libre = shutil.disk_usage(str(MODELS_ROOT if MODELS_ROOT.exists() else MODELS_ROOT.anchor)).free
        except Exception:
            libre = None
        return {
            "tipos": [{"tipo": t, "titulo": titulo, "modelos": [m for m in items if m["tipo"] == t]} for t, titulo in TIPOS],
            "carpetas": [{"id": k, **v, "ruta": str(MODELS_ROOT / k)} for k, v in CARPETAS.items()],
            "raiz": str(MODELS_ROOT), "disco_libre_gb": _gb(libre),
            "claves": {"huggingface": bool(_token("huggingface")), "civitai": bool(_token("civitai"))},
        }

    @router.post("/modelos/revisar")
    def revisar(req: RevisarReq, x_api_key: Optional[str] = Header(default=None)):
        web._check_web_auth(x_api_key)
        info = _publico(_revisar(req.origen))
        for a in info["archivos"]:
            a["existe"] = (MODELS_ROOT / a["carpeta_sugerida"] / Path(a["archivo"]).name).exists()
        return info

    @router.post("/modelos/agregar")
    def agregar(req: AgregarReq, x_api_key: Optional[str] = Header(default=None)):
        web._check_web_auth(x_api_key)
        if req.carpeta not in CARPETAS:
            raise HTTPException(status_code=400, detail="Carpeta de destino no válida")
        info = _revisar(req.origen)
        cand = next((a for a in info["archivos"] if a["archivo"] == req.archivo), None)
        if not cand:
            raise HTTPException(status_code=404, detail="Ese archivo ya no está en el enlace: revísalo otra vez")
        ext = Path(cand["archivo"]).suffix.lower()
        if ext not in EXT_OK | EXT_CARPETA.get(req.carpeta, set()):
            raise HTTPException(status_code=400, detail=f"Los archivos {ext} solo pueden ir a Escalado")
        nombre = (req.nombre or "").strip() or Path(cand["archivo"]).name
        if Path(nombre).suffix.lower() != ext:
            nombre += ext
        if not re.fullmatch(r"[A-Za-z0-9][A-Za-z0-9._\-+() \[\]]{0,158}", nombre) or ".." in nombre:
            raise HTTPException(status_code=400, detail="Nombre de archivo no válido (letras, números, . _ - + y espacios)")
        dest = MODELS_ROOT / req.carpeta / nombre
        with _desc_lock:
            if dest.exists():
                raise HTTPException(status_code=409, detail=f"Ya hay un {nombre} en {CARPETAS[req.carpeta]['titulo']}: no se pisa. Cambia el nombre.")
            if any(d["destino"] == str(dest) for d in _activas()):
                raise HTTPException(status_code=409, detail="Ese archivo ya se está descargando")
            if len(_activas()) >= MAX_ACTIVAS:
                raise HTTPException(status_code=409, detail=f"Ya hay {MAX_ACTIVAS} descargas en marcha: espera a que acabe una")
            size = int(cand.get("bytes") or 0)
            MODELS_ROOT.mkdir(parents=True, exist_ok=True)
            libre = shutil.disk_usage(str(MODELS_ROOT)).free
            pendiente = sum(max(0, int(d.get("bytes_total") or 0) - int(d.get("bytes") or 0)) for d in _activas())
            if size and size + pendiente + MARGEN_DISCO > libre:
                raise HTTPException(status_code=400, detail=f"No cabe: hacen falta {_gb(size + MARGEN_DISCO)} GB y quedan {_gb(libre - pendiente)} GB libres")
            job = {
                "id": time.strftime("%Y%m%d_%H%M%S_") + secrets.token_hex(2), "fuente": info["fuente"], "titulo": info["titulo"],
                "pagina": info.get("pagina"), "licencia": info.get("licencia"), "archivo": cand["archivo"], "nombre": nombre,
                "carpeta": req.carpeta, "destino": str(dest), "bytes": 0, "bytes_total": size or None, "mb_s": None,
                "estado": "en_curso", "fase": "Copiando" if info["fuente"] == "local" else "Descargando",
                "error": None, "creado": _now(), "terminado": None, "verificado": None,
            }
            _descargas[job["id"]] = job
            _cancelar[job["id"]] = threading.Event()
        _desc_guardar()
        threading.Thread(target=_worker_descarga, args=(job, cand, info["fuente"]), name=f"modelo-{job['id']}", daemon=True).start()
        return {"ok": True, "descarga": job}

    @router.get("/modelos/descargas")
    def descargas(x_api_key: Optional[str] = Header(default=None)):
        web._check_web_auth(x_api_key)
        with _desc_lock:
            items = sorted((dict(d) for d in _descargas.values()), key=lambda d: d["creado"], reverse=True)
        return {"descargas": items, "activas": sum(1 for d in items if d["estado"] == "en_curso")}

    @router.delete("/modelos/descargas/{did}")
    def quitar_descarga(did: str, x_api_key: Optional[str] = Header(default=None)):
        web._check_web_auth(x_api_key)
        with _desc_lock:
            d = _descargas.get(did)
            if not d:
                raise HTTPException(status_code=404, detail="Descarga no encontrada")
            if d["estado"] == "en_curso":
                ev = _cancelar.get(did)
                if ev:
                    ev.set()
                return {"ok": True, "cancelando": did}
            _descargas.pop(did, None)
        _desc_guardar()
        return {"ok": True, "quitada": did}

    # ---------------- prueba de video (modelo de imagen a video)
    def _worker_video(proj: Dict[str, Any], rec: Dict[str, Any], img: Path) -> None:
        d = _video_dir(proj)
        f = d / f"{rec['id']}.json"
        try:
            if not lora._comfy_online():
                rec["fase"] = "Arrancando ComfyUI"
                _write_json(f, rec)
                if not web.eng.restart_comfy_adaptive("Pruebas > Video"):
                    raise RuntimeError("ComfyUI no arranca: revisa el panel")
            rec["fase"] = "Generando el video (unos minutos)"
            _write_json(f, rec)
            neg = rec["negativo"] or web.eng.NEG_VID
            t0 = time.time()
            r = video_fn(str(img), rec["prompt"], neg, f"prueba_{rec['id']}", int(rec["duracion"]))
            src = Path(r["path"])
            dst = d / f"{rec['id']}.mp4"
            shutil.move(str(src), str(dst))
            rec.update(estado="terminada", video=dst.name, gen_sec=r.get("gen_sec") or round(time.time() - t0, 1),
                       semilla=r.get("seed"), mb=round(dst.stat().st_size / 1048576, 1))
        except HTTPException as e:
            rec.update(estado="error", error=str(e.detail))
        except Exception as e:
            rec.update(estado="error", error=str(e))
        finally:
            rec["fase"] = None
            rec["terminado"] = _now()
            try:
                _write_json(f, rec)
            finally:
                _video_estado.update(id=None, proyecto=None)

    @router.get("/projects/{project_id}/pruebas/video")
    def video_lista(project_id: str, x_api_key: Optional[str] = Header(default=None), key: Optional[str] = Query(default=None)):
        web._check_web_auth(x_api_key, key)
        token = (x_api_key or key or "").strip()
        proj = web.get_project(project_id)
        d = _video_dir(proj)
        recs = [r for r in (_read_json(p, None) for p in d.glob("*.json")) if isinstance(r, dict) and r.get("id")] if d.exists() else []
        recs.sort(key=lambda r: r.get("creado") or "", reverse=True)
        return {"pruebas": [_video_out(proj, r, token) for r in recs[:60]], "en_curso": _video_estado["id"],
                "duraciones": [{"frames": k, "texto": v} for k, v in DURACIONES.items()]}

    @router.get("/projects/{project_id}/pruebas/video/{pid}")
    def video_una(project_id: str, pid: str, x_api_key: Optional[str] = Header(default=None), key: Optional[str] = Query(default=None)):
        web._check_web_auth(x_api_key, key)
        proj = web.get_project(project_id)
        if not _RX_ID.fullmatch(pid):
            raise HTTPException(status_code=404, detail="Prueba no encontrada")
        rec = _read_json(_video_dir(proj) / f"{pid}.json", None)
        if not isinstance(rec, dict):
            raise HTTPException(status_code=404, detail="Prueba no encontrada")
        return {"prueba": _video_out(proj, rec, (x_api_key or key or "").strip())}

    @router.post("/projects/{project_id}/pruebas/video")
    def video_lanzar(project_id: str, req: VideoPruebaReq, x_api_key: Optional[str] = Header(default=None)):
        web._check_web_auth(x_api_key)
        proj = web.get_project(project_id)
        prompt = (req.prompt or "").strip()
        if not prompt:
            raise HTTPException(status_code=400, detail="Escribe el prompt del movimiento")
        if len(prompt) > 4000 or len(req.negativo or "") > 4000:
            raise HTTPException(status_code=400, detail="Prompt demasiado largo (máximo 4000 caracteres)")
        if req.duracion not in DURACIONES:
            raise HTTPException(status_code=400, detail="Duración no válida")
        img = lora._resolver_fuente(proj, req.fuente, req.archivo)
        if web.eng.get_job_status().get("running"):
            raise HTTPException(status_code=409, detail="Hay una producción de episodios en marcha: espera a que termine")
        if lora._trabajo.state.get("running"):
            raise HTTPException(status_code=503, detail=lora._msg_ocupada())
        with _video_lock:
            if _video_estado["id"]:
                raise HTTPException(status_code=409, detail="Ya hay una prueba de video en marcha: espera a que termine")
            d = _video_dir(proj)
            d.mkdir(parents=True, exist_ok=True)
            pid = time.strftime("%Y%m%d_%H%M%S_") + secrets.token_hex(2)
            inicio = f"{pid}_inicio{img.suffix.lower()}"
            shutil.copy2(img, d / inicio)
            rec = {"id": pid, "creado": _now(), "terminado": None, "estado": "en_curso", "fase": "Preparando",
                   "modelo": f"{MODEL_FILES['VIDEO_MODEL_HIGH']} + {MODEL_FILES['VIDEO_MODEL_LOW']}", "prompt": prompt, "negativo": (req.negativo or "").strip(),
                   "duracion": req.duracion, "segundos": DURACIONES[req.duracion], "fuente": req.fuente, "archivo": img.name,
                   "imagen": inicio, "video": None, "gen_sec": None, "semilla": None, "error": None}
            _write_json(d / f"{pid}.json", rec)
            _video_estado.update(id=pid, proyecto=project_id)
            try:
                threading.Thread(target=_worker_video, args=(proj, rec, d / inicio), name=f"prueba-video-{pid}", daemon=True).start()
            except Exception:
                _video_estado.update(id=None, proyecto=None)
                raise
        return {"ok": True, "prueba": _video_out(proj, rec, (x_api_key or "").strip())}

    @router.delete("/projects/{project_id}/pruebas/video/{pid}")
    def video_borrar(project_id: str, pid: str, x_api_key: Optional[str] = Header(default=None)):
        web._check_web_auth(x_api_key)
        proj = web.get_project(project_id)
        if not _RX_ID.fullmatch(pid):
            raise HTTPException(status_code=404, detail="Prueba no encontrada")
        if _video_estado["id"] == pid:
            raise HTTPException(status_code=409, detail="Esa prueba está en marcha: espera a que termine")
        d = _video_dir(proj)
        rec = _read_json(d / f"{pid}.json", None)
        if not isinstance(rec, dict):
            raise HTTPException(status_code=404, detail="Prueba no encontrada")
        for name in (rec.get("video"), rec.get("imagen"), f"{pid}.json"):
            if name and Path(name).name == name:
                (d / name).unlink(missing_ok=True)
        return {"ok": True, "borrada": pid}

    # ---------------- lo que hay en marcha
    @router.get("/pruebas/trabajo")
    def trabajo(x_api_key: Optional[str] = Header(default=None)):
        web._check_web_auth(x_api_key)
        with _desc_lock:
            act = [{"id": d["id"], "nombre": d["nombre"], "carpeta": d["carpeta"], "bytes": d["bytes"], "bytes_total": d.get("bytes_total")}
                   for d in _activas()]
        return {"video": dict(_video_estado) if _video_estado["id"] else None, "descargas": act,
                "running": bool(_video_estado["id"] or act)}

    return router
