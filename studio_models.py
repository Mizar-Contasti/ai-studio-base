"""Model file names used by AI Studio, in one place. / Nombres de los modelos que usa AI Studio, en un solo sitio.

Each name can be changed with an environment variable or a line in .env (same name as the key), so you can use your
own files. The folder is where ComfyUI expects the file (inside its models folder or MODELS_DIR via
extra_model_paths.yaml).
Cada nombre se cambia con una variable de entorno o una línea en .env (con el mismo nombre que la clave).
"""

from __future__ import annotations

from typing import Dict, Tuple

from studio_env import env_value

# key: (ComfyUI models subfolder, default file name)
DEFAULTS: Dict[str, Tuple[str, str]] = {
    "IMAGE_MODEL": ("diffusion_models", "qwen_image_2.1_turbo_int8_convrot.safetensors"),
    "IMAGE_TEXT_ENCODER": ("text_encoders", "qwen3vl_8b_int8_convrot.safetensors"),
    "IMAGE_VAE": ("vae", "qwen_image_2.1_vae_bf16.safetensors"),
    "VIDEO_MODEL_HIGH": ("unet", "wan2.2_i2v_high_noise_14B_Q4_K_M.gguf"),
    "VIDEO_MODEL_LOW": ("unet", "wan2.2_i2v_low_noise_14B_Q4_K_M.gguf"),
    "VIDEO_LORA_HIGH": ("loras", "wan2.2_i2v_lightx2v_4steps_lora_v1_high_noise.safetensors"),
    "VIDEO_LORA_LOW": ("loras", "wan2.2_i2v_lightx2v_4steps_lora_v1_low_noise.safetensors"),
    "VIDEO_TEXT_ENCODER": ("text_encoders", "umt5_xxl_fp8_e4m3fn_scaled.safetensors"),
    "VIDEO_VAE": ("vae", "wan_2.1_vae.safetensors"),
}

# Hugging Face repos for the voice models (downloaded to HF_HOME on first use)
TTS_DEFAULTS: Dict[str, str] = {
    "TTS_MODEL": "Qwen/Qwen3-TTS-12Hz-1.7B-Base",           # voice cloning
    "TTS_DESIGN_MODEL": "Qwen/Qwen3-TTS-12Hz-1.7B-VoiceDesign",  # voice from a description
}

MODEL_FILES: Dict[str, str] = {k: (env_value(k) or v[1]) for k, v in DEFAULTS.items()}
MODEL_FOLDERS: Dict[str, str] = {k: v[0] for k, v in DEFAULTS.items()}
TTS_MODELS: Dict[str, str] = {k: (env_value(k) or v) for k, v in TTS_DEFAULTS.items()}

# Wan in ComfyUI through PathchSageAttentionKJ (KJNodes + sageattention). VIDEO_SAGE_ATTENTION=0 turns it off.
VIDEO_SAGE_ATTENTION = (env_value("VIDEO_SAGE_ATTENTION") or "1").strip().lower() not in ("0", "false", "no", "off")


def unet_loader(filename: str) -> Dict[str, object]:
    """ComfyUI node that loads a diffusion model: GGUF files need ComfyUI-GGUF, the rest the core UNETLoader."""
    if filename.lower().endswith(".gguf"):
        return {"class_type": "UnetLoaderGGUF", "inputs": {"unet_name": filename}}
    return {"class_type": "UNETLoader", "inputs": {"unet_name": filename, "weight_dtype": "default"}}
