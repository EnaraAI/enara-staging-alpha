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
- (7 Dec, live on lms-test) workers=2: two decode processes on the card, each with its own model copy and its own GPU thread;
  this process keeps the VAD and the queue, and whichever decode process is free takes the next job (finals first). With the
  chunked_lean setting and the fast greedy loop (direct=True, fast=True) one L40S held 6 students this way (final p95 1.48 s,
  WER 34.7 %, no lost sentence ends; scale test round 4 on claude/lms-stt-scale); one process holds 3.
  The service's setting is listen.json (load_settings): procs 2 or 1 (the rollback: 1 process, 3 students per card).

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
# Language check in English lessons (owner GO, 12 Dec 2026, STT_LANG_FIX_PLAN): the English pool used to force language "en", so a
# student speaking Egyptian Arabic in an English lesson got English text they never said (Whisper translates or invents when forced),
# and the tutor answered that. With the lesson's `detect` on (the LMS switch ourListenLangDetect adds &detect=1 to the socket),
# every decode of an English lesson first reads Whisper's own language guess (the encoder pass the decode needs anyway, plus one
# decoder step) for two languages only, Arabic and English, and decodes each piece with that language named explicitly:
#   ar : Arabic's share of p(ar) + p(en) is at least LID_AR_SHARE: Arabic, in Arabic script (Whisper, language "ar"; no prompt)
#   en : otherwise: English as before, with the lesson prompt
# Whisper is never left to pick a language itself (12 Dec, owner's test at 12:06 PM: Egyptian speech in an English lesson came out
# as Nordic-looking gibberish when Whisper chose freely among its ~99 languages; Egyptian is often guessed as another language, so
# only ar against en counts, and Arabic wins ties from a 0.3 share). Audio shorter than LID_MIN_S stays on "en" (too short to
# tell; today's behaviour). Off (no &detect=1): exactly today's decode.
LID_AR_SHARE = 0.3
LID_MIN_S = 0.6


def lid_route(p_en, p_ar, seconds, ar_share=LID_AR_SHARE, min_s=LID_MIN_S):
    """The language for one piece of an English lesson, "ar" or "en" only, from Whisper's probabilities of <|en|> and <|ar|>
    (whatever other language it liked best does not count)."""
    if seconds < min_s:
        return "en"
    tot = p_en + p_ar
    if tot <= 0:
        return "en"
    return "ar" if p_ar / tot >= ar_share else "en"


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
    "today": dict(partial_every=0.8, window=12.0, context=0.0, chunk_min=0.0, chunk_pause=0.2, chunk_max=0.0),
    "fewer_partials": dict(partial_every=1.6, window=6.0, context=1.0, chunk_min=0.0, chunk_pause=0.2, chunk_max=0.0),
    "finals_only": dict(partial_every=1e9, window=6.0, context=1.0, chunk_min=0.0, chunk_pause=0.2, chunk_max=0.0),
    # long speech in committed pieces (6 Dec, late): no decode covers more than about chunk_max + 3 s
    "chunked": dict(partial_every=1.6, window=6.0, context=1.0, chunk_min=5.0, chunk_pause=0.2, chunk_max=8.0),
    # chunked, with finals put first in the queue (6 Dec, late; best of the CPU close sim on a shared card): partials on the
    # last 4 s, at most 6 s of partial audio per batch, and no new partial batch for 0.05 s after spec_after when a student pauses
    "chunked_lean": dict(partial_every=1.6, window=4.0, context=1.0, chunk_min=5.0, chunk_pause=0.2, chunk_max=8.0,
                         hold=0.05, partial_batch_s=6.0),
    # chunked_lean with the voice-detector fix (7 Dec): 0.6 s kept before the detected speech start, and the detector's memory
    # reset after each final. Ramp audio, real detector, 20 students: sentence starts cut 13 -> 0, speech never decoded 37.9 -> 7.4 s
    # (claude/lms-stt-scale stt/vad_cover.py). Whisper English pool with it: 0 lost sentence ends up to 30 students per L40S.
    "chunked_lean_v2": dict(partial_every=1.6, window=4.0, context=1.0, chunk_min=5.0, chunk_pause=0.2, chunk_max=8.0,
                            hold=0.05, partial_batch_s=6.0, lead=0.6, vad_reset=True),
    # the same for Omnilingual (7 Dec, owner GO): a 0.3 s lead-in (with 0.6 s its long Egyptian finals took 1.69 s at p95). Ramp
    # audio, real detector, 20 students: sentence starts cut 13 -> 0, speech never decoded 37.9 -> 14.5 s. Card (2 processes, L40S,
    # strict rules): 5 students pass (final p95 1.28 s, 0 lost sentence ends, WER 25.2 % normalised against 35.9 % before),
    # 6 do not (p95 1.73 s); so 5 per card with it (listen.json per_card).
    "chunked_lean_v2_omni": dict(partial_every=1.6, window=4.0, context=1.0, chunk_min=5.0, chunk_pause=0.2, chunk_max=8.0,
                                 hold=0.05, partial_batch_s=6.0, lead=0.3, vad_reset=True),
}
# Queue settings any preset may add (6 Dec, late; off when missing):
#   hold          : when a student pauses, no new partial starts for this many seconds, so their final's decode (due 0.12 s
#                   later) does not wait behind a batch of partials (a decode cannot be stopped once started)
#   partial_batch_s: a batch of partials holds at most this many seconds of audio in all (bounds that wait too)
#   commit_prio   : queue place of a piece committed inside long speech (finals 1, partials 2): behind finals
QUEUE_DEFAULTS = dict(hold=0.0, partial_batch_s=0.0, commit_prio=1.5)
# Voice-detector settings any preset may add (7 Dec, lost sentence starts/ends; off when missing):
#   lead      : seconds of audio kept before the detector's speech start (default 0.25)
#   vad_reset : reset the detector's memory after each final (the next sentence starts from a clean state)
VAD_DEFAULTS = dict(lead=0.25, vad_reset=False)
CONTEXT_AUDIO_S = 8.0
TAIL_CONTEXT_S = 2.5  # a tail with less speech than this is decoded with the piece before it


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
                 context=0.0, chunk_min=0.0, chunk_pause=0.2, chunk_max=0.0, preset=None, hold=None, partial_batch_s=None,
                 direct=False, fast=False, workers=1):
        if preset:  # a named setting wins over the single arguments
            p = PRESETS[preset]
            partial_every, window, context = p["partial_every"], p["window"], p["context"]
            chunk_min, chunk_pause, chunk_max = p["chunk_min"], p["chunk_pause"], p["chunk_max"]
        queue = {**QUEUE_DEFAULTS, **{k: v for k, v in (PRESETS[preset] if preset else {}).items() if k in QUEUE_DEFAULTS},
                 **{k: v for k, v in (("hold", hold), ("partial_batch_s", partial_batch_s)) if v is not None}}
        # batch_all (cost work, 6 Dec): every waiting job of every stream and language goes to the GPU in one batch (finals first),
        # up to max_batch; window is how much recent speech a partial decodes.
        import torch
        self.torch, self.device, self.kind = torch, device, "omni" if model.startswith("omni") else "whisper"
        self.workers = int(workers or 1) if self.kind == "omni" else 1
        if self.workers > 1:  # (7 Dec) N decode processes, each its own model copy and GPU thread; this process only routes
            partial_every = partial_every or 0.8
        elif self.kind == "omni":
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
                        min_speech=min_speech, vad_on=vad_on, vad_off=vad_off, context=context,
                        chunk_min=chunk_min, chunk_pause=chunk_pause, chunk_max=chunk_max, **queue,
                        **{**VAD_DEFAULTS, **{k: v for k, v in (PRESETS[preset] if preset else {}).items()
                                              if k in VAD_DEFAULTS or k in ("vad_on", "vad_off")}})
        self.preset = preset or "custom"
        self.max_batch, self.batch_all = max_batch, batch_all
        # direct (7 Dec, scale test): Omnilingual decodes in memory on the one GPU worker thread (no wav files, no fairseq2 data
        # pipeline threads, no cuda.empty_cache after every batch); the same model call and the same greedy decode.
        self.direct = bool(direct) and self.kind == "omni"
        self.fast = bool(fast) and self.direct  # fast greedy decode loop (7 Dec, round 2), see _greedy
        self.q, self.seq, self.cv = [], itertools.count(), threading.Condition()
        self.busy_s = 0.0  # GPU wall time spent decoding, all streams
        self.decodes = 0
        self.hold_until = 0.0  # no new partial batch before this time (see "hold")
        self.procs = []  # decode processes (workers > 1)
        if self.workers > 1:
            kw = dict(model=model, device=device, direct=direct, fast=fast)
            self.procs = [DecodeProc(kw) for _ in range(self.workers)]
            for p in self.procs:  # each loads its model and warms up (both load at the same time)
                p.wait_ready()
            for p in self.procs:  # one routing thread per process: whichever is free takes the next job (finals first)
                threading.Thread(target=self._worker, args=(p.decode,), daemon=True).start()
            return
        threading.Thread(target=self._worker, daemon=True).start()
        self.decode([np.zeros(SR, dtype="float32")], "ar")  # first call compiles kernels
        self.decode([np.zeros(SR, dtype="float32")] * 3, "ar")

    # ---------------------------------------------------------------------------------------------- GPU
    def decode(self, audios, lang):
        if self.kind == "omni":
            return self._omni(audios, lang)
        return self.decode_detail(audios, lang)["texts"]

    @staticmethod
    def whisper_job(lang):
        """A Whisper job's (language, lesson prompt, detect): the stream's lang is "en", ("en", prompt) or ("en", prompt, True)."""
        if isinstance(lang, list):
            lang = lang[0]
        if isinstance(lang, tuple):
            lang, prompt, detect = (tuple(lang) + (None, False))[:3]
            return lang, prompt, bool(detect)
        return lang, None, False

    def _prompt_ids(self, prompt):
        cache = self.__dict__.setdefault("_prompts", {})
        if prompt not in cache:
            cache[prompt] = self.proc.get_prompt_ids(prompt, return_tensors="pt").to(self.device)
        return cache[prompt]

    def _whisper_kw(self, lang, prompt, longest):
        # stops runaway repeats; Arabic (and speech of an unforced language) takes more tokens per second than English
        en = lang == "en"
        kw = {"task": "transcribe", "max_new_tokens": int(min(220 if en else 300, 16 + (14 if en else 24) * longest))}
        if lang in ("ar", "en"):
            kw["language"] = lang
        if prompt:  # Whisper's initial prompt: the lesson's key terms make those spellings likelier
            kw["prompt_ids"] = self._prompt_ids(prompt)
        return kw

    def _whisper_text(self, ids, prompt):
        out = [t.strip() for t in self.proc.batch_decode(ids, skip_special_tokens=True)]
        if prompt:  # some versions return the prompt in front of the text
            out = [t[len(prompt):].strip() if t.startswith(prompt) else t for t in out]
        return out

    def lang_probs(self, enc):
        """Whisper's language guess from the encoder output: one decoder step from <|startoftranscript|>; [(p_en, p_ar)] per row,
        each a probability over all of Whisper's languages."""
        torch, gc = self.torch, self.model.generation_config
        if not hasattr(self, "_lang_ids"):
            ids = list(gc.lang_to_id.values())
            self._lang_ids = (torch.tensor(ids, device=self.device), ids.index(gc.lang_to_id["<|en|>"]),
                              ids.index(gc.lang_to_id["<|ar|>"]))
        lang_ids, i_en, i_ar = self._lang_ids
        start = torch.full((enc.shape[0], 1), gc.decoder_start_token_id, dtype=torch.long, device=self.device)
        logits = self.model(encoder_outputs=(enc,), decoder_input_ids=start).logits[:, -1]
        p = logits.index_select(-1, lang_ids).float().softmax(-1)
        return [(float(r[i_en]), float(r[i_ar])) for r in p.cpu()]

    def decode_detail(self, audios, lang, force=None):
        """Whisper decode with what was decided: {"texts", "routes", "probs", "lid_ms"}. force ("en" or "ar") decodes every
        row that way after the language check (measuring only). If the language check itself fails, the batch is decoded as today
        (English forced) and "lid_error" is set, so a fault in the check never costs the student their words."""
        torch = self.torch
        lang, prompt, detect = self.whisper_job(lang)
        feats = self.proc(audios, sampling_rate=SR, return_tensors="pt").input_features.to(self.device, torch.float16)
        secs = [len(a) / SR for a in audios]
        if detect and lang == "en":
            try:
                return self._decode_lid(feats, secs, prompt, force)
            except Exception as e:  # noqa: BLE001  (today's decode below)
                self.lid_errors = getattr(self, "lid_errors", 0) + 1
                if self.lid_errors <= 3:
                    print(f"LID_ERROR {type(e).__name__}: {str(e)[:200]}", flush=True)
                err = type(e).__name__
        else:
            err = None
        with torch.inference_mode():
            ids = self.model.generate(feats, **self._whisper_kw(lang, prompt, max(secs)))
        out = {"texts": self._whisper_text(ids, prompt), "routes": [lang or "none"] * len(audios), "probs": None, "lid_ms": 0}
        if err:
            out["lid_error"] = err
        return out

    def _decode_lid(self, feats, secs, prompt, force=None):
        from transformers.modeling_outputs import BaseModelOutput
        torch = self.torch
        t = time.time()
        with torch.inference_mode():
            enc = self.model.get_encoder()(feats).last_hidden_state  # the encoder pass the decode needs anyway
            probs = self.lang_probs(enc)
        lid_ms = (time.time() - t) * 1000
        routes = [force or lid_route(pe, pa, s) for (pe, pa), s in zip(probs, secs)]
        texts = [""] * len(secs)
        for route in ("en", "ar"):  # always a named language: Whisper never picks one itself
            rows = [i for i, r in enumerate(routes) if r == route]
            if not rows:
                continue
            p = prompt if route == "en" else None  # the English lesson terms would pull Arabic speech toward English
            kw = self._whisper_kw(route, p, max(secs[i] for i in rows))
            sel = torch.tensor(rows, device=self.device)
            with torch.inference_mode():
                try:  # reuse the encoder's output: no second encoder pass
                    ids = self.model.generate(encoder_outputs=BaseModelOutput(last_hidden_state=enc.index_select(0, sel)), **kw)
                except Exception:  # noqa: BLE001  a transformers version without that path: encode again
                    ids = self.model.generate(feats.index_select(0, sel), **kw)
            for i, txt in zip(rows, self._whisper_text(ids, p)):
                texts[i] = txt
        return {"texts": texts, "routes": routes, "probs": probs, "lid_ms": round(lid_ms, 1)}

    def _omni(self, audios, lang):
        if getattr(self, "direct", False):
            return self._omni_direct(audios, lang)
        return self._omni_files(audios, lang)

    def _omni_direct(self, audios, lang):
        torch = self.torch
        from omnilingual_asr.datasets.utils.audio import postprocess_waveform
        codes = [omni_lang(x) for x in lang] if isinstance(lang, list) else [omni_lang(lang)] * len(audios)
        if not all(codes):
            codes = [None] * len(audios)
        with torch.inference_mode():
            items = []
            for a, c in zip(audios, codes):
                w = torch.from_numpy(np.ascontiguousarray(a[-39 * SR:], dtype=np.float32))
                if len(w) < SR // 10:  # too short for the encoder: pad as silence
                    w = torch.nn.functional.pad(w, (0, SR // 10 - len(w)))
                items.append((postprocess_waveform(w, True, self.pipe.dtype, None, 0, 0), c))
            batch = self.pipe._create_batch_simple(items)
            if getattr(self, "fast", False):
                out = self._greedy(batch, max(len(a) for a in audios) / SR)
            else:
                out = self.pipe._apply_model_wav2vec2llama(batch)
        return [(t or "").strip() for t in out]

    def _greedy(self, batch, audio_s):
        """Omnilingual's own decode with beam 1 (the pipeline's setting), without its beam bookkeeping (greedy_tokens)."""
        gen = self.pipe.beam_search_generator
        ctx, ctx_lens, _ = gen.model(batch, return_decoder_inputs=True)
        rows = greedy_tokens(self.torch, gen.model, gen, ctx[0], list(ctx_lens[0]), audio_s)
        return [self.pipe.token_decoder(r) for r in rows]

    def _omni_files(self, audios, lang):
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

    def _worker(self, decode=None):
        decode = decode or self.decode
        while True:
            with self.cv:
                while True:
                    while not self.q:
                        self.cv.wait()
                    wait = self.hold_until - time.time()
                    if self.q[0][0] >= 2 and wait > 0:  # only partials waiting and a student just paused: their final first
                        self.cv.wait(timeout=wait)
                        continue
                    break
                prio, _, job = heapq.heappop(self.q)
                jobs = [job]
                cap, tot = self.cfg["partial_batch_s"] * SR, len(job["audio"])
                if self.batch_all:  # everything waiting, finals first (the heap order), each with its own language
                    rest = []  # partials over the batch's partial-audio cap wait for the next batch
                    tot = tot if prio >= 2 else 0  # the cap counts partial audio only
                    while self.q and len(jobs) < self.max_batch:
                        item = heapq.heappop(self.q)
                        if item[0] >= 2 and cap and tot and tot + len(item[2]["audio"]) > cap:
                            rest.append(item)
                            continue
                        jobs.append(item[2])
                        tot += len(item[2]["audio"]) if item[0] >= 2 else 0
                    for item in rest:
                        heapq.heappush(self.q, item)
                elif prio == 2:  # batch every waiting partial that has the same language
                    rest = []
                    while self.q:
                        item = heapq.heappop(self.q)
                        if (item[0] == 2 and item[2]["lang"] == job["lang"] and len(jobs) < self.max_batch
                                and (not cap or tot + len(item[2]["audio"]) <= cap)):
                            jobs.append(item[2])
                            tot += len(item[2]["audio"])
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
                texts = decode([j["audio"] for j in jobs], langs if self.batch_all else jobs[0]["lang"])
                err = None
            except ProcessGone as e:  # this decode process died: its batch is reported as failed (not handed to the other
                # process: audio that crashed one could crash both), and this routing thread ends; the other process goes on
                for j in jobs:
                    j["loop"].call_soon_threadsafe(j["done"], "", 0, len(jobs), e)
                return
            except Exception as e:  # never kill the worker; report on the stream
                texts, err = [""] * len(jobs), e
            ms = (time.time() - t) * 1000
            self.busy_s += ms / 1000
            self.decodes += 1
            for j, txt in zip(jobs, texts):
                j["loop"].call_soon_threadsafe(j["done"], txt, int(ms), len(jobs), err)

    def hold_partials(self, seconds):
        with self.cv:
            self.hold_until = max(self.hold_until, time.time() + seconds)

    def submit(self, prio, audio, lang, loop, done, stale=None):
        with self.cv:
            heapq.heappush(self.q, (prio, next(self.seq), {"audio": audio, "lang": lang, "loop": loop, "done": done,
                                                           "stale": stale, "prio": prio}))
            self.cv.notify()

    def stream(self, lang="ar", on_event=None, prompt=None, detect=False):
        """lang: "ar" (Egyptian), "msa"/"fusha", "en", "" (no hint), or an Omnilingual code such as "arz_Arab".
        detect (Whisper, English lessons): check each piece's language first (see lid_route)."""
        return Stream(self, lang, on_event, prompt, detect)

    def procs_alive(self):
        """Decode processes still serving (workers > 1); 1 when this process decodes itself."""
        return sum(1 for p in self.procs if p.alive) if self.procs else 1

    def proc_stats(self):
        return [{"decodes": p.decodes, "alive": p.alive} for p in self.procs]


def greedy_tokens(torch, model, gen, ctx, ctx_lens, audio_s):
    """The fast greedy loop (7 Dec, scale test round 2): Omnilingual's decode with beam 1 (the pipeline's setting), without its
    beam bookkeeping: the same model calls and the same chosen tokens, but no copy of the whole KV cache every token
    (state_bag.reorder), a KV buffer sized to this batch instead of 8192 steps, and a GPU->CPU stop check every 8 tokens instead
    of every token. ctx: the decoder context inputs [B, S, D] and each row's length. Returns each row's tokens (no pad/bos/eos)."""
    from fairseq2.nn import BatchLayout, IncrementalStateBag
    B, dev, dt = ctx.size(0), ctx.device, ctx.dtype
    T = min(int(model.max_generation_length), int(max(ctx_lens)) + 48 + int(30 * audio_s))
    dec = torch.zeros([B, T, model.model_dim], device=dev, dtype=dt)
    dec[:, :ctx.size(1)] = ctx
    clen = torch.tensor(ctx_lens, device=dev)
    out = torch.full((B, T), gen.pad_idx, dtype=torch.int, device=dev)
    bag = IncrementalStateBag(max_num_steps=T)
    m = int(min(ctx_lens)) - 1
    model.llama_decoder(seqs=dec[:, :m], seqs_layout=BatchLayout.of(dec[:, :m], [m] * B), state_bag=bag)
    bag.increment_step_nr(m)
    eos = torch.zeros(B, dtype=torch.bool, device=dev)
    t = m
    while True:
        x = dec[:, t:t + 1]
        h = model.llama_decoder(seqs=x, seqs_layout=BatchLayout.of(x, [1] * B), state_bag=bag)
        bag.increment_step_nr(1)
        tok = model.final_proj(h).squeeze(1).argmax(-1).int()
        tok = torch.where(eos, torch.full_like(tok, gen.eos_idx), tok)  # ended rows stay ended
        waiting = t < clen - 1  # rows whose own context is longer: no token yet
        tok = torch.where(waiting, torch.full_like(tok, gen.pad_idx), tok)
        out[:, t] = tok
        eos = tok == gen.eos_idx
        emb = model.embed_text(tok.unsqueeze(1), dtype=dt).to(dt).squeeze(1)
        dec[:, t + 1] = torch.where(waiting.unsqueeze(1), dec[:, t + 1], emb)
        if t % 250 == 0 and t > m:  # the library's runaway-repeat stop (compression ratio)
            cw = gen.config.compression_window
            cpu = out[:, max(0, t - cw):t].cpu().numpy()
            r = torch.tensor([gen.compression_ratio(np.array_str(cpu[i]).replace("\n", "")) for i in range(B)], device=dev)
            eos = eos | ((r > gen.config.compression_threshold) & (t > clen + cw))
        t += 1
        if t >= T - 4 or ((t - m) % 8 == 0 and bool(eos.all())):
            break
    valid = (out != gen.pad_idx) & (out != gen.bos_idx) & (out != gen.eos_idx)
    return [out[i][valid[i]].to(torch.int64) for i in range(B)]


# ------------------------------------------------------------------------------------------- decode processes
class ProcessGone(Exception):
    """A decode process exited (its socket closed)."""


class DecodeProc:
    """One decode process (workers > 1): `python listen.py decode-worker <fd>`, its own model copy and GPU thread, talking to
    its routing thread over a private socket pair (the same Connection as multiprocessing's Pipe). A plain child process, so it
    does not re-import whatever started this one (Modal's container entrypoint)."""
    cmd = None  # tests swap in a fake decode process: [python, script]; the fd is appended
    READY_S = 900  # model load and warm-up

    def __init__(self, kw):
        import json
        import os
        import socket
        import subprocess
        import sys
        from multiprocessing.connection import Connection
        mine, theirs = socket.socketpair()
        cmd = list(self.cmd or [sys.executable, os.path.abspath(__file__), "decode-worker"]) + [str(theirs.fileno())]
        env = dict(os.environ, ENARA_LISTEN_WORKER_KW=json.dumps(kw))
        self.p = subprocess.Popen(cmd, pass_fds=[theirs.fileno()], env=env)
        theirs.close()
        self.conn = Connection(mine.detach())
        self.alive, self.decodes, self.lock = False, 0, threading.Lock()
        import atexit
        atexit.register(self.stop)

    def wait_ready(self, timeout=None):
        t_end = time.time() + (timeout or self.READY_S)
        while not self.conn.poll(1.0):
            if self.p.poll() is not None:
                raise RuntimeError(f"decode process exited while loading (code {self.p.returncode})")
            if time.time() > t_end:
                self.stop()
                raise RuntimeError("decode process not ready in time")
        try:
            msg = self.conn.recv()
        except (EOFError, OSError):
            self.p.wait(timeout=10)
            raise RuntimeError(f"decode process exited while loading (code {self.p.returncode})")
        if msg != "ready":
            raise RuntimeError(f"decode process did not start: {str(msg)[:300]}")
        self.alive = True

    def decode(self, audios, lang):
        with self.lock:
            try:
                self.conn.send((audios, lang))
                kind, val = self.conn.recv()
            except (EOFError, OSError) as e:
                self.alive = False
                raise ProcessGone(str(e)) from e
        if kind == "err":
            raise RuntimeError(val)
        self.decodes += 1
        return val

    def stop(self):
        self.alive = False
        try:
            if self.p.poll() is None:
                self.p.terminate()
        except Exception:
            pass


def serve_decodes(conn, decode):
    """The decode process's loop: decode what the routing thread sends, until it closes the socket."""
    while True:
        try:
            audios, lang = conn.recv()
        except (EOFError, OSError):
            return
        try:
            conn.send(("ok", decode(audios, lang)))
        except Exception as e:
            conn.send(("err", f"{type(e).__name__}: {e}"))


def _decode_worker_main(fd):
    """Entry of a decode process: load the model (one process, its own GPU thread), say ready, serve."""
    import json
    import os
    from multiprocessing.connection import Connection
    conn = Connection(int(fd))
    try:
        L = Listener(**json.loads(os.environ["ENARA_LISTEN_WORKER_KW"]))
    except Exception as e:
        conn.send(f"load failed: {type(e).__name__}: {e}")
        raise
    conn.send("ready")
    serve_decodes(conn, L.decode)


# ------------------------------------------------------------------------------------------- deploy settings
SETTINGS_DEFAULT = dict(procs=1, preset="fewer_partials", decode="files", per_card=None)  # the service before listen.json (6 Dec)
STUDENTS_PER_PROC = 3  # measured: one decode process holds 3 live students on an L40S (7 Dec)
DECODES = {"files": dict(direct=False, fast=False), "fast": dict(direct=True, fast=True)}


def load_settings(path=None, env=None):
    """The service's settings: listen.json next to this file (or `path`), then ENARA_LISTEN_PROCS / _PRESET / _DECODE from the
    environment (a deploy by hand, or the values baked into the image). Raises ValueError on a setting that cannot run."""
    import json
    import os
    env = os.environ if env is None else env
    s = dict(SETTINGS_DEFAULT)
    path = path or os.path.join(os.path.dirname(os.path.abspath(__file__)), "listen.json")
    if os.path.exists(path):
        with open(path) as f:
            s.update({k: v for k, v in json.load(f).items() if k in SETTINGS_DEFAULT})
    for k, name in (("procs", "ENARA_LISTEN_PROCS"), ("preset", "ENARA_LISTEN_PRESET"), ("decode", "ENARA_LISTEN_DECODE")):
        if (env.get(name) or "").strip():
            s[k] = env[name].strip()
    try:
        s["procs"] = int(s["procs"])
    except (TypeError, ValueError):
        raise ValueError(f"procs must be 1 or 2, not {s['procs']!r}")
    if s["procs"] not in (1, 2):
        raise ValueError(f"procs must be 1 or 2, not {s['procs']}")
    if s["preset"] not in PRESETS:
        raise ValueError(f"unknown preset {s['preset']!r} (known: {', '.join(PRESETS)})")
    if s["decode"] not in DECODES:
        raise ValueError(f"unknown decode {s['decode']!r} (known: {', '.join(DECODES)})")
    # per_card in listen.json lowers the seats per card (7 Dec: chunked_lean_v2_omni decodes 0.3 s more audio per sentence, so 2
    # processes hold 5, not 6); never more than STUDENTS_PER_PROC per process, so the rollback to 1 process still gives 3.
    most = STUDENTS_PER_PROC * s["procs"]
    try:
        s["per_card"] = min(most, int(s["per_card"])) if s.get("per_card") not in (None, "") else most
    except (TypeError, ValueError):
        raise ValueError(f"per_card must be a whole number, not {s['per_card']!r}")
    if s["per_card"] < 1:
        raise ValueError("per_card must be at least 1")
    s["en"] = en_settings(path, env)
    return s


# The English lessons' pool (owner, 7 Dec 2026: listening by lesson language). Whisper large-v3-turbo with chunked_lean_v2 on an L4,
# 20 students per card (scale test: final p95 0.77 s, English WER 3.1 % normalised, 0 lost sentence ends; 2.6 EGP per student-hour).
# listen.json "en": {"on", "model", "gpu", "per_card", "preset", "max_cards"}; ENARA_LISTEN_EN=off (a deploy by hand) leaves it out.
# The LMS sends English lessons here only with its own switch (ourListenEn) on; with the pool off they go to Omnilingual as before.
EN_DEFAULT = dict(on=False, model="turbo", gpu="L4", per_card=20, preset="chunked_lean_v2", max_cards=2)
EN_GPUS = ("L4", "L40S")


def en_settings(path=None, env=None):
    import json
    import os
    env = os.environ if env is None else env
    e = dict(EN_DEFAULT)
    path = path or os.path.join(os.path.dirname(os.path.abspath(__file__)), "listen.json")
    if os.path.exists(path):
        with open(path) as f:
            e.update({k: v for k, v in (json.load(f).get("en") or {}).items() if k in EN_DEFAULT})
    flag = (env.get("ENARA_LISTEN_EN") or "").strip().lower()
    if flag in ("off", "0", "false"):
        e["on"] = False
    elif flag in ("on", "1", "true"):
        e["on"] = True
    if e["model"] not in MODELS:
        raise ValueError(f"en.model must be one of {', '.join(MODELS)}, not {e['model']!r}")
    if e["gpu"] not in EN_GPUS:
        raise ValueError(f"en.gpu must be one of {', '.join(EN_GPUS)}, not {e['gpu']!r}")
    if e["preset"] not in PRESETS:
        raise ValueError(f"unknown en.preset {e['preset']!r}")
    try:
        e["per_card"], e["max_cards"] = int(e["per_card"]), int(e["max_cards"])
    except (TypeError, ValueError):
        raise ValueError("en.per_card and en.max_cards must be whole numbers")
    if not (1 <= e["per_card"] <= 40) or not (1 <= e["max_cards"] <= 4):
        raise ValueError("en.per_card must be 1-40 and en.max_cards 1-4")
    e["on"] = bool(e["on"])
    return e


class Stream:
    """One lesson's audio. An utterance (speech up to a pause of END_SILENCE) is sent as one final.
    Long speech is decoded in committed pieces (chunk_min/chunk_pause/chunk_max): at an internal pause once at least chunk_min
    seconds are waiting, or at the first dip after chunk_max, so a decode never covers more than about chunk_max + 3 s, and the
    final only waits for the last piece (the tail). A short tail is decoded with the piece before it as context (only the new
    words are kept); so is a short utterance that starts within `context` seconds of the previous final."""

    def __init__(self, L, lang, on_event, prompt=None, detect=False):
        self.L, self.lang, self.cb = L, lang, on_event or (lambda e: None)
        whisper = getattr(L, "kind", "") == "whisper"
        prompt = " ".join(str(prompt).split())[:400] if prompt and whisper else None
        if whisper and detect and lang == "en":  # an English lesson that checks each piece's language (lid_route)
            self.lang = (lang, prompt, True)
        elif prompt:  # jobs of one lesson carry its prompt; batches only join equal ones
            self.lang = (lang, prompt)
        self.c = L.cfg
        make_vad = getattr(L, "make_vad", None)
        if make_vad is None:
            from silero_vad import load_silero_vad
            make_vad = load_silero_vad
        self.vad = make_vad()  # small (2 MB), CPU, one per stream because it keeps state
        self.pend = np.zeros(0, dtype="float32")  # not yet run through the VAD
        self.utt = []  # audio not yet committed to a piece (with a short lead-in at the start of an utterance)
        self.lead = np.zeros(0, dtype="float32")
        self.u, self.speaking, self.speech_s, self.quiet_s = 0, False, 0.0, 0.0
        self.unc_speech_s = 0.0  # speech in the uncommitted audio
        self.since_partial, self.partial_busy = 0.0, False
        self.spec = None  # speculative decode of the tail: a piece
        self.cur = None  # the utterance being heard: {"u", "pieces", "tail", "end_t", "sent"}
        self.t = 0.0  # seconds of audio heard
        self.prev = None  # the last piece of the last finished utterance, for context: {"piece", "t"}
        self.ctx_prev = None  # that piece, when this utterance started within `context` seconds of it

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
        c = self.c
        if not self.speaking:
            self.lead = np.concatenate([self.lead, f])[-int(c.get("lead", 0.25) * SR):]
            if p >= c["vad_on"]:
                self.speaking, self.utt, self.speech_s, self.quiet_s = True, [self.lead.copy()], 0.0, 0.0
                self.unc_speech_s = 0.0
                pv = self.prev
                self.ctx_prev = pv["piece"] if pv is not None and c["context"] and self.t - pv["t"] <= c["context"] else None
                self.cur = {"u": self.u, "pieces": [], "tail": None, "end_t": None, "sent": False}
                self.since_partial, self.spec = 0.0, None
            return
        self.utt.append(f)
        if p >= c["vad_off"]:
            if self.quiet_s:  # they talked again
                spec = self.spec
                if spec is not None and spec["alone"] and self.quiet_s >= c["chunk_pause"]:
                    self._promote(spec)  # a pause inside long speech: the decode already running becomes a committed piece
                self.quiet_s, self.spec = 0.0, None  # otherwise drop the speculative final
            self.speech_s += dt
            self.unc_speech_s += dt
            self.since_partial += dt
            unc_s = self._unc_s()
            if c["chunk_max"] and unc_s >= c["chunk_max"] + 3.0:  # no dip at all for a long time: commit anyway
                self._commit()
            elif c["chunk_max"] and unc_s >= c["chunk_max"] and p < c["vad_on"]:  # the first soft dip after chunk_max
                self._commit()
            elif self.since_partial >= c["partial_every"] and not self.partial_busy:
                self._partial()
            return
        self.quiet_s += dt
        if self.speech_s < c["min_speech"]:
            if self.quiet_s >= c["end_silence"]:
                self.speaking = False  # a click or a breath, not speech
            return
        if self.quiet_s <= dt + 1e-9 and self.spec is None and self.unc_speech_s >= c["min_speech"] and c.get("hold"):
            hold = getattr(self.L, "hold_partials", None)  # a final is due in spec_after: no new partial batch before it
            if hold is not None:
                hold(c["spec_after"] + c["hold"])
        if self.spec is None and self.quiet_s >= c["spec_after"] and self.unc_speech_s >= c["min_speech"]:
            # Long speech before this pause (not counting the pause): the decode stands alone and, if they go on talking after a
            # pause of chunk_pause or more, it is kept as a committed piece. Otherwise it is only the final's early start.
            # (Before 6 Dec, late: the pause itself counted toward chunk_min, and a sentence of about 5 s was decoded twice:
            # the final's early decode was dropped at chunk_pause and the same audio committed again, on the final's path.)
            unc_before = self._unc_s() - self.quiet_s
            self._speculate(alone=bool(c["chunk_min"]) and unc_before >= c["chunk_min"])
        if self.quiet_s >= c["end_silence"]:
            self._finish(time.time() - (self.quiet_s - c["end_silence"]))

    def _unc_s(self):
        return sum(len(x) for x in self.utt) / SR

    def _audio(self, window=None):
        a = np.concatenate(self.utt) if self.utt else np.zeros(0, dtype="float32")
        return a[-int((window or 29.5) * SR):]

    # --------------------------------------------------------------------------------------- partials
    def _partial(self):
        loop, u = asyncio.get_running_loop(), self.u
        self.since_partial, self.partial_busy = 0.0, True
        sent = time.time()
        a = self._audio(self.c["window"])
        cur = self.cur

        def done(text, gpu_ms, batch, err):
            self.partial_busy = False
            if text is not None and u == self.u and self.speaking and text and not JUNK.match(text):
                before = " ".join(p["text"] for p in cur["pieces"] if p["text"])  # committed pieces come first on screen
                self.cb({"type": "partial", "u": u, "text": (before + " " + text).strip(), "gpu_ms": gpu_ms, "batch": batch,
                         "audio_s": round(len(a) / SR, 2), "lag_ms": int((time.time() - sent) * 1000)})
        self.L.submit(2, a, self.lang, loop, done, stale=lambda: u != self.u)

    # ------------------------------------------------------------------------------------------ pieces
    def _piece(self, ctx=None):
        """A piece of the current utterance from the uncommitted audio; a short one gets the piece before it as context."""
        own = self._audio()
        a = own if ctx is None else np.concatenate([ctx["own_audio"], own])[-int(39 * SR):]
        return {"own_audio": own[-int(CONTEXT_AUDIO_S * SR):], "audio": a, "ctx": ctx, "text": None, "own": None,
                "gpu_ms": 0, "err": False, "audio_s": round(len(a) / SR, 2), "alone": ctx is None, "n": len(self.utt)}

    def _tail_ctx(self):
        cur = self.cur
        if cur["pieces"]:  # inside a long utterance: a short tail is decoded with the last committed piece
            return cur["pieces"][-1] if self.unc_speech_s < TAIL_CONTEXT_S else None
        return self.ctx_prev  # a short utterance right after the previous final (fix 1)

    def _submit(self, prio, piece, stale=None):
        loop, cur = asyncio.get_running_loop(), self.cur

        def done(text, gpu_ms, batch, err):
            if text is None:  # skipped as stale
                return
            piece.update(text="" if JUNK.match(text or "") else (text or ""), gpu_ms=gpu_ms, err=err is not None)
            self._try_emit(cur)
        self.L.submit(prio, piece["audio"], self.lang, loop, done, stale=stale)

    def _commit(self):
        cur = self.cur
        piece = self._piece()  # long enough to stand alone: no context
        cur["pieces"].append(piece)
        self.utt, self.unc_speech_s, self.spec, self.since_partial = [], 0.0, None, 0.0
        self._submit(self.c.get("commit_prio", 1.5), piece)  # behind other students' finals, ahead of partials

    def _promote(self, spec):
        """They talked again after a pause inside long speech: the early decode of the audio up to the pause is kept as a piece."""
        spec["kept"] = True
        self.cur["pieces"].append(spec)
        self.utt = self.utt[spec["n"]:]  # the pause after the decoded audio (and this frame) start the next piece
        self.unc_speech_s, self.since_partial = 0.0, 0.0

    def _speculate(self, alone=False):
        spec = self.spec = self._piece(None if alone else self._tail_ctx())
        spec["alone"], spec["n"] = alone, len(self.utt)
        cur = self.cur
        self._submit(1, spec, stale=lambda: not spec.get("kept") and self.spec is not spec and cur["tail"] is not spec)

    def _finish(self, end_t):
        cur = self.cur
        if self.c.get("vad_reset") and hasattr(self.vad, "reset_states"):
            self.vad.reset_states()
        self.speaking = False
        self.u += 1
        cur["end_t"] = end_t
        if self.unc_speech_s >= self.c["min_speech"]:  # speech after the last commit: the tail
            tail = self.spec
            if tail is None:  # forced end before any quiet: decode now, first in line
                tail = self._piece(self._tail_ctx())
                cur["tail"] = tail
                self._submit(0, tail)
            else:
                cur["tail"] = tail
        last = cur["tail"] or (cur["pieces"][-1] if cur["pieces"] else None)
        if self.c["context"] and last is not None:
            self.prev = {"piece": last, "t": self.t}
        self.spec = None
        self._try_emit(cur)

    @staticmethod
    def _own_text(piece):
        """What this piece's own audio said: its decode, minus the context piece's words when it had one."""
        if piece["own"] is None:
            text, ctx = piece["text"] or "", piece["ctx"]
            if ctx is not None and text:
                text = strip_context(text, ctx["own"]) if ctx["own"] is not None else text
            piece["own"] = text
        return piece["own"]

    def _try_emit(self, cur):
        if cur is None or cur["sent"] or cur["end_t"] is None:
            return
        parts = cur["pieces"] + ([cur["tail"]] if cur["tail"] is not None else [])
        if any(p["text"] is None for p in parts):
            return  # a piece is still being decoded
        cur["sent"] = True
        for p in parts:
            if p["ctx"] is not None and p["ctx"]["own"] is None and p["ctx"]["text"] is not None:
                self._own_text(p["ctx"])
        text = " ".join(t for t in (self._own_text(p) for p in parts) if t).strip()
        ev = {"type": "final", "u": cur["u"], "text": text, "gpu_ms": sum(p["gpu_ms"] for p in parts),
              "audio_s": round(sum(p["audio_s"] for p in parts), 2), "lag_ms": int((time.time() - cur["end_t"]) * 1000)}
        if len(parts) > 1:
            ev["pieces"] = len(parts)
        if any(p["err"] for p in parts):
            ev["err"] = True
        self.cb(ev)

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
    if len(sys.argv) > 2 and sys.argv[1] == "decode-worker":  # started by DecodeProc
        _decode_worker_main(sys.argv[2])
    elif len(sys.argv) > 1 and sys.argv[1] == "serve":
        tune = {k: v for k, v in (("end_silence", arg("--end-silence", float)), ("spec_after", arg("--spec-after", float)),
                                  ("partial_every", arg("--partial-every", float)), ("window", arg("--window", float)),
                                  ("max_batch", arg("--max-batch", int)), ("context", arg("--context", float)), ("chunk_min", arg("--chunk-min", float)),
                                  ("chunk_max", arg("--chunk-max", float)), ("chunk_pause", arg("--chunk-pause", float)),
                                  ("preset", arg("--preset", str))) if v is not None}
        if "--batch-all" in sys.argv:
            tune["batch_all"] = True
        if "--direct" in sys.argv:
            tune["direct"] = True
        if arg("--workers", int):
            tune["workers"] = arg("--workers", int)
        if "--fast" in sys.argv:
            tune["direct"] = tune["fast"] = True
        asyncio.run(serve(arg("--port", int, 8765), arg("--model", str, "omni"), **tune))
