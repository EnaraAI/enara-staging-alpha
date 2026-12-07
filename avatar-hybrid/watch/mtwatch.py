"""MuseTalk live teacher, the owner's live watch (7 Dec): ONE lesson room on the card-load TEST app (avatar-live-load4f,
MuseTalk renderer), driven through the avatar gateway exactly like the LMS (avs with "load": true, then the tutor
contract avq: one sentence of our voice service's audio at a time, with its gesture), so the owner watches it live
in the LiveKit meet page. lms-test and production are not touched. The room and the owner's view-only token come from
the gateway's /api/join in the workflow (never here, never printed). The bearer is the Modal secret
avatar-factory-auth, read on Modal only.

    modal run avatar-hybrid/watch/mtwatch.py --room av-... --speak-at <unix time> --plays 2
"""
import json
import os
from pathlib import Path

import modal

GW = "https://avatar.84-13-140-120.sslip.io"
app = modal.App("avatar-live-mt-watch")


@app.function(image=modal.Image.debian_slim(python_version="3.11"), cpu=0.25, memory=512, timeout=1800,
              secrets=[modal.Secret.from_name("avatar-factory-auth")])
def drive(room: str, lines: list, speak_at: float, plays: int = 2, gap_s: float = 60.0, hold_s: float = 20.0) -> dict:
    import base64
    import time
    import urllib.request

    auth = os.environ.get("AVATAR_FACTORY_TOKEN", "").strip()
    log = []

    def say(*a):
        print(time.strftime("%H:%M:%S"), *a, flush=True)

    def post(b):
        req = urllib.request.Request(GW + "/api/speak", data=json.dumps(b).encode(), method="POST",
                                     headers={"Content-Type": "application/json", "Authorization": "Bearer " + auth})
        t = time.time()
        try:
            with urllib.request.urlopen(req, timeout=30) as r:
                out = json.loads(r.read() or b"{}")
                code = r.status
        except urllib.error.HTTPError as e:
            code, out = e.code, {}
        except Exception as e:  # noqa: BLE001
            code, out = 0, {"why": type(e).__name__}
        return {"http": code, "ms": round((time.time() - t) * 1000), **{k: v for k, v in out.items() if k in ("ok", "why", "mode", "seq", "duration_s", "queue_depth", "worker", "load")}}

    t0 = time.time()
    for attempt in range(4):
        start = post({"room": room, "clip": "avs", "body": True, "load": True})
        w_ = start.get("worker")
        if start.get("http") == 200 and start.get("ok") and not (isinstance(w_, dict) and w_.get("ok") is False):
            break
        time.sleep(2 + attempt)
    say("START", json.dumps(start))
    if not start.get("ok") or (isinstance(start.get("worker"), dict) and start["worker"].get("ok") is False):
        return {"error": "the teacher did not start", "start": start}
    tl = modal.Cls.from_name("avatar-live-load4f", "TeacherLoad")()
    ready, boot = None, {}
    while time.time() - t0 < 900:
        try:
            st = tl.stats.remote(time.time(), time.time())
            if st.get("busy", 0) >= 1:
                ready = round(time.time() - t0, 1)
                boot = {k: st["boot"].get(k) for k in ("renderer", "mode", "slots", "wanted") if isinstance(st.get("boot"), dict)}
                break
        except Exception as e:  # noqa: BLE001
            say("stats not yet:", type(e).__name__)
        time.sleep(5)
    if ready is None:
        post({"room": room, "clip": "avx:stop"})
        return {"error": "the teacher was not in the room within 900 s", "start": start}
    say("READY after", ready, "s", json.dumps(boot))
    time.sleep(12)  # the session joins the room and starts publishing the idle teacher
    wait = speak_at - time.time()
    if wait > 0:
        say(f"waiting {wait:.0f} s for the watcher before the lesson")
        time.sleep(wait)
    seq = 0
    for p in range(plays):
        say(f"LESSON play {p + 1}")
        tp = time.time()
        for i, x in enumerate(lines):
            r = post({"room": room, "seq": seq, "audio_b64": x["b64"], "audio_mime": "audio/mpeg", "gesture": x["gesture"],
                      "text": f"water cycle line {i + 1}", **({"final": True} if i == len(lines) - 1 else {})})
            log.append({"play": p + 1, "line": i + 1, "seq": seq, "t": round(time.time() - tp, 2), **r})
            if r.get("http") != 200:
                say("POST", i + 1, json.dumps(r))
            seq += 1
            time.sleep(x["secs"] + x["pause"])
        say(f"play {p + 1} done in {time.time() - tp:.0f} s")
        if p < plays - 1:
            time.sleep(gap_s)
    time.sleep(hold_s)
    stop = post({"room": room, "clip": "avx:stop"})
    say("STOP", json.dumps(stop))
    bad = [x for x in log if x.get("http") != 200]
    return {"start": start, "ready_s": ready, "boot": boot, "posts": len(log), "bad_posts": len(bad), "first_bad": bad[:3],
            "stop": stop, "total_s": round(time.time() - t0, 1)}


@app.local_entrypoint()
def main(room: str, speak_at: float, plays: int = 2, out: str = "out/watch"):
    here = Path(__file__).parent
    meta = json.loads((here / "lines.json").read_text())["lines"]
    lines = [{"b64": base64_of(here / "lines" / m["file"]), "secs": m["secs"], "gesture": m["gesture"], "pause": m["pause"]}
             for m in meta]
    r = drive.remote(room, lines, speak_at, plays)
    Path(out).mkdir(parents=True, exist_ok=True)
    (Path(out) / "drive.json").write_text(json.dumps(r, indent=1))
    print("WATCH_JSON " + json.dumps(r))


def base64_of(p: Path) -> str:
    import base64
    return base64.b64encode(p.read_bytes()).decode()
