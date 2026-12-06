"""Timed real cold starts of the deployed enara-voice app, which also warm its GPU memory snapshots (PLAN_VOICE_SNAPSHOT).

Modal makes 2-3 snapshots per GPU type after a deploy, so the first cold starts still load in full (about 2.5 min).
  1. Warming: stop every container of the app, then /warm and one short fusha sentence. At least COLDBOOTS times; then
     more while the last start was slower than FAST_S, up to MAX_WARM starts in all.
  2. Measured: one more real cold start, timed (/warm, then the first audio of a fusha sentence, pcm and mp3).
     Its container is left up only when LEAVE_UP=1, for a check that follows; the workflow stops every container at the end.
A budget guard (BUDGET_USD at USD_PER_HOUR for the L40S container, measured for #258) stops warming before it is passed.
Never prints the token. Writes <out>/coldboots.json.
Usage: ENARA_VOICE_URL=... ENARA_VOICE_TOKEN=... ENARA_VOICE_APP=enara-voice python coldboots.py out
"""
import json
import os
import subprocess
import sys
import time
import urllib.error
import urllib.request
from datetime import datetime
from pathlib import Path
from zoneinfo import ZoneInfo

URL = os.environ["ENARA_VOICE_URL"].rstrip("/")
TOKEN = os.environ["ENARA_VOICE_TOKEN"]
APP = os.environ.get("ENARA_VOICE_APP", "enara-voice")
COLDBOOTS = int(os.environ.get("COLDBOOTS", "3"))
MAX_WARM = max(COLDBOOTS, int(os.environ.get("MAX_WARM", "5")))
FAST_S = float(os.environ.get("FAST_S", "30"))
BUDGET_USD = float(os.environ.get("BUDGET_USD", "0.9"))
USD_PER_HOUR = float(os.environ.get("USD_PER_HOUR", "2.9"))
LEAVE_UP = os.environ.get("LEAVE_UP", "0") == "1"
FUSHA = "أَهْلًا بِكَ، هَيَّا نَبْدَأُ الدَّرْسَ."
out = Path(sys.argv[1] if len(sys.argv) > 1 else "out")
out.mkdir(parents=True, exist_ok=True)


def cairo(ts: float) -> str:
    return datetime.fromtimestamp(ts, ZoneInfo("Africa/Cairo")).strftime("%-I:%M:%S %p")


def say(line: str) -> None:
    print(line, flush=True)
    if os.environ.get("GITHUB_STEP_SUMMARY"):
        with open(os.environ["GITHUB_STEP_SUMMARY"], "a") as f:
            f.write(line + "\n\n")


def containers() -> list[str]:
    r = subprocess.run(["modal", "container", "list", "--json"], capture_output=True, text=True)
    try:
        rows = json.loads(r.stdout or "[]")
    except json.JSONDecodeError:
        return []
    return [str(c.get("Container ID") or c.get("container_id") or c.get("id")) for c in rows
            if (c.get("App Name") or c.get("app_name") or "") == APP]


def stop_all(wait_s: int = 180) -> int:
    """Stops every container of the app and waits until none is listed. Returns how many are still listed (0 = all gone)."""
    for c in containers():
        subprocess.run(["modal", "container", "stop", "-y", c], capture_output=True, text=True)
    t = time.time()
    left = containers()
    while left and time.time() - t < wait_s:
        time.sleep(5)
        left = containers()
    return len(left)


def call(path: str, body: dict | None = None, timeout: int = 600):
    """POST; urllib follows Modal's 303 for long requests with a GET (curl -X POST would not). Returns status, first-byte s, body."""
    data = json.dumps(body).encode() if body is not None else b""
    req = urllib.request.Request(URL + path, data=data, method="POST")
    req.add_header("Authorization", f"Bearer {TOKEN}")
    if body is not None:
        req.add_header("Content-Type", "application/json")
    t = time.perf_counter()
    first, buf = None, bytearray()
    try:
        with urllib.request.urlopen(req, timeout=timeout) as r:
            while b := r.read1(4096):
                first = first if first is not None else time.perf_counter() - t
                buf += b
            return r.status, first, bytes(buf), time.perf_counter() - t
    except urllib.error.HTTPError as e:
        return e.code, None, e.read()[:200], time.perf_counter() - t
    except Exception as e:  # noqa: BLE001  (a timeout or a cut connection is a result, not a crash)
        return type(e).__name__, None, b"", time.perf_counter() - t


spent_s = 0.0  # GPU container seconds, from each start request until its container is confirmed gone (an upper estimate)


def usd() -> float:
    return spent_s * USD_PER_HOUR / 3600


def boot(label: str, formats=("pcm_16000",)) -> dict:
    global spent_s
    left = stop_all()
    if left:
        return {"label": label, "error": f"{left} container(s) still listed after stop; not a cold start"}
    time.sleep(5)
    t0 = time.time()
    st, _, body, warm_s = call("/warm")
    w = {}
    if st == 200:
        try:
            w = json.loads(body)
        except json.JSONDecodeError:
            pass
    res = {"label": label, "at": cairo(t0), "boot_s": round(warm_s, 1), "warm_status": st, "snapshot": w.get("snapshot"),
           "model": w.get("model"), "load_s": w.get("load_s"), "restore_check_s": w.get("restore_check_s")}
    for fmt in formats:
        st2, first, audio, _ = call("/tts/stream", {"text": FUSHA, "voice": "m", "lang": "ar", "format": fmt}, timeout=180)
        res[fmt] = {"status": st2, "first_audio_s": round(first, 2) if first is not None else None, "bytes": len(audio)}
        if fmt == "pcm_16000" and st2 == 200:
            (out / f"{label}.pcm").write_bytes(audio)
    res["restored"] = res["boot_s"] < FAST_S
    if not (LEAVE_UP and label == "measured"):
        t1 = time.time()
        stop_all()
        spent_s += time.time() - t0
        res["stopped_after_s"] = round(time.time() - t1, 1)
    else:
        spent_s += time.time() - t0
    res["usd_so_far"] = round(usd(), 3)
    return res


def line(r: dict) -> str:
    if "error" in r:
        return f"COLDBOOT {r['label']}: ERROR {r['error']}"
    pcm = r.get("pcm_16000", {})
    mp3 = r.get("mp3_22050_32")
    return (f"COLDBOOT {r['label']} at {r['at']} Cairo: ready in {r['boot_s']} s ({'restored' if r['restored'] else 'full load'}"
            f", load_s {r['load_s']}, start check {r['restore_check_s']} s, snapshot {r['snapshot']}, {r['model']}); "
            f"first audio {pcm.get('first_audio_s')} s ({pcm.get('bytes')} bytes pcm)"
            + (f", mp3 first audio {mp3.get('first_audio_s')} s ({mp3.get('bytes')} bytes)" if mp3 else "")
            + f"; GPU so far ~${r['usd_so_far']}")


per_boot_cap_usd = 170 * USD_PER_HOUR / 3600  # a full-load start, its sentence and its stop
measured_reserve_usd = 60 * USD_PER_HOUR / 3600
runs: list[dict] = []
for i in range(1, MAX_WARM + 1):
    if i > COLDBOOTS and runs and runs[-1].get("restored"):
        break
    if usd() + per_boot_cap_usd + measured_reserve_usd > BUDGET_USD:
        say(f"BUDGET: warming stopped before start {i} (~${usd():.2f} used of ${BUDGET_USD})")
        break
    r = boot(f"warm{i}")
    runs.append(r)
    say(line(r))
    if "error" in r:
        break

m = boot("measured", formats=("pcm_16000", "mp3_22050_32")) if usd() + measured_reserve_usd <= BUDGET_USD else \
    {"label": "measured", "error": "budget"}
runs.append(m)
say(line(m))
ok = "error" not in m and m.get("pcm_16000", {}).get("status") == 200 and m["pcm_16000"]["bytes"] > 16000
say(f"COLDBOOTS {'OK' if ok else 'FAILED'}: measured cold start {m.get('boot_s')} s, first audio {m.get('pcm_16000', {}).get('first_audio_s')} s "
    f"after it; {len(runs) - 1} warming start(s); GPU for these starts ~${usd():.2f} (estimate at ${USD_PER_HOUR}/h)")
(out / "coldboots.json").write_text(json.dumps({"app": APP, "runs": runs, "gpu_usd_estimate": round(usd(), 3)}, indent=1))
sys.exit(0 if ok else 1)
