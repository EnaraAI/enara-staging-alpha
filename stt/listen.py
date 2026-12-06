"""ENARA listening for an avatar card: one model per card, one stream per lesson, first text as fast as we can.
Model: Meta Omnilingual ASR (omniASR_LLM_1B), the owner's pick on 6 Dec; Whisper stays available (--model turbo|egy).

Fast path:
- Silero VAD on the CPU, per stream (32 ms frames).
- A partial while the student talks: every PARTIAL_EVERY seconds of new speech, on the last WINDOW seconds.
  Partials from all streams that are waiting go to the GPU together, as one batch.
- A speculative final: once the student has been quiet for SPEC_AFTER seconds, the utterance is decoded at once.
  If they stay quiet until END_SILENCE, that result is sent as the final, so the final arrives END_SILENCE after they
  stop, with the decode already done. If they talk again, it is thrown away.
- One GPU worker thread for all streams. Finals go first, then speculative finals, then partials, so three lessons
  never queue a final behind someone else's partial.

Use in process:
    L = Listener()                          # loads once per card
    s = L.stream(lang="ar", on_event=cb)    # one per lesson; lang "ar" (Egyptian), "msa", "en" or "" (no hint)
    s.push(pcm16_16k_bytes)                 # call as audio arrives, from the event loop; returns at once
    await s.end()                           # force a final now (e.g. a push-to-talk button)
  cb(event) gets {"type": "partial"|"final", "u": utterance number, "text", "gpu_ms", "audio_s", "lag_ms"}.
  lag_ms on a final is the time from the end of speech to the text; on a partial, from the newest audio in it.

Or as a local websocket (same protocol as the stt-live page): python listen.py serve --port 8765
    ws://127.0.0.1:8765/ws?lang=ar   binary PCM16 mono 16 kHz in, JSON events out; text {"type": "end"} forces a final.

Needs (Omnilingual): requirements-omni.txt in a Python 3.11 venv (omnilingual-asr allows Python <= 3.12.0 only).
"""
import asyncio
import heapq
import itertools
import re
import threading
import time

import numpy as np

SR = 16000
FRAME = 512  # silero frame at 16 kHz (32 ms)
TURBO = ("openai/whisper-large-v3-turbo", "41f01f3fe87f28c78e2fbf8b568835947dd65ed9")
MODELS = {  # name: (weights, revision), (processor and generation settings, revision)
    "turbo": (TURBO, TURBO),
    "egy": (("mohammedaly22/whisper-large-v3-turbo-egyptian-code-switching", "2d9f6140a9a4e340541a3183e1700bafb336fd75"),
            TURBO),
}
# Whisper's well-known inventions on silence or noise; a final that is only one of these is dropped.
JUNK = re.compile(r"^\s*(?:اشتركوا في القناة|ترجمة نانسي قنقر|شكرا(?:ً)? للمشاهدة|thank you\.?|thanks for watching!?|you|\.+)\s*$",
                  re.I)


# Meta Omnilingual ASR (owner's pick, 6 Dec): the 1B LLM card. Its language codes; "ar" means Egyptian (our learners' Arabic).
OMNI_CARD = "omniASR_LLM_1B"
OMNI_LANG = {"ar": "arz_Arab", "egy": "arz_Arab", "msa": "arb_Arab", "fusha": "arb_Arab", "en": "eng_Latn", "": None}


def omni_lang(lang):
    return lang if lang and "_" in lang else OMNI_LANG.get(lang or "", None)


# Named settings (6 Dec). One constructor argument picks them: Listener(preset="fewer_partials").
#   today          : live settings before 6 Dec (partials every 0.8 s on 12 s, no context decode)
#   fewer_partials : partials every 1.6 s on the last 6 s (words still appear while the student talks), context decode on
#   finals_only    : no partials at all, context decode on
# context: when the student talks again within this many seconds of a final, the new piece is decoded together with the previous
# one (up to CONTEXT_AUDIO_S of it) and only the new words are sent; a short last piece alone often comes back empty or garbled.
PRESETS = {
    "today": dict(partial_every=0.8, window=12.0, context=0.0),
    "fewer_partials": dict(partial_every=1.6, window=6.0, context=1.0),
    "finals_only": dict(partial_every=1e9, window=6.0, context=1.0),
}
CONTEXT_AUDIO_S = 8.0


AR_FOLD = str.maketrans({"ى": "ي", "ة": "ه", "أ": "ا", "إ": "ا", "آ": "ا", "ٱ": "ا", "ؤ": "و", "ئ": "ي"})


def _words(t):
    t = re.sub(r"[\u064B-\u0652\u0670\u0640]", "", (t or "").lower())  # Arabic marks and tatweel
    t = t.translate(AR_FOLD)  # the same word spelt two ways by two decodes (ى/ي, ة/ه, أ/ا) must match
    return re.sub(r"[^\w\s']", " ", t).split()


def strip_context(full, ctx):
    """The words of `full` after the part that repeats `ctx` (the previous final): the cut that best matches ctx's words."""
    import difflib
    fw, cw = (full or "").split(), _words(ctx)
    if not cw or not fw:
        return (full or "").strip()
    norm = [" ".join(_words(w)) for w in fw]
    best, cut = -1.0, 0
    for i in range(0, len(fw) + 1):
        r = difflib.SequenceMatcher(None, [w for w in norm[:i] if w], cw).ratio()
        if r > best + 1e-9:
            best, cut = r, i
    if best < 0.5:  # the decode with context does not start with the previous text: better repeat words than lose them
        cut = 0
    return " ".join(fw[cut:]).strip()


class Listener:
    def __init__(self, model="omni", device="cuda", partial_every=None, window=12.0, spec_after=0.12,
                 end_silence=0.32, min_speech=0.25, vad_on=0.5, vad_off=0.35, max_batch=4, batch_all=False,
                 context=0.0, preset=None):
        if preset:  # a named setting wins over the single arguments
            p = PRESETS[preset]
            partial_every, window, context = p["partial_every"], p["window"], p["context"]
        # batch_all (cost work, 6 Dec): every waiting job of every stream and language goes to the GPU in one batch (finals first),
        # up to max_batch; window is how much recent speech a partial decodes.
        import torch
        self.torch, self.device, self.kind = torch, device, "omni" if model.startswith("omni") else "whisper"
        if self.kind == "omni":
            from omnilingual_asr.models.inference.pipeline import ASRInferencePipeline
            import os
            extra = {"dtype": getattr(torch, os.environ["OMNI_DTYPE"])} if os.environ.get("OMNI_DTYPE") else {}  # T4: float16
            try:
                self.pipe = ASRInferencePipeline(model_card=OMNI_CARD, device=device, **extra)
            except TypeError:  # older signature: picks the GPU itself
                self.pipe = ASRInferencePipeline(model_card=OMNI_CARD)
            partial_every = partial_every or 0.8  # a decode takes about 0.3-0.9 s: a partial every 0.8 s of speech
        else:
            from transformers import GenerationConfig, WhisperForConditionalGeneration, WhisperProcessor
            (repo, rev), (base, brev) = MODELS[model]
            self.proc = WhisperProcessor.from_pretrained(base, revision=brev)
            self.model = WhisperForConditionalGeneration.from_pretrained(
                repo, revision=rev, torch_dtype=torch.float16, attn_implementation="sdpa").to(device).eval()
            if base != repo:
                self.model.generation_config = GenerationConfig.from_pretrained(base, revision=brev)
            partial_every = partial_every or 0.4
        self.cfg = dict(partial_every=partial_every, window=window, spec_after=spec_after, end_silence=end_silence,
                        min_speech=min_speech, vad_on=vad_on, vad_off=vad_off, context=context)
        self.preset = preset or "custom"
        self.max_batch, self.batch_all = max_batch, batch_all
        self.q, self.seq, self.cv = [], itertools.count(), threading.Condition()
        self.busy_s = 0.0  # GPU wall time spent decoding, all streams
        self.decodes = 0
        threading.Thread(target=self._worker, daemon=True).start()
        self.decode([np.zeros(SR, dtype="float32")], "ar")  # first call compiles kernels
        self.decode([np.zeros(SR, dtype="float32")] * 3, "ar")

    # ---------------------------------------------------------------------------------------------- GPU
    def decode(self, audios, lang):
        if self.kind == "omni":
            return self._omni(audios, lang)
        if isinstance(lang, list):
            lang = lang[0]
        torch = self.torch
        feats = self.proc(audios, sampling_rate=SR, return_tensors="pt").input_features.to(self.device, torch.float16)
        longest = max(len(a) for a in audios) / SR
        kw = {"task": "transcribe", "max_new_tokens": int(min(220, 16 + 14 * longest))}  # stops runaway repeats
        if lang in ("ar", "en"):
            kw["language"] = lang
        with torch.inference_mode():
            ids = self.model.generate(feats, **kw)
        return [t.strip() for t in self.proc.batch_decode(ids, skip_special_tokens=True)]

    def _omni(self, audios, lang):
        import os
        import tempfile
        import uuid

        import soundfile as sf
        d = "/dev/shm" if os.path.isdir("/dev/shm") else tempfile.gettempdir()
        paths = []
        try:
            for a in audios:
                p = os.path.join(d, f"omni-{uuid.uuid4().hex}.wav")
                sf.write(p, a[-39 * SR:], SR)  # the model takes 40 s at most
                paths.append(p)
            codes = [omni_lang(x) for x in lang] if isinstance(lang, list) else [omni_lang(lang)] * len(paths)
            kw = {"lang": codes} if all(codes) else {}
            out = self.pipe.transcribe(paths, batch_size=len(paths), **kw)
            return [(t or "").strip() for t in out]
        finally:
            for p in paths:
                try:
                    os.remove(p)
                except OSError:
                    pass

    def _worker(self):
        while True:
            with self.cv:
                while not self.q:
                    self.cv.wait()
                prio, _, job = heapq.heappop(self.q)
                jobs = [job]
                if self.batch_all:  # everything waiting, finals first (the heap order), each with its own language
                    while self.q and len(jobs) < self.max_batch:
                        jobs.append(heapq.heappop(self.q)[2])
                elif prio == 2:  # batch every waiting partial that has the same language
                    rest = []
                    while self.q:
                        item = heapq.heappop(self.q)
                        if item[0] == 2 and item[2]["lang"] == job["lang"] and len(jobs) < self.max_batch:
                            jobs.append(item[2])
                        else:
                            rest.append(item)
                    for item in rest:
                        heapq.heappush(self.q, item)
            live = []
            for j in jobs:
                if j.get("stale") and j["stale"]():
                    j["loop"].call_soon_threadsafe(j["done"], None, 0, 0, None)  # tell the stream it was skipped
                else:
                    live.append(j)
            jobs = live
            if not jobs:
                continue
            t = time.time()
            try:
                langs = [j["lang"] for j in jobs]
                texts = self.decode([j["audio"] for j in jobs], langs if self.batch_all else jobs[0]["lang"])
                err = None
            except Exception as e:  # never kill the worker; report on the stream
                texts, err = [""] * len(jobs), e
            ms = (time.time() - t) * 1000
            self.busy_s += ms / 1000
            self.decodes += 1
            for j, txt in zip(jobs, texts):
                j["loop"].call_soon_threadsafe(j["done"], txt, int(ms), len(jobs), err)

    def submit(self, prio, audio, lang, loop, done, stale=None):
        with self.cv:
            heapq.heappush(self.q, (prio, next(self.seq), {"audio": audio, "lang": lang, "loop": loop, "done": done,
                                                           "stale": stale}))
            self.cv.notify()

    def stream(self, lang="ar", on_event=None):
        """lang: "ar" (Egyptian), "msa"/"fusha", "en", "" (no hint), or an Omnilingual code such as "arz_Arab"."""
        return Stream(self, lang, on_event)


class Stream:
    def __init__(self, L, lang, on_event):
        from silero_vad import load_silero_vad
        self.L, self.lang, self.cb = L, lang, on_event or (lambda e: None)
        self.c = L.cfg
        self.vad = load_silero_vad()  # small (2 MB), CPU, one per stream because it keeps state
        self.pend = np.zeros(0, dtype="float32")  # not yet run through the VAD
        self.utt = []  # audio of the current utterance (with a short lead-in)
        self.lead = np.zeros(0, dtype="float32")
        self.u, self.speaking, self.speech_s, self.quiet_s = 0, False, 0.0, 0.0
        self.since_partial, self.partial_busy = 0.0, False
        self.spec = None  # {"u", "n", "text"|None, "gpu_ms"}
        self.ended_at = None
        self.t = 0.0  # seconds of audio heard
        self.prev = None  # the last finished utterance: {"audio", "t" (when it ended), "text" (once sent)}
        self.ctx = None  # the previous utterance, when this one started within `context` seconds of it

    # ------------------------------------------------------------------------------------------- audio in
    def push(self, pcm: bytes):
        a = np.frombuffer(pcm, dtype=np.int16).astype("float32") / 32768.0
        self.pend = np.concatenate([self.pend, a])
        while len(self.pend) >= FRAME:
            f, self.pend = self.pend[:FRAME], self.pend[FRAME:]
            self._frame(f)

    def _frame(self, f):
        torch = self.L.torch
        with torch.inference_mode():
            p = float(self.vad(torch.from_numpy(f), SR))
        dt = FRAME / SR
        self.t += dt
        if not self.speaking:
            self.lead = np.concatenate([self.lead, f])[-int(0.25 * SR):]
            if p >= self.c["vad_on"]:
                self.speaking, self.utt, self.speech_s, self.quiet_s = True, [self.lead.copy()], 0.0, 0.0
                pv = self.prev
                self.ctx = pv if pv is not None and self.c["context"] and self.t - pv["t"] <= self.c["context"] else None
                self.since_partial, self.spec = 0.0, None
            return
        self.utt.append(f)
        if p >= self.c["vad_off"]:
            self.speech_s += dt
            self.since_partial += dt
            if self.quiet_s:
                self.quiet_s, self.spec = 0.0, None  # they talked again: drop the speculative final
            if self.since_partial >= self.c["partial_every"] and not self.partial_busy:
                self._partial()
            return
        self.quiet_s += dt
        if self.speech_s < self.c["min_speech"]:
            if self.quiet_s >= self.c["end_silence"]:
                self.speaking = False  # a click or a breath, not speech
            return
        if self.spec is None and self.quiet_s >= self.c["spec_after"]:
            self._speculate()
        if self.quiet_s >= self.c["end_silence"]:
            self._finish(time.time() - (self.quiet_s - self.c["end_silence"]))

    def _audio(self, window=None):
        a = np.concatenate(self.utt) if self.utt else np.zeros(0, dtype="float32")
        return a[-int((window or 29.5) * SR):]

    # --------------------------------------------------------------------------------------- partials
    def _partial(self):
        loop, u = asyncio.get_running_loop(), self.u
        self.since_partial, self.partial_busy = 0.0, True
        sent = time.time()
        a = self._audio(self.c["window"])

        def done(text, gpu_ms, batch, err):
            self.partial_busy = False
            if text is not None and u == self.u and self.speaking and text and not JUNK.match(text):
                self.cb({"type": "partial", "u": u, "text": text, "gpu_ms": gpu_ms, "batch": batch,
                         "audio_s": round(len(a) / SR, 2), "lag_ms": int((time.time() - sent) * 1000)})
        self.L.submit(2, a, self.lang, loop, done, stale=lambda: u != self.u)

    # ------------------------------------------------------------------------------------------ finals
    def _final_audio(self):
        a = self._audio()
        if self.ctx is None:
            return a, None
        return np.concatenate([self.ctx["audio"], a])[-int(39 * SR):], self.ctx

    def _speculate(self):
        loop, u = asyncio.get_running_loop(), self.u
        spec = self.spec = {"u": u, "n": len(self.utt), "text": None}
        a, spec["ctx"] = self._final_audio()

        def done(text, gpu_ms, batch, err):
            if text is None:
                return
            spec.update(text=text, gpu_ms=gpu_ms, audio_s=round(len(a) / SR, 2), err=err is not None)
            if spec.get("waiting"):
                self._emit(spec, spec["waiting"])
        self.L.submit(1, a, self.lang, loop, done, stale=lambda: self.spec is not spec and not spec.get("waiting"))

    def _finish(self, end_t):
        spec = self.spec
        self.speaking = False
        self.u += 1
        if self.c["context"]:
            self.prev = {"audio": self._audio()[-int(CONTEXT_AUDIO_S * SR):], "t": self.t, "text": None}
            if spec is not None:
                spec["prev"] = self.prev
        if spec is None:  # forced end before any quiet: decode now, first in line
            self._speculate_now(end_t)
            return
        if spec["text"] is None:
            spec["waiting"] = end_t
        else:
            self._emit(spec, end_t)

    def _speculate_now(self, end_t):
        loop = asyncio.get_running_loop()
        a, ctx = self._final_audio()
        spec = {"u": self.u - 1, "text": None, "waiting": end_t, "ctx": ctx, "prev": self.prev}

        def done(text, gpu_ms, batch, err):
            spec.update(text=text, gpu_ms=gpu_ms, audio_s=round(len(a) / SR, 2), err=err is not None)
            self._emit(spec, end_t)
        self.L.submit(0, a, self.lang, loop, done)

    def _emit(self, spec, end_t):
        if spec.get("sent"):
            return
        spec["sent"] = True
        text = "" if JUNK.match(spec["text"] or "") else spec["text"]
        ctx = spec.get("ctx")
        if ctx is not None and text:
            full = text
            text = strip_context(full, ctx.get("text") or "")
            if ctx.get("text") is None:  # previous final not back yet (should not happen: finals decode in order)
                text = full
        if spec.get("prev") is not None:  # what this piece's own audio said, for the next piece's context
            spec["prev"]["text"] = text
        self.cb({"type": "final", "u": spec["u"], "text": text, "gpu_ms": spec.get("gpu_ms", 0),
                 "audio_s": spec.get("audio_s", 0), "lag_ms": int((time.time() - end_t) * 1000),
                 **({"err": True} if spec.get("err") else {})})

    async def end(self):
        """Force a final now (push-to-talk released)."""
        if self.speaking and self.speech_s >= self.c["min_speech"]:
            self.spec = None
            self._finish(time.time())
        else:
            self.speaking = False


# ---------------------------------------------------------------------------------------------- serve
async def serve(port=8765, model="omni", **tune):
    import json
    from urllib.parse import parse_qs, urlparse

    import websockets
    L = Listener(model, **tune)

    async def handler(ws):
        q = parse_qs(urlparse(ws.request.path).query)
        out = asyncio.Queue()
        s = L.stream(q.get("lang", ["ar"])[0], on_event=out.put_nowait)

        async def sender():
            while True:
                await ws.send(json.dumps(await out.get(), ensure_ascii=False))
        tx = asyncio.create_task(sender())
        try:
            async for m in ws:
                if isinstance(m, bytes):
                    s.push(m)
                else:
                    c = json.loads(m)
                    if c.get("type") == "end":
                        await s.end()
                    elif c.get("type") == "stats":  # card-wide numbers, for measuring
                        t = L.torch.cuda
                        out.put_nowait({"type": "stats", "gpu_busy_s": round(L.busy_s, 2), "decodes": L.decodes,
                                        "gpu_mem_peak_gb": round(t.max_memory_allocated() / 2**30, 2),
                                        "gpu_mem_now_gb": round(t.memory_allocated() / 2**30, 2)})
        finally:
            tx.cancel()

    async with websockets.serve(handler, "127.0.0.1", port, max_size=None):
        print(f"listening on ws://127.0.0.1:{port}/ws", flush=True)
        await asyncio.Future()


if __name__ == "__main__":
    import sys

    def arg(name, cast=str, default=None):
        return cast(sys.argv[sys.argv.index(name) + 1]) if name in sys.argv else default
    if len(sys.argv) > 1 and sys.argv[1] == "serve":
        tune = {k: v for k, v in (("end_silence", arg("--end-silence", float)), ("spec_after", arg("--spec-after", float)),
                                  ("partial_every", arg("--partial-every", float)), ("window", arg("--window", float)),
                                  ("max_batch", arg("--max-batch", int)), ("context", arg("--context", float)),
                                  ("preset", arg("--preset", str))) if v is not None}
        if "--batch-all" in sys.argv:
            tune["batch_all"] = True
        asyncio.run(serve(arg("--port", int, 8765), arg("--model", str, "omni"), **tune))
