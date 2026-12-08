"""Ditto stage A: offline quality check of voice-driven head / brow / eye motion on our teacher (claude/lms-avatar-ditto,
owner GO "2b stage A" 8 Dec ~9:10 AM Cairo, cap $10 of Modal). Ephemeral Modal app avatar-ditto-a (never a deploy; the
live app avatar-live-body and the card test app avatar-live-load4f are not touched). Outputs under /work/ditto/.

modal run avatar-hybrid/ditto_a.py --stage probe|smoke|all --cfg avatar-hybrid/ditto_a.json --out out
  probe  CPU: the inputs are there (start image, calm set, checkpoint 4, held-out audio)
  smoke  the whole chain on the first 8 s of one clip (catches errors before the full spend)
  all    every clip:
         fetch     Ditto PyTorch weights at a pinned HF revision WITHOUT the InsightFace files; clip audio to 16 kHz
         mt_arms   L40S: MuseTalk live child code (checkpoint 4): today's teacher (calm set) and the still base
         ditto     L40S: full Ditto render, Ditto motion -> cheap path, GPU time of the motion stage alone
         score     CPU: SyncNet LSE-C / offset (the live check's scorer), picture measures, head steps, blinks, brows
         compare   side-by-side video + still, the cheap path alone
No secret is read or printed.
"""
import json
import os
import shutil
import subprocess
import sys
import time
from pathlib import Path

import modal

HERE = Path(__file__).resolve().parent
APP = os.environ.get("DITTO_APP", "avatar-ditto-b")  # b: the new Modal workspace (8 Dec move); a was on enaraai
app = modal.App(APP)
work = modal.Volume.from_name("avatar-hybrid-work")
mtv = modal.Volume.from_name("avatar-light-musetalk")
MT_REV = "c7513c27150a86d8c11222a5058940269fd06196"  # MuseTalk: the commit the live child runs
DITTO_REV = "c3e47eee2e626500017a0556b470d6d4182f85e8"  # antgroup/ditto-talkinghead main (inference), Apache-2.0
HF_REPO, HF_REV = "digital-avatar/ditto-talkinghead", "e4a2f60328ee7c32af585ac4b3cce299e4c8e254"
ROOT = "/work/ditto"
SC = HERE.parent / "ext" / "sc" / "deploy" / "lms-test" / "musetalk"  # scorer, fetched by the workflow at its pinned sha
# Ditto files fetched: the PyTorch models, landmark203 (= LivePortrait's MIT landmark.onnx), MediaPipe face_landmarker
# (Apache-2.0), the streaming HuBERT (from facebook/hubert-large-ls960-ft, Apache-2.0), two cfg pickles (read with a
# restricted unpickler). NOT fetched: aux_models/det_10g.onnx and 2d106det.onnx (InsightFace, non-commercial).
HF_FILES = ["ditto_cfg/v0.4_hubert_cfg_pytorch.pkl", "ditto_cfg/v0.4_hubert_cfg_trt_online.pkl",
            "ditto_pytorch/aux_models/landmark203.onnx", "ditto_pytorch/aux_models/face_landmarker.task",
            "ditto_pytorch/aux_models/hubert_streaming_fix_kv.onnx"] + [
    f"ditto_pytorch/models/{m}.pth" for m in ("appearance_extractor", "decoder", "lmdm_v0.4_hubert", "motion_extractor",
                                              "stitch_network", "warp_network")]
LP_LANDMARK_SHA = "31d22a5041326c31"  # sha256 prefix of KlingTeam/LivePortrait liveportrait/landmark.onnx (MIT)

mt_img = (
    modal.Image.debian_slim(python_version="3.11")
    .apt_install("git", "ffmpeg", "libgl1", "libglib2.0-0", "curl", "fonts-dejavu-core")
    .pip_install("torch==2.4.1", "torchvision==0.19.1", index_url="https://download.pytorch.org/whl/cu121")
    .pip_install("diffusers==0.30.2", "transformers==4.39.2", "accelerate==0.28.0", "huggingface_hub==0.30.2",
                 "numpy==1.26.4", "opencv-python-headless==4.10.0.84", "librosa==0.11.0", "soundfile==0.12.1",
                 "einops==0.8.1", "omegaconf==2.3.0", "scipy==1.13.1", "Pillow==10.4.0", "mediapipe==0.10.15",
                 "python_speech_features==0.6")
    .run_commands(f"git clone -q https://github.com/TMElyralab/MuseTalk /opt/MuseTalk && cd /opt/MuseTalk && "
                  f"git checkout -q {MT_REV}",
                  "git clone -q https://github.com/joonson/syncnet_python /opt/sn/syncnet_python && "
                  "curl -sfL -o /opt/sn/syncnet_v2.model https://www.robots.ox.ac.uk/~vgg/software/lipsync/data/syncnet_v2.model && "
                  "curl -sfL -o /opt/sn/sfd_face.pth https://www.robots.ox.ac.uk/~vgg/software/lipsync/data/sfd_face.pth && "
                  "ls -la /opt/sn")
    .env({"PYTHONUNBUFFERED": "1", "TOKENIZERS_PARALLELISM": "false"})
    .add_local_file(str(HERE / "hyb" / "lips.py"), "/opt/mtlib/lips.py")
    .add_local_file(str(HERE / "musetalk_live.py"), "/opt/mtlib/musetalk_live.py")
    .add_local_file(str(HERE / "hyb" / "livemotion.py"), "/opt/mtlib/livemotion.py")
    .add_local_file(str(HERE / "ditto_mt.py"), "/opt/mtlib/ditto_mt.py")
    .add_local_file(str(HERE / "cardtest" / "hd_measure.py"), "/opt/mtlib/hd_measure.py")
    .add_local_file(str(HERE / "ditto_measure.py"), "/opt/mtlib/ditto_measure.py")
    .add_local_file(str(SC / "syncjobs.py"), "/opt/sc/syncjobs.py")
    .add_local_file(str(SC / "syncnet_eval.py"), "/opt/sc/syncnet_eval.py")
)

ditto_img = (
    modal.Image.debian_slim(python_version="3.11")
    .apt_install("git", "ffmpeg", "libgl1", "libglib2.0-0")
    .pip_install("torch==2.5.1", "torchvision==0.20.1", index_url="https://download.pytorch.org/whl/cu121")
    .pip_install("onnxruntime-gpu==1.20.2", "mediapipe==0.10.15", "numpy==1.26.4", "opencv-python-headless==4.10.0.84",
                 "scikit-image==0.24.0", "scipy==1.13.1", "librosa==0.10.2.post1", "imageio==2.36.1",
                 "imageio-ffmpeg==0.5.1", "filetype==1.2.0", "tqdm==4.67.1", "einops==0.8.1",
                 "huggingface_hub==0.26.5", "soundfile==0.12.1")
    .run_commands(f"git clone -q https://github.com/antgroup/ditto-talkinghead /opt/ditto && cd /opt/ditto && "
                  f"git checkout -q {DITTO_REV}")
    .env({"PYTHONUNBUFFERED": "1", "HF_HOME": "/work/ditto/hf",
          # onnxruntime's CUDA provider (HuBERT, landmark203) finds cuDNN 9 / cuBLAS from the torch wheels
          "LD_LIBRARY_PATH": ":".join(f"/usr/local/lib/python3.11/site-packages/nvidia/{x}/lib" for x in
                                      ("cudnn", "cublas", "cufft", "curand", "cuda_runtime", "cuda_nvrtc", "nvjitlink"))})
    .add_local_file(str(HERE / "ditto_core.py"), "/opt/dlib/ditto_core.py")
    .add_local_dir(str(HERE / "inputs" / "mtcmp"), "/opt/dlib/mtcmp")
)


def _cairo():
    return time.strftime("%I:%M %p", time.gmtime(time.time() + 7200)).lstrip("0")


def _prog(d):
    d = {"cairo": _cairo(), **d}
    Path(ROOT).mkdir(parents=True, exist_ok=True)
    with open(f"{ROOT}/progress.jsonl", "a") as f:
        f.write(json.dumps(d, default=str) + "\n")
    try:
        work.commit()
    except Exception:  # noqa: BLE001
        pass
    print("DITTO_PROG " + json.dumps(d, default=str), flush=True)


def _sh(cmd, **kw):
    return subprocess.run(cmd, capture_output=True, text=True, **kw)


def _secs(p):
    return float(_sh(["ffprobe", "-v", "error", "-show_entries", "format=duration", "-of", "csv=p=0", str(p)]).stdout or 0)


@app.function(image=mt_img, cpu=2, memory=4096, timeout=600, volumes={"/work": work, "/mtw": mtv.read_only()})
def probe(C: dict) -> dict:
    from PIL import Image
    out = {}
    try:
        nm0 = (json.loads(Path(C["hd_dir"], "meta.json").read_text()).get("names") or ["g_listen"])[0]
    except Exception:  # noqa: BLE001
        nm0 = "g_listen"
    for p in [C["start"], f"{C['hd_dir']}/meta.json", f"{C['hd_dir']}/{nm0}.mp4", f"/mtw/{C['hd_mat']}/lib.npz",
              C["unet"]] + [c["wav"] for c in C["clips"] if c["wav"].startswith("/work")]:
        out[p] = Path(p).stat().st_size if Path(p).exists() else "MISSING"
    try:
        out["start_size"] = list(Image.open(C["start"]).size)
        out["calm_meta"] = json.loads(Path(C["hd_dir"], "meta.json").read_text())
    except Exception as e:  # noqa: BLE001
        out["err"] = repr(e)[:300]
    out["ditto_dir"] = sorted(str(p.relative_to(ROOT)) for p in Path(ROOT).rglob("*"))[:60] if Path(ROOT).exists() else []
    return out


@app.function(image=ditto_img, cpu=4, memory=8192, timeout=1800, volumes={"/work": work})
def fetch(C: dict, smoke: bool, first_s: float = 0.0) -> dict:
    """Ditto weights (pinned revision, no InsightFace) + every clip's audio at 16 kHz mono (8 s in a smoke run; the
    first clip's first `first_s` s only for the "first" stage)"""
    import hashlib

    from huggingface_hub import hf_hub_download
    t = time.time()
    work.reload()
    ck = f"{ROOT}/ckpt"
    got = {}
    for f in HF_FILES:
        p = Path(ck, f)
        if not p.exists():
            hf_hub_download(HF_REPO, f, revision=HF_REV, local_dir=ck)
        got[f] = p.stat().st_size
    h = hashlib.sha256(Path(ck, "ditto_pytorch/aux_models/landmark203.onnx").read_bytes()).hexdigest()
    got["landmark203_sha256"] = h[:16]
    got["landmark203_is_liveportrait"] = h.startswith(LP_LANDMARK_SHA)
    got["insightface_present"] = [str(p) for p in Path(ck).rglob("*") if p.name in ("det_10g.onnx", "2d106det.onnx")]
    ind = Path(ROOT, "in_first" if first_s else "in_smoke" if smoke else "in")
    ind.mkdir(parents=True, exist_ok=True)
    for c in C["clips"][:1] if (smoke or first_s) else C["clips"]:
        src = c["wav"] if c["wav"].startswith("/work") else f"/opt/dlib/mtcmp/{Path(c['wav']).name}"
        cmd = ["ffmpeg", "-v", "error", "-y", "-i", src, "-ac", "1", "-ar", "16000"]
        if smoke or first_s:
            cmd += ["-t", str(first_s or 8)]
        subprocess.run(cmd + [f"{ind}/{c['name']}.wav"], check=True)
        got[f"wav {c['name']}"] = round(_secs(f"{ind}/{c['name']}.wav"), 2)
    work.commit()
    got["fetch_s"] = round(time.time() - t, 1)
    _prog({"stage": "fetch", **{k: v for k, v in got.items() if not k.startswith("ditto_pytorch/models")}})
    return got


def _clips(C, smoke):
    ind = f"{ROOT}/{'in_smoke' if smoke else 'in'}"
    return [(c["name"], f"{ind}/{c['name']}.wav") for c in (C["clips"][:1] if smoke else C["clips"])]


def _od(smoke, clip, arm):
    d = Path(ROOT, "smoke" if smoke else "A", clip, arm)
    d.mkdir(parents=True, exist_ok=True)
    return d


@app.function(image=mt_img, gpu="L40S", cpu=8, memory=32768, timeout=2400,
              volumes={"/work": work, "/mtw": mtv.read_only()})
def mt_arms(C: dict, smoke: bool) -> dict:
    """the MuseTalk arms through the live child code: today's teacher (checkpoint 4 + calm) and the still base"""
    t = time.time()
    work.reload()
    meta = json.loads(Path(C["hd_dir"], "meta.json").read_text())
    names = meta.get("names") or ["g_listen"]
    cfg = {"dir": C["hd_dir"], "names": names, "mat": f"/mtw/{C['hd_mat']}/lib.npz", "w": int(meta["w"]),
           "h": int(meta["h"]), "face_px": 256, "models": "/mtw/musetalk/models", "lessons": 1,
           "brow_attack": 0.2, "brow_release": 0.06, "brow_level_ema": 0.35, "stab": False, "color_match": False}
    env = {**os.environ, "HF_HOME": "/mtw/hf", "HF_HUB_OFFLINE": "1", "MT_GRAPHS": "0", "MT_UNET": C["unet"]}
    clips = _clips(C, smoke)
    # the canvas's first frame: the source of the cheap path's Ditto motion (same canvas as the still base)
    c0 = Path(ROOT, "canvas0.png")
    subprocess.run(["ffmpeg", "-v", "error", "-y", "-i", f"{C['hd_dir']}/{names[0]}.mp4", "-frames:v", "1", str(c0)], check=True)
    lens = meta.get("lens") or [int(meta.get("frames", 2))]
    blink = meta.get("blink") or [1, max(1, int(lens[0]) - 1)]  # as modal_live (calmlive)
    info = {"cfg": cfg, "unet": C["unet"], "names": names, "blink": blink, "live_motion": C.get("live_motion")}
    for arm in ("live", "still"):
        job = {"arm": arm, "clips": [[n, w, str(_od(smoke, n, arm))] for n, w in clips],
               "head_cx": int(meta["head_cx"]), "head_h": int(meta["head_h"])}
        acfg = dict(cfg)
        if arm == "live" and C.get("live_motion") is not None:  # today's calmlive: micro-motion + live blink gaps
            acfg["live_motion"] = C["live_motion"]
            job.update(blink=blink, lm=C["live_motion"])
        _prog({"stage": f"mt_{arm}", "state": "start", "clips": [n for n, _ in clips]})
        r = _sh([sys.executable, "/opt/mtlib/ditto_mt.py", json.dumps(acfg), json.dumps(job)], cwd="/opt/MuseTalk", env=env)
        done = [json.loads(ln[14:]) for ln in r.stderr.splitlines() if ln.startswith("DITTO_MT_DONE ")]
        if r.returncode != 0 or not done:
            info[arm] = {"error": (r.stderr or r.stdout)[-2000:]}
            _prog({"stage": f"mt_{arm}", "state": "FAILED", "err": info[arm]["error"][-400:]})
            raise RuntimeError(f"mt arm {arm} failed: {info[arm]['error'][-1500:]}")
        info[arm] = done[0]
        work.commit()
        _prog({"stage": f"mt_{arm}", "state": "done", "s": round(time.time() - t, 1),
               "frames": {n: done[0].get(n, {}).get("frames") for n, _ in clips}})
    info["mt_s"] = round(time.time() - t, 1)
    return info


@app.function(image=ditto_img, gpu="L40S", cpu=8, memory=49152, timeout=3000, volumes={"/work": work})
def ditto_arms(C: dict, smoke: bool) -> dict:
    t = time.time()
    work.reload()
    sys.path.insert(0, "/opt/dlib")
    os.chdir("/opt/ditto")
    import ditto_core as D
    ck = f"{ROOT}/ckpt"
    sdk, sinfo = D.build_sdk(ck)
    online = D.safe_pkl(f"{ck}/ditto_cfg/v0.4_hubert_cfg_trt_online.pkl").get("default_kwargs", {})
    sinfo["online_kwargs"] = {k: v for k, v in online.items() if isinstance(v, (int, float, str, bool, type(None)))}
    _prog({"stage": "ditto_sdk", "s": round(time.time() - t, 1), **sinfo})
    meta = json.loads(Path(C["hd_dir"], "meta.json").read_text())
    w2, hh, x0 = D.window_geom(meta, int(meta["w"]), int(meta["h"]))
    win = {"w2": w2, "hh": hh, "x0": x0, "k": float(meta.get("scale", 1.25)) / 1.5}
    res = {"sdk": sinfo, "window": win}
    for n, wav in _clips(C, smoke):
        r = {}
        od = _od(smoke, n, "full")
        r["full"] = D.full_arm(sdk, n, wav, C["start"], C["crop"], win, str(od), _prog)
        work.commit()
        od = _od(smoke, n, "cheap")
        canvas_mp4 = str(_od(smoke, n, "still") / "canvas.mp4")
        r["cheap"] = D.cheap_arm(sdk, n, wav, f"{ROOT}/canvas0.png", canvas_mp4, win, str(od), _prog, C.get("cheap", {}))
        fc = _od(smoke, n, "full_canvas")
        shutil.move(str(od / "full_canvas_lesson.mp4"), str(fc / "lesson.mp4"))
        work.commit()
        res[n] = r
        _prog({"stage": "ditto_clip", "clip": n, "s": round(time.time() - t, 1), "pose": r["cheap"]["pose"],
               "warp": r["cheap"]["warp"]})
    res["bench"] = D.bench(sdk, online)
    _prog({"stage": "bench", **res["bench"]})
    Path(ROOT, "smoke_ditto.json" if smoke else "ditto.json").write_text(json.dumps(res, default=str))
    work.commit()
    res["ditto_s"] = round(time.time() - t, 1)
    return res


@app.function(image=ditto_img, gpu="L40S", cpu=8, memory=49152, timeout=1500, volumes={"/work": work})
def ditto_first(C: dict) -> dict:
    """owner 8 Dec: ONE short clip first: Ditto's full render of the teacher's head crop on the first clip (c12),
    its own 544x704 output with the audio, timed"""
    t = time.time()
    work.reload()
    sys.path.insert(0, "/opt/dlib")
    os.chdir("/opt/ditto")
    import cv2

    import ditto_core as D
    sdk, sinfo = D.build_sdk(f"{ROOT}/ckpt")
    t_load = time.time() - t
    _prog({"stage": "first_sdk", "load_s": round(t_load, 1), **sinfo})
    n = C["clips"][0]["name"]
    wav = f"{ROOT}/in_first/{n}.wav"
    od = Path(ROOT, "first")
    od.mkdir(parents=True, exist_ok=True)
    x, y, cw, ch = C["crop"]
    st = cv2.imread(C["start"])
    cv2.imwrite(f"{od}/start_crop.png", st[y:y + ch, x:x + cw])
    _prog({"stage": "first_render", "state": "start", "clip": n, "secs": round(_secs(wav), 2)})
    rec = D.run_ditto(sdk, f"{od}/start_crop.png", wav, f"{od}/full_crop.mp4")
    subprocess.run(["ffmpeg", "-v", "error", "-y", "-i", f"{od}/full_crop.mp4.tmp.mp4", "-i", wav, "-map", "0:v", "-map", "1:a",
                    "-c:v", "copy", "-c:a", "aac", "-b:a", "128k", "-shortest", f"{od}/ditto_A_first.mp4"], check=True)
    work.commit()
    info = {"clip": n, "secs": rec["secs"], "frames": rec["n"], "render_s": rec["run_s"], "hubert_s": rec["hubert_s"],
            "render_s_per_video_s": round(rec["run_s"] / max(0.01, rec["secs"]), 2), "load_s": round(t_load, 1),
            "total_s": round(time.time() - t, 1), "pose": D.pose_stats(rec["motion"]),
            "hubert_providers": sinfo.get("hubert_providers"), "gpu": __import__("torch").cuda.get_device_name(0)}
    _prog({"stage": "first_render", "state": "done", **info})
    return {"info": info, "mp4": Path(od, "ditto_A_first.mp4").read_bytes()}


def _sync(d):
    """the live check's scorer on d/lesson.mp4 (syncjobs.py + syncnet_eval.py), as mt_ft._sync"""
    dur = _secs(f"{d}/lesson.mp4")
    Path(d, "video.json").write_text(json.dumps({"stream_seconds": dur, "stream_size": "clip"}))
    r = _sh([sys.executable, "/opt/sc/syncjobs.py", str(d)], cwd="/opt/sc")
    r2 = _sh([sys.executable, "-I", "/opt/sc/syncnet_eval.py", "/opt/sn", f"{d}/sync_jobs.json", f"{d}/sync.json"], cwd="/opt/sc")
    try:
        rows = json.loads(Path(d, "sync.json").read_text())
    except Exception:  # noqa: BLE001
        return {"error": (r.stdout + r.stderr + r2.stdout + r2.stderr)[-800:]}
    whole = next((x for x in rows if x.get("label", "").endswith("whole recording")), {})
    sp = [x for x in rows if x.get("label", "").startswith("teacher speaks")]
    out = {"lse_c": whole.get("lse_c"), "offset": whole.get("offset_frames"), "lse_d": whole.get("lse_d"),
           "lse_c_at0": whole.get("lse_c_at0")}
    if sp:
        out["speech_lse_c_mean"] = round(sum(x["lse_c"] for x in sp) / len(sp), 3)
    san = next((x for x in rows if x.get("sanity")), {})
    out["sanity_offset_300ms"] = san.get("offset_frames")
    return out


@app.function(image=mt_img, cpu=8, memory=16384, timeout=2400, volumes={"/work": work})
def score_one(item: list) -> dict:
    clip, arm, smoke = item
    work.reload()
    src = Path(ROOT, "smoke" if smoke else "A", clip, arm, "lesson.mp4")
    d = Path(f"/tmp/sc/{clip}_{arm}")
    shutil.rmtree(d, ignore_errors=True)  # no face-crop cache carried over in a warm container
    d.mkdir(parents=True)
    shutil.copy(src, d / "lesson.mp4")
    secs = _secs(d / "lesson.mp4")
    res = {"clip": clip, "arm": arm, "secs": round(secs, 2), "sync": _sync(d)}
    m = _sh([sys.executable, "-I", "/opt/mtlib/hd_measure.py", str(d / "lesson.mp4"), "1", str(max(3.0, secs - 1))])
    ln = next((x for x in m.stdout.splitlines() if x.startswith("HDM ")), None)
    res["pic"] = json.loads(ln[4:]) if ln else {"error": (m.stderr or m.stdout)[-400:]}
    m = _sh([sys.executable, "-I", "/opt/mtlib/ditto_measure.py", str(d / "lesson.mp4"), "0", str(secs)])
    ln = next((x for x in m.stdout.splitlines() if x.startswith("DMS ")), None)
    res["motion"] = json.loads(ln[4:]) if ln else {"error": (m.stderr or m.stdout)[-400:]}
    print("DITTO_SCORE " + json.dumps(res), flush=True)
    return res


LABELS = {"live": "today - calmlive + checkpoint 4", "cheap": "cheap path - Ditto motion + MuseTalk mouth",
          "full": "full Ditto render"}  # no colons: drawtext


@app.function(image=mt_img, cpu=8, memory=16384, timeout=1800, volumes={"/work": work})
def compare(C: dict, smoke: bool) -> dict:
    """side by side (today | cheap path | full Ditto), every clip in a row, with audio; a still; the cheap path alone"""
    work.reload()
    base = Path(ROOT, "smoke" if smoke else "A")
    tmp = Path("/tmp/cmp")
    shutil.rmtree(tmp, ignore_errors=True)
    tmp.mkdir()
    font = "/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf"
    segs = []
    for n, _w in _clips(C, smoke):
        ins = [str(base / n / a / "lesson.mp4") for a in ("live", "cheap", "full")]
        dur = min(_secs(p) for p in ins)
        fl = ";".join(f"[{i}:v]fps=20,scale=632:550,setsar=1,drawtext=fontfile={font}:text='{LABELS[a]}':x=10:y=h-34:"
                      f"fontsize=20:fontcolor=white:box=1:boxcolor=black@0.55[v{i}]" for i, a in enumerate(("live", "cheap", "full")))
        fl += f";[v0][v1][v2]hstack=inputs=3,drawtext=fontfile={font}:text='{n}':x=10:y=10:fontsize=22:fontcolor=white:box=1:boxcolor=black@0.55[V]"
        o = tmp / f"seg_{n}.mp4"
        cmd = ["ffmpeg", "-v", "error", "-y"]
        for p in ins:
            cmd += ["-t", f"{dur:.2f}", "-i", p]
        r = _sh(cmd + ["-filter_complex", fl, "-map", "[V]", "-map", "0:a", "-c:v", "libx264", "-crf", "20", "-preset",
                       "veryfast", "-pix_fmt", "yuv420p", "-c:a", "aac", "-b:a", "128k", "-ar", "44100", str(o)])
        if r.returncode != 0:
            raise RuntimeError("compare segment: " + r.stderr[-800:])
        segs.append(o)
    (tmp / "list.txt").write_text("".join(f"file '{s}'\n" for s in segs))
    _sh(["ffmpeg", "-v", "error", "-y", "-f", "concat", "-safe", "0", "-i", str(tmp / "list.txt"), "-c", "copy",
         str(tmp / "ditto_A_compare.mp4")], check=True)
    _sh(["ffmpeg", "-v", "error", "-y", "-ss", "6", "-i", str(segs[0]), "-frames:v", "1", str(tmp / "ditto_A_compare.png")], check=True)
    alone = base / C.get("alone_clip", "fusha") / "cheap" / "lesson.mp4"
    if not alone.exists():
        alone = base / _clips(C, smoke)[0][0] / "cheap" / "lesson.mp4"
    shutil.copy(alone, tmp / "ditto_A_alone.mp4")
    files = {p.name: p.read_bytes() for p in tmp.glob("ditto_A_*")}
    dst = Path(ROOT, "smoke_out" if smoke else "out")
    dst.mkdir(parents=True, exist_ok=True)
    for k, v in files.items():
        Path(dst, k).write_bytes(v)
    for n, _w in _clips(C, smoke):
        for a in ("live", "cheap", "full", "full_canvas"):
            p = base / n / a / "lesson.mp4"
            if p.exists():
                files[f"{n}_{a}.mp4"] = p.read_bytes()
    work.commit()
    _prog({"stage": "compare", "files": {k: len(v) for k, v in files.items()}})
    return files


def _rows(scores):
    out = []
    for s in scores:
        if not isinstance(s, dict):
            out.append(f"DITTO_ROW error {s!r}"[:300])
            continue
        sy, p, m = s.get("sync", {}), s.get("pic", {}), s.get("motion", {})
        h, lf = m.get("head", {}), m.get("life", {})
        out.append(f"DITTO_ROW {s['clip']:<8} {s['arm']:<12} LSE-C {sy.get('lse_c')} off {sy.get('offset')} speech "
                   f"{sy.get('speech_lse_c_mean')} | head range {h.get('path_range_x')}x{h.get('path_range_y')} steps>0.6 "
                   f"{h.get('steps_over_0.6')} ({h.get('steps_over_0.6_per_min')}/min) clusters {h.get('clusters')} jitter "
                   f"{h.get('jitter_steps_over_0.6')} ({h.get('jitter_clusters')} cl) jerk {h.get('jerk')} | blinks/min {lf.get('blinks_per_min')} brow range {lf.get('brow_range')} | "
                   f"silhouette {p.get('silhouette_band')} mouth sharp {p.get('mouth_lapvar_760')} eyes {p.get('eyes')}")
    return out


@app.local_entrypoint()
def main(stage: str = "probe", cfg: str = "avatar-hybrid/ditto_a.json", out: str = "out"):
    C = json.loads(Path(cfg).read_text())
    o = Path(out)
    o.mkdir(parents=True, exist_ok=True)
    if stage == "probe":
        r = probe.remote(C)
        print("DITTO_PROBE " + json.dumps(r, default=str)[:6000], flush=True)
        (o / "probe.json").write_text(json.dumps(r, indent=1, default=str))
        return
    if stage == "first":  # owner 8 Dec: one short full Ditto clip before anything else
        f = fetch.remote(C, False, float(C.get("first_s", 15)))
        print("DITTO_FETCH " + json.dumps(f), flush=True)
        if f.get("insightface_present"):
            raise SystemExit("InsightFace files present: stop")
        r = ditto_first.remote(C)
        (o / "ditto_A_first.mp4").write_bytes(r["mp4"])
        (o / "first.json").write_text(json.dumps(r["info"], indent=1))
        print("DITTO_FIRST " + json.dumps(r["info"]), flush=True)
        print("DITTO_DONE first", flush=True)
        return
    smoke = stage == "smoke"
    res = {"stage": stage, "probe": probe.remote(C)}
    print("DITTO_PROBE " + json.dumps(res["probe"], default=str)[:4000], flush=True)
    miss = [k for k, v in res["probe"].items() if v == "MISSING"]
    if miss:
        raise SystemExit(f"inputs missing: {miss}")
    res["fetch"] = fetch.remote(C, smoke)
    print("DITTO_FETCH " + json.dumps(res["fetch"]), flush=True)
    if res["fetch"].get("insightface_present"):
        raise SystemExit("InsightFace files present: stop")
    res["mt"] = mt_arms.remote(C, smoke)
    print("DITTO_MT_ARMS " + json.dumps({k: v for k, v in res["mt"].items() if k != "cfg"}, default=str)[:3000], flush=True)
    res["ditto"] = ditto_arms.remote(C, smoke)
    print("DITTO_ARMS " + json.dumps(res["ditto"], default=str)[:6000], flush=True)
    items = [[n, a, smoke] for n, _ in _clips(C, smoke) for a in ("live", "cheap", "full", "full_canvas")]
    res["scores"] = list(score_one.map(items, return_exceptions=True))
    res["scores"] = [s if isinstance(s, dict) else repr(s)[:500] for s in res["scores"]]
    for ln in _rows(res["scores"]):
        print(ln, flush=True)
    files = compare.remote(C, smoke)
    for k, v in files.items():
        (o / k).write_bytes(v)
    (o / "results.json").write_text(json.dumps(res, indent=1, default=str))
    print("DITTO_DONE " + stage, flush=True)
