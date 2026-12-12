"""enara-listen health check after a deploy (CI only). In order:
  1. wake: POST /warm with the service key (this is the cold start; the answer comes once the model is loaded),
  2. /health: the service runs the setting this deploy asked for (decode processes, preset, decode) and every process is alive;
     /warm without the key is refused, and so is a bad lesson token,
  3. real student clips streamed in real time (20 ms frames) through a lesson token, one per language setting, then two lessons
     at once (both decode processes busy).
Pass: every clip has a non-empty final, every final within FINAL_LIMIT_S of the student stopping, and (2 processes) every
process decoded. Prints the numbers as JSON and one line "HEALTH ..."; nothing secret is printed.
English pool (7 Dec, listening by lesson language): with ENARA_LISTEN_URL_EN set, the same for the Whisper pool: wake, /health says
engine whisper (and the main pool says omni), the English clip streamed through it with a non-empty final under 1.5 s.
ENARA_LISTEN_WANT_EN=1 (listen.json en.on) makes a missing English pool a failure.
Language check (12 Dec, ourListenLangDetect): when the English pool's /health says lid, the Egyptian clip is streamed through it as
an English lesson with &detect=1 and must come back in Arabic script with no Latin letters at all (12 Dec: a free language
choice once gave Nordic-looking gibberish), and the English clip with &detect=1 in Latin script, each
final under 1.5 s. A service without lid (a rollback target from before) skips this part.
Usage: python smoke.py <clips dir with manifest.json and <id>.wav files>
Env: ENARA_LISTEN_URL, ENARA_LISTEN_TOKEN (the service key); ENARA_LISTEN_WANT_PROCS / _PRESET / _DECODE: the setting this deploy
must run (a service from before 7 Dec reports no processes: it counts as 1).
"""
import asyncio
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

URL = os.environ["ENARA_LISTEN_URL"].rstrip("/")
KEY = os.environ["ENARA_LISTEN_TOKEN"]
WS = URL.replace("https://", "wss://") + "/ws"
URL_EN = (os.environ.get("ENARA_LISTEN_URL_EN") or "").rstrip("/")
WANT_EN = os.environ.get("ENARA_LISTEN_WANT_EN") == "1"
FINAL_LIMIT_S = 1.5


def token(lang, session="smoke", ttl=600):
    body = f"v1.{int(time.time()) + ttl}.{lang}.{session}"
    return body + "." + hmac.new(KEY.encode(), body.encode(), hashlib.sha256).hexdigest()


def http(path, method="GET", auth=None, timeout=600, base=None):
    req = urllib.request.Request((base or URL) + path, method=method, data=b"" if method == "POST" else None,
                                 headers={"Authorization": f"Bearer {auth}"} if auth else {})
    t = time.time()
    try:
        with urllib.request.urlopen(req, timeout=timeout) as r:
            return r.status, json.loads(r.read() or b"{}"), round(time.time() - t, 1)
    except urllib.error.HTTPError as e:
        try:
            body = json.loads(e.read() or b"{}")
        except ValueError:
            body = None
        return e.code, body, round(time.time() - t, 1)
    except Exception as e:  # timeout, connection refused
        return 0, {"error": type(e).__name__}, round(time.time() - t, 1)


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


async def clip(path, lang, ref, session="smoke", ws_base=None, extra=""):
    a = sf.read(path, dtype="float32")[0]
    sp1 = speech_end(a)
    pcm = (np.clip(a, -1, 1) * 32767).astype("<i2").tobytes() + bytes(int(1.5 * 16000) * 2)
    try:
        async with websockets.connect(f"{ws_base or WS}?t={token(lang, session)}{extra}", max_size=None) as ws:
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
    except Exception as e:
        return {"lang": lang, "text": "", "ref": ref[:160], "error": f"{type(e).__name__}: {str(e)[:120]}",
                "final_after_stop_s": None}
    fin = [(t, m) for t, m in ev if m["type"] == "final" and m["text"]]
    par = [m for _, m in ev if m["type"] == "partial"]
    return {"lang": lang, "text": " ".join(m["text"] for _, m in fin)[:160], "ref": ref[:160], "partials": len(par),
            "errors": sum(1 for _, m in ev if m.get("err")),
            "final_after_stop_s": round(fin[-1][0] - (t0 + sp1), 2) if fin else None}


async def two_at_once(d, a, b, lang_of):
    return await asyncio.gather(clip(os.path.join(d, a["id"] + ".wav"), lang_of[a["set"]], a["ref"], "smoke-a"),
                                clip(os.path.join(d, b["id"] + ".wav"), lang_of[b["set"]], b["ref"], "smoke-b"))


def main():
    d = sys.argv[1]
    want = {"procs": int(os.environ.get("ENARA_LISTEN_WANT_PROCS") or 1),
            "preset": os.environ.get("ENARA_LISTEN_WANT_PRESET") or "fewer_partials",
            "decode": os.environ.get("ENARA_LISTEN_WANT_DECODE") or ""}
    st, body, secs = http("/warm", "POST", KEY)  # first: this wakes the card (the cold start)
    out = {"want": want, "warm": {"status": st, "seconds": secs, "model_load_s": (body or {}).get("load_s")}}
    hst, hbody, _ = http("/health")
    hbody = hbody or {}
    out["health"], out["warm_no_key"] = hst, http("/warm", "POST")[0]
    out["running"] = {"procs": hbody.get("procs", 1), "procs_alive": hbody.get("procs_alive", 1 if hst == 200 else 0),
                      "preset": hbody.get("preset"), "decode": hbody.get("decode", ""), "per_card": hbody.get("per_card", 3)}
    out["bad_token_refused"] = asyncio.run(refused())
    man = json.load(open(os.path.join(d, "manifest.json")))
    lang_of = {"fusha": "msa", "egy": "egy", "en": "en", "mixed": "egy"}
    out["clips"] = [asyncio.run(clip(os.path.join(d, m["id"] + ".wav"), lang_of[m["set"]], m["ref"])) for m in man]
    if len(man) >= 2:  # two lessons at once
        out["clips"] += asyncio.run(two_at_once(d, man[1], man[2 if len(man) > 2 else 0], lang_of))
    h2 = http("/health")[1] or {}
    out["decodes_per_proc"] = h2.get("decodes")
    lat = [c["final_after_stop_s"] for c in out["clips"] if c["final_after_stop_s"] is not None]
    out["final_max_s"] = max(lat) if lat else None
    out["final_median_s"] = round(float(np.median(lat)), 2) if lat else None
    run = out["running"]
    problems = []
    if st != 200:
        problems.append(f"wake answered {st}")
    if hst != 200:
        problems.append(f"health answered {hst}")
    if out["warm_no_key"] != 401:
        problems.append("warm without the key was not refused")
    if not out["bad_token_refused"]:
        problems.append("a bad lesson token was not refused")
    if (run["procs"], run["preset"]) != (want["procs"], want["preset"]) or (want["decode"] and run["decode"] != want["decode"]):
        problems.append(f"runs {run['procs']} process(es) / {run['preset']} / {run['decode'] or '-'}, wanted "
                        f"{want['procs']} / {want['preset']} / {want['decode'] or '-'}")
    if run["procs_alive"] != want["procs"]:
        problems.append(f"{run['procs_alive']} of {want['procs']} decode processes alive")
    empty = [c["lang"] for c in out["clips"] if not c["text"]]
    if empty:
        problems.append(f"{len(empty)} clip(s) without text")
    slow = [c["final_after_stop_s"] for c in out["clips"] if c["final_after_stop_s"] is not None
            and c["final_after_stop_s"] >= FINAL_LIMIT_S]
    if slow:
        problems.append(f"{len(slow)} final(s) at or over {FINAL_LIMIT_S} s ({max(slow)} s)")
    if want["procs"] > 1 and not (isinstance(out["decodes_per_proc"], list) and len(out["decodes_per_proc"]) == want["procs"]
                                  and all(out["decodes_per_proc"])):
        problems.append(f"not every decode process decoded ({out['decodes_per_proc']})")
    if WANT_EN and not URL_EN:
        problems.append("the English pool is on in listen.json but the deploy has no English address")
    if hbody.get("engine", "omni") != "omni":
        problems.append(f"the main pool answers engine {hbody.get('engine')}, wanted omni")
    if URL_EN:  # the English lessons' pool (Whisper): wake, health, the English clip through it
        est, ebody, esecs = http("/warm", "POST", KEY, base=URL_EN)
        ehst, ehb, _ = http("/health", base=URL_EN)
        en_clips = [m for m in man if m["set"] == "en"]
        ec = [asyncio.run(clip(os.path.join(d, m["id"] + ".wav"), "en", m["ref"], "smoke-en",
                               URL_EN.replace("https://", "wss://") + "/ws")) for m in en_clips]
        out["english_pool"] = {"warm": {"status": est, "seconds": esecs}, "health": ehst, "engine": (ehb or {}).get("engine"),
                               "preset": (ehb or {}).get("preset"), "per_card": (ehb or {}).get("per_card"), "clips": ec}
        if est != 200 or ehst != 200:
            problems.append(f"English pool: wake {est}, health {ehst}")
        if (ehb or {}).get("engine") != "whisper":
            problems.append(f"English pool answers engine {(ehb or {}).get('engine')}, wanted whisper")
        if not ec or any(not c["text"] for c in ec):
            problems.append("English pool: an English clip without text")
        late = [c["final_after_stop_s"] for c in ec if c["final_after_stop_s"] is None or c["final_after_stop_s"] >= FINAL_LIMIT_S]
        if late:
            problems.append(f"English pool: final at or over {FINAL_LIMIT_S} s ({late})")
        if (ehb or {}).get("lid"):  # the language check: Egyptian speech in an English lesson comes back in Arabic script
            wsen = URL_EN.replace("https://", "wss://") + "/ws"
            lc = [dict(asyncio.run(clip(os.path.join(d, m["id"] + ".wav"), "en", m["ref"], "smoke-lid", wsen, "&detect=1")),
                       set=m["set"]) for m in man if m["set"] in ("egy", "en")]
            out["english_pool"]["lid_clips"] = lc
            for c in lc:
                ar = bool(re.search(r"[\u0600-\u06FF]", c["text"]))
                latin = re.findall(r"[A-Za-z\u00C0-\u024F]", c["text"])
                if not c["text"] or ar != (c["set"] == "egy"):
                    problems.append(f"English pool language check: the {c['set']} clip came back "
                                    f"{'empty' if not c['text'] else 'in Arabic script' if ar else 'in Latin script'}")
                elif c["set"] == "egy" and latin:
                    problems.append(f"English pool language check: the Egyptian clip has {len(latin)} Latin letter(s)")
            late = [c["final_after_stop_s"] for c in lc if c["final_after_stop_s"] is None or c["final_after_stop_s"] >= FINAL_LIMIT_S]
            if late:
                problems.append(f"English pool language check: final at or over {FINAL_LIMIT_S} s ({late})")
    out["problems"] = problems
    print(json.dumps(out, ensure_ascii=False, indent=1))
    json.dump(out, open(os.path.join(d, "smoke.json"), "w"), ensure_ascii=False, indent=1)
    line = (f"cold start {secs} s, {len(out['clips'])} real clips ({len(out['clips']) - len(empty)} with text), final after the "
            f"student stops: median {out['final_median_s']} s, max {out['final_max_s']} s (limit {FINAL_LIMIT_S} s), "
            f"{run['procs_alive']}/{run['procs']} decode process(es), {run['per_card']} per card, {run['preset']}"
            + (f"; English pool (Whisper): cold start {out['english_pool']['warm']['seconds']} s, final after stop "
               f"{[c['final_after_stop_s'] for c in out['english_pool']['clips']]} s"
               + (f", language check (Egyptian in an English lesson -> Arabic script) final after stop "
                  f"{[c['final_after_stop_s'] for c in out['english_pool']['lid_clips']]} s" if out["english_pool"].get("lid_clips")
                  else "") if URL_EN else "; no English pool"))
    print(("HEALTH PASS " if not problems else "HEALTH FAIL ") + line + ("" if not problems else " | " + "; ".join(problems)))
    with open(os.path.join(d, "health_line.txt"), "w") as f:
        f.write(line + ("" if not problems else " | " + "; ".join(problems)))
    sys.exit(0 if not problems else 1)


if __name__ == "__main__":
    main()
