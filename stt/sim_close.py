"""Does each sentence close in time? (6 Dec, late; CPU only, no GPU.)
The real listen.Stream code with the real Silero VAD on the real test clips, several students at once, and ONE simulated GPU
worker that behaves like Listener._worker (finals first, partials of one language batched, stale jobs skipped, the new "hold" and
"partial_batch_s" settings). A decode takes  slow * (fixed + per_s * (longest + bf * rest of the batch's audio))  seconds.
1. calibrate: the rig of the real dedicated-L40S runs (3 s gaps, no long clips; today and today+context, 2 and 3 students),
   to pick fixed/per_s/bf that give the measured GPU busy and final p50/p95;
2. split card: the same speed made slower (the listener shares the card), the rig of the split-card finding (1.2 s gaps,
   long Egyptian clips), chunked as handed over (c23ef91b8) and as fixed now, plus the queue settings.
Reports per run: sentences closed within 1.8 s of the student stopping, close p50/p95, GPU busy, and for late sentences what
the final waited for. Run: modal run stt/sim_close.py   (needs stt/listen_c23.py = listen.py at c23ef91b8, made by the workflow)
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
       .add_local_file(os.path.join(HERE, "listen.py"), "/root/listen.py")
       .add_local_file(os.path.join(HERE, "listen_c23.py"), "/root/listen_c23.py"))

CLOSE_S = 1.8
SR = 16000
REAL_L40S = {  # measured on the dedicated L40S (6 Dec): gpu busy %, final p50, p95
    ("today", 2): (59.0, 0.84, 2.11), ("today", 3): (82.2, 1.06, 2.45),
    ("today_ctx", 2): (47.1, 0.61, 1.59), ("today_ctx", 3): (73.2, 0.94, 2.32),
}


def layout(clips_ar, clips_en, students, gap, seconds):
    import numpy as np
    plans, pcms = [], []
    for i in range(students):
        pool = clips_ar if i % 2 == 0 else clips_en
        k0, off, plan, k = (i // 2) * 5, 0.37 * i, [], 0
        while off < seconds:
            c = pool[(k0 + k) % len(pool)]
            plan.append((off, c))
            off += len(c["a"]) / SR + gap
            k += 1
        pcm = np.zeros(int((off + 4) * SR), dtype="float32")
        for o, c in plan:
            pcm[int(o * SR):int(o * SR) + len(c["a"])] = c["a"]
        plans.append(plan)
        pcms.append((np.clip(pcm, -1, 1) * 32767).astype("<i2").tobytes())
    return plans, pcms


def vad_probs(pcms):
    """Silero on every 512-sample frame of each student's audio, as the Stream runs it (same state, same order)."""
    import numpy as np
    import torch
    from silero_vad import load_silero_vad
    out = []
    for pcm in pcms:
        a = np.frombuffer(pcm, dtype=np.int16).astype("float32") / 32768.0
        v = load_silero_vad()
        with torch.inference_mode():
            out.append([float(v(torch.from_numpy(a[k:k + 512]), SR)) for k in range(0, len(a) - 511, 512)])
    return out


def simulate(mod, plans, pcms, probs, preset, speed, tune=None, seconds=150, trace=0):
    import asyncio
    import heapq
    import itertools

    fixed, per_s, bf, slow = speed

    class FT:
        @staticmethod
        def inference_mode():
            import contextlib
            return contextlib.nullcontext()

        @staticmethod
        def from_numpy(x):
            return x

    feed = iter(probs)

    def make_vad():
        it = iter(next(feed))
        return lambda f, sr: next(it)

    class W:  # the Listener as a Stream sees it, with one simulated GPU worker like Listener._worker
        torch = FT

        def __init__(self):
            self.make_vad = make_vad
            self.cfg = {**dict(spec_after=0.12, end_silence=0.32, min_speech=0.25, vad_on=0.5, vad_off=0.35),
                        **getattr(mod, "QUEUE_DEFAULTS", {}), **mod.PRESETS[preset.split("+")[0]], **(tune or {})}
            self.q, self.seq, self.now, self.busy, self.hold_until = [], itertools.count(), 0.0, None, 0.0
            self.decoded = {"final": 0.0, "partial": 0.0}
            self.busy_s, self.who, self.log = 0.0, 0, []

        def hold_partials(self, s):
            self.hold_until = max(self.hold_until, self.now + s)

        def submit(self, prio, audio, lang, loop, done, stale=None):
            job = {"prio": prio, "audio_s": len(audio) / SR, "lang": lang, "done": done, "stale": stale, "who": self.who,
                   "asked": self.now}
            self.log.append(job)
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
                        j["end"] = until
                        j["done"]("x", 1, len(jobs), None)
                    continue
                if not self.q or (self.q[0][0] >= 2 and now < self.hold_until):
                    return
                prio, _, job = heapq.heappop(self.q)
                jobs, cap, tot = [job], self.cfg.get("partial_batch_s", 0.0), job["audio_s"]
                if prio == 2:
                    rest = []
                    while self.q:
                        item = heapq.heappop(self.q)
                        j = item[2]
                        if item[0] == 2 and j["lang"] == job["lang"] and len(jobs) < 4 and (not cap or tot + j["audio_s"] <= cap):
                            jobs.append(j)
                            tot += j["audio_s"]
                        else:
                            rest.append(item)
                    for item in rest:
                        heapq.heappush(self.q, item)
                live = []
                for j in jobs:
                    if j["stale"] and j["stale"]():
                        j["skipped"] = True
                        j["done"](None, 0, 0, None)
                    else:
                        live.append(j)
                if not live:
                    continue
                lens = sorted((j["audio_s"] for j in live), reverse=True)
                d = slow * (fixed + per_s * (lens[0] + bf * sum(lens[1:])))
                self.decoded["partial" if prio == 2 else "final"] += sum(lens)
                self.busy_s += d
                for j in live:
                    j["start"], j["batch"] = now, len(live)
                self.busy = (now + d, live)

    L = W()
    students = len(pcms)
    finals = [[] for _ in range(students)]

    async def go():
        streams = []
        for i in range(students):
            s = mod.Stream(L, "ar" if i % 2 == 0 else "en", None)
            s.cb = (lambda i: lambda e: finals[i].append((L.now, e)) if e["type"] == "final" else None)(i)
            streams.append(s)
        n = max(len(p) for p in pcms)
        for k in range(0, n, 640):
            for i, s in enumerate(streams):
                if k + 640 <= len(pcms[i]):
                    L.who = i
                    s.push(pcms[i][k:k + 640])
            L.tick((k // 2 + 320) / SR)
            await asyncio.sleep(0)
        for _ in range(400):
            L.tick(L.now + 0.05)
    asyncio.run(go())

    rows = []
    for i in range(students):
        for (o, c) in plans[i]:
            end = o + c["sp1"]
            if end > seconds:
                break
            after = [t for t, e in finals[i] if t >= end - 0.05]
            close = round(after[0] - end, 2) if after else None
            rows.append({"student": i, "id": c["id"], "dur": round(len(c["a"]) / SR, 1), "end": end, "close_s": close,
                         "in_time": close is not None and close <= CLOSE_S})
    lat = sorted(r["close_s"] for r in rows if r["close_s"] is not None)

    def pct(q):
        return lat[min(len(lat) - 1, int(q * len(lat)))] if lat else None

    def why(r):  # what the final of a late sentence waited for
        end, t_close = r["end"], r["end"] + (r["close_s"] or 9)
        own = [j for j in L.log if j["who"] == r["student"] and j["prio"] < 2 and end - 12 <= j["asked"] <= t_close
               and not j.get("skipped") and "start" in j]
        running = [j for j in L.log if "start" in j and j["start"] <= end < j["end"]]
        f = lambda j: {"who": j["who"], "prio": j["prio"], "audio_s": round(j["audio_s"], 1), "batch": j.get("batch"),  # noqa: E731
                       "asked": round(j["asked"] - end, 2), "start": round(j["start"] - end, 2), "end": round(j["end"] - end, 2)}
        return {"id": r["id"], "dur": r["dur"], "close_s": r["close_s"], "own_decodes": [f(j) for j in own[-3:]],
                "running_at_stop": [f(j) for j in running]}
    late = [r for r in rows if not r["in_time"]]
    out = {"preset": preset, "speed": list(speed), "students": students, "tune": tune or {}, "sentences": len(rows),
           "closed_in_time": sum(r["in_time"] for r in rows), "close_p50_s": pct(0.5), "close_p95_s": pct(0.95),
           "close_max_s": lat[-1] if lat else None, "gpu_busy_pct": round(100 * L.busy_s / (seconds + 4), 1),
           "final_audio_s": round(L.decoded["final"], 1), "partial_audio_s": round(L.decoded["partial"], 1),
           "late": [(r["id"], r["dur"], r["close_s"]) for r in late][:14]}
    if trace:
        out["why_late"] = [why(r) for r in late[:trace]]
    return out


def load_clips(root, man, long_egy):
    import soundfile as sf
    import torch
    from silero_vad import get_speech_timestamps, load_silero_vad
    vad = load_silero_vad()
    pools = {}
    for st, hi in (("fusha", 10), ("egy", 16), ("mixed", 10), ("en", 10), ("kids", 10)):
        ms = sorted([m for m in man if m["set"] == st and 2.0 < m["dur"] <= hi], key=lambda m: m["dur"])[:14]
        if st == "egy" and long_egy:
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


SPEEDS = [(f, p, b, 1.0) for f in (0.1, 0.15, 0.2) for p in (0.04, 0.06, 0.08) for b in (0.35, 0.7)]
SLOWS = (1.0, 1.5, 2.0, 2.5)
SPLIT_RUNS = [  # (module, preset label, tune) on the split-card rig, 3 students
    ("listen_c23", "chunked", None),
    ("listen", "fewer_partials", None),
    ("listen", "chunked", None),
    ("listen", "chunked+hold", {"hold": 0.05}),
    ("listen", "chunked+cap8", {"partial_batch_s": 8.0}),
    ("listen", "chunked+hold+cap8", {"hold": 0.05, "partial_batch_s": 8.0}),
    ("listen", "chunked+hold+cap8+p2.4", {"hold": 0.05, "partial_batch_s": 8.0, "partial_every": 2.4}),
    ("listen", "chunked+hold+cap6+w4", {"hold": 0.05, "partial_batch_s": 6.0, "window": 4.0}),
    ("listen", "finals_only", None),
]


@app.function(image=img, volumes={"/work": vol}, cpu=4, memory=8192, timeout=3000)
def remote():
    import torch
    sys.path.insert(0, "/root")
    import listen
    import listen_c23
    mods = {"listen": listen, "listen_c23": listen_c23}
    torch.set_num_threads(1)
    man = json.load(open("/work/sets/manifest.json"))
    out = {"calibrate": [], "split": []}

    # 1. calibrate on the dedicated-L40S rig (3 s gaps, no long clips)
    ar, en = load_clips("/work/sets", man, long_egy=False)
    lay = {}
    for n in (2, 3):
        plans, pcms = layout(ar, en, n, 3.0, 150)
        lay[n] = (plans, pcms, vad_probs(pcms))
    scores = []
    for sp in SPEEDS:
        err, got = 0.0, {}
        for (name, n), (busy, p50, p95) in REAL_L40S.items():
            plans, pcms, probs = lay[n]
            r = simulate(listen, plans, pcms, probs, "today", sp, {"context": 1.0} if name == "today_ctx" else None)
            got[f"{name}_{n}"] = (r["gpu_busy_pct"], r["close_p50_s"], r["close_p95_s"])
            err += ((r["gpu_busy_pct"] - busy) / 10) ** 2 + ((r["close_p50_s"] - p50) / 0.2) ** 2 + ((r["close_p95_s"] - p95) / 0.5) ** 2
        scores.append((round(err, 2), sp, got))
        print("CAL " + json.dumps({"err": round(err, 2), "speed": sp, "got": got}), flush=True)
    scores.sort(key=lambda x: x[0])
    best = scores[0][1]
    out["calibrate"] = scores[:5]
    print("BEST " + json.dumps({"speed": best, "err": scores[0][0], "got": scores[0][2]}), flush=True)

    # 2. the split-card rig (1.2 s gaps, long Egyptian clips, 3 students): which slowdown gives the finding, then the fixes
    ar, en = load_clips("/work/sets", man, long_egy=True)
    plans, pcms = layout(ar, en, 3, 1.2, 150)
    probs = vad_probs(pcms)
    for slow in SLOWS:
        sp = (best[0], best[1], best[2], slow)
        for m, preset, tune in SPLIT_RUNS:
            r = simulate(mods[m], plans, pcms, probs, preset, sp, tune, trace=4 if slow == 2.0 else 0)
            r["code"] = "c23ef91b8" if m == "listen_c23" else "fixed"
            print("SIM " + json.dumps(r, ensure_ascii=False), flush=True)
            out["split"].append(r)
    return out


@app.local_entrypoint()
def main():
    os.makedirs("out", exist_ok=True)
    json.dump(remote.remote(), open("out/sim_close.json", "w"), indent=1, ensure_ascii=False)
