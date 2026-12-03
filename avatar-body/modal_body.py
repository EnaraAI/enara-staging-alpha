"""ENARA avatar plan, body step j0: choose the full-body Gaussian avatar method by testing it.

    modal run avatar-body/modal_body.py --stage probe                 # CPU: data layout + body-model files
    modal run avatar-body/modal_body.py --stage check                 # CPU: build every image + import checks
    modal run avatar-body/modal_body.py --stage prep  --arg pan1      # GPU: frames, mattes, SMPL-X/SMPL fits
    modal run avatar-body/modal_body.py --stage train --arg gart:pan1 # GPU: train one method on one subject
    modal run avatar-body/modal_body.py --stage sheet                 # CPU: comparison sheets + metrics table

* Methods (pinned commits): GART (JiahuiLei/GART), 3DGS-Avatar (mikeqzy/3dgs-avatar-release),
  ExAvatar (mks0601/ExAvatar_RELEASE). Pose estimator: Multi-HMR (code from LHM's copy, weights from the LHM
  bundle) + DWPose whole-body keypoints (rtmlib) + our own temporal refinement; mattes: SAM ViT-H.
* Data: Modal volume `avatar-data-cache` (read-only, /data/datasets/{panoptic,ubcfashion}). Body-model files
  (SMPL, SMPL-X, MANO, FLAME) and Multi-HMR weights: volume `avatar-lhm-cache` (read-only, LHM's bundle).
  Outputs: volume `avatar-bodybench` under /work/bodybench/. Only PNG/JSON/MP4 previews leave Modal.
* Ephemeral apps, scaledown_window=2, the workflow stops each app by name. No secrets are read or printed.
"""
import json
import os
import subprocess
import time
from pathlib import Path

import modal

APP = os.environ.get("BODY_APP", "avatar-body")
GART_COMMIT = "16c11f8a5bb3ae249a9d04dc9d98c316e10f1126"
G3DA_COMMIT = "fc39bc5ec622d1de33f38b4b9c6d39b8485bdecd"
EXAV_COMMIT = "518f5647c8fa75cb648315c1677fdc105101fe11"
LHM_COMMIT = "4f88aaeb3629249fbbddb4d0784a06962d9e1338"
DGRD_COMMIT = "main"  # leo-frank/diff-gaussian-rasterization-depth (ExAvatar's rasterizer), resolved in the log
TCNN_TAG = "v2.0"

# Modal list prices (USD per second) used for the cost ledger
USD_S = {"A10G": 1.10 / 3600, "L4": 0.80 / 3600, "L40S": 1.95 / 3600, "T4": 0.59 / 3600}
CPU_USD_S, MEM_USD_S = 0.0000131, 0.00000222  # per core-s, per GiB-s

app = modal.App(APP)
data_vol = modal.Volume.from_name("avatar-data-cache").read_only()
lhm_vol = modal.Volume.from_name("avatar-lhm-cache").read_only()
work = modal.Volume.from_name("avatar-bodybench", create_if_missing=True)
bodies = modal.Volume.from_name("avatar-body-work", create_if_missing=True)  # trained teacher bodies
VOLS = {"/data": data_vol, "/lhm": lhm_vol, "/work": work, "/bodies": bodies}
HMF = "/lhm/lhm/pretrained_models/human_model_files"  # smpl/, smplx/, mano/, flame/, pose_estimate/
W = Path("/work/bodybench")
HERE = Path(__file__).parent

base = (
    modal.Image.from_registry("nvidia/cuda:11.8.0-devel-ubuntu22.04", add_python="3.10")
    .apt_install("git", "build-essential", "wget", "curl", "ffmpeg", "libgl1", "libglib2.0-0", "libegl1",
                 "libgomp1", "libsm6", "libxext6", "libxrender1", "ninja-build", "libosmesa6", "freeglut3-dev")
    .run_commands("printf 'torch==2.1.0\\ntorchvision==0.16.0\\nnumpy==1.23.5\\n' > /constraints.txt")
    .env({"PIP_CONSTRAINT": "/constraints.txt"})
    .pip_install("torch==2.1.0", "torchvision==0.16.0", index_url="https://download.pytorch.org/whl/cu118")
    .pip_install(
        "numpy==1.23.5", "wheel", "setuptools==69.5.1", "ninja", "scipy==1.11.4", "opencv-python-headless==4.8.1.78",
        "imageio==2.31.6", "imageio-ffmpeg==0.4.9", "tqdm", "trimesh==4.0.5", "plyfile==1.0.2", "omegaconf==2.3.0",
        "lpips==0.1.4", "scikit-image==0.21.0", "torchmetrics==1.2.1", "matplotlib==3.7.5", "smplx==0.1.28",
        "fvcore", "iopath", "Pillow==10.0.1", "einops==0.7.0", "roma==1.4.1", "loguru==0.7.2", "PyYAML",
    )
    .run_commands(
        "pip install --no-index --no-cache-dir pytorch3d "
        "-f https://dl.fbaipublicfiles.com/pytorch3d/packaging/wheels/py310_cu118_pyt210/download.html",
        "pip install --no-build-isolation chumpy==0.70 && python -c 'import chumpy'",
    )
    .env({"TORCH_CUDA_ARCH_LIST": "8.6;8.9", "FORCE_CUDA": "1", "MAX_JOBS": "8", "CC": "gcc", "CXX": "g++", "PYTHONUNBUFFERED": "1",
          "TORCH_HOME": "/work/cache/torch", "HF_HOME": "/work/cache/hf", "WANDB_MODE": "disabled",
          "PYOPENGL_PLATFORM": "osmesa", "MPLBACKEND": "Agg"})
)

SKNN_FIX = "sed -i '1i #include <float.h>' simple_knn.cu"

prep_image = (
    base.pip_install("onnxruntime-gpu==1.17.1", "rtmlib==0.0.13", "segment-anything==1.0")
    # onnxruntime's CUDA provider needs cuDNN 8: use the copy that ships with the torch cu118 wheel
    .env({"LD_LIBRARY_PATH": "/usr/local/lib/python3.10/site-packages/nvidia/cudnn/lib:"
                             "/usr/local/lib/python3.10/site-packages/nvidia/cublas/lib:"
                             "/usr/local/lib/python3.10/site-packages/nvidia/cufft/lib:"
                             "/usr/local/lib/python3.10/site-packages/nvidia/curand/lib:/usr/local/cuda/lib64"})
    .run_commands(
        # Multi-HMR as vendored in LHM (engine/pose_estimation): sparse checkout of that folder only
        f"mkdir -p /opt/LHM && cd /opt/LHM && git init -q && git remote add origin https://github.com/aigc3d/LHM.git "
        f"&& git sparse-checkout set engine/pose_estimation && git fetch -q --depth 1 origin {LHM_COMMIT} "
        f"&& git checkout -q FETCH_HEAD && rm -rf engine/pose_estimation/third-party",
    )
    .add_local_dir(HERE / "lib", "/opt/enara/lib")
)

gart_image = (
    base.pip_install("transforms3d==0.4.1", "kornia==0.7.0", "munch", "rich==13.5.3", "h5py", "pycocotools",
                     "termcolor", "pandas", "PyMCubes==0.1.4", "scikit-learn", "open3d==0.17.0", "pyrender==0.1.45",
                     "hydra-core==1.3.2", "numba", "rawpy", "gdown")
    .run_commands(
        f"git clone -q https://github.com/JiahuiLei/GART /opt/GART && cd /opt/GART && git checkout -q {GART_COMMIT} "
        "&& rm -rf novel_poses .git",
        f"cd /opt/GART/lib_render/simple-knn && {SKNN_FIX} && pip install --no-build-isolation .",
        "cd /opt/GART/lib_render/diff_gaussian_rasterization-alphadep && pip install --no-build-isolation .",
    )
    .pip_install("tensorboard", "tensorboardX", "moviepy==1.0.3", "shapely", "triangle", "pydot", "openpyxl")
    .add_local_dir(HERE / "lib", "/opt/enara/lib")
)

g3da_image = (
    base.pip_install("hydra-core==1.3.2", "libigl==2.5.1", "wandb==0.15.11", "gdown")
    .env({"TCNN_CUDA_ARCHITECTURES": "86;89"})
    .run_commands(
        f"pip install --no-build-isolation "
        f"'git+https://github.com/NVlabs/tiny-cuda-nn/@{TCNN_TAG}#subdirectory=bindings/torch'",
    )
    .run_commands(
        f"git clone -q https://github.com/mikeqzy/3dgs-avatar-release /opt/3dgsavatar && cd /opt/3dgsavatar && "
        f"git checkout -q {G3DA_COMMIT} && git submodule update -q --init --recursive",
        f"cd /opt/3dgsavatar/submodules/simple-knn && {SKNN_FIX} && pip install --no-build-isolation .",
        "cd /opt/3dgsavatar/submodules/diff-gaussian-rasterization && pip install --no-build-isolation .",
    )
    .add_local_dir(HERE / "lib", "/opt/enara/lib")
)

exav_image = (
    base.pip_install("open3d==0.17.0", "pyrender==0.1.45", "timm==0.9.12", "gdown")
    .run_commands(
        f"git clone -q https://github.com/mks0601/ExAvatar_RELEASE /opt/ExAvatar && cd /opt/ExAvatar && "
        f"git checkout -q {EXAV_COMMIT} && rm -rf .git",
        f"git clone -q --recursive https://github.com/leo-frank/diff-gaussian-rasterization-depth /ext/dgrd && "
        f"cd /ext/dgrd && git log -1 --format=%H && pip install --no-build-isolation .",
    )
    .add_local_dir(HERE / "lib", "/opt/enara/lib")
)

light = modal.Image.debian_slim(python_version="3.11").apt_install("ffmpeg").pip_install(
    "numpy==1.26.4", "opencv-python-headless==4.10.0.84")

IMAGES = {"prep": prep_image, "gart": gart_image, "g3da": g3da_image, "exav": exav_image}


# Only the images a job needs are registered (modal run builds every registered image first, so one broken
# image must not block the other stages). $BODY_IMAGES: comma list of light,prep,gart,g3da,exav (default all).
ENABLED = set((os.environ.get("BODY_IMAGES") or "light,prep,gart,g3da,exav").split(","))
_NAMES = {id(light): "light", id(prep_image): "prep", id(gart_image): "gart", id(g3da_image): "g3da",
          id(exav_image): "exav"}


def fn(image, **kw):
    """app.function, but only when the image is enabled for this job (else the plain function, never called)."""
    def deco(f):
        return app.function(image=image, **kw)(f) if _NAMES[id(image)] in ENABLED else f
    return deco


def ledger(entry: dict):
    W.mkdir(parents=True, exist_ok=True)
    with open(W / "ledger.jsonl", "a") as f:
        f.write(json.dumps(entry) + "\n")
    work.commit()


# ------------------------------------------------------------------------------------------------------ probe
@fn(light, volumes=VOLS, timeout=1800, cpu=2, memory=4096)
def probe() -> dict:
    t0 = time.time()
    out = {}
    pan = Path("/data/datasets/panoptic")
    out["panoptic_top"] = sorted(p.name for p in pan.iterdir()) if pan.exists() else "missing"
    seqs = {}
    for s in sorted(pan.glob("17*")):
        d = {"files": sorted(p.name for p in s.iterdir())}
        vids = sorted((s / "videos/hd_shared_crf20").glob("*.mp4"))
        d["videos"] = {v.name: round(v.stat().st_size / 1e6, 1) for v in vids}
        # keypoints stay packed in their tars (volume file-count limit): read members straight from the tar
        import tarfile
        for tname, key in (("hdPose3d_stage1_coco19.tar", "body"), ("hdHand3d.tar", "hand")):
            tp = s / tname
            if not tp.exists():
                continue
            try:
                with tarfile.open(tp) as tf:
                    mem = sorted((m for m in tf.getmembers() if m.name.endswith(".json")), key=lambda m: m.name)
                    d[f"n_{key}_json"] = len(mem)
                    if mem:
                        d[f"{key}_json_first_last"] = [mem[0].name, mem[-1].name]
                        ids, keys = {}, None
                        for m in mem[:: max(1, len(mem) // 20)]:
                            b = json.loads(tf.extractfile(m).read())
                            for p in b.get("bodies", b.get("people", [])):
                                ids[p["id"]] = ids.get(p["id"], 0) + 1
                                keys = keys or sorted(p.keys())
                        d[f"{key}_ids_sampled"] = ids
                        d[f"{key}_person_keys"] = keys
            except Exception as e:
                d[f"{key}_err"] = repr(e)[:200]
        if vids:
            p = subprocess.run(["ffprobe", "-v", "error", "-select_streams", "v:0", "-show_entries",
                                "stream=width,height,r_frame_rate,nb_frames,duration", "-of", "json", str(vids[0])],
                               capture_output=True, text=True)
            d["video0"] = json.loads(p.stdout or "{}").get("streams")
        seqs[s.name] = d
    out["panoptic"] = seqs
    ubc = Path("/data/datasets/ubcfashion")
    for split in ("train", "test"):
        vs = sorted((ubc / split).glob("*.mp4"))
        out[f"ubc_{split}"] = len(vs)
        if vs and split == "test":
            info = []
            for v in vs[:20]:
                p = subprocess.run(["ffprobe", "-v", "error", "-select_streams", "v:0", "-show_entries",
                                    "stream=width,height,nb_frames,duration", "-of", "csv=p=0", str(v)],
                                   capture_output=True, text=True)
                info.append(f"{v.name} {p.stdout.strip()} {round(v.stat().st_size / 1e6, 1)}MB")
            out["ubc_test_info"] = info
    hm = Path(HMF)
    out["human_model_files"] = sorted(f"{p.relative_to(hm)} ({p.stat().st_size})" for p in hm.rglob("*")
                                      if p.is_file()) if hm.exists() else "missing"
    out["lhm_top"] = sorted(p.name for p in Path("/lhm").iterdir())
    out["work"] = sorted(str(p.relative_to("/work")) for p in Path("/work").glob("*/*"))[:50]
    out["probe_s"] = round(time.time() - t0, 1)
    out["usd"] = round((time.time() - t0) * (2 * CPU_USD_S + 4 * MEM_USD_S), 4)
    return out


@fn(light, volumes=VOLS, timeout=1800, cpu=4, memory=8192)
def thumbs() -> dict:
    """Contact sheets to pick subjects: UBC-Fashion middle frames; Panoptic frame at 60 s per sequence x view."""
    import cv2
    import numpy as np

    def grab(v, t_s, h=240):
        cap = cv2.VideoCapture(str(v))
        cap.set(cv2.CAP_PROP_POS_MSEC, t_s * 1000)
        ok, fr = cap.read()
        cap.release()
        if not ok:
            return np.zeros((h, int(h * 0.75), 3), np.uint8)
        return cv2.resize(fr, (int(fr.shape[1] * h / fr.shape[0]), h))

    def grid(tiles, labels, cols):
        h = max(t.shape[0] for t in tiles)
        w = max(t.shape[1] for t in tiles)
        rows = (len(tiles) + cols - 1) // cols
        g = np.zeros((rows * h, cols * w, 3), np.uint8)
        for k, (t, lab) in enumerate(zip(tiles, labels)):
            r, c = divmod(k, cols)
            g[r * h:r * h + t.shape[0], c * w:c * w + t.shape[1]] = t
            cv2.putText(g, lab, (c * w + 4, r * h + 18), cv2.FONT_HERSHEY_SIMPLEX, 0.5, (0, 0, 255), 1)
        return g

    files = {}
    for split in ("test", "train"):
        vs = sorted(Path(f"/data/datasets/ubcfashion/{split}").glob("*.mp4"))[:40]
        tiles = [grab(v, 4.0, 200) for v in vs]
        files[f"ubc_{split}.jpg"] = cv2.imencode(".jpg", grid(tiles, [f"{split[:2]}{k}" for k in range(len(vs))], 10),
                                                 [cv2.IMWRITE_JPEG_QUALITY, 80])[1].tobytes()
        files[f"ubc_{split}.txt"] = "\n".join(f"{split[:2]}{k} {v.name}" for k, v in enumerate(vs)).encode()
    tiles, labels = [], []
    for s in sorted(Path("/data/datasets/panoptic").glob("17*")):
        for v in sorted((s / "videos/hd_shared_crf20").glob("*.mp4")):
            tiles.append(grab(v, 60.0, 135))
            labels.append(f"{s.name[:6]}{s.name[-3:]} {v.stem[-2:]}")
    if tiles:
        files["panoptic.jpg"] = cv2.imencode(".jpg", grid(tiles, labels, 8), [cv2.IMWRITE_JPEG_QUALITY, 80])[1].tobytes()
    return files


# ------------------------------------------------------------------------------------------------------ check
def _imports(name: str):
    import importlib
    import sys

    mods = {
        "prep": ["torch", "smplx", "roma", "rtmlib", "onnxruntime", "segment_anything", "pytorch3d.ops", "chumpy"],
        "gart": ["torch", "pytorch3d.ops", "diff_gaussian_rasterization", "simple_knn._C", "open3d", "kornia"],
        "g3da": ["torch", "pytorch3d.ops", "diff_gaussian_rasterization", "simple_knn._C", "tinycudann", "igl", "hydra"],
        "exav": ["torch", "pytorch3d.ops", "diff_gaussian_rasterization_depth", "smplx", "open3d"],
    }[name]
    res = {}
    for m in mods:
        try:
            importlib.import_module(m)
            res[m] = "ok"
        except Exception as e:  # CUDA extensions may need the driver library on CPU-only hosts
            res[m] = f"ERR {type(e).__name__}: {str(e)[:160]}"
    if name == "prep":
        sys.path.insert(0, "/opt/LHM/engine/pose_estimation")
        try:
            import model  # noqa: F401  (Multi-HMR)
            res["multihmr"] = "ok"
        except Exception as e:
            res["multihmr"] = f"ERR {type(e).__name__}: {str(e)[:200]}"
    return res


@fn(prep_image, timeout=900, cpu=2, memory=4096)
def check_prep():
    return _imports("prep")


@fn(gart_image, timeout=900, cpu=2, memory=4096)
def check_gart():
    r = _imports("gart")
    r["gart_solver"] = subprocess.run("cd /opt/GART && python -c 'import solver' 2>&1 | tail -3", shell=True,
                                      capture_output=True, text=True).stdout.strip()[-300:] or "ok"
    return r


@fn(g3da_image, timeout=900, cpu=2, memory=4096)
def check_g3da():
    r = _imports("g3da")
    r["g3da_train"] = subprocess.run("cd /opt/3dgsavatar && python -c 'import models, dataset, utils' 2>&1 | tail -3",
                                     shell=True, capture_output=True, text=True).stdout.strip()[-300:] or "ok"
    return r


@fn(exav_image, timeout=900, cpu=2, memory=4096)
def check_exav():
    r = _imports("exav")
    r["exav_files"] = subprocess.run("ls /opt/ExAvatar/avatar/main /opt/ExAvatar/avatar/common/utils | head -40",
                                     shell=True, capture_output=True, text=True).stdout.replace("\n", " ")
    return r


# ------------------------------------------------------------------------------------------- subjects
PAN_VIEWS = [0, 8, 16, 20, 24, 28]  # eye-level HD cameras (4 and 12 look down from above)
SUBJECTS = {
    "pan1": dict(kind="pan", seq="170221_haggling_m2", views=PAN_VIEWS, dur_s=60, fps=8,
                 label="Panoptic 170221_haggling_m2, one HD camera, 60 s talking/gesturing"),
    "pan2": dict(kind="pan", seq="170224_haggling_b2", views=PAN_VIEWS, dur_s=60, fps=8,
                 label="Panoptic 170224_haggling_b2, one HD camera, 60 s talking/gesturing"),
    "ubc1": dict(kind="ubc", video="train/91Ile3zLhMS.mp4", fps=30,
                 label="UBC-Fashion: jacket over a long loose skirt, 360 turn"),
    "ubc2": dict(kind="ubc", video="test/91ODIc-gMDS.mp4", fps=30,
                 label="UBC-Fashion: flared knee-length dress, bare arms, 360 turn"),
}
GPU = "A10G"


def subject_cfg(sid: str) -> dict:
    """Bench subjects, plus the teachers t<id> made from the Wan clips in wan.json (minus its 'drop' list)."""
    if sid in SUBJECTS:
        return SUBJECTS[sid]
    t = sid[1:]
    run = json.loads((HERE / "wan.json").read_text())
    drop = set(run.get("drop", {}).get(t, []))
    clips = [c for c in run["clips"][t] if c not in drop]
    return dict(kind="clips", clips=[f"/work/bodybench/wan/{t}/{c}.mp4" for c in clips], fps=8,
                label=f"teacher {t}: {len(clips)} Wan 2.2 clips ({', '.join(clips)})")


def _cost(t0, gpu, cpu, mem_gib):
    return (time.time() - t0) * (USD_S.get(gpu, 0) + cpu * CPU_USD_S + mem_gib * MEM_USD_S)


def _pngs(d: Path, limit=12):
    out = {}
    for p in sorted(d.rglob("*.png"))[:limit]:
        out[str(p.relative_to(d))] = p.read_bytes()
    return out


@fn(prep_image, gpu=GPU, volumes=VOLS, timeout=3 * 3600, cpu=4, memory=24576, scaledown_window=2)
def prep(sid: str, dry: int = 0, cfg: dict = None) -> dict:
    import sys
    sys.path.insert(0, "/opt/enara")
    from lib.prep import make_subject
    t0 = time.time()
    cfg = dict(cfg or SUBJECTS[sid])
    if dry:  # tiny sample: a few seconds of video
        cfg["dur_s"] = 4
        if cfg["kind"] == "ubc":
            cfg["fps"] = 5
    name = sid + ("_dry" if dry else "")
    info, png = make_subject(name, cfg)
    usd = _cost(t0, GPU, 4, 24)
    ledger({"job": f"prep:{name}", "s": round(time.time() - t0), "usd": round(usd, 3)})
    return {"info": info, "files": {f"preview_{name}.png": png}, "usd": usd}


def _train(method: str, sid: str, n: int) -> dict:
    import importlib
    import sys
    sys.path.insert(0, "/opt/enara")
    t0 = time.time()
    mod = importlib.import_module(f"lib.run_{method}")
    stats = mod.main(sid, n)
    work.commit()
    bodies.commit()
    usd = _cost(t0, GPU, 4, 32)
    stats["usd"] = usd
    ledger({"job": f"train:{method}:{sid}:{n}", "s": round(time.time() - t0), "usd": round(usd, 3)})
    files = {}
    for m in ([method] + (["exav_lbs"] if method == "exav" else [])):
        d = W / "results" / m / sid
        for sub in ("novel", "test"):
            for k, v in _pngs(d / sub, 6 if sub == "novel" else 3).items():
                files[f"{m}_{sid}_{sub}_{k.replace('/', '_')}"] = v
    return {"stats": stats, "files": files, "usd": usd}


TRAIN_KW = dict(gpu=GPU, volumes=VOLS, timeout=5 * 3600, cpu=4, memory=32768, scaledown_window=2)


@fn(gart_image, **TRAIN_KW)
def train_gart(sid: str, n: int = 0):
    return _train("gart", sid, n)


@fn(g3da_image, **TRAIN_KW)
def train_g3da(sid: str, n: int = 0):
    return _train("g3da", sid, n)


@fn(exav_image, **TRAIN_KW)
def train_exav(sid: str, n: int = 0):
    return _train("exav", sid, n)


@fn(exav_image, **TRAIN_KW)
def bake_exav(sid: str):
    import sys
    sys.path.insert(0, "/opt/enara")
    from lib import bake_check
    t0 = time.time()
    stats = bake_check.main(sid)
    work.commit()
    usd = _cost(t0, GPU, 4, 32)
    files = {f"exav_baked_{sid}_{sub}_{k}": v for sub in ("novel", "test")
             for k, v in _pngs(W / "results" / "exav_baked" / sid / sub, 6 if sub == "novel" else 3).items()}
    return {"stats": stats, "files": files, "usd": usd}


@fn(prep_image, gpu="T4", volumes=VOLS, timeout=3600, cpu=4, memory=16384, scaledown_window=2)
def sheet(sids: str) -> dict:
    import sys
    sys.path.insert(0, "/opt/enara")
    from lib import sheet as sh
    t0 = time.time()
    files = sh.run(sids.split(","))
    work.commit()
    ledger({"job": f"sheet:{sids}", "s": round(time.time() - t0), "usd": round(_cost(t0, "T4", 4, 16), 3)})
    led = (W / "ledger.jsonl").read_text() if (W / "ledger.jsonl").exists() else ""
    files["ledger.jsonl"] = led.encode()
    return files


def _save(files: dict):
    Path("out").mkdir(exist_ok=True)
    for k, v in files.items():
        (Path("out") / k).write_bytes(v)
        print("wrote", k, len(v))


# --------------------------------------------------------------------------------------------- entrypoint
@app.local_entrypoint()
def main(stage: str = "probe", arg: str = ""):
    t0 = time.time()
    if stage == "probe":
        print(json.dumps(probe.remote(), indent=1))
    elif stage == "thumbs":
        Path("out").mkdir(exist_ok=True)
        for k, v in thumbs.remote().items():
            (Path("out") / k).write_bytes(v)
            print("wrote", k, len(v))
    elif stage == "check":
        fns = {"prep": check_prep, "gart": check_gart, "g3da": check_g3da, "exav": check_exav}
        names = [n for n in (arg.split(",") if arg else fns) if n in ENABLED]
        calls = {n: fns[n].spawn() for n in names}
        for n, c in calls.items():
            try:
                print(n, json.dumps(c.get(), indent=1), flush=True)
            except Exception as e:
                print(n, "FAILED", repr(e)[:400], flush=True)
    elif stage == "prep":  # arg: sid[:dry]
        sid, _, dry = arg.partition(":")
        r = prep.remote(sid, int(dry or 0), subject_cfg(sid))
        _save(r["files"])
        print(json.dumps(r["info"], indent=1, default=float))
        print(f"cost ${r['usd']:.3f}")
    elif stage == "train":  # arg: method:sid[:n]  (n = steps/iterations; small n = dry run)
        method, sid, *rest = arg.split(":")
        fnm = {"gart": train_gart, "g3da": train_g3da, "exav": train_exav}[method]
        r = fnm.remote(sid, int(rest[0]) if rest else 0)
        _save(r["files"])
        print(json.dumps(r["stats"], indent=1, default=float))
        print(f"cost ${r['usd']:.3f}")
    elif stage == "bake":
        r = bake_exav.remote(arg)
        _save(r["files"])
        print(json.dumps(r["stats"], indent=1, default=float))
        print(f"cost ${r['usd']:.3f}")
    elif stage == "sheet":
        _save(sheet.remote(arg or "pan1,pan2,ubc1,ubc2"))
    else:
        raise SystemExit(f"unknown stage {stage}")
    print(f"stage {stage} {arg} done in {time.time() - t0:.0f}s")
