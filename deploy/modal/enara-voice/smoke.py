"""Smoke + speed test for the deployed enara-voice endpoint (PLAN_VOICE_LIVE). Never prints the token.

Checks: /health, 401 without the token, cold start (/warm), both voices x Arabic / English, every mood, both formats,
the length guard (max_seconds), time to first audio byte as the LMS sees it (HTTP, streamed), and the same through the
Python class (modal.Cls.from_name, as other Modal apps call it). Writes out/summary.json and the audio.
Usage: ENARA_VOICE_URL=... ENARA_VOICE_TOKEN=... python smoke.py out
"""
import json
import os
import statistics
import sys
import time
import urllib.error
import urllib.request
from pathlib import Path

URL = os.environ["ENARA_VOICE_URL"].rstrip("/")
TOKEN = os.environ["ENARA_VOICE_TOKEN"]
out = Path(sys.argv[1] if len(sys.argv) > 1 else "out")
out.mkdir(parents=True, exist_ok=True)

FUSHA = "أَحْسَنْتَ! إِجَابَتُكَ صَحِيحَةٌ تَمَامًا، وَالْآنَ لِنَنْتَقِلْ إِلَى السُّؤَالِ التَّالِي."
FUSHA_LONG = ("الْمُعَادَلَةُ التَّرْبِيعِيَّةُ هِيَ مُعَادَلَةٌ مِنَ الدَّرَجَةِ الثَّانِيَةِ، أَيْ أَنَّ أَعْلَى أُسٍّ فِيهَا هُوَ اثْنَانِ. "
              "وَلِحَلِّهَا نَبْحَثُ عَنْ قِيَمِ الْمَجْهُولِ الَّتِي تَجْعَلُ طَرَفَيِ الْمُعَادَلَةِ مُتَسَاوِيَيْنِ.")
EGY = "برافو عليك يا بطل! إجابتك صح مية في المية."
EN = "Great job! Your answer is exactly right. Now let's move on to the next question."
MOOD_LINE = "طب بص على المسألة دي كده."
CASES = [
    ("m_fusha_pcm", dict(text=FUSHA, voice="m", lang="ar", mood="happy", format="pcm_16000")),
    ("f_fusha_pcm", dict(text=FUSHA, voice="f", lang="ar", mood="happy", format="pcm_16000")),
    ("m_egy_mp3", dict(text=EGY, voice="m", lang="ar", mood="happy", format="mp3_22050_32")),
    ("f_en_pcm", dict(text=EN, voice="f", lang="en", mood="happy", format="pcm_16000")),
    ("m_en_mp3", dict(text=EN, voice="m", lang="en", mood="calm", format="mp3_22050_32")),
    ("m_fusha_long", dict(text=FUSHA_LONG, voice="m", lang="ar", mood="calm", format="pcm_16000")),
    ("guard_2s", dict(text=FUSHA_LONG, voice="m", lang="ar", mood="calm", format="pcm_16000", max_seconds=2)),
] + [(f"mood_{m}", dict(text=MOOD_LINE, voice="m", lang="ar", mood=m, format="pcm_16000"))
     for m in ("calm", "gentle", "happy", "curious", "excited")]
# the speed set: the same sentences again, warm (time to first byte as the LMS sees it)
SPEED = [dict(text=t, voice=v, lang=l, mood="calm", format="pcm_16000") for t, l in ((FUSHA, "ar"), (EGY, "ar"), (EN, "en"))
         for v in ("m", "f")] * 3


def call(method, path, body=None, auth=True, timeout=900):
    data = json.dumps(body).encode() if body is not None else None
    req = urllib.request.Request(URL + path, data=data, method=method)
    if data is not None:
        req.add_header("Content-Type", "application/json")
    if auth:
        req.add_header("Authorization", f"Bearer {TOKEN}")
    t = time.perf_counter()
    first = None
    buf = bytearray()
    try:
        with urllib.request.urlopen(req, timeout=timeout) as r:
            while True:
                b = r.read1(4096) if hasattr(r, "read1") else r.read(4096)
                if not b:
                    break
                first = first or time.perf_counter() - t
                buf += b
            return r.status, dict(r.headers), bytes(buf), round((first or 0) * 1000), round((time.perf_counter() - t) * 1000)
    except urllib.error.HTTPError as e:
        return e.code, dict(e.headers), e.read(), None, round((time.perf_counter() - t) * 1000)


def secs(fmt, body):
    return round(len(body) / 32000, 2) if fmt == "pcm_16000" else round(len(body) * 8 / 32000, 2)


s = {"url": URL}
s["health"] = call("GET", "/health", auth=False)[0]
s["no_token"] = call("POST", "/tts/stream", {"text": "hi"}, auth=False)[0]
st, _, body, _, ms = call("POST", "/warm")
s["warm"] = {"status": st, "client_ms": ms, **(json.loads(body) if st == 200 else {})}
st, _, body, _, _ = call("GET", "/info")
s["info"] = json.loads(body) if st == 200 else st
s["cases"] = {}
for name, req in CASES:
    st, h, body, first, total = call("POST", "/tts/stream", req)
    if st == 200:
        if req["format"] == "pcm_16000":
            import wave
            with wave.open(str(out / f"{name}.wav"), "wb") as w:
                w.setnchannels(1); w.setsampwidth(2); w.setframerate(16000); w.writeframes(body)
        else:
            (out / f"{name}.mp3").write_bytes(body)
    s["cases"][name] = {"status": st, "first_ms": first, "total_ms": total, "audio_s": secs(req["format"], body) if st == 200 else None,
                        "model": h.get("x-voice-model", h.get("X-Voice-Model")), **{k: v for k, v in req.items() if k != "text"}}
    print(name, s["cases"][name], flush=True)
firsts, audio, gen = [], 0.0, 0.0
for req in SPEED:
    st, _, body, first, total = call("POST", "/tts/stream", req)
    if st == 200:
        firsts.append(first)
        audio += secs(req["format"], body)
        gen += total / 1000
firsts.sort()
s["speed"] = {"n": len(firsts), "first_ms_p50": statistics.median(firsts) if firsts else None,
              "first_ms_p90": firsts[int(0.9 * (len(firsts) - 1))] if firsts else None,
              "audio_s": round(audio, 1), "wall_s": round(gen, 1), "rtf_wall": round(gen / audio, 3) if audio else None}
print("speed", s["speed"], flush=True)
# the Python class, as another Modal app (the STT test page) calls it
try:
    import modal
    V = modal.Cls.from_name(os.environ.get("ENARA_VOICE_APP", "enara-voice"), "Voice")
    t = time.perf_counter()
    first, n = None, 0
    for b in V().speak.remote_gen(EGY, gender="f", mood="happy", lang="ar", fmt="pcm_16000"):
        first = first or time.perf_counter() - t
        n += len(b)
    s["class_call"] = {"ok": n > 0, "first_ms": round((first or 0) * 1000), "audio_s": round(n / 32000, 2)}
except Exception as e:  # noqa: BLE001
    s["class_call"] = {"ok": False, "error": type(e).__name__ + ": " + str(e)[:200]}
print("class_call", s["class_call"], flush=True)
(out / "summary.json").write_text(json.dumps(s, ensure_ascii=False, indent=1))
print(json.dumps({k: v for k, v in s.items() if k != "cases"}, ensure_ascii=False, indent=1))
g = s["cases"].get("guard_2s", {})
ok = (s["health"] == 200 and s["no_token"] == 401 and all(c["status"] == 200 for c in s["cases"].values())
      and (g.get("audio_s") or 99) <= 2.2 and s["class_call"].get("ok"))
sys.exit(0 if ok else 1)
