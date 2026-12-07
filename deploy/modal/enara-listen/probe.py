"""Boot probe for enara-listen (card time, before a merge): on a throwaway app (enara-listen-probe, never the live enara-listen),
one L40S with the live image and size boots the engine exactly as the service does (listen.json: decode processes, preset,
decode), then streams real student clips in real time, two lessons at once, through its Streams.
Pass: every decode process ready, every clip has a non-empty final, every final within FINAL_LIMIT_S of the student stopping,
and every decode process decoded. Prints one line: PROBE {...}. The app stops when the run ends.
Run: modal run deploy/modal/enara-listen/probe.py --out probe.json   (MODAL_TOKEN_ID / MODAL_TOKEN_SECRET in the environment)
"""
import json
import os
import sys

import modal

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)
import app as live  # noqa: E402  (the live image, settings and size; nothing is deployed by importing it)

FINAL_LIMIT_S = 1.5
app = modal.App("enara-listen-probe")
vol = modal.Volume.from_name("stt-race-work")
img = live.image.add_local_file(os.path.join(HERE, "app.py"), "/root/app.py")
img_en = live.image_en.add_local_file(os.path.join(HERE, "app.py"), "/root/app.py")


def speech_end(a):
    """Where the student stops: the end of the last 20 ms frame louder than 12% of the loudest frame (as smoke.py)."""
    import numpy as np
    f = a[: len(a) // 320 * 320].reshape(-1, 320)
    rms = np.sqrt((f ** 2).mean(1))
    loud = np.nonzero(rms > 0.12 * rms.max())[0]
    return (loud[-1] + 1) * 0.02 if len(loud) else len(a) / 16000


@app.function(image=img, gpu="L40S", volumes={"/work": vol}, timeout=900, **live.SIZE)
def boot():
    import asyncio
    import subprocess
    import time

    import numpy as np
    import soundfile as sf
    sys.path.insert(0, "/root")
    import listen
    out = {"settings": {"procs": live.PROCS, "preset": live.PRESET, "decode": live.DECODE, "per_card": live.PER_CARD}}
    t = time.time()
    try:
        L = listen.Listener("omni", preset=live.PRESET, workers=live.PROCS, max_batch=4, **listen.DECODES[live.DECODE])
    except Exception as e:
        out.update(ok=False, error=f"boot: {type(e).__name__}: {e}"[:600])
        return out
    out["load_s"] = round(time.time() - t, 1)
    out["procs_alive"] = L.procs_alive()
    q = subprocess.run(["nvidia-smi", "--query-gpu=memory.used", "--format=csv,noheader,nounits"], capture_output=True, text=True)
    out["gpu_mem_gb"] = round(int((q.stdout.strip().splitlines() or ["0"])[0]) / 1024, 1)

    man = json.load(open("/work/sets/manifest.json"))
    pick = []
    for st, lang in (("fusha", "msa"), ("egy", "ar"), ("en", "en"), ("mixed", "ar"), ("egy", "ar"), ("en", "en")):
        have = {p[2] for p in pick}
        ok = [x for x in man if x["set"] == st and x["dur"] > 2.5 and x["id"] not in have]
        m = sorted([x for x in ok if x["dur"] <= 9] or ok, key=lambda x: x["dur"])[0]
        pick.append((sf.read(f"/work/sets/{st}/{m['id']}.wav", dtype="float32")[0], lang, m["id"], m["ref"]))

    async def one(a, lang):
        ev = []
        s = L.stream(lang, on_event=lambda e: ev.append((time.time(), e)))
        pcm = (np.clip(np.concatenate([a, np.zeros(int(1.5 * 16000), dtype="float32")]), -1, 1) * 32767).astype("<i2").tobytes()
        t0 = time.time()
        for i, k in enumerate(range(0, len(pcm), 640)):
            s.push(pcm[k:k + 640])
            d = t0 + (i + 1) * 0.02 - time.time()
            if d > 0:
                await asyncio.sleep(d)
        await asyncio.sleep(1.0)
        fins = [(tt, e) for tt, e in ev if e["type"] == "final" and e["text"]]
        return {"text": " ".join(e["text"] for _, e in fins)[:120],
                "final_after_stop_s": round(fins[-1][0] - (t0 + speech_end(a)), 2) if fins else None,
                "partials": sum(1 for _, e in ev if e["type"] == "partial"), "errors": sum(1 for _, e in ev if e.get("err"))}

    async def pair(x, y):
        return await asyncio.gather(one(x[0], x[1]), one(y[0], y[1]))

    clips = []
    for k in range(0, len(pick), 2):  # two lessons at once
        for (a, lang, cid, ref), r in zip(pick[k:k + 2], asyncio.run(pair(pick[k], pick[k + 1]))):
            clips.append({"id": cid, "lang": lang, "ref": ref[:120], **r})
    out["clips"] = clips
    out["decodes_per_proc"] = [p["decodes"] for p in L.proc_stats()] or [L.decodes]
    lat = [c["final_after_stop_s"] for c in clips if c["final_after_stop_s"] is not None]
    out["final_max_s"] = max(lat) if lat else None
    out["ok"] = (out["procs_alive"] == live.PROCS and all(c["text"] for c in clips) and len(lat) == len(clips)
                 and max(lat) < FINAL_LIMIT_S and all(out["decodes_per_proc"]) and not any(c["errors"] for c in clips))
    for p in L.procs:
        p.stop()
    return out


@app.function(image=img_en, gpu=live.EN["gpu"], volumes={"/work": vol}, timeout=600, cpu=2.0, memory=8192)
def boot_en():
    """The English lessons' pool (Whisper): boots as the service does and streams two English clips at once, with a lesson prompt."""
    import asyncio
    import time

    import numpy as np
    import soundfile as sf
    sys.path.insert(0, "/root")
    import listen
    out = {"settings": dict(live.EN)}
    t = time.time()
    try:
        L = listen.Listener(live.EN["model"], preset=live.EN["preset"], max_batch=8)
    except Exception as e:
        return {"ok": False, "error": f"boot: {type(e).__name__}: {e}"[:600]}
    out["load_s"] = round(time.time() - t, 1)
    man = json.load(open("/work/sets/manifest.json"))
    ms = sorted([x for x in man if x["set"] == "en" and 2.5 < x["dur"] <= 9], key=lambda x: x["dur"])[:2]

    async def one(m, prompt):
        a = sf.read(f"/work/sets/en/{m['id']}.wav", dtype="float32")[0]
        ev = []
        s = L.stream("en", on_event=lambda e: ev.append((time.time(), e)), prompt=prompt)
        pcm = (np.clip(np.concatenate([a, np.zeros(int(1.5 * 16000), dtype="float32")]), -1, 1) * 32767).astype("<i2").tobytes()
        t0 = time.time()
        for i, k in enumerate(range(0, len(pcm), 640)):
            s.push(pcm[k:k + 640])
            d = t0 + (i + 1) * 0.02 - time.time()
            if d > 0:
                await asyncio.sleep(d)
        await asyncio.sleep(1.0)
        fins = [(tt, e) for tt, e in ev if e["type"] == "final" and e["text"]]
        return {"id": m["id"], "prompt": bool(prompt), "text": " ".join(e["text"] for _, e in fins)[:120], "ref": m["ref"][:120],
                "final_after_stop_s": round(fins[-1][0] - (t0 + speech_end(a)), 2) if fins else None,
                "errors": sum(1 for _, e in ev if e.get("err"))}

    async def both():
        return await asyncio.gather(one(ms[0], "The water cycle, evaporation, condensation"), one(ms[1], None))
    out["clips"] = asyncio.run(both())
    lat = [c["final_after_stop_s"] for c in out["clips"] if c["final_after_stop_s"] is not None]
    out["final_max_s"] = max(lat) if lat else None
    out["ok"] = (all(c["text"] for c in out["clips"]) and len(lat) == len(out["clips"]) and max(lat) < FINAL_LIMIT_S
                 and not any(c["errors"] for c in out["clips"]))
    return out


@app.local_entrypoint()
def main(out: str = "probe.json"):
    calls = [boot.spawn()] + ([boot_en.spawn()] if live.EN["on"] else [])  # both pools at once
    def get(c):  # one pool's failure must not hide the other's result
        try:
            return c.get()
        except Exception as e:
            return {"ok": False, "error": f"{type(e).__name__}: {e}"[:600]}
    r = get(calls[0])
    if live.EN["on"]:
        r = {**r, "english_pool": get(calls[1])}
        r["ok"] = bool(r.get("ok")) and bool(r["english_pool"].get("ok"))
    print("PROBE " + json.dumps(r, ensure_ascii=False))
    with open(out, "w") as f:
        json.dump(r, f, ensure_ascii=False, indent=1)
    if not r.get("ok"):
        raise SystemExit(1)
