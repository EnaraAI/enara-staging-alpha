"""ENARA Plan B, steps 2-4: a per-teacher Gaussian head (RGBAvatar on VHAP tracking) from the Wan training clips.

    modal run avatar-head/modal_head.py --stage fetch                                   # CPU: image, assets, checks
    modal run avatar-head/modal_head.py --stage track  --teacher f --clips DIR --cfg avatar-head/run.json --out DIR
    modal run avatar-head/modal_head.py --stage train  --teacher f --cfg avatar-head/run.json --out DIR
    modal run avatar-head/modal_head.py --stage drive  --teacher f --cfg avatar-head/run.json --drive DIR --out DIR

* track: chroma-key matte on the grey background (our code), VHAP monocular FLAME+teeth tracking, export as a
  GaussianAvatars-style dataset, one clip held out for testing, tracking overlay PNGs.
* train: RGBAvatar (MIT, gapszju/RGBAvatar) on the tracked frames; optional fallback-2 run (same model, blendshapes
  off). Renders the held-out clip next to its Wan original. The trained model goes back encrypted (public key in
  keys/) so only the operator can open it and put it in R2; plain copies stay in the Modal volume.
* drive: Arabic viseme ARKit-52 (from the runner) + Audio2Expression (brows, blinks) -> FLAME expression via the
  fixed 52->100 map -> RGBAvatar render, head-and-shoulders 720x720 with audio.
* One L40S per call, ephemeral app (name from $HEAD_APP), scaledown_window=2. The workflow stops the app afterwards.
* FLAME 2023 (non-Open, research licence) and LAM's ARKit-on-FLAME shapes are read from the avatar-lhm volume
  (`avatar-lhm-cache`, mounted at /cache, read only by convention: nothing here commits it). Our own data lives in
  `avatar-head-cache` (/head).
* No secrets are read or printed here; Modal reads its token from the environment.
"""
import json
import os
import subprocess
import time
from pathlib import Path

import modal

APP = os.environ.get("HEAD_APP", "avatar-head")
GPU = "L40S"
GPU_USD_PER_S = 0.000542  # Modal L40S list price, ~$1.95/h
LAM_COMMIT = "339573649dd93df4cba8093a964e85a80d1b61f3"
A2E_COMMIT = "02a703c3ea7d8e360eb43098eca85ee98a083529"
NVDIFFRAST_FORK = "22718580f24a313c429ba2c304794c264351f108"  # ShenhanQian/nvdiffrast@backface-culling (VHAP)
VHAP_COMMIT = "6e1e770e221d3c3d24498719308d21bd9e6e4c27"
RGBA_COMMIT = "903653b689a8b860df30f165e242ccd6ed3f5583"
FUSED_SSIM_COMMIT = "a7c48d6dd7ac6dc39a7958c7c4452e0b10418f38"
LHM_COMMIT = "4f88aaeb3629249fbbddb4d0784a06962d9e1338"
HERE = Path(__file__).parent

app = modal.App(APP)
lhm_cache = modal.Volume.from_name("avatar-lhm-cache", create_if_missing=False)
head_cache = modal.Volume.from_name("avatar-head-cache", create_if_missing=True)
VOLS = {"/cache": lhm_cache, "/head": head_cache}

# The first part is the avatar-lhm LAM image, step for step (Modal reuses the cached layers).
base = (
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
        "pip install --no-build-isolation 'git+https://github.com/XPixelGroup/BasicSR@8d56e3a045f9fb3e1d8872f92ee4a4f07f886b0a'",
        "pip install --no-deps gfpgan==1.3.8 && pip install --no-build-isolation chumpy==0.70",
        "sed -i 's/inspect.getargspec(/inspect.getfullargspec(/' /usr/local/lib/python3.11/site-packages/chumpy/ch.py "
        "&& python -c 'import chumpy'",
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
)
lam_base = (
    base.pip_install("torchaudio==2.3.0", index_url="https://download.pytorch.org/whl/cu121")
    .pip_install(
        "tyro==0.9.17", "pymcubes==0.1.6", "moviepy==1.0.3", "pandas==2.2.3", "scikit-image==0.20.0", "Cython",
        "seaborn", "tensorboard", "addict==2.4.0", "yapf==0.40.1", "librosa==0.11.0", "termcolor", "patool",
        "boxx", "tensorboardX",
    )
    .run_commands(
        f"pip install --no-build-isolation 'git+https://github.com/ShenhanQian/nvdiffrast@{NVDIFFRAST_FORK}'",
        f"git clone https://github.com/aigc3d/LAM.git /opt/LAM && cd /opt/LAM && git checkout {LAM_COMMIT} && "
        "cd external/landmark_detection/FaceBoxesV2/utils && python3 build.py build_ext --inplace",
        f"git clone https://github.com/aigc3d/LAM_Audio2Expression.git /opt/A2E && cd /opt/A2E && git checkout {A2E_COMMIT}",
    )
    .env({"PYTHONPATH": "/opt/LAM", "NUMBA_THREADING_LAYER": "omp"})
)
# Our layers: VHAP (tracker), RGBAvatar + its modified rasteriser, fused-ssim, face-alignment (VHAP's landmarks).
image = (
    lam_base.apt_install("openssl")
    .pip_install("face-alignment==1.4.1", "colour-science==0.4.4", "ffmpeg-python==0.2.0", "joblib")
    .run_commands(
        f"git clone https://github.com/ShenhanQian/VHAP.git /opt/VHAP && cd /opt/VHAP && git checkout {VHAP_COMMIT} "
        # dlib is imported but unused by the face-alignment detector
        "&& sed -i '/^import dlib$/d' vhap/util/landmark_detector_fa.py",
        f"git clone https://github.com/gapszju/RGBAvatar.git /opt/RGBAvatar && cd /opt/RGBAvatar && "
        f"git checkout {RGBA_COMMIT} && pip install --no-build-isolation ./submodules/diff-gaussian-rasterization",
        # the image logger runs even without a TensorBoard writer
        "sed -i 's/            if self.iteration % 3000 == 0:/            if self.tb_writer is not None and "
        "self.iteration % 3000 == 0:/' /opt/RGBAvatar/model/mv_reconstruction.py",
        f"pip install --no-build-isolation 'git+https://github.com/rahul-goel/fused-ssim@{FUSED_SSIM_COMMIT}'",
    )
    .env({"PYTHONPATH": "/opt/VHAP:/opt/LAM", "TORCH_HOME": "/head/torch"})
)
for _f in ("head_driver.py", "matte.py", "rgba_tool.py"):
    image = image.add_local_file(HERE / _f, f"/opt/enara/{_f}")
image = image.add_local_file(HERE / "keys" / "model_export_pub.pem", "/opt/enara/model_export_pub.pem")


def _drv():
    import sys

    sys.path.insert(0, "/opt/enara")
    import head_driver

    return head_driver


@app.function(image=image, volumes=VOLS, timeout=3600, cpu=4, memory=16384)
def fetch() -> dict:
    return _drv().fetch(head_cache)


@app.function(image=image, gpu=GPU, volumes=VOLS, timeout=3 * 3600, scaledown_window=2, memory=65536, cpu=8)
def track(teacher: str, clips: dict, cfg: dict) -> dict:
    return _drv().track(teacher, clips, cfg, head_cache)


@app.function(image=image, gpu=GPU, volumes=VOLS, timeout=3 * 3600, scaledown_window=2, memory=65536, cpu=8)
def train(teacher: str, cfg: dict) -> dict:
    return _drv().train(teacher, cfg, head_cache)


@app.function(image=image, gpu=GPU, volumes=VOLS, timeout=3600, scaledown_window=2, memory=32768, cpu=8)
def drive(teacher: str, cfg: dict, inputs: dict) -> dict:
    return _drv().drive(teacher, cfg, inputs, head_cache)


@app.local_entrypoint()
def main(stage: str = "fetch", teacher: str = "f", clips: str = "", cfg: str = "avatar-head/run.json",
         drive_dir: str = "", out: str = "out/head", run_id: str = "local"):
    dst = Path(out)
    dst.mkdir(parents=True, exist_ok=True)
    if stage == "fetch":
        print(json.dumps(fetch.remote(), indent=1), flush=True)
        return
    conf = json.loads(Path(cfg).read_text())
    conf["run_id"] = run_id
    t = time.time()
    if stage == "track":
        names = conf["clips"][teacher]
        data = {}
        for n in names:
            p = next(Path(clips).rglob(f"teacher_{teacher}_{n}.mp4"))
            data[n] = p.read_bytes()
        res = track.remote(teacher, data, conf)
    elif stage == "train":
        res = train.remote(teacher, conf)
    elif stage == "drive":
        d = Path(drive_dir)
        inputs = {p.name: p.read_bytes() for p in d.glob(f"teacher_{teacher}_*") if p.is_file()}
        res = drive.remote(teacher, conf, inputs)
    else:
        raise SystemExit(f"unknown stage {stage}")
    wall = time.time() - t
    for k, v in res["files"].items():
        (dst / k).parent.mkdir(parents=True, exist_ok=True)
        (dst / k).write_bytes(v)
    log = res["log"] | {
        "stage": stage, "teacher": teacher, "gpu_type": GPU, "gpu_call_wall_s": round(wall, 1),
        "est_cost_usd": round(wall * GPU_USD_PER_S, 3),
        "note": "wall clock of the GPU call incl. cold start; Modal bills container time; image builds are CPU",
    }
    (dst / f"timing_{stage}_{teacher}.json").write_text(json.dumps(log, indent=2))
    print(json.dumps(log, indent=2))
