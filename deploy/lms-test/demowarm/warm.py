"""Saudi demo warm-up (14 Dec 2026, SA-RIYADH-DEMO demo at 1:00 PM Cairo on lms-test.enara.app ONLY; test.enara.app is frozen).

Wakes the live services on the Modal workspace mohamedsaberelkholy, times each cold start, then keeps them warm with light pings
until the end time, then stops by itself (each service scales down on its own a few minutes later):
  - live teacher card 0 (avatar-live-body): the call screen's own wake {clip: "avw"} (spawns TeacherCard(card=0).ping), plus a
    blocking TeacherCard(card=0).ping through the Modal SDK to time the card's start. The card scales down 120 s after its last
    input, so it is pinged every CARD_EVERY s (90).
  - enara-voice (one L4 pool speaks Arabic and English): POST /warm, then one short Arabic and one short English sentence.
  - enara-listen, Arabic pool (Omnilingual, L40S) and English pool (Whisper, L4): POST /warm on each.
  - mishkat-allam (Mishkat7B grader, L40S): POST /warm.
  - tutor-relay (CPU): GET /health and GET /upstream ($0: the shared endpoint's model list, no tokens).
  Others scale down 300 s after their last request, so they are pinged every OTHERS_EVERY s (180).
Keys: each is HMAC-SHA256(key = the CI maintenance token, label), the scheme the LMS server uses (modalWorkspace.deriveServiceKey).
No key, token or response body with one is ever printed. Times in Cairo, 12-hour.

  MODE=dry  wake, then pings for DRY_SECONDS (120), then stop.
  MODE=run  wake, then pings until END_CAIRO (14:00), then stop. Refused before EARLIEST_CAIRO (12:25) unless FORCE=1.
"""
import datetime
import hashlib
import hmac
import json
import os
import sys
import threading
import time

import requests

WS = "https://mohamedsaberelkholy--"
CARD_URL = WS + "avatar-live-body-speak.us-east.modal.run"
VOICE = WS + "enara-voice-tts.us-east.modal.run"
LISTEN_AR = WS + "enara-listen-listen-web.us-east.modal.run"
LISTEN_EN = WS + "enara-listen-listenen-web.us-east.modal.run"
MISHKAT = WS + "mishkat-allam-mishkat-web.us-east.modal.run"
RELAY = WS + "tutor-relay-web.us-east.modal.run"

MODE = os.environ.get("MODE", "dry")
DRY_SECONDS = int(os.environ.get("DRY_SECONDS", "120"))
END_CAIRO = os.environ.get("END_CAIRO", "14:00")
EARLIEST_CAIRO = os.environ.get("EARLIEST_CAIRO", "12:25")
CARD_EVERY = int(os.environ.get("CARD_EVERY", "90"))
OTHERS_EVERY = int(os.environ.get("OTHERS_EVERY", "180"))
CAIRO = datetime.timezone(datetime.timedelta(hours=2))  # Egypt has no DST in December
# Billed rates per container-hour (Modal list prices: L40S 1.95, L4 0.80, CPU core 0.0472, GB 0.008), for the estimate only.
RATE = {"card": 1.95 + 16 * 0.0472 + 32 * 0.008, "voice": 0.80 + 4 * 0.0472 + 16 * 0.008, "listen_ar": 1.95 + 6 * 0.0472 + 12 * 0.008,
        "listen_en": 0.80 + 2 * 0.0472 + 8 * 0.008, "mishkat": 1.95 + 1 * 0.0472 + 32 * 0.008, "relay": 0.25 * 0.0472 + 0.5 * 0.008}
SCALEDOWN = {"card": 120, "voice": 300, "listen_ar": 300, "listen_en": 300, "mishkat": 300, "relay": 300}

ci = os.environ.get("CI_TOKEN", "")
if not ci:
    print("CI_TOKEN is not set"); sys.exit(1)


def key(label: str) -> str:
    return hmac.new(ci.encode(), label.encode(), hashlib.sha256).hexdigest()


K = {"card": key("avatar-live/v1"), "voice": key("enara-voice/v1"), "listen": key("enara-listen/v1"), "mishkat": key("mishkat7b/v1"),
     "relay": key("tutor-llm/v1")}
SUMMARY = os.environ.get("GITHUB_STEP_SUMMARY")


def cairo(t: float | None = None) -> str:
    return datetime.datetime.fromtimestamp(t or time.time(), CAIRO).strftime("%-I:%M:%S %p")


def say(s: str) -> None:
    print(s, flush=True)
    if SUMMARY:
        with open(SUMMARY, "a") as f:
            f.write(s + "\n\n")


def short(body: str) -> str:  # response bodies here never hold a key; cut and strip anything that looks like one anyway
    s = (body or "").replace("\n", " ")[:160]
    return "" if any(w in s.lower() for w in ("token", "secret", "bearer")) else s


def call(method: str, url: str, bearer: str | None = None, body: dict | None = None, timeout: float = 600, stream: bool = False):
    h = {"Authorization": f"Bearer {bearer}"} if bearer else {}
    t0 = time.time()
    try:
        r = requests.request(method, url, headers=h, json=body, timeout=timeout, stream=stream)
        if stream:
            first = None
            n = 0
            for chunk in r.iter_content(4096):
                if chunk:
                    first = first or time.time() - t0
                    n += len(chunk)
            return r.status_code, f"{n} bytes, first audio {round(first or 0, 2)} s", time.time() - t0
        return r.status_code, short(r.text), time.time() - t0
    except Exception as e:  # noqa: BLE001
        return 0, type(e).__name__, time.time() - t0


# ---- first wake: all in parallel, each timed
start_of = {}
last_ping = {}
results = {}


def wake_card():
    t0 = time.time(); start_of["card"] = t0
    st, b, s = call("POST", CARD_URL, body={"clip": "avw", "auth": K["card"]}, timeout=60)
    results["card_avw"] = (st, b, s)
    try:
        import modal
        r = modal.Cls.from_name("avatar-live-body", "TeacherCard")(card=0).ping.remote()
        results["card"] = (200, json.dumps(r), time.time() - t0)
    except Exception as e:  # noqa: BLE001
        results["card"] = (0, f"SDK ping {type(e).__name__}: {str(e)[:120]}", time.time() - t0)
    last_ping["card"] = time.time()


def wake_voice():
    start_of["voice"] = time.time()
    results["voice"] = call("POST", VOICE + "/warm", K["voice"])
    results["voice_ar"] = call("POST", VOICE + "/tts/stream", K["voice"], {"text": "مَرْحَبًا بِكُمْ.", "voice": "m", "lang": "ar", "format": "pcm_16000", "max_seconds": 3}, 120, True)
    results["voice_en"] = call("POST", VOICE + "/tts/stream", K["voice"], {"text": "Welcome, everyone.", "voice": "m", "lang": "en", "format": "pcm_16000", "max_seconds": 3}, 120, True)
    last_ping["voice"] = time.time()


def wake(name, method, url, bearer):
    def run():
        start_of[name] = time.time()
        results[name] = call(method, url, bearer)
        last_ping[name] = time.time()
    return run


def wake_relay():
    start_of["relay"] = time.time()
    results["relay"] = call("GET", RELAY + "/health")
    results["relay_upstream"] = call("GET", RELAY + "/upstream", K["relay"], timeout=60)
    last_ping["relay"] = time.time()


now_c = datetime.datetime.now(CAIRO)
hh, mm = map(int, END_CAIRO.split(":"))
end_t = now_c.replace(hour=hh, minute=mm, second=0, microsecond=0).timestamp()
eh, em = map(int, EARLIEST_CAIRO.split(":"))
earliest = now_c.replace(hour=eh, minute=em, second=0, microsecond=0).timestamp()
if MODE == "run":
    if time.time() < earliest and os.environ.get("FORCE") != "1":
        say(f"WARM refused: it is {cairo()}, before {EARLIEST_CAIRO} Cairo (set force in run.json to start early)"); sys.exit(1)
    if time.time() >= end_t:
        say(f"WARM refused: it is {cairo()}, past the end time {END_CAIRO} Cairo"); sys.exit(1)
    stop_at = end_t
else:
    stop_at = None  # set after the wake: DRY_SECONDS of pings

say(f"WARM {MODE} started at {cairo()} Cairo")
ths = [threading.Thread(target=f) for f in (wake_card, wake_voice, wake("listen_ar", "POST", LISTEN_AR + "/warm", K["listen"]),
                                             wake("listen_en", "POST", LISTEN_EN + "/warm", K["listen"]),
                                             wake("mishkat", "POST", MISHKAT + "/warm", K["mishkat"]), wake_relay)]
for t in ths:
    t.start()
for t in ths:
    t.join()
say("| service | HTTP | first answer (cold start) | detail |\n|---|---|---|---|\n" + "\n".join(
    f"| {k} | {v[0]} | {round(v[2], 1)} s | {v[1]} |" for k, v in results.items()))
bad = [k for k in ("card", "voice", "listen_ar", "listen_en", "mishkat", "relay") if results.get(k, (0,))[0] != 200]
say(f"WAKE done at {cairo()}: {'all up' if not bad else 'NOT UP: ' + ', '.join(bad)}")
if stop_at is None:
    stop_at = time.time() + DRY_SECONDS

# ---- keep warm
pings = {"ok": 0, "fail": 0}
fails = []


def ping_card():
    st, b, s = call("POST", CARD_URL, body={"clip": "avw", "auth": K["card"]}, timeout=60)
    return st == 200 and '"ok": true' in b.replace('"ok":true', '"ok": true'), st, s


def ping_others():
    out = []
    for name, m, u, k in (("voice", "POST", VOICE + "/warm", K["voice"]), ("listen_ar", "POST", LISTEN_AR + "/warm", K["listen"]),
                          ("listen_en", "POST", LISTEN_EN + "/warm", K["listen"]), ("mishkat", "POST", MISHKAT + "/warm", K["mishkat"]),
                          ("relay", "GET", RELAY + "/upstream", K["relay"])):
        st, b, s = call(m, u, k, timeout=300)
        out.append((name, st, s))
        last_ping[name] = time.time()
    return out


next_card = time.time() + CARD_EVERY
next_others = time.time() + OTHERS_EVERY
while time.time() < stop_at:
    now = time.time()
    if now >= next_card:
        ok, st, s = ping_card()
        last_ping["card"] = time.time()
        pings["ok" if ok else "fail"] += 1
        if not ok:
            fails.append(f"card {st} at {cairo()}")
        print(f"{cairo()} card avw {st} {round(s, 2)} s", flush=True)
        next_card = now + CARD_EVERY
    if now >= next_others:
        res = ping_others()
        for name, st, s in res:
            pings["ok" if st == 200 else "fail"] += 1
            if st != 200 or s > 20:
                fails.append(f"{name} {st} {round(s, 1)} s at {cairo()}")
        print(f"{cairo()} " + ", ".join(f"{n} {st} {round(s, 2)} s" for n, st, s in res), flush=True)
        next_others = now + OTHERS_EVERY
    time.sleep(max(1, min(next_card, next_others, stop_at) - time.time()))

# ---- estimate: each service was up from its wake to its last ping + its scale-down window
spent = {k: (last_ping.get(k, start_of.get(k, time.time())) + SCALEDOWN[k] - start_of.get(k, time.time())) / 3600 * RATE[k] for k in RATE}
say(f"WARM {MODE} stopped at {cairo()} Cairo: pings ok {pings['ok']}, failed {pings['fail']}{' (' + '; '.join(fails[:8]) + ')' if fails else ''}. "
    f"Estimated GPU/CPU cost ${sum(spent.values()):.2f} (" + ", ".join(f"{k} ${v:.2f}" for k, v in spent.items()) + "), "
    "counting each service's scale-down window; they stop by themselves within 2 to 5 minutes.")
sys.exit(0 if not bad else 2)
