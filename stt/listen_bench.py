"""Card listening bench (6 Dec): listen.py as the card would run it (its own process, local websocket), on an L40S,
with 1 stream and then 3 streams at once, fed stored clips (fusha, Egyptian, English) in real time in 20 ms frames.

Measures, per utterance: first words after the student starts, final after the student stops (true speech end, found
by Silero offline on the clip), and the text against the reference. Card-wide: GPU memory and GPU busy time.
Run: modal run stt/listen_bench.py --out out   (app "stt-card-listen-bench", stops when done)
"""
import json
import os

import modal

HERE = os.path.dirname(os.path.abspath(__file__))
app = modal.App(os.environ.get("LISTEN_APP", "stt-card-listen-bench"))
vol = modal.Volume.from_name("stt-race-work")
reqs = [ln.strip() for ln in open(os.path.join(HERE, "requirements-listen.txt")) if ln.strip()]
img = (
    modal.Image.debian_slim(python_version="3.12")
    .pip_install(*reqs, "soundfile==0.13.1")
    .env({"HF_HOME": "/models"})
    .run_commands("python -c \"from huggingface_hub import snapshot_download as d; "
                  "d('openai/whisper-large-v3-turbo', revision='41f01f3fe87f28c78e2fbf8b568835947dd65ed9', "
                  "allow_patterns=['*.json','*.safetensors','*.txt']); "
                  "d('mohammedaly22/whisper-large-v3-turbo-egyptian-code-switching', "
                  "revision='2d9f6140a9a4e340541a3183e1700bafb336fd75', allow_patterns=['*.json','*.safetensors','*.txt'])\"")
    .add_local_file(os.path.join(HERE, "listen.py"), "/root/listen.py")
)


@app.function(image=img, gpu="L40S", volumes={"/work": vol}, timeout=1500, cpu=4, memory=16384)
def bench(model: str = "turbo"):
    import asyncio
    import subprocess
    import time

    import numpy as np
    import soundfile as sf
    import torch
    import websockets
    from silero_vad import get_speech_timestamps, load_silero_vad

    man = json.load(open("/work/sets/manifest.json"))
    pick = []
    for st in ("fusha", "egy", "en", "mixed"):  # the Egyptian clips are all 12 s or longer: take the shortest
        pick += sorted([m for m in man if m["set"] == st and m["dur"] > 2.5], key=lambda m: (m["dur"] > 10, m["id"]))[:3]
    vad = load_silero_vad()
    clips = []
    for m in pick:
        a = sf.read(f"/work/sets/{m['set']}/{m['id']}.wav", dtype="float32")[0]
        ts = get_speech_timestamps(torch.from_numpy(a), vad, sampling_rate=16000)
        clips.append({**m, "a": a, "sp0": ts[0]["start"] / 16000 if ts else 0, "sp1": ts[-1]["end"] / 16000 if ts else len(a) / 16000})

    def smi():
        q = subprocess.run(["nvidia-smi", "--query-compute-apps=pid,used_memory", "--format=csv,noheader,nounits"],
                           capture_output=True, text=True).stdout
        return sum(int(x.split(",")[1]) for x in q.strip().splitlines() if x.strip()) / 1024

    t = time.time()
    srv = subprocess.Popen(["python", "/root/listen.py", "serve", "--port", "8765", "--model", model],
                           stdout=subprocess.PIPE, text=True)
    assert "listening" in srv.stdout.readline()
    load_s = round(time.time() - t, 1)
    mem_idle = round(smi(), 2)
    URL = "ws://127.0.0.1:8765/ws"

    async def stats():
        async with websockets.connect(URL) as ws:
            await ws.send(json.dumps({"type": "stats"}))
            return json.loads(await ws.recv())

    async def one_stream(order, out):
        res = []
        for c in order:
            lang = "en" if c["set"] == "en" else "ar"
            async with websockets.connect(f"{URL}?lang={lang}", max_size=None) as ws:
                ev = []

                async def rx():
                    async for m in ws:
                        ev.append((time.time(), json.loads(m)))
                r = asyncio.create_task(rx())
                pcm = (np.clip(c["a"], -1, 1) * 32767).astype("<i2").tobytes()
                pcm += bytes(int(1.5 * 16000) * 2)  # 1.5 s of quiet after the clip
                t0 = time.time()
                for i, k in enumerate(range(0, len(pcm), 640)):  # 20 ms frames, paced in real time
                    await ws.send(pcm[k:k + 640])
                    d = t0 + (i + 1) * 0.02 - time.time()
                    if d > 0:
                        await asyncio.sleep(d)
                await asyncio.sleep(0.6)
                r.cancel()
            fin = [(ts, m) for ts, m in ev if m["type"] == "final" and m["text"]]
            par = [(ts, m) for ts, m in ev if m["type"] == "partial"]
            res.append({
                "set": c["set"], "id": c["id"], "ref": c["ref"], "dur": c["dur"],
                "text": " ".join(m["text"] for _, m in fin),
                "first_words_s": round(par[0][0] - (t0 + c["sp0"]), 2) if par else None,
                "final_after_stop_s": round(fin[-1][0] - (t0 + c["sp1"]), 2) if fin else None,
                "finals": len(fin), "partials": len(par),
                "partial_gpu_ms": [m["gpu_ms"] for _, m in par], "final_gpu_ms": [m["gpu_ms"] for _, m in fin],
                "batch_max": max([m.get("batch", 1) for _, m in par] or [1]),
            })
        out.extend(res)

    async def run(n):
        s0 = await stats()
        out, t = [], time.time()
        orders = [clips[i * 3:] + clips[:i * 3] for i in range(n)]  # 12 clips  # each stream starts on a different set
        await asyncio.gather(*[one_stream(orders[i], out) for i in range(n)])
        wall = time.time() - t
        s1 = await stats()
        busy = s1["gpu_busy_s"] - s0["gpu_busy_s"]
        return {"streams": n, "wall_s": round(wall, 1), "gpu_busy_s": round(busy, 2),
                "gpu_busy_pct": round(100 * busy / wall, 1), "decodes": s1["decodes"] - s0["decodes"],
                "gpu_mem_peak_gb_torch": s1["gpu_mem_peak_gb"], "gpu_mem_now_gb_torch": s1["gpu_mem_now_gb"],
                "gpu_mem_process_gb": round(smi(), 2), "utts": out}

    r1 = asyncio.run(run(1))
    r3 = asyncio.run(run(3))
    srv.terminate()
    return {"model": model, "load_s": load_s, "gpu_mem_after_load_gb": mem_idle, "one": r1, "three": r3}


@app.local_entrypoint()
def main(out: str = "out", model: str = "turbo"):
    os.makedirs(out, exist_ok=True)
    r = bench.remote(model)
    json.dump(r, open(f"{out}/listen_bench_{model}.json", "w"), ensure_ascii=False, indent=1)
    for k in ("one", "three"):
        x = r[k]
        print(k, {a: b for a, b in x.items() if a != "utts"})
        for u in x["utts"]:
            print(f"  {u['set']:6s} first={u['first_words_s']} final={u['final_after_stop_s']} finals={u['finals']} | "
                  f"{u['text'][:60]} || {u['ref'][:60]}")
