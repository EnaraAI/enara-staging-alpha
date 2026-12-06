"""enara-voice cost test (PLAN_COST_50EGP, voice track): can one card speak for 8+ lessons at once in our voice?

Separate ephemeral test apps ("enara-voice-cost-<gpu>", modal run); the live app "enara-voice" is never touched.
One GPU container per card type. In order:
  1. merge: our LoRA (config "lora", "lora_strength", the same checkpoint the live app loads) is folded into the VoxCPM2
     weights once (W + alpha/r * B @ A: the same math the live app runs per layer at every step).
  2. before: the live path (VoxCPM at the live commit, one sentence at a time, the LoRA loaded the live way) speaks the
     quality set; its own venv, then it exits and frees the card.
  3. after: the batched engine (nano-vllm-voxcpm: many sentences from different lessons in one forward pass, paged KV
     cache) loads the merged weights and speaks the same set; 3 before/after samples go to a modal.Dict at once (the
     workflow's "samples" job picks them up while the ramp runs).
  4. ramp: 2, 4, 8, 12 simulated lessons for `secs` each, in the same container (no network in the numbers). Each lesson:
     a real tutor reply (2-3 sentences, fusha / Egyptian / English, a mood each), one sentence at a time like the LMS's
     per-lesson queue (the next is asked when the one before is made), played back in real time; then the student speaks
     (2.5-5 s), end of speech (0.8 s), the tutor's LLM (1.5 s); again. A level that clearly fails ends early; the ramp
     stops at the first failing level or at the card-time cap (the spend cap).
     Pass: first audio p95 < 1 s (from the request, queue included), RTF p95 < 1, playback stalls in <= 2% of sentences,
     no errors.
  5. quality: Whisper large-v3-turbo character error rate and WavLM speaker similarity to our reference clip, before vs
     after, on the same sentences.
Run: modal run deploy/modal/enara-voice/costtest.py::main --gpu L4 --tag x --out out
"""
import json
import os
import time
from pathlib import Path

import modal

VOX_SHA = "300e4260b509066151d623dc9c0aa922cf82232b"  # the live app's VoxCPM commit (deploy/modal/enara-voice/app.py)
VOX_REV = "7936080b41163874f38610f46f438e2c0757f9fd"  # openbmb/VoxCPM2 weights, as live
NANO_SHA = "b839543f66a2d3f46550d551da266d9efbe612ac"  # a710128/nanovllm-voxcpm main, 12 Nov 2026 (v2.0.5 + 2 fixes)
FA_WHL = ("https://github.com/Dao-AILab/flash-attention/releases/download/v2.8.3/"
          "flash_attn-2.8.3+cu12torch2.8cxx11abiTRUE-cp311-cp311-linux_x86_64.whl")
APP = os.environ.get("COST_APP", "enara-voice-cost")
LORA = "e1_s1400"
LORA_STRENGTH = 1.0
PRICE_H = {"L4": 0.80, "A10": 1.10, "L40S": 1.95}  # Modal list, GPU only (the bill is read by the workflow)


def _dl():
    from huggingface_hub import snapshot_download
    snapshot_download("openbmb/VoxCPM2", revision=VOX_REV, local_dir="/opt/voxcpm2")
    for r in ("openai/whisper-large-v3-turbo", "microsoft/wavlm-base-plus-sv"):
        snapshot_download(r, cache_dir="/opt/hf/hub",
                          allow_patterns=["*.json", "*.txt", "*.bin" if "wavlm" in r else "*.safetensors"])


image = (
    modal.Image.debian_slim(python_version="3.11")
    .apt_install("git", "ffmpeg", "libsndfile1", "build-essential")
    .run_commands(f"python3 -m venv /opt/vox && /opt/vox/bin/pip install -q git+https://github.com/OpenBMB/VoxCPM@{VOX_SHA}")
    .pip_install("torch==2.8.0", "torchaudio==2.8.0", "torchcodec==0.7.0", "numpy==2.1.3", "soxr==0.5.0.post1",
                 "soundfile==0.13.1", "safetensors==0.6.2", "transformers==4.57.1", "huggingface_hub==0.36.0",
                 "hf_transfer==0.1.8", "librosa==0.11.0")
    .pip_install(FA_WHL)
    .pip_install(f"nano-vllm-voxcpm @ git+https://github.com/a710128/nanovllm-voxcpm@{NANO_SHA}")
    .env({"HF_HUB_ENABLE_HF_TRANSFER": "1", "PYTHONUNBUFFERED": "1", "HF_HOME": "/opt/hf",
          "TOKENIZERS_PARALLELISM": "false"})
    .run_function(_dl)
)
app = modal.App(APP, image=image)
work = modal.Volume.from_name("avatar-hybrid-work")
voicevol = modal.Volume.from_name("enara-voice")
board = modal.Dict.from_name("enara-voice-cost-board", create_if_missing=True)

PREFIX = {"neutral": "", "calm": "(calm, slow and clear teaching tone)", "gentle": "(gentle, soft and kind tone)",
          "happy": "(happy, warm and praising tone)", "curious": "(curious, interested questioning tone)",
          "excited": "(excited, energetic and enthusiastic tone)"}

# quality set: (id, lang, gender, mood, text, spoken reference). Fusha fully diacritised and numbers as words (as the
# LMS sends it), Egyptian and English as written.
QSET = [
    ("fusha1", "ar", "m", "happy", "أَحْسَنْتَ! إِجَابَتُكَ صَحِيحَةٌ تَمَامًا، وَالْآنَ لِنَنْتَقِلْ إِلَى السُّؤَالِ التَّالِي.", None),
    ("fusha2", "ar", "f", "calm", "الْمُعَادَلَةُ التَّرْبِيعِيَّةُ هِيَ مُعَادَلَةٌ مِنَ الدَّرَجَةِ الثَّانِيَةِ، أَيْ أَنَّ أَعْلَى أُسٍّ فِيهَا هُوَ اثْنَانِ.", None),
    ("fusha3", "ar", "m", "calm", "يَتَكَوَّنُ الْمَاءُ مِنْ ذَرَّتَيْنِ مِنَ الْهِيدْرُوجِينِ وَذَرَّةٍ وَاحِدَةٍ مِنَ الْأُكْسِجِينِ.", None),
    ("fusha4", "ar", "f", "curious", "هَلْ تَسْتَطِيعُ أَنْ تُخْبِرَنِي لِمَاذَا تَسْقُطُ الْأَشْيَاءُ إِلَى الْأَرْضِ؟", None),
    ("egy1", "ar", "m", "gentle", "مش مشكلة خالص، كلنا بنغلط. يلا نجرب تاني سوا.", None),
    ("egy2", "ar", "f", "happy", "برافو عليك يا بطل! إجابتك صح مية في المية.", None),
    ("egy3", "ar", "m", "curious", "إيه رأيك نلعب لعبة صغيرة قبل ما نكمل الدرس؟", None),
    ("egy4", "ar", "f", "calm", "استنى بس، خلينا نفكر فيها واحدة واحدة.", None),
    ("en1", "en", "f", "happy", "Great job! Your answer is exactly right. Now let's move on to the next question.", None),
    ("en2", "en", "m", "calm", "A fraction tells us how many equal parts of a whole we are talking about.", None),
    ("en3", "en", "f", "curious", "What do you think will happen if we double the number on the bottom?", None),
    ("en4", "en", "m", "gentle", "That's okay, mistakes help us learn. Let's try it one more time together.", None),
]
SAMPLES = ("fusha1", "egy1", "en1")  # the 3 the owner listens to

BEFORE_W = r"""
# the live path: VoxCPM at the live commit, LoRA loaded as the live app loads it, one sentence at a time
import json, sys, time
import numpy as np, soundfile as sf
from voxcpm import VoxCPM
items, lora, outd = json.loads(sys.argv[1]), sys.argv[2], sys.argv[3]
t = time.time()
m = VoxCPM.from_pretrained("/opt/voxcpm2", load_denoiser=False, optimize=False, lora_weights_path=lora)
sr = m.tts_model.sample_rate
print("BEFORE_READY", round(time.time() - t, 1), "s sr", sr, flush=True)
for it in items:
    t0, first, ch = time.perf_counter(), None, []
    for c in m.generate_streaming(text=it["prompt"], reference_wav_path=it["ref"], cfg_value=2.0, inference_timesteps=10):
        first = first or time.perf_counter() - t0
        ch.append(np.asarray(c, dtype=np.float32).reshape(-1))
    y = np.concatenate(ch)
    sf.write(f"{outd}/{it['id']}.wav", y, sr)
    print("BEFORE_ITEM", json.dumps({"id": it["id"], "first_ms": round(first * 1000), "gen_s": round(time.perf_counter() - t0, 2),
                                     "audio_s": round(len(y) / sr, 2)}), flush=True)
"""


def _pct(v, p):
    a = sorted(x for x in v if x is not None)
    return round(a[min(len(a) - 1, int(len(a) * p))], 3) if a else None


def _replies() -> list:
    """tutor-length replies from the voice bake-off sentences (as the earlier card tests: fusha, Egyptian, English, mixed)"""
    S = json.loads(Path("/work/voice/ft/eval_sentences.json").read_text())
    by = {x["sid"]: x for x in S["base"]}
    plan = [("f01 f04 f06", "calm"), ("e01 e03 e10", "happy"), ("n01 n05 n06", "calm"), ("m01 m03 m05", "neutral"),
            ("e02 e04 e08", "gentle"), ("n03 n07", "happy"), ("f05 f08 f09", "calm"), ("n04 n08", "curious"),
            ("f10 f12 f13", "neutral"), ("e05 e07 e09", "curious"), ("m02 m04 n10", "excited"), ("f11 f15 f07", "gentle")]
    return [[{"text": by[i]["text"], "lang": "en" if by[i]["set"] == "en" else "ar", "mood": mo} for i in ids.split()]
            for ids, mo in plan]


def _ref(lang, g):
    return f"/work/voice/refs/{'en' if lang == 'en' else 'ar'}_{g if g in ('m', 'f') else 'm'}_calm.wav"


def _merge(dst: str) -> dict:
    """VoxCPM2 weights + our LoRA folded in (W += strength * alpha/r * B @ A), written as a model dir nano-vllm loads."""
    import torch
    from safetensors.torch import load_file, save_file
    t = time.time()
    src = Path("/opt/voxcpm2")
    lp = Path(f"/voice/lora/{LORA}")
    raw = json.loads((lp / "lora_config.json").read_text())
    cfg = raw.get("lora_config", raw)
    r, alpha = int(cfg["r"]), float(cfg["alpha"])
    sd = load_file(str(src / "model.safetensors"))
    lw = load_file(str(lp / "lora_weights.safetensors"))
    pre = ("base_model.model.", "model.", "module.")
    n = 0
    for k in [k for k in lw if k.endswith(".lora_A")]:
        base = k[: -len(".lora_A")]
        while base.startswith(pre):
            for p in pre:
                base = base[len(p):] if base.startswith(p) else base
        wk = base + ".weight"
        if wk not in sd:
            raise KeyError(f"LoRA target not in the weights: {wk}")
        A = lw[k].float().cuda()
        B = lw[k[: -len(".lora_A")] + ".lora_B"].float().cuda()
        W = sd[wk]
        sd[wk] = (W.float().cuda() + (LORA_STRENGTH * alpha / r) * (B @ A)).to(W.dtype).cpu().contiguous()
        n += 1
    unused = [k for k in lw if not (k.endswith(".lora_A") or k.endswith(".lora_B"))]
    d = Path(dst)
    d.mkdir(parents=True, exist_ok=True)
    save_file(sd, str(d / "model.safetensors"), metadata={"format": "pt"})
    for f in src.iterdir():
        if f.name != "model.safetensors" and not (d / f.name).exists():
            (d / f.name).symlink_to(f)
    info = {"lora": LORA, "strength": LORA_STRENGTH, "r": r, "alpha": alpha, "modules": n,
            "lora_keys": len(lw), "unused_keys": unused[:5], "targets": {k: cfg.get(k) for k in cfg if "target" in k or "enable" in k},
            "dtype": str(next(iter(sd.values())).dtype), "merge_s": round(time.time() - t, 1)}
    del sd, lw
    torch.cuda.empty_cache()
    return info


def _norm(s: str, lang: str) -> str:
    import re
    import unicodedata
    s = unicodedata.normalize("NFKC", s)
    s = re.sub(r"[ً-ْٰـ]", "", s)  # diacritics, tatweel
    s = re.sub("[أإآٱ]", "ا", s).replace("ة", "ه").replace("ى", "ي")
    s = re.sub(r"[^\w\s]", " ", s.lower())
    return " ".join(s.split())


def _cer(ref: str, hyp: str) -> float:
    a, b = ref.replace(" ", ""), hyp.replace(" ", "")
    prev = list(range(len(b) + 1))
    for i, ca in enumerate(a, 1):
        cur = [i]
        for j, cb in enumerate(b, 1):
            cur.append(min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (ca != cb)))
        prev = cur
    return round(prev[-1] / max(1, len(a)), 4)


def _quality(dirs: dict) -> dict:
    """Whisper CER and WavLM speaker similarity (to our reference clip), per version, same sentences."""
    import librosa
    import numpy as np
    import torch
    from transformers import AutoFeatureExtractor, WavLMForXVector, pipeline
    asr = pipeline("automatic-speech-recognition", model="openai/whisper-large-v3-turbo", torch_dtype=torch.float16,
                   device="cuda:0")
    fe = AutoFeatureExtractor.from_pretrained("microsoft/wavlm-base-plus-sv")
    sv = WavLMForXVector.from_pretrained("microsoft/wavlm-base-plus-sv").cuda().eval()

    def emb(y):
        x = fe([y], sampling_rate=16000, return_tensors="pt", padding=True)
        with torch.no_grad():
            e = sv(**{k: v.cuda() for k, v in x.items()}).embeddings
        return torch.nn.functional.normalize(e, dim=-1)[0]
    refs = {}
    out = {}
    for ver, d in dirs.items():
        rows = []
        for (qid, lang, g, mood, text, spoken) in QSET:
            p = Path(d) / f"{qid}.wav"
            if not p.exists():
                rows.append({"id": qid, "missing": True})
                continue
            y, _ = librosa.load(str(p), sr=16000)
            hyp = asr({"array": y, "sampling_rate": 16000},
                      generate_kwargs={"language": "arabic" if lang == "ar" else "english", "task": "transcribe"})["text"]
            key = (lang, g)
            if key not in refs:
                refs[key] = emb(librosa.load(_ref(lang, g), sr=16000)[0])
            rows.append({"id": qid, "cer": _cer(_norm(spoken or text, lang), _norm(hyp, lang)),
                         "sim": round(float(emb(y) @ refs[key]), 4), "audio_s": round(len(y) / 16000, 2), "hyp": hyp})
        ok = [x for x in rows if "cer" in x]
        grp = {}
        for pfx in ("fusha", "egy", "en"):
            gg = [x for x in ok if x["id"].startswith(pfx)]
            grp[pfx] = {"cer": round(sum(x["cer"] for x in gg) / max(1, len(gg)), 4),
                        "sim": round(sum(x["sim"] for x in gg) / max(1, len(gg)), 4)}
        out[ver] = {"cer_mean": round(sum(x["cer"] for x in ok) / max(1, len(ok)), 4),
                    "sim_mean": round(sum(x["sim"] for x in ok) / max(1, len(ok)), 4), "by_set": grp, "rows": rows}
    return out


@app.function(gpu="L4", cpu=4, memory=32768, timeout=2400, retries=0,
              volumes={"/work": work.read_only(), "/voice": voicevol.read_only()})
def card(gpu: str, levels: str = "2,4,8,12", secs: float = 180.0, max_card_s: float = 1500.0, tag: str = "run",
         max_seqs: int = 16, mem_util: float = 0.7) -> dict:
    import asyncio
    import io
    import random
    import subprocess
    import threading

    import numpy as np
    import soundfile as sf

    T0 = time.time()
    res = {"gpu": gpu, "tag": tag, "levels": [], "price_h": PRICE_H.get(gpu)}

    def note(k, v):
        res[k] = v
        print("COST_" + k.upper(), json.dumps(v, ensure_ascii=False)[:1500], flush=True)
        try:
            board[f"{tag}:{k}"] = {"v": v, "at": time.time()}
        except Exception:  # noqa: BLE001
            pass

    def smi():
        return [float(x) for x in subprocess.run(
            ["nvidia-smi", "--query-gpu=utilization.gpu,memory.used,memory.total", "--format=csv,noheader,nounits"],
            capture_output=True, text=True).stdout.strip().split(",")]

    note("gpu_name", subprocess.run(["nvidia-smi", "--query-gpu=name", "--format=csv,noheader"], capture_output=True,
                                    text=True).stdout.strip())
    # 1. merge
    note("merge", _merge("/tmp/merged"))

    # 2. before (the live path)
    Path("/tmp/before").mkdir(exist_ok=True)
    Path("/tmp/after").mkdir(exist_ok=True)
    Path("/tmp/before_w.py").write_text(BEFORE_W)
    items = [{"id": q[0], "prompt": PREFIX[q[3]] + q[4], "ref": _ref(q[1], q[2])} for q in QSET]
    t = time.time()
    p = subprocess.run(["/opt/vox/bin/python", "/tmp/before_w.py", json.dumps(items, ensure_ascii=False),
                        f"/voice/lora/{LORA}", "/tmp/before"], capture_output=True, text=True, timeout=900)
    bl = [ln for ln in p.stdout.splitlines() if ln.startswith("BEFORE_")]
    note("before", {"rc": p.returncode, "s": round(time.time() - t, 1), "lines": bl[:14],
                    "err": p.stderr.strip().splitlines()[-6:] if p.returncode else []})

    async def run():
        from nanovllm_voxcpm import VoxCPM
        import soxr
        t = time.time()
        pool = VoxCPM.from_pretrained(model="/tmp/merged", devices=[0], max_num_seqs=max_seqs, max_num_batched_tokens=8192,
                                      max_model_len=4096, gpu_memory_utilization=mem_util, enforce_eager=False)
        await pool.wait_for_ready()
        info = await pool.get_model_info()
        SR = int(info.sample_rate if hasattr(info, "sample_rate") else info["sample_rate"])
        ESR = int(info.encoder_sample_rate if hasattr(info, "encoder_sample_rate") else info["encoder_sample_rate"])
        lat = {}
        import librosa
        for lang in ("ar", "en"):
            for g in ("m", "f"):
                y, _ = librosa.load(_ref(lang, g), sr=ESR, mono=True)
                y = np.pad(y, (0, (-len(y)) % 2560))  # right-pad to a whole patch, as the live path does
                b = io.BytesIO()
                sf.write(b, y, ESR, format="WAV", subtype="FLOAT")
                lat[(lang, g)] = await pool.encode_latents(b.getvalue(), "wav")
        note("engine", {"boot_s": round(time.time() - t, 1), "sr": SR, "enc_sr": ESR, "gpu": smi()})

        async def speak(prompt, lang, g, keep=False, max_s=30.0):
            t0 = time.perf_counter()
            rs = soxr.ResampleStream(SR, 16000, 1, dtype="float32", quality="HQ")  # the server's per-chunk work
            arr, made, ch = [], 0, []
            agen = pool.generate(target_text=prompt, ref_audio_latents=lat[(lang, g)], cfg_value=2.0)
            try:
                async for c in agen:
                    now = time.perf_counter() - t0
                    c = np.asarray(c, dtype=np.float32).reshape(-1)
                    rs.resample_chunk(c)
                    arr.append((now, made / SR))
                    made += len(c)
                    if keep:
                        ch.append(c)
                    if made > max_s * SR:
                        break
            finally:
                await agen.aclose()
            return {"t": time.perf_counter() - t0, "arr": arr, "audio_s": made / SR, "wav": np.concatenate(ch) if ch else None}

        # 3. after: the same set, all at once (also a first batch check)
        t = time.time()
        outs = await asyncio.gather(*(speak(PREFIX[q[3]] + q[4], q[1], q[2], keep=True) for q in QSET))
        for q, o in zip(QSET, outs):
            sf.write(f"/tmp/after/{q[0]}.wav", o["wav"], SR)
        note("after", {"s": round(time.time() - t, 1), "items": [{"id": q[0], "first_ms": round(o["arr"][0][0] * 1000),
                       "gen_s": round(o["t"], 2), "audio_s": round(o["audio_s"], 2)} for q, o in zip(QSET, outs)]})
        smp = {}
        for sid in SAMPLES:
            for ver in ("before", "after"):
                pth = Path(f"/tmp/{ver}/{sid}.wav")
                if pth.exists():
                    y, _ = librosa.load(str(pth), sr=24000)
                    b = io.BytesIO()
                    sf.write(b, y, 24000, format="WAV", subtype="PCM_16")
                    smp[f"{sid}_{ver}.wav"] = b.getvalue()
        try:
            board[f"{tag}:samples"] = smp
        except Exception as e:  # noqa: BLE001
            print("samples board", repr(e)[:200], flush=True)
        res["samples"] = smp

        # 4. ramp
        replies = _replies()
        inflight = {"now": 0, "max": 0}

        async def lesson(idx, n, end, out):
            rnd = random.Random(idx * 7 + n)
            await asyncio.sleep(rnd.uniform(0, min(8.0, 1.0 * n)))
            g = "f" if idx % 2 else "m"
            k = 0
            while time.time() < end["at"]:
                rep = replies[(k + idx * 5) % len(replies)]
                play_end = time.time()
                for j, s in enumerate(rep):
                    t_send = time.time()
                    inflight["now"] += 1
                    inflight["max"] = max(inflight["max"], inflight["now"])
                    try:
                        o = await speak(PREFIX.get(s["mood"], "") + s["text"], s["lang"], g)
                        ok = bool(o["arr"])
                    except Exception as e:  # noqa: BLE001
                        o, ok = {"why": repr(e)[:200]}, False
                    finally:
                        inflight["now"] -= 1
                    if not ok:
                        out.append({"ok": False, "why": o.get("why", "no audio"), "lesson": idx})
                        continue
                    first = o["arr"][0][0]
                    start = max(play_end, t_send + first)
                    stall = 0.0
                    for (a, cum) in o["arr"]:
                        need = start + cum + stall
                        if t_send + a > need:
                            stall += t_send + a - need
                    play_end = start + o["audio_s"] + stall
                    out.append({"ok": True, "lesson": idx, "first_of_reply": j == 0, "lang": s["lang"],
                                "first_ms": round(first * 1000, 1), "gen_s": round(o["t"], 3),
                                "audio_s": round(o["audio_s"], 3), "rtf": round(o["t"] / max(1e-3, o["audio_s"]), 3),
                                "stall_ms": round(stall * 1000, 1), "chars": len(s["text"])})
                if play_end > time.time():
                    await asyncio.sleep(play_end - time.time())  # the student listens
                await asyncio.sleep(rnd.uniform(2.5, 5.0) + 0.8 + 1.5)  # speaks, end of speech, the tutor's LLM
                k += 1

        async def level(n):
            out, samples, stop = [], [], threading.Event()

            def sample():
                while not stop.is_set():
                    try:
                        samples.append(smi())
                    except Exception:  # noqa: BLE001
                        pass
                    stop.wait(1.0)
            threading.Thread(target=sample, daemon=True).start()
            t = time.time()
            end = {"at": t + secs, "early": None}
            inflight["max"] = 0

            async def watch():
                while time.time() < end["at"]:
                    await asyncio.sleep(15)
                    ok = [x for x in out if x["ok"]]
                    fa = [x["first_ms"] for x in ok]
                    why = [w for w, bad in (("first audio p95 > 2 s", len(fa) >= 12 and _pct(fa, .95) > 2000),
                                            ("rtf p95 > 1.3", len(ok) >= 12 and _pct([x["rtf"] for x in ok], .95) > 1.3),
                                            ("stalls > 20%", len(ok) >= 12 and sum(x["stall_ms"] > 50 for x in ok) > .2 * len(ok)),
                                            ("errors", len(out) - len(ok) >= 3)) if bad]
                    if why and time.time() - t >= 60:
                        end["early"], end["at"] = why, time.time()
                        print(f"COST_EARLY level {n} clearly fails at {time.time() - t:.0f} s: {why}", flush=True)
            wt = asyncio.create_task(watch())
            await asyncio.gather(*(lesson(i, n, end, out) for i in range(n)))
            wt.cancel()
            stop.set()
            ok = [x for x in out if x["ok"]]
            errs = len(out) - len(ok)
            fa, rtf = [x["first_ms"] for x in ok], [x["rtf"] for x in ok]
            stalled = sum(x["stall_ms"] > 50 for x in ok)
            wall = time.time() - t
            summ = {"n": n, "wall_s": round(wall, 1), "ended_early": end["early"], "sentences": len(out), "errors": errs,
                    "first_audio_ms": {"p50": _pct(fa, .5), "p95": _pct(fa, .95), "max": _pct(fa, 1.0)},
                    "first_audio_reply_start_ms_p95": _pct([x["first_ms"] for x in ok if x["first_of_reply"]], .95),
                    "rtf": {"p50": _pct(rtf, .5), "p95": _pct(rtf, .95), "max": _pct(rtf, 1.0)},
                    "stalled_sentences": stalled, "stall_ms": {"p95": _pct([x["stall_ms"] for x in ok], .95),
                                                               "max": _pct([x["stall_ms"] for x in ok], 1.0)},
                    "tutor_audio_s": round(sum(x["audio_s"] for x in ok), 1),
                    "tutor_talk_share": round(sum(x["audio_s"] for x in ok) / max(1.0, wall * n), 3),
                    "max_concurrent_sentences": inflight["max"],
                    "gpu_util": {"mean": round(sum(s[0] for s in samples) / max(1, len(samples)), 1),
                                 "max": max((s[0] for s in samples), default=None)},
                    "gpu_mem_mb": {"max": max((s[1] for s in samples), default=None),
                                   "total": samples[0][2] if samples else None}}
            summ["pass"] = bool(ok and errs == 0 and summ["first_audio_ms"]["p95"] < 1000 and summ["rtf"]["p95"] < 1.0
                                and stalled <= 0.02 * len(ok))
            return summ, out

        for n in [int(x) for x in levels.split(",") if x.strip()]:
            if time.time() - T0 + secs + 150 > max_card_s:
                note("stopped", f"card-time cap before level {n}")
                break
            summ, out = await level(n)
            res["levels"].append(summ)
            res.setdefault("raw", {})[str(n)] = out
            note(f"level{n}", summ)
            if not summ["pass"]:
                note("stopped", f"level {n} fails")
                break
        await pool.stop()

    asyncio.run(run())
    # 5. quality (the engine is stopped: the card is free)
    try:
        q = _quality({"before": "/tmp/before", "after": "/tmp/after"})
        note("quality", {v: {k: q[v][k] for k in ("cer_mean", "sim_mean", "by_set")} for v in q})
        res["quality_rows"] = {v: q[v]["rows"] for v in q}
    except Exception as e:  # noqa: BLE001
        note("quality_error", repr(e)[:300])
    wavs = {}
    for ver in ("before", "after"):
        for f in Path(f"/tmp/{ver}").glob("*.wav"):
            wavs[f"{ver}/{f.name}"] = f.read_bytes()
    res["wavs"] = wavs
    res["card_s"] = round(time.time() - T0, 1)
    res["gpu_cost_usd"] = round(res["card_s"] / 3600 * PRICE_H.get(gpu, 2.0), 3)
    note("done", {"card_s": res["card_s"], "gpu_cost_usd": res["gpu_cost_usd"]})
    return res


@app.local_entrypoint()
def build():
    """the image only (no GPU): built once before the card jobs"""
    print("COST_IMAGE ready", flush=True)


@app.local_entrypoint()
def main(gpu: str = "L4", out: str = "out", levels: str = "2,4,8,12", secs: float = 180.0, max_card_s: float = 1500.0,
         tag: str = "run", max_seqs: int = 16, mem_util: float = 0.7):
    t = time.time()
    fn = card.with_options(gpu=gpu, timeout=int(max_card_s) + 300,
                           volumes={"/work": work.read_only(), "/voice": voicevol.read_only()})
    r = fn.remote(gpu, levels, secs, max_card_s, tag, max_seqs, mem_util)
    o = Path(out)
    o.mkdir(parents=True, exist_ok=True)
    for k, b in (r.pop("wavs", {}) or {}).items():
        (o / k).parent.mkdir(parents=True, exist_ok=True)
        (o / k).write_bytes(b)
    for k, b in (r.pop("samples", {}) or {}).items():
        (o / "samples").mkdir(exist_ok=True)
        (o / "samples" / k).write_bytes(b)
    for n, rows in (r.pop("raw", {}) or {}).items():
        (o / f"level{n}.json").write_text(json.dumps(rows, ensure_ascii=False, indent=1))
    (o / "result.json").write_text(json.dumps(r, ensure_ascii=False, indent=1))
    print("COST_RESULT", json.dumps({k: v for k, v in r.items() if k != "quality_rows"}, ensure_ascii=False)[:6000], flush=True)
    print("COST_WALL", round(time.time() - t, 1), "s", flush=True)


@app.local_entrypoint()
def samples(tag: str = "run", out: str = "out", wait_s: float = 2400.0):
    """the 3 before/after samples, the moment the card has made them (no GPU)"""
    t = time.time()
    while time.time() - t < wait_s:
        try:
            smp = board.get(f"{tag}:samples")
        except Exception:  # noqa: BLE001
            smp = None
        if smp:
            o = Path(out)
            o.mkdir(parents=True, exist_ok=True)
            for k, b in smp.items():
                (o / k).write_bytes(b)
            for k in ("merge", "before", "after", "engine", "gpu_name"):
                try:
                    v = board.get(f"{tag}:{k}")
                    print("COST_" + k.upper(), json.dumps(v, ensure_ascii=False)[:1500], flush=True)
                except Exception:  # noqa: BLE001
                    pass
            print("COST_SAMPLES", sorted(smp), round(time.time() - t), "s", flush=True)
            return
        time.sleep(10)
    print("COST_SAMPLES none within", wait_s, "s", flush=True)
