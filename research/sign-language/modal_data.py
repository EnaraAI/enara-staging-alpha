"""enara-sign-data: one-off data job for the sign-language track (accessibility plan, Dec 2026). CPU only, no training.

Fetches two public Google Drive folders into the Modal Volume "enara-sign-data" and turns every clip into hand and body
position data (MediaPipe Holistic: 33 pose + 21 left-hand + 21 right-hand landmarks, x/y/z, float16, NaN where not seen).

  - KArSL raw videos, only the KArSL-100 signs (IDs 0071-0170). If the folder only holds archives with all 502 signs and the
    total is over ~40 GB, nothing is downloaded and the structure and sizes are reported instead.
  - Isharah public sample (the full Isharah set needs a registration).

Stages (all run by `modal run research/sign-language/modal_data.py`, see .github/workflows/sign-data.yml):
  plan      list the Drive folders (one listing per folder, files one by one: gdown's folder download stops at 50 files),
            estimate sizes, decide what to fetch; writes /plan.json
  download  gdown per file, retry with backoff on Drive quota errors, files already in the volume are skipped
  unpack    only if a source came as archives
  extract   MediaPipe Holistic per clip, .map over small batches, CPU only
  manifest  exact counts and sizes; writes /manifest.json and /labels.csv

Run one stage set with --stage plan | download | all (default all). Only counts and paths are printed.
"""
import hashlib
import html as htmllib
import json
import os
import pathlib
import random
import re
import time

import modal

APP_NAME = "enara-sign-data"
VOL_NAME = "enara-sign-data"
DATA = "/data"

KARSL_RAW = "1R8ZI6a1xgRNqUThDFA-X4RT7FJh9WeRr"
KARSL100_FRAMES = "1s79m5iD_guAWtiQ-tButqZNWXYPQJPCa"  # reported only (alternative if the raw folder is too big)
ISHARAH_SAMPLE = "1rWb4SKT1GqA5Y6_S_0Vb-H9AaX1kBSWf"
SIGN_LO, SIGN_HI = 71, 170  # KArSL-100
KARSL_CAP_GB = 40.0
ISHARAH_CAP_GB = 15.0

VIDEO = (".mp4", ".avi", ".mkv", ".mov", ".webm", ".m4v", ".mpg", ".mpeg", ".wmv")
ARCHIVE = (".zip", ".rar", ".7z", ".tar", ".gz", ".tgz", ".bz2", ".xz")
IMAGE = (".jpg", ".jpeg", ".png", ".bmp")
SKIP_PART = re.compile(r"depth|skelet|joint|infrared|\bir\b", re.I)
GB = 1024 ** 3

vol = modal.Volume.from_name(VOL_NAME, create_if_missing=True)
dl_image = (modal.Image.debian_slim(python_version="3.11")
            .apt_install("unar")
            .pip_install("gdown==5.2.0", "requests==2.32.3"))
kp_image = (modal.Image.debian_slim(python_version="3.11")
            .apt_install("libgl1", "libglib2.0-0")
            .pip_install("mediapipe==0.10.14", "numpy==1.26.4"))
app = modal.App(APP_NAME)


# ----------------------------------------------------------------------------------------------------------------- helpers
def kind_of(name: str) -> str:
    n = name.lower()
    if n.endswith(VIDEO):
        return "video"
    if n.endswith(ARCHIVE) or re.search(r"\.(part\d+\.rar|z\d\d|r\d\d|\d{3})$", n):
        return "archive"
    if n.endswith(IMAGE):
        return "image"
    return "other"


def folder_sign(name: str):
    return int(name) if re.fullmatch(r"\d{4}", name) and 1 <= int(name) <= 502 else None


def file_sign(name: str):
    for t in re.findall(r"(?<!\d)(\d{4})(?!\d)", name):
        if 1 <= int(t) <= 502:
            return int(t)
    return None


def in_range(s) -> bool:
    return s is not None and SIGN_LO <= s <= SIGN_HI


def signer_of(rel: str) -> str:
    parts = rel.split("/")
    for p in parts[:-1]:
        if re.fullmatch(r"\d{2}", p) or re.fullmatch(r"(?i)(signer|user|s|p)[_ -]?\d{1,3}", p):
            return p
    m = re.match(r"(?i)^((?:signer|user|s|p)?[_-]?\d{2})_", parts[-1])
    return m.group(1) if m else ""


def split_of(rel: str) -> str:
    for p in rel.lower().split("/"):
        if p in ("train", "test", "val", "dev", "validation"):
            return p
    return ""


def _clean(name: str) -> str:
    return name.replace("/", "_").strip() or "_"


def _session():
    import requests
    s = requests.Session()
    s.headers["User-Agent"] = "Mozilla/5.0 (X11; Linux x86_64) research-data-fetch"
    return s


def _get(sess, url, **kw):
    for i in range(6):
        try:
            r = sess.get(url, timeout=90, **kw)
            if r.status_code in (429, 500, 502, 503, 504):
                raise IOError(f"http {r.status_code}")
            return r
        except Exception:  # noqa: BLE001
            if i == 5:
                raise
            time.sleep(min(300, 15 * 2 ** i) + random.random() * 5)


ENTRY = re.compile(r'<div class="flip-entry" id="entry-([\w-]+)".*?<a href="([^"]+)".*?'
                   r'<div class="flip-entry-title">(.*?)</div>', re.S)


def list_folder(sess, fid):
    """Direct children of a public folder: [{id, name, folder}], via the folder's embedded view (one request)."""
    r = _get(sess, "https://drive.google.com/embeddedfolderview", params={"id": fid})
    if r.status_code != 200:
        return None
    return [{"id": i, "name": _clean(htmllib.unescape(n)), "folder": "/folders/" in h} for i, h, n in ENTRY.findall(r.text)]


def gdown_list(fid):
    """Fallback listing through gdown (recursive; Drive shows at most 50 entries per folder this way)."""
    import gdown
    got = gdown.download_folder(id=fid, skip_download=True, quiet=True, remaining_ok=True) or []
    out = []
    for f in got:
        rel = "/".join(pathlib.PurePosixPath(f.path).parts[1:]) or pathlib.PurePosixPath(f.path).name
        out.append({"id": f.id, "rel": rel})
    return out


def walk(sess, root, prune=None, max_listings=2500, max_depth=99):
    files, folders, truncated, st = [], [], [], {"listings": 0, "pruned": 0, "cap_hit": False, "fallback": False}
    stack = [(root, "", None, 0)]
    while stack:
        fid, rel, sign, depth = stack.pop()
        if st["listings"] >= max_listings:
            st["cap_hit"] = True
            break
        st["listings"] += 1
        entries = list_folder(sess, fid)
        if entries is None or (not entries and depth == 0):
            st["fallback"] = True
            for f in gdown_list(fid):
                p = f"{rel}/{f['rel']}" if rel else f["rel"]
                files.append({"id": f["id"], "rel": p, "sign": sign or file_sign(f["rel"]), "kind": kind_of(p)})
            continue
        folders.append({"rel": rel or ".", "n": len(entries), "dirs": sum(e["folder"] for e in entries)})
        if len(entries) == 50:
            truncated.append(rel or ".")
        for e in entries:
            p = f"{rel}/{e['name']}" if rel else e["name"]
            if e["folder"]:
                if prune and prune(e["name"]):
                    st["pruned"] += 1
                    continue
                if depth + 1 <= max_depth:
                    stack.append((e["id"], p, folder_sign(e["name"]) or sign, depth + 1))
            else:
                files.append({"id": e["id"], "rel": p, "sign": sign or file_sign(e["name"]), "kind": kind_of(e["name"])})
        time.sleep(0.25)
    return files, folders, truncated, st


SIZE = re.compile(r"uc-name-size.*?\(([\d.]+)\s*([KMGT]?)B?\)", re.S)


def probe_size(sess, fid):
    """Bytes of one Drive file without downloading it (header, or the size on Drive's large-file warning page); -1 unknown."""
    try:
        r = _get(sess, "https://drive.usercontent.google.com/download", params={"id": fid, "export": "download"}, stream=True)
        ct = r.headers.get("content-type", "")
        if "text/html" not in ct:
            n = int(r.headers.get("content-length", -1))
            r.close()
            return n
        txt = r.text
        m = SIZE.search(txt)
        if not m:
            return -1
        mult = {"": 1, "K": 1024, "M": 1024 ** 2, "G": GB, "T": 1024 ** 4}[m.group(2)]
        return int(float(m.group(1)) * mult)
    except Exception:  # noqa: BLE001
        return -1


def estimate(sess, items, sample=40):
    if not items:
        return 0, 0
    pick = items if len(items) <= sample else random.Random(7).sample(items, sample)
    sizes = []
    for it in pick:
        n = probe_size(sess, it["id"])
        it["size"] = n
        if n >= 0:
            sizes.append(n)
        time.sleep(0.3)
    if not sizes:
        return -1, len(pick)
    return int(sum(sizes) / len(sizes) * len(items)), len(sizes)


def tree_summary(folders, depth=2, limit=40):
    rows = [f for f in folders if f["rel"] == "." or f["rel"].count("/") < depth]
    return [f"{f['rel']}  ({f['n']} entries, {f['dirs']} folders)" for f in sorted(rows, key=lambda f: f["rel"])[:limit]]


def kinds(files):
    out = {}
    for f in files:
        out[f["kind"]] = out.get(f["kind"], 0) + 1
    return out


def raw_dest(source, rel):
    return f"{DATA}/raw/{source}/{rel}"


def kp_dest(raw_path):
    rel = os.path.relpath(raw_path, f"{DATA}/raw")
    return f"{DATA}/keypoints/{os.path.splitext(rel)[0]}.npy"


# -------------------------------------------------------------------------------------------------------------------- plan
@app.function(image=dl_image, volumes={DATA: vol}, cpu=0.25, memory=512, timeout=5400)
def plan_sources():
    sess = _session()
    plan = {"sources": {}}

    # KArSL raw: only signs 0071-0170; prune other sign folders and depth/skeleton streams while listing.
    prune = lambda n: (folder_sign(n) is not None and not in_range(folder_sign(n))) or bool(SKIP_PART.search(n))  # noqa: E731
    files, folders, trunc, st = walk(sess, KARSL_RAW, prune=prune)
    vids = [f for f in files if f["kind"] == "video" and in_range(f["sign"]) and not SKIP_PART.search(f["rel"])]
    unk = [f for f in files if f["kind"] == "video" and f["sign"] is None]
    arch = [f for f in files if f["kind"] == "archive"]
    imgs = [f for f in files if f["kind"] == "image" and in_range(f["sign"])]
    k = {"listing": st, "tree": tree_summary(folders), "kinds": kinds(files), "truncated_folders": trunc[:20],
         "n_truncated": len(trunc), "videos_in_range": len(vids), "videos_unknown_sign": len(unk),
         "examples": [f["rel"] for f in (vids or unk or arch or files)[:8]]}
    if vids:
        est, n = estimate(sess, vids)
        k.update(est_gb=round(est / GB, 2) if est >= 0 else None, size_sampled=n)
        if est > KARSL_CAP_GB * GB:
            k.update(status="stop", reason=f"KArSL-100 videos estimated at {est / GB:.1f} GB, over the {KARSL_CAP_GB:.0f} GB cap")
        else:
            k.update(status="ok", download=[{**f, "source": "karsl"} for f in vids])
    elif arch:
        for a in arch[:60]:
            a["size"] = probe_size(sess, a["id"])
            time.sleep(0.3)
        named = [a for a in arch if in_range(file_sign(a["rel"].split("/")[-1]))]
        want = named or arch
        total = sum(max(a.get("size", -1), 0) for a in want)
        k.update(archives=[f"{a['rel']}  {a.get('size', -1) / GB:.2f} GB" for a in arch[:60]], archives_total_gb=round(total / GB, 2),
                 per_sign_archives=bool(named))
        if any(a.get("size", -1) < 0 for a in want):
            k.update(status="stop", reason="archive sizes could not be read")
        elif total > KARSL_CAP_GB * GB:
            k.update(status="stop", reason=f"KArSL-100 can't be fetched alone; archives total {total / GB:.1f} GB, over the cap")
        else:
            k.update(status="ok", download=[{**a, "source": "karsl"} for a in want])
    elif imgs:
        k.update(status="stop", reason="the raw folder holds frames (images), not videos")
    else:
        k.update(status="stop", reason="no KArSL-100 videos or archives found")
    if k["status"] == "stop" or trunc:
        ff, fo, ft, fst = walk(sess, KARSL100_FRAMES, max_listings=120, max_depth=2)
        fa = [f for f in ff if f["kind"] == "archive"]
        for a in fa[:30]:
            a["size"] = probe_size(sess, a["id"])
        k["frames_folder"] = {"tree": tree_summary(fo), "kinds": kinds(ff), "listing": fst,
                              "archives": [f"{a['rel']}  {a.get('size', -1) / GB:.2f} GB" for a in fa[:30]]}
    plan["sources"]["karsl"] = k

    # Isharah public sample: everything in the folder.
    files, folders, trunc, st = walk(sess, ISHARAH_SAMPLE, max_listings=800)
    i = {"listing": st, "tree": tree_summary(folders), "kinds": kinds(files), "truncated_folders": trunc[:20],
         "n_truncated": len(trunc), "examples": [f["rel"] for f in files[:8]]}
    est, n = estimate(sess, files, sample=150)
    i.update(est_gb=round(est / GB, 2) if est >= 0 else None, size_sampled=n)
    if not files:
        i.update(status="stop", reason="no files found")
    elif est > ISHARAH_CAP_GB * GB:
        i.update(status="stop", reason=f"sample estimated at {est / GB:.1f} GB, over the {ISHARAH_CAP_GB:.0f} GB cap")
    else:
        i.update(status="ok", download=[{**f, "source": "isharah"} for f in files])
    plan["sources"]["isharah"] = i

    os.makedirs(DATA, exist_ok=True)
    with open(f"{DATA}/plan.json", "w") as fh:
        json.dump(plan, fh, ensure_ascii=False)
    vol.commit()
    return plan


# ---------------------------------------------------------------------------------------------------------------- download
@app.function(image=dl_image, volumes={DATA: vol}, cpu=0.5, memory=1024, timeout=6 * 3600, max_containers=6,
              retries=modal.Retries(max_retries=1, initial_delay=30.0))
def download_batch(items):
    import gdown
    t0, out, streak = time.time(), [], 0
    for it in items:
        dest = raw_dest(it["source"], it["rel"])
        if (os.path.exists(dest) and os.path.getsize(dest) > 0) or os.path.exists(dest + ".unpacked.json"):
            out.append({"rel": dest, "status": "skipped", "bytes": os.path.getsize(dest) if os.path.exists(dest) else 0})
            continue
        if streak >= 3:  # Drive is refusing this batch (quota); leave the rest for a rerun instead of waiting hours
            out.append({"rel": dest, "status": "failed", "error": "skipped after repeated quota errors", "bytes": 0})
            continue
        os.makedirs(os.path.dirname(dest), exist_ok=True)
        part, err = dest + ".part", ""
        for attempt in range(5):
            try:
                got = gdown.download(id=it["id"], output=part, quiet=True)
                if got and os.path.exists(part) and os.path.getsize(part) > 0:
                    os.replace(part, dest)
                    err = ""
                    break
                err = "empty"
            except Exception as e:  # noqa: BLE001
                q = re.search(r"too many users|quota|many accesses", str(e), re.I)
                err = type(e).__name__ + (": quota" if q else "")
            if attempt < 4:
                time.sleep(min(600, (60 if "quota" in err else 10) * 2 ** attempt) + random.random() * 10)
        if os.path.exists(part):
            os.remove(part)
        if err:
            streak += 1
            out.append({"rel": dest, "status": "failed", "error": err, "bytes": 0})
        else:
            streak = 0
            out.append({"rel": dest, "status": "ok", "bytes": os.path.getsize(dest)})
        time.sleep(0.5)
    vol.commit()
    return {"items": out, "secs": time.time() - t0, "cpu": 0.5, "mem_gb": 1.0}


# ------------------------------------------------------------------------------------------------------------------ unpack
@app.function(image=dl_image, volumes={DATA: vol}, cpu=1.0, memory=2048, timeout=4 * 3600, max_containers=3)
def unpack(archive_path):
    """Keep only the clips we need (KArSL: videos of signs 0071-0170; Isharah: everything), then drop the archive."""
    import shutil
    import subprocess
    import zipfile
    t0 = time.time()
    source = os.path.relpath(archive_path, f"{DATA}/raw").split("/")[0]
    base = os.path.dirname(archive_path)
    keep = (lambda m: kind_of(m) == "video" and in_range(file_sign(m)) and not SKIP_PART.search(m)) if source == "karsl" \
        else (lambda m: not m.endswith("/"))
    kept = []
    if archive_path.lower().endswith(".zip"):
        with zipfile.ZipFile(archive_path) as z:
            for m in z.namelist():
                if keep(m):
                    z.extract(m, base)
                    kept.append(m)
    else:
        tmp = "/tmp/unpack"
        shutil.rmtree(tmp, ignore_errors=True)
        subprocess.run(["unar", "-q", "-f", "-o", tmp, archive_path], check=True, stdout=subprocess.DEVNULL)
        for root, _, fs in os.walk(tmp):
            for f in fs:
                rel = os.path.relpath(os.path.join(root, f), tmp)
                if keep(rel):
                    os.makedirs(os.path.dirname(os.path.join(base, rel)), exist_ok=True)
                    shutil.move(os.path.join(root, f), os.path.join(base, rel))
                    kept.append(rel)
        shutil.rmtree(tmp, ignore_errors=True)
    size = os.path.getsize(archive_path)
    with open(archive_path + ".unpacked.json", "w") as fh:
        json.dump({"archive_bytes": size, "kept": len(kept)}, fh)
    os.remove(archive_path)
    vol.commit()
    return {"archive": archive_path, "kept": len(kept), "archive_bytes": size, "secs": time.time() - t0, "cpu": 1.0, "mem_gb": 2.0}


# ---------------------------------------------------------------------------------------------------------------- extract
@app.function(image=dl_image, volumes={DATA: vol}, cpu=0.25, memory=512, timeout=1800)
def list_clips():
    vol.reload()
    out = []
    for root, _, fs in os.walk(f"{DATA}/raw"):
        for f in fs:
            p = os.path.join(root, f)
            if kind_of(f) == "video" and not os.path.exists(kp_dest(p)):
                out.append(p)
    return sorted(out)


@app.function(image=kp_image, volumes={DATA: vol}, cpu=1.0, memory=2048, timeout=3 * 3600, max_containers=16,
              retries=modal.Retries(max_retries=1, initial_delay=10.0))
def extract_batch(paths):
    import cv2
    import mediapipe as mp
    import numpy as np
    t0, out = time.time(), []
    for p in paths:
        dest = kp_dest(p)
        if os.path.exists(dest):
            continue
        try:
            cap = cv2.VideoCapture(p)
            fps = cap.get(cv2.CAP_PROP_FPS) or 0.0
            frames, w0, h0 = [], 0, 0
            with mp.solutions.holistic.Holistic(static_image_mode=False, model_complexity=1, smooth_landmarks=True,
                                                refine_face_landmarks=False, enable_segmentation=False) as hol:
                while True:
                    ok, img = cap.read()
                    if not ok:
                        break
                    h0, w0 = img.shape[:2]
                    if w0 > 960:
                        img = cv2.resize(img, (960, int(h0 * 960 / w0)), interpolation=cv2.INTER_AREA)
                    res = hol.process(cv2.cvtColor(img, cv2.COLOR_BGR2RGB))
                    a = np.full((75, 3), np.nan, np.float32)
                    for off, lm in ((0, res.pose_landmarks), (33, res.left_hand_landmarks), (54, res.right_hand_landmarks)):
                        if lm is not None:
                            a[off:off + len(lm.landmark)] = [(q.x, q.y, q.z) for q in lm.landmark]
                    frames.append(a)
            cap.release()
            if not frames:
                out.append({"raw": p, "status": "failed", "error": "no frames"})
                continue
            arr = np.stack(frames).astype(np.float16)
            os.makedirs(os.path.dirname(dest), exist_ok=True)
            np.save(dest + ".tmp.npy", arr)
            os.replace(dest + ".tmp.npy", dest)
            hand_rate = float(np.mean((~np.isnan(arr[:, 33:, 0])).any(axis=1)))  # frames with at least one hand
            out.append({"raw": p, "status": "ok", "frames": int(arr.shape[0]), "fps": round(fps, 2), "w": int(w0), "h": int(h0),
                        "hand_rate": round(hand_rate, 3)})
        except Exception as e:  # noqa: BLE001
            out.append({"raw": p, "status": "failed", "error": type(e).__name__})
    os.makedirs(f"{DATA}/logs/extract", exist_ok=True)
    name = f"{DATA}/logs/extract/{hashlib.sha1('|'.join(paths).encode()).hexdigest()[:16]}.json"
    with open(name, "w") as fh:
        json.dump(out, fh)
    vol.commit()
    return {"items": out, "secs": time.time() - t0, "cpu": 1.0, "mem_gb": 2.0}


# --------------------------------------------------------------------------------------------------------------- manifest
@app.function(image=dl_image, volumes={DATA: vol}, cpu=0.25, memory=1024, timeout=1800)
def build_manifest(download_failures, run_note):
    import csv
    vol.reload()
    meta = {}
    for root, _, fs in os.walk(f"{DATA}/logs/extract"):
        for f in fs:
            try:
                for r in json.load(open(os.path.join(root, f))):
                    meta[r["raw"]] = r
            except Exception:  # noqa: BLE001
                pass
    m = {"volume": VOL_NAME, "note": run_note, "sources": {}, "keypoint_layout": "frames x 75 x 3 float16 (pose 0-32, left hand 33-53, "
         "right hand 54-74; x, y normalised to the frame, z relative; NaN where not detected)"}
    rows = []
    for source in ("karsl", "isharah"):
        base = f"{DATA}/raw/{source}"
        s = {"downloaded_bytes": 0, "files": 0, "clips": 0, "signs": set(), "signers": set(), "keypoint_files": 0,
             "keypoint_bytes": 0, "frames": 0, "extract_failures": 0, "archives_unpacked": 0}
        for root, _, fs in os.walk(base):
            for f in fs:
                p = os.path.join(root, f)
                if f.endswith(".part"):
                    continue
                if f.endswith(".unpacked.json"):
                    s["archives_unpacked"] += 1
                    s["downloaded_bytes"] += json.load(open(p)).get("archive_bytes", 0)
                    continue
                s["files"] += 1
                s["downloaded_bytes"] += os.path.getsize(p)
                if kind_of(f) != "video":
                    continue
                rel = os.path.relpath(p, base)
                s["clips"] += 1
                sign = None
                for part in rel.split("/")[:-1]:
                    sign = folder_sign(part) or sign
                sign = sign or file_sign(f)
                sid = f"{sign:04d}" if (source == "karsl" and sign) else (rel.split("/")[-2] if "/" in rel else os.path.splitext(f)[0])
                signer = signer_of(rel)
                s["signs"].add(sid)
                if signer:
                    s["signers"].add(signer)
                kp = kp_dest(p)
                info = meta.get(p, {})
                if os.path.exists(kp):
                    s["keypoint_files"] += 1
                    s["keypoint_bytes"] += os.path.getsize(kp)
                    s["frames"] += info.get("frames", 0)
                elif info.get("status") == "failed":
                    s["extract_failures"] += 1
                rows.append({"source": source, "sign_id": sid, "signer": signer, "split": split_of(rel),
                             "raw_path": os.path.relpath(p, DATA), "keypoints_path": os.path.relpath(kp, DATA) if os.path.exists(kp) else "",
                             "frames": info.get("frames", ""), "fps": info.get("fps", ""), "hand_rate": info.get("hand_rate", "")})
        s["download_failures"] = sum(1 for d in download_failures if d.startswith(base))
        s["signs"], s["signers"] = len(s["signs"]), sorted(s["signers"])
        s["downloaded_gb"] = round(s.pop("downloaded_bytes") / GB, 3)
        s["keypoint_gb"] = round(s.pop("keypoint_bytes") / GB, 3)
        m["sources"][source] = s
    m["totals"] = {k: sum(m["sources"][x][k] for x in m["sources"]) for k in
                   ("clips", "keypoint_files", "frames", "extract_failures", "download_failures")}
    m["totals"]["downloaded_gb"] = round(sum(m["sources"][x]["downloaded_gb"] for x in m["sources"]), 3)
    m["totals"]["keypoint_gb"] = round(sum(m["sources"][x]["keypoint_gb"] for x in m["sources"]), 3)
    with open(f"{DATA}/labels.csv", "w", newline="") as fh:
        w = csv.DictWriter(fh, fieldnames=["source", "sign_id", "signer", "split", "raw_path", "keypoints_path", "frames", "fps",
                                           "hand_rate"])
        w.writeheader()
        w.writerows(rows)
    with open(f"{DATA}/manifest.json", "w") as fh:
        json.dump(m, fh, indent=1)
    vol.commit()
    return m


# ------------------------------------------------------------------------------------------------------------- entrypoint
def chunks(xs, n):
    return [xs[i:i + n] for i in range(0, len(xs), n)]


CPU_RATE, MEM_RATE = 0.0000131, 0.00000222  # USD per physical core-second / per GiB-second (Modal list prices, for an estimate)


@app.local_entrypoint()
def main(stage: str = "all"):
    spend = {"secs": 0.0, "usd": 0.0}

    def add(r):
        if isinstance(r, dict) and "secs" in r:
            spend["secs"] += r["secs"]
            spend["usd"] += r["secs"] * (r["cpu"] * CPU_RATE + r["mem_gb"] * MEM_RATE)

    plan = plan_sources.remote()
    for name, s in plan["sources"].items():
        print(f"\n== PLAN {name}: {s['status']}" + (f" ({s['reason']})" if s.get("reason") else ""))
        for key in ("kinds", "listing", "videos_in_range", "videos_unknown_sign", "est_gb", "size_sampled", "n_truncated",
                    "archives_total_gb", "per_sign_archives"):
            if key in s:
                print(f"  {key}: {s[key]}")
        print("  tree:\n    " + "\n    ".join(s["tree"]))
        if s.get("truncated_folders"):
            print("  folders with exactly 50 entries (may be cut by Drive):", s["truncated_folders"][:10])
        print("  examples:", s["examples"])
        if s.get("archives"):
            print("  archives:\n    " + "\n    ".join(s["archives"][:40]))
        if s.get("frames_folder"):
            ff = s["frames_folder"]
            print("  KArSL-100 frames folder:", ff["kinds"], ff["listing"])
            print("    " + "\n    ".join(ff["tree"][:30]))
            if ff["archives"]:
                print("    archives:\n      " + "\n      ".join(ff["archives"]))
        if s.get("download"):
            print(f"  to download: {len(s['download'])} files")
    if stage == "plan":
        return

    items = [{k: f[k] for k in ("id", "rel", "source", "kind")} for s in plan["sources"].values() if s["status"] == "ok"
             for f in s["download"]]
    failures, n_ok, n_skip, n_bytes = [], 0, 0, 0
    for r in download_batch.map(chunks(items, 40), return_exceptions=True):
        if isinstance(r, Exception):
            failures.append(f"batch error {type(r).__name__}")
            continue
        add(r)
        for x in r["items"]:
            n_ok += x["status"] == "ok"
            n_skip += x["status"] == "skipped"
            n_bytes += x["bytes"]
            if x["status"] == "failed":
                failures.append(x["rel"])
    print(f"\n== DOWNLOAD: {n_ok} new, {n_skip} already in volume, {len(failures)} failed, {n_bytes / GB:.2f} GB in the volume for these")
    for f in failures[:20]:
        print("  failed:", f)

    archives = [raw_dest(i["source"], i["rel"]) for i in items if i["kind"] == "archive"]
    archives = [a for a in archives if a not in failures]
    if archives:
        for r in unpack.map(archives, return_exceptions=True):
            if isinstance(r, Exception):
                print("  unpack failed:", type(r).__name__)
                continue
            add(r)
            print(f"  unpacked {r['archive']}: kept {r['kept']} files")
    if stage == "download":
        return

    clips = list_clips.remote()
    print(f"\n== EXTRACT: {len(clips)} clips without keypoints")
    n_ok, ex_fail = 0, 0
    for r in extract_batch.map(chunks(clips, 20), return_exceptions=True):
        if isinstance(r, Exception):
            ex_fail += 1
            print("  batch error:", type(r).__name__)
            continue
        add(r)
        for x in r["items"]:
            n_ok += x["status"] == "ok"
            ex_fail += x["status"] == "failed"
    print(f"  keypoints written: {n_ok}, failed: {ex_fail}")

    note = {"stops": {k: s.get("reason") for k, s in plan["sources"].items() if s["status"] == "stop"},
            "container_seconds": round(spend["secs"]), "estimated_usd": round(spend["usd"], 3)}
    m = build_manifest.remote(failures, note)
    print("\n== MANIFEST (also in the volume: /manifest.json, /labels.csv)")
    print(json.dumps(m, indent=1))
