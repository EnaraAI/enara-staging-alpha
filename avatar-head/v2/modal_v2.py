"""ENARA head path v2 (plan steps 2-4, owner said go 2 Dec 2026): Arabic mouth model from LRW-AR in FLAME space,
drive of the trained heads, Wan 2.2 S2V Arabic training clips, retracking and retraining.

    modal run avatar-head/v2/modal_v2.py --stage STAGE [--tiny N] --cfg avatar-head/v2/run.json --out DIR

Stages (see run.json):
  probe      CPU   LRW-AR word list and file formats, what the head volumes hold
  assets     CPU   FLAME 2023 as a plain npz (+ mediapipe embedding, region masks), teachers' tracked params,
                   flame_lite vs RGBAvatar FLAME check, MMS_FA weights cached
  lrw        CPU   per shard: MediaPipe landmarks -> FLAME fit, forced alignment of the word (map over shards)
  model      CPU   mouth PCA + phoneme-window MLP (coarticulation), per-phoneme stats chart
  drive      GPU   the existing heads driven by the mouth model (variants), then `score`
  score      CPU   Arabic lip-sync scorer (avatar-sync) on the videos
  s2v_fetch  CPU   Wan2.2-S2V-14B weights to our volume, import check
  s2v        GPU   audio-driven training clips of each teacher (H100), scored and filtered
  track/train/final  later steps

Volumes: our own `avatar-head-work` (/work, written). Read only by convention: `avatar-data-cache` (/data),
`avatar-head-cache` (/head, the v1 models and tracking), `avatar-lhm-cache` (/cache, FLAME + LAM assets),
`avatar-sync-work` (/sync, scorer checkpoint). No per-frame files are written to any volume.
Every function prints `SPEND <stage> <usd>` from Modal list prices; the workflow also pulls Modal's billing report.
No secrets are read or printed here; Modal reads its token from the environment.
"""
import json
import os
import sys
import time
from pathlib import Path

import modal

HERE = Path(__file__).parent
sys.path.insert(0, str(HERE.parent))
APP = os.environ.get("HEAD2_APP", "avatar-head-v2")
CPU_CORE_S = 0.0000131
MEM_GIB_S = 0.00000222
GPU_S = {"L40S": 0.000542, "H100": 0.001097, "L4": 0.000222, "A100-80GB": 0.000694}
WAN22_COMMIT = "1ea34ff48f87168174e12956e200b1d908b1c5ff"
S2V_REPO = "Wan-AI/Wan2.2-S2V-14B"
FLASH_WHL = ("https://github.com/Dao-AILab/flash-attention/releases/download/v2.7.4.post1/"
             "flash_attn-2.7.4.post1+cu12torch2.5cxx11abiFALSE-cp311-cp311-linux_x86_64.whl")
SMIRK_MP_EMB = ("https://raw.githubusercontent.com/georgeretsi/smirk/main/assets/mediapipe_landmark_embedding/"
                "mediapipe_landmark_embedding.npz")

app = modal.App(APP)
work = modal.Volume.from_name("avatar-head-work", create_if_missing=True)
data_vol = modal.Volume.from_name("avatar-data-cache")
head_cache = modal.Volume.from_name("avatar-head-cache")
lhm_cache = modal.Volume.from_name("avatar-lhm-cache")
sync_vol = modal.Volume.from_name("avatar-sync-work")
IGN = ["**/__pycache__/**", "**/*.pyc"]

light = (
    modal.Image.debian_slim(python_version="3.11")
    .apt_install("ffmpeg", "libgl1", "libglib2.0-0")
    .pip_install("torch==2.4.1", "torchaudio==2.4.1", index_url="https://download.pytorch.org/whl/cpu")
    .pip_install("numpy==1.26.4", "opencv-python-headless==4.10.0.84", "mediapipe==0.10.14",
                 "librosa==0.10.2.post1", "soundfile==0.12.1", "scipy==1.13.1", "matplotlib==3.9.2",
                 "Pillow==10.4.0")
    .env({"PYTHONUNBUFFERED": "1", "TORCH_HOME": "/work/torch", "OMP_NUM_THREADS": "8"})
    .add_local_dir(HERE, "/opt/v2", ignore=IGN)
    .add_local_dir(HERE.parent / "visemes", "/opt/visemes", ignore=IGN)
)
if modal.is_local():
    from modal_head import image as _head_image  # the v1 image (VHAP, RGBAvatar, LAM, A2E); Modal reuses its layers
else:
    _head_image = modal.Image.debian_slim()
heavy = (_head_image.add_local_dir(HERE, "/opt/enara/v2", ignore=IGN)
         .add_local_dir(HERE.parent / "visemes", "/opt/enara/visemes", ignore=IGN))
s2v_image = (
    modal.Image.from_registry("nvidia/cuda:12.4.1-devel-ubuntu22.04", add_python="3.11")
    .apt_install("git", "ffmpeg", "libgl1", "libglib2.0-0")
    .pip_install("torch==2.5.1", "torchvision==0.20.1", "torchaudio==2.5.1",
                 index_url="https://download.pytorch.org/whl/cu124")
    .pip_install(FLASH_WHL)
    .pip_install("diffusers==0.32.2", "transformers==4.51.3", "tokenizers==0.21.1", "accelerate==1.6.0", "tqdm",
                 "imageio==2.37.0", "imageio-ffmpeg==0.6.0", "easydict", "ftfy", "numpy==1.26.4", "librosa==0.10.2.post1",
                 "decord==0.6.0", "opencv-python-headless==4.10.0.84", "soundfile==0.12.1", "peft==0.15.2",
                 "einops", "safetensors", "sentencepiece", "huggingface_hub==0.30.2", "hf_transfer==0.1.9",
                 "Pillow==10.4.0", "scipy==1.13.1")
    .run_commands(f"git clone https://github.com/Wan-Video/Wan2.2 /opt/Wan2.2 && cd /opt/Wan2.2 && "
                  f"git checkout {WAN22_COMMIT}")
    .env({"PYTHONPATH": "/opt/Wan2.2", "HF_HOME": "/work/hf", "HF_HUB_ENABLE_HF_TRANSFER": "1",
          "PYTHONUNBUFFERED": "1", "TOKENIZERS_PARALLELISM": "false"})
    .add_local_dir(HERE, "/opt/v2", ignore=IGN)
)
LV = {"/work": work, "/data": data_vol, "/sync": sync_vol}
HV = {"/work": work, "/head": head_cache, "/cache": lhm_cache}


class Meter:
    def __init__(self, stage, cores, mem_gib, gpu=None):
        self.stage, self.t0 = stage, time.time()
        self.rate = cores * CPU_CORE_S + mem_gib * MEM_GIB_S + (GPU_S[gpu] if gpu else 0.0)

    def done(self, extra=None):
        s = time.time() - self.t0
        usd = s * self.rate
        print(f"SPEND {self.stage} {usd:.4f} ({s:.0f}s)", flush=True)
        return {"stage": self.stage, "s": round(s, 1), "usd": round(usd, 4), **(extra or {})}


def _paths():
    for p in ("/opt/v2", "/opt", "/opt/enara/v2", "/opt/enara"):
        if os.path.isdir(p) and p not in sys.path:
            sys.path.insert(0, p)


# ================================================================================================ probe
@app.function(image=light, volumes={**LV, "/head": head_cache, "/cache": lhm_cache}, cpu=2, memory=4096, timeout=1200)
def probe() -> dict:
    import collections
    import io
    import tarfile

    import numpy as np

    m = Meter("probe", 2, 4)
    out = {}
    sh = sorted(Path("/data/datasets/lrwar/shards").glob("*.tar"))
    out["shards"] = len(sh)
    words, splits, samples = collections.Counter(), collections.Counter(), []
    with tarfile.open(sh[0]) as tf:
        mem = tf.getmembers()
        for mm in mem:
            if mm.name.endswith(".json"):
                j = json.loads(tf.extractfile(mm).read())
                words[j.get("word")] += 1
                splits[j.get("split")] += 1
                if len(samples) < 3:
                    samples.append(j)
            if mm.name.endswith(".npz") and "npz" not in out:
                d = np.load(io.BytesIO(tf.extractfile(mm).read()))
                out["npz"] = {k: list(d[k].shape) for k in d.files}
    out["shard0_clips"] = sum(words.values())
    out["splits"] = dict(splits)
    out["samples"] = samples
    # all words: read the json of a few shards (labels are the word folder names)
    for s in sh[1:6]:
        with tarfile.open(s) as tf:
            for mm in tf.getmembers():
                if mm.name.endswith(".json"):
                    words[json.loads(tf.extractfile(mm).read()).get("word")] += 1
    out["words"] = sorted(words)
    out["n_words"] = len(words)

    def ls(p, depth=3):
        p = Path(p)
        if not p.exists():
            return "missing"
        res = []
        for q in sorted(p.rglob("*")):
            if len(q.relative_to(p).parts) <= depth and (q.is_dir() or q.stat().st_size > 1e5):
                res.append(f"{q.relative_to(p)}{'/' if q.is_dir() else f' {q.stat().st_size / 1e6:.1f}MB'}")
        return res[:80]

    out["head_models"] = ls("/head/models", 4)
    out["head_data"] = [x for x in ls("/head/data", 3)]
    out["head_assets"] = ls("/head/assets", 2)
    out["lam_flame"] = [str(x) for x in Path("/cache/lam").rglob("flame*")][:20] if Path("/cache/lam").exists() else "missing"
    out["sync_ckpt"] = Path("/sync/syncscore/ckpt/syncnet_ar.pt").exists()
    out["work"] = ls("/work", 2)
    out["beat"] = ls("/data/datasets/beat", 2)[:10]
    out["spend"] = m.done()
    return out


# ================================================================================================ assets
@app.function(image=heavy, volumes=HV, cpu=4, memory=16384, timeout=1800)
def assets() -> dict:
    """FLAME 2023 -> plain npz (no chumpy), mediapipe embedding, region masks; teachers' tracked params."""
    import pickle
    import subprocess
    import urllib.request

    import numpy as np

    _paths()
    import head_driver

    m = Meter("assets", 4, 16)
    info = {"links": head_driver.link_assets()}
    pkl = info["links"]["flame"]
    with open(pkl, "rb") as f:
        fd = pickle.load(f, encoding="latin1")
    def A(k):
        x = fd[k]
        x = x.toarray() if hasattr(x, "toarray") else x
        x = x.r if hasattr(x, "r") else x  # chumpy
        return np.array(x)
    v_t, sd, pd, Jr, W, kt, faces = (A("v_template"), A("shapedirs"), A("posedirs"), A("J_regressor"), A("weights"),
                                     A("kintree_table"), A("f"))
    parents = kt[0].astype(np.int64)
    parents[0] = -1
    info["flame"] = {"v": list(v_t.shape), "shapedirs": list(sd.shape), "posedirs": list(pd.shape),
                     "J": list(Jr.shape), "faces": list(faces.shape), "parents": parents.tolist()}
    with open(info["links"]["masks"], "rb") as f:
        masks = pickle.load(f, encoding="latin1")
    info["mask_regions"] = {k: int(len(v)) for k, v in masks.items()}
    raw = urllib.request.urlopen(SMIRK_MP_EMB, timeout=60).read()
    import hashlib
    import io

    info["mp_emb_sha256"] = hashlib.sha256(raw).hexdigest()
    e = np.load(io.BytesIO(raw))
    lips = {0, 13, 14, 17, 37, 39, 40, 61, 78, 80, 81, 82, 84, 87, 88, 91, 95, 146, 178, 181, 185, 191, 267, 269,
            270, 291, 308, 310, 311, 312, 314, 317, 318, 321, 324, 375, 402, 405, 409, 415}
    mp_idx = e["landmark_indices"].astype(np.int64)
    is_lip = np.array([i in lips for i in mp_idx])
    # mouth region: lips + lower-face vertices near the mouth (canonical template, metres)
    face = np.asarray(masks["face"])
    lipv = np.asarray(masks["lips"])
    lc = v_t[lipv].mean(0)
    near = face[(v_t[face, 1] < lc[1] + 0.012) & (np.abs(v_t[face, 0] - lc[0]) < 0.05) & (v_t[face, 1] > lc[1] - 0.06)]
    mouth = np.union1d(lipv, near)
    eyes = np.union1d(np.asarray(masks.get("left_eye_region", [])), np.asarray(masks.get("right_eye_region", [])))
    Path("/work/assets").mkdir(parents=True, exist_ok=True)
    np.savez("/work/assets/flame_plain.npz", v_template=v_t.astype(np.float32), shapedirs=sd.astype(np.float32),
             posedirs=pd.astype(np.float32), J_regressor=Jr.astype(np.float32), weights=W.astype(np.float32),
             parents=parents, faces=faces.astype(np.int32), mp_face_idx=e["lmk_face_idx"].astype(np.int64),
             mp_bary=e["lmk_b_coords"].astype(np.float32), mp_lmk_idx=mp_idx, mp_is_lip=is_lip,
             mouth_vidx=mouth.astype(np.int64), lips_vidx=lipv.astype(np.int64), eye_vidx=eyes.astype(np.int64),
             face_vidx=face.astype(np.int64))
    info["regions"] = {"mouth": int(len(mouth)), "lips": int(len(lipv)), "eyes": int(len(eyes)),
                       "mp_lips": int(is_lip.sum())}
    # embedded lip landmarks on the template should sit at mouth height
    tri = faces[e["lmk_face_idx"]]
    lm = (v_t[tri] * e["lmk_b_coords"][..., None]).sum(1)
    info["emb_check"] = {"lip_lmk_y_mean": round(float(lm[is_lip, 1].mean()), 4),
                         "lip_verts_y_mean": round(float(lc[1]), 4),
                         "lmk_x_range": [round(float(lm[:, 0].min()), 3), round(float(lm[:, 0].max()), 3)]}
    # teachers' tracked params (v1 tracking, run full1), for the mouth-model mapping
    for t in ("f", "m2"):
        root = Path(f"/head/data/full1/{t}")
        meta = json.loads((root / "meta.json").read_text())
        rows = {}
        for split in ("train", "test"):
            js = json.loads((root / "export" / f"transforms_{split}.json").read_text())
            for fr in js["frames"]:
                d = np.load(root / "export" / fr["flame_param_path"])
                ti = fr["timestep_index"]
                clip = next((c for c, (a, b) in meta["clips"].items() if a <= ti < b), "")
                rows[ti] = (split, clip, {k: d[k].reshape(-1) for k in ("expr", "jaw_pose", "rotation", "neck_pose",
                                                                       "translation", "eyes_pose")})
        ti = np.array(sorted(rows))
        Path(f"/work/teachers/{t}").mkdir(parents=True, exist_ok=True)
        np.savez(f"/work/teachers/{t}/tracked_full1.npz", timestep=ti, split=np.array([rows[i][0] for i in ti]),
                 clip=np.array([rows[i][1] for i in ti]),
                 **{k: np.stack([rows[i][2][k] for i in ti]).astype(np.float32) for k in rows[ti[0]][2]})
        info[f"teacher_{t}"] = {"frames": int(len(ti)), "clips": meta["clips"],
                                "model": (Path(f"/head/models/full1/{t}/rgbavatar/model.ply")).exists()}
    work.commit()
    # flame_lite vs RGBAvatar's FLAME on a tracked frame (no teeth part)
    chk = r"""
import sys, json, numpy as np, torch
sys.path.insert(0, '/opt/enara/v2'); sys.path.insert(0, '/opt/enara'); sys.path.insert(0, '/opt/RGBAvatar')
import rgba_tool
from flame_lite import FlameLite
from pathlib import Path
data = '/head/data/full1/f/export'
js = json.loads(Path(data, 'transforms_train.json').read_text())
p = rgba_tool.load_params(data, js['frames'][300:301])
fm = rgba_tool.flame_model().cpu()
from roma import rotvec_to_rotmat
T = 1
t = lambda k: torch.as_tensor(np.asarray(p[k], np.float32))
va = fm(shape_params=t('shape').reshape(1, -1), expression_params=t('expr'),
        neck_pose_params=rotvec_to_rotmat(t('neck_pose').reshape(1, 3)), jaw_pose_params=rotvec_to_rotmat(t('jaw_pose').reshape(1, 3)),
        eye_pose_params=rotvec_to_rotmat(t('eyes_pose').reshape(1, 2, 3)), root_pose_params=rotvec_to_rotmat(t('rotation').reshape(1, 3)),
        static_offsets=None)[0, :5023]
fl = FlameLite('/work/assets/flame_plain.npz')
vb = fl(shape=t('shape').reshape(1, -1), expr=t('expr'), rot=t('rotation'), jaw=t('jaw_pose'), neck=t('neck_pose'),
        eyes=t('eyes_pose').reshape(1, 6))[0]
d = (va - vb).norm(dim=-1)
print(json.dumps({'flame_lite_vs_rgbavatar_max_mm': round(float(d.max()) * 1000, 4), 'mean_mm': round(float(d.mean()) * 1000, 4)}))
"""
    r = subprocess.run([sys.executable, "-c", chk], capture_output=True, text=True, cwd="/opt/RGBAvatar")
    info["flame_check"] = r.stdout.strip()[-400:] or r.stderr[-1500:]
    info["spend"] = m.done()
    return info


@app.function(image=light, volumes=LV, cpu=2, memory=8192, timeout=1800)
def prefetch_light() -> dict:
    """MMS_FA weights into /work/torch once (the lrw containers then only read them)."""
    m = Meter("prefetch", 2, 8)
    import torchaudio

    torchaudio.pipelines.MMS_FA.get_model(with_star=True)
    work.commit()
    return m.done({"mms_fa": "cached"})


# ================================================================================================ lrw
@app.function(image=light, volumes=LV, cpu=8, memory=16384, timeout=3600, retries=1)
def lrw_shard(shard: str, limit: int = 0, tag: str = "fit") -> dict:
    _paths()
    import lrw_fit

    m = Meter(f"lrw {shard}", 8, 16)
    out = Path(f"/work/lrw/{tag}")
    out.mkdir(parents=True, exist_ok=True)
    info = lrw_fit.process_shard(f"/data/datasets/lrwar/shards/{shard}.tar", str(out / f"{shard}.npz"),
                                 "/work/assets/flame_plain.npz", "/opt/v2/words.json", limit=limit, procs=8)
    work.commit()
    return m.done(info)


# ================================================================================================ S2V
@app.function(image=s2v_image, volumes={"/work": work}, cpu=4, memory=32768, timeout=3 * 3600)
def s2v_fetch() -> dict:
    from huggingface_hub import snapshot_download

    m = Meter("s2v_fetch", 4, 32)
    info = {}
    t = time.time()
    p = snapshot_download(S2V_REPO, local_dir="/work/wan/Wan2.2-S2V-14B")
    info["download_s"] = round(time.time() - t, 1)
    files = sorted(Path(p).rglob("*"))
    info["size_gb"] = round(sum(f.stat().st_size for f in files if f.is_file()) / 1e9, 2)
    info["top"] = sorted({str(f.relative_to(p)).split("/")[0] for f in files})
    work.commit()
    try:
        import flash_attn  # noqa: F401
        import wan  # noqa: F401
        from wan.configs import WAN_CONFIGS

        info["import"] = "ok"
        info["s2v_cfg"] = {k: str(v) for k, v in WAN_CONFIGS["s2v-14B"].items()
                           if k in ("sample_fps", "sample_steps", "sample_shift", "sample_guide_scale", "wav2vec")}
    except Exception as e:  # noqa: BLE001
        info["import"] = repr(e)[:800]
    return m.done(info)


# ================================================================================================ model
@app.function(image=light, volumes=LV, cpu=8, memory=32768, timeout=3600)
def mouth_model_fn(tiny: int = 0) -> dict:
    _paths()
    import mouth_model as MM

    m = Meter("model", 8, 32)
    fit_dir = "/work/lrw/fit_tiny" if tiny else "/work/lrw/fit"
    Path("/work/mouth").mkdir(parents=True, exist_ok=True)
    out = "/work/mouth/mouth_model_tiny.npz" if tiny else "/work/mouth/mouth_model.npz"
    info, per, fl = MM.train(fit_dir, "/work/assets/flame_plain.npz", out, epochs=3 if tiny else 25)
    png = "/tmp/mouth_per_phoneme.png"
    info["per_phoneme_mm"] = MM.charts(fl, per, png)
    work.commit()
    files = {"mouth_model.npz": Path(out).read_bytes()}
    if Path(png).exists():
        files["mouth_per_phoneme.png"] = Path(png).read_bytes()
    return {"files": files, **m.done(info)}


# ================================================================================================ drive
def _teacher_paths(t, run="full1"):
    root = Path(f"/head/data/{run}/{t}")
    meta = json.loads((root / "meta.json").read_text())
    a, _ = meta["clips"]["idle"]
    return {"data": str(root / "export"), "seq": str(root / "seq"), "model": f"/head/models/{run}/{t}/rgbavatar",
            "ref": a + 6}


@app.function(image=heavy, gpu="L40S", volumes=HV, cpu=8, memory=32768, timeout=3600, scaledown_window=2)
def drive_fn(t: str, inputs: dict, variants: list, mouth: str = "/work/mouth/mouth_model.npz",
             paths: dict = None, tag: str = "v4", v2: bool = False, stem_in: str = "arv",
             extra: list = None, gate: bool = True) -> dict:
    import subprocess

    _paths()
    import head_driver

    m = Meter(f"drive {t}", 8, 32, "L40S")
    head_driver.link_assets()
    if v2:
        root = _untar(t)
        meta = json.loads((root / "meta.json").read_text())
        ref = meta["clips"]["idle"][0] + 6 if "idle" in meta["clips"] else 2
        tp = {"data": str(root / "export"), "seq": str(root / "seq"), "model": f"/work/models/v2/{t}/rgbavatar",
              "ref": ref}
    else:
        tp = paths or _teacher_paths(t)
    for k, b in inputs.items():
        Path("/tmp", k).write_bytes(b)
    ark = head_driver._find(Path("/cache/lam/model_zoo"), "flame_arkit_bs.npy")
    stem = f"/tmp/student_view_{t}_{tag}"
    cmd = [sys.executable, "/opt/enara/v2/render_v2.py", "--data", tp["data"], "--seq", tp["seq"], "--model",
           tp["model"], "--mouth", mouth, "--phonemes", f"/tmp/teacher_{t}_{stem_in}_phonemes.json", "--wav",
           f"/tmp/teacher_{t}_{stem_in}.wav", "--out", stem, "--ref", str(tp["ref"]), "--variants", json.dumps(variants),
           "--flame_plain", "/work/assets/flame_plain.npz", "--arkit_bs", str(ark), "--gate", str(int(v2 and gate)),
           "--teacher", t]
    if v2:
        cmd += ["--size", "0"]
    if mouth == "a2e":  # Audio2Expression (LAM) ARKit weights -> mouth displacement on LAM's ARKit-FLAME shapes
        import numpy as np

        w = head_driver.audio2exp(f"/tmp/teacher_{t}_{stem_in}.wav", f"/tmp/{t}_a2e.json")  # [T30, 52] at 30 fps
        T25 = int(len(w) / 30 * 25)
        tq = np.arange(T25) / 25
        w25 = np.stack([np.interp(tq, np.arange(len(w)) / 30, w[:, k]) for k in range(52)], 1)
        mouthch = [i for i, n in enumerate(head_driver.ARKIT) if n.startswith(("jaw", "mouth"))]
        fpz = np.load("/work/assets/flame_plain.npz")
        B = np.load(str(ark)).astype(np.float64)[:, :5023][:, fpz["mouth_vidx"]]  # [52, Mm, 3]
        G = np.einsum("tk,kvc->tvc", w25[:, mouthch], B[mouthch])
        np.savez(f"/tmp/teacher_{t}_{stem_in}_g.npz", G=G.astype(np.float32))
        mouth = "/work/mouth/mouth_model.npz"  # (unused for the mouth; keeps the CLI happy)
        cmd[cmd.index("--mouth") + 1] = mouth
        cmd += ["--g_npz", f"/tmp/teacher_{t}_{stem_in}_g.npz"]
    zf = Path(f"/tmp/teacher_{t}_{stem_in}_z.npz")
    if zf.exists():
        cmd += ["--z_npz", str(zf)]
    cmd += extra or []
    r = subprocess.run(cmd, cwd="/opt/RGBAvatar", capture_output=True, text=True)
    if r.returncode != 0:
        raise RuntimeError(r.stdout[-3000:] + r.stderr[-6000:])
    log = json.loads(r.stdout.strip().splitlines()[-1])
    files = {}
    for f in Path("/tmp").glob(f"student_view_{t}_{tag}_*"):
        if f.suffix in (".mp4", ".png") or f.name.endswith(("_flame30.npz", "_params.npz")):
            files[f.name] = f.read_bytes()
    return {"files": files, **m.done(log)}


@app.function(image=light, volumes=LV, cpu=8, memory=16384, timeout=3600)
def score_fn(videos: dict, save: str = "") -> dict:
    """Arabic lip-sync scorer (avatar-sync, fine-tuned SyncNet) on name -> mp4 bytes."""
    import tempfile

    _paths()
    import syncscore

    m = Meter("score", 8, 16)
    out = {}
    with tempfile.TemporaryDirectory() as td:
        for name, b in videos.items():
            p = Path(td) / name
            p.write_bytes(b)
            try:
                r = syncscore.score(str(p), "/sync/syncscore/ckpt/syncnet_ar.pt")
            except Exception as e:  # noqa: BLE001
                r = {"error": repr(e)[:300]}
            out[name] = {k: r.get(k) for k in ("conf_at0_seg", "conf_seg", "conf_at0", "confidence", "offset",
                                                "seg_offset_ok", "segments", "frames", "face_frac", "error")}
            print(name, json.dumps(out[name]), flush=True)
    if save:
        Path(save).parent.mkdir(parents=True, exist_ok=True)
        old = json.loads(Path(save).read_text()) if Path(save).exists() else {}
        Path(save).write_text(json.dumps({**old, **out}, indent=1))
        work.commit()
    return {"scores": out, **m.done()}


# ================================================================================================ S2V gen
S2V_PEOPLE = {
    "f": ("A woman with dark brown hair pulled back into a low bun, wearing a navy blazer over a cream top", "She",
          "her"),
    "m2": ("A man with short black hair, wearing a navy blazer over a cream T-shirt", "He", "his"),
}


def s2v_prompt(t):
    who, she, her = S2V_PEOPLE[t]
    return (f"{who}, is a teacher speaking Arabic to the camera, calm, clear and friendly. {she} articulates each "
            f"word clearly, lips and teeth clearly visible, natural blinks, small natural head movements, looking into "
            f"the lens. Close-up of the face, head and top of the shoulders, plain light grey background, soft even "
            f"studio lighting, fixed camera, sharp focus, natural detailed skin texture, photorealistic.")


@app.function(image=s2v_image, gpu="H100", volumes={"/work": work}, cpu=8, memory=98304, timeout=6 * 3600,
              scaledown_window=2)
def s2v_gen(t: str, portrait: bytes, crop: list, jobs: list, steps: int = 20, area: int = 704 * 1024,
            infer_frames: int = 80, guide: float = 4.5, max_repeat: int = 0) -> dict:
    """One teacher per container: model loaded once, then one call per audio clip. Writes each mp4 (with its
    audio) to /work/s2v/<t>/ as soon as it is done and returns them."""
    import io
    import subprocess

    import torch
    from PIL import Image

    sys.path.insert(0, "/opt/Wan2.2")
    import accelerate.utils.modeling as _am
    import safetensors.torch as _st

    _lf = _st.load_file

    def _load_file(fn, device="cpu", **kw):  # this safetensors rejects a torch.device object; pass "cuda:0"
        return _lf(fn, device=str(device) if isinstance(device, torch.device) else device, **kw)

    _am.safe_load_file = _load_file
    import wan
    from wan.configs import WAN_CONFIGS
    from wan.utils.utils import save_video

    m = Meter(f"s2v {t}", 8, 96, "H100")
    t0 = time.time()
    im = Image.open(io.BytesIO(portrait)).convert("RGB").crop(tuple(crop))
    sc = (area / (im.width * im.height)) ** 0.5  # S2V never upsamples the reference: do it here (Lanczos)
    if sc > 1:
        im = im.resize((int(im.width * sc), int(im.height * sc)), Image.LANCZOS)
    ref = f"/tmp/ref_{t}.png"
    im.save(ref)
    cfg = WAN_CONFIGS["s2v-14B"]
    pipe = wan.WanS2V(config=cfg, checkpoint_dir="/work/wan/Wan2.2-S2V-14B", device_id=0, rank=0,
                      convert_model_dtype=True)
    load_s = time.time() - t0
    print(f"loaded in {load_s:.0f}s; gpu mem {torch.cuda.memory_allocated() / 1e9:.1f} GB", flush=True)
    odir = Path(f"/work/s2v/{t}")
    odir.mkdir(parents=True, exist_ok=True)
    files, log = {}, {"load_s": round(load_s, 1), "crop": crop, "steps": steps, "area": area, "clips": {}}
    for j in jobs:
        name = j["name"]
        wav = f"/tmp/{name}.wav"
        Path(wav).write_bytes(j["wav"])
        tc = time.time()
        torch.cuda.reset_peak_memory_stats()
        video = pipe.generate(input_prompt=s2v_prompt(t), ref_image_path=ref, audio_path=wav, enable_tts=False,
                              tts_prompt_audio=None, tts_prompt_text=None, tts_text=None,
                              num_repeat=(max_repeat or None), pose_video=None, max_area=area,
                              infer_frames=infer_frames, shift=cfg.sample_shift, sample_solver="unipc",
                              sampling_steps=steps, guide_scale=guide, seed=int(j.get("seed", 1234)),
                              offload_model=False, init_first_frame=False)
        gen_s = time.time() - tc
        raw = f"/tmp/{name}_raw.mp4"
        save_video(tensor=video[None], save_file=raw, fps=cfg.sample_fps, nrow=1, normalize=True, value_range=(-1, 1))
        dst = odir / f"{name}.mp4"
        subprocess.run(["ffmpeg", "-v", "error", "-y", "-i", raw, "-i", wav, "-c:v", "libx264", "-crf", "14",
                        "-preset", "slow", "-pix_fmt", "yuv420p", "-c:a", "aac", "-b:a", "160k", "-shortest",
                        str(dst)], check=True)
        work.commit()
        files[f"{name}.mp4"] = dst.read_bytes()
        nfr, h, w = int(video.shape[1]), int(video.shape[2]), int(video.shape[3])
        log["clips"][name] = {"gen_s": round(gen_s, 1), "frames": nfr, "size": [w, h],
                              "video_s": round(nfr / cfg.sample_fps, 2),
                              "s_per_video_s": round(gen_s / max(1e-3, nfr / cfg.sample_fps), 1),
                              "peak_gb": round(torch.cuda.max_memory_allocated() / 1e9, 1)}
        print(name, json.dumps(log["clips"][name]), flush=True)
        del video
    return {"files": files, **m.done(log)}


# ================================================================================================ step 4
WAN_PORTRAIT_MAP = (134, 30, 704 / 580, 1280 / 1055)  # avatar-wan crop of the portrait, scaled to 704x1280


def _decode(path):
    import subprocess

    import numpy as np

    pr = subprocess.run(["ffprobe", "-v", "error", "-select_streams", "v:0", "-show_entries", "stream=width,height",
                         "-of", "json", str(path)], capture_output=True, text=True, check=True)
    st = json.loads(pr.stdout)["streams"][0]
    w, h = int(st["width"]), int(st["height"])
    raw = subprocess.run(["ffmpeg", "-v", "error", "-i", str(path), "-f", "rawvideo", "-pix_fmt", "rgb24", "-"],
                         capture_output=True, check=True).stdout
    return np.frombuffer(raw, np.uint8).reshape(-1, h, w, 3)


def _wan_to_canvas(fr, crop, size):
    """Wan frame (704x1280) -> the portrait box `crop` (same framing as the S2V clips), resized to size (w, h)."""
    import numpy as np
    from PIL import Image

    x0p, y0p, sx, sy = WAN_PORTRAIT_MAP
    x0, y0 = (crop[0] - x0p) * sx, (crop[1] - y0p) * sy
    x1, y1 = (crop[2] - x0p) * sx, (crop[3] - y0p) * sy
    H, W = fr.shape[:2]
    pad = 200
    big = np.pad(fr, ((pad, pad), (pad, pad), (0, 0)), mode="edge")
    box = (int(round(x0 + pad)), int(round(y0 + pad)), int(round(x1 + pad)), int(round(y1 + pad)))
    return np.asarray(Image.fromarray(big).crop(box).resize(size, Image.LANCZOS))


@app.function(image=heavy, gpu="L40S", volumes=HV, cpu=8, memory=65536, timeout=5 * 3600, scaledown_window=2)
def track2(t: str, s2v: list, wan: dict, hold_out: str, crop: list, vcfg: dict, run: str = "v2") -> dict:
    """Matte + VHAP on the filtered S2V clips (+ Wan coverage clips) at the S2V resolution, export, frame filter.
    Data stays on local disk while VHAP runs; the result is packed into one tar on /work."""
    import multiprocessing as mp_
    import subprocess

    import numpy as np
    from PIL import Image

    _paths()
    import head_driver
    import matte

    m = Meter(f"track2 {t}", 8, 64, "L40S")
    head_driver.link_assets()
    root = Path(f"/tmp/{run}/{t}")
    seq = root / "seq"
    (seq / "images").mkdir(parents=True, exist_ok=True)
    (seq / "alpha_maps").mkdir(exist_ok=True)
    clips, i, size = {}, 0, None
    order = [(n, "s2v") for n in s2v] + [(n, "wan") for n in wan]
    for n, kind in order:
        if kind == "s2v":
            fr = _decode(f"/work/s2v/{t}/{n}.mp4")
            size = size or (fr.shape[2], fr.shape[1])
            if (fr.shape[2], fr.shape[1]) != size:
                fr = np.stack([np.asarray(Image.fromarray(x).resize(size, Image.LANCZOS)) for x in fr])
        else:
            p = Path(f"/tmp/wan_{n}.mp4")
            p.write_bytes(wan[n])
            fr = _decode(p)
            fr = np.stack([_wan_to_canvas(x, crop, size) for x in fr])
        bg = matte.fit_background(fr[::10])
        for k in range(len(fr)):
            a = matte.matte(fr[k], bg)
            Image.fromarray(fr[k]).save(seq / "images" / f"{i + k:06d}.jpg", quality=96)
            Image.fromarray((a * 255).round().astype(np.uint8)).save(seq / "alpha_maps" / f"{i + k:06d}.jpg", quality=98)
        clips[n] = [i, i + len(fr)]
        i += len(fr)
        if kind == "s2v" and "bg" not in clips:
            np.save(seq / "bg.npy", np.clip(bg, 0, 255).astype(np.uint8))
            clips["bg"] = [0, 0]
    clips.pop("bg", None)
    # whole batches only (v1's last partial batch was mis-tracked): trim the tail of the last clip
    bsz = int(vcfg.get("batch_size", 16))
    keep_n = (i // bsz) * bsz
    for k in range(keep_n, i):
        (seq / "images" / f"{k:06d}.jpg").unlink()
        (seq / "alpha_maps" / f"{k:06d}.jpg").unlink()
    last = list(clips)[-1]
    clips[last][1] = min(clips[last][1], keep_n)
    meta = {"clips": clips, "frames": keep_n, "size": list(size), "fps": {n: (16 if n in s2v else 24) for n in clips}}
    (root / "meta.json").write_text(json.dumps(meta))
    log = {"prep_s": round(m.done()["s"], 1), "frames": keep_n, "size": list(size), "clips": len(clips)}
    print(json.dumps(log), flush=True)
    out_dir = root / "track"
    cmd = [sys.executable, "vhap/track.py", "--data.root_folder", str(root), "--data.sequence", "seq",
           "--exp.output_folder", str(out_dir), "--data.landmark_source", "face-alignment",
           "--data.landmark_detector_njobs", str(vcfg.get("lmk_jobs", 4)),
           "--pipeline.lmk_global_tracking.num_epochs", str(vcfg.get("lmk_epochs", 20)),
           "--pipeline.rgb_global_tracking.num_epochs", str(vcfg.get("rgb_epochs", 20)),
           "--batch_size", str(bsz)]
    tt = time.time()
    head_driver._run(cmd, cwd="/opt/VHAP", tail=6000)
    log["vhap_s"] = round(time.time() - tt, 1)
    export = root / "export"
    head_driver._run([sys.executable, "vhap/export_as_nerf_dataset.py", "--src_folder", str(out_dir), "--tgt_folder",
                      str(export), "--background-color", "white"], cwd="/opt/VHAP")
    log["split"] = head_driver.split(export, meta, hold_out)
    r = subprocess.run([sys.executable, "/opt/enara/v2/train_v2.py", "filter", "--data", str(export), "--meta",
                        str(root / "meta.json"), "--flame_plain", "/work/assets/flame_plain.npz"],
                       cwd="/opt/RGBAvatar", capture_output=True, text=True)
    if r.returncode:
        raise RuntimeError(r.stdout[-2000:] + r.stderr[-4000:])
    log["filter"] = json.loads(r.stdout.strip().splitlines()[-1])
    files = {}
    picks = []
    for n, (a_, b_) in clips.items():
        picks += [a_ + (b_ - a_) // 3]
    picks = picks[:8]
    for k in range(0, len(picks), 4):
        pth = f"/tmp/overlay2_{t}_{k // 4}.png"
        head_driver._run([sys.executable, "/opt/enara/rgba_tool.py", "overlay", "--data", str(export), "--seq",
                          str(seq), "--frames", ",".join(map(str, picks[k:k + 4])), "--out", pth], cwd="/opt/RGBAvatar")
        files[f"tracking2_overlay_{t}_{k // 4}.png"] = Path(pth).read_bytes()
    dst = Path(f"/work/v2data/{t}")
    dst.mkdir(parents=True, exist_ok=True)
    subprocess.run(["tar", "cf", str(dst / "data.tar"), "-C", str(root), "export", "seq", "meta.json"], check=True)
    (dst / "meta.json").write_text(json.dumps(meta))
    work.commit()
    return {"files": files, **m.done(log)}


def _untar(t):
    import subprocess

    root = Path(f"/tmp/v2/{t}")
    if not (root / "export").exists():
        root.mkdir(parents=True, exist_ok=True)
        subprocess.run(["tar", "xf", f"/work/v2data/{t}/data.tar", "-C", str(root)], check=True)
    return root


@app.function(image=heavy, gpu="L40S", volumes=HV, cpu=8, memory=65536, timeout=4 * 3600, scaledown_window=2)
def train2(t: str, rcfg: dict, hold_out: str, run: str = "v2") -> dict:
    import subprocess

    _paths()
    import head_driver

    m = Meter(f"train2 {t}", 8, 64, "L40S")
    head_driver.link_assets()
    root = _untar(t)
    mdir = Path(f"/work/models/{run}/{t}/rgbavatar")
    mdir.mkdir(parents=True, exist_ok=True)
    Path("/tmp/cfg2.json").write_text(json.dumps(rcfg))
    out = head_driver._run([sys.executable, "/opt/enara/v2/train_v2.py", "train", "--data", str(root / "export"),
                            "--cfg", "/tmp/cfg2.json", "--out", str(mdir), "--flame_plain",
                            "/work/assets/flame_plain.npz"], cwd="/opt/RGBAvatar", tail=6000)
    log = {"train": head_driver._last_json(out)}
    work.commit()
    stem = f"/tmp/{t}_heldout2_{hold_out}"
    r = subprocess.run([sys.executable, "/opt/enara/v2/train_v2.py", "test", "--data", str(root / "export"), "--seq",
                        str(root / "seq"), "--models", str(mdir), "--labels", "RGBAvatar v2", "--out", stem,
                        "--fps", "16", "--flame_plain", "/work/assets/flame_plain.npz", "--gate",
                        str(int(rcfg["train"]["recon"].get("teeth_gate", True)))], cwd="/opt/RGBAvatar",
                       capture_output=True, text=True)
    if r.returncode:
        raise RuntimeError(r.stdout[-2000:] + r.stderr[-4000:])
    log["heldout"] = json.loads(r.stdout.strip().splitlines()[-1])
    files = {f"heldout2_{t}.mp4": Path(stem + ".mp4").read_bytes(),
             f"heldout2_{t}_sheet.png": Path(stem + "_sheet.png").read_bytes()}
    return {"files": files, **m.done(log)}


@app.function(image=light, volumes=LV, cpu=8, memory=16384, timeout=3600)
def teacher_mouth(t: str, timed: dict, hold_out: str) -> dict:
    """Each teacher's own phoneme -> mouth model: the LRW-AR MLP fine-tuned on the teacher's phoneme-timed tracked
    S2V frames (timed: clip name -> phoneme list from the TTS)."""
    import subprocess

    import numpy as np

    _paths()
    import mouth_model as MM
    from flame_lite import FlameLite

    m = Meter(f"teacher_mouth {t}", 8, 16)
    root = Path(f"/tmp/v2/{t}")
    root.mkdir(parents=True, exist_ok=True)
    subprocess.run(["tar", "xf", f"/work/v2data/{t}/data.tar", "-C", str(root), "export/flame_param", "meta.json"],
                   check=True)
    meta = json.loads((root / "meta.json").read_text())
    fl = FlameLite("/work/assets/flame_plain.npz")
    base = np.load("/work/mouth/mouth_model.npz")
    syn = Path(f"/work/s2v/{t}/sync.json")
    offs = {k.replace(".mp4", ""): v.get("offset_applied", 0) for k, v in
            (json.loads(syn.read_text()).items() if syn.exists() else [])}
    # the S2V mouth leads/lags its audio by the measured offset: move the labels onto the video's clock
    timed = {n: [[p[0], p[1] - offs.get(n, 0) / 25.0, p[2] - offs.get(n, 0) / 25.0] for p in ph]
             for n, ph in timed.items()}
    clips = []
    names = [n for n in meta["clips"] if n in timed]
    fdir = root / "export" / "flame_param"
    files = sorted(fdir.glob("*.npz"))
    for n in names:
        a, b = meta["clips"][n]
        ex, jw = [], []
        for k in range(a, b):
            f = fdir / f"{k:05d}.npz"
            if not f.exists():
                break
            d = np.load(f)
            ex.append(d["expr"].reshape(-1)[:100])
            jw.append(d["jaw_pose"].reshape(-1)[:3])
        if len(ex) > 20:
            clips.append({"name": n, "expr": np.stack(ex), "jaw": np.stack(jw), "timed": timed[n]})
    Z, L, C = MM.teacher_targets(fl, base["P"], base["mu"], clips, 16, base["mouth_vidx"])
    hold = next((k for k, c in enumerate(clips) if c["name"] == hold_out), len(clips) - 1)
    out = f"/work/mouth/mouth_model_{t}.npz"
    info = MM.finetune("/work/mouth/mouth_model.npz", out, Z, L, C, hold)
    info["clips"] = len(clips)
    info["flame_param_files"] = len(files)
    work.commit()
    return m.done(info)


@app.function(image=light, volumes=LV, cpu=1, memory=2048, timeout=600)
def s2v_select(t: str, min_conf: float, max_off: int) -> dict:
    sc = json.loads(Path(f"/work/s2v/{t}/scores.json").read_text())
    syn = Path(f"/work/s2v/{t}/sync.json")
    if syn.exists():  # after the per-clip offset correction
        sc = json.loads(syn.read_text())
    rows = {k.replace(".mp4", ""): v for k, v in sc.items() if k.startswith(f"teacher_{t}_s2v_")}
    keep = sorted(k for k, v in rows.items() if v.get("conf_at0_seg") is not None and v["conf_at0_seg"] >= min_conf
                  and v.get("offset") is not None and abs(v["offset"]) <= max_off)
    return {"keep": keep, "rows": rows}


@app.function(image=light, volumes=LV, cpu=4, memory=8192, timeout=1800)
def demo_align(t: str, wav: bytes, script: dict) -> dict:
    """Exact phoneme times on the motion demo's own audio (the shared clock): per script line, our g2p phonemes are
    force-aligned (MMS_FA, wildcards at the edges) inside a window around the line's estimated word times."""
    import io

    import numpy as np
    import soundfile as sf

    _paths()
    import lrw_fit
    from visemes import transcribe

    m = Meter(f"demo_align {t}", 4, 8)
    w, sr = sf.read(io.BytesIO(wav), dtype="float32")
    w = w if w.ndim == 1 else w.mean(1)
    assert sr == 16000, sr
    dur = len(w) / sr
    lines = {}
    for x in script["words"]:
        lines.setdefault(x["line"], []).append(x)
    keys = sorted(lines)
    al = lrw_fit.Aligner()
    timed, info = [], []
    bounds = [(min(x["t0"] for x in lines[k]), max(x["t1"] for x in lines[k])) for k in keys]
    for i, k in enumerate(keys):
        text = " ".join(x["w"] for x in lines[k])
        phs = [p for p in transcribe(text) if p.kind != "P"]
        lo = max(0.0, bounds[i][0] - 0.6, bounds[i - 1][1] + 0.05 if i else 0.0)
        hi = min(dur, bounds[i][1] + 0.6, bounds[i + 1][0] - 0.05 if i + 1 < len(keys) else dur)
        spans, inf = al.align(w[int(lo * sr):int(hi * sr)], phs)
        if spans is None:  # fall back to the estimated word span, spread evenly
            n = len(phs)
            spans = [[bounds[i][0] + (bounds[i][1] - bounds[i][0]) * j / n,
                      bounds[i][0] + (bounds[i][1] - bounds[i][0]) * (j + 1) / n, 0.0] for j in range(n)]
            lo = 0.0
            inf = {"fallback": True}
        sp = [[s_[0] + lo, s_[1] + lo] for s_ in spans]
        if timed:
            timed.append(["_", timed[-1][2], sp[0][0]])
        for p, s_ in zip(phs, sp):
            timed.append([p.sym + ("ː" if p.gem else "") + ("ˤ" if p.emph and p.kind == "V" else ""),
                          round(s_[0], 3), round(s_[1], 3)])
        info.append({"line": k, "text": text, "est": [round(b, 2) for b in bounds[i]],
                     "aligned": [round(sp[0][0], 3), round(sp[-1][1], 3)],
                     "score": round(inf.get("score", 0.0), 3) if isinstance(inf, dict) else None})
    out = {"texts": [i_["text"] for i_ in info], "audio_s": round(dur, 3), "timed": timed, "lines": info,
           "clock": "the motion demo wav (demo_<t>.wav), t in seconds from its start"}
    return m.done({"phonemes": out})


@app.function(image=light, volumes=LV, cpu=8, memory=16384, timeout=3600)
def s2v_sync(t: str, max_shift: int = 8) -> dict:
    """S2V clips lead or lag their audio by a few frames (the bench clip: +5 = the audio 200 ms after the mouth).
    Per clip: the scorer's best offset; a copy with the audio moved by it is scored again (conf at offset 0 then
    measures the sync itself). The offset is stored so that the phoneme labels of the tracked frames get the same
    correction."""
    import subprocess
    import tempfile

    _paths()
    import syncscore

    m = Meter(f"s2v_sync {t}", 8, 16)
    sc = json.loads(Path(f"/work/s2v/{t}/scores.json").read_text())
    out = {}
    with tempfile.TemporaryDirectory() as td:
        for name, r in sorted(sc.items()):
            if r.get("offset") is None:
                continue
            off = int(r["offset"])
            src = Path(f"/work/s2v/{t}/{name}")
            if off == 0 or abs(off) > max_shift:
                out[name] = {"offset_applied": 0, **{k: r.get(k) for k in ("conf_at0_seg", "conf_seg", "offset")}}
                continue
            dst = Path(td) / name
            sh = f"{abs(off) / 25.0:.3f}"
            if off > 0:  # audio later than the mouth: take the audio from `sh` s in (advance it)
                cmd = ["ffmpeg", "-v", "error", "-y", "-i", str(src), "-ss", sh, "-i", str(src), "-map", "0:v",
                       "-map", "1:a", "-c:v", "copy", "-c:a", "aac", "-shortest", str(dst)]
            else:  # audio earlier than the mouth: delay it
                cmd = ["ffmpeg", "-v", "error", "-y", "-i", str(src), "-itsoffset", sh, "-i", str(src), "-map", "0:v",
                       "-map", "1:a", "-c:v", "copy", "-c:a", "aac", "-shortest", str(dst)]
            subprocess.run(cmd, check=True)
            r2 = syncscore.score(str(dst), "/sync/syncscore/ckpt/syncnet_ar.pt")
            out[name] = {"offset_applied": off, "before": {k: r.get(k) for k in ("conf_at0_seg", "offset")},
                         **{k: r2.get(k) for k in ("conf_at0_seg", "conf_seg", "conf_at0", "offset", "seg_offset_ok")}}
            print(name, json.dumps(out[name]), flush=True)
    Path(f"/work/s2v/{t}/sync.json").write_text(json.dumps(out, indent=1))
    work.commit()
    return m.done({"sync": out})


@app.function(image=light, volumes=LV, cpu=8, memory=32768, timeout=3600)
def audio_model_fn(tts: dict, teachers: list) -> dict:
    """FLAME fits of the S2V clips (MediaPipe + the LRW-AR fitter), then the audio + phoneme mouth model."""
    import io
    import multiprocessing as mp_

    import numpy as np
    import soundfile as sf

    _paths()
    import lrw_fit
    import mouth_model as MM
    import teacher_audio as TA
    from flame_lite import FlameLite

    m = Meter("audio_model", 8, 32)
    fl = FlameLite("/work/assets/flame_plain.npz")
    base = np.load("/work/mouth/mouth_model.npz")
    e = fl.extra
    emb = {"faces": fl.faces.numpy()[e["mp_face_idx"]], "bary": e["mp_bary"].astype(np.float32),
           "is_lip": e["mp_is_lip"].astype(bool)}
    mp_idx = e["mp_lmk_idx"].astype(np.int64)
    clips, info = [], {"fit": {}}
    for t in teachers:
        syn = Path(f"/work/s2v/{t}/sync.json")
        offs = {k.replace(".mp4", ""): v.get("offset_applied", 0) for k, v in
                (json.loads(syn.read_text()).items() if syn.exists() else [])}
        names = sorted(p.stem for p in Path(f"/work/s2v/{t}").glob(f"teacher_{t}_s2v_*.mp4"))
        names = [n for n in names if f"{n}.wav" in tts]
        if not names:
            info["fit"][t] = "no S2V clips"
            continue
        with mp_.get_context("fork").Pool(8) as pool:
            lms = pool.map(lrw_fit._lmk_worker, [(n, Path(f"/work/s2v/{t}/{n}.mp4").read_bytes()) for n in names])
        lms = dict(lms)
        Ls, clip_of = [], []
        for ci, n in enumerate(names):
            Ls.append(lms[n][:, mp_idx, :2])
            clip_of += [ci] * len(lms[n])
        fit, hist = lrw_fit.fit_flame(fl, np.concatenate(Ls).astype(np.float32), np.array(clip_of), len(names), emb,
                                      log=lambda *_: None)
        info["fit"][t] = {"clips": len(names), "frames": int(len(clip_of)),
                          "lip_res_px_median": round(float(np.median(fit["lip_res_px"])), 3), "offsets": offs}
        co = np.array(clip_of)
        for ci, n in enumerate(names):
            mk = co == ci
            timed = json.loads(tts[f"{n}_phonemes.json"])["timed"]
            off = offs.get(n, 0)
            Z, L, _ = MM.teacher_targets(fl, base["P"], base["mu"], [{"expr": fit["expr"][mk], "jaw": fit["jaw"][mk],
                                                                      "timed": [[p[0], p[1] - off / 25, p[2] - off / 25]
                                                                                for p in timed]}], 16, base["mouth_vidx"])
            wav, sr = sf.read(io.BytesIO(tts[f"{n}.wav"]), dtype="float32")
            mel = TA.mel_frames(wav, len(Z), offset_frames=off)
            clips.append({"teacher": t, "name": n, "z": Z.astype(np.float32), "lab": L, "mel": mel,
                          "hold": n == names[-1], "timed": [[p[0], p[1] - off / 25, p[2] - off / 25] for p in timed]})
    out = "/work/mouth/audio_model.npz"
    info["model"] = TA.train(clips, "/work/mouth/mouth_model.npz", out)
    work.commit()
    return m.done(info)


@app.function(image=heavy, volumes=HV, cpu=4, memory=16384, timeout=1800)
def final_fn(t: str, hold_out: str) -> dict:
    """One folder per teacher for the assembly step: model, tracked space, rest frame, camera, mouth models, code."""
    import shutil
    import subprocess

    import numpy as np

    _paths()
    import rgba_tool as RT

    m = Meter(f"final {t}", 4, 16)
    root = _untar(t)
    meta = json.loads((root / "meta.json").read_text())
    dst = Path(f"/work/final/{t}")
    if dst.exists():
        shutil.rmtree(dst)
    (dst / "code").mkdir(parents=True)
    shutil.copytree(f"/work/models/v2/{t}/rgbavatar", dst / "rgbavatar")
    js = json.loads((root / "export" / "transforms_train.json").read_text())
    p = RT.load_params(root / "export", js["frames"])
    np.savez(dst / "tracked.npz", **{k: v for k, v in p.items() if v is not None})
    ref = meta["clips"]["idle"][0] + 6 if "idle" in meta["clips"] else 2
    full = json.loads((root / "export" / "transforms.json").read_text())
    fr = [f for f in full["frames"] if f["timestep_index"] == ref][0]
    rp = RT.load_params(root / "export", [fr])
    np.savez(dst / "ref.npz", ref_index=np.int64(ref), **{k: v for k, v in rp.items() if v is not None})
    (dst / "camera.json").write_text(json.dumps({k: v for k, v in full.items() if k != "frames"} |
                                                {"frame0": full["frames"][0]}, indent=1))
    for f in ("/work/mouth/audio_model.npz", "/work/mouth/mouth_model.npz", "/work/assets/flame_plain.npz"):
        if Path(f).exists():
            shutil.copy(f, dst / Path(f).name)
    for f in ("/opt/enara/rgba_tool.py", "/opt/enara/head_driver.py", "/opt/enara/matte.py"):
        shutil.copy(f, dst / "code")
    shutil.copytree("/opt/enara/v2", dst / "code" / "v2", ignore=shutil.ignore_patterns("inputs", "__pycache__"))
    shutil.copytree("/opt/enara/visemes", dst / "code" / "visemes", ignore=shutil.ignore_patterns("__pycache__"))
    # plate + background for compositing previews
    subprocess.run(["tar", "cf", str(dst / "plate.tar"), "-C", str(root), f"seq/images/{ref:06d}.jpg",
                    f"seq/alpha_maps/{ref:06d}.jpg", "seq/bg.npy", f"export/fg_masks/{ref:05d}_00.png"], check=False)
    subprocess.run(["tar", "cf", f"/work/final/{t}.tar", "-C", "/work/final", t], check=True)
    work.commit()
    files = sorted(str(q.relative_to(dst)) for q in dst.rglob("*") if q.is_file())
    return m.done({"folder": str(dst), "files": len(files), "tar_mb": round(Path(f"/work/final/{t}.tar").stat().st_size / 1e6, 1),
                   "list": [f for f in files if not f.startswith("code/")]})


@app.function(image=light, volumes=LV, cpu=4, memory=8192, timeout=1200)
def audio_z_fn(t: str, wav: bytes, phonemes: dict, mouth: str) -> bytes:
    """Mouth trajectory z from the audio + phoneme model (CPU image), as an npz for the renderer."""
    import io

    import numpy as np
    import soundfile as sf

    _paths()
    from mouth_model import rest_blend
    from teacher_audio import AudioMouthModel

    mm = AudioMouthModel(mouth, t)
    w, sr = sf.read(io.BytesIO(wav), dtype="float32")
    w = w if w.ndim == 1 else w.mean(1)
    if sr != 16000:
        import librosa

        w = librosa.resample(w, orig_sr=sr, target_sr=16000)
    T = int(np.ceil(phonemes["audio_s"] * 25))
    z, lab = mm.predict_z(w, phonemes["timed"], T)
    z = rest_blend(z, mm.z_rest, phonemes["timed"], T)
    buf = io.BytesIO()
    np.savez(buf, z=z.astype(np.float32), lab=lab)
    return buf.getvalue()


def _with_z(t, files, stem, mouth):
    """For the audio model: compute z on the CPU image and add it to the renderer's inputs."""
    if "audio_model" in mouth:
        ph = json.loads(files[f"teacher_{t}_{stem}_phonemes.json"])
        files[f"teacher_{t}_{stem}_z.npz"] = audio_z_fn.remote(t, files[f"teacher_{t}_{stem}.wav"], ph, mouth)
    return files


@app.function(image=light, volumes=LV, cpu=8, memory=65536, timeout=3 * 3600)
def audio_big_fn(tts: dict, teachers: list, shards: list) -> dict:
    """Audio(+phoneme) mouth model pre-trained on LRW-AR (audio of every frame), fine-tuned on the S2V clips."""
    import io

    import numpy as np
    import soundfile as sf

    _paths()
    import lrw_fit
    import mouth_model as MM
    import teacher_audio as TA
    from flame_lite import FlameLite

    m = Meter("audio_big", 8, 64)
    fl = FlameLite("/work/assets/flame_plain.npz")
    base = np.load("/work/mouth/mouth_model.npz")
    lag = int(base["label_lag"]) if "label_lag" in base.files else 0
    lrw = []
    for sh in shards:
        f = Path(f"/work/lrw/fit/{sh}.npz")
        if not f.exists():
            continue
        d = np.load(f)
        rows = json.loads(str(d["rows"]))
        _, clips = lrw_fit.read_shard(f"/data/datasets/lrwar/shards/{sh}.tar")
        for r in rows:
            a, n = r["f0"], r["n"]
            G = MM.mouth_geometry(fl, d["expr"][a:a + n], d["jaw"][a:a + n], base["mouth_vidx"])
            z = (G - base["mu"]) @ base["P"].T
            w, sr = sf.read(io.BytesIO(clips[r["key"]]["wav"]), dtype="float32")
            w = w if w.ndim == 1 else w.mean(1)
            lab = MM.frame_labels(r["phonemes"], n)
            if lag:
                o = np.full_like(lab, MM.UNK)
                o[max(0, lag):n + min(0, lag)] = lab[max(0, -lag):n - max(0, lag)]
                lab = o
            lrw.append({"z": z.astype(np.float32), "lab": lab, "mel": TA.mel_frames(w, n), "split": r["split"]})
    print(f"LRW-AR clips {len(lrw)}", flush=True)
    s2v, info = _s2v_clips(tts, teachers, fl, base)
    info["model"] = TA.train_big(lrw, s2v, "/work/mouth/mouth_model.npz", "/work/mouth/audio_model.npz")
    work.commit()
    return m.done(info)


def _s2v_clips(tts, teachers, fl, base):
    import io
    import multiprocessing as mp_

    import numpy as np
    import soundfile as sf

    import lrw_fit
    import mouth_model as MM
    import teacher_audio as TA

    e = fl.extra
    emb = {"faces": fl.faces.numpy()[e["mp_face_idx"]], "bary": e["mp_bary"].astype(np.float32),
           "is_lip": e["mp_is_lip"].astype(bool)}
    mp_idx = e["mp_lmk_idx"].astype(np.int64)
    clips, info = [], {"fit": {}}
    for t in teachers:
        syn = Path(f"/work/s2v/{t}/sync.json")
        offs = {k.replace(".mp4", ""): v.get("offset_applied", 0) for k, v in
                (json.loads(syn.read_text()).items() if syn.exists() else [])}
        names = sorted(p.stem for p in Path(f"/work/s2v/{t}").glob(f"teacher_{t}_s2v_*.mp4"))
        names = [n for n in names if f"{n}.wav" in tts]
        if not names:
            continue
        with mp_.get_context("fork").Pool(8) as pool:
            lms = dict(pool.map(lrw_fit._lmk_worker, [(n, Path(f"/work/s2v/{t}/{n}.mp4").read_bytes()) for n in names]))
        Ls, clip_of = [], []
        for ci, n in enumerate(names):
            Ls.append(lms[n][:, mp_idx, :2])
            clip_of += [ci] * len(lms[n])
        fit, _ = lrw_fit.fit_flame(fl, np.concatenate(Ls).astype(np.float32), np.array(clip_of), len(names), emb,
                                   log=lambda *_: None)
        info["fit"][t] = {"clips": len(names), "frames": int(len(clip_of))}
        co = np.array(clip_of)
        for ci, n in enumerate(names):
            mk = co == ci
            off = offs.get(n, 0)
            timed = [[p[0], p[1] - off / 25, p[2] - off / 25] for p in json.loads(tts[f"{n}_phonemes.json"])["timed"]]
            Z, L, _ = MM.teacher_targets(fl, base["P"], base["mu"], [{"expr": fit["expr"][mk], "jaw": fit["jaw"][mk],
                                                                      "timed": timed}], 16, base["mouth_vidx"])
            wav, sr = sf.read(io.BytesIO(tts[f"{n}.wav"]), dtype="float32")
            clips.append({"teacher": t, "name": n, "z": Z.astype(np.float32), "lab": L,
                          "mel": TA.mel_frames(wav, len(Z), offset_frames=off), "hold": n == names[-1],
                          "timed": timed})
    return clips, info


# ================================================================================================ entry
@app.local_entrypoint()
def main(stage: str = "probe", tiny: int = 0, cfg: str = "avatar-head/v2/run.json", out: str = "out/v2",
         inputs: str = ""):
    conf = json.loads(Path(cfg).read_text())
    dst = Path(out)
    dst.mkdir(parents=True, exist_ok=True)
    t0 = time.time()
    if stage == "probe":
        res = probe.remote()
    elif stage == "assets":
        res = {"assets": assets.remote(), "prefetch": prefetch_light.remote()}
    elif stage == "lrw":
        ids = conf["lrw"]["shards"] if not tiny else [0, 10]
        shards = [f"lrwar-{i:04d}" for i in ids]
        lim = tiny or 0
        tag = "fit_tiny" if tiny else "fit"
        rows = list(lrw_shard.map(shards, kwargs={"limit": lim, "tag": tag}, return_exceptions=True))
        res = {"shards": [r if isinstance(r, dict) else {"error": repr(r)[:600]} for r in rows]}
        res["usd"] = round(sum(r.get("usd", 0) for r in res["shards"]), 3)
    elif stage == "s2v_fetch":
        res = s2v_fetch.remote()
    elif stage == "model":
        res = mouth_model_fn.remote(tiny)
    elif stage == "drive":
        ins = Path(inputs)
        variants = conf["drive"]["variants"]
        calls = []
        for t in conf["teachers"]:
            files = {p.name: p.read_bytes() for p in ins.glob(f"teacher_{t}_arv*") if p.is_file()}
            mouth = "/work/mouth/mouth_model_tiny.npz" if tiny else conf["drive"].get("mouth", "/work/mouth/mouth_model.npz")
            files = _with_z(t, files, "arv", mouth)
            calls.append(drive_fn.spawn(t, files, variants[:1] if tiny else variants, mouth=mouth,
                                        tag=conf["drive"].get("tag", "v4") + ("_tiny" if tiny else "")))
        res = {"teachers": {}}
        vids = {}
        for t, c in zip(conf["teachers"], calls):
            r = c.get()
            vids.update({k: v for k, v in r["files"].items() if k.endswith(".mp4")})
            res["teachers"][t] = r
        sc = score_fn.remote(vids)
        res["scores"] = sc["scores"]
        res["score_spend"] = {"usd": sc["usd"], "s": sc["s"]}
    elif stage == "score":
        vids = {p.name: p.read_bytes() for p in Path(inputs).glob("*.mp4")}
        res = score_fn.remote(vids)
    elif stage in ("s2v_bench", "s2v"):
        sc = conf["s2v"]
        ins = Path(inputs)
        calls = []
        for t in conf["teachers"]:
            stems = sorted(p.stem for p in ins.glob(f"teacher_{t}_s2v_*.wav"))
            if stage == "s2v_bench":
                stems = stems[:1]
            else:
                stems = [x for x in stems if not any(x.endswith(k) for k in sc.get("skip", []))][: sc.get("max_clips", 99)]
            jobs = [{"name": x, "wav": (ins / f"{x}.wav").read_bytes(), "seed": 100 + k} for k, x in enumerate(stems)]
            portrait = (HERE / "inputs" / f"teacher_{t}_portrait.jpg").read_bytes()
            parts = 1 if stage == "s2v_bench" else sc.get("parts", 1)
            for pi in range(parts):
                calls.append(s2v_gen.spawn(t, portrait, sc["crop"][t], jobs[pi::parts], steps=sc["steps"],
                                           area=sc["area"], max_repeat=(1 if stage == "s2v_bench" else 0)))
            if stage == "s2v_bench" and sc.get("bench_one_teacher", True):
                break
        res = {"teachers": {}}
        vids = {}
        for k, c in enumerate(calls):
            try:
                r = c.get()
            except Exception as e:  # noqa: BLE001  (keep the other containers' clips)
                res["teachers"][f"call{k}"] = {"error": repr(e)[:1500]}
                continue
            vids.update(r["files"])
            res["teachers"][f'{r["stage"]} #{k}'] = r
        res["scores"] = {}
        for t in conf["teachers"]:
            mine = {k: v for k, v in vids.items() if k.startswith(f"teacher_{t}_")}
            if mine:
                sc_ = score_fn.remote(mine, save=f"/work/s2v/{t}/scores.json")
                res["scores"].update(sc_["scores"])
                res.setdefault("sync", {})[t] = s2v_sync.remote(t)["sync"]
    elif stage == "audio_model":
        tts = {p.name: p.read_bytes() for p in Path(inputs).glob("teacher_*_s2v_*") if p.is_file()}
        res = audio_model_fn.remote(tts, conf["teachers"])
    elif stage == "final":
        res = {t: final_fn.remote(t, conf.get("hold_out", {}).get(t, "")) for t in conf["teachers"]}
    elif stage == "audio_big":
        tts = {p.name: p.read_bytes() for p in Path(inputs).glob("teacher_*_s2v_*") if p.is_file()}
        res = audio_big_fn.remote(tts, conf["teachers"], [f"lrwar-{i:04d}" for i in conf["lrw"]["shards"]])
    elif stage == "s2v_sync":
        res = {t: s2v_sync.remote(t) for t in conf["teachers"]}
    elif stage == "track2":
        sc = conf["s2v"]
        res = {"select": {}, "teachers": {}}
        calls = []
        for t in conf["teachers"]:
            sel = s2v_select.remote(t, sc["min_conf_at0_seg"], sc["max_abs_offset"])
            keep = sel["keep"]
            res["select"][t] = sel
            wan = {}
            for n in conf["wan_coverage"]:
                p = next(Path("wan_clips").rglob(f"teacher_{t}_{n}.mp4"), None)
                if p:
                    wan[n] = p.read_bytes()
            hold = keep[-1]
            res["select"][t]["hold_out"] = hold
            res["select"][t]["wan"] = sorted(wan)
            calls.append(track2.spawn(t, keep, wan, hold, sc["crop"][t], conf["vhap"]))
        for t, c in zip(conf["teachers"], calls):
            res["teachers"][t] = c.get()
    elif stage == "train2":
        res = {"teachers": {}}
        calls = []
        for t in conf["teachers"]:
            hold = conf.get("hold_out", {}).get(t) or s2v_select.remote(
                t, conf["s2v"]["min_conf_at0_seg"], conf["s2v"]["max_abs_offset"])["keep"][-1]
            calls.append(train2.spawn(t, conf["rgba2"], hold))
        for t, c in zip(conf["teachers"], calls):
            res["teachers"][t] = c.get()
    elif stage == "teacher_mouth":
        res = {"teachers": {}}
        for t in conf["teachers"]:
            timed = {}
            for p in Path(inputs).glob(f"teacher_{t}_s2v_*_phonemes.json"):
                timed[p.name.replace("_phonemes.json", "")] = json.loads(p.read_text())["timed"]
            res["teachers"][t] = teacher_mouth.remote(t, timed, conf["hold_out"][t])
    elif stage == "drive2":
        ins = Path(inputs)
        calls = []
        for t in conf["teachers"]:
            files = {p.name: p.read_bytes() for p in ins.glob(f"teacher_{t}_arv*") if p.is_file()}
            for mv in conf["drive2"]["mouths"]:
                mouth = mv.replace("{t}", t)
                files = _with_z(t, dict(files), "arv", mouth)
                tag = "v5_" + Path(mv).stem.replace("_model", "").replace("_{t}", "_own")
                for g in conf["drive2"].get("gates", [True]):
                    calls.append((t, drive_fn.spawn(t, files, conf["drive2"]["variants"], mouth=mouth,
                                                    tag=tag + ("" if g else "_nogate"), v2=True, gate=g)))
        res = {"teachers": {}}
        vids = {}
        for t, c in calls:
            r = c.get()
            vids.update({k: v for k, v in r["files"].items() if k.endswith(".mp4")})
            res["teachers"].setdefault(t, []).append(r)
        sc = score_fn.remote(vids)
        res["scores"] = sc["scores"]
    elif stage == "demo":
        dd = HERE / "inputs" / "demo"
        res = {"teachers": {}}
        calls = []
        for t in conf["teachers"]:
            wav = (dd / f"demo_{t}.wav").read_bytes()
            script = json.loads((dd / f"script_{t}.json").read_text())
            r = demo_align.remote(t, wav, script)
            ph = r.pop("phonemes")
            (dst / f"teacher_{t}_demo_phonemes.json").write_text(json.dumps(ph, ensure_ascii=False, indent=0))
            res["teachers"][t] = {"align": r, "lines": ph["lines"]}
            files = {f"teacher_{t}_demo.wav": wav,
                     f"teacher_{t}_demo_phonemes.json": json.dumps(ph, ensure_ascii=False).encode()}
            dm = conf["demo"]
            files = _with_z(t, files, "demo", dm["mouth"].replace("{t}", t))
            calls.append((t, drive_fn.spawn(t, files, dm["variants"], mouth=dm["mouth"].replace("{t}", t),
                                            tag="demo", v2=dm.get("v2", False), stem_in="demo",
                                            extra=["--no_motion", "1", "--fps_out", "30"])))
        for t, c in calls:
            res["teachers"][t]["drive"] = c.get()
    else:
        raise SystemExit(f"unknown stage {stage}")
    res = {"stage": stage, "wall_s": round(time.time() - t0, 1), **(res if isinstance(res, dict) else {"res": res})}

    def pull(r):  # files returned by the functions go next to the json (images and videos for the artifact)
        if isinstance(r, list):
            for x in r:
                pull(x)
        if isinstance(r, dict):
            for k, v in list(r.items()):
                if k == "files" and isinstance(v, dict):
                    for n, b in v.items():
                        (dst / n).write_bytes(b)
                    r[k] = sorted(v)
                else:
                    pull(v)
    pull(res)
    (dst / f"{stage}.json").write_text(json.dumps(res, indent=1, ensure_ascii=False))
    print(json.dumps(res, indent=1, ensure_ascii=False)[:20000])
