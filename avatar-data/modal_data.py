"""ENARA avatar datasets: download and prepare public datasets on Modal (CPU), keep them on a Modal Volume.

    modal run avatar-data/modal_data.py --stage probe          # listings + checks, no bulk download
    modal run avatar-data/modal_data.py --stage <name> [--limit N]

* Launched from GitHub Actions (.github/workflows/avatar-data.yml): open network there and on Modal.
* Everything lands on the Modal Volume `avatar-data-cache` under /datasets/<name>/ (training runs on Modal
  too). Nothing goes to git or Actions artifacts. No secret is read or printed except Modal's own token.
* Each stage writes /datasets/<name>/_manifest.json (files, bytes, hours, timings, est. cost).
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
SECRET_NAMES = ["HF_TOKEN"]  # optional; none is set today

app = modal.App(APP)
vol = modal.Volume.from_name("avatar-data-cache", create_if_missing=True)
_env = {k: os.environ[k] for k in SECRET_NAMES if os.environ.get(k, "").strip()}
secret = modal.Secret.from_dict(_env)

image = (
    modal.Image.debian_slim(python_version="3.11")
    .apt_install("ffmpeg", "curl", "unzip", "p7zip-full", "libgl1", "libglib2.0-0", "aria2")
    .pip_install(
        "huggingface_hub[hf_transfer]==0.34.4", "requests==2.32.3", "numpy==1.26.4",
        "pandas==2.2.3", "pyarrow==17.0.0", "soundfile==0.12.1", "opencv-python-headless==4.10.0.84",
        "mediapipe==0.10.14", "yt-dlp==2025.11.12", "tqdm", "webdataset==0.2.100",
    )
    .env({"HF_HUB_ENABLE_HF_TRANSFER": "1", "HF_HOME": "/cache/hf", "PYTHONUNBUFFERED": "1"})
    .add_local_python_source("dsprep")
)


# ----------------------------------------------------------------------------------------------- helpers
def cost(t0: float, cores: float, mem_gib: float) -> float:
    dt = time.time() - t0
    return round(dt * (cores * CPU_USD_PER_CORE_S + mem_gib * MEM_USD_PER_GIB_S), 3)


def hf_token():
    return os.environ.get("HF_TOKEN") or None


DS = Path("/cache/datasets")  # volume root for prepared data: DS/<name>/...


def publish(name: str) -> dict:
    """Commit the volume and return file count and bytes under DS/<name>."""
    vol.commit()
    files = [p for p in (DS / name).rglob("*") if p.is_file()]
    return {"files": len(files), "bytes": sum(p.stat().st_size for p in files)}


# ----------------------------------------------------------------------------------------------- probe
HF_SETS = ["haiyangliu0/BEAT2", "haiyangliu0/BEAT", "tiiuae/visper", "freddie007/GigaHands",
           "facebook/seamless-interaction"]
PANOPTIC = "http://domedb.perception.cs.cmu.edu/webdata/dataset"
GA_SHARE = ("https://hiteducn0-my.sharepoint.com/:f:/g/personal/lx_hu_hit_edu_cn/"
            "EsGcL5JGKhVGnaAtJ-rb1sQBR4MwkdJ9EWqJBIdd2mpi2w?e=KnloBM")


@app.function(image=image, secrets=[secret], volumes={"/cache": vol}, timeout=1800, cpu=2, memory=4096)
def probe() -> dict:
    import collections
    import subprocess

    import requests
    from huggingface_hub import HfApi, hf_hub_download

    t0 = time.time()
    out = {"secrets_present": sorted(k for k in SECRET_NAMES if os.environ.get(k))}
    print("secret names present:", out["secrets_present"], flush=True)
    api = HfApi(token=hf_token())
    for rid in HF_SETS:
        try:
            info = api.dataset_info(rid, files_metadata=True)
            files = info.siblings or []
            tot = sum((f.size or 0) for f in files)
            top = collections.Counter()
            topsz = collections.Counter()
            for f in files:
                k = f.rfilename.split("/")[0] if "/" in f.rfilename else "(root)"
                top[k] += 1
                topsz[k] += f.size or 0
            print(f"\n== HF {rid}: gated={info.gated} private={info.private} files={len(files)} "
                  f"size={tot / 1e9:.2f} GB", flush=True)
            for k, n in top.most_common(40):
                print(f"   {k}: {n} files, {topsz[k] / 1e9:.2f} GB")
            ex = [f.rfilename for f in files][:60]
            print("   first files:", ex)
            out[rid] = {"gated": info.gated, "files": len(files), "bytes": tot}
            try:
                p = hf_hub_download(rid, "README.md", repo_type="dataset", token=hf_token())
                txt = Path(p).read_text(errors="replace")
                print(f"   README ({len(txt)} chars):\n" + txt[:6000].replace("\n", "\n   | "))
            except Exception as e:
                print("   README: n/a", type(e).__name__)
        except Exception as e:
            print(f"\n== HF {rid}: ERROR {type(e).__name__}: {str(e)[:300]}", flush=True)
            out[rid] = {"error": type(e).__name__}
    # OSF LRW-AR listing (recursive, first 2 levels)
    def osf_list(url, depth=0):
        while url:
            r = requests.get(url, timeout=60).json()
            for it in r.get("data", []):
                a = it["attributes"]
                print("   " + "  " * depth + f"{a['kind']} {a['materialized_path']} {a.get('size')}"
                      f" dl={it['links'].get('download', '')}")
                if a["kind"] == "folder" and depth < 2:
                    osf_list(it["relationships"]["files"]["links"]["related"]["href"], depth + 1)
            url = (r.get("links") or {}).get("next")

    print("\n== OSF rz49x", flush=True)
    try:
        osf_list("https://api.osf.io/v2/nodes/rz49x/files/osfstorage/")
    except Exception as e:
        print("   OSF error", type(e).__name__, str(e)[:200])
    for u in ["https://www.openslr.org/resources/100/mtedx_ar-ar.tgz", "https://www.openslr.org/100/",
              "https://dl.fbaipublicfiles.com/muavic/muavic_ar.tgz", "https://www.youtube.com/watch?v=jNQXAC9IVRw"]:
        try:
            r = requests.head(u, timeout=30, allow_redirects=True)
            print(f"HEAD {u}: {r.status_code} len={r.headers.get('content-length')}")
        except Exception as e:
            print(f"HEAD {u}: {type(e).__name__}")
    # CMU Panoptic (haggling): sizes of one sequence's files, audio candidates
    seq = "170221_haggling_b1"
    for rel in ["videos/hd_shared_crf20/hd_00_00.mp4", "videos/hd_shared_crf20/hd_00_15.mp4",
                f"calibration_{seq}.json", "hdPose3d_stage1_coco19.tar", "hdFace3d.tar", "hdHand3d.tar",
                "hdMeshTrack_face.tar", "audio.wav", "audio/audio.wav", "audio.zip", "audio.tar", "audio.mp3",
                "videos/audio.wav", "kinectVideos/kinect_50_01.mp4", "kinect_shared_depth/KINECTNODE1/depthdata.dat"]:
        try:
            r = requests.head(f"{PANOPTIC}/{seq}/{rel}", timeout=30, allow_redirects=True)
            print(f"PANOPTIC {rel}: {r.status_code} {int(r.headers.get('content-length') or 0) / 1e6:.1f} MB")
        except Exception as e:
            print(f"PANOPTIC {rel}: {type(e).__name__}")
    try:
        r = requests.get(f"{PANOPTIC}/{seq}/", timeout=30)
        print("PANOPTIC index:", r.status_code, r.text[:1500].replace("\n", " "))
    except Exception as e:
        print("PANOPTIC index:", type(e).__name__)
    # GaussianAvatar SharePoint folder: anonymous listing
    try:
        print("GA share:", json.dumps(sharepoint_list(GA_SHARE)[0])[:3000])
    except Exception as e:
        print("GA share error:", type(e).__name__, str(e)[:300])
    # UBC-Fashion page
    for u in ["https://vision.cs.ubc.ca/datasets/fashion/", "https://vision.cs.ubc.ca/datasets/fashion/resources/fashion_dataset/fashion_train.txt",
              "https://vision.cs.ubc.ca/datasets/fashion/resources/fashion_dataset/fashion_test.txt"]:
        try:
            r = requests.get(u, timeout=30)
            print(f"UBC {u}: {r.status_code}\n" + r.text[:2500])
        except Exception as e:
            print(f"UBC {u}: {type(e).__name__}")
    # YouTube reachability from Modal (one public, short video, metadata only)
    r = subprocess.run(["yt-dlp", "--skip-download", "--print", "%(id)s %(duration)s %(title)s",
                        "https://www.youtube.com/watch?v=jNQXAC9IVRw"], capture_output=True, text=True, timeout=120)
    print("yt-dlp metadata:", r.returncode, r.stdout.strip()[:200], r.stderr.strip()[-400:])
    import mediapipe  # noqa: F401
    import cv2  # noqa: F401
    print("imports ok (mediapipe, cv2)")
    out["cost_usd"] = cost(t0, 2, 4)
    print("probe est. cost $", out["cost_usd"])
    return out


STAGES = {"probe": probe}


@app.local_entrypoint()
def main(stage: str = "probe", limit: int = 0):
    t = time.time()
    fn = STAGES[stage]
    res = fn.remote(limit) if stage != "probe" else fn.remote()
    print(json.dumps(res, indent=1, default=str)[:20000])
    print(f"stage {stage} wall {time.time() - t:.0f}s")
