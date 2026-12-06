"""Does each sentence close in time? (6 Dec, late; CPU only, no GPU.)
The real listen.Stream code with the real Silero VAD on the real test clips, several students at once, the rig's pattern (1.2 s of
silence after each clip), and ONE simulated GPU worker with decode times (fixed cost + cost per second of audio; partials of the
same language batched, as in listen.py). Reports, per setting: how many sentences closed (final text out) within 1.8 s of the
student stopping, final p50/p95, and how much audio the worker decoded.
Run: modal run stt/sim_close.py            (or locally with silero-vad + torch CPU and a folder of clips: python sim_close.py DIR)
"""
import json
import os
import sys

import modal

HERE = os.path.dirname(os.path.abspath(__file__))
app = modal.App("stt-listen-cost")
vol = modal.Volume.from_name("stt-race-work")
img = (modal.Image.debian_slim(python_version="3.11")
       .apt_install("libsndfile1")
       .pip_install("torch==2.8.0", "numpy==1.26.4", "soundfile==0.13.1", "silero-vad==6.3", "packaging==24.2",
                    extra_index_url="https://download.pytorch.org/whl/cpu")
       .add_local_file(os.path.join(HERE, "listen.py"), "/root/listen.py"))

SPEEDS = {  # seconds per decode = fixed + per_s * seconds of audio (a batch costs fixed once + per_s * all its audio)
    "H100-like": (0.12, 0.06),
    "L40S-shared": (0.20, 0.12),
}
GAP = 1.2
CLOSE_S = 1.8


def simulate(listen, clips_ar, clips_en, preset, speed, students=3, seconds=150, tune=None):
    import asyncio
    import heapq
    import itertools

    import numpy as np
    import torch
    from silero_vad import load_silero_vad

    SR = 16000
    fixed, per_s = SPEEDS[speed]

    class W:  # the Listener as a Stream sees it, with one simulated GPU worker
        def __init__(self):
            self.torch = torch
            self.make_vad = load_silero_vad
            self.cfg = dict(spec_after=0.12, end_silence=0.32, min_speech=0.25, vad_on=0.5, vad_off=0.35,
                            **listen.PRESETS[preset], **(tune or {}))
            self.q, self.seq, self.now, self.busy = [], itertools.count(), 0.0, None
            self.decoded = {"final": 0.0, "partial": 0.0}
            self.busy_s = 0.0

        def submit(self, prio, audio, lang, loop, done, stale=None):
            job = {"prio": prio, "audio": audio, "lang": lang, "done": done, "stale": stale}
            heapq.heappush(self.q, (prio, next(self.seq), job))

        def tick(self, now):
            self.now = now
            while True:
                if self.busy is not None:
                    until, jobs = self.busy
                    if now < until:
                        return
                    self.busy = None
                    for j in jobs:
                        j["done"]("x", 1, len(jobs), None)
                    continue
                if not self.q:
                    return
                prio, _, job = heapq.heappop(self.q)
                jobs = [job]
                if prio == 2:
                    rest = []
                    while self.q:
                        item = heapq.heappop(self.q)
                        if item[0] == 2 and item[2]["lang"] == job["lang"] and len(jobs) < 4:
                            jobs.append(item[2])
                        else:
                            rest.append(item)
                    for item in rest:
                        heapq.heappush(self.q, item)
                live = []
                for j in jobs:
                    if j["stale"] and j["stale"]():
                        j["done"](None, 0, 0, None)
                    else:
                        live.append(j)
                if not live:
                    continue
                audio_s = sum(len(j["audio"]) for j in live) / SR
                self.decoded["partial" if prio == 2 else "final"] += audio_s
                d = fixed + per_s * audio_s
                self.busy_s += d
                self.busy = (now + d, live)

    L = W()
    plans, pcms, finals = [], [], []
    for i in range(students):
        pool = clips_ar if i % 2 == 0 else clips_en
        k0, off, plan, k = (i // 2) * 5, 0.37 * i, [], 0
        while off < seconds:
            c = pool[(k0 + k) % len(pool)]
            plan.append((off, c))
            off += len(c["a"]) / SR + GAP
            k += 1
        pcm = np.zeros(int((off + 4) * SR), dtype="float32")
        for o, c in plan:
            pcm[int(o * SR):int(o * SR) + len(c["a"])] = c["a"]
        plans.append(plan)
        pcms.append((np.clip(pcm, -1, 1) * 32767).astype("<i2").tobytes())
        finals.append([])

    async def go():
        streams = []
        for i in range(students):
            s = listen.Stream(L, "ar" if i % 2 == 0 else "en", None)
            s.cb = (lambda i: lambda e: finals[i].append((L.now, e)) if e["type"] == "final" else None)(i)
            streams.append(s)
        n = max(len(p) for p in pcms)
        for k in range(0, n, 640):
            for i, s in enumerate(streams):
                if k < len(pcms[i]):
                    s.push(pcms[i][k:k + 640])
            L.tick((k // 2 + 320) / SR)
            await asyncio.sleep(0)
        for _ in range(200):
            L.tick(L.now + 0.05)
    asyncio.run(go())

    rows = []
    for i in range(students):
        plan = plans[i]
        for n, (o, c) in enumerate(plan):
            end = o + c["sp1"]
            if end > seconds:
                break
            hi = plan[n + 1][0] + plan[n + 1][1]["sp0"] if n + 1 < len(plan) else 1e9
            # the final that closes this sentence: the first final made after the speech ended (it may land after hi: late)
            after = [t for t, e in finals[i] if t >= end - 0.05]
            close = round(after[0] - end, 2) if after else None
            rows.append({"student": i, "id": c["id"], "dur": round(len(c["a"]) / SR, 1), "close_s": close,
                         "in_time": close is not None and close <= CLOSE_S,
                         "finals_in_window": sum(1 for t, _ in finals[i] if o + c["sp0"] <= t < hi)})
    lat = sorted(r["close_s"] for r in rows if r["close_s"] is not None)

    def pct(q):
        return lat[min(len(lat) - 1, int(q * len(lat)))] if lat else None
    return {"preset": preset, "speed": speed, "students": students, "tune": tune or {}, "sentences": len(rows),
            "closed_in_time": sum(r["in_time"] for r in rows), "close_p50_s": pct(0.5), "close_p95_s": pct(0.95),
            "close_max_s": lat[-1] if lat else None, "gpu_busy_pct": round(100 * L.busy_s / (seconds + 4), 1),
            "final_audio_s": round(L.decoded["final"], 1), "partial_audio_s": round(L.decoded["partial"], 1),
            "late": [(r["id"], r["dur"], r["close_s"]) for r in rows if not r["in_time"]][:12]}


def load_clips(root, man):
    import soundfile as sf
    import torch
    from silero_vad import get_speech_timestamps, load_silero_vad
    vad = load_silero_vad()
    pools = {}
    for st, hi in (("fusha", 10), ("egy", 16), ("mixed", 10), ("en", 10), ("kids", 10)):
        ms = sorted([m for m in man if m["set"] == st and 2.0 < m["dur"] <= hi], key=lambda m: m["dur"])[:14]
        if st == "egy":
            ms += sorted([m for m in man if m["set"] == st and 20.0 <= m["dur"] <= 30.0], key=lambda m: -m["dur"])[:4]
        clips = []
        for m in ms:
            a = sf.read(f"{root}/{st}/{m['id']}.wav", dtype="float32")[0]
            ts = get_speech_timestamps(torch.from_numpy(a), vad, sampling_rate=16000)
            if ts:
                clips.append({"id": m["id"], "set": st, "a": a, "sp0": ts[0]["start"] / 16000, "sp1": ts[-1]["end"] / 16000})
        pools[st] = clips
    egy = pools["egy"]
    arabic = [c for trio in zip(pools["fusha"], egy, pools["mixed"]) for c in trio] + egy[14:]
    english = [c for pair in zip(pools["en"], pools["kids"]) for c in pair]
    return arabic, english


RUNS = [  # (preset, speed, students, tune)
    ("fewer_partials", "L40S-shared", 3, None),
    ("chunked", "L40S-shared", 3, None),
    ("fewer_partials", "H100-like", 2, None),
    ("chunked", "H100-like", 2, None),
    ("chunked", "H100-like", 3, None),
]


@app.function(image=img, volumes={"/work": vol}, cpu=4, memory=8192, timeout=3000)
def remote(runs):
    import torch
    sys.path.insert(0, "/root")
    import listen
    torch.set_num_threads(1)
    arabic, english = load_clips("/work/sets", json.load(open("/work/sets/manifest.json")))
    out = []
    for preset, speed, n, tune in runs:
        r = simulate(listen, arabic, english, preset, speed, n, tune=tune)
        print("SIM " + json.dumps(r, ensure_ascii=False), flush=True)
        out.append(r)
    return out


@app.local_entrypoint()
def main():
    os.makedirs("out", exist_ok=True)
    json.dump(remote.remote(RUNS), open("out/sim_close.json", "w"), indent=1)
