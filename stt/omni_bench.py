"""Meta Omnilingual check (6 Dec, owner picked it): one L40S run, under about $0.40.

A) Which language setting to use: stored clips (code-switch, English, Egyptian, fusha) decoded with each setting
   (Egyptian arz_Arab, fusha arb_Arab, English eng_Latn, no hint). Error rate per set and setting.
B) Final latency, before and after: listen.py as its own process (local websocket), clips streamed in real time in
   20 ms frames. Before = wait 0.6 s of silence, then decode (what a plain end-of-speech wait gives).
   After = start the decode after 0.12 s of silence, send it at 0.32 s. Then the "after" setting with 3 streams at once.
C) GPU memory after load and at peak with 3 streams, GPU busy time per stream.
Run: modal run stt/omni_bench.py --out out   (app "stt-omni-bench", stops when done)
"""
import json
import os
import re

import modal

HERE = os.path.dirname(os.path.abspath(__file__))
app = modal.App("stt-omni-bench")
vol = modal.Volume.from_name("stt-race-work")
OMNI_CARD = "omniASR_LLM_1B"


def _omni_download():
    from omnilingual_asr.models.inference.pipeline import ASRInferencePipeline
    ASRInferencePipeline(model_card=OMNI_CARD)


# the same image as the live page's Omnilingual card (same layers, so it comes from the cache), plus the VAD and websockets
img = (
    modal.Image.debian_slim(python_version="3.11")
    .apt_install("ffmpeg", "libsndfile1", "build-essential", "cmake", "clang", "libboost-all-dev", "zlib1g-dev",
                 "libbz2-dev", "liblzma-dev")
    .pip_install("torch==2.8.0", "torchaudio==2.8.0")
    .pip_install("omnilingual-asr==0.2.0", "torch==2.8.0", "torchaudio==2.8.0", "soundfile==0.13.1",
                 "pyarrow==20.0.0")
    .env({"XDG_CACHE_HOME": "/models/cache", "FAIRSEQ2_CACHE_DIR": "/models/cache/fairseq2"})
    .run_function(_omni_download, gpu="L40S", timeout=1800)
    .pip_install("silero-vad==6.3", "packaging==24.2", "websockets==14.1", "torch==2.8.0")
    .add_local_file(os.path.join(HERE, "listen.py"), "/root/listen.py")
)

DIAC = re.compile(r"[ً-ْٰـ]")


def norm(t):
    t = DIAC.sub("", t.lower())
    t = re.sub(r"[إأآا]", "ا", t).replace("ى", "ي").replace("ة", "ه")
    t = re.sub(r"[^\w\s]", " ", t)
    return t.split()


def wer(ref, hyp):
    r, h = norm(ref), norm(hyp)
    d = list(range(len(h) + 1))
    for i in range(1, len(r) + 1):
        prev, d[0] = d[0], i
        for j in range(1, len(h) + 1):
            cur = d[j]
            d[j] = min(d[j] + 1, d[j - 1] + 1, prev + (r[i - 1] != h[j - 1]))
            prev = cur
    return d[len(h)], max(1, len(r))


@app.function(image=img, gpu="L40S", volumes={"/work": vol}, timeout=1500, cpu=4, memory=16384)
def bench():
    import asyncio
    import subprocess
    import sys
    import time

    import numpy as np
    import soundfile as sf
    import torch
    import websockets
    from silero_vad import get_speech_timestamps, load_silero_vad

    sys.path.insert(0, "/root")
    man = json.load(open("/work/sets/manifest.json"))

    def pick(st, n, lo=2.5, hi=10):
        c = sorted([m for m in man if m["set"] == st and m["dur"] > lo], key=lambda m: (not (m["dur"] < hi), m["dur"]))
        return c[:n]

    def load(m):
        return sf.read(f"/work/sets/{m['set']}/{m['id']}.wav", dtype="float32")[0]

    out = {}
    # ---------------------------------------------------------------- A) language setting (in this process)
    from omnilingual_asr.models.inference.pipeline import ASRInferencePipeline
    t = time.time()
    pipe = ASRInferencePipeline(model_card=OMNI_CARD)
    out["load_s_in_process"] = round(time.time() - t, 1)
    out["gpu_mem_model_gb"] = round(torch.cuda.memory_allocated() / 2**30, 2)
    sets = {"mixed": pick("mixed", 12), "en": pick("en", 8), "egy": pick("egy", 4, hi=14), "fusha": pick("fusha", 8)}
    settings = {"egyptian": "arz_Arab", "fusha": "arb_Arab", "english": "eng_Latn", "none": None}
    tmp = "/dev/shm/a.wav"
    lang_res, examples = {}, {}
    for st, ms in sets.items():
        for name, code in settings.items():
            e = n = 0
            ms_dec = []
            for m in ms:
                sf.write(tmp, load(m)[-39 * 16000:], 16000)
                t = time.time()
                hyp = (pipe.transcribe([tmp], batch_size=1, **({"lang": [code]} if code else {}))[0] or "").strip()
                ms_dec.append((time.time() - t) * 1000)
                a, b = wer(m["ref"], hyp)
                e, n = e + a, n + b
                if m is ms[0]:
                    examples[f"{st}/{name}"] = {"ref": m["ref"][:140], "hyp": hyp[:140]}
            lang_res[f"{st}/{name}"] = {"wer": round(100 * e / n, 1), "decode_ms_median": int(np.median(ms_dec))}
    out["language"], out["examples"] = lang_res, examples
    # decode time by clip length (one stream), and a batch of 3
    z = {}
    for sec in (2, 5, 10, 20):
        a = load(sets["egy"][0])[: sec * 16000]
        sf.write(tmp, a, 16000)
        ts = []
        for _ in range(3):
            t = time.time()
            pipe.transcribe([tmp], batch_size=1, lang=["arz_Arab"])
            ts.append((time.time() - t) * 1000)
        z[f"{sec}s"] = int(min(ts))
    sf.write("/dev/shm/b.wav", load(sets["egy"][0])[: 5 * 16000], 16000)
    sf.write("/dev/shm/c.wav", load(sets["egy"][1])[: 5 * 16000], 16000)
    t = time.time()
    pipe.transcribe(["/dev/shm/b.wav", "/dev/shm/c.wav", "/dev/shm/b.wav"], batch_size=3, lang=["arz_Arab"] * 3)
    z["batch3_5s"] = int((time.time() - t) * 1000)
    out["decode_ms_by_length"] = z
    out["gpu_mem_peak_gb_in_process"] = round(torch.cuda.max_memory_allocated() / 2**30, 2)
    del pipe
    torch.cuda.empty_cache()

    # ---------------------------------------------------------------- B, C) latency through the websocket process
    vad = load_silero_vad()
    clips = []
    for st, n in (("fusha", 2), ("egy", 2), ("en", 2), ("mixed", 2)):
        for m in sets[st][:n]:
            a = load(m)[: 14 * 16000]
            ts = get_speech_timestamps(torch.from_numpy(a), vad, sampling_rate=16000)
            clips.append({**m, "a": a, "sp0": ts[0]["start"] / 16000 if ts else 0,
                          "sp1": ts[-1]["end"] / 16000 if ts else len(a) / 16000})

    def smi():
        q = subprocess.run(["nvidia-smi", "--query-compute-apps=pid,used_memory", "--format=csv,noheader,nounits"],
                           capture_output=True, text=True).stdout
        return round(sum(int(x.split(",")[1]) for x in q.strip().splitlines() if x.strip()) / 1024, 2)

    URL = "ws://127.0.0.1:8765/ws"

    async def stats():
        async with websockets.connect(URL) as ws:
            await ws.send(json.dumps({"type": "stats"}))
            return json.loads(await ws.recv())

    async def one_stream(order, res):
        for c in order:
            lang = "en" if c["set"] == "en" else "ar"
            async with websockets.connect(f"{URL}?lang={lang}", max_size=None) as ws:
                ev = []

                async def rx():
                    async for m in ws:
                        ev.append((time.time(), json.loads(m)))
                r = asyncio.create_task(rx())
                pcm = (np.clip(c["a"], -1, 1) * 32767).astype("<i2").tobytes() + bytes(int(1.6 * 16000) * 2)
                t0 = time.time()
                for i, k in enumerate(range(0, len(pcm), 640)):
                    await ws.send(pcm[k:k + 640])
                    d = t0 + (i + 1) * 0.02 - time.time()
                    if d > 0:
                        await asyncio.sleep(d)
                await asyncio.sleep(0.8)
                r.cancel()
            fin = [(ts, m) for ts, m in ev if m["type"] == "final" and m["text"]]
            par = [(ts, m) for ts, m in ev if m["type"] == "partial"]
            e, n = wer(c["ref"], " ".join(m["text"] for _, m in fin))
            res.append({"set": c["set"], "id": c["id"], "wer_e": e, "wer_n": n,
                        "first_words_s": round(par[0][0] - (t0 + c["sp0"]), 2) if par else None,
                        "final_after_stop_s": round(fin[-1][0] - (t0 + c["sp1"]), 2) if fin else None,
                        "finals": len(fin), "text": " ".join(m["text"] for _, m in fin)[:120]})

    async def run(n):
        s0 = await stats()
        res, t = [], time.time()
        await asyncio.gather(*[one_stream(clips[i * 2:] + clips[:i * 2], res) for i in range(n)])
        wall = time.time() - t
        s1 = await stats()
        busy = s1["gpu_busy_s"] - s0["gpu_busy_s"]
        fa = sorted(x["final_after_stop_s"] for x in res if x["final_after_stop_s"] is not None)
        fw = sorted(x["first_words_s"] for x in res if x["first_words_s"] is not None)
        return {"streams": n, "wall_s": round(wall, 1), "gpu_busy_pct": round(100 * busy / wall, 1),
                "final_after_stop_median_s": fa[len(fa) // 2] if fa else None, "final_after_stop_max_s": max(fa or [0]),
                "first_words_median_s": fw[len(fw) // 2] if fw else None,
                "wer": round(100 * sum(x["wer_e"] for x in res) / max(1, sum(x["wer_n"] for x in res)), 1),
                "gpu_mem_peak_gb_torch": s1["gpu_mem_peak_gb"], "gpu_mem_process_gb": smi(), "utts": res}

    def server(*extra):
        t = time.time()
        p = subprocess.Popen(["python", "/root/listen.py", "serve", "--port", "8765", "--model", "omni", *extra],
                             stdout=subprocess.PIPE, text=True)
        while True:
            line = p.stdout.readline()
            if not line or "listening" in line:
                break
        return p, round(time.time() - t, 1)

    p, ls = server("--end-silence", "0.6", "--spec-after", "0.6")
    out["load_s_server"] = ls
    out["gpu_mem_server_idle_gb"] = smi()
    out["before_1"] = asyncio.run(run(1))
    p.terminate()
    p.wait()
    p, _ = server()
    out["after_1"] = asyncio.run(run(1))
    out["after_3"] = asyncio.run(run(3))
    p.terminate()
    return out


@app.local_entrypoint()
def main(out: str = "out"):
    os.makedirs(out, exist_ok=True)
    r = bench.remote()
    json.dump(r, open(f"{out}/omni_bench.json", "w"), ensure_ascii=False, indent=1)
    print(json.dumps({k: v for k, v in r.items() if k not in ("before_1", "after_1", "after_3", "examples")},
                     ensure_ascii=False, indent=1))
    for k in ("before_1", "after_1", "after_3"):
        print(k, {a: b for a, b in r[k].items() if a != "utts"})
