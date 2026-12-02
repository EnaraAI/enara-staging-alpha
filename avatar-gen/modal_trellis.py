"""Step 2: photo -> textured 3D model with TRELLIS (Microsoft, MIT licence), on one Modal GPU.

    modal run avatar-gen/modal_trellis.py --inputs out/prep --out out/raw \
        --jobs "teacher_f:1;teacher_f_head:1,7,42" --simplify 0.5

* Model: microsoft/TRELLIS-image-large (image-to-3D), weights cached in the Modal
  volume `avatar-gen-cache` so later runs do not download them again.
* One A10G (24 GB). The app is ephemeral (`modal run`): it stops when the run ends,
  and `scaledown_window=2` means no warm container is kept. The workflow also runs
  `modal app stop avatar-gen-trellis` afterwards.
* Weights are fetched by a CPU function first, so the GPU never waits on a download.
* Logs GPU seconds (wall clock of the GPU call, cold start included) and a cost
  estimate at the A10G list price. No secrets are read or printed here; Modal
  reads MODAL_TOKEN_ID / MODAL_TOKEN_SECRET from the environment itself.
"""
import json
import time
from pathlib import Path

import modal

APP = "avatar-gen-trellis"
GPU = "A10G"
GPU_USD_PER_S = 0.000306  # Modal A10G list price, ~$1.10/h
ARCH = "8.0;8.6;8.9"  # A100, A10G, L4

app = modal.App(APP)
cache = modal.Volume.from_name("avatar-gen-cache", create_if_missing=True)

image = (
    modal.Image.from_registry("nvidia/cuda:12.1.1-devel-ubuntu22.04", add_python="3.11")
    .apt_install("git", "build-essential", "libgl1", "libglib2.0-0", "libxrender1", "libxext6", "libsm6")
    .pip_install("torch==2.4.0", "torchvision==0.19.0", index_url="https://download.pytorch.org/whl/cu121")
    .pip_install("xformers==0.0.27.post2", index_url="https://download.pytorch.org/whl/cu121")
    .pip_install(
        "numpy<2", "pillow", "imageio", "imageio-ffmpeg", "tqdm", "easydict", "opencv-python-headless", "scipy",
        "ninja", "rembg", "onnxruntime", "trimesh", "xatlas", "pyvista", "pymeshfix", "igraph", "transformers",
        "huggingface_hub", "safetensors", "spconv-cu120", "wheel", "setuptools<75",
        "git+https://github.com/EasternJournalist/utils3d.git@9a4eb15e4021b67b12c460c7057d642626897ec8",
    )
    .env({"TORCH_CUDA_ARCH_LIST": ARCH, "FORCE_CUDA": "1", "CC": "gcc", "CXX": "g++", "MAX_JOBS": "4"})
    .run_commands(
        "git clone https://github.com/NVlabs/nvdiffrast.git /ext/nvdiffrast && pip install --no-build-isolation /ext/nvdiffrast",
        "git clone https://github.com/autonomousvision/mip-splatting.git /ext/mip-splatting && "
        "pip install --no-build-isolation /ext/mip-splatting/submodules/diff-gaussian-rasterization/",
        "git clone --recurse-submodules https://github.com/microsoft/TRELLIS.git /opt/TRELLIS",
        # FlexiCubes imports kaolin only for an argument check; a stub avoids the whole kaolin install.
        "mkdir -p /stub/kaolin/utils && touch /stub/kaolin/__init__.py /stub/kaolin/utils/__init__.py && "
        "printf 'def check_tensor(*args, **kwargs):\\n    return True\\n' > /stub/kaolin/utils/testing.py",
    )
    .env({
        "PYTHONPATH": "/opt/TRELLIS:/stub",
        "ATTN_BACKEND": "xformers",
        "SPCONV_ALGO": "native",
        "HF_HOME": "/cache/hf",
        "TORCH_HOME": "/cache/torch",
    })
    # Every third-party module the trellis package imports at load time (checked in one pass over
    # its sources): open3d (text pipeline, imported by trellis.pipelines), plyfile (Gaussian model),
    # matplotlib (utils). transformers pinned to a release that still supports torch 2.4.
    .pip_install("open3d", "plyfile", "matplotlib", "transformers==4.46.3", "numpy<2")
    .apt_install("libegl1", "libgomp1", "libopengl0", "libglu1-mesa", "libusb-1.0-0", "libx11-6", "libxi6",
                 "libxrandr2", "libxinerama1", "libxcursor1", "libxkbcommon0", "libudev1")  # open3d's shared libraries
    # open3d is only used by TRELLIS's text-to-3D pipeline (imported at package load, never called here).
    # If it still cannot load, put a stub first on the path so that import cannot block the run.
    .run_commands(
        "python -c 'import open3d' && echo 'open3d imports' || "
        "(mkdir -p /stub/open3d && echo '# stub: text-to-3D only' > /stub/open3d/__init__.py && echo 'open3d stubbed')"
    )
)

MODEL = "microsoft/TRELLIS-image-large"


@app.function(image=image, volumes={"/cache": cache}, timeout=1800, cpu=2)
def fetch_weights() -> str:
    """CPU only: put the TRELLIS weights and DINOv2 into the volume."""
    import torch
    from huggingface_hub import snapshot_download

    t = time.time()
    # Import check on CPU first, so a missing module never costs GPU time.
    try:
        import trellis.pipelines  # noqa: F401
        import trellis.utils.postprocessing_utils  # noqa: F401
    except (ImportError, OSError):  # missing module or shared library: fail before any GPU time
        raise
    except Exception as e:  # e.g. a CUDA-only library that cannot initialise without a GPU
        print(f"import check: non-import error on CPU (ok if CUDA-related): {e!r}")
    else:
        print("import check: trellis imports fine on CPU")
    p = snapshot_download(MODEL)
    torch.hub.load("facebookresearch/dinov2", "dinov2_vitl14_reg", pretrained=True)
    cache.commit()
    return f"weights ready in {time.time() - t:.0f}s ({p})"


@app.function(image=image, gpu=GPU, volumes={"/cache": cache}, timeout=2400, scaledown_window=2)
def generate(images: dict, jobs: dict, texture_size: int = 2048, simplify: float = 0.5) -> dict:
    import io

    import torch
    from PIL import Image
    from trellis.pipelines import TrellisImageTo3DPipeline
    from trellis.utils import postprocessing_utils

    t0 = time.time()
    pipe = TrellisImageTo3DPipeline.from_pretrained(MODEL)
    pipe.cuda()
    log = {"load_s": round(time.time() - t0, 1), "gpu": torch.cuda.get_device_name(0), "items": []}
    files = {}
    for name, seeds in jobs.items():
        img = Image.open(io.BytesIO(images[name]))
        cond = pipe.preprocess_image(img)
        buf = io.BytesIO()
        cond.save(buf, format="PNG")
        files[f"{name}_cond518.png"] = buf.getvalue()
        for seed in seeds:
            t = time.time()
            out = pipe.run(
                cond, seed=seed, formats=["gaussian", "mesh"], preprocess_image=False,
                sparse_structure_sampler_params={"steps": 12, "cfg_strength": 7.5},
                slat_sampler_params={"steps": 12, "cfg_strength": 3},
            )
            t_gen = time.time() - t
            glb = postprocessing_utils.to_glb(
                out["gaussian"][0], out["mesh"][0], simplify=simplify, texture_size=texture_size, verbose=False
            )
            files[f"{name}_s{seed}.glb"] = glb.export(file_type="glb")
            item = {
                "name": name, "seed": seed, "gen_s": round(t_gen, 1), "glb_s": round(time.time() - t - t_gen, 1),
                "faces": int(len(glb.faces)), "verts": int(len(glb.vertices)),
                "mb": round(len(files[f"{name}_s{seed}.glb"]) / 1e6, 1),
            }
            log["items"].append(item)
            print(json.dumps(item), flush=True)
            torch.cuda.empty_cache()
    log["function_s"] = round(time.time() - t0, 1)
    return {"files": files, "log": log}


@app.local_entrypoint()
def main(inputs: str = "out/prep", out: str = "out/raw", jobs: str = "teacher_f:1;teacher_m:1", simplify: float = 0.5):
    """--jobs "name:seed,seed;name:seed" (names = PNG stems in --inputs)."""
    src, dst = Path(inputs), Path(out)
    dst.mkdir(parents=True, exist_ok=True)
    plan = {n: [int(x) for x in sd.split(",")] for n, sd in (j.split(":") for j in jobs.split(";") if j)}
    imgs = {n: (src / f"{n}.png").read_bytes() for n in plan}
    print("jobs:", plan, "simplify:", simplify)
    print(fetch_weights.remote())
    t = time.time()
    res = generate.remote(imgs, plan, simplify=simplify)
    wall = time.time() - t
    for k, v in res["files"].items():
        (dst / k).write_bytes(v)
    log = res["log"] | {
        "gpu_type": GPU,
        "gpu_call_wall_s": round(wall, 1),
        "est_cost_usd": round(wall * GPU_USD_PER_S, 3),
        "note": "wall clock of the GPU call incl. cold start; Modal bills container time, image builds are CPU",
    }
    (dst / "timing.json").write_text(json.dumps(log, indent=2))
    print(json.dumps(log, indent=2))
