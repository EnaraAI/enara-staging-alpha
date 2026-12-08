"""Offline before / after of the speech-driven head motion (claude/lms-avatar-speakmotion, 8 Dec): the live child code
(speak_eval.py) with today's live_motion and with live_motion.speak, checkpoint 4, the calmlive still set, on the
same audio; new Modal workspace (MODAL2), ephemeral app avatar-speak-render (L4). No secret is read or printed.
modal run avatar-hybrid/speak_render.py --cfg avatar-hybrid/speakmotion.json --out out"""
import json
import os
import subprocess
import sys
from pathlib import Path

import modal

HERE = Path(__file__).resolve().parent
app = modal.App(os.environ.get("SR_APP", "avatar-speak-render"))
work = modal.Volume.from_name("avatar-hybrid-work")
mtv = modal.Volume.from_name("avatar-light-musetalk")
MT_REV = "c7513c27150a86d8c11222a5058940269fd06196"
img = (
    modal.Image.debian_slim(python_version="3.11")
    .apt_install("git", "ffmpeg", "libgl1", "libglib2.0-0")
    .pip_install("torch==2.4.1", "torchvision==0.19.1", index_url="https://download.pytorch.org/whl/cu121")
    .pip_install("diffusers==0.30.2", "transformers==4.39.2", "accelerate==0.28.0", "huggingface_hub==0.30.2",
                 "numpy==1.26.4", "opencv-python-headless==4.10.0.84", "librosa==0.11.0", "soundfile==0.12.1",
                 "einops==0.8.1", "omegaconf==2.3.0", "scipy==1.13.1", "Pillow==10.4.0")
    .run_commands(f"git clone -q https://github.com/TMElyralab/MuseTalk /opt/MuseTalk && cd /opt/MuseTalk && git checkout -q {MT_REV}",
                  "rm -rf /work && mkdir -p /work")
    .env({"PYTHONUNBUFFERED": "1", "TOKENIZERS_PARALLELISM": "false"})
    .add_local_file(str(HERE / "hyb" / "lips.py"), "/opt/mtlib/lips.py")
    .add_local_file(str(HERE / "hyb" / "livemotion.py"), "/opt/mtlib/livemotion.py")
    .add_local_file(str(HERE / "musetalk_live.py"), "/opt/mtlib/musetalk_live.py")
    .add_local_file(str(HERE / "speak_eval.py"), "/opt/mtlib/speak_eval.py")
)


@app.function(image=img, gpu="L4", cpu=4, memory=16384, timeout=1500, volumes={"/work": work, "/mtw": mtv.read_only()})
def render(C: dict, wav: bytes) -> dict:
    Path("/tmp/a.wav").write_bytes(wav)
    meta = json.loads(Path(C["hd_dir"], "meta.json").read_text())
    out = {}
    for name, lm in C["variants"].items():
        cfg = {"dir": C["hd_dir"], "names": meta["names"], "mat": f"/mtw/{C['hd_mat']}/lib.npz", "w": int(meta["w"]),
               "h": int(meta["h"]), "face_px": 256, "models": "/mtw/musetalk/models", "lessons": 1,
               "brow_attack": 0.2, "brow_release": 0.06, "brow_level_ema": 0.35, "stab": False, "live_motion": lm}
        job = {"wav": "/tmp/a.wav", "out": f"/tmp/{name}.mp4", "head_cx": int(meta["head_cx"]), "head_h": int(meta["head_h"]),
               "blink": meta.get("blink", [1, 11])}
        env = {**os.environ, "HF_HOME": "/mtw/hf", "HF_HUB_OFFLINE": "1", "MT_GRAPHS": "0", "MT_UNET": C["unet"]}
        r = subprocess.run([sys.executable, "/opt/mtlib/speak_eval.py", json.dumps(cfg), json.dumps(job)], cwd="/opt/MuseTalk",
                           env=env, capture_output=True, text=True)
        line = next((ln for ln in r.stderr.splitlines() if ln.startswith("SPEAK_EVAL_DONE")), None)
        print(f"SPEAK_RENDER {name} rc {r.returncode} " + (line or r.stderr[-1500:]), flush=True)
        if r.returncode == 0:
            out[name] = Path(f"/tmp/{name}.mp4").read_bytes()
    return out


@app.local_entrypoint()
def main(cfg: str = "avatar-hybrid/speakmotion.json", out: str = "out"):
    C = json.loads(Path(cfg).read_text())
    r = render.remote(C, Path(C["wav_local"]).read_bytes())
    Path(out).mkdir(parents=True, exist_ok=True)
    for k, v in r.items():
        Path(out, f"speak_{k}.mp4").write_bytes(v)
    print("SPEAK_RENDER_DONE " + json.dumps({k: len(v) for k, v in r.items()}), flush=True)
