"""ENARA motion v2 (owner: go, 3 Dec 2026): the teacher never writes; all body and hand motion comes from real data.

    modal run avatar-motion/modal_v2.py --stage <name> [--arg A]

Stages:
  probe     bodies (real fitted identities), Wan clips already made, GVHMR checkpoints, BEAT2 semantic labels
  wan       Wan 2.2 TI2V-5B reference clips of a teacher presenting next to a board (H100), arg = teacher
  gvhmr     GVHMR world-grounded SMPL-X from the reference clips (GPU), arg = teacher or clip list
  db        motion database: BEAT2 full body (all languages) + extracted clips + Seamless listening (CPU)
  demo      v2 demo (fusha) -> SMPL-X for f and m2 on their real skeletons + board-event json (CPU)
  render    grey-mesh preview, contact sheet, v3-vs-v2 side by side (CPU)
Volumes: avatar-data-cache (/data, ro), avatar-lhm-cache (/lhm, ro), avatar-body-work (/bodies, ro),
avatar-bodybench (/bb, ro), avatar-wan-cache (/wancache, ro), avatar-motion-work (/work, ours).
No secret is printed.
"""
import json
import os
import sys
import time
from pathlib import Path

import modal

APP = os.environ.get("MOTION_APP", "avatar-motion-v2")
CPU_USD_S, MEM_USD_S = 0.0000131, 0.00000222
GPU_USD_S = {"H100": 0.001097, "L40S": 1.95 / 3600, "A10G": 1.10 / 3600, "L4": 0.80 / 3600}
HERE = Path(__file__).parent

app = modal.App(APP)
data_vol = modal.Volume.from_name("avatar-data-cache").read_only()
lhm_vol = modal.Volume.from_name("avatar-lhm-cache").read_only()
bodies = modal.Volume.from_name("avatar-body-work").read_only()
bb = modal.Volume.from_name("avatar-bodybench").read_only()
work = modal.Volume.from_name("avatar-motion-work", create_if_missing=True)
VOLS = {"/data": data_vol, "/lhm": lhm_vol, "/bodies": bodies, "/bb": bb, "/work": work}
DS = Path("/data/datasets")
HMF = "/lhm/lhm/pretrained_models/human_model_files"
W = Path("/work/motion")

cpu_image = (
    modal.Image.debian_slim(python_version="3.11")
    .apt_install("ffmpeg", "curl", "libosmesa6", "libosmesa6-dev", "libgl1", "libglib2.0-0", "fonts-dejavu-core")
    .pip_install(
        "numpy==1.26.4", "scipy==1.13.1", "soundfile==0.12.1", "librosa==0.10.2.post1", "matplotlib==3.9.2",
        "Pillow==10.4.0", "trimesh==4.4.9", "pyrender==0.1.45", "PyOpenGL==3.1.0", "piper-tts==1.8.0",
        "arabic-reshaper==3.0.0", "python-bidi==0.6.0", "huggingface_hub==0.34.4",
    )
    .run_commands("pip install --no-deps PyOpenGL==3.1.7")
    .run_commands(
        "mkdir -p /voices && cd /voices && for e in onnx onnx.json; do "
        "curl -sfL -o ar_JO-kareem-medium.$e "
        "https://huggingface.co/rhasspy/piper-voices/resolve/main/ar/ar_JO/kareem/medium/ar_JO-kareem-medium.$e; done"
    )
    .env({"PYOPENGL_PLATFORM": "osmesa", "MPLBACKEND": "Agg", "PYTHONUNBUFFERED": "1", "NUMBA_CACHE_DIR": "/tmp/nb"})
    .add_local_dir(str(HERE / "motion"), "/root/motion", ignore=["**/__pycache__"])
    .add_local_dir(str(HERE / "v2"), "/root/v2", ignore=["**/__pycache__"])
)
FN = dict(image=cpu_image, volumes=VOLS)


class Meter:
    def __init__(self, cores, mem_gib, gpu=None):
        self.t0, self.cores, self.mem, self.gpu = time.time(), cores, mem_gib, gpu

    def usd(self):
        s = time.time() - self.t0
        return round(s * (self.cores * CPU_USD_S + self.mem * MEM_USD_S + GPU_USD_S.get(self.gpu, 0)), 4)


def _ls(p, n=40):
    p = Path(p)
    if not p.exists():
        return [f"(missing) {p}"]
    return [f"{x.relative_to(p)}  {x.stat().st_size if x.is_file() else '/'}" for x in sorted(p.rglob("*"))[:n]]


@app.function(**FN, timeout=1200, cpu=2, memory=4096)
def probe(arg: str = "") -> dict:
    import numpy as np

    m = Meter(2, 4)
    for b in ("tf", "tm2"):
        print(f"== /bodies/{b}", *_ls(f"/bodies/{b}", 30), sep="\n", flush=True)
        f = Path(f"/bodies/{b}/body_lbs.npz")
        if f.exists():
            z = np.load(f)
            print({k: list(z[k].shape) for k in z.files}, flush=True)
            J = z["joints_zero_pose"]
            print(b, "shape_param[:10]", np.round(z["shape_param"][:10], 3).tolist(), "J pelvis", J[0].round(3),
                  "head", J[15].round(3), "l_ankle", J[7].round(3), flush=True)
    print("== bodybench wan", *_ls("/bb/bodybench/wan", 40), sep="\n", flush=True)
    print("== bodybench subjects", *_ls("/bb/bodybench/subjects", 30), sep="\n", flush=True)
    from huggingface_hub import HfApi
    api = HfApi()
    for rid, kind in (("camenduru/GVHMR", "model"), ("camenduru/GVHMR", "space"), ("LittleFrog/GVHMR", "space"),
                      ("zju3dv/GVHMR", "model"), ("yufu-wang/tram", "model")):
        try:
            fs = api.list_repo_files(rid, repo_type=kind)
            print("HF", kind, rid, len(fs), [f for f in fs if f.endswith((".ckpt", ".pth", ".pt", ".pkl", ".npz"))][:30],
                  flush=True)
        except Exception as e:
            print("HF", kind, rid, "ERR", type(e).__name__, str(e)[:120], flush=True)
    sem = DS / "beat2" / "beat_english_v2.0.0" / "sem"
    fs = sorted(sem.glob("*.txt"))
    print("sem files", len(fs), flush=True)
    for f in fs[:2]:
        print(f.name, f.read_text()[:800], flush=True)
    from collections import Counter
    c = Counter()
    for f in fs:
        for ln in f.read_text().splitlines():
            parts = ln.split("\t")
            if len(parts) > 1:
                c[parts[0].strip()] += 1
    print("sem types", c.most_common(20), flush=True)
    return {"est_cost_usd": m.usd()}


# ------------------------------------------------------------------------------------------ Wan reference clips
WAN_ID, WAN_REV = "Wan-AI/Wan2.2-TI2V-5B-Diffusers", "b8fff7315c768468a5333511427288870b2e9635"  # as avatar-wan/body
WW, WH, WFR, WFPS = 704, 1280, 121, 24
PEOPLE = {
    "f": ("A woman teacher with dark brown hair pulled back into a low bun, wearing a long navy blazer over a cream "
          "top, dark navy trousers and black shoes", "she", "her"),
    "m2": ("A man teacher with short black hair, wearing a navy blazer over a cream crew-neck T-shirt, dark trousers "
           "and dark shoes", "he", "his"),
}
BOARD_CTX = ("{who} stands in a classroom next to a large whiteboard that is just outside the picture on {her} right "
             "side. ")
COMMON = ("Natural, relaxed, realistic human motion at normal speed. The arms hang naturally close to the body when "
          "not gesturing. Full body visible from head to feet at all times, the whole person stays inside the frame. "
          "Same person, same face, same hair, same clothes, plain light grey background, soft even lighting, fixed "
          "camera, no camera movement, no zoom, no cuts, photorealistic.")
CLIPS = {
    "idle": "{She} stands relaxed and listens to a student, arms hanging loosely at {her} sides, slowly shifting "
            "{her} weight from one leg to the other, breathing calmly, small natural movements.",
    "point_high": "While explaining, {she} turns {her} upper body a little to {her} right, raises {her} right arm and "
                  "points with the index finger at something high up on the whiteboard, at head height, without "
                  "touching it, holds the point for a moment, looks back at the camera and lowers the arm.",
    "point_mid": "While explaining, {she} turns a little to {her} right and points with {her} right hand at the "
                 "middle of the whiteboard at chest height, arm extended but relaxed, then looks back at the camera "
                 "and lowers the arm to {her} side.",
    "point_far": "{She} turns towards the whiteboard on {her} right and points far across it with {her} right arm "
                 "stretched out, looking at the point, then turns back to the camera and lets the arm drop "
                 "naturally.",
    "step": "{She} takes two natural, small steps to {her} right towards the whiteboard, stops, glances at the "
            "board, then turns back to face the camera, arms relaxed.",
    "turn": "{She} turns {her} head and shoulders to {her} right to look at the whiteboard for a moment, as if "
            "reading it, then turns back to face the camera and continues talking.",
    "listen": "{She} listens attentively to a student in front of {her}, nodding slowly a few times, hands relaxed "
              "at {her} sides, small natural weight shifts.",
    "talk": "{She} talks to the class and explains with natural, moderate hand gestures at waist and chest height, "
            "hands returning to rest between gestures.",
    "think": "{She} pauses to think, raises one hand to {her} chin, looks up and to the side for a moment, then "
             "lowers the hand and looks back at the camera.",
}
NEGATIVE = ("different person, identity change, changing face, face morphing, changing clothes, distorted body, extra "
            "limbs, extra arms, extra hands, extra fingers, missing hands, fused fingers, extra people, second person, "
            "props, objects in hands, pen, marker, cropped feet, cut off head, out of frame, camera movement, zoom in, "
            "zoom out, panning, camera shake, cut, scene change, background change, text, watermark, logo, subtitles, "
            "harsh shadows, blurry, low quality, flicker, static image, frozen frame, cartoon, 3d render, CGI, "
            "T-pose, A-pose, arms held away from the body, stiff")


def wan_prompt(teacher, clip):
    who, she, her = PEOPLE[teacher]
    return (BOARD_CTX.format(who=who, her=her) + CLIPS[clip].format(She=she.capitalize(), she=she, her=her) + " "
            + COMMON)


wan_cache = modal.Volume.from_name("avatar-wan-cache").read_only()
wan_image = (
    modal.Image.debian_slim(python_version="3.11")
    .apt_install("ffmpeg")
    .pip_install(
        "torch==2.8.0", "torchvision==0.23.0", "diffusers==0.35.2", "transformers==4.56.2", "accelerate==1.10.1",
        "huggingface_hub==0.34.4", "hf_transfer==0.1.9", "ftfy==6.3.1", "sentencepiece==0.2.1",
        "safetensors==0.6.2", "Pillow==11.3.0", "numpy==2.2.6",
    )
    .env({"HF_HOME": "/cache/hf", "HF_HUB_ENABLE_HF_TRANSFER": "1", "TOKENIZERS_PARALLELISM": "false"})
)


@app.cls(image=wan_image, gpu="H100", volumes={"/cache": wan_cache, "/work": work}, timeout=3600, scaledown_window=2,
         max_containers=2, memory=65536)
class Wan:
    @modal.enter()
    def load(self):
        import torch
        from diffusers import AutoencoderKLWan, WanImageToVideoPipeline
        from huggingface_hub import snapshot_download

        self.t0 = time.time()
        path = snapshot_download(WAN_ID, revision=WAN_REV, local_files_only=True)
        vae = AutoencoderKLWan.from_pretrained(path, subfolder="vae", torch_dtype=torch.float32)
        self.pipe = WanImageToVideoPipeline.from_pretrained(path, vae=vae, torch_dtype=torch.bfloat16).to("cuda")
        print(f"model loaded in {time.time() - self.t0:.0f}s", flush=True)

    @modal.method()
    def gen(self, teacher, clip, portrait, prompt, seed, steps, guidance):
        import io
        import subprocess
        import numpy as np
        import torch
        from PIL import Image

        im = Image.open(io.BytesIO(portrait)).convert("RGB")
        cw = int(round(im.height * WW / WH))
        x0 = max(0, (im.width - cw) // 2)
        img = im.crop((x0, 0, x0 + min(cw, im.width), im.height)).resize((WW, WH), Image.LANCZOS)
        t = time.time()
        frames = self.pipe(image=img, prompt=prompt, negative_prompt=NEGATIVE, height=WH, width=WW, num_frames=WFR,
                           num_inference_steps=steps, guidance_scale=guidance, output_type="np",
                           generator=torch.Generator("cuda").manual_seed(seed)).frames[0]
        gen_s = round(time.time() - t, 1)
        arr = (np.clip(frames, 0, 1) * 255).round().astype(np.uint8)
        tmp = f"/tmp/{teacher}_{clip}.mp4"
        subprocess.run(["ffmpeg", "-y", "-hide_banner", "-loglevel", "error", "-f", "rawvideo", "-pix_fmt", "rgb24",
                        "-s", f"{WW}x{WH}", "-r", str(WFPS), "-i", "-", "-c:v", "libx264", "-preset", "slow", "-crf",
                        "16", "-pix_fmt", "yuv420p", "-movflags", "+faststart", tmp], input=arr.tobytes(), check=True)
        data = Path(tmp).read_bytes()
        dst = W / "v2" / "clips" / teacher / f"{clip}.mp4"
        dst.parent.mkdir(parents=True, exist_ok=True)
        dst.write_bytes(data)
        work.commit()
        return {"mp4": data, "gen_s": gen_s}


@app.function(image=cpu_image, volumes={"/work": work}, timeout=4 * 3600, cpu=1, memory=1024)
def wan(arg: str = "") -> dict:
    """arg: "m2" | "f" | "m2,f" | "m2:point_high" (one clip test)."""
    m = Meter(1, 1)
    cfg = json.loads((Path("/root/v2") / "wan_clips.json").read_text())
    jobs = []
    for part in (arg or "m2,f").split(","):
        t, _, only = part.partition(":")
        for clip, seed in cfg["clips"][t].items():
            if not only or clip == only:
                jobs.append((t, clip, seed))
    w = Wan()
    files, t0, log = {}, time.time(), []
    portraits = {t: (Path("/root/v2/inputs") / f"teacher_{t}_front.jpg").read_bytes() for t in {j[0] for j in jobs}}
    calls = [(t, c, portraits[t], wan_prompt(t, c), int(s), int(cfg["steps"]), float(cfg["guidance"])) for t, c, s in jobs]
    for (t, c, *_), r in zip(calls, w.gen.starmap(calls, return_exceptions=True)):
        if isinstance(r, Exception):
            print("clip failed", t, c, repr(r)[:300], flush=True)
            continue
        files[f"clips/{t}_{c}.mp4"] = r["mp4"]
        log.append((t, c, r["gen_s"]))
        print(f"[{t}/{c}] gen {r['gen_s']}s", flush=True)
    gpu_s = sum(x[2] for x in log) + 60 * min(2, len(log))
    return {"_files": files, "clips": log, "est_cost_usd": round(m.usd() + gpu_s * GPU_USD_S["H100"] * 1.05, 3)}


STAGES = {"probe": probe, "wan": wan}


@app.local_entrypoint()
def main(stage: str, arg: str = ""):
    t = time.time()
    fn = STAGES[stage]
    res = fn.remote(arg) if not isinstance(fn, type) else None
    out = Path("out")
    out.mkdir(exist_ok=True)
    files = res.pop("_files", {}) if isinstance(res, dict) else {}
    for name, data in files.items():
        (out / name).parent.mkdir(parents=True, exist_ok=True)
        (out / name).write_bytes(data)
    print(json.dumps(res, indent=1, default=str, ensure_ascii=False)[:20000])
    print(f"STAGE {stage} arg={arg} wall {time.time() - t:.0f}s est_cost ${res.get('est_cost_usd')}")
