"""One-off: receive the owner's licensed model files into the Modal volume `avatar-lhm-cache` (licensed/).

    modal run avatar-lhm/modal_recv.py          # keeps a write-only endpoint up until all files arrived

The files are pushed from the operator's machine (fetched there from the private R2 bucket), so they never
pass through git, Actions logs or artifacts. The endpoint accepts nothing but the exact files listed in
LICENSED (name + SHA-256, chunked), never serves or lists file contents, and the ephemeral app stops as
soon as everything is in the volume (or after `wait_s`). Only file names and sizes are ever printed.
"""
import hashlib
import time
from pathlib import Path

import modal

try:  # FastAPI injects the request only with the real class (available inside the container)
    from fastapi import Request
except ImportError:
    Request = None

LICENSED = {
    "SMPLX_NEUTRAL.npz": "376021446ddc86e99acacd795182bbef903e61d33b76b9d8b359c2b0865bd992",
    "SMPLX_MALE.npz": "ab318e3f37d2bfaae26abf4e6fab445c2a610e1d63714794d60379cc263bc2a5",
    "SMPLX_FEMALE.npz": "b2a3686c9d6d218ff6822fba411c607a3c8125a70af340f384ce68bebecabe0e",
    "FLAME2023Open.zip": "a6b4c3dc15d569d98136a1e548b6fe532eb2830ca12a4f0d4b3a5dba8ee87a91",
}

app = modal.App("avatar-lhm-recv")
cache = modal.Volume.from_name("avatar-lhm-cache", create_if_missing=True)
image = modal.Image.debian_slim(python_version="3.11").pip_install("fastapi[standard]")


@app.function(image=image, volumes={"/cache": cache}, timeout=600, scaledown_window=60, max_containers=1)
@modal.fastapi_endpoint(method="POST", label="enara-lhm-recv")
async def receive(request: Request):
    from fastapi.responses import JSONResponse

    q = request.query_params
    try:
        name, part, total = q.get("name", ""), int(q.get("part", "-1")), int(q.get("total", "0"))
    except ValueError:
        return JSONResponse({"ok": False}, status_code=400)
    if name not in LICENSED or not (0 <= part < total <= 16):
        return JSONResponse({"ok": False}, status_code=400)
    body = await request.body()
    if len(body) > 32 * 1024 * 1024:
        return JSONResponse({"ok": False}, status_code=413)
    tmp = Path("/cache/licensed/.parts")
    tmp.mkdir(parents=True, exist_ok=True)
    (tmp / f"{name}.{part:02d}of{total:02d}").write_bytes(body)
    parts = [tmp / f"{name}.{i:02d}of{total:02d}" for i in range(total)]
    if not all(p.exists() for p in parts):
        cache.commit()
        return {"ok": True, "part": part}
    h = hashlib.sha256()
    for p in parts:
        h.update(p.read_bytes())
    if h.hexdigest() != LICENSED[name]:
        for p in parts:
            p.unlink()
        cache.commit()
        return JSONResponse({"ok": False, "error": "hash mismatch, discarded"}, status_code=422)
    with (Path("/cache/licensed") / name).open("wb") as f:
        for p in parts:
            f.write(p.read_bytes())
            p.unlink()
    cache.commit()
    return {"ok": True, "complete": name}


@app.function(image=image, volumes={"/cache": cache}, timeout=60)
def status() -> dict:
    """Names and sizes of verified files only."""
    cache.reload()
    d = Path("/cache/licensed")
    return {p.name: p.stat().st_size for p in d.glob("*") if p.is_file()} if d.exists() else {}


@app.local_entrypoint()
def main(wait_s: int = 1500):
    print("receiver url:", receive.get_web_url(), flush=True)
    t = time.time()
    while time.time() - t < wait_s:
        have = status.remote()
        print(f"[{time.time() - t:5.0f}s] verified in volume: {sorted(have)}", flush=True)
        if set(LICENSED) <= set(have):
            print("all licensed files received")
            return
        time.sleep(20)
    raise SystemExit("timed out waiting for the licensed files")
