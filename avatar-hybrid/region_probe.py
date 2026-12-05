"""Region probe (6 Dec, main asked; nothing is moved): for a few Modal regions, whether an L40S starts there, the
network time from there to the gateway (owner's server), and the time of a modal.Queue put + get from there (the
live worker's command path). About 30 s of one L40S per region; GPU timeout 120 s, no retries.
    modal run avatar-hybrid/region_probe.py --out out"""
import json
import os
import time

import modal

app = modal.App(os.environ.get("AV_APP_NAME", "avatar-region-probe"))
img = modal.Image.debian_slim(python_version="3.11")
q = modal.Queue.from_name("avatar-region-probe-q", create_if_missing=True)
GW = "avatar.84-13-140-120.sslip.io"


def _probe() -> dict:
    import http.client
    import socket
    import ssl
    import subprocess

    med = lambda v: round(sorted(v)[len(v) // 2], 1)  # noqa: E731
    out = {k: os.environ.get(k) for k in ("MODAL_REGION", "MODAL_CLOUD_PROVIDER")}
    try:
        out["gpu"] = subprocess.run(["nvidia-smi", "--query-gpu=name", "--format=csv,noheader"], capture_output=True,
                                    text=True, timeout=20).stdout.strip()
    except Exception as e:  # noqa: BLE001
        out["gpu"] = "nvidia-smi: " + type(e).__name__
    tcp = []
    for _ in range(7):
        t = time.time()
        socket.create_connection((GW, 443), timeout=5).close()
        tcp.append((time.time() - t) * 1000)
    c = http.client.HTTPSConnection(GW, timeout=10, context=ssl.create_default_context())
    hs = []
    for _ in range(6):  # kept-alive HTTPS round trips (the first one includes the TLS handshake)
        t = time.time()
        c.request("GET", "/api/health")
        c.getresponse().read()
        hs.append((time.time() - t) * 1000)
    c.close()
    qs = []
    for i in range(6):
        t = time.time()
        q.put(i, partition="p")
        q.get(partition="p", timeout=5)
        qs.append((time.time() - t) * 1000)
    out.update(tcp_to_gw_ms_min=round(min(tcp), 1), tcp_to_gw_ms_med=med(tcp), https_first_ms=round(hs[0]),
               https_warm_ms_med=med(hs[1:]), queue_put_get_ms_med=med(qs[1:]), queue_first_ms=round(qs[0]))
    return out


K = dict(image=img, gpu="L40S", timeout=120, retries=0)


@app.function(**K)
def p_default() -> dict:
    return _probe()


@app.function(region="me", **K)
def p_me() -> dict:
    return _probe()


@app.function(region="eu", **K)
def p_eu() -> dict:
    return _probe()


@app.function(region="in", **K)
def p_in() -> dict:
    return _probe()


@app.function(region="ap-south", **K)
def p_ap_south() -> dict:
    return _probe()


@app.local_entrypoint()
def main(out: str = "out", wait_s: float = 240.0):
    from pathlib import Path

    fs = {"default": p_default, "me": p_me, "eu": p_eu, "in": p_in, "ap-south": p_ap_south}
    t0 = time.time()
    hs = {k: f.spawn() for k, f in fs.items()}
    res = {}
    for k, h in hs.items():
        left = max(1.0, wait_s - (time.time() - t0))
        try:
            r = h.get(timeout=left)
            r["got_after_s"] = round(time.time() - t0, 1)
        except Exception as e:  # noqa: BLE001  (a timeout = no L40S container there within wait_s)
            r = {"started": False, "why": type(e).__name__ + ": " + str(e)[:200], "waited_s": round(time.time() - t0)}
            try:
                h.cancel()
            except Exception:  # noqa: BLE001
                pass
        res[k] = r
        print("REGION_PROBE " + k + " " + json.dumps(r), flush=True)
    Path(out).mkdir(parents=True, exist_ok=True)
    (Path(out) / "region_probe.json").write_text(json.dumps(res, indent=1))
