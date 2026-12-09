"""Promo video presenter (claude/lms-promo-video-run, owner 9 Dec): the 8 Dec generated realism talk clips
(/work/genfoot/full, LongCat 544x704 head crop, 25 fps) as the base video, lip-synced to the new English promo speech
by the LIVE MuseTalk child code (musetalk_live.Engine) with the fine-tuned UNet (unet-6979). The clips carry their own
natural head motion and blinks, so no synthetic live_motion warp; the mouth weight is 1 on every frame (the base clips
are talking footage, so their own mouth must never show). Output: the full 544x704 frame at 25 fps with the audio.

Ephemeral app avatar-promo (L4 for the render, CPU for probe / prep). Nothing is deployed; the live app is untouched.
Materials go to /work/promo on avatar-hybrid-work (never to the live avatar-light-musetalk folders).

modal run avatar-hybrid/promo/promo_avatar.py --stage probe|prep|render --cfg avatar-hybrid/promo/promo.json --out out
No secret is read or printed.
"""
import json
import math
import os
import subprocess
import sys
import time
from pathlib import Path

import modal

HERE = Path(__file__).resolve().parent
AH = HERE.parent
app = modal.App(os.environ.get("PROMO_APP", "avatar-promo"))
work = modal.Volume.from_name("avatar-hybrid-work")
mtv = modal.Volume.from_name("avatar-light-musetalk")
MT_REV = "c7513c27150a86d8c11222a5058940269fd06196"
GF = "/work/genfoot/full"
PDIR = "/work/promo"

img = (
    modal.Image.debian_slim(python_version="3.11")
    .apt_install("git", "ffmpeg", "libgl1", "libglib2.0-0")
    .pip_install("torch==2.4.1", "torchvision==0.19.1", index_url="https://download.pytorch.org/whl/cu121")
    .pip_install("diffusers==0.30.2", "transformers==4.39.2", "accelerate==0.28.0", "huggingface_hub==0.30.2",
                 "numpy==1.26.4", "opencv-python-headless==4.10.0.84", "librosa==0.11.0", "soundfile==0.12.1",
                 "einops==0.8.1", "omegaconf==2.3.0", "scipy==1.13.1", "Pillow==10.4.0", "mediapipe==0.10.15")
    .run_commands(f"git clone -q https://github.com/TMElyralab/MuseTalk /opt/MuseTalk && cd /opt/MuseTalk && git checkout -q {MT_REV}",
                  "rm -rf /work && mkdir -p /work")
    .env({"PYTHONUNBUFFERED": "1", "TOKENIZERS_PARALLELISM": "false"})
    .add_local_file(str(AH / "hyb" / "lips.py"), "/opt/mtlib/lips.py")
    .add_local_file(str(AH / "hyb" / "livemotion.py"), "/opt/mtlib/livemotion.py")
    .add_local_file(str(AH / "musetalk_live.py"), "/opt/mtlib/musetalk_live.py")
    .add_local_file(str(HERE / "promo_render.py"), "/opt/mtlib/promo_render.py")
)

BROW_UP = [[70, 63, 105, 66, 107], [336, 296, 334, 293, 300]]  # mt_hd.py
BROW_LO = [[46, 53, 52, 65, 55], [276, 283, 282, 295, 285]]
LID = [[159, 158, 160], [386, 385, 387]]


def _probe_v(p):
    r = subprocess.run(["ffprobe", "-v", "error", "-show_entries", "stream=codec_type,width,height,r_frame_rate,nb_frames",
                        "-show_entries", "format=duration", "-of", "json", str(p)], capture_output=True, text=True)
    try:
        return json.loads(r.stdout)
    except Exception:
        return {"err": r.stderr[-300:]}


@app.function(image=img, cpu=2, memory=4096, timeout=900, volumes={"/work": work, "/mtw": mtv.read_only()})
def probe(C: dict) -> dict:
    """What is on the new workspace's volumes: the talk clips, the fine-tuned UNet, the MuseTalk models. Returns the
    talk clips themselves (small mp4s) so they can be looked at before choosing segments."""
    out = {"exists": {}, "listing": {}, "files": {}}
    for p in [GF, f"{GF}/talk", "/work/mtft/ckpt/unet-6979.pth", "/mtw/musetalk/models", "/work/livebody/hdcalmlive125",
              "/work/mtft/data/HDTF/video_audio_clip_root"]:
        out["exists"][p] = os.path.exists(p)
    for d in [GF, f"{GF}/talk", "/work/mtft/data/HDTF/video_audio_clip_root"]:
        if os.path.isdir(d):
            out["listing"][d] = sorted(f"{x.name} {x.stat().st_size}" for x in Path(d).iterdir())[:80]
    talk = sorted(Path(GF).glob(C.get("probe_glob", "talk/*.mp4"))) if os.path.isdir(GF) else []
    if os.path.isdir(GF):
        out["listing"]["tree"] = sorted(str(x.relative_to(GF)) for x in Path(GF).rglob("*") if x.is_file())[:400]
    for p in talk:
        if p.exists():
            out["listing"][str(p)] = _probe_v(p)
            if p.stat().st_size < 40_000_000:
                out["files"][p.name] = p.read_bytes()
    print("PROMO_PROBE " + json.dumps({k: v for k, v in out.items() if k != "files"})[:6000], flush=True)
    return out


def _read(path, w=None, h=None):
    import numpy as np
    pr = subprocess.run(["ffprobe", "-v", "error", "-select_streams", "v:0", "-show_entries", "stream=width,height",
                         "-of", "csv=p=0", str(path)], capture_output=True, text=True, check=True)
    W, H = map(int, pr.stdout.strip().split(",")[:2])
    raw = subprocess.run(["ffmpeg", "-v", "error", "-i", str(path), "-f", "rawvideo", "-pix_fmt", "rgb24", "-"],
                         capture_output=True, check=True).stdout
    return np.frombuffer(raw, np.uint8).reshape(-1, H, W, 3)


@app.function(image=img, cpu=8.0, memory=24576, timeout=2400, volumes={"/work": work, "/mtw": mtv.read_only()})
def prep(C: dict) -> dict:
    """The chosen talk-clip segments -> /work/promo/set/<seg>.mp4 (25 fps, lossless-ish) and their MuseTalk materials
    -> /work/promo/lib.npz: mt_hd.prep's recipe (MediaPipe track, MuseTalk box, 'jaw' blend mask, paste region,
    brow geometry), one fresh track per segment."""
    import cv2
    import numpy as np
    t0 = time.time()
    work.reload()
    os.chdir("/opt/MuseTalk")
    if not os.path.exists("models"):
        os.symlink("/mtw/musetalk/models", "models")
    sys.path[:0] = ["/opt/MuseTalk", "/opt/mtlib"]
    import lips
    lips.MODELS = "/mtw/musetalk/models"
    from musetalk.utils.blending import get_image_prepare_material
    from musetalk.utils.face_parsing import FaceParsing
    import torch
    torch.set_num_threads(8)
    fp = FaceParsing(left_cheek_width=90, right_cheek_width=90)
    sd = Path(PDIR, "set")
    sd.mkdir(parents=True, exist_ok=True)
    parts, names = [], []
    for k, (src, f0, f1) in enumerate(C["segments"]):
        fr = _read(src)[int(f0):int(f1)]
        nm = f"s{k:02d}"
        h, w = fr.shape[1:3]
        subprocess.run(["ffmpeg", "-v", "error", "-y", "-f", "rawvideo", "-pix_fmt", "rgb24", "-s", f"{w}x{h}", "-r", "25",
                        "-i", "-", "-c:v", "libx264", "-crf", "6", "-preset", "medium", "-pix_fmt", "yuv444p", str(sd / f"{nm}.mp4")],
                       input=np.ascontiguousarray(fr).tobytes(), check=True)
        parts.append(_read(sd / f"{nm}.mp4"))  # what the engine will read
        names.append(nm)
    lens_ = [len(p) for p in parts]
    fr = np.concatenate(parts)
    del parts
    n, H, W = fr.shape[:3]
    lms = []
    for o_, ln_ in zip(np.concatenate([[0], np.cumsum(lens_)[:-1]]), lens_):
        ft = lips.FaceTrack()
        lms += [ft.landmarks(f) for f in fr[o_:o_ + ln_]]
    ok = np.array([lm is not None for lm in lms])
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
    np.savez_compressed(f"{PDIR}/lib.npz",
                        box=np.array([r["box"] for r in rows], np.int32), cbox=np.array([r["cbox"] for r in rows], np.int32),
                        reg=reg, RS=np.array(RS), mask=mreg, alpha=np.array([r["alpha"] for r in rows], np.float32),
                        ok=np.array([r["ok"] for r in rows]), yaw=np.array([r["yaw"] for r in rows], np.float32),
                        brow=np.stack([r["brow"] for r in rows]).astype(np.float32),
                        iod=np.array([r["iod"] for r in rows], np.float32), lens=np.array(lens_),
                        size=np.array([W, H]))
    meta = {"names": names, "lens": lens_, "w": int(W), "h": int(H), "segments": C["segments"],
            "made": time.strftime("%Y-%m-%d %H:%M:%S UTC", time.gmtime())}
    Path(PDIR, "set", "meta.json").write_text(json.dumps(meta))
    work.commit()
    bw = np.array([r["box"][2] - r["box"][0] for r in rows])
    info = {"frames": n, "size": [W, H], "ok": int(ok.sum()), "alpha_lt1": int(sum(r["alpha"] < 0.99 for r in rows)),
            "RS": RS, "box_w": [int(bw.min()), int(np.median(bw)), int(bw.max())], "lens": lens_,
            "total_s": round(time.time() - t0, 1)}
    k = n // 2
    im = fr[k].copy()
    rx, ry = reg[k]
    ov = im[ry:ry + RS, rx:rx + RS].astype(np.float32)
    ov[..., 0] = ov[..., 0] * (1 - mreg[k] / 510) + 255 * mreg[k] / 510
    im[ry:ry + RS, rx:rx + RS] = ov.astype(np.uint8)
    cv2.rectangle(im, rows[k]["box"][:2], rows[k]["box"][2:], (255, 255, 0), 1)
    _, png = cv2.imencode(".png", im[..., ::-1])
    print("PROMO_PREP " + json.dumps(info), flush=True)
    return {"info": info, "files": {"prep_debug.png": png.tobytes()}}


@app.function(image=img, gpu="L4", cpu=4, memory=32768, timeout=1800, volumes={"/work": work, "/mtw": mtv.read_only()})
def render(C: dict, wav: bytes) -> dict:
    work.reload()
    Path("/tmp/a.wav").write_bytes(wav)
    meta = json.loads(Path(PDIR, "set", "meta.json").read_text())
    cfg = {"dir": f"{PDIR}/set", "names": meta["names"], "mat": f"{PDIR}/lib.npz", "w": meta["w"], "h": meta["h"],
           "face_px": 256, "models": "/mtw/musetalk/models", "lessons": 1, "brow_attack": 0.2, "brow_release": 0.06,
           "brow_level_ema": 0.35, "stab": False}
    job = {"wav": "/tmp/a.wav", "out": "/tmp/promo.mp4", "lens": meta["lens"], "xfade": int(C.get("xfade_frames", 8)),
           "plan": C.get("plan")}
    env = {**os.environ, "HF_HOME": "/mtw/hf", "HF_HUB_OFFLINE": "1", "MT_GRAPHS": "0", "MT_UNET": C["unet"]}
    t = time.time()
    r = subprocess.run([sys.executable, "/opt/mtlib/promo_render.py", json.dumps(cfg), json.dumps(job)], cwd="/opt/MuseTalk",
                       env=env, capture_output=True, text=True)
    line = next((ln for ln in r.stderr.splitlines() if ln.startswith("PROMO_RENDER_DONE")), None)
    print(f"PROMO_RENDER rc {r.returncode} {round(time.time() - t, 1)} s " + (line or r.stderr[-2500:]), flush=True)
    return {"mp4": Path("/tmp/promo.mp4").read_bytes() if r.returncode == 0 else b""}


@app.local_entrypoint()
def main(stage: str = "probe", cfg: str = "avatar-hybrid/promo/promo.json", out: str = "out"):
    C = json.loads(Path(cfg).read_text())
    Path(out).mkdir(parents=True, exist_ok=True)
    if stage == "probe":
        r = probe.remote(C)
        for k, v in r["files"].items():
            Path(out, k).write_bytes(v)
        Path(out, "probe.json").write_text(json.dumps({k: v for k, v in r.items() if k != "files"}, indent=1))
    elif stage == "prep":
        r = prep.remote(C)
        for k, v in r.get("files", {}).items():
            Path(out, k).write_bytes(v)
        Path(out, "prep.json").write_text(json.dumps(r.get("info"), indent=1))
    elif stage == "render":
        r = render.remote(C, Path(C["wav_local"]).read_bytes())
        if r["mp4"]:
            Path(out, "presenter.mp4").write_bytes(r["mp4"])
        print("PROMO_RENDER_OUT " + str(len(r["mp4"])), flush=True)
