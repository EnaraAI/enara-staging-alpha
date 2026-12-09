"""Promo presenter with LongCat-Video-Avatar 1.6 (owner 9 Dec: the 8 Dec genfoot look, 480p head crop), on the NEW
Modal workspace. The genfoot talk stage (claude/lms-avatar-gen-footage, avatar-hybrid/genfoot.py `talk`) step for
step: same image pins, same start-frame crop (518, 0, 544, 704), same prompt, ai2v + 8-step distill + loraB, mix 4.
Each chunk starts from the same start frame, so identity and framing match across chunks.

Stages (PLC_STAGE): probe (CPU) | fetch (CPU: weights from Hugging Face into avatar-hybrid-work /work/longcat) |
talk (H100, one container per chunk). Every function prints `SPEND <stage> <usd>` from Modal list prices.
No secret is read or printed.
"""
import hashlib
import json
import os
import subprocess
import time
from pathlib import Path

import modal

HERE = Path(__file__).resolve().parent
APP = os.environ.get("PLC_APP", "avatar-promo-lc")
STAGE = os.environ.get("PLC_STAGE", "probe")
CPU_CORE_S, MEM_GIB_S = 0.0000131, 0.00000222
GPU_S = {"H200": 0.001261, "H100": 0.001097, "L4": 0.000222}
LC = "/work/longcat"
START_VOL = "/work/avbody2/start.png"
OUT = "/work/promo_lc"
LC_REV = "58eb336edc5c8c63389838727e40b8c18434e54e"

app = modal.App(APP)
work = modal.Volume.from_name("avatar-hybrid-work", create_if_missing=False)

cpu_image = (
    modal.Image.debian_slim(python_version="3.11")
    .pip_install("huggingface_hub==0.35.3", "hf_transfer==0.1.9")
    .env({"HF_HUB_ENABLE_HF_TRANSFER": "1", "PYTHONUNBUFFERED": "1", "HF_HOME": "/work/hf"})
    .add_local_file(HERE / "start_v2.png", "/root/start_v2.png")
)
lc_image = modal.Image.debian_slim()
if modal.is_local() and STAGE == "talk":
    lc_image = (  # genfoot.py lc_image, unchanged pins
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
        .add_local_file(HERE / "start_v2.png", "/root/start_v2.png")
        .add_local_file(HERE.parent / "promo.flac", "/root/promo.flac")
    )


class Meter:
    def __init__(self, stage, cores, mem_gib, gpu=None):
        self.stage, self.t0 = stage, time.time()
        self.rate = cores * CPU_CORE_S + mem_gib * MEM_GIB_S + (GPU_S[gpu] if gpu else 0.0)

    def done(self, extra=None):
        s = time.time() - self.t0
        print(f"SPEND {self.stage} {s * self.rate:.4f} ({s:.0f}s)", flush=True)
        return {"stage": self.stage, "s": round(s, 1), "usd": round(s * self.rate, 4), **(extra or {})}


def _md5(p):
    return hashlib.md5(Path(p).read_bytes()).hexdigest() if Path(p).exists() else None


def _gb(p):
    p = Path(p)
    return round(sum(f.stat().st_size for f in p.rglob("*") if f.is_file()) / 1e9, 2) if p.exists() else None


@app.function(image=cpu_image, cpu=1, memory=2048, timeout=600, volumes={"/work": work})
def probe() -> dict:
    m = Meter("probe", 1, 2)
    info = {"start_vol_md5": _md5(START_VOL), "start_repo_md5": _md5("/root/start_v2.png"),
            "longcat_gb": {d: _gb(f"{LC}/{d}") for d in ("LongCat-Video-Avatar-1.6", "LongCat-Video")},
            "lora": Path(f"{LC}/LongCat-Video-Avatar-1.6/loraB/lora.safetensors").exists(),
            "promo_lc": sorted(p.name for p in Path(OUT).glob("*")) if Path(OUT).exists() else []}
    print("PLC_PROBE " + json.dumps(info), flush=True)
    return m.done(info)


@app.function(image=cpu_image, cpu=2, memory=8192, timeout=3600, volumes={"/work": work})
def fetch() -> dict:
    """lc_fetch (claude/avatar-live-factory modal_hybrid.py) on the new workspace: Avatar-1.6 (no int8 copy) and
    LongCat-Video's tokenizer / umT5 / VAE / scheduler; FA2 on in the configs (FA3 is not in the image)."""
    from huggingface_hub import snapshot_download
    m = Meter("fetch", 2, 8)
    a = snapshot_download("meituan-longcat/LongCat-Video-Avatar-1.6", local_dir=f"{LC}/LongCat-Video-Avatar-1.6",
                          ignore_patterns=["base_model_int8/*", "*.md", "assets/*"], max_workers=8)
    b = snapshot_download("meituan-longcat/LongCat-Video", local_dir=f"{LC}/LongCat-Video",
                          allow_patterns=["tokenizer/*", "text_encoder/*", "vae/*", "scheduler/*", "*.json"], max_workers=8)
    tree = {}
    for root in (Path(a), Path(b)):
        for d in sorted(x for x in root.iterdir() if not x.name.startswith(".")):
            tree[f"{root.name}/{d.name}"] = _gb(d) if d.is_dir() else round(d.stat().st_size / 1e9, 2)
    fa = []
    for cfg in Path(f"{LC}/LongCat-Video-Avatar-1.6").rglob("config.json"):
        try:
            c = json.loads(cfg.read_text())
        except Exception:  # noqa: BLE001
            continue
        if "enable_flashattn3" in c or "enable_flashattn2" in c:
            c["enable_flashattn3"], c["enable_flashattn2"] = False, True
            cfg.write_text(json.dumps(c, indent=2))
            fa.append(str(cfg.relative_to(LC)))
    if not Path(START_VOL).exists():
        Path(START_VOL).parent.mkdir(parents=True, exist_ok=True)
        Path(START_VOL).write_bytes(Path("/root/start_v2.png").read_bytes())
    work.commit()
    out = {"tree_gb": tree, "fa2_on": fa}
    print("PLC_FETCH " + json.dumps(out), flush=True)
    return m.done(out)


@app.function(image=lc_image, gpu="H100", volumes={"/work": work}, cpu=8, memory=131072, timeout=3000, retries=0,
              max_containers=3)
def talk(job: dict, prompt: str) -> dict:
    """genfoot talk on one chunk of the promo speech: 93 frames + 80 per continuation at 25 fps."""
    import shutil

    import librosa
    import numpy as np
    import soundfile as sf
    from PIL import Image

    m = Meter(f"talk_{job['tag']}", 8, 128, "H100")
    tag, nseg = job["tag"], int(job["segments"])
    Path(OUT).mkdir(parents=True, exist_ok=True)
    final = Path(OUT) / f"{tag}.mp4"
    if final.exists() and final.stat().st_size > 10000 and not job.get("force"):
        return m.done({"tag": tag, "reused": True, "mp4": final.read_bytes()})
    start = START_VOL if Path(START_VOL).exists() else "/root/start_v2.png"
    x0, y0, w, h = job.get("crop", [518, 0, 544, 704])
    img = f"/tmp/{tag}_start.png"
    Image.open(start).convert("RGB").crop((x0, y0, x0 + w, y0 + h)).save(img)
    dur = (93 + (nseg - 1) * 80) / 25 + 0.5
    a, _ = librosa.load("/root/promo.flac", sr=16000, mono=True, offset=float(job["t0"]), duration=dur)
    a = np.pad(a, (0, max(0, int(dur * 16000) - len(a))))
    wav = f"/tmp/{tag}.wav"
    sf.write(wav, a, 16000)
    spec = {"prompt": prompt, "cond_image": img, "cond_audio": {"person1": wav}}
    js = f"/tmp/{tag}.json"
    Path(js).write_text(json.dumps(spec))
    out_dir = Path(LC) / "out" / f"promo_{tag}"
    shutil.rmtree(out_dir, ignore_errors=True)
    cmd = ["torchrun", "--nproc_per_node=1", "--master_port=29111", "run_demo_avatar_single_audio_to_video.py",
           "--context_parallel_size=1", f"--checkpoint_dir={LC}/LongCat-Video-Avatar-1.6", "--stage_1=ai2v",
           f"--input_json={js}", f"--output_dir={out_dir}", "--resolution=480p",
           f"--num_segments={nseg}", "--ref_img_index=10", "--mask_frame_range=0", "--use_distill", "--lora_path",
           "loraB/lora.safetensors", "--model_type", "avatar-v1.6", "--mix_steps=4", "--mix_alpha=1.0"]
    print(f"PLC_TALK {tag}: t0 {job['t0']} s, {nseg} segments, {dur:.2f} s audio, start {start}", flush=True)
    t = time.time()
    pr = subprocess.Popen(cmd, cwd="/opt/LongCat-Video", stdout=subprocess.PIPE, stderr=subprocess.STDOUT, text=True)
    tail = []
    for line in pr.stdout:
        if any(k in line for k in ("segment", "Error", "error", "Traceback", "out of memory", "Saving")) or len(tail) < 20:
            print(line.rstrip()[:300], flush=True)
        tail = (tail + [line.rstrip()[:300]])[-40:]
    rc = pr.wait()
    gen_s = round(time.time() - t, 1)
    vids = sorted(out_dir.rglob("*.mp4"), key=lambda p: p.stat().st_mtime) if out_dir.exists() else []
    if rc == 0 and vids:
        shutil.copy(vids[-1], final)
        shutil.rmtree(out_dir, ignore_errors=True)
        work.commit()
        return m.done({"tag": tag, "gen_s": gen_s, "mp4": final.read_bytes()})
    return m.done({"tag": tag, "rc": rc, "gen_s": gen_s, "error": "\n".join(tail[-30:])})


@app.local_entrypoint()
def main(cfg: str = "avatar-hybrid/promo/lc/promo_lc.json", out: str = "out"):
    C = json.loads(Path(cfg).read_text())
    Path(out).mkdir(parents=True, exist_ok=True)
    if STAGE == "probe":
        r = probe.remote()
    elif STAGE == "fetch":
        r = fetch.remote()
    elif STAGE == "talk":
        jobs = [j for j in C["chunks"] if j["tag"] in C.get("run_tags", [j["tag"] for j in C["chunks"]])]
        res = list(talk.map(jobs, kwargs={"prompt": C["prompt"]}, return_exceptions=True))
        r = []
        for x in res:
            if isinstance(x, Exception):
                r.append({"error": repr(x)[:500]})
                continue
            if x.get("mp4"):
                Path(out, f"{x['tag']}.mp4").write_bytes(x.pop("mp4"))
            r.append(x)
    else:
        raise SystemExit(f"unknown stage {STAGE}")
    print("PLC_RESULT " + json.dumps(r)[:4000], flush=True)
    Path(out, f"{STAGE}.json").write_text(json.dumps(r, indent=1))
