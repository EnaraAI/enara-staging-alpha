"""enara-listen smoke test (CI only): health, a refused token, /warm (cold start time), then real student clips streamed in real
time in 20 ms frames through a lesson token, one per language setting. Prints the text and the final's delay after the student
stops. Nothing secret is printed. Usage: python smoke.py <clips dir with manifest.json and <id>.wav files>
Env: ENARA_LISTEN_URL, ENARA_LISTEN_TOKEN (the service key).
"""
import asyncio
import hashlib
import hmac
import json
import os
import sys
import time
import urllib.request

import numpy as np
import soundfile as sf
import websockets

URL = os.environ["ENARA_LISTEN_URL"].rstrip("/")
KEY = os.environ["ENARA_LISTEN_TOKEN"]
WS = URL.replace("https://", "wss://") + "/ws"


def token(lang, session="smoke", ttl=600):
    body = f"v1.{int(time.time()) + ttl}.{lang}.{session}"
    return body + "." + hmac.new(KEY.encode(), body.encode(), hashlib.sha256).hexdigest()


def http(path, method="GET", auth=None, timeout=600):
    req = urllib.request.Request(URL + path, method=method, data=b"" if method == "POST" else None,
                                 headers={"Authorization": f"Bearer {auth}"} if auth else {})
    t = time.time()
    try:
        with urllib.request.urlopen(req, timeout=timeout) as r:
            return r.status, json.loads(r.read() or b"{}"), round(time.time() - t, 1)
    except urllib.error.HTTPError as e:
        return e.code, None, round(time.time() - t, 1)


async def refused():
    try:
        async with websockets.connect(WS + "?t=v1.1.egy.x.bad") as ws:
            await ws.recv()
            return False
    except Exception as e:  # refused before the handshake (HTTP 403) or closed with 4401
        return any(k in str(e).lower() for k in ("4401", "403", "closed", "rejected"))


def speech_end(a):
    """Where the student stops: the end of the last 20 ms frame louder than 12% of the loudest frame."""
    f = a[: len(a) // 320 * 320].reshape(-1, 320)
    rms = np.sqrt((f ** 2).mean(1))
    loud = np.nonzero(rms > 0.12 * rms.max())[0]
    return (loud[-1] + 1) * 0.02 if len(loud) else len(a) / 16000


async def clip(path, lang, ref):
    a = sf.read(path, dtype="float32")[0]
    sp1 = speech_end(a)
    pcm = (np.clip(a, -1, 1) * 32767).astype("<i2").tobytes() + bytes(int(1.5 * 16000) * 2)
    async with websockets.connect(f"{WS}?t={token(lang)}", max_size=None) as ws:
        assert json.loads(await ws.recv())["type"] == "ready"
        ev = []

        async def rx():
            async for m in ws:
                ev.append((time.time(), json.loads(m)))
        r = asyncio.create_task(rx())
        t0 = time.time()
        for i, k in enumerate(range(0, len(pcm), 640)):
            await ws.send(pcm[k:k + 640])
            d = t0 + (i + 1) * 0.02 - time.time()
            if d > 0:
                await asyncio.sleep(d)
        await asyncio.sleep(1.0)
        r.cancel()
    fin = [(t, m) for t, m in ev if m["type"] == "final" and m["text"]]
    par = [m for _, m in ev if m["type"] == "partial"]
    return {"lang": lang, "text": " ".join(m["text"] for _, m in fin)[:160], "ref": ref[:160], "partials": len(par),
            "final_after_stop_s": round(fin[-1][0] - (t0 + sp1), 2) if fin else None}


def main():
    d = sys.argv[1]
    st, body, secs = http("/warm", "POST", KEY)  # first: this is the cold start
    out = {"warm": {"status": st, "seconds": secs, "model_load_s": (body or {}).get("load_s")}}
    hst, hbody, _ = http("/health")
    out["health"], out["warm_no_key"] = hst, http("/warm", "POST")[0]
    out["preset"] = (hbody or {}).get("preset")  # the listening setting this deploy runs with
    want = os.environ.get("ENARA_LISTEN_PRESET") or "fewer_partials"
    out["bad_token_refused"] = asyncio.run(refused())
    man = json.load(open(os.path.join(d, "manifest.json")))
    lang_of = {"fusha": "msa", "egy": "egy", "en": "en", "mixed": "egy"}
    out["clips"] = []
    for m in man:
        out["clips"].append(asyncio.run(clip(os.path.join(d, m["id"] + ".wav"), lang_of[m["set"]], m["ref"])))
    print(json.dumps(out, ensure_ascii=False, indent=1))
    ok = out["health"] == 200 and out["warm_no_key"] == 401 and st == 200 and out["bad_token_refused"] \
        and all(c["text"] for c in out["clips"]) and out["preset"] == want
    json.dump(out, open(os.path.join(d, "smoke.json"), "w"), ensure_ascii=False, indent=1)
    sys.exit(0 if ok else 1)


if __name__ == "__main__":
    main()
