"""ENARA avatar plan, body step j4 (motion): a full-body SMPL-X motion engine for the board teacher.

    modal run avatar-motion/modal_motion.py --stage <name> [--arg A]

Stages (all CPU, ephemeral apps; the workflow stops each app by name):
  probe     data layout of BEAT2 / Seamless / GigaHands and the body-model files (prints only)
  gesturedb BEAT2 -> co-speech gesture database (prosody features + upper-body poses, packed npz per language)
  listendb  Seamless Interaction -> listening head-motion clip library (nods, small head motion, gaze)
  hands     GigaHands MANO -> a few pen-grip and relaxed hand poses (+ pointing, derived)
  demo      Piper fusha TTS + word timings + stroke paths -> compose() -> SMPL-X sequence for teachers f and m2
  render    grey SMPL-X mesh + board + ink preview (mp4 + contact sheet)
* Data: Modal volume `avatar-data-cache` (read-only, /data/datasets). Body models: `avatar-lhm-cache` (read-only).
  Our outputs: volume `avatar-motion-work` under /work/motion/ (packed npz only, never per-frame files).
* Only small previews / sequences leave Modal (into ./out, uploaded as an Actions artifact). No secret is printed.
"""
import json
import os
import sys
import time
from pathlib import Path

import modal

APP = os.environ.get("MOTION_APP", "avatar-motion")
CPU_USD_S, MEM_USD_S = 0.0000131, 0.00000222  # Modal list prices: per physical core-s, per GiB-s
HERE = Path(__file__).parent

app = modal.App(APP)
data_vol = modal.Volume.from_name("avatar-data-cache").read_only()
lhm_vol = modal.Volume.from_name("avatar-lhm-cache").read_only()
work = modal.Volume.from_name("avatar-motion-work", create_if_missing=True)
VOLS = {"/data": data_vol, "/lhm": lhm_vol, "/work": work}
DS = Path("/data/datasets")
HMF = "/lhm/lhm/pretrained_models/human_model_files"  # smpl/, smplx/, mano/, flame/
W = Path("/work/motion")

image = (
    modal.Image.debian_slim(python_version="3.11")
    .apt_install("ffmpeg", "curl", "libosmesa6", "libgl1", "libglib2.0-0", "fonts-dejavu-core", "fonts-noto-core")
    .pip_install(
        "numpy==1.26.4", "scipy==1.13.1", "soundfile==0.12.1", "librosa==0.10.2.post1", "textgrid==1.6.1",
        "matplotlib==3.9.2", "scikit-image==0.24.0", "Pillow==10.4.0", "trimesh==4.4.9", "pyrender==0.1.45",
        "PyOpenGL==3.1.0", "imageio==2.35.1", "imageio-ffmpeg==0.5.1", "piper-tts==1.8.0",
        "arabic-reshaper==3.0.0", "python-bidi==0.6.0",
    )
    .run_commands(
        "mkdir -p /voices && cd /voices && for e in onnx onnx.json; do "
        "curl -sfL -o ar_JO-kareem-medium.$e "
        "https://huggingface.co/rhasspy/piper-voices/resolve/main/ar/ar_JO/kareem/medium/ar_JO-kareem-medium.$e; done"
    )
    .env({"PYOPENGL_PLATFORM": "osmesa", "MPLBACKEND": "Agg", "PYTHONUNBUFFERED": "1", "NUMBA_CACHE_DIR": "/tmp/nb"})
    .add_local_dir(str(HERE / "motion"), "/root/motion")
)
FN = dict(image=image, volumes=VOLS)


class Meter:
    def __init__(self, cores, mem_gib):
        self.t0, self.cores, self.mem = time.time(), cores, mem_gib

    def usd(self):
        return round((time.time() - self.t0) * (self.cores * CPU_USD_S + self.mem * MEM_USD_S), 4)


def _tree(p: Path, depth=2, n=12, pre=""):
    out = []
    try:
        kids = sorted(p.iterdir())
    except Exception as e:
        return [f"{pre}{p} ({type(e).__name__})"]
    for k in kids[:n]:
        out.append(f"{pre}{k.name}{'/' if k.is_dir() else f'  {k.stat().st_size}'}")
        if k.is_dir() and depth > 1:
            out += _tree(k, depth - 1, n, pre + "  ")
    if len(kids) > n:
        out.append(f"{pre}... {len(kids)} entries")
    return out


def _npz_desc(f):
    import numpy as np
    try:
        z = np.load(f, allow_pickle=True)
        items = z.items() if hasattr(z, "items") else [("arr", z)]
        return {k: (list(v.shape), str(v.dtype), (v.ravel()[:6].tolist() if v.size and v.dtype.kind in "fiu" else
                                                   (str(v)[:80] if v.dtype.kind in "OUS" else None)))
                for k, v in items}
    except Exception as e:
        return f"ERR {e!r}"[:200]


@app.function(**FN, timeout=1800, cpu=2, memory=4096)
def probe(arg: str = "") -> dict:
    import numpy as np

    m = Meter(2, 4)
    R = {}
    if arg == "gh":
        return probe_gh(m)
    if arg == "gh2":
        import re
        g = DS / "gigahands" / "hand_poses_extracted"
        s0 = sorted(g.glob("*"))[0]
        for sub in ("params", "keypoints_3d_mano", "keypoints_3d_mano_align"):
            f = sorted(s0.rglob(f"{sub}/*.json"))[0]
            t = f.read_text()
            print("FILE", f.relative_to(g), len(t), t[:1500], flush=True)
            try:
                d = json.loads(t)
                def sh(x, dep=0):
                    if isinstance(x, dict):
                        return {k: sh(v, dep + 1) for k, v in list(x.items())[:12]}
                    if isinstance(x, list):
                        return f"list[{len(x)}] of " + str(sh(x[0], dep + 1) if x else None)
                    return type(x).__name__
                print("STRUCT", sh(d), flush=True)
            except Exception as e:
                print("json err", e, flush=True)
        print("optim", (s0 / "optim_params.txt").read_text()[:300] if (s0 / "optim_params.txt").exists() else None)
        ann = (DS / "gigahands" / "annotations_v2.jsonl").read_text().splitlines()
        hits = [json.loads(l) for l in ann if re.search(r"\b(pen|marker|pencil)\b", l, re.I)
                and re.search(r"\b(writ\w*|draw\w*|sign\w*)\b", l, re.I)]
        print("pen-writing annotations", len(hits), flush=True)
        for a in hits[:25]:
            print({k: a[k] for k in ("scene", "sequence", "start_frame_id", "end_frame_id", "description")}, flush=True)
        return {"est_cost_usd": m.usd()}
    print("\n".join(["== body models"] + _tree(Path(HMF), 2, 30)), flush=True)
    for sub in ("smplx", "mano"):
        for f in sorted(Path(HMF, sub).glob("*"))[:20]:
            if f.suffix == ".npz":
                d = _npz_desc(f)
                print(f.name, {k: v[0] for k, v in d.items()} if isinstance(d, dict) else d, flush=True)
    # BEAT2
    b = DS / "beat2"
    print("\n".join(["== beat2"] + _tree(b, 3, 8)), flush=True)
    for lang in sorted(b.glob("beat_*")):
        npz = sorted(lang.rglob("*.npz"))
        R[lang.name] = len(npz)
        print(lang.name, "npz", len(npz), "wav", len(list(lang.rglob("*.wav"))), flush=True)
        if npz:
            print(" sample", npz[0].relative_to(b), _npz_desc(npz[0]), flush=True)
    tg = next(iter(b.rglob("*.TextGrid")), None)
    if tg:
        print("textgrid", tg.relative_to(b), tg.read_text(errors="replace")[:700], flush=True)
    for csv in list(b.glob("beat_english*/*.csv"))[:2]:
        print("csv", csv.name, csv.read_text()[:500], flush=True)
    # Seamless
    s = DS / "seamless"
    print("\n".join(["== seamless"] + _tree(s, 4, 6)), flush=True)
    pj = s / "pairs.json"
    pairs = json.loads(pj.read_text()) if pj.exists() else []
    print("pairs", len(pairs), pairs[:2], flush=True)
    if pairs:
        p = pairs[0]
        fid = p["file_ids"][0]
        base = s / p["label"] / "train"
        for f in sorted(base.rglob(f"{fid}*")):
            rel = f.relative_to(base)
            if f.suffix == ".npy":
                a = np.load(f, allow_pickle=True)
                print(" ", rel, a.shape, a.dtype, (a.ravel()[:5] if a.dtype.kind in "fiu" else str(a)[:200]), flush=True)
            elif f.suffix in (".jsonl", ".json"):
                print(" ", rel, f.read_text()[:600].replace("\n", " | "), flush=True)
            else:
                print(" ", rel, f.stat().st_size, flush=True)
    # GigaHands
    g = DS / "gigahands"
    print("\n".join(["== gigahands"] + _tree(g, 4, 6)), flush=True)
    ann = g / "annotations_v2.jsonl"
    if ann.exists():
        lines = ann.read_text().splitlines()
        print("ann lines", len(lines), lines[:3], flush=True)
        import re
        for kw in ("pen", "write", "writ", "marker", "draw", "point", "pencil", "chalk"):
            hits = [l for l in lines if re.search(rf"\b{kw}", l, re.I)]
            print(f"kw {kw}: {len(hits)}", [h[:300] for h in hits[:3]], flush=True)
    sess = sorted((g / "hand_poses_extracted").glob("*"))
    if sess:
        fs = sorted(f for f in sess[0].rglob("*") if f.is_file())
        print("session", sess[0].name, len(fs), [str(f.relative_to(sess[0])) for f in fs[:30]], flush=True)
        for f in fs[:60]:
            if f.suffix in (".npy", ".npz"):
                print(" ", f.relative_to(sess[0]), _npz_desc(f), flush=True)
            elif f.suffix in (".json", ".txt", ".csv", ".jsonl"):
                print(" ", f.relative_to(sess[0]), f.read_text()[:400].replace("\n", " | "), flush=True)
            elif f.suffix in (".pkl", ".pickle"):
                import pickle
                try:
                    d = pickle.load(open(f, "rb"))
                    print(" ", f.relative_to(sess[0]), type(d).__name__,
                          {k: getattr(v, "shape", type(v).__name__) for k, v in d.items()} if isinstance(d, dict) else "",
                          flush=True)
                except Exception as e:
                    print(" pkl err", e, flush=True)
    for f in sorted(g.glob("*.csv"))[:3]:
        print("csv", f.name, f.read_text()[:400], flush=True)
    W.mkdir(parents=True, exist_ok=True)
    print("work:", _tree(W, 2, 20), flush=True)
    return {"beat2_npz": R, "est_cost_usd": m.usd()}


def probe_gh(m):
    import numpy as np
    from collections import Counter
    g = DS / "gigahands"
    print((g / "README.md").read_text()[:6000], flush=True)
    sess = sorted((g / "hand_poses_extracted").glob("*"))
    print("sessions", len(sess), [s.name for s in sess[:5]], flush=True)
    s0 = sess[0]
    c = Counter(str(f.relative_to(s0).parent.parent) + "/*/" + f.name.split(".")[0][:12] + "." + f.suffix
                for f in s0.rglob("*") if f.is_file())
    print("layout", c.most_common(40), flush=True)
    for f in sorted(s0.rglob("*")):
        if f.is_file() and "keypoints_3d/" not in str(f) and "/000" in str(f.parent) + "/":
            t = f.read_bytes()[:700]
            print("FILE", f.relative_to(s0), f.stat().st_size, t[:700], flush=True)
    for f in sorted(s0.rglob("*"))[:0]:
        pass
    ann = (g / "annotations_v2.jsonl").read_text().splitlines()
    pen = [json.loads(l) for l in ann if "pen" in l.lower() and ("writ" in l.lower() or "draw" in l.lower())]
    print("pen+write", len(pen), flush=True)
    for a in pen[:8]:
        print(json.dumps({k: (v if k != "rewritten_annotation" else v[:1]) for k, v in a.items()})[:600], flush=True)
    print("scenes", Counter(json.loads(l)["scene"] for l in ann).most_common(60), flush=True)
    # seamless head signals: neck/head rotation stats on one listener file
    s = DS / "seamless"
    pairs = json.loads((s / "pairs.json").read_text())
    p = pairs[0]
    base = s / p["label"] / "train"
    fid = p["file_ids"][0]
    bp = np.load(base / "smplh/body_pose" / f"{fid}.npy")
    he = np.load(base / "movement_v4/head_encodings" / f"{fid}.npy")
    ah = np.load(base / "movement_v4/alignment_head_rotation" / f"{fid}.npy")
    ge = np.load(base / "movement_v4/gaze_encodings" / f"{fid}.npy")
    for nm, a in (("neck", bp[:, 11]), ("head", bp[:, 14]), ("head_enc", he), ("align_head", ah), ("gaze", ge)):
        print(nm, "mean", a.mean(0).round(3), "std", a.std(0).round(3), "dstd", np.diff(a, axis=0).std(0).round(4),
              flush=True)
    print("movement_v4 feats", sorted(x.name for x in (base / "movement_v4").iterdir()), flush=True)
    print("annotations", sorted(x.name for x in (base / "annotations").iterdir()),
          [ (f.name, f.read_text()[:300]) for f in sorted((base / "annotations").rglob(f"{fid}*"))[:3]], flush=True)
    return {"est_cost_usd": m.usd()}


STAGES = {"probe": probe}


@app.local_entrypoint()
def main(stage: str, arg: str = ""):
    t = time.time()
    res = STAGES[stage].remote(arg)
    out = Path("out")
    out.mkdir(exist_ok=True)
    files = res.pop("_files", {}) if isinstance(res, dict) else {}
    for name, data in files.items():
        (out / name).parent.mkdir(parents=True, exist_ok=True)
        (out / name).write_bytes(data)
    print(json.dumps(res, indent=1, default=str, ensure_ascii=False)[:20000])
    print(f"STAGE {stage} arg={arg} wall {time.time() - t:.0f}s est_cost ${res.get('est_cost_usd')}")
