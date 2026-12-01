"""Runs ai-toolkit (run.py) for AI Studio with a download guard.

Why: with some transformers versions the Qwen-Image processor does not load in offline mode (HF_HUB_OFFLINE=1) even
when it is cached, so ai-toolkit runs with network access, but this guard refuses any Hugging Face download larger than
AISTUDIO_HF_MAX_MB (50 by default): it may fetch small configs, never models. The weights come from MODELS_PATH (the
studio's MODELS_DIR) and the Turbo adapter from the HF_HOME cache (studio_lora.py passes its local path).

Usage (studio_lora.py launches it with cwd = the ai-toolkit folder and the Python of its venv):
    <ai-toolkit venv python> lora_aitk_guard.py <config.json>
"""

import os
import runpy
import sys


def _instalar_guardia() -> None:
    limite = int(os.environ.get("AISTUDIO_HF_MAX_MB", "50")) * 1024 * 1024
    from huggingface_hub import file_download

    original = file_download._download_to_tmp_and_move

    def guardado(incomplete_path, destination_path, url_to_download, headers, expected_size, filename, *args, **kwargs):
        if expected_size is None or expected_size > limite:
            mb = "?" if expected_size is None else f"{expected_size / 1048576:.0f}"
            raise RuntimeError(
                f"AI Studio: descarga bloqueada de '{filename}' ({mb} MB, {url_to_download}). "
                "El entrenamiento no baja modelos: deberia estar en MODELS_DIR o en la cache de Hugging Face."
            )
        print(f"[AI Studio] descarga pequena permitida: {filename} ({expected_size} bytes)", flush=True)
        return original(incomplete_path, destination_path, url_to_download, headers, expected_size, filename, *args, **kwargs)

    file_download._download_to_tmp_and_move = guardado


def main() -> None:
    _instalar_guardia()
    root = os.getcwd()
    run_py = os.path.join(root, "run.py")
    if not os.path.isfile(run_py):
        raise SystemExit(f"No encuentro run.py en {root}: lanzame con cwd = carpeta de ai-toolkit")
    sys.path.insert(0, root)
    sys.argv = [run_py] + sys.argv[1:]
    runpy.run_path(run_py, run_name="__main__")


if __name__ == "__main__":
    main()
