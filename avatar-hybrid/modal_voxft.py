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
          "angry": "(angry, tense and sharp tone)", "worried": "(worried, nervous and hesitant tone)",
          # v2: the rest of egyptian-emotion-tts's own labels, each with its own instruction
          "whisper": "(whispering)", "cold": "(cold, distant tone)", "slow": "(slow, drawn-out delivery)",
          "shouting": "(shouting loudly)", "disgusted": "(disgusted tone)", "tired": "(tired, weary tone)",
          "serious": "(serious, firm tone)", "playful": "(playful, teasing tone)", "urgent": "(urgent, hurried tone)",
          "sarcastic": "(sarcastic tone)"}
EGY_MAP = {"calm": "calm", "tender": "gentle", "excited": "excited", "happy": "happy", "sad": "sad", "angry": "angry",
           "fearful": "worried", "nervous": "worried", "neutral": "neutral", "whisper": "whisper", "cold": "cold",
           "slow": "slow", "shouting": "shouting", "disgusted": "disgusted", "tired": "tired", "serious": "serious",
           "playful": "playful", "urgent": "urgent", "sarcastic": "sarcastic"}
QWEN_MAP = {"neutral": "neutral", "happy": "happy", "sad": "sad", "frustrated": "angry", "sarcastic": "sarcastic"}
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
    scale = 1.0
    if ":" in lora:  # "<run>/<step>:<scale>": the same LoRA at a lower strength (alpha scaled in a /tmp copy)
        lora, scale = lora.split(":")[0], float(lora.split(":")[1])
    kw = {"lora_weights_path": f"{FT}/ckpt/{lora}"} if lora else {}
    if lora and scale != 1.0:
        import shutil
        shutil.copytree(f"{FT}/ckpt/{lora}", "/tmp/lora_s", dirs_exist_ok=True)
        from safetensors.torch import load_file, save_file
        print("LORA_CFG", Path("/tmp/lora_s/lora_config.json").read_text()[:400], flush=True)
        sd = load_file("/tmp/lora_s/lora_weights.safetensors")
        nb = [k for k in sd if "lora_b" in k.lower()]
        assert nb, list(sd)[:5]
        for k in nb:  # the LoRA update is B @ A: scaling B scales the whole update
            sd[k] = (sd[k].float() * scale).to(sd[k].dtype).contiguous()
        save_file(sd, "/tmp/lora_s/lora_weights.safetensors")
        print("LORA_SCALED", scale, len(nb), "of", len(sd), flush=True)
        kw = {"lora_weights_path": "/tmp/lora_s"}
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


# ---------------------------------------------------------------------------------------------------------------
# build: moods + balanced manifests
BUDGET = {  # hours per dataset
    "smoke": {"clartts": 0.05, "arvoice": 0.05, "nile": 0.05, "egyemo": 0.05, "vctk": 0.05, "qwenemo": 0.05},
    "quick": {"clartts": 3, "arvoice": 4, "fleurs": 1.5, "egyemo": 9, "libritts": 2.5, "hifi": 1,
              "lj": 0.5, "qwenemo": 3},  # NileTTS / VCTK were still downloading: their hours moved to egyemo / libritts
    "emo": {"egyemo": 18, "qwenemo": 9, "clartts": 3, "arvoice": 4, "fleurs": 1.5, "nile": 4, "libritts": 2,
            "hifi": 1, "lj": 0.5, "vctk": 1},
    "full": {"clartts": 12, "arvoice": 20, "fleurs": 5, "nile": 20, "egyemo": 25, "libritts": 10, "hifi": 7,
             "lj": 5, "vctk": 7, "qwenemo": 10},
}
KW = [("excit", "excited"), ("enthus", "excited"), ("happ", "happy"), ("joy", "happy"), ("cheer", "happy"),
      ("prais", "happy"), ("proud", "happy"), ("gentle", "gentle"), ("tender", "gentle"), ("soft", "gentle"),
      ("kind", "gentle"), ("warm", "gentle"), ("reassur", "gentle"), ("calm", "calm"), ("relax", "calm"),
      ("serene", "calm"), ("curio", "curious"), ("wonder", "curious"), ("inquis", "curious"), ("interest", "curious"),
      ("surpri", "excited"), ("sad", "sad"), ("melanch", "sad"), ("frustr", "angry"), ("ang", "angry"),
      ("annoy", "angry"), ("nerv", "worried"), ("fear", "worried"), ("anx", "worried"), ("worr", "worried"),
      ("hesit", "worried"), ("neutral", "neutral")]


def _mood(r, z, tag, strict=False):
    q = r["text"].rstrip().endswith(("?", "؟"))
    lab = (r.get("label") or "").lower()
    if lab and not strict:
        for k, mo in KW:
            if k in lab:
                return mo
        if r["ds"] in ("qwenemo",):
            return None  # e.g. sarcastic: not a teacher mood, dropped
    e = (tag or {}).get("e2v") or {}
    if strict:  # v2: a mood tag only where the label is reliable; everything else trains untagged
        if r["ds"] == "egyemo" and lab in EGY_MAP:
            return "curious" if lab == "surprised" and q else EGY_MAP[lab]
        if r["ds"] == "egyemo" and lab == "surprised":
            return "excited"
        if r["ds"] == "qwenemo":
            return QWEN_MAP.get(lab)
        top = max(e, key=e.get) if e else "neutral"
        if top != "neutral" and e.get(top, 0) >= 0.8:
            return {"happy": "happy", "sad": "sad", "angry": "angry", "disgusted": "angry", "fearful": "worried",
                    "surprised": "curious" if q else "excited"}.get(top, "neutral")
        if q and r.get("f0_end", 0) > 1.0:
            return "curious"
        if r["ds"] in ("clartts", "lj", "hifi", "libritts") and z["r"] < -0.7:
            return "calm"
        return "neutral"
    if not e:
        return "neutral"
    top = max(e, key=e.get)
    if top == "happy":
        return "excited" if (z["e"] > 0.7 and z["f"] > 0.5) or z["sd"] > 1.2 else "happy"
    if top == "surprised":
        return "curious" if q else "excited"
    if top == "sad":
        return "sad"
    if top in ("angry", "disgusted"):
        return "angry"
    if top == "fearful":
        return "worried"
    if q or r.get("f0_end", 0) > 2.0:
        return "curious"
    if z["e"] < -0.6 and z["r"] < -0.2:
        return "gentle"
    if z["r"] < -0.3:
        return "calm"
    return "neutral"


@app.function(image=img_data, cpu=4, memory=32768, timeout=1800, retries=0, volumes={"/work": work})
def build_man(name: str, budget: str) -> dict:
    import random
    from collections import Counter, defaultdict

    work.reload()
    rnd = random.Random(0)
    rows, tags = [], {}
    for ds in DS:
        p = Path(f"{FT}/data/{ds}.jsonl")
        if not p.exists():
            continue
        rows += [json.loads(ln) for ln in open(p, encoding="utf-8")]
        for tp in Path(f"{FT}/data").glob(f"{ds}.tags*.jsonl"):
            for ln in open(tp, encoding="utf-8"):
                t = json.loads(ln)
                tags[t["id"]] = t
    # speaker-relative prosody
    by = defaultdict(list)
    for r in rows:
        r["rate"] = len(_strip_diac(r["text"]).replace(" ", "")) / max(0.5, r["dur"])
        by[r["spk"]].append(r)

    import numpy as np
    for sp, rs in by.items():
        ms = {}
        for k in ("f0_st", "rms_db", "rate", "f0_sd"):
            a = np.array([float(r[k]) for r in rs])
            ms[k] = (float(a.mean()), float(a.std()))
        for r in rs:
            r["z"] = {z: (0.0 if ms[k][1] < 1e-6 else (float(r[k]) - ms[k][0]) / ms[k][1])
                      for z, k in (("f", "f0_st"), ("e", "rms_db"), ("r", "rate"), ("sd", "f0_sd"))}
    # quality filter
    fl = sorted(r["snr_db"] for r in rows if r["ds"] == "fleurs")
    fl_cut = fl[int(len(fl) * 0.3)] if fl else 0
    keep, drop = [], Counter()
    for r in rows:
        if r["clip"] > 0.01 or r["snr_db"] < 15:
            drop["clip_or_snr"] += 1
            continue
        if r["ds"] == "fleurs":
            if r["snr_db"] < fl_cut:
                drop["fleurs_low_snr"] += 1
                continue
            t = tags.get(r["id"], {}).get("text_diac")
            if not t:
                drop["fleurs_no_diac"] += 1
                continue
            r["text"] = t
        if r["rate"] > 30 or r["rate"] < 3:
            drop["rate"] += 1
            continue
        r["mood"] = _mood(r, r["z"], tags.get(r["id"]), strict=budget.startswith("emo"))
        if r["mood"] is None:
            drop["mood_none"] += 1
            continue
        keep.append(r)
    # balanced pick: emotional clips first (weighted), up to each dataset's hours
    sel = []
    for ds, h in BUDGET[budget].items():
        cand = [r for r in keep if r["ds"] == ds]
        cand.sort(key=lambda r: rnd.random() ** (1.0 / (1.0 if r["mood"] in ("neutral", "calm") else 4.0)),
                  reverse=True)
        tot = 0.0
        for r in cand:
            if tot > h * 3600:
                break
            sel.append(r)
            tot += r["dur"]
    # reference clip: another clip of the same speaker, calm / neutral when possible
    pool = defaultdict(list)
    for r in keep:
        if r["mood"] in ("neutral", "calm") and 2.0 < r["dur"] < 12:
            pool[r["spk"]].append(r)
    out, val = [], []
    rnd.shuffle(sel)
    for i, r in enumerate(sel):
        e = {"audio": f"/data/{r['ds']}/{r['id']}.wav", "text": PREFIX[r["mood"]] + r["text"]}
        cands = pool.get(r["spk"], [])
        if r["ds"] != "fleurs" and len(cands) > 1 and rnd.random() < 0.8:
            x = rnd.choice(cands)
            while x["id"] == r["id"]:
                x = rnd.choice(cands)
            e["ref_audio"] = f"/data/{r['ds']}/{x['id']}.wav"
        (val if i < 64 else out).append(e)
    d = Path(f"{FT}/man/{name}")
    d.mkdir(parents=True, exist_ok=True)
    for fn, lst in (("train.jsonl", out), ("val.jsonl", val)):
        with open(d / fn, "w", encoding="utf-8") as fh:
            for e in lst:
                fh.write(json.dumps(e, ensure_ascii=False) + "\n")
    hrs = defaultdict(float)
    for r in sel:
        hrs[f"ds:{r['ds']}"] += r["dur"] / 3600
        hrs[f"lang:{r['lang']}"] += r["dur"] / 3600
        hrs[f"mood:{r['mood']}"] += r["dur"] / 3600
    allm = Counter(r["mood"] for r in keep)
    raw = {ds: Counter(r.get("label") for r in rows if r["ds"] == ds and r.get("label")).most_common(40)
           for ds in ("egyemo", "qwenemo")}
    stats = {"name": name, "train": len(out), "val": len(val), "hours": {k: round(v, 2) for k, v in sorted(hrs.items())},
             "dropped": dict(drop), "kept_moods_all": dict(allm), "tagged": len(tags),
             "with_ref": sum(1 for e in out if "ref_audio" in e), "datasets": sorted({r["ds"] for r in sel}), "raw_labels": raw}
    (d / "stats.json").write_text(json.dumps(stats, ensure_ascii=False, indent=1))
    work.commit()
    return stats


# ---------------------------------------------------------------------------------------------------------------
@app.function(image=img_vox, gpu="H100:4", cpu=32, memory=262144, timeout=4 * 3600, retries=0, volumes={"/work": work})
def train_lora(run: str, man: str, ngpu: int = 4, max_steps: int = 1200, batch: int = 8, lr: float = 1e-4,
               rank: int = 32, max_minutes: int = 90, save_every: int = 300, resume_from: str = "") -> dict:
    import shutil
    import subprocess
    import threading
    import time

    from huggingface_hub import snapshot_download

    t0 = time.time()
    work.reload()
    md = Path(f"{FT}/man/{man}")
    st = json.loads((md / "stats.json").read_text())
    Path("/data").mkdir(exist_ok=True)
    for ds in st["datasets"]:
        subprocess.run(["tar", "-xf", f"{FT}/data/{ds}.tar", "-C", "/data"], check=True)
    for fn in ("train.jsonl", "val.jsonl"):
        shutil.copy(md / fn, f"/tmp/{fn}")
    t_data = time.time() - t0
    pre = snapshot_download("openbmb/VoxCPM2", revision=VOX_REV)
    loc = Path(f"/ckpt/{run}")
    if resume_from:  # warm start from an earlier run's LoRA (copied as this run's latest)
        shutil.copytree(f"{FT}/ckpt/{resume_from}", loc / "latest")
        for fn in ("training_state.json", "optimizer.pth", "scheduler.pth"):  # weights only: a fresh schedule
            (loc / "latest" / fn).unlink(missing_ok=True)
    cfg = {"pretrained_path": pre, "train_manifest": "/tmp/train.jsonl", "val_manifest": "/tmp/val.jsonl",
           "sample_rate": 16000, "out_sample_rate": 48000, "batch_size": batch, "grad_accum_steps": 1,
           "num_workers": 6, "preprocessing_num_workers": 16, "num_iters": max_steps, "log_interval": 10,
           "valid_interval": max(save_every * 2, 200), "save_interval": save_every, "learning_rate": lr,
           "weight_decay": 0.01, "warmup_steps": min(100, max_steps // 10), "max_steps": max_steps,
           "max_batch_tokens": 8192, "max_grad_norm": 1.0, "save_path": str(loc), "tensorboard": "/tmp/tb",
           "lambdas": {"loss/diff": 1.0, "loss/stop": 1.0},
           "lora": {"enable_lm": True, "enable_dit": True, "enable_proj": False, "r": rank, "alpha": rank,
                    "dropout": 0.0}}
    import re
    # YAML reads 5e-05 as a string: write small numbers as plain decimals
    Path("/tmp/cfg.yaml").write_text(re.sub(r"\d(?:\.\d+)?e-\d+", lambda m: format(float(m.group(0)), ".10f"),
                                            json.dumps(cfg)))
    dst = Path(f"{FT}/ckpt/{run}")
    stop = threading.Event()

    def sync():
        while not stop.wait(300):
            _sync(loc, dst)

    def _log_tail():
        p = loc / "train.log"
        return p.read_text().splitlines()[-3:] if p.exists() else []
    th = threading.Thread(target=sync, daemon=True)
    th.start()
    cmd = ["torchrun", f"--nproc_per_node={ngpu}", "/opt/VoxCPM/scripts/train_voxcpm_finetune.py",
           "--config_path", "/tmp/cfg.yaml"] if ngpu > 1 else \
        ["python", "/opt/VoxCPM/scripts/train_voxcpm_finetune.py", "--config_path", "/tmp/cfg.yaml"]
    p = subprocess.Popen(cmd, cwd="/opt/VoxCPM", stdout=subprocess.PIPE, stderr=subprocess.STDOUT, text=True)
    last, killed, lines = time.time(), False, []
    for ln in p.stdout:
        if "requires_grad" in ln or " True\n" == ln[-6:]:
            continue
        lines.append(ln.rstrip())
        if "Traceback" in ln or "Error" in ln or "step" in ln.lower() and time.time() - last > 60:
            print("TRAIN " + ln.rstrip()[:300], flush=True)
            last = time.time()
        if time.time() - t0 > max_minutes * 60 and not killed:
            print("TRAIN time cap reached: stopping", flush=True)
            p.terminate()
            killed = True
    rc = p.wait()
    stop.set()
    _sync(loc, dst)
    Path(f"{dst}/stdout_tail.txt").write_text("\n".join(lines[-300:]))
    work.commit()
    steps = sorted(x.name for x in dst.glob("step_*"))
    return {"run": run, "rc": rc, "killed_at_cap": killed, "data_s": round(t_data), "total_s": round(time.time() - t0),
            "ckpts": steps, "log_tail": _log_tail(), "out_tail": lines[-15:]}


def _sync(src: Path, dst: Path):
    import shutil
    if not src.exists():
        return
    dst.mkdir(parents=True, exist_ok=True)
    for f in src.rglob("*"):
        if f.is_file() and not f.name.endswith((".pth",)):  # optimizer state stays local
            t = dst / f.relative_to(src)
            t.parent.mkdir(parents=True, exist_ok=True)
            if not t.exists() or t.stat().st_mtime < f.stat().st_mtime:
                shutil.copy2(f, t)
    work.commit()


@app.local_entrypoint()
def tag(out: str = "out", dsets: str = "", parts: int = 1):
    names = dsets.split(",") if dsets else list(DS)
    args = [(d, i, parts if d in ("egyemo", "nile", "arvoice", "libritts", "clartts") else 1)
            for d in names for i in range(parts if d in ("egyemo", "nile", "arvoice", "libritts", "clartts") else 1)]
    for r in tag_ds.starmap(args, return_exceptions=True, order_outputs=False):
        print("TAG " + json.dumps(r if isinstance(r, dict) else {"error": repr(r)[:400]}, ensure_ascii=False),
              flush=True)


@app.local_entrypoint()
def build(out: str = "out", names: str = "quick:quick"):
    for nb in names.split(","):
        n, b = nb.split(":")
        print("BUILD " + json.dumps(build_man.remote(n, b), ensure_ascii=False), flush=True)


@app.local_entrypoint()
def train(out: str = "out", run: str = "q1", man: str = "quick", gpus: str = "H100:4", ngpu: int = 4,
          max_steps: int = 1200, batch: int = 8, minutes: int = 90, save_every: int = 300, resume_from: str = "",
          lr: float = 1e-4):
    f = train_lora.with_options(gpu=gpus)
    r = f.remote(run, man, ngpu=ngpu, max_steps=max_steps, batch=batch, max_minutes=minutes, save_every=save_every,
                 resume_from=resume_from, lr=lr)
    print("TRAINED " + json.dumps(r, ensure_ascii=False), flush=True)


# 6 Dec (coordinator): publish fine-tune checkpoints to the live voice's own volume "enara-voice" (deploy/modal/enara-voice
# reads /voice/lora/<name>). Each copy holds lora_weights.safetensors + lora_config.json; a strength < 1 is baked into a
# copy by scaling the LoRA B matrices (the update is B @ A), so the live app can load it as is.
voicevol = modal.Volume.from_name("enara-voice", create_if_missing=True)


@app.function(image=img_vox, cpu=2, memory=8192, timeout=900, volumes={"/work": work, "/voice": voicevol})
def publish_lora(src: str, name: str, scale: float = 1.0) -> dict:
    import hashlib
    import shutil

    from safetensors.torch import load_file, save_file
    work.reload()
    s, d = Path(f"{FT}/ckpt/{src}"), Path(f"/voice/lora/{name}")
    d.mkdir(parents=True, exist_ok=True)
    shutil.copy(s / "lora_config.json", d / "lora_config.json")
    sd = load_file(str(s / "lora_weights.safetensors"))
    nb = [k for k in sd if "lora_b" in k.lower()]
    assert nb, list(sd)[:5]
    if scale != 1.0:
        for k in nb:
            sd[k] = (sd[k].float() * scale).to(sd[k].dtype).contiguous()
    save_file(sd, str(d / "lora_weights.safetensors"))
    meta = {"from": f"avatar-hybrid-work:{FT}/ckpt/{src}", "scale": scale, "tensors": len(sd), "scaled_b": len(nb),
            "sha256": hashlib.sha256((d / "lora_weights.safetensors").read_bytes()).hexdigest()}
    (d / "source.json").write_text(json.dumps(meta, indent=1))
    voicevol.commit()
    print("PUBLISHED", name, json.dumps(meta), sorted(p.name for p in d.iterdir()), flush=True)
    return meta


@app.local_entrypoint()
def publish(out: str = "out", items: str = "e1/step_0001400:e1_s1400:1.0,e1/step_0001400:e1_s1400_half:0.5"):
    for it in items.split(","):
        src, name, sc = it.split(":")
        print("PUBLISH", json.dumps(publish_lora.remote(src, name, float(sc))), flush=True)
