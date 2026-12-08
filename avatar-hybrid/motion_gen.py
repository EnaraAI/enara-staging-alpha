"""Speaking-motion base clips for the live head set (claude/lms-avatar-mt-finetune, motion plan step 1, owner GO 8 Dec).
Wan2.2 I2V-A14B + Lightning 4 steps, the factory's generator exactly as the listening clips (genfoot.py Listen), at the
same 544x704 head crop of start.png, first AND last frame = that crop (the clips chain with the listening set), mouth
closed (MuseTalk draws the mouth). Ephemeral app avatar-motion-gen, run by .github/workflows/avatar-motion.yml on a push
of avatar-hybrid/motion_gen.json; clips go to /work/genfoot/full/speak/<name>.mp4 (16 fps, kept if already there).
No secret is read or printed.
"""
import json
import os
import sys
import time
from pathlib import Path

import modal

HERE = Path(__file__).parent
EXT = HERE.parent / "ext" / "avatar-hybrid"  # factory sources at the pinned commit (workflow)
app = modal.App(os.environ.get("MG_APP", "avatar-motion-gen"))
work = modal.Volume.from_name("avatar-hybrid-work")
START = "/work/avbody2/start.png"
A14B_PREP = "/work/a14b_light_bf16"
RATE = 0.001097 + 8 * 0.0000131 + 64 * 0.00000222  # H100 + 8 cores + 64 GiB, $/s

wan_image = modal.Image.debian_slim()
if modal.is_local():
    wan_image = (  # genfoot.py's wan_image, unchanged
        modal.Image.debian_slim(python_version="3.11")
        .apt_install("ffmpeg", "libgl1", "libglib2.0-0")
        .pip_install(
            "torch==2.8.0", "torchvision==0.23.0", "diffusers==0.36.0", "transformers==4.57.1", "accelerate==1.10.1",
            "huggingface_hub==0.35.3", "hf_transfer==0.1.9", "ftfy==6.3.1", "sentencepiece==0.2.1",
            "safetensors==0.6.2", "Pillow==11.3.0", "numpy==2.2.6", "einops==0.8.1",
            "opencv-python-headless==4.12.0.88", "scipy==1.16.2",
        )
        .pip_install("peft==0.17.1")
        .env({"HF_HOME": "/work/hf", "HF_HUB_ENABLE_HF_TRANSFER": "1", "TOKENIZERS_PARALLELISM": "false",
              "PYTHONUNBUFFERED": "1"})
        .add_local_file(EXT / "hyb" / "wan.py", "/root/hyb/wan.py")
    )


def write_mp4(path, frames, fps):
    import subprocess

    import numpy as np
    frames = np.asarray(frames)
    n, h, w = frames.shape[:3]
    subprocess.run(["ffmpeg", "-y", "-hide_banner", "-loglevel", "error", "-f", "rawvideo", "-pix_fmt", "rgb24", "-s",
                    f"{w}x{h}", "-r", str(fps), "-i", "-", "-c:v", "libx264", "-preset", "slow", "-crf", "12",
                    "-pix_fmt", "yuv420p", "-movflags", "+faststart", str(path)], input=frames.tobytes(), check=True)


@app.cls(image=wan_image, gpu="H100", volumes={"/work": work}, timeout=2400, scaledown_window=2, max_containers=1,
         memory=65536, cpu=8, retries=0)
class Gen:
    @modal.enter()
    def load(self):
        sys.path.insert(0, "/root")
        from hyb.wan import WanBig
        self.t0, self.err = time.time(), None
        try:
            info = json.loads(Path(A14B_PREP, "done.json").read_text())
            self.g = WanBig(path=A14B_PREP, fused=info["fused_lightning"], lightning=True)
        except Exception as e:  # noqa: BLE001  (fail the call, never crash-loop a GPU container)
            self.err = repr(e)[:800]
            print("LOAD FAILED " + self.err, flush=True)
        self.load_s = round(time.time() - self.t0, 1)

    @modal.method()
    def gen(self, C: dict) -> list:
        import numpy as np
        import torch
        from PIL import Image

        from hyb.wan import A14B_FPS, NEGATIVE_B
        x0, y0, w, h = C["crop"]
        img = Image.open(START).convert("RGB").crop((x0, y0, x0 + w, y0 + h))
        s0 = np.asarray(img, np.float32)
        d = Path(C["root"])
        d.mkdir(parents=True, exist_ok=True)
        out, spent, per = [], self.load_s * RATE, float(C["est_clip_usd"])
        for j in C["jobs"]:
            if (d / f"{j['name']}.mp4").exists():
                out.append({"name": j["name"], "reused": True})
                continue
            if spent + per > float(C["budget_usd"]):
                out.append({"name": j["name"], "skipped": f"budget (${spent:.2f} spent, next ~${per:.2f})"})
                continue
            if self.err:
                out.append({"name": j["name"], "error": "A14B load failed: " + self.err})
                continue
            try:
                t = time.time()
                arr = self.g.gen(img, C["scene"] + j["action"] + " " + C["common"], int(j["seed"]), img.size[0],
                                 img.size[1], frames=int(C["frames"]), steps=4, negative=NEGATIVE_B, last=img)
                gs = time.time() - t
                per = gs * RATE
                spent += per
                write_mp4(d / f"{j['name']}.mp4", arr, A14B_FPS)
                work.commit()
                g = arr[:, ::4, ::4].astype(np.float32)
                r = {"name": j["name"], "gen_s": round(gs, 1), "frames": int(len(arr)), "usd": round(per, 3),
                     "start_mad": round(float(np.abs(arr[0] - s0).mean()), 2),
                     "end_mad": round(float(np.abs(arr[-1] - s0).mean()), 2),
                     "max_mad_from_start": round(float(np.abs(g - s0[::4, ::4]).mean((1, 2, 3)).max()), 2)}
                out.append(r)
                print("MG_CLIP " + json.dumps(r), flush=True)
            except Exception as e:  # noqa: BLE001
                out.append({"name": j["name"], "error": repr(e)[:600]})
                print("MG_FAIL " + j["name"] + " " + repr(e)[:300], flush=True)
            torch.cuda.empty_cache()
        print(f"MG_SPEND ${spent:.3f} (load {self.load_s}s)", flush=True)
        return out + [{"_container": True, "load_s": self.load_s, "usd": round(spent, 3)}]


@app.local_entrypoint()
def main(cfg: str = "avatar-hybrid/motion_gen.json", out: str = "out"):
    C = json.loads(Path(cfg).read_text())
    r = Gen().gen.remote(C)
    Path(out).mkdir(parents=True, exist_ok=True)
    Path(out, "motion_gen.json").write_text(json.dumps(r, indent=1))
    print("MG_DONE " + json.dumps(r)[:3000], flush=True)
