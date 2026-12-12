"""Fine-tune the live MuseTalk 1.5 UNet on the generated teacher footage (claude/lms-avatar-mt-finetune, owner GO 7 Dec
10:45 PM Cairo, task cap $25). Ephemeral Modal app (never a deploy); the live app avatar-live-body is not touched.

Stages (modal run avatar-hybrid/mt_ft.py --stage S --cfg avatar-hybrid/mt_ft.json --out out):
  probe  CPU: what is on the volumes (generated clips, the live HD head set, the live weights)
  prep   CPU: per talking clip, the 2-frame LongCat offset removed (audio advanced 80 ms), 25 fps mp4 + 16 kHz wav, and
         the official MuseTalk training meta (scripts/preprocess.py format: face_list, 68 landmark_list); 2 clips held
         out (val.txt); SyncNet of every clip before / after the shift; then the BASELINE eval (the live UNet)
  train  H100: the official MuseTalk stage-2 training loop (train.py at the pinned MuseTalk commit) from the live
         UNet, a checkpoint every ~30 min (each one evaluated at once on an L4), hard stop at cap_s
  eval   L4: one or more UNets (tag -> path) on the held-out clips
Eval = the held-out clips' audio rendered by the LIVE child code (musetalk_live.Engine, HD head set x1.25, eager fp16,
TAESD), head window 632x550 at 20 fps; SyncNet LSE-C / offset with the live check's scorer (syncjobs.py +
syncnet_eval.py at the pinned scorer commit) and the HD card check's picture measures (cardtest/hd_measure.py).
Nothing secret is read or printed.

Teacher factory (claude/lms-avatar-factory): MTFT_GF / MTFT_ROOT (set when the app is started) move the footage and the
work folder to one teacher's (/work/factory/<id>/foot, /work/factory/<id>/mtft); a clip may name its own footage root
("gf", the shared training over several teachers) and its name in the data set ("out"); a held-out clip may be
{"name", "wav", "gf"}; "init_unet" starts the training from another UNet (e.g. the shared one); the eval plays the set's
own clip names (a calmlive still set) when its meta lists them. Without these, everything is as before.
"""
import json
import os
import subprocess
import sys
import time
from pathlib import Path

import modal

HERE = Path(__file__).resolve().parent
APP = os.environ.get("MTFT_APP", "avatar-mtft")
app = modal.App(APP)
work = modal.Volume.from_name("avatar-hybrid-work")
mtv = modal.Volume.from_name("avatar-light-musetalk")
MT_REV = "c7513c27150a86d8c11222a5058940269fd06196"  # MuseTalk: the commit the live child runs (modal_live.MT_REV)
GF = os.environ.get("MTFT_GF") or "/work/genfoot/full"
ROOT = os.environ.get("MTFT_ROOT") or "/work/mtft"
DATA = f"{ROOT}/data/HDTF"  # the official layout: ./dataset/HDTF/{meta,train.txt,val.txt}
CLIPS = f"{DATA}/video_audio_clip_root"
SC = HERE.parent / "ext" / "sc" / "deploy" / "lms-test" / "musetalk"  # scorer, fetched by the workflow at its pinned sha

img = (
    modal.Image.debian_slim(python_version="3.11")
    .apt_install("git", "ffmpeg", "libgl1", "libglib2.0-0", "curl")
    .pip_install("torch==2.4.1", "torchvision==0.19.1", index_url="https://download.pytorch.org/whl/cu121")
    .pip_install("diffusers==0.30.2", "transformers==4.39.2", "accelerate==0.28.0", "huggingface_hub==0.30.2",
                 "numpy==1.26.4", "opencv-python-headless==4.10.0.84", "librosa==0.11.0", "soundfile==0.12.1",
                 "einops==0.8.1", "omegaconf==2.3.0", "scipy==1.13.1", "Pillow==10.4.0", "mediapipe==0.10.15",
                 "decord==0.6.0", "tensorboard==2.17.1", "python_speech_features==0.6")
    .run_commands(f"git clone -q https://github.com/TMElyralab/MuseTalk /opt/MuseTalk && cd /opt/MuseTalk && "
                  f"git checkout -q {MT_REV}",
                  "git clone -q https://github.com/joonson/syncnet_python /opt/sn/syncnet_python && "
                  "curl -sfL -o /opt/sn/syncnet_v2.model https://www.robots.ox.ac.uk/~vgg/software/lipsync/data/syncnet_v2.model && "
                  "curl -sfL -o /opt/sn/sfd_face.pth https://www.robots.ox.ac.uk/~vgg/software/lipsync/data/sfd_face.pth && "
                  "ls -la /opt/sn",
                  "rm -rf /work && mkdir -p /work")
    .env({"PYTHONUNBUFFERED": "1", "TOKENIZERS_PARALLELISM": "false", "TORCH_HOME": "/work/mtft/torch"})
    .add_local_file(str(HERE / "hyb" / "lips.py"), "/opt/mtlib/lips.py")
    .add_local_file(str(HERE / "musetalk_live.py"), "/opt/mtlib/musetalk_live.py")
    .add_local_file(str(HERE / "mtft_eval.py"), "/opt/mtlib/mtft_eval.py")
    .add_local_file(str(HERE / "cardtest" / "hd_measure.py"), "/opt/mtlib/hd_measure.py")
    .add_local_file(str(SC / "syncjobs.py"), "/opt/sc/syncjobs.py")
    .add_local_file(str(SC / "syncnet_eval.py"), "/opt/sc/syncnet_eval.py")
)
if os.environ.get("MTFT_GF") or os.environ.get("MTFT_ROOT"):  # the factory: the same folders inside the containers
    img = img.env({"MTFT_GF": GF, "MTFT_ROOT": ROOT})

# MediaPipe FaceMesh (468) -> the 68-point layout the training code indexes (jaw 0-16, brows, nose, eyes, lips 48-67)
MP68 = [127, 234, 132, 58, 172, 150, 176, 148, 152, 377, 400, 379, 397, 288, 361, 454, 356,
        70, 63, 105, 66, 107, 336, 296, 334, 293, 300, 168, 197, 5, 4, 75, 97, 2, 326, 305,
        33, 160, 158, 133, 153, 144, 362, 385, 387, 263, 373, 380,
        61, 39, 37, 0, 267, 269, 291, 405, 314, 17, 84, 181, 78, 82, 13, 312, 308, 317, 14, 87]


def _sh(cmd, **kw):
    return subprocess.run(cmd, capture_output=True, text=True, **kw)


def _nframes(p):
    r = _sh(["ffprobe", "-v", "error", "-count_frames", "-select_streams", "v:0", "-show_entries",
             "stream=nb_read_frames,r_frame_rate,width,height", "-of", "json", str(p)])
    s = json.loads(r.stdout or "{}").get("streams", [{}])[0]
    a, b = (s.get("r_frame_rate") or "0/1").split("/")
    return int(s.get("nb_read_frames") or 0), round(float(a) / max(1.0, float(b)), 3), s.get("width"), s.get("height")


def _rgb(p, w, h):
    import numpy as np
    raw = subprocess.run(["ffmpeg", "-v", "error", "-i", str(p), "-f", "rawvideo", "-pix_fmt", "rgb24", "-"],
                         capture_output=True, check=True).stdout
    return np.frombuffer(raw, np.uint8).reshape(-1, h, w, 3)


def _a16(p):
    import numpy as np
    raw = subprocess.run(["ffmpeg", "-v", "error", "-i", str(p), "-vn", "-ac", "1", "-ar", "16000", "-f", "f32le", "-"],
                         capture_output=True, check=True).stdout
    return np.frombuffer(raw, np.float32).copy()


def _sync(d, extra=None):
    """The live check's scorer on d/lesson.mp4 (syncjobs.py + syncnet_eval.py); extra rows appended to the jobs."""
    dur = float(_sh(["ffprobe", "-v", "error", "-show_entries", "format=duration", "-of", "csv=p=0", f"{d}/lesson.mp4"]).stdout or 0)
    Path(d, "video.json").write_text(json.dumps({"stream_seconds": dur, "stream_size": "clip"}))
    r = _sh([sys.executable, "/opt/sc/syncjobs.py", str(d)], cwd="/opt/sc")
    if extra:
        j = json.loads(Path(d, "sync_jobs.json").read_text())
        j["evals"] += extra
        Path(d, "sync_jobs.json").write_text(json.dumps(j))
    r2 = _sh([sys.executable, "-I", "/opt/sc/syncnet_eval.py", "/opt/sn", f"{d}/sync_jobs.json", f"{d}/sync.json"], cwd="/opt/sc")
    try:
        rows = json.loads(Path(d, "sync.json").read_text())
    except Exception:  # noqa: BLE001
        return {"error": (r.stdout + r.stderr + r2.stdout + r2.stderr)[-800:]}
    whole = next((x for x in rows if x.get("label", "").endswith("whole recording")), {})
    sp = [x for x in rows if x.get("label", "").startswith("teacher speaks")]
    out = {"lse_c": whole.get("lse_c"), "offset": whole.get("offset_frames"), "lse_d": whole.get("lse_d"),
           "lse_c_at0": whole.get("lse_c_at0"), "rows": [{k: x.get(k) for k in ("label", "lse_c", "offset_frames", "lse_d", "lse_c_at0")} for x in rows]}
    if sp:
        out["speech_lse_c_mean"] = round(sum(x["lse_c"] for x in sp) / len(sp), 3)
    return out


@app.function(image=img, cpu=2, memory=4096, timeout=600, volumes={"/work": work, "/mtw": mtv.read_only()})
def probe(C: dict) -> dict:
    import numpy as np
    from PIL import Image
    out = {}
    for d in (f"{GF}/talk", f"{GF}/listen", f"{GF}/audio", C["hd_dir"], f"/mtw/{C['hd_mat']}", "/mtw/musetalk/models/musetalkV15", ROOT):
        try:
            out[d] = sorted(f"{p.name}:{p.stat().st_size}" for p in Path(d).iterdir())[:80]
        except Exception as e:  # noqa: BLE001
            out[d] = repr(e)[:120]
    ls_ = sorted(Path(f"{GF}/listen").glob("*.mp4")) if Path(f"{GF}/listen").exists() else []
    for p in (f"{GF}/talk/c00.mp4", ls_[0] if ls_ else None):
        if p:
            out[f"info {Path(p).name}"] = _nframes(p)
    try:
        a = np.asarray(Image.open("/work/avbody2/start.png").convert("RGB")).astype(np.float32)
        b = np.asarray(Image.open("/work/avbody3/start.png").convert("RGB")).astype(np.float32)
        out["start2_vs_3"] = {"sizes": [list(a.shape), list(b.shape)],
                              "mad": round(float(np.abs(a - b).mean()), 3) if a.shape == b.shape else None,
                              "mad_crop": round(float(np.abs(a[:704, 518:1062] - b[:704, 518:1062]).mean()), 3) if a.shape == b.shape else None}
    except Exception as e:  # noqa: BLE001
        out["start2_vs_3"] = repr(e)[:200]
    try:
        out["hd_meta"] = json.loads(Path(C["hd_dir"], "meta.json").read_text())
    except Exception as e:  # noqa: BLE001
        out["hd_meta"] = repr(e)[:200]
    return out


@app.function(image=img, cpu=4, memory=8192, timeout=2400, volumes={"/work": work, "/mtw": mtv.read_only()})
def prep_clip(c: dict, shift_s: float) -> dict:
    """One talking clip -> the official training layout, the LongCat offset removed (frame f pairs with audio f+2)."""
    import numpy as np
    import soundfile as sf
    sys.path.insert(0, "/opt/mtlib")
    import lips
    t0 = time.time()
    gf = c.get("gf") or GF
    src = f"{gf}/talk/{c['name']}.mp4"
    name = c.get("out") or c["name"]
    wav = next((p for p in (f"{gf}/talk/{c['name']}.wav", f"{gf}/audio/{c['name']}.wav") if Path(p).exists()), None)
    n, fps, w, h = _nframes(src)
    if not wav or n < 200 or abs(fps - 25) > 0.01:
        return {"name": name, "error": f"skip: wav {wav}, frames {n}, fps {fps}"}
    a = _a16(wav)
    k = int(round(shift_s * 16000))
    need = int(round(n / 25 * 16000))
    a2 = a[k:k + need]
    a2 = np.concatenate([a2, np.zeros(need - len(a2), np.float32)]) if len(a2) < need else a2
    Path(CLIPS).mkdir(parents=True, exist_ok=True)
    Path(DATA, "meta").mkdir(parents=True, exist_ok=True)
    w16, m4 = f"{CLIPS}/{name}.wav", f"{CLIPS}/{name}.mp4"
    sf.write(w16, a2, 16000, subtype="PCM_16")
    subprocess.run(["ffmpeg", "-v", "error", "-y", "-i", src, "-i", w16, "-map", "0:v", "-map", "1:a", "-c:v", "copy",
                    "-c:a", "aac", "-b:a", "160k", "-frames:v", str(n), m4], check=True)
    fr = _rgb(src, w, h)
    ft = lips.FaceTrack()
    lms = [ft.landmarks(f) for f in fr]
    ok = np.array([lm is not None for lm in lms])
    boxes = np.array([lips.musetalk_box(lm) if lm is not None else np.full(4, np.nan) for lm in lms])
    med = np.nanmedian(boxes[ok], 0)
    mw, mh = med[2] - med[0], med[3] - med[1]
    for i in range(n):  # the live prep's outlier rule (mt_hd.prep)
        if ok[i] and not (0.6 * mw < boxes[i, 2] - boxes[i, 0] < 1.6 * mw and 0.6 * mh < boxes[i, 3] - boxes[i, 1] < 1.6 * mh):
            ok[i] = False
    L = np.full((n, 68, 2), np.nan)
    for i in range(n):
        if ok[i]:
            L[i] = lms[i][MP68]
        else:
            boxes[i] = np.nan
    idx = np.arange(n)
    for arr in (boxes.reshape(n, -1), L.reshape(n, -1)):  # gaps filled from neighbours, then the live 5-frame smoothing
        for col in range(arr.shape[1]):
            v = arr[:, col]
            m = ~np.isnan(v)
            arr[:, col] = np.interp(idx, idx[m], v[m])
    for col in range(4):
        pad = np.pad(boxes[:, col], 2, mode="edge")
        boxes[:, col] = np.convolve(pad, np.ones(5) / 5, mode="valid")
    fb = np.stack([np.clip(np.round(boxes[:, 0]), 0, w - 1), np.clip(np.round(boxes[:, 1]), 0, h - 1),
                   np.clip(np.round(boxes[:, 2]), 1, w), np.clip(np.round(boxes[:, 3]), 1, h)], 1).astype(int)
    # the training code crops the union of face_list and the landmarks' box: landmarks kept inside the live box so the
    # crop is the live child's crop (lips.musetalk_box); jaw (pose) and lip points are inside it anyway
    L[:, :, 0] = np.clip(L[:, :, 0], fb[:, None, 0], fb[:, None, 2] - 1)
    L[:, :, 1] = np.clip(L[:, :, 1], fb[:, None, 1], fb[:, None, 3] - 1)
    from decord import AudioReader, VideoReader
    nv = len(VideoReader(m4))
    na = AudioReader(m4, sample_rate=16000)[:].asnumpy().shape
    nn = min(nv, n)
    meta = {"mp4_path": m4, "wav_path": w16, "video_size": [h, w],
            "face_size": [int(fb[0, 3] - fb[0, 1]), int(fb[0, 2] - fb[0, 0])], "frames": nn,
            "face_list": fb[:nn].tolist(), "landmark_list": np.round(L[:nn]).astype(int).tolist(),
            "isvalid": bool(ok.mean() > 0.95), "shift_s": shift_s, "src": src}
    if nv != n:
        meta["note"] = f"decord frames {nv} vs ffprobe {n}"
    Path(DATA, "meta", f"{name}.json").write_text(json.dumps(meta))
    work.commit()
    info = {"name": name, "frames": n, "secs": round(n / 25, 2), "face_ok": round(float(ok.mean()), 3),
            "box_wh_med": [int(np.median(fb[:, 2] - fb[:, 0])), int(np.median(fb[:, 3] - fb[:, 1]))],
            "decord": [nv, list(na)], "prep_s": round(time.time() - t0, 1)}
    # SyncNet (the live scorer) on the clip as generated and on the training pair: the shift must bring offset to ~0
    s = {}
    d0 = Path(f"/tmp/s0/{name}")
    d0.mkdir(parents=True, exist_ok=True)
    subprocess.run(["ffmpeg", "-v", "error", "-y", "-i", src, "-i", wav, "-map", "0:v", "-map", "1:a", "-c:v", "copy",
                    "-c:a", "aac", "-shortest", f"{d0}/lesson.mp4"], check=True)
    s["orig"] = _sync(d0)
    d1 = Path(f"/tmp/s1/{name}")
    d1.mkdir(parents=True, exist_ok=True)
    subprocess.run(["cp", m4, f"{d1}/lesson.mp4"], check=True)
    s["train_pair"] = _sync(d1)
    info["sync"] = {k: {kk: v.get(kk) for kk in ("lse_c", "offset", "lse_d", "lse_c_at0", "speech_lse_c_mean", "error")} for k, v in s.items()}
    info["total_s"] = round(time.time() - t0, 1)
    Path(DATA, "meta", f"{name}.prep.json").write_text(json.dumps(info))
    work.commit()
    print("MTFT_PREP " + json.dumps(info), flush=True)
    return info


@app.function(image=img, cpu=1, memory=1024, timeout=300, volumes={"/work": work})
def write_lists(train: list, val: list) -> dict:
    work.reload()
    Path(DATA, "train.txt").write_text("name\n" + "".join(f"{n}.json\n" for n in train))
    Path(DATA, "val.txt").write_text("name\n" + "".join(f"{n}.json\n" for n in val))
    work.commit()
    return {"train": train, "val": val}


@app.function(image=img, gpu="L4", cpu=8, memory=32768, timeout=2700,
              volumes={"/work": work, "/mtw": mtv.read_only()})
def evalck(tag: str, unet: str, C: dict) -> dict:
    """One UNet on the held-out clips: render through the live child code, then lip sync + picture measures."""
    t0 = time.time()
    work.reload()
    meta = json.loads(Path(C["hd_dir"], "meta.json").read_text())
    cfg = {"dir": C["hd_dir"], "names": meta.get("names") or ["g_listen"], "mat": f"/mtw/{C['hd_mat']}/lib.npz", "w": int(meta["w"]),
           "h": int(meta["h"]), "face_px": 256, "models": "/mtw/musetalk/models", "lessons": 1,
           "brow_attack": 0.2, "brow_release": 0.06, "brow_level_ema": 0.35, "stab": False,
           "color_match": C.get("eval_color_match", {}).get(tag, False)}
    od = Path(f"{ROOT}/eval/{tag}")
    od.mkdir(parents=True, exist_ok=True)
    import shutil
    shutil.rmtree("/tmp/ev", ignore_errors=True)  # a warm container keeps /tmp: the scorer's face-crop cache must not carry over
    clips = []
    for c in C["held_out"]:
        if isinstance(c, dict):  # {"name", "wav"} or {"name", "gf"}: a held-out clip of another footage root
            hg = c.get("gf") or GF
            wav = c.get("wav") or next(p for p in (f"{hg}/talk/{c['name']}.wav", f"{hg}/audio/{c['name']}.wav") if Path(p).exists())
            c = c["name"]
        else:
            wav = next((p for p in (f"{GF}/talk/{c}.wav", f"{GF}/audio/{c}.wav") if Path(p).exists()))
        Path(f"/tmp/ev/{c}").mkdir(parents=True, exist_ok=True)
        clips.append([c, wav, f"/tmp/ev/{c}/lesson.mp4"])
    job = {"clips": clips, "head_cx": int(meta.get("head_cx", 550)), "head_h": int(meta.get("head_h", 550))}
    env = {**os.environ, "HF_HOME": "/mtw/hf", "HF_HUB_OFFLINE": "1", "MT_GRAPHS": "0", "MT_UNET": unet or ""}
    r = _sh([sys.executable, "/opt/mtlib/mtft_eval.py", json.dumps(cfg), json.dumps(job)], cwd="/opt/MuseTalk", env=env)
    info = {"tag": tag, "unet": unet or "live (released MuseTalk 1.5)", "render_s": round(time.time() - t0, 1)}
    for ln in r.stderr.splitlines():
        if ln.startswith("MTFT_RENDER_DONE "):
            info["render"] = json.loads(ln[17:])
    if r.returncode != 0 or "render" not in info:
        info["error"] = (r.stderr or r.stdout)[-1500:]
        print("MTFT_EVAL_FAIL " + json.dumps(info)[:2000], flush=True)
        (od / "result.json").write_text(json.dumps(info))
        work.commit()
        return info
    for c, _wav, mp4 in clips:
        d = Path(mp4).parent
        res = {"sync": _sync(d)}
        secs = info["render"].get(c, {}).get("secs", 20)
        for t_a, t_b in ((2.0, max(4.0, secs - 2)),):
            m = _sh([sys.executable, "-I", "/opt/mtlib/hd_measure.py", mp4, str(t_a), str(t_b)])
            ln = next((x for x in m.stdout.splitlines() if x.startswith("HDM ")), None)
            res["pic"] = json.loads(ln[4:]) if ln else {"error": (m.stderr or m.stdout)[-400:]}
        subprocess.run(["cp", mp4, str(od / f"{c}.mp4")], check=True)
        info[c] = res
        print("MTFT_EVAL " + json.dumps({"tag": tag, "clip": c, "lse_c": res["sync"].get("lse_c"),
                                         "offset": res["sync"].get("offset"),
                                         "speech_lse_c": res["sync"].get("speech_lse_c_mean"),
                                         **{k: res["pic"].get(k) for k in ("silhouette_band", "mouth", "mouth_lapvar_760", "eyes")}}),
              flush=True)
    info["total_s"] = round(time.time() - t0, 1)
    (od / "result.json").write_text(json.dumps(info))
    work.commit()
    return info


class _Stop(BaseException):
    pass


@app.function(image=img, gpu="H100", cpu=8, memory=49152, timeout=11400,
              volumes={"/work": work, "/mtw": mtv.read_only()})
def train(C: dict) -> dict:
    """The official stage-2 loop from the live UNet. Changes to the official recipe (all documented in mt_ft.json):
    the whisper prompts get MuseTalk's PositionalEncoding (the live child and the official inference add it; the
    official train.py does not), the crop margin is centred on the live crop, checkpoints by wall time, hard stop."""
    import threading
    import torch
    T0 = time.time()
    P = C["train"]
    cap_s, every_s = float(P["cap_s"]), float(P["ckpt_every_s"])
    LOCK = threading.Lock()
    ST = {"step": 0, "t": 0}
    CK = []
    work.reload()
    torch.backends.cuda.matmul.allow_tf32 = True
    torch.backends.cudnn.allow_tf32 = True
    M = Path("/root/ftmodels")
    (M / "musetalkV15ft").mkdir(parents=True, exist_ok=True)
    (M / "syncnet").mkdir(parents=True, exist_ok=True)
    src = Path("/mtw/musetalk/models")
    for sub in ("sd-vae", "whisper"):
        (M / sub).symlink_to(src / sub)
    (M / "musetalkV15ft" / "musetalk.json").symlink_to(src / "musetalkV15" / "musetalk.json")
    (M / "musetalkV15ft" / "pytorch_model.bin").symlink_to(C.get("init_unet") or (src / "musetalkV15" / "unet.pth"))
    sn = Path(f"{ROOT}/models/latentsync_syncnet.pt")
    if not sn.exists():
        from huggingface_hub import hf_hub_download
        sn.parent.mkdir(parents=True, exist_ok=True)
        hf_hub_download("ByteDance/LatentSync", "latentsync_syncnet.pt", local_dir=str(sn.parent))
        work.commit()
    (M / "syncnet" / "latentsync_syncnet.pt").symlink_to(sn)
    os.chdir("/opt/MuseTalk")
    for ln_, tgt in (("models", M), ("dataset", Path(f"{ROOT}/data"))):
        if os.path.islink(ln_) or os.path.exists(ln_):
            os.remove(ln_)
        os.symlink(tgt, ln_)
    sys.path.insert(0, "/opt/MuseTalk")
    from omegaconf import OmegaConf
    cfg = OmegaConf.merge(OmegaConf.load("configs/training/stage2.yaml"), OmegaConf.create(P["cfg"]))
    import accelerate
    import train as T
    import musetalk.data.dataset as DS
    import musetalk.utils.training_utils as TU
    from musetalk.models.unet import PositionalEncoding
    DS.ensure_wav = lambda p, target_path=None: p  # our wavs are 16 kHz mono PCM already (the official one re-encodes
    # into one shared file from every loader worker at once)
    pe = PositionalEncoding(d_model=384).cuda()
    paf0 = T.process_audio_features

    def paf(cfg_, batch, wav2vec, bsz, num_frames, weight_dtype):
        x = paf0(cfg_, batch, wav2vec, bsz, num_frames, weight_dtype)  # (B, T, 10, 5, 384)
        b_, t_ = x.shape[:2]
        return pe(x.reshape(b_ * t_, -1, 384).float()).to(x.dtype).reshape(x.shape)
    T.process_audio_features = paf
    TU.process_audio_features = paf
    log0 = accelerate.Accelerator.log

    def logp(self, values, step=None, log_kwargs={}):  # noqa: B006
        ST.update({k: round(float(v), 5) for k, v in values.items()}, step=step, t=time.time())
        return log0(self, values, step=step, log_kwargs=log_kwargs)
    accelerate.Accelerator.log = logp
    save0 = T.save_models
    last = [time.time()]

    def prog():
        el = (time.time() - T0) / 60
        d = {"cairo": time.strftime("%I:%M %p", time.gmtime(time.time() + 7200)), "min": round(el, 1),
             "step": ST.get("step"), "l1": ST.get("l1_loss"), "vgg": ST.get("vgg_loss"), "sync": ST.get("sync_loss"),
             "gan": ST.get("gan_loss"), "lr": ST.get("lr"), "ckpts": [x["tag"] for x in CK],
             "gpu_mem_gb": round(torch.cuda.max_memory_allocated() / 2 ** 30, 1)}
        with LOCK:
            with open(f"{ROOT}/progress.jsonl", "a") as f:
                f.write(json.dumps(d) + "\n")
            Path(f"{ROOT}/ckpts.json").write_text(json.dumps(CK))
            work.commit()
        print("MTFT_PROG " + json.dumps(d), flush=True)

    def saver(accelerator, net, save_dir, global_step, cfg_, logger=None):
        el = time.time() - T0
        final = el >= cap_s
        if time.time() - last[0] >= every_s or final:
            import shutil
            save0(accelerator, net, save_dir, global_step, cfg_, logger=logger)  # official: <save_dir>/unet-<step>.pth
            p_ = f"{ROOT}/ckpt/unet-{global_step}.pth"
            with LOCK:
                Path(p_).parent.mkdir(parents=True, exist_ok=True)
                shutil.move(f"{save_dir}/unet-{global_step}.pth", p_)
                if Path(save_dir, "samples").exists():
                    shutil.copytree(Path(save_dir, "samples"), f"{ROOT}/samples", dirs_exist_ok=True)
                work.commit()
            last[0] = time.time()
            tag = f"s{global_step}"
            h = evalck.spawn(tag, p_, C)
            CK.append({"tag": tag, "path": p_, "step": int(global_step), "min": round(el / 60, 1), "call": h.object_id})
            print("MTFT_CKPT " + json.dumps(CK[-1]), flush=True)
            prog()
        if final:
            raise _Stop()
    T.save_models = saver
    stop = threading.Event()

    def ticker():
        while not stop.wait(float(P.get("progress_s", 120))):
            try:
                prog()
            except Exception as e:  # noqa: BLE001
                print("MTFT_PROG_ERR " + repr(e)[:200], flush=True)
    threading.Thread(target=ticker, daemon=True).start()
    print("MTFT_TRAIN_START " + json.dumps({"cap_s": cap_s, "every_s": every_s, "cfg": P["cfg"]}), flush=True)
    why = "done"
    try:
        T.main(cfg)
    except _Stop:
        why = "time cap"
    except Exception as e:  # noqa: BLE001
        import traceback
        why = "error: " + repr(e)[:300]
        print("MTFT_TRAIN_FAIL " + traceback.format_exc()[-2500:], flush=True)
    stop.set()
    prog()
    out = {"why": why, "min": round((time.time() - T0) / 60, 1), "ckpts": CK, "last": {k: ST.get(k) for k in ("step", "l1_loss", "sync_loss", "lr")}}
    print("MTFT_TRAIN_END " + json.dumps(out), flush=True)
    return out


@app.function(image=img, cpu=1, memory=2048, timeout=600, volumes={"/work": work})
def collect(tags: list, with_mp4: bool) -> dict:
    work.reload()
    files, res = {}, {}
    for t in tags or sorted(p.name for p in Path(f"{ROOT}/eval").iterdir()):
        d = Path(f"{ROOT}/eval/{t}")
        if (d / "result.json").exists():
            res[t] = json.loads((d / "result.json").read_text())
            files[f"eval_{t}.json"] = (d / "result.json").read_bytes()
            if with_mp4:
                for m in d.glob("*.mp4"):
                    files[f"eval_{t}_{m.name}"] = m.read_bytes()
    for nm in ("progress.jsonl", "ckpts.json"):
        if Path(ROOT, nm).exists():
            files[nm] = Path(ROOT, nm).read_bytes()
    for p in sorted(Path(DATA, "meta").glob("*.prep.json")) if Path(DATA, "meta").exists() else []:
        files[f"prep_{p.name}"] = p.read_bytes()
    return {"res": res, "files": files}


@app.function(image=img, cpu=8, memory=16384, timeout=2400)
def score_files(files: dict) -> dict:
    """Card-test recordings (bytes by name): the same lip sync scorer and picture measures as evalck."""
    out = {}
    for name, b in files.items():
        d = Path(f"/tmp/cs/{Path(name).stem}")
        import shutil
        shutil.rmtree(d, ignore_errors=True)
        d.mkdir(parents=True, exist_ok=True)
        (d / "lesson.mp4").write_bytes(b)
        res = {"sync": _sync(d)}
        m = _sh([sys.executable, "-I", "/opt/mtlib/hd_measure.py", str(d / "lesson.mp4"), "1", "14"])
        ln = next((x for x in m.stdout.splitlines() if x.startswith("HDM ")), None)
        res["pic"] = json.loads(ln[4:]) if ln else {"error": (m.stderr or m.stdout)[-400:]}
        out[name] = res
        print("MTFT_CARD " + json.dumps({"rec": name, "lse_c": res["sync"].get("lse_c"), "offset": res["sync"].get("offset"),
                                         "speech_lse_c": res["sync"].get("speech_lse_c_mean"),
                                         **{k: res["pic"].get(k) for k in ("silhouette_band", "mouth", "mouth_lapvar_760", "eyes")}}),
              flush=True)
    return out


def _table(res):
    rows = []
    for t, r in res.items():
        for c, v in r.items():
            if isinstance(v, dict) and "sync" in v:
                s, p = v["sync"], v.get("pic", {})
                rows.append(f"MTFT_ROW {t:<10} {c:<5} LSE-C {s.get('lse_c')} off {s.get('offset')} speech LSE-C "
                            f"{s.get('speech_lse_c_mean')} | silhouette {p.get('silhouette_band')} mouth diff "
                            f"{p.get('mouth')} mouth sharp {p.get('mouth_lapvar_760')}")
    return rows


@app.local_entrypoint()
def main(stage: str = "probe", cfg: str = "avatar-hybrid/mt_ft.json", out: str = "out"):
    C = json.loads(Path(cfg).read_text())
    o = Path(out)
    o.mkdir(parents=True, exist_ok=True)
    res = {}
    if stage in ("probe", "prep"):
        r = probe.remote(C)
        print("MTFT_PROBE " + json.dumps(r, default=str)[:6000], flush=True)
        (o / "probe.json").write_text(json.dumps(r, indent=1, default=str))
    if stage == "prep":
        jobs = [c if isinstance(c, dict) else {"name": c} for c in C["clips"]]  # a dict: {"name", "gf", "out"} (factory)
        names = [j.get("out") or j["name"] for j in jobs]
        infos = list(prep_clip.map(jobs, kwargs={"shift_s": C["shift_s"]}, return_exceptions=True))
        good = []
        for n, i in zip(names, infos):
            if isinstance(i, Exception):
                print(f"MTFT_PREP_FAIL {n} {i!r}"[:600], flush=True)
                continue
            if "error" in i:
                print(f"MTFT_PREP_SKIP {json.dumps(i)}", flush=True)
                continue
            good.append(n)
        (o / "prep.json").write_text(json.dumps([i if isinstance(i, dict) else repr(i) for i in infos], indent=1))
        ho = [h["name"] if isinstance(h, dict) else h for h in C["held_out"]]
        va = [n for n in (C.get("val") or ho) if n in good]  # "val": the shared training's held-out face is eval-only
        tr = [n for n in good if n not in ho and n not in va]
        print("MTFT_LISTS " + json.dumps(write_lists.remote(tr, va)), flush=True)
        if C.get("baseline", True):
            res["base"] = evalck.remote("base", "", C)
    if stage == "train":
        r = train.remote(C)
        (o / "train.json").write_text(json.dumps(r, indent=1))
        for ck in r.get("ckpts", []):  # the last checkpoints' evals still running: wait for them (the app ends with this)
            try:
                res[ck["tag"]] = modal.FunctionCall.from_id(ck["call"]).get(timeout=2400)
            except Exception as e:  # noqa: BLE001
                print(f"MTFT_EVAL_WAIT_FAIL {ck['tag']} {e!r}"[:300], flush=True)
    if stage == "eval":
        for t, p in C.get("eval", {}).items():
            res[t] = evalck.remote(t, p, C)
    if stage == "cardscore":  # recordings of card-test runs, downloaded by the workflow into card/<run>/
        fs = {f"{p.parent.parent.name}_{p.name}": p.read_bytes() for p in sorted(Path("card").glob("*/load/load*_room*.mp4"))}
        print("MTFT_CARD_FILES " + json.dumps({k: len(v) for k, v in fs.items()}), flush=True)
        r = score_files.remote(fs)
        (o / "cardscore.json").write_text(json.dumps(r, indent=1))
    if stage in ("prep", "train", "eval", "collect"):
        cr = collect.remote(C.get("collect_tags", []), C.get("collect_mp4", True))
        for k, v in cr["files"].items():
            (o / k).write_bytes(v)
        for ln in _table(cr["res"]):
            print(ln, flush=True)
    print("MTFT_DONE " + stage, flush=True)
