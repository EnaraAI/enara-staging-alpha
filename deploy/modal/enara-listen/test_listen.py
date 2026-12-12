"""Unit checks for listen.py that need no GPU, no model and no torch (run in CI before a deploy):
- strip_context: only the new words of a piece decoded with its context are kept;
- the Stream (the real code) on synthetic speech, with a fake VAD and a fake decoder that reads word ids from the audio, and a
  simulated single GPU worker: every word arrives once and in order, one final per utterance, and with the "chunked" setting no
  decode is longer than chunk_max + 3 s, even for 25 s of speech.
Run: python test_listen.py   (prints one line per check; exit 1 on any failure)
"""
import asyncio
import contextlib
import heapq
import itertools
import os
import sys

import numpy as np

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import listen  # noqa: E402

SR = listen.SR
FAILS = []


def check(name, ok, detail=""):
    print(("ok   " if ok else "FAIL ") + name + (f"  ({detail})" if detail else ""))
    if not ok:
        FAILS.append(name)


# ------------------------------------------------------------------------------------------------ strip_context
CASES = [  # (decode of previous + new piece, previous text, words to send)
    ("twentieth-century research has shown that there are two pools of genetic variation hidden and expressed",
     "the century research has shown that there are two poors of genetic variation", "hidden and expressed"),
    ("the smaller the rossby number the less active the star with respect to magnetic reversals",
     "and the rossby number the less active the star", "with respect to magnetic reversals"),
    ("مناخلينه ودى السمنه بتاعتنا جنده ازاي سكر وبعدين", "مناخلينه ودى السمنه بتاعتنا جنده ازاى", "سكر وبعدين"),
    ("قامت فرقة ايروسميث بإلغاء باقي حفلاتهم", "قامت فرقة إيروسميث بالغاء", "باقي حفلاتهم"),
    ("what is what is what is the answer", "what is what is", "what is the answer"),
    ("totally different words here", "the century research has shown", "totally different words here"),  # never lose words
    ("and the rossby number", "", "and the rossby number"),
]
for full, ctx, want in CASES:
    got = listen.strip_context(full, ctx)
    check(f"strip_context {full[:30]!r}", got == want, f"got {got!r}")

# ------------------------------------------------------------------------------------------------ synthetic speech
# A "word" is a 0.35 s burst whose loudness encodes its number; the fake decoder reads the numbers back, so the text of any
# piece of audio is exactly the words inside it (a word cut in two is heard in both halves).
WORD_S, GAP_S = 0.35, 0.06


def amp(k):
    return 0.05 + 0.002 * k


def speech(plan):
    """plan: list of ("w", k) words, ("p", seconds) pauses. Returns float32 audio."""
    out = []
    for kind, v in plan:
        if kind == "w":
            n = int(WORD_S * SR)
            out.append(np.sign(np.sin(np.arange(n) * 2 * np.pi * 200 / SR)).astype("float32") * amp(v))
            out.append(np.zeros(int(GAP_S * SR), dtype="float32"))
        else:
            out.append(np.zeros(int(v * SR), dtype="float32"))
    return np.concatenate(out)


def fake_decode(a):
    loud = np.abs(a) > 0.01
    words, i, n = [], 0, len(a)
    while i < n:
        if loud[i]:
            j = i
            while j < n and (loud[j] or (j + 40 < n and loud[j:j + 40].any())):
                j += 1
            if j - i >= int(0.05 * SR):
                words.append("w%d" % round((np.abs(a[i:j]).max() - 0.05) / 0.002))
            i = j
        else:
            i += 1
    return " ".join(words)


class FakeTorch:
    @staticmethod
    def inference_mode():
        return contextlib.nullcontext()

    @staticmethod
    def from_numpy(x):
        return x


def fake_vad():
    return lambda f, sr: 0.9 if float(np.sqrt(np.mean(f * f))) > 0.01 else 0.05


class SimL:
    """The Listener as the Stream sees it, with one simulated GPU worker: a decode takes 0.1 s + 0.08 s per second of audio."""
    torch = FakeTorch

    def __init__(self, preset):
        p = {**listen.QUEUE_DEFAULTS, **listen.PRESETS[preset]}
        self.cfg = dict(spec_after=0.12, end_silence=0.32, min_speech=0.25, vad_on=0.5, vad_off=0.35, **p)
        self.make_vad = fake_vad
        self.q, self.seq, self.now, self.busy = [], itertools.count(), 0.0, None
        self.decoded = []  # seconds of audio per decode (finals and pieces only)
        self.starts = []  # (time, seconds of audio) when each of those decodes started
        self.submits = []  # when each of those decodes was asked for

    def submit(self, prio, audio, lang, loop, done, stale=None):
        heapq.heappush(self.q, (prio, next(self.seq), audio, done, stale))
        if prio < 2:
            self.submits.append(self.now)

    def tick(self, now):
        self.now = now
        while True:
            if self.busy is not None:
                until, prio, audio, done = self.busy
                if now < until:
                    return
                self.busy = None
                done(fake_decode(audio), 1, 1, None)
                continue
            if not self.q:
                return
            prio, _, audio, done, stale = heapq.heappop(self.q)
            if stale and stale():
                done(None, 0, 0, None)
                continue
            if prio < 2:
                self.decoded.append(len(audio) / SR)
                self.starts.append((now, len(audio) / SR))
            self.busy = (now + 0.1 + 0.08 * len(audio) / SR, prio, audio, done)


def run(preset, audio):
    L = SimL(preset)
    finals = []

    async def go():
        s = listen.Stream(L, "en", None)
        s.cb = lambda e: finals.append((round(L.now, 2), e)) if e["type"] == "final" else None
        pcm = (np.clip(np.concatenate([audio, np.zeros(3 * SR, dtype="float32")]), -1, 1) * 32767).astype("<i2").tobytes()
        for k in range(0, len(pcm), 640):
            s.push(pcm[k:k + 640])
            L.tick((k // 2 + 320) / SR)
        for _ in range(400):  # let the worker finish
            L.tick(L.now + 0.05)
    asyncio.run(go())
    return finals, L


def words(n0, n1):
    return [("w", k) for k in range(n0, n1)]


def text(n0, n1):
    return " ".join(f"w{k}" for k in range(n0, n1))


def long_plan(n_words, every=8, pause=0.25):
    plan = []
    for k in range(n_words):
        plan.append(("w", k))
        if k % every == every - 1 and k < n_words - 1:
            plan.append(("p", pause))
    return plan


# 1. two plain sentences: two finals, every word once
for preset in ("today", "fewer_partials", "chunked"):
    f, L = run(preset, speech(words(0, 6) + [("p", 1.5)] + words(6, 12)))
    got = [e["text"] for _, e in f]
    check(f"{preset}: two sentences, two finals", got == [text(0, 6), text(6, 12)], f"got {got}")

# 2. a sentence, a 0.5 s pause, then a short end (the cut-off case): the end arrives, once
for preset in ("fewer_partials", "chunked"):
    f, L = run(preset, speech(words(0, 8) + [("p", 0.5)] + words(8, 10)))
    got = [e["text"] for _, e in f]
    check(f"{preset}: short end after a pause is kept, no repeat", " ".join(got) == text(0, 10) and len(got) == 2,
          f"got {got}")
    tail_dec = L.decoded[-1] if L.decoded else 0
    check(f"{preset}: the short end was decoded with its context", tail_dec > 2.5, f"last decode {tail_dec:.1f} s")

# 3. 25 s of speech with a short pause every 8 words (~3.3 s): one final, every word once and in order
plan = long_plan(60)
dur = len(speech(plan)) / SR
for preset, cap in (("today", None), ("chunked", listen.PRESETS["chunked"]["chunk_max"] + 3.5)):
    f, L = run(preset, speech(plan))
    got = [e["text"] for _, e in f]
    check(f"{preset}: {dur:.0f} s of speech, one final with every word", got == [text(0, 60)], f"got {[g[:40] for g in got]}")
    biggest = max(L.decoded) if L.decoded else 0
    if cap:
        check(f"{preset}: no decode longer than {cap:.1f} s", biggest <= cap, f"biggest {biggest:.1f} s")
    lag = f[-1][0] - dur if f else None
    print(f"     {preset}: decodes {len(L.decoded)}, biggest {biggest:.1f} s, total {sum(L.decoded):.1f} s of audio, "
          f"final {lag:.2f} s after the speech ended")

# 4. 20 s with no pause at all (only the 0.06 s gaps between words): forced commits; no word lost (one may repeat at a cut)
plan = words(0, 48)
f, L = run("chunked", speech(plan))
got = " ".join(e["text"] for _, e in f).split()
seq_ok = all(f"w{k}" in got for k in range(48)) and len(got) <= 48 + 3
check("chunked: 20 s without a pause, no word lost", seq_ok and len(f) == 1, f"{len(got)} words, {len(f)} finals")
check("chunked: 20 s without a pause, no decode longer than chunk_max + 3.5 s",
      max(L.decoded) <= listen.PRESETS["chunked"]["chunk_max"] + 3.5, f"biggest {max(L.decoded):.1f} s")

# 5. how chunked closes a sentence (6 Dec, late: the L40S split card closed 14 of 19 sentences late)
end_of = lambda plan: len(speech(plan)) / SR - GAP_S  # noqa: E731  (speech ends at the last word, before its trailing gap)
#   a sentence of about 5 s, then quiet: ONE decode on the final's path, asked for 0.12 s after the speech ended
for n in (11, 12, 13, 14):
    plan = words(0, n)
    f, L = run("chunked", speech(plan))
    t_end = end_of(plan)
    asked = [round(t - t_end, 2) for t in L.submits]
    check(f"chunked: a {t_end:.1f} s sentence is decoded once, asked for at the pause",
          [e["text"] for _, e in f] == [text(0, n)] and len(L.starts) == 1 and len(asked) == 1 and asked[0] <= 0.12 + 0.07,
          f"asked at {asked}, started at {[round(t - t_end, 2) for t, _ in L.starts]} (after a partial already running)")
#   6 s, a 0.25 s pause, 1.2 s more: the decode started in the pause is kept (no second decode of the same audio)
plan = words(0, 15) + [("p", 0.25)] + words(15, 18)
f, L = run("chunked", speech(plan))
check("chunked: pause inside long speech, the early decode is kept as a piece",
      [e["text"] for _, e in f] == [text(0, 18)] and len(L.starts) == 2 and L.starts[0][1] < 7.0,
      f"got {[e['text'] for _, e in f]}, decodes {[round(a, 1) for _, a in L.starts]}")
#   a dip of 0.15 s (shorter than chunk_pause): no piece is cut there, every word once
plan = words(0, 15) + [("p", 0.15)] + words(15, 20)
f, L = run("chunked", speech(plan))
check("chunked: a short dip cuts no piece, every word once", [e["text"] for _, e in f] == [text(0, 20)],
      f"got {[e['text'] for _, e in f]}")
#   the same sentences with fewer_partials (live): unchanged
f, L = run("fewer_partials", speech(words(0, 13)))
check("fewer_partials: one sentence, one decode", [e["text"] for _, e in f] == [text(0, 13)] and len(L.starts) == 1)

# 6. the real worker (Listener._worker, no GPU): partial batch cap, and partials held while a student pauses
import threading  # noqa: E402
import time  # noqa: E402


class Loop:
    @staticmethod
    def call_soon_threadsafe(fn, *a):
        fn(*a)


def worker(**cfg):
    W = object.__new__(listen.Listener)
    W.q, W.seq, W.cv = [], itertools.count(), threading.Condition()
    W.busy_s, W.decodes, W.hold_until, W.max_batch, W.batch_all = 0.0, 0, 0.0, 4, False
    W.cfg = {**listen.QUEUE_DEFAULTS, **cfg}
    W.calls, W.procs = [], []

    def decode(audios, lang):
        W.calls.append([round(len(a) / SR, 1) for a in audios])
        time.sleep(0.05)
        return [""] * len(audios)
    W.decode = decode
    return W


noop = lambda *a: None  # noqa: E731
W = worker(partial_batch_s=7.0)
for _ in range(3):
    W.submit(2, np.zeros(3 * SR, dtype="float32"), "en", Loop, noop)
threading.Thread(target=W._worker, daemon=True).start()
time.sleep(0.4)
check("worker: a partial batch holds at most partial_batch_s of audio", W.calls == [[3.0, 3.0], [3.0]], f"batches {W.calls}")
W = worker(hold=0.1)
threading.Thread(target=W._worker, daemon=True).start()
W.hold_partials(0.3)
W.submit(2, np.zeros(3 * SR, dtype="float32"), "en", Loop, noop)
time.sleep(0.1)
W.submit(1, np.zeros(5 * SR, dtype="float32"), "en", Loop, noop)
time.sleep(0.5)
check("worker: while a student pauses, their final goes before a waiting partial", W.calls == [[5.0], [3.0]], f"order {W.calls}")
W = worker()
threading.Thread(target=W._worker, daemon=True).start()
W.submit(2, np.zeros(3 * SR, dtype="float32"), "en", Loop, noop)
time.sleep(0.2)
check("worker: without a pause, a partial starts at once", W.calls == [[3.0]], f"calls {W.calls}")

W = worker(partial_batch_s=6.0)  # batch-all (7 Dec): finals first, every final joins, partials only up to the cap
W.batch_all, W.max_batch = True, 16
for _ in range(3):
    W.submit(2, np.zeros(3 * SR, dtype="float32"), "en", Loop, noop)
W.submit(1, np.zeros(5 * SR, dtype="float32"), "ar", Loop, noop)
W.submit(1, np.zeros(4 * SR, dtype="float32"), "en", Loop, noop)
threading.Thread(target=W._worker, daemon=True).start()
time.sleep(0.4)
check("worker batch-all: finals first, then partials up to the cap", W.calls == [[5.0, 4.0, 3.0, 3.0], [3.0]], f"batches {W.calls}")

# 7. the named settings
for name in ("today", "fewer_partials", "finals_only", "chunked", "chunked_lean"):
    check(f"preset {name} exists", name in listen.PRESETS)
f, L = run("chunked_lean", speech(long_plan(60)))
check("chunked_lean: 26 s of speech, one final with every word", [e["text"] for _, e in f] == [text(0, 60)])
check("today has no context and no chunks", listen.PRESETS["today"]["context"] == 0 and not listen.PRESETS["today"]["chunk_max"])
check("fewer_partials unchanged (partials every 1.6 s)", listen.PRESETS["fewer_partials"]["partial_every"] == 1.6)

# 8. the service's setting (listen.json) and its rollback switch
HERE = os.path.dirname(os.path.abspath(__file__))
s = listen.load_settings(os.path.join(HERE, "listen.json"), env={})
check("listen.json: 2 decode processes, 5 per card, chunked_lean_v2_omni, fast decode",
      (s["procs"], s["per_card"], s["preset"], s["decode"]) == (2, 5, "chunked_lean_v2_omni", "fast"), f"got {s}")
s = listen.load_settings(os.path.join(HERE, "listen.json"), env={"ENARA_LISTEN_PRESET": "chunked_lean"})
check("the setting before, by hand: chunked_lean keeps listen.json's 5 per card unless per_card changes",
      (s["preset"], s["per_card"]) == ("chunked_lean", 5), f"got {s}")
check("chunked_lean_v2_omni: 0.3 s lead-in and the detector reset",
      listen.PRESETS["chunked_lean_v2_omni"].get("lead") == 0.3 and listen.PRESETS["chunked_lean_v2_omni"].get("vad_reset") is True)
s = listen.load_settings(os.path.join(HERE, "listen.json"), env={"ENARA_LISTEN_PROCS": "1"})
check("rollback switch: procs 1 gives 3 per card", (s["procs"], s["per_card"]) == (1, 3), f"got {s}")
s = listen.load_settings(os.path.join(HERE, "no-such-file.json"), env={})
check("no listen.json: the service as before (1 process, fewer_partials, file decode)",
      (s["procs"], s["per_card"], s["preset"], s["decode"]) == (1, 3, "fewer_partials", "files"), f"got {s}")
s = listen.load_settings(os.path.join(HERE, "listen.json"), env={"ENARA_LISTEN_PRESET": "", "ENARA_LISTEN_PROCS": " "})
check("empty overrides keep listen.json", (s["procs"], s["preset"]) == (2, "chunked_lean_v2_omni"), f"got {s}")
for bad in ({"ENARA_LISTEN_PROCS": "3"}, {"ENARA_LISTEN_PROCS": "two"}, {"ENARA_LISTEN_PRESET": "nope"},
            {"ENARA_LISTEN_DECODE": "graph"}):
    try:
        listen.load_settings(os.path.join(HERE, "listen.json"), env=bad)
        check(f"refused setting {bad}", False, "accepted")
    except ValueError:
        check(f"refused setting {bad}", True)
check("decode modes: fast = in-memory + fast greedy loop, files = before 7 Dec",
      listen.DECODES["fast"] == {"direct": True, "fast": True} and listen.DECODES["files"] == {"direct": False, "fast": False})
check("no CUDA graph decode shipped", not hasattr(listen.Listener, "_graph_decode"))

# 9. two decode processes (real child processes, a fake decoder): whichever is free takes the next job, finals first; a process
#    that dies fails its own batch only, and the other one serves everything after
import tempfile  # noqa: E402

FAKE = f'''import os, sys, time
sys.path.insert(0, {HERE!r})
import listen
from multiprocessing.connection import Connection
conn = Connection(int(sys.argv[-1]))
if os.environ.get("FAKE_FAIL_LOAD"):
    sys.exit(5)
conn.send("ready")
def dec(audios, lang):
    if any(len(a) == 7 * listen.SR for a in audios):
        os._exit(3)  # dies in the middle of a decode
    time.sleep(0.15)
    return ["%d:%s:%d" % (os.getpid(), lang, len(a) // listen.SR) for a in audios]
listen.serve_decodes(conn, dec)
'''
fake = os.path.join(tempfile.mkdtemp(), "fake_decode_proc.py")
with open(fake, "w") as fh:
    fh.write(FAKE)
listen.DecodeProc.cmd = [sys.executable, fake]
got = []


def collect(text, ms, batch, err):
    got.append((text, err))


W = worker()
W.procs = [listen.DecodeProc({"model": "omni"}) for _ in range(2)]
for p in W.procs:
    p.wait_ready(timeout=30)
for p in W.procs:
    threading.Thread(target=W._worker, args=(p.decode,), daemon=True).start()
check("two decode processes ready", W.procs_alive() == 2)
for k in range(6):
    W.submit(1, np.zeros(2 * SR, dtype="float32"), "en", Loop, collect)
time.sleep(1.2)
pids = {t.split(":")[0] for t, e in got if t}
check("6 finals, both decode processes used", len(got) == 6 and len(pids) == 2 and all(e is None for _, e in got),
      f"{len(got)} done, pids {len(pids)}")
check("each process counts its decodes", sum(p.decodes for p in W.procs) == 6 and all(p.decodes for p in W.procs),
      f"{[p.decodes for p in W.procs]}")
got.clear()
W.submit(1, np.zeros(7 * SR, dtype="float32"), "en", Loop, collect)  # kills the process that takes it
time.sleep(0.6)
for k in range(3):
    W.submit(1, np.zeros(2 * SR, dtype="float32"), "ar", Loop, collect)
time.sleep(1.5)
check("a dead decode process is seen", W.procs_alive() == 1, f"alive {W.procs_alive()}")
check("the batch of the dead process is reported as failed", sum(1 for t, e in got if t == "" and e is not None) == 1,
      f"got {got}")
check("after a process died, the other one serves every final", sum(1 for t, e in got if t.endswith(":ar:2")) == 3,
      f"got {got}")
for p in W.procs:
    p.stop()
os.environ["FAKE_FAIL_LOAD"] = "1"
t0 = time.time()
try:
    listen.DecodeProc({"model": "omni"}).wait_ready(timeout=30)
    check("a decode process that fails to load is reported", False, "no error")
except RuntimeError as e:
    check("a decode process that fails to load is reported at once", time.time() - t0 < 5, str(e))
finally:
    del os.environ["FAKE_FAIL_LOAD"]
    listen.DecodeProc.cmd = None

# 9. listening by lesson language (7 Dec): the English pool's settings, the voice-detector fix, the Whisper lesson prompt
e = listen.load_settings(os.path.join(HERE, "listen.json"), env={})["en"]
check("English pool: Whisper turbo on an L4, 20 per card, chunked_lean_v2, on", (e["on"], e["model"], e["gpu"], e["per_card"], e["preset"])
      == (True, "turbo", "L4", 20, "chunked_lean_v2"), f"{e}")
check("English pool off by hand: ENARA_LISTEN_EN=off", listen.load_settings(os.path.join(HERE, "listen.json"),
                                                                            env={"ENARA_LISTEN_EN": "off"})["en"]["on"] is False)
check("no listen.json: no English pool", listen.load_settings(os.path.join(HERE, "no-such-file.json"), env={})["en"]["on"] is False)
import json as _json  # noqa: E402
import tempfile as _tf  # noqa: E402
for bad_en in ({"gpu": "T4"}, {"per_card": 0}, {"model": "nope"}, {"preset": "nope"}):
    with _tf.NamedTemporaryFile("w", suffix=".json", delete=False) as f:
        _json.dump({"en": {"on": True, **bad_en}}, f)
    try:
        listen.load_settings(f.name, env={})
        check(f"English pool setting {bad_en} refused", False)
    except ValueError:
        check(f"English pool setting {bad_en} refused", True)
check("chunked_lean_v2: 0.6 s lead-in and the detector reset after each final",
      listen.PRESETS["chunked_lean_v2"].get("lead") == 0.6 and listen.PRESETS["chunked_lean_v2"].get("vad_reset") is True)


class _ResetVad:
    def __init__(self):
        self.resets, self.f = 0, fake_vad()

    def __call__(self, f, sr):
        return self.f(f, sr)

    def reset_states(self):
        self.resets += 1


L2 = SimL("chunked_lean_v2")
L2.cfg.update({k: v for k, v in listen.VAD_DEFAULTS.items() if k not in L2.cfg})
L2.cfg.update({k: v for k, v in listen.PRESETS["chunked_lean_v2"].items()})
_v = []
L2.make_vad = lambda: _v.append(_ResetVad()) or _v[-1]


async def _two():
    st = listen.Stream(L2, "en", None)
    got2 = []
    st.cb = lambda ev: got2.append(ev) if ev["type"] == "final" else None
    pcm = (np.clip(np.concatenate([speech(words(0, 6) + [("p", 1.5)] + words(6, 12)), np.zeros(3 * SR, "float32")]), -1, 1)
           * 32767).astype("<i2").tobytes()
    for k in range(0, len(pcm), 640):
        st.push(pcm[k:k + 640])
        L2.tick((k // 2 + 320) / SR)
    for _ in range(200):
        L2.tick(L2.now + 0.05)
    return got2
got2 = asyncio.run(_two())
check("chunked_lean_v2: the detector is reset after each final", bool(_v) and _v[0].resets == 2, f"{_v[0].resets if _v else None}")
check("chunked_lean_v2: two sentences, every word once", [ev["text"] for ev in got2] == [text(0, 6), text(6, 12)],
      f"{[ev['text'] for ev in got2]}")


class _Wh:
    kind, cfg, torch, make_vad = "whisper", SimL("chunked_lean").cfg, FakeTorch, staticmethod(fake_vad)


check("Whisper lesson prompt rides on every job of the lesson",
      listen.Stream(_Wh, "en", None, prompt="The water  cycle\nevaporation").lang == ("en", "The water cycle evaporation"))
_Wh.kind = "omni"
check("Omnilingual ignores the prompt (no text input)", listen.Stream(_Wh, "ar", None, prompt="x").lang == "ar")


# ------------------------------------------------------------------------------- language check in English lessons (12 Dec)
# lid_route: what Whisper's language guess decides for one piece of an English lesson: "ar" or "en", never anything else
for (pe, pa, sec), want in [((0.97, 0.01, 3.0), "en"), ((0.02, 0.95, 3.0), "ar"), ((0.45, 0.40, 3.0), "ar"),
                            ((0.30, 0.55, 3.0), "ar"), ((0.55, 0.20, 3.0), "en"), ((0.50, 0.25, 3.0), "ar"), ((0.80, 0.10, 3.0), "en"),
                            ((0.05, 0.90, 0.3), "en"), ((0.0, 0.0, 3.0), "en"),
                            # the detector's top language is another one (Icelandic, Persian): only ar against en counts
                            ((0.004, 0.03, 3.0), "ar"), ((0.02, 0.006, 3.0), "en")]:
    got = listen.lid_route(pe, pa, sec)
    check(f"lid_route p(en) {pe} p(ar) {pa} {sec} s -> {want}", got == want, got)

_Wh.kind = "whisper"
check("detect on: an English lesson's jobs carry (en, prompt, True)",
      listen.Stream(_Wh, "en", None, prompt="The water cycle", detect=True).lang == ("en", "The water cycle", True))
check("detect on, no prompt: (en, None, True)", listen.Stream(_Wh, "en", None, detect=True).lang == ("en", None, True))
check("detect off (switch off): today's jobs", listen.Stream(_Wh, "en", None, prompt="x y", detect=False).lang == ("en", "x y")
      and listen.Stream(_Wh, "en", None).lang == "en")
check("detect only for English lessons", listen.Stream(_Wh, "ar", None, detect=True).lang == "ar")
_Wh.kind = "omni"
check("Omnilingual ignores detect", listen.Stream(_Wh, "ar", None, detect=True).lang == "ar")
check("whisper_job reads every job form",
      [listen.Listener.whisper_job(x) for x in ("en", ("en", "p"), ("en", "p", True), [("en", None, True)])]
      == [("en", None, False), ("en", "p", False), ("en", "p", True), ("en", None, True)])


class _Rows:
    """A batch (rows) standing in for a tensor: index_select keeps the chosen rows."""
    def __init__(self, rows):
        self.rows = list(rows)

    def index_select(self, dim, idx):
        return _Rows([self.rows[i] for i in idx])

    def to(self, *a):
        return self

    shape = property(lambda self: (len(self.rows),))


class _LidTorch(FakeTorch):
    float16 = "f16"

    @staticmethod
    def tensor(x, device=None):
        return list(x)


class _Out:
    def __init__(self, last_hidden_state):
        self.last_hidden_state = last_hidden_state


sys.modules.setdefault("transformers", type(sys)("transformers"))
_mo = type(sys)("transformers.modeling_outputs")
_mo.BaseModelOutput = _Out
sys.modules["transformers.modeling_outputs"] = _mo


class _Model:
    """Each audio row is ("en"|"ar"|"mix", text); generate returns what the decode would write, and records its settings."""
    def __init__(self, fail_lid=False, fail_reuse=False):
        self.calls, self.fail_lid, self.fail_reuse = [], fail_lid, fail_reuse

    def get_encoder(self):
        return lambda feats: _Out(feats)

    def generate(self, feats=None, encoder_outputs=None, **kw):
        if encoder_outputs is not None and self.fail_reuse:
            raise RuntimeError("no encoder_outputs path")
        rows = (encoder_outputs.last_hidden_state if encoder_outputs is not None else feats).rows
        self.calls.append({"n": len(rows), "language": kw.get("language"), "prompt": "prompt_ids" in kw,
                           "reuse": encoder_outputs is not None})
        lang = kw.get("language")
        speech = {"is": "ar", "fa": "ar", "mix": "ar"}
        if lang is None:  # Whisper choosing freely: the bug of 12 Dec
            return ["Núkkun tæp bætti" if k in ("is", "fa") else t for k, t in rows]
        return [(t if lang == speech.get(k, k) else f"<forced {lang}>") for k, t in rows]


class _Proc:
    def __call__(self, audios, sampling_rate, return_tensors):
        return type("F", (), {"input_features": _Rows(audios)})()

    def get_prompt_ids(self, prompt, return_tensors):
        return _Rows([prompt])

    def batch_decode(self, ids, skip_special_tokens):
        return ids


def _lid_listener(**kw):
    Lw = object.__new__(listen.Listener)
    Lw.kind, Lw.torch, Lw.device, Lw.proc, Lw.model = "whisper", _LidTorch, "cpu", _Proc(), _Model(**kw)
    # (p_en, p_ar) over all of Whisper's languages; "is"/"fa": Egyptian speech whose top guess was Icelandic / Persian
    P = {"en": (0.95, 0.02), "ar": (0.03, 0.93), "mix": (0.45, 0.42), "is": (0.01, 0.04), "fa": (0.003, 0.02)}
    Lw.lang_probs = lambda enc: [P[k] for k, _ in enc.rows]
    return Lw


class _Clip(tuple):
    """An audio clip of 3 s whose decode is known: ("en"|"ar"|"mix", text)."""
    def __len__(self):
        return 3 * SR


def _clips(*kinds):
    texts = {"en": "I like apples", "ar": "أنا عايز أروح", "mix": "أنا بحب ال apples", "is": "أنا عايز أروح",
             "fa": "أنا عايز أروح"}
    return [_Clip((k, texts[k])) for k in kinds]


Lw = _lid_listener()
r = Lw.decode_detail(_clips("en", "ar", "mix"), ("en", "fruit, apples", True))
check("detect: English stays English, with the lesson prompt", r["texts"][0] == "I like apples"
      and {"n": 1, "language": "en", "prompt": True, "reuse": True} in Lw.model.calls, f"{r} {Lw.model.calls}")
check("detect: Egyptian comes back in Arabic script, no English prompt", r["texts"][1] == "أنا عايز أروح"
      and {"n": 2, "language": "ar", "prompt": False, "reuse": True} in Lw.model.calls, f"{r} {Lw.model.calls}")
check("detect: mixed speech is decoded as Arabic, the language always named", r["texts"][2] == "أنا بحب ال apples"
      and all(c["language"] in ("ar", "en") for c in Lw.model.calls), f"{r} {Lw.model.calls}")
check("detect: routes reported", r["routes"] == ["en", "ar", "ar"], r["routes"])
Lw = _lid_listener()
r = Lw.decode_detail(_clips("is", "fa", "en"), ("en", "fruit", True))
check("detect: top guess Icelandic / Persian -> Arabic, never another language",
      r["routes"] == ["ar", "ar", "en"] and all(c["language"] in ("ar", "en") for c in Lw.model.calls)
      and r["texts"][:2] == ["أنا عايز أروح"] * 2, f"{r} {Lw.model.calls}")
Lw = _lid_listener()
r = Lw.decode_detail(_clips("en", "en"), ("en", None, True))
check("detect: an all-English batch is one decode (no extra decode)", len(Lw.model.calls) == 1 and Lw.model.calls[0]["n"] == 2
      and r["texts"] == ["I like apples"] * 2, f"{Lw.model.calls}")
Lw = _lid_listener()
r = Lw.decode_detail(_clips("en", "ar"), ("en", "fruit"))
check("switch off: today's decode, English forced for every row (the bug the switch brings back)",
      r["texts"] == ["I like apples", "<forced en>"] and Lw.model.calls == [{"n": 2, "language": "en", "prompt": True, "reuse": False}],
      f"{r} {Lw.model.calls}")
Lw = _lid_listener(fail_reuse=True)
r = Lw.decode_detail(_clips("ar"), ("en", None, True))
check("detect: without the encoder-reuse path it encodes again", r["texts"] == ["أنا عايز أروح"], f"{r}")
Lw = _lid_listener()
Lw.lang_probs = lambda enc: (_ for _ in ()).throw(RuntimeError("boom"))
r = Lw.decode_detail(_clips("en", "ar"), ("en", None, True))
check("detect: a failing language check falls back to today's decode (words never lost)",
      r["texts"] == ["I like apples", "<forced en>"] and r.get("lid_error") == "RuntimeError", f"{r}")

print(f"listen unit checks: {len(FAILS)} failed")
sys.exit(1 if FAILS else 0)
