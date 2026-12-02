"""ENARA body step j1 (owner: go on everything, 2 Dec 2026): full-body training clips of the two fictional teachers
from their full-body Gemini portraits with Wan 2.2 TI2V-5B (Apache-2.0), on Modal H100.

    modal run avatar-body/wan_body.py --teacher f --out out/clips     # one H100 container, clips from wan.json

* Same model / revision / settings as branch claude/avatar-wan (diffusers WanImageToVideoPipeline, 704x1280
  portrait, 121 frames at 24 fps, 50 steps, CFG 5); weights from the existing Modal volume `avatar-wan-cache`.
* The portrait (848x1264, full body, arms in A-pose) is centre-cropped to the 0.55 aspect and resized.
* Clips land on the volume avatar-bodybench (/work/bodybench/wan/<teacher>/) and as Actions artifacts.
* No secrets are read or printed here.
"""
import json
import os
import time
from pathlib import Path

import modal

APP = os.environ.get("BODY_APP", "avatar-body-wan")
GPU = "H100"
GPU_USD_PER_S = 0.001097
MODEL_ID = "Wan-AI/Wan2.2-TI2V-5B-Diffusers"
MODEL_REV = "b8fff7315c768468a5333511427288870b2e9635"
W, H, FRAMES, FPS = 704, 1280, 121, 24
HERE = Path(__file__).parent

PEOPLE = {
    "f": ("A woman with dark brown hair pulled back into a low bun, wearing a long navy blazer over a cream top, "
          "dark navy trousers and black shoes", "she", "her"),
    "m2": ("A man with short black hair, wearing a navy blazer over a cream crew-neck T-shirt, dark trousers and "
           "dark shoes", "he", "his"),
}
COMMON = ("Full body visible from head to feet at all times, the whole person stays inside the frame. Same person, "
          "same face, same hair, same clothes, plain light grey studio background, soft even lighting, fixed camera, "
          "no camera movement, no zoom, no cuts, photorealistic, natural speed.")
CLIPS = {
    "turn": "{who} slowly turns around in place a full circle, showing the side, the back and the other side, then "
            "faces the camera again. The arms hang relaxed slightly away from the body.",
    "turn_b": "{who} slowly turns in place to {her} left to show {her} back, keeps turning all the way round and "
              "ends facing the camera. Calm, the arms slightly away from the body.",
    "raise": "{who} faces the camera and slowly raises both arms up above the head, then slowly lowers them out to "
             "the sides to shoulder height, then back down, palms open, fingers visible.",
    "point": "{who} is a teacher standing beside a board that is outside the frame. {She} raises {her} right arm and "
             "points high up and to the side with the index finger, then points lower, then lowers the arm.",
    "point_b": "{who} is a teacher who points with {her} left arm to the side at shoulder height, holds it, then "
               "points with the right arm to the other side, then lowers both arms.",
    "write": "{who} is a teacher who turns slightly to {her} right and mimes writing on an invisible whiteboard at "
             "shoulder height with {her} right hand, moving the hand left to right as if writing a line of text, "
             "then turns back to the camera.",
    "talk": "{who} is a teacher talking to the camera and explaining something with natural hand gestures, both "
            "hands moving in front of the body at chest height, open palms, counting on the fingers.",
    "talk_b": "{who} is a teacher talking to the class with expressive gestures, turning the upper body a little "
              "to the left and to the right while speaking, hands moving naturally.",
    "step": "{who} takes one slow step to the side, pauses, then steps back to the starting place, arms relaxed.",
    "idle": "{who} stands relaxed and still, breathing gently, shifting weight slightly from one foot to the "
            "other, hands relaxed by the sides, looking at the camera.",
}
NEGATIVE = ("different person, identity change, changing face, face morphing, changing clothes, different outfit, "
            "distorted body, extra limbs, extra arms, extra hands, extra fingers, missing hands, fused fingers, "
            "extra people, second person, props, objects in hands, cropped feet, cut off head, out of frame, camera "
            "movement, zoom in, zoom out, panning, camera shake, cut, scene change, background change, patterned "
            "background, text, watermark, logo, subtitles, harsh shadows, dramatic lighting, blurry, low quality, "
            "jpeg artifacts, flicker, static image, frozen frame, cartoon, painting, 3d render, CGI")


def prompt_for(teacher: str, clip: str) -> str:
    who, she, her = PEOPLE[teacher]
    return CLIPS[clip].format(who=who, She=she.capitalize(), she=she, her=her) + " " + COMMON


app = modal.App(APP)
cache = modal.Volume.from_name("avatar-wan-cache").read_only()
work = modal.Volume.from_name("avatar-bodybench", create_if_missing=True)
image = (
    modal.Image.debian_slim(python_version="3.11")
    .apt_install("ffmpeg")
    .pip_install(
        "torch==2.8.0", "torchvision==0.23.0", "diffusers==0.35.2", "transformers==4.56.2", "accelerate==1.10.1",
        "huggingface_hub==0.34.4", "hf_transfer==0.1.9", "ftfy==6.3.1", "sentencepiece==0.2.1",
        "safetensors==0.6.2", "Pillow==11.3.0", "numpy==2.2.6",
    )
    .env({"HF_HOME": "/cache/hf", "HF_HUB_ENABLE_HF_TRANSFER": "1", "TOKENIZERS_PARALLELISM": "false"})
)


@app.cls(image=image, gpu=GPU, volumes={"/cache": cache, "/work": work}, timeout=1800, scaledown_window=2,
         max_containers=1, memory=65536)
class Wan:
    @modal.enter()
    def load(self):
        import torch
        from diffusers import AutoencoderKLWan, WanImageToVideoPipeline
        from huggingface_hub import snapshot_download

        self.t0 = time.time()
        path = snapshot_download(MODEL_ID, revision=MODEL_REV, local_files_only=True)
        vae = AutoencoderKLWan.from_pretrained(path, subfolder="vae", torch_dtype=torch.float32)
        self.pipe = WanImageToVideoPipeline.from_pretrained(path, vae=vae, torch_dtype=torch.bfloat16).to("cuda")
        self.load_s = round(time.time() - self.t0, 1)
        print(f"model loaded in {self.load_s}s", flush=True)

    @modal.method()
    def gen(self, teacher: str, clip: str, portrait: bytes, prompt: str, seed: int, steps: int, guidance: float):
        import io
        import subprocess

        import numpy as np
        import torch
        from PIL import Image

        im = Image.open(io.BytesIO(portrait)).convert("RGB")
        cw = int(round(im.height * W / H))  # centre crop to the 704:1280 aspect, full height kept
        x0 = max(0, (im.width - cw) // 2)
        img = im.crop((x0, 0, x0 + min(cw, im.width), im.height)).resize((W, H), Image.LANCZOS)
        t = time.time()
        frames = self.pipe(image=img, prompt=prompt, negative_prompt=NEGATIVE, height=H, width=W, num_frames=FRAMES,
                           num_inference_steps=steps, guidance_scale=guidance, output_type="np",
                           generator=torch.Generator("cuda").manual_seed(seed)).frames[0]
        gen_s = round(time.time() - t, 1)
        arr = (np.clip(frames, 0, 1) * 255).round().astype(np.uint8)
        dst = Path(f"/work/bodybench/wan/{teacher}/{clip}.mp4")
        dst.parent.mkdir(parents=True, exist_ok=True)
        enc = subprocess.run(
            ["ffmpeg", "-y", "-hide_banner", "-loglevel", "error", "-f", "rawvideo", "-pix_fmt", "rgb24", "-s",
             f"{W}x{H}", "-r", str(FPS), "-i", "-", "-c:v", "libx264", "-preset", "slow", "-crf", "14", "-pix_fmt",
             "yuv420p", "-movflags", "+faststart", f"/tmp/{clip}.mp4"], input=arr.tobytes(), capture_output=True)
        if enc.returncode != 0:
            from diffusers.utils import export_to_video
            export_to_video(list(arr), f"/tmp/{clip}.mp4", fps=FPS)
        data = Path(f"/tmp/{clip}.mp4").read_bytes()
        dst.write_bytes(data)
        work.commit()
        return {"mp4": data, "gen_s": gen_s, "container_s": round(time.time() - self.t0, 1)}


@app.local_entrypoint()
def main(teacher: str = "f", out: str = "out/clips"):
    run = json.loads((HERE / "wan.json").read_text())
    clips = run["clips"][teacher]
    portrait = (HERE / "inputs" / f"teacher_{teacher}_front.jpg").read_bytes()
    os.makedirs(out, exist_ok=True)
    wan = Wan()
    t0 = time.time()
    for clip, seed in clips.items():
        prompt = prompt_for(teacher, clip)
        print(f"[{teacher}/{clip}] seed={seed}: {prompt}", flush=True)
        r = wan.gen.remote(teacher, clip, portrait, prompt, int(seed), int(run["steps"]), float(run["guidance"]))
        Path(out, f"teacher_{teacher}_{clip}.mp4").write_bytes(r.pop("mp4"))
        print(f"[{teacher}/{clip}] gen {r['gen_s']}s, container {r['container_s']}s", flush=True)
    wall = time.time() - t0
    print(f"cost ${(wall + 30) * GPU_USD_PER_S * 1.05:.3f} (H100 wall {wall:.0f}s incl. load, +5 % CPU/RAM)")
