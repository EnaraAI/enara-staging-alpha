"""Where do sentences get cut? (6 Dec, live fix). CPU only, no GPU: the real listen.Stream state machine (VAD, pause, reopen) runs
on every test clip with a stub decoder, so each final's audio span is known exactly. For each setting: clips split into more than
one final, and clips whose speech end is not inside any final (the end of the sentence never reaches the GPU = lost).
Run: modal run stt/vad_trace.py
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

SETTINGS = {
    "today (0.32, no reopen)": dict(end_silence=0.32, reopen=0.0),
    "reopen 1 s, 0.32": dict(end_silence=0.32, reopen=1.0),
    "reopen 1 s, 0.45": dict(end_silence=0.45, reopen=1.0),
    "no reopen, 0.6": dict(end_silence=0.6, reopen=0.0),
    "no reopen, 0.8": dict(end_silence=0.8, reopen=0.0),
    "vad_off 0.2, 0.32": dict(end_silence=0.32, reopen=0.0, vad_off=0.2),
    "vad_off 0.2, reopen, 0.45": dict(end_silence=0.45, reopen=1.0, vad_off=0.2),
}


@app.function(image=img, volumes={"/work": vol}, cpu=4, memory=4096, timeout=1200)
def trace():
    import asyncio
    import sys

    import numpy as np
    import soundfile as sf
    import torch
    from silero_vad import get_speech_timestamps, load_silero_vad
    sys.path.insert(0, "/root")
    import listen

    torch.set_num_threads(1)
    man = json.load(open("/work/sets/manifest.json"))
    vad = load_silero_vad()
    clips = []
    for st, hi in (("fusha", 10), ("egy", 16), ("mixed", 10), ("en", 10), ("kids", 10)):
        for m in sorted([m for m in man if m["set"] == st and 2.0 < m["dur"] <= hi], key=lambda m: m["dur"])[:14]:
            a = sf.read(f"/work/sets/{st}/{m['id']}.wav", dtype="float32")[0]
            ts = get_speech_timestamps(torch.from_numpy(a), vad, sampling_rate=16000)
            if ts:
                clips.append({"id": m["id"], "set": st, "a": a, "sp0": ts[0]["start"] / 16000, "sp1": ts[-1]["end"] / 16000,
                              "gaps": [round((ts[k + 1]["start"] - ts[k]["end"]) / 16000, 2) for k in range(len(ts) - 1)]})

    class Stub:  # the real Stream with a decoder that answers at once
        def __init__(self, **c):
            self.torch = torch
            self.cfg = dict(partial_every=0.8, window=12.0, spec_after=0.12, end_silence=0.32, min_speech=0.25, vad_on=0.5,
                            vad_off=0.35, reopen=1.0)
            self.cfg.update(c)

        def submit(self, prio, audio, lang, loop, done, stale=None):
            loop.call_soon(done, "x" if prio < 2 else "", 0, 1, None)

    async def run(cfg, c):
        fins = []
        s = listen.Stream(Stub(**cfg), "en", None)
        s.cb = lambda e: fins.append((round(s.t, 2), e["audio_s"])) if e["type"] == "final" else None
        pcm = (np.clip(np.concatenate([c["a"], np.zeros(48000, dtype="float32")]), -1, 1) * 32767).astype("<i2").tobytes()
        for k in range(0, len(pcm), 640):
            s.push(pcm[k:k + 640])
            await asyncio.sleep(0)
        return fins  # (stream time when the final was made, seconds of audio in it)

    out = {}
    for name, cfg in SETTINGS.items():
        rows = []
        for c in clips:
            fins = asyncio.run(run(cfg, c))
            # the audio a final covers ends end_silence before it is made; the speech end is inside if that point is after sp1
            covered_to = max([t - cfg["end_silence"] for t, _ in fins], default=0)
            lost = covered_to < c["sp1"] - 0.15
            rows.append({"id": c["id"], "set": c["set"], "finals": len(fins), "lost": lost, "sp1": round(c["sp1"], 2),
                         "covered_to": round(covered_to, 2), "fins": fins, "gaps": c["gaps"]})
        split = [r for r in rows if r["finals"] > 1]
        lost = [r for r in rows if r["lost"]]
        out[name] = {"clips": len(rows), "split": len(split), "lost_end": len(lost), "no_final": sum(1 for r in rows if not r["finals"]),
                     "split_ids": [r["id"] for r in split], "lost": [{k: r[k] for k in ("id", "sp1", "covered_to", "fins", "gaps")}
                                                                   for r in lost]}
        print("SETTING", name, json.dumps({k: v for k, v in out[name].items() if k != "lost"}), flush=True)
        for r in out[name]["lost"]:
            print("   lost:", json.dumps(r), flush=True)
    # the frame-by-frame speech probability at the end of the two English cut clips
    for c in clips:
        if c["id"] in ("en_0133", "en_0121"):
            vad.reset_states()
            ps = [float(vad(torch.from_numpy(c["a"][k:k + 512]), 16000)) for k in range(0, len(c["a"]) - 511, 512)]
            print("PROB", c["id"], "sp1", round(c["sp1"], 2), " ".join(f"{k * 0.032:.2f}:{p:.2f}" for k, p in enumerate(ps)
                                                                    if k * 0.032 > c["sp1"] - 2.5), flush=True)
    return out


@app.local_entrypoint()
def main():
    os.makedirs("out", exist_ok=True)
    json.dump(trace.remote(), open("out/vad_trace.json", "w"), indent=1)
