"""ENARA hybrid LIVE full-body avatar, test 1 (m2): a per-teacher library of real-looking Wan 2.2 clips that all
start and end in one neutral pose, chained live by state, MuseTalk 1.5 redraws the mouth, our board on top.

    modal run avatar-hybrid/modal_hybrid.py --stage <stage> --arg <arg> --out out

Stages (run.json "jobs" lists "stage" or "stage:arg"):
  frame     H100  start frame: BiRefNet cut-out of m2 placed at v4's spot in the plate, Qwen-Image-Edit-2511 harmonise
  wantest   H100  dry run: one clip plain I2V vs last-frame-anchored, at the window size
  clips     H100  the clip library (run.json "clips": {name: [seeds]})
  prep      L4    per clip: person matte, pose distance to the start frame, pointing apex, face track
  chain     CPU   clip graph from the demo event json -> 30 s window video, joins blended (RAFT flow morph)
  lips      L40S  MuseTalk 1.5 on the chained video + demo wav; Arabic lip-sync scores
  final     CPU   1080p composite: plate + window + self-drawing board (occluded by the person) + audio; side-by-side
  bench     T4/L4/A10G/L40S  MuseTalk streaming throughput, batch 1 and batched
Volumes: ours `avatar-hybrid-work` (/work). Read only: avatar-wan-cache (/wancache, Wan TI2V-5B weights),
avatar-sync-work (/sync, Arabic SyncNet), avatar-assembly-work (/asm, v4 video).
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
EXT = HERE.parent / "ext"
APP = os.environ.get("HYB_APP", "avatar-hybrid")
STAGE = os.environ.get("HYB_STAGE", "all")
CPU_CORE_S, MEM_GIB_S = 0.0000131, 0.00000222
GPU_S = {"H100": 0.001097, "L40S": 0.000542, "A10G": 0.000306, "L4": 0.000222, "T4": 0.000164}
IGN = ["**/__pycache__/**", "**/*.pyc"]

app = modal.App(APP)
work = modal.Volume.from_name("avatar-hybrid-work", create_if_missing=True)
wancache = modal.Volume.from_name("avatar-wan-cache").read_only()
syncvol = modal.Volume.from_name("avatar-sync-work").read_only()
asmvol = modal.Volume.from_name("avatar-assembly-work").read_only()

GROUPS = {"gen": {"frame", "pick", "prep", "chain", "pipeline", "bigtest", "big", "mframe", "mclips"}, "wan": {"wantest", "clips"},
          "lips": {"lips", "final", "bench", "lipstest", "pipeline", "big", "mframe"}}


def _want(group):
    return modal.is_local() and (STAGE == "all" or STAGE in GROUPS[group])


gen_image = wan_image = lips_image = modal.Image.debian_slim()  # placeholders (remote side / stages not run)
if _want("gen") or _want("wan") or _want("lips"):
    _gen = (
        modal.Image.debian_slim(python_version="3.11")
        .apt_install("ffmpeg", "libgl1", "libglib2.0-0")
        .pip_install(
            "torch==2.8.0", "torchvision==0.23.0", "diffusers==0.36.0", "transformers==4.57.1", "accelerate==1.10.1",
            "huggingface_hub==0.35.3", "hf_transfer==0.1.9", "ftfy==6.3.1", "sentencepiece==0.2.1",
            "safetensors==0.6.2", "Pillow==11.3.0", "numpy==2.2.6", "timm==1.0.20", "kornia==0.8.1", "einops==0.8.1",
            "opencv-python-headless==4.12.0.88", "scipy==1.16.2",
        )
        .pip_install("peft==0.17.1")
        .env({"HF_HOME": "/work/hf", "HF_HUB_ENABLE_HF_TRANSFER": "1", "TOKENIZERS_PARALLELISM": "false",
              "PYTHONUNBUFFERED": "1"})
        .add_local_dir(HERE / "hyb", "/root/hyb", ignore=IGN)
        .add_local_dir(HERE / "inputs", "/root/inputs", ignore=IGN)
    )
    # avatar-wan / avatar-motion's image step for step (cached layers), + opencv
    _wan = (
        modal.Image.debian_slim(python_version="3.11")
        .apt_install("ffmpeg")
        .pip_install(
            "torch==2.8.0", "torchvision==0.23.0", "diffusers==0.35.2", "transformers==4.56.2", "accelerate==1.10.1",
            "huggingface_hub==0.34.4", "hf_transfer==0.1.9", "ftfy==6.3.1", "sentencepiece==0.2.1",
            "safetensors==0.6.2", "Pillow==11.3.0", "numpy==2.2.6",
        )
        .env({"HF_HOME": "/wancache/hf", "HF_HUB_ENABLE_HF_TRANSFER": "1", "TOKENIZERS_PARALLELISM": "false",
              "PYTHONUNBUFFERED": "1"})
        .add_local_dir(HERE / "hyb", "/root/hyb", ignore=IGN)
        .add_local_dir(HERE / "inputs", "/root/inputs", ignore=IGN)
    )

    # MuseTalk 1.5 (pinned commit) + MediaPipe face track + the Arabic SyncNet scorer (avatar-sync, pinned) + compositor
    MUSETALK_REV = "c7513c27150a86d8c11222a5058940269fd06196"
    _lips = (
        modal.Image.debian_slim(python_version="3.11")
        .apt_install("git", "ffmpeg", "libgl1", "libglib2.0-0", "fonts-dejavu-core")
        .pip_install("torch==2.4.1", "torchvision==0.19.1", index_url="https://download.pytorch.org/whl/cu121")
        .pip_install(
            "diffusers==0.30.2", "transformers==4.39.2", "accelerate==0.28.0", "huggingface_hub==0.30.2",
            "hf_transfer==0.1.9", "numpy==1.26.4", "opencv-python-headless==4.10.0.84", "librosa==0.11.0",
            "soundfile==0.12.1", "einops==0.8.1", "omegaconf==2.3.0", "mediapipe==0.10.14", "scipy==1.13.1",
            "matplotlib==3.9.2", "Pillow==10.4.0",
        )
        .run_commands(f"git clone -q https://github.com/TMElyralab/MuseTalk /opt/MuseTalk && cd /opt/MuseTalk && "
                      f"git checkout -q {MUSETALK_REV}")
        .env({"HF_HOME": "/work/hf", "HF_HUB_ENABLE_HF_TRANSFER": "1", "PYTHONUNBUFFERED": "1",
              "TOKENIZERS_PARALLELISM": "false"})
        .add_local_dir(HERE / "hyb", "/root/hyb", ignore=IGN)
        .add_local_dir(HERE / "inputs", "/root/inputs", ignore=IGN)
    )
    if (EXT / "avatar-sync" / "syncscore").exists():
        _lips = _lips.add_local_dir(EXT / "avatar-sync" / "syncscore", "/opt/sync/syncscore", ignore=IGN)

    gen_image = _gen if _want("gen") else gen_image
    wan_image = _wan if _want("wan") else wan_image
    lips_image = _lips if _want("lips") else lips_image

class Meter:
    def __init__(self, stage, cores, mem_gib, gpu=None):
        self.stage, self.t0 = stage, time.time()
        self.rate = cores * CPU_CORE_S + mem_gib * MEM_GIB_S + (GPU_S[gpu] if gpu else 0.0)

    def done(self, extra=None):
        s = time.time() - self.t0
        print(f"SPEND {self.stage} {s * self.rate:.4f} ({s:.0f}s)", flush=True)
        files = (extra or {}).pop("files", None) if extra else None
        out = _plain({"stage": self.stage, "s": round(s, 1), "usd": round(s * self.rate, 4), **(extra or {})})
        if files is not None:
            out["files"] = files
        return out


def _plain(x):
    """JSON-safe copy (numpy scalars -> python), so results unpickle on the runner without numpy."""
    def conv(o):
        try:
            return o.item()
        except Exception:  # noqa: BLE001
            return str(o)
    return json.loads(json.dumps(x, default=conv))


def _png(im):
    b = io.BytesIO()
    im.save(b, format="PNG")
    return b.getvalue()


def _jpg(im, q=90):
    b = io.BytesIO()
    im.convert("RGB").save(b, format="JPEG", quality=q)
    return b.getvalue()


def write_mp4(path, frames, fps, crf=16, audio=None, preset="medium"):
    """frames: (N, H, W, 3) uint8 RGB (or an iterable of them, then size must be known from the first)."""
    import subprocess

    import numpy as np

    frames = np.asarray(frames)
    n, h, w = frames.shape[:3]
    cmd = ["ffmpeg", "-y", "-hide_banner", "-loglevel", "error", "-f", "rawvideo", "-pix_fmt", "rgb24", "-s",
           f"{w}x{h}", "-r", str(fps), "-i", "-"]
    if audio:
        cmd += ["-i", str(audio), "-c:a", "aac", "-b:a", "160k", "-shortest"]
    cmd += ["-c:v", "libx264", "-preset", preset, "-crf", str(crf), "-pix_fmt", "yuv420p", "-movflags", "+faststart",
            str(path)]
    subprocess.run(cmd, input=frames.tobytes(), check=True)


def read_mp4(path):
    import subprocess

    import numpy as np

    pr = subprocess.run(["ffprobe", "-v", "error", "-select_streams", "v:0", "-show_entries", "stream=width,height",
                         "-of", "csv=p=0", str(path)], capture_output=True, text=True, check=True)
    w, h = map(int, pr.stdout.strip().split(",")[:2])
    raw = subprocess.run(["ffmpeg", "-v", "error", "-i", str(path), "-f", "rawvideo", "-pix_fmt", "rgb24", "-"],
                         capture_output=True, check=True).stdout
    return np.frombuffer(raw, np.uint8).reshape(-1, h, w, 3)


# ------------------------------------------------------------------------------------------------ frame
QWEN_EDIT = ("Qwen/Qwen-Image-Edit-2511", "6f3ccc0b56e431dc6a0c2b2039706d7d26f22cb9")


@app.function(image=gen_image, volumes={"/work": work}, cpu=8, memory=16384, timeout=3600)
def fetch_fn(what: str) -> dict:
    from huggingface_hub import snapshot_download

    m = Meter(f"fetch_{what}", 8, 16)
    repo, rev = {"qwen": QWEN_EDIT, "birefnet": ("ZhengPeng7/BiRefNet", "e2bf8e4460fc8fa32bba5ea4d94b3233d367b0e4")}[what]
    p = snapshot_download(repo, revision=rev)
    work.commit()
    gb = sum(f.stat().st_size for f in Path(p).rglob("*") if f.is_file()) / 1e9
    return m.done({"path": p, "gb": round(gb, 1)})


@app.function(image=gen_image, gpu="H100", volumes={"/work": work}, cpu=8, memory=65536, timeout=3600,
              scaledown_window=2)
def frame_fn(cfg: dict) -> dict:
    import numpy as np
    import torch
    from PIL import Image

    sys.path.insert(0, "/root")
    from hyb import frame as fr
    from hyb import geo
    from hyb.matte import Matter

    m = Meter("frame", 8, 64, "H100")
    files, log = {}, {}
    bg = geo.plate_window("/root/inputs/plate_classroom.png")
    plate = geo.plate_frame("/root/inputs/plate_classroom.png")
    src = np.asarray(Image.open("/root/inputs/teacher_m2_front.jpg").convert("RGB"))
    matter = Matter()
    a_src = matter(src)[0]
    comp, a_comp, place = fr.place_person(bg, src, a_src)
    log["place"] = place
    files["frame_composite_raw.png"] = _png(comp)
    files["frame_composite_raw_1080.jpg"] = _jpg(fr.to_frame(plate, comp))

    from diffusers import QwenImageEditPlusPipeline

    t0 = time.time()
    pipe = QwenImageEditPlusPipeline.from_pretrained(QWEN_EDIT[0], revision=QWEN_EDIT[1],
                                                     torch_dtype=torch.bfloat16).to("cuda")
    log["load_s"] = round(time.time() - t0, 1)
    face_src = Image.open("/root/inputs/teacher_m2_portrait.jpg").convert("RGB")
    results = []
    for j in cfg["edits"]:
        imgs = [comp] if j.get("inputs", "comp") == "comp" else [comp, face_src]
        for seed in j["seeds"]:
            t = time.time()
            out = pipe(image=imgs, prompt=j["prompt"], negative_prompt=j.get("negative", " "),
                       true_cfg_scale=j.get("cfg", 4.0), num_inference_steps=j.get("steps", 40),
                       height=geo.GEN_H, width=geo.GEN_W, generator=torch.Generator("cuda").manual_seed(seed)).images[0]
            out = out.resize((geo.GEN_W, geo.GEN_H), Image.LANCZOS)
            a = matter(np.asarray(out))[0].astype(np.float32) / 255
            dil = np.maximum(a, a_comp)
            from scipy.ndimage import maximum_filter
            dil = maximum_filter(dil, size=41)
            st = fr.bg_shift(bg, out, dil)
            name = f"frame_{j['name']}_s{seed}"
            files[f"{name}.png"] = _png(out)
            files[f"{name}_1080.jpg"] = _jpg(fr.to_frame(plate, out))
            ys_ = np.nonzero(a > 0.5)[0]
            hr = {}
            if j.get("head") == "restore":
                out, hr = fr.head_restore(comp, out, a_comp)
                files[f"{name}.png"] = _png(out)
            rp, gain = fr.replate(bg, out, a, place["feet"], place["cx"], float(np.ptp(ys_)) if len(ys_) else 900.0)
            files[f"{name}_replate.png"] = _png(rp)
            files[f"{name}_replate_1080.jpg"] = _jpg(fr.to_frame(plate, rp))
            Path("/work/frame").mkdir(parents=True, exist_ok=True)
            Path(f"/work/frame/{name}_replate.png").write_bytes(files[f"{name}_replate.png"])
            results.append({"name": name, "s": round(time.time() - t, 1), **st, **hr, "tone_gain": round(gain, 3),
                            "person_h_px": int(np.ptp(np.nonzero(a > 0.5)[0])) if (a > 0.5).any() else 0})
            print(json.dumps(results[-1]), flush=True)
            Path("/work/frame").mkdir(parents=True, exist_ok=True)
            Path(f"/work/frame/{name}.png").write_bytes(files[f"{name}.png"])
    Path("/work/frame/composite_raw.png").write_bytes(files["frame_composite_raw.png"])
    work.commit()
    # contact sheet: raw composite + every edit (window crops, side by side)
    tiles = [comp] + [Image.open(io.BytesIO(files[f"{r['name']}.png"])) for r in results]
    tw, th = geo.GEN_W // 2, geo.GEN_H // 2
    sheet = Image.new("RGB", (tw * len(tiles), th), "white")
    for i, t in enumerate(tiles):
        sheet.paste(t.resize((tw, th), Image.LANCZOS), (i * tw, 0))
    files["frame_sheet.jpg"] = _jpg(sheet)
    log["edits"] = results
    return m.done({"files": files, "log": log})


@app.function(image=gen_image, volumes={"/work": work}, cpu=2, memory=4096, timeout=600)
def copy_fn(src: str, dst: str) -> dict:
    Path(dst).parent.mkdir(parents=True, exist_ok=True)
    Path(dst).write_bytes(Path(src).read_bytes())
    work.commit()
    return {"copied": dst}


@app.function(image=gen_image, volumes={"/work": work}, cpu=2, memory=4096, timeout=600)
def pick_frame(name: str) -> dict:
    """Copies the chosen start frame to /work/frame/start.png."""
    p = Path(f"/work/frame/{name}.png")
    Path("/work/frame/start.png").write_bytes(p.read_bytes())
    work.commit()
    return {"start": name}


# ------------------------------------------------------------------------------------------------ MEDIUM frame
@app.function(image=gen_image, gpu="H100", volumes={"/work": work}, cpu=8, memory=65536, timeout=1800,
              scaledown_window=2, retries=0)
def mframe_fn(cfg: dict) -> dict:
    """MEDIUM start window: the wide start frame zoomed 2.4x (soft), sharpened by Qwen-Image-Edit-2511 (same
    framing), + BiRefNet mattes of each edit and of the portrait (for the head paste on CPU)."""
    import numpy as np
    import torch
    from PIL import Image

    sys.path.insert(0, "/root")
    from hyb import frame as fr
    from hyb import geo
    from hyb.matte import Matter

    m = Meter("mframe", 8, 64, "H100")
    plate = geo.plate_frame("/root/inputs/plate_classroom.png")
    wide = fr.to_frame(plate, Image.open("/work/frame/start.png").convert("RGB"))
    med = geo.medium_from_wide(wide)
    x0, y0, w, h = geo.MWIN
    raw = med.crop((x0, y0, x0 + w, y0 + h)).resize((geo.GEN_W, geo.GEN_H), Image.LANCZOS)
    d = Path("/work/mframe")
    d.mkdir(parents=True, exist_ok=True)
    raw.save(d / "raw.png")
    files = {"mframe/raw.png": _png(raw)}
    matter = Matter()
    portrait = Image.open("/root/inputs/teacher_m2_portrait.jpg").convert("RGB")
    np.save(d / "portrait_matte.npy", matter(np.asarray(portrait))[0])
    from diffusers import QwenImageEditPlusPipeline

    _log("loading Qwen-Image-Edit-2511")
    pipe = QwenImageEditPlusPipeline.from_pretrained(QWEN_EDIT[0], revision=QWEN_EDIT[1],
                                                     torch_dtype=torch.bfloat16).to("cuda")
    names = []
    for j in cfg["edits"]:
        imgs = [raw] if j.get("inputs", "comp") == "comp" else [raw, portrait]
        for seed in j["seeds"]:
            out = pipe(image=imgs, prompt=j["prompt"], negative_prompt=j.get("negative", " "),
                       true_cfg_scale=j.get("cfg", 4.0), num_inference_steps=j.get("steps", 40),
                       height=geo.GEN_H, width=geo.GEN_W,
                       generator=torch.Generator("cuda").manual_seed(seed)).images[0]
            out = out.resize((geo.GEN_W, geo.GEN_H), Image.LANCZOS)
            name = f"m_{j['name']}_s{seed}"
            out.save(d / f"{name}.png")
            np.save(d / f"{name}_matte.npy", matter(np.asarray(out))[0])
            files[f"mframe/{name}_edit.png"] = _png(out)
            names.append(name)
            _log(f"edit {name}")
    work.commit()
    return m.done({"files": files, "names": names})


@app.function(image=lips_image, volumes={"/work": work}, cpu=4, memory=16384, timeout=1200)
def mhead_fn(names: list) -> dict:
    """Per edit: person (matte) on the exact MEDIUM plate window + the portrait's head pasted by landmarks;
    the MEDIUM 1080p frame and a sheet."""
    import numpy as np
    from PIL import Image

    sys.path.insert(0, "/root")
    from hyb import frame as fr
    from hyb import geo

    m = Meter("mhead", 4, 16)
    d = Path("/work/mframe")
    plate_m = geo.medium_from_wide(geo.plate_frame("/root/inputs/plate_classroom.png"))
    x0, y0, w, h = geo.MWIN
    bgw = np.asarray(plate_m.crop((x0, y0, x0 + w, y0 + h)).resize((geo.GEN_W, geo.GEN_H), Image.LANCZOS),
                     np.float32)
    portrait = Image.open("/root/inputs/teacher_m2_portrait.jpg").convert("RGB")
    a_p = np.load(d / "portrait_matte.npy").astype(np.float32) / 255
    files, info, tiles = {}, {}, []
    for name in ["raw"] + names:
        ed = Image.open(d / f"{name}.png").convert("RGB")
        if name == "raw":
            rp = ed
        else:
            a = np.load(d / f"{name}_matte.npy").astype(np.float32)[..., None] / 255
            rp = Image.fromarray((bgw * (1 - a) + np.asarray(ed, np.float32) * a).clip(0, 255).astype(np.uint8))
        out, inf = fr.paste_head(rp, portrait, a_p)
        info[name] = inf
        out.save(d / f"{name}_head.png")
        full = plate_m.copy()
        full.paste(out.resize((w, h), Image.LANCZOS), (x0, y0))
        files[f"mframe/{name}_medium_1080.png"] = _png(full)
        files[f"mframe/{name}_head.png"] = _png(out)
        tiles.append(out.resize((416, 544), Image.LANCZOS))
        _log(f"{name} {inf}")
    sheet = Image.new("RGB", (416 * len(tiles), 544), "white")
    for k, t in enumerate(tiles):
        sheet.paste(t, (416 * k, 0))
    files["mframe/sheet.jpg"] = _jpg(sheet)
    work.commit()
    return m.done({"files": files, "info": info})


# ------------------------------------------------------------------------------------------------ wan
@app.cls(image=wan_image, gpu="H100", volumes={"/wancache": wancache, "/work": work}, timeout=3600,
         scaledown_window=2, max_containers=2, memory=65536)
class Wan:
    @modal.enter()
    def load(self):
        sys.path.insert(0, "/root")
        from hyb.wan import WanGen

        self.t0 = time.time()
        self.g = WanGen()
        self.load_s = round(time.time() - self.t0, 1)
        print(f"wan loaded in {self.load_s}s", flush=True)

    @modal.method()
    def gen(self, name: str, clip: str, seed: int, last: bool, frames: int, steps: int, start: str) -> dict:
        import numpy as np
        from PIL import Image

        sys.path.insert(0, "/root")
        from hyb import geo
        from hyb.wan import FPS, prompt_for

        img = Image.open(start).convert("RGB").resize((geo.GEN_W, geo.GEN_H), Image.LANCZOS)
        t = time.time()
        arr = self.g.gen(img, prompt_for(clip), seed, geo.GEN_W, geo.GEN_H, frames=frames, steps=steps, last=last)
        gen_s = round(time.time() - t, 1)
        d = Path("/work/clips")
        d.mkdir(parents=True, exist_ok=True)
        write_mp4(d / f"{name}.mp4", arr, FPS, crf=12, preset="slow")
        s0 = np.asarray(img, np.float32)
        end_mad = float(np.abs(arr[-1].astype(np.float32) - s0).mean())
        start_mad = float(np.abs(arr[0].astype(np.float32) - s0).mean())
        work.commit()
        prev = Path("/tmp/prev.mp4")
        write_mp4(prev, arr[:, ::2, ::2], FPS, crf=26)
        idx = np.linspace(0, len(arr) - 1, 6).round().astype(int)
        strip = np.concatenate([arr[i, ::4, ::4] for i in idx], 1)
        return {"name": name, "gen_s": gen_s, "frames": int(len(arr)), "start_mad": round(start_mad, 2),
                "end_mad": round(end_mad, 2), "mp4_small": prev.read_bytes(), "strip": _jpg(Image.fromarray(strip)),
                "usd": round(gen_s * GPU_S["H100"], 3)}


@app.function(image=gen_image, volumes={"/work": work}, cpu=8, memory=16384, timeout=3600)
def fetch_a14b() -> dict:
    from huggingface_hub import snapshot_download

    sys.path.insert(0, "/root")
    from hyb.wan import A14B_ID, A14B_REV, LIGHT_DIR, LIGHT_ID, LIGHT_REV

    m = Meter("fetch_a14b", 8, 16)
    p = snapshot_download(A14B_ID, revision=A14B_REV, allow_patterns=["model_index.json", "scheduler/*", "text_encoder/*",
                                                                       "tokenizer/*", "transformer/*", "transformer_2/*",
                                                                       "vae/*"])
    snapshot_download(LIGHT_ID, revision=LIGHT_REV, allow_patterns=[f"{LIGHT_DIR}/*.safetensors"])
    work.commit()
    gb = sum(f.stat().st_size for f in Path(p).rglob("*") if f.is_file()) / 1e9
    return m.done({"gb": round(gb, 1)})


A14B_PREP = "/work/a14b_light_bf16"


def _log(msg):
    print(time.strftime("%H:%M:%S", time.gmtime()), msg, flush=True)


@app.function(image=gen_image, volumes={"/work": work, "/wancache": wancache,
                                        "/hw": modal.Volume.from_name("avatar-head-work").read_only()},
              cpu=8, memory=180224, timeout=5400)
def prep_a14b() -> dict:
    """CPU only: find or download Wan2.2-I2V-A14B (Diffusers, fp32 experts), load it in bf16, fuse the Lightning
    4-step LoRAs into both experts, save one bf16 pipeline folder for the GPU function."""
    import torch

    m = Meter("prep_a14b", 8, 176)
    if Path(A14B_PREP, "done.json").exists():
        _log("prepared weights already there")
        return m.done({"cached": True, **json.loads(Path(A14B_PREP, "done.json").read_text())})
    for root in ("/wancache", "/hw"):  # other volumes: any A14B / I2V weights already there?
        hits = [str(p) for p in Path(root).glob("**/*I2V-A14B*")][:5] if Path(root).exists() else []
        _log(f"probe {root}: {hits or 'no A14B'}")
    from diffusers import WanImageToVideoPipeline
    from huggingface_hub import snapshot_download

    sys.path.insert(0, "/root")
    from hyb.wan import A14B_ID, A14B_REV, LIGHT_DIR, LIGHT_ID, LIGHT_REV

    _log("download (resumes a partial cache)")
    p = snapshot_download(A14B_ID, revision=A14B_REV, max_workers=16,
                          allow_patterns=["model_index.json", "scheduler/*", "text_encoder/*", "tokenizer/*",
                                          "transformer/*", "transformer_2/*", "vae/*"])
    lp = snapshot_download(LIGHT_ID, revision=LIGHT_REV, allow_patterns=[f"{LIGHT_DIR}/*.safetensors"])
    work.commit()
    gb = sum(f.stat().st_size for f in Path(p).rglob("*") if f.is_file()) / 1e9
    _log(f"downloaded {gb:.1f} GB; loading in bf16 on CPU")
    pipe = WanImageToVideoPipeline.from_pretrained(p, torch_dtype=torch.bfloat16)
    _log("loaded; fusing Lightning LoRAs")
    fused = False
    try:
        pipe.load_lora_weights(f"{lp}/{LIGHT_DIR}", weight_name="high_noise_model.safetensors", adapter_name="light")
        pipe.load_lora_weights(f"{lp}/{LIGHT_DIR}", weight_name="low_noise_model.safetensors", adapter_name="light_2",
                               load_into_transformer_2=True)
        pipe.set_adapters(["light", "light_2"], adapter_weights=[1.0, 1.0])
        pipe.fuse_lora(components=["transformer", "transformer_2"], lora_scale=1.0)
        pipe.unload_lora_weights()
        fused = True
        _log("fused")
    except Exception as e:  # noqa: BLE001
        _log(f"LoRA fuse failed, saving the base model: {e!r}"[:600])
    _log("saving bf16 pipeline")
    pipe.save_pretrained(A14B_PREP, safe_serialization=True, max_shard_size="10GB")
    info = {"fused_lightning": fused, "src_gb": round(gb, 1),
            "out_gb": round(sum(f.stat().st_size for f in Path(A14B_PREP).rglob("*") if f.is_file()) / 1e9, 1)}
    Path(A14B_PREP, "done.json").write_text(json.dumps(info))
    work.commit()
    _log(f"done {info}")
    return m.done(info)


@app.cls(image=gen_image, gpu="H100", volumes={"/work": work}, timeout=1200, scaledown_window=2, max_containers=2,
         memory=131072, cpu=8, retries=0)
class WanA14B:
    @modal.enter()
    def load(self):
        sys.path.insert(0, "/root")
        from hyb.wan import WanBig

        self.t0 = time.time()
        self.err = None
        try:  # never crash-loop the GPU container on a load error: fail the call instead
            info = json.loads(Path(A14B_PREP, "done.json").read_text())
            _log(f"GPU container up; loading prepared bf16 weights {info}")
            self.g = WanBig(path=A14B_PREP, fused=info["fused_lightning"], lightning=True)
        except Exception as e:  # noqa: BLE001
            self.err = repr(e)[:800]
            _log(f"LOAD FAILED {self.err}")
        self.load_s = round(time.time() - self.t0, 1)
        print(f"A14B loaded in {self.load_s}s", flush=True)

    @modal.method()
    def gen(self, name: str, clip: str, seed: int, frames: int, steps: int, start: str) -> dict:
        return _a14b_gen(self, name, clip, seed, frames, steps, start)


def _a14b_gen(self, name: str, clip: str, seed: int, frames: int, steps: int, start: str) -> dict:
        import numpy as np
        import torch

        if self.err:
            raise RuntimeError(f"A14B load failed: {self.err}")
        from PIL import Image

        sys.path.insert(0, "/root")
        from hyb import geo
        from hyb.wan import A14B_FPS, prompt_for, retime

        img = Image.open(start).convert("RGB").resize((geo.GEN_W, geo.GEN_H), Image.LANCZOS)
        _log(f"generate {name}")
        t = time.time()
        torch.cuda.reset_peak_memory_stats()
        arr = self.g.gen(img, prompt_for(clip), seed, geo.GEN_W, geo.GEN_H, frames=frames, steps=steps)
        gen_s = round(time.time() - t, 1)
        _log(f"generated {name} in {gen_s}s; retime 16->25 fps")
        t = time.time()
        arr25 = retime(arr, A14B_FPS, 25)
        retime_s = round(time.time() - t, 1)
        d = Path("/work/clips")
        d.mkdir(parents=True, exist_ok=True)
        write_mp4(d / f"{name}.mp4", arr25, 25, crf=12, preset="slow")
        write_mp4(d / f"{name}_16fps.mp4", arr, A14B_FPS, crf=12, preset="slow")
        s0 = np.asarray(img, np.float32)
        work.commit()
        prev = Path("/tmp/prev.mp4")
        write_mp4(prev, arr25[:, ::2, ::2], 25, crf=26)
        idx = np.linspace(0, len(arr25) - 1, 6).round().astype(int)
        strip = np.concatenate([arr25[i, ::4, ::4] for i in idx], 1)
        return {"name": name, "gen_s": gen_s, "retime_s": retime_s, "frames": int(len(arr25)),
                "end_mad": round(float(np.abs(arr25[-1].astype(np.float32) - s0).mean()), 2),
                "peak_mem_gb": round(torch.cuda.max_memory_allocated() / 1e9, 1), "load_s": self.load_s,
                "container_s": round(time.time() - self.t0, 1), "mp4_small": prev.read_bytes(),
                "strip": _jpg(Image.fromarray(strip)), "usd": round((gen_s + retime_s) * GPU_S["H100"], 3)}


@app.cls(image=gen_image, gpu="H100", volumes={"/work": work}, timeout=3000, scaledown_window=2, max_containers=1,
         memory=131072, cpu=8, retries=0)
class WanA14BFull:
    """The full A14B (no Lightning): 40 steps, CFG 3.5 on both experts. For the quality-vs-cost comparison only."""

    @modal.enter()
    def load(self):
        sys.path.insert(0, "/root")
        from hyb.wan import WanBig

        self.t0, self.err = time.time(), None
        try:
            _log("full A14B container up")
            self.g = WanBig(path=A14B_PREP, fused=True, lightning=False)
        except Exception as e:  # noqa: BLE001
            self.err = repr(e)[:800]
            _log(f"LOAD FAILED {self.err}")
        self.load_s = round(time.time() - self.t0, 1)

    @modal.method()
    def gen(self, name: str, clip: str, seed: int, frames: int, steps: int, start: str) -> dict:
        return _a14b_gen(self, name, clip, seed, frames, steps, start)


@app.function(image=gen_image, volumes={"/work": work}, cpu=4, memory=16384, timeout=1800)
def face_compare(pairs: list, box: tuple = (440, 20, 700, 300), full: bool = False) -> dict:
    """Face close-up strips (2.2x head crop around the start-frame head, every 6th frame) of clip pairs."""
    import numpy as np
    from PIL import Image, ImageDraw

    rows = []
    for a, b in pairs:
        for name in (a, b):
            fr = read_mp4(f"/work/clips/{name}.mp4")
            tiles = []
            for i in range(0, min(len(fr), 126), 9):
                im = Image.fromarray(fr[i]).crop(box).resize((180, 194), Image.BICUBIC)
                ImageDraw.Draw(im).text((3, 3), f"{name[:14]} f{i}", fill=(255, 0, 0))
                tiles.append(im)
            row = Image.new("RGB", (180 * len(tiles), 194), "white")
            for k, t in enumerate(tiles):
                row.paste(t, (180 * k, 0))
            rows.append(row)
    W = max(r.width for r in rows)
    sheet = Image.new("RGB", (W, 194 * len(rows)), "white")
    for k, r in enumerate(rows):
        sheet.paste(r, (0, 194 * k))
    files = {"face_5b_vs_a14b.jpg" if not full else "face_compare.jpg": _jpg(sheet, 90)}
    if full:  # full frames side by side at 3 times
        for a, b in pairs:
            fa, fb = read_mp4(f"/work/clips/{a}.mp4"), read_mp4(f"/work/clips/{b}.mp4")
            tiles = []
            for i in (20, 60, 100):
                tiles += [Image.fromarray(fa[min(i, len(fa) - 1)]).resize((416, 544)),
                          Image.fromarray(fb[min(i, len(fb) - 1)]).resize((416, 544))]
            sh = Image.new("RGB", (416 * len(tiles), 544), "white")
            for k, t in enumerate(tiles):
                sh.paste(t, (416 * k, 0))
            files[f"full_{a}_vs_{b}.jpg"] = _jpg(sh, 88)
    return {"files": files}


def run_clips(jobs, start="/work/frame/start.png"):
    """jobs: [(name, clip, seed, last, frames, steps)] -> results, files."""
    w = Wan()
    files, res = {}, []
    calls = [(n, c, s, l, f, st, start) for n, c, s, l, f, st in jobs]
    for args, r in zip(calls, w.gen.starmap(calls, return_exceptions=True)):
        if isinstance(r, Exception):
            print("clip failed", args[0], repr(r)[:400], flush=True)
            res.append({"name": args[0], "error": repr(r)[:400]})
            continue
        files[f"clips/{r['name']}_small.mp4"] = r.pop("mp4_small")
        files[f"clips/{r['name']}_strip.jpg"] = r.pop("strip")
        res.append(r)
        print(json.dumps(r), flush=True)
    return res, files


# ------------------------------------------------------------------------------------------------ prep
def _activity_apex(cat, dist, ext):
    import numpy as np

    sig = np.asarray(ext if cat in ("point_left", "point_mid", "point_right", "handover") else dist, float)
    if sig.max() <= 0:
        return 0, sig
    k = np.convolve(sig, np.ones(3) / 3, mode="same")
    return int(np.argmax(k >= 0.85 * k.max())), sig


@app.function(image=gen_image, gpu="L4", volumes={"/work": work}, cpu=4, memory=32768, timeout=3600,
              scaledown_window=2)
def prep_fn(names: list) -> dict:
    """Per clip: BiRefNet matte per frame, pose distance to the start frame (1 - IoU of the mattes), arm extension
    toward the board (left edge of the upper-body matte), apex frame, outfit colour drift; contact strip."""
    import numpy as np
    from PIL import Image, ImageDraw

    sys.path.insert(0, "/root")
    from hyb.chain import category
    from hyb.matte import Matter

    m = Meter("prep", 4, 32, "L4")
    matter = Matter()
    start = np.asarray(Image.open("/work/frame/start.png").convert("RGB"))
    m0 = matter(start)[0] > 127
    ys, xs = np.nonzero(m0)
    top, bot = ys.min(), ys.max()
    upper = (np.arange(start.shape[0]) < top + 0.55 * (bot - top))[:, None]
    left0 = xs[ys < top + 0.55 * (bot - top)].min()
    torso = slice(int(top + 0.22 * (bot - top)), int(top + 0.45 * (bot - top)))
    legs = slice(int(top + 0.6 * (bot - top)), int(top + 0.9 * (bot - top)))

    def colors(f, mk):
        return [f[torso][mk[torso]].mean(0), f[legs][mk[legs]].mean(0)]

    c0 = colors(start.astype(np.float32), m0)
    out, files = {}, {}
    for name in names:
        fr = read_mp4(f"/work/clips/{name}.mp4")
        mt = matter(fr)
        mk = mt > 127
        inter = (mk & m0).sum((1, 2))
        union = (mk | m0).sum((1, 2))
        dist = 1 - inter / np.maximum(union, 1)
        ext = []
        for k in range(len(mk)):
            u = mk[k] & upper
            cols = np.nonzero(u.any(0))[0]
            ext.append(max(0, int(left0 - cols.min())) if len(cols) else 0)
        apex, sig = _activity_apex(category(name), dist, ext)
        drift = []
        for k in range(0, len(fr), 10):
            ck = colors(fr[k].astype(np.float32), mk[k])
            drift.append(float(max(np.abs(ck[0] - c0[0]).max(), np.abs(ck[1] - c0[1]).max())))
        np.savez_compressed(f"/tmp/{name}_matte.npz", matte=mt)
        Path("/work/prep").mkdir(parents=True, exist_ok=True)
        Path(f"/work/prep/{name}_matte.npz").write_bytes(Path(f"/tmp/{name}_matte.npz").read_bytes())
        info = {"n": int(len(fr)), "dist": [round(float(x), 4) for x in dist], "ext_px": ext, "apex": apex,
                "end_dist": round(float(dist[-1]), 4), "max_dist": round(float(dist.max()), 4),
                "max_ext_px": int(max(ext)), "color_drift_max": round(max(drift), 1),
                "start_mad": round(float(np.abs(fr[0].astype(np.float32) - start).mean()), 2),
                "end_mad": round(float(np.abs(fr[-1].astype(np.float32) - start).mean()), 2)}
        Path(f"/work/prep/{name}.json").write_text(json.dumps(info))
        out[name] = info
        idx = sorted(set([0, apex, len(fr) - 1] + list(np.linspace(0, len(fr) - 1, 6).round().astype(int))))
        tiles = [Image.fromarray(fr[i]).resize((208, 272)) for i in idx]
        strip = Image.new("RGB", (208 * len(tiles), 290), "white")
        d = ImageDraw.Draw(strip)
        for j, (i, t) in enumerate(zip(idx, tiles)):
            strip.paste(t, (208 * j, 18))
            d.text((208 * j + 4, 2), f"{name} f{i}{' apex' if i == apex else ''}", fill=(200, 0, 0))
        files[f"prep/{name}_strip.jpg"] = _jpg(strip, 85)
        print(name, json.dumps({k: v for k, v in info.items() if k not in ("dist", "ext_px")}), flush=True)
    work.commit()
    return m.done({"clips": out, "files": files})


# ------------------------------------------------------------------------------------------------ chain
@app.function(image=gen_image, gpu="L4", volumes={"/work": work}, cpu=8, memory=65536, timeout=3600,
              scaledown_window=2)
def chain_fn(use: list, n_total: int, hard: bool = False) -> dict:
    """The clip graph on the demo events -> the 25 fps window video + matte; joins crossfaded with a RAFT morph.
    Reports the frame-difference jump at every join vs inside clips (and what a hard cut would have been)."""
    import numpy as np
    import torch
    import torch.nn.functional as F
    from PIL import Image
    from torchvision.models.optical_flow import Raft_Large_Weights, raft_large

    sys.path.insert(0, "/root")
    from hyb import chain

    m = Meter("chain", 8, 64, "L4")
    motion = json.loads(Path("/root/inputs/motion_m2_v2.json").read_text())
    lib = {}
    for i, name in enumerate(use):
        lib[name] = json.loads(Path(f"/work/prep/{name}.json").read_text())
        lib[name]["rank"] = i
    segs, report = chain.plan(motion, lib, n_total)
    src = chain.timeline_sources(segs, n_total)
    clips = {s["clip"] for s in segs}
    frames = {c: read_mp4(f"/work/clips/{c}.mp4") for c in clips}
    mattes = {c: np.load(f"/work/prep/{c}_matte.npz")["matte"] for c in clips}
    raft = raft_large(weights=Raft_Large_Weights.DEFAULT).eval().cuda()

    def T(a):
        return torch.from_numpy(a).cuda().permute(2, 0, 1)[None].float() / 127.5 - 1

    def flow(a, b):
        with torch.no_grad():
            return raft(a, b, num_flow_updates=12)[-1]

    H, W = next(iter(frames.values())).shape[1:3]
    gy, gx = torch.meshgrid(torch.arange(H, device="cuda"), torch.arange(W, device="cuda"), indexing="ij")

    def warp(img, f):
        x = (gx + f[0, 0]) / (W - 1) * 2 - 1
        y = (gy + f[0, 1]) / (H - 1) * 2 - 1
        return F.grid_sample(img, torch.stack([x, y], -1)[None], mode="bilinear", padding_mode="border",
                             align_corners=True)

    def get(c, fi):
        a, b = int(np.floor(fi)), min(int(np.floor(fi)) + 1, len(frames[c]) - 1)
        w = fi - a
        if w < 1e-3:
            return frames[c][a].astype(np.float32), mattes[c][a].astype(np.float32)
        return (frames[c][a] * (1 - w) + frames[c][b] * w), (mattes[c][a] * (1 - w) + mattes[c][b] * w)

    out = np.zeros((n_total, H, W, 3), np.uint8)
    mat = np.zeros((n_total, H, W), np.uint8)
    for t, s in enumerate(src):
        if len(s) == 1 or hard:
            j, fi, _ = s[-1] if (hard and len(s) == 2 and s[1][2] >= 0.5) else s[0]
            f, mm = get(segs[j]["clip"], fi)
        else:
            (ja, fa, wa), (jb, fb, wb) = s
            A, ma = get(segs[ja]["clip"], fa)
            B, mb = get(segs[jb]["clip"], fb)
            ta, tb = T(A.astype(np.uint8)), T(B.astype(np.uint8))
            fab, fba = flow(ta, tb), flow(tb, ta)
            # backward warps to the intermediate time wb: A(x - wb*F_ab), B(x - wa*F_ba)
            Aw = warp(ta, -wb * fab)
            Bw = warp(tb, -wa * fba)
            I = (wa * Aw + wb * Bw)
            f = ((I[0].permute(1, 2, 0).clamp(-1, 1) + 1) * 127.5).cpu().numpy()
            mat_a = warp(torch.from_numpy(np.asarray(ma, np.float32)).cuda()[None, None], -wb * fab)
            mat_b = warp(torch.from_numpy(np.asarray(mb, np.float32)).cuda()[None, None], -wa * fba)
            mm = (wa * mat_a + wb * mat_b)[0, 0].cpu().numpy()
        out[t] = np.clip(f, 0, 255).round().astype(np.uint8)
        mat[t] = np.clip(mm, 0, 255).round().astype(np.uint8)
    # frame-to-frame change on the person (downscaled gray), joins vs inside clips
    g = out[:, ::4, ::4].astype(np.float32).mean(3)
    pm = (mat[:, ::4, ::4] > 60)
    D = np.array([0.0] + [float(np.abs(g[t] - g[t - 1])[pm[t] | pm[t - 1]].mean()) for t in range(1, n_total)])
    join_t = sorted({t for t, s in enumerate(src) if len(s) == 2})
    in_clip = np.array([len(s) == 1 for s in src])
    in_clip[0] = False
    base = float(np.median(D[in_clip]))
    joins = []
    for s0 in [s for s in segs[1:]]:
        rng = list(range(max(1, s0["t0"] - 1), min(n_total, s0["t0"] + chain.M + 2)))
        prev = [p for p in segs if p["t0"] < s0["t0"]][-1]
        A = frames[prev["clip"]][int(min(chain.frame_index(prev, s0["t0"] - prev["t0"] + chain.M - 1),
                                         len(frames[prev["clip"]]) - 1))]
        B = frames[s0["clip"]][int(s0["a"])]
        cut = float(np.abs(A[::4, ::4].astype(np.float32).mean(2) - B[::4, ::4].astype(np.float32).mean(2))
                    [pm[min(s0["t0"], n_total - 1)]].mean())
        jmax = float(D[rng].max())
        joins.append({"t": round(s0["t0"] / chain.FPS, 2), "from": prev["clip"], "to": s0["clip"],
                      "max_step": round(jmax, 2), "ratio_vs_median": round(jmax / base, 2),
                      "hard_cut_step": round(cut, 2), "hard_cut_ratio": round(cut / base, 2)})
    p95 = float(np.percentile(D[in_clip], 95))
    d = Path("/work/chain")
    d.mkdir(parents=True, exist_ok=True)
    tag = "hard" if hard else "blend"
    write_mp4(d / f"window_{tag}.mp4", out, 25, crf=12, audio="/root/inputs/demo_m2_v2.wav", preset="slow")
    np.savez_compressed(f"/tmp/matte_{tag}.npz", matte=mat)
    (d / f"matte_{tag}.npz").write_bytes(Path(f"/tmp/matte_{tag}.npz").read_bytes())
    plan = {"segments": segs, "report": report, "joins": joins, "step_median": round(base, 2),
            "step_p95_in_clip": round(p95, 2), "D": [round(x, 2) for x in D]}
    (d / f"plan_{tag}.json").write_text(json.dumps(plan))
    work.commit()
    small = Path("/tmp/small.mp4")
    write_mp4(small, out[:, ::2, ::2], 25, crf=24, audio="/root/inputs/demo_m2_v2.wav")
    print(json.dumps({k: v for k, v in plan.items() if k != "D"}, default=str)[:6000], flush=True)
    return m.done({"plan": {k: v for k, v in plan.items()}, "files": {f"chain/window_{tag}_small.mp4":
                                                                     small.read_bytes()}})


# ------------------------------------------------------------------------------------------------ lips
def _closeup(frames, boxes, size=256, k=2.2):
    """Face close-up video frames (square crop around the MuseTalk box centre)."""
    import cv2
    import numpy as np

    out = []
    for f, b in zip(frames, boxes):
        cx, cy = (b[0] + b[2]) / 2, (b[1] + b[3]) / 2 - 0.15 * (b[3] - b[1])
        s = k * max(b[2] - b[0], b[3] - b[1])
        x0, y0 = int(round(cx - s / 2)), int(round(cy - s / 2))
        x1, y1 = x0 + int(round(s)), y0 + int(round(s))
        pad = np.pad(f, ((200, 200), (200, 200), (0, 0)), mode="edge")
        c = pad[y0 + 200:y1 + 200, x0 + 200:x1 + 200]
        out.append(cv2.resize(c, (size, size), interpolation=cv2.INTER_CUBIC))
    return np.stack(out)


def _score(paths):
    sys.path.insert(0, "/opt/sync")
    from syncscore import score

    res = {}
    for name, p in paths.items():
        try:
            r = score(str(p), ckpt="/sync/syncscore/ckpt/syncnet_ar.pt")
        except Exception as e:  # noqa: BLE001
            r = {"error": repr(e)[:300]}
        res[name] = {k: r.get(k) for k in ("conf_at0_seg", "conf_seg", "conf_at0", "confidence", "offset",
                                            "seg_offset_ok", "segments", "frames", "face_frac", "error")}
        print("SCORE", name, json.dumps(res[name]), flush=True)
    return res


@app.function(image=lips_image, volumes={"/work": work}, cpu=4, memory=8192, timeout=1800)
def musetalk_fetch() -> dict:
    sys.path.insert(0, "/root")
    from hyb import lips

    m = Meter("musetalk_fetch", 4, 8)
    lips.fetch_weights()
    work.commit()
    return m.done()


@app.function(image=lips_image, gpu="L40S", volumes={"/work": work, "/sync": syncvol}, cpu=8, memory=65536,
              timeout=3600, scaledown_window=2)
def lips_fn(tag: str = "blend", variants: list = None) -> dict:
    """MuseTalk 1.5 on the chained window video with the demo wav (offline whisper features, and streaming
    features computed chunk by chunk as live), face close-ups, Arabic lip-sync scores (base = no MuseTalk)."""
    import cv2
    import librosa
    import numpy as np

    sys.path.insert(0, "/root")
    from hyb import lips

    m = Meter("lips", 8, 64, "L40S")
    wav = "/root/inputs/demo_m2_v2.wav"
    fr = read_mp4(f"/work/chain/window_{tag}.mp4")
    t0 = time.time()
    boxes, ok = lips.track_boxes(fr)
    alpha = lips.mouth_alpha(ok, lips.track_boxes.yaw)
    log = {"track_s": round(time.time() - t0, 1), "face_found": round(float(ok.mean()), 3),
           "mouth_on_frac": round(float((alpha > 0.5).mean()), 3),
           "box_h_px": round(float(np.median(boxes[:, 3] - boxes[:, 1])), 1)}
    d = Path("/work/lips")
    d.mkdir(parents=True, exist_ok=True)
    np.save(d / f"boxes_{tag}.npy", boxes)
    mt = lips.MuseTalk()
    bgr = [f[..., ::-1].copy() for f in fr]
    t0 = time.time()
    mats = mt.materials(bgr, boxes)
    log["materials_ms_per_frame"] = round((time.time() - t0) / len(bgr) * 1000, 1)
    vids, files = {}, {}
    # base close-up (the chained video's own mouth) for reference
    tmp = Path("/tmp/lips")
    tmp.mkdir(exist_ok=True)
    write_mp4(tmp / "close_base.mp4", _closeup(fr, boxes), 25, crf=14, audio=wav)
    vids["close_base.mp4"] = tmp / "close_base.mp4"
    audio = librosa.load(wav, sr=16000)[0]
    mt.load_tiny()
    for var in variants or ["offline", "stream", "stream_taesd"]:
        t0 = time.time()
        if var == "offline":
            ch = mt.whisper_chunks(wav)
        else:  # live: features chunk by chunk (5 frames = 200 ms), whisper window = last <= 30 s + 120 ms look-ahead
            parts = []
            for e in range(5, len(fr) + 5, 5):
                e = min(e, len(fr))
                parts.append(mt.stream_features(audio, e, e - (len(parts) * 5), look=3))
            import torch
            ch = torch.cat(parts, 0)
        res = mt.render(bgr, mats, ch, batch=16, tiny=var.endswith("taesd"), alpha=alpha)
        n = len(res)
        log[f"{var}_render_s"] = round(time.time() - t0, 1)
        rgb = np.stack([r[..., ::-1] for r in res])
        write_mp4(d / f"window_{tag}_lips_{var}.mp4", rgb, 25, crf=12, audio=wav, preset="slow")
        write_mp4(tmp / f"close_{var}.mp4", _closeup(rgb, boxes[:n]), 25, crf=14, audio=wav)
        vids[f"close_{var}.mp4"] = tmp / f"close_{var}.mp4"
        files[f"lips/close_{var}.mp4"] = (tmp / f"close_{var}.mp4").read_bytes()
        # face patch stream size (what a browser-side compositor would receive): 256x256 crop of the box area
        patches = np.stack([cv2.resize(r[mats[i]["box"][1]:mats[i]["box"][3], mats[i]["box"][0]:mats[i]["box"][2]],
                                       (160, 160)) for i, r in enumerate(rgb)])
        write_mp4(tmp / f"patch_{var}.mp4", patches, 25, crf=23)
        log[f"{var}_patch_kbps"] = round((tmp / f"patch_{var}.mp4").stat().st_size * 8 / (n / 25) / 1000, 1)
    files["lips/close_base.mp4"] = (tmp / "close_base.mp4").read_bytes()
    work.commit()
    log["scores"] = _score(vids)
    # a few stills: base vs MuseTalk close-ups
    idx = np.linspace(40, len(fr) - 40, 6).round().astype(int)
    cb = read_mp4(tmp / "close_base.mp4")
    co = read_mp4(tmp / "close_offline.mp4") if (tmp / "close_offline.mp4").exists() else cb
    from PIL import Image
    sheet = np.concatenate([np.concatenate([cb[i], co[i]], 0) for i in idx], 1)
    files["lips/closeup_sheet.jpg"] = _jpg(Image.fromarray(sheet))
    print(json.dumps(log), flush=True)
    return m.done({"log": log, "files": files})


# ------------------------------------------------------------------------------------------------ final
@app.function(image=lips_image, volumes={"/work": work, "/asm": asmvol}, cpu=8, memory=32768, timeout=3600)
def final_fn(src: str, tag: str = "blend", v4: str = "") -> dict:
    """1080p: plate + lip-synced window + board ink under the person + light grain + audio; side-by-side with v4."""
    import subprocess

    import numpy as np
    from PIL import Image

    sys.path.insert(0, "/root")
    from hyb.comp import Compositor

    m = Meter("final", 8, 32)
    wav = "/root/inputs/demo_m2_v2.wav"
    win = read_mp4(src)
    mat = np.load(f"/work/chain/matte_{tag}.npz")["matte"]
    n = min(len(win), len(mat))
    comp = Compositor("/root/inputs/plate_classroom.png", "/root/inputs/board_v2_m2/board_spec.json",
                      "/root/inputs/board_v2_m2")
    d = Path("/work/final")
    d.mkdir(parents=True, exist_ok=True)
    t0 = time.time()
    frames = np.stack([comp.frame(i / 25, win[i], mat[i]) for i in range(n)])
    ms = (time.time() - t0) / n * 1000
    out = d / "teacher_m2_hybrid_v1.mp4"
    write_mp4(out, frames, 25, crf=20, audio=wav, preset="slow")
    files = {"teacher_m2_hybrid_v1.mp4": out.read_bytes()}
    picks = [int(t * 25) for t in (1.5, 5.8, 10.5, 13.7, 19.5, 24.2, 28.0) if int(t * 25) < n]
    sheet = Image.new("RGB", (640 * 4, 360 * 2), "white")
    for k, i in enumerate(picks):
        sheet.paste(Image.fromarray(frames[i]).resize((640, 360), Image.LANCZOS), ((k % 4) * 640, (k // 4) * 360))
    files["hybrid_v1_sheet.jpg"] = _jpg(sheet, 88)
    files["hybrid_v1_frame_pointing.png"] = _png(Image.fromarray(frames[picks[3]]))
    log = {"compose_ms_per_frame_1core_numpy": round(ms, 1), "frames": n,
           "mp4_mbps": round(out.stat().st_size * 8 / (n / 25) / 1e6, 2)}
    # side by side with v4 (v4 at 30 fps; both scaled to 960x540)
    v4p = v4 or "/asm/m2/out_v4/teacher_m2_board_v4.mp4"
    if not Path(v4p).exists():
        v4p = next((str(p) for p in Path("/asm/m2").rglob("teacher_m2_board_v4.mp4")), "")
    log["v4"] = v4p
    if v4p:
        sbs = d / "side_by_side_v4_hybrid_v1.mp4"
        font = "/usr/share/fonts/truetype/dejavu/DejaVuSans-Bold.ttf"
        lab = (f"drawtext=fontfile={font}:fontsize=28:fontcolor=white:box=1:boxcolor=black@0.5:x=16:y=16:text=")
        subprocess.run(["ffmpeg", "-y", "-loglevel", "error", "-i", v4p, "-i", str(out), "-filter_complex",
                        f"[0:v]fps=25,scale=960:540,{lab}'v4 (3D)'[a];[1:v]scale=960:540,{lab}'hybrid v1'[b];"
                        "[a][b]hstack=inputs=2[v]", "-map", "[v]", "-map", "1:a", "-c:v", "libx264", "-crf", "22",
                        "-preset", "medium", "-pix_fmt", "yuv420p", "-c:a", "aac", "-shortest", str(sbs)], check=True)
        files["side_by_side_v4_hybrid_v1.mp4"] = sbs.read_bytes()
    # bandwidth of a server-composited stream at the window size and at 1080p (x264 veryfast, CRF 23)
    t0 = time.time()
    write_mp4("/tmp/win_stream.mp4", win[:250], 25, crf=23, preset="veryfast")
    log["enc_window_ms_per_frame_x264_veryfast"] = round((time.time() - t0) / 250 * 1000, 1)
    log["window_stream_kbps_crf23"] = round(Path("/tmp/win_stream.mp4").stat().st_size * 8 / 10 / 1000, 0)
    t0 = time.time()
    write_mp4("/tmp/full_stream.mp4", frames[:250], 25, crf=23, preset="veryfast")
    log["enc_1080p_ms_per_frame_x264_veryfast"] = round((time.time() - t0) / 250 * 1000, 1)
    log["full_stream_kbps_crf23"] = round(Path("/tmp/full_stream.mp4").stat().st_size * 8 / 10 / 1000, 0)
    t0 = time.time()
    _ = read_mp4("/tmp/win_stream.mp4")
    log["dec_window_ms_per_frame"] = round((time.time() - t0) / 250 * 1000, 2)
    work.commit()
    print(json.dumps(log), flush=True)
    return m.done({"log": log, "files": files})


# ------------------------------------------------------------------------------------------------ bench
def _bench(gpu: str, tag: str, secs: int, streams: list) -> dict:
    """Live MuseTalk loop on one GPU: audio arrives in 200 ms chunks (5 frames at 25 fps, 120 ms look-ahead);
    per chunk and stream: log-mel of the last <= 30 s (GPU), whisper-tiny encoder, UNet + VAE decode of the 5 mouth
    crops, paste-back into the window frames (CPU threads). Library materials (face box, latents, blend masks) are
    precomputed per clip frame, offline. Modes: b1 = one stream, frame by frame (batch 1); chunk = one stream, the
    chunk's 5 frames in one batch; S streams = all streams' chunks batched together."""
    import concurrent.futures as cf

    import librosa
    import numpy as np
    import torch

    sys.path.insert(0, "/root")
    from hyb import lips

    m = Meter(f"bench_{gpu}", 8, 32, gpu)
    fr = read_mp4(f"/work/chain/window_{tag}.mp4")[:125]
    boxes = np.load(f"/work/lips/boxes_{tag}.npy")[:125]
    bgr = [f[..., ::-1].copy() for f in fr]
    t0 = time.time()
    mt = lips.MuseTalk()
    load_s = time.time() - t0
    t0 = time.time()
    mats = mt.materials(bgr, boxes)
    mat_ms = (time.time() - t0) / len(bgr) * 1000
    audio = librosa.load("/root/inputs/demo_m2_v2.wav", sr=16000)[0]
    CH = 5
    sync = torch.cuda.synchronize
    for _ in range(3):
        mt.infer(mats[0]["lat"], mt.stream_features(audio, 50, 1))
    sync()
    res = {"gpu": gpu, "name": torch.cuda.get_device_name(0), "load_s": round(load_s, 1),
           "materials_ms_per_frame": round(mat_ms, 1), "chunk_frames": CH, "lookahead_ms": 120}
    face = mt.infer(mats[0]["lat"], mt.stream_features(audio, 50, 1))[0]
    t0 = time.time()
    for i in range(50):
        mt.paste(bgr[i], face, mats[i])
    res["paste_ms_per_frame_cpu_1thread"] = round((time.time() - t0) / 50 * 1000, 2)
    import cv2
    from musetalk.utils.blending import get_image_blending
    x1, y1, x2, y2 = mats[3]["box"]
    ref = get_image_blending(bgr[3], cv2.resize(face, (x2 - x1, y2 - y1)), [x1, y1, x2, y2], mats[3]["mask"],
                             mats[3]["cbox"])
    res["paste_vs_musetalk_maxdiff"] = int(np.abs(ref.astype(int) - mt.paste(bgr[3], face, mats[3]).astype(int)).max())
    pool = cf.ThreadPoolExecutor(8)
    n_chunks = secs * 25 // CH

    def run(S, mode, tiny=False):
        lat, parts = [], {"mel": [], "enc": [], "net": [], "paste": []}
        t_all = time.time()
        for c in range(n_chunks):
            e = 250 + (c + 1) * CH
            ta = time.time()
            wins = [mt.window(audio, e) for _ in range(S)]
            mel = mt.log_mel([w[0] for w in wins])
            sync(); tb = time.time()
            feat = mt.encode(mel)
            ch = torch.cat([mt.slice_frames(feat[i], wins[i][1], e, CH) for i in range(S)], 0)
            sync(); tc = time.time()
            idx = [(c * CH + k) % len(mats) for _ in range(S) for k in range(CH)]
            lats = torch.cat([mats[i]["lat"] for i in idx], 0)
            if mode == "b1":
                faces = np.concatenate([mt.infer(lats[k:k + 1], ch[k:k + 1], tiny) for k in range(len(idx))], 0)
            else:
                faces = mt.infer(lats, ch, tiny)
            sync(); td = time.time()
            list(pool.map(lambda kf: mt.paste(bgr[idx[kf[0]]], kf[1], mats[idx[kf[0]]]), enumerate(faces)))
            te = time.time()
            lat.append((te - ta) * 1000)
            for k, v in zip(parts, (tb - ta, tc - tb, td - tc, te - td)):
                parts[k].append(v * 1000)
        wall = time.time() - t_all
        lat = np.array(lat)
        return {"streams": S, "mode": mode, "decoder": "taesd" if tiny else "sd-vae", "fps_total": round(S * n_chunks * CH / wall, 1),
                "fps_per_stream": round(n_chunks * CH / wall, 1),
                "chunk_ms_p50": round(float(np.median(lat)), 1), "chunk_ms_p95": round(float(np.percentile(lat, 95)), 1),
                **{f"{k}_ms_p50": round(float(np.median(v)), 1) for k, v in parts.items()},
                "realtime": bool(np.percentile(lat, 95) < CH * 40 * 0.9)}

    for B in (1, 5, 10, 20):
        lb = torch.cat([mats[k % len(mats)]["lat"] for k in range(B)], 0)
        cb = torch.cat([mt.stream_features(audio, 60, 1)] * B, 0)
        mt.infer_parts(lb, cb)
        u, v = zip(*[mt.infer_parts(lb, cb) for _ in range(5)])
        res[f"net_B{B}"] = {"unet_ms": round(float(np.median(u)), 1), "vae_ms": round(float(np.median(v)), 1),
                            "ms_per_frame": round(float(np.median(u) + np.median(v)) / B, 1)}
    print(gpu, "eager", json.dumps({k: v for k, v in res.items() if k.startswith("net_")}), flush=True)
    mt.load_tiny()
    for B in (1, 5, 20):
        lb = torch.cat([mats[k % len(mats)]["lat"] for k in range(B)], 0)
        cb = torch.cat([mt.stream_features(audio, 60, 1)] * B, 0)
        mt.infer_parts(lb, cb, True)
        u, v = zip(*[mt.infer_parts(lb, cb, True) for _ in range(5)])
        res[f"tiny_B{B}"] = {"unet_ms": round(float(np.median(u)), 1), "vae_ms": round(float(np.median(v)), 1),
                             "ms_per_frame": round(float(np.median(u) + np.median(v)) / B, 1)}
    print(gpu, "tiny", json.dumps({k: v for k, v in res.items() if k.startswith("tiny_")}), flush=True)
    for tiny in (False, True):
        sfx = "_taesd" if tiny else ""
        for S, mode in [(1, "b1"), (1, "chunk")] + [(S, "batch") for S in streams if S > 1]:
            r = run(S, mode, tiny)
            res[f"S{S}_{mode}{sfx}"] = r
            print(gpu, json.dumps(r), flush=True)
            if mode == "batch" and not r["realtime"]:
                break
    if os.environ.get("HYB_COMPILE", "1") == "1":  # CUDA graphs for the launch-bound UNet (fixed batch shapes)
        try:
            t0 = time.time()
            mt.compile_unet()
            for S, mode in [(1, "b1"), (1, "chunk")] + [(S, "batch") for S in streams if S > 1]:
                run(S, mode, True)  # warm-up: compiles / captures this batch shape
                r = run(S, mode, True)
                r["compiled_unet"] = True
                res[f"S{S}_{mode}_taesd_compiled"] = r
                print(gpu, "compiled", json.dumps(r), flush=True)
                if mode == "batch" and not r["realtime"]:
                    break
            res["compile_s_total"] = round(time.time() - t0, 1)
        except Exception as e:  # noqa: BLE001
            res["compile_error"] = repr(e)[:300]
    res["peak_mem_gb"] = round(torch.cuda.max_memory_allocated() / 1e9, 2)
    return m.done(res)


@app.function(image=lips_image, gpu="T4", volumes={"/work": work}, cpu=8, memory=32768, timeout=1800, scaledown_window=2)
def bench_t4(tag: str, secs: int, streams: list) -> dict:
    return _bench("T4", tag, secs, streams)


@app.function(image=lips_image, gpu="L4", volumes={"/work": work}, cpu=8, memory=32768, timeout=1800, scaledown_window=2)
def bench_l4(tag: str, secs: int, streams: list) -> dict:
    return _bench("L4", tag, secs, streams)


@app.function(image=lips_image, gpu="A10G", volumes={"/work": work}, cpu=8, memory=32768, timeout=1800,
              scaledown_window=2)
def bench_a10(tag: str, secs: int, streams: list) -> dict:
    return _bench("A10G", tag, secs, streams)


@app.function(image=lips_image, gpu="L40S", volumes={"/work": work}, cpu=8, memory=32768, timeout=1800,
              scaledown_window=2)
def bench_l40s(tag: str, secs: int, streams: list) -> dict:
    return _bench("L40S", tag, secs, streams)


# ------------------------------------------------------------------------------------------------ main
@app.local_entrypoint()
def main(stage: str = "frame", arg: str = "", cfg: str = "avatar-hybrid/run.json", out: str = "out"):
    conf = json.loads(Path(cfg).read_text())
    dst = Path(out)
    dst.mkdir(parents=True, exist_ok=True)
    t0 = time.time()
    res = {"stage": stage, "arg": arg}

    def save(files):
        for n, b in files.items():
            p = dst / n
            p.parent.mkdir(parents=True, exist_ok=True)
            p.write_bytes(b)

    def run_pipeline():
        ch = conf["chain"]
        r = chain_fn.remote(ch["use"], ch["n_total"], False)
        save(r.pop("files"))
        res["chain"] = r
        res["fetch"] = musetalk_fetch.remote()
        r = lips_fn.remote("blend")
        save(r.pop("files"))
        res["lips"] = r
        tag = conf["final"].get("tag", "blend")
        fc = final_fn.spawn(conf["final"]["src"].replace("{tag}", tag), tag)
        b = conf["bench"]
        fns = {"T4": bench_t4, "L4": bench_l4, "A10G": bench_a10, "L40S": bench_l40s}
        calls = [(g, fns[g].spawn(b.get("tag", "blend"), b["secs"], b["streams"])) for g in fns] if b.get("on") else []
        r = fc.get()
        save(r.pop("files"))
        res["final"] = r
        res["bench"] = {}
        for g, c in calls:
            try:
                res["bench"][g] = c.get()
            except Exception as e:  # noqa: BLE001
                res["bench"][g] = {"error": repr(e)[:400]}

    if stage == "frame":
        res["fetch"] = [fetch_fn.remote("birefnet"), fetch_fn.remote("qwen")]
        r = frame_fn.remote(conf["frame"])
        save(r.pop("files"))
        res["frame"] = r
    elif stage == "pick":
        res["pick"] = pick_frame.remote(arg or conf["start_frame"])
    elif stage in ("wantest", "clips") and conf.get("start_frame"):
        res["pick"] = pick_frame.remote(conf["start_frame"])
    if stage == "wantest":
        tc = conf["wantest"]
        jobs = [(f"test_{c}_{'flf' if last else 'i2v'}_s{seed}", c, seed, last, tc["frames"], tc["steps"])
                for c, seed in tc["clips"].items() for last in (False, True)]
        r, files = run_clips(jobs)
        save(files)
        res["clips"] = r
    if stage == "clips":
        cc = conf["clips"]
        only = set(arg.split(",")) if arg else None
        jobs = [(f"{c}_s{seed}", c, seed, cc["last"], cc["frames"], cc["steps"])
                for c, seeds in cc["library"].items() for seed in seeds if not only or c in only]
        r, files = run_clips(jobs)
        save(files)
        res["clips"] = r
    elif stage in ("wantest", "clips", "frame", "pick"):
        pass
    elif stage == "prep":
        names = arg.split(",") if arg else conf["prep"]
        k = max(1, len(names) // 3 + (len(names) % 3 > 0))
        calls = [prep_fn.spawn(names[i:i + k]) for i in range(0, len(names), k)]
        res["prep"] = []
        for c in calls:
            r = c.get()
            save(r.pop("files"))
            res["prep"].append(r)
    elif stage == "chain":
        ch = conf["chain"]
        res["chain"] = []
        for hard in ([False, True] if arg == "both" else [arg == "hard"]):
            r = chain_fn.remote(ch["use"], ch["n_total"], hard)
            save(r.pop("files"))
            res["chain"].append(r)
    elif stage == "lips":
        res["fetch"] = musetalk_fetch.remote()
        r = lips_fn.remote(arg or "blend")
        save(r.pop("files"))
        res["lips"] = r
    elif stage == "lipstest":  # dry run of the mouth path + one bench on the Wan dry-run clip
        res["copy"] = copy_fn.remote("/work/clips/test_point_mid_i2v_s501.mp4", "/work/chain/window_test.mp4")
        res["fetch"] = musetalk_fetch.remote()
        r = lips_fn.remote("test")
        save(r.pop("files"))
        res["lips"] = r
        res["bench"] = bench_l4.remote("test", 4, [2, 4, 8])
    elif stage in ("bigtest", "big"):
        bc = conf["big"]
        _log("stage 1: CPU weight prep (returns at once if /work/a14b_light_bf16/done.json exists)")
        res["prep"] = prep_a14b.remote()
        _log(f"prep: {res['prep']}")
        w = WanA14B()
        lib = bc["test"] if stage == "bigtest" else bc["library"]
        jobs = [(f"{c}_A14B_s{seed}", c, seed, bc["frames"], bc["steps"], "/work/frame/start.png")
                for c, seeds in lib.items() for seed in seeds]
        res["clips"] = []
        for args, r in zip(jobs, w.gen.starmap(jobs, return_exceptions=True)):
            if isinstance(r, Exception):
                print("clip failed", args[0], repr(r)[:600], flush=True)
                res["clips"].append({"name": args[0], "error": repr(r)[:600]})
                continue
            save({f"clips/{r['name']}_small.mp4": r.pop("mp4_small"), f"clips/{r['name']}_strip.jpg": r.pop("strip")})
            res["clips"].append(r)
            print(json.dumps(r), flush=True)
        pairs = [(p[0], p[1]) for p in bc.get("compare", [])]
        if pairs:
            save(face_compare.remote(pairs)["files"])
        if stage == "big" and bc.get("then"):  # prep the new clips, then chain -> lips -> final with conf["chain"]
            names = [c["name"] for c in res["clips"] if "error" not in c] + bc.get("prep_extra", [])
            _log(f"prep {names}")
            r = prep_fn.remote(names)
            save(r.pop("files"))
            res["prep"] = r
            run_pipeline()
    elif stage == "mclips":  # MEDIUM test clips: A14B Lightning + the same clip at full A14B (40 steps)
        mc = conf["mclips"]
        res["copy"] = copy_fn.remote(f"/work/mframe/{mc['start']}.png", "/work/mframe/start.png")
        st = "/work/mframe/start.png"
        jobs = [(f"{c}_L_s{seed}", c, seed, 81, 4, st) for c, seed in mc["light"].items()]
        fjobs = [(f"{c}_F_s{seed}", c, seed, 81, 40, st) for c, seed in mc["full"].items()]
        full_calls = [WanA14BFull().gen.spawn(*j) for j in fjobs]
        res["clips"] = []
        for args, r in zip(jobs, WanA14B().gen.starmap(jobs, return_exceptions=True)):
            if isinstance(r, Exception):
                res["clips"].append({"name": args[0], "error": repr(r)[:600]})
                continue
            save({f"clips/{r['name']}_small.mp4": r.pop("mp4_small"), f"clips/{r['name']}_strip.jpg": r.pop("strip")})
            res["clips"].append(r)
            _log(json.dumps(r))
        for j, c in zip(fjobs, full_calls):
            try:
                r = c.get()
                save({f"clips/{r['name']}_small.mp4": r.pop("mp4_small"), f"clips/{r['name']}_strip.jpg": r.pop("strip")})
                res["clips"].append(r)
                _log(json.dumps(r))
            except Exception as e:  # noqa: BLE001
                res["clips"].append({"name": j[0], "error": repr(e)[:600]})
        pairs = [(f"{c}_L_s{seed}", f"{c}_F_s{seed}") for c, seed in mc["full"].items()]
        save(face_compare.remote(pairs, (280, 60, 560, 420), True)["files"])
    elif stage == "mframe":
        r = mframe_fn.remote(conf["mframe"])
        save(r.pop("files"))
        res["mframe"] = r
        r = mhead_fn.remote(r["names"])
        save(r.pop("files"))
        res["mhead"] = r
    elif stage == "pipeline":  # chain -> lips -> (final + bench on every GPU)
        run_pipeline()
    elif stage == "final":
        tag = conf["final"].get("tag", "blend")
        r = final_fn.remote(conf["final"]["src"].replace("{tag}", tag), tag)
        save(r.pop("files"))
        res["final"] = r
    elif stage == "bench":
        b = conf["bench"]
        fns = {"T4": bench_t4, "L4": bench_l4, "A10G": bench_a10, "L40S": bench_l40s}
        gpus = arg.split(",") if arg else list(fns)
        calls = [(g, fns[g].spawn(b.get("tag", "blend"), b["secs"], b["streams"])) for g in gpus]
        res["bench"] = {}
        for g, c in calls:
            try:
                res["bench"][g] = c.get()
            except Exception as e:  # noqa: BLE001
                res["bench"][g] = {"error": repr(e)[:400]}
    else:
        raise SystemExit(f"unknown stage {stage}")
    res["wall_s"] = round(time.time() - t0, 1)
    usd = 0.0

    def walk(x):
        nonlocal usd
        if isinstance(x, dict):
            if isinstance(x.get("usd"), (int, float)):
                usd += x["usd"]
            for v in x.values():
                walk(v)
        elif isinstance(x, list):
            for v in x:
                walk(v)
    walk(res)
    res["est_usd_list_prices"] = round(usd, 3)
    (dst / f"{stage}.json").write_text(json.dumps(res, indent=1, default=str, ensure_ascii=False))
    print(json.dumps(res, indent=1, default=str, ensure_ascii=False)[:20000])
