"""ENARA avatar datasets: download and prepare public datasets on Modal (CPU), keep them on a Modal Volume.

    modal run avatar-data/modal_data.py --stage <name> [--limit N]    # limit > 0: tiny test sample only

* Launched from GitHub Actions (.github/workflows/avatar-data.yml): open network there and on Modal.
* Everything lands on the Modal Volume `avatar-data-cache` under /datasets/<name>/ (training runs on Modal
  too). Nothing goes to git or Actions artifacts. No secret is read or printed except Modal's own token.
* Every stage is resumable (existing files are skipped) and writes /datasets/<name>/_manifest.json with
  files, bytes, hours, wall time and estimated Modal cost. A tiny run (--limit) writes under <name>/_tiny/.
"""
import json
import os
import sys
import time
from pathlib import Path

import modal

sys.path.insert(0, str(Path(__file__).parent))  # so dsprep is found for add_local_python_source
APP = os.environ.get("DATA_APP", "avatar-data")
CPU_USD_PER_CORE_S = 0.0000131  # Modal list price (physical core), ~$0.047/core-h
MEM_USD_PER_GIB_S = 0.00000222
SI_COMMIT = "b61b0324461f05221659cc38a1130f854fdd2855"  # facebookresearch/seamless_interaction (filelist)

app = modal.App(APP)
vol = modal.Volume.from_name("avatar-data-cache", create_if_missing=True)
_env = {k: os.environ[k] for k in ["HF_TOKEN"] if os.environ.get(k, "").strip()}  # optional, unset today
secret = modal.Secret.from_dict(_env)

image = (
    modal.Image.debian_slim(python_version="3.11")
    .apt_install("ffmpeg", "curl", "unzip", "p7zip-full", "libgl1", "libglib2.0-0", "git")
    .pip_install(
        "huggingface_hub[hf_transfer]==0.34.4", "requests==2.32.3", "numpy==1.26.4",
        "pandas==2.2.3", "pyarrow==17.0.0", "soundfile==0.12.1", "opencv-python-headless==4.10.0.84",
        "mediapipe==0.10.14", "yt-dlp[default]==2025.11.12", "tqdm",
    )
    .run_commands(
        "curl -fsSL https://deno.land/install.sh | DENO_INSTALL=/usr/local sh -s v2.5.6 -y && deno --version",
        f"git clone -q https://github.com/facebookresearch/seamless_interaction /opt/si && cd /opt/si && "
        f"git checkout -q {SI_COMMIT}",
    )
    .env({"HF_HUB_ENABLE_HF_TRANSFER": "1", "HF_HOME": "/cache/hf", "PYTHONUNBUFFERED": "1"})
    .add_local_python_source("dsprep")
)
FN = dict(image=image, secrets=[secret], volumes={"/cache": vol})
DS = Path("/cache/datasets")


# ----------------------------------------------------------------------------------------------- helpers
class Meter:
    def __init__(self, cores, mem_gib):
        self.t0, self.cores, self.mem = time.time(), cores, mem_gib

    def usd(self):
        return (time.time() - self.t0) * (self.cores * CPU_USD_PER_CORE_S + self.mem * MEM_USD_PER_GIB_S)


def root(name, limit):
    r = DS / name / ("_tiny" if limit else "")
    r.mkdir(parents=True, exist_ok=True)
    return r


def du(p: Path):
    files = [f for f in p.rglob("*") if f.is_file()]
    return len(files), sum(f.stat().st_size for f in files)


def finish(name, limit, meter, extra_usd=0.0, **info):
    vol.commit()
    r = root(name, limit)
    n, b = du(r)
    man = {"dataset": name, "tiny": bool(limit), "files": n, "bytes": b, "gb": round(b / 1e9, 2),
           "est_cost_usd": round(meter.usd() + extra_usd, 3), "finished": time.strftime("%F %T"), **info}
    (r / "_manifest.json").write_text(json.dumps(man, indent=1, default=str))
    vol.commit()
    print("MANIFEST", json.dumps(man, default=str), flush=True)
    return man


def fetch(url, dst: Path, tries=4):
    """Resumable download with curl (no output unless it fails)."""
    import subprocess

    dst.parent.mkdir(parents=True, exist_ok=True)
    if dst.exists() and dst.with_suffix(dst.suffix + ".ok").exists():
        return dst.stat().st_size
    for i in range(tries):
        r = subprocess.run(["curl", "-sSfL", "--retry", "3", "-C", "-", "-o", str(dst), url], capture_output=True,
                           text=True)
        if r.returncode == 0:
            dst.with_suffix(dst.suffix + ".ok").write_text("")
            return dst.stat().st_size
        if "416" in r.stderr:  # already complete
            dst.with_suffix(dst.suffix + ".ok").write_text("")
            return dst.stat().st_size
        time.sleep(5 * (i + 1))
    raise RuntimeError(f"download failed: {url} ({r.stderr.strip()[-200:]})")


def wav_hours(paths):
    import soundfile as sf

    s = 0.0
    for p in paths:
        try:
            s += sf.info(str(p)).duration
        except Exception:
            pass
    return round(s / 3600, 2)


def hf_get(repo, dst: Path, allow=None, ignore=None, limit=0, workers=4):
    """Download an (ungated) HF dataset repo file by file, throttled and resumable: skips files already present
    with the right size, retries with a pause on HTTP 429 (anonymous rate limit). limit>0: first N files only."""
    import fnmatch
    from concurrent.futures import ThreadPoolExecutor

    from huggingface_hub import HfApi, hf_hub_download
    from huggingface_hub.utils import HfHubHTTPError

    tok = os.environ.get("HF_TOKEN") or None
    api = HfApi(token=tok)
    for i in range(10):
        try:
            info = api.dataset_info(repo, files_metadata=True)
            break
        except HfHubHTTPError as e:
            if "429" not in str(e) or i == 9:
                raise
            time.sleep(60)
    want = [(f.rfilename, f.size or 0) for f in info.siblings
            if (not allow or any(fnmatch.fnmatch(f.rfilename, a) for a in allow))
            and not (ignore and any(fnmatch.fnmatch(f.rfilename, g) for g in ignore))]
    if limit:
        want = want[:limit]
    todo = [(f, n) for f, n in want if not ((dst / f).exists() and (dst / f).stat().st_size == n)]
    print(f"hf {repo}: {len(want)} files wanted, {len(todo)} to fetch, "
          f"{sum(n for _, n in todo) / 1e9:.2f} GB", flush=True)
    state = {"n": 0, "t": time.time()}

    def one(fn):
        f, _ = fn
        for i in range(12):
            try:
                hf_hub_download(repo, f, repo_type="dataset", local_dir=str(dst), token=tok)
                break
            except HfHubHTTPError as e:
                if "429" not in str(e) or i == 11:
                    raise
                time.sleep(60 + 15 * i)
        state["n"] += 1
        if state["n"] % 500 == 0:
            print(f"  {state['n']}/{len(todo)} files, {time.time() - state['t']:.0f}s", flush=True)
            vol.commit()

    with ThreadPoolExecutor(workers) as ex:
        list(ex.map(one, todo))
    vol.commit()


# ------------------------------------------------------------------------------------- BEAT2 / BEAT / GigaHands
@app.function(**FN, timeout=4 * 3600, cpu=4, memory=8192)
def beat2(limit: int = 0) -> dict:
    """BEAT2 (haiyangliu0/BEAT2, 20 GB): SMPL-X body+hands + FLAME face (30 fps npz), 16 kHz audio, TextGrids,
    emotion/semantic labels, all four languages. Step j4."""
    m, r = Meter(4, 8), root("beat2", limit)
    hf_get("haiyangliu0/BEAT2", r, allow=["*"] if limit == 0 else ["beat_english_v2.0.0/*"], limit=limit)
    langs = {}
    for d in sorted(r.glob("beat_*")):
        w = list(d.rglob("*.wav"))
        langs[d.name] = {"npz": len(list(d.rglob("*.npz"))), "wav": len(w), "hours": wav_hours(w)}
    return finish("beat2", limit, m, languages=langs, hours=round(sum(v["hours"] for v in langs.values()), 2),
                  source="hf haiyangliu0/BEAT2", plan_step="j4 (speech->body/hands/face gesture)")


@app.function(**FN, timeout=4 * 3600, cpu=4, memory=8192)
def beat(limit: int = 0) -> dict:
    """BEAT English (haiyangliu0/BEAT v0.2.1): ARKit-52 face (.json, 60 fps) + audio + transcripts only (no BVH)."""
    m, r = Meter(4, 8), root("beat", limit)
    allow = ["*.json", "*.wav", "*.TextGrid", "*.txt", "README.md"]
    hf_get("haiyangliu0/BEAT", r, allow=allow, limit=limit * 5 if limit else 0)
    w = list(r.rglob("*.wav"))
    js = list(r.rglob("*.json"))
    spk = sorted({p.parent.name for p in js})
    sample = None
    if js:  # describe one ARKit file (keys and frame count) so users know the layout
        d = json.loads(js[0].read_text())
        sample = {"file": js[0].name, "keys": list(d)[:10] if isinstance(d, dict) else type(d).__name__}
        if isinstance(d, dict) and "frames" in d:
            sample["frames"] = len(d["frames"])
            sample["frame0_keys"] = list(d["frames"][0])[:5] if d["frames"] else None
    return finish("beat", limit, m, wav=len(w), arkit_json=len(js), speakers=len(spk), hours=wav_hours(w),
                  arkit_sample=sample, source="hf haiyangliu0/BEAT beat_english_v0.2.1 (no .bvh)",
                  plan_step="r3 (fix the ARKit->head mapping)")


@app.function(**FN, timeout=4 * 3600, cpu=4, memory=8192)
def gigahands(limit: int = 0) -> dict:
    """GigaHands hand-motion annotations only: per-session hand_poses tars (3D keypoints, MANO params, cameras),
    text annotations and the session/video maps. No videos (1 TB). Step j4 (pen grip, finger motion)."""
    import tarfile

    m, r = Meter(4, 8), root("gigahands", limit)
    out = r / "hand_poses_extracted"
    n = 0
    if not (r / ".complete").exists():
        hf_get("freddie007/GigaHands", r, allow=["hand_poses/*", "annotations_v2.jsonl", "*.csv", "README.md"],
               limit=limit)
        for t in sorted((r / "hand_poses").glob("*.tar.gz")):  # unpack, then drop the tar to save space
            dst = out / t.name.replace(".tar.gz", "")
            dst.mkdir(parents=True, exist_ok=True)
            with tarfile.open(t) as tf:
                tf.extractall(dst, filter="data")
            t.unlink()
            n += 1
        (r / ".complete").write_text(time.strftime("%F %T"))
    tars = sorted(p for p in out.glob("*") if p.is_dir())
    ann = r / "annotations_v2.jsonl"
    return finish("gigahands", limit, m, sessions=len(tars), extracted_now=n,
                  annotations=sum(1 for _ in open(ann)) if ann.exists() else 0,
                  source="hf freddie007/GigaHands (hand_poses + annotations)", plan_step="j4 (hands)")


# -------------------------------------------------------------------------------------------------- LRW-AR
LRWAR_ZIP = "https://osf.io/download/wdrht/"
LRWAR_LIC = "https://osf.io/download/pfjgd/"


@app.function(**FN, timeout=3600, cpu=1, memory=4096)
def lrwar_chunk(paths: list, shard: str, limit: int) -> dict:
    """Prepare a chunk of LRW-AR clips into one tar shard: <key>.mp4 (face crop 256, 25 fps) .wav .npz .json."""
    import shutil
    import tarfile
    import tempfile

    from dsprep import process_clip

    m = Meter(1, 4)
    r = root("lrwar", limit)
    raw = DS / "lrwar" / "raw"
    dst = r / "shards" / f"{shard}.tar"
    dst.parent.mkdir(parents=True, exist_ok=True)
    if dst.exists():
        return {"shard": shard, "skipped": True, "usd": 0}
    tmp = Path(tempfile.mkdtemp())
    stats = {"ok": 0, "bad": {}, "sec": 0.0}
    with tarfile.open(str(dst) + ".part", "w") as tf:
        for rel in paths:
            parts = Path(rel).parts
            split = next((p for p in parts if p.lower() in ("train", "val", "test", "validation")), "unk")
            word = Path(rel).parent.name if Path(rel).parent.name.lower() != split.lower() else parts[-3]
            key = Path(rel).stem
            try:
                res = process_clip(raw / rel, tmp / key)
            except Exception as e:
                res = {"status": f"error:{type(e).__name__}"}
            if res["status"] != "ok":
                stats["bad"][res["status"]] = stats["bad"].get(res["status"], 0) + 1
                continue
            meta = {"key": key, "word": word, "split": split, "source": rel, **res}
            csv = (raw / rel).with_suffix(".csv")
            if csv.exists():  # LRW-AR's per-clip metadata, kept verbatim
                meta["lrwar_csv"] = csv.read_text(errors="replace")[:2000]
            (tmp / f"{key}.json").write_text(json.dumps(meta, ensure_ascii=False))
            for ext in ("mp4", "wav", "npz", "json"):
                tf.add(tmp / f"{key}.{ext}", arcname=f"{key}.{ext}")
            stats["ok"] += 1
            stats["sec"] += res["sec"]
    os.rename(str(dst) + ".part", dst)
    shutil.rmtree(tmp, ignore_errors=True)
    vol.commit()
    return {"shard": shard, **stats, "usd": m.usd()}


@app.function(**FN, timeout=6 * 3600, cpu=2, memory=4096)
def lrwar(limit: int = 0) -> dict:
    """LRW-AR (OSF rz49x): 100 MSA words, ~20k clips. All of it: face crops 25 fps, word labels, 16 kHz WAV."""
    import collections
    import subprocess

    m = Meter(2, 4)
    base = DS / "lrwar"
    raw = base / "raw"
    fetch(LRWAR_LIC, base / "license.txt")
    z = fetch(LRWAR_ZIP, base / "LRW-AR.zip")
    print(f"zip {z / 1e6:.0f} MB", flush=True)
    if not (raw / ".ok").exists():
        raw.mkdir(parents=True, exist_ok=True)
        subprocess.run(["unzip", "-q", "-o", str(base / "LRW-AR.zip"), "-d", str(raw)], check=True)
        (raw / ".ok").write_text("")
        vol.commit()
    vids = sorted(str(p.relative_to(raw)) for p in raw.rglob("*") if p.suffix.lower() in (".mp4", ".avi", ".mov"))
    other = collections.Counter(p.suffix.lower() for p in raw.rglob("*") if p.is_file())
    print("files by extension:", dict(other), flush=True)
    print("top dirs:", collections.Counter(Path(v).parts[0] for v in vids).most_common(10))
    print("depth-2 dirs:", collections.Counter("/".join(Path(v).parts[:2]) for v in vids).most_common(8))
    print("examples:", vids[:3], vids[-3:], flush=True)
    if limit:
        import random

        vids = random.Random(0).sample(vids, min(limit, len(vids)))
    chunks = [vids[i:i + 400] for i in range(0, len(vids), 400)]
    ok, sec, bad, usd = 0, 0.0, collections.Counter(), 0.0
    for res in lrwar_chunk.starmap([(c, f"lrwar-{i:04d}", limit) for i, c in enumerate(chunks)],
                                   return_exceptions=True):
        if isinstance(res, Exception):
            print("chunk failed:", repr(res)[:300], flush=True)
            bad["chunk_failed"] += 1
            continue
        ok += res.get("ok", 0)
        sec += res.get("sec", 0)
        usd += res["usd"]
        bad.update(res.get("bad", {}))
    vol.reload()
    return finish("lrwar", limit, m, extra_usd=usd, source_clips=len(vids), prepared_clips=ok,
                  rejected=dict(bad), hours=round(sec / 3600, 2), shards=len(chunks),
                  format="tar shards: <key>.mp4 256x256 25fps face crop, .wav 16k mono, .npz lips+box, .json label",
                  plan_step="r3 (MSA viseme check)")


# ------------------------------------------------------------------------------------------ Seamless Interaction
SI_BASE = "https://dl.fbaipublicfiles.com/seamless_interaction"
SI_TARGET_H = 30.0  # interaction hours (both sides of each pair are kept)


def _si_paths(fid, label, split):
    import importlib.util

    spec = importlib.util.spec_from_file_location("si_const", "/opt/si/src/seamless_interaction/constants.py")
    c = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(c)
    F = c.ALL_FEATURES
    b = f"{SI_BASE}/{label}/{split}"
    out = [f"audio/{fid}.wav"]
    for g in ("smplh", "boxes_and_keypoints", "movement_v4"):
        out += [f"{g}/{f}/{fid}.npy" for f in F[g]]
    out += [f"metadata/{t}/{fid}.jsonl" for t in F["metadata"]]
    out += [f"annotations/{t}/{fid}.json" for t in F["annotations"]]
    return [(f"{b}/{p}", p) for p in out]


@app.function(**FN, timeout=3600, cpu=1, memory=2048)
def si_pair(fids: list, label: str, split: str, limit: int) -> dict:
    import requests
    import soundfile as sf

    m = Meter(1, 2)
    r = root("seamless", limit) / label / split
    got, miss, sec = 0, 0, []
    ss = requests.Session()
    for fid in fids:
        for url, rel in _si_paths(fid, label, split):
            dst = r / rel
            if dst.exists():
                got += 1
                continue
            dst.parent.mkdir(parents=True, exist_ok=True)
            resp = ss.get(url, timeout=120)
            if resp.status_code == 200:
                dst.write_bytes(resp.content)
                got += 1
            else:
                miss += 1  # optional modalities (transcript, annotations, movement_v4) may be absent
        w = r / "audio" / f"{fid}.wav"
        sec.append(sf.info(str(w)).duration if w.exists() else 0.0)
    vol.commit()
    return {"files": got, "missing": miss, "sec": min(sec) if sec else 0.0, "usd": m.usd()}


@app.function(**FN, timeout=6 * 3600, cpu=2, memory=4096)
def seamless(limit: int = 0) -> dict:
    """Seamless Interaction subset (~30 interaction-hours, both people of each pair): SMPL-H body+hands,
    face/head/gaze movement features (v4), keypoints, VAD + transcripts, annotations, audio. No video.
    Pairs from both labels (improvised, naturalistic), train split. Step j4 (listening behaviour)."""
    import random

    import pandas as pd

    m = Meter(2, 4)
    fl = pd.read_csv("/opt/si/assets/filelist.csv")
    fl = fl[(fl.split == "train") & (fl.has_imitator_movement == 1)]
    fl["ikey"] = fl.file_id.str.rsplit("_", n=1).str[0]
    pairs = [(g.file_id.tolist(), g.label.iloc[0]) for _, g in fl.groupby("ikey") if len(g) == 2]
    random.Random(0).shuffle(pairs)
    pairs.sort(key=lambda p: p[1])  # stable: alternate labels below
    imp = [p for p in pairs if p[1] == "improvised"]
    nat = [p for p in pairs if p[1] == "naturalistic"]
    order = [x for ab in zip(imp, nat) for x in ab]
    print(f"pairs available: improvised {len(imp)}, naturalistic {len(nat)}", flush=True)
    target = SI_TARGET_H * 3600 if not limit else 1
    done_sec, i, files, miss, usd, used = 0.0, 0, 0, 0, 0.0, []
    batch = 2 if limit else 64
    while done_sec < target and i < len(order):
        chunk = order[i:i + batch]
        i += batch
        for (fids, label), res in zip(chunk, si_pair.starmap([(f, l, "train", limit) for f, l in chunk],
                                                             return_exceptions=True)):
            if isinstance(res, Exception):
                print("pair failed:", fids, repr(res)[:200], flush=True)
                continue
            done_sec += res["sec"]
            files += res["files"]
            miss += res["missing"]
            usd += res["usd"]
            used.append({"file_ids": fids, "label": label, "sec": round(res["sec"], 1)})
        print(f"progress: {len(used)} pairs, {done_sec / 3600:.2f} h", flush=True)
        if limit:
            break
    vol.reload()
    r = root("seamless", limit)
    (r / "pairs.json").write_text(json.dumps(used, indent=0))
    return finish("seamless", limit, m, extra_usd=usd, pairs=len(used), interaction_hours=round(done_sec / 3600, 2),
                  person_hours=round(2 * done_sec / 3600, 2), files_ok=files, optional_missing=miss,
                  source=f"{SI_BASE} (filelist from seamless_interaction@{SI_COMMIT[:8]})",
                  plan_step="j4 (listening: nods, gaze)")


# -------------------------------------------------------------------------------------------------- CMU Panoptic
PANOPTIC = "http://domedb.perception.cs.cmu.edu/webdata/dataset"
PAN_SEQS = ["170221_haggling_b1", "170221_haggling_m2", "170224_haggling_a1", "170224_haggling_b2",
            "170228_haggling_a2", "170228_haggling_b1", "170404_haggling_a1", "170404_haggling_b2",
            "170407_haggling_a2", "170407_haggling_b1"]
PAN_VIEWS = [0, 4, 8, 12, 16, 20, 24, 28]  # 8 of the 31 HD cameras, spread around the dome
PAN_TARS = ["hdPose3d_stage1_coco19.tar", "hdFace3d.tar", "hdHand3d.tar", "hdMeshTrack_face.tar"]


@app.function(**FN, timeout=3 * 3600, cpu=1, memory=2048)
def pan_file(seq: str, rel: str, limit: int) -> dict:
    m = Meter(1, 2)
    dst = root("panoptic", limit) / seq / rel
    try:
        n = fetch(f"{PANOPTIC}/{seq}/{rel}", dst)
    except Exception as e:
        return {"rel": f"{seq}/{rel}", "error": str(e)[:200], "usd": m.usd()}
    vol.commit()
    return {"rel": f"{seq}/{rel}", "bytes": n, "usd": m.usd()}


@app.function(**FN, timeout=6 * 3600, cpu=2, memory=4096)
def panoptic(limit: int = 0) -> dict:
    """CMU Panoptic Studio haggling: 10 sequences x 8 HD views (1920x1080, 29.97 fps) + calibration + 3D body,
    face and hand keypoints + face mesh tracks. No VGA, no Kinect. Step j0 (multi-view talking/gesturing bodies)."""
    import shutil
    import subprocess

    m = Meter(2, 4)
    seqs = PAN_SEQS[:1] if limit else PAN_SEQS
    views = PAN_VIEWS[:1] if limit else PAN_VIEWS
    jobs = []
    for s in seqs:
        jobs.append((s, f"calibration_{s}.json", limit))
        jobs += [(s, t, limit) for t in (PAN_TARS[:1] if limit else PAN_TARS)]
        jobs += [(s, f"videos/hd_shared_crf20/hd_00_{v:02d}.mp4", limit) for v in views]
    usd, errs, tot = 0.0, [], 0
    for res in pan_file.starmap(jobs, return_exceptions=True):
        if isinstance(res, Exception):
            errs.append(repr(res)[:200])
            continue
        usd += res["usd"]
        if "error" in res:
            errs.append(res["rel"] + ": " + res["error"])
        else:
            tot += res["bytes"]
    vol.reload()
    r = root("panoptic", limit)
    info = {}
    for s in seqs:  # keypoint tars stay packed: unpacked they are ~one json per frame (volume file-count limit)
        for d in (r / s).glob("*"):
            if d.is_dir() and d.name != "videos":
                shutil.rmtree(d)
        for x in (r / s).glob("*.tar.x"):
            x.unlink()
        v = r / s / "videos/hd_shared_crf20" / f"hd_00_{views[0]:02d}.mp4"
        if v.exists() and not info:
            p = subprocess.run(["ffprobe", "-v", "error", "-show_entries", "stream=codec_type,width,height,"
                                "r_frame_rate,duration,sample_rate", "-of", "json", str(v)], capture_output=True,
                               text=True)
            info = json.loads(p.stdout or "{}")
    hours = 0.0
    for st in info.get("streams", []):
        if st.get("codec_type") == "video" and st.get("duration"):
            hours = round(float(st["duration"]) * len(seqs) / 3600, 2)
    return finish("panoptic", limit, m, extra_usd=usd, sequences=seqs, hd_views=views, downloaded_gb=round(tot / 1e9, 1),
                  errors=errs, video_streams=info.get("streams"), approx_capture_hours=hours,
                  source=PANOPTIC, plan_step="j0 (benchmark full-body methods)")


# ------------------------------------------------------------------------------------------ UBC-Fashion
UBC = "https://vision.cs.ubc.ca/datasets/fashion/resources/fashion_dataset"


@app.function(**FN, timeout=3 * 3600, cpu=2, memory=4096)
def ubcfashion(limit: int = 0) -> dict:
    """UBC-Fashion subset: 80 videos (60 train list + 20 test list, seeded) of models turning 360 deg in loose
    clothing, original resolution. Step j0 (jacket / loose-clothing test)."""
    import random
    import subprocess
    from concurrent.futures import ThreadPoolExecutor

    import requests

    m = Meter(2, 4)
    r = root("ubcfashion", limit)
    pick = []
    for lst, k in (("fashion_train.txt", 60), ("fashion_test.txt", 20)):
        urls = [u.strip() for u in requests.get(f"{UBC}/{lst}", timeout=60).text.split() if u.strip()]
        (r / lst).write_text("\n".join(urls))
        sel = random.Random(0).sample(urls, min(k, len(urls)))
        pick += [(lst.split("_")[1].split(".")[0], u) for u in (sel[:max(1, limit // 2)] if limit else sel)]

    def one(su):
        split, u = su
        dst = r / split / Path(u).name
        try:
            fetch(u, dst)
            return dst
        except Exception as e:
            print("fail", u, str(e)[:120])
            return None

    with ThreadPoolExecutor(8) as ex:
        got = [p for p in ex.map(one, pick) if p]
    secs, res = 0.0, set()
    for p in got:
        q = subprocess.run(["ffprobe", "-v", "error", "-select_streams", "v:0", "-show_entries",
                            "stream=width,height,duration", "-of", "csv=p=0", str(p)], capture_output=True, text=True)
        try:
            w, h, d = q.stdout.strip().split(",")[:3]
            secs += float(d)
            res.add(f"{w}x{h}")
        except Exception:
            pass
    (r / "selected.json").write_text(json.dumps([{"split": s, "url": u} for s, u in pick], indent=0))
    return finish("ubcfashion", limit, m, videos=len(got), of_selected=len(pick), minutes=round(secs / 60, 1),
                  resolutions=sorted(res), source=UBC, plan_step="j0 (jacket / loose clothing on a 360 turn)")


# ------------------------------------------------------------------------------------------ GaussianAvatar sample
GA_SHARE = ("https://hiteducn0-my.sharepoint.com/:f:/g/personal/lx_hu_hit_edu_cn/"
            "EsGcL5JGKhVGnaAtJ-rb1sQBR4MwkdJ9EWqJBIdd2mpi2w?e=KnloBM")


def sharepoint_list(share_url: str):
    """List an anonymous OneDrive-for-Business folder share (recursive): [(server_path, size, download_url)]."""
    import re
    import urllib.parse

    import requests

    ss = requests.Session()
    ss.headers["User-Agent"] = "Mozilla/5.0"
    try:
        r = ss.get(share_url, timeout=60, allow_redirects=True)
    except requests.RequestException as e:
        raise RuntimeError(f"sharepoint landing failed: {type(e).__name__}: {str(e)[:300]}") from None
    print("sharepoint: redirects", [h.status_code for h in r.history], "->", r.status_code,
          urllib.parse.urlparse(r.url).netloc + urllib.parse.urlparse(r.url).path[:80], flush=True)
    q = urllib.parse.parse_qs(urllib.parse.urlparse(r.url).query)
    folder = (q.get("id") or [None])[0]
    if not folder:
        mm = re.search(r'"rootFolder"\s*:\s*"([^"]+)"', r.text) or re.search(r'[?&]id=([^&"\\]+)', r.text)
        folder = urllib.parse.unquote(mm.group(1)).replace("\\u002f", "/") if mm else None
    print("sharepoint: landing", r.status_code, "folder found:", bool(folder), flush=True)
    host = "/".join(r.url.split("/")[:3])
    site = "/".join(urllib.parse.urlparse(r.url).path.split("/")[:3])
    out = []

    def walk(f, depth=0):
        api = f"{host}{site}/_api/web/GetFolderByServerRelativeUrl('{urllib.parse.quote(f)}')"
        h = {"Accept": "application/json;odata=nometadata"}
        jf = ss.get(api + "/Files", headers=h, timeout=60)
        print("sharepoint: files", jf.status_code, flush=True)
        for it in jf.json().get("value", []):
            out.append((it["ServerRelativeUrl"], int(it["Length"]),
                        f"{host}{site}/_layouts/15/download.aspx?SourceUrl={urllib.parse.quote(it['ServerRelativeUrl'])}"))
        if depth < 3:
            for it in ss.get(api + "/Folders", headers=h, timeout=60).json().get("value", []):
                walk(it["ServerRelativeUrl"], depth + 1)

    if folder:
        walk(folder)
    return out, ss


@app.function(**FN, timeout=3 * 3600, cpu=2, memory=4096)
def gasample(limit: int = 0) -> dict:
    """GaussianAvatar sample data (OneDrive): assets.zip + gs_data.zip (processed People-Snapshot / DynVideo clips
    with SMPL fits). pretrained_models.zip is skipped. Step j0 sanity test."""
    import subprocess

    m = Meter(2, 4)
    r = root("gasample", limit)
    files, ss = sharepoint_list(GA_SHARE)
    print("listing:", [(Path(p).name, round(n / 1e9, 2)) for p, n, _ in files], flush=True)
    want = [f for f in files if Path(f[0]).name in ("assets.zip", "gs_data.zip")]
    if limit:
        want = sorted(want, key=lambda f: f[1])[:1]
    got = []
    for p, n, url in want:
        dst = r / Path(p).name
        if not (dst.exists() and dst.stat().st_size == n):
            with ss.get(url, stream=True, timeout=300) as resp:
                resp.raise_for_status()
                with open(dst, "wb") as f:
                    for b in resp.iter_content(1 << 22):
                        f.write(b)
        ok = dst.stat().st_size == n
        if ok and not (r / (dst.stem + ".x")).exists():
            subprocess.run(["unzip", "-q", "-o", str(dst), "-d", str(r / dst.stem)], check=True)
            (r / (dst.stem + ".x")).write_text("")
        got.append({"file": dst.name, "bytes": dst.stat().st_size, "complete": ok})
    subjects = sorted({p.name for p in (r / "gs_data").glob("*/*") if p.is_dir()}) if (r / "gs_data").exists() else []
    return finish("gasample", limit, m, listing=[(Path(p).name, n) for p, n, _ in files], downloaded=got,
                  subjects=subjects, source="GaussianAvatar README OneDrive share", plan_step="j0 sanity test")


# ------------------------------------------------------------------------------------------ ViSpeR / MuAViC (metadata)
def yt_try(ids, out: Path, extra=None):
    """Download a few YouTube videos (<=720p mp4). Returns per-id result. Gentle: sequential, sleeps between."""
    import subprocess

    res = {}
    for vid in ids:
        args = ["yt-dlp", "-q", "--no-warnings", "-f", "bv*[height<=720][ext=mp4]+ba[ext=m4a]/b[height<=720]/b",
                "--merge-output-format", "mp4", "-o", str(out / "%(id)s.%(ext)s"), "--sleep-requests", "1",
                "--retries", "2"] + (extra or []) + [f"https://www.youtube.com/watch?v={vid}"]
        p = subprocess.run(args, capture_output=True, text=True, timeout=900)
        f = list(out.glob(f"{vid}.*"))
        res[vid] = "ok" if (p.returncode == 0 and f) else ("err: " + (p.stderr.strip().splitlines() or ["?"])[-1][:200])
        time.sleep(3)
    return res


@app.function(**FN, timeout=2 * 3600, cpu=2, memory=8192)
def visper_meta(limit: int = 0) -> dict:
    """ViSpeR Arabic metadata (tiiuae/visper: arabic_{train,test}.tar.gz + video-id lists), unpacked; layout report;
    one gentle YouTube download test (3 videos) from Modal."""
    import collections
    import subprocess

    m = Meter(2, 8)
    r = DS / "visper_ar" / "meta"
    hf_get("tiiuae/visper", r, allow=["arabic_*", "videos_ids_*_ar.txt", "README.md"])
    for t in r.glob("arabic_*.tar.gz"):
        dst = r / t.name.replace(".tar.gz", "")
        if not (dst / ".ok").exists():
            dst.mkdir(exist_ok=True)
            subprocess.run(["tar", "xzf", str(t), "-C", str(dst)], check=True)
            (dst / ".ok").write_text("")
    vol.commit()
    files = [p for p in r.rglob("*") if p.is_file()]
    ext = collections.Counter(p.suffix for p in files)
    print("ext:", dict(ext), flush=True)
    print("dirs:", collections.Counter(str(p.parent.relative_to(r)) for p in files).most_common(15), flush=True)
    for p in sorted(files)[:4] + [f for f in files if f.suffix in (".csv", ".json", ".txt", ".tsv")][:6]:
        print(f"--- {p.relative_to(r)} ({p.stat().st_size} B)")
        print(p.read_text(errors="replace")[:800])
    ids = {}
    for t in r.glob("videos_ids_*_ar.txt"):
        ids[t.name] = [x.strip() for x in t.read_text().split() if x.strip()]
        print(t.name, len(ids[t.name]), "ids; first:", ids[t.name][:3])
    test_ids = (ids.get("videos_ids_tedx_test_ar.txt") or next(iter(ids.values()), []))[:3]
    yt = DS / "visper_ar" / "_yttest"
    yt.mkdir(parents=True, exist_ok=True)
    res = yt_try(test_ids, yt)
    print("YouTube test (Modal):", res, flush=True)
    return finish("visper_ar", 0, m, id_lists={k: len(v) for k, v in ids.items()}, youtube_test_modal=res,
                  meta_files=len(files), plan_step="r-m / r3")


@app.function(**FN, timeout=2 * 3600, cpu=2, memory=8192)
def muavic_meta(limit: int = 0) -> dict:
    """mTEDx Arabic (OpenSLR 100, 3.7 GB): audio, segments, transcripts; talks are YouTube ids (MuAViC 'ar')."""
    import collections
    import subprocess

    m = Meter(2, 8)
    r = DS / "muavic_ar"
    fetch("https://www.openslr.org/resources/100/mtedx_ar-ar.tgz", r / "mtedx_ar-ar.tgz")
    if not (r / "mtedx" / ".ok").exists():
        (r / "mtedx").mkdir(parents=True, exist_ok=True)
        subprocess.run(["tar", "xzf", str(r / "mtedx_ar-ar.tgz"), "-C", str(r / "mtedx")], check=True)
        (r / "mtedx" / ".ok").write_text("")
        vol.commit()
    files = [p for p in (r / "mtedx").rglob("*") if p.is_file()]
    print("ext:", dict(collections.Counter(p.suffix for p in files)), flush=True)
    print("dirs:", collections.Counter(str(p.parent.relative_to(r)) for p in files).most_common(12), flush=True)
    for p in [f for f in files if f.suffix in (".yaml", ".ar", ".txt", ".seg", ".tsv")][:5]:
        print(f"--- {p.relative_to(r)}\n" + p.read_text(errors="replace")[:600])
    return finish("muavic_ar", 0, m, files=len(files), plan_step="r-m (Arabic lip-sync eval)")


@app.function(**FN, timeout=24 * 3600, cpu=4, memory=8192)
def hfseq(limit: int = 0) -> dict:
    """BEAT2 then BEAT in one container, one after the other, so they share HF's anonymous rate limit politely."""
    a = beat2.local(limit)
    b = beat.local(limit)
    return {"beat2": a, "beat": b, "est_cost_usd": round(a["est_cost_usd"] + b["est_cost_usd"], 3)}


@app.function(**FN, timeout=3600, cpu=2, memory=2048)
def si_flac(paths: list) -> dict:
    """WAV -> 16 kHz mono FLAC (verified by duration), then delete the WAV."""
    import subprocess

    import soundfile as sf

    m = Meter(2, 2)
    done, saved = 0, 0
    for p in map(Path, paths):
        f = p.with_suffix(".flac")
        if not p.exists():
            continue
        subprocess.run(["ffmpeg", "-v", "error", "-y", "-i", str(p), "-ac", "1", "-ar", "16000", "-c:a", "flac",
                        str(f)], check=True)
        if abs(sf.info(str(f)).duration - sf.info(str(p)).duration) < 0.1:
            saved += p.stat().st_size - f.stat().st_size
            p.unlink()
            done += 1
    vol.commit()
    return {"done": done, "saved": saved, "usd": m.usd()}


@app.function(**FN, timeout=3 * 3600, cpu=2, memory=4096)
def seamless_slim(limit: int = 0) -> dict:
    """Shrink the Seamless subset: audio to 16 kHz mono FLAC; drop movement_v4/hypernet_features (inputs for
    Meta's own renderer, not needed for listening behaviour; head/gaze/expression/FAU codes are kept)."""
    import shutil

    m = Meter(2, 4)
    sroot = DS / "seamless"
    before = du(sroot)[1]
    hn = 0
    for d in sroot.glob("*/train/movement_v4/hypernet_features"):
        hn += du(d)[1]
        shutil.rmtree(d)
    vol.commit()
    wavs = sorted(str(p) for p in sroot.glob("*/train/audio/*.wav"))
    if limit:
        wavs = wavs[:limit]
    usd = 0.0
    for r in si_flac.map([wavs[i:i + 25] for i in range(0, len(wavs), 25)], return_exceptions=True):
        if isinstance(r, Exception):
            print("flac chunk failed:", repr(r)[:200], flush=True)
            continue
        usd += r["usd"]
    vol.reload()
    after = du(sroot)[1]
    left = len(list(sroot.glob("*/train/audio/*.wav")))
    res = {"before_gb": round(before / 1e9, 1), "after_gb": round(after / 1e9, 1),
           "hypernet_removed_gb": round(hn / 1e9, 1), "wav_left": left, "est_cost_usd": round(m.usd() + usd, 3)}
    print("SLIM", res, flush=True)
    man = sroot / "_manifest.json"
    if man.exists():
        d = json.loads(man.read_text())
        d.update({"gb": res["after_gb"], "bytes": after, "slimmed": res,
                  "est_cost_usd": round(d.get("est_cost_usd", 0) + res["est_cost_usd"], 3)})
        man.write_text(json.dumps(d, indent=1))
        vol.commit()
    return res


@app.function(**FN, timeout=3600, cpu=2, memory=4096)
def cleanup(limit: int = 0) -> dict:
    """Free volume inodes (Modal v1 volumes cap the file count): drop Panoptic's unpacked keypoint folders and its
    tiny sample, and LRW-AR's unpacked raw clips (the zip and the prepared shards stay)."""
    import shutil

    m = Meter(2, 4)
    gone = {}
    targets = [DS / "panoptic" / "_tiny", DS / "lrwar" / "raw"]
    targets += [d for s in (DS / "panoptic").glob("1*_haggling_*") for d in s.iterdir()
                if d.is_dir() and d.name != "videos"]
    for d in targets:
        if d.exists():
            n, b = du(d)
            shutil.rmtree(d)
            gone[str(d.relative_to(DS))] = n
    for x in (DS / "panoptic").glob("*/*.tar.x"):
        x.unlink()
    vol.commit()
    counts = {d.name: du(d)[0] for d in sorted(DS.iterdir()) if d.is_dir()}
    print("removed files:", sum(gone.values()), gone, flush=True)
    print("files per dataset now:", counts, "total", sum(counts.values()), flush=True)
    return {"removed": gone, "files_now": counts, "est_cost_usd": round(m.usd(), 3)}


@app.function(**FN, timeout=3600, cpu=2, memory=4096)
def finalize(limit: int = 0) -> dict:
    """Delete source tarballs that are already unpacked (ViSpeR arabic_*.tar.gz, mTEDx tgz); mTEDx hours from its
    segment yaml; per-dataset size table."""
    import re

    m = Meter(2, 4)
    freed = 0
    for t in list((DS / "visper_ar" / "meta").glob("arabic_*.tar.gz")) + [DS / "muavic_ar" / "mtedx_ar-ar.tgz"]:
        if t.exists():
            freed += t.stat().st_size
            t.unlink()
    vol.commit()
    hours = {}
    for y in (DS / "muavic_ar" / "mtedx").rglob("*.yaml"):
        durs = [float(x) for x in re.findall(r"duration:\s*([0-9.]+)", y.read_text())]
        hours[y.stem] = {"segments": len(durs), "hours": round(sum(durs) / 3600, 2)}
    man = DS / "muavic_ar" / "_manifest.json"
    if man.exists():
        d = json.loads(man.read_text())
        n, b = du(DS / "muavic_ar")
        d.update({"segments_by_split": hours, "hours": round(sum(v["hours"] for v in hours.values()), 2),
                  "files": n, "bytes": b, "gb": round(b / 1e9, 2), "talks": len(list((DS / "muavic_ar").rglob("*.flac"))),
                  "content": "mTEDx ar-ar: talk audio (flac), segment yaml with timings, Arabic transcripts; no video"})
        man.write_text(json.dumps(d, indent=1, ensure_ascii=False))
    vol.commit()
    sizes = {d.name: round(du(d)[1] / 1e9, 2) for d in sorted(DS.iterdir()) if d.is_dir()}
    res = {"freed_gb": round(freed / 1e9, 2), "mtedx": hours, "gb_per_dataset": sizes,
           "total_gb": round(sum(sizes.values()), 1), "est_cost_usd": round(m.usd(), 3)}
    print("FINAL", json.dumps(res), flush=True)
    return res


@app.function(**FN, timeout=3600, cpu=2, memory=4096)
def voldu(limit: int = 0) -> dict:
    """Sizes on the volume per dataset (and per Seamless feature). limit=1 also drops Seamless's per-frame mesh
    vertices (movement_v4/pred_vertices), which can be recomputed and are not needed for listening behaviour."""
    import collections
    import shutil

    m = Meter(2, 4)
    out = {}
    for d in sorted(p for p in DS.iterdir() if p.is_dir()):
        out[d.name] = round(du(d)[1] / 1e9, 2)
    print("GB per dataset:", out, flush=True)
    feat = collections.Counter()
    sroot = DS / "seamless"
    for f in sroot.rglob("*"):
        if f.is_file():
            rel = f.relative_to(sroot).parts
            feat["/".join(rel[2:4]) if len(rel) > 4 else "/".join(rel[2:3])] += f.stat().st_size
    top = {k: round(v / 1e9, 2) for k, v in feat.most_common(15)}
    print("Seamless GB by feature:", top, flush=True)
    trimmed = 0.0
    pv = feat.get("movement_v4/pred_vertices", 0)
    print(f"pred_vertices share of Seamless: {pv / max(1, sum(feat.values())):.0%}", flush=True)
    if limit and pv > 0.4 * sum(feat.values()):  # trim only if it is the bulk
        for d in sroot.glob("*/*/movement_v4/pred_vertices"):
            trimmed += du(d)[1]
            shutil.rmtree(d)
        vol.commit()
        print(f"trimmed {trimmed / 1e9:.1f} GB of pred_vertices", flush=True)
    return {"gb_per_dataset": out, "seamless_by_feature": top, "trimmed_gb": round(trimmed / 1e9, 1),
            "est_cost_usd": round(m.usd(), 3)}


STAGES = {"finalize": finalize, "cleanup": cleanup, "seamless_slim": seamless_slim, "hfseq": hfseq, "voldu": voldu, "beat2": beat2, "beat": beat, "gigahands": gigahands, "lrwar": lrwar, "seamless": seamless,
          "panoptic": panoptic, "ubcfashion": ubcfashion, "gasample": gasample, "visper_meta": visper_meta,
          "muavic_meta": muavic_meta}


@app.local_entrypoint()
def main(stage: str, limit: int = 0):
    t = time.time()
    res = STAGES[stage].remote(limit)
    print(json.dumps(res, indent=1, default=str, ensure_ascii=False)[:20000])
    print(f"STAGE {stage} limit={limit} wall {time.time() - t:.0f}s est_cost ${res.get('est_cost_usd')}")
