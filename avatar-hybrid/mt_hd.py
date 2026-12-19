"""HD head-and-shoulders teacher (claude/lms-avatar-hd, 7 Dec owner): the listen clip composed again at 1920x1080 from
the same source with a temporally stable matte, cut to the head canvas (HD_W x HD_H), and its MuseTalk materials.

Nothing in production changes: the clip goes to a NEW folder on avatar-hybrid-work (/work/livebody/hd) and the
materials to a NEW folder on avatar-light-musetalk (/mat_hd). modal_live.py uses them only with framing "head" and
AV_MT_HD=1 (the 8-clip set and /mat stay as they are for half_body).

modal run avatar-hybrid/mt_hd.py::main --mode dump|compose|prep --out DIR
  dump     source clip + start frame + the raw per-frame BiRefNet matte (for the matte study), the 720p live clip
  compose  the HD listen clip (stable matte) -> /work/livebody/hd/g_listen.mp4 (+ start, meta), copy back for checks
  prep     MuseTalk materials of the HD clip (CPU) -> avatar-light-musetalk /mat_hd/lib.npz, debug still
No secret is read or printed.
"""
import json
import math
import os
import sys
import time
from pathlib import Path

import modal

HERE = Path(__file__).resolve().parent
app = modal.App(os.environ.get("MT_HD_APP", "avatar-mt-hd-prep"))
work = modal.Volume.from_name("avatar-hybrid-work")
mtv = modal.Volume.from_name("avatar-light-musetalk")

SRC_CLIP = "/work/avbody3/clips/g_listen.mp4"  # lbprep "default": the 1280x1088 window clips at 25 fps
SRC_START = "/work/avbody3/start.png"
LIVE720 = "/work/livebody/default/g_listen.mp4"
OUT = "/work/livebody/hd"
# The head canvas: rows 0..HD_H and HD_W columns around the head of the 1920x1080 compose. The 720p head window
# (HEAD_CX 788, HEAD_H 440 of 1280x720) is x1.5 here: centre 1182, 660 tall; HD_W = 2 x 660 so any panel aspect
# up to 2.0 fits (head_box clamps the aspect to 0.5..2.0).
HD_W, HD_H, HD_X0 = 1320, 660, 1182 - 660


def set_dirs(scale):
    """(clip dir, materials dir) of the HD head set at `scale` x the 720p head window: 1.5 = the 1080p canvas as
    composed (/work/livebody/hd, /mat_hd); 1.25 = the same canvas scaled by 1.25/1.5 (1100x550: hd125, mat_hd125)."""
    s = round(float(scale), 3)
    return (OUT, "/mtw/mat_hd") if s == 1.5 else (f"{OUT}{int(round(s * 100))}", f"/mtw/mat_hd{int(round(s * 100))}")

gpu_img = (
    modal.Image.debian_slim(python_version="3.11")
    .apt_install("ffmpeg", "libgl1", "libglib2.0-0")
    .pip_install("torch==2.8.0", "torchvision==0.23.0", "transformers==4.57.1", "huggingface_hub==0.35.3",
                 "hf_transfer==0.1.9", "safetensors==0.6.2", "Pillow==11.3.0", "numpy==2.2.6", "timm==1.0.20",
                 "kornia==0.8.1", "einops==0.8.1", "opencv-python-headless==4.12.0.88", "scipy==1.16.2")
    .env({"HF_HOME": "/work/hf", "HF_HUB_ENABLE_HF_TRANSFER": "1", "PYTHONUNBUFFERED": "1"})
    .add_local_file(str(HERE / "hyb" / "hdmatte.py"), "/root/hyb/hdmatte.py")
    .add_local_file(str(HERE / "inputs" / "avbody_start_v2_plate.json"), "/root/plate.json")
)
MUSETALK_REV = "c7513c27150a86d8c11222a5058940269fd06196"
cpu_img = (  # the light test's prep image (mtlight.py), pins unchanged
    modal.Image.debian_slim(python_version="3.11")
    .apt_install("git", "ffmpeg", "libgl1", "libglib2.0-0")
    .pip_install("torch==2.4.1", "torchvision==0.19.1", index_url="https://download.pytorch.org/whl/cu121")
    .pip_install("diffusers==0.30.2", "transformers==4.39.2", "accelerate==0.28.0", "huggingface_hub==0.30.2",
                 "numpy==1.26.4", "opencv-python-headless==4.10.0.84", "librosa==0.11.0", "soundfile==0.12.1",
                 "einops==0.8.1", "omegaconf==2.3.0", "mediapipe==0.10.15", "scipy==1.13.1", "Pillow==10.4.0")
    .run_commands(f"git clone -q https://github.com/TMElyralab/MuseTalk /opt/MuseTalk && cd /opt/MuseTalk && "
                  f"git checkout -q {MUSETALK_REV}")
    .env({"PYTHONUNBUFFERED": "1", "TOKENIZERS_PARALLELISM": "false"})
    .add_local_file(str(HERE / "hyb" / "lips.py"), "/root/hyb/lips.py")
)


def _read(path):
    import subprocess

    import numpy as np
    pr = subprocess.run(["ffprobe", "-v", "error", "-select_streams", "v:0", "-show_entries", "stream=width,height",
                         "-of", "csv=p=0", str(path)], capture_output=True, text=True, check=True)
    w, h = map(int, pr.stdout.strip().split(",")[:2])
    raw = subprocess.run(["ffmpeg", "-v", "error", "-i", str(path), "-f", "rawvideo", "-pix_fmt", "rgb24", "-"],
                         capture_output=True, check=True).stdout
    return np.frombuffer(raw, np.uint8).reshape(-1, h, w, 3)


def _matte(frames):
    sys.path.insert(0, "/root/hyb")
    import hdmatte
    return hdmatte.Matter()(frames, batch=8)


@app.function(image=gpu_img, gpu="L4", cpu=4, memory=32768, timeout=1200, volumes={"/work": work})
def dump() -> dict:
    import io

    import numpy as np
    t = time.time()
    out = {"ls": {}}
    for d in ("/work/avbody3", "/work/avbody3/clips", "/work/avbody2", "/work/livebody/default"):
        try:
            out["ls"][d] = sorted(p.name for p in Path(d).iterdir())[:60]
        except Exception as e:  # noqa: BLE001
            out["ls"][d] = repr(e)
    fr = _read(SRC_CLIP)
    out["src_shape"] = list(fr.shape)
    a = _matte(fr)
    b = io.BytesIO()
    np.savez_compressed(b, alpha=a)
    out["matte_s"] = round(time.time() - t, 1)
    files = {"src_g_listen.mp4": Path(SRC_CLIP).read_bytes(), "src_start.png": Path(SRC_START).read_bytes(),
             "live720_g_listen.mp4": Path(LIVE720).read_bytes(), "alpha.npz": b.getvalue()}
    st = Path("/work/livebody/default/start720.png")
    if st.exists():
        files["live720_start.png"] = st.read_bytes()
    return {"info": out, "files": files}


@app.function(image=gpu_img, gpu="L4", cpu=8, memory=49152, timeout=1800, volumes={"/work": work})
def compose(params: dict) -> dict:
    """The HD listen clip with the stable matte (hyb/hdmatte.py), cut to the head canvas, saved to OUT."""
    import subprocess

    import numpy as np
    from PIL import Image
    sys.path.insert(0, "/root/hyb")
    import hdmatte
    t = time.time()
    plate = json.loads(Path("/root/plate.json").read_text())
    fr = _read(SRC_CLIP)
    st = np.asarray(Image.open(SRC_START).convert("RGB"))[None]
    m = hdmatte.Matter()
    a = m(fr, batch=8)
    a0 = m(st, batch=1)
    t_m = time.time() - t
    res, info = hdmatte.compose_clip(fr, a, plate, params)
    s0, _ = hdmatte.compose_clip(st, a0, plate, {**params, "still": True})
    cut = lambda x: x[..., :HD_H, HD_X0:HD_X0 + HD_W, :]  # noqa: E731
    Path(OUT).mkdir(parents=True, exist_ok=True)
    tmp = Path("/tmp/g_listen.mp4")
    subprocess.run(["ffmpeg", "-v", "error", "-y", "-f", "rawvideo", "-pix_fmt", "rgb24", "-s", f"{HD_W}x{HD_H}",
                    "-r", "25", "-i", "-", "-c:v", "libx264", "-crf", "8", "-preset", "medium", "-pix_fmt", "yuv444p",
                    str(tmp)], input=np.ascontiguousarray(cut(res)).tobytes(), check=True)
    files = {"hd_g_listen.mp4": tmp.read_bytes()}
    if not params.get("dry"):
        (Path(OUT) / "g_listen.mp4").write_bytes(tmp.read_bytes())
        Image.fromarray(cut(s0[0])).save(Path(OUT) / "start.png")
        meta = {"w": HD_W, "h": HD_H, "x0_1080": HD_X0, "y0_1080": 0, "frames": int(len(res)), "src": SRC_CLIP,
                "params": params, "made": time.strftime("%Y-%m-%d %H:%M:%S UTC", time.gmtime()), **info}
        (Path(OUT) / "meta.json").write_text(json.dumps(meta))
        work.commit()
    # a full-frame 720p version of the same compose (the old framing's pixels) for the A/B shimmer check
    import cv2
    r720 = np.stack([cv2.resize(x, (1280, 720), interpolation=cv2.INTER_AREA) for x in res])
    tmp2 = Path("/tmp/new720.mp4")
    subprocess.run(["ffmpeg", "-v", "error", "-y", "-f", "rawvideo", "-pix_fmt", "rgb24", "-s", "1280x720", "-r", "25",
                    "-i", "-", "-c:v", "libx264", "-crf", "8", "-preset", "medium", "-pix_fmt", "yuv444p", str(tmp2)],
                   input=r720.tobytes(), check=True)
    files["new720_g_listen.mp4"] = tmp2.read_bytes()
    return {"info": {**info, "matte_s": round(t_m, 1), "total_s": round(time.time() - t, 1), "frames": int(len(res)),
                     "saved": not params.get("dry")}, "files": files}


BROW_UP = [[70, 63, 105, 66, 107], [336, 296, 334, 293, 300]]
BROW_LO = [[46, 53, 52, 65, 55], [276, 283, 282, 295, 285]]
LID = [[159, 158, 160], [386, 385, 387]]


@app.function(image=cpu_img, cpu=4.0, memory=8192, timeout=900, volumes={"/work": work})
def rescale(scale: float) -> dict:
    """7 Dec owner (5:30 PM): the HD clip at a smaller head window (scale x the 720p window, e.g. 1.25): the 1.5 canvas
    resized by scale/1.5 (area filter), same compose, saved beside it with its own meta."""
    import subprocess

    import cv2
    import numpy as np
    from PIL import Image
    work.reload()
    d, _ = set_dirs(scale)
    k = float(scale) / 1.5
    fr = _read(f"{OUT}/g_listen.mp4")
    n, H, W = fr.shape[:3]
    w2, h2 = int(round(W * k / 2)) * 2, int(round(H * k / 2)) * 2
    r = np.stack([cv2.resize(x, (w2, h2), interpolation=cv2.INTER_AREA) for x in fr])
    Path(d).mkdir(parents=True, exist_ok=True)
    subprocess.run(["ffmpeg", "-v", "error", "-y", "-f", "rawvideo", "-pix_fmt", "rgb24", "-s", f"{w2}x{h2}", "-r", "25",
                    "-i", "-", "-c:v", "libx264", "-crf", "8", "-preset", "medium", "-pix_fmt", "yuv444p",
                    f"{d}/g_listen.mp4"], input=r.tobytes(), check=True)
    st = np.asarray(Image.open(f"{OUT}/start.png").convert("RGB"))
    Image.fromarray(cv2.resize(st, (w2, h2), interpolation=cv2.INTER_AREA)).save(f"{d}/start.png")
    meta = json.loads(Path(OUT, "meta.json").read_text())
    meta.update(w=w2, h=h2, scale=float(scale), from_dir=OUT, head_cx=int(round((1182 - meta["x0_1080"]) * k / 2)) * 2,
                head_h=int(round(440 * float(scale) / 2)) * 2,
                made=time.strftime("%Y-%m-%d %H:%M:%S UTC", time.gmtime()))
    Path(d, "meta.json").write_text(json.dumps(meta))
    work.commit()
    return {"info": {"dir": d, "size": [w2, h2], "frames": n, "head_cx": meta["head_cx"], "head_h": meta["head_h"]}}


CHAIN_SRC = "/work/genfoot/full/listen"  # generated listening clips: 544x704 crop (x 518, y 0) of the start frame, 16 fps
CHAIN_CROP = (518, 0, 544, 704)


def _chain_dir(scale, set_="chain"):
    return f"{OUT}{set_}{int(round(float(scale) * 100))}"


@app.function(image=gpu_img, gpu="L4", cpu=8, memory=49152, timeout=1500, volumes={"/work": work})
def chain_one(nm: str, params: dict) -> dict:
    """claude/lms-avatar-mt-finetune, plan step 2 (owner GO 7 Dec): ONE generated listening clip -> the HD chain set.
    16 -> 25 fps (motion-compensated), pasted back into the compose source frame at its crop (edges feathered 24 px
    into the source's own still pixels), the same stable-matte compose as the HD listen clip, cut to the head canvas
    and scaled to the x1.25 set (1100x550) -> /work/livebody/hdchain125/<name>.mp4 (+ .json). Kept if already there."""
    import subprocess

    import cv2
    import numpy as np
    from PIL import Image
    sys.path.insert(0, "/root/hyb")
    import hdmatte
    t = time.time()
    work.reload()
    scale = float(params.get("scale", 1.25))
    d = _chain_dir(scale, params.get("set", "chain"))
    if Path(d, f"{nm}.json").exists() and Path(d, f"{nm}.mp4").exists():
        return {**json.loads(Path(d, f"{nm}.json").read_text()), "reused": True}
    Path(d).mkdir(parents=True, exist_ok=True)
    rd = (params.get("reuse") or {}).get(nm)  # a clip already composed in another set: copied, not composed again
    if rd and Path(rd, f"{nm}.json").exists():
        import shutil
        for ext in ("mp4", "json"):
            shutil.copyfile(Path(rd, f"{nm}.{ext}"), Path(d, f"{nm}.{ext}"))
        work.commit()
        return {**json.loads(Path(d, f"{nm}.json").read_text()), "copied_from": rd}
    plate = json.loads(Path("/root/plate.json").read_text())
    base = np.asarray(Image.open(params.get("start", SRC_START)).convert("RGB"))
    x0, y0, cw, ch = CHAIN_CROP
    fe = 24
    wm = np.ones((ch, cw), np.float32)
    ramp = np.clip((np.arange(cw) + 0.5) / fe, 0, 1)
    wm *= np.minimum(ramp, ramp[::-1])[None, :]
    wm *= np.clip((ch - np.arange(ch) - 0.5) / fe, 0, 1)[:, None]  # top edge is the frame's own edge: no feather
    k = scale / 1.5
    w2, h2 = int(round(HD_W * k / 2)) * 2, int(round(HD_H * k / 2)) * 2
    r = subprocess.run(["ffmpeg", "-v", "error", "-i", f"{params.get('src', CHAIN_SRC)}/{nm}.mp4", "-vf",
                        "minterpolate=fps=25:mi_mode=mci:mc_mode=aobmc:me_mode=bidir:vsbmc=1",
                        "-f", "rawvideo", "-pix_fmt", "rgb24", "-"], capture_output=True, check=True)
    cl = np.frombuffer(r.stdout, np.uint8).reshape(-1, ch, cw, 3)
    fr = np.repeat(base[None], len(cl), 0)
    reg = fr[:, y0:y0 + ch, x0:x0 + cw].astype(np.float32)
    fr[:, y0:y0 + ch, x0:x0 + cw] = (reg * (1 - wm[None, :, :, None]) + cl.astype(np.float32) * wm[None, :, :, None]).round().astype(np.uint8)
    del reg
    a = hdmatte.Matter()(fr, batch=8)
    t_m = time.time() - t
    res, ci = hdmatte.compose_clip(fr, a, plate, params.get("compose", {}))
    cut = res[:, :HD_H, HD_X0:HD_X0 + HD_W]
    sm = np.stack([cv2.resize(x, (w2, h2), interpolation=cv2.INTER_AREA) for x in cut])
    subprocess.run(["ffmpeg", "-v", "error", "-y", "-f", "rawvideo", "-pix_fmt", "rgb24", "-s", f"{w2}x{h2}", "-r", "25",
                    "-i", "-", "-c:v", "libx264", "-crf", "8", "-preset", "medium", "-pix_fmt", "yuv444p",
                    f"{d}/{nm}.mp4"], input=np.ascontiguousarray(sm).tobytes(), check=True)
    info = {"name": nm, "frames_25": int(len(sm)), "w": w2, "h": h2,
            "end_vs_start_mad": round(float(np.abs(sm[0].astype(np.float32) - sm[-1].astype(np.float32)).mean()), 2),
            "matte_s": round(t_m, 1), "total_s": round(time.time() - t, 1), **ci}
    Path(d, f"{nm}.json").write_text(json.dumps(info))
    work.commit()
    print("MT_HD_CHAIN " + json.dumps(info), flush=True)
    return info


@app.function(image=cpu_img, cpu=1, memory=2048, timeout=300, volumes={"/work": work})
def chain_meta(params: dict, infos: list) -> dict:
    import subprocess
    work.reload()
    scale = float(params.get("scale", 1.25))
    d = _chain_dir(scale, params.get("set", "chain"))
    names = [i["name"] for i in infos if i.get("frames_25")]
    hm = json.loads(Path(set_dirs(scale)[0], "meta.json").read_text())
    meta = {"w": infos[0]["w"], "h": infos[0]["h"], "x0_1080": HD_X0, "head_cx": hm["head_cx"], "head_h": hm["head_h"],
            "scale": scale, "chain": True, "names": names, "lens": [i["frames_25"] for i in infos if i.get("frames_25")],
            "src": params.get("src", CHAIN_SRC), "roles": params.get("roles"), "compose": params.get("compose", {}), "made": time.strftime("%Y-%m-%d %H:%M:%S UTC", time.gmtime())}
    Path(d, "meta.json").write_text(json.dumps(meta))
    work.commit()
    first = subprocess.run(["ffmpeg", "-v", "error", "-i", f"{d}/{names[0]}.mp4", "-frames:v", "1", "-f", "image2pipe",
                            "-vcodec", "png", "-"], capture_output=True).stdout
    return {"info": {"dir": d, "names": names, "lens": meta["lens"], "clips": infos},
            "files": {"chain_first.png": first, **{f"chain_{n}.mp4": Path(d, f"{n}.mp4").read_bytes() for n in names[:4]}}}


@app.function(image=cpu_img, cpu=8.0, memory=16384, timeout=1500, volumes={"/work": work})
def stab_set(params: dict) -> dict:
    """8 Dec owner ("small head jerks in clusters"): each clip of a set gets its head's high-frequency translation
    taken out. Per frame, the head region's shift against the clip's start (phase correlation, sub-pixel), low-passed
    (Gaussian, sigma frames, mirrored ends); the whole frame is moved by (low-passed - raw), clamped to max_px, so the
    slow motion (nods, turns) stays and the jerks go; the whole frame moves, so nothing slides against the head.
    <set>125 -> <set>st125 (clips + meta; the materials are made again by chainprep)."""
    import shutil
    import subprocess

    import cv2
    import numpy as np
    from scipy.ndimage import gaussian_filter1d
    work.reload()
    src = f"{OUT}{params['set']}125"
    dst = f"{OUT}{params.get('dst_set') or params['set'] + 'st'}125"
    Path(dst).mkdir(parents=True, exist_ok=True)
    meta = json.loads(Path(src, "meta.json").read_text())
    if "names" not in meta:  # a one-clip set in today's layout (hdcalm125: g_listen.mp4, ping-pong)
        meta["names"], meta["lens"] = ["g_listen"], [int(meta.get("frames") or 0)]
    if params.get("names"):  # a subset of the set's clips
        ln = dict(zip(meta["names"], meta["lens"]))
        meta["names"], meta["lens"] = list(params["names"]), [ln[n_] for n_ in params["names"]]
    hm = None
    if params.get("mask"):  # 8 Dec: only the head moves (feathered ellipse cx, cy, ax, ay, sigma): the outline of the
        mx_, my_, ax_, ay_, sg_ = [float(v) for v in params["mask"]]  # shoulders stays as it was (whole-frame shifts
        hm = np.zeros((int(meta["h"]), int(meta["w"])), np.float32)  # made it shimmer: 2.0-2.5 vs 0.8)
        cv2.ellipse(hm, (int(mx_), int(my_)), (int(ax_), int(ay_)), 0, 0, 360, 1, -1)
        hm = cv2.GaussianBlur(hm, (0, 0), sg_)[..., None]
    sg, mx = float(params.get("sigma", 2.5)), float(params.get("max_px", 3.0))
    cx, hh = int(meta["head_cx"]), int(meta["head_h"])
    info = {}
    for nm in meta["names"]:
        fr = _read(f"{src}/{nm}.mp4")
        n, H, W = fr.shape[:3]
        x0, x1, y0, y1 = max(0, cx - 120), min(W, cx + 120), int(hh * 0.08), int(hh * 0.6)
        g = fr[:, y0:y1, x0:x1].astype(np.float32).mean(-1)
        if params.get("lock"):  # 8 Dec owner ("the head still sways"): the head LOCKED to the start pose. Shift of the
            # hair / forehead band (above the eyes: the blink does not pull the estimate) against the first frame,
            # sub-pixel; the head is moved back by all of it (only a very slow drift under drift_px is left: breathing)
            ly0, ly1 = int(hh * 0.05), int(hh * 0.30)
            gl = fr[:, ly0:ly1, x0:x1].astype(np.float32).mean(-1)
            wl = cv2.createHanningWindow((x1 - x0, ly1 - ly0), cv2.CV_32F)
            sh = np.zeros((n, 2))
            for k in range(1, n):
                v = np.array(cv2.phaseCorrelate(gl[0], gl[k], wl)[0])
                sh[k] = v if np.hypot(*v) < 10 else sh[k - 1]
            dr = float(params.get("drift_px", 0.0))
            slow = np.stack([gaussian_filter1d(sh[:, k], 25.0, mode="wrap") for k in range(2)], 1)
            keep = np.clip(slow - slow.mean(0), -dr, dr) if dr > 0 else 0.0
            cor = np.clip(keep - sh, -10, 10)
            out = np.empty_like(fr)
            for k in range(n):
                M = np.float32([[1, 0, cor[k, 0]], [0, 1, cor[k, 1]]])
                out[k] = cv2.warpAffine(fr[k], M, (W, H), flags=cv2.INTER_LINEAR, borderMode=cv2.BORDER_REPLICATE)
                if hm is not None:
                    out[k] = (out[k].astype(np.float32) * hm + fr[k].astype(np.float32) * (1 - hm)).round().astype(np.uint8)
            go = out[:, ly0:ly1, x0:x1].astype(np.float32).mean(-1)
            after = np.array([cv2.phaseCorrelate(go[0], x, wl)[0] for x in go])
            subprocess.run(["ffmpeg", "-v", "error", "-y", "-f", "rawvideo", "-pix_fmt", "rgb24", "-s", f"{W}x{H}", "-r", "25",
                            "-i", "-", "-c:v", "libx264", "-crf", "8", "-preset", "medium", "-pix_fmt", "yuv444p",
                            f"{dst}/{nm}.mp4"], input=np.ascontiguousarray(out).tobytes(), check=True)
            stb, sta = np.abs(np.diff(sh, axis=0)).max(1), np.abs(np.diff(after, axis=0)).max(1)
            info[nm] = {"range_before_px": [round(float(np.ptp(sh[:, k])), 2) for k in range(2)],
                        "range_after_px": [round(float(np.ptp(after[:, k])), 2) for k in range(2)],
                        "steps_over_0.6_before": int((stb > 0.6).sum()), "steps_over_0.6_after": int((sta > 0.6).sum()),
                        "corr_max_px": round(float(np.abs(cor).max()), 2)}
            print("MT_HD_STAB " + json.dumps({nm: info[nm]}), flush=True)
            continue
        win = cv2.createHanningWindow((x1 - x0, y1 - y0), cv2.CV_32F)
        # frame-to-frame steps (small shifts: phase correlation is reliable there; a step over 4 px is a failed match,
        # taken as 0), summed into the head's path from the start pose
        stp = np.array([cv2.phaseCorrelate(g[k - 1], g[k], win)[0] for k in range(1, n)])
        stp[np.hypot(stp[:, 0], stp[:, 1]) > 4.0] = 0.0
        sh = np.concatenate([[[0.0, 0.0]], np.cumsum(stp, 0)])
        sm = np.stack([gaussian_filter1d(sh[:, k], sg, mode="mirror") for k in range(2)], 1)
        cor = np.clip(sm - sh, -mx, mx)
        ramp = np.minimum(1.0, np.minimum(np.arange(n), np.arange(n)[::-1]) / 4.0)[:, None]
        cor = cor * ramp  # first and last frames stay the start pose (the clips still chain)
        out = np.empty_like(fr)
        for k in range(n):
            M = np.float32([[1, 0, cor[k, 0]], [0, 1, cor[k, 1]]])
            out[k] = cv2.warpAffine(fr[k], M, (W, H), flags=cv2.INTER_LINEAR, borderMode=cv2.BORDER_REPLICATE)
            if hm is not None:
                out[k] = (out[k].astype(np.float32) * hm + fr[k].astype(np.float32) * (1 - hm)).round().astype(np.uint8)
        subprocess.run(["ffmpeg", "-v", "error", "-y", "-f", "rawvideo", "-pix_fmt", "rgb24", "-s", f"{W}x{H}", "-r", "25",
                        "-i", "-", "-c:v", "libx264", "-crf", "8", "-preset", "medium", "-pix_fmt", "yuv444p",
                        f"{dst}/{nm}.mp4"], input=np.ascontiguousarray(out).tobytes(), check=True)
        st = np.abs(np.diff(sh, axis=0)).max(1)
        st2 = np.abs(np.diff(sh + cor, axis=0)).max(1)
        info[nm] = {"steps_over_0.6_before": int((st > 0.6).sum()), "steps_over_0.6_after": int((st2 > 0.6).sum()),
                    "step_max_before": round(float(st.max()), 2), "step_max_after": round(float(st2.max()), 2),
                    "range_before": [round(float(np.ptp(sh[:, k])), 2) for k in range(2)],
                    "range_after": [round(float(np.ptp((sh + cor)[:, k])), 2) for k in range(2)],
                    "corr_max_px": round(float(np.abs(cor).max()), 2)}
        if Path(src, f"{nm}.json").exists():
            shutil.copyfile(Path(src, f"{nm}.json"), Path(dst, f"{nm}.json"))
        print("MT_HD_STAB " + json.dumps({nm: info[nm]}), flush=True)
    meta.update(stab={"sigma": sg, "max_px": mx, "from": src, "mask": params.get("mask"), "clips": info}, chain=True)
    meta.pop("pieces", None)
    Path(dst, "meta.json").write_text(json.dumps(meta))
    work.commit()
    return {"info": info}


@app.function(image=cpu_img, cpu=4.0, memory=8192, timeout=900, volumes={"/work": work})
def build_still(params: dict) -> dict:
    """8 Dec owner (calmlive): the still base. Frame 0 of the calm clip (the start pose) for everything; the clip's own
    blink (frames b0..b1) only in a feathered eye region, each frame aligned to frame 0 (phase correlation of the eye
    band) and ramped in / out over 3 frames. -> /work/livebody/hdcalmlive125/still.mp4 (1 + blink frames) + meta
    (names ["still"], blink [1, n-1]). All head motion is made live (hyb/livemotion.py)."""
    import subprocess

    import cv2
    import numpy as np
    work.reload()
    src = params.get("src", f"{OUT}calm125")
    dst = f"{OUT}{params.get('set', 'calmlive')}125"
    Path(dst).mkdir(parents=True, exist_ok=True)
    F = _read(f"{src}/g_listen.mp4")
    n, H, W = F.shape[:3]
    b0, b1 = [int(v) for v in params.get("blink", [47, 57])]
    x0, y0, x1, y1 = [int(v) for v in params.get("eyes", [455, 160, 645, 235])]
    g = F.astype(np.float32).mean(-1)
    w = cv2.createHanningWindow((x1 - x0, y1 - y0), cv2.CV_32F)
    em = np.zeros((H, W), np.float32)
    cv2.ellipse(em, ((x0 + x1) // 2, (y0 + y1) // 2), ((x1 - x0) // 2 - 6, (y1 - y0) // 2 - 4), 0, 0, 360, 1, -1)
    em = cv2.GaussianBlur(em, (0, 0), 6)[..., None]
    lib, seg = [F[0]], list(range(b0, b1 + 1))
    for j, k in enumerate(seg):
        sh = cv2.phaseCorrelate(g[0, y0:y1, x0:x1], g[k, y0:y1, x0:x1], w)[0]
        a = cv2.warpAffine(F[k], np.float32([[1, 0, -sh[0]], [0, 1, -sh[1]]]), (W, H), flags=cv2.INTER_LINEAR,
                           borderMode=cv2.BORDER_REPLICATE)
        r = min(1.0, (j + 1) / 3, (len(seg) - j) / 3)
        lib.append((a.astype(np.float32) * em * r + F[0].astype(np.float32) * (1 - em * r)).round().astype(np.uint8))
    lib = np.stack(lib)
    subprocess.run(["ffmpeg", "-v", "error", "-y", "-f", "rawvideo", "-pix_fmt", "rgb24", "-s", f"{W}x{H}", "-r", "25",
                    "-i", "-", "-c:v", "libx264", "-crf", "8", "-preset", "medium", "-pix_fmt", "yuv444p",
                    f"{dst}/still.mp4"], input=np.ascontiguousarray(lib).tobytes(), check=True)
    hm = json.loads(Path(src, "meta.json").read_text())
    meta = {k: hm[k] for k in ("w", "h", "x0_1080", "head_cx", "head_h", "scale") if k in hm}
    meta.update(names=["still"], lens=[int(len(lib))], chain=True, blink=[1, int(len(lib)) - 1], src=f"{src}/g_listen.mp4",
                blink_frames=[b0, b1], eyes=[x0, y0, x1, y1],
                made=time.strftime("%Y-%m-%d %H:%M:%S UTC", time.gmtime()))
    Path(dst, "meta.json").write_text(json.dumps(meta))
    work.commit()
    print("MT_HD_STILL " + json.dumps(meta), flush=True)
    ok, png = cv2.imencode(".png", np.concatenate([lib[0], lib[len(lib) // 2]], 1)[..., ::-1])
    return {"info": meta, "files": {"still_blink.png": png.tobytes(), "still.mp4": Path(dst, "still.mp4").read_bytes()}}


@app.function(image=cpu_img, cpu=8.0, memory=16384, timeout=1500, volumes={"/mtw": mtv, "/work": work})
def prep(scale: float = 1.5, chain=False) -> dict:
    """CPU only: the light test's prep (mtlight.prep) on the HD listen clip: MediaPipe face track, MuseTalk's mouth box,
    its blend mask (face parsing, 'jaw' mode), the paste region, eyebrow geometry -> /mtw/mat_hd/lib.npz."""
    import cv2
    import numpy as np
    t0 = time.time()
    work.reload()
    os.chdir("/opt/MuseTalk")
    if not os.path.exists("models"):
        os.symlink("/mtw/musetalk/models", "models")
    sys.path[:0] = ["/opt/MuseTalk", "/root/hyb"]
    import lips
    lips.MODELS = "/mtw/musetalk/models"
    from musetalk.utils.blending import get_image_prepare_material
    from musetalk.utils.face_parsing import FaceParsing
    import torch
    torch.set_num_threads(8)
    fp = FaceParsing(left_cheek_width=90, right_cheek_width=90)
    cdir, mdir = set_dirs(scale)
    if chain:  # the random-chain set: every clip of its meta, one lib.npz with lens per clip
        set_ = chain if isinstance(chain, str) else "chain"  # the set's name: chain | motion | ...
        cdir, mdir = f"{OUT}{set_}{int(round(scale * 100))}", f"/mtw/mat_hd{set_}{int(round(scale * 100))}"
        cm = json.loads(Path(cdir, "meta.json").read_text())
        parts = [_read(f"{cdir}/{nm}.mp4")[:ln] for nm, ln in zip(cm["names"], cm["lens"])]
        lens_ = [len(p_) for p_ in parts]
        fr = np.concatenate(parts)
        del parts
    else:
        fr = _read(f"{cdir}/g_listen.mp4")
        lens_ = [len(fr)]
    n, H, W = fr.shape[:3]
    lms = []
    for o_, ln_ in zip(np.concatenate([[0], np.cumsum(lens_)[:-1]]), lens_):
        ft = lips.FaceTrack()  # a fresh track per clip
        lms += [ft.landmarks(f) for f in fr[o_:o_ + ln_]]
    ok = np.array([lm is not None for lm in lms])
    if not ok.any():
        return {"error": "no face in the HD clip"}
    boxes = np.array([lips.musetalk_box(lm) if lm is not None else np.full(4, np.nan) for lm in lms])
    yaw = np.array([((lm[1, 0] - lm[234, 0]) / max(lm[454, 0] - lm[234, 0], 1e-3) - 0.5) * 2 if lm is not None
                    else np.nan for lm in lms])
    med = np.median(boxes[ok], 0)
    mw, mh = med[2] - med[0], med[3] - med[1]
    for i in range(n):
        if ok[i]:
            w_, h_ = boxes[i, 2] - boxes[i, 0], boxes[i, 3] - boxes[i, 1]
            if not (0.6 * mw < w_ < 1.6 * mw and 0.6 * mh < h_ < 1.6 * mh):
                ok[i] = False
    geo = np.full((n, 13), np.nan)
    for i in range(n):
        if ok[i]:
            lm = lms[i]
            geo[i, :4] = boxes[i]
            for s in range(2):
                pts = lm[BROW_UP[s] + BROW_LO[s]]
                geo[i, 4 + 4 * s:8 + 4 * s] = [pts[:, 0].mean(), pts[:, 1].mean(), pts[:, 0].max() - pts[:, 0].min(),
                                               lm[LID[s], 1].mean()]
            geo[i, 12] = np.linalg.norm(lm[[33, 133]].mean(0) - lm[[362, 263]].mean(0))
    for c in range(13):
        v = geo[:, c]
        m = ~np.isnan(v)
        geo[:, c] = np.interp(np.arange(n), np.nonzero(m)[0], v[m])
        pad = np.pad(geo[:, c], 2, mode="edge")
        geo[:, c] = np.convolve(pad, np.ones(5) / 5, mode="valid")
    al = lips.mouth_alpha(ok, yaw)
    rows = []
    for i in range(n):
        f = fr[i][..., ::-1].copy()
        x1, y1, x2, y2 = [int(round(v)) for v in geo[i, :4]]
        x1, y1, x2, y2 = max(0, x1), max(0, y1), min(W, x2), min(H, y2)
        mask, cbox = get_image_prepare_material(f, [x1, y1, x2, y2], fp=fp, mode="jaw")
        rows.append({"box": (x1, y1, x2, y2), "cbox": tuple(int(v) for v in cbox), "mask": mask, "alpha": float(al[i]),
                     "ok": bool(ok[i]), "yaw": float(np.nan_to_num(yaw[i])), "brow": geo[i, 4:12].reshape(2, 4).copy(),
                     "iod": float(geo[i, 12])})
    side = max(max(r["cbox"][2] - r["cbox"][0], r["cbox"][3] - r["cbox"][1]) for r in rows)
    RS = int(math.ceil(side / 16) * 16)
    reg = np.zeros((n, 2), np.int32)
    mreg = np.zeros((n, RS, RS), np.uint8)
    for k, r in enumerate(rows):
        xs, ys, xe, ye = r["cbox"]
        rx = int(min(max((xs + xe) / 2 - RS / 2, 0), W - RS)) // 2 * 2
        ry = int(min(max((ys + ye) / 2 - RS / 2, 0), H - RS)) // 2 * 2
        reg[k] = (rx, ry)
        mk = r["mask"]
        ax0, ay0 = max(xs, rx), max(ys, ry)
        ax1, ay1 = min(xe, rx + RS, xs + mk.shape[1]), min(ye, ry + RS, ys + mk.shape[0])
        if ax1 > ax0 and ay1 > ay0:
            mreg[k, ay0 - ry:ay1 - ry, ax0 - rx:ax1 - rx] = mk[ay0 - ys:ay1 - ys, ax0 - xs:ax1 - xs]
    Path(mdir).mkdir(exist_ok=True)
    np.savez_compressed(f"{mdir}/lib.npz",
                        box=np.array([r["box"] for r in rows], np.int32), cbox=np.array([r["cbox"] for r in rows], np.int32),
                        reg=reg, RS=np.array(RS), mask=mreg, alpha=np.array([r["alpha"] for r in rows], np.float32),
                        ok=np.array([r["ok"] for r in rows]), yaw=np.array([r["yaw"] for r in rows], np.float32),
                        brow=np.stack([r["brow"] for r in rows]).astype(np.float32),
                        iod=np.array([r["iod"] for r in rows], np.float32), lens=np.array(lens_),
                        size=np.array([W, H]))
    mtv.commit()
    bw = np.array([r["box"][2] - r["box"][0] for r in rows])
    bh = np.array([r["box"][3] - r["box"][1] for r in rows])
    out = {"frames": n, "size": [W, H], "ok": int(ok.sum()), "RS": RS,
           "box_w": [int(bw.min()), int(np.median(bw)), int(bw.max())],
           "box_h": [int(bh.min()), int(np.median(bh)), int(bh.max())],
           "alpha_lt1": int(sum(r["alpha"] < 0.99 for r in rows)),
           "iod_med": round(float(np.median([r["iod"] for r in rows])), 1),
           "reg_x": [int(reg[:, 0].min()), int(reg[:, 0].max())], "reg_y": [int(reg[:, 1].min()), int(reg[:, 1].max())],
           "total_s": round(time.time() - t0, 1)}
    k = n // 2
    r = rows[k]
    im = fr[k].copy()
    rx, ry = reg[k]
    ov = im[ry:ry + RS, rx:rx + RS].astype(np.float32)
    ov[..., 0] = ov[..., 0] * (1 - mreg[k] / 510) + 255 * mreg[k] / 510
    im[ry:ry + RS, rx:rx + RS] = ov.astype(np.uint8)
    cv2.rectangle(im, r["box"][:2], r["box"][2:], (255, 255, 0), 1)
    cv2.rectangle(im, (int(rx), int(ry)), (int(rx + RS), int(ry + RS)), (0, 128, 255), 1)
    for s in range(2):
        bx, by, wb, ey = r["brow"][s]
        cv2.line(im, (int(bx - wb / 2), int(by)), (int(bx + wb / 2), int(by)), (0, 255, 0), 1)
        cv2.line(im, (int(bx - wb / 4), int(ey)), (int(bx + wb / 4), int(ey)), (0, 255, 255), 1)
    ok_, png = cv2.imencode(".png", im[..., ::-1])
    print("MT_HD_PREP " + json.dumps(out), flush=True)
    return {"info": out, "files": {"prep_debug.png": png.tobytes()}}


if os.environ.get("MT_HD_SYNC") == "1":  # the old workspace only (its volume avatar-sync-work)
    syncvol = modal.Volume.from_name("avatar-sync-work").read_only()  # the Arabic SyncNet scorer (modal_hybrid._score)


    @app.function(image=cpu_img, gpu="L4", cpu=4, memory=16384, timeout=1200, volumes={"/sync": syncvol})
    def sync(files: dict) -> dict:
        """SyncNet scores of recorded clips (bytes by name), as modal_hybrid._score (the same scorer and checkpoint)."""
        import traceback
        sys.path[:0] = ["/opt/sync", "/sync"]
        out = {"ls_sync": sorted(p.name for p in Path("/sync").iterdir())[:40]}
        try:
            from syncscore import score
        except Exception as e:  # noqa: BLE001
            return {"info": {**out, "error": "no scorer: " + repr(e)[:300] + traceback.format_exc()[-800:]}}
        for name, b in files.items():
            p = Path("/tmp") / name
            p.write_bytes(b)
            try:
                r = score(str(p), ckpt="/sync/syncscore/ckpt/syncnet_ar.pt")
                out[name] = {k: (v if isinstance(v, (int, float, str, bool, type(None))) else str(v)[:80])
                             for k, v in r.items() if not isinstance(v, (list, dict)) or k in ("offset",)}
            except Exception as e:  # noqa: BLE001
                out[name] = {"error": repr(e)[:300] + traceback.format_exc()[-600:]}
            print("MT_HD_SYNC", name, json.dumps(out[name], default=str)[:600], flush=True)
        return {"info": out}


@app.local_entrypoint()
def main(mode: str = "dump", out: str = "out/hd", params: str = "{}"):
    d = Path(out)
    d.mkdir(parents=True, exist_ok=True)
    if mode == "sync":  # every mp4 in --params {"dir": ...} (the check's recordings)
        src = Path(json.loads(params).get("dir", "out/load"))
        r = sync.remote({f"{src.name}_{p.name}": p.read_bytes() for p in sorted(src.glob("*.mp4"))})
    else:
        pa = json.loads(params)
        if mode == "chain":  # one L4 container per listening clip, then the set's meta
            infos = [i for i in chain_one.map(pa["names"], kwargs={"params": pa}, return_exceptions=True)
                     if isinstance(i, dict) or print("MT_HD_CHAIN_FAIL", repr(i)[:400], flush=True)]
            r = chain_meta.remote(pa, infos)
        if mode == "stab":
            r = stab_set.remote(pa)
        if mode == "still":
            r = build_still.remote(pa)
        fn = {"dump": dump, "compose": compose, "prep": prep, "rescale": rescale, "chain": None, "chainprep": prep, "stab": None, "still": None}[mode]
        r = (r if mode in ("chain", "stab", "still") else fn.remote(pa) if mode == "compose" else fn.remote(float(pa.get("scale", 1.5)), pa.get("set", True)) if mode == "chainprep"
             else fn.remote(float(pa.get("scale", 1.5))) if mode in ("prep", "rescale") else fn.remote())
    for k, v in (r.get("files") or {}).items():
        (d / k).write_bytes(v)
    info = r.get("info", r)
    (d / f"{mode}.json").write_text(json.dumps(info, indent=1, default=str))
    print(f"MT_HD_{mode.upper()} " + json.dumps(info, default=str)[:3000])
