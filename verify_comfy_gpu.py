"""Quick GPU check for the ComfyUI / TTS Python environment: CUDA, bf16 matmul and (optionally) SageAttention.

Run it with the Python of the environment you want to check:  python verify_comfy_gpu.py
"""

import os
import sys
import time

import studio_paths as paths

os.environ.setdefault("HF_HOME", str(paths.HF_HOME))
os.environ.setdefault("TORCH_HOME", str(paths.TORCH_HOME))

import torch  # noqa: E402

print("=== PyTorch / CUDA check ===")
print("Python:", sys.version.split()[0])
print("PyTorch:", torch.__version__)
print("CUDA runtime:", torch.version.cuda)
print("CUDA available:", torch.cuda.is_available())
if not torch.cuda.is_available():
    sys.exit("CUDA is NOT available: install the CUDA build of PyTorch for your GPU.")
print("Device:", torch.cuda.get_device_name(0))
cap = torch.cuda.get_device_capability(0)
print("Capability:", cap)
archs = torch.cuda.get_arch_list()
print("Archs in this PyTorch build:", archs)
if not any(f"{cap[0]}{cap[1]}" in a for a in archs):
    print(f"WARNING: sm_{cap[0]}{cap[1]} is not in this PyTorch build: install a build that supports your GPU.")

x = torch.randn((1024, 1024), device="cuda", dtype=torch.bfloat16)
y = x @ x.T
torch.cuda.synchronize()
print("BF16 matmul OK:", tuple(y.shape), y.dtype)

try:
    import triton
    from sageattention import sageattn
except Exception as e:
    print(f"SageAttention not available ({e}): set VIDEO_SAGE_ATTENTION=0 in .env for the video workflow.")
else:
    print("Triton:", triton.__version__)
    q = torch.randn((1, 8, 256, 64), device="cuda", dtype=torch.float16)
    t0 = time.time()
    out = sageattn(q, q.clone(), q.clone(), tensor_layout="HND", is_causal=False)
    torch.cuda.synchronize()
    print(f"SageAttention OK: shape={tuple(out.shape)}, finite={torch.isfinite(out).all().item()}, time={time.time() - t0:.3f}s")
