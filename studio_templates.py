"""Plantillas por proyecto: prompts y estilos guardados para reutilizar, y las plantillas «del sistema».

Tipos:
  personaje   prompts para crear personajes (Estudio > Personajes > Plantillas)
  video       prompts de las escenas: lámina y movimiento (Estudio > Video > Plantillas)
  voz         cómo suena una voz al diseñarla con Qwen3-TTS VoiceDesign: instrucción, idioma y texto de la toma
              (Estudio > Audio > Plantillas de voz, y el diseño de voz de cada personaje)
  subtitulos  estilos de subtítulos con nombre (Estudio > Subtítulos > Plantillas)

Cada proyecto tiene las suyas (los proyectos no comparten nada): <local_dir>/plantillas/<tipo>.json. Las «del sistema»
no se guardan en ningún sitio ni se pueden cambiar: las de personaje y video salen del propio motor de episodios
(studio_engine: lo que de verdad usa al producir, con el estilo del proyecto), las de voz son un catálogo de acentos y
personalidades y las de subtítulos, estilos listos. Se pueden duplicar al proyecto para cambiarlas. Las frases (lo que se dice) siguen
en studio_voices: /projects/{pid}/phrases.

Rutas (bajo /api/studio, misma autenticación que el resto de la web):
  GET    /projects/{pid}/templates/{tipo}          listar: {plantillas: las del proyecto, sistema: las del sistema}
  POST   /projects/{pid}/templates/{tipo}          crear {titulo, prompt, negativo?, notas?, idioma?, texto?, genero?, categoria?, estilo?}
  PUT    /projects/{pid}/templates/{tipo}/{id}     cambiar
  DELETE /projects/{pid}/templates/{tipo}/{id}     borrar
"""

from __future__ import annotations

import functools
import json
import os
import secrets
import threading
import time
from pathlib import Path
from typing import Any, Dict, List, Optional

from fastapi import APIRouter, Header, HTTPException
from pydantic import BaseModel

import studio_web_api as web

TIPOS = ("personaje", "video", "voz", "subtitulos")
MAX_PROMPT = 4000
_lock = threading.Lock()


class TemplateReq(BaseModel):
    titulo: str
    prompt: str = ""
    negativo: str = ""
    notas: str = ""
    idioma: str = ""                          # voz: idioma de la toma (es | en)
    texto: str = ""                           # voz: lo que dice la toma de 10-15 s
    genero: str = ""                          # voz
    categoria: str = ""                       # voz: Acentos, Criaturas, Personajes…
    estilo: Optional[Dict[str, Any]] = None   # subtitulos: el estilo completo


def _path(proj: Dict[str, Any], tipo: str) -> Path:
    if tipo not in TIPOS:
        raise HTTPException(status_code=404, detail=f"Tipo de plantilla no válido: {tipo} (usa {', '.join(TIPOS)})")
    return Path(proj["local_dir"]) / "plantillas" / f"{tipo}.json"


def _read(p: Path) -> Dict[str, Any]:
    try:
        return json.loads(p.read_text(encoding="utf-8"))
    except Exception:
        return {}


def _write(p: Path, data: Dict[str, Any]) -> None:
    p.parent.mkdir(parents=True, exist_ok=True)
    tmp = p.with_suffix(".json.tmp")
    tmp.write_text(json.dumps(data, ensure_ascii=False, indent=2), encoding="utf-8")
    os.replace(tmp, p)


def _clean(tipo: str, req: TemplateReq) -> Dict[str, Any]:
    titulo, prompt = (req.titulo or "").strip(), (req.prompt or "").strip()
    if not titulo:
        raise HTTPException(status_code=400, detail="La plantilla necesita un título")
    if len(prompt) > MAX_PROMPT or len(req.negativo or "") > MAX_PROMPT or len(req.texto or "") > MAX_PROMPT:
        raise HTTPException(status_code=400, detail=f"Texto demasiado largo (máximo {MAX_PROMPT} caracteres)")
    out: Dict[str, Any] = {"titulo": titulo[:80], "prompt": prompt, "negativo": (req.negativo or "").strip(),
                           "notas": (req.notas or "").strip()[:500]}
    if tipo == "subtitulos":
        if not isinstance(req.estilo, dict):
            raise HTTPException(status_code=400, detail="La plantilla de subtítulos necesita el estilo")
        out["estilo"] = web.eng.clean_subtitle_style(req.estilo)
        return out
    if not prompt:
        raise HTTPException(status_code=400, detail="La plantilla necesita título y prompt" if tipo != "voz" else "Describe cómo suena la voz")
    if tipo == "voz":
        out.update(idioma="en" if req.idioma == "en" else "es", texto=(req.texto or "").strip(),
                   genero=(req.genero or "").strip()[:20], categoria=(req.categoria or "").strip()[:40])
    return out


# ------------------------------------------------------------------------------------------ plantillas del sistema
_ES = "Hola, ¿cómo estás? Hace mucho que no nos veíamos. Ven, siéntate un momento, que te quiero contar lo que me pasó ayer en el mercado del pueblo."
_EN = "Hello there, how are you? It has been such a long time. Come, sit with me for a moment, I want to tell you what happened to me yesterday at the village market."
_ES_MONSTRUO = "¿Quién se atreve a entrar en mi cueva? Hace siglos que nadie me molesta… Acércate, pequeño, acércate, que no muerdo… mucho."
_EN_MONSTRUO = "Who dares to enter my cave? Nobody has bothered me for centuries… Come closer, little one, come closer, I don't bite… much."

# (categoría, título, género, idioma de la toma, instrucción para VoiceDesign, texto de la toma)
_VOCES = [
    ("Acentos", "Indio hablando inglés", "hombre", "en", "Adult man in his thirties speaking English with a strong, natural Indian accent (Indian English), warm mid-pitch voice, lively melodic rhythm, clear articulation.", _EN),
    ("Acentos", "India hablando inglés", "mujer", "en", "Young adult woman speaking English with a clear Indian accent, bright friendly voice, quick melodic intonation.", _EN),
    ("Acentos", "Indio hablando español", "hombre", "es", "Adult man speaking Spanish with a strong Indian accent, retroflex consonants and melodic Indian intonation, friendly and expressive.", _ES),
    ("Acentos", "Español de España hablando inglés", "hombre", "en", "Man from Spain speaking English with a strong Castilian Spanish accent, rolled r's, energetic and expressive.", _EN),
    ("Acentos", "Mexicana hablando inglés", "mujer", "en", "Mexican woman speaking English with a noticeable Mexican Spanish accent, warm and cheerful tone, natural pace.", _EN),
    ("Acentos", "Inglés británico hablando español", "hombre", "es", "British man speaking Spanish with a clear English accent, careful pronunciation, polite and slightly formal tone.", _ES),
    ("Acentos", "Estadounidense hablando español", "mujer", "es", "American woman speaking Spanish with a noticeable American English accent, soft r's, enthusiastic and friendly.", _ES),
    ("Acentos", "Francés hablando español", "hombre", "es", "French man speaking Spanish with a strong French accent, guttural r, smooth and charming delivery.", _ES),
    ("Acentos", "Japonesa hablando inglés", "mujer", "en", "Young Japanese woman speaking English with a Japanese accent, soft gentle voice, polite careful phrasing.", _EN),
    ("Acentos", "Ruso hablando inglés", "hombre", "en", "Russian man speaking English with a heavy Russian accent, deep voice, slow and serious delivery.", _EN),
    ("Acentos", "Argentino", "hombre", "es", "Argentine man speaking Rioplatense Spanish with a strong Buenos Aires accent and sing-song intonation, relaxed and confident.", _ES),
    ("Acentos", "Escocés hablando inglés", "hombre", "en", "Older Scottish man speaking English with a thick Scottish accent, gravelly voice, jovial storyteller tone.", _EN),
    ("Criaturas", "Monstruo gigante", "hombre", "es", "Huge ancient monster, extremely deep rumbling gravelly voice, slow menacing delivery with low growls between words.", _ES_MONSTRUO),
    ("Criaturas", "Ogro torpe", "hombre", "es", "Big clumsy ogre, low husky voice, slow dim-witted speech, friendly but very loud.", _ES_MONSTRUO),
    ("Criaturas", "Duende travieso", "hombre", "es", "Mischievous little goblin, high-pitched raspy nasal voice, fast giggling delivery, sneaky tone.", _ES),
    ("Criaturas", "Dragón anciano", "hombre", "en", "Ancient wise dragon, very deep resonant voice with a smoky breathy texture, slow, majestic and calm.", _EN_MONSTRUO),
    ("Criaturas", "Bruja anciana", "mujer", "es", "Old witch, crackly shrill voice, cackling laughter between phrases, sly and theatrical.", _ES),
    ("Criaturas", "Fantasma", "mujer", "es", "Ghost whispering, airy breathy hollow voice, slow, eerie and sad.", _ES),
    ("Criaturas", "Robot", "", "es", "Friendly robot, flat monotone metallic voice, precise evenly spaced syllables.", _ES),
    ("Criaturas", "Hada", "mujer", "es", "Tiny fairy, very high, light and sparkling voice, fast, cheerful and playful.", _ES),
    ("Personajes", "Niña alegre (8 años)", "mujer", "es", "Cheerful eight-year-old girl, high bright voice, excited fast pace, giggly.", _ES),
    ("Personajes", "Niño curioso (7 años)", "hombre", "es", "Curious seven-year-old boy, high clear voice, inquisitive tone, quick speech.", _ES),
    ("Personajes", "Abuelo narrador", "hombre", "es", "Very old man, soft cracked warm voice, slow gentle storyteller pace.", _ES),
    ("Personajes", "Abuela cariñosa", "mujer", "es", "Elderly grandmother, warm soft voice, slow, tender and loving.", _ES),
    ("Personajes", "Villano elegante", "hombre", "es", "Elegant villain, smooth deep baritone, slow, cold and sophisticated with a hint of menace.", _ES),
    ("Personajes", "Guerrero rudo", "hombre", "es", "Rough battle-hardened warrior, deep harsh voice, short forceful sentences, commanding.", _ES),
    ("Personajes", "Heroína joven", "mujer", "es", "Brave young heroine, clear confident mid-range voice, energetic and determined.", _ES),
    ("Narración", "Narradora cálida", "mujer", "es", "Warm female narrator, soft mid-pitch voice, calm and expressive pacing.", _ES),
    ("Narración", "Narrador documental", "hombre", "es", "Mature male documentary narrator, deep smooth voice, calm measured pace, authoritative and clear.", _ES),
]

# Estilos de subtítulos listos (solo fuentes de SUB_FONTS)
_SUBS = [
    ("Por defecto", "Blanco con contorno oscuro, abajo en la zona segura de los videos verticales.", {}),
    ("Amarillo redes", "Grande y amarillo con contorno negro, como en los videos cortos de redes.",
     {"fuente": "Impact", "tamano": 64, "color": "#FFE500", "contorno": "#000000", "grosor": 5, "sombra": 2, "negrita": False, "margen": 300, "max_caracteres": 28, "max_lineas": 2}),
    ("Blanco limpio", "Blanco sencillo con contorno fino, sin sombra.",
     {"fuente": "Arial", "tamano": 50, "color": "#FFFFFF", "contorno": "#000000", "grosor": 2.5, "sombra": 0, "negrita": True, "margen": 220, "max_caracteres": 34, "max_lineas": 2}),
    ("Cálido", "Crema con contorno marrón y sombra suave.",
     {"fuente": "Trebuchet MS", "tamano": 56, "color": "#FFF4D6", "contorno": "#6B3E1E", "grosor": 5, "sombra": 3, "negrita": True, "margen": 260, "max_caracteres": 30, "max_lineas": 2}),
    ("Karaoke grande", "Pocas palabras muy grandes en el centro de la pantalla.",
     {"fuente": "Impact", "tamano": 80, "color": "#FFFFFF", "contorno": "#000000", "grosor": 7, "sombra": 0, "negrita": False, "margen": 560, "max_caracteres": 18, "max_lineas": 2}),
    ("Cine", "Discreto, abajo, con serifa.",
     {"fuente": "Georgia", "tamano": 44, "color": "#F2F2F2", "contorno": "#101010", "grosor": 2, "sombra": 1.5, "negrita": False, "margen": 120, "max_caracteres": 40, "max_lineas": 2}),
]

# Escenas de muestra para las plantillas de video: una por tipo de movimiento que distingue el motor.
# (La primera empieza con el nombre de un personaje: el motor detecta el tipo en toda la frase.)
_MUESTRAS_VIDEO = [
    ("Gestos, sin hablar", "Ana miraba en silencio el río desde el puente."),
    ("Diálogo", "Ana dijo: ¡Vamos a llegar tarde!"),
    ("Caminando o corriendo", "Ana caminaba despacio hacia la estación."),
    ("Volando", "Un pájaro volaba sobre los tejados de la ciudad."),
]


def _sis(tipo: str, n: int, **kw: Any) -> Dict[str, Any]:
    base = {"id": f"sistema-{tipo}-{n:02d}", "sistema": True, "titulo": "", "prompt": "", "negativo": "", "notas": "", "creada": "", "actualizada": ""}
    base.update(kw)
    return base


@functools.lru_cache(maxsize=1)
def _sistema_fijas() -> Dict[str, List[Dict[str, Any]]]:
    eng = web.eng
    out: Dict[str, List[Dict[str, Any]]] = {"voz": [], "subtitulos": []}
    for i, (cat, titulo, genero, idioma, instr, texto) in enumerate(_VOCES, start=1):
        out["voz"].append(_sis("voz", i, titulo=titulo, prompt=instr, categoria=cat, genero=genero, idioma=idioma, texto=texto))
    for i, (titulo, notas, estilo) in enumerate(_SUBS, start=1):
        out["subtitulos"].append(_sis("subtitulos", i, titulo=titulo, notas=notas, estilo=eng.clean_subtitle_style(estilo)))
    return out


def _sistema_proyecto(tipo: str, proj: Optional[Dict[str, Any]]) -> List[Dict[str, Any]]:
    """Personaje y video: lo que el motor de episodios pide de verdad, con el estilo del proyecto."""
    eng = web.eng
    style = str((proj or {}).get("style_prompt") or eng.STYLE_BASE)
    out: List[Dict[str, Any]] = []
    if tipo == "personaje":
        for i, (cat, info) in enumerate(eng.CHARACTER_CATEGORIES.items(), start=1):
            prompt = eng.build_character_master_prompt("[nombre]", "[descripción del personaje]", cat, style)
            out.append(_sis("personaje", i, titulo=f"Hoja de personaje · {info['titulo']}", prompt=prompt, negativo=eng.NEG_IMG,
                            notas=f"Lo que usa el motor al crear un personaje de la categoría «{info['titulo'].lower()}» ({cat}), "
                                  "con las imágenes marcadas como referencia de estilo."))
        out.append(_sis("personaje", 9, titulo="Estilo del proyecto", prompt=style, negativo=eng.NEG_IMG,
                        notas="Va al principio de cada imagen del proyecto (Video › Definición)."))
    elif tipo == "video":
        ep = {"titulo": "[título]", "guion": " ".join(t for _, t in _MUESTRAS_VIDEO), "nota": ""}
        escenas = eng.build_storyboard_scenes(ep, ["[personajes]"], style, target_slides=len(_MUESTRAS_VIDEO) + 2)
        lamina = None
        for i, ((titulo, _), sc) in enumerate(zip(_MUESTRAS_VIDEO, escenas), start=1):
            accion = sc["narration"]
            vp = (eng.VIDEO_PROMPT_PREFIX + sc["video_prompt"]).replace(accion, "[acción de la escena]")
            out.append(_sis("video", i + 1, titulo=f"Movimiento · {titulo}", prompt=vp, negativo=eng.NEG_VID,
                            notas="Lo que el motor manda al modelo de video para animar la imagen de este tipo de escena."))
            if lamina is None:
                lamina = sc["image_prompt"].replace(accion, "[acción de la escena]").replace(f"Scene {sc['index']} of", "Scene [n] of")
        if lamina:
            out.insert(0, _sis("video", 1, titulo="Imagen de la escena (imagen de inicio)", prompt=lamina, negativo=eng.NEG_IMG,
                               notas="La imagen que luego se anima: el motor la pide al modelo de imagen con los personajes como referencia."))
    return out


def sistema(tipo: str, proj: Optional[Dict[str, Any]] = None) -> List[Dict[str, Any]]:
    try:
        if tipo in ("personaje", "video"):
            return _sistema_proyecto(tipo, proj)
        return _sistema_fijas().get(tipo, [])
    except Exception as e:  # que un cambio del motor no tumbe la lista de plantillas del proyecto
        print(f"[plantillas] no se pudieron armar las del sistema: {e}")
        return []


def build_templates_router() -> APIRouter:
    router = APIRouter(prefix="/api/studio", tags=["AI Studio Plantillas"])

    @router.get("/projects/{project_id}/templates/{tipo}")
    def list_templates(project_id: str, tipo: str, x_api_key: Optional[str] = Header(default=None)):
        web._check_web_auth(x_api_key)
        proj = web.get_project(project_id)
        p = _path(proj, tipo)
        return {"tipo": tipo, "plantillas": _read(p).get("plantillas", []), "sistema": sistema(tipo, proj)}

    @router.post("/projects/{project_id}/templates/{tipo}")
    def create_template(project_id: str, tipo: str, req: TemplateReq, x_api_key: Optional[str] = Header(default=None)):
        web._check_web_auth(x_api_key)
        p = _path(web.get_project(project_id), tipo)
        now = time.strftime("%Y-%m-%d %H:%M:%S")
        t = {"id": secrets.token_hex(4), **_clean(tipo, req), "creada": now, "actualizada": now}
        with _lock:
            data = _read(p)
            data["plantillas"] = [t] + data.get("plantillas", [])
            _write(p, data)
        return {"ok": True, "plantilla": t}

    @router.put("/projects/{project_id}/templates/{tipo}/{tid}")
    def update_template(project_id: str, tipo: str, tid: str, req: TemplateReq, x_api_key: Optional[str] = Header(default=None)):
        web._check_web_auth(x_api_key)
        p = _path(web.get_project(project_id), tipo)
        if tid.startswith("sistema-"):
            raise HTTPException(status_code=400, detail="Las plantillas del sistema no se cambian: duplícala al proyecto")
        with _lock:
            data = _read(p)
            for t in data.get("plantillas", []):
                if t.get("id") == tid:
                    t.update({**_clean(tipo, req), "actualizada": time.strftime("%Y-%m-%d %H:%M:%S")})
                    _write(p, data)
                    return {"ok": True, "plantilla": t}
        raise HTTPException(status_code=404, detail="Plantilla no encontrada")

    @router.delete("/projects/{project_id}/templates/{tipo}/{tid}")
    def delete_template(project_id: str, tipo: str, tid: str, x_api_key: Optional[str] = Header(default=None)):
        web._check_web_auth(x_api_key)
        p = _path(web.get_project(project_id), tipo)
        with _lock:
            data = _read(p)
            antes = len(data.get("plantillas", []))
            data["plantillas"] = [t for t in data.get("plantillas", []) if t.get("id") != tid]
            if len(data["plantillas"]) == antes:
                raise HTTPException(status_code=404, detail="Plantilla no encontrada")
            _write(p, data)
        return {"ok": True, "borrada": tid}

    return router
