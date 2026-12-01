# AI Studio Base

**[English](#english) · [Español](#español)**

A self-hosted AI studio that runs on your own GPU: characters with image and voice, voice cloning and design, audio
lines, short videos and episodes (script → storyboard → narration → images → image-to-video → subtitles → final video),
LoRA training, model tests and benchmarks, and a model manager — all from a web UI.

Un estudio de IA que corre en tu propia GPU: personajes con imagen y voz, clonación y diseño de voces, frases de audio,
videos cortos y episodios (guion → storyboard → narración → imágenes → imagen a video → subtítulos → video final),
entrenamiento de LoRAs, pruebas y benchmarks de modelos y un gestor de modelos, todo desde una web.

---

## English

### What's inside

| Area | What it does |
|---|---|
| **Projects** | Each project is a separate instance (its own folder, voices, characters, templates and episodes). Choose which sections it has: video, image, audio, subtitles, 3D sheets. |
| **Characters** | One character = an image and/or a voice. Images with Qwen-Image (via ComfyUI), voices cloned from a 10–20 s recording or designed from a text description (Qwen3-TTS). |
| **Audio** | Library of generated audio, voice templates (accents, creatures, characters) and phrases you can render with any character. |
| **Episodes** | Catalog of episodes (3 samples included) → storyboard → per scene: narration, image, Wan 2.2 image-to-video, burned-in subtitles → final 9:16 or 16:9 video, with review/approval. |
| **Subtitles** | Style editor with live preview and ready-made style templates. |
| **LoRAs** | Train character LoRAs with [ai-toolkit](https://github.com/ostris/ai-toolkit) from the project's own images and test them in ComfyUI. |
| **Tests** | Pick one installed model (image, voice or video), write a prompt or use a template, see the result and its history. |
| **Benchmark** | Same prompt on several image models, side by side, with history. |
| **Models** | Installed models by type, and **Add model**: paste a Hugging Face or Civitai link (or a local file path) and the server downloads it to the right folder in the background, shows the license first, never overwrites, and checks the file (SHA-256 when available). |
| **Director chat** | A small assistant that answers status questions and starts episode jobs. |
| **MCP server** | `ai_studio_mcp.py` exposes the studio to MCP clients (Claude Code, Claude Desktop…). |

### Requirements

- An NVIDIA GPU. 16 GB of VRAM is a comfortable minimum for image + video (Wan 2.2 14B in Q4 GGUF); 32–64 GB of RAM helps.
- Windows 10/11 or Linux. Python 3.11 or 3.12. Node.js 20+. `ffmpeg` on the PATH.
- A recent [ComfyUI](https://github.com/comfyanonymous/ComfyUI) (it must have the `TextEncodeQwenImage21` node) with these custom nodes:
  [ComfyUI-GGUF](https://github.com/city96/ComfyUI-GGUF) (only for `.gguf` video models),
  [ComfyUI-KJNodes](https://github.com/kijai/ComfyUI-KJNodes) + `sageattention` (or set `VIDEO_SAGE_ATTENTION=0`) and
  [ComfyUI-VideoHelperSuite](https://github.com/Kosinkadink/ComfyUI-VideoHelperSuite) (video output).
- Optional: [ai-toolkit](https://github.com/ostris/ai-toolkit) in `trainers/ai-toolkit` for LoRA training.
- Disk: about 60–100 GB for the models.

### Models

Put them in `models/<folder>` (or set `AI_STUDIO_MODELS`). The file names below are the defaults; if yours are
different, set the matching variable in `.env`. You can also download them from the app: **Tests › Models › Add model**.

| Use | Folder | Default file (variable) |
|---|---|---|
| Image model | `diffusion_models` | `qwen_image_2.1_turbo_int8_convrot.safetensors` (`IMAGE_MODEL`) |
| Image text encoder | `text_encoders` | `qwen3vl_8b_int8_convrot.safetensors` (`IMAGE_TEXT_ENCODER`) |
| Image VAE | `vae` | `qwen_image_2.1_vae_bf16.safetensors` (`IMAGE_VAE`) |
| Video model (high / low noise) | `unet` | `wan2.2_i2v_high_noise_14B_Q4_K_M.gguf` / `wan2.2_i2v_low_noise_14B_Q4_K_M.gguf` (`VIDEO_MODEL_HIGH` / `VIDEO_MODEL_LOW`) |
| Video speed LoRAs (4 steps) | `loras` | `wan2.2_i2v_lightx2v_4steps_lora_v1_high_noise.safetensors` / `…_low_noise.safetensors` (`VIDEO_LORA_HIGH` / `VIDEO_LORA_LOW`) |
| Video text encoder | `text_encoders` | `umt5_xxl_fp8_e4m3fn_scaled.safetensors` (`VIDEO_TEXT_ENCODER`) |
| Video VAE | `vae` | `wan_2.1_vae.safetensors` (`VIDEO_VAE`) |
| Voice (clone / design) | Hugging Face cache, downloaded on first use | `Qwen/Qwen3-TTS-12Hz-1.7B-Base`, `Qwen/Qwen3-TTS-12Hz-1.7B-VoiceDesign` |
| Transcription | Hugging Face cache, downloaded on first use | `Systran/faster-whisper-small` |

ComfyUI-ready repackages of many of these are published on Hugging Face (for example under
[Comfy-Org](https://huggingface.co/Comfy-Org)); GGUF quantizations of Wan 2.2 are also available there.

**Licenses of the models are not the license of this code.** Check each model card before using its output
commercially. For example, Wan 2.2 and Qwen3-TTS are released under Apache 2.0, while some Qwen-Image releases use a
research / non-commercial license. The **Add model** dialog shows the license before downloading.

### Install

```bash
git clone <this repository> ai-studio-base
cd ai-studio-base

# 1. Python: install the CUDA build of PyTorch for your GPU first (https://pytorch.org), then:
python -m venv .venv
.venv\Scripts\activate          # Linux/macOS: source .venv/bin/activate
pip install -r requirements.txt

# 2. Web
cd studio_web && npm ci && npm run build && cd ..

# 3. Settings: copy the example and set a long random API key
copy .env.example .env          # Linux/macOS: cp .env.example .env
python -c "import secrets; print(secrets.token_urlsafe(32))"   # paste it as AI_STUDIO_API_KEY in .env
```

4. Install ComfyUI in `ComfyUI/` (or set `COMFYUI_DIR`), add the custom nodes above and copy
   `extra_model_paths.example.yaml` to `ComfyUI/extra_model_paths.yaml` so ComfyUI reads `models/`.
5. Put the models in `models/` (or add them later from the app).

### Run

```bash
# ComfyUI (the studio can also start it for you: see COMFYUI_START_CMD in .env.example)
start_comfyui.bat               # or: cd ComfyUI && python main.py

# Studio server + web on http://127.0.0.1:8999
python studio_server.py         # Windows helper: scripts\studio_server.ps1 iniciar | estado | reiniciar | detener
```

Open http://127.0.0.1:8999 and sign in with your API key. Later you can set a PIN, or Google sign-in with
`GOOGLE_CLIENT_ID` + `GOOGLE_ALLOWED_EMAILS` in `.env`. A **Demo** project with three sample episodes is created on
first run, and every new project starts with those three samples until you import your own catalog
(CSV/XLSX with the columns `numero,titulo,guion,nota`). To produce an episode, first give the project a narrator voice
(Characters › create or clone a voice, then Video › Definition).

### Configuration

Everything lives in `.env` (see `.env.example`): the API key, optional Google sign-in client id, optional Hugging Face
and Civitai tokens (only needed for gated models), optional OpenRouter key (LLM storyboards), the model file names, and
the folders (`AI_STUDIO_ROOT`, `AI_STUDIO_DATA`, `AI_STUDIO_MODELS`, `AI_STUDIO_CACHE`, `COMFYUI_DIR`, `AI_TOOLKIT_DIR`).
Keys and tokens never reach the browser.

### Security

The server listens on `127.0.0.1` by default. If you expose it (reverse proxy, tunnel), use a long random API key,
enable Google sign-in with an allow-list, and never commit `.env`.

### Project layout

```text
studio_server.py      FastAPI server: TTS, image, video, assembly, GPU lock; serves the web
studio_web_api.py     Projects, episodes, characters, media, benchmark, login, telemetry
studio_engine.py      Episode pipeline, storyboard, prompts, subtitles
studio_voices.py      Per-project voice library, cast, phrases, audio clips
studio_templates.py   Prompt, voice and subtitle templates (project + built-in)
studio_lora.py        LoRA training (ai-toolkit) and testing
studio_pruebas.py     Installed models, "Add model" downloads, video tests
studio_paths.py       All folders (configurable)  ·  studio_models.py  model file names  ·  studio_env.py  .env reader
ai_studio_mcp.py      MCP server
studio_web/           React 19 + TypeScript + Tailwind + Vite
scripts/              Start/stop helpers, ai-toolkit download guard
```

### License

[MIT](LICENSE). Model weights are not included and keep their own licenses.

---

## Español

### Qué trae

| Sección | Qué hace |
|---|---|
| **Proyectos** | Cada proyecto es una instancia separada (su carpeta, voces, personajes, plantillas y episodios). Eliges qué secciones tiene: video, imagen, audio, subtítulos, hojas 3D. |
| **Personajes** | Un personaje = una imagen y/o una voz. Imágenes con Qwen-Image (vía ComfyUI); voces clonadas de una grabación de 10–20 s o diseñadas con una descripción (Qwen3-TTS). |
| **Audio** | Biblioteca de audios generados, plantillas de voz (acentos, criaturas, personajes) y frases que puedes generar con cualquier personaje. |
| **Episodios** | Catálogo de episodios (trae 3 de ejemplo) → storyboard → por escena: narración, imagen, video con Wan 2.2, subtítulos quemados → video final 9:16 o 16:9, con revisión y aprobación. |
| **Subtítulos** | Editor de estilo con vista previa y plantillas de estilos listos. |
| **LoRAs** | Entrena LoRAs de personaje con [ai-toolkit](https://github.com/ostris/ai-toolkit) a partir de las imágenes del proyecto y pruébalos en ComfyUI. |
| **Pruebas** | Eliges un modelo instalado (imagen, voz o video), escribes el prompt o usas una plantilla, y ves el resultado con su historial. |
| **Benchmark** | El mismo prompt en varios modelos de imagen, lado a lado, con historial. |
| **Modelos** | Modelos instalados por tipo y **Agregar modelo**: pegas un enlace de Hugging Face o Civitai (o la ruta de un archivo) y el servidor lo descarga en segundo plano a su carpeta, te enseña la licencia antes, nunca pisa un archivo y lo comprueba (SHA-256 cuando el sitio lo da). |
| **Director** | Un asistente pequeño que responde el estado y lanza episodios. |
| **Servidor MCP** | `ai_studio_mcp.py` abre el estudio a clientes MCP (Claude Code, Claude Desktop…). |

### Requisitos

- Una GPU NVIDIA. 16 GB de VRAM es un mínimo cómodo para imagen + video (Wan 2.2 14B en GGUF Q4); 32–64 GB de RAM ayudan.
- Windows 10/11 o Linux. Python 3.11 o 3.12. Node.js 20+. `ffmpeg` en el PATH.
- Un [ComfyUI](https://github.com/comfyanonymous/ComfyUI) reciente (debe tener el nodo `TextEncodeQwenImage21`) con estos nodos:
  [ComfyUI-GGUF](https://github.com/city96/ComfyUI-GGUF) (solo para modelos de video `.gguf`),
  [ComfyUI-KJNodes](https://github.com/kijai/ComfyUI-KJNodes) + `sageattention` (o pon `VIDEO_SAGE_ATTENTION=0`) y
  [ComfyUI-VideoHelperSuite](https://github.com/Kosinkadink/ComfyUI-VideoHelperSuite).
- Opcional: [ai-toolkit](https://github.com/ostris/ai-toolkit) en `trainers/ai-toolkit` para entrenar LoRAs.
- Disco: unos 60–100 GB para los modelos.

### Modelos

Van en `models/<carpeta>` (o donde diga `AI_STUDIO_MODELS`). Los nombres de la tabla de arriba son los de por defecto;
si los tuyos se llaman distinto, pon la variable correspondiente en `.env`. También puedes bajarlos desde la app:
**Pruebas › Modelos › Agregar modelo**.

**La licencia de los modelos no es la de este código.** Revisa la ficha de cada modelo antes de usar lo que genere con
fines comerciales: por ejemplo, Wan 2.2 y Qwen3-TTS son Apache 2.0, y algunas versiones de Qwen-Image tienen licencia
de investigación / no comercial. El diálogo **Agregar modelo** enseña la licencia antes de descargar.

### Instalación

```bash
git clone <este repositorio> ai-studio-base
cd ai-studio-base

# 1. Python: instala primero la versión CUDA de PyTorch para tu GPU (https://pytorch.org) y luego:
python -m venv .venv
.venv\Scripts\activate          # Linux/macOS: source .venv/bin/activate
pip install -r requirements.txt

# 2. Web
cd studio_web && npm ci && npm run build && cd ..

# 3. Ajustes: copia el ejemplo y pon una clave de API larga y aleatoria
copy .env.example .env          # Linux/macOS: cp .env.example .env
python -c "import secrets; print(secrets.token_urlsafe(32))"   # pégala como AI_STUDIO_API_KEY en .env
```

4. Instala ComfyUI en `ComfyUI/` (o define `COMFYUI_DIR`), añade los nodos de arriba y copia
   `extra_model_paths.example.yaml` a `ComfyUI/extra_model_paths.yaml` para que lea `models/`.
5. Pon los modelos en `models/` (o agrégalos luego desde la app).

### Arrancar

```bash
start_comfyui.bat               # o: cd ComfyUI && python main.py
python studio_server.py         # en Windows también: scripts\studio_server.ps1 iniciar | estado | reiniciar | detener
```

Abre http://127.0.0.1:8999 y entra con tu clave de API. Luego puedes poner un PIN, o Google con `GOOGLE_CLIENT_ID` +
`GOOGLE_ALLOWED_EMAILS` en `.env`. La primera vez se crea un proyecto **Demo** con tres episodios de ejemplo; cada
proyecto nuevo empieza con esos tres hasta que importes tu catálogo (CSV/XLSX con las columnas `numero,titulo,guion,nota`).
Para producir un episodio, antes dale al proyecto una voz de narración (Personajes › crea o clona una voz, y luego
Video › Definición).

### Configuración y seguridad

Todo va en `.env` (mira `.env.example`): la clave de API, el cliente de Google (opcional), las claves de Hugging Face y
Civitai (solo para modelos protegidos), la de OpenRouter (storyboards con LLM, opcional), los nombres de los modelos y
las carpetas. Las claves nunca llegan al navegador. El servidor escucha en `127.0.0.1`; si lo publicas (proxy, túnel),
usa una clave larga, activa Google con lista de correos permitidos y nunca subas `.env`.

### Licencia

[MIT](LICENSE). Los pesos de los modelos no vienen incluidos y tienen sus propias licencias.
