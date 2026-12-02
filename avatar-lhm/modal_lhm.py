"""ENARA Path B, Phase 0: one photo -> animatable 3D Gaussian body with LHM (Alibaba Tongyi, Apache-2.0).

    modal run avatar-lhm/modal_lhm.py --inputs DIR --out DIR --run-id ID   # CPU fetch + check, then one GPU

* Code: github.com/aigc3d/LHM at a pinned commit. Model: LHM-1B-HF (HF 3DAIGC/LHM-1B-HF) by default.
* Weights, LHM's prior bundle and the sample motions are cached in the Modal volume `avatar-lhm-cache`;
  a CPU function fetches them, and runs an import check, before any GPU time.
* One L40S (48 GB), ephemeral app (`modal run`), scaledown_window=2: no warm containers. The workflow
  also runs `modal app stop avatar-lhm` afterwards.
* The GPU call returns only renders (MP4 + PNG) and a timing log. The reconstructed avatars (Gaussians +
  SMPL-X skinning data) stay in the volume under avatars/<run>/ for the later browser export; they are
  derived from SMPL-X, so they are never returned to Actions artifacts or git.
* Licensed files (SMPL-X, FLAME) reach the same volume through modal_recv.py; nothing here serves or prints them.
* No secrets are read or printed here; Modal reads MODAL_TOKEN_ID / MODAL_TOKEN_SECRET from the environment.
"""
import json
import os
import time
from pathlib import Path

import modal

APP = "avatar-lhm"
GPU = "L40S"
GPU_USD_PER_S = 0.000542  # Modal L40S list price, ~$1.95/h
LHM_COMMIT = "4f88aaeb3629249fbbddb4d0784a06962d9e1338"
PRIOR_URL = "https://huggingface.co/3DAIGC/LHM/resolve/main/LHM_prior_model.tar"
MOTION_URL = "https://virutalbuy-public.oss-cn-hangzhou.aliyuncs.com/share/aigc3d/data/LHM/motion_video.tar"
ROOT = "/cache/lhm"  # pretrained_models/, train_data/motion_video/ and gfpgan weights live here

# Owner-registered SMPL-X v1.1 NPZ / FLAME 2023 Open (received by modal_recv.py), by SHA-256: used only to
# report whether LHM's own bundle carries the same SMPL-X files.
LICENSED = {
    "SMPLX_NEUTRAL.npz": "376021446ddc86e99acacd795182bbef903e61d33b76b9d8b359c2b0865bd992",
    "SMPLX_MALE.npz": "ab318e3f37d2bfaae26abf4e6fab445c2a610e1d63714794d60379cc263bc2a5",
    "SMPLX_FEMALE.npz": "b2a3686c9d6d218ff6822fba411c607a3c8125a70af340f384ce68bebecabe0e",
}

app = modal.App(APP)
cache = modal.Volume.from_name("avatar-lhm-cache", create_if_missing=True)

image = (
    modal.Image.from_registry("nvidia/cuda:12.1.1-devel-ubuntu22.04", add_python="3.11")
    .apt_install(
        "git", "build-essential", "wget", "curl", "ffmpeg", "libgl1", "libglib2.0-0", "libxrender1", "libxext6",
        "libsm6", "libegl1", "libgomp1", "libopengl0", "libglu1-mesa", "libusb-1.0-0", "libx11-6", "libxi6",
        "libxrandr2", "libxinerama1", "libxcursor1", "libxkbcommon0", "libudev1",
    )
    .run_commands("printf 'torch==2.3.0\\ntorchvision==0.18.0\\nnumpy==1.23.5\\n' > /constraints.txt")
    .env({"PIP_CONSTRAINT": "/constraints.txt"})
    .pip_install("torch==2.3.0", "torchvision==0.18.0", index_url="https://download.pytorch.org/whl/cu121")
    .pip_install("xformers==0.0.26.post1", index_url="https://download.pytorch.org/whl/cu121")
    .pip_install(
        "numpy==1.23.5", "wheel", "setuptools==74.0.0", "ninja", "einops", "roma", "accelerate==0.34.2", "smplx",
        "decord==0.6.0", "diffusers==0.32.0", "huggingface_hub==0.23.2", "imageio==2.34.1", "imageio-ffmpeg",
        "jaxtyping==0.2.38", "kiui==0.2.14", "kornia==0.7.2", "loguru==0.7.3", "lpips==0.1.4",
        "matplotlib==3.7.5", "megfile==4.1.0.post2", "omegaconf==2.3.0", "open3d==0.19.0",
        "opencv-python==4.9.0.80", "opencv-python-headless==4.9.0.80", "Pillow==10.4.0", "plyfile",
        "pygltflib==1.16.2", "pyrender==0.1.45", "PyYAML==6.0.1", "rembg==2.0.63", "onnxruntime-gpu==1.18.1",
        "requests", "scipy==1.13.1", "taming-transformers-rom1504==0.0.6", "timm==1.0.15", "tqdm",
        "transformers==4.41.2", "trimesh==4.4.9", "typeguard==2.13.3", "xatlas==0.0.9", "modelscope==1.20.1",
        "hydra-core>=1.3.2", "iopath>=0.1.10", "facexlib==0.3.0", "filterpy", "numba", "ultralytics==8.3.40",
    )
    .env({"TORCH_CUDA_ARCH_LIST": "8.0;8.6;8.9", "FORCE_CUDA": "1", "CC": "gcc", "CXX": "g++", "MAX_JOBS": "8"})
    .run_commands(
        # BasicSR from source (the PyPI 1.4.2 imports a torchvision module that no longer exists); GFPGAN without
        # its basicsr pin; chumpy (needed to unpickle FLAME 2019 in LHM's bundle) needs no build isolation.
        "pip install --no-build-isolation 'git+https://github.com/XPixelGroup/BasicSR@8d56e3a045f9fb3e1d8872f92ee4a4f07f886b0a'",
        "pip install --no-deps gfpgan==1.3.8 && pip install --no-build-isolation chumpy==0.70",
        "SAM2_BUILD_CUDA=0 pip install --no-build-isolation --no-deps "
        "'git+https://github.com/hitsz-zuoqi/sam2@8d52c01a6a7a1efe5a01c193fb5a13366654cdaf'",
        "git clone --recursive https://github.com/ashawkey/diff-gaussian-rasterization /ext/dgr && "
        "cd /ext/dgr && git checkout 8829d14f814fccdaf840b7b0f3021a616583c0a1 && git submodule update --init --recursive "
        "&& pip install --no-build-isolation /ext/dgr",
        "git clone https://github.com/camenduru/simple-knn /ext/sknn && cd /ext/sknn && "
        "git checkout 60f461f4a56b7967e5d8045bf92f8c33f36976d0 && sed -i '1i #include <float.h>' simple_knn.cu && "
        "pip install --no-build-isolation /ext/sknn",
        "pip install --no-build-isolation 'git+https://github.com/facebookresearch/pytorch3d@v0.7.7'",
        f"git clone https://github.com/aigc3d/LHM.git /opt/LHM && cd /opt/LHM && git checkout {LHM_COMMIT}",
    )
    .env({
        "PYTHONPATH": "/opt/LHM",
        "HF_HOME": "/cache/hf",
        "TORCH_HOME": "/cache/torch",
        "U2NET_HOME": "/cache/u2net",
        "PYOPENGL_PLATFORM": "egl",
    })
    .add_local_file(Path(__file__).parent / "lhm_driver.py", "/opt/enara/lhm_driver.py")
)


def _link_runtime_paths():
    """Point LHM's relative weight paths (cwd /opt/LHM) and GFPGAN's download folders into the volume."""
    import importlib.util

    os.makedirs(f"{ROOT}/pretrained_models", exist_ok=True)
    os.makedirs(f"{ROOT}/gfpgan_cwd", exist_ok=True)
    os.makedirs(f"{ROOT}/gfpgan_pkg", exist_ok=True)
    links = {
        "/opt/LHM/pretrained_models": f"{ROOT}/pretrained_models",
        "/opt/LHM/train_data/motion_video": f"{ROOT}/train_data/motion_video",
        "/opt/LHM/gfpgan": f"{ROOT}/gfpgan_cwd",
    }
    spec = importlib.util.find_spec("gfpgan")
    if spec and spec.origin:  # GFPGANer downloads into <site-packages>/gfpgan/weights
        links[os.path.join(os.path.dirname(spec.origin), "weights")] = f"{ROOT}/gfpgan_pkg"
    for src, dst in links.items():
        if os.path.islink(src):
            continue
        if os.path.isdir(src):
            import shutil

            shutil.rmtree(src)
        os.makedirs(os.path.dirname(src), exist_ok=True)
        os.symlink(dst, src)
    os.chdir("/opt/LHM")


# ---------------------------------------------------------------------------------------------------------
# CPU: weights, prior bundle, sample motions, import check.
# ---------------------------------------------------------------------------------------------------------
@app.function(image=image, volumes={"/cache": cache}, timeout=3600, cpu=4, memory=16384)
def fetch(model: str) -> dict:
    import hashlib
    import subprocess

    t = time.time()
    _link_runtime_paths()
    log = {}
    # Import check first, so a missing module or library never costs GPU time.
    try:
        import LHM.runners.infer.human_lrm  # noqa: F401
        import diff_gaussian_rasterization  # noqa: F401
        import pytorch3d.ops  # noqa: F401
        import sam2.build_sam  # noqa: F401
    except (ImportError, OSError):
        raise
    except Exception as e:  # e.g. something that needs a GPU to initialise
        print(f"import check: non-import error on CPU (ok if CUDA-related): {e!r}")
    print("import check: LHM imports fine on CPU", flush=True)

    pm = Path(f"{ROOT}/pretrained_models")
    # Markers are written only after a complete, error-free extraction (a preempted container can leave
    # a partial tree behind; the function is then retried and re-extracts over it).
    if not Path(f"{ROOT}/.prior_complete").exists():
        print("prior bundle: streaming LHM_prior_model.tar from HF ...", flush=True)
        subprocess.run(f"set -o pipefail; curl -sSfL '{PRIOR_URL}' | tar x -C {ROOT}", shell=True, check=True,
                       executable="/bin/bash")
        Path(f"{ROOT}/.prior_complete").write_text(time.strftime("%F %T"))
        cache.commit()
    log["prior_s"] = round(time.time() - t, 1)
    mv = Path(f"{ROOT}/train_data/motion_video")
    if not Path(f"{ROOT}/.motions_complete").exists():
        print("sample motions: streaming motion_video.tar (keeping smplx_params only) ...", flush=True)
        os.makedirs(ROOT, exist_ok=True)
        subprocess.run(
            f"set -o pipefail; curl -sSfL '{MOTION_URL}' | tar x -C {ROOT} --wildcards '*smplx_params/*'",
            shell=True, check=True, executable="/bin/bash",
        )
        Path(f"{ROOT}/.motions_complete").write_text(time.strftime("%F %T"))
        cache.commit()
    log["motions"] = {p.parent.name: len(list(p.glob("*.json"))) for p in sorted(mv.glob("*/smplx_params"))}

    from LHM.runners.infer.human_lrm import download_geo_files
    from LHM.utils.model_download_utils import AutoModelQuery

    download_geo_files()
    log["model_path"] = AutoModelQuery().query(model)
    # GFPGAN / facexlib / RealESRGAN weights (downloaded on first use; fetch them here, on CPU)
    for url, folder in [
        ("https://github.com/TencentARC/GFPGAN/releases/download/v1.3.0/GFPGANv1.3.pth", f"{ROOT}/gfpgan_pkg"),
        ("https://github.com/xinntao/facexlib/releases/download/v0.1.0/detection_Resnet50_Final.pth", f"{ROOT}/gfpgan_cwd/weights"),
        ("https://github.com/xinntao/facexlib/releases/download/v0.2.2/parsing_parsenet.pth", f"{ROOT}/gfpgan_cwd/weights"),
        ("https://github.com/xinntao/Real-ESRGAN/releases/download/v0.1.0/RealESRGAN_x4plus.pth", str(pm)),
    ]:
        os.makedirs(folder, exist_ok=True)
        dst = Path(folder) / url.rsplit("/", 1)[1]
        if not dst.exists():
            subprocess.run(["curl", "-sSfL", "-o", str(dst), url], check=True)
    cache.commit()

    # What the bundle contains (names/sizes only), and whether its SMPL-X files equal the owner's copies.
    hm = pm / "human_model_files"
    log["bundle_human_model_files"] = sorted(
        f"{p.relative_to(hm)} ({p.stat().st_size})" for p in hm.rglob("*") if p.is_file() and p.stat().st_size > 1e5
    )[:60]
    owner = {k: v for k, v in LICENSED.items()}
    same = {}
    for p in hm.rglob("SMPLX_*"):
        if p.is_file():
            h = hashlib.sha256(p.read_bytes()).hexdigest()
            same[str(p.relative_to(hm))] = next((k for k, v in owner.items() if v == h), "differs from owner copies")
    log["bundle_vs_owner_smplx"] = same
    log["top_level"] = sorted(f"{p.name} ({sum(f.stat().st_size for f in p.rglob('*') if f.is_file()) if p.is_dir() else p.stat().st_size})"
                              for p in pm.iterdir())
    log["root_level"] = sorted(p.name for p in Path(ROOT).iterdir())
    log["fetch_s"] = round(time.time() - t, 1)
    return log


# ---------------------------------------------------------------------------------------------------------
# GPU: reconstruct + render (renders only are returned).
# ---------------------------------------------------------------------------------------------------------
@app.function(image=image, gpu=GPU, volumes={"/cache": cache}, timeout=3600, scaledown_window=2, memory=32768)
def generate(images: dict, cfg: dict) -> dict:
    import sys

    _link_runtime_paths()
    sys.path.insert(0, "/opt/enara")
    import lhm_driver

    res = lhm_driver.run(images, cfg, save_root=f"/cache/avatars/{cfg['run_id']}")
    cache.commit()
    return res


@app.local_entrypoint()
def main(inputs: str = "avatar-gen/inputs", out: str = "out/lhm", model: str = "LHM-1B-HF",
         teachers: str = "teacher_f_front,teacher_m_front", motion: str = "auto", seconds: float = 10.0,
         run_id: str = "local", gpu_go: bool = True):
    src, dst = Path(inputs), Path(out)
    dst.mkdir(parents=True, exist_ok=True)
    print(json.dumps(fetch.remote(model), indent=1), flush=True)
    if not gpu_go:
        print("gpu_go=false: stopping after the CPU fetch/import check")
        return
    imgs = {n: next(src.glob(f"{n}.*")).read_bytes() for n in teachers.split(",") if n}
    cfg = {"model": model, "motion": motion, "seconds": seconds, "run_id": run_id}
    t = time.time()
    res = generate.remote(imgs, cfg)
    wall = time.time() - t
    for k, v in res["files"].items():
        (dst / k).parent.mkdir(parents=True, exist_ok=True)
        (dst / k).write_bytes(v)
    log = res["log"] | {
        "gpu_type": GPU,
        "gpu_call_wall_s": round(wall, 1),
        "est_cost_usd": round(wall * GPU_USD_PER_S, 3),
        "note": "wall clock of the GPU call incl. cold start; Modal bills container time; image builds are CPU",
    }
    (dst / "timing.json").write_text(json.dumps(log, indent=2))
    print(json.dumps(log, indent=2))
