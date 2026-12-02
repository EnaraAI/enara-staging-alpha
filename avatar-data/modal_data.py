"""ENARA avatar datasets: download and prepare public datasets on Modal (CPU), store them in R2.

    modal run avatar-data/modal_data.py --stage probe          # listings + checks, no bulk download
    modal run avatar-data/modal_data.py --stage <name> [--limit N]

* Launched from GitHub Actions (.github/workflows/avatar-data.yml): open network there and on Modal.
* R2 credentials come from the runner's env (R2_KEY_ID / R2_SECRET / R2_ENDPOINT, derived by r2creds.py) and
  reach Modal as an ephemeral secret. Optional owner secrets (HF_TOKEN, NERSEMBLE_URL, EMBODY3D_LINKS,
  DRESS4D_URL, PEOPLESNAP_URL) are passed only if set; stages that need a missing one skip cleanly.
* Nothing here prints a secret value. Data goes to R2 under datasets/<name>/ or to the Modal volume
  `avatar-data-cache`; never to git or Actions artifacts.
* Each stage writes datasets/<name>/_manifest.json (files, bytes, hours, timings, est. cost) to R2.
"""
import json
import os
import sys
import time
from pathlib import Path

import modal

sys.path.insert(0, str(Path(__file__).parent))  # so dsprep is found for add_local_python_source
APP = os.environ.get("DATA_APP", "avatar-data")
BUCKET = "enara-avatar-assets"
CPU_USD_PER_CORE_S = 0.0000131  # Modal list price (physical core), ~$0.047/core-h
MEM_USD_PER_GIB_S = 0.00000222
SECRET_NAMES = ["R2_KEY_ID", "R2_SECRET", "R2_ENDPOINT", "HF_TOKEN", "NERSEMBLE_URL", "EMBODY3D_LINKS",
                "DRESS4D_URL", "PEOPLESNAP_URL", "YT_COOKIES"]

app = modal.App(APP)
vol = modal.Volume.from_name("avatar-data-cache", create_if_missing=True)
_env = {k: os.environ[k] for k in SECRET_NAMES if os.environ.get(k, "").strip()}
secret = modal.Secret.from_dict(_env)

image = (
    modal.Image.debian_slim(python_version="3.11")
    .apt_install("ffmpeg", "curl", "unzip", "p7zip-full", "libgl1", "libglib2.0-0", "aria2")
    .pip_install(
        "huggingface_hub[hf_transfer]==0.34.4", "boto3==1.35.36", "requests==2.32.3", "numpy==1.26.4",
        "pandas==2.2.3", "pyarrow==17.0.0", "soundfile==0.12.1", "opencv-python-headless==4.10.0.84",
        "mediapipe==0.10.14", "yt-dlp==2025.11.12", "tqdm", "webdataset==0.2.100",
    )
    .env({"HF_HUB_ENABLE_HF_TRANSFER": "1", "HF_HOME": "/cache/hf", "PYTHONUNBUFFERED": "1"})
    .add_local_python_source("dsprep")
)


# ----------------------------------------------------------------------------------------------- helpers
def s3():
    import boto3
    from botocore.config import Config

    return boto3.client("s3", endpoint_url=os.environ["R2_ENDPOINT"], aws_access_key_id=os.environ["R2_KEY_ID"],
                        aws_secret_access_key=os.environ["R2_SECRET"], region_name="auto",
                        config=Config(retries={"max_attempts": 8, "mode": "adaptive"}, max_pool_connections=32))


def cost(t0: float, cores: float, mem_gib: float) -> float:
    dt = time.time() - t0
    return round(dt * (cores * CPU_USD_PER_CORE_S + mem_gib * MEM_USD_PER_GIB_S), 3)


def hf_token():
    return os.environ.get("HF_TOKEN") or None


# ----------------------------------------------------------------------------------------------- probe
HF_SETS = ["haiyangliu0/BEAT2", "haiyangliu0/BEAT", "tiiuae/visper", "freddie007/GigaHands",
           "facebook/seamless-interaction", "H-Liu1997/BEAT2"]


@app.function(image=image, secrets=[secret], volumes={"/cache": vol}, timeout=1800, cpu=2, memory=4096)
def probe() -> dict:
    import collections
    import subprocess

    import requests
    from huggingface_hub import HfApi, hf_hub_download

    t0 = time.time()
    out = {"secrets_present": sorted(k for k in SECRET_NAMES if os.environ.get(k))}
    print("secret names present:", out["secrets_present"], flush=True)
    # R2 round trip
    c = s3()
    c.put_object(Bucket=BUCKET, Key="datasets/_probe.txt", Body=b"probe")
    c.delete_object(Bucket=BUCKET, Key="datasets/_probe.txt")
    print("R2: put/delete ok", flush=True)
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
