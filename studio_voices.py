"""Voces por personaje para AI Studio.

Cada proyecto es una instancia separada: sus voces son suyas. Para usar una voz en otro proyecto se copia (POST
/projects/{pid}/voices/{slug}/copy), nunca se comparte. El narrador de los episodios es una voz de esta biblioteca
(campo `voice` del proyecto), y /tts recibe proyecto + voz.

Piezas:
  1. Biblioteca de tomas DEL PROYECTO (<local_dir>/voces/<slug>/): una toma de voz real (o diseñada con VoiceDesign) que
     se clona con Qwen3-TTS Base. Al importarla se limpia (24 kHz mono, sin silencios, volumen normalizado), se recorta
     en una pausa natural (<= 15 s) y se transcribe con faster-whisper local: eso es la referencia (ref.wav + ref.txt).
  2. Reparto por proyecto (<local_dir>/reparto.json): cada personaje tiene descripcion (como debe sonar),
     una voz de la biblioteca, velocidad y tono. Se genera una muestra en es/en, se escucha y se aprueba.
     Si luego cambia la voz, la velocidad o el tono, deja de estar aprobado.
  3. Lotes de frases (<local_dir>/audios/<idioma>/<id>.mp3): una lista {id, personaje, texto, idioma} se
     genera en segundo plano con la voz aprobada de cada personaje. Lo ya generado con los mismos parametros
     se salta (index.json guarda la firma de cada frase).
  4. Frases sueltas (<local_dir>/audios/sueltas/<archivo>.mp3 + clips.json): una frase al momento, con la voz de un
     personaje del reparto (su velocidad y tono, aunque no este aprobada) o con una voz de la biblioteca. Para probar
     textos o sacar una linea suelta sin montar un lote.

Rutas HTTP (todas bajo /api/studio, misma autenticacion que el resto de la web):
  GET   /projects/{pid}/voices                    biblioteca del proyecto
  POST  /projects/{pid}/voices                    subir una toma (multipart)
  POST  /projects/{pid}/voices/import-path        importar una toma desde una ruta local (solo X-API-Key)
  POST  /projects/{pid}/voices/design             disenar una voz con una descripcion (VoiceDesign)
  PATCH /projects/{pid}/voices/{slug}             corregir nombre, notas o transcripcion
  POST  /projects/{pid}/voices/{slug}/copy        copiarla a otro proyecto {destino, slug?}
  GET   /projects/{pid}/cast                      reparto
  PUT   /projects/{pid}/cast/{slug}               crear o cambiar un personaje
  POST  /projects/{pid}/cast/{slug}/sample        generar muestra {idioma}
  POST  /projects/{pid}/cast/{slug}/approve       {aprobada}
  POST  /projects/{pid}/lines                     lanzar lote {lineas, rehacer, solo_aprobadas}
  GET   /projects/{pid}/lines                     estado del lote y frases generadas
  POST  /projects/{pid}/lines/stop                parar el lote
  GET   /projects/{pid}/clips                     frases sueltas
  POST  /projects/{pid}/clips                     generar una {texto, idioma, personaje | voz, velocidad, tono, titulo}
  DELETE /projects/{pid}/clips/{archivo}          borrar una
  GET   /projects/{pid}/phrases                   frases plantilla (texto + idioma; luego se elige quien la dice)
  POST  /projects/{pid}/phrases                   crear una {texto, idioma, titulo}
  PUT   /projects/{pid}/phrases/{id}              cambiarla
  DELETE /projects/{pid}/phrases/{id}             borrarla
"""

from __future__ import annotations

import hashlib
import json
import os
import re
import shutil
import subprocess
import sys
import tempfile
import threading
import time
import unicodedata
from pathlib import Path
from typing import Any, Callable, Dict, List, Optional, Tuple

from fastapi import APIRouter, File, Form, Header, HTTPException, Query, UploadFile
from pydantic import BaseModel

import studio_web_api as web
from studio_env import env_value
from studio_paths import FFMPEG_BIN

VOICES_SUBDIR = "voces"                        # <local_dir>/voces/<slug>/ : biblioteca de cada proyecto
# Python con faster-whisper para transcribir las tomas (por defecto, el mismo del servidor) y el modelo de whisper
WHISPER_PY = env_value("WHISPER_PYTHON") or sys.executable
WHISPER_MODEL = env_value("WHISPER_MODEL") or "small"
FFMPEG = FFMPEG_BIN
LANGS = {"es": "Spanish", "en": "English"}
MAX_REF_SEC = 15.0
MAX_UPLOAD_MB = 60
MP3_KBPS = 64          # voz mono: 64 kbps sobra y deja cada frase en unos 8 KB por segundo
MAX_CLIP_CHARS = 1500  # una frase suelta: hasta un parrafo largo (mas texto = mas tiempo de GPU)

DEFAULT_SAMPLE = {
    "es": "Hay caminos que solo se recorren una vez. Escucha bien, porque no pienso repetirlo.",
    "en": "Some roads are only walked once. Listen closely, because I will not say it again.",
}

# synth(text, language, ref_wav, ref_txt) -> (waveform, sample_rate). Lo pone el servidor (gpu_lock + modelo).
SynthFn = Callable[[str, str, str, str], Tuple[Any, int]]
ReleaseFn = Callable[[], None]
# design(text, language, instruct) -> (waveform, sample_rate): Qwen3-TTS VoiceDesign, una voz nueva a partir de una descripcion.
DesignFn = Callable[[str, str, str], Tuple[Any, int]]


def slug(s: str) -> str:
    s = unicodedata.normalize("NFKD", (s or "").lower().strip())
    s = "".join(c for c in s if not unicodedata.combining(c))
    s = re.sub(r"[^a-z0-9]+", "_", s).strip("_")
    return s or "voz"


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


def _ffmpeg(args: List[str]) -> None:
    res = subprocess.run([FFMPEG, "-y", "-hide_banner", "-loglevel", "error", *args], capture_output=True, text=True)
    if res.returncode != 0:
        raise HTTPException(status_code=500, detail=f"ffmpeg: {res.stderr.strip()[:400]}")


def _duration(p: Path) -> float:
    try:
        import soundfile as sf
        info = sf.info(str(p))
        return round(info.frames / float(info.samplerate), 2)
    except Exception:
        return 0.0


# --------------------------------------------------------------------------------------------- biblioteca
_lib_lock = threading.Lock()


def secrets_token() -> str:
    import secrets
    return secrets.token_hex(4)


def project_voices_dir(proj: Dict[str, Any]) -> Path:
    return Path(proj["local_dir"]) / VOICES_SUBDIR


class VoiceLibrary:
    """Biblioteca de tomas de UN proyecto: <local_dir>/voces/<slug>/ (ref.wav, ref.txt, meta.json, toma_original.*)."""

    def __init__(self, root: Path):
        self.root = root

    def get(self, vslug: str) -> Optional[Dict[str, Any]]:
        vslug = (vslug or "").lower()
        if not vslug or not re.fullmatch(r"[a-z0-9_\-]+", vslug):
            return None
        d = self.root / vslug
        if not (d / "ref.wav").exists():
            return None
        meta = _read_json(d / "meta.json", {})
        txt = (d / "ref.txt").read_text(encoding="utf-8-sig").strip() if (d / "ref.txt").exists() else ""
        return {
            "slug": vslug, "nombre": meta.get("nombre") or vslug.capitalize(), "genero": meta.get("genero", ""),
            "notas": meta.get("notas", ""), "idioma": meta.get("idioma", ""), "origen": meta.get("origen", "toma"),
            "creada": meta.get("creada", ""), "ref_wav": str(d / "ref.wav"), "ref_txt": txt,
            "duracion": _duration(d / "ref.wav"), "editable": True, "instruccion": meta.get("instruccion", ""),
            "copiada_de": meta.get("copiada_de", ""),
        }

    def all(self) -> List[Dict[str, Any]]:
        if not self.root.exists():
            return []
        out = [self.get(d.name) for d in sorted(self.root.iterdir()) if d.is_dir()]
        return [v for v in out if v]

    def copy_to(self, vslug: str, dest: "VoiceLibrary", new_slug: str, origen_txt: str) -> Dict[str, Any]:
        """Clona una voz en la biblioteca de otro proyecto. Conserva las fechas de los archivos (copy2), asi que la
        voz copiada tiene la misma firma: aprobar con ella da el mismo resultado que en el proyecto de origen."""
        v = self.get(vslug)
        if not v:
            raise HTTPException(status_code=404, detail=f"Voz '{vslug}' no encontrada en este proyecto")
        new_slug = slug(new_slug or vslug)
        dst = dest.root / new_slug
        with _lib_lock:
            if (dst / "ref.wav").exists():
                raise HTTPException(status_code=409, detail=f"El proyecto destino ya tiene una voz '{new_slug}': elige otro nombre")
            dest.root.mkdir(parents=True, exist_ok=True)
            shutil.copytree(self.root / v["slug"], dst, copy_function=shutil.copy2, dirs_exist_ok=True)
            meta = _read_json(dst / "meta.json", {})
            meta.update({"slug": new_slug, "copiada_de": origen_txt, "copiada_en": _now()})
            meta.setdefault("nombre", v["nombre"])
            _write_json(dst / "meta.json", meta)
        return dest.get(new_slug)

    def ref_version(self, vslug: str) -> str:
        v = self.get(vslug)
        if not v:
            return ""
        p = Path(v["ref_wav"])
        return f"{p.stat().st_mtime_ns if p.exists() else 0}:{hashlib.sha1(v['ref_txt'].encode('utf-8')).hexdigest()[:10]}"

    def import_take(self, vslug: str, src: Path, nombre: str = "", genero: str = "", notas: str = "", idioma: str = "",
                    inicio: float = 0.0, max_seg: float = MAX_REF_SEC, transcripcion: str = "",
                    origen: str = "toma", extra: Optional[Dict[str, Any]] = None) -> Dict[str, Any]:
        vslug = slug(vslug or nombre)
        if not src.exists():
            raise HTTPException(status_code=400, detail=f"No existe la toma: {src}")
        max_seg = max(4.0, min(30.0, float(max_seg or MAX_REF_SEC)))
        with _lib_lock:
            d = self.root / vslug
            d.mkdir(parents=True, exist_ok=True)
            orig = d / f"toma_original{src.suffix.lower() or '.wav'}"
            for old in d.glob("toma_original.*"):
                if old != orig:
                    old.unlink(missing_ok=True)
            if src.resolve() != orig.resolve():
                shutil.copy2(src, orig)
            # 1) limpia: 24 kHz mono, sin silencio al principio ni al final, volumen normalizado (max 60 s)
            clean = d / "limpia.wav"
            trim = "silenceremove=start_periods=1:start_duration=0.05:start_threshold=-45dB"
            _ffmpeg(["-ss", f"{max(0.0, float(inicio or 0)):.2f}", "-i", str(orig), "-t", "60",
                     "-af", f"{trim},areverse,{trim},areverse,loudnorm=I=-18:TP=-2:LRA=11",
                     "-ar", "24000", "-ac", "1", "-c:a", "pcm_s16le", str(clean)])
            # 2) transcribe con tiempos y corta en la ultima pausa antes de max_seg
            texto, corte = (transcripcion or "").strip(), None
            if not texto:
                segs, lang = _whisper_segments(clean, idioma or None)
                elegidos = []
                for s0, s1, t in segs:
                    if elegidos and s1 > max_seg:
                        break
                    elegidos.append((s0, s1, t))
                if elegidos:
                    corte = min(30.0, elegidos[-1][1] + 0.15)
                    texto = " ".join(t for _, _, t in elegidos).strip()
                idioma = idioma or lang or ""
            ref = d / "ref.wav"
            _ffmpeg(["-i", str(clean), "-t", f"{corte or (30.0 if transcripcion else max_seg):.2f}",
                     "-ar", "24000", "-ac", "1", "-c:a", "pcm_s16le", str(ref)])
            clean.unlink(missing_ok=True)
            (d / "ref.txt").write_text(texto, encoding="utf-8")
            meta = _read_json(d / "meta.json", {})
            meta.update({
                "slug": vslug, "nombre": nombre or meta.get("nombre") or vslug.capitalize(),
                "genero": genero or meta.get("genero", ""), "notas": notas or meta.get("notas", ""),
                "idioma": idioma or meta.get("idioma", ""), "origen": origen, "toma_original": orig.name,
                "creada": meta.get("creada") or _now(), "actualizada": _now(),
                **(extra or {}),
            })
            _write_json(d / "meta.json", meta)
        v = self.get(vslug)
        if not v["ref_txt"]:
            v["aviso"] = "No se pudo transcribir la toma: escribe su texto con PATCH /voices/{slug} antes de usarla"
        return v

    def update(self, vslug: str, nombre: Optional[str], genero: Optional[str], notas: Optional[str], ref_txt: Optional[str]) -> Dict[str, Any]:
        d = self.root / vslug
        if not re.fullmatch(r"[a-z0-9_\-]+", vslug or "") or not (d / "ref.wav").exists():
            raise HTTPException(status_code=404, detail=f"Voz '{vslug}' no encontrada en este proyecto")
        with _lib_lock:
            meta = _read_json(d / "meta.json", {})
            for k, val in (("nombre", nombre), ("genero", genero), ("notas", notas)):
                if val is not None:
                    meta[k] = val.strip()
            meta["actualizada"] = _now()
            _write_json(d / "meta.json", meta)
            if ref_txt is not None:
                (d / "ref.txt").write_text(ref_txt.strip(), encoding="utf-8")
        return self.get(vslug)


def resolve_project_voice(project_id: str, name: str) -> Optional[Dict[str, str]]:
    """Para /tts: una voz de la biblioteca de ESE proyecto (ref_wav + ref_txt), o None."""
    try:
        proj = web.get_project(project_id)
    except HTTPException:
        return None
    v = VoiceLibrary(project_voices_dir(proj)).get(name)
    if v and v["ref_txt"]:
        return {"ref_wav": v["ref_wav"], "ref_txt": v["ref_txt"]}
    return None


def _whisper_segments(wav: Path, idioma: Optional[str]) -> Tuple[List[Tuple[float, float, str]], str]:
    code = (
        "import sys, json\n"
        "from faster_whisper import WhisperModel\n"
        "m = WhisperModel(sys.argv[3], device='cpu', compute_type='int8')\n"
        "lang = sys.argv[2] or None\n"
        "segs, info = m.transcribe(sys.argv[1], language=lang, beam_size=3)\n"
        "print(json.dumps({'lang': info.language, 'segs': [[s.start, s.end, s.text.strip()] for s in segs]}, ensure_ascii=False))\n"
    )
    env = {**os.environ, "PYTHONIOENCODING": "utf-8"}
    try:
        res = subprocess.run([WHISPER_PY, "-c", code, str(wav), idioma or "", WHISPER_MODEL], capture_output=True, text=True,
                             encoding="utf-8", timeout=240, env=env)
        data = json.loads(res.stdout.strip().splitlines()[-1])
        return [(float(a), float(b), t) for a, b, t in data["segs"] if t], data.get("lang", "")
    except Exception:
        return [], ""


# --------------------------------------------------------------------------------------------- reparto
def _cast_path(proj: Dict[str, Any]) -> Path:
    return Path(proj["local_dir"]) / "reparto.json"


def _load_cast(proj: Dict[str, Any]) -> Dict[str, Dict[str, Any]]:
    return _read_json(_cast_path(proj), {}).get("personajes", {})


def _save_cast(proj: Dict[str, Any], cast: Dict[str, Dict[str, Any]]) -> None:
    _write_json(_cast_path(proj), {"personajes": cast, "actualizado": _now()})


def _firma(lib: VoiceLibrary, c: Dict[str, Any]) -> str:
    raw = f"{c.get('voz')}|{lib.ref_version(c.get('voz', ''))}|{float(c.get('velocidad', 1.0)):.3f}|{float(c.get('tono', 0.0)):.2f}"
    return hashlib.sha1(raw.encode("utf-8")).hexdigest()[:16]


def _find_char(cast: Dict[str, Dict[str, Any]], who: str) -> Optional[str]:
    k = slug(who)
    if k in cast:
        return k
    for key, c in cast.items():
        if slug(c.get("nombre", "")) == k or k in [slug(a) for a in c.get("alias", [])]:
            return key
    return None


def render_mp3(wav, sr: int, out_mp3: Path, velocidad: float = 1.0, tono: float = 0.0, kbps: int = MP3_KBPS) -> float:
    """Pasa la forma de onda a MP3 mono aplicando tono (semitonos) y velocidad. Devuelve la duracion final."""
    import soundfile as sf
    out_mp3.parent.mkdir(parents=True, exist_ok=True)
    fd, tmp = tempfile.mkstemp(suffix=".wav")
    os.close(fd)
    try:
        sf.write(tmp, wav, sr)
        filt = []
        if abs(tono) >= 0.05:
            f = 2 ** (float(tono) / 12.0)
            filt += [f"asetrate={int(sr * f)}", f"aresample={sr}", f"atempo={1.0 / f:.5f}"]
        v = max(0.5, min(2.0, float(velocidad or 1.0)))
        if abs(v - 1.0) >= 0.005:
            filt.append(f"atempo={v:.4f}")
        cut = "silenceremove=start_periods=1:start_duration=0.03:start_threshold=-50dB"
        filt += [cut, "areverse", cut, "areverse", "apad=pad_dur=0.12", "loudnorm=I=-16:TP=-1.5:LRA=11"]
        tmp_out = out_mp3.with_suffix(".tmp.mp3")
        _ffmpeg(["-i", tmp, "-af", ",".join(filt), "-ar", "24000", "-ac", "1", "-c:a", "libmp3lame", "-b:a", f"{kbps}k", str(tmp_out)])
        os.replace(tmp_out, out_mp3)
    finally:
        os.unlink(tmp)
    return _duration(out_mp3) or round(len(wav) / float(sr) / v, 2)


# --------------------------------------------------------------------------------------------- lotes
class LineJob:
    def __init__(self):
        self.lock = threading.Lock()
        self.state: Dict[str, Any] = {"running": False}
        self.stop = threading.Event()


_jobs: Dict[str, LineJob] = {}


def _job(pid: str) -> LineJob:
    if pid not in _jobs:
        _jobs[pid] = LineJob()
    return _jobs[pid]


# --------------------------------------------------------------------------------------------- HTTP
class CastEntry(BaseModel):
    nombre: Optional[str] = None
    descripcion: Optional[str] = None
    voz: Optional[str] = None
    velocidad: Optional[float] = None
    tono: Optional[float] = None
    muestra_es: Optional[str] = None
    muestra_en: Optional[str] = None
    alias: Optional[List[str]] = None


class SampleReq(BaseModel):
    idioma: str = "es"
    texto: Optional[str] = None


class ApproveReq(BaseModel):
    aprobada: bool = True


class LineItem(BaseModel):
    id: str
    personaje: str
    texto: str
    idioma: str = "es"


class LinesReq(BaseModel):
    lineas: List[LineItem]
    rehacer: bool = False
    solo_aprobadas: bool = True


class ClipReq(BaseModel):
    texto: str
    idioma: str = "es"
    personaje: str = ""                  # slug o nombre del reparto: su voz, velocidad y tono
    voz: str = ""                        # o una voz de la biblioteca directamente
    velocidad: Optional[float] = None    # solo con voz directa
    tono: Optional[float] = None         # solo con voz directa
    titulo: str = ""
    frase: str = ""                      # id de la frase plantilla de la que sale (Estudio > Frases)
    prueba: bool = False                 # Pruebas > Voz: se guarda en <local_dir>\pruebas\voz, no en la Biblioteca


class PhraseReq(BaseModel):
    texto: str
    idioma: str = "es"
    titulo: str = ""


def _phrases_path(proj: Dict[str, Any]) -> Path:
    return Path(proj["local_dir"]) / "frases.json"


def _clips_dir(proj: Dict[str, Any], prueba: bool = False) -> Path:
    # Las pruebas de voz (Pruebas > Voz) van aparte para no llenar la Biblioteca de Audio
    return Path(proj["local_dir"]) / ("pruebas/voz" if prueba else "audios/sueltas")


class VoicePatch(BaseModel):
    nombre: Optional[str] = None
    genero: Optional[str] = None
    notas: Optional[str] = None
    ref_txt: Optional[str] = None


class DesignReq(BaseModel):
    slug: str = ""
    nombre: str
    instruccion: str          # como suena: edad, genero, timbre, ritmo, emocion (mejor en ingles)
    texto: str                # lo que dice la toma (10-15 s); sirve luego para clonar en cualquier idioma
    idioma: str = "es"
    genero: str = ""
    notas: str = ""


class ImportPathReq(BaseModel):
    slug: str = ""
    nombre: str = ""
    ruta: str
    genero: str = ""
    notas: str = ""
    idioma: str = ""
    inicio: float = 0.0
    max_seg: float = MAX_REF_SEC
    transcripcion: str = ""


class CopyReq(BaseModel):
    destino: str              # id del proyecto al que se copia
    slug: str = ""            # nombre de la voz en el destino (por defecto, el mismo)


def build_voices_router(synth: SynthFn, release: ReleaseFn, design: Optional[DesignFn] = None) -> APIRouter:
    router = APIRouter(prefix="/api/studio", tags=["AI Studio Voces"])

    def lib_of(proj: Dict[str, Any]) -> VoiceLibrary:
        return VoiceLibrary(project_voices_dir(proj))

    def voice_out(v: Dict[str, Any], token: str) -> Dict[str, Any]:
        o = {k: v[k] for k in ("slug", "nombre", "genero", "notas", "idioma", "origen", "creada", "ref_txt", "duracion",
                               "editable", "instruccion", "copiada_de")}
        o["audio_url"] = web._media_url(Path(v["ref_wav"]), token)
        return o

    def cast_out(lib: VoiceLibrary, key: str, c: Dict[str, Any], token: str) -> Dict[str, Any]:
        v = lib.get(c.get("voz", ""))
        firma = _firma(lib, c) if v else ""
        aprobada = bool(c.get("aprobada_firma")) and c.get("aprobada_firma") == firma
        muestras = {}
        for lang in LANGS:
            p = Path(c.get("muestras", {}).get(lang, "") or "")
            ok = p.is_file() and c.get("muestras_firma", {}).get(lang) == firma
            muestras[lang] = {"url": web._media_url(p, token) if ok else None, "texto": c.get(f"muestra_{lang}") or DEFAULT_SAMPLE[lang]}
        return {
            "slug": key, "nombre": c.get("nombre") or key, "descripcion": c.get("descripcion", ""), "alias": c.get("alias", []),
            "voz": c.get("voz", ""), "voz_nombre": v["nombre"] if v else "", "voz_existe": bool(v),
            "velocidad": float(c.get("velocidad", 1.0)), "tono": float(c.get("tono", 0.0)),
            "aprobada": aprobada, "muestras": muestras, "actualizado": c.get("actualizado", ""),
        }

    # El modelo se descarga 60 s despues del ultimo uso: varias muestras seguidas no lo recargan cada vez (~30 s).
    release_timer: Dict[str, Optional[threading.Timer]] = {"t": None}

    def release_later(delay: float = 60.0) -> None:
        if release_timer["t"]:
            release_timer["t"].cancel()
        release_timer["t"] = threading.Timer(delay, release)
        release_timer["t"].daemon = True
        release_timer["t"].start()

    def synth_to(lib: VoiceLibrary, text: str, lang: str, c: Dict[str, Any], out: Path) -> float:
        if release_timer["t"]:
            release_timer["t"].cancel()
        v = lib.get(c.get("voz", ""))
        if not v:
            raise HTTPException(status_code=400, detail=f"La voz '{c.get('voz', '')}' no esta en la biblioteca de este proyecto")
        if not v["ref_txt"]:
            raise HTTPException(status_code=400, detail=f"La voz '{v['slug']}' no tiene transcripcion")
        wav, sr = synth(text, LANGS.get(lang, "Spanish"), v["ref_wav"], v["ref_txt"])
        return render_mp3(wav, sr, out, float(c.get("velocidad", 1.0)), float(c.get("tono", 0.0)))

    # ---------------- biblioteca del proyecto
    @router.get("/projects/{project_id}/voices")
    def list_voices(project_id: str, x_api_key: Optional[str] = Header(default=None), key: Optional[str] = Query(default=None)):
        web._check_web_auth(x_api_key, key)
        token = (x_api_key or key or "").strip()
        lib = lib_of(web.get_project(project_id))
        return {"project_id": project_id, "voices": [voice_out(v, token) for v in lib.all()], "dir": str(lib.root)}

    @router.post("/projects/{project_id}/voices")
    async def upload_voice(
        project_id: str,
        file: UploadFile = File(...), nombre: str = Form(""), slug_: str = Form("", alias="slug"), genero: str = Form(""),
        notas: str = Form(""), idioma: str = Form(""), inicio: float = Form(0.0), max_seg: float = Form(MAX_REF_SEC),
        transcripcion: str = Form(""), x_api_key: Optional[str] = Header(default=None),
    ):
        web._check_web_auth(x_api_key)
        lib = lib_of(web.get_project(project_id))
        data = await file.read()
        if len(data) > MAX_UPLOAD_MB * 1024 * 1024:
            raise HTTPException(status_code=413, detail=f"La toma pasa de {MAX_UPLOAD_MB} MB")
        suffix = Path(file.filename or "toma.wav").suffix.lower() or ".wav"
        fd, tmp = tempfile.mkstemp(suffix=suffix)
        os.close(fd)
        try:
            Path(tmp).write_bytes(data)
            v = lib.import_take(slug_ or nombre or Path(file.filename or "toma").stem, Path(tmp), nombre, genero, notas, idioma, inicio, max_seg, transcripcion)
        finally:
            os.unlink(tmp)
        return {"ok": True, "voice": voice_out(v, (x_api_key or "").strip()), "aviso": v.get("aviso")}

    @router.post("/projects/{project_id}/voices/import-path")
    def import_voice_path(project_id: str, req: ImportPathReq, x_api_key: Optional[str] = Header(default=None)):
        if not web._same((x_api_key or "").strip(), web.DEFAULT_API_KEY):
            raise HTTPException(status_code=401, detail="Solo con X-API-Key (automatizacion local)")
        lib = lib_of(web.get_project(project_id))
        v = lib.import_take(req.slug or req.nombre or Path(req.ruta).stem, Path(req.ruta), req.nombre, req.genero, req.notas,
                            req.idioma, req.inicio, req.max_seg, req.transcripcion)
        return {"ok": True, "voice": voice_out(v, x_api_key), "aviso": v.get("aviso")}

    @router.post("/projects/{project_id}/voices/design")
    def design_voice(project_id: str, req: DesignReq, x_api_key: Optional[str] = Header(default=None)):
        """Crea una toma sintetica con Qwen3-TTS VoiceDesign a partir de una descripcion y la guarda en la biblioteca del
        proyecto. Repetirlo con el mismo slug da otra version de la voz (cada diseno sale algo distinto)."""
        web._check_web_auth(x_api_key)
        lib = lib_of(web.get_project(project_id))
        if design is None:
            raise HTTPException(status_code=501, detail="Este servidor no tiene el modelo VoiceDesign")
        if not req.instruccion.strip() or len(req.texto.strip()) < 20:
            raise HTTPException(status_code=400, detail="Hace falta una descripcion y un texto de 10-15 s")
        t0 = time.time()
        wav, sr = design(req.texto.strip(), LANGS.get(req.idioma, "Spanish"), req.instruccion.strip())
        fd, tmp = tempfile.mkstemp(suffix=".wav")
        os.close(fd)
        try:
            import soundfile as sf
            sf.write(tmp, wav, sr)
            v = lib.import_take(req.slug or req.nombre, Path(tmp), req.nombre, req.genero, req.notas or "Voz diseñada (Qwen3-TTS VoiceDesign)",
                                req.idioma, 0.0, 30.0, req.texto.strip(), origen="diseño", extra={"instruccion": req.instruccion.strip()})
        finally:
            os.unlink(tmp)
        return {"ok": True, "voice": voice_out(v, (x_api_key or "").strip()), "gen_sec": round(time.time() - t0, 1)}

    @router.patch("/projects/{project_id}/voices/{vslug}")
    def patch_voice(project_id: str, vslug: str, req: VoicePatch, x_api_key: Optional[str] = Header(default=None)):
        web._check_web_auth(x_api_key)
        lib = lib_of(web.get_project(project_id))
        v = lib.update(slug(vslug), req.nombre, req.genero, req.notas, req.ref_txt)
        return {"ok": True, "voice": voice_out(v, (x_api_key or "").strip())}

    @router.post("/projects/{project_id}/voices/{vslug}/copy")
    def copy_voice(project_id: str, vslug: str, req: CopyReq, x_api_key: Optional[str] = Header(default=None)):
        """Copia (clona) una voz de este proyecto a la biblioteca de otro. Es la unica forma de usarla alli."""
        web._check_web_auth(x_api_key)
        src = web.get_project(project_id)
        dst = web.get_project(req.destino)
        if dst["id"] == src["id"]:
            raise HTTPException(status_code=400, detail="Elige otro proyecto: la voz ya esta en este")
        v = lib_of(src).copy_to(slug(vslug), lib_of(dst), req.slug, f"{src['id']}/{slug(vslug)}")
        return {"ok": True, "destino": dst["id"], "voice": voice_out(v, (x_api_key or "").strip())}

    # ---------------- reparto
    @router.get("/projects/{project_id}/cast")
    def get_cast(project_id: str, x_api_key: Optional[str] = Header(default=None), key: Optional[str] = Query(default=None)):
        web._check_web_auth(x_api_key, key)
        token = (x_api_key or key or "").strip()
        proj = web.get_project(project_id)
        lib = lib_of(proj)
        cast = _load_cast(proj)
        return {"project_id": project_id, "personajes": [cast_out(lib, k, c, token) for k, c in cast.items()],
                "voces": [voice_out(v, token) for v in lib.all()]}

    @router.put("/projects/{project_id}/cast/{cslug}")
    def put_cast(project_id: str, cslug: str, req: CastEntry, x_api_key: Optional[str] = Header(default=None)):
        web._check_web_auth(x_api_key)
        proj = web.get_project(project_id)
        lib = lib_of(proj)
        cast = _load_cast(proj)
        key = slug(cslug)
        c = cast.get(key, {"nombre": req.nombre or cslug, "creado": _now()})
        if req.voz is not None and req.voz and not lib.get(req.voz):
            raise HTTPException(status_code=400, detail=f"La voz '{req.voz}' no esta en la biblioteca de este proyecto")
        for fld in ("nombre", "descripcion", "voz", "muestra_es", "muestra_en", "alias"):
            val = getattr(req, fld)
            if val is not None:
                c[fld] = val
        if req.velocidad is not None:
            c["velocidad"] = max(0.6, min(1.5, float(req.velocidad)))
        if req.tono is not None:
            c["tono"] = max(-6.0, min(6.0, float(req.tono)))
        c["actualizado"] = _now()
        cast[key] = c
        _save_cast(proj, cast)
        return {"ok": True, "personaje": cast_out(lib, key, c, (x_api_key or "").strip())}

    @router.post("/projects/{project_id}/cast/{cslug}/sample")
    def make_sample(project_id: str, cslug: str, req: SampleReq, x_api_key: Optional[str] = Header(default=None)):
        web._check_web_auth(x_api_key)
        proj = web.get_project(project_id)
        lib = lib_of(proj)
        cast = _load_cast(proj)
        key = slug(cslug)
        if key not in cast:
            raise HTTPException(status_code=404, detail=f"Personaje '{key}' no esta en el reparto")
        lang = req.idioma if req.idioma in LANGS else "es"
        c = cast[key]
        text = (req.texto or c.get(f"muestra_{lang}") or DEFAULT_SAMPLE[lang]).strip()
        if req.texto:
            c[f"muestra_{lang}"] = text
        out = Path(proj["local_dir"]) / "reparto" / key / f"muestra_{lang}.mp3"
        t0 = time.time()
        try:
            dur = synth_to(lib, text, lang, c, out)
        finally:
            release_later()
        c.setdefault("muestras", {})[lang] = str(out)
        c.setdefault("muestras_firma", {})[lang] = _firma(lib, c)
        cast[key] = c
        _save_cast(proj, cast)
        return {"ok": True, "duracion": dur, "gen_sec": round(time.time() - t0, 1), "personaje": cast_out(lib, key, c, (x_api_key or "").strip())}

    @router.post("/projects/{project_id}/cast/{cslug}/approve")
    def approve(project_id: str, cslug: str, req: ApproveReq, x_api_key: Optional[str] = Header(default=None)):
        web._check_web_auth(x_api_key)
        proj = web.get_project(project_id)
        lib = lib_of(proj)
        cast = _load_cast(proj)
        key = slug(cslug)
        if key not in cast:
            raise HTTPException(status_code=404, detail=f"Personaje '{key}' no esta en el reparto")
        c = cast[key]
        if req.aprobada and not lib.get(c.get("voz", "")):
            raise HTTPException(status_code=400, detail="Asigna una voz antes de aprobar")
        c["aprobada_firma"] = _firma(lib, c) if req.aprobada else ""
        c["aprobada_en"] = _now() if req.aprobada else ""
        _save_cast(proj, cast)
        return {"ok": True, "personaje": cast_out(lib, key, c, (x_api_key or "").strip())}

    # ---------------- lotes de frases
    @router.post("/projects/{project_id}/lines")
    def start_lines(project_id: str, req: LinesReq, x_api_key: Optional[str] = Header(default=None)):
        web._check_web_auth(x_api_key)
        proj = web.get_project(project_id)
        lib = lib_of(proj)
        job = _job(project_id)
        with job.lock:
            if job.state.get("running"):
                raise HTTPException(status_code=409, detail="Ya hay un lote en marcha en este proyecto")
            cast = _load_cast(proj)
            plan, sin_voz = [], {}
            for ln in req.lineas:
                lang = ln.idioma if ln.idioma in LANGS else "es"
                key = _find_char(cast, ln.personaje)
                c = cast.get(key) if key else None
                ok = c is not None and lib.get(c.get("voz", "")) is not None
                if ok and req.solo_aprobadas:
                    ok = c.get("aprobada_firma") == _firma(lib, c)
                if not ok:
                    sin_voz[ln.personaje] = sin_voz.get(ln.personaje, 0) + 1
                    continue
                if not re.fullmatch(r"[A-Za-z0-9_\-]{1,80}", ln.id):
                    raise HTTPException(status_code=400, detail=f"id de frase no valido: {ln.id}")
                plan.append((ln.id, key, ln.texto.strip(), lang))
            job.stop.clear()
            job.state = {"running": True, "total": len(plan), "hechas": 0, "saltadas": 0, "fallidas": [],
                         "actual": "", "inicio": _now(), "fin": "", "sin_voz": sin_voz, "rehacer": req.rehacer}
        threading.Thread(target=_run_lines, args=(proj, plan, req.rehacer, job), daemon=True).start()
        return {"ok": True, "total": len(plan), "sin_voz": sin_voz}

    @router.get("/projects/{project_id}/lines")
    def lines_status(project_id: str, x_api_key: Optional[str] = Header(default=None), key: Optional[str] = Query(default=None)):
        web._check_web_auth(x_api_key, key)
        token = (x_api_key or key or "").strip()
        proj = web.get_project(project_id)
        root = Path(proj["local_dir"]) / "audios"
        idx = _read_json(root / "index.json", {})
        archivos = {lang: {i: {**m, "url": web._media_url(root / lang / f"{i}.mp3", token)} for i, m in d.items()} for lang, d in idx.items()}
        return {"job": _job(project_id).state, "dir": str(root), "archivos": archivos}

    @router.post("/projects/{project_id}/lines/stop")
    def lines_stop(project_id: str, x_api_key: Optional[str] = Header(default=None)):
        web._check_web_auth(x_api_key)
        _job(project_id).stop.set()
        return {"ok": True}

    # ---------------- frases sueltas
    clips_lock = threading.Lock()

    def clip_out(cdir: Path, archivo: str, m: Dict[str, Any], token: str) -> Dict[str, Any]:
        return {"archivo": archivo, **m, "url": web._media_url(cdir / archivo, token)}

    @router.get("/projects/{project_id}/clips")
    def list_clips(project_id: str, prueba: bool = Query(default=False), x_api_key: Optional[str] = Header(default=None), key: Optional[str] = Query(default=None)):
        web._check_web_auth(x_api_key, key)
        token = (x_api_key or key or "").strip()
        cdir = _clips_dir(web.get_project(project_id), prueba)
        meta = _read_json(cdir / "clips.json", {})
        clips = [clip_out(cdir, a, m, token) for a, m in meta.items() if (cdir / a).is_file()]
        clips.sort(key=lambda c: c.get("creado", ""), reverse=True)
        return {"dir": str(cdir), "clips": clips}

    @router.post("/projects/{project_id}/clips")
    def make_clip(project_id: str, req: ClipReq, x_api_key: Optional[str] = Header(default=None)):
        web._check_web_auth(x_api_key)
        proj = web.get_project(project_id)
        lib = lib_of(proj)
        text = (req.texto or "").strip()
        if not text:
            raise HTTPException(status_code=400, detail="Escribe el texto de la frase")
        if len(text) > MAX_CLIP_CHARS:
            raise HTTPException(status_code=400, detail=f"Texto demasiado largo ({len(text)} caracteres, maximo {MAX_CLIP_CHARS}): usa un lote")
        lang = req.idioma if req.idioma in LANGS else "es"
        personaje, pslug = "", ""
        if req.personaje.strip():
            cast = _load_cast(proj)
            pslug = _find_char(cast, req.personaje) or ""
            if not pslug:
                raise HTTPException(status_code=404, detail=f"'{req.personaje}' no esta en el reparto de este proyecto")
            c = cast[pslug]
            personaje = c.get("nombre") or pslug
        elif req.voz.strip():
            c = {"voz": req.voz.strip().lower(),
                 "velocidad": max(0.6, min(1.5, float(req.velocidad if req.velocidad is not None else 1.0))),
                 "tono": max(-6.0, min(6.0, float(req.tono if req.tono is not None else 0.0)))}
        else:
            raise HTTPException(status_code=400, detail="Elige un personaje del reparto o una voz de la biblioteca")
        v = lib.get(c.get("voz", ""))
        if not v:
            raise HTTPException(status_code=400, detail=f"La voz '{c.get('voz', '')}' no esta en la biblioteca de este proyecto")
        cdir = _clips_dir(proj, req.prueba)
        archivo = f"{slug(req.titulo or text[:40])[:40]}_{time.strftime('%Y%m%d_%H%M%S')}.mp3"
        t0 = time.time()
        try:
            dur = synth_to(lib, text, lang, c, cdir / archivo)
        finally:
            release_later()
        m = {"titulo": (req.titulo or "").strip() or text[:60], "texto": text, "idioma": lang,
             "personaje": personaje, "personaje_slug": pslug, "voz": v["slug"], "voz_nombre": v["nombre"], "frase": req.frase.strip(),
             "velocidad": float(c.get("velocidad", 1.0)), "tono": float(c.get("tono", 0.0)), "duracion": dur,
             "kb": round((cdir / archivo).stat().st_size / 1024, 1), "gen_sec": round(time.time() - t0, 1), "creado": _now()}
        with clips_lock:
            meta = _read_json(cdir / "clips.json", {})
            meta[archivo] = m
            _write_json(cdir / "clips.json", meta)
        return {"ok": True, "clip": clip_out(cdir, archivo, m, (x_api_key or "").strip())}

    # ---------------- frases plantilla: lo que se dice y en qué idioma; al generar se elige el personaje
    phrases_lock = threading.Lock()

    def clean_phrase(req: PhraseReq) -> Dict[str, str]:
        texto = (req.texto or "").strip()
        if not texto:
            raise HTTPException(status_code=400, detail="Escribe el texto de la frase")
        if len(texto) > MAX_CLIP_CHARS:
            raise HTTPException(status_code=400, detail=f"Texto demasiado largo ({len(texto)} caracteres, maximo {MAX_CLIP_CHARS})")
        return {"texto": texto, "idioma": req.idioma if req.idioma in LANGS else "es", "titulo": (req.titulo or "").strip()[:80]}

    @router.get("/projects/{project_id}/phrases")
    def list_phrases(project_id: str, x_api_key: Optional[str] = Header(default=None)):
        web._check_web_auth(x_api_key)
        return {"frases": _read_json(_phrases_path(web.get_project(project_id)), {}).get("frases", [])}

    @router.post("/projects/{project_id}/phrases")
    def create_phrase(project_id: str, req: PhraseReq, x_api_key: Optional[str] = Header(default=None)):
        web._check_web_auth(x_api_key)
        path = _phrases_path(web.get_project(project_id))
        f = {"id": secrets_token(), **clean_phrase(req), "creada": _now(), "actualizada": _now()}
        with phrases_lock:
            data = _read_json(path, {})
            data["frases"] = [f] + data.get("frases", [])
            _write_json(path, data)
        return {"ok": True, "frase": f}

    @router.put("/projects/{project_id}/phrases/{fid}")
    def update_phrase(project_id: str, fid: str, req: PhraseReq, x_api_key: Optional[str] = Header(default=None)):
        web._check_web_auth(x_api_key)
        path = _phrases_path(web.get_project(project_id))
        with phrases_lock:
            data = _read_json(path, {})
            for f in data.get("frases", []):
                if f.get("id") == fid:
                    f.update({**clean_phrase(req), "actualizada": _now()})
                    _write_json(path, data)
                    return {"ok": True, "frase": f}
        raise HTTPException(status_code=404, detail="Frase no encontrada")

    @router.delete("/projects/{project_id}/phrases/{fid}")
    def delete_phrase(project_id: str, fid: str, x_api_key: Optional[str] = Header(default=None)):
        web._check_web_auth(x_api_key)
        path = _phrases_path(web.get_project(project_id))
        with phrases_lock:
            data = _read_json(path, {})
            antes = len(data.get("frases", []))
            data["frases"] = [f for f in data.get("frases", []) if f.get("id") != fid]
            if len(data["frases"]) == antes:
                raise HTTPException(status_code=404, detail="Frase no encontrada")
            _write_json(path, data)
        return {"ok": True, "borrada": fid}

    @router.delete("/projects/{project_id}/clips/{archivo}")
    def delete_clip(project_id: str, archivo: str, prueba: bool = Query(default=False), x_api_key: Optional[str] = Header(default=None)):
        web._check_web_auth(x_api_key)
        if not re.fullmatch(r"[A-Za-z0-9_\-]{1,120}\.mp3", archivo):
            raise HTTPException(status_code=400, detail="Nombre de archivo no valido")
        cdir = _clips_dir(web.get_project(project_id), prueba)
        with clips_lock:
            meta = _read_json(cdir / "clips.json", {})
            if not (cdir / archivo).is_file() and archivo not in meta:
                raise HTTPException(status_code=404, detail="Frase no encontrada")
            (cdir / archivo).unlink(missing_ok=True)
            meta.pop(archivo, None)
            _write_json(cdir / "clips.json", meta)
        return {"ok": True, "borrado": archivo}

    def _run_lines(proj: Dict[str, Any], plan: List[Tuple[str, str, str, str]], rehacer: bool, job: LineJob) -> None:
        root = Path(proj["local_dir"]) / "audios"
        idx_path = root / "index.json"
        lib = lib_of(proj)
        try:
            for i, (lid, key, text, lang) in enumerate(plan, 1):
                if job.stop.is_set():
                    job.state["detenido"] = True
                    break
                cast = _load_cast(proj)
                c = cast.get(key, {})
                firma = hashlib.sha1(f"{text}|{_firma(lib, c)}|{MP3_KBPS}".encode("utf-8")).hexdigest()[:16]
                out = root / lang / f"{lid}.mp3"
                idx = _read_json(idx_path, {})
                prev = idx.get(lang, {}).get(lid, {})
                job.state["actual"] = f"{i}/{len(plan)} {c.get('nombre', key)}: {text[:60]}"
                if not rehacer and out.exists() and prev.get("firma") == firma:
                    job.state["saltadas"] += 1
                    continue
                try:
                    dur = synth_to(lib, text, lang, c, out)
                    idx = _read_json(idx_path, {})
                    idx.setdefault(lang, {})[lid] = {"personaje": c.get("nombre", key), "texto": text, "firma": firma,
                                                     "duracion": dur, "kb": round(out.stat().st_size / 1024, 1), "creado": _now()}
                    _write_json(idx_path, idx)
                    job.state["hechas"] += 1
                except Exception as e:
                    job.state["fallidas"].append({"id": lid, "idioma": lang, "error": str(getattr(e, "detail", e))[:300]})
        finally:
            try:
                release_later(5.0)
            finally:
                job.state["running"] = False
                job.state["actual"] = ""
                job.state["fin"] = _now()

    return router
