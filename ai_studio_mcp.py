#!/usr/bin/env python3
"""AI Studio MCP server (stdio JSON-RPC 2.0, MCP 2024-11-05, no dependencies).

Lets an AI agent (any MCP client) see and drive a local AI Studio through its HTTP API: projects, episode catalog and
production, characters, per-project voices, LoRAs, GPU mode and telemetry.

Configuration (environment or the studio's .env):
  AI_STUDIO_API_URL   default http://127.0.0.1:8999
  AI_STUDIO_API_KEY   the same key the server uses (required)
"""

from __future__ import annotations

import json
import os
import sys
import urllib.error
import urllib.parse
import urllib.request
from pathlib import Path
from typing import Any, Dict, List, Optional

sys.path.insert(0, str(Path(__file__).resolve().parent))
import studio_env  # noqa: E402

STUDIO_API = (os.getenv("AI_STUDIO_API_URL") or studio_env.env_value("AI_STUDIO_API_URL") or "http://127.0.0.1:8999").rstrip("/")
STUDIO_KEY = studio_env.env_value("AI_STUDIO_API_KEY") or ""

ARCHITECTURE_DOC = """# AI Studio architecture

## Services
- **AI Studio server** (`studio_server.py`, FastAPI, default `http://127.0.0.1:8999`): GPU routes (`/tts`, `/image`,
  `/video`, `/assemble`), the web app API (`/api/studio/*`) and the built web app (`studio_web/dist`).
  Auth: `X-API-Key` (AI_STUDIO_API_KEY); optional Google sign-in for the web app.
- **ComfyUI** (default `http://127.0.0.1:8188`): image model (IMAGE_MODEL, Qwen-Image by default, up to 3 reference images
  per scene) and image-to-video model (VIDEO_MODEL_HIGH/LOW, Wan 2.2 I2V by default, with 4-step LoRAs).
- **Voice**: Qwen3-TTS (voice cloning and VoiceDesign) inside the server process. Every project has its own voice
  library; projects never share voices (copy one with `studio_copy_voice`).

## Data
- Config: `DATA_DIR/studio_projects.json` (projects, login settings). Projects live in `DATA_DIR/projects/<id>/` unless
  the user chose another folder.
- Per project (`<local_dir>`): `episodes.json` (catalog), `episodios/NNN_slug/` (storyboard, audios, images, clips,
  final video), `personajes/<slug>/` (character info + master image + variants), `voces/`, `reparto.json`, `audios/`,
  `loras/`, `plantillas/`, `subtitulos.json`.

## Episode pipeline (`studio_engine.py`)
1. **Characters**: from the episode's `personajes_texto` and names found in the script; a missing master image is made
   with the image model (character sheet = project style + category rules + description).
2. **Storyboard**: one scene per sentence of `guion` (+ the optional closing line `nota`), or an LLM storyboard if
   OPENROUTER_API_KEY is set. Each scene has narration, image_prompt and video_prompt.
3. **Narration**: the project's narrator voice (`voice` = a slug of its own library) reads each scene.
4. **Per scene**: start image (continuing from the previous clip's last frame) -> image-to-video clip -> last frame.
5. **Assembly**: title card + scenes with crossfades + burned subtitles (project style) + narration -> `EPNNN_..._MASTER.mp4`.
6. **Review**: the episode ends in `EN_REVISION`; `approve` marks it `HECHA` (the video stays in the episode folder);
   `discard` deletes part or all of it.

## Typical agent workflow
1. `studio_create_project` (name, tagline, aspect, style_prompt).
2. `studio_import_catalog_items` with episodes `{numero, titulo, guion, nota, personajes}`.
3. Voices: `studio_design_voice` or `studio_import_voice_take`, then set it as the project's narrator in the web app.
4. `studio_episode_action(project_id, ep, "produce")`, follow with `studio_telemetry`, inspect with `studio_get_episode`,
   then `approve`.

## Voices per character (`studio_voices.py`)
1. **Takes** (`studio_import_voice_take`, `studio_design_voice`): a recording or a designed voice becomes a voice of the
   project's library (24 kHz mono, cut at a natural pause <= 15 s, transcribed with faster-whisper). Fix the text with
   `studio_update_voice` if needed: the transcript must match the audio.
2. **Cast** (`studio_set_cast_character`): each character gets a description, a library voice, speed and pitch.
3. **Samples and approval** (`studio_voice_sample`, `studio_approve_voice`).
4. **Lines** (`studio_generate_lines`, `studio_lines_status`) and loose lines (`studio_voice_clip`).

## Character LoRAs (`studio_lora.py`, ai-toolkit in AI_TOOLKIT_DIR)
1. **Create** (`studio_create_lora`): a character's master + variants, a rare trigger word (e.g. `ohwxchar`) and a short
   caption per image (what changes: pose, action, background).
2. **Train** (`studio_train_lora`): one training at a time; it takes the GPU and GPU routes answer 503 until it ends.
3. **Try** (`studio_lora_generate`): prompt with the trigger -> image in `<local_dir>/imagenes/`.
"""


def _api(method: str, path: str, body: Optional[Dict[str, Any]] = None, timeout: int = 30) -> Any:
    if not STUDIO_KEY:
        raise RuntimeError("AI_STUDIO_API_KEY is not set (environment or the studio's .env)")
    url = f"{STUDIO_API}{path}"
    data = json.dumps(body).encode("utf-8") if body is not None else None
    headers = {"X-API-Key": STUDIO_KEY}
    if data is not None:
        headers["Content-Type"] = "application/json"
    req = urllib.request.Request(url, data=data, headers=headers, method=method)
    try:
        with urllib.request.urlopen(req, timeout=timeout) as r:
            return json.loads(r.read().decode("utf-8"))
    except urllib.error.HTTPError as e:
        detail = e.read().decode("utf-8", errors="ignore")
        raise RuntimeError(f"HTTP {e.code} on {method} {path}: {detail}")
    except Exception as e:
        raise RuntimeError(f"Studio API unreachable ({STUDIO_API}): {e}")


TOOLS: List[Dict[str, Any]] = [
    {
        "name": "studio_architecture_overview",
        "description": "Returns the AI Studio architecture: services, data layout, episode pipeline, voices, LoRAs and the typical agent workflow.",
        "inputSchema": {"type": "object", "properties": {}},
    },
    {
        "name": "studio_telemetry",
        "description": "Returns live GPU VRAM/temperature/utilization, RAM, disk, ComfyUI status, GPU mode (full/light), the running job and enabled modules.",
        "inputSchema": {"type": "object", "properties": {}},
    },
    {
        "name": "studio_list_projects",
        "description": "Lists the AI Studio projects with their folders, settings and episode counts.",
        "inputSchema": {"type": "object", "properties": {}},
    },
    {
        "name": "studio_create_project",
        "description": "Creates a new AI Studio project (its own folders, aspect ratio, visual style prompt and modules). The narrator voice is chosen later from the project's own voice library.",
        "inputSchema": {
            "type": "object",
            "properties": {
                "name": {"type": "string", "description": "Human name of the project (e.g. 'City Stories')"},
                "tagline": {"type": "string", "description": "Short description"},
                "aspect": {"type": "string", "enum": ["9:16", "16:9", "1:1", "4:5"], "default": "9:16"},
                "modulos": {
                    "type": "object",
                    "description": "What the project produces. Omit for all but modeling; a voice-only project: {\"tts\": true}",
                    "properties": {"tts": {"type": "boolean"}, "image": {"type": "boolean"}, "video": {"type": "boolean"},
                                   "subtitles": {"type": "boolean"}, "modeling": {"type": "boolean"}},
                },
                "style_prompt": {"type": "string", "description": "Base visual style prompt for every image of the project"},
                "local_dir": {"type": "string", "description": "Optional absolute folder for the project (default: DATA_DIR/projects/<id>)"},
            },
            "required": ["name"],
        },
    },
    {
        "name": "studio_import_catalog_items",
        "description": "Imports or updates episodes in a project's catalog (so an agent can write a series and load it in one step). Sample episodes are dropped on the first import.",
        "inputSchema": {
            "type": "object",
            "properties": {
                "project_id": {"type": "string"},
                "items": {
                    "type": "array",
                    "description": "Episodes: {numero, titulo, guion (the script), nota (optional closing line), personajes (comma-separated names)}",
                    "items": {"type": "object"},
                },
                "replace": {"type": "boolean", "default": False, "description": "Replace the whole catalog instead of merging"},
            },
            "required": ["project_id", "items"],
        },
    },
    {
        "name": "studio_list_episodes",
        "description": "Lists a project's episodes filtered by status (ALL, PENDIENTE, EN_REVISION, EN_PROGRESO, HECHA) or a search query.",
        "inputSchema": {
            "type": "object",
            "properties": {
                "project_id": {"type": "string"},
                "status": {"type": "string", "default": "ALL"},
                "query": {"type": "string", "default": ""},
                "limit": {"type": "integer", "default": 25},
            },
            "required": ["project_id"],
        },
    },
    {
        "name": "studio_get_episode",
        "description": "Returns one episode: script, storyboard scenes, timed subtitles, files on disk (audios/images/clips) and media URLs.",
        "inputSchema": {
            "type": "object",
            "properties": {"project_id": {"type": "string"}, "episode_num": {"type": "integer"}},
            "required": ["project_id", "episode_num"],
        },
    },
    {
        "name": "studio_episode_action",
        "description": "Runs an action on an episode: 'produce' (start or resume the pipeline), 'approve' (mark it done; the video stays in its folder), 'revise_scene' (redo one scene with feedback), 'generate_storyboard' (rebuild the storyboard) or 'discard' (delete its files and reset it to PENDIENTE).",
        "inputSchema": {
            "type": "object",
            "properties": {
                "project_id": {"type": "string"},
                "episode_num": {"type": "integer"},
                "action": {"type": "string", "enum": ["produce", "approve", "revise_scene", "generate_storyboard", "discard"]},
                "scene_num": {"type": "integer", "description": "Required only when action='revise_scene'"},
                "feedback": {"type": "string", "description": "Visual revision note when action='revise_scene'"},
                "scope": {"type": "string", "enum": ["all", "images", "audio", "videos", "subs"], "default": "all", "description": "What to discard"},
            },
            "required": ["project_id", "episode_num", "action"],
        },
    },
    {
        "name": "studio_list_characters",
        "description": "Lists a project's characters (description, category, master image, style reference flag) and the ones episodes still need.",
        "inputSchema": {"type": "object", "properties": {"project_id": {"type": "string"}}, "required": ["project_id"]},
    },
    {
        "name": "studio_set_character",
        "description": "Creates or updates a project character: name, description (how it looks), category (person, animal, creature, object) and whether its master image is a style reference for the project.",
        "inputSchema": {
            "type": "object",
            "properties": {
                "project_id": {"type": "string"},
                "slug": {"type": "string"},
                "nombre": {"type": "string"},
                "descripcion": {"type": "string"},
                "categoria": {"type": "string", "enum": ["person", "animal", "creature", "object"]},
                "referencia_estilo": {"type": "boolean"},
            },
            "required": ["project_id", "slug"],
        },
    },
    {
        "name": "studio_regenerate_character",
        "description": "Makes a new master image for a project character (the old one is kept as a variant), with optional visual feedback.",
        "inputSchema": {
            "type": "object",
            "properties": {
                "project_id": {"type": "string"},
                "slug": {"type": "string"},
                "feedback": {"type": "string", "default": ""},
            },
            "required": ["project_id", "slug"],
        },
    },
    {
        "name": "studio_set_gpu_mode",
        "description": "Restarts ComfyUI in 'full' (reserve 3 GB of VRAM for the system) or 'light' (reserve 4.8 GB) mode when idle.",
        "inputSchema": {
            "type": "object",
            "properties": {"mode": {"type": "string", "enum": ["full", "light"]}},
            "required": ["mode"],
        },
    },
    {
        "name": "studio_set_modules",
        "description": "Enables or disables pipeline modules (tts, image, video, subtitles).",
        "inputSchema": {
            "type": "object",
            "properties": {
                "tts": {"type": "boolean"},
                "image": {"type": "boolean"},
                "video": {"type": "boolean"},
                "subtitles": {"type": "boolean"},
            },
        },
    },
    {
        "name": "studio_stop_or_free_vram",
        "description": "Stops active production jobs ('stop') or unloads GPU models to free VRAM ('free_vram').",
        "inputSchema": {
            "type": "object",
            "properties": {"command": {"type": "string", "enum": ["stop", "free_vram"]}},
            "required": ["command"],
        },
    },
    {
        "name": "studio_list_voices",
        "description": "Lists a project's voice library (each project has its own; they are never shared), with reference transcript and duration.",
        "inputSchema": {"type": "object", "properties": {"project_id": {"type": "string"}}, "required": ["project_id"]},
    },
    {
        "name": "studio_import_voice_take",
        "description": "Imports a real voice recording from a local path as a clonable voice in a project's library (cleans it, cuts at a natural pause <= max_seg and transcribes it with local whisper). Re-importing the same slug replaces the take.",
        "inputSchema": {
            "type": "object",
            "properties": {
                "project_id": {"type": "string", "description": "Project that owns the voice"},
                "ruta": {"type": "string", "description": "Local path of the take (wav, mp3, m4a, ogg...)"},
                "nombre": {"type": "string", "description": "Human name of the voice"},
                "slug": {"type": "string", "description": "Library id (default: from nombre)"},
                "genero": {"type": "string", "description": "hombre / mujer / ..."},
                "notas": {"type": "string", "description": "Age, timbre, accent, who recorded it and with what consent"},
                "idioma": {"type": "string", "description": "es / en (default: detected)"},
                "inicio": {"type": "number", "default": 0, "description": "Seconds to skip at the start"},
                "max_seg": {"type": "number", "default": 15},
                "transcripcion": {"type": "string", "description": "Exact text of the take, if known (skips whisper and the auto cut)"},
            },
            "required": ["project_id", "ruta"],
        },
    },
    {
        "name": "studio_design_voice",
        "description": "Creates a synthetic voice in a project's library from a description with Qwen3-TTS VoiceDesign (no real recording needed): it speaks `texto` (10-15 s) in the described voice and stores it as a clonable take. Running it again with the same slug gives another version.",
        "inputSchema": {
            "type": "object",
            "properties": {
                "project_id": {"type": "string", "description": "Project that owns the voice"},
                "nombre": {"type": "string"},
                "slug": {"type": "string"},
                "instruccion": {"type": "string", "description": "How it sounds: age, gender, timbre, pace, mood (English works best)"},
                "texto": {"type": "string", "description": "What the take says, 10-15 s, ideally in character"},
                "idioma": {"type": "string", "enum": ["es", "en"], "default": "es"},
                "genero": {"type": "string"},
                "notas": {"type": "string"},
            },
            "required": ["project_id", "nombre", "instruccion", "texto"],
        },
    },
    {
        "name": "studio_update_voice",
        "description": "Fixes a voice of a project's library: name, gender, notes or the reference transcript (it must match the audio word for word).",
        "inputSchema": {
            "type": "object",
            "properties": {
                "project_id": {"type": "string"},
                "slug": {"type": "string"}, "nombre": {"type": "string"}, "genero": {"type": "string"},
                "notas": {"type": "string"}, "ref_txt": {"type": "string"},
            },
            "required": ["project_id", "slug"],
        },
    },
    {
        "name": "studio_copy_voice",
        "description": "Copies (clones) a voice from one project's library into another project's library. Projects never share voices: this is the only way to use a voice elsewhere. The copy keeps the same reference audio, so it sounds identical.",
        "inputSchema": {
            "type": "object",
            "properties": {
                "project_id": {"type": "string", "description": "Project that has the voice"},
                "slug": {"type": "string", "description": "Voice to copy"},
                "destino": {"type": "string", "description": "Project that receives the copy"},
                "nuevo_slug": {"type": "string", "description": "Name in the destination (default: the same)"},
            },
            "required": ["project_id", "slug", "destino"],
        },
    },
    {
        "name": "studio_get_cast",
        "description": "Returns a project's cast: each character with description, assigned voice, speed, pitch, sample URLs and approval state.",
        "inputSchema": {"type": "object", "properties": {"project_id": {"type": "string"}}, "required": ["project_id"]},
    },
    {
        "name": "studio_set_cast_character",
        "description": "Creates or updates a character in a project's cast. Only the fields given change. Changing voz, velocidad or tono un-approves it.",
        "inputSchema": {
            "type": "object",
            "properties": {
                "project_id": {"type": "string"},
                "slug": {"type": "string", "description": "Character id (e.g. 'old_sailor')"},
                "nombre": {"type": "string", "description": "Name as it appears in the lines (e.g. 'Old Sailor')"},
                "alias": {"type": "array", "items": {"type": "string"}, "description": "Other names the lines use for this character"},
                "descripcion": {"type": "string", "description": "Who they are and how they must sound (age, pace, mood)"},
                "voz": {"type": "string", "description": "Library voice slug"},
                "velocidad": {"type": "number", "description": "0.6-1.5 (1 = as cloned)"},
                "tono": {"type": "number", "description": "Pitch shift in semitones, -6..+6"},
                "muestra_es": {"type": "string", "description": "Sample sentence in Spanish"},
                "muestra_en": {"type": "string", "description": "Sample sentence in English"},
            },
            "required": ["project_id", "slug"],
        },
    },
    {
        "name": "studio_voice_sample",
        "description": "Renders a character's sample sentence with its current voice settings (takes ~10-45 s). Returns the sample URL.",
        "inputSchema": {
            "type": "object",
            "properties": {
                "project_id": {"type": "string"}, "slug": {"type": "string"},
                "idioma": {"type": "string", "enum": ["es", "en"], "default": "es"},
                "texto": {"type": "string", "description": "Optional sentence (saved as the new sample sentence)"},
            },
            "required": ["project_id", "slug"],
        },
    },
    {
        "name": "studio_approve_voice",
        "description": "Approves (or un-approves) a character's voice. Only the user's explicit approval after listening should set it.",
        "inputSchema": {
            "type": "object",
            "properties": {"project_id": {"type": "string"}, "slug": {"type": "string"}, "aprobada": {"type": "boolean", "default": True}},
            "required": ["project_id", "slug"],
        },
    },
    {
        "name": "studio_generate_lines",
        "description": "Starts a background batch that renders lines {id, personaje, texto, idioma} with each character's voice to <local_dir>/audios/<idioma>/<id>.mp3. Pass the list inline (lineas) or as a JSON file path (lineas_path). Follow it with studio_lines_status.",
        "inputSchema": {
            "type": "object",
            "properties": {
                "project_id": {"type": "string"},
                "lineas": {"type": "array", "items": {"type": "object"}},
                "lineas_path": {"type": "string", "description": "Local JSON file with the list of lines"},
                "rehacer": {"type": "boolean", "default": False, "description": "Render again lines that are already up to date"},
                "solo_aprobadas": {"type": "boolean", "default": True, "description": "Skip characters whose voice is not approved"},
            },
            "required": ["project_id"],
        },
    },
    {
        "name": "studio_lines_status",
        "description": "Progress of a project's line batch and the list of rendered lines (duration, size, URL).",
        "inputSchema": {"type": "object", "properties": {"project_id": {"type": "string"}}, "required": ["project_id"]},
    },
    {
        "name": "studio_voice_clip",
        "description": "Renders ONE loose line right away (takes ~10-60 s) to <local_dir>/audios/sueltas/<file>.mp3, with a cast character's voice, speed and pitch (approval not needed) or with a library voice. Use it to try a text; for many lines use studio_generate_lines.",
        "inputSchema": {
            "type": "object",
            "properties": {
                "project_id": {"type": "string"},
                "texto": {"type": "string", "description": "What is said (max 1500 characters)"},
                "idioma": {"type": "string", "enum": ["es", "en"], "default": "es"},
                "personaje": {"type": "string", "description": "Cast character slug or name (uses its voice settings)"},
                "voz": {"type": "string", "description": "Or a voice slug of this project's library (when no personaje)"},
                "velocidad": {"type": "number", "description": "Only with voz: 0.6-1.5"},
                "tono": {"type": "number", "description": "Only with voz: semitones -6..+6"},
                "titulo": {"type": "string", "description": "Optional title (also names the file)"},
            },
            "required": ["project_id", "texto"],
        },
    },
    {
        "name": "studio_list_loras",
        "description": "Lists a project's character LoRAs (trigger, state, versions, checkpoints), the training running now (one at a time server-wide) and whether ai-toolkit is installed.",
        "inputSchema": {"type": "object", "properties": {"project_id": {"type": "string"}}, "required": ["project_id"]},
    },
    {
        "name": "studio_create_lora",
        "description": "Creates a LoRA dataset from a character's images (<characters_dir>/<personaje>/: master + variants) in <local_dir>/loras/<nombre>/, and optionally starts training. Without 'archivos' it takes every image of the character except mosaics and duplicates. Captions = trigger + description of what changes (pose, action, background).",
        "inputSchema": {
            "type": "object",
            "properties": {
                "project_id": {"type": "string"},
                "nombre": {"type": "string", "description": "LoRA name (letters, numbers, _)"},
                "trigger": {"type": "string", "description": "Rare single word that activates it, e.g. ohwxchar"},
                "personaje": {"type": "string", "description": "Character folder slug in the project's characters_dir"},
                "archivos": {"type": "array", "items": {"type": "string"}, "description": "Optional: image file names of that character"},
                "descripciones": {"type": "object", "description": "Optional {archivo: description}; default: words from the file name"},
                "pasos": {"type": "integer", "default": 1500},
                "resolucion": {"type": "array", "items": {"type": "integer"}, "default": [512]},
                "rango": {"type": "integer", "default": 16},
                "entrenar": {"type": "boolean", "default": False},
            },
            "required": ["project_id", "nombre", "trigger", "personaje"],
        },
    },
    {
        "name": "studio_train_lora",
        "description": "Starts (entrenar), resumes from the last checkpoint (continuar) or stops (parar) a LoRA training. Training refuses if other jobs are running; while it runs the GPU is reserved (image/video/voice routes answer 503).",
        "inputSchema": {
            "type": "object",
            "properties": {
                "project_id": {"type": "string"},
                "nombre": {"type": "string"},
                "accion": {"type": "string", "enum": ["entrenar", "continuar", "parar"], "default": "entrenar"},
                "pasos": {"type": "integer"},
                "resolucion": {"type": "array", "items": {"type": "integer"}},
                "rango": {"type": "integer"},
            },
            "required": ["project_id", "nombre"],
        },
    },
    {
        "name": "studio_lora_status",
        "description": "The training running now (phase, step, loss, ETA, VRAM) and, with nombre, that LoRA's last log lines and training history.",
        "inputSchema": {
            "type": "object",
            "properties": {"project_id": {"type": "string"}, "nombre": {"type": "string"}, "lineas": {"type": "integer", "default": 40}},
            "required": ["project_id"],
        },
    },
    {
        "name": "studio_lora_generate",
        "description": "Generates a test image with a trained LoRA (the trigger is prepended if missing) and saves it to <local_dir>/imagenes/. fuerza 0 = without the LoRA (same seed, to compare). Takes ~30-90 s.",
        "inputSchema": {
            "type": "object",
            "properties": {
                "project_id": {"type": "string"},
                "nombre": {"type": "string"},
                "prompt": {"type": "string"},
                "fuerza": {"type": "number", "default": 0.9},
                "semilla": {"type": "integer", "default": 0},
                "checkpoint": {"type": "string", "description": "Optional checkpoint file of the last training; default the final version"},
                "ancho": {"type": "integer"},
                "alto": {"type": "integer"},
            },
            "required": ["project_id", "nombre", "prompt"],
        },
    },
]

RESOURCES: List[Dict[str, Any]] = [
    {
        "uri": "studio://architecture",
        "name": "AI Studio Architecture Guide",
        "description": "Complete architecture, paths, models, and onboarding guide for AI Studio.",
        "mimeType": "text/markdown",
    },
    {
        "uri": "studio://projects",
        "name": "AI Studio Projects",
        "description": "The projects as the API lists them (folders, settings, episode counts).",
        "mimeType": "application/json",
    },
]


def _call_tool(name: str, args: Dict[str, Any]) -> Any:
    if name == "studio_architecture_overview":
        return {"architecture": ARCHITECTURE_DOC, "api_url": STUDIO_API}
    if name == "studio_telemetry":
        return _api("GET", "/api/studio/telemetry")
    if name == "studio_list_projects":
        return _api("GET", "/api/studio/projects")
    if name == "studio_create_project":
        return _api("POST", "/api/studio/projects", args)
    if name == "studio_import_catalog_items":
        return _api("POST", f"/api/studio/projects/{urllib.parse.quote(args['project_id'])}/catalog-items",
                    {"items": args["items"], "replace": bool(args.get("replace", False))}, timeout=60)
    if name == "studio_list_episodes":
        pid = urllib.parse.quote(args["project_id"])
        sp = urllib.parse.urlencode({"status": args.get("status", "ALL"), "q": args.get("query", "")})
        res = _api("GET", f"/api/studio/projects/{pid}/episodes?{sp}")
        lim = int(args.get("limit", 25))
        res["episodes"] = res.get("episodes", [])[:lim]
        return res
    if name == "studio_get_episode":
        pid = urllib.parse.quote(args["project_id"])
        return _api("GET", f"/api/studio/projects/{pid}/episodes/{int(args['episode_num'])}")
    if name == "studio_episode_action":
        pid = urllib.parse.quote(args["project_id"])
        ep = int(args["episode_num"])
        payload = {"action": args["action"], "scope": args.get("scope", "all")}
        if args.get("scene_num") is not None:
            payload["scene_num"] = int(args["scene_num"])
        if args.get("feedback"):
            payload["feedback"] = args["feedback"]
        return _api("POST", f"/api/studio/projects/{pid}/episodes/{ep}/action", payload, timeout=180)
    if name == "studio_list_characters":
        pid = urllib.parse.quote(args["project_id"])
        return _api("GET", f"/api/studio/projects/{pid}/characters")
    if name == "studio_set_character":
        body = {k: args[k] for k in ("nombre", "descripcion", "categoria", "referencia_estilo") if k in args}
        return _api("PUT", f"/api/studio/projects/{urllib.parse.quote(args['project_id'])}/characters/{urllib.parse.quote(args['slug'])}", body)
    if name == "studio_regenerate_character":
        pid = urllib.parse.quote(args["project_id"])
        return _api("POST", f"/api/studio/projects/{pid}/characters/{args['slug']}/regenerate", {"feedback": args.get("feedback", "")})
    if name == "studio_set_gpu_mode":
        return _api("POST", "/api/studio/gpu-mode", {"mode": args["mode"]})
    if name == "studio_set_modules":
        return _api("POST", "/api/studio/modules", args)
    if name == "studio_stop_or_free_vram":
        if args["command"] == "stop":
            return _api("POST", "/api/studio/stop", {})
        return _api("POST", "/api/studio/free-vram", {})
    if name == "studio_list_voices":
        return _api("GET", f"/api/studio/projects/{args['project_id']}/voices")
    if name == "studio_import_voice_take":
        body = {k: v for k, v in args.items() if k != "project_id"}
        return _api("POST", f"/api/studio/projects/{args['project_id']}/voices/import-path", body, timeout=400)
    if name == "studio_design_voice":
        body = {k: v for k, v in args.items() if k != "project_id"}
        return _api("POST", f"/api/studio/projects/{args['project_id']}/voices/design", body, timeout=600)
    if name == "studio_update_voice":
        body = {k: v for k, v in args.items() if k not in ("project_id", "slug")}
        return _api("PATCH", f"/api/studio/projects/{args['project_id']}/voices/{urllib.parse.quote(args['slug'])}", body)
    if name == "studio_copy_voice":
        body = {"destino": args["destino"], "slug": args.get("nuevo_slug", "")}
        return _api("POST", f"/api/studio/projects/{args['project_id']}/voices/{urllib.parse.quote(args['slug'])}/copy", body)
    if name == "studio_get_cast":
        return _api("GET", f"/api/studio/projects/{args['project_id']}/cast")
    if name == "studio_set_cast_character":
        body = {k: v for k, v in args.items() if k not in ("project_id", "slug")}
        return _api("PUT", f"/api/studio/projects/{args['project_id']}/cast/{urllib.parse.quote(args['slug'])}", body)
    if name == "studio_voice_sample":
        body = {"idioma": args.get("idioma", "es"), **({"texto": args["texto"]} if args.get("texto") else {})}
        return _api("POST", f"/api/studio/projects/{args['project_id']}/cast/{urllib.parse.quote(args['slug'])}/sample", body, timeout=600)
    if name == "studio_approve_voice":
        return _api("POST", f"/api/studio/projects/{args['project_id']}/cast/{urllib.parse.quote(args['slug'])}/approve", {"aprobada": bool(args.get("aprobada", True))})
    if name == "studio_generate_lines":
        lineas = args.get("lineas")
        if not lineas and args.get("lineas_path"):
            lineas = json.loads(Path(args["lineas_path"]).read_text(encoding="utf-8-sig"))
        if not lineas:
            raise RuntimeError("Pasa 'lineas' o 'lineas_path'")
        body = {"lineas": lineas, "rehacer": bool(args.get("rehacer", False)), "solo_aprobadas": bool(args.get("solo_aprobadas", True))}
        return _api("POST", f"/api/studio/projects/{args['project_id']}/lines", body, timeout=60)
    if name == "studio_lines_status":
        res = _api("GET", f"/api/studio/projects/{args['project_id']}/lines")
        n = {lang: len(d) for lang, d in res.get("archivos", {}).items()}
        return {"job": res.get("job"), "dir": res.get("dir"), "generadas": n,
                "archivos": {lang: {i: {k: m[k] for k in ("personaje", "duracion", "kb")} for i, m in d.items()} for lang, d in res.get("archivos", {}).items()}}
    if name == "studio_voice_clip":
        body = {k: v for k, v in args.items() if k != "project_id"}
        return _api("POST", f"/api/studio/projects/{args['project_id']}/clips", body, timeout=600)
    if name.startswith("studio_") and "lora" in name:
        return _call_lora_tool(name, args)
    raise RuntimeError(f"Unknown tool: {name}")


def _call_lora_tool(name: str, args: Dict[str, Any]) -> Any:
    base = f"/api/studio/projects/{urllib.parse.quote(args['project_id'])}/loras"
    ajustes = {k: args[k] for k in ("pasos", "resolucion", "rango") if args.get(k) is not None}
    if name == "studio_list_loras":
        res = _api("GET", base)
        return {"loras": [{k: l.get(k) for k in ("nombre", "trigger", "estado", "imagenes", "version", "archivo", "ajustes", "ultimo_entrenamiento")}
                          for l in res.get("loras", [])], "trabajo": res.get("trabajo"), "instalacion": res.get("instalacion")}
    if name == "studio_create_lora":
        fuente = f"personaje:{args['personaje']}"
        grupos = _api("GET", f"{base}/fuentes").get("grupos", [])
        grupo = next((g for g in grupos if g["fuente"] == fuente), None)
        if not grupo:
            raise RuntimeError(f"El personaje '{args['personaje']}' no tiene imagenes en este proyecto")
        descs = args.get("descripciones") or {}
        if args.get("archivos"):
            imgs = [i for i in grupo["imagenes"] if i["archivo"] in set(args["archivos"])]
        else:
            imgs = [i for i in grupo["imagenes"] if not i["mosaico"] and not i["duplicada_de"]]
        body = {"nombre": args["nombre"], "trigger": args["trigger"], "entrenar": bool(args.get("entrenar", False)), "ajustes": ajustes,
                "imagenes": [{"fuente": fuente, "archivo": i["archivo"], "descripcion": descs.get(i["archivo"], i["sugerencia"])} for i in imgs]}
        res = _api("POST", base, body, timeout=120)
        lora = res.get("lora", {})
        return {"ok": res.get("ok"), "nombre": lora.get("nombre"), "imagenes": lora.get("imagenes"), "dir": lora.get("dir"),
                "avisos": res.get("avisos"), "trabajo": res.get("trabajo")}
    if name == "studio_train_lora":
        nombre = urllib.parse.quote(args["nombre"])
        accion = args.get("accion", "entrenar")
        if accion == "parar":
            return _api("POST", f"{base}/{nombre}/parar", {})
        return _api("POST", f"{base}/{nombre}/entrenar", {"ajustes": ajustes or None, "continuar": accion == "continuar"}, timeout=60)
    if name == "studio_lora_status":
        if not args.get("nombre"):
            return _api("GET", "/api/studio/loras/trabajo")
        nombre = urllib.parse.quote(args["nombre"])
        log = _api("GET", f"{base}/{nombre}/registro?lineas={int(args.get('lineas', 40))}")
        ficha = _api("GET", f"{base}/{nombre}").get("lora", {})
        return {"trabajo": log.get("trabajo"), "registro": log.get("lineas"), "estado": ficha.get("estado"),
                "entrenamientos": ficha.get("entrenamientos"), "checkpoints": ficha.get("checkpoints")}
    if name == "studio_lora_generate":
        body = {k: args[k] for k in ("prompt", "fuerza", "semilla", "checkpoint", "ancho", "alto") if args.get(k) is not None}
        res = _api("POST", f"{base}/{urllib.parse.quote(args['nombre'])}/generar", body, timeout=600)
        img = res.get("imagen", {})
        return {k: img.get(k) for k in ("ruta", "prompt", "fuerza", "semilla", "ancho", "alto", "gen_sec", "checkpoint")}
    raise RuntimeError(f"Unknown tool: {name}")


def _send(msg: Dict[str, Any]) -> None:
    sys.stdout.write(json.dumps(msg, ensure_ascii=False) + "\n")
    sys.stdout.flush()


def main() -> None:
    for line in sys.stdin:
        line = line.strip()
        if not line:
            continue
        try:
            req = json.loads(line)
        except Exception:
            continue
        req_id = req.get("id")
        method = req.get("method", "")
        params = req.get("params") or {}

        if method == "notifications/initialized":
            continue
        if method == "initialize":
            _send({
                "jsonrpc": "2.0",
                "id": req_id,
                "result": {
                    "protocolVersion": "2024-11-05",
                    "capabilities": {"tools": {}, "resources": {}},
                    "serverInfo": {"name": "ai-studio-mcp", "version": "1.0.0"},
                },
            })
        elif method == "ping":
            _send({"jsonrpc": "2.0", "id": req_id, "result": {}})
        elif method == "tools/list":
            _send({"jsonrpc": "2.0", "id": req_id, "result": {"tools": TOOLS}})
        elif method == "tools/call":
            tname = params.get("name", "")
            targs = params.get("arguments") or {}
            try:
                out = _call_tool(tname, targs)
                txt = out if isinstance(out, str) else json.dumps(out, ensure_ascii=False, indent=2)
                _send({"jsonrpc": "2.0", "id": req_id, "result": {"content": [{"type": "text", "text": txt}]}})
            except Exception as e:
                _send({"jsonrpc": "2.0", "id": req_id, "result": {"isError": True, "content": [{"type": "text", "text": str(e)}]}})
        elif method == "resources/list":
            _send({"jsonrpc": "2.0", "id": req_id, "result": {"resources": RESOURCES}})
        elif method == "resources/read":
            uri = params.get("uri", "")
            if uri == "studio://architecture":
                _send({"jsonrpc": "2.0", "id": req_id, "result": {"contents": [{"uri": uri, "mimeType": "text/markdown", "text": ARCHITECTURE_DOC}]}})
            elif uri == "studio://projects":
                try:
                    raw = json.dumps(_api("GET", "/api/studio/projects"), ensure_ascii=False, indent=2)
                except Exception as e:
                    raw = json.dumps({"error": str(e)})
                _send({"jsonrpc": "2.0", "id": req_id, "result": {"contents": [{"uri": uri, "mimeType": "application/json", "text": raw}]}})
            else:
                _send({"jsonrpc": "2.0", "id": req_id, "error": {"code": -32602, "message": f"Unknown resource: {uri}"}})
        elif req_id is not None:
            _send({"jsonrpc": "2.0", "id": req_id, "error": {"code": -32601, "message": f"Method not found: {method}"}})


if __name__ == "__main__":
    main()
