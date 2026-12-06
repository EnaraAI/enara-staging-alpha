"""Voice bake-off phase 2: VoxCPM2 emotion fine-tune (PLAN_VOICE).

prep    one container per dataset: download, 16 kHz mono, quality + prosody features   -> /work/voice/ft/data/<ds>.*
tag     emotion2vec+ labels (and tashkeel for FLEURS), one GPU per dataset           -> /work/voice/ft/data/<ds>.tags.jsonl
build   moods, style prefixes, reference clips, balanced train / val manifests       -> /work/voice/ft/man/<name>/
train   LoRA on VoxCPM2 (torchrun DDP over the card's GPUs)                          -> /work/voice/ft/ckpt/<run>/
evalgen base or LoRA clips for the phase-1 sentences (fusha diacritised, 5 moods), + whisper CER + emotion2vec
"""
import json
import os
from pathlib import Path

import modal

app = modal.App(os.environ.get("AV_APP_NAME", "tts-ft"))
work = modal.Volume.from_name("avatar-hybrid-work", create_if_missing=True)
FT = "/work/voice/ft"
VOX_SHA = "300e4260b509066151d623dc9c0aa922cf82232b"  # OpenBMB/VoxCPM code (training scripts)
VOX_REV = "7936080b41163874f38610f46f438e2c0757f9fd"  # openbmb/VoxCPM2 weights
TASHKEEL = ("gyoom-sa/Tashkeel-v3", "8dc0f668c47c23bb068688b7cfd2c80f86b3a94e")
E2V = ("emotion2vec/emotion2vec_plus_large", "6c303ba987b86b93193de93e34bb2b077a6bedc4")

_base = modal.Image.debian_slim(python_version="3.11").apt_install("ffmpeg", "git", "libsndfile1")
img_data = _base.pip_install("huggingface_hub[hf_transfer]==0.26.2", "pyarrow==18.1.0", "pandas==2.2.3",
                             "soundfile==0.12.1", "numpy==1.26.4", "soxr==0.5.0.post1", "librosa==0.10.2.post1"
                             ).env({"HF_HUB_ENABLE_HF_TRANSFER": "1"})
img_vox = _base.run_commands(
    f"git clone -q https://github.com/OpenBMB/VoxCPM /opt/VoxCPM && cd /opt/VoxCPM && git checkout -q {VOX_SHA}",
    "pip install -q /opt/VoxCPM tensorboard==2.18.0 soxr==0.5.0.post1 hf_transfer==0.1.8",
).env({"HF_HUB_ENABLE_HF_TRANSFER": "1"})
img_asr = _base.pip_install("torch==2.5.1", "transformers==4.46.3", "accelerate==1.1.1", "soundfile==0.12.1",
                            "numpy==1.26.4", "librosa==0.10.2.post1")

# the mood -> style prefix used in training AND at inference (happy/gentle/calm/curious as in phase 1)
PREFIX = {"neutral": "", "calm": "(calm, slow and clear teaching tone)", "gentle": "(gentle, soft and kind tone)",
          "happy": "(happy, warm and praising tone)", "curious": "(curious, interested questioning tone)",
          "excited": "(excited, energetic and enthusiastic tone)", "sad": "(sad, low and quiet tone)",
          "angry": "(angry, tense and sharp tone)", "worried": "(worried, nervous and hesitant tone)"}
EVAL_MOODS = ["happy", "gentle", "calm", "curious", "excited"]

# dataset -> how to read it. cap_h: hours kept at prep (build balances further)
DS = {
    "clartts": dict(repo="MBZUAI/ClArTTS", pat=r"data/train-", lang="fusha", text="text", spk_fixed="clartts",
                    cap_h=14),
    "arvoice": dict(repo="MBZUAI/ArVoice", pat=r"data/train-", lang="fusha", text="transcription", spk="speaker_id",
                    audio="normalized_wav", cap_spk_h=3.0),
    "fleurs": dict(repo="google/fleurs", rev="refs/convert/parquet", pat=r"ar_eg/(train|validation)/", lang="fusha",
                   text="raw_transcription", spk_fixed="fleurs", cap_h=20, diac=True),
    "nile": dict(repo="KickItLikeShika/NileTTS-dataset", lang="egy", cap_h=30),
    "egyemo": dict(repo="masterofaudio2077/egyptian-emotion-tts", pat=r"data/train-", lang="egy", text="text",
                   spk="speaker_id", label="emotion", cap_h=40),
    "libritts": dict(repo="mythicinfinity/libritts_r", pat=r"data/train\.clean\.(100|360)/", lang="en",
                     text="text_original", spk="speaker_id", cap_h=16),
    "hifi": dict(repo="MikhailT/hifi-tts", pat=r"data/train\.clean-", lang="en", text="text_no_preprocessing",
                 spk="speaker", cap_h=11),
    "lj": dict(repo="MikhailT/lj-speech", pat=r"data/full-", lang="en", text="normalized_text", spk_fixed="lj",
               cap_h=8),
    "vctk": dict(repo="jspaulsen/vctk", pat=r"data/train-", lang="en", text="text", spk="speaker_id", cap_h=11,
                 only=("mic_id", "mic1")),
    "qwenemo": dict(repo="BertilBraun/qwen-paired-emotional-speech", pat=r"data/(train|validation)-", lang="en",
                    text="text", spk_fixed="qwen_ryan", label="delivery", cap_h=20),
}
NILE_REFS = {"sales_15_00055", "general_30_00017", "sales_37_00072", "sales_34_00019", "medical_21_00000",
             "sales_12_00018"}  # the eval reference clips: kept out of training


def _feat(args):
    """decode -> 16 kHz mono int16 wav file + quality / prosody features. args: (raw, sr_or_None, path)"""
    import io

    import librosa
    import numpy as np
    import soundfile as sf
    import soxr
    raw, sr, path = args
    try:
        if isinstance(raw, (bytes, bytearray)):
            y, sr = sf.read(io.BytesIO(raw), dtype="float32", always_2d=True)
            y = y.mean(1)
        elif isinstance(raw, str):
            y, sr = sf.read(raw, dtype="float32", always_2d=True)
            y = y.mean(1)
        else:
            y = np.asarray(raw, dtype=np.float32)
        if sr != 16000:
            y = soxr.resample(y, sr, 16000)
        dur = len(y) / 16000
        if dur < 1.0 or dur > 20.0:
            return None
        peak = float(np.abs(y).max() + 1e-9)
        clip = float((np.abs(y) > 0.99).mean())
        if peak < 0.5:
            y = y * (0.5 / peak)  # light level normalisation
        fr = librosa.util.frame(np.pad(y, (0, 400)), frame_length=400, hop_length=160)
        e = 10 * np.log10((fr ** 2).mean(0) + 1e-10)
        snr = float(np.percentile(e, 95) - np.percentile(e, 10))
        act = e > (np.percentile(e, 95) - 30)
        f0 = librosa.yin(y, fmin=60, fmax=500, sr=16000, frame_length=1024, hop_length=160)
        n = min(len(f0), len(act))
        v = f0[:n][act[:n]]
        st = 12 * np.log2(v / 100.0) if len(v) > 5 else np.array([0.0])
        k = max(1, len(st) // 5)
        sf.write(path, np.clip(y, -1, 1), 16000, subtype="PCM_16")
        return {"dur": round(dur, 3), "rms_db": round(float(np.median(e[act])) if act.any() else -60.0, 2),
                "snr_db": round(snr, 2), "clip": round(clip, 5), "f0_st": round(float(np.median(st)), 3),
                "f0_sd": round(float(st.std()), 3),
                "f0_end": round(float(np.median(st[-k:]) - np.median(st[k:-k] if len(st) > 3 * k else st)), 3)}
    except Exception as ex:  # noqa: BLE001
        return {"error": repr(ex)[:200]}


@app.function(image=img_data, cpu=16, memory=65536, timeout=3600, retries=0, volumes={"/work": work})
def prep_ds(ds: str) -> dict:
    import random
    import re
    import subprocess
    import time
    from multiprocessing import Pool

    import pyarrow.parquet as pq
    from huggingface_hub import HfApi, hf_hub_download, snapshot_download

    t0 = time.time()
    c = DS[ds]
    loc = Path(f"/tmp/d/{ds}")
    loc.mkdir(parents=True, exist_ok=True)
    rows, hours, per_spk, errs = [], 0.0, {}, 0
    cap = c.get("cap_h", 1e9) * 3600
    pool = Pool(15)

    def add(items):  # items: list of (raw, sr, text, spk, label, uid)
        nonlocal hours, errs
        res = pool.map(_feat, [(r, s, str(loc / f"{u}.wav")) for r, s, _, _, _, u in items], chunksize=4)
        for (r, s, tx, sp, lb, u), f in zip(items, res):
            if f is None:
                continue
            if "error" in f:
                errs += 1
                continue
            rows.append({"id": u, "ds": ds, "lang": c["lang"], "spk": f"{ds}:{sp}", "text": tx, "label": lb, **f})
            hours += f["dur"]
            per_spk[sp] = per_spk.get(sp, 0) + f["dur"]

    if ds == "nile":
        p = snapshot_download(c["repo"], repo_type="dataset", allow_patterns=["metadata*.csv", "wavs/*"],
                              local_dir="/tmp/nile")
        meta = [ln.split("|") for f in sorted(Path(p).glob("metadata*.csv")) if "eval" not in f.name
                for ln in f.read_text(encoding="utf-8").splitlines()]
        meta = [m for m in meta if len(m) >= 3 and m[0] != "audio_file" and Path(m[0]).stem not in NILE_REFS]
        random.Random(0).shuffle(meta)
        for i in range(0, len(meta), 400):
            if hours > cap:
                break
            add([(f"{p}/{a}", None, tx.strip(), sp.strip(), None, f"nile_{Path(a).stem}") for a, tx, sp, *_ in
                 meta[i:i + 400]])
    else:
        files = [f for f in HfApi().list_repo_files(c["repo"], repo_type="dataset", revision=c.get("rev"))
                 if re.match(c["pat"], f) and f.endswith(".parquet")]
        random.Random(0).shuffle(files)
        nfile = 0
        for f in files:
            if hours > cap:
                break
            lp = hf_hub_download(c["repo"], f, repo_type="dataset", revision=c.get("rev"))
            pf = pq.ParquetFile(lp)
            for b in pf.iter_batches(batch_size=256):
                d = b.to_pylist()
                items = []
                for i, r in enumerate(d):
                    if c.get("only") and r.get(c["only"][0]) != c["only"][1]:
                        continue
                    sp = str(r.get(c["spk"])) if c.get("spk") else c["spk_fixed"]
                    if c.get("cap_spk_h") and sp.startswith("ar-XA") and per_spk.get(sp, 0) > c["cap_spk_h"] * 3600:
                        continue
                    a = r[c.get("audio", "audio")]
                    if isinstance(a, dict):
                        raw, sr = a.get("bytes"), None
                        if raw is None and a.get("array") is not None:
                            raw, sr = a["array"], a.get("sampling_rate")
                    else:
                        raw, sr = a, int(r.get("sampling_rate") or 16000)
                    tx = (r.get(c["text"]) or "").strip()
                    if not tx or raw is None:
                        continue
                    items.append((raw, sr, tx, sp, r.get(c["label"]) if c.get("label") else None,
                                  f"{ds}_{nfile:03d}_{len(rows) + len(items):06d}"))
                add(items)
                if hours > cap:
                    break
            nfile += 1
            os.remove(lp)
    pool.close()
    out = Path(f"{FT}/data")
    out.mkdir(parents=True, exist_ok=True)
    subprocess.run(["tar", "-cf", f"{out}/{ds}.tar", "-C", "/tmp/d", ds], check=True)
    with open(f"{out}/{ds}.jsonl", "w", encoding="utf-8") as fh:
        for r in rows:
            fh.write(json.dumps(r, ensure_ascii=False) + "\n")
    work.commit()
    return {"ds": ds, "clips": len(rows), "hours": round(hours / 3600, 2), "speakers": len(per_spk), "errors": errs,
            "s": round(time.time() - t0), "labels": sorted({r["label"] for r in rows if r["label"]})[:40]}


def _strip_diac(s):
    import re
    return re.sub("[ً-ْٰـ]", "", s)


def _diacritiser():
    import torch
    from transformers import AutoModel, AutoTokenizer
    tok = AutoTokenizer.from_pretrained(TASHKEEL[0], revision=TASHKEEL[1])
    m = AutoModel.from_pretrained(TASHKEEL[0], revision=TASHKEEL[1], trust_remote_code=True).float().cuda().eval()

    def run(texts):
        with torch.inference_mode():
            return m.diacritize([_strip_diac(t) for t in texts], tokenizer=tok, batch_size=64)
    return run


@app.function(image=img_vox, gpu="L4", cpu=8, memory=32768, timeout=3600, retries=0, volumes={"/work": work})
def tag_ds(ds: str, part: int = 0, nparts: int = 1) -> dict:
    """emotion2vec+ (utterance level) for each clip of one dataset slice; FLEURS text gets tashkeel here too."""
    import subprocess
    import time

    from funasr import AutoModel
    from huggingface_hub import snapshot_download

    t0 = time.time()
    rows = [json.loads(ln) for ln in open(f"{FT}/data/{ds}.jsonl", encoding="utf-8")][part::nparts]
    subprocess.run(["tar", "-xf", f"{FT}/data/{ds}.tar", "-C", "/tmp"], check=True)
    out = {}
    if DS[ds].get("diac"):
        dz = _diacritiser()
        txt = dz([r["text"] for r in rows])
        for r, t in zip(rows, txt):
            out.setdefault(r["id"], {})["text_diac"] = t
    md = snapshot_download(E2V[0], revision=E2V[1])
    m = AutoModel(model=md, disable_update=True, log_level="ERROR")
    for i in range(0, len(rows), 64):
        b = rows[i:i + 64]
        res = m.generate([f"/tmp/{ds}/{r['id']}.wav" for r in b], granularity="utterance", extract_embedding=False)
        for r, x in zip(b, res):
            sc = {lab.split("/")[-1]: round(float(s), 4) for lab, s in zip(x["labels"], x["scores"])}
            out.setdefault(r["id"], {})["e2v"] = sc
    with open(f"{FT}/data/{ds}.tags{part}.jsonl", "w", encoding="utf-8") as fh:
        for k, v in out.items():
            fh.write(json.dumps({"id": k, **v}, ensure_ascii=False) + "\n")
    work.commit()
    return {"ds": ds, "part": part, "n": len(out), "s": round(time.time() - t0)}


@app.function(image=img_vox, gpu="L4", cpu=4, memory=16384, timeout=1200, retries=0, volumes={"/work": work})
def diac_eval(sents: dict) -> dict:
    """fully diacritised fusha eval sentences (the tutor model will write tashkeel)"""
    dz = _diacritiser()
    for key in ("base", "emo"):
        fu = [s for s in sents[key] if s["set"] == "fusha"]
        for s, t in zip(fu, dz([s["text"] for s in fu])):
            s["text_plain"], s["text"] = s["text"], t
    Path(FT).mkdir(parents=True, exist_ok=True)
    Path(f"{FT}/eval_sentences.json").write_text(json.dumps(sents, ensure_ascii=False, indent=1))
    work.commit()
    return sents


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


@app.function(image=img_vox, gpu="L40S", cpu=4, memory=32768, timeout=3600, retries=0, scaledown_window=2,
              volumes={"/work": work})
def gen_eval(variant: str, lora: str = "") -> dict:
    """phase-1 sentences (fusha diacritised) x male / female + the emotion set in 5 moods; the same calm reference
    clip for every mood, so only the mood tag can change the delivery. Streaming: time to first chunk."""
    import secrets
    import subprocess
    import time
    import traceback

    import numpy as np
    import torch
    from huggingface_hub import snapshot_download
    from voxcpm import VoxCPM

    work.reload()
    sents = json.loads(Path(f"{FT}/eval_sentences.json").read_text())
    jobs = []
    for s in sents["base"]:
        for g in ("m", "f"):
            jobs.append({**s, "mood": "neutral", "gender": g})
    for s in sents["emo"]:
        for mo in EVAL_MOODS:
            for g in ("m", "f"):
                jobs.append({**s, "sid": f"{s['sid']}_{mo}", "mood": mo, "gender": g})
    t = time.time()
    md = snapshot_download("openbmb/VoxCPM2", revision=VOX_REV)
    kw = {"lora_weights_path": f"{FT}/ckpt/{lora}"} if lora else {}
    m = VoxCPM.from_pretrained(md, load_denoiser=False, optimize=True, **kw)
    sr = m.tts_model.sample_rate
    info = {"variant": variant, "lora": lora, "load_s": round(time.time() - t, 1), "sr": sr}

    def ref(j):
        return f"/work/voice/refs/{'en' if j['set'] == 'en' else 'ar'}_{j['gender']}_calm.wav"

    def gen(j):
        t0 = time.perf_counter()
        first, ch = None, []
        for c in m.generate_streaming(text=PREFIX[j["mood"]] + j["text"], reference_wav_path=ref(j), cfg_value=2.0,
                                      inference_timesteps=10):
            if first is None:
                first = time.perf_counter() - t0
            ch.append(np.asarray(c, dtype=np.float32).reshape(-1))
        return np.concatenate(ch), first, time.perf_counter() - t0
    for w in jobs[:2]:
        gen(w)
    od = Path(f"{FT}/eval/{variant}")
    od.mkdir(parents=True, exist_ok=True)
    clips = []
    for j in jobs:
        cid = secrets.token_hex(5)
        try:
            w, first, tot = gen(j)
            mp3, w16, secs = _mp3_wav16(w, sr)
            (od / f"{cid}.wav").write_bytes(w16)
            clips.append({"id": cid, "ok": True, "mp3": mp3, "ttfa_ms": round(first * 1000, 1),
                          "gen_ms": round(tot * 1000, 1), "audio_s": round(secs, 2), "rtf": round(tot / secs, 3),
                          "job": {k: j[k] for k in ("sid", "set", "text", "ref", "mood", "gender")}})
        except Exception:  # noqa: BLE001
            clips.append({"id": cid, "ok": False, "error": traceback.format_exc()[-400:], "job": j})
    info["gpu_peak_mb"] = round(torch.cuda.max_memory_allocated() / 2**20)
    info["nvsmi_mb"] = subprocess.run(["nvidia-smi", "--query-gpu=memory.used", "--format=csv,noheader,nounits"],
                                      capture_output=True, text=True).stdout.strip()
    work.commit()
    return {"info": info, "clips": clips}


@app.function(image=img_asr, gpu="L40S", cpu=4, memory=32768, timeout=3600, retries=0, scaledown_window=2,
              volumes={"/work": work})
def asr_eval(variant: str, items: list) -> dict:
    import soundfile as sf
    import torch
    from transformers import pipeline
    work.reload()
    p = pipeline("automatic-speech-recognition", model="openai/whisper-large-v3", torch_dtype=torch.float16,
                 device="cuda")
    out = {}
    for cid, lang in items:
        y, sr = sf.read(f"{FT}/eval/{variant}/{cid}.wav", dtype="float32")
        out[cid] = p({"raw": y, "sampling_rate": sr}, generate_kwargs={"language": lang, "task": "transcribe"})["text"]
    return out


@app.function(image=img_vox, gpu="L4", cpu=4, memory=16384, timeout=1800, retries=0, scaledown_window=2,
              volumes={"/work": work})
def emo_eval(variant: str, ids: list) -> dict:
    from funasr import AutoModel
    from huggingface_hub import snapshot_download
    work.reload()
    m = AutoModel(model=snapshot_download(E2V[0], revision=E2V[1]), disable_update=True, log_level="ERROR")
    out = {}
    for cid in ids:
        x = m.generate(f"{FT}/eval/{variant}/{cid}.wav", granularity="utterance", extract_embedding=True)[0]
        out[cid] = {"scores": {lab.split("/")[-1]: round(float(s), 4) for lab, s in zip(x["labels"], x["scores"])},
                    "emb": [round(float(v), 5) for v in x["feats"].reshape(-1)]}
    return out


@app.local_entrypoint()
def prep(out: str = "out", dsets: str = ""):
    names = [d for d in (dsets.split(",") if dsets else DS)]
    od = Path(out)
    od.mkdir(parents=True, exist_ok=True)
    res = {}
    for r in prep_ds.map(names, return_exceptions=True, order_outputs=False):
        r = r if isinstance(r, dict) else {"error": repr(r)[:400]}
        print("PREP " + json.dumps(r, ensure_ascii=False), flush=True)
        res[r.get("ds", "?")] = r
    (od / "prep.json").write_text(json.dumps(res, ensure_ascii=False, indent=1))


@app.local_entrypoint()
def evalrun(out: str = "out", variant: str = "base", lora: str = "", sents: str = "avatar-hybrid/voice/eval_sentences.json"):
    """clips + manifest + metrics for one variant (base = VoxCPM2 as published)."""
    od = Path(out)
    (od / "clips").mkdir(parents=True, exist_ok=True)
    s = diac_eval.remote(json.loads(Path(sents).read_text()))
    print("DIAC " + json.dumps([x["text"] for x in s["base"] + s["emo"] if x["set"] == "fusha"], ensure_ascii=False),
          flush=True)
    r = gen_eval.remote(variant, lora)
    man, met = {}, {"info": r["info"], "clips": {}}
    for c in r["clips"]:
        j = c.pop("job")
        if c.get("mp3"):
            (od / "clips" / f"{c['id']}.mp3").write_bytes(c.pop("mp3"))
        man[c["id"]] = {"variant": variant, "gender": j["gender"], "language": j["set"], "sentence": j["text"],
                        "sid": j["sid"], "mood": j["mood"], "cer_ref": j.get("ref")}
        met["clips"][c["id"]] = c
    (od / f"manifest_{variant}.json").write_text(json.dumps(man, ensure_ascii=False, indent=1))
    (od / f"metrics_{variant}.json").write_text(json.dumps(met, ensure_ascii=False, indent=1))
    ok = [c for c in met["clips"].values() if c.get("ok")]
    print("GEN " + json.dumps({"variant": variant, "ok": len(ok), "bad": len(met["clips"]) - len(ok),
                               "info": r["info"]}), flush=True)
    a = asr_eval.spawn(variant, [[k, "en" if man[k]["language"] == "en" else "ar"] for k in man
                                 if met["clips"][k].get("ok")])
    e = emo_eval.spawn(variant, [k for k in man if met["clips"][k].get("ok")])
    (od / f"asr_{variant}.json").write_text(json.dumps(a.get(), ensure_ascii=False, indent=1))
    (od / f"emo_{variant}.json").write_text(json.dumps(e.get()))
    print("EVAL done", flush=True)
