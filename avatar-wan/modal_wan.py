"""ENARA Path B, step 1 (owner said go, 2 Dec 2026): short training clips of the fictional teachers, made from
their Gemini portraits with Wan 2.2 (Apache-2.0) instead of Veo. The clips later train a per-person Gaussian head,
so identity, a fixed camera, a plain background and even lighting matter more than motion.

    modal run avatar-wan/modal_wan.py --stage fetch                      # CPU only: weights + import/load check
    modal run avatar-wan/modal_wan.py --stage gen --teacher f --out DIR  # one GPU container, clips from run.json

* Model: Wan-AI/Wan2.2-TI2V-5B-Diffusers (Apache-2.0) at a pinned HF revision, diffusers 0.35.2
  (WanImageToVideoPipeline, expand_timesteps from the model config). 720p for TI2V-5B is 704x1280 (portrait),
  121 frames at 24 fps (~5 s), 50 steps, CFG 5. I2V-A14B at 720p does not fit a ~$5 budget for 8+ clips
  (two 14B experts, ~4x the compute per clip), so the plan's fallback (TI2V-5B) is used.
* Weights are cached in the Modal volume `avatar-wan-cache`; a CPU function downloads them and loads the whole
  pipeline on CPU once (import + component check) before any GPU time.
* One H100, ephemeral app (`modal run`), named from $WAN_APP so the workflow can stop it by name afterwards;
  one model load per container, then one call per clip (each MP4 is written as soon as it is done).
* Per clip: GPU seconds of the generate call and an estimated cost; per container: load time and total time.
* No secrets are read or printed here; Modal reads MODAL_TOKEN_ID / MODAL_TOKEN_SECRET from the environment.
"""
import json
import os
import time
from pathlib import Path

import modal

APP = os.environ.get("WAN_APP", "avatar-wan")
GPU = "H100"
GPU_USD_PER_S = 0.001097  # Modal H100 list price, ~$3.95/h (CPU/RAM of the container are a few % on top)
MODEL_ID = "Wan-AI/Wan2.2-TI2V-5B-Diffusers"
MODEL_REV = "b8fff7315c768468a5333511427288870b2e9635"
W, H, FRAMES, FPS = 704, 1280, 121, 24
CROP = (134, 30, 714, 1085)  # head and shoulders from the 848x1264 portrait, aspect 0.55 = 704/1280
HERE = Path(__file__).parent

# ---------------------------------------------------------------------------------------------------------
# Prompts (English). The content per clip is the owner's spec; the common tail keeps identity and the set fixed.
# ---------------------------------------------------------------------------------------------------------
PEOPLE = {
    "f": ("A woman with dark brown hair pulled back into a low bun, wearing a navy blazer over a cream "
          "crew-neck top", "she", "her"),
    "m2": ("A man with short black hair, wearing a navy blazer over a cream crew-neck T-shirt", "he", "his"),
}
COMMON = ("Same person, same face, same hair, same clothes, plain light grey background, soft even lighting, "
          "fixed camera, no camera movement, no zoom, no cuts, photorealistic. Head and shoulders shot, the person "
          "stays centered in the frame.")
CLIPS = {
    # talking x4 (different mouth shapes, teeth visible)
    "talk": ("{who} is a teacher speaking calmly to the camera. {She} talks with natural mouth movement, lips opening "
             "and closing clearly with each word so {her} upper and lower teeth are visible. {She} blinks naturally "
             "and gives small gentle nods while looking straight into the lens."),
    "talk_b": ("{who} is a teacher speaking calmly to the camera, pronouncing each word clearly: the lips round "
               "forward on \"oo\" and \"o\" sounds and spread wide showing the teeth on \"ee\" sounds. {She} blinks "
               "naturally and keeps looking into the lens."),
    "talk_c": ("{who} is a teacher talking to the camera a little more animatedly, the mouth opening wider on vowels "
               "so the upper and lower teeth and the tongue are visible, and the lips pressing together on \"m\", "
               "\"b\" and \"p\" sounds. Natural blinks, small nods."),
    "talk_d": ("{who} is a teacher speaking slowly and clearly to the camera as if dictating a sentence to a class, "
               "the lower lip touching the upper teeth on \"f\" and \"v\" sounds, the teeth clearly visible while "
               "{she} speaks. Calm friendly face, natural blinks."),
    # slow head turns x2
    "turn": ("{who} first slowly turns {her} head to look toward the left side of the frame, about 30 degrees, "
             "then slowly turns {her} head all the way across to look toward the right side of the frame, about 30 "
             "degrees, then slowly comes back to face the camera. Both sides of the face are seen. Neutral relaxed "
             "face, mouth closed, shoulders still, only the head rotates."),
    "turn_ud": ("{who} slowly raises {her} chin and tilts {her} head up to look above the camera, about 15 degrees, "
                "then slowly lowers {her} chin and tilts {her} head down to look below the camera, about 15 degrees, "
                "then comes back to look straight into the camera. Eyes open, neutral relaxed face, mouth closed, "
                "shoulders still, only the head moves."),
    # expressions x2
    "expr": ("{who} looks into the camera with a warm smile that grows into a soft quiet laugh showing the teeth, "
             "then calms back to a gentle smile. The head stays facing the camera."),
    "expr_b": ("{who} looks into the camera and slowly changes facial expression: first a thoughtful look, then a "
               "slight frown of concentration, then eyebrows raised as if asking a question, then back to a neutral "
               "face. The head stays facing the camera, mouth mostly closed."),
    # wide mouth vowels x1
    "vowels": ("{who} faces the camera and slowly and clearly exaggerates vowel mouth shapes: a wide open \"aa\" "
               "showing the teeth and tongue, then rounded lips for \"oo\", then a wide spread \"ee\" showing the "
               "teeth, then back to a neutral closed mouth. The head stays still."),
    # talking with small head turns x2
    "talk2": ("{who} is a teacher explaining something while talking to the camera, mouth moving clearly with teeth "
              "visible, turning {her} head slightly left and right by about 15 degrees as {she} speaks, natural "
              "blinks, friendly engaged expression."),
    "talk2_b": ("{who} is a teacher talking to the camera with a friendly expression, nodding slightly and tilting "
                "{her} head a little to each side by about 10 to 15 degrees while speaking, lips and teeth clearly "
                "visible as {she} talks, natural blinks."),
    # neutral idle x1
    "idle": ("{who} sits still and looks calmly into the camera with a neutral relaxed face and closed mouth, "
             "breathing gently and blinking naturally a few times, with tiny natural head movements."),
}
NEGATIVE = ("different person, identity change, changing face, face morphing, distorted face, warped features, "
            "asymmetric eyes, deformed mouth, deformed teeth, blurry teeth, extra teeth, extra people, second person, "
            "extra faces, extra limbs, hands, hands in front of face, camera movement, zoom in, zoom out, panning, "
            "camera shake, cut, scene change, background change, patterned background, text, watermark, logo, "
            "subtitles, harsh shadows, dramatic lighting, overexposed, underexposed, blurry, low quality, jpeg "
            "artifacts, flicker, static image, frozen frame, cartoon, painting, 3d render, CGI")


def prompt_for(teacher: str, clip: str) -> str:
    who, she, her = PEOPLE[teacher]
    body = CLIPS[clip].format(who=who, She=she.capitalize(), she=she, her=her)
    return f"{body} {COMMON}"


app = modal.App(APP)
cache = modal.Volume.from_name("avatar-wan-cache", create_if_missing=True)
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
MARK = f"/cache/.wan_{MODEL_REV[:12]}_complete"
LOADED = f"/cache/.wan_{MODEL_REV[:12]}_cpu_load_ok"


# ---------------------------------------------------------------------------------------------------------
# CPU: weights + checks before any GPU time.
# ---------------------------------------------------------------------------------------------------------
@app.function(image=image, volumes={"/cache": cache}, timeout=3600, cpu=4, memory=49152)
def fetch() -> str:
    import subprocess

    t = time.time()
    import diffusers
    import torch
    from diffusers import AutoencoderKLWan, WanImageToVideoPipeline  # noqa: F401
    from huggingface_hub import snapshot_download

    log = {"diffusers": str(diffusers.__version__), "torch": str(torch.__version__)}
    enc = subprocess.run(["ffmpeg", "-hide_banner", "-encoders"], capture_output=True, text=True).stdout
    assert "libx264" in enc, "ffmpeg without libx264"
    print("import check ok:", log, flush=True)
    if not Path(MARK).exists():
        print(f"downloading {MODEL_ID}@{MODEL_REV[:12]} ...", flush=True)
        snapshot_download(MODEL_ID, revision=MODEL_REV, allow_patterns=[
            "model_index.json", "scheduler/*", "text_encoder/*", "tokenizer/*", "transformer/*", "vae/*"])
        Path(MARK).write_text(time.strftime("%F %T"))
        cache.commit()
    log["download_s"] = round(time.time() - t, 1)
    path = snapshot_download(MODEL_ID, revision=MODEL_REV, local_files_only=True)
    cfg = json.loads(Path(path, "model_index.json").read_text())
    assert cfg.get("expand_timesteps") is True, cfg
    log["size_gb"] = round(sum(p.stat().st_size for p in Path(path).rglob("*") if p.is_file()) / 1e9, 1)
    if not Path(LOADED).exists():
        # Full pipeline load on CPU: component classes, shapes and the tokenizer, without the GPU.
        t2 = time.time()
        vae = AutoencoderKLWan.from_pretrained(path, subfolder="vae", torch_dtype=torch.float32)
        pipe = WanImageToVideoPipeline.from_pretrained(path, vae=vae, torch_dtype=torch.bfloat16)
        log["components"] = {k: type(v).__name__ for k, v in pipe.components.items()}
        log["expand_timesteps"] = pipe.config.expand_timesteps
        ids = pipe.tokenizer(["a teacher"], return_tensors="pt").input_ids
        log["tokens"] = ids.shape[-1]
        log["cpu_load_s"] = round(time.time() - t2, 1)
        Path(LOADED).write_text(json.dumps(log, default=str))
        cache.commit()
    else:
        log["cpu_load"] = "ok (cached marker)"
    log["fetch_s"] = round(time.time() - t, 1)
    return json.dumps(log, default=str)  # plain JSON: the runner has no torch to unpickle torch types


# ---------------------------------------------------------------------------------------------------------
# GPU: one model load per container, one call per clip.
# ---------------------------------------------------------------------------------------------------------
@app.cls(image=image, gpu=GPU, volumes={"/cache": cache}, timeout=1500, scaledown_window=20, max_containers=1,
         memory=65536)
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
        self.gpu_name = torch.cuda.get_device_name(0)
        print(f"model loaded in {self.load_s}s on {self.gpu_name}", flush=True)

    @modal.method()
    def gen(self, portrait: bytes, prompt: str, negative: str, seed: int, steps: int, guidance: float) -> dict:
        import io
        import subprocess

        import numpy as np
        import torch
        from PIL import Image

        img = Image.open(io.BytesIO(portrait)).convert("RGB").crop(CROP).resize((W, H), Image.LANCZOS)
        t = time.time()
        torch.cuda.reset_peak_memory_stats()
        frames = self.pipe(
            image=img, prompt=prompt, negative_prompt=negative, height=H, width=W, num_frames=FRAMES,
            num_inference_steps=steps, guidance_scale=guidance, output_type="np",
            generator=torch.Generator("cuda").manual_seed(seed),
        ).frames[0]
        gen_s = round(time.time() - t, 1)
        arr = (np.clip(frames, 0, 1) * 255).round().astype(np.uint8)
        # MP4 to a file (the mp4 muxer cannot seek on a pipe, so +faststart fails there).
        dst = f"/tmp/clip_{seed}.mp4"
        enc = subprocess.run(
            ["ffmpeg", "-y", "-hide_banner", "-loglevel", "error", "-f", "rawvideo", "-pix_fmt", "rgb24", "-s",
             f"{W}x{H}", "-r", str(FPS), "-i", "-", "-c:v", "libx264", "-preset", "slow", "-crf", "14", "-pix_fmt",
             "yuv420p", "-movflags", "+faststart", dst],
            input=arr.tobytes(), capture_output=True,
        )
        if enc.returncode != 0:  # never lose a generated clip to an encoder problem: fall back to diffusers' writer
            print("ffmpeg failed:", enc.stderr.decode()[-800:], flush=True)
            from diffusers.utils import export_to_video

            export_to_video(list(arr), dst, fps=FPS)
        return {
            "mp4": Path(dst).read_bytes(), "gen_s": gen_s, "frames": int(arr.shape[0]), "size": [W, H],
            "peak_mem_gb": round(torch.cuda.max_memory_allocated() / 1e9, 1), "load_s": self.load_s,
            "container_s": round(time.time() - self.t0, 1), "gpu_name": self.gpu_name,
        }


@app.local_entrypoint()
def main(stage: str = "fetch", teacher: str = "f", out: str = "out/clips", run_id: str = "local", part: int = 0,
         parts: int = 1):
    if stage == "fetch":
        print(fetch.remote())
        return
    run = json.loads((HERE / "run.json").read_text())
    parts = int(run.get("parts", parts))  # run.json decides how many containers per teacher (1 or 2)
    clips = dict(list(run["clips"].get(teacher, {}).items())[part::parts])  # this container's share
    portrait = (HERE / "inputs" / f"teacher_{teacher}_portrait.jpg").read_bytes()
    os.makedirs(out, exist_ok=True)
    wan = Wan()
    timing = {"run_id": run_id, "teacher": teacher, "gpu_type": GPU, "usd_per_gpu_s": GPU_USD_PER_S,
              "model": f"{MODEL_ID}@{MODEL_REV[:12]}", "steps": run["steps"], "guidance": run["guidance"],
              "clips": {}}
    t0 = time.time()
    last = None
    for clip, seed in clips.items():
        prompt = prompt_for(teacher, clip)
        print(f"[{teacher}/{clip}] seed={seed} prompt: {prompt}", flush=True)
        t = time.time()
        r = wan.gen.remote(portrait, prompt, NEGATIVE, int(seed), int(run["steps"]), float(run["guidance"]))
        name = f"teacher_{teacher}_{clip}.mp4"
        Path(out, name).write_bytes(r.pop("mp4"))
        r.update(seed=seed, call_wall_s=round(time.time() - t, 1), est_gen_cost_usd=round(r["gen_s"] * GPU_USD_PER_S, 3),
                 prompt=prompt)
        timing["clips"][clip] = r
        last = r
        print(f"[{teacher}/{clip}] {name}: gen {r['gen_s']}s (~${r['est_gen_cost_usd']}), peak {r['peak_mem_gb']} GB, "
              f"container {r['container_s']}s on {r['gpu_name']}", flush=True)
        Path(out, f"timing_{teacher}_p{part}.json").write_text(json.dumps(timing, indent=1))
    timing["total_wall_s"] = round(time.time() - t0, 1)
    if last:
        # Billed GPU time is bounded by the wall time from the first call (incl. cold start and model load) to the
        # end of the last clip, plus the 20 s scaledown window.
        timing["container_s"] = last["container_s"]
        timing["est_container_cost_usd"] = round((timing["total_wall_s"] + 20) * GPU_USD_PER_S, 3)
    timing["negative"] = NEGATIVE
    Path(out, f"timing_{teacher}_p{part}.json").write_text(json.dumps(timing, indent=1))
    print(json.dumps({k: v for k, v in timing.items() if k not in ("clips", "negative")}, indent=1))
