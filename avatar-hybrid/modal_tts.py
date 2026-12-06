"""6 Dec (owner GO, PLAN_VOICE): open TTS bake-off for the live teacher, self-hosted on Modal (L40S).

One ephemeral app per model run (AV_APP_NAME, set by the workflow from run.json livetest.app), so Modal bills each
model apart. Clips are written as MP3 under opaque ids; the manifest maps id -> model / voice / language / sentence /
mood. 16 kHz WAVs go to the work volume (/work/voice/bake/wav/<model>/) for the ASR pass (whisper large-v3).
Nothing here touches the live apps.
"""
import os
from pathlib import Path

import modal

app = modal.App(os.environ.get("AV_APP_NAME", "tts-bake"))
work = modal.Volume.from_name("avatar-hybrid-work")
VDIR = "/work/voice"

_base = modal.Image.debian_slim(python_version="3.11").apt_install("ffmpeg", "git", "libsndfile1")
IMG = {
    "chatterbox": _base.pip_install(
        "chatterbox-tts @ git+https://github.com/resemble-ai/chatterbox@ab55923c27757c90cfcc407baa57dc25a7d25217",
        "soundfile"),
    "voxcpm": _base.pip_install("voxcpm==2.0.3", "soundfile"),
    "supertonic": _base.pip_install("supertonic==1.3.1", "soundfile").run_commands(
        "pip uninstall -y onnxruntime && pip install 'onnxruntime-gpu[cuda,cudnn]==1.22.0'"),
    "kokoro": _base.apt_install("espeak-ng").pip_install("kokoro==0.9.4", "misaki[en]==0.9.4", "soundfile"),
    "magpie": modal.Image.debian_slim(python_version="3.12").apt_install("ffmpeg", "git", "libsndfile1")
    .pip_install("torch==2.7.1", "torchaudio==2.7.1")
    .pip_install("nemo_toolkit[tts] @ git+https://github.com/NVIDIA-NeMo/Speech@a12deb916b25e87ab957e2fbfcff79d9664009e1",
                 "kaldialign", "soundfile", "peft"),
}
IMG["egycb"] = IMG["chatterbox"]
img_prep = _base.pip_install("huggingface_hub==0.26.2", "pyarrow==18.1.0", "soundfile==0.12.1", "numpy==1.26.4",
                             "librosa==0.10.2.post1")
img_asr = _base.pip_install("torch==2.5.1", "transformers==4.46.3", "accelerate==1.1.1", "soundfile==0.12.1",
                            "numpy==1.26.4", "librosa==0.10.2.post1")

# --- the test sentences: (sid, set, text sent to the TTS, spoken reference for CER) -------------------------------
FUSHA = [
    ("f01", "الماءُ يتكوّنُ من ذرّتين من الهيدروجين وذرّةٍ واحدةٍ من الأكسجين.", None),
    ("f02", "تدورُ الأرضُ حولَ الشمسِ مرّةً كلَّ 365 يومًا تقريبًا.",
     "تدور الأرض حول الشمس مرة كل ثلاثمئة وخمسة وستين يوما تقريبا"),
    ("f03", "إذا كانت س + 3 = 7، فإنّ س تساوي 4.",
     "إذا كانت سين زائد ثلاثة يساوي سبعة فإن سين تساوي أربعة"),
    ("f04", "مساحةُ المستطيلِ تساوي الطولَ مضروبًا في العرض.", None),
    ("f05", "قال العالِمُ إسحاق نيوتن إنّ لكلِّ فعلٍ ردَّ فعلٍ مساوِيًا له في المقدار ومعاكسًا له في الاتجاه.", None),
    ("f06", "تصنعُ النباتاتُ الخضراءُ غذاءَها بعمليةِ البناءِ الضوئيّ.", None),
    ("f07", "نصفُ العددِ عشرين هو عشرة، وربعُه خمسة.", None),
    ("f08", "اكتشفَ ابنُ الهيثم أنّ الضوءَ يسيرُ في خطوطٍ مستقيمة.", None),
    ("f09", "يتجمّدُ الماءُ عند درجةِ الصفرِ المئوية، ويغلي عند مئةِ درجة.", None),
    ("f10", "في المثلّثِ القائمِ الزاوية، مربّعُ الوترِ يساوي مجموعَ مربّعَي الضلعين الآخرين.", None),
    ("f11", "العِلْمُ نُورٌ، وَالجَهْلُ ظَلَامٌ.", None),
    ("f12", "سافرتْ فاطمةُ وأحمدُ إلى مدينةِ الإسكندريةِ في رحلةٍ مدرسية.", None),
    ("f13", "الكسرُ ثلاثةُ أرباعٍ أكبرُ من الكسرِ نصف.", None),
    ("f14", "ناتجُ ضربِ 12 في 3 يساوي 36.", "ناتج ضرب اثني عشر في ثلاثة يساوي ستة وثلاثين"),
    ("f15", "هل تستطيعُ أن تذكرَ ثلاثةَ أمثلةٍ على الثدييّاتِ التي تعيشُ في البحر؟", None),
]
EGY = [
    ("e01", "برافو عليك يا بطل! إجابتك صح مية في المية.", None),
    ("e02", "مش مشكلة خالص، كلنا بنغلط. يلا نجرب تاني سوا.", None),
    ("e03", "إنت النهارده شاطر جدًا، وأنا فخور بيك بجد.", None),
    ("e04", "استنى بس، خلينا نفكر فيها واحدة واحدة.", None),
    ("e05", "إيه رأيك نلعب لعبة صغيرة قبل ما نكمل الدرس؟", None),
    ("e06", "قربت أوي! ناقصك حاجة صغيرة بس.", None),
    ("e07", "عامل إيه النهارده؟ نمت كويس امبارح؟", None),
    ("e08", "ماشي يا حبيبي، خد وقتك وأنا مستنيك.", None),
    ("e09", "طب قولي، إنت بتحب الرياضيات ولا العلوم أكتر؟", None),
    ("e10", "يا سلام! ده إنت فاجئتني، فكرة حلوة أوي.", None),
]
EN = [
    ("n01", "Plants make their own food using sunlight, water, and carbon dioxide.", None),
    ("n02", "When we multiply seven by eight, we get fifty-six.", None),
    ("n03", "Great job! You solved that one all by yourself.", None),
    ("n04", "Can you tell me why the moon looks different every night?", None),
    ("n05", "Let's read the next sentence slowly, one word at a time.", None),
    ("n06", "Water boils at one hundred degrees Celsius at sea level.", None),
    ("n07", "Wow, that's exactly right. I'm really proud of you.", None),
    ("n08", "What do you think would happen if we mixed red and blue?", None),
    ("n09", "A triangle has three sides, and its angles add up to 180 degrees.",
     "A triangle has three sides and its angles add up to one hundred and eighty degrees"),
    ("n10", "Take a deep breath. Mistakes help us learn, so let's try again.", None),
]
MIX = [
    ("m01", "اليوم سنتعلّم عن الـ photosynthesis، يعني عملية البناء الضوئي.", None),
    ("m02", "برافو! That was perfect، كمّل كده.", None),
    ("m03", "الكلمة دي بالإنجليزي اسمها triangle، يعني مثلث.", None),
    ("m04", "Let's count together: واحد، اتنين، تلاتة.", None),
    ("m05", "في الـ math النهارده هنحل equations بسيطة.", None),
]
EMO = [  # the same words in 4 moods: only the voice should change
    ("x01", "fusha", "لنقرأ الجملةَ التاليةَ معًا."),
    ("x02", "fusha", "هذه هي الإجابةُ التي كتبتَها."),
    ("x03", "egy", "طب بص على المسألة دي كده."),
    ("x04", "en", "Let's look at this one together."),
    ("x05", "en", "That's the answer you wrote."),
]
MOODS = ["happy", "gentle", "calm", "curious"]  # happy praise, gentle correction, calm explanation, curious question


def sentences():
    rows = []
    for st, lst in (("fusha", FUSHA), ("egy", EGY), ("en", EN), ("mix", MIX)):
        for sid, t, ref in lst:
            rows.append({"sid": sid, "set": st, "text": t, "ref": ref or t, "mood": "neutral"})
    for sid, st, t in EMO:
        for m in MOODS:
            rows.append({"sid": f"{sid}_{m}", "set": st, "text": t, "ref": t, "mood": m, "emotion_set": True})
    return rows


# per-model controls by mood
CB_MOOD = {"neutral": (0.5, 0.5), "calm": (0.35, 0.5), "gentle": (0.4, 0.45), "happy": (0.8, 0.3), "curious": (0.65, 0.4)}
VOX_MOOD = {"neutral": "", "calm": "(calm, slow and clear teaching tone)", "gentle": "(gentle, soft and kind tone)",
            "happy": "(happy, warm and praising tone)", "curious": "(curious, interested questioning tone)"}
SPEED_MOOD = {"neutral": 1.0, "calm": 0.95, "gentle": 0.92, "happy": 1.1, "curious": 1.0}
PRESET = {"supertonic": {"m": "M1", "f": "F1"}, "kokoro": {"m": "am_michael", "f": "af_heart"},
          "magpie": {"m": 1, "f": 4}}  # magpie: Jason / Sofia


def _ref(job):
    lang = "en" if job["set"] == "en" else "ar"
    mood = job["mood"] if job["mood"] in MOODS else "calm"
    return f"{VDIR}/refs/{lang}_{job['gender']}_{mood}.wav"


def _mp3_wav16(wav, sr):
    import subprocess
    import tempfile

    import numpy as np
    import soundfile as sf

    wav = np.asarray(wav, dtype=np.float32).reshape(-1)
    with tempfile.TemporaryDirectory() as d:
        sf.write(f"{d}/a.wav", wav, sr)
        subprocess.run(["ffmpeg", "-loglevel", "error", "-y", "-i", f"{d}/a.wav", "-ac", "1", "-b:a", "96k",
                        f"{d}/a.mp3"], check=True)
        subprocess.run(["ffmpeg", "-loglevel", "error", "-y", "-i", f"{d}/a.wav", "-ac", "1", "-ar", "16000",
                        f"{d}/b.wav"], check=True)
        return Path(f"{d}/a.mp3").read_bytes(), Path(f"{d}/b.wav").read_bytes(), len(wav) / sr


def _gpu_mem():
    import subprocess
    try:
        return float(subprocess.run(["nvidia-smi", "--query-gpu=memory.used", "--format=csv,noheader,nounits"],
                                    capture_output=True, text=True, timeout=10).stdout.strip().split("\n")[0])
    except Exception:  # noqa: BLE001
        return None


def _run(model: str, jobs: list) -> dict:
    """Load one model, warm it up, then every job: time to first audio, total time, audio length."""
    import time
    import traceback

    import numpy as np

    t_load = time.time()
    torch = None
    try:
        import torch  # noqa: F811
    except ImportError:
        pass
    info = {"model": model, "provider": None}
    if model in ("chatterbox", "egycb"):
        from chatterbox.mtl_tts import ChatterboxMultilingualTTS
        if model == "chatterbox":
            m = ChatterboxMultilingualTTS.from_pretrained(device="cuda", t3_model="v3")
        else:  # the Egyptian fine-tune: its T3 weights over the multilingual (v2) base, as its card shows
            from huggingface_hub import hf_hub_download
            from safetensors.torch import load_file
            m = ChatterboxMultilingualTTS.from_pretrained(device="cuda")
            ck = load_file(hf_hub_download("AliAbdallah/egyptian-arabic-tts-chatterbox", "model.safetensors"),
                           device="cuda")
            r = m.t3.load_state_dict(ck, strict=False)
            info["egy_load"] = {"missing": len(r.missing_keys), "unexpected": len(r.unexpected_keys)}
            m.t3.eval()
        sr = m.sr
        cur = {"ref": None, "ex": None}

        def gen(job):
            ex, cfg = CB_MOOD[job["mood"]]
            ref = _ref(job)
            if ref != cur["ref"] or ex != cur["ex"]:  # voice conditioning, prepared once per voice (as live)
                m.prepare_conditionals(ref, exaggeration=ex)
                cur.update(ref=ref, ex=ex)
            t0 = time.perf_counter()
            w = m.generate(job["text"], language_id="en" if job["set"] == "en" else "ar", exaggeration=ex,
                           cfg_weight=cfg)
            torch.cuda.synchronize()
            t1 = time.perf_counter()
            return w.squeeze().cpu().numpy(), t1 - t0, t1 - t0
    elif model == "voxcpm":
        from voxcpm import VoxCPM
        try:
            m = VoxCPM.from_pretrained("openbmb/VoxCPM2", load_denoiser=False, optimize=True)
        except Exception as e:  # noqa: BLE001
            info["optimize_off"] = repr(e)[:200]
            m = VoxCPM.from_pretrained("openbmb/VoxCPM2", load_denoiser=False, optimize=False)
        sr = m.tts_model.sample_rate

        def gen(job):
            t0 = time.perf_counter()
            first, ch = None, []
            for c in m.generate_streaming(text=VOX_MOOD[job["mood"]] + job["text"], reference_wav_path=_ref(job),
                                          cfg_value=2.0, inference_timesteps=10):
                if first is None:
                    first = time.perf_counter() - t0
                ch.append(np.asarray(c, dtype=np.float32).reshape(-1))
            return np.concatenate(ch), first, time.perf_counter() - t0
    elif model == "supertonic":
        import onnxruntime as ort
        import supertonic.loader as sl
        from supertonic import TTS
        sl.DEFAULT_ONNX_PROVIDERS = ["CUDAExecutionProvider", "CPUExecutionProvider"]
        info["provider"] = ort.get_available_providers()
        tts = TTS(model="supertonic-3", auto_download=True)
        sr = tts.sample_rate
        styles = {g: tts.get_voice_style(voice_name=v) for g, v in PRESET["supertonic"].items()}

        def gen(job):
            t0 = time.perf_counter()
            w, _ = tts.synthesize(job["text"], voice_style=styles[job["gender"]], speed=SPEED_MOOD[job["mood"]] * 1.05,
                                  lang="en" if job["set"] == "en" else "ar")
            t1 = time.perf_counter()
            return np.asarray(w).reshape(-1), t1 - t0, t1 - t0
    elif model == "kokoro":
        from kokoro import KPipeline
        kp = KPipeline(lang_code="a", repo_id="hexgrad/Kokoro-82M", device="cuda")
        sr = 24000

        def gen(job):
            t0 = time.perf_counter()
            first, ch = None, []
            for _, _, a in kp(job["text"], voice=PRESET["kokoro"][job["gender"]], speed=SPEED_MOOD[job["mood"]]):
                if first is None:
                    first = time.perf_counter() - t0
                ch.append(np.asarray(a.cpu() if hasattr(a, "cpu") else a, dtype=np.float32).reshape(-1))
            return np.concatenate(ch), first, time.perf_counter() - t0
    elif model == "magpie":
        from nemo.collections.tts.models import MagpieTTSModel
        m = MagpieTTSModel.from_pretrained("nvidia/magpie_tts_multilingual_357m").cuda().eval()
        sr = int(getattr(m, "sample_rate", 22050) or 22050)

        def gen(job):
            t0 = time.perf_counter()
            lang = "en" if job["set"] == "en" else "ar"
            # NeMo's Arabic tokenizer crashes on the Arabic question mark: try "?", then a full stop
            for txt in (job["text"].replace("\u061f", "?"), job["text"].replace("\u061f", ".")):
                try:
                    with torch.inference_mode():
                        a, al = m.do_tts(txt, language=lang, apply_TN=True,
                                         speaker_index=PRESET["magpie"][job["gender"]])
                    break
                except IndexError:
                    if txt.endswith(".") or "\u061f" not in job["text"]:
                        raise
            torch.cuda.synchronize()
            t1 = time.perf_counter()
            a = a[0, :int(al[0])] if a.dim() > 1 else a
            return a.float().cpu().numpy(), t1 - t0, t1 - t0
    else:
        raise ValueError(model)
    info["load_s"] = round(time.time() - t_load, 1)
    info["sr"] = sr
    for _ in range(2):  # warm-up (compile, allocator, ONNX sessions)
        try:
            gen(jobs[0])
        except Exception:  # noqa: BLE001
            pass
    if torch is not None and torch.cuda.is_available():
        torch.cuda.reset_peak_memory_stats()
    info["gpu_mem_after_load_mb"] = _gpu_mem()
    out = []
    od = Path(f"{VDIR}/bake/wav/{model}")
    od.mkdir(parents=True, exist_ok=True)
    for job in jobs:
        r = {"id": job["id"]}
        try:
            w, first, total = gen(job)
            mp3, w16, dur = _mp3_wav16(w, sr)
            (od / f"{job['id']}.wav").write_bytes(w16)
            r.update(ok=True, ttfa_ms=round(first * 1000, 1), gen_ms=round(total * 1000, 1), audio_s=round(dur, 2),
                     rtf=round(total / max(dur, 1e-3), 3), mp3=mp3)
        except Exception as e:  # noqa: BLE001
            r.update(ok=False, error=(repr(e) + " " + traceback.format_exc()[-600:])[:900])
        out.append(r)
    info["gpu_mem_peak_mb_nvsmi"] = _gpu_mem()
    if torch is not None and torch.cuda.is_available():
        info["torch_peak_alloc_mb"] = round(torch.cuda.max_memory_allocated() / 2**20)
    work.commit()
    return {"info": info, "clips": out}


_GK = dict(gpu="L40S", cpu=4, memory=32768, timeout=3600, retries=0, scaledown_window=2, volumes={"/work": work})


@app.function(image=IMG["chatterbox"], **_GK)
def run_chatterbox(jobs: list) -> dict:
    return _run("chatterbox", jobs)


@app.function(image=IMG["egycb"], **_GK)
def run_egycb(jobs: list) -> dict:
    return _run("egycb", jobs)


@app.function(image=IMG["voxcpm"], **_GK)
def run_voxcpm(jobs: list) -> dict:
    return _run("voxcpm", jobs)


@app.function(image=IMG["supertonic"], **_GK)
def run_supertonic(jobs: list) -> dict:
    return _run("supertonic", jobs)


@app.function(image=IMG["kokoro"], **_GK)
def run_kokoro(jobs: list) -> dict:
    return _run("kokoro", jobs)


@app.function(image=IMG["magpie"], **_GK)
def run_magpie(jobs: list) -> dict:
    return _run("magpie", jobs)


RUN = {"chatterbox": run_chatterbox, "egycb": run_egycb, "voxcpm": run_voxcpm, "supertonic": run_supertonic,
       "kokoro": run_kokoro, "magpie": run_magpie}
LANGS = {"kokoro": {"en"}, "egycb": {"fusha", "egy", "mix"}}  # sets a model can read (others: all)


@app.function(image=img_prep, cpu=2, memory=4096, timeout=1800, retries=0, volumes={"/work": work})
def prep_refs() -> dict:
    """The reference voices (commercial use OK): Arabic from NileTTS (Apache-2.0; SPEAKER_01 male, SPEAKER_02 female),
    English from LibriTTS-R test-clean (CC BY 4.0; 1089 male, 121 female). Per voice a calm clip plus, where the
    transcript shows it, a happy / gentle / curious one of the SAME speaker (else the calm clip)."""
    import csv
    import io
    import json
    import re

    import librosa
    import numpy as np
    import pyarrow.parquet as pq
    import soundfile as sf
    from huggingface_hub import hf_hub_download

    rd = Path(f"{VDIR}/refs")
    rd.mkdir(parents=True, exist_ok=True)
    prov = {}

    def f0(y, sr):
        try:
            f, v, _ = librosa.pyin(y[:sr * 4], fmin=60, fmax=400, sr=sr)
            return float(np.nanmedian(f))
        except Exception:  # noqa: BLE001
            return None

    def save(key, y, sr, src):
        y = y[: int(sr * 10.0)]  # at most 10 s
        y = y / max(1e-3, float(np.abs(y).max())) * 0.9
        sf.write(rd / f"{key}.wav", y, sr)
        prov[key] = {**src, "seconds": round(len(y) / sr, 2), "f0_hz": f0(y, sr)}

    # Arabic: NileTTS (eval split metadata: audio_file|text|speaker_name)
    meta = Path(hf_hub_download("KickItLikeShika/NileTTS-dataset", "metadata_eval.csv", repo_type="dataset")).read_text()
    rows = [r for r in csv.reader(io.StringIO(meta), delimiter="|") if len(r) >= 3 and r[0] != "audio_file"]
    pats = {"happy": r"(!|برافو|ممتاز|جميل|حلو|هايل|تمام|رائع)", "gentle": r"(معلش|ولا يهمك|براحة|بالراحة|متقلقش|ماتقلقش)",
            "curious": r"(\?|؟)$"}
    for spk, g in (("SPEAKER_01", "m"), ("SPEAKER_02", "f")):
        mine = [r for r in rows if r[2].strip() == spk]
        for mood in ("calm", "happy", "gentle", "curious"):
            if mood == "calm":
                cand = [r for r in mine if not re.search(r"[!?؟]", r[1]) and 60 <= len(r[1]) <= 150]
            else:
                cand = [r for r in mine if re.search(pats[mood], r[1].strip()) and 30 <= len(r[1]) <= 170]
            got = False
            for r in cand[:8]:
                p = hf_hub_download("KickItLikeShika/NileTTS-dataset", r[0].strip(), repo_type="dataset")
                y, sr = sf.read(p, dtype="float32")
                y = y if y.ndim == 1 else y.mean(1)
                fz = f0(y, sr) or 0.0
                if 3.5 <= len(y) / sr and ((g == "m" and 0 < fz < 165) or (g == "f" and fz > 175)):  # the right voice
                    save(f"ar_{g}_{mood}", y, sr, {"dataset": "KickItLikeShika/NileTTS-dataset (Apache-2.0)",
                                                  "file": r[0].strip(), "speaker": spk, "text": r[1]})
                    got = True
                    break
            if not got:
                prov[f"ar_{g}_{mood}"] = {"fallback": "calm"}
    # English: LibriTTS-R test.clean
    want = {"1089": "m", "121": "f"}
    found = {}
    for k in range(3):
        if len(found) == 2 and all(len(v) >= 4 for v in found.values()):
            break
        p = hf_hub_download("mythicinfinity/libritts_r", f"data/test.clean/test.clean-0000{k}-of-00003.parquet",
                            repo_type="dataset")
        t = pq.read_table(p)
        cols = t.column_names
        spk = [str(x) for x in t.column("speaker_id").to_pylist()]
        txt = t.column("text_normalized" if "text_normalized" in cols else "text_original").to_pylist()
        for i, s in enumerate(spk):
            if s in want:
                found.setdefault(s, []).append((i, k, txt[i], t))
    for s, g in want.items():
        rowsl = found.get(s, [])
        for mood in ("calm", "happy", "gentle", "curious"):
            if mood == "calm":
                c = [x for x in rowsl if not re.search(r"[!?]", x[2]) and 70 <= len(x[2]) <= 180]
            elif mood == "happy":
                c = [x for x in rowsl if "!" in x[2] and len(x[2]) >= 30]
            elif mood == "curious":
                c = [x for x in rowsl if x[2].strip().endswith("?") and len(x[2]) >= 30]
            else:
                c = []
            if not c:
                prov[f"en_{g}_{mood}"] = {"fallback": "calm"}
                continue
            i, k, text, t = c[0]
            a = t.column("audio")[i].as_py()
            y, sr = sf.read(io.BytesIO(a["bytes"]), dtype="float32")
            save(f"en_{g}_{mood}", y if y.ndim == 1 else y.mean(1), sr,
                 {"dataset": "mythicinfinity/libritts_r test.clean (CC BY 4.0)", "file": a.get("path"),
                  "speaker": s, "text": text})
    for key, v in list(prov.items()):  # moods with no clip of their own use the calm clip of that voice
        if v.get("fallback"):
            base = key.rsplit("_", 1)[0] + "_calm"
            if (rd / f"{base}.wav").exists():
                (rd / f"{key}.wav").write_bytes((rd / f"{base}.wav").read_bytes())
    (rd / "refs.json").write_text(json.dumps(prov, ensure_ascii=False, indent=1))
    work.commit()
    return prov


@app.function(image=img_asr, gpu="L40S", cpu=4, memory=32768, timeout=3600, retries=0, scaledown_window=2,
              volumes={"/work": work})
def asr(items: list) -> dict:
    """whisper large-v3 transcripts of the 16 kHz clips (items: [model, id, language])."""
    import time

    import soundfile as sf
    import torch
    from transformers import pipeline

    work.reload()
    t = time.time()
    p = pipeline("automatic-speech-recognition", model="openai/whisper-large-v3", torch_dtype=torch.float16,
                 device="cuda")
    out = {}
    for model, cid, lang in items:
        f = Path(f"{VDIR}/bake/wav/{model}/{cid}.wav")
        if not f.exists():
            out[cid] = None
            continue
        y, sr = sf.read(f, dtype="float32")
        r = p({"raw": y, "sampling_rate": sr}, generate_kwargs={"language": lang, "task": "transcribe"})
        out[cid] = r["text"]
    return {"hyp": out, "s": round(time.time() - t, 1), "peak_mb": round(torch.cuda.max_memory_allocated() / 2**20)}


@app.local_entrypoint()
def refs(out: str = "out"):
    import json
    od = Path(out)
    od.mkdir(parents=True, exist_ok=True)
    r = prep_refs.remote()
    (od / "refs.json").write_text(json.dumps(r, ensure_ascii=False, indent=1))
    print("REFS " + json.dumps(r, ensure_ascii=False))


@app.local_entrypoint()
def bake(out: str = "out", model: str = "chatterbox", limit: int = 0, only: str = ""):
    """One model: every sentence x male / female (+ the 4-mood set). limit > 0: only the first `limit` jobs
    (the smoke test)."""
    import json
    import secrets
    import time

    od = Path(out)
    (od / "clips").mkdir(parents=True, exist_ok=True)
    jobs, man = [], {}
    for s in sentences():
        if model in LANGS and s["set"] not in LANGS[model]:
            continue
        for g in ("m", "f"):
            cid = secrets.token_hex(5)
            jobs.append({"id": cid, "text": s["text"], "set": s["set"], "mood": s["mood"], "gender": g})
            man[cid] = {"model": model, "gender": g, "language": s["set"], "sentence": s["text"], "sid": s["sid"],
                        "mood": s["mood"], "cer_ref": s["ref"]}
    if only:  # comma-separated sentence ids (re-run just those)
        keep = set(only.split(","))
        jobs = [j for j in jobs if man[j["id"]]["sid"] in keep]
        man = {j["id"]: man[j["id"]] for j in jobs}
    if limit:
        jobs = jobs[:limit]
        man = {j["id"]: man[j["id"]] for j in jobs}
    t = time.time()
    r = RUN[model].remote(jobs)
    wall = time.time() - t
    met = {"info": r["info"], "wall_s": round(wall, 1), "clips": {}}
    for c in r["clips"]:
        if c.get("mp3"):
            (od / "clips" / f"{c['id']}.mp3").write_bytes(c.pop("mp3"))
        met["clips"][c["id"]] = c
    (od / f"manifest_{model}.json").write_text(json.dumps(man, ensure_ascii=False, indent=1))
    (od / f"metrics_{model}.json").write_text(json.dumps(met, ensure_ascii=False, indent=1))
    ok = [c for c in met["clips"].values() if c.get("ok")]
    bad = [c for c in met["clips"].values() if not c.get("ok")]
    print("BAKE " + json.dumps({"model": model, "jobs": len(jobs), "ok": len(ok), "bad": len(bad), "info": r["info"],
                                "first_error": bad[0]["error"] if bad else None, "wall_s": round(wall, 1)},
                               ensure_ascii=False), flush=True)


@app.local_entrypoint()
def score(out: str = "out", manifests: str = ""):
    """ASR pass over clips already on the volume: manifests = JSON [[model, id, language], ...] in a file under
    avatar-hybrid/voice/ (written from the bake manifests)."""
    import json
    od = Path(out)
    od.mkdir(parents=True, exist_ok=True)
    items = json.loads(Path(manifests).read_text())
    r = asr.remote(items)
    (od / "asr.json").write_text(json.dumps(r, ensure_ascii=False, indent=1))
    print("ASR " + json.dumps({"n": len(items), "s": r["s"], "peak_mb": r["peak_mb"],
                               "missing": sum(1 for v in r["hyp"].values() if v is None)}), flush=True)
