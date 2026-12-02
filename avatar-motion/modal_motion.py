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
    .apt_install("ffmpeg", "curl", "libosmesa6", "libosmesa6-dev", "libgl1", "libglib2.0-0", "fonts-dejavu-core", "fonts-noto-core")
    .pip_install(
        "numpy==1.26.4", "scipy==1.13.1", "soundfile==0.12.1", "librosa==0.10.2.post1", "textgrid==1.6.1",
        "matplotlib==3.9.2", "scikit-image==0.24.0", "Pillow==10.4.0", "trimesh==4.4.9", "pyrender==0.1.45",
        "PyOpenGL==3.1.0", "imageio==2.35.1", "imageio-ffmpeg==0.5.1", "piper-tts==1.8.0",
        "arabic-reshaper==3.0.0", "python-bidi==0.6.0",
    )
    .run_commands("pip install --no-deps PyOpenGL==3.1.7")  # pyrender pins 3.1.0, which lacks OSMesaCreateContextAttribs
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


# ------------------------------------------------------------------------------------------ gesture database
def _beat2_pick(limit):
    """Clip ids per language: up to N per speaker from the train split (English) and all four languages."""
    import csv
    from collections import defaultdict

    out = []
    per_spk = {"beat_english_v2.0.0": 14, "beat_chinese_v2.0.0": 20, "beat_japanese_v2.0.0": 25,
               "beat_spanish_v2.0.0": 25}
    for lang, n in per_spk.items():
        d = DS / "beat2" / lang
        split = {}
        if (d / "train_test_split.csv").exists():
            for r in csv.DictReader(open(d / "train_test_split.csv")):
                split[r["id"]] = r["type"]
        by = defaultdict(list)
        for f in sorted((d / "smplxflame_30").glob("*.npz")):
            if split.get(f.stem, "train") in ("train", "val", "", None) and (d / "wave16k" / f"{f.stem}.wav").exists():
                by["_".join(f.stem.split("_")[:2])].append(f.stem)
        for spk, ids in sorted(by.items()):
            ids = ids[:: max(1, len(ids) // n)][:n]
            out += [(lang, i) for i in ids]
    if limit:
        out = out[::max(1, len(out) // limit)][:limit]
    return out


@app.function(**FN, timeout=1800, cpu=2, memory=4096)
def gesture_chunk(items: list) -> dict:
    import numpy as np
    sys.path.insert(0, "/root")
    from motion.body import Body, find_model
    from motion.gesture import UB, build_clip

    b = Body(find_model(HMF))
    hl, hr = b.hands_mean["l"], b.hands_mean["r"]
    res = []
    for lang, cid in items:
        d = DS / "beat2" / lang
        try:
            c = build_clip(d / "smplxflame_30" / f"{cid}.npz", d / "wave16k" / f"{cid}.wav",
                           d / "textgrid" / f"{cid}.TextGrid", hl, hr)
        except Exception as e:
            print("clip failed", cid, repr(e)[:200], flush=True)
            continue
        raw = np.load(d / "smplxflame_30" / f"{cid}.npz")["poses"].reshape(-1, 55, 3)
        res.append({"id": cid, "lang": lang, "rv": c["rv"][:, UB].astype(np.float16), "feats": c["feats"].astype(np.float16),
                    "speak": c["speak"], "full": c["rv"][::15].astype(np.float32),
                    "hand_raw_mean": raw[:, 25:55].mean(0)})
    return {"clips": res}


@app.function(**FN, timeout=3 * 3600, cpu=4, memory=24576)
def gesturedb(arg: str = "") -> dict:
    """BEAT2 -> /work/motion/gesture_db[_tiny].npz (+ rest-pose candidates, hand-convention check)."""
    import numpy as np
    sys.path.insert(0, "/root")
    from motion import rot as R
    from motion.body import Body, J, find_model
    from motion.gesture import DELTA

    m = Meter(4, 24)
    limit = int(arg or 0)
    items = _beat2_pick(limit)
    print("clips picked", len(items), {l: sum(1 for x in items if x[0] == l) for l in {x[0] for x in items}}, flush=True)
    chunks = [items[i:i + 12] for i in range(0, len(items), 12)]
    clips, usd = [], 0.0
    t0 = time.time()
    for r in gesture_chunk.map(chunks, return_exceptions=True):
        if isinstance(r, Exception):
            print("chunk failed", repr(r)[:300], flush=True)
            continue
        clips += r["clips"]
    usd += (time.time() - t0) * len(chunks) / max(1, min(len(chunks), 64)) * 0  # chunk costs are in Modal billing
    b = Body(find_model(HMF))
    # hand convention check: BEAT2 raw hand pose mean vs SMPL-X hands_mean
    raw = np.stack([c["hand_raw_mean"] for c in clips]).mean(0)
    hm = np.concatenate([b.hands_mean["l"], b.hands_mean["r"]]).reshape(30, 3)
    print("hand check: |raw mean|", float(np.abs(raw).mean()), "|hands_mean|", float(np.abs(hm).mean()),
          "corr(raw, hands_mean)", float(np.corrcoef(raw.ravel(), hm.ravel())[0, 1]), flush=True)
    rv = np.concatenate([c["rv"] for c in clips])
    feats = np.concatenate([c["feats"] for c in clips])
    speak = np.concatenate([c["speak"] for c in clips])
    clip = np.concatenate([np.full(len(c["rv"]), i, np.int32) for i, c in enumerate(clips)])
    cmean = []
    from motion.gesture import UB_POS
    for c in clips:
        q = R.from_rotvec(c["rv"][:, [UB_POS[j] for j in DELTA[:5]]].astype(np.float64))
        q = R.align(q, q[:1])
        cmean.append(R.qnorm(q.mean(0)))
    cmean = np.stack(cmean).astype(np.float32)
    # rest-pose candidates: k-means over arm poses of silent, slow frames (subsampled full poses)
    full = np.concatenate([c["full"] for c in clips])
    Q = R.from_rotvec(full.astype(np.float64))
    Q[:, 0] = R.IDENT
    G, P = b.fk(Q)
    wl, wr = P[:, J["l_wrist"]], P[:, J["r_wrist"]]
    sh = (P[:, J["l_shoulder"]] + P[:, J["r_shoulder"]]) / 2
    feat_rest = np.concatenate([wl - sh, wr - sh], 1)
    rng = np.random.default_rng(0)
    k = 8
    cen = feat_rest[rng.choice(len(feat_rest), k, replace=False)]
    for _ in range(30):
        lab = np.argmin(((feat_rest[:, None] - cen[None]) ** 2).sum(-1), 1)
        cen = np.stack([feat_rest[lab == i].mean(0) if (lab == i).any() else cen[i] for i in range(k)])
    rest = []
    for i in range(k):
        idx = np.nonzero(lab == i)[0]
        med = idx[np.argmin(((feat_rest[idx] - cen[i]) ** 2).sum(-1))]
        rest.append({"share": round(len(idx) / len(lab), 3), "wl": (wl[med] - sh[med]).round(3).tolist(),
                     "wr": (wr[med] - sh[med]).round(3).tolist(), "pose": full[med].tolist()})
    rest.sort(key=lambda r: -r["share"])
    for r in rest:
        print("rest cluster", r["share"], "wl", r["wl"], "wr", r["wr"], flush=True)
    W.mkdir(parents=True, exist_ok=True)
    name = "gesture_db_tiny.npz" if limit else "gesture_db.npz"
    np.savez(W / name, rv=rv, feats=feats, speak=speak, clip=clip, cmean=cmean,
             clip_names=np.array([c["id"] for c in clips]), clip_lang=np.array([c["lang"] for c in clips]))
    (W / name.replace(".npz", "_rest.json")).write_text(json.dumps(rest))
    work.commit()
    sz = (W / name).stat().st_size
    hours = len(rv) / 30 / 3600
    print(f"DB {name}: {len(clips)} clips, {len(rv)} frames ({hours:.2f} h), speech {speak.mean():.2f}, {sz/1e6:.0f} MB",
          flush=True)
    return {"clips": len(clips), "frames": int(len(rv)), "hours": round(hours, 2), "mb": round(sz / 1e6),
            "est_cost_usd": m.usd()}


# ------------------------------------------------------------------------------------------ listening library
@app.function(**FN, timeout=1800, cpu=1, memory=4096)
def listen_chunk(items: list) -> list:
    sys.path.insert(0, "/root")
    from motion.listen import build_person

    out = []
    for label, a, b in items:
        base = DS / "seamless" / label / "train"
        for me, other in ((a, b), (b, a)):
            try:
                r = build_person(base, me, other)
                r["fid"] = me
                out.append(r)
            except Exception as e:
                print("person failed", me, repr(e)[:200], flush=True)
    return out


@app.function(**FN, timeout=3600, cpu=2, memory=8192)
def listendb(arg: str = "") -> dict:
    import numpy as np
    sys.path.insert(0, "/root")
    from motion import rot as R

    m = Meter(2, 8)
    limit = int(arg or 0)
    pairs = json.loads((DS / "seamless" / "pairs.json").read_text())
    if limit:
        pairs = pairs[:limit]
    items = [(p["label"], p["file_ids"][0], p["file_ids"][1]) for p in pairs]
    chunks = [items[i:i + 16] for i in range(0, len(items), 16)]
    people = []
    for r in listen_chunk.map(chunks, return_exceptions=True):
        if isinstance(r, Exception):
            print("chunk failed", repr(r)[:300], flush=True)
            continue
        people += r
    wins = [w for p in people for w in p["wins"]]
    delays = [d for p in people for d in p["delays"]]
    listen_h = sum(p["listen_s"] for p in people) / 3600
    nods = sum(p["n_nods_listening"] for p in people)
    print(f"people {len(people)}, listening {listen_h:.2f} h, nods while listening {nods} "
          f"({nods / max(1e-6, listen_h * 60):.1f}/min), windows {len(wins)}", flush=True)
    if delays:
        print("nod delay after partner pause: median %.2f s, p25 %.2f, p75 %.2f, n %d" %
              (np.median(delays), np.percentile(delays, 25), np.percentile(delays, 75), len(delays)), flush=True)
    # score: clear nods, natural amount of motion, smooth
    def score(w):  # 1-3 clear nods per 6 s (natural), some head motion, smooth; not constant bobbing
        n = w["n_nod"]
        return min(n, 2) - 0.6 * max(0, n - 3) + 0.4 * min(w["pitch_std"], 3) - 2.0 * w["jerk"]
    wins.sort(key=score, reverse=True)
    keep = wins[:400]
    G = np.concatenate([w["gaze"] for w in wins]) if wins else np.zeros((1, 2))
    gm, gs = G.mean(0), G.std(0) + 1e-6
    q = np.stack([w["q"] for w in keep])
    gaze = np.stack([(w["gaze"] - gm) / gs for w in keep]).astype(np.float32)
    # single-nod snippets (24 frames around a nod), relative to their first frame, tapered
    snips = []
    for w in keep:
        for c in w["nods"]:
            a = c - 12
            if a < 0 or a + 24 > len(w["q"]):
                continue
            seg = w["q"][a:a + 24].astype(np.float64)
            d = R.qmul(R.qinv(seg[:1]), seg)
            taper = np.sin(np.linspace(0, np.pi, 24))[:, None] ** 0.5
            snips.append(R.scale(d, taper).astype(np.float32))
            if len(snips) >= 300:
                break
    snips = np.stack(snips) if snips else np.tile(np.array([1, 0, 0, 0], np.float32), (1, 24, 3, 1))
    amp = [float(np.degrees(np.abs(R.to_rotvec(s[:, 1:]))[..., 0].max())) for s in snips[:50]]
    print("kept windows", len(keep), "nods per window", np.mean([w["n_nod"] for w in keep]).round(2),
          "snips", len(snips), "nod snippet pitch amp deg median", np.median(amp).round(2) if amp else None, flush=True)
    W.mkdir(parents=True, exist_ok=True)
    name = "listen_db_tiny.npz" if limit else "listen_db.npz"
    np.savez(W / name, q=q, gaze=gaze, nods=np.array([np.array(w["nods"]) for w in keep], dtype=object),
             snips=snips, delay_median=np.median(delays) if delays else 0.4, gaze_mean=gm, gaze_std=gs)
    work.commit()
    return {"people": len(people), "listen_h": round(listen_h, 2), "nods_per_min": round(nods / max(1e-6, listen_h * 60), 2),
            "windows": len(wins), "kept": len(keep), "delay_median": float(np.median(delays)) if delays else None,
            "est_cost_usd": m.usd()}


# ------------------------------------------------------------------------------------------ hand poses
@app.function(**FN, timeout=1800, cpu=2, memory=8192)
def hands(arg: str = "") -> dict:
    import numpy as np
    sys.path.insert(0, "/root")
    from motion.body import Body, find_model
    from motion.hands import pick_hand_poses

    m = Meter(2, 8)
    b = Body(find_model(HMF))
    res = pick_hand_poses(DS / "gigahands", b.hands_mean["r"], b.hands_mean["l"], limit=int(arg or 0),
                          log=lambda x: print(x, flush=True))
    W.mkdir(parents=True, exist_ok=True)
    name = "hand_poses_tiny.npz" if arg else "hand_poses.npz"
    np.savez(W / name, **{k: v for k, v in res.items() if isinstance(v, np.ndarray)})
    work.commit()
    js = {k: (np.round(v, 4).tolist() if isinstance(v, np.ndarray) else v) for k, v in res.items()}
    return {"_files": {name.replace(".npz", ".json"): json.dumps(js).encode()}, "n_pen_segments": res["n_pen_segments"],
            "relative_source": res["relative_source"], "est_cost_usd": m.usd()}


# ------------------------------------------------------------------------------------------ demo sequences
@app.function(**FN, timeout=3600, cpu=4, memory=16384)
def demo(arg: str = "") -> dict:
    """The prototype demo in fusha -> SMPL-X sequences for teachers f and m2 (/work/motion/demo + ./out)."""
    import numpy as np
    sys.path.insert(0, "/root")
    from motion.compose import Assets, compose, plan_only
    from motion.demo import build, save_sequence

    m = Meter(4, 16)
    tiny = arg == "tiny"
    assets = Assets(HMF, W, tiny=tiny)
    out = W / ("demo_tiny" if tiny else "demo")
    out.mkdir(parents=True, exist_ok=True)
    files = {}
    info = {}
    for teacher in ("f", "m2"):
        t0 = time.time()
        script = build(teacher, "/voices", str(out), plan_fn=lambda sc, d: plan_only(sc, d),
                       log=lambda x: print(f"[{teacher}] {x}", flush=True))
        res = compose(script, assets, log=lambda x: print(f"[{teacher}] {x}", flush=True))
        npz, js = out / f"motion_{teacher}.npz", out / f"motion_{teacher}.json"
        save_sequence(res, npz, js, script)
        (out / f"script_{teacher}.json").write_text(json.dumps(
            {k: v for k, v in script.items() if k != "events"} | {"events": script["events"]}, ensure_ascii=False))
        st, cn = np.unique(res["state"], return_counts=True)
        info[teacher] = {"frames": res["n_frames"], "s": round(res["n_frames"] / 30, 2),
                         "states_s": {str(a): round(int(b) / 30, 1) for a, b in zip(st, cn)},
                         "height_m": res["meta"]["height_m"],
                         "events": [(e["type"], e["t_start"], e["t_end"]) for e in res["events_out"]],
                         "compose_s": round(time.time() - t0, 1)}
        print(teacher, json.dumps(info[teacher], ensure_ascii=False), flush=True)
        for f in (npz, js, out / f"demo_{teacher}.wav", out / f"script_{teacher}.json"):
            files[f"demo/{f.name}"] = f.read_bytes()
    work.commit()
    info = json.loads(json.dumps(info, default=lambda o: o.item() if hasattr(o, "item") else str(o)))
    return {"_files": files, "info": info, "est_cost_usd": m.usd()}


@app.function(**FN, timeout=3600, cpu=2, memory=8192)
def render_chunk(teacher: str, a: int, b: int, keep: list, demo_dir: str) -> dict:
    import subprocess
    import numpy as np
    sys.path.insert(0, "/root")
    from motion import rot as R
    from motion.body import Body, J, find_model
    from motion.config import Board
    from motion.render import Previewer, label, sequence_quats

    d = Path(demo_dir)
    z = dict(np.load(d / f"motion_{teacher}.npz", allow_pickle=True))
    side = json.loads((d / f"motion_{teacher}.json").read_text())
    body = Body(find_model(HMF), z["betas"])
    board = Board(**{k: tuple(v) if isinstance(v, list) else v for k, v in side["meta"]["board"].items() if k != "uv"})
    pv = Previewer(body, board)
    q = sequence_quats(z)
    zone = next((e.get("zone") for e in side["events"] if e["type"] == "handover"), None)
    t_zone = next((e["t_start"] for e in side["events"] if e["type"] == "handover"), 1e9)
    hl = next(((e["at"], e["t_start"], e["t_end"]) for e in side["events"] if e["type"] == "point"), None)
    tmp = Path(f"/tmp/r_{teacher}_{a}")
    tmp.mkdir(parents=True, exist_ok=True)
    keep_png = {}
    for i in range(a, b):
        t = i / 30
        V = body.verts(q[i:i + 1], z["transl"][i:i + 1])[0]
        hi = (hl[0][0], hl[0][1], 0.05) if hl and hl[1] - 0.2 <= t <= hl[2] + 3 else None
        ink = pv.draw_ink(side["ink"], t, zone=zone if t >= t_zone else None, highlight=hi)
        pen = (z["pen_tip"][i], z["pen_axis"][i]) if z["pen_visible"][i] else None
        g0 = R.from_rotvec(z["global_orient"][i])
        fwd = R.qrot(g0, np.array([0, 0, 1.0]))
        fwd[1] = 0
        fwd /= np.linalg.norm(fwd) + 1e-9
        fwd = fwd * 0.75 + np.array([0, 0, 1.0]) * 0.25
        fwd /= np.linalg.norm(fwd)
        img = pv.frame(V, pen=pen, ink_img=ink, head=z["joints"][i, J["head"]] + np.array([0, 0.05, 0]), face_dir=fwd)
        img = label(img, f"teacher {teacher} | {z['state'][i]}", f"t = {t:5.2f} s  frame {i}")
        from PIL import Image
        Image.fromarray(img).save(tmp / f"{i:05d}.jpg", quality=93)
        if i in keep:
            import io
            bio = io.BytesIO()
            Image.fromarray(img).save(bio, format="PNG")
            keep_png[i] = bio.getvalue()
    mp4 = tmp / "seg.mp4"
    subprocess.run(["ffmpeg", "-hide_banner", "-loglevel", "error", "-y", "-framerate", "30", "-start_number", str(a),
                    "-i", str(tmp / "%05d.jpg"), "-c:v", "libx264", "-pix_fmt", "yuv420p", "-crf", "20", str(mp4)],
                   check=True)
    return {"mp4": mp4.read_bytes(), "keep": keep_png}


@app.function(**FN, timeout=3600, cpu=2, memory=4096)
def render(arg: str = "") -> dict:
    """Preview video (grey SMPL-X, board, ink, head inset) + contact sheet per teacher."""
    import io
    import subprocess
    import numpy as np
    from PIL import Image, ImageDraw, ImageFont

    m = Meter(2, 4)
    if arg == "hands":
        return hand_sheet(m)
    teachers = [x for x in (arg or "f,m2").split(",") if x and x != "tiny"]
    demo_dir = str(W / ("demo_tiny" if "tiny" in arg else "demo"))
    work.reload()
    files, calls = {}, []
    for teacher in teachers:
        side = json.loads((Path(demo_dir) / f"motion_{teacher}.json").read_text())
        st = np.load(Path(demo_dir) / f"motion_{teacher}.npz", allow_pickle=True)["state"]
        N = side["n_frames"]
        ev = {e["type"]: e for e in side["events"]}
        writes = [e for e in side["events"] if e["type"] == "write"]
        picks = [("greeting: talking gestures", 1.6), ("walking to the board", writes[0]["t_start"] - 0.6),
                 ("writing المعادلة (pen on the ink, IK)", (writes[0]["t_start"] + writes[0]["t_end"]) / 2),
                 ("writing x^2+3x=10", writes[1]["t_start"] + 1.4 if len(writes) > 1 else 9),
                 ("writing x^2+3x=10 (end)", writes[1]["t_end"] - 0.6 if len(writes) > 1 else 10),
                 ("pointing at x^2", ev["point"]["t_start"] + 1.2),
                 ("look at the student: is it clear?", ev["point"]["t_end"] + 0.5),
                 ("thinking", ev["think"]["t_start"] + ev["think"]["dur"] * 0.55),
                 ("hand-over: present the zone", ev["handover"]["t_start"] + 0.9),
                 ("listening", ev["listen"]["t_start"] + 1.5), ("listening (nod)", ev["listen"]["t_start"] + 3.0),
                 ("listening", min(N / 30 - 0.5, ev["listen"]["t_start"] + 4.5))]
        keep = sorted({min(N - 1, max(0, int(round(t * 30)))) for _, t in picks})
        if "tiny" in arg:
            N = min(N, 60)
        n_chunks = 10
        bounds = np.linspace(0, N, n_chunks + 1).astype(int)
        calls.append((teacher, picks, keep, side, [(teacher, int(bounds[k]), int(bounds[k + 1]), keep, demo_dir)
                                                   for k in range(n_chunks) if bounds[k + 1] > bounds[k]]))
    for teacher, picks, keep, side, args in calls:
        segs, kept = [], {}
        for r in render_chunk.starmap(args):
            segs.append(r["mp4"])
            kept.update(r["keep"])
        tmp = Path(f"/tmp/out_{teacher}")
        tmp.mkdir(exist_ok=True)
        lst = []
        for k, sgm in enumerate(segs):
            (tmp / f"s{k}.mp4").write_bytes(sgm)
            lst.append(f"file 's{k}.mp4'")
        (tmp / "list.txt").write_text("\n".join(lst))
        wav = Path(demo_dir) / f"demo_{teacher}.wav"
        outv = tmp / f"motion_preview_{teacher}.mp4"
        subprocess.run(["ffmpeg", "-hide_banner", "-loglevel", "error", "-y", "-f", "concat", "-safe", "0", "-i",
                        str(tmp / "list.txt"), "-i", str(wav), "-c:v", "copy", "-c:a", "aac", "-b:a", "128k",
                        "-shortest", str(outv)], check=True, cwd=tmp)
        files[f"motion_preview_{teacher}.mp4"] = outv.read_bytes()
        # contact sheet 4x3
        tw, th = 640, 360
        sheet = Image.new("RGB", (tw * 4, th * 3 + 60), (24, 24, 28))
        dr = ImageDraw.Draw(sheet)
        try:
            f = ImageFont.truetype("/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf", 30)
            fs = ImageFont.truetype("/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf", 20)
        except Exception:
            f = fs = ImageFont.load_default()
        dr.text((16, 12), f"ENARA motion engine (SMPL-X, 30 fps): board demo, teacher {teacher}, fusha speech", fill=(240, 240, 240), font=f)
        for k, (name, t) in enumerate(picks):
            i = min(side["n_frames"] - 1, max(0, int(round(t * 30))))
            if i not in kept:
                continue
            im = Image.open(io.BytesIO(kept[i])).convert("RGB").resize((tw, th), Image.LANCZOS)
            x, y = (k % 4) * tw, 60 + (k // 4) * th
            sheet.paste(im, (x, y))
            dr.rectangle([x, y, x + tw, y + 30], fill=(0, 0, 0))
            dr.text((x + 8, y + 4), f"{name}  ({t:.1f} s)", fill=(255, 230, 120), font=fs)
        bio = io.BytesIO()
        sheet.save(bio, format="PNG")
        files[f"motion_sheet_{teacher}.png"] = bio.getvalue()
    return {"_files": files, "est_cost_usd": m.usd()}


def hand_sheet(m):
    """Close-ups of the hand library, as stored and with SMPL-X hands_mean subtracted (convention check)."""
    import io
    import numpy as np
    import pyrender
    import trimesh
    from PIL import Image, ImageDraw
    sys.path.insert(0, "/root")
    from motion import rot as R
    from motion.body import Body, J, find_model
    from motion.render import _look_at

    b = Body(find_model(HMF))
    hp = dict(np.load(W / "hand_poses.npz"))
    names = ["r_pen", "r_relaxed", "r_point", "r_fist", "r_open"]
    r = pyrender.OffscreenRenderer(360, 360)
    tiles = []
    for conv in ("stored", "minus_mean"):
        for n in names:
            q = np.tile(R.IDENT, (1, 55, 1))
            q[0, J["r_shoulder"]] = R.rz(1.2)
            pose = hp[n] - (b.hands_mean["r"] if conv == "minus_mean" else 0)
            q[0, 40:55] = R.from_rotvec(pose.reshape(15, 3))
            V = b.verts(q, np.zeros((1, 3)))[0]
            G, P = b.fk(q)
            c = P[0, J["r_middle1"]]
            sc = pyrender.Scene(bg_color=(0.9, 0.9, 0.92, 1), ambient_light=(0.4, 0.4, 0.4))
            sc.add(pyrender.Mesh.from_trimesh(trimesh.Trimesh(V, b.faces, process=False), smooth=True,
                                              material=pyrender.MetallicRoughnessMaterial(baseColorFactor=(0.62, 0.62, 0.64, 1))))
            sc.add(pyrender.DirectionalLight(intensity=3.0), pose=_look_at(c + [0.3, 0.5, 0.6], c))
            sc.add(pyrender.PerspectiveCamera(yfov=np.radians(30)), pose=_look_at(c + np.array([-0.05, 0.12, 0.38]), c))
            img, _ = r.render(sc)
            im = Image.fromarray(img.copy())
            ImageDraw.Draw(im).text((8, 8), f"{n} ({conv})", fill=(0, 0, 0))
            tiles.append(im)
    sheet = Image.new("RGB", (360 * 5, 360 * 2))
    for k, im in enumerate(tiles):
        sheet.paste(im, ((k % 5) * 360, (k // 5) * 360))
    bio = io.BytesIO()
    sheet.save(bio, format="PNG")
    return {"_files": {"hands_check.png": bio.getvalue()}, "est_cost_usd": m.usd()}


@app.function(**FN, timeout=3 * 3600, cpu=1, memory=2048)
def pipeline(arg: str = "") -> dict:
    """demo then render (arg: "tiny" for the tiny databases; teachers after a comma, e.g. "full,f")."""
    parts = arg.split(",") if arg else ["full"]
    mode, teachers = parts[0], ",".join(parts[1:]) or "f,m2"
    a = demo.remote("tiny" if mode == "tiny" else "")
    work.reload()
    b = render.remote(teachers + (",tiny" if mode == "tiny" else ""))
    files = {**a.pop("_files"), **b.pop("_files")}
    return {"_files": files, "info": a.get("info"), "est_cost_usd": round(a["est_cost_usd"] + b["est_cost_usd"], 4)}


STAGES = {"pipeline": pipeline, "probe": probe, "gesturedb": gesturedb, "listendb": listendb, "hands": hands, "demo": demo,
          "render": render}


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
