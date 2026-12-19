"""Generated training footage of the live teacher (pilot, 7 Dec 2026): talking + listening clips of the SAME man,
same lighting and framing as the factory start frame (/work/avbody2/start.png, 1280x1088), made by our own
generators, then checked automatically. Purpose: data for (1) a MuseTalk fine-tune on this teacher (sharper mouth,
visible teeth, more lip opening) and (2) real listening clips (nods, blinks, glances, small smiles) instead of the
looped listen clip.

    GF_STAGE=pilot modal run avatar-hybrid/genfoot.py --out out      (run by .github/workflows/avatar-genfoot.yml)

Generators (both already proven in the factory branch claude/avatar-live-factory, modal_hybrid.py):
  talk    H100  LongCat-Video-Avatar 1.6 (Meituan, MIT): audio + image -> video, 25 fps, 8-step distill (lc_run).
                The factory's body-clip model (Wan2.2 I2V-A14B + Lightning) has no audio input, so it cannot make
                lip-synced talking, which a MuseTalk fine-tune needs.
  listen  H100  Wan2.2 I2V-A14B + Lightning 4 steps (the factory's waist-up body clip generator, _ab_gen / gen_f):
                start.png window, first-last-frame anchored to start.png (clips chain like the gesture clips).
  qc      CPU   per clip: identity (facenet-pytorch VGGFace2 embedding + DINOv2-small face-crop embedding, cosine
                vs the start frame), teeth / mouth-opening (mouth-region pixel heuristic on MTCNN landmarks), wall
                flicker + lighting drift (static wall patch), face crop size, face jumps; contact sheet + montage.
Volume: avatar-hybrid-work (/work); outputs under /work/genfoot/<run>/ (clips stay there, only small files return).
Every function prints `SPEND <stage> <usd>` from Modal list prices. No secret is read or printed here.

Teacher factory (claude/lms-avatar-factory, avatar-hybrid/factory/modal_teacher.py) reuses talk / Listen / qc_clip
for any teacher: GF_STAGE=factory_talk builds the LongCat and QC images, factory_listen the Wan2.2 one (never the
in-process voice: the factory speaks through the deployed enara-voice); a job / clip may carry its own "start" image
(the teacher's 544x704 crop on the volume; default START, today's teacher) and its speech as bytes ("wav_b").
GF_CONFIG = another config file (default genfoot.json; none needed under the factory).
"""
import io
import json
import math
import os
import sys
import time
from pathlib import Path

import modal

HERE = Path(__file__).parent
EXT = HERE.parent / "ext" / "avatar-hybrid"  # factory sources at the commit pinned in genfoot.json (workflow)
_CFGP = Path(os.environ.get("GF_CONFIG") or HERE / "genfoot.json")
CFG = json.loads(_CFGP.read_text()) if modal.is_local() and _CFGP.exists() else {}  # runner side only; functions get args
APP = os.environ.get("GF_APP", "avatar-genfoot-pilot")
STAGE = os.environ.get("GF_STAGE", "pilot")
CPU_CORE_S, MEM_GIB_S = 0.0000131, 0.00000222
GPU_S = {"H200": 0.001261, "H100": 0.001097, "L40S": 0.000542, "L4": 0.000222}
IGN = ["**/__pycache__/**", "**/*.pyc"]
START = "/work/avbody2/start.png"
A14B_PREP = "/work/a14b_light_bf16"
LC = "/work/longcat"

app = modal.App(APP)
work = modal.Volume.from_name("avatar-hybrid-work")

lc_image = wan_image = qc_image = voice_image = modal.Image.debian_slim()  # placeholders (built only when needed)
VOX_SHA = "300e4260b509066151d623dc9c0aa922cf82232b"  # OpenBMB/VoxCPM code, as deploy/modal/enara-voice (single engine)
VOX_REV = "7936080b41163874f38610f46f438e2c0757f9fd"  # openbmb/VoxCPM2 weights, as enara-voice
VOICE_LORA = "/voice/lora/e1_s1400"  # the live voice's fine-tune (deploy/modal/enara-voice/config.json "lora")
VREFS = "/work/voice/refs"  # the live voice's reference clips ({ar,en}_m_calm.wav)
PREFIX = {"neutral": "", "calm": "(calm, slow and clear teaching tone)", "gentle": "(gentle, soft and kind tone)",
          "happy": "(happy, warm and praising tone)", "curious": "(curious, interested questioning tone)",
          "excited": "(excited, energetic and enthusiastic tone)"}  # enara-voice PREFIX (same as the training)
FULL_STAGES = ("full", "full_talk", "full_listen", "full_qc")
GEN_STAGES = ("full", "full_talk", "full_listen")


def _vox_prefetch():
    from huggingface_hub import snapshot_download
    snapshot_download("openbmb/VoxCPM2", revision=VOX_REV, local_dir="/models/VoxCPM2")


if modal.is_local() and STAGE in ("pilot", "talk", "factory_talk") + GEN_STAGES:
    # LongCat-Video-Avatar 1.6, the factory's image (modal_hybrid._lc) step for step (cached layers)
    LC_REV = "58eb336edc5c8c63389838727e40b8c18434e54e"
    lc_image = (
        modal.Image.debian_slim(python_version="3.11")
        .apt_install("git", "ffmpeg", "libgl1", "libglib2.0-0", "libsndfile1")
        .pip_install("torch==2.8.0", "torchvision==0.23.0", "torchaudio==2.8.0",
                     index_url="https://download.pytorch.org/whl/cu128")
        .pip_install("https://github.com/Dao-AILab/flash-attention/releases/download/v2.8.3/"
                     "flash_attn-2.8.3+cu12torch2.8cxx11abiTRUE-cp311-cp311-linux_x86_64.whl")
        .pip_install("numpy==1.26.4", "transformers==4.41.0", "loguru==0.7.2", "diffusers==0.35.1", "einops==0.8.0",
                     "ftfy==6.2.0", "psutil==6.0.0", "av==12.0.0", "opencv-python-headless==4.9.0.80",
                     "imageio==2.37.0", "imageio-ffmpeg==0.6.0", "scikit-learn==1.6.1", "scikit-image==0.25.2",
                     "scipy==1.15.3", "soundfile==0.13.1", "soxr==0.5.0.post1", "librosa==0.11.0",
                     "audio-separator==0.30.2", "pyloudnorm==0.1.1", "nvidia-ml-py==13.580.65", "onnx==1.18.0",
                     "onnxruntime-gpu==1.20.2", "safetensors", "accelerate==1.10.1", "huggingface_hub==0.35.3",
                     "hf_transfer==0.1.9", "sentencepiece", "protobuf", "pyarrow==20.0.0", "packaging", "ninja")
        .run_commands(f"git clone -q https://github.com/meituan-longcat/LongCat-Video /opt/LongCat-Video && "
                      f"cd /opt/LongCat-Video && git checkout -q {LC_REV}")
        .env({"HF_HOME": "/work/hf", "HF_HUB_ENABLE_HF_TRANSFER": "1", "PYTHONUNBUFFERED": "1",
              "TOKENIZERS_PARALLELISM": "false"})
        .add_local_dir(HERE / "inputs" / "mtcmp", "/root/inputs/mtcmp", ignore=IGN)
        .add_local_file(HERE / "inputs" / "demo_m2_v2.wav", "/root/inputs/demo_m2_v2.wav")
    )
if modal.is_local() and STAGE in ("pilot", "listen", "factory_listen") + GEN_STAGES:
    # the factory's gen_image (modal_hybrid._gen) minus what the clips do not use; hyb/wan.py at the pinned commit
    wan_image = (
        modal.Image.debian_slim(python_version="3.11")
        .apt_install("ffmpeg", "libgl1", "libglib2.0-0")
        .pip_install(
            "torch==2.8.0", "torchvision==0.23.0", "diffusers==0.36.0", "transformers==4.57.1", "accelerate==1.10.1",
            "huggingface_hub==0.35.3", "hf_transfer==0.1.9", "ftfy==6.3.1", "sentencepiece==0.2.1",
            "safetensors==0.6.2", "Pillow==11.3.0", "numpy==2.2.6", "einops==0.8.1",
            "opencv-python-headless==4.12.0.88", "scipy==1.16.2",
        )
        .pip_install("peft==0.17.1")
        .env({"HF_HOME": "/work/hf", "HF_HUB_ENABLE_HF_TRANSFER": "1", "TOKENIZERS_PARALLELISM": "false",
              "PYTHONUNBUFFERED": "1"})
        .add_local_file(EXT / "hyb" / "wan.py", "/root/hyb/wan.py")
    )
if modal.is_local() and STAGE in ("full", "full_talk"):
    # our live voice: VoxCPM2 + the LoRA, enara-voice's "single" engine image (one sentence at a time)
    voice_image = (
        modal.Image.debian_slim(python_version="3.11")
        .apt_install("ffmpeg", "git", "libsndfile1")
        .run_commands(f"git clone -q https://github.com/OpenBMB/VoxCPM /opt/VoxCPM && cd /opt/VoxCPM && "
                      f"git checkout -q {VOX_SHA}", "pip install -q /opt/VoxCPM")
        .pip_install("soxr==0.5.0.post1", "hf_transfer==0.1.8", "huggingface_hub[hf_transfer]")
        .env({"HF_HUB_ENABLE_HF_TRANSFER": "1", "PYTHONUNBUFFERED": "1"})
        .run_function(_vox_prefetch)
    )
if modal.is_local() and STAGE in ("pilot", "qc", "preflight", "factory_talk") + FULL_STAGES:
    # QC: facenet-pytorch (MIT code; MTCNN + InceptionResnetV1 VGGFace2) and DINOv2-small (Apache-2.0); CPU only
    qc_image = (
        modal.Image.debian_slim(python_version="3.11")
        .apt_install("ffmpeg", "fonts-dejavu-core")
        .pip_install("torch==2.2.2", "torchvision==0.17.2", index_url="https://download.pytorch.org/whl/cpu")
        .pip_install("facenet-pytorch==2.6.0", "numpy==1.26.4", "Pillow==10.2.0", "transformers==4.44.2",
                     "huggingface_hub==0.24.6", "opencv-python-headless==4.10.0.84", "soundfile==0.12.1",
                     "requests==2.32.3", "tqdm")
        .env({"HF_HOME": "/work/hf", "PYTHONUNBUFFERED": "1", "TORCH_HOME": "/work/torch_home"})
    )


if modal.is_local() and STAGE.startswith("factory"):  # run from factory/modal_teacher.py: this module is not the
    # entrypoint, so Modal does not mount it by itself; the containers import it by name
    lc_image, wan_image, qc_image = (im.add_local_file(str(Path(__file__).resolve()), "/root/genfoot.py")
                                     for im in (lc_image, wan_image, qc_image))


# ------------------------------------------------------------------------------------------------ helpers
class Meter:
    def __init__(self, stage, cores, mem_gib, gpu=None):
        self.stage, self.t0 = stage, time.time()
        self.rate = cores * CPU_CORE_S + mem_gib * MEM_GIB_S + (GPU_S[gpu] if gpu else 0.0)

    def done(self, extra=None):
        s = time.time() - self.t0
        print(f"SPEND {self.stage} {s * self.rate:.4f} ({s:.0f}s)", flush=True)
        return {"stage": self.stage, "s": round(s, 1), "usd": round(s * self.rate, 4), **(extra or {})}


def _log(msg):
    print(time.strftime("%H:%M:%S", time.gmtime()), msg, flush=True)


def _jpg(im, q=88):
    b = io.BytesIO()
    im.convert("RGB").save(b, format="JPEG", quality=q)
    return b.getvalue()


def write_mp4(path, frames, fps, crf=12, preset="slow"):
    import subprocess

    import numpy as np

    frames = np.asarray(frames)
    n, h, w = frames.shape[:3]
    cmd = ["ffmpeg", "-y", "-hide_banner", "-loglevel", "error", "-f", "rawvideo", "-pix_fmt", "rgb24", "-s",
           f"{w}x{h}", "-r", str(fps), "-i", "-", "-c:v", "libx264", "-preset", preset, "-crf", str(crf),
           "-pix_fmt", "yuv420p", "-movflags", "+faststart", str(path)]
    subprocess.run(cmd, input=frames.tobytes(), check=True)


def read_mp4(path, every=1):
    import subprocess

    import numpy as np

    pr = subprocess.run(["ffprobe", "-v", "error", "-select_streams", "v:0", "-show_entries",
                         "stream=width,height,r_frame_rate", "-of", "csv=p=0", str(path)],
                        capture_output=True, text=True, check=True)
    w, h, r = pr.stdout.strip().split(",")[:3]
    a, b = (r.split("/") + ["1"])[:2]
    raw = subprocess.run(["ffmpeg", "-v", "error", "-i", str(path), "-f", "rawvideo", "-pix_fmt", "rgb24", "-"],
                         capture_output=True, check=True).stdout
    arr = np.frombuffer(raw, np.uint8).reshape(-1, int(h), int(w), 3)
    return arr[::every], float(a) / float(b)


# ------------------------------------------------------------------------------------------------ preflight
@app.function(image=qc_image, cpu=2, memory=4096, timeout=600,
              volumes={"/work": work, "/voice": modal.Volume.from_name("enara-voice").read_only()})
def preflight() -> dict:
    """What the pilot needs on the volume (CPU, cents): start frame, prepared A14B, LongCat weights."""
    m = Meter("preflight", 2, 4)
    from PIL import Image

    def gb(p):
        p = Path(p)
        return round(sum(f.stat().st_size for f in p.rglob("*") if f.is_file()) / 1e9, 1) if p.exists() else None

    info = {"start": list(Image.open(START).size) if Path(START).exists() else None,
            "a14b_done": json.loads(Path(A14B_PREP, "done.json").read_text()) if Path(A14B_PREP, "done.json").exists()
            else None,
            "longcat_gb": {d: gb(f"{LC}/{d}") for d in ("LongCat-Video-Avatar-1.6", "LongCat-Video")},
            "lc_lora": Path(f"{LC}/LongCat-Video-Avatar-1.6/loraB/lora.safetensors").exists(),
            "old_talk": [str(p) for p in sorted(Path("/work/whole").glob("lc_real720*.mp4"))][:4],
            "genfoot": sorted(str(p) for p in Path("/work/genfoot").rglob("*.mp4"))[:40]
            if Path("/work/genfoot").exists() else []}
    info["voice"] = {"refs": sorted(p.name for p in Path(VREFS).glob("*_m_calm.wav")) if Path(VREFS).exists() else [],
                     "lora": Path(VOICE_LORA).is_dir(),
                     "text_sets": {p.name: round(p.stat().st_size / 1e6, 1)
                                   for p in sorted(Path("/work/voice/ft/data").glob("*.jsonl"))[:30]}
                     if Path("/work/voice/ft/data").exists() else {}}
    info["ok"] = bool(info["start"] == [1280, 1088] and info["a14b_done"] and all(info["longcat_gb"].values())
                      and info["lc_lora"])
    return m.done(info)


# ------------------------------------------------------------------------------------------------ speech (our voice)
def _texts(sources, n_min=40, n_max=190, seed=7):
    """Teaching-length sentences per language from the voice fine-tune's text sets on the volume (read only)."""
    import random

    out = {}
    for lang, files in sources.items():
        rows = []
        for f in files:
            if not Path(f).exists():
                continue
            with open(f, encoding="utf-8") as fh:
                for ln in fh:
                    try:
                        r = json.loads(ln)
                    except Exception:  # noqa: BLE001
                        continue
                    t = (r.get("text_diac") or r.get("text") or "").strip()
                    if n_min <= len(t) <= n_max:
                        rows.append(t)
        rows = sorted(set(rows))
        random.Random(seed).shuffle(rows)
        out[lang] = rows
    return out


@app.function(image=voice_image, gpu="L40S", cpu=4, memory=16384, timeout=3600, retries=0,
              volumes={"/work": work, "/voice": modal.Volume.from_name("enara-voice").read_only()})
def tts(clips: list, root: str, sources: dict, secs: float) -> dict:
    """Per talking clip: about `secs` of speech in the live teacher's voice (VoxCPM2 + LoRA e1_s1400, the live male
    reference of the clip's language), sentence by sentence with a varied teaching mood, 0.35 s gaps, 16 kHz mono.
    clips: [{"name", "lang": fusha|egy|en, "seed"}] -> <root>/audio/<name>.wav + <name>.json (text timeline).
    Existing wavs are kept (resume). A sentence longer than 0.14 s per character (VoxCPM babbling) is dropped."""
    import numpy as np
    import soundfile as sf
    import soxr
    from voxcpm import VoxCPM

    m = Meter("tts", 4, 16, "L40S")
    D = Path(root) / "audio"
    D.mkdir(parents=True, exist_ok=True)
    todo = [c for c in clips if not (D / f"{c['name']}.wav").exists()]
    if not todo:
        return m.done({"made": 0, "kept": len(clips)})
    T = _texts(sources)
    _log("texts " + json.dumps({k: len(v) for k, v in T.items()}))
    kw = {"lora_weights_path": VOICE_LORA} if Path(VOICE_LORA).is_dir() else {}
    vm = VoxCPM.from_pretrained("/models/VoxCPM2", load_denoiser=False, optimize=False, **kw)
    sr = vm.tts_model.sample_rate
    moods = ["calm", "neutral", "happy", "curious", "excited", "gentle"]
    used = {k: 0 for k in T}
    info, gen_t, dropped = {}, 0.0, 0
    for c in todo:
        lang = c["lang"]
        pool = T.get(lang) or []
        ref = f"{VREFS}/{'en' if lang == 'en' else 'ar'}_m_calm.wav"
        parts, tl, pos, k = [], [], 0.0, 0
        while pos < secs and pool and k < 80:
            text = pool[used[lang] % len(pool)]
            used[lang] += 1
            mood = moods[(used[lang] + c.get("seed", 0)) % len(moods)]
            t = time.time()
            ch = [np.asarray(x, np.float32).reshape(-1) for x in vm.generate_streaming(
                text=PREFIX[mood] + text, reference_wav_path=ref, cfg_value=2.0, inference_timesteps=10)]
            gen_t += time.time() - t
            k += 1
            y = soxr.resample(np.concatenate(ch), sr, 16000) if ch else np.zeros(0, np.float32)
            if len(y) < 8000 or len(y) / 16000 > 0.14 * len(text) + 1.5:
                dropped += 1
                continue
            tl.append({"t0": round(pos, 2), "t1": round(pos + len(y) / 16000, 2), "mood": mood, "text": text})
            parts += [y, np.zeros(5600, np.float32)]
            pos += len(y) / 16000 + 0.35
        a = np.concatenate(parts) if parts else np.zeros(int(secs * 16000), np.float32)
        a = a / max(1e-6, float(np.abs(a).max())) * 0.9
        sf.write(D / f"{c['name']}.wav", a, 16000)
        (D / f"{c['name']}.json").write_text(json.dumps({"lang": lang, "secs": round(len(a) / 16000, 2), "timeline": tl},
                                                        ensure_ascii=False, indent=1))
        info[c["name"]] = {"lang": lang, "secs": round(len(a) / 16000, 2), "sentences": len(tl)}
        work.commit()
        _log(f"tts {c['name']} {info[c['name']]}")
    return m.done({"made": len(info), "kept": len(clips) - len(todo), "clips": info, "gen_s": round(gen_t, 1),
                   "dropped": dropped, "lora": bool(kw)})


# ------------------------------------------------------------------------------------------------ talk (LongCat)
def _speech_wav(parts, secs, dst):
    """Concatenates teacher-voice pieces [(file, seconds)], each cut at the quietest 20 ms near its end (no cut
    word), 16 kHz mono, padded / trimmed to secs."""
    import librosa
    import numpy as np
    import soundfile as sf

    out = []
    for f, s in parts:
        a, _ = librosa.load(f, sr=16000, mono=True)
        n = min(len(a), int(s * 16000))
        lo, hi = max(0, n - 12000), min(len(a), n + 4000)  # search -0.75 s .. +0.25 s around the target end
        e = np.array([np.sqrt(np.mean(a[i:i + 320] ** 2) + 1e-12) for i in range(lo, hi - 320, 160)])
        cut = lo + 160 * int(np.argmin(e)) if len(e) else n
        out.append(a[:cut])
        out.append(np.zeros(1600, np.float32))  # 0.1 s gap between pieces
    y = np.concatenate(out)[: int(secs * 16000)]
    y = np.pad(y, (0, max(0, int(secs * 16000) - len(y))))
    y = y / max(1e-6, float(np.abs(y).max())) * 0.9
    sf.write(dst, y, 16000)
    return round(len(y) / 16000, 2)


@app.function(image=lc_image, gpu="H100", volumes={"/work": work}, cpu=8, memory=131072, timeout=3000, retries=0,
              max_containers=5)
def talk(job: dict, root: str) -> dict:
    """LongCat-Video-Avatar 1.6 on a crop of the start frame (native pixels) + teacher speech; the factory's lc_run
    settings (ai2v, 8-step distill, loraB, mix_steps 4). 93 frames + 80 per continuation at 25 fps."""
    import shutil
    import subprocess

    from PIL import Image

    m = Meter(f"talk_{job['tag']}", 8, 128, "H100")
    R = Path(root) / "talk"
    R.mkdir(parents=True, exist_ok=True)
    final = R / f"{job['tag']}.mp4"
    if final.exists() and final.stat().st_size > 10000:
        return m.done({"tag": job["tag"], "reused": True, "video": str(final), "wav": str(R / f"{job['tag']}.wav")})
    x0, y0, w, h = job["crop"]
    img = R / f"{job['tag']}_start.png"
    Image.open(job.get("start") or START).convert("RGB").crop((x0, y0, x0 + w, y0 + h)).save(img)
    nseg = int(job["segments"])
    dur = (93 + (nseg - 1) * 80) / 25 + 0.5
    wav = R / f"{job['tag']}.wav"
    if job.get("wav_b"):  # factory: the clip's speech from the voice service, as bytes
        Path(f"/tmp/{job['tag']}_in.wav").write_bytes(job["wav_b"])
        job = dict(job, wav=f"/tmp/{job['tag']}_in.wav")
    if job.get("wav"):  # full set: the clip's own speech (tts stage), cut / padded to the clip length
        import numpy as np
        import soundfile as sf
        a, sr = sf.read(job["wav"], dtype="float32")
        n = int(dur * sr)
        sf.write(str(wav), np.pad(a[:n], (0, max(0, n - len(a)))), sr)
        secs = round(n / sr, 2)
    else:
        secs = _speech_wav([(f"/root/inputs/{p}", s) for p, s in job["audio"]], dur, str(wav))
    spec = {"prompt": job["prompt"], "cond_image": str(img), "cond_audio": {"person1": str(wav)}}
    js = f"/tmp/{job['tag']}.json"
    Path(js).write_text(json.dumps(spec))
    out_dir = Path(LC) / "out" / f"gf_{job['tag']}"
    shutil.rmtree(out_dir, ignore_errors=True)
    cmd = ["torchrun", "--nproc_per_node=1", "--master_port=29111", "run_demo_avatar_single_audio_to_video.py",
           "--context_parallel_size=1", f"--checkpoint_dir={LC}/LongCat-Video-Avatar-1.6", "--stage_1=ai2v",
           f"--input_json={js}", f"--output_dir={out_dir}", f"--resolution={job['resolution']}",
           f"--num_segments={nseg}", "--ref_img_index=10", "--mask_frame_range=0", "--use_distill", "--lora_path",
           "loraB/lora.safetensors", "--model_type", "avatar-v1.6", "--mix_steps=4", "--mix_alpha=1.0"]
    _log(f"talk {job['tag']}: {nseg} segments, {secs}s audio, {job['resolution']}, crop {job['crop']}")
    t = time.time()
    pr = subprocess.Popen(cmd, cwd="/opt/LongCat-Video", stdout=subprocess.PIPE, stderr=subprocess.STDOUT, text=True)
    tail = []
    for line in pr.stdout:
        if any(k in line for k in ("segment", "Error", "error", "Traceback", "out of memory", "Saving", "save")) \
                or len(tail) < 30:
            print(line.rstrip()[:400], flush=True)
        tail = (tail + [line.rstrip()[:400]])[-60:]
    rc = pr.wait()
    gen_s = round(time.time() - t, 1)
    vids = sorted(out_dir.rglob("*.mp4"), key=lambda p: p.stat().st_mtime) if out_dir.exists() else []
    if rc == 0 and vids:
        shutil.copy(vids[-1], final)
        shutil.rmtree(out_dir, ignore_errors=True)
        work.commit()
        vsecs = (93 + (nseg - 1) * 80) / 25
        return m.done({"tag": job["tag"], "gen_s": gen_s, "video_s": vsecs, "gen_s_per_video_s": round(gen_s / vsecs, 1),
                       "video": str(final), "wav": str(wav)})
    work.commit()
    return m.done({"tag": job["tag"], "rc": rc, "gen_s": gen_s, "error": "\n".join(tail[-40:])})


# ------------------------------------------------------------------------------------------------ listen (A14B)
@app.cls(image=wan_image, gpu="H100", volumes={"/work": work}, timeout=3600, scaledown_window=2, max_containers=5,
         memory=65536, cpu=8, retries=0)
class Listen:
    @modal.enter()
    def load(self):
        sys.path.insert(0, "/root")
        from hyb.wan import WanBig

        self.t0, self.err = time.time(), None
        try:
            info = json.loads(Path(A14B_PREP, "done.json").read_text())
            self.g = WanBig(path=A14B_PREP, fused=info["fused_lightning"], lightning=True)
        except Exception as e:  # noqa: BLE001  (fail the call, never crash-loop a GPU container)
            self.err = repr(e)[:800]
            _log(f"LOAD FAILED {self.err}")
        self.load_s = round(time.time() - self.t0, 1)

    @modal.method()
    def gen(self, jobs: list, root: str, common: str, scene: str, frames: int, budget_usd: float,
            est_clip_usd: float = 0.3, crop: list = None, start: str = None) -> list:
        """Each job: {name, action, seed}. 16 fps original kept (<root>/listen/<name>.mp4, crf 12); starts AND ends
        on start.png (first-last frame), so the clips chain with the gesture clips. Stops before a clip that would
        pass budget_usd. The guard counts GENERATION spend only (model load is paid once per container and reported
        apart): the pilot's guard counted the 126 s load too and skipped a clip it could afford. Clips already on the
        volume are kept (resume)."""
        import numpy as np
        import torch
        from PIL import Image

        from hyb.wan import A14B_FPS, NEGATIVE_B

        rate = GPU_S["H100"] + 8 * CPU_CORE_S + 64 * MEM_GIB_S
        img = Image.open(start or START).convert("RGB")
        if crop:  # head-and-shoulders crop of start.png at its own pixels (the live "head" framing lies inside it)
            x0, y0, w, h = crop
            img = img.crop((x0, y0, x0 + w, y0 + h))
        s0 = np.asarray(img, np.float32)
        d = Path(root) / "listen"
        d.mkdir(parents=True, exist_ok=True)
        out, per, spent = [], float(est_clip_usd), 0.0
        call_t0 = time.time()
        for j in jobs:
            if (d / f"{j['name']}.mp4").exists():
                out.append({"name": j["name"], "reused": True, "video": str(d / f"{j['name']}.mp4")})
                continue
            if spent + per > budget_usd:
                out.append({"name": j["name"], "skipped": f"budget (${spent:.2f} of generation spent, next ~${per:.2f})"})
                continue
            if self.err:
                out.append({"name": j["name"], "error": f"A14B load failed: {self.err}"})
                continue
            try:
                t = time.time()
                prompt = scene + j["action"] + " " + common
                arr = self.g.gen(img, prompt, int(j["seed"]), img.size[0], img.size[1], frames=frames, steps=4,
                                 negative=NEGATIVE_B, last=img)
                gen_s = round(time.time() - t, 1)
                per = max(per if spent else 0.0, gen_s * rate)
                spent += gen_s * rate
                write_mp4(d / f"{j['name']}.mp4", arr, A14B_FPS)
                work.commit()
                g = arr[:, ::4, ::4].astype(np.float32)
                out.append({"name": j["name"], "seed": j["seed"], "gen_s": gen_s, "frames": int(len(arr)),
                            "fps": A14B_FPS, "video": str(d / f"{j['name']}.mp4"),
                            "start_mad": round(float(np.abs(arr[0] - s0).mean()), 2),
                            "end_mad": round(float(np.abs(arr[-1] - s0).mean()), 2),
                            "max_mad_from_start": round(float(np.abs(g - s0[::4, ::4]).mean((1, 2, 3)).max()), 2),
                            "usd": round(per, 3)})
                _log(f"listen {j['name']} {gen_s}s")
            except Exception as e:  # noqa: BLE001
                out.append({"name": j["name"], "error": repr(e)[:600]})
            torch.cuda.empty_cache()
        first = not getattr(self, "_billed_load", False)
        self._billed_load = True
        usd = (time.time() - call_t0) * rate + (self.load_s * rate if first else 0.0)
        print(f"SPEND listen {usd:.4f} (gen ${spent:.3f}, load {self.load_s}s)", flush=True)
        return out + [{"_container": True, "load_s": self.load_s, "gen_usd": round(spent, 4), "usd": round(usd, 4)}]


# ------------------------------------------------------------------------------------------------ QC
def _face_tools():
    import torch
    from facenet_pytorch import MTCNN, InceptionResnetV1
    from transformers import AutoImageProcessor, AutoModel

    torch.set_num_threads(8)
    mt = MTCNN(keep_all=True, device="cpu", post_process=False, min_face_size=60)
    fn = InceptionResnetV1(pretrained="vggface2").eval()
    dp = AutoImageProcessor.from_pretrained("facebook/dinov2-small")
    dm = AutoModel.from_pretrained("facebook/dinov2-small").eval()
    return mt, fn, dp, dm


def _detect(mt, frames):
    """Per frame: (box, 5 landmarks) of the largest face, or None."""
    from PIL import Image
    import numpy as np

    res = []
    for i in range(0, len(frames), 8):
        ims = [Image.fromarray(f) for f in frames[i:i + 8]]
        boxes, probs, pts = mt.detect(ims, landmarks=True)
        for b, p, l in zip(boxes, probs, pts):
            if b is None or len(b) == 0:
                res.append(None)
                continue
            k = max(range(len(b)), key=lambda q: float((b[q][2] - b[q][0]) * (b[q][3] - b[q][1])))
            res.append((np.asarray(b[k], np.float64), np.asarray(l[k], np.float64), float(p[k]))
                       if float(p[k]) > 0.9 else None)
    return res


def _embed(fn, dp, dm, frame, box):
    import numpy as np
    import torch
    from PIL import Image

    x0, y0, x1, y1 = box
    w, h = x1 - x0, y1 - y0
    H, W = frame.shape[:2]
    c = Image.fromarray(frame).crop((max(0, int(x0 - 0.1 * w)), max(0, int(y0 - 0.1 * h)),
                                     min(W, int(x1 + 0.1 * w)), min(H, int(y1 + 0.1 * h))))
    a = (np.asarray(c.resize((160, 160), Image.BILINEAR), np.float32) - 127.5) / 128.0
    with torch.no_grad():
        e1 = fn(torch.from_numpy(a).permute(2, 0, 1)[None])[0]
        e2 = dm(**dp(images=c, return_tensors="pt")).pooler_output[0]
    return (e1 / e1.norm()).numpy(), (e2 / e2.norm()).numpy()


def _mouth(frame, box, lm):
    """Mouth-region pixel shares: teeth-like (bright, low saturation) and cavity (dark), on a box spanned by the
    MTCNN mouth corners; skin reference = median brightness of the cheeks / nose band of the face box."""
    import numpy as np

    (lx, ly), (rx, ry) = lm[3], lm[4]
    mw = float(np.hypot(rx - lx, ry - ly))
    cx, cy = (lx + rx) / 2, (ly + ry) / 2
    H, W = frame.shape[:2]
    xa, xb = int(max(0, cx - 0.42 * mw)), int(min(W, cx + 0.42 * mw))
    ya, yb = int(max(0, cy - 0.30 * mw)), int(min(H, cy + 0.38 * mw))
    reg = frame[ya:yb, xa:xb].astype(np.float32) / 255.0
    if reg.size == 0:
        return None
    x0, y0, x1, y1 = [int(v) for v in box]
    nose_y = int(lm[2][1])
    band = frame[max(0, nose_y - int(0.12 * (y1 - y0))):nose_y, max(0, x0 + int(0.2 * (x1 - x0))):x1 - int(0.2 * (x1 - x0))]
    skin_v = float(np.median(band.max(2))) / 255.0 if band.size else 0.6
    v = reg.max(2)
    s = (reg.max(2) - reg.min(2)) / np.maximum(reg.max(2), 1e-3)
    teeth = (v > max(0.5, skin_v * 1.02)) & (s < 0.28)
    dark = v < skin_v * 0.42
    return {"teeth": float(teeth.mean()), "dark": float(dark.mean()), "mouth_w": mw, "skin_v": skin_v,
            "crop": (xa, ya, xb, yb)}


def _speech_mask(path, wav, n, fps):
    """Per video frame: True when the voice is on (RMS within 30 dB of the loudest 20 ms)."""
    import subprocess

    import numpy as np

    raw = b""
    for src in ([wav] if wav else []) + [path]:
        r = subprocess.run(["ffmpeg", "-v", "error", "-i", str(src), "-vn", "-ac", "1", "-ar", "16000", "-f", "s16le",
                            "-"], capture_output=True)
        if r.returncode == 0 and len(r.stdout) > 32000:
            raw = r.stdout
            break
    if not raw:
        return None
    a = np.frombuffer(raw, np.int16).astype(np.float32) / 32768
    hop = 16000 / fps
    rms = np.array([np.sqrt(np.mean(a[int(i * hop):int((i + 1) * hop)] ** 2) + 1e-10) for i in range(n)])
    db = 20 * np.log10(rms)
    return db > db.max() - 30


def _qc_one(c, tools, ref, rules):
    import numpy as np

    mt, fn, dp, dm = tools
    frames, fps = read_mp4(c["video"])
    n = len(frames)
    step = 2 if n > 200 else 1
    idx = list(range(0, n, step))
    det = _detect(mt, frames[idx])
    ids, dinos, fw, mouths, jumps_d = [], [], [], [], []
    prev = None
    for k, i in enumerate(idx):
        d = det[k]
        if d is None:
            continue
        box, lm, _ = d
        e1, e2 = _embed(fn, dp, dm, frames[i], box)
        ids.append(float(e1 @ ref["fn"]))
        dinos.append(float(e2 @ ref["dino"]))
        fw.append(float(box[2] - box[0]))
        mo = _mouth(frames[i], box, lm)
        if mo:
            mouths.append((i, mo))
        x0, y0, x1, y1 = [int(v) for v in box]
        crop = frames[i][max(0, y0):y1, max(0, x0):x1]
        if crop.size:
            import cv2
            cur = cv2.resize(crop, (96, 96)).astype(np.float32)
            if prev is not None:
                jumps_d.append(float(np.abs(cur - prev).mean()))
            prev = cur
    px0, py0, px1, py1 = c["patch"]
    P = frames[:, py0:py1, px0:px1].astype(np.float32).mean(3)
    flick = float(np.abs(np.diff(P, axis=0)).mean()) if n > 1 else 0.0
    drift = float(np.abs(P.mean((1, 2)) - P[0].mean()).max())
    jd = np.array(jumps_d) if jumps_d else np.zeros(1)
    jumps = int((jd > 3 * np.median(jd) + 4).sum())
    r = {"name": c["name"], "kind": c["kind"], "video": c["video"], "frames": n, "fps": round(fps, 2),
         "secs": round(n / fps, 2), "size": f"{frames.shape[2]}x{frames.shape[1]}",
         "face_detect": round(len([d for d in det if d is not None]) / max(1, len(det)), 3),
         "face_w_px": round(float(np.median(fw)), 1) if fw else None,
         "id_facenet_mean": round(float(np.mean(ids)), 3) if ids else None,
         "id_facenet_p05": round(float(np.percentile(ids, 5)), 3) if ids else None,
         "id_facenet_min": round(float(np.min(ids)), 3) if ids else None,
         "id_dino_mean": round(float(np.mean(dinos)), 3) if dinos else None,
         "wall_flicker": round(flick, 3), "light_drift": round(drift, 2), "face_jumps": jumps,
         "face_motion": round(float(jd.mean()), 2)}
    th = max(rules["teeth_frac_min"], 3 * ref["teeth_base"])
    if mouths:
        if c["kind"] == "talk":
            sp = _speech_mask(c["video"], c.get("wav"), n, fps)
            mm = [(i, mo) for i, mo in mouths if sp is None or sp[i]]
            r["speech_frames_checked"] = len(mm)
        else:
            mm = mouths
        tv = np.array([mo["teeth"] for _, mo in mm]) if mm else np.zeros(1)
        dk = np.array([mo["dark"] for _, mo in mm]) if mm else np.zeros(1)
        r.update({"teeth_visible_frac": round(float((tv > th).mean()), 3), "teeth_share_mean": round(float(tv.mean()), 4),
                  "mouth_open_frac": round(float((dk > rules["dark_frac_min" if c["kind"] == "talk" else
                                                               "listen_dark_frac_min"]).mean()), 3),
                  "mouth_dark_share_mean": round(float(dk.mean()), 4), "teeth_thresh": round(th, 4),
                  "mouth_w_px": round(float(np.median([mo["mouth_w"] for _, mo in mouths])), 1)})
        best = sorted(mm, key=lambda q: -q[1]["teeth"])[:4] + sorted(mm, key=lambda q: -q[1]["dark"])[:2]
        r["_mouth_samples"] = [(int(i), mo["crop"]) for i, mo in best]
    if c["kind"] == "listen":  # returns to the start pose (chains)?
        from PIL import Image
        im0 = Image.open(c.get("start") or START).convert("RGB")
        if c.get("crop"):
            x0, y0, w, h = c["crop"]
            im0 = im0.crop((x0, y0, x0 + w, y0 + h))
        s0 = np.asarray(im0, np.float32)
        r["end_mad"] = round(float(np.abs(frames[-1].astype(np.float32) - s0).mean()), 2)
        r["start_mad"] = round(float(np.abs(frames[0].astype(np.float32) - s0).mean()), 2)
    if c.get("gen"):
        r.update({k: c["gen"][k] for k in ("start_mad", "end_mad", "max_mad_from_start", "gen_s", "usd") if k in c["gen"]})
    why = []
    if r["face_detect"] < rules["face_detect_min"]:
        why.append(f"face found in {r['face_detect']:.0%} of frames")
    if r["id_facenet_mean"] is None or r["id_facenet_mean"] < rules["id_mean_min"]:
        why.append(f"identity mean {r['id_facenet_mean']} < {rules['id_mean_min']}")
    elif r["id_facenet_p05"] < rules["id_p05_min"]:
        why.append(f"identity dips (p05 {r['id_facenet_p05']} < {rules['id_p05_min']})")
    if r["wall_flicker"] > rules["flicker_max"]:
        why.append(f"wall flicker {r['wall_flicker']} > {rules['flicker_max']}")
    if r["light_drift"] > rules["drift_max"]:
        why.append(f"lighting drift {r['light_drift']} > {rules['drift_max']}")
    if r["face_jumps"] > rules["jumps_max"]:
        why.append(f"{r['face_jumps']} face jumps")
    if c["kind"] == "talk" and r.get("mouth_open_frac", 0) < rules.get("talk_open_min", 0):
        why.append(f"mouth opens in only {r.get('mouth_open_frac', 0):.0%} of speech frames")
    if c["kind"] == "talk" and r.get("teeth_visible_frac", 0) < rules["teeth_visible_min"]:
        why.append(f"teeth visible in {r.get('teeth_visible_frac', 0):.0%} of speech frames < {rules['teeth_visible_min']:.0%}")
    if c["kind"] == "listen":
        if r.get("mouth_open_frac", 0) > rules["listen_mouth_open_max"]:
            why.append(f"mouth open in {r['mouth_open_frac']:.0%} of frames (looks like talking)")
        if r.get("end_mad", 0) > rules["end_mad_max"]:
            why.append(f"does not return to the start pose (end diff {r['end_mad']})")
    r["pass"], r["why"] = not why, why
    return r, frames


def _sheet(rows, start_img):
    """Contact sheet: per clip 6 frames + up to 6 mouth close-ups, numbers written on the row."""
    import numpy as np
    from PIL import Image, ImageDraw, ImageFont

    font = ImageFont.truetype("/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf", 15)
    TH, MW = 190, 110
    out = []
    for r, frames in rows:
        n = len(frames)
        tiles = [Image.fromarray(frames[int(i)]) for i in np.linspace(0, n - 1, 6).round()]
        tiles = [t.resize((int(t.width * TH / t.height), TH), Image.LANCZOS) for t in tiles]
        mouths = []
        for i, (xa, ya, xb, yb) in r.get("_mouth_samples", [])[:6]:
            mouths.append(Image.fromarray(frames[i][ya:yb, xa:xb]).resize((MW, int(MW * 0.62)), Image.LANCZOS))
        W = sum(t.width for t in tiles) + 3 * MW + 20
        row = Image.new("RGB", (W, TH + 46), (255, 255, 255) if r["pass"] else (255, 228, 228))
        x = 0
        for t in tiles:
            row.paste(t, (x, 46))
            x += t.width
        for k, mo in enumerate(mouths):
            row.paste(mo, (x + 10 + (k % 3) * MW, 46 + (k // 3) * (mo.height + 4)))
        d = ImageDraw.Draw(row)
        t1 = (f"{r['name']} [{r['kind']}] {'PASS' if r['pass'] else 'REJECT: ' + '; '.join(r['why'])}")
        t2 = (f"{r['secs']}s {r['size']} face {r['face_w_px']}px  id facenet {r['id_facenet_mean']} (p05 "
              f"{r['id_facenet_p05']}) dino {r['id_dino_mean']}  teeth {r.get('teeth_visible_frac')}  open "
              f"{r.get('mouth_open_frac')}  flicker {r['wall_flicker']} drift {r['light_drift']} jumps {r['face_jumps']}")
        d.text((6, 3), t1, fill=(0, 0, 0), font=font)
        d.text((6, 23), t2, fill=(40, 40, 40), font=font)
        out.append(row)
    W = max(r.width for r in out)
    head = Image.new("RGB", (W, TH + 30), "white")
    s = start_img.resize((int(start_img.width * TH / start_img.height), TH), Image.LANCZOS)
    head.paste(s, (0, 30))
    ImageDraw.Draw(head).text((6, 6), "start frame /work/avbody2/start.png (identity reference); right: mouth "
                              "close-ups = most teeth / most open frames", fill=(0, 0, 0), font=font)
    sheet = Image.new("RGB", (W, head.height + sum(r.height for r in out)), "white")
    sheet.paste(head, (0, 0))
    y = head.height
    for r in out:
        sheet.paste(r, (0, y))
        y += r.height
    if sheet.width > 2400:
        sheet = sheet.resize((2400, int(sheet.height * 2400 / sheet.width)), Image.LANCZOS)
    b = io.BytesIO()
    sheet.save(b, format="PNG", optimize=True)
    return b.getvalue()


def _montage(segs, dst):
    """segs: [(video, wav or None, t0, secs, label)] -> 1280x720 25 fps H.264 + AAC, labelled."""
    import subprocess

    font = "/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf"
    parts = []
    for k, (v, wav, t0, secs, label) in enumerate(segs):
        p = f"/tmp/seg{k}.mp4"
        lab = label.replace(":", " ").replace("'", "")
        vf = (f"scale=-2:720,pad=1280:720:(ow-iw)/2:0:color=0xC9C9CB,fps=25,drawtext=fontfile={font}:text='{lab}':"
              f"x=16:y=14:fontsize=24:fontcolor=white:box=1:boxcolor=black@0.55:boxborderw=6")
        cmd = ["ffmpeg", "-v", "error", "-y", "-ss", str(t0), "-t", str(secs), "-i", v]
        cmd += (["-ss", str(t0), "-t", str(secs), "-i", wav] if wav else
                ["-f", "lavfi", "-t", str(secs), "-i", "anullsrc=r=44100:cl=mono"])
        cmd += ["-vf", vf, "-map", "0:v", "-map", "1:a", "-c:v", "libx264", "-preset", "medium", "-crf", "26",
                "-pix_fmt", "yuv420p", "-c:a", "aac", "-b:a", "96k", "-ar", "44100", "-ac", "1", "-t", str(secs), p]
        subprocess.run(cmd, check=True)
        parts.append(p)
    Path("/tmp/list.txt").write_text("".join(f"file '{p}'\n" for p in parts))
    subprocess.run(["ffmpeg", "-v", "error", "-y", "-f", "concat", "-safe", "0", "-i", "/tmp/list.txt", "-c", "copy",
                    "-movflags", "+faststart", str(dst)], check=True)


@app.function(image=qc_image, volumes={"/work": work}, cpu=8, memory=32768, timeout=3600)
def qc(clips: list, root: str, rules: dict, montage: list) -> dict:
    import numpy as np
    from PIL import Image

    m = Meter("qc", 8, 32)
    work.reload()
    tools = _face_tools()
    st = np.asarray(Image.open(START).convert("RGB"))
    d = _detect(tools[0], st[None])[0]
    if d is None:
        return m.done({"error": "no face in the start frame"})
    e1, e2 = _embed(tools[1], tools[2], tools[3], st, d[0])
    mo = _mouth(st, d[0], d[1])
    ref = {"fn": e1, "dino": e2, "teeth_base": mo["teeth"] if mo else 0.0}
    _log(f"ref face {d[0].round().tolist()} teeth baseline {ref['teeth_base']:.4f} dark {mo and mo['dark']:.4f}")
    res, rows = [], []
    for c in clips:
        if not Path(c["video"]).exists():
            res.append({"name": c["name"], "kind": c["kind"], "pass": False, "why": ["no video"]})
            continue
        t = time.time()
        r, frames = _qc_one(c, tools, ref, rules)
        _log(f"qc {c['name']} {time.time() - t:.0f}s pass={r['pass']} {r['why']}")
        rows.append((r, frames))
        res.append(r)
    sheet = _sheet(rows, Image.fromarray(st))
    del rows
    by = {r["name"]: r for r in res}
    segs = [(s["video"], s.get("wav"), s["t0"], s["secs"], s["label"] + ("" if by.get(s["name"], {}).get("pass")
                                                                         else " (rejected)"))
            for s in montage if Path(s["video"]).exists()]
    mp4 = Path(root) / "genfoot_pilot.mp4"
    _montage(segs, mp4)
    Path(root, "genfoot_pilot.png").write_bytes(sheet)
    clean = [{k: v for k, v in r.items() if not k.startswith("_")} for r in res]
    Path(root, "qc.json").write_text(json.dumps({"ref_teeth_base": ref["teeth_base"], "rules": rules, "clips": clean},
                                                indent=1))
    work.commit()
    return m.done({"clips": clean, "ref_teeth_base": round(ref["teeth_base"], 4),
                   "files": {"genfoot_pilot.png": sheet, "genfoot_pilot.mp4": mp4.read_bytes()}})


# ------------------------------------------------------------------------------------------------ QC, full set
def _ref(tools, start=None):
    import numpy as np
    from PIL import Image

    st = np.asarray(Image.open(start or START).convert("RGB"))
    d = _detect(tools[0], st[None])[0]
    e1, e2 = _embed(tools[1], tools[2], tools[3], st, d[0])
    mo = _mouth(st, d[0], d[1])
    return {"fn": e1, "dino": e2, "teeth_base": mo["teeth"] if mo else 0.0}, st


@app.function(image=qc_image, volumes={"/work": work}, cpu=8, memory=24576, timeout=1800, retries=1,
              max_containers=12)
def qc_clip(c: dict, rules: dict) -> dict:
    """One clip's checks (as qc) + small thumbnails for the sheet: 6 frames (190 px high) and up to 6 mouth crops."""
    import numpy as np
    from PIL import Image

    m = Meter(f"qc_{c['name']}", 8, 24)
    if not Path(c["video"]).exists():
        return m.done({"name": c["name"], "kind": c["kind"], "pass": False, "why": ["no video"]})
    tools = _face_tools()
    ref, _ = _ref(tools, c.get("start"))
    r, frames = _qc_one(c, tools, ref, rules)
    n = len(frames)
    th = []
    for i in np.linspace(0, n - 1, 6).round():
        t = Image.fromarray(frames[int(i)])
        th.append(_jpg(t.resize((int(t.width * 190 / t.height), 190), Image.LANCZOS), 85))
    mo = [_jpg(Image.fromarray(frames[i][ya:yb, xa:xb]).resize((110, 68), Image.LANCZOS), 88)
          for i, (xa, ya, xb, yb) in r.get("_mouth_samples", [])[:6]]
    clean = {k: v for k, v in r.items() if not k.startswith("_")}
    return m.done({**clean, "_thumbs": th, "_mouths": mo})


@app.function(image=qc_image, volumes={"/work": work}, cpu=4, memory=8192, timeout=1800)
def qc_report(res: list, root: str, montage: list, rows: list, name: str) -> dict:
    """Sheet of the chosen rows (from qc_clip thumbnails) + labelled montage + qc json, saved under root."""
    from PIL import Image, ImageDraw, ImageFont

    m = Meter("qc_report", 4, 8)
    font = ImageFont.truetype("/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf", 15)
    by = {r["name"]: r for r in res}
    out = []
    for nm in rows:
        r = by.get(nm)
        if not r or not r.get("_thumbs"):
            continue
        tiles = [Image.open(io.BytesIO(b)) for b in r["_thumbs"]]
        mouths = [Image.open(io.BytesIO(b)) for b in r.get("_mouths", [])]
        W = sum(t.width for t in tiles) + 3 * 110 + 20
        row = Image.new("RGB", (W, 236), (255, 255, 255) if r["pass"] else (255, 228, 228))
        x = 0
        for t in tiles:
            row.paste(t, (x, 46))
            x += t.width
        for k, mo in enumerate(mouths):
            row.paste(mo, (x + 10 + (k % 3) * 110, 46 + (k // 3) * 72))
        d = ImageDraw.Draw(row)
        d.text((6, 3), f"{r['name']} [{r['kind']}] " + ("PASS" if r["pass"] else "REJECT: " + "; ".join(r["why"])),
               fill=(0, 0, 0), font=font)
        d.text((6, 23), f"{r['secs']}s {r['size']} face {r['face_w_px']}px  id facenet {r['id_facenet_mean']} (p05 "
               f"{r['id_facenet_p05']}) dino {r['id_dino_mean']}  teeth {r.get('teeth_visible_frac')}  open "
               f"{r.get('mouth_open_frac')}  flicker {r['wall_flicker']} drift {r['light_drift']} jumps {r['face_jumps']}",
               fill=(40, 40, 40), font=font)
        out.append(row)
    W = max([r.width for r in out] + [800])
    sheet = Image.new("RGB", (W, 236 * max(1, len(out))), "white")
    for k, r in enumerate(out):
        sheet.paste(r, (0, 236 * k))
    if sheet.width > 2400:
        sheet = sheet.resize((2400, int(sheet.height * 2400 / sheet.width)), Image.LANCZOS)
    b = io.BytesIO()
    sheet.save(b, format="PNG", optimize=True)
    segs = [(s["video"], s.get("wav"), s["t0"], s["secs"], s["label"] + ("" if by.get(s["name"], {}).get("pass")
                                                                         else " (rejected)"))
            for s in montage if Path(s["video"]).exists()]
    mp4 = Path(root) / f"{name}.mp4"
    if segs:
        _montage(segs, mp4)
    clean = [{k: v for k, v in r.items() if not k.startswith("_")} for r in res]
    Path(root, f"{name}.png").write_bytes(b.getvalue())
    Path(root, "qc.json").write_text(json.dumps({"clips": clean}, indent=1))
    work.commit()
    return m.done({"files": {f"{name}.png": b.getvalue(), **({f"{name}.mp4": mp4.read_bytes()} if segs else {})}})


def full_main(O, save):
    """Full set, one chunk per workflow run (genfoot.json "full"): speech for every talking clip (cheap, once), then
    talking clips [talk_range] (one LongCat call per clip, at most 5 at once, a spend check before each start) and
    listening clips [listen_range] (A14B containers of `per_container` clips) side by side; QC of everything on the
    volume when "qc" is set. Clips already on the volume are kept, so a rerun resumes."""
    F = CFG["full"]
    root, cap = F["root"], float(F["chunk_cap_usd"])
    T, L = F["talk"], F["listen"]
    spend = {}
    t_all = [{"name": f"c{k:02d}", "lang": T["langs"][k % len(T["langs"])], "seed": k} for k in range(T["n"])]
    ta, tb = F["talk_range"]
    la, lb = F["listen_range"]
    l_all = [{"name": f"{b['name']}_{k:02d}", "seed": 1000 + 10 * i + k, "action": b["action"]}
             for k in range(L["per_behaviour"]) for i, b in enumerate(L["behaviours"])]
    if STAGE == "full_qc":  # QC only, on the clips already made (owner 7 Dec: stop after chunk 1)
        (ta, tb), (la, lb) = (0, 0), (0, 0)
        F = dict(F, qc=True)
    est = ((tb - ta) * T["est_clip_usd"] + (lb - la) * L["est_clip_usd"]
           + math.ceil((lb - la) / L["per_container"]) * L["load_usd"] + F["tts_est_usd"] + F["qc_est_usd"])
    print(f"ESTIMATE chunk ${est:.2f} of chunk cap ${cap:.2f}: talk {tb - ta} clips, listen {lb - la} clips", flush=True)
    if est > cap:
        print("STOP: the estimate does not fit the chunk cap", flush=True)
        return
    lis = []
    if STAGE in ("full", "full_listen") and lb > la:
        jobs = l_all[la:lb]
        for i in range(0, len(jobs), L["per_container"]):
            lis.append(Listen().gen.spawn(jobs[i:i + L["per_container"]], root, L["common"], L["scene"], L["frames"],
                                          L["budget_usd"], L["est_clip_usd"], L.get("crop")))
        print(f"LISTEN spawned {len(lis)} containers for {len(jobs)} clips", flush=True)
    talk_res = []
    if STAGE in ("full", "full_talk") and tb > ta:
        tr = tts.remote(t_all[ta:tb], root, F["text_sources"], (93 + (T["segments"] - 1) * 80) / 25 + 0.6)
        spend["tts"] = tr.get("usd", 0)
        print("TTS", json.dumps(tr, ensure_ascii=False)[:2000], flush=True)
        queue = [dict(tag=c["name"], crop=T["crop"], resolution=T["resolution"], segments=T["segments"],
                      prompt=T["prompt"], wav=f"{root}/audio/{c['name']}.wav") for c in t_all[ta:tb]]
        running, t_spent = [], 0.0
        budget_t = cap - est + (tb - ta) * T["est_clip_usd"]  # what the talking part may spend in this chunk
        while queue or running:
            while queue and len(running) < T["parallel"]:
                if t_spent + (len(running) + 1) * T["est_clip_usd"] > budget_t:
                    print(f"TALK STOP budget: ${t_spent:.2f} spent, {len(running)} running, {len(queue)} left", flush=True)
                    queue = []
                    break
                j = queue.pop(0)
                running.append((j["tag"], talk.spawn(j, root)))
            keep = []
            for tag, fc in running:
                try:
                    r = fc.get(timeout=5)
                except (TimeoutError, modal.exception.TimeoutError):
                    keep.append((tag, fc))
                    continue
                except Exception as e:  # noqa: BLE001
                    r = {"tag": tag, "error": repr(e)[:400]}
                t_spent += r.get("usd", 0)
                talk_res.append(r)
                print("TALK", json.dumps(r)[:1500], f"(talk spend ${t_spent:.2f})", flush=True)
            running = keep
            time.sleep(20)
        spend["talk"] = round(t_spent, 3)
    lis_res = []
    for fc in lis:
        try:
            lis_res += fc.get()
        except Exception as e:  # noqa: BLE001
            lis_res.append({"error": repr(e)[:400]})
    for r in lis_res:
        print("LISTEN", json.dumps(r)[:800], flush=True)
    spend["listen"] = round(sum(r.get("usd", 0) for r in lis_res if r.get("_container")), 3)
    save({"talk": talk_res, "listen": lis_res}, "gen_full.json")
    if F.get("qc"):
        qa, qb = F.get("qc_talk", [0, T["n"]])
        xa, xb = F.get("qc_listen", [0, len(l_all)])
        clips = [{"name": c["name"], "kind": "talk", "video": f"{root}/talk/{c['name']}.mp4",
                  "wav": f"{root}/talk/{c['name']}.wav", "patch": T["patch"]} for c in t_all[qa:qb]]
        clips += [{"name": j["name"], "kind": "listen", "video": f"{root}/listen/{j['name']}.mp4", "patch": L["patch"],
                   "crop": L.get("crop")} for j in l_all[xa:xb]]
        res = list(qc_clip.map(clips, kwargs={"rules": F["qc_rules"]}, return_exceptions=True))
        res = [r if isinstance(r, dict) else {"name": "?", "kind": "?", "pass": False, "why": [repr(r)[:200]]}
               for r in res]
        spend["qc"] = round(sum(r.get("usd", 0) for r in res), 3)
        made = [r for r in res if r.get("why") != ["no video"]]
        tk = [r for r in made if r["kind"] == "talk"]
        ls = [r for r in made if r["kind"] == "listen"]
        pick = ([r["name"] for r in tk if r["pass"]][:4] + [r["name"] for r in tk if not r["pass"]][:2]
                + [r["name"] for r in ls if r["pass"]][:5] + [r["name"] for r in ls if not r["pass"]][:2])
        good_t = [r["name"] for r in tk if r["pass"]][:2]
        good_l = [r["name"] for r in ls if r["pass"]][:6]
        mont = [{"name": n, "video": f"{root}/talk/{n}.mp4", "wav": f"{root}/talk/{n}.wav", "t0": 2, "secs": 7,
                 "label": f"TALK {n} (LongCat 480p, our voice)"} for n in good_t]
        mont += [{"name": n, "video": f"{root}/listen/{n}.mp4", "t0": 0.8, "secs": 3.2, "label": f"LISTEN {n}"}
                 for n in good_l]
        rep_ = qc_report.remote(res, root, mont, pick, "genfoot_full_sample")
        spend["qc_report"] = rep_.get("usd", 0)
        for nm, b in rep_.pop("files", {}).items():
            (O / nm).write_bytes(b)
        clean = [{k: v for k, v in r.items() if not k.startswith("_")} for r in res]
        save(clean, "qc_full.json")
        summ = {"talk_made": len(tk), "talk_pass": sum(r["pass"] for r in tk),
                "talk_min_pass": round(sum(r.get("secs", 0) for r in tk if r["pass"]) / 60, 2),
                "listen_made": len(ls), "listen_pass": sum(r["pass"] for r in ls),
                "listen_min_pass": round(sum(r.get("secs", 0) for r in ls if r["pass"]) / 60, 2),
                "rejected": {r["name"]: r["why"] for r in made if not r["pass"]}}
        save(summ, "qc_summary.json")
        print("QC_SUMMARY", json.dumps(summ), flush=True)
    tot = round(sum(spend.values()), 3)
    save({"list_price_usd": spend, "total_usd": tot}, "spend.json")
    print(f"SPEND_TOTAL ${tot} (list prices) {json.dumps(spend)}", flush=True)


# ------------------------------------------------------------------------------------------------ entry
@app.local_entrypoint()
def main(out: str = "out"):
    O = Path(out)
    O.mkdir(parents=True, exist_ok=True)
    P = CFG["pilot"]
    root = P["root"]
    cap = float(P["cap_usd"])
    spend = {}

    def save(res, name):
        (O / name).write_text(json.dumps(res, indent=1, ensure_ascii=False, default=str))

    pf = preflight.spawn().get(timeout=600)  # never wait on a crash-looping container
    spend["preflight"] = pf["usd"]
    print("PREFLIGHT", json.dumps(pf), flush=True)
    save(pf, "preflight.json")
    if STAGE == "preflight" or not pf["ok"]:
        if not pf["ok"]:
            print("STOP: the volume lacks what the pilot needs", flush=True)
        return
    if STAGE in FULL_STAGES:
        v = pf.get("voice", {})
        need = {f for fs in CFG["full"]["text_sources"].values() for f in fs}
        have = {f"/work/voice/ft/data/{n}" for n in v.get("text_sets", {})}
        if not ({"ar_m_calm.wav", "en_m_calm.wav"} <= set(v.get("refs", [])) and v.get("lora")
                and all(any(f in have for f in fs) for fs in CFG["full"]["text_sources"].values())):
            print(f"STOP: voice refs / LoRA / text sets missing: {json.dumps(v)} need {sorted(need)}", flush=True)
            return
        return full_main(O, save)
    est = P["qc_est_usd"] + (sum(j["est_usd"] for j in P["talk"]) + P["listen"]["est_usd"] if STAGE != "qc" else 0)
    print(f"ESTIMATE ${est:.2f} of cap ${cap:.2f}", flush=True)
    if est > cap:
        print("STOP: the estimate does not fit the cap", flush=True)
        return
    talk_calls = [talk.spawn(j, root) for j in P["talk"]] if STAGE in ("pilot", "talk") else []
    L = P["listen"]
    lis = (Listen().gen.spawn(L["jobs"], root, L["common"], L["scene"], L["frames"], L["budget_usd"])
           if STAGE in ("pilot", "listen") else None)
    talk_res = []
    for fc in talk_calls:
        try:
            r = fc.get()
        except Exception as e:  # noqa: BLE001
            r = {"error": repr(e)[:600]}
        talk_res.append(r)
        spend[f"talk_{r.get('tag', '?')}"] = r.get("usd", 0)
        print("TALK", json.dumps(r)[:3000], flush=True)
    lis_res = []
    if lis is not None:
        try:
            lis_res = lis.get()
        except Exception as e:  # noqa: BLE001
            lis_res = [{"error": repr(e)[:600]}]
        for r in lis_res:
            print("LISTEN", json.dumps(r)[:1500], flush=True)
        spend["listen"] = sum(r.get("usd", 0) for r in lis_res if r.get("_container"))
    if STAGE == "qc":  # re-check what is already on the volume
        talk_res = [{"tag": j["tag"], "video": f"{root}/talk/{j['tag']}.mp4", "wav": f"{root}/talk/{j['tag']}.wav"}
                    for j in P["talk"]]
        lis_res = [{"name": j["name"], "video": f"{root}/listen/{j['name']}.mp4"} for j in L["jobs"]]
    save({"talk": talk_res, "listen": lis_res}, "gen.json")
    clips = []
    for j, r in zip(P["talk"], talk_res):
        if r.get("video"):
            clips.append({"name": j["tag"], "kind": "talk", "video": r["video"], "wav": r.get("wav"),
                          "patch": j["patch"], "gen": r})
    for e in P.get("existing", []):
        clips.append(dict(e))
    for r in lis_res:
        if r.get("video"):
            clips.append({"name": r["name"], "kind": "listen", "video": r["video"], "patch": L["patch"], "gen": r})
    q = qc.remote(clips, root, P["qc_rules"], P["montage"])
    spend["qc"] = q.get("usd", 0)
    for name, b in q.pop("files", {}).items():
        (O / name).write_bytes(b)
    save(q, "qc.json")
    for r in q.get("clips", []):
        print("QC", json.dumps(r), flush=True)
    tot = round(sum(spend.values()), 3)
    save({"list_price_usd": spend, "total_usd": tot}, "spend.json")
    print(f"SPEND_TOTAL ${tot} (list prices) {json.dumps(spend)}", flush=True)
