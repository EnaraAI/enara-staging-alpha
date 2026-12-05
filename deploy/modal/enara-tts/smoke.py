"""Smoke test for the deployed enara-tts endpoint: cold start, both voices, Arabic + English, speed and quality
variants, wav and mp3, and the 401 without the token. Writes out/summary.json and the audio files; never prints
the token. Usage: ENARA_TTS_URL=... ENARA_TTS_TOKEN=... python smoke.py out"""
import json
import os
import sys
import time
import urllib.error
import urllib.request
from pathlib import Path

URL = os.environ["ENARA_TTS_URL"].rstrip("/")
TOKEN = os.environ["ENARA_TTS_TOKEN"]
out = Path(sys.argv[1] if len(sys.argv) > 1 else "out")
out.mkdir(parents=True, exist_ok=True)

AR = "أحسنت! إجابتك صحيحة تماما. والآن لننتقل إلى السؤال التالي."
AR_LONG = ("المعادلة التربيعية هي معادلة من الدرجة الثانية، أي أن أعلى أس فيها هو اثنان. "
           "ولحلها نبحث عن قيم المجهول التي تجعل طرفي المعادلة متساويين.")
EN = "Great job! Your answer is exactly right. Now let's move on to the next question."
CASES = [
    ("m_ar", {"voice": "teacher_m", "text": AR}),
    ("f_ar", {"voice": "teacher_f", "text": AR}),
    ("m_en", {"voice": "teacher_m", "text": EN}),
    ("f_en", {"voice": "teacher_f", "text": EN}),
    ("m_ar_long", {"voice": "teacher_m", "text": AR_LONG}),
    ("m_ar_long_nfe8", {"voice": "teacher_m", "text": AR_LONG, "nfe": 8}),
    ("m_ar_speed115", {"voice": "teacher_m", "text": AR, "speed": 1.15}),
    ("f_ar_speed115", {"voice": "teacher_f", "text": AR, "speed": 1.15}),
    ("f_en_mp3", {"voice": "teacher_f", "text": EN, "format": "mp3"}),
]


def call(method, path, body=None, auth=True, timeout=600):
    data = json.dumps(body).encode() if body is not None else None
    req = urllib.request.Request(URL + path, data=data, method=method)
    if data is not None:
        req.add_header("Content-Type", "application/json")
    if auth:
        req.add_header("Authorization", f"Bearer {TOKEN}")
    t = time.time()
    try:
        with urllib.request.urlopen(req, timeout=timeout) as r:
            return r.status, dict(r.headers), r.read(), int((time.time() - t) * 1000)
    except urllib.error.HTTPError as e:
        return e.code, dict(e.headers), e.read(), int((time.time() - t) * 1000)


s = {"url": URL}
s["health"] = call("GET", "/health", auth=False)[0]
s["no_token_tts"] = call("POST", "/tts", {"text": "hi"}, auth=False)[0]
s["wrong_token_voices"] = call("GET", "/voices", auth=False)[0]
st, _, body, ms = call("POST", "/warm")
s["warm"] = {"status": st, "client_ms": ms, **(json.loads(body) if st == 200 else {})}
st, _, body, _ = call("GET", "/voices")
s["voices"] = json.loads(body) if st == 200 else st
s["cases"] = {}
for name, req in CASES:
    st, h, body, ms = call("POST", "/tts", req)
    ext = "mp3" if req.get("format") == "mp3" else "wav"
    if st == 200:
        (out / f"{name}.{ext}").write_bytes(body)
    s["cases"][name] = {"status": st, "client_ms": ms, "gen_ms": int(h.get("x-gen-ms", h.get("X-Gen-Ms", -1))),
                        "audio_ms": int(h.get("x-audio-ms", h.get("X-Audio-Ms", -1))), "bytes": len(body),
                        "type": h.get("content-type", h.get("Content-Type")), **{k: v for k, v in req.items() if k != "text"}}
    print(name, s["cases"][name], flush=True)
(out / "summary.json").write_text(json.dumps(s, ensure_ascii=False, indent=1))
print(json.dumps({k: v for k, v in s.items() if k != "cases"}, ensure_ascii=False, indent=1))
ok = s["health"] == 200 and s["no_token_tts"] == 401 and all(c["status"] == 200 for c in s["cases"].values())
sys.exit(0 if ok else 1)
