"""AI Studio episode engine (generic). / Motor de episodios de AI Studio.

Each project has its own catalog and episodes:
  <local_dir>/episodes.json                    catalog: numero, titulo, guion, nota, personajes_texto, estado
  <local_dir>/episodios/NNN_slug/              one folder per episode
      storyboard.json                          scenes: narration, characters, image_prompt, video_prompt
      audios/para_NN.wav + para_durs.json      narration per scene (project narrator voice)
      laminas/lamina_NN.png                    start image of each scene (ComfyUI image model)
      clips/clip_NN.mp4                        animated scene (ComfyUI image-to-video model)
      work/                                    title card, subtitles (.ass), intermediate files
      EPNNN_<SLUG>_MASTER.mp4                  final episode
  <local_dir>/personajes/<slug>/               characters: personaje.json, master.png, variants, meta.json

Pipeline per episode: characters -> storyboard -> narration (TTS) -> per scene: image -> video -> last frame (the next
scene starts from it) -> subtitles -> ffmpeg assembly. The episode ends in EN_REVISION until it is approved (HECHA).
Statuses: PENDIENTE, EN_PROGRESO (while producing), EN_REVISION, HECHA.

The GPU work is done by callbacks the server passes in:
  tts_fn(text, voice, filename, project=None, language="Spanish") -> {"path": mp3}
  image_fn(prompt, ref_paths, negative, filename, width=None, height=None) -> {"path": png}
  video_fn(image_path, prompt, negative, filename, length=81, width=None, height=None) -> {"path": mp4}
"""

from __future__ import annotations

import json
import os
import re
import shlex
import shutil
import subprocess
import sys
import threading
import time
import unicodedata
import urllib.parse
import urllib.request
import uuid
from pathlib import Path
from typing import Any, Callable, Dict, List, Optional, Tuple

import studio_paths as paths
from studio_env import env_value

FFMPEG_BIN = paths.FFMPEG_BIN
FFPROBE_BIN = paths.FFPROBE_BIN
COMFY_URL = paths.COMFY_URL
CREATE_NO_WINDOW = 0x08000000 if os.name == "nt" else 0
COMFY_PREFIX = "studio_"            # every file the studio asks ComfyUI to save starts with this

FAST_IMAGES_AUDIO_ONLY = False      # True: still images + narration (no image-to-video)
BURN_SUBTITLES = True               # burn the subtitles into the final video
SUB_MAX_CHARS_PER_LINE = 30
SUB_MAX_LINES = 2
MAX_SCENES = 12                     # scenes per episode with the local storyboard builder (the closing note adds one)

STYLE_BASE = (
    "Clean modern 2D digital illustration, soft natural lighting, harmonious color palette, clear readable shapes, "
    "consistent character design, detailed background, no text, no watermark."
)
NEG_IMG = (
    "text, watermark, logo, signature, blurry, low resolution, jpeg artifacts, deformed anatomy, extra limbs, "
    "extra fingers, duplicate characters, cloned characters, cropped, out of frame"
)
NEG_VID = (
    "blurry, flickering, morphing, deformed anatomy, extra limbs, erratic camera movement, camera zoom, camera pan, "
    "text, watermark, slow motion, frozen frame, moonwalking, turning around, head flipping, dangling legs in flight"
)
# Prepended to each scene's video_prompt when it is animated (the system templates show it as is)
VIDEO_PROMPT_PREFIX = "Smooth natural animation with clear, expressive character movement on a calm, steady background. "

# Sizes per aspect ratio: start image (image model), video (image-to-video model) and final episode
ASPECTS: Dict[str, Dict[str, Tuple[int, int]]] = {
    "9:16": {"image": (768, 1344), "video": (480, 832), "out": (1080, 1920)},
    "16:9": {"image": (1344, 768), "video": (832, 480), "out": (1920, 1080)},
    "1:1": {"image": (1024, 1024), "video": (640, 640), "out": (1080, 1080)},
    "4:5": {"image": (896, 1120), "video": (512, 640), "out": (1080, 1350)},
}

# Character sheet rules per category (the description comes from the character, the style from the project)
CHARACTER_CATEGORIES: Dict[str, Dict[str, str]] = {
    "person": {
        "titulo": "Persona",
        "lock": "A single person, natural human proportions, clear face and hands, simple readable clothing.",
    },
    "animal": {
        "titulo": "Animal",
        "lock": "A single animal with natural anatomy standing on its own feet or paws, no human clothes, no human body.",
    },
    "creature": {
        "titulo": "Criatura",
        "lock": "A single fantasy creature with a clear, memorable silhouette and consistent anatomy.",
    },
    "object": {
        "titulo": "Objeto",
        "lock": "A single object or prop, clean shapes, readable materials, no people, no face unless described.",
    },
}

LANG_NAMES = {"es": "Spanish", "en": "English"}

_state_lock = threading.Lock()
_catalog_lock = threading.Lock()
_stop_event = threading.Event()
_worker_thread: Optional[threading.Thread] = None
_job_logs: List[str] = []
_job_status: Dict[str, Any] = {
    "running": False,
    "mode": "idle",
    "project_id": None,
    "current_episode": None,
    "stage": "idle",
    "detail": "Esperando una orden",
    "progress_pct": 0,
    "last_episode_done": None,
    "awaiting_review_ep": None,
    "started_at": None,
    "last_error": "",
}

TtsFn = Callable[..., Dict[str, Any]]
ImageFn = Callable[..., Dict[str, Any]]
VideoFn = Callable[..., Dict[str, Any]]


# ============================================================================================== text helpers
def norm_text(text: str) -> str:
    """Lowercase without accents, for matching words (the original text is never changed)."""
    nfkd = unicodedata.normalize("NFKD", (text or "").lower())
    return re.sub(r"\s+", " ", "".join(c for c in nfkd if not unicodedata.combining(c))).strip()


def _slug(name: str) -> str:
    s = re.sub(r"[^a-z0-9]+", "_", norm_text(name)).strip("_")
    return s or "x"


slug = _slug


def _now() -> str:
    return time.strftime("%Y-%m-%d %H:%M:%S")


def _read_json(p: Path, default: Any) -> Any:
    try:
        return json.loads(p.read_text(encoding="utf-8"))
    except Exception:
        return default


def _write_json(p: Path, data: Any) -> None:
    p.parent.mkdir(parents=True, exist_ok=True)
    tmp = p.with_name(p.name + f".{uuid.uuid4().hex[:6]}.tmp")
    tmp.write_text(json.dumps(data, ensure_ascii=False, indent=2), encoding="utf-8")
    os.replace(tmp, p)


def _run(args: List[str]) -> None:
    res = subprocess.run(args, capture_output=True, text=True, creationflags=CREATE_NO_WINDOW)
    if res.returncode != 0:
        raise RuntimeError(f"{Path(args[0]).name}: {(res.stderr or res.stdout).strip()[-600:]}")


def _ffmpeg(args: List[str]) -> None:
    _run([FFMPEG_BIN, "-y", "-hide_banner", "-loglevel", "error", *args])


def _concat_line(p: Path) -> str:
    return "file '" + p.resolve().as_posix().replace("'", "'\\''") + "'"


def probe_duration(path: Path) -> float:
    out = subprocess.check_output(
        [FFPROBE_BIN, "-v", "error", "-show_entries", "format=duration", "-of", "default=noprint_wrappers=1:nokey=1", str(path)],
        text=True, creationflags=CREATE_NO_WINDOW,
    ).strip()
    return float(out)


# ============================================================================================== projects and catalog
def local_dir(proj: Dict[str, Any]) -> Path:
    return Path(proj["local_dir"])


def catalog_path(proj: Dict[str, Any]) -> Path:
    return Path(proj.get("catalog_path") or (local_dir(proj) / "episodes.json"))


def episodes_root(proj: Dict[str, Any]) -> Path:
    return Path(proj.get("episodes_dir") or (local_dir(proj) / "episodios"))


def characters_root(proj: Dict[str, Any]) -> Path:
    return Path(proj.get("characters_dir") or (local_dir(proj) / "personajes"))


def aspect_sizes(proj: Dict[str, Any]) -> Dict[str, Tuple[int, int]]:
    return ASPECTS.get(str(proj.get("aspect") or "9:16"), ASPECTS["9:16"])


def project_modules(proj: Dict[str, Any]) -> Dict[str, bool]:
    m = proj.get("modulos") or {}
    return {k: bool(m.get(k, True)) for k in ("tts", "image", "video", "subtitles")}


SAMPLE_CHARACTERS: Dict[str, Dict[str, Any]] = {
    "lucia": {"nombre": "Lucía", "categoria": "person",
              "descripcion": "a cheerful young woman with short curly brown hair, a yellow raincoat, blue jeans and green sneakers"},
    "tomas": {"nombre": "Tomás", "categoria": "person",
              "descripcion": "a calm elderly man with a short grey beard, round glasses, a knitted blue sweater and a brown apron"},
    "nube": {"nombre": "Nube", "categoria": "animal",
             "descripcion": "a small fluffy white dog with floppy ears and a red collar"},
}

SAMPLE_EPISODES: List[Dict[str, Any]] = [
    {
        "numero": 1,
        "titulo": "Episodio 1 — Ejemplo: Un día en el parque",
        "personajes_texto": "Lucía, Nube",
        "guion": (
            "Lucía llega al parque una mañana soleada con su perrita Nube. "
            "Caminan juntas junto al lago mientras los patos nadan despacio. "
            "Nube encuentra una pelota roja debajo de un banco y corre a buscarla. "
            "Lucía se sienta en la hierba y mira pasar las nubes."
        ),
        "nota": "",
    },
    {
        "numero": 2,
        "titulo": "Episodio 2 — Ejemplo: El taller de bicicletas",
        "personajes_texto": "Tomás, Lucía",
        "guion": (
            "Tomás abre su pequeño taller de bicicletas al amanecer. "
            "Lucía entra con una bicicleta azul que tiene la cadena suelta. "
            "Tomás la revisa con calma, ajusta la cadena y pone aceite en los engranajes. "
            "Lucía sale pedaleando por la calle y saluda con la mano."
        ),
        "nota": "Continuará en el próximo episodio.",
    },
    {
        "numero": 3,
        "titulo": "Episodio 3 — Ejemplo: Tarde de lluvia",
        "personajes_texto": "Lucía, Nube",
        "guion": (
            "Empieza a llover y Lucía vuelve a casa con su paraguas amarillo. "
            "Nube la espera junto a la ventana, moviendo la cola. "
            "Lucía prepara una taza de chocolate caliente y se sienta a leer. "
            "Afuera, la lluvia dibuja pequeños círculos en los charcos."
        ),
        "nota": "",
    },
]


def _clean_episode(x: Dict[str, Any]) -> Dict[str, Any]:
    num = int(x.get("numero") or 0)
    return {
        "numero": num,
        "titulo": str(x.get("titulo") or f"Episodio {num}").strip(),
        "estado": str(x.get("estado") or "PENDIENTE").strip().upper(),
        "personajes_texto": str(x.get("personajes_texto") or "").strip(),
        "guion": str(x.get("guion") or "").strip(),
        "nota": str(x.get("nota") or "").strip(),
        **({"ejemplo": True} if x.get("ejemplo") else {}),
        **({"updated_at": x["updated_at"]} if x.get("updated_at") else {}),
    }


def seed_samples(proj: Dict[str, Any]) -> List[Dict[str, Any]]:
    """Writes the 3 sample episodes (and their sample characters, without images) to a project with no catalog."""
    cat = [_clean_episode({**e, "ejemplo": True}) for e in SAMPLE_EPISODES]
    for cslug, info in SAMPLE_CHARACTERS.items():
        p = character_dir(proj, cslug) / CHAR_INFO
        if not p.exists():
            _write_json(p, {**info, "ejemplo": True, "actualizado": _now()})
    _write_json(catalog_path(proj), cat)
    return cat


def drop_sample_characters(proj: Dict[str, Any]) -> None:
    """Removes the sample characters that were never used (no image) once the sample episodes are replaced."""
    for cslug in SAMPLE_CHARACTERS:
        d = character_dir(proj, cslug)
        if _read_json(d / CHAR_INFO, {}).get("ejemplo") and not any(f.suffix.lower() in IMG_EXT for f in d.glob("*")):
            shutil.rmtree(d, ignore_errors=True)


def load_catalog(proj: Dict[str, Any]) -> List[Dict[str, Any]]:
    p = catalog_path(proj)
    with _catalog_lock:
        if not p.exists():
            return seed_samples(proj)
        raw = _read_json(p, [])
    items = raw if isinstance(raw, list) else (raw.get("episodes") or []) if isinstance(raw, dict) else []
    out = [_clean_episode(x) for x in items if isinstance(x, dict) and x.get("numero")]
    return sorted(out, key=lambda x: x["numero"])


def save_catalog(proj: Dict[str, Any], cat: List[Dict[str, Any]]) -> None:
    with _catalog_lock:
        _write_json(catalog_path(proj), sorted([_clean_episode(x) for x in cat], key=lambda x: x["numero"]))


def find_episode(cat: List[Dict[str, Any]], num: int) -> Optional[Dict[str, Any]]:
    return next((x for x in cat if int(x["numero"]) == int(num)), None)


def set_episode_state(proj: Dict[str, Any], num: int, estado: str) -> None:
    cat = load_catalog(proj)
    ep = find_episode(cat, num)
    if ep:
        ep["estado"] = estado
        ep["updated_at"] = _now()
        save_catalog(proj, cat)


def episode_dir(proj: Dict[str, Any], ep: Dict[str, Any]) -> Path:
    num = int(ep["numero"])
    root = episodes_root(proj)
    exact = root / f"{num:03d}_{_slug(ep.get('titulo', ''))[:60]}"
    if not exact.exists() and root.exists():
        for d in sorted(root.glob(f"{num:03d}_*")):
            if d.is_dir():
                return d
    return exact


def master_video_path(ep_dir: Path, ep: Dict[str, Any]) -> Path:
    return ep_dir / f"EP{int(ep['numero']):03d}_{_slug(ep.get('titulo', '')).upper()[:40]}_MASTER.mp4"


# ============================================================================================== characters
CHAR_INFO = "personaje.json"
IMG_EXT = (".png", ".jpg", ".jpeg", ".webp")


def character_dir(proj: Dict[str, Any], cslug: str) -> Path:
    return characters_root(proj) / _slug(cslug)


def load_character_info(proj: Dict[str, Any], cslug: str) -> Dict[str, Any]:
    cslug = _slug(cslug)
    info = _read_json(character_dir(proj, cslug) / CHAR_INFO, {})
    cat = info.get("categoria") if info.get("categoria") in CHARACTER_CATEGORIES else "person"
    return {
        "nombre": info.get("nombre") or cslug.replace("_", " ").capitalize(),
        "descripcion": info.get("descripcion") or "",
        "categoria": cat,
        "referencia_estilo": bool(info.get("referencia_estilo")),
    }


def save_character_info(proj: Dict[str, Any], cslug: str, **fields: Any) -> Dict[str, Any]:
    d = character_dir(proj, cslug)
    info = _read_json(d / CHAR_INFO, {})
    for k in ("nombre", "descripcion", "categoria", "referencia_estilo"):
        if fields.get(k) is not None:
            info[k] = fields[k]
    if info.get("categoria") not in CHARACTER_CATEGORIES:
        info["categoria"] = "person"
    info.pop("ejemplo", None)
    info["actualizado"] = _now()
    _write_json(d / CHAR_INFO, info)
    return load_character_info(proj, cslug)


def get_character_path(proj: Dict[str, Any], cslug: str) -> Optional[Path]:
    d = character_dir(proj, cslug)
    for name in ("master.png", "master.jpg", "master.jpeg", "master.webp"):
        if (d / name).exists():
            return d / name
    return None


def project_character_slugs(proj: Dict[str, Any]) -> List[str]:
    root = characters_root(proj)
    if not root.exists():
        return []
    return sorted(d.name for d in root.iterdir() if d.is_dir() and not d.name.startswith((".", "_")))


def extract_character_slugs(proj: Dict[str, Any], ep: Dict[str, Any], limit: int = 4) -> List[str]:
    """Characters of an episode: the names in personajes_texto, plus project characters named in the script."""
    found: List[str] = []
    raw = str(ep.get("personajes_texto") or "")
    for part in re.split(r"[,;/\n]|\s+y\s+|\s+and\s+|\s+&\s+", raw):
        s = _slug(part.strip()) if part.strip() else ""
        if s and s != "x" and s not in found:
            found.append(s)
    text = f" {norm_text(ep.get('titulo', ''))} {norm_text(ep.get('guion', ''))} "
    for cslug in project_character_slugs(proj):
        if cslug in found:
            continue
        name = norm_text(load_character_info(proj, cslug)["nombre"])
        if name and re.search(rf"\b{re.escape(name)}\b", text):
            found.append(cslug)
    return found[:limit]


def build_character_master_prompt(nombre: str, descripcion: str = "", categoria: str = "person", style: str = "",
                                  custom_note: str = "") -> str:
    """Character sheet prompt: project style + category rules + the character's own description."""
    cat = CHARACTER_CATEGORIES.get(categoria) or CHARACTER_CATEGORIES["person"]
    desc = (descripcion or "").strip() or nombre
    style = (style or STYLE_BASE).strip()
    note = f" Extra direction: {custom_note.strip()}." if (custom_note or "").strip() else ""
    return (
        f"{style} Character design sheet of {desc}, centered full-body three-quarter view on a clean plain light "
        f"background, even soft lighting. {cat['lock']} Keep the art style of the reference images if any. "
        f"Single character, no text, no watermark.{note}"
    )


def character_prompt(proj: Dict[str, Any], cslug: str, custom_note: str = "") -> str:
    info = load_character_info(proj, cslug)
    return build_character_master_prompt(info["nombre"], info["descripcion"], info["categoria"],
                                         str(proj.get("style_prompt") or STYLE_BASE), custom_note)


def get_style_references(proj: Optional[Dict[str, Any]], limit: int = 2, exclude: str = "") -> List[str]:
    """Images the user marked as style reference: the master of each character marked as such."""
    if not proj:
        return []
    out: List[str] = []
    for cslug in project_character_slugs(proj):
        if cslug == exclude or not load_character_info(proj, cslug)["referencia_estilo"]:
            continue
        p = get_character_path(proj, cslug)
        if p:
            out.append(str(p))
        if len(out) >= limit:
            break
    return out


def save_character_image_meta(cdir: Path, filename: str, prompt: str, source: str = "image_model") -> None:
    meta = _read_json(cdir / "meta.json", {})
    meta[filename] = {"prompt": prompt, "source": source, "created_at": _now()}
    _write_json(cdir / "meta.json", meta)


def ensure_character(proj: Dict[str, Any], cslug: str, image_fn: ImageFn, custom_note: str = "", force: bool = False) -> Path:
    """Makes sure a character has a master image; with force, makes a new one (the old one is kept as a variant)."""
    cslug = _slug(cslug)
    if not force:
        existing = get_character_path(proj, cslug)
        if existing:
            return existing
    if not comfy_online():
        restart_comfy_adaptive(f"crear el personaje {cslug}")
    cdir = character_dir(proj, cslug)
    cdir.mkdir(parents=True, exist_ok=True)
    if not (cdir / CHAR_INFO).exists():
        save_character_info(proj, cslug)
    prompt = character_prompt(proj, cslug, custom_note)
    refs = get_style_references(proj, limit=2, exclude=cslug)
    w, h = aspect_sizes(proj)["image"]
    res = image_fn(prompt, refs, NEG_IMG, f"{proj['id']}_char_{cslug}", width=w, height=h)
    master_dst = cdir / "master.png"
    meta = _read_json(cdir / "meta.json", {})
    for old in list(cdir.glob("master.*")):
        var_name = f"variant_{time.strftime('%Y%m%d_%H%M%S')}{old.suffix.lower()}"
        shutil.copy2(old, cdir / var_name)
        if old.name in meta:
            meta[var_name] = meta[old.name]
        old.unlink(missing_ok=True)
    _write_json(cdir / "meta.json", meta)
    shutil.copy2(res["path"], master_dst)
    save_character_image_meta(cdir, master_dst.name, prompt, source="image_model")
    return master_dst


# ============================================================================================== subtitles
# Per-project subtitle style: <local_dir>/subtitulos.json (edited in the web app, Subtitles > Style).
SUB_STYLE_DEFAULT: Dict[str, Any] = {
    "fuente": "Arial", "tamano": 54, "color": "#FFFFFF", "contorno": "#1E1E1E", "grosor": 4.0, "sombra": 1.5,
    "negrita": True, "margen": 270, "max_caracteres": SUB_MAX_CHARS_PER_LINE, "max_lineas": SUB_MAX_LINES,
}
SUB_FONTS = ["Arial", "Segoe UI", "Verdana", "Tahoma", "Trebuchet MS", "Georgia", "Calibri", "Impact", "Comic Sans MS", "DejaVu Sans"]


def clean_subtitle_style(raw: Optional[Dict[str, Any]]) -> Dict[str, Any]:
    """Validates a subtitle style (from the web or the file) and fills the gaps with the default."""
    st = dict(SUB_STYLE_DEFAULT)
    raw = raw or {}

    def num(k: str, lo: float, hi: float, integer: bool = False) -> None:
        try:
            v = max(lo, min(hi, float(raw[k])))
            st[k] = int(round(v)) if integer else round(v, 1)
        except (KeyError, TypeError, ValueError):
            pass

    if str(raw.get("fuente", "")) in SUB_FONTS:
        st["fuente"] = str(raw["fuente"])
    for k in ("color", "contorno"):
        if re.fullmatch(r"#[0-9A-Fa-f]{6}", str(raw.get(k, ""))):
            st[k] = str(raw[k]).upper()
    num("tamano", 24, 110, True)
    num("grosor", 0, 10)
    num("sombra", 0, 8)
    num("margen", 0, 900, True)
    num("max_caracteres", 16, 60, True)
    num("max_lineas", 1, 3, True)
    if isinstance(raw.get("negrita"), bool):
        st["negrita"] = raw["negrita"]
    return st


def load_subtitle_style(root: Optional[Path] = None) -> Dict[str, Any]:
    if root is None:
        return dict(SUB_STYLE_DEFAULT)
    try:
        return clean_subtitle_style(json.loads((Path(root) / "subtitulos.json").read_text(encoding="utf-8")))
    except Exception:
        return dict(SUB_STYLE_DEFAULT)


def _fmt_ass_time(sec: float) -> str:
    sec = max(0.0, sec)
    h, m, s = int(sec // 3600), int((sec % 3600) // 60), int(sec % 60)
    cs = min(99, int(round((sec - int(sec)) * 100)))
    return f"{h}:{m:02d}:{s:02d}.{cs:02d}"


def _wrap_subtitle_chunks(text: str, max_chars: int = SUB_MAX_CHARS_PER_LINE, max_lines: int = SUB_MAX_LINES) -> List[str]:
    """Splits a narration paragraph into short readable chunks of at most `max_lines` lines."""
    lines: List[str] = []
    cur = ""
    for w in text.strip().split():
        cand = f"{cur} {w}".strip() if cur else w
        if len(cand) <= max_chars:
            cur = cand
        else:
            if cur:
                lines.append(cur)
            cur = w
    if cur:
        lines.append(cur)
    return ["\\N".join(lines[i:i + max_lines]) for i in range(0, len(lines), max_lines)] or [text]


def _ass_color(hex_rgb: str, alpha: int = 0) -> str:
    """#RRGGBB -> &HAABBGGRR (ASS stores colors backwards)."""
    h = hex_rgb.lstrip("#").upper()
    return f"&H{alpha:02X}{h[4:6]}{h[2:4]}{h[0:2]}"


def generate_ass_subtitles(scenes: List[Dict[str, Any]], durs: List[float], out_ass: Path,
                           style: Optional[Dict[str, Any]] = None, size: Tuple[int, int] = (1080, 1920)) -> Path:
    """ASS subtitle file for the final video (bottom centered, at most `max_lineas` lines per chunk)."""
    st = clean_subtitle_style(style)
    header = (
        "[Script Info]\nScriptType: v4.00+\n"
        f"PlayResX: {size[0]}\nPlayResY: {size[1]}\nWrapStyle: 2\nScaledBorderAndShadow: yes\n\n"
        "[V4+ Styles]\n"
        "Format: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, "
        "Bold, Italic, Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, "
        "Alignment, MarginL, MarginR, MarginV, Encoding\n"
        f"Style: Default,{st['fuente']},{st['tamano']},{_ass_color(st['color'])},&H0000D7FF,{_ass_color(st['contorno'])},&H64000000,"
        f"{-1 if st['negrita'] else 0},0,0,0,100,100,0,0,1,{st['grosor']},{st['sombra']},2,80,80,{st['margen']},1\n\n"
        "[Events]\nFormat: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text\n"
    )
    events: List[str] = []
    t_cur = 0.0
    for idx, sc in enumerate(scenes):
        slot = float(durs[idx]) if idx < len(durs) else 4.0
        speech = max(0.8, slot - (0.40 if idx < len(scenes) - 1 else 0.10))
        chunks = _wrap_subtitle_chunks(sc.get("narration", ""), int(st["max_caracteres"]), int(st["max_lineas"]))
        total = sum(len(c.replace("\\N", "")) for c in chunks) or 1
        c_t = t_cur
        for ch in chunks:
            ch_dur = speech * (max(1, len(ch.replace("\\N", ""))) / total)
            events.append(f"Dialogue: 0,{_fmt_ass_time(c_t)},{_fmt_ass_time(c_t + ch_dur)},Default,,0,0,0,,{ch}")
            c_t += ch_dur
        t_cur += slot
    out_ass.parent.mkdir(parents=True, exist_ok=True)
    out_ass.write_text(header + "\n".join(events) + "\n", encoding="utf-8")
    return out_ass


# ============================================================================================== storyboard
_DIALOGUE_TOKENS = ("¡", "¿", ":", "«", "“", '"')
_RX_DIALOGUE = re.compile(r"\b(dijo|dice|pregunto|pregunta|respondio|responde|exclamo|grito|susurro|contesto|said|says|asked|asks|replied|shouted|whispered)\b")
_RX_FLY = re.compile(r"\b(vuela|vuelan|volaba|volaban|volo|volando|alas|aletea\w*|planea\w*|fly|flies|flying|flew|soar\w*|glid\w*)\b")
_RX_WALK = re.compile(
    r"\b(camina\w*|anda|andaba|andaban|anduvo|pasea\w*|corre|corren|corria|corrian|corrio|corriendo|salta\w*|trota\w*|"
    r"avanza\w*|se aleja\w*|llega|llegan|llegaba|llego|llegaron|sale|salio|entra|entro|pedalea\w*|persigue|perseguia|"
    r"walk\w*|run|runs|running|ran|jump\w*|stroll\w*|ride|rides|riding|rode|chase\w*)\b"
)


def split_script(guion: str, max_scenes: int = MAX_SCENES) -> List[str]:
    """Splits a script into scene paragraphs: one sentence each, long ones cut at a comma, merged down to max_scenes."""
    text = re.sub(r"\s+", " ", (guion or "").replace("\r", " ")).strip()
    sents = [s.strip() for s in re.split(r"(?<=[.!?…])\s+", text) if s.strip()]
    paras: List[str] = []
    for s in sents:
        if len(s) > 140 and "," in s:
            parts = [p.strip() for p in s.split(",") if p.strip()]
            mid = len(parts) // 2
            paras.append(", ".join(parts[:mid]) + ".")
            paras.append(", ".join(parts[mid:]))
        else:
            paras.append(s)
    max_scenes = max(1, int(max_scenes))
    while len(paras) > max_scenes:
        i = min(range(len(paras) - 1), key=lambda k: len(paras[k]) + len(paras[k + 1]))
        paras[i] = paras[i] + " " + paras[i + 1]
        paras.pop(i + 1)
    return paras


def scene_kind(text: str) -> Dict[str, bool]:
    """Dialogue / flying / walking, detected on the lowercased, accent-free full sentence (any word, any position)."""
    t = norm_text(text)
    return {
        "dialogue": any(tok in text for tok in _DIALOGUE_TOKENS) or bool(_RX_DIALOGUE.search(t)),
        "flying": bool(_RX_FLY.search(t)),
        "walking": bool(_RX_WALK.search(t)),
    }


def build_video_prompt(action: str, who: str, kind: Dict[str, bool]) -> str:
    if kind["flying"]:
        cam = ("Static locked camera, calm still background. Focus the motion on the flying subject moving its wings "
               "briskly, head facing forward, legs tucked in.")
    elif kind["walking"]:
        cam = ("Static locked camera, still background (no pan, no parallax). Focus the motion on the character walking, "
               "running or jumping briskly forward, always facing the direction of travel, never moonwalking.")
    else:
        cam = ("Static locked camera, still background (no zoom, no pan, no moving background effects). Focus the motion on "
               "lively, expressive gestures, body language and clear reactions.")
    if kind["dialogue"]:
        acting = "Dialogue acting: the speaking character opens and moves its mouth naturally while gesturing toward the listener."
    else:
        acting = "Silent acting: mouths stay closed, no talking, no lip movement."
    return f"{cam} Action for {who}: {action} {acting} Keep each character's design and colors consistent, no text."


def build_storyboard_scenes(ep: Dict[str, Any], char_slugs: List[str], style: str = "", target_slides: int = MAX_SCENES,
                            char_desc: Optional[Dict[str, str]] = None) -> List[Dict[str, Any]]:
    """Local storyboard (no LLM): one scene per paragraph of the script, plus the closing note if there is one."""
    titulo = str(ep.get("titulo") or "").strip()
    style = (style or STYLE_BASE).strip()
    char_desc = char_desc or {}
    paras = split_script(str(ep.get("guion") or ""), target_slides)
    nota = str(ep.get("nota") or "").strip()
    if nota:
        paras.append(nota)
    if not paras:
        paras = [titulo or "..."]
    names = {c: norm_text(char_desc.get(c, c).split("(")[0]) for c in char_slugs}
    scenes: List[Dict[str, Any]] = []
    for idx, para in enumerate(paras, start=1):
        t = norm_text(para)
        active = [c for c in char_slugs if (names.get(c) and re.search(rf"\b{re.escape(names[c])}\b", t)) or c.replace("_", " ") in t]
        active = active or list(char_slugs)
        who = ", ".join(char_desc.get(c, c) for c in active) or "the main character"
        kind = scene_kind(para)
        extra = " Flying subject with legs tucked in." if kind["flying"] else ""
        img_prompt = (
            f"{style} Scene {idx} of the story '{titulo}'. Characters: {who}. "
            f"Action to depict: {para}{extra} Full, detailed background that fits the story. "
            f"Every character keeps the exact design, colors and proportions of its reference. Show each character only once."
        )
        scenes.append({
            "index": idx,
            "narration": para,
            "characters": active,
            "is_dialogue": kind["dialogue"],
            "image_prompt": img_prompt,
            "video_prompt": build_video_prompt(para, who, kind),
        })
    return scenes


def _char_descriptions(proj: Dict[str, Any], char_slugs: List[str]) -> Dict[str, str]:
    out = {}
    for c in char_slugs:
        info = load_character_info(proj, c)
        out[c] = f"{info['nombre']} ({info['descripcion']})" if info["descripcion"] else info["nombre"]
    return out


def _normalize_scenes(scenes: List[Dict[str, Any]], char_slugs: List[str], style: str) -> List[Dict[str, Any]]:
    out = []
    for i, sc in enumerate(scenes, start=1):
        narr = str(sc.get("narration") or "").strip()
        if not narr:
            continue
        img = str(sc.get("image_prompt") or narr).strip()
        if style and not img.startswith(style[:40]):
            img = f"{style} {img}"
        kind = scene_kind(narr)
        out.append({
            "index": len(out) + 1,
            "narration": narr,
            "characters": [_slug(c) for c in (sc.get("characters") or char_slugs) if str(c).strip()],
            "is_dialogue": bool(sc.get("is_dialogue", kind["dialogue"])),
            "image_prompt": img,
            "video_prompt": str(sc.get("video_prompt") or build_video_prompt(narr, ", ".join(char_slugs), kind)).strip(),
        })
    return out


def _llm_storyboard(proj: Dict[str, Any], ep: Dict[str, Any], char_slugs: List[str]) -> Optional[List[Dict[str, Any]]]:
    """Optional storyboard with an LLM through OpenRouter (OPENROUTER_API_KEY). None if not configured or it fails."""
    key = env_value("OPENROUTER_API_KEY")
    if not key:
        return None
    style = str(proj.get("style_prompt") or STYLE_BASE)
    sys_prompt = (
        "You are a storyboard artist for short animated videos. Split the script into 6 to 14 short scenes "
        "(one clear visual action each). Keep the narration in the script's own language and wording; image_prompt and "
        "video_prompt in English, concrete poses and a different composition per scene. The video_prompt uses a static "
        "camera and describes the character motion; mouths move only when a character speaks. "
        f"Visual style of the project: {style} "
        "Return ONLY a JSON array: "
        '[{"index":1,"narration":"...","characters":["slug"],"is_dialogue":false,"image_prompt":"...","video_prompt":"..."}]'
    )
    user_prompt = (
        f"Title: {ep.get('titulo', '')}\nCharacters (slugs and descriptions): {json.dumps(_char_descriptions(proj, char_slugs), ensure_ascii=False)}\n"
        f"Script: {ep.get('guion', '')}\nClosing line (last scene, optional): {ep.get('nota', '')}"
    )
    body = json.dumps({
        "model": env_value("OPENROUTER_STORYBOARD_MODEL") or "google/gemini-2.0-flash-001",
        "messages": [{"role": "system", "content": sys_prompt}, {"role": "user", "content": user_prompt}],
        "temperature": 0.4,
    }).encode("utf-8")
    req = urllib.request.Request("https://openrouter.ai/api/v1/chat/completions", data=body, method="POST",
                                 headers={"Authorization": f"Bearer {key}", "Content-Type": "application/json"})
    try:
        with urllib.request.urlopen(req, timeout=60) as r:
            txt = json.loads(r.read().decode("utf-8"))["choices"][0]["message"]["content"]
        m = re.search(r"\[[\s\S]*\]", txt)
        scenes = json.loads(m.group(0)) if m else None
        if isinstance(scenes, list) and len(scenes) >= 2:
            norm = _normalize_scenes([s for s in scenes if isinstance(s, dict)], char_slugs, style)
            return norm or None
    except Exception as e:
        print(f"[AI Studio] LLM storyboard failed, using the local builder: {e}")
    return None


def generate_ai_storyboard(proj: Dict[str, Any], ep: Dict[str, Any], force: bool = False) -> List[Dict[str, Any]]:
    """Storyboard of an episode (LLM if OPENROUTER_API_KEY is set, else the local builder), saved in storyboard.json."""
    sb_path = episode_dir(proj, ep) / "storyboard.json"
    if not force and sb_path.exists():
        data = _read_json(sb_path, None)
        if isinstance(data, list) and data:
            return data
    char_slugs = extract_character_slugs(proj, ep)
    style = str(proj.get("style_prompt") or STYLE_BASE)
    scenes = _llm_storyboard(proj, ep, char_slugs) or build_storyboard_scenes(
        ep, char_slugs, style, MAX_SCENES, _char_descriptions(proj, char_slugs))
    _write_json(sb_path, scenes)
    return scenes


# ============================================================================================== ComfyUI
_self_heal_lock = threading.Lock()
_self_heal_started = False
_self_heal_state: Dict[str, Any] = {
    "enabled": True, "active_profile": "balanced", "reserve_gb": 3.0, "lowvram": False, "heals_count": 0,
    "last_heal_at": None, "last_heal_reason": "", "ram_pct": 0.0, "baseline_vram_gb": 0.0,
}


def get_adaptive_health_status() -> Dict[str, Any]:
    with _self_heal_lock:
        return dict(_self_heal_state)


def comfy_online(timeout: float = 3.0) -> bool:
    try:
        urllib.request.urlopen(f"{COMFY_URL}/queue", timeout=timeout).read()
        return True
    except Exception:
        return False


def comfy_free() -> None:
    try:
        urllib.request.urlopen(urllib.request.Request(
            f"{COMFY_URL}/free", data=b'{"unload_models":true,"free_memory":true}',
            headers={"Content-Type": "application/json"}, method="POST"), timeout=10).read()
    except Exception:
        pass


def _read_gpu_quick() -> Tuple[int, int, int, int]:
    """(vram_used_mb, vram_total_mb, gpu_util_pct, temp_c); zeros without nvidia-smi."""
    try:
        out = subprocess.check_output(
            ["nvidia-smi", "--query-gpu=memory.used,memory.total,utilization.gpu,temperature.gpu", "--format=csv,noheader,nounits"],
            timeout=4, creationflags=CREATE_NO_WINDOW,
        ).decode("utf-8", errors="ignore").strip().splitlines()[0]
        a = [int(float(x.strip())) for x in out.split(",")]
        return a[0], a[1], a[2], a[3]
    except Exception:
        return 0, 0, 0, 0


def compute_adaptive_comfy_profile() -> Dict[str, Any]:
    """Chooses ComfyUI VRAM flags from the GPU and RAM in use right now."""
    vram_mb, _, _, _ = _read_gpu_quick()
    other_gb = round(vram_mb / 1024.0, 2)
    ram_pct = 50.0
    try:
        import psutil
        ram_pct = float(psutil.virtual_memory().percent)
    except Exception:
        pass
    if other_gb >= 3.0 or ram_pct >= 82.0:
        profile, reserve, lowvram = "light_safe", 5.0, True
    elif other_gb >= 1.5 or ram_pct >= 72.0:
        profile, reserve, lowvram = "balanced", 3.8, False
    else:
        profile, reserve, lowvram = "full_fast", 2.8, False
    with _self_heal_lock:
        _self_heal_state.update(active_profile=profile, reserve_gb=reserve, lowvram=lowvram,
                                ram_pct=round(ram_pct, 1), baseline_vram_gb=other_gb)
    return {"profile": profile, "reserve_gb": reserve, "lowvram": lowvram, "ram_pct": ram_pct, "other_vram_gb": other_gb}


def _comfy_python() -> str:
    d = paths.COMFY_DIR
    for rel in (".venv/Scripts/python.exe", "venv/Scripts/python.exe", ".venv/bin/python", "venv/bin/python"):
        if (d / rel).exists():
            return str(d / rel)
    return sys.executable


def comfy_start_command(extra: Optional[List[str]] = None) -> Optional[List[str]]:
    """How ComfyUI is launched: COMFYUI_START_CMD (as is, plus `extra`) or `python main.py` in COMFYUI_DIR."""
    custom = env_value("COMFYUI_START_CMD")
    if custom:
        return shlex.split(custom, posix=os.name != "nt") + list(extra or [])
    if not (paths.COMFY_DIR / "main.py").exists():
        return None
    u = urllib.parse.urlsplit(COMFY_URL)
    return [_comfy_python(), "main.py", "--listen", u.hostname or "127.0.0.1", "--port", str(u.port or 8188),
            "--disable-auto-launch", *(extra or [])]


def comfy_processes() -> List[Any]:
    """ComfyUI processes serving COMFY_URL's port (main.py in COMFYUI_DIR or a 'comfyui' command line)."""
    try:
        import psutil
    except Exception:
        return []
    root = str(paths.COMFY_DIR).lower()
    want_port = str(urllib.parse.urlsplit(COMFY_URL).port or 8188)
    out = []
    for p in psutil.process_iter(["pid", "name", "cmdline"]):
        try:
            args = [str(a).lower() for a in (p.info.get("cmdline") or [])]
            cmd = " ".join(args)
            if "main.py" not in cmd:
                continue
            port = args[args.index("--port") + 1] if "--port" in args[:-1] else "8188"
            if port != want_port:
                continue
            try:
                cwd = str(p.cwd()).lower()
            except Exception:
                cwd = ""
            if root in cmd or cwd.startswith(root) or "comfyui" in cmd:
                out.append(p)
        except Exception:
            pass
    return out


def stop_comfy() -> None:
    procs = comfy_processes()
    for p in procs:
        try:
            p.terminate()
        except Exception:
            pass
    for p in procs:
        try:
            p.wait(timeout=8)
        except Exception:
            try:
                p.kill()
            except Exception:
                pass


def launch_comfy(reserve_gb: float, lowvram: bool = False, cache_none: bool = False, wait_s: int = 70) -> bool:
    extra = ["--reserve-vram", str(reserve_gb)] + (["--lowvram"] if lowvram else []) + (["--cache-none"] if cache_none else [])
    cmd = comfy_start_command(extra)
    if not cmd:
        print(f"[AI Studio] ComfyUI not found in {paths.COMFY_DIR} and COMFYUI_START_CMD is not set: start it yourself.")
        return False
    env = os.environ.copy()
    env.setdefault("PYTORCH_CUDA_ALLOC_CONF", "expandable_segments:True")
    cwd = str(paths.COMFY_DIR) if paths.COMFY_DIR.exists() else None
    try:
        subprocess.Popen(cmd, cwd=cwd, env=env, creationflags=CREATE_NO_WINDOW,
                         stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, stdin=subprocess.DEVNULL)
    except Exception as e:
        print(f"[AI Studio] Could not launch ComfyUI ({cmd[0]}): {e}")
        return False
    for _ in range(max(1, wait_s // 2)):
        time.sleep(2)
        if comfy_online(2):
            return True
    return False


def restart_comfy(reserve_gb: float, lowvram: bool = False, reason: str = "") -> bool:
    if not comfy_start_command():   # never stop a ComfyUI we could not start again
        return comfy_online()
    stop_comfy()
    time.sleep(1.5)
    ok = launch_comfy(reserve_gb, lowvram)
    print(f"[AI Studio] ComfyUI {'online' if ok else 'not responding'} (reserve {reserve_gb} GB){': ' + reason if reason else ''}")
    return ok


def restart_comfy_adaptive(reason: str = "auto") -> bool:
    """Stops a frozen ComfyUI (if any), measures free GPU/RAM and launches it again with matching flags."""
    if not comfy_start_command():   # never stop a ComfyUI we could not start again
        print(f"[AI Studio] ComfyUI needs a restart ({reason}) but COMFYUI_DIR / COMFYUI_START_CMD are not set")
        return comfy_online()
    print(f"[AI Studio] Restarting ComfyUI: {reason}")
    stop_comfy()
    time.sleep(1.5)
    prof = compute_adaptive_comfy_profile()
    ok = launch_comfy(prof["reserve_gb"], prof["lowvram"], prof["ram_pct"] >= 82.0)
    with _self_heal_lock:
        if "preventivo" not in reason.lower():
            _self_heal_state["heals_count"] = int(_self_heal_state.get("heals_count", 0)) + 1
            _self_heal_state["last_heal_at"] = _now()
            _self_heal_state["last_heal_reason"] = f"{reason} -> {prof['profile']} (--reserve-vram {prof['reserve_gb']})"
    return ok


def start_comfy_self_heal_daemon(poll_sec: int = 20) -> None:
    """Watchdog during GPU stages: restarts ComfyUI if its HTTP API stops answering or the VRAM is thrashing."""
    global _self_heal_started
    if _self_heal_started:
        return
    _self_heal_started = True

    def _loop() -> None:
        http_fail = thrash = 0
        time.sleep(15)
        while True:
            try:
                job = get_job_status()
                if not (job.get("running") and job.get("stage") in ("images", "videos", "characters")):
                    http_fail = thrash = 0
                else:
                    http_fail = 0 if comfy_online(4) else http_fail + 1
                    used, total, _, temp = _read_gpu_quick()
                    thrash = thrash + 1 if (total and used >= total * 0.92 and 0 < temp < 54) else 0
                    if http_fail >= 3:
                        http_fail = thrash = 0
                        restart_comfy_adaptive("ComfyUI no responde")
                    elif thrash >= 5:
                        http_fail = thrash = 0
                        restart_comfy_adaptive(f"VRAM saturada ({used} MiB a {temp} °C)")
            except Exception as e:
                print(f"[AI Studio] watchdog: {e}")
            time.sleep(max(10, poll_sec))

    threading.Thread(target=_loop, name="comfy-self-heal", daemon=True).start()


def comfy_stage_input(src: Path) -> str:
    """Puts an image where ComfyUI's LoadImage can read it: a copy in its input folder, or an upload over HTTP."""
    src = Path(src)
    name = f"{COMFY_PREFIX}{uuid.uuid4().hex[:10]}{src.suffix.lower() or '.png'}"
    if paths.COMFY_DIR.exists():
        paths.COMFY_INPUT.mkdir(parents=True, exist_ok=True)
        shutil.copy2(src, paths.COMFY_INPUT / name)
        return name
    boundary = uuid.uuid4().hex
    body = (
        f"--{boundary}\r\nContent-Disposition: form-data; name=\"image\"; filename=\"{name}\"\r\n"
        "Content-Type: application/octet-stream\r\n\r\n"
    ).encode("utf-8") + src.read_bytes() + (
        f"\r\n--{boundary}\r\nContent-Disposition: form-data; name=\"overwrite\"\r\n\r\ntrue\r\n--{boundary}--\r\n"
    ).encode("utf-8")
    req = urllib.request.Request(f"{COMFY_URL}/upload/image", data=body, method="POST",
                                 headers={"Content-Type": f"multipart/form-data; boundary={boundary}"})
    with urllib.request.urlopen(req, timeout=60) as r:
        info = json.loads(r.read().decode("utf-8"))
    return f"{info['subfolder']}/{info['name']}" if info.get("subfolder") else info["name"]


def comfy_fetch_output(item: Dict[str, Any], dst: Path) -> Path:
    """Copies a ComfyUI output file to dst: from its output folder if it is on this machine, else over HTTP."""
    dst = Path(dst)
    dst.parent.mkdir(parents=True, exist_ok=True)
    local = paths.COMFY_OUTPUT / item.get("subfolder", "") / item["filename"]
    if local.exists():
        shutil.copy2(local, dst)
        return dst
    q = urllib.parse.urlencode({"filename": item["filename"], "subfolder": item.get("subfolder", ""), "type": item.get("type", "output")})
    with urllib.request.urlopen(f"{COMFY_URL}/view?{q}", timeout=120) as r, open(dst, "wb") as f:
        shutil.copyfileobj(r, f)
    return dst


def clean_scratch(max_age_s: float = 6 * 3600) -> Tuple[int, int]:
    """Deletes old loose generations: files in OUTPUTS_DIR and the studio's own files in ComfyUI's output folder."""
    removed = freed = 0
    cutoff = time.time() - max_age_s
    targets = [(paths.OUTPUTS_DIR, ""), (paths.COMFY_OUTPUT, COMFY_PREFIX)]
    for folder, prefix in targets:
        if not folder.exists():
            continue
        for f in folder.iterdir():
            try:
                if f.is_file() and f.name.startswith(prefix) and f.stat().st_mtime < cutoff:
                    freed += f.stat().st_size
                    f.unlink()
                    removed += 1
            except Exception:
                pass
    return removed, freed


# ============================================================================================== job state
def _update_status(**kwargs: Any) -> None:
    with _state_lock:
        _job_status.update(kwargs)
        detail = kwargs.get("detail")
        if detail:
            line = f"[{time.strftime('%H:%M:%S')}] {detail}"
            if not _job_logs or _job_logs[-1] != line:
                _job_logs.append(line)
                del _job_logs[:-60]


def get_job_status() -> Dict[str, Any]:
    with _state_lock:
        return dict(_job_status)


def get_job_logs(limit: int = 40) -> List[str]:
    with _state_lock:
        return list(_job_logs[-limit:])


def stop_jobs() -> None:
    _stop_event.set()
    _update_status(detail="Deteniendo al terminar el paso actual")


class Busy(RuntimeError):
    """Another production is running."""


class NeedsSetup(RuntimeError):
    """The project is missing something the step needs (for example its narrator voice)."""


def _start_worker(mode: str, proj: Dict[str, Any], target: Callable[[], None]) -> Dict[str, Any]:
    global _worker_thread
    with _state_lock:
        if _job_status["running"]:
            raise Busy(f"Ya hay una producción en marcha (proyecto '{_job_status.get('project_id')}', episodio "
                       f"{_job_status.get('current_episode')}, etapa '{_job_status.get('stage')}'). Espera o pulsa Detener.")
        _job_status.update(running=True, mode=mode, project_id=proj["id"], started_at=time.time(), last_error="",
                           progress_pct=1, stage="starting")
        _stop_event.clear()

    def _wrap() -> None:
        try:
            target()
        except Exception as e:
            msg = f"{type(e).__name__}: {str(e)[:400]}"
            print(f"[AI Studio] error: {msg}")
            _update_status(last_error=msg, detail=f"Error: {msg}")
        finally:
            if get_job_status().get("last_error"):
                _update_status(running=False, mode="idle", stage="error", current_episode=None)
            else:
                _update_status(running=False, mode="idle", stage="idle", progress_pct=0, current_episode=None,
                               detail="Listo para la siguiente orden")

    _worker_thread = threading.Thread(target=_wrap, name=f"episodes-{mode}", daemon=True)
    _worker_thread.start()
    return {"ok": True, "accepted": True, "action": mode}


def start_episode(proj: Dict[str, Any], ep_num: int, tts_fn: TtsFn, image_fn: ImageFn, video_fn: VideoFn,
                  only_scene: Optional[int] = None, revision_note: str = "") -> Dict[str, Any]:
    """Produces (or resumes) one episode in the background. Raises Busy if another production is running."""
    ep = find_episode(load_catalog(proj), ep_num)
    if not ep:
        raise KeyError(f"Episodio #{ep_num} no encontrado")
    d = episode_dir(proj, ep)
    if not all((d / f).exists() for f in ("audios/para_durs.json", "audios/title.wav", f"EP{int(ep_num):03d}_AUDIO_MASTER.mp3")):
        _check_narrator(proj)   # fail now (NeedsSetup) instead of accepting a job that cannot run
    if ep["estado"] == "EN_REVISION" and only_scene is None:
        set_episode_state(proj, ep_num, "PENDIENTE")   # produced again: it goes back to review at the end

    def _job() -> None:
        if only_scene is not None:
            d = episode_dir(proj, ep)
            for f in (d / "laminas" / f"lamina_{only_scene:02d}.png", d / "clips" / f"clip_{only_scene:02d}.mp4",
                      d / "work" / "last_frames" / f"last_frame_{only_scene:02d}.png"):
                f.unlink(missing_ok=True)
        run_episode_pipeline(proj, ep, tts_fn, image_fn, video_fn, only_scene=only_scene, revision_note=revision_note)

    return _start_worker("produce_scene" if only_scene else "produce_number", proj, _job)


def start_batch(proj: Dict[str, Any], tts_fn: TtsFn, image_fn: ImageFn, video_fn: VideoFn, count: int = 0) -> Dict[str, Any]:
    """Produces the PENDIENTE episodes one after another (count 0 = all). Each one ends in EN_REVISION."""
    _check_narrator(proj)

    def _job() -> None:
        keep_awake = os.name == "nt"
        if keep_awake:
            try:
                import ctypes
                ctypes.windll.kernel32.SetThreadExecutionState(0x80000001)  # do not sleep while producing
            except Exception:
                keep_awake = False
        failed: set = set()
        done = 0
        try:
            while not _stop_event.is_set() and (count <= 0 or done < count):
                pend = [x for x in load_catalog(proj) if x["estado"] == "PENDIENTE" and x["numero"] not in failed]
                if not pend:
                    _update_status(detail="No quedan episodios pendientes")
                    break
                ep = pend[0]
                try:
                    if not run_episode_pipeline(proj, ep, tts_fn, image_fn, video_fn):
                        break
                    done += 1
                except NeedsSetup:
                    raise
                except Exception as e:
                    failed.add(ep["numero"])
                    _update_status(detail=f"Ep {ep['numero']:03d} falló ({str(e)[:200]}), sigo con el siguiente")
                clean_scratch(3600)
        finally:
            if keep_awake:
                try:
                    import ctypes
                    ctypes.windll.kernel32.SetThreadExecutionState(0x80000000)
                except Exception:
                    pass

    return _start_worker("produce_batch", proj, _job)


# ============================================================================================== pipeline helpers
def _retry_step(label: str, fn: Callable[[], Any], max_retries: int = 3, backoff_s: float = 3.0) -> Any:
    last: Optional[Exception] = None
    for attempt in range(1, max_retries + 1):
        try:
            return fn()
        except Exception as e:
            last = e
            if attempt < max_retries:
                time.sleep(backoff_s)
    raise RuntimeError(f"{label} falló tras {max_retries} intentos ({getattr(last, 'detail', last)}). "
                       "Lo anterior quedó guardado: vuelve a producir el episodio para seguir desde aquí.")


def extract_last_frame(video_path: Path, out_img: Path) -> Optional[Path]:
    """Last frame of a clip: the next scene starts from it, for visual continuity."""
    if not video_path.exists():
        return None
    out_img.parent.mkdir(parents=True, exist_ok=True)
    res = subprocess.run([FFMPEG_BIN, "-y", "-hide_banner", "-loglevel", "error", "-sseof", "-0.12", "-i", str(video_path),
                          "-frames:v", "1", "-q:v", "2", str(out_img)], capture_output=True, creationflags=CREATE_NO_WINDOW)
    return out_img if (res.returncode == 0 and out_img.exists() and out_img.stat().st_size > 10_000) else None


def _wan_length_for_duration(dur_s: float) -> int:
    """Frame count for the video model (4k+1), kept between 65 and 81 so motion stays at real-time speed."""
    raw = int(round(dur_s * 22.0))
    return max(65, min(81, ((raw + 3) // 4) * 4 + 1))


def _load_font(size: int):
    from PIL import ImageFont
    for name in ("segoeuib.ttf", "arialbd.ttf", "DejaVuSans-Bold.ttf", "Arial Bold.ttf", "Arial.ttf", "DejaVuSans.ttf"):
        try:
            return ImageFont.truetype(name, size)
        except Exception:
            continue
    try:
        return ImageFont.load_default(size=size)
    except TypeError:
        return ImageFont.load_default()


def _title_card_image(ep: Dict[str, Any], bg_src: Optional[Path], out: Path, size: Tuple[int, int]) -> Path:
    from PIL import Image, ImageDraw, ImageFilter
    w, h = size
    if bg_src and bg_src.exists():
        bg = Image.open(bg_src).convert("RGB")
        k = max(w / bg.width, h / bg.height)
        bg = bg.resize((max(w, int(bg.width * k)), max(h, int(bg.height * k))), Image.Resampling.LANCZOS)
        left, top = (bg.width - w) // 2, (bg.height - h) // 2
        bg = bg.crop((left, top, left + w, top + h)).filter(ImageFilter.GaussianBlur(12))
        bg = Image.blend(bg, Image.new("RGB", (w, h), (12, 12, 16)), 0.55)
    else:
        bg = Image.new("RGB", (w, h), (24, 26, 32))
    draw = ImageDraw.Draw(bg)
    f_cap, f_tit = _load_font(int(w * 0.05)), _load_font(int(w * 0.066))
    cap = f"EPISODIO {int(ep['numero']):03d}"
    bb = draw.textbbox((0, 0), cap, font=f_cap)
    y = int(h * 0.42)
    draw.text(((w - (bb[2] - bb[0])) // 2, y), cap, font=f_cap, fill=(220, 220, 225))
    max_chars = 22 if h > w else 36
    lines, cur = [], ""
    for word in str(ep.get("titulo") or "").split():
        cand = f"{cur} {word}".strip()
        if len(cand) <= max_chars:
            cur = cand
        else:
            if cur:
                lines.append(cur)
            cur = word
    if cur:
        lines.append(cur)
    y += int((bb[3] - bb[1]) * 2.0)
    for ln in lines[:4]:
        b2 = draw.textbbox((0, 0), ln, font=f_tit)
        draw.text(((w - (b2[2] - b2[0])) // 2, y), ln, font=f_tit, fill=(255, 255, 255))
        y += int((b2[3] - b2[1]) * 1.35)
    out.parent.mkdir(parents=True, exist_ok=True)
    bg.save(out, quality=95)
    return out


def _check_narrator(proj: Dict[str, Any]) -> str:
    voice = str(proj.get("voice") or "").strip()
    if not voice:
        raise NeedsSetup(f"El proyecto '{proj['id']}' no tiene voz de narrador: crea o importa una voz en su biblioteca "
                           "(Audio > Voces) y elígela como voz del proyecto.")
    import studio_voices  # here: studio_voices imports the web API, which imports this module
    if not studio_voices.resolve_project_voice(proj["id"], voice):
        raise NeedsSetup(f"La voz de narrador '{voice}' no está en la biblioteca del proyecto '{proj['id']}' (o no tiene "
                           "transcripción): impórtala o elige otra voz del proyecto.")
    return voice


# ============================================================================================== pipeline
def run_episode_pipeline(proj: Dict[str, Any], ep: Dict[str, Any], tts_fn: TtsFn, image_fn: ImageFn, video_fn: VideoFn,
                         only_scene: Optional[int] = None, revision_note: str = "") -> bool:
    """Produces an episode (resuming what already exists on disk). Returns False if it was stopped."""
    pid = proj["id"]
    num = int(ep["numero"])
    titulo = str(ep.get("titulo") or "")
    tag = f"Ep {num:03d}"
    ep_dir = episode_dir(proj, ep)
    plates_dir, audio_dir, clips_dir, work_dir = ep_dir / "laminas", ep_dir / "audios", ep_dir / "clips", ep_dir / "work"
    for d in (plates_dir, audio_dir, clips_dir, work_dir):
        d.mkdir(parents=True, exist_ok=True)
    sizes = aspect_sizes(proj)
    img_w, img_h = sizes["image"]
    vid_w, vid_h = sizes["video"]
    out_w, out_h = sizes["out"]
    mods = project_modules(proj)
    use_video = mods["video"] and not FAST_IMAGES_AUDIO_ONLY
    use_subs = mods["subtitles"] and BURN_SUBTITLES
    lang = LANG_NAMES.get(str(proj.get("idioma") or "es"), "Spanish")
    prefix = f"{pid}_ep{num:03d}"

    # The narrator voice is checked first: without it nothing else is started (not even ComfyUI)
    durs_path = audio_dir / "para_durs.json"
    master_audio = ep_dir / f"EP{num:03d}_AUDIO_MASTER.mp3"
    title_audio = audio_dir / "title.wav"
    need_audio = not master_audio.exists() or not durs_path.exists() or not title_audio.exists()
    voice = _check_narrator(proj) if need_audio else str(proj.get("voice") or "")

    _update_status(project_id=pid, current_episode=num, stage="characters", progress_pct=2, detail=f"{tag}: personajes")

    # 1. Characters of the project (a missing master is created with the image model)
    char_slugs = extract_character_slugs(proj, ep)
    char_refs: Dict[str, str] = {}
    for c in char_slugs:
        if _stop_event.is_set():
            return False
        p = get_character_path(proj, c)
        if not p:
            _update_status(detail=f"{tag}: creando el personaje '{c}'")
            p = ensure_character(proj, c, image_fn, custom_note=revision_note, force=True)
        char_refs[c] = str(p)
    style_refs = get_style_references(proj, limit=1)

    # 2. Storyboard
    scenes = generate_ai_storyboard(proj, ep, force=False)
    for i, sc in enumerate(scenes, start=1):
        sc["index"] = i
    n_scenes = len(scenes)

    # 3. Narration per scene with the project's narrator voice + title line
    if need_audio:
        _update_status(stage="audio", progress_pct=8, detail=f"{tag}: narración de {n_scenes} escenas")
        sil = audio_dir / "silence_045.wav"
        if not sil.exists():
            _ffmpeg(["-f", "lavfi", "-i", "anullsrc=r=44100:cl=mono", "-t", "0.45", str(sil)])
        durs: List[float] = []
        lines: List[str] = []
        for sc in scenes:
            if _stop_event.is_set():
                return False
            idx = sc["index"]
            wav = audio_dir / f"para_{idx:02d}.wav"
            res = _retry_step(f"Narración {idx:02d}", lambda sc=sc, idx=idx: tts_fn(sc["narration"], voice, f"{prefix}_p{idx:02d}", project=pid, language=lang))
            _ffmpeg(["-i", res["path"], "-ar", "44100", "-ac", "1", str(wav)])
            durs.append(round(probe_duration(wav) + (0.45 if idx < n_scenes else 0.0), 2))
            lines.append(_concat_line(wav))
            if idx < n_scenes:
                lines.append(_concat_line(sil))
            _update_status(progress_pct=8 + int(15 * idx / n_scenes))
        tres = tts_fn(f"{titulo}.", voice, f"{prefix}_title", project=pid, language=lang)
        _ffmpeg(["-i", tres["path"], "-ar", "44100", "-ac", "1", str(title_audio)])
        durs_path.write_text(json.dumps(durs), encoding="utf-8")
        c_txt = audio_dir / "concat_voice.txt"
        c_txt.write_text("\n".join(lines) + "\n", encoding="utf-8")
        voice_mp3 = audio_dir / "voice_full.mp3"
        _ffmpeg(["-f", "concat", "-safe", "0", "-i", str(c_txt), "-af", "loudnorm=I=-16:TP=-1.5:LRA=11",
                 "-c:a", "libmp3lame", "-b:a", "192k", str(voice_mp3)])
        bgm = Path(str(proj.get("bgm") or "")) if proj.get("bgm") else None
        if bgm and bgm.is_file():
            vdur = probe_duration(voice_mp3)
            _ffmpeg(["-i", str(voice_mp3), "-stream_loop", "-1", "-i", str(bgm), "-filter_complex",
                     "[0:a]aformat=sample_fmts=fltp:sample_rates=48000:channel_layouts=stereo[v];"
                     f"[1:a]aformat=sample_fmts=fltp:sample_rates=48000:channel_layouts=stereo,atrim=0:{vdur + 0.5:.2f},"
                     f"afade=t=in:st=0:d=1.2,afade=t=out:st={max(0.0, vdur - 2.0):.2f}:d=2.0,volume=0.14[m];"
                     "[v][m]amix=inputs=2:duration=first:dropout_transition=2,loudnorm=I=-14:TP=-1.5:LRA=11[aout]",
                     "-map", "[aout]", "-c:a", "libmp3lame", "-b:a", "192k", str(master_audio)])
        else:
            shutil.copy2(voice_mp3, master_audio)
    durs = [float(x) for x in _read_json(durs_path, [])]
    if len(durs) < n_scenes:
        raise RuntimeError("La narración no coincide con el storyboard (cambió el número de escenas): descarta el audio y vuelve a producir.")

    # 4. Per scene: start image (from the previous clip's last frame) -> video -> last frame
    targets = [only_scene] if only_scene is not None else [sc["index"] for sc in scenes]
    lf_dir = work_dir / "last_frames"
    lf_dir.mkdir(exist_ok=True)

    def _ensure_comfy(force: bool = False) -> None:
        if force or not comfy_online(4):
            restart_comfy_adaptive("reinicio preventivo de VRAM" if force else "ComfyUI no responde")

    def _plate(sc: Dict[str, Any], prev: Optional[Path]) -> Path:
        idx = sc["index"]
        out = plates_dir / f"lamina_{idx:02d}.png"
        refs: List[str] = []
        if prev and prev.exists():
            refs.append(str(prev))
        for c in sc.get("characters") or []:
            if c in char_refs and len(refs) < 3:
                refs.append(char_refs[c])
        for r in style_refs:
            if len(refs) < 3 and r not in refs:
                refs.append(r)
        count = " and ".join(f"exactly one {c.replace('_', ' ')}" for c in (sc.get("characters") or []))
        prompt = sc["image_prompt"] + (f" Show {count}, never duplicated." if count else "") + \
            (" Continue the lighting, setting and proportions of the previous frame." if prev else "") + \
            (f" Revision: {revision_note}" if revision_note else "")

        def attempt() -> Dict[str, Any]:
            _ensure_comfy()
            return image_fn(prompt, refs[:3], NEG_IMG, f"{prefix}_lamina_{idx:02d}", width=img_w, height=img_h)

        res = _retry_step(f"Imagen {idx:02d} ({tag})", attempt)
        shutil.copy2(res["path"], out)
        return out

    done = 0
    for sc in scenes:
        idx = sc["index"]
        if idx not in targets:
            continue
        if _stop_event.is_set():
            return False
        plate = plates_dir / f"lamina_{idx:02d}.png"
        clip = clips_dir / f"clip_{idx:02d}.mp4"
        prev_lf = lf_dir / f"last_frame_{idx - 1:02d}.png" if idx > 1 else None
        if prev_lf and not prev_lf.exists() and (clips_dir / f"clip_{idx - 1:02d}.mp4").exists():
            extract_last_frame(clips_dir / f"clip_{idx - 1:02d}.mp4", prev_lf)
        prev_ref = prev_lf if (prev_lf and prev_lf.exists()) else (plates_dir / f"lamina_{idx - 1:02d}.png" if idx > 1 else None)
        if only_scene is not None or not (plate.exists() and plate.stat().st_size > 20_000):
            _update_status(stage="images", progress_pct=25 + int(60 * done / max(1, len(targets))),
                           detail=f"{tag}: imagen {idx:02d}/{n_scenes}")
            if use_video and done and done % 3 == 0:
                _ensure_comfy(force=True)
            _plate(sc, prev_ref if use_video else (plates_dir / f"lamina_{idx - 1:02d}.png" if idx > 1 else None))
            comfy_free()
        if only_scene is not None or not (clip.exists() and clip.stat().st_size > 50_000):
            d_i = durs[idx - 1]
            if use_video:
                length = _wan_length_for_duration(d_i)
                _update_status(stage="videos", progress_pct=25 + int(60 * (done + 0.5) / max(1, len(targets))),
                               detail=f"{tag}: animando la escena {idx:02d}/{n_scenes} ({length} fotogramas)")
                vprompt = VIDEO_PROMPT_PREFIX + sc["video_prompt"] + (f" Revision: {revision_note}" if revision_note else "")

                def attempt_clip(vp: str = vprompt, lg: int = length) -> Dict[str, Any]:
                    _ensure_comfy()
                    return video_fn(str(plate), vp, NEG_VID, f"{prefix}_clip_{idx:02d}", lg, width=vid_w, height=vid_h)

                res = _retry_step(f"Video {idx:02d} ({tag})", attempt_clip)
                shutil.copy2(res["path"], clip)
                comfy_free()
            else:
                _ffmpeg(["-loop", "1", "-i", str(plate), "-t", f"{d_i + 0.5:.2f}", "-vf",
                         f"scale={out_w}:{out_h}:force_original_aspect_ratio=increase:flags=lanczos,crop={out_w}:{out_h},fps=30,format=yuv420p",
                         "-c:v", "libx264", "-tune", "stillimage", "-preset", "fast", "-crf", "20", str(clip)])
        if use_video:
            extract_last_frame(clip, lf_dir / f"last_frame_{idx:02d}.png")
        done += 1

    # 5. QA mosaic (all the start images, numbered)
    try:
        from PIL import Image, ImageDraw
        cols = 4
        cw, ch = (270, 480) if out_h >= out_w else (480, 270)
        rows = (n_scenes + cols - 1) // cols
        mosaic = Image.new("RGB", (cols * cw, rows * ch), (20, 20, 20))
        mdraw = ImageDraw.Draw(mosaic)
        for i in range(1, n_scenes + 1):
            lp = plates_dir / f"lamina_{i:02d}.png"
            if lp.exists():
                r, c = divmod(i - 1, cols)
                mosaic.paste(Image.open(lp).convert("RGB").resize((cw, ch), Image.Resampling.LANCZOS), (c * cw, r * ch))
                mdraw.rectangle([c * cw + 4, r * ch + 4, c * cw + 50, r * ch + 30], fill=(0, 0, 0))
                mdraw.text((c * cw + 10, r * ch + 9), f"#{i:02d}", fill=(255, 230, 0))
        mosaic.save(ep_dir / f"QA_MOSAICO_EP{num:03d}.jpg", quality=88)
    except Exception as e:
        print(f"[AI Studio] mosaic: {e}")

    # 6. Assembly: title card + scenes with crossfades + subtitles + narration
    _update_status(stage="assemble", progress_pct=90, detail=f"{tag}: montando el video final")
    xfade = 0.35
    segs: List[Path] = []
    for i in range(1, n_scenes + 1):
        clip_in = clips_dir / f"clip_{i:02d}.mp4"
        seg = work_dir / f"seg_{i:02d}.mp4"
        cdur = probe_duration(clip_in)
        target = durs[i - 1] if i == 1 else durs[i - 1] + xfade
        pts = min(1.0, max(0.8, target / max(0.1, cdur)))       # never slower than real time
        vf = [f"setpts={pts:.6f}*PTS"]
        pad = max(0.0, target - cdur * pts)
        if pad > 0.02:
            vf.append(f"tpad=stop_mode=clone:stop_duration={pad + 0.15:.3f}")
        vf += [f"scale={out_w}:{out_h}:force_original_aspect_ratio=increase:flags=lanczos", f"crop={out_w}:{out_h}",
               "fps=30", "format=yuv420p", "settb=AVTB"]
        if i == 1:
            vf.append("fade=t=in:st=0:d=0.6")
        if i == n_scenes:
            vf.append(f"fade=t=out:st={max(0.0, target - 1.0):.3f}:d=1.0")
        _ffmpeg(["-i", str(clip_in), "-an", "-vf", ",".join(vf), "-t", f"{target:.4f}", "-c:v", "libx264", "-preset", "medium",
                 "-crf", "17", "-pix_fmt", "yuv420p", "-r", "30", str(seg)])
        segs.append(seg)
    inputs: List[str] = []
    for s in segs:
        inputs += ["-i", str(s)]
    flines = [f"[{i}:v]fps=30,format=yuv420p,settb=AVTB[v{i}];" for i in range(n_scenes)]
    last = "v0"
    if n_scenes > 1:
        cum = durs[0]
        for i in range(1, n_scenes):
            out_l = f"xf{i}" if i < n_scenes - 1 else "vout"
            flines.append(f"[{last}][v{i}]xfade=transition=fade:duration={xfade:.3f}:offset={cum - xfade:.4f}[{out_l}];")
            cum += durs[i]
            last = out_l
    else:
        flines.append("[v0]null[vout];")
    final = "[vout]"
    if use_subs:
        ass = generate_ass_subtitles(scenes, durs, work_dir / f"ep{num:03d}_subtitles.ass",
                                     load_subtitle_style(local_dir(proj)), (out_w, out_h))
        ass_ff = ass.resolve().as_posix().replace(":", "\\:").replace("'", "\\'")
        flines.append(f"[vout]ass='{ass_ff}'[vsub]")
        final = "[vsub]"
    story = work_dir / "story_xfade.mp4"
    _ffmpeg(inputs + ["-filter_complex", "\n".join(flines).rstrip(";"), "-map", final, "-an", "-c:v", "libx264",
                      "-preset", "medium", "-crf", "18", "-pix_fmt", "yuv420p", "-r", "30", str(story)])
    story_av = work_dir / "story_av.mp4"
    _ffmpeg(["-i", str(story), "-i", str(master_audio), "-map", "0:v:0", "-map", "1:a:0", "-c:v", "copy", "-c:a", "aac",
             "-ar", "48000", "-ac", "2", "-b:a", "192k", "-shortest", str(story_av)])

    tc_img = _title_card_image(ep, plates_dir / "lamina_01.png", work_dir / f"title_card_{num:03d}.jpg", (out_w, out_h))
    tc_dur = max(3.0, probe_duration(title_audio) + 1.2) if title_audio.exists() else 3.0
    title_mp4 = work_dir / "title_card.mp4"
    _ffmpeg(["-loop", "1", "-i", str(tc_img), "-i", str(title_audio), "-filter_complex",
             "[1:a]adelay=500|500,aformat=sample_fmts=fltp:sample_rates=48000:channel_layouts=stereo,apad[aout]",
             "-map", "0:v:0", "-map", "[aout]", "-t", f"{tc_dur:.2f}",
             "-vf", f"scale={out_w}:{out_h},fps=30,format=yuv420p,fade=t=out:st={tc_dur - 0.5:.2f}:d=0.5",
             "-c:v", "libx264", "-preset", "medium", "-crf", "18", "-c:a", "aac", "-ar", "48000", "-ac", "2", "-b:a", "192k",
             str(title_mp4)])
    fconcat = work_dir / "final_concat.txt"
    fconcat.write_text(f"{_concat_line(title_mp4)}\n{_concat_line(story_av)}\n", encoding="utf-8")
    out_master = master_video_path(ep_dir, ep)
    for old in ep_dir.glob("*_MASTER.mp4"):
        if old != out_master:
            old.unlink(missing_ok=True)
    _ffmpeg(["-f", "concat", "-safe", "0", "-i", str(fconcat), "-c", "copy", "-movflags", "+faststart", str(out_master)])

    set_episode_state(proj, num, "EN_REVISION")
    _update_status(last_episode_done=num, awaiting_review_ep=num, progress_pct=100,
                   detail=f"{tag} listo para revisar: {out_master.name}")
    return True


# ============================================================================================== review
def approve_episode(proj: Dict[str, Any], ep_num: int) -> Dict[str, Any]:
    cat = load_catalog(proj)
    ep = find_episode(cat, ep_num)
    if not ep:
        raise KeyError(f"Episodio #{ep_num} no encontrado")
    ep["estado"] = "HECHA"
    ep["updated_at"] = _now()
    save_catalog(proj, cat)
    if get_job_status().get("awaiting_review_ep") == ep_num:
        _update_status(awaiting_review_ep=None)
    return {"ok": True, "episode": ep_num, "estado": "HECHA"}


def discard_episode_assets(proj: Dict[str, Any], ep: Dict[str, Any], scope: str) -> str:
    """Deletes part of an episode's files (images, audio, videos, subs) or all of it (and resets it to PENDIENTE)."""
    num = int(ep["numero"])
    ep_dir = episode_dir(proj, ep)
    pre = f"{proj['id']}_ep{num:03d}_"
    scratch = [paths.OUTPUTS_DIR, paths.COMFY_OUTPUT]

    def _glob_scratch(pattern: str) -> List[Path]:
        out: List[Path] = []
        for d in scratch:
            if d.exists():
                out += list(d.glob(pattern)) + list(d.glob(COMFY_PREFIX + pattern))
        return out

    removed: List[str] = []
    if scope in ("images", "all"):
        shutil.rmtree(ep_dir / "laminas", ignore_errors=True)
        shutil.rmtree(ep_dir / "work" / "last_frames", ignore_errors=True)
        (ep_dir / f"QA_MOSAICO_EP{num:03d}.jpg").unlink(missing_ok=True)
        for p in _glob_scratch(f"{pre}lamina_*"):
            p.unlink(missing_ok=True)
        removed.append("imágenes")
    if scope in ("audio", "all"):
        shutil.rmtree(ep_dir / "audios", ignore_errors=True)
        for p in list(ep_dir.glob("*AUDIO*.mp3")) + _glob_scratch(f"{pre}p*") + _glob_scratch(f"{pre}title*"):
            p.unlink(missing_ok=True)
        removed.append("audio")
    if scope in ("videos", "all"):
        for sub in ("clips", "work"):
            shutil.rmtree(ep_dir / sub, ignore_errors=True)
        for p in list(ep_dir.glob("*.mp4")) + _glob_scratch(f"{pre}clip_*"):
            p.unlink(missing_ok=True)
        removed.append("videos")
    if scope in ("subs", "all"):
        if (ep_dir / "work").exists():
            for p in (ep_dir / "work").glob("*.ass"):
                p.unlink(missing_ok=True)
        removed.append("subtítulos")
    if scope == "all":
        shutil.rmtree(ep_dir, ignore_errors=True)
        set_episode_state(proj, num, "PENDIENTE")
        if get_job_status().get("awaiting_review_ep") == num:
            _update_status(awaiting_review_ep=None)
    return ", ".join(removed) or "nada que borrar"


# ============================================================================================== director chat
CHAT_MEMORY = paths.DATA_DIR / "chat_memory.json"
_WORD_NUMS = {"uno": 1, "primero": 1, "primer": 1, "dos": 2, "segundo": 2, "tres": 3, "tercero": 3, "tercer": 3,
              "cuatro": 4, "cinco": 5, "seis": 6, "siete": 7, "ocho": 8, "nueve": 9, "diez": 10,
              "one": 1, "two": 2, "three": 3, "four": 4, "five": 5}


def parse_natural_intent(text: str) -> Dict[str, Any]:
    """Small intent parser for the director chat: status, produce episode N, produce the next one, stop."""
    t = norm_text(text)
    if re.search(r"\b(detente|deten|para|parar|stop|cancela|cancelar|pausa)\b", t):
        return {"action": "stop"}
    verb = bool(re.search(r"\b(haz|hazme|genera|generame|crea|creame|produce|producir|produceme|empieza|arranca|lanza|dale|make|produce|render|start)\b", t))
    m = re.search(r"\b(?:episodio|capitulo|ep|episode|numero|num|#)\s*(?:numero|num|#)?\s*(\d{1,4})\b", t)
    if verb and m:
        return {"action": "produce_number", "episode_num": int(m.group(1))}
    if verb:
        for w, n in _WORD_NUMS.items():
            if re.search(rf"\b(episodio|capitulo|episode)\s+{w}\b", t):
                return {"action": "produce_number", "episode_num": n}
        if re.search(r"\b(siguiente|pendiente|next|nuevo|otro|episodio|capitulo|episode)\b", t):
            return {"action": "produce_next"}
    if "?" in text or re.search(r"\b(estado|como vas|progreso|status|que falta|pendientes|cuantos)\b", t):
        return {"action": "status"}
    return {"action": "help"}


def load_chat_memory(limit: int = 30) -> List[Dict[str, str]]:
    data = _read_json(CHAT_MEMORY, [])
    return [m for m in data if isinstance(m, dict)][-limit:] if isinstance(data, list) else []


def append_chat_memory(user_text: str, reply: str, project_id: str = "") -> None:
    hist = load_chat_memory(60)
    if user_text:
        hist.append({"role": "user", "text": user_text[:500], "project": project_id})
    if reply:
        hist.append({"role": "assistant", "text": reply[:500], "project": project_id})
    try:
        _write_json(CHAT_MEMORY, hist[-60:])
    except Exception:
        pass


def handle_chat(proj: Dict[str, Any], text: str, tts_fn: TtsFn, image_fn: ImageFn, video_fn: VideoFn) -> Dict[str, Any]:
    """Answers a director chat message for a project. Returns {reply, intent, executed}."""
    intent = parse_natural_intent(text)
    act = intent["action"]
    cat = load_catalog(proj)
    pend = [x for x in cat if x["estado"] == "PENDIENTE"]
    rev = [x for x in cat if x["estado"] == "EN_REVISION"]
    done = sum(1 for x in cat if x["estado"] == "HECHA")
    executed: Optional[Dict[str, Any]] = None
    if act == "stop":
        stop_jobs()
        return {"reply": "Detengo la producción al terminar el paso actual.", "intent": intent, "executed": {"ok": True}}
    if act in ("produce_number", "produce_next"):
        ep = find_episode(cat, intent["episode_num"]) if act == "produce_number" else (pend[0] if pend else None)
        if not ep:
            msg = f"No encuentro el episodio #{intent.get('episode_num')}." if act == "produce_number" else "No quedan episodios pendientes."
            return {"reply": msg, "intent": intent, "executed": None}
        try:
            executed = start_episode(proj, ep["numero"], tts_fn, image_fn, video_fn)
            intent["episode_num"] = ep["numero"]
            reply = f"Produciendo el episodio #{ep['numero']} «{ep['titulo']}». Sigue el avance en el panel."
        except (Busy, NeedsSetup) as e:
            reply = str(e)
        return {"reply": reply, "intent": intent, "executed": executed}
    job = get_job_status()
    parts = []
    if job.get("running"):
        parts.append(f"Ahora: {job.get('detail')}.")
    parts.append(f"{proj.get('name') or proj['id']}: {done} de {len(cat)} episodios hechos, {len(rev)} en revisión, {len(pend)} pendientes.")
    if rev:
        parts.append(f"En revisión: #{rev[0]['numero']} «{rev[0]['titulo']}».")
    if pend:
        parts.append(f"Siguiente pendiente: #{pend[0]['numero']} «{pend[0]['titulo']}».")
    if act == "help":
        parts.append("Puedes decirme «produce el episodio 2», «haz el siguiente», «¿cómo vas?» o «detente».")
    return {"reply": " ".join(parts), "intent": intent, "executed": None}
