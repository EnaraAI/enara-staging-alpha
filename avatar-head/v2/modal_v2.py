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
        n = conf["lrw"]["shards"] if not tiny else 1
        shards = [f"lrwar-{i:04d}" for i in range(n)]
        lim = tiny or 0
        tag = "fit_tiny" if tiny else "fit"
        rows = list(lrw_shard.map(shards, kwargs={"limit": lim, "tag": tag}, return_exceptions=True))
        res = {"shards": [r if isinstance(r, dict) else {"error": repr(r)[:600]} for r in rows]}
        res["usd"] = round(sum(r.get("usd", 0) for r in res["shards"]), 3)
    elif stage == "s2v_fetch":
        res = s2v_fetch.remote()
    else:
        raise SystemExit(f"unknown stage {stage}")
    res = {"stage": stage, "wall_s": round(time.time() - t0, 1), **(res if isinstance(res, dict) else {"res": res})}
    (dst / f"{stage}.json").write_text(json.dumps(res, indent=1, ensure_ascii=False))
    print(json.dumps(res, indent=1, ensure_ascii=False)[:20000])
