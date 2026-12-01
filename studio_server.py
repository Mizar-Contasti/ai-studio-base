"""AI Studio local API server (FastAPI, default http://127.0.0.1:8999).

- POST /tts      -> Qwen3-TTS voice cloning with a voice of a project's library (project + voice) -> MP3
- POST /image    -> ComfyUI image model (IMAGE_MODEL, up to 10 reference images) -> PNG
- POST /video    -> ComfyUI image-to-video (VIDEO_MODEL_HIGH/LOW + 4-step LoRAs) -> MP4
- POST /assemble -> ffmpeg: images + audios (+ optional music) -> MP4
- POST /free     -> unloads the TTS and frees ComfyUI's VRAM
- GET  /health   -> status, ComfyUI online, TTS loaded, model files
- /api/studio/*  -> the web app API (studio_web_api, studio_voices, studio_templates, studio_lora, studio_pruebas)
- /              -> the built web app (studio_web/dist)

GPU lock: the TTS model and ComfyUI never work at the same time; the TTS is unloaded and ComfyUI's VRAM freed between
jobs. Needs AI_STUDIO_API_KEY (in .env or the environment): without it the server does not start.
"""

import gc
import json
import os
import shutil
import subprocess
import threading
import time
import urllib.error
import urllib.request
import uuid
from pathlib import Path
from typing import Any, Dict, List, Optional

import studio_env
import studio_paths as paths

# Model caches inside the studio folder unless the environment says otherwise (before importing torch / transformers)
os.environ.setdefault("HF_HOME", str(paths.HF_HOME))
os.environ.setdefault("TORCH_HOME", str(paths.TORCH_HOME))

from fastapi import FastAPI, Header, HTTPException  # noqa: E402
from fastapi.middleware.cors import CORSMiddleware  # noqa: E402
from fastapi.responses import FileResponse  # noqa: E402
from fastapi.staticfiles import StaticFiles  # noqa: E402
from pydantic import BaseModel  # noqa: E402

import studio_engine as eng  # noqa: E402
from studio_models import MODEL_FILES, TTS_MODELS, VIDEO_SAGE_ATTENTION, unet_loader  # noqa: E402

API_KEY = studio_env.api_key()
COMFY_URL = paths.COMFY_URL
STUDIO_OUT = paths.OUTPUTS_DIR
FFMPEG = paths.FFMPEG_BIN
STUDIO_OUT.mkdir(parents=True, exist_ok=True)

app = FastAPI(title="AI Studio Local API", version="1.0.0")
_origins = [o.strip() for o in (studio_env.env_value("STUDIO_CORS_ORIGINS") or "").split(",") if o.strip()]
if _origins:  # the web app is served by this same server; other origins only if you list them
    app.add_middleware(CORSMiddleware, allow_origins=_origins, allow_credentials=True, allow_methods=["*"], allow_headers=["*"])

gpu_lock = threading.Lock()
_tts_model = None
ENABLED_MODULES = {"tts": True, "image": True, "video": True}
RESOURCE_LIMITS = {"max_vram_pct": 85, "max_ram_pct": 80, "auto_free_vram": True}


class ConfigUpdate(BaseModel):
    tts: Optional[bool] = None
    image: Optional[bool] = None
    video: Optional[bool] = None
    max_vram_pct: Optional[int] = None
    max_ram_pct: Optional[int] = None
    auto_free_vram: Optional[bool] = None


def _check_auth(x_api_key: Optional[str]) -> None:
    import hmac
    if not x_api_key or not hmac.compare_digest(x_api_key.encode("utf-8"), API_KEY.encode("utf-8")):
        raise HTTPException(status_code=401, detail="Invalid X-API-Key")


def _ffmpeg(args: List[str]) -> None:
    res = subprocess.run([FFMPEG, "-y", "-loglevel", "error", *args], capture_output=True, text=True,
                         creationflags=eng.CREATE_NO_WINDOW)
    if res.returncode != 0:
        raise HTTPException(status_code=500, detail=f"ffmpeg: {res.stderr.strip()[-400:]}")


def _unload_tts() -> None:
    global _tts_model
    if _tts_model is not None:
        import torch
        _tts_model = None
        gc.collect()
        if torch.cuda.is_available():
            torch.cuda.empty_cache()


def _free_comfy_vram() -> None:
    eng.comfy_free()


def _enforce_ram_guard() -> None:
    """Never blocks a job: above the RAM target it frees caches first, so the job still runs (maybe slower)."""
    try:
        import psutil
        if psutil.virtual_memory().percent >= RESOURCE_LIMITS.get("max_ram_pct", 80):
            _unload_tts()
            _free_comfy_vram()
            gc.collect()
    except Exception:
        pass


def _ensure_tts():
    global _tts_model
    if _tts_model is None:
        _free_comfy_vram()
        import torch
        from qwen_tts import Qwen3TTSModel  # pip install qwen-tts
        if torch.cuda.is_available():
            try:
                torch.cuda.set_per_process_memory_fraction(max(0.25, min(0.95, RESOURCE_LIMITS["max_vram_pct"] / 100.0)), 0)
            except Exception:
                pass
        device = "cuda:0" if torch.cuda.is_available() else "cpu"
        dtype = torch.bfloat16 if device != "cpu" else torch.float32
        _tts_model = Qwen3TTSModel.from_pretrained(TTS_MODELS["TTS_MODEL"], device_map=device, dtype=dtype)
    return _tts_model


def _queue_comfy(workflow: dict, timeout_s: int = 600) -> dict:
    payload = json.dumps({"prompt": workflow}).encode("utf-8")
    req = urllib.request.Request(f"{COMFY_URL}/prompt", data=payload, headers={"Content-Type": "application/json"})
    try:
        with urllib.request.urlopen(req, timeout=30) as resp:
            pid = json.loads(resp.read().decode("utf-8"))["prompt_id"]
    except urllib.error.HTTPError as e:
        raise HTTPException(status_code=500, detail=f"ComfyUI rejected the workflow: {e.read().decode('utf-8', 'ignore')[:600]}")
    except Exception as e:
        raise HTTPException(status_code=503, detail=f"ComfyUI unreachable at {COMFY_URL}: {e}")
    t0 = time.time()
    errs = 0
    while time.time() - t0 < timeout_s:
        time.sleep(2.0)
        try:
            with urllib.request.urlopen(f"{COMFY_URL}/history/{pid}", timeout=15) as r:
                hist = json.loads(r.read().decode("utf-8"))
            errs = 0
        except Exception as e:
            errs += 1
            if errs >= 6:
                raise HTTPException(status_code=503, detail=f"ComfyUI stopped answering: {e}")
            continue
        if pid in hist:
            entry = hist[pid]
            if entry.get("status", {}).get("status_str") != "success":
                raise HTTPException(status_code=500, detail=f"ComfyUI failed: {entry.get('status')}")
            return entry
    raise HTTPException(status_code=504, detail="ComfyUI generation timed out")


class TTSRequest(BaseModel):
    text: str
    project: str                    # project whose voice library holds the voice
    voice: str                      # voice slug in that library (<local_dir>/voces/<slug>)
    language: str = "Spanish"
    filename: Optional[str] = None
    return_file: bool = False


class ImageRequest(BaseModel):
    prompt: str
    ref_paths: List[str] = []
    negative_prompt: str = "text, watermark, blurry, deformed anatomy, extra limbs"
    width: int = 768
    height: int = 1344
    cfg: float = 4.0
    seed: int = 0
    filename: Optional[str] = None
    return_file: bool = False


class VideoRequest(BaseModel):
    image_path: str
    prompt: str
    negative_prompt: str = "blurry, flickering, morphing, deformed anatomy, text, watermark"
    width: int = 480
    height: int = 832
    length: int = 97
    seed: int = 0
    upscale_720p: bool = True
    filename: Optional[str] = None
    return_file: bool = False


class AssembleCut(BaseModel):
    image_path: str
    audio_path: str


class AssembleRequest(BaseModel):
    cuts: List[AssembleCut]
    bgm_path: Optional[str] = None
    bgm_volume: float = 0.14
    width: int = 720
    height: int = 1280
    output_filename: Optional[str] = None


def _safe_name(name: str, ext: str) -> str:
    base = Path(name).name
    base = base[: -len(ext)] if base.lower().endswith(ext) else base
    return eng._slug(base)[:80] + ext


@app.post("/config")
def update_config(cfg: ConfigUpdate, x_api_key: Optional[str] = Header(default=None)):
    _check_auth(x_api_key)
    for k in ("tts", "image", "video"):
        if getattr(cfg, k) is not None:
            ENABLED_MODULES[k] = getattr(cfg, k)
    if cfg.max_vram_pct is not None:
        RESOURCE_LIMITS["max_vram_pct"] = max(25, min(95, int(cfg.max_vram_pct)))
    if cfg.max_ram_pct is not None:
        RESOURCE_LIMITS["max_ram_pct"] = max(25, min(95, int(cfg.max_ram_pct)))
    if cfg.auto_free_vram is not None:
        RESOURCE_LIMITS["auto_free_vram"] = bool(cfg.auto_free_vram)
    freed_now = False
    try:
        import psutil
        if psutil.virtual_memory().percent >= RESOURCE_LIMITS["max_ram_pct"] and gpu_lock.acquire(blocking=False):
            try:
                _unload_tts()
                _free_comfy_vram()
                gc.collect()
                freed_now = True
            finally:
                gpu_lock.release()
    except Exception:
        pass
    return {"enabled_modules": ENABLED_MODULES, "resource_limits": RESOURCE_LIMITS, "freed_now": freed_now}


@app.post("/free")
def free_all_vram(x_api_key: Optional[str] = Header(default=None)):
    _check_auth(x_api_key)
    with gpu_lock:
        _unload_tts()
        _free_comfy_vram()
    return {"status": "freed"}


@app.get("/health")
def health():
    return {
        "status": "ok",
        "comfyui_online": eng.comfy_online(0.5),
        "tts_loaded": _tts_model is not None,
        "enabled_modules": ENABLED_MODULES,
        "models": {**MODEL_FILES, **TTS_MODELS},
    }


def _resolve_voice(name: str, project: Optional[str]) -> Optional[dict]:
    """A voice of the given project's own library (studio_voices). Projects never share voices."""
    if not project or not name:
        return None
    import studio_voices
    return studio_voices.resolve_project_voice(project, name)


def _synth_clone(text: str, language: str, ref_wav: str, ref_txt: str):
    """Clones a voice (Qwen3-TTS Base) and keeps the model loaded, for batches. Release with _release_tts()."""
    if not ENABLED_MODULES.get("tts", True):
        raise HTTPException(status_code=503, detail="TTS module disabled in the panel")
    _enforce_ram_guard()
    with gpu_lock:
        model = _ensure_tts()
        wavs, sr = model.generate_voice_clone(text=text, language=language, ref_audio=ref_wav, ref_text=ref_txt)
    return wavs[0], sr


def _release_tts() -> None:
    if RESOURCE_LIMITS.get("auto_free_vram", True):
        with gpu_lock:
            _unload_tts()


def _design_voice(text: str, language: str, instruct: str):
    """A new voice from a description (Qwen3-TTS VoiceDesign). Loaded only for this and unloaded at the end."""
    if not ENABLED_MODULES.get("tts", True):
        raise HTTPException(status_code=503, detail="TTS module disabled in the panel")
    _enforce_ram_guard()
    with gpu_lock:
        _unload_tts()
        _free_comfy_vram()
        import torch
        from qwen_tts import Qwen3TTSModel
        device = "cuda:0" if torch.cuda.is_available() else "cpu"
        model = Qwen3TTSModel.from_pretrained(TTS_MODELS["TTS_DESIGN_MODEL"], device_map=device,
                                              dtype=torch.bfloat16 if device != "cpu" else torch.float32)
        try:
            wavs, sr = model.generate_voice_design(text=text, language=language, instruct=instruct)
        finally:
            del model
            gc.collect()
            if torch.cuda.is_available():
                torch.cuda.empty_cache()
    return wavs[0], sr


@app.post("/tts")
def generate_tts(req: TTSRequest, x_api_key: Optional[str] = Header(default=None)):
    _check_auth(x_api_key)
    if not ENABLED_MODULES.get("tts", True):
        raise HTTPException(status_code=503, detail="TTS module disabled in the panel")
    v = _resolve_voice(req.voice, req.project)
    if not v:
        raise HTTPException(status_code=400, detail=f"Voice '{req.voice}' is not in the library of project '{req.project}' "
                                                    "(or has no transcript): add it in Audio > Voices")
    _enforce_ram_guard()
    import soundfile as sf
    out_mp3 = STUDIO_OUT / _safe_name(req.filename or f"tts_{req.voice}_{uuid.uuid4().hex[:8]}", ".mp3")
    tmp_wav = out_mp3.with_suffix(".tmp.wav")
    with gpu_lock:
        t0 = time.time()
        model = _ensure_tts()
        wavs, sr = model.generate_voice_clone(text=req.text, language=req.language, ref_audio=v["ref_wav"], ref_text=v["ref_txt"])
        sf.write(str(tmp_wav), wavs[0], sr)
        dur = len(wavs[0]) / sr
        elapsed = time.time() - t0
        if RESOURCE_LIMITS.get("auto_free_vram", True):
            _unload_tts()
    try:
        _ffmpeg(["-i", str(tmp_wav), "-ar", "44100", "-ac", "1", "-c:a", "libmp3lame", "-b:a", "192k", str(out_mp3)])
    finally:
        tmp_wav.unlink(missing_ok=True)
    if req.return_file:
        return FileResponse(str(out_mp3), media_type="audio/mpeg", filename=out_mp3.name)
    return {"path": str(out_mp3), "duration_sec": round(dur, 2), "gen_sec": round(elapsed, 2)}


@app.post("/image")
def generate_image(req: ImageRequest, x_api_key: Optional[str] = Header(default=None)):
    _check_auth(x_api_key)
    if not ENABLED_MODULES.get("image", True):
        raise HTTPException(status_code=503, detail="Image module disabled in the panel")
    _enforce_ram_guard()
    seed = req.seed or int(time.time() * 1000) % 2147483647
    prefix = _safe_name(req.filename or f"img_{uuid.uuid4().hex[:8]}", ".png")[:-4]
    w, h = max(256, min(2048, req.width)) // 16 * 16, max(256, min(2048, req.height)) // 16 * 16
    with gpu_lock:
        _unload_tts()
        t0 = time.time()
        workflow: Dict[str, Any] = {
            "1": {"class_type": "UNETLoader", "inputs": {"unet_name": MODEL_FILES["IMAGE_MODEL"], "weight_dtype": "default"}},
            "2": {"class_type": "CLIPLoader", "inputs": {"clip_name": MODEL_FILES["IMAGE_TEXT_ENCODER"], "type": "qwen_image", "device": "default"}},
            "3": {"class_type": "VAELoader", "inputs": {"vae_name": MODEL_FILES["IMAGE_VAE"]}},
            "5": {"class_type": "TextEncodeQwenImage21", "inputs": {
                "clip": ["2", 0], "prompt": req.prompt, "negative_prompt": req.negative_prompt, "vae": ["3", 0], "resolution": 1024}},
            "6": {"class_type": "EmptyLatentImage", "inputs": {"width": w, "height": h, "batch_size": 1}},
            "7": {"class_type": "ManualSigmas", "inputs": {"sigmas": "1.0, 0.978453, 0.95418, 0.926626, 0.89508, 0.845148, 0.704534, 0.414568, 0"}},
            "8": {"class_type": "KSamplerSelect", "inputs": {"sampler_name": "euler"}},
            "9": {"class_type": "RandomNoise", "inputs": {"noise_seed": seed}},
            "10": {"class_type": "CFGGuider", "inputs": {"model": ["1", 0], "positive": ["5", 0], "negative": ["5", 1], "cfg": req.cfg}},
            "11": {"class_type": "SamplerCustomAdvanced", "inputs": {"noise": ["9", 0], "guider": ["10", 0], "sampler": ["8", 0], "sigmas": ["7", 0], "latent_image": ["6", 0]}},
            "12": {"class_type": "VAEDecode", "inputs": {"samples": ["11", 0], "vae": ["3", 0]}},
            "13": {"class_type": "SaveImage", "inputs": {"images": ["12", 0], "filename_prefix": eng.COMFY_PREFIX + prefix}},
        }
        for idx, rp in enumerate(req.ref_paths[:10], start=1):
            if not os.path.isfile(rp):
                raise HTTPException(status_code=400, detail=f"Reference image not found: {rp}")
            nid = str(100 + idx)
            workflow[nid] = {"class_type": "LoadImage", "inputs": {"image": eng.comfy_stage_input(Path(rp))}}
            workflow["5"]["inputs"][f"images.image_{idx}"] = [nid, 0]
        entry = _queue_comfy(workflow, timeout_s=300)
        elapsed = time.time() - t0
        if RESOURCE_LIMITS.get("auto_free_vram", True):
            _free_comfy_vram()
    for out in entry.get("outputs", {}).values():
        for img in out.get("images", []):
            dst = eng.comfy_fetch_output(img, STUDIO_OUT / f"{prefix}.png")
            if req.return_file:
                return FileResponse(str(dst), media_type="image/png", filename=dst.name)
            return {"path": str(dst), "gen_sec": round(elapsed, 2), "seed": seed}
    raise HTTPException(status_code=500, detail="No image produced")


@app.post("/video")
def generate_video(req: VideoRequest, x_api_key: Optional[str] = Header(default=None)):
    _check_auth(x_api_key)
    if not ENABLED_MODULES.get("video", True):
        raise HTTPException(status_code=503, detail="Video module disabled in the panel")
    _enforce_ram_guard()
    if not os.path.isfile(req.image_path):
        raise HTTPException(status_code=400, detail=f"Start image not found: {req.image_path}")
    seed = req.seed or int(time.time() * 1000) % 2147483647
    prefix = _safe_name(req.filename or f"vid_{uuid.uuid4().hex[:8]}", ".mp4")[:-4]
    staged = eng.comfy_stage_input(Path(req.image_path))
    w, h = max(256, min(1280, req.width)) // 16 * 16, max(256, min(1280, req.height)) // 16 * 16
    with gpu_lock:
        _unload_tts()
        t0 = time.time()
        high, low = "7", "8"
        workflow: Dict[str, Any] = {
            "1": unet_loader(MODEL_FILES["VIDEO_MODEL_HIGH"]),
            "2": unet_loader(MODEL_FILES["VIDEO_MODEL_LOW"]),
            "3": {"class_type": "LoraLoaderModelOnly", "inputs": {"model": ["1", 0], "lora_name": MODEL_FILES["VIDEO_LORA_HIGH"], "strength_model": 1.0}},
            "4": {"class_type": "LoraLoaderModelOnly", "inputs": {"model": ["2", 0], "lora_name": MODEL_FILES["VIDEO_LORA_LOW"], "strength_model": 1.0}},
            "5": {"class_type": "ModelSamplingSD3", "inputs": {"model": ["3", 0], "shift": 5.0}},
            "6": {"class_type": "ModelSamplingSD3", "inputs": {"model": ["4", 0], "shift": 5.0}},
            "9": {"class_type": "CLIPLoader", "inputs": {"clip_name": MODEL_FILES["VIDEO_TEXT_ENCODER"], "type": "wan", "device": "default"}},
            "10": {"class_type": "VAELoader", "inputs": {"vae_name": MODEL_FILES["VIDEO_VAE"]}},
            "11": {"class_type": "LoadImage", "inputs": {"image": staged}},
            "12": {"class_type": "CLIPTextEncode", "inputs": {"text": req.prompt, "clip": ["9", 0]}},
            "13": {"class_type": "CLIPTextEncode", "inputs": {"text": req.negative_prompt, "clip": ["9", 0]}},
            "14": {"class_type": "WanImageToVideo", "inputs": {"positive": ["12", 0], "negative": ["13", 0], "vae": ["10", 0], "width": w,
                                                               "height": h, "length": req.length, "batch_size": 1, "start_image": ["11", 0]}},
            "17": {"class_type": "VAEDecode", "inputs": {"samples": ["16", 0], "vae": ["10", 0]}},
            "18": {"class_type": "VHS_VideoCombine", "inputs": {"images": ["17", 0], "frame_rate": 20, "loop_count": 0,
                                                                "filename_prefix": eng.COMFY_PREFIX + prefix, "format": "video/h264-mp4",
                                                                "pix_fmt": "yuv420p", "crf": 17, "save_metadata": True,
                                                                "trim_to_audio": False, "pingpong": False, "save_output": True}},
        }
        if VIDEO_SAGE_ATTENTION:  # KJNodes + sageattention (VIDEO_SAGE_ATTENTION=0 to skip)
            workflow["7"] = {"class_type": "PathchSageAttentionKJ", "inputs": {"model": ["5", 0], "sage_attention": "auto", "allow_compile": False}}
            workflow["8"] = {"class_type": "PathchSageAttentionKJ", "inputs": {"model": ["6", 0], "sage_attention": "auto", "allow_compile": False}}
        else:
            high, low = "5", "6"
        workflow["15"] = {"class_type": "KSamplerAdvanced", "inputs": {
            "model": [high, 0], "add_noise": "enable", "noise_seed": seed, "steps": 4, "cfg": 1.0, "sampler_name": "euler",
            "scheduler": "simple", "positive": ["14", 0], "negative": ["14", 1], "latent_image": ["14", 2], "start_at_step": 0,
            "end_at_step": 2, "return_with_leftover_noise": "enable"}}
        workflow["16"] = {"class_type": "KSamplerAdvanced", "inputs": {
            "model": [low, 0], "add_noise": "disable", "noise_seed": 0, "steps": 4, "cfg": 1.0, "sampler_name": "euler",
            "scheduler": "simple", "positive": ["14", 0], "negative": ["14", 1], "latent_image": ["15", 0], "start_at_step": 2,
            "end_at_step": 4, "return_with_leftover_noise": "disable"}}
        entry = _queue_comfy(workflow, timeout_s=900)
        elapsed = time.time() - t0
        if RESOURCE_LIMITS.get("auto_free_vram", True):
            _free_comfy_vram()
    for out in entry.get("outputs", {}).values():
        for vid in out.get("gifs", []) + out.get("videos", []):
            dst = STUDIO_OUT / f"{prefix}.mp4"
            if req.upscale_720p:
                raw = eng.comfy_fetch_output(vid, STUDIO_OUT / f"{prefix}.raw.mp4")
                scale = "scale=720:-2:flags=lanczos" if w <= h else "scale=-2:720:flags=lanczos"
                try:
                    _ffmpeg(["-i", str(raw), "-vf", scale, "-c:v", "libx264", "-crf", "17", "-pix_fmt", "yuv420p", str(dst)])
                finally:
                    raw.unlink(missing_ok=True)
            else:
                eng.comfy_fetch_output(vid, dst)
            if req.return_file:
                return FileResponse(str(dst), media_type="video/mp4", filename=dst.name)
            return {"path": str(dst), "gen_sec": round(elapsed, 2), "seed": seed}
    raise HTTPException(status_code=500, detail="No video produced")


@app.post("/assemble")
def assemble_episode(req: AssembleRequest, x_api_key: Optional[str] = Header(default=None)):
    """ffmpeg only (no GPU): one still image per audio, joined in order, with optional background music."""
    _check_auth(x_api_key)
    if not req.cuts:
        raise HTTPException(status_code=400, detail="No cuts provided")
    w, h = max(64, req.width) // 2 * 2, max(64, req.height) // 2 * 2
    job_dir = STUDIO_OUT / f"assemble_{uuid.uuid4().hex[:8]}"
    job_dir.mkdir(parents=True, exist_ok=True)
    segs = []
    for i, c in enumerate(req.cuts, start=1):
        if not (os.path.isfile(c.image_path) and os.path.isfile(c.audio_path)):
            raise HTTPException(status_code=400, detail=f"Cut {i}: image or audio not found")
        seg = job_dir / f"seg_{i:02d}.mp4"
        _ffmpeg(["-loop", "1", "-i", c.image_path, "-i", c.audio_path,
                 "-vf", f"scale={w}:{h}:force_original_aspect_ratio=increase,crop={w}:{h},fps=30",
                 "-c:v", "libx264", "-tune", "stillimage", "-crf", "18", "-pix_fmt", "yuv420p",
                 "-c:a", "aac", "-b:a", "192k", "-shortest", str(seg)])
        segs.append(seg)
    concat_txt = job_dir / "concat.txt"
    concat_txt.write_text("".join(eng._concat_line(s) + "\n" for s in segs), encoding="utf-8")
    out_mp4 = STUDIO_OUT / _safe_name(req.output_filename or f"assembled_{uuid.uuid4().hex[:6]}", ".mp4")
    if req.bgm_path and os.path.isfile(req.bgm_path):
        raw = job_dir / "raw_concat.mp4"
        _ffmpeg(["-f", "concat", "-safe", "0", "-i", str(concat_txt), "-c", "copy", str(raw)])
        _ffmpeg(["-i", str(raw), "-stream_loop", "-1", "-i", req.bgm_path, "-filter_complex",
                 f"[1:a]volume={req.bgm_volume}[bgm];[0:a][bgm]amix=inputs=2:duration=first:dropout_transition=2[a]",
                 "-map", "0:v", "-map", "[a]", "-c:v", "copy", "-c:a", "aac", "-b:a", "192k", str(out_mp4)])
    else:
        _ffmpeg(["-f", "concat", "-safe", "0", "-i", str(concat_txt), "-c", "copy", str(out_mp4)])
    shutil.rmtree(job_dir, ignore_errors=True)
    return {"path": str(out_mp4), "cuts_count": len(segs)}


@app.get("/jobs")
def factory_jobs(x_api_key: Optional[str] = Header(default=None)):
    _check_auth(x_api_key)
    return eng.get_job_status()


@app.post("/stop")
def factory_stop(x_api_key: Optional[str] = Header(default=None)):
    _check_auth(x_api_key)
    eng.stop_jobs()
    return {"ok": True, "stopping": True}


# --- callbacks for the engine and the routers (they call the routes above in-process, with the server's key)
def _tts_cb(text: str, voice: str, filename: str, project: Optional[str] = None, language: str = "Spanish"):
    return generate_tts(TTSRequest(text=text, voice=voice, project=project or "", filename=filename, language=language), x_api_key=API_KEY)


def _img_cb(prompt: str, ref_paths: List[str], neg: str, filename: str, width: Optional[int] = None, height: Optional[int] = None):
    extra = {k: v for k, v in (("width", width), ("height", height)) if v}
    return generate_image(ImageRequest(prompt=prompt, ref_paths=ref_paths, negative_prompt=neg, filename=filename, **extra), x_api_key=API_KEY)


def _vid_cb(image_path: str, prompt: str, neg: str, filename: str, length: int = 97, width: Optional[int] = None, height: Optional[int] = None):
    extra = {k: v for k, v in (("width", width), ("height", height)) if v}
    return generate_video(VideoRequest(image_path=image_path, prompt=prompt, negative_prompt=neg, filename=filename, length=length, **extra),
                          x_api_key=API_KEY)


def _free_cb():
    return free_all_vram(x_api_key=API_KEY)


# --- web app API (/api/studio/*) + the built web app at /
def _mount_studio_web() -> None:
    import studio_web_api
    app.include_router(studio_web_api.build_studio_router(ENABLED_MODULES, _tts_cb, _img_cb, _vid_cb, _free_cb))

    import studio_voices  # per-project voice libraries, cast, line batches
    app.include_router(studio_voices.build_voices_router(_synth_clone, _release_tts, _design_voice))

    import studio_templates  # prompt / voice / subtitle templates per project, plus the system ones
    app.include_router(studio_templates.build_templates_router())

    import studio_lora  # character LoRAs per project: train with ai-toolkit (takes the gpu_lock) and try in ComfyUI
    studio_lora.install(app, gpu_lock, _unload_tts, _free_comfy_vram, _queue_comfy)

    import studio_pruebas  # Tests > Video (background) and Models (installed + "add model")
    app.include_router(studio_pruebas.build_pruebas_router(_vid_cb))

    dist = studio_web_api.STUDIO_WEB_DIST
    if (dist / "assets").exists():
        app.mount("/assets", StaticFiles(directory=str(dist / "assets")), name="studio_assets")

    @app.get("/", include_in_schema=False)
    def serve_spa_root():
        idx = dist / "index.html"
        if idx.exists():
            return FileResponse(str(idx), headers={"Cache-Control": "no-store, no-cache, must-revalidate"})
        return {"ok": True, "service": "AI Studio Local API", "web_ui": "Build the web app: cd studio_web && npm install && npm run build"}


_mount_studio_web()


if __name__ == "__main__":
    import uvicorn
    # The environment wins over .env here, so scripts/studio_server.ps1 can start a second instance on another port
    host = os.getenv("STUDIO_HOST") or studio_env.env_value("STUDIO_HOST") or "127.0.0.1"
    uvicorn.run(app, host=host, port=int(os.getenv("STUDIO_PORT") or studio_env.env_value("STUDIO_PORT") or "8999"))
