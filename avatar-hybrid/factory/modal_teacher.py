"""The teacher factory's Modal side (NEW workspace, MODAL2). Never imported by the dry run (factory/run.py plans
without Modal). One ephemeral app per stage run, named avatar-fac-<id>-<stage> (the budget guard bills by that prefix);
never a deploy. Reuses genfoot.py's app and functions (LongCat talk, Wan2.2 Listen, facenet QC) with the teacher's own
start image, and the live child code (musetalk_live.py via speak_eval.py) for the offline eval render.

  FAC_STAGE=footage  modal run avatar-hybrid/factory/modal_teacher.py::factory_main --spec spec.json --out out (c)
  FAC_STAGE=listen   ...  (stage e, first half: the blink clip + the canvas-space calm clip; run.py then builds the
                           still set and its materials with mt_hd.py still / chainprep)
  FAC_STAGE=eval     ...  (stage f: renders only; the measures run on the runner, factory/metrics.py)
spec.json is written by factory/run.py. Every function prints SPEND lines (list prices). No secret is read or printed.
"""
import json
import os
import sys
import time
from pathlib import Path

HERE = Path(__file__).resolve().parent
AH = HERE.parent
sys.path[:0] = [str(AH), "/root"]  # here: avatar-hybrid; in a container: /root (genfoot.py is added there)
STAGE = os.environ.get("FAC_STAGE", "footage")
os.environ["GF_STAGE"] = {"footage": "factory_talk", "listen": "factory_listen"}.get(STAGE, "factory_none")
os.environ.setdefault("GF_APP", os.environ.get("FAC_APP", "avatar-fac-unnamed"))

import modal  # noqa: E402

import genfoot as G  # noqa: E402  (its app, images and functions; GF_STAGE picks which images are built)

app = G.app
work = G.work
mtv = modal.Volume.from_name("avatar-light-musetalk")
MT_REV = "c7513c27150a86d8c11222a5058940269fd06196"  # MuseTalk at the commit the live child runs

# Modal mounts only the entrypoint (this file) by itself; genfoot.py, imported at the top, is added to every image here
GF_SRC = (str(AH / "genfoot.py"), "/root/genfoot.py")
cpu_img = (modal.Image.debian_slim(python_version="3.11").apt_install("ffmpeg", "libgl1", "libglib2.0-0")
           .pip_install("numpy==1.26.4", "opencv-python-headless==4.10.0.84", "Pillow==10.4.0", "mediapipe==0.10.15")
           .add_local_file(*GF_SRC))
mt_img = modal.Image.debian_slim().add_local_file(*GF_SRC)
if modal.is_local() and STAGE == "eval":  # speak_render.py's image: the live child code at the live pins
    mt_img = (
        modal.Image.debian_slim(python_version="3.11")
        .apt_install("git", "ffmpeg", "libgl1", "libglib2.0-0")
        .pip_install("torch==2.4.1", "torchvision==0.19.1", index_url="https://download.pytorch.org/whl/cu121")
        .pip_install("diffusers==0.30.2", "transformers==4.39.2", "accelerate==0.28.0", "huggingface_hub==0.30.2",
                     "numpy==1.26.4", "opencv-python-headless==4.10.0.84", "librosa==0.11.0", "soundfile==0.12.1",
                     "einops==0.8.1", "omegaconf==2.3.0", "scipy==1.13.1", "Pillow==10.4.0")
        .run_commands(f"git clone -q https://github.com/TMElyralab/MuseTalk /opt/MuseTalk && cd /opt/MuseTalk && "
                      f"git checkout -q {MT_REV}", "rm -rf /work && mkdir -p /work")
        .env({"PYTHONUNBUFFERED": "1", "TOKENIZERS_PARALLELISM": "false"})
        .add_local_file(str(AH / "hyb" / "lips.py"), "/opt/mtlib/lips.py")
        .add_local_file(str(AH / "hyb" / "livemotion.py"), "/opt/mtlib/livemotion.py")
        .add_local_file(str(AH / "musetalk_live.py"), "/opt/mtlib/musetalk_live.py")
        .add_local_file(str(AH / "speak_eval.py"), "/opt/mtlib/speak_eval.py")
        .add_local_file(*GF_SRC))


# ------------------------------------------------------------------------------------------------ probe (CPU, cents)
@app.function(image=cpu_img, cpu=1, memory=2048, timeout=300, volumes={"/work": work})
def probe(paths: list) -> dict:
    """Which of these volume paths exist (weights the generators need, the teacher's inputs)."""
    return {p: Path(p).exists() for p in paths}


# ------------------------------------------------------------------------------------------------ listen -> canvas
@app.function(image=cpu_img, cpu=4, memory=16384, timeout=1200, volumes={"/work": work})
def canvas_clip(spec: dict) -> dict:
    """The Wan2.2 blink clip (544x704 crop space, 16 fps) -> the teacher's canvas (1100x550) at 25 fps: each frame
    placed by the crop -> canvas affine (from stage a) over the canvas, inside the crop's footprint with a feathered
    edge (the wall and shoulders outside it are the canvas'). -> <calm_dir>/g_listen.mp4 + meta.json (the layout
    mt_hd.py build_still reads). The blink: eye opening per frame (FaceMesh) in the calibrated eye region; the deepest
    closing with 3 frames either side is the blink segment [b0, b1]."""
    import subprocess

    import cv2
    import mediapipe as mp
    import numpy as np
    m = G.Meter("canvas_clip", 4, 16)
    work.reload()
    src, dst = spec["listen_mp4"], Path(spec["calm_dir"])
    dst.mkdir(parents=True, exist_ok=True)
    cw, ch = spec["crop_size"]
    r = subprocess.run(["ffmpeg", "-v", "error", "-i", src, "-vf", "minterpolate=fps=25:mi_mode=mci:mc_mode=aobmc:me_mode=bidir:vsbmc=1",
                        "-f", "rawvideo", "-pix_fmt", "rgb24", "-"], capture_output=True, check=True)
    clip = np.frombuffer(r.stdout, np.uint8).reshape(-1, ch, cw, 3)
    base = cv2.cvtColor(cv2.imread(spec["canvas_png"]), cv2.COLOR_BGR2RGB).astype(np.float32)
    H, W = base.shape[:2]
    sc, sx, sy = spec["crop_st"]  # crop = sc * photo + (sx, sy)
    vc, vx, vy = spec["canvas_st"]  # canvas = vc * photo + (vx, vy)
    k = vc / sc  # crop -> canvas: canvas = k * crop + (vx - k * sx, vy - k * sy)
    M = np.float32([[k, 0, vx - k * sx], [0, k, vy - k * sy]])
    fe = 12.0
    wm = np.ones((ch, cw), np.float32)
    wm *= np.clip((np.arange(cw) + 0.5) / fe, 0, 1)[None] * np.clip((cw - np.arange(cw) - 0.5) / fe, 0, 1)[None]
    wm *= np.clip((ch - np.arange(ch) - 0.5) / fe, 0, 1)[:, None]  # top edge is the frame's own: no feather
    wmc = cv2.warpAffine(wm, M, (W, H), flags=cv2.INTER_LINEAR, borderValue=0)[..., None]
    out = np.empty((len(clip), H, W, 3), np.uint8)
    for i, f in enumerate(clip):
        fc = cv2.warpAffine(f, M, (W, H), flags=cv2.INTER_AREA if k < 1 else cv2.INTER_CUBIC, borderMode=cv2.BORDER_REPLICATE)
        out[i] = (fc.astype(np.float32) * wmc + base * (1 - wmc)).round().clip(0, 255).astype(np.uint8)
    subprocess.run(["ffmpeg", "-v", "error", "-y", "-f", "rawvideo", "-pix_fmt", "rgb24", "-s", f"{W}x{H}", "-r", "25", "-i", "-",
                    "-c:v", "libx264", "-crf", "8", "-preset", "medium", "-pix_fmt", "yuv444p", str(dst / "g_listen.mp4")],
                   input=np.ascontiguousarray(out).tobytes(), check=True)
    op = []
    with mp.solutions.face_mesh.FaceMesh(static_image_mode=False, max_num_faces=1, refine_landmarks=True) as fm:
        for f in out:
            res = fm.process(f)
            if not res.multi_face_landmarks:
                op.append(np.nan)
                continue
            L = np.array([[p.x * W, p.y * H] for p in res.multi_face_landmarks[0].landmark])
            e = lambda a, b, c, d: np.linalg.norm(L[a] - L[b]) / max(1.0, np.linalg.norm(L[c] - L[d]))  # noqa: E731
            op.append((e(159, 145, 33, 133) + e(386, 374, 362, 263)) / 2)
    op = np.array(op)
    med = float(np.nanmedian(op))
    kmin = int(np.nanargmin(op))
    blinked = bool(op[kmin] < 0.6 * med)
    closed = np.where(np.nan_to_num(op, nan=med) < 0.85 * med)[0]
    seg = [kmin, kmin]
    while seg[0] - 1 in closed:
        seg[0] -= 1
    while seg[1] + 1 in closed:
        seg[1] += 1
    b0, b1 = max(1, seg[0] - 3), min(len(out) - 1, seg[1] + 3)
    hd = {"w": W, "h": H, "x0_1080": 0, "head_cx": int(spec["head_cx"]), "head_h": int(spec["head_h"]), "scale": 1.25,
          "frames": int(len(out)), "src": src, "teacher": spec["teacher"], "made": time.strftime("%Y-%m-%d %H:%M:%S UTC", time.gmtime())}
    (dst / "meta.json").write_text(json.dumps(hd))
    work.commit()
    ok_, png = cv2.imencode(".png", np.concatenate([out[0], out[kmin]], 1)[..., ::-1])
    return m.done({"frames": int(len(out)), "blink": [int(b0), int(b1)], "blinked": blinked,
                   "open_median": round(med, 3), "open_min": round(float(op[kmin]), 3), "files": {"canvas_clip.png": png.tobytes()}})


# ------------------------------------------------------------------------------------------------ eval render (L4)
@app.function(image=mt_img, gpu="L4", cpu=4, memory=16384, timeout=1800,
              volumes={"/work": work, "/mtw": mtv.read_only()})
def render(spec: dict, wav: bytes) -> dict:
    """The demo speech through the LIVE child code (speak_eval.py: musetalk_live.Engine + Lesson, the calmlive still
    set, live motion, StillSched blinks), once per variant {name, unet, live_motion}: before (the released UNet) and
    after (the teacher's UNet). -> {name: mp4 bytes} at the head window (632x550, 20 fps, with the audio)."""
    import subprocess
    m = G.Meter("render", 4, 16, "L4")
    Path("/tmp/a.wav").write_bytes(wav)
    meta = json.loads(Path(spec["hd_dir"], "meta.json").read_text())
    out, info = {}, {}
    for v in spec["variants"]:
        cfg = {"dir": spec["hd_dir"], "names": meta["names"], "mat": f"/mtw/{spec['hd_mat']}/lib.npz", "w": int(meta["w"]),
               "h": int(meta["h"]), "face_px": 256, "models": "/mtw/musetalk/models", "lessons": 1,
               "brow_attack": 0.2, "brow_release": 0.06, "brow_level_ema": 0.35, "stab": False, "live_motion": v["live_motion"]}
        job = {"wav": "/tmp/a.wav", "out": f"/tmp/{v['name']}.mp4", "head_cx": int(meta["head_cx"]), "head_h": int(meta["head_h"]),
               "blink": meta.get("blink", [1, 11])}
        env = {**os.environ, "HF_HOME": "/mtw/hf", "HF_HUB_OFFLINE": "1", "MT_GRAPHS": "0", "MT_UNET": v.get("unet") or ""}
        r = subprocess.run([sys.executable, "/opt/mtlib/speak_eval.py", json.dumps(cfg), json.dumps(job)], cwd="/opt/MuseTalk",
                           env=env, capture_output=True, text=True)
        line = next((ln for ln in r.stderr.splitlines() if ln.startswith("SPEAK_EVAL_DONE")), None)
        info[v["name"]] = {"rc": r.returncode, "done": line[16:300] if line else r.stderr[-1200:]}
        print(f"FAC_RENDER {v['name']} rc {r.returncode} " + (line or r.stderr[-1200:]), flush=True)
        if r.returncode == 0:
            out[v["name"]] = Path(f"/tmp/{v['name']}.mp4").read_bytes()
    return m.done({"files": out, "info": info})


# ------------------------------------------------------------------------------------------------ our voice service
def _mood(s):  # demo/demo_tts.py (backend ourVoice.moodOf without a gesture)
    import re
    s = re.sub("[ً-ْٰ]", "", s)
    if re.search(r"[?؟]\s*$", s):
        return "curious"
    if re.search(r"(أحسنت|ممتاز|رائع|برافو|شاطر|well done|great job|excellent|perfect|awesome)", s, re.I):
        return "happy"
    if re.search(r"(لا بأس|مش مشكلة|حاول مرة|جرب تاني|no problem|try again|that's okay)", s, re.I):
        return "gentle"
    return "calm"


def _max_s(s):  # backend ourVoice.expectedMaxSeconds
    import re
    letters = len(re.sub(r"\s+", " ", re.sub("[ً-ْٰـ]", "", s)).strip())
    return min(60, max(3, -(-(2 * 100 + letters * 14) // 100)))


def speak(sentences, lang, gender, gap_s=0.35):
    """16 kHz mono int16 PCM bytes of the sentences in the live voice (the deployed enara-voice, as lessons call it),
    with gap_s of silence between sentences."""
    V = modal.Cls.from_name("enara-voice", "Voice")()
    pcm = b""
    for s in sentences:
        b = b"".join(V.speak.remote_gen(s, gender=gender, mood=_mood(s), lang=lang, fmt="pcm_16000", max_seconds=float(_max_s(s))))
        pcm += b + b"\0\0" * int(gap_s * 16000)
        print(f"FAC_TTS {lang}_{gender} {len(b) / 32000:5.2f}s {s[:50]}", flush=True)
    return pcm


def wav_bytes(pcm):
    import io
    import wave
    b = io.BytesIO()
    with wave.open(b, "wb") as w:
        w.setnchannels(1)
        w.setsampwidth(2)
        w.setframerate(16000)
        w.writeframes(pcm)
    return b.getvalue()


def voice_refs(gender):
    """The live voice's reference clips for this gender (enara-voice reads /work/voice/refs/<lang>_<g>_calm.wav from
    this same volume); {path: exists}."""
    return probe.remote([f"/work/voice/refs/{lang}_{gender}_calm.wav" for lang in ("ar", "en")])


# ------------------------------------------------------------------------------------------------ stage drivers
def footage(S, O):
    """Stage c: speech per clip (our voice), LongCat talking clips (spend-checked, at most `parallel` at once), QC."""
    need = [f"{G.LC}/LongCat-Video-Avatar-1.6", f"{G.LC}/LongCat-Video-Avatar-1.6/loraB/lora.safetensors", S["crop_vol"]]
    pr = probe.remote(need)
    print("FAC_PROBE " + json.dumps(pr), flush=True)
    if not all(pr.values()):
        print("FAC_STOP the new workspace lacks what the footage needs (LongCat weights or the teacher's crop): "
              + json.dumps([k for k, v in pr.items() if not v]), flush=True)
        return {"ok": False, "why": "missing on the volume", "probe": pr}
    g = S["gender"]
    vs = voice_refs(g)
    if not all(vs.values()):
        print(f"FAC_STOP the live voice has no {g} reference: {vs}", flush=True)
        return {"ok": False, "why": f"voice {g} missing", "voices": vs}
    root, cap = S["foot"], float(S["cap_usd"])
    jobs = []
    for c in S["clips"]:
        pcm = speak(c["sentences"], "en" if c["lang"] == "en" else "ar", g)
        jobs.append(dict(tag=c["name"], crop=[0, 0, *S["crop_size"]], start=S["crop_vol"], resolution=S["resolution"],
                         segments=S["segments"], prompt=S["prompt"], wav_b=wav_bytes(pcm)))
    queue, running, spent, res = list(jobs), [], 0.0, []
    per = float(S["est_clip_usd"])
    while queue or running:
        while queue and len(running) < S["parallel"]:
            if spent + (len(running) + 1) * per > cap:
                print(f"FAC_TALK_STOP budget: ${spent:.2f} spent, {len(running)} running, {len(queue)} left", flush=True)
                queue = []
                break
            j = queue.pop(0)
            running.append((j["tag"], G.talk.spawn(j, root)))
        keep = []
        for tag, fc in running:
            try:
                r = fc.get(timeout=5)
            except (TimeoutError, modal.exception.TimeoutError):
                keep.append((tag, fc))
                continue
            except Exception as e:  # noqa: BLE001
                r = {"tag": tag, "error": repr(e)[:400]}
            spent += r.get("usd", 0)
            res.append(r)
            print("FAC_TALK " + json.dumps(r)[:1200] + f" (spent ${spent:.2f})", flush=True)
        running = keep
        time.sleep(20)
    clips = [{"name": c["name"], "kind": "talk", "video": f"{root}/talk/{c['name']}.mp4", "wav": f"{root}/talk/{c['name']}.wav",
              "patch": [10, 10, 130, 130], "start": S["crop_vol"]} for c in S["clips"]]
    qc = list(G.qc_clip.map(clips, kwargs={"rules": S["qc_rules"]}, return_exceptions=True))
    qc = [{k: v for k, v in q.items() if not k.startswith("_")} if isinstance(q, dict) else {"pass": False, "why": [repr(q)[:200]]}
          for q in qc]
    spent += sum(q.get("usd", 0) for q in qc)
    good = [q["name"] for q in qc if q.get("pass")]
    out = {"ok": len(good) >= 3, "talk": res, "qc": qc, "pass": good, "secs_pass": round(sum(q.get("secs", 0) for q in qc if q.get("pass")), 1),
           "usd": round(spent, 3)}
    (O / "footage.json").write_text(json.dumps(out, indent=1, default=str))
    print("FAC_FOOTAGE " + json.dumps({k: out[k] for k in ("ok", "pass", "secs_pass", "usd")}), flush=True)
    return out


def listen(S, O):
    """Stage e, first half: ONE Wan2.2 blink clip from the teacher's crop (first and last frame = the crop), then the
    calm clip in his canvas (canvas_clip). The still set + materials follow (run.py: mt_hd.py still, chainprep)."""
    need = [f"{G.A14B_PREP}/done.json", S["crop_vol"], S["canvas_vol"]]
    pr = probe.remote(need)
    print("FAC_PROBE " + json.dumps(pr), flush=True)
    if not all(pr.values()):
        print("FAC_STOP missing on the volume: " + json.dumps([k for k, v in pr.items() if not v]), flush=True)
        return {"ok": False, "why": "missing on the volume", "probe": pr}
    job = {"name": "blink", "seed": 4242, "action": S["action"]}
    r = G.Listen().gen.remote([job], S["foot"], S["common"], S["scene"], S["frames"], S["cap_usd"], S["est_usd"], None, S["crop_vol"])
    print("FAC_LISTEN " + json.dumps(r, default=str)[:1500], flush=True)
    gen = next((x for x in r if x.get("name") == "blink"), {})
    if not gen.get("video"):
        return {"ok": False, "why": "no blink clip", "gen": r}
    c = canvas_clip.remote({**S, "listen_mp4": gen["video"]})
    for k, v in c.pop("files", {}).items():
        (O / k).write_bytes(v)
    out = {"ok": c["blinked"], "gen": r, "canvas": c, "usd": round(sum(x.get("usd", 0) for x in r if x.get("_container")) + c["usd"], 3)}
    (O / "listen.json").write_text(json.dumps(out, indent=1, default=str))
    print("FAC_CANVAS " + json.dumps(c), flush=True)
    return out


def evaluate(S, O):
    """Stage f, renders: the fixed demo in the teacher's voice, then before / after through the live child."""
    vs = voice_refs(S["gender"])
    if not all(vs.values()):
        print(f"FAC_STOP the live voice has no {S['gender']} reference: {vs}", flush=True)
        return {"ok": False, "why": "voice missing", "voices": vs}
    parts, wavs = [], []
    for p in S["demo"]:
        pcm = speak(p["sentences"], p["lang"], S["gender"])
        wavs.append((p["name"], pcm))
    lead, mid, tail = b"\0\0" * int(0.6 * 16000), b"\0\0" * int(S["listen_s"] * 16000), b"\0\0" * int(0.8 * 16000)
    pcm = lead + wavs[0][1] + mid + wavs[1][1] + tail
    t = 0.6
    for (name, p), gap in zip(wavs, (S["listen_s"], 0.8)):
        parts.append({"name": name, "t0": round(t, 3), "secs": round(len(p) / 32000, 3)})
        t += len(p) / 32000 + gap
    w = wav_bytes(pcm)
    (O / "demo.wav").write_bytes(w)
    (O / "demo_parts.json").write_text(json.dumps(parts))
    r = render.remote(S, w)
    for k, v in r.pop("files", {}).items():
        (O / f"render_{k}.mp4").write_bytes(v)
    out = {"ok": all(i["rc"] == 0 for i in r["info"].values()), "parts": parts, **r}
    (O / "render.json").write_text(json.dumps(out, indent=1))
    return out


@app.local_entrypoint()
def factory_main(spec: str, out: str = "out"):
    S = json.loads(Path(spec).read_text())
    O = Path(out)
    O.mkdir(parents=True, exist_ok=True)
    fn = {"footage": footage, "listen": listen, "eval": evaluate}[STAGE]
    r = fn(S, O)
    print(f"FAC_DONE {STAGE} " + json.dumps({k: r.get(k) for k in ("ok", "why", "usd")}), flush=True)
    if not r.get("ok"):
        raise SystemExit(2)
