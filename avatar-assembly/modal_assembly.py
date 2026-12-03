"""ENARA avatar plan, assembly step (owner said go, 3 Dec 2026): the photoreal teacher at the whiteboard.

    modal run avatar-assembly/modal_assembly.py --stage dry|render|score --arg f,m2

Pipeline per teacher (t = f | m2; body ids tf | tm2):
  compose  CPU  the motion engine (avatar-motion, pinned) re-run on the demo script with the BODY's own skeleton
                (ExAvatar joints from body_lbs.npz), so IK, reach and floor contact match the rendered body
  head     GPU  the head driver: Audio2Expression -> FLAME mouth geometry -> teacher-space Mahalanobis solve
                ("fast2", avatar-head render_v2.py, pinned) on demo_<t>.wav -> FLAME expr + jaw at 30 fps
  render   GPU  asm/assemble.py: body + head + marker Gaussians in one scene, board/ink/room, face close-up
  score    CPU  Arabic lip-sync scorer (avatar-sync, pinned) on the face close-up video
Stages: dry = compose + head + the 8 key frames as PNGs; render = the full 30 s videos + contact sheets + scores.

Which head is used is ONE line in run.json: "head": {"set": "v1" | "v2", ...}.
Volumes: our own `avatar-assembly-work` (/asm, written). Read only (mounted read_only): avatar-body-work (/bw),
avatar-motion-work (/mw), avatar-head-cache (/head), avatar-head-work (/hw), avatar-lhm-cache (/cache),
avatar-sync-work (/sync). Sources of the other avatar branches come from ext/ (fetched by the workflow at pinned
commits, never modified). Every function prints `SPEND <stage> <usd>` from Modal list prices.
No secrets are read or printed here; Modal reads its token from the environment.
"""
import json
import os
import sys
import time
from pathlib import Path

import modal

HERE = Path(__file__).parent
EXT = HERE.parent / "ext"
APP = os.environ.get("ASM_APP", "avatar-assembly")
CPU_CORE_S, MEM_GIB_S = 0.0000131, 0.00000222
GPU_S = {"L40S": 0.000542, "A10G": 0.000306, "L4": 0.000222}
BODY_ID = {"f": "tf", "m2": "tm2"}
IGN = ["**/__pycache__/**", "**/*.pyc"]

app = modal.App(APP)
asm_vol = modal.Volume.from_name("avatar-assembly-work", create_if_missing=True)
RO = {
    "/bw": modal.Volume.from_name("avatar-body-work").read_only(),
    "/mw": modal.Volume.from_name("avatar-motion-work").read_only(),
    "/head": modal.Volume.from_name("avatar-head-cache").read_only(),
    "/hw": modal.Volume.from_name("avatar-head-work").read_only(),
    "/cache": modal.Volume.from_name("avatar-lhm-cache").read_only(),
}
sync_vol = modal.Volume.from_name("avatar-sync-work").read_only()

if modal.is_local():
    sys.path.insert(0, str(EXT / "avatar-head"))
    from modal_head import image as _head_image  # avatar-head's image (RGBAvatar, VHAP, LAM, A2E); cached layers

    heavy = (_head_image
             .add_local_dir(EXT / "avatar-head" / "v2", "/opt/enara/v2", ignore=IGN)
             .add_local_dir(EXT / "avatar-head" / "visemes", "/opt/enara/visemes", ignore=IGN)
             .add_local_dir(HERE / "asm", "/opt/asm", ignore=IGN)
             .add_local_dir(HERE / "inputs", "/opt/asm_inputs", ignore=IGN))
    # avatar-motion's image, step for step (cached layers), + its engine and our skeleton patch
    motion_image = (
        modal.Image.debian_slim(python_version="3.11")
        .apt_install("ffmpeg", "curl", "libosmesa6", "libosmesa6-dev", "libgl1", "libglib2.0-0", "fonts-dejavu-core", "fonts-noto-core")
        .pip_install(
            "numpy==1.26.4", "scipy==1.13.1", "soundfile==0.12.1", "librosa==0.10.2.post1", "textgrid==1.6.1",
            "matplotlib==3.9.2", "scikit-image==0.24.0", "Pillow==10.4.0", "trimesh==4.4.9", "pyrender==0.1.45",
            "PyOpenGL==3.1.0", "imageio==2.35.1", "imageio-ffmpeg==0.5.1", "piper-tts==1.8.0",
            "arabic-reshaper==3.0.0", "python-bidi==0.6.0",
        )
        .env({"MPLBACKEND": "Agg", "PYTHONUNBUFFERED": "1", "NUMBA_CACHE_DIR": "/tmp/nb"})
        .add_local_dir(EXT / "avatar-motion" / "motion", "/root/motion", ignore=IGN)
        .add_local_dir(HERE / "asm", "/opt/asm", ignore=IGN)
    )
    # avatar-sync's scorer image
    sync_image = (
        modal.Image.debian_slim(python_version="3.11")
        .apt_install("ffmpeg", "libgl1", "libglib2.0-0")
        .pip_install("torch==2.4.1", "numpy==1.26.4", "opencv-python-headless==4.10.0.84", "mediapipe==0.10.14",
                     "librosa==0.10.2.post1", "soundfile==0.12.1", "scipy==1.13.1", "matplotlib==3.9.2",
                     "huggingface_hub==0.34.4")
        .env({"PYTHONUNBUFFERED": "1", "HF_HUB_DISABLE_TELEMETRY": "1"})
        .add_local_dir(EXT / "avatar-sync" / "syncscore", "/opt/sync/syncscore", ignore=IGN)
    )
    # open image model for the classroom plate (Qwen-Image, Apache-2.0; FLUX.1-schnell is gated on HF)
    plate_image = (
        modal.Image.debian_slim(python_version="3.11")
        .pip_install("torch==2.5.1", "torchvision==0.20.1", index_url="https://download.pytorch.org/whl/cu124")
        .pip_install("diffusers==0.35.1", "transformers==4.56.1", "accelerate==1.10.1", "safetensors==0.6.2",
                     "huggingface_hub==0.34.4", "hf_transfer==0.1.9", "sentencepiece==0.2.0", "Pillow==10.4.0",
                     "numpy==1.26.4")
        .env({"HF_HOME": "/asm/hf", "HF_HUB_ENABLE_HF_TRANSFER": "1", "PYTHONUNBUFFERED": "1"})
    )
else:
    heavy = motion_image = sync_image = plate_image = modal.Image.debian_slim()


class Meter:
    def __init__(self, stage, cores, mem_gib, gpu=None):
        self.stage, self.t0 = stage, time.time()
        self.rate = cores * CPU_CORE_S + mem_gib * MEM_GIB_S + (GPU_S[gpu] if gpu else 0.0)

    def done(self, extra=None):
        s = time.time() - self.t0
        print(f"SPEND {self.stage} {s * self.rate:.4f} ({s:.0f}s)", flush=True)
        return {"stage": self.stage, "s": round(s, 1), "usd": round(s * self.rate, 4), **(extra or {})}


def _head_set(conf, t):
    hs = conf["head"]["sets"][conf["head"]["set"]]
    return conf["head"]["set"], {k: (v.replace("{t}", t) if isinstance(v, str) else v) for k, v in hs.items()}


# ------------------------------------------------------------------------------------------------ compose
@app.function(image=motion_image, volumes={**RO, "/asm": asm_vol}, cpu=4, memory=16384, timeout=3600)
def compose_fn(t: str, force: bool = False, scene: dict = None) -> dict:
    """The motion engine's demo script for teacher t, composed on the body's own skeleton. scene (optional): the
    board / student / teacher overrides fitted to a background plate, cached under its tag."""
    import numpy as np

    sys.path[:0] = ["/root", "/opt/asm"]
    from dataclasses import asdict

    from motion import compose as C
    from motion.config import TEACHERS
    from motion.demo import save_sequence
    from skeleton import body_skeleton_class

    m = Meter(f"compose {t}", 4, 16)
    out = Path(f"/asm/{t}")
    sfx = f"_{scene['tag']}" if scene else ""
    npz, js = out / f"motion_{t}{sfx}.npz", out / f"motion_{t}{sfx}.json"
    if npz.exists() and js.exists() and not force:
        return m.done({"cached": True})
    out.mkdir(parents=True, exist_ok=True)
    b = dict(np.load(f"/bw/{BODY_ID[t]}/body_lbs.npz"))
    cls, info = body_skeleton_class(C.Body, b)
    C.Body = cls
    demo = Path("/mw/motion/demo")
    script = json.loads((demo / f"script_{t}.json").read_text())
    script["audio"] = str(demo / f"demo_{t}.wav")
    tc = asdict(TEACHERS[t])
    tc["betas"] = [0.0] * 10  # ignored by the patched skeleton (the body's own joints are used)
    sc = None
    if scene:
        from motion.config import Board, Scene

        bd = scene["board"]
        sc = Scene(board=Board(center=tuple(bd["center"]), width=bd["width"], height=bd["height"]),
                   student=tuple(scene["student"]))
        for k, v in (scene.get("teacher", {}).get(t) or {}).items():
            tc[k] = v
        if scene.get("start", {}).get(t):
            script["start"] = {"at": scene["start"][t]}
    script["teacher"] = tc
    lines = []
    res = C.compose(script, C.Assets("/cache/lhm/pretrained_models/human_model_files", "/mw/motion"), scene=sc,
                    log=lambda x: (lines.append(str(x)), print(f"[{t}] {x}", flush=True)))
    save_sequence(res, npz, js, script)
    asm_vol.commit()
    # how far the original (height-fitted betas) sequence was from this one
    old = np.load(demo / f"motion_{t}.npz")
    d = {"pelvis_path_cm_max": round(float(np.abs(old["joints"][:, 0] - res["joints"][:, 0]).max()) * 100, 1),
         "r_wrist_cm_max": round(float(np.linalg.norm(old["joints"][:, 21] - res["joints"][:, 21], axis=1).max()) * 100, 1),
         "height_body_m": round(info["height"], 3), "height_motion_demo_m": json.loads((demo / f"motion_{t}.json").read_text())["meta"]["height_m"]}
    return m.done({"cached": False, "vs_demo": d, "log_tail": lines[-6:],
                   "events": [(e["type"], e["t_start"], e["t_end"]) for e in res["events_out"]]})


# ------------------------------------------------------------------------------------------------ head
@app.function(image=heavy, gpu="L40S", volumes={**RO, "/asm": asm_vol}, cpu=8, memory=32768, timeout=3600,
              scaledown_window=2)
def head_fn(t: str, hset: str, hc: dict, force: bool = False, wav: str = "", atag: str = "") -> dict:
    """FLAME expression + jaw at 30 fps on demo_<t>.wav from the head driver (no head rotation)."""
    import subprocess

    import numpy as np

    sys.path[:0] = ["/opt/enara", "/opt/enara/v2"]
    m = Meter(f"head {t} {hset}", 8, 32, "L40S")
    out = Path(f"/asm/{t}/head_{hset}{atag}")  # atag: which audio clock (the v2 motion has its own wav)
    if (out / "flame30.npz").exists() and not force:
        return m.done({"cached": True})
    out.mkdir(parents=True, exist_ok=True)
    os.environ.update({"HF_HUB_OFFLINE": "1", "TRANSFORMERS_OFFLINE": "1"})  # the caches are mounted read only
    import head_driver

    head_driver.link_assets()
    wav = wav or f"/mw/motion/demo/demo_{t}.wav"
    if hc["driver"] == "file":  # a FLAME track made elsewhere (e.g. the head agent's demo track), copied as is
        import shutil

        shutil.copy(hc["flame_file"], out / "flame30.npz")
        (out / "ref.json").write_text(json.dumps({"ref": None, **hc}))
        asm_vol.commit()
        return m.done({"cached": False, "copied": hc["flame_file"]})
    if hc["driver"] != "fast2":
        raise SystemExit(f"driver {hc['driver']} not wired yet (see HEAD_V2.md when it is final)")
    # fast2 = avatar-head drive_fn(mouth="a2e"): Audio2Expression ARKit weights -> mouth displacement on LAM's
    # ARKit-FLAME shapes (25 fps) -> render_v2's teacher-space solve
    ark = head_driver._find(Path("/cache/lam/model_zoo"), "flame_arkit_bs.npy")
    w = head_driver.audio2exp(wav, f"/tmp/{t}_a2e.json")
    T25 = int(len(w) / 30 * 25)
    tq = np.arange(T25) / 25
    w25 = np.stack([np.interp(tq, np.arange(len(w)) / 30, w[:, k]) for k in range(52)], 1)
    mouthch = [i for i, n in enumerate(head_driver.ARKIT) if n.startswith(("jaw", "mouth"))]
    fpz = np.load(hc["flame_plain"])
    B = np.load(str(ark)).astype(np.float64)[:, :5023][:, fpz["mouth_vidx"]]
    G = np.einsum("tk,kvc->tvc", w25[:, mouthch], B[mouthch])
    np.savez(f"/tmp/{t}_g.npz", G=G.astype(np.float32))
    import shutil

    if hc.get("ref_npz"):  # packaged head (/final/<t>/): our copy of the fast2 solve on tracked.npz + ref.npz
        cmd = [sys.executable, "/opt/asm/drive_fast2.py", "--tracked", hc["tracked"], "--ref", hc["ref_npz"], "--g",
               f"/tmp/{t}_g.npz", "--flame_plain", hc["flame_plain"], "--arkit_bs", str(ark), "--out", f"/tmp/{t}_flame30.npz",
               "--clip", str(int(hc.get("clip", 1))), "--phonemes", hc.get("phonemes", "")]
        r = subprocess.run(cmd, cwd="/opt/RGBAvatar", capture_output=True, text=True)
        if r.returncode != 0:
            raise RuntimeError(r.stdout[-3000:] + r.stderr[-6000:])
        shutil.copy(f"/tmp/{t}_flame30.npz", out / "flame30.npz")
        (out / "ref.json").write_text(json.dumps({"ref": None, **hc}))
        asm_vol.commit()
        return m.done({"cached": False, "log": r.stdout.strip().splitlines()[-1:]})
    import soundfile as sf

    dur = sf.info(wav).duration
    Path(f"/tmp/{t}_ph.json").write_text(json.dumps({"timed": [], "audio_s": dur}))
    meta = json.loads(Path(hc["meta"]).read_text())
    ref = meta["clips"]["idle"][0] + 6 if "idle" in meta["clips"] else 2
    stem = f"/tmp/hd_{t}"
    cmd = [sys.executable, "/opt/enara/v2/render_v2.py", "--data", hc["data"], "--seq", hc["seq"], "--model", hc["model"],
           "--mouth", "/hw/mouth/mouth_model.npz", "--phonemes", f"/tmp/{t}_ph.json", "--wav", wav, "--out", stem,
           "--ref", str(ref), "--variants", json.dumps([{"name": "main", "gain": 1.0, "lam": 0.05}]),
           "--flame_plain", hc["flame_plain"], "--arkit_bs", str(ark), "--gate", str(int(hc.get("gate", 0))),
           "--teacher", t, "--g_npz", f"/tmp/{t}_g.npz", "--no_motion", "1", "--fps_out", "30", "--size", "384"]
    r = subprocess.run(cmd, cwd="/opt/RGBAvatar", capture_output=True, text=True)
    if r.returncode != 0:
        raise RuntimeError(r.stdout[-3000:] + r.stderr[-6000:])
    lg = [json.loads(x) for x in r.stdout.strip().splitlines() if x.startswith("{")]

    shutil.copy(f"{stem}_main_flame30.npz", out / "flame30.npz")
    shutil.copy(f"{stem}_main.mp4", out / "head_only.mp4")
    (out / "ref.json").write_text(json.dumps({"ref": ref, **hc}))
    asm_vol.commit()
    return m.done({"cached": False, "ref": ref, "log": lg[-2:] if lg else r.stdout[-500:],
                   "files": {f"head_only_{t}_{hset}.mp4": Path(f"{stem}_main.mp4").read_bytes()}})


# ------------------------------------------------------------------------------------------------ render
@app.function(image=heavy, gpu="L40S", volumes={**RO, "/asm": asm_vol}, cpu=8, memory=32768, timeout=3600,
              scaledown_window=2)
def render_fn(t: str, hset: str, hc: dict, rc: dict, frames=None) -> dict:
    import subprocess

    sys.path[:0] = ["/opt/enara"]
    import head_driver

    head_driver.link_assets()
    m = Meter(f"render {t} {hset} {'dry' if frames else 'full'}", 8, 32, "L40S")
    asm_vol.reload()
    ms = {k: v.replace("{t}", t) for k, v in (rc.get("motion_src") or {}).items()}
    hd = Path(f"/asm/{t}/head_{hset}{ms.get('atag', '')}")
    href = json.loads((hd / "ref.json").read_text())
    out = Path(f"/tmp/out_{t}")
    tag = rc.get("tag", hset)
    msfx = f"_{rc['scene']['tag']}" if rc.get("scene") else ""
    if rc.get("board"):
        rc = {**rc, "board": {k: (v.replace("{t}", t) if isinstance(v, str) else v) for k, v in rc["board"].items()}}
    cfg = {**rc, "teacher": t, "tag": tag, "out": str(out), "motion": ms.get("npz", f"/asm/{t}/motion_{t}{msfx}.npz"),
           "side": ms.get("json", f"/asm/{t}/motion_{t}{msfx}.json"), "flame": str(hd / "flame30.npz"),
           "body": f"/bw/{BODY_ID[t]}/body_lbs.npz", "wav": ms.get("wav", f"/mw/motion/demo/demo_{t}.wav"),
           "head": {**hc, "ref": href["ref"]}, "frames": frames or "all",
           "video_name": f"teacher_{t}_board_{tag}.mp4", "face_name": f"teacher_{t}_face_{tag}.mp4"}
    Path("/tmp/job.json").write_text(json.dumps(cfg))
    p = subprocess.Popen([sys.executable, "/opt/asm/assemble.py", "--cfg", "/tmp/job.json"], cwd="/opt/RGBAvatar",
                         stdout=subprocess.PIPE, stderr=subprocess.STDOUT, text=True, bufsize=1)
    lines = []
    for line in p.stdout:
        lines.append(line)
        if line.startswith("{") or "Error" in line or "Traceback" in line:
            print(f"[{t}] {line.rstrip()[:1500]}", flush=True)
    if p.wait() != 0:
        raise RuntimeError("".join(lines[-80:]))
    logs = [json.loads(x) for x in lines if x.startswith("{")]
    files = {f.name: f.read_bytes() for f in out.iterdir() if f.suffix in (".png", ".mp4")}
    if not frames:
        dst = Path(f"/asm/{t}/out_{tag}")
        dst.mkdir(parents=True, exist_ok=True)
        for n, b in files.items():
            (dst / n).write_bytes(b)
        asm_vol.commit()
    return m.done({"logs": logs, "files": files})


# ------------------------------------------------------------------------------------------------ score
@app.function(image=sync_image, volumes={"/sync": sync_vol}, cpu=8, memory=16384, timeout=3600)
def score_fn(videos: dict, segments: list = None) -> dict:
    """Scores each video, and each [t0, t1] segment of it when segments are given (cut with ffmpeg)."""
    import subprocess
    import tempfile

    sys.path.insert(0, "/opt/sync")
    from syncscore import score

    m = Meter("score", 8, 16)
    out = {}
    with tempfile.TemporaryDirectory() as td:
        jobs = []
        for name, b in videos.items():
            p = Path(td) / name
            p.write_bytes(b)
            jobs.append((name, p))
            for a, z in segments or []:
                q = Path(td) / f"{Path(name).stem}_{a:g}-{z:g}s.mp4"
                subprocess.run(["ffmpeg", "-loglevel", "error", "-y", "-ss", str(a), "-to", str(z), "-i", str(p), "-c:v",
                                "libx264", "-crf", "16", "-c:a", "aac", str(q)], check=True)
                jobs.append((q.name, q))
        for name, p in jobs:
            try:
                r = score(str(p), ckpt="/sync/syncscore/ckpt/syncnet_ar.pt")
            except Exception as e:  # noqa: BLE001
                r = {"error": repr(e)[:300]}
            out[name] = {k: r.get(k) for k in ("conf_at0_seg", "conf_seg", "conf_at0", "confidence", "offset",
                                                "seg_offset_ok", "segments", "frames", "face_frac", "error")}
            print(name, json.dumps(out[name]), flush=True)
    return {"scores": out, **m.done()}


@app.function(image=motion_image, volumes=RO, cpu=1, memory=4096, timeout=600)
def probe_fn() -> dict:
    """What the head volume holds for the packaged heads (read only)."""
    import numpy as np

    out = {}
    for root in ("/hw/final", "/hw/models/v2"):
        p = Path(root)
        if not p.exists():
            out[root] = "missing"
            continue
        for f in sorted(p.rglob("*"))[:200]:
            if f.is_file():
                d = {"bytes": f.stat().st_size}
                if f.suffix == ".npz":
                    z = np.load(f, allow_pickle=True)
                    d["keys"] = {k: list(z[k].shape) for k in z.files}
                out[str(f)] = d
    print(json.dumps(out, indent=1), flush=True)
    return out


@app.function(image=sync_image, volumes={"/asm": asm_vol}, cpu=1, memory=2048, timeout=600)
def read_files(paths: list) -> dict:
    return {p: Path(p).read_bytes() for p in paths if Path(p).exists()}


# ------------------------------------------------------------------------------------------------ plate
QWEN = "Qwen/Qwen-Image"


@app.function(image=plate_image, volumes={"/asm": asm_vol}, cpu=8, memory=16384, timeout=3600)
def plate_fetch() -> dict:
    from huggingface_hub import snapshot_download

    m = Meter("plate_fetch", 8, 16)
    p = snapshot_download(QWEN, allow_patterns=["*.json", "*.safetensors", "*.txt", "tokenizer/*", "*.model"])
    asm_vol.commit()
    size = sum(f.stat().st_size for f in Path(p).rglob("*") if f.is_file())
    return m.done({"path": p, "gb": round(size / 1e9, 1)})


@app.function(image=plate_image, gpu="H100", volumes={"/asm": asm_vol}, cpu=8, memory=65536, timeout=3600,
              scaledown_window=2)
def plate_gen(jobs: list) -> dict:
    """jobs: [{name, prompt, negative, seed, w, h, steps, cfg}] -> PNG bytes (the empty classroom plates)."""
    import io

    import torch
    from diffusers import DiffusionPipeline

    m = Meter("plate_gen", 8, 64)
    GPU_S["H100"] = 0.001097
    m.rate += GPU_S["H100"]
    pipe = DiffusionPipeline.from_pretrained(QWEN, torch_dtype=torch.bfloat16).to("cuda")
    files = {}
    for j in jobs:
        g = torch.Generator("cuda").manual_seed(int(j["seed"]))
        t0 = time.time()
        im = pipe(prompt=j["prompt"], negative_prompt=j.get("negative", " "), width=j["w"], height=j["h"],
                  num_inference_steps=j.get("steps", 40), true_cfg_scale=j.get("cfg", 4.0), generator=g).images[0]
        b = io.BytesIO()
        im.save(b, format="PNG")
        files[f"plate_{j['name']}.png"] = b.getvalue()
        Path("/asm/plates").mkdir(parents=True, exist_ok=True)
        Path(f"/asm/plates/plate_{j['name']}.png").write_bytes(b.getvalue())
        print(f"plate {j['name']} {time.time() - t0:.0f}s", flush=True)
    asm_vol.commit()
    return m.done({"files": files})


# ------------------------------------------------------------------------------------------------ main
@app.local_entrypoint()
def main(stage: str = "dry", arg: str = "f,m2", cfg: str = "avatar-assembly/run.json", out: str = "out"):
    conf = json.loads(Path(cfg).read_text())
    teachers = [x for x in arg.split(",") if x in BODY_ID]
    dst = Path(out)
    dst.mkdir(parents=True, exist_ok=True)
    t0 = time.time()
    res = {"stage": stage, "teachers": {}}
    force = conf.get("force", [])
    if stage in ("dry", "render"):
        # head sets per teacher: conf["teacher_sets"] ({"m2": ["v1", "v2h"]}), else the one head.set
        plan = [(t, hn) for t in teachers for hn in conf.get("teacher_sets", {}).get(t, [conf["head"]["set"]])]
        hcs = {(t, hn): {k: (v.replace("{t}", t) if isinstance(v, str) else v) for k, v in conf["head"]["sets"][hn].items()}
               for t, hn in plan}
        ms = conf["render"].get("motion_src")  # a ready motion (the motion agent's v2): no compose here
        cs = [] if ms else [(t, compose_fn.spawn(t, "compose" in force, conf["render"].get("scene"))) for t in teachers]
        hs = [(t, hn, head_fn.spawn(t, hn, hcs[(t, hn)], "head" in force, ms["wav"].replace("{t}", t) if ms else "",
                                    ms.get("atag", "") if ms else "")) for t, hn in plan]
        for t in teachers:
            res["teachers"].setdefault(t, {})
        for t, c in cs:
            res["teachers"][t]["compose"] = c.get()
        for t, hn, h in hs:
            r = h.get()
            for n, b in r.pop("files", {}).items():
                (dst / n).write_bytes(b)
            res["teachers"][t][f"head_{hn}"] = r
        print(json.dumps(res, indent=1, default=str)[:6000], flush=True)
        calls = []
        for t, hn in plan:
            rc = {**conf["render"], "tag": conf.get("set_tags", {}).get(hn, conf["render"].get("tag", hn))}
            frames = None
            if stage == "dry":
                frames = conf["dry_frames"].get(t) or "picks"
            calls.append((t, hn, render_fn.spawn(t, hn, hcs[(t, hn)], rc, None if frames == "all" else frames)))
        vids = {}
        for t, hn, c in calls:
            r = c.get()
            for n, b in r.pop("files").items():
                (dst / n).write_bytes(b)
                if "_face_" in n and n.endswith(".mp4"):
                    vids[n] = b
            res["teachers"][t][f"render_{hn}"] = r
        if vids:
            res["scores"] = score_fn.remote(vids)
    elif stage == "score":
        tag = conf["render"].get("tag", conf["head"]["set"])
        paths = [f"/asm/{t}/out_{tag}/teacher_{t}_face_{tag}.mp4" for t in teachers]
        res["scores"] = score_fn.remote({Path(k).name: v for k, v in read_files.remote(paths).items()})
    elif stage == "plate":
        res["fetch"] = plate_fetch.remote()
        r = plate_gen.remote(conf["plates"])
        for n, b in r.pop("files").items():
            (dst / n).write_bytes(b)
        res["gen"] = r
    elif stage == "probe":
        res["probe"] = probe_fn.remote()
    elif stage == "facevar":  # face close-up only: several head sets x variants (camera, mouth shift), scored
        sets = conf.get("face_sets") or [conf["head"]["set"]]
        hs = []
        for t in teachers:
            for hn in sets:
                hc = {k: (v.replace("{t}", t) if isinstance(v, str) else v) for k, v in conf["head"]["sets"][hn].items()}
                hs.append((t, hn, hc, head_fn.spawn(t, hn, hc, "head" in force)))
        calls = []
        for t, hn, hc, h in hs:
            res["teachers"].setdefault(t, {})[f"head_{hn}"] = {k: v for k, v in h.get().items() if k != "files"}
            for v in conf.get("face_variants") or [{"name": "base"}]:
                rc = {**conf["render"], **{k: x for k, x in v.items() if k != "name"}, "face_only": True,
                      "tag": f"{hn}_{v['name']}"}
                calls.append((t, f"{hn}_{v['name']}", render_fn.spawn(t, hn, hc, rc, None)))
        vids = {}
        for t, n, c in calls:
            r = c.get()
            for fn, b in r.pop("files").items():
                if fn.endswith(".mp4"):
                    vids[fn] = b
            res["teachers"][t][n] = {k: r[k] for k in ("s", "usd")}
        res["scores"] = score_fn.remote(vids, conf.get("diag_segments", []))
    elif stage == "diag":  # where does lip sync drop: head-only render of the same track vs composite, by segment
        tag = conf["render"].get("tag", conf["head"]["set"])
        hset = conf["head"]["set"]
        paths = []
        for t in teachers:
            paths += [f"/asm/{t}/head_{hset}/head_only.mp4", f"/asm/{t}/out_{tag}/teacher_{t}_face_{tag}.mp4"]
        got = read_files.remote(paths)
        vids = {}
        for k, v in got.items():
            t = k.split("/")[2]
            vids[f"{t}_{Path(k).stem}.mp4"] = v
        res["scores"] = score_fn.remote(vids, conf.get("diag_segments", []))
    else:
        raise SystemExit(f"unknown stage {stage}")
    res["wall_s"] = round(time.time() - t0, 1)
    usd = 0.0

    def walk(x):
        nonlocal usd
        if isinstance(x, dict):
            if "usd" in x and isinstance(x["usd"], (int, float)):
                usd += x["usd"]
            for v in x.values():
                walk(v)
    walk(res)
    res["est_usd_list_prices"] = round(usd, 3)
    (dst / f"{stage}.json").write_text(json.dumps(res, indent=1, default=str, ensure_ascii=False))
    print(json.dumps(res, indent=1, default=str, ensure_ascii=False)[:30000])
