@echo off
rem Starts ComfyUI for AI Studio (Windows). Everything is relative to this folder unless the environment says otherwise:
rem   COMFYUI_DIR      ComfyUI folder           (default: .\ComfyUI)
rem   COMFYUI_PYTHON   Python to run it with    (default: ComfyUI's .venv or venv, else python from PATH)
rem   COMFYUI_PORT     port                     (default: 8188)
rem   COMFYUI_RESERVE  VRAM left for the system (default: 2.5 GB)
rem Extra arguments are passed to ComfyUI's main.py.
setlocal
set "ROOT=%~dp0"
if "%COMFYUI_DIR%"=="" set "COMFYUI_DIR=%ROOT%ComfyUI"
if "%COMFYUI_PORT%"=="" set "COMFYUI_PORT=8188"
if "%COMFYUI_RESERVE%"=="" set "COMFYUI_RESERVE=2.5"
if "%HF_HOME%"=="" set "HF_HOME=%ROOT%cache\huggingface"
if "%TORCH_HOME%"=="" set "TORCH_HOME=%ROOT%cache\torch"
set "PYTORCH_CUDA_ALLOC_CONF=expandable_segments:True"

if not exist "%COMFYUI_DIR%\main.py" (
  echo ComfyUI not found in "%COMFYUI_DIR%". Set COMFYUI_DIR to your ComfyUI folder.
  exit /b 1
)
if "%COMFYUI_PYTHON%"=="" (
  if exist "%COMFYUI_DIR%\.venv\Scripts\python.exe" (
    set "COMFYUI_PYTHON=%COMFYUI_DIR%\.venv\Scripts\python.exe"
  ) else if exist "%COMFYUI_DIR%\venv\Scripts\python.exe" (
    set "COMFYUI_PYTHON=%COMFYUI_DIR%\venv\Scripts\python.exe"
  ) else (
    set "COMFYUI_PYTHON=python"
  )
)

cd /d "%COMFYUI_DIR%"
"%COMFYUI_PYTHON%" main.py --listen 127.0.0.1 --port %COMFYUI_PORT% --reserve-vram %COMFYUI_RESERVE% %*
