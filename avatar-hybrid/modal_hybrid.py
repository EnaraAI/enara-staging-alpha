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

gen_image = (
    modal.Image.debian_slim(python_version="3.11")
    .apt_install("ffmpeg", "libgl1", "libglib2.0-0")
    .pip_install(
        "torch==2.8.0", "torchvision==0.23.0", "diffusers==0.36.0", "transformers==4.57.1", "accelerate==1.10.1",
        "huggingface_hub==0.35.3", "hf_transfer==0.1.9", "ftfy==6.3.1", "sentencepiece==0.2.1",
        "safetensors==0.6.2", "Pillow==11.3.0", "numpy==2.2.6", "timm==1.0.20", "kornia==0.8.1", "einops==0.8.1",
        "opencv-python-headless==4.12.0.88", "scipy==1.16.2",
    )
    .env({"HF_HOME": "/work/hf", "HF_HUB_ENABLE_HF_TRANSFER": "1", "TOKENIZERS_PARALLELISM": "false",
          "PYTHONUNBUFFERED": "1"})
    .add_local_dir(HERE / "hyb", "/root/hyb", ignore=IGN)
    .add_local_dir(HERE / "inputs", "/root/inputs", ignore=IGN)
)
# avatar-wan / avatar-motion's image step for step (cached layers), + opencv
wan_image = (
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


class Meter:
    def __init__(self, stage, cores, mem_gib, gpu=None):
        self.stage, self.t0 = stage, time.time()
        self.rate = cores * CPU_CORE_S + mem_gib * MEM_GIB_S + (GPU_S[gpu] if gpu else 0.0)

    def done(self, extra=None):
        s = time.time() - self.t0
        print(f"SPEND {self.stage} {s * self.rate:.4f} ({s:.0f}s)", flush=True)
        return {"stage": self.stage, "s": round(s, 1), "usd": round(s * self.rate, 4), **(extra or {})}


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
            results.append({"name": name, "s": round(time.time() - t, 1), **st,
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
def pick_frame(name: str) -> dict:
    """Copies the chosen start frame to /work/frame/start.png."""
    p = Path(f"/work/frame/{name}.png")
    Path("/work/frame/start.png").write_bytes(p.read_bytes())
    work.commit()
    return {"start": name}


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

    if stage == "frame":
        res["fetch"] = [fetch_fn.remote("birefnet"), fetch_fn.remote("qwen")]
        r = frame_fn.remote(conf["frame"])
        save(r.pop("files"))
        res["frame"] = r
    elif stage == "pick":
        res["pick"] = pick_frame.remote(arg or conf["start_frame"])
    elif stage == "wantest":
        tc = conf["wantest"]
        jobs = [(f"test_{c}_{'flf' if last else 'i2v'}_s{seed}", c, seed, last, tc["frames"], tc["steps"])
                for c, seed in tc["clips"].items() for last in (False, True)]
        r, files = run_clips(jobs)
        save(files)
        res["clips"] = r
    elif stage == "clips":
        cc = conf["clips"]
        only = set(arg.split(",")) if arg else None
        jobs = [(f"{c}_s{seed}", c, seed, cc["last"], cc["frames"], cc["steps"])
                for c, seeds in cc["library"].items() for seed in seeds if not only or c in only]
        r, files = run_clips(jobs)
        save(files)
        res["clips"] = r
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
