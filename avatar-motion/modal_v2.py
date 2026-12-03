"""ENARA motion v2 (owner: go, 3 Dec 2026): the teacher never writes; all body and hand motion comes from real data.

    modal run avatar-motion/modal_v2.py --stage <name> [--arg A]

Stages:
  probe     bodies (real fitted identities), Wan clips already made, GVHMR checkpoints, BEAT2 semantic labels
  wan       Wan 2.2 TI2V-5B reference clips of a teacher presenting next to a board (H100), arg = teacher
  gvhmr     GVHMR world-grounded SMPL-X from the reference clips (GPU), arg = teacher or clip list
  db        motion database: BEAT2 full body (all languages) + extracted clips + Seamless listening (CPU)
  demo      v2 demo (fusha) -> SMPL-X for f and m2 on their real skeletons + board-event json (CPU)
  render    grey-mesh preview, contact sheet, v3-vs-v2 side by side (CPU)
Volumes: avatar-data-cache (/data, ro), avatar-lhm-cache (/lhm, ro), avatar-body-work (/bodies, ro),
avatar-bodybench (/bb, ro), avatar-wan-cache (/wancache, ro), avatar-motion-work (/work, ours).
No secret is printed.
"""
import json
import os
import sys
import time
from pathlib import Path

import modal

APP = os.environ.get("MOTION_APP", "avatar-motion-v2")
CPU_USD_S, MEM_USD_S = 0.0000131, 0.00000222
GPU_USD_S = {"H100": 0.001097, "L40S": 1.95 / 3600, "A10G": 1.10 / 3600, "L4": 0.80 / 3600}
HERE = Path(__file__).parent

app = modal.App(APP)
data_vol = modal.Volume.from_name("avatar-data-cache").read_only()
lhm_vol = modal.Volume.from_name("avatar-lhm-cache").read_only()
bodies = modal.Volume.from_name("avatar-body-work").read_only()
bb = modal.Volume.from_name("avatar-bodybench").read_only()
work = modal.Volume.from_name("avatar-motion-work", create_if_missing=True)
VOLS = {"/data": data_vol, "/lhm": lhm_vol, "/bodies": bodies, "/bb": bb, "/work": work}
DS = Path("/data/datasets")
HMF = "/lhm/lhm/pretrained_models/human_model_files"
W = Path("/work/motion")

cpu_image = (
    modal.Image.debian_slim(python_version="3.11")
    .apt_install("ffmpeg", "curl", "libosmesa6", "libosmesa6-dev", "libgl1", "libglib2.0-0", "fonts-dejavu-core")
    .pip_install(
        "numpy==1.26.4", "scipy==1.13.1", "soundfile==0.12.1", "librosa==0.10.2.post1", "matplotlib==3.9.2",
        "Pillow==10.4.0", "trimesh==4.4.9", "pyrender==0.1.45", "PyOpenGL==3.1.0", "piper-tts==1.8.0",
        "arabic-reshaper==3.0.0", "python-bidi==0.6.0", "huggingface_hub==0.34.4",
    )
    .run_commands("pip install --no-deps PyOpenGL==3.1.7")
    .run_commands(
        "mkdir -p /voices && cd /voices && for e in onnx onnx.json; do "
        "curl -sfL -o ar_JO-kareem-medium.$e "
        "https://huggingface.co/rhasspy/piper-voices/resolve/main/ar/ar_JO/kareem/medium/ar_JO-kareem-medium.$e; done"
    )
    .env({"PYOPENGL_PLATFORM": "osmesa", "MPLBACKEND": "Agg", "PYTHONUNBUFFERED": "1", "NUMBA_CACHE_DIR": "/tmp/nb"})
    .add_local_dir(str(HERE / "motion"), "/root/motion", ignore=["**/__pycache__"])
)
FN = dict(image=cpu_image, volumes=VOLS)


class Meter:
    def __init__(self, cores, mem_gib, gpu=None):
        self.t0, self.cores, self.mem, self.gpu = time.time(), cores, mem_gib, gpu

    def usd(self):
        s = time.time() - self.t0
        return round(s * (self.cores * CPU_USD_S + self.mem * MEM_USD_S + GPU_USD_S.get(self.gpu, 0)), 4)


def _ls(p, n=40):
    p = Path(p)
    if not p.exists():
        return [f"(missing) {p}"]
    return [f"{x.relative_to(p)}  {x.stat().st_size if x.is_file() else '/'}" for x in sorted(p.rglob("*"))[:n]]


@app.function(**FN, timeout=1200, cpu=2, memory=4096)
def probe(arg: str = "") -> dict:
    import numpy as np

    m = Meter(2, 4)
    for b in ("tf", "tm2"):
        print(f"== /bodies/{b}", *_ls(f"/bodies/{b}", 30), sep="\n", flush=True)
        f = Path(f"/bodies/{b}/body_lbs.npz")
        if f.exists():
            z = np.load(f)
            print({k: list(z[k].shape) for k in z.files}, flush=True)
            J = z["joints_zero_pose"]
            print(b, "shape_param[:10]", np.round(z["shape_param"][:10], 3).tolist(), "J pelvis", J[0].round(3),
                  "head", J[15].round(3), "l_ankle", J[7].round(3), flush=True)
    print("== bodybench wan", *_ls("/bb/bodybench/wan", 40), sep="\n", flush=True)
    print("== bodybench subjects", *_ls("/bb/bodybench/subjects", 30), sep="\n", flush=True)
    from huggingface_hub import HfApi
    api = HfApi()
    for rid, kind in (("camenduru/GVHMR", "model"), ("camenduru/GVHMR", "space"), ("LittleFrog/GVHMR", "space"),
                      ("zju3dv/GVHMR", "model"), ("yufu-wang/tram", "model")):
        try:
            fs = api.list_repo_files(rid, repo_type=kind)
            print("HF", kind, rid, len(fs), [f for f in fs if f.endswith((".ckpt", ".pth", ".pt", ".pkl", ".npz"))][:30],
                  flush=True)
        except Exception as e:
            print("HF", kind, rid, "ERR", type(e).__name__, str(e)[:120], flush=True)
    sem = DS / "beat2" / "beat_english_v2.0.0" / "sem"
    fs = sorted(sem.glob("*.txt"))
    print("sem files", len(fs), flush=True)
    for f in fs[:2]:
        print(f.name, f.read_text()[:800], flush=True)
    from collections import Counter
    c = Counter()
    for f in fs:
        for ln in f.read_text().splitlines():
            parts = ln.split("\t")
            if len(parts) > 1:
                c[parts[0].strip()] += 1
    print("sem types", c.most_common(20), flush=True)
    return {"est_cost_usd": m.usd()}


STAGES = {"probe": probe}


@app.local_entrypoint()
def main(stage: str, arg: str = ""):
    t = time.time()
    fn = STAGES[stage]
    res = fn.remote(arg) if not isinstance(fn, type) else None
    out = Path("out")
    out.mkdir(exist_ok=True)
    files = res.pop("_files", {}) if isinstance(res, dict) else {}
    for name, data in files.items():
        (out / name).parent.mkdir(parents=True, exist_ok=True)
        (out / name).write_bytes(data)
    print(json.dumps(res, indent=1, default=str, ensure_ascii=False)[:20000])
    print(f"STAGE {stage} arg={arg} wall {time.time() - t:.0f}s est_cost ${res.get('est_cost_usd')}")
