# Self-check (6 Dec): stream stored clips through the page's websocket like a mic would (100 ms chunks, real time)
import asyncio, json, os, sys, time
import numpy as np, soundfile as sf, websockets
link = open(sys.argv[1]).read().strip(); d = sys.argv[2]
man = {m["id"]: m for m in json.load(open(os.path.join(d, "manifest.json")))}
out = []
async def one(model, lang, path):
    a, sr = sf.read(path, dtype="float32")
    pcm = (np.clip(a, -1, 1) * 32767).astype("<i2").tobytes()
    url = link.replace("https://", "wss://") + f"/ws?model={model}&lang={lang}"
    async with websockets.connect(url, max_size=None) as ws:
        t0 = time.time(); first = None
        for i in range(0, len(pcm), 3200):
            await ws.send(pcm[i:i+3200]); await asyncio.sleep(0.1)
            try:
                while True:
                    m = json.loads(await asyncio.wait_for(ws.recv(), 0.001))
                    if m["type"] == "partial" and m["text"] and first is None: first = time.time() - t0
            except asyncio.TimeoutError:
                pass
        tend = time.time(); await ws.send(json.dumps({"type": "end"}))
        while True:
            m = json.loads(await ws.recv())
            if m["type"] == "partial" and m["text"] and first is None: first = time.time() - t0
            if m["type"] == "final": break
        return {"text": m["text"], "after_stop_s": round(time.time() - tend, 2), "first_words_s": first and round(first, 2),
                "gpu_ms": m["gpu_ms"], "audio_s": m["audio_s"]}
async def main():
    first = sorted(os.listdir(os.path.join(d, "clips")))[0]
    t = time.time()
    await one(sys.argv[3] if len(sys.argv) > 3 else "omni_egy", "ar", os.path.join(d, "clips", first))  # wakes the card
    print(json.dumps({"warmup_s": round(time.time() - t, 1)}))
    for f in sorted(os.listdir(os.path.join(d, "clips"))):
        cid = f[:-4]; st = man[cid]["set"]
        model = sys.argv[3] if len(sys.argv) > 3 else "omni_egy"
        if st == "fusha": model = model.replace("egy", "msa")
        lang = "en" if st == "en" else "ar"
        r = await one(model, lang, os.path.join(d, "clips", f))
        r.update(set=st, model=model, ref=man[cid]["ref"]); out.append(r)
        print(json.dumps(r, ensure_ascii=False))
    json.dump(out, open(os.path.join(d, "selfcheck.json"), "w"), ensure_ascii=False, indent=1)
asyncio.run(main())
