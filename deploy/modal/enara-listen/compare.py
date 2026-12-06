"""ourListen check (CI only): the same stored student clips streamed in real time, the way a live lesson does it, to ENARA's own
listening (Meta Omnilingual, enara-listen) and to ElevenLabs real-time listening (the live tutor's paid listening, with the same settings
the browser uses: VAD commit after 0.6 s of silence, language detection). Word error rate per set, scored two ways:
  strict  : the words as written (after removing diacritics, alef/ya/ta-marbuta spelling variants, punctuation; Arabic digits = 0-9)
  lenient : as strict, and an English word written in Arabic letters counts as that English word ("واي فاي" = WiFi, "آي" = I), and
            the other way round.
Plus the delay from the end of speech to the final text (both measured the same way).
Usage: python compare.py <clips dir with manifest.json>   Env: ENARA_LISTEN_URL, ENARA_LISTEN_TOKEN, LMSTEST_MAINTENANCE_TOKEN.
ElevenLabs single-use tokens come from lms-test's maintenance route /api/maintenance/stt-tokens (never the API key). Nothing secret
is printed.
"""
import asyncio
import base64
import hashlib
import hmac
import json
import os
import re
import sys
import time
import urllib.request

import numpy as np
import soundfile as sf
import websockets

LISTEN = os.environ["ENARA_LISTEN_URL"].rstrip("/").replace("https://", "wss://") + "/ws"
KEY = os.environ["ENARA_LISTEN_TOKEN"]
MAINT = os.environ["LMSTEST_MAINTENANCE_TOKEN"]
SITE = "https://lms-test.enara.app"
EL_WS = "wss://api.elevenlabs.io/v1/speech-to-text/realtime"
# What a lesson listens for (backend/src/services/ourListen.ts): Arabic lessons Egyptian, English lessons English.
OUR_LANG = {"fusha": "egy", "egy": "egy", "mixed": "egy", "en": "en", "kids": "en"}
PAR = 3  # clips at once (each to both services)


# ------------------------------------------------------------------------------------------------------------------ scoring
DIAC = re.compile(r"[ً-ْٰـ]")
AR_DIGITS = str.maketrans("٠١٢٣٤٥٦٧٨٩", "0123456789")
ARABIC = re.compile(r"[؀-ۿ]")
AR_SKEL = {"ب": "b", "ت": "t", "ث": "t", "ج": "g", "ح": "h", "خ": "k", "د": "d", "ذ": "z", "ر": "r", "ز": "z", "س": "s", "ش": "s",
           "ص": "s", "ض": "d", "ط": "t", "ظ": "z", "غ": "g", "ف": "f", "ق": "k", "ك": "k", "ل": "l", "م": "m", "ن": "n", "ه": "h"}


def norm(t):
    t = DIAC.sub("", t.lower()).translate(AR_DIGITS)
    t = re.sub(r"[إأآا]", "ا", t).replace("ى", "ي").replace("ة", "ه")
    t = re.sub(r"[^\w\s]", " ", t)
    return t.split()


def dedupe(s):
    return re.sub(r"(.)\1+", r"\1", s)


def skel(w):
    """Consonant outline, comparable across Arabic and Latin letters."""
    if ARABIC.search(w):
        return dedupe("".join(AR_SKEL.get(c, "") for c in w))
    w = w.lower()
    for a, b in (("ph", "f"), ("th", "t"), ("sh", "s"), ("ch", "s"), ("ck", "k"), ("x", "ks"), ("q", "k")):
        w = w.replace(a, b)
    w = re.sub(r"c(?=[eiy])", "s", w).replace("c", "k")
    w = w.translate(str.maketrans("pvj", "bfg"))
    w = re.sub(r"[aeiouwy]", "", w)
    return dedupe(w)


def lev(a, b):
    d = list(range(len(b) + 1))
    for i in range(1, len(a) + 1):
        p, d[0] = d[0], i
        for j in range(1, len(b) + 1):
            c = d[j]
            d[j] = min(d[j] + 1, d[j - 1] + 1, p + (a[i - 1] != b[j - 1]))
            p = c
    return d[len(b)]


def cross(r, h):
    """r and h are the same word, one in Latin and one in Arabic letters."""
    if bool(ARABIC.search(r)) == bool(ARABIC.search(h)):
        return False
    latin = h if ARABIC.search(r) else r
    a, b = skel(r), skel(h)
    if not a and not b:
        return len(latin) <= 2
    return a == b or (min(len(a), len(b)) >= 3 and lev(a, b) <= 1)


def errors(ref, hyp, lenient):
    """Word edits (substitutions + deletions + insertions); lenient also matches 1-2 words across scripts at no cost."""
    r, h = norm(ref), norm(hyp)
    INF = 10 ** 9
    D = [[INF] * (len(h) + 1) for _ in range(len(r) + 1)]
    D[0] = list(range(len(h) + 1))
    for i in range(1, len(r) + 1):
        D[i][0] = i
        for j in range(1, len(h) + 1):
            same = r[i - 1] == h[j - 1] or (lenient and cross(r[i - 1], h[j - 1]))
            v = min(D[i - 1][j] + 1, D[i][j - 1] + 1, D[i - 1][j - 1] + (0 if same else 1))
            if lenient and j >= 2 and cross(r[i - 1], h[j - 2] + h[j - 1]):
                v = min(v, D[i - 1][j - 2])
            if lenient and i >= 2 and cross(r[i - 2] + r[i - 1], h[j - 1]):
                v = min(v, D[i - 2][j - 1])
            D[i][j] = v
    return D[len(r)][len(h)], max(1, len(r))


# ------------------------------------------------------------------------------------------------------------------ streaming
def speech_end(a):
    f = a[: len(a) // 320 * 320].reshape(-1, 320)
    rms = np.sqrt((f ** 2).mean(1))
    loud = np.nonzero(rms > 0.12 * rms.max())[0]
    return (loud[-1] + 1) * 0.02 if len(loud) else len(a) / 16000


def our_token(lang, session):
    body = f"v1.{int(time.time()) + 900}.{lang}.{session}"
    return body + "." + hmac.new(KEY.encode(), body.encode(), hashlib.sha256).hexdigest()


async def paced(pcm, step, send):
    t0 = time.time()
    for i, k in enumerate(range(0, len(pcm), step)):
        await send(pcm[k:k + step])
        d = t0 + (i + 1) * step / 32000 - time.time()
        if d > 0:
            await asyncio.sleep(d)
    return t0


async def ours(pcm, lang, sid, end_s):
    ev = []
    async with websockets.connect(f"{LISTEN}?t={our_token(lang, sid)}", max_size=None, open_timeout=120) as ws:
        assert json.loads(await asyncio.wait_for(ws.recv(), 120))["type"] == "ready"

        async def rx():
            async for m in ws:
                ev.append((time.time(), json.loads(m)))
        r = asyncio.create_task(rx())
        t0 = await paced(pcm, 640, ws.send)
        await asyncio.sleep(1.5)
        r.cancel()
    fin = [(t, m["text"]) for t, m in ev if m.get("type") == "final" and m.get("text")]
    return {"text": " ".join(x for _, x in fin), "lag_s": round(fin[-1][0] - (t0 + end_s), 2) if fin else None}


async def eleven(pcm, token, model, end_s):
    q = (f"model_id={model}&token={token}&commit_strategy=vad&vad_silence_threshold_secs=0.6&include_language_detection=true"
         f"&include_timestamps=true&audio_format=pcm_16000")
    ev, err = [], []
    async with websockets.connect(f"{EL_WS}?{q}", max_size=None, open_timeout=30) as ws:
        async def rx():
            async for m in ws:
                d = json.loads(m)
                t = d.get("message_type", "")
                if t.startswith("committed_transcript"):
                    ev.append((time.time(), t, d.get("text") or ""))
                elif "error" in t:
                    err.append(t)
        r = asyncio.create_task(rx())

        async def send(chunk):
            await ws.send(json.dumps({"message_type": "input_audio_chunk", "audio_base_64": base64.b64encode(chunk).decode(),
                                      "commit": False, "sample_rate": 16000}))
        t0 = await paced(pcm, 3200, send)
        await asyncio.sleep(1.5)
        r.cancel()
    kind = "committed_transcript_with_timestamps" if any(k == "committed_transcript_with_timestamps" for _, k, _ in ev) \
        else "committed_transcript"
    fin = [(t, x) for t, k, x in ev if k == kind and x.strip()]
    return {"text": " ".join(x.strip() for _, x in fin), "lag_s": round(fin[-1][0] - (t0 + end_s), 2) if fin else None,
            "errors": err}


def el_tokens(n):
    req = urllib.request.Request(f"{SITE}/api/maintenance/stt-tokens", method="POST", data=json.dumps({"count": n}).encode(),
                                 headers={"Authorization": f"Bearer {MAINT}", "Content-Type": "application/json"})
    with urllib.request.urlopen(req, timeout=120) as r:
        d = json.loads(r.read())
    for t in d["tokens"]:
        print("::add-mask::" + t, flush=True)
    return d["model_id"], d["tokens"]


async def one(m, d, token, model, sem):
    async with sem:
        a = sf.read(os.path.join(d, m["id"] + ".wav"), dtype="float32")[0]
        end_s = speech_end(a)
        pcm = (np.clip(a, -1, 1) * 32767).astype("<i2").tobytes() + bytes(int(1.5 * 16000) * 2)
        o, e = await asyncio.gather(ours(pcm, OUR_LANG[m["set"]], m["id"].replace(".", "-"), end_s), eleven(pcm, token, model, end_s),
                                    return_exceptions=True)
        row = {"id": m["id"], "set": m["set"], "dur": m["dur"], "ref": m["ref"]}
        for name, x in (("meta", o), ("eleven", e)):
            row[name] = x if isinstance(x, dict) else {"text": "", "lag_s": None, "failed": type(x).__name__ + ": " + str(x)[:120]}
        print(m["set"], m["id"], "| meta:", row["meta"]["text"][:70], "| eleven:", row["eleven"]["text"][:70], flush=True)
        return row


async def main(d):
    man = json.load(open(os.path.join(d, "manifest.json")))
    rows = []
    for st in ("fusha", "egy", "en", "mixed", "kids"):
        ms = [m for m in man if m["set"] == st]
        if not ms:
            continue
        model, toks = el_tokens(len(ms))
        sem = asyncio.Semaphore(PAR)
        rows += await asyncio.gather(*[one(m, d, t, model, sem) for m, t in zip(ms, toks)])
    return rows


def table(rows):
    names = {"fusha": "Fusha", "egy": "Egyptian", "en": "English", "mixed": "Mixed (Arabic+English)", "kids": "Children (English)"}
    out = {}
    md = ["| Set | Clips | Words | Meta strict | ElevenLabs strict | Meta lenient | ElevenLabs lenient | Meta final after stop | "
          "ElevenLabs final after stop |", "|---|---|---|---|---|---|---|---|---|"]
    for st in ("fusha", "egy", "en", "mixed", "kids", "all"):
        rs = [r for r in rows if st == "all" or r["set"] == st]
        if not rs:
            continue
        o = {"clips": len(rs), "words": sum(len(norm(r["ref"])) for r in rs)}
        for name in ("meta", "eleven"):
            for mode, len_ in (("strict", False), ("lenient", True)):
                e = n = 0
                for r in rs:
                    a, b = errors(r["ref"], r[name]["text"], len_)
                    e, n = e + a, n + b
                o[f"{name}_{mode}"] = round(100 * e / n, 1)
            lags = sorted(r[name]["lag_s"] for r in rs if r[name]["lag_s"] is not None)
            o[f"{name}_lag_median_s"] = lags[len(lags) // 2] if lags else None
            o[f"{name}_failed"] = sum(1 for r in rs if r[name].get("failed"))
        out[st] = o
        md.append(f"| {names.get(st, 'All')} | {o['clips']} | {o['words']} | {o['meta_strict']}% | {o['eleven_strict']}% | "
                  f"{o['meta_lenient']}% | {o['eleven_lenient']}% | {o['meta_lag_median_s']} s | {o['eleven_lag_median_s']} s |")
    return out, "\n".join(md)


if __name__ == "__main__":
    d = sys.argv[1]
    rows = asyncio.run(main(d))
    summary, md = table(rows)
    print(md)
    json.dump({"summary": summary, "rows": rows}, open(os.path.join(d, "compare.json"), "w"), ensure_ascii=False, indent=1)
    open(os.path.join(d, "compare.md"), "w").write(md + "\n")
    ok = all(v["meta_failed"] + v["eleven_failed"] <= v["clips"] // 2 for v in summary.values())
    sys.exit(0 if ok else 1)
