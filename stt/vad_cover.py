"""Lost sentence starts and ends (7 Dec): CPU only. The ramp's exact student audio (same clip order, gaps and clips as cost_ramp.py
for N students) through the real listen.Stream with the real Silero VAD and a stub decoder. For every clip: is all of its speech
(offline Silero start/end) inside the audio of some final? Counts clips with a cut start, a cut end, or speech outside every
final, per voice-detector setting. The model does not matter here: what reaches a decode is decided before the GPU.
Run: modal run stt/vad_cover.py --students 6
"""
import json
import os

import modal

HERE = os.path.dirname(os.path.abspath(__file__))
app = modal.App("stt-listen-cost")
vol = modal.Volume.from_name("stt-race-work")
img = (modal.Image.debian_slim(python_version="3.11")
       .apt_install("libsndfile1")
       .pip_install("torch==2.8.0", "numpy==1.26.4", "soundfile==0.13.1", "silero-vad==6.3", "packaging==24.2",
                    extra_index_url="https://download.pytorch.org/whl/cpu")
       .add_local_file(os.path.join(HERE, "listen.py"), "/root/listen.py"))

VARIANTS = {"chunked_lean (before)": {"preset": "chunked_lean"}, "chunked_lean_v2 (fix)": {"preset": "chunked_lean_v2"},
            "chunked_lean_v2_omni (lead 0.3)": {"preset": "chunked_lean_v2_omni"}}
GATE = "chunked_lean_v2 (fix)"  # no sentence start cut, and the 4 English clips that lost their ends on the card keep them
GATE_CLIPS = ("en_0076", "en_0116", "en_0120", "en_0133")


@app.function(image=img, volumes={"/work": vol}, cpu=8, memory=8192, timeout=1500)
def cover(students, seconds, variants):
    import asyncio
    import sys
    from concurrent.futures import ProcessPoolExecutor

    import numpy as np
    import soundfile as sf
    import torch
    from silero_vad import get_speech_timestamps, load_silero_vad
    sys.path.insert(0, "/root")
    torch.set_num_threads(1)

    man = json.load(open("/work/sets/manifest.json"))
    vad = load_silero_vad()
    pools = {}
    for st, hi in (("fusha", 10), ("egy", 16), ("mixed", 10), ("en", 10), ("kids", 10)):  # as cost_ramp.run_level
        ms = sorted([m for m in man if m["set"] == st and 2.0 < m["dur"] <= hi], key=lambda m: m["dur"])[:14]
        clips = []
        for m in ms:
            a = sf.read(f"/work/sets/{st}/{m['id']}.wav", dtype="float32")[0]
            ts = get_speech_timestamps(torch.from_numpy(a), vad, sampling_rate=16000)
            if ts:
                clips.append({"id": m["id"], "set": st, "a": a, "sp0": ts[0]["start"] / 16000, "sp1": ts[-1]["end"] / 16000})
        pools[st] = clips
    arabic = [c for trio in zip(pools["fusha"], pools["egy"], pools["mixed"]) for c in trio]
    english = [c for pair in zip(pools["en"], pools["kids"]) for c in pair]
    jobs = []
    for i in range(students):
        pool = arabic if i % 2 == 0 else english
        k0, plan, off, k = (i // 2) * 5, [], 0.0, 0
        while off < seconds:
            c = pool[(k0 + k) % len(pool)]
            plan.append((off, c))
            off += len(c["a"]) / 16000 + 3.0
            k += 1
        pcm = bytearray()
        for o, c in plan:
            pcm += bytes(max(0, int(o * 16000) - len(pcm) // 2) * 2)
            pcm += (np.clip(c["a"], -1, 1) * 32767).astype("<i2").tobytes()
        pcm += bytes(3 * 16000 * 2)
        jobs.append((i, bytes(pcm), [(o, c["id"], c["set"], c["sp0"], c["sp1"]) for o, c in plan if o + c["sp1"] <= seconds + 1]))
    out = {}
    with ProcessPoolExecutor(8) as ex:
        for name, tune in variants.items():
            res = list(ex.map(_one, [(j, tune) for j in jobs]))
            rows = [r for rr in res for r in rr]
            out[name] = {"clips": len(rows), "cut_start": sum(r["cut_start"] for r in rows),
                         "cut_end": sum(r["cut_end"] for r in rows), "split": sum(r["finals"] > 1 for r in rows),
                         "speech_lost_s": round(sum(r["lost_s"] for r in rows), 2),
                         "bad": [r for r in rows if r["cut_start"] or r["cut_end"]][:12],
                         "gate_clips": [r for r in rows if r["id"] in GATE_CLIPS]}
            print("COVER", name, json.dumps({k: v for k, v in out[name].items() if k != "bad"}), flush=True)
    return out


def _one(arg):
    """One student's audio through the real Stream (real Silero), stub decoder; each final's audio span."""
    import asyncio
    import sys
    (i, pcm, plan), tune = arg
    sys.path.insert(0, "/root")
    import numpy as np
    import torch
    torch.set_num_threads(1)
    import listen

    class L:
        cfg = {**dict(spec_after=0.12, end_silence=0.32, min_speech=0.25, vad_on=0.5, vad_off=0.35), **listen.QUEUE_DEFAULTS,
               **listen.VAD_DEFAULTS, **listen.PRESETS[tune.get("preset", "chunked_lean")]}
        cfg.update({k: v for k, v in tune.items() if k != "preset"})

        @staticmethod
        def submit(prio, audio, lang, loop, done, stale=None):
            loop.call_soon(done, "x", 0, 1, None)

        @staticmethod
        def hold_partials(s):
            pass

    L.torch = torch
    spans, starts = [], []

    async def go():
        s = listen.Stream(L, "en", lambda e: None)
        orig_finish = s._finish

        def fin(end_t):
            cur = s.cur
            spans.append((cur["t0"], s.t - s.quiet_s))
            orig_finish(end_t)
        s._finish = fin
        orig_frame = s._frame

        def frame(f):
            was = s.speaking
            orig_frame(f)
            if s.speaking and not was:
                s.cur["t0"] = s.t - len(s.utt[0]) / 16000  # the lead-in is part of the decoded audio
        s._frame = frame
        for k in range(0, len(pcm), 640):
            s.push(pcm[k:k + 640])
            if k % 64000 == 0:
                await asyncio.sleep(0)
        await asyncio.sleep(0.01)
    asyncio.run(go())
    rows = []
    for o, cid, st, sp0, sp1 in plan:
        a, b = o + sp0, o + sp1
        mine = [(x, y) for x, y in spans if y > a - 0.5 and x < b + 0.5]
        covered = 0.0
        for x, y in mine:
            covered += max(0.0, min(y, b) - max(x, a))
        rows.append({"student": i, "id": cid, "set": st, "finals": len(mine),
                     "cut_start": bool(mine) and min(x for x, _ in mine) > a + 0.08,
                     "cut_end": bool(mine) and max(y for _, y in mine) < b - 0.08,
                     "lost_s": round(max(0.0, (b - a) - covered), 2) if mine else round(b - a, 2)})
    return rows


@app.local_entrypoint()
def main(students: int = 6, seconds: float = 60.0, out: str = "out"):
    os.makedirs(out, exist_ok=True)
    r = cover.remote(students, seconds, VARIANTS)
    json.dump(r, open(f"{out}/vad_cover_{students}.json", "w"), indent=1)
    for name, v in r.items():
        print("COVER", name, json.dumps({k: v[k] for k in v if k not in ("bad", "gate_clips")}))
    g = r[GATE]
    worst = max([c["lost_s"] for c in g["gate_clips"]] or [0.0])
    ok = g["cut_start"] == 0 and worst <= 0.15  # a final decodes 0.12 s past the detected end
    print(f"GATE {'pass' if ok else 'FAIL'}: {GATE}: {g['cut_start']} sentence starts cut; the 4 English clips "
          f"({len(g['gate_clips'])} plays) lose at most {worst:.2f} s")
    if not ok:
        raise SystemExit(1)
