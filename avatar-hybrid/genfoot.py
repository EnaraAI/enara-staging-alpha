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
"""
import io
import json
import os
import sys
import time
from pathlib import Path

import modal

HERE = Path(__file__).parent
EXT = HERE.parent / "ext" / "avatar-hybrid"  # factory sources at the commit pinned in genfoot.json (workflow)
CFG = json.loads((HERE / "genfoot.json").read_text()) if modal.is_local() else {}  # runner side only; functions get args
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

lc_image = wan_image = qc_image = modal.Image.debian_slim()  # placeholders (not built unless the stage needs them)
if modal.is_local() and STAGE in ("pilot", "talk"):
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
if modal.is_local() and STAGE in ("pilot", "listen"):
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
if modal.is_local() and STAGE in ("pilot", "qc", "preflight"):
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
@app.function(image=qc_image, volumes={"/work": work}, cpu=2, memory=4096, timeout=600)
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
    info["ok"] = bool(info["start"] == [1280, 1088] and info["a14b_done"] and all(info["longcat_gb"].values())
                      and info["lc_lora"])
    return m.done(info)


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


@app.function(image=lc_image, gpu="H100", volumes={"/work": work}, cpu=8, memory=131072, timeout=5400, retries=0)
def talk(job: dict, root: str) -> dict:
    """LongCat-Video-Avatar 1.6 on a crop of the start frame (native pixels) + teacher speech; the factory's lc_run
    settings (ai2v, 8-step distill, loraB, mix_steps 4). 93 frames + 80 per continuation at 25 fps."""
    import shutil
    import subprocess

    import math
    from PIL import Image

    m = Meter(f"talk_{job['tag']}", 8, 128, "H100")
    R = Path(root) / "talk"
    R.mkdir(parents=True, exist_ok=True)
    final = R / f"{job['tag']}.mp4"
    if final.exists() and final.stat().st_size > 10000:
        return m.done({"tag": job["tag"], "reused": True, "video": str(final), "wav": str(R / f"{job['tag']}.wav")})
    x0, y0, w, h = job["crop"]
    img = R / f"{job['tag']}_start.png"
    Image.open(START).convert("RGB").crop((x0, y0, x0 + w, y0 + h)).save(img)
    nseg = int(job["segments"])
    dur = (93 + (nseg - 1) * 80) / 25 + 0.5
    wav = R / f"{job['tag']}.wav"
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
@app.cls(image=wan_image, gpu="H100", volumes={"/work": work}, timeout=3600, scaledown_window=2, max_containers=1,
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
    def gen(self, jobs: list, root: str, common: str, scene: str, frames: int, budget_usd: float) -> list:
        """Each job: {name, action, seed}. 16 fps original kept (<root>/listen/<name>.mp4, crf 12); starts AND ends
        on start.png (first-last frame), so the clips chain with the gesture clips. Stops before a clip that would
        pass budget_usd (this container's list-price spend)."""
        import numpy as np
        import torch
        from PIL import Image

        from hyb.wan import A14B_FPS, NEGATIVE_B

        rate = GPU_S["H100"] + 8 * CPU_CORE_S + 64 * MEM_GIB_S
        img = Image.open(START).convert("RGB")
        s0 = np.asarray(img, np.float32)
        d = Path(root) / "listen"
        d.mkdir(parents=True, exist_ok=True)
        out, per = [], None
        for j in jobs:
            spent = (time.time() - self.t0) * rate
            if per and spent + per > budget_usd:
                out.append({"name": j["name"], "skipped": f"budget (${spent:.2f} spent, next ~${per:.2f})"})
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
                per = gen_s * rate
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
        print(f"SPEND listen {(time.time() - self.t0) * rate:.4f} (load {self.load_s}s)", flush=True)
        return out + [{"_container": True, "load_s": self.load_s, "usd": round((time.time() - self.t0) * rate, 4)}]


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
                  "mouth_open_frac": round(float((dk > rules["dark_frac_min"]).mean()), 3),
                  "mouth_dark_share_mean": round(float(dk.mean()), 4), "teeth_thresh": round(th, 4),
                  "mouth_w_px": round(float(np.median([mo["mouth_w"] for _, mo in mouths])), 1)})
        best = sorted(mm, key=lambda q: -q[1]["teeth"])[:4] + sorted(mm, key=lambda q: -q[1]["dark"])[:2]
        r["_mouth_samples"] = [(int(i), mo["crop"]) for i, mo in best]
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
