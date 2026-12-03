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


# ------------------------------------------------------------------------------------------ GVHMR extraction
# Built only when this stage runs (Modal builds every image of an app at `modal run`).
if os.environ.get("MOTION_STAGE", "gvhmr") == "gvhmr":
    gvhmr_image = (
        modal.Image.from_registry("nvidia/cuda:12.1.1-cudnn8-devel-ubuntu22.04", add_python="3.10")
        .apt_install("git", "ffmpeg", "libgl1", "libglib2.0-0", "libegl1", "libsm6", "libxext6", "libxrender1", "wget",
                     "build-essential")
        .pip_install("torch==2.3.0", "torchvision==0.18.0", index_url="https://download.pytorch.org/whl/cu121")
        .run_commands(
            "git clone -q https://github.com/zju3dv/GVHMR /opt/GVHMR && cd /opt/GVHMR && git log -1 --format=%H",
            "pip install setuptools==69.5.1 wheel && pip install --no-build-isolation chumpy==0.70",
            "export CC=gcc CXX=g++ && cd /opt/GVHMR && grep -v -E '^(torch|torchvision)==|^--extra-index-url|^jupyter|^ipdb|^black|^chumpy|^opencv' "
            "requirements.txt > /tmp/req.txt && pip install opencv-python-headless==4.9.0.80 -r /tmp/req.txt "
            "&& pip install -e . --no-deps",
            "pip install 'numpy==1.23.5' huggingface_hub==0.24.6",
        )
        .run_commands(
            "python -c \"from huggingface_hub import hf_hub_download as d; "
            "[d('camenduru/GVHMR', f, local_dir='/opt/GVHMR/inputs/checkpoints') for f in "
            "['gvhmr/gvhmr_siga24_release.ckpt','hmr2/epoch=10-step=25000.ckpt','vitpose/vitpose-h-multi-coco.pth',"
            "'yolo/yolov8x.pt']]\""
        )
        .env({"PYTHONUNBUFFERED": "1", "PYOPENGL_PLATFORM": "egl"})
        .add_local_dir(str(HERE / "v2"), "/root/v2", ignore=["**/__pycache__"])
    )


    @app.function(image=gvhmr_image, gpu="L40S", volumes=VOLS, timeout=3600, memory=32768, cpu=4)
    def gvhmr_run(clips: list, render: bool = False) -> dict:
        """clips: [(name, path on a volume)]. Returns per clip the world-grounded SMPL-X params (GVHMR global)."""
        import shutil
        import subprocess
        import numpy as np
        import torch

        t0 = time.time()
        bm = Path("/opt/GVHMR/inputs/checkpoints/body_models")
        (bm / "smplx").mkdir(parents=True, exist_ok=True)
        (bm / "smpl").mkdir(parents=True, exist_ok=True)
        for g in ("NEUTRAL", "MALE", "FEMALE"):
            for sub, ext in (("smplx", "npz"), ("smpl", "pkl")):
                src = Path(HMF) / sub / f"{sub.upper()}_{g}.{ext}"
                dst = bm / sub / f"{sub.upper()}_{g}.{ext}"
                if src.exists() and not dst.exists():
                    shutil.copy(src, dst)
        out, files = {}, {}
        for name, path in clips:
            vid = Path(f"/tmp/in/{name}.mp4")
            vid.parent.mkdir(parents=True, exist_ok=True)
            shutil.copy(path, vid)
            r = subprocess.run(["python", "tools/demo/demo.py", f"--video={vid}", "-s", "--output_root", "/tmp/gv"],
                               cwd="/opt/GVHMR", capture_output=True, text=True)
            print(f"[{name}] rc={r.returncode}", r.stdout[-1500:], r.stderr[-3000:], flush=True)
            res = Path(f"/tmp/gv/{name}/hmr4d_results.pt")
            if not res.exists():
                continue
            d = torch.load(res, map_location="cpu")
            g = {k: v.numpy() for k, v in d["smpl_params_global"].items()}
            out[name] = {k: g[k].astype(np.float32) for k in g}
            if render:
                for v in sorted(Path(f"/tmp/gv/{name}").glob("*.mp4")):
                    files[f"gvhmr/{name}_{v.name}"] = v.read_bytes()
        return {"params": out, "files": files, "gpu_s": time.time() - t0}


def _fps_resample(P, src_fps=24, dst_fps=30):
    """GVHMR params at the clip rate -> 30 fps (slerp for rotations, linear for translation)."""
    import numpy as np
    sys.path.insert(0, "/root")
    from motion import rot as R
    n = len(P["transl"])
    t_dst = np.arange(int((n - 1) / src_fps * dst_fps) + 1) / dst_fps
    x = t_dst * src_fps
    i0 = np.clip(np.floor(x).astype(int), 0, n - 1)
    i1 = np.clip(i0 + 1, 0, n - 1)
    f = (x - i0)
    out = {}
    for k in ("global_orient", "body_pose"):
        q = R.from_rotvec(P[k].reshape(n, -1, 3).astype(np.float64))
        out[k] = R.to_rotvec(R.slerp(q[i0], q[i1], f[:, None])).reshape(len(t_dst), -1).astype(np.float32)
    out["transl"] = (P["transl"][i0] * (1 - f[:, None]) + P["transl"][i1] * f[:, None]).astype(np.float32)
    out["betas"] = P["betas"][:1].astype(np.float32)
    return out


@app.function(**FN, timeout=4 * 3600, cpu=1, memory=4096)
def gvhmr(arg: str = "") -> dict:
    """arg: "test" (one clip, with GVHMR's own renders) | "all" (new v2 clips + the body path's Wan clips)."""
    import io
    import numpy as np

    m = Meter(1, 4)
    work.reload()
    clips = []
    for t in ("m2", "f"):
        for p in sorted((W / "v2" / "clips" / t).glob("*.mp4")):
            clips.append((f"v2_{t}_{p.stem}", str(p)))
        if arg != "test":
            for c in ("idle", "point", "point_b", "step", "talk", "talk_b", "turn"):
                p = Path(f"/bb/bodybench/wan/{t}/{c}.mp4")
                if p.exists():
                    clips.append((f"body_{t}_{c}", str(p)))
    if arg == "test":  # one clip made by the body path (exists already), with GVHMR's own renders
        clips = [("body_m2_point", "/bb/bodybench/wan/m2/point.mp4")]
    print("clips", len(clips), [c[0] for c in clips], flush=True)
    chunks = [clips[i:i + 6] for i in range(0, len(clips), 6)]
    params, files, gpu_s = {}, {}, 0.0
    for r in gvhmr_run.starmap([(c, arg == "test") for c in chunks], return_exceptions=True):
        if isinstance(r, Exception):
            print("chunk failed", repr(r)[:500], flush=True)
            continue
        params.update(r["params"])
        files.update(r["files"])
        gpu_s += r["gpu_s"]
    outd = W / "v2" / "gvhmr"
    outd.mkdir(parents=True, exist_ok=True)
    pack = {}
    for name, P in params.items():
        R30 = _fps_resample(P)
        for k, v in R30.items():
            pack[f"{name}/{k}"] = v
        tr = R30["transl"]
        print(f"{name}: {len(tr)} frames @30, transl range {np.ptp(tr, 0).round(3).tolist()}, "
              f"betas0 {P['betas'][0][:3].round(2).tolist()}", flush=True)
    np.savez_compressed(outd / ("clips_test.npz" if arg == "test" else "clips.npz"), **pack)
    work.commit()
    bio = io.BytesIO()
    np.savez_compressed(bio, **pack)
    files["gvhmr_clips.npz"] = bio.getvalue()
    return {"_files": files, "clips": sorted(params), "est_cost_usd": round(m.usd() + gpu_s * GPU_USD_S["L40S"], 3)}


# ------------------------------------------------------------------------------------------ motion database
def _beat2_all(limit=0):
    out = []
    for lang in ("beat_english_v2.0.0", "beat_chinese_v2.0.0", "beat_japanese_v2.0.0", "beat_spanish_v2.0.0"):
        d = DS / "beat2" / lang
        for f in sorted((d / "smplxflame_30").glob("*.npz")):
            if (d / "wave16k" / f"{f.stem}.wav").exists():
                out.append((lang, f.stem))
    if limit:
        out = out[::max(1, len(out) // limit)][:limit]
    return out


@app.function(**FN, timeout=3600, cpu=2, memory=8192)
def db_chunk(k: int, items: list, tag: str) -> dict:
    import numpy as np
    sys.path.insert(0, "/root")
    from motion.body import Body, find_model
    from motion.fullbody import beat2_clip

    body = Body(find_model(HMF), nbetas=300)
    acc = {x: [] for x in ("rv", "root", "trans", "feats", "speak", "sem", "clip")}
    names, hs = [], []
    for lang, cid in items:
        d = DS / "beat2" / lang
        try:
            c = beat2_clip(d / "smplxflame_30" / f"{cid}.npz", d / "wave16k" / f"{cid}.wav",
                           d / "textgrid" / f"{cid}.TextGrid", d / "sem" / f"{cid}.txt", body)
        except Exception as e:
            print("clip failed", cid, repr(e)[:200], flush=True)
            continue
        for x in ("rv", "root", "trans", "feats", "speak", "sem"):
            acc[x].append(c[x])
        acc["clip"].append(np.full(len(c["rv"]), len(names), np.int32))
        names.append(f"{lang.split('_')[1]}/{cid}")
        hs.append(c["h"])
    out = W / "v2" / f"beat{tag}"
    out.mkdir(parents=True, exist_ok=True)
    if names:
        np.savez(out / f"chunk_{k:03d}.npz", names=np.array(names), h=np.array(hs),
                 **{x: np.concatenate(v) for x, v in acc.items()})
        work.commit()
    return {"clips": len(names), "frames": int(sum(len(v) for v in acc["rv"])),
            "sem_deictic": int(sum(((v >= 1) & (v <= 3)).sum() for v in acc["sem"]))}


@app.function(**FN, timeout=4 * 3600, cpu=2, memory=8192)
def db(arg: str = "") -> dict:
    """BEAT2 full body (every clip, all languages) in packed chunks + the GVHMR reference clips -> refs.npz."""
    import numpy as np
    sys.path.insert(0, "/root")
    from motion.body import Body, find_model
    from motion.fullbody import gvhmr_clip

    m = Meter(2, 8)
    parts = (arg or "beat,refs").split(",")
    limit = int(next((p.split("=")[1] for p in parts if p.startswith("limit=")), 0))
    tag = "_tiny" if limit else ""
    res = {}
    if "beat" in parts:
        items = _beat2_all(limit)
        print("BEAT2 clips", len(items), flush=True)
        chunks = [items[i:i + 40] for i in range(0, len(items), 40)]
        tot = {"clips": 0, "frames": 0, "sem_deictic": 0}
        for r in db_chunk.starmap([(k, c, tag) for k, c in enumerate(chunks)], return_exceptions=True):
            if isinstance(r, Exception):
                print("chunk failed", repr(r)[:300], flush=True)
                continue
            for x in tot:
                tot[x] += r[x]
        tot["hours"] = round(tot["frames"] / 30 / 3600, 2)
        print("BEAT2", tot, flush=True)
        res["beat2"] = tot
    if "refs" in parts:
        work.reload()
        src = W / "v2" / "gvhmr" / "clips.npz"
        if src.exists():
            z = np.load(src)
            body = Body(find_model(HMF))
            names = sorted({k.split("/")[0] for k in z.files})
            pack = {}
            from motion.fullbody import orient_ref
            for nm in names:
                c = gvhmr_clip({f: z[f"{nm}/{f}"] for f in ("global_orient", "body_pose", "transl", "betas")}, body)
                c, mirrored = orient_ref(c, body, nm)
                if mirrored:
                    print(nm, "mirrored so the action goes to the teacher's right (the board side)", flush=True)
                for f in ("rv", "root", "trans"):
                    pack[f"{nm}/{f}"] = c[f]
                pack[f"{nm}/h"] = np.array(c["h"])
                print(nm, len(c["rv"]), "frames, up", np.round(c["up"], 2).tolist(), "h", round(c["h"], 3), flush=True)
            np.savez(W / "v2" / "refs.npz", **pack)
            work.commit()
            res["refs"] = names
    return {**res, "est_cost_usd": m.usd()}


# ------------------------------------------------------------------------------------------ demo + render
asm_vol = modal.Volume.from_name("avatar-assembly-work").read_only()
BODY_ID = {"f": "tf", "m2": "tm2"}


def _scene(sc):
    from motion.config import Board, Scene
    bd = sc["board"]
    return Scene(board=Board(center=tuple(bd["center"]), width=bd["width"], height=bd["height"]),
                 student=tuple(sc["student"]))


@app.function(**FN, timeout=3600, cpu=4, memory=32768)
def demo(arg: str = "") -> dict:
    import numpy as np
    sys.path.insert(0, "/root")
    from motion.body import body_from_lbs, find_model
    from motion.demo2 import build2, save2
    from motion.engine2 import Matcher, compose2
    from motion.fullbody import FullDB
    from motion.listen import Listener

    m = Meter(4, 32)
    work.reload()
    tiny = "tiny" in arg
    teachers = [x for x in arg.split(",") if x in BODY_ID] or ["f", "m2"]
    bdir = W / "v2" / ("beat_tiny" if tiny else "beat")
    db = FullDB(sorted(bdir.glob("chunk_*.npz")), W / "v2" / "refs.npz" if (W / "v2" / "refs.npz").exists() else None,
                log=lambda x: print(x, flush=True))
    matcher = Matcher(db, log=lambda x: print(x, flush=True))
    listener = Listener(W / "listen_db.npz")
    hands = dict(np.load(W / "hand_poses.npz"))
    out = W / "v2" / "demo"  # the tiny test writes here too (replaced by the full run)
    out.mkdir(parents=True, exist_ok=True)
    files, info = {}, {}
    for t in teachers:
        t0 = time.time()
        body = body_from_lbs(find_model(HMF), f"/bodies/{BODY_ID[t]}/body_lbs.npz")
        script = build2(t, "/voices", str(out), log=lambda x: print(f"[{t}] {x}", flush=True))
        script["teacher_cfg"] = {"name": t, "seed": {"f": 11, "m2": 12}[t], "home": script["scene"]["home"]}
        res = compose2(script, db, matcher, body, _scene(script["scene"]), listener, hands,
                       log=lambda x: print(f"[{t}] {x}", flush=True))
        npz, js = out / f"motion_{t}_v2.npz", out / f"motion_{t}_v2.json"
        save2(res, script, {"shape_param": body.shape_param.tolist(), "source": f"avatar-body-work /bodies/{BODY_ID[t]}"},
              npz, js)
        st, cn = np.unique(res["state"], return_counts=True)
        info[t] = {"s": round(res["n_frames"] / 30, 2), "states_s": {str(a): round(int(b) / 30, 1) for a, b in zip(st, cn)},
                   "feet": res["feet"], "base_clips": len(res["base_clips"]), "compose_s": round(time.time() - t0, 1)}
        print(t, json.dumps(info[t], default=str), flush=True)
        for f in (npz, js, out / f"demo_{t}_v2.wav"):
            files[f"v2/{f.name}"] = f.read_bytes()
    work.commit()
    return {"_files": files, "info": json.loads(json.dumps(info, default=str)), "est_cost_usd": m.usd()}


@app.function(image=cpu_image, volumes={**VOLS, "/asm": asm_vol}, timeout=3600, cpu=2, memory=8192)
def render_chunk(t: str, a: int, b: int, keep: list, kind: str) -> dict:
    """kind: 'v2' (new motion) or 'v3' (the assembly's v3 motion) on the teacher's real body, grey mesh."""
    import io
    import subprocess
    import numpy as np
    from PIL import Image
    sys.path.insert(0, "/root")
    from motion import rot as R
    from motion.body import J, body_from_lbs, find_model
    from motion.config import Board
    from motion.render import LbsMesh, Previewer, label, sequence_quats

    if kind == "v2":
        d = W / "v2" / "demo"
        z = dict(np.load(d / f"motion_{t}_v2.npz", allow_pickle=True))
        side = json.loads((d / f"motion_{t}_v2.json").read_text())
        bd = side["meta"]["board"]
        ink = side["ink"]
    else:
        cand = sorted(Path(f"/asm/{t}").glob(f"motion_{t}*v3*.npz")) or sorted(Path(f"/asm/{t}").glob(f"motion_{t}*.npz"))
        z = dict(np.load(cand[-1], allow_pickle=True))
        side = json.loads(cand[-1].with_suffix(".json").read_text())
        bd = side["meta"]["board"]
        ink = side.get("ink", [])
    body = body_from_lbs(find_model(HMF), f"/bodies/{BODY_ID[t]}/body_lbs.npz")
    board = Board(center=tuple(bd["center"]), width=bd["width"], height=bd["height"])
    pv = Previewer(body, board, cam_eye=(-0.7945, 1.1435, 5.7928), cam_target=(-0.7945, 1.1435, 0.0), yfov=29.4)
    q = sequence_quats(z)
    mesh = LbsMesh(f"/bodies/{BODY_ID[t]}/body_lbs.npz", body)
    pv.faces = mesh.faces
    pv.inset_bottom_left = True
    tmp = Path(f"/tmp/r_{kind}_{t}_{a}")
    tmp.mkdir(parents=True, exist_ok=True)
    kept = {}
    N = len(q)
    for i in range(a, min(b, N)):
        tt = i / 30
        V = mesh.verts(q[i], z["transl"][i])
        img = pv.frame(V, ink_img=pv.draw_ink(ink, tt), head=z["joints"][i, J["head"]] + np.array([0, 0.05, 0]),
                       face_dir=np.array([0.0, 0, 1.0]))
        img = label(img, f"{'motion v2 (real data)' if kind == 'v2' else 'motion v3 (old)'} | teacher {t} | {z['state'][i]}",
                    f"t = {tt:5.2f} s")
        Image.fromarray(img).save(tmp / f"{i:05d}.jpg", quality=92)
        if i in keep:
            bio = io.BytesIO()
            Image.fromarray(img).save(bio, format="PNG")
            kept[i] = bio.getvalue()
    mp4 = tmp / "seg.mp4"
    if b > a and any(tmp.glob("*.jpg")):
        subprocess.run(["ffmpeg", "-hide_banner", "-loglevel", "error", "-y", "-framerate", "30", "-start_number",
                        str(a), "-i", str(tmp / "%05d.jpg"), "-c:v", "libx264", "-pix_fmt", "yuv420p", "-crf", "20",
                        str(mp4)], check=True)
    return {"mp4": mp4.read_bytes() if mp4.exists() else b"", "keep": kept, "n": N}


@app.function(image=cpu_image, volumes={**VOLS, "/asm": asm_vol}, timeout=3600, cpu=2, memory=4096)
def render(arg: str = "") -> dict:
    import io
    import subprocess
    import numpy as np
    from PIL import Image, ImageDraw, ImageFont

    m = Meter(2, 4)
    work.reload()
    teachers = [x for x in (arg or "m2,f").split(",") if x in BODY_ID]
    files = {}
    try:
        font = ImageFont.truetype("/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf", 26)
        fs = ImageFont.truetype("/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf", 19)
    except Exception:
        font = fs = ImageFont.load_default()
    for t in teachers:
        side = json.loads((W / "v2" / "demo" / f"motion_{t}_v2.json").read_text())
        N = side["n_frames"]
        acts = side["actions"]
        its = {it["id"]: it for it in side["items"] if "t_start" in it}
        pts = [a for a in acts if a["type"] == "point"]
        th = next(a for a in acts if a["type"] == "think")
        ls = next(a for a in acts if a["type"] == "listen")
        tn = next((a for a in acts if a["type"] == "turn"), None)
        picks = [("greeting, talking", 1.8), ("items appear, presenting", pts[0]["t"] + 0.4),
                 ("graph draws itself, turn to the board", (tn["t"] + 1.2) if tn else its["g1"]["t_start"] + 1),
                 ("pointing at x^2 (no touching)", pts[1]["t"] + 0.6), ("looks at the student", pts[1]["t"] + 2.6),
                 ("thinking", th["t"] + th["dur"] * 0.55), ("hand-over zone, presenting", pts[2]["t"] + 0.5),
                 ("listening", ls["t"] + 1.0), ("listening (nod)", ls["t"] + 2.2), ("listening", ls["t"] + 3.4),
                 ("idle / talking weight shift", 3.2), ("end", N / 30 - 0.3)]
        keep = sorted({min(N - 1, int(round(x * 30))) for _, x in picks})
        nck = 10
        bounds = np.linspace(0, N, nck + 1).astype(int)
        segs, kept = [], {}
        for r in render_chunk.starmap([(t, int(bounds[k]), int(bounds[k + 1]), keep, "v2") for k in range(nck)]):
            segs.append(r["mp4"])
            kept.update(r["keep"])
        tmp = Path(f"/tmp/o_{t}")
        tmp.mkdir(exist_ok=True)
        for k, sg in enumerate(segs):
            (tmp / f"s{k}.mp4").write_bytes(sg)
        (tmp / "l.txt").write_text("\n".join(f"file 's{k}.mp4'" for k in range(len(segs)) if segs[k]))
        wav = W / "v2" / "demo" / f"demo_{t}_v2.wav"
        outv = tmp / f"motion_v2_{t}.mp4"
        subprocess.run(["ffmpeg", "-hide_banner", "-loglevel", "error", "-y", "-f", "concat", "-safe", "0", "-i", "l.txt",
                        "-i", str(wav), "-c:v", "copy", "-c:a", "aac", "-b:a", "128k", "-shortest", str(outv)],
                       check=True, cwd=tmp)
        files[f"motion_v2_{t}.mp4"] = outv.read_bytes()
        # contact sheet
        tw, th_ = 640, 360
        sheet = Image.new("RGB", (tw * 4, th_ * 3 + 56), (24, 24, 28))
        dr = ImageDraw.Draw(sheet)
        dr.text((14, 12), f"ENARA motion v2 (all motion from real data), teacher {t}: the board fills itself",
                fill=(240, 240, 240), font=font)
        for k, (nm, x) in enumerate(picks):
            i = min(N - 1, int(round(x * 30)))
            if i not in kept:
                continue
            im = Image.open(io.BytesIO(kept[i])).convert("RGB").resize((tw, th_), Image.LANCZOS)
            X, Y = (k % 4) * tw, 56 + (k // 4) * th_
            sheet.paste(im, (X, Y))
            dr.rectangle([X, Y, X + tw, Y + 28], fill=(0, 0, 0))
            dr.text((X + 8, Y + 4), f"{nm}  ({x:.1f} s)", fill=(255, 230, 120), font=fs)
        bio = io.BytesIO()
        sheet.save(bio, format="PNG")
        files[f"motion_v2_sheet_{t}.png"] = bio.getvalue()
        # v3 vs v2 at the same moments (same time stamps)
        times = [1.8, 6.0, 10.0, 14.0, 18.0, 22.0, 27.0]
        kk = [int(x * 30) for x in times]
        try:
            old = render_chunk.remote(t, 0, 0, [], "v3")
            n_old = old["n"]
            olds = {}
            for r in render_chunk.starmap([(t, i, i + 1, [i], "v3") for i in kk if i < n_old]):
                olds.update(r["keep"])
            news = {}
            for r in render_chunk.starmap([(t, i, i + 1, [i], "v2") for i in kk]):
                news.update(r["keep"])
            sw, sh = 480, 270
            sbs = Image.new("RGB", (sw * len(kk), sh * 2 + 50), (24, 24, 28))
            d2 = ImageDraw.Draw(sbs)
            d2.text((12, 10), f"teacher {t}: top = motion v3 (procedural walk, IK writing), bottom = motion v2 "
                              f"(real data, no writing), same time stamps", fill=(240, 240, 240), font=fs)
            for c, i in enumerate(kk):
                for row, src in enumerate((olds, news)):
                    if i in src:
                        im = Image.open(io.BytesIO(src[i])).convert("RGB").resize((sw, sh), Image.LANCZOS)
                        sbs.paste(im, (c * sw, 50 + row * sh))
            bio = io.BytesIO()
            sbs.save(bio, format="PNG")
            files[f"motion_v3_vs_v2_{t}.png"] = bio.getvalue()
        except Exception as e:
            print("side by side failed", repr(e)[:300], flush=True)
    return {"_files": files, "est_cost_usd": m.usd()}


@app.function(image=cpu_image, volumes=VOLS, timeout=4 * 3600, cpu=1, memory=1024)
def pipeline(arg: str = "") -> dict:
    r = db.remote("refs")  # reference clips (GVHMR) -> refs.npz, oriented to the board side
    print("refs", r.get("refs"), flush=True)
    work.reload()
    a = demo.remote(arg)
    work.reload()
    b = render.remote(",".join(x for x in arg.split(",") if x in BODY_ID))
    return {"_files": {**a.pop("_files"), **b.pop("_files")}, "info": a.get("info"),
            "est_cost_usd": round(a["est_cost_usd"] + b["est_cost_usd"], 4)}


STAGES = {"probe": probe, "wan": wan, "gvhmr": gvhmr, "db": db, "demo": demo, "render": render, "pipeline": pipeline}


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
