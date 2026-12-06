"""Open listening (STT) race, 6 Dec (owner GO on PLAN_LISTEN). One ephemeral app per model (STT_APP), all in parallel.

stage prep   : builds the test sets on the volume stt-race-work (real human speech only):
               fusha + numbers_ar  : FLEURS ar_eg test (read Modern Standard Arabic; the digit sentences apart)
               en + numbers_en     : FLEURS en_us test
               egy                 : MohamedEssam/Egyptian-ASR-Test-YouTube (Egyptian speech from YouTube)
               mixed               : MohamedRashad/arabic-english-code-switching (last rows; the "egy" model was trained
                                     on this set, so its mixed score may be flattered)
               kids                : speechocean762 test, speakers aged 12 or under (children reading English)
stage run    : one model over every set, one clip at a time (as in a lesson), with the compute time per clip and for a
               first partial (the first second of audio).
stage report : WER/CER per set and model -> out/metrics.md + out/metrics.json.
"""
import json
import os
import re
import time

import modal

APP = os.environ.get("STT_APP", "stt-race")
app = modal.App(APP)
vol = modal.Volume.from_name("stt-race-work", create_if_missing=True)
W = "/work"
SR = 16000
N = {"fusha": 50, "numbers_ar": 25, "en": 50, "numbers_en": 25, "egy": 60, "mixed": 50, "kids": 50}
LANG = {"fusha": "ar", "numbers_ar": "ar", "egy": "ar", "mixed": "ar", "en": "en", "numbers_en": "en", "kids": "en"}

MODELS = {
    "turbo": ("whisper", "openai/whisper-large-v3-turbo"),
    "v3": ("whisper", "openai/whisper-large-v3"),
    "egy": ("whisper", "mohammedaly22/whisper-large-v3-turbo-egyptian-code-switching"),
    "qwen": ("qwen", "Qwen/Qwen3-ASR-1.7B"),
    "voxtral": ("voxtral", "mistralai/Voxtral-Mini-4B-Realtime-2602"),
    "omni": ("omni", "omniASR_LLM_7B"),
}

base = modal.Image.debian_slim(python_version="3.11").apt_install("ffmpeg", "libsndfile1", "git")
img_prep = base.pip_install("huggingface_hub==0.26.2", "pyarrow==18.1.0", "soundfile==0.12.1", "numpy==1.26.4",
                            "librosa==0.10.2.post1", "requests==2.32.3")
IMG = {
    "whisper": base.pip_install("torch==2.5.1", "transformers==4.46.3", "accelerate==1.1.1", "soundfile==0.12.1",
                                "numpy==1.26.4"),
    "qwen": modal.Image.debian_slim(python_version="3.12").apt_install("ffmpeg", "libsndfile1")
    .pip_install("qwen-asr", "soundfile"),
    "voxtral": modal.Image.debian_slim(python_version="3.12").apt_install("ffmpeg", "libsndfile1")
    .pip_install("torch==2.8.0", "transformers>=5.2.0", "accelerate", "mistral-common[audio]", "soundfile", "numpy")
    .env({"USE_HUB_KERNELS": "0"}),
    "omni": modal.Image.from_registry("nvidia/cuda:13.0.1-cudnn-runtime-ubuntu24.04", add_python="3.12")
    .entrypoint([]).apt_install("ffmpeg", "libsndfile1", "build-essential", "cmake", "clang", "libboost-all-dev", "zlib1g-dev")
    .pip_install("omnilingual-asr", "soundfile"),
}


# ------------------------------------------------------------------------------------------------- prep
@app.function(image=img_prep, volumes={W: vol}, timeout=3600, cpu=4, memory=8192,
              secrets=[modal.Secret.from_name("stt-race-hf")])
def prep():
    import io
    import tarfile

    import librosa
    import pyarrow.parquet as pq
    import requests
    import soundfile as sf
    from huggingface_hub import hf_hub_download

    tok = os.environ.get("HF_TOKEN") or None
    man = []

    def put(st, cid, audio, ref, extra=None):
        d = f"{W}/sets/{st}"
        os.makedirs(d, exist_ok=True)
        sf.write(f"{d}/{cid}.wav", audio.astype("float32"), SR)
        man.append({"id": cid, "set": st, "ref": ref, "dur": round(len(audio) / SR, 2), **(extra or {})})

    def fleurs(code, gen_set, num_set):
        tsv = hf_hub_download("google/fleurs", f"data/{code}/test.tsv", repo_type="dataset", token=tok)
        tgz = hf_hub_download("google/fleurs", f"data/{code}/audio/test.tar.gz", repo_type="dataset", token=tok)
        rows, seen = [], set()
        for ln in open(tsv, encoding="utf-8"):
            p = ln.rstrip("\n").split("\t")
            if len(p) < 3 or p[0] in seen:
                continue
            seen.add(p[0])
            rows.append((p[1], p[2]))
        want = {}
        g = [r for r in rows if not re.search(r"\d", r[1])][: N[gen_set]]
        n = [r for r in rows if re.search(r"\d", r[1])][: N[num_set]]
        for f, t in g:
            want[f] = (gen_set, t)
        for f, t in n:
            want[f] = (num_set, t)
        with tarfile.open(tgz) as tf:
            for m in tf.getmembers():
                b = os.path.basename(m.name)
                if b in want:
                    a, sr = sf.read(io.BytesIO(tf.extractfile(m).read()), dtype="float32")
                    if a.ndim > 1:
                        a = a.mean(1)
                    if sr != SR:
                        a = librosa.resample(a, orig_sr=sr, target_sr=SR)
                    st, t = want[b]
                    put(st, f"{st}_{len(man):04d}", a, t)

    def parquet_rows(ds, split, last=False, limit=None):
        r = requests.get(f"https://datasets-server.huggingface.co/parquet?dataset={ds}", timeout=60,
                         headers={"Authorization": f"Bearer {tok}"} if tok else {})
        files = [f for f in r.json().get("parquet_files", []) if f["split"] == split]
        files = files[-1:] if last else files[:1]
        out = []
        for f in files:
            raw = requests.get(f["url"], timeout=600, headers={"Authorization": f"Bearer {tok}"} if tok else {}).content
            t = pq.read_table(io.BytesIO(raw))
            out += t.to_pylist()
        return out[-limit:] if (last and limit) else out

    def dec(a):
        import numpy as np
        if isinstance(a, dict) and a.get("array") is not None:
            x, sr = np.asarray(a["array"], dtype="float32"), int(a.get("sampling_rate") or SR)
            return librosa.resample(x, orig_sr=sr, target_sr=SR) if sr != SR else x
        b = a.get("bytes") if isinstance(a, dict) else a
        x, sr = sf.read(io.BytesIO(b), dtype="float32")
        if x.ndim > 1:
            x = x.mean(1)
        return librosa.resample(x, orig_sr=sr, target_sr=SR) if sr != SR else x

    fleurs("ar_eg", "fusha", "numbers_ar")
    fleurs("en_us", "en", "numbers_en")
    for i, r in enumerate(parquet_rows("MohamedEssam/Egyptian-ASR-Test-YouTube", "test")[: N["egy"]]):
        put("egy", f"egy_{i:04d}", dec(r["audio"]), r["sentence"])
    for i, r in enumerate(parquet_rows("MohamedRashad/arabic-english-code-switching", "train", last=True, limit=N["mixed"])):
        put("mixed", f"mixed_{i:04d}", dec(r["audio"]), r["sentence"])
    kid = [r for r in parquet_rows("mispeech/speechocean762", "test") if int(r.get("age") or 99) <= 12][: N["kids"]]
    for i, r in enumerate(kid):
        put("kids", f"kids_{i:04d}", dec(r["audio"]), r["text"], {"age": r.get("age")})
    json.dump(man, open(f"{W}/sets/manifest.json", "w"), ensure_ascii=False, indent=0)
    vol.commit()
    from collections import Counter
    return dict(Counter(m["set"] for m in man))


# ------------------------------------------------------------------------------------------------- run
class Runner:
    def setup(self, key):
        fam, repo = MODELS[key]
        self.fam, self.key = fam, key
        import torch
        if fam == "whisper":
            from transformers import WhisperForConditionalGeneration, WhisperProcessor
            base = "openai/whisper-large-v3-turbo" if key == "egy" else repo  # the fine-tune ships no feature config
            self.proc = WhisperProcessor.from_pretrained(base)
            self.m = WhisperForConditionalGeneration.from_pretrained(repo, torch_dtype=torch.float16).to("cuda").eval()
            if base != repo:
                from transformers import GenerationConfig
                self.m.generation_config = GenerationConfig.from_pretrained(base)
        elif fam == "qwen":
            from qwen_asr import Qwen3ASRModel
            self.m = Qwen3ASRModel.from_pretrained(repo, dtype=torch.bfloat16, device_map="cuda:0",
                                                   max_inference_batch_size=4, max_new_tokens=256)
        elif fam == "voxtral":
            from transformers import AutoProcessor, VoxtralRealtimeForConditionalGeneration
            self.proc = AutoProcessor.from_pretrained(repo)
            self.m = VoxtralRealtimeForConditionalGeneration.from_pretrained(repo, device_map="cuda:0",
                                                                             torch_dtype=torch.bfloat16)
        elif fam == "omni":
            from omnilingual_asr.models.inference.pipeline import ASRInferencePipeline
            self.m = ASRInferencePipeline(model_card=repo)

    def tr(self, a, lang, path=None):
        import torch
        if self.fam == "whisper":
            f = self.proc(a, sampling_rate=SR, return_tensors="pt").input_features.to("cuda", torch.float16)
            with torch.inference_mode():
                ids = self.m.generate(f, task="transcribe", language=lang, max_new_tokens=220)
            return self.proc.batch_decode(ids, skip_special_tokens=True)[0]
        if self.fam == "qwen":
            return self.m.transcribe(audio=(a, SR), language={"ar": "Arabic", "en": "English"}[lang])[0].text
        if self.fam == "voxtral":
            x = self.proc(a, return_tensors="pt").to("cuda:0", dtype=torch.bfloat16)
            with torch.inference_mode():
                o = self.m.generate(**x, max_new_tokens=300)
            return self.proc.batch_decode(o, skip_special_tokens=True)[0]
        if self.fam == "omni":
            import soundfile as sf
            p = path or "/tmp/x.wav"
            if path is None:
                sf.write(p, a, SR)
            return self.m.transcribe([p], lang=[{"ar": "arb_Arab", "en": "eng_Latn"}[lang]], batch_size=1)[0]


RUN = {}
FAM = os.environ.get("STT_FAM", "")


def _want(fam):
    # locally only the family being raced is defined (so only its image is built); a container defines them all
    return not modal.is_local() or FAM in ("", fam)


def _run(key):
    import soundfile as sf
    import torch
    r = Runner()
    t = time.time()
    r.setup(key)
    load_s = round(time.time() - t, 1)
    man = json.load(open(f"{W}/sets/manifest.json"))
    out, ms_full, ms_first = [], [], []
    a0 = sf.read(f"{W}/sets/{man[0]['set']}/{man[0]['id']}.wav", dtype="float32")[0]
    r.tr(a0, LANG[man[0]["set"]])  # warm-up
    for m in man:
        lang = LANG[m["set"]]
        path = f"{W}/sets/{m['set']}/{m['id']}.wav"
        a = sf.read(path, dtype="float32")[0]
        try:
            torch.cuda.synchronize()
            t = time.time()
            if r.fam == "omni" and m["set"] in ("egy", "mixed"):
                hyp = r.m.transcribe([path], lang=["arz_Arab"], batch_size=1)[0]
            else:
                hyp = r.tr(a, lang, path)
            torch.cuda.synchronize()
            full = (time.time() - t) * 1000
            t = time.time()
            r.tr(a[:SR], lang)
            torch.cuda.synchronize()
            first = (time.time() - t) * 1000
            ms_full.append(full)
            ms_first.append(first)
            out.append({**m, "hyp": str(hyp).strip(), "ms": round(full), "ms_first": round(first)})
        except Exception as e:  # one bad clip must not stop the race
            out.append({**m, "hyp": "", "err": f"{type(e).__name__}: {str(e)[:200]}"})
    os.makedirs(f"{W}/runs", exist_ok=True)
    json.dump({"model": key, "repo": MODELS[key][1], "load_s": load_s, "gpu": torch.cuda.get_device_name(0),
               "rows": out}, open(f"{W}/runs/{key}.json", "w"), ensure_ascii=False)
    vol.commit()
    return {"model": key, "n": len(out), "errors": sum(1 for o in out if o.get("err")), "load_s": load_s}


if _want("whisper"):
    @app.function(image=IMG["whisper"], gpu="L40S", volumes={W: vol}, timeout=3600,
                  secrets=[modal.Secret.from_name("stt-race-hf")])
    def run_whisper(key: str):
        return _run(key)

    RUN["whisper"] = run_whisper


if _want("qwen"):
    @app.function(image=IMG["qwen"], gpu="L40S", volumes={W: vol}, timeout=3600,
                  secrets=[modal.Secret.from_name("stt-race-hf")])
    def run_qwen(key: str):
        return _run(key)

    RUN["qwen"] = run_qwen


if _want("voxtral"):
    @app.function(image=IMG["voxtral"], gpu="L40S", volumes={W: vol}, timeout=3600,
                  secrets=[modal.Secret.from_name("stt-race-hf")])
    def run_voxtral(key: str):
        return _run(key)

    RUN["voxtral"] = run_voxtral


if _want("omni"):
    @app.function(image=IMG["omni"], gpu="L40S", volumes={W: vol}, timeout=3600,
                  secrets=[modal.Secret.from_name("stt-race-hf")])
    def run_omni(key: str):
        return _run(key)

    RUN["omni"] = run_omni



# ------------------------------------------------------------------------------------------------- report
DIAC = re.compile(r"[ؐ-ًؚ-ٰٟۖ-ۭـ]")


def norm(s):
    s = DIAC.sub("", str(s))
    s = s.translate(str.maketrans("أإآٱىةؤئ٠١٢٣٤٥٦٧٨٩", "اااايهوي0123456789"))
    s = s.lower()
    s = re.sub(r"[^\w\s]|_", " ", s)
    return " ".join(s.split())


def lev(a, b):
    prev = list(range(len(b) + 1))
    for i, x in enumerate(a, 1):
        cur = [i]
        for j, y in enumerate(b, 1):
            cur.append(min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (x != y)))
        prev = cur
    return prev[-1]


@app.function(image=img_prep, volumes={W: vol}, timeout=900)
def report():
    import statistics as stt
    vol.reload()
    res = {}
    for f in sorted(os.listdir(f"{W}/runs")):
        d = json.load(open(f"{W}/runs/{f}"))
        k = d["model"]
        res[k] = {"repo": d["repo"], "load_s": d["load_s"], "gpu": d["gpu"], "sets": {}}
        by = {}
        for r in d["rows"]:
            by.setdefault(r["set"], []).append(r)
        for st, rs in by.items():
            we = wn = ce = cn = 0
            for r in rs:
                ref, hyp = norm(r["ref"]), norm(r["hyp"])
                we += lev(ref.split(), hyp.split())
                wn += max(1, len(ref.split()))
                ce += lev(ref.replace(" ", ""), hyp.replace(" ", ""))
                cn += max(1, len(ref.replace(" ", "")))
            ok = [r for r in rs if "ms" in r]
            res[k]["sets"][st] = {
                "n": len(rs), "errors": len(rs) - len(ok), "wer": round(100 * we / wn, 1), "cer": round(100 * ce / cn, 1),
                "ms_p50": round(stt.median([r["ms"] for r in ok])) if ok else None,
                "ms_first_p50": round(stt.median([r["ms_first"] for r in ok])) if ok else None,
                "rtf": round(sum(r["ms"] for r in ok) / 1000 / max(1e-9, sum(r["dur"] for r in ok)), 3) if ok else None,
            }
    sets = ["fusha", "egy", "en", "mixed", "kids", "numbers_ar", "numbers_en"]
    names = {"fusha": "فصحى", "egy": "مصري", "en": "إنجليزي", "mixed": "مخلوط", "kids": "أطفال (إنجليزي)",
             "numbers_ar": "أرقام عربي", "numbers_en": "أرقام إنجليزي"}
    md = ["# STT race: WER % (CER %) per set; lower is better", "",
          "| model | " + " | ".join(names[s] for s in sets) + " | compute p50 full / first 1 s (ms) | load s |",
          "|---|" + "---|" * (len(sets) + 2)]
    for k, v in res.items():
        cells = []
        for s in sets:
            x = v["sets"].get(s)
            cells.append(f"{x['wer']} ({x['cer']})" + (f" [{x['errors']} err]" if x and x["errors"] else "") if x else "-")
        p50 = [x["ms_p50"] for x in v["sets"].values() if x["ms_p50"] is not None]
        f50 = [x["ms_first_p50"] for x in v["sets"].values() if x["ms_first_p50"] is not None]
        md.append(f"| {k} | " + " | ".join(cells) +
                  f" | {round(stt.median(p50)) if p50 else '-'} / {round(stt.median(f50)) if f50 else '-'} | {v['load_s']} |")
    # a few examples per set for the eye
    ex = ["", "## Examples (first 3 per set)", ""]
    for s in sets:
        ex.append(f"### {names[s]}")
        for k in res:
            d = json.load(open(f"{W}/runs/{k}.json"))
            for r in [r for r in d["rows"] if r["set"] == s][:3]:
                ex.append(f"- {k}: `{r['hyp']}`  ←  ref `{r['ref']}`")
        ex.append("")
    return {"json": res, "md": "\n".join(md + ex)}


@app.local_entrypoint()
def main(stage: str = "prep", model: str = "", out: str = "out"):
    os.makedirs(out, exist_ok=True)
    if stage == "prep":
        r = prep.remote()
    elif stage == "run":
        r = RUN[MODELS[model][0]].remote(model)
    else:
        r = report.remote()
        open(f"{out}/metrics.md", "w").write(r["md"])
        json.dump(r["json"], open(f"{out}/metrics.json", "w"), ensure_ascii=False, indent=1)
        r = "report written"
    print(json.dumps(r, ensure_ascii=False)[:3000])
    open(f"{out}/{stage}{('_' + model) if model else ''}.json", "w").write(json.dumps(r, ensure_ascii=False))
