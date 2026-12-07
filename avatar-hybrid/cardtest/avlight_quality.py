"""Light avatar scout: the 30 s quality video (fusha, Egyptian, English) through the same renderer the card test runs.
usage: python avlight_quality.py <body_dir> <audio_dir> <weights> <yunet.onnx> <out_dir> [today_side_by_side.mp4]
Writes new_720.mp4 (the new path alone, with audio) and, given last night's avscale video (its left column is today's
renderer on this same script), side_by_side_30s.mp4: today | new, top row the whole frame, bottom row the face zoom."""
import json
import subprocess
import sys
import time
import wave
from pathlib import Path

import numpy as np
import torch

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE))
sys.path.insert(0, str(HERE.parent))
import avlight_core as C  # noqa: E402
import avlight_scene as S  # noqa: E402
import avlight_w2l  # noqa: E402
import modal_live as M  # noqa: E402

ZOOM = [506, 28, 558, 314]  # last night's face-zoom box (run 9 video.json), so both zoom rows show the same area


def render(body_dir, audio_dir, weights, yunet, out_dir, device=None, opts=None):
    opts = opts or {}
    out = Path(out_dir)
    out.mkdir(parents=True, exist_ok=True)
    dev = device or ("cuda" if torch.cuda.is_available() else "cpu")
    dt = torch.float16 if dev == "cuda" else torch.float32
    t0 = time.time()
    pool = S.pool(audio_dir)
    cl = S.clips(body_dir)
    lens = [len(c) for c in cl]
    lib = C.Library(cl, yunet, dev, dt, pad_bottom=opts.get("pad_bottom", 0.06))
    model = avlight_w2l.load(weights, dev, dt)
    logo = C.logo_boxes(M.LogoI420(str(HERE.parent / "inputs/brand/enara-logo.png") if not Path(M.LOGO_PNG).exists()
                                   else M.LOGO_PNG, C.W, C.H), dev)
    rd = C.Renderer(model, lib, dev, dt, logo, brow_px=opts.get("brow_px", 0.45), mel_off=opts.get("mel_off", -0.08),
                    bucket=4, a_alpha=opts.get("a_alpha", 1.6))
    segs, t, marks = S.video_script(pool)
    n_ch = int(t * 16000) // M.AV_CHUNK + 1
    ls = S.Lesson(71, t, None, lens, script=segs)
    ms = []
    with open(out / "new.yuv", "wb") as f:
        for kk in range(n_ch):
            st, tm = rd.render([ls.job(kk)])
            ms.append(tm["wall"])
            f.write(st.cpu().numpy().tobytes())
    audio = np.zeros(n_ch * M.AV_CHUNK, np.float32)
    for s in segs:
        audio[s["start"]:s["start"] + len(s["a16"])] = s["a16"]
    with wave.open(str(out / "audio.wav"), "wb") as w:
        w.setnchannels(1); w.setsampwidth(2); w.setframerate(16000)
        w.writeframes((np.clip(audio, -1, 1) * 32767).astype(np.int16).tobytes())
    raw = ["-f", "rawvideo", "-pix_fmt", "yuv420p", "-r", "20", "-s", f"{C.W}x{C.H}"]
    subprocess.run(["ffmpeg", "-loglevel", "error", "-y"] + raw + ["-i", str(out / "new.yuv"), "-i", str(out / "audio.wav"),
                    "-c:v", "libx264", "-preset", "veryfast", "-crf", "16", "-pix_fmt", "yuv420p", "-c:a", "aac",
                    "-b:a", "96k", "-shortest", str(out / "new_720.mp4")], check=True)
    (out / "new.yuv").unlink()
    meta = {"secs": round(t, 2), "chunks": n_ch, "marks": marks, "device": dev, "lib_ms": lib.ms, "region_px": lib.R,
            "face_box_px": [round(float(np.median(lib.box[:, 2] - lib.box[:, 0]))),
                            round(float(np.median(lib.box[:, 3] - lib.box[:, 1])))],
            "tick_ms": S.q(ms), "wall_s": round(time.time() - t0, 1), "opts": opts}
    (out / "quality.json").write_text(json.dumps(meta, indent=1))
    return meta


def side_by_side(today_mp4, new_mp4, marks, out_mp4):
    from PIL import Image, ImageDraw, ImageFont

    def font(sz):
        try:
            return ImageFont.load_default(size=sz)
        except Exception:  # noqa: BLE001
            return ImageFont.load_default()
    d0 = Path(out_mp4).parent
    im = Image.new("RGBA", (1280, 720), (0, 0, 0, 0))
    d = ImageDraw.Draw(im)
    for (x_, y_, txt) in ((648, 6, "NEW: Wav2Lip 256 mouth on the real clip, brows"), (648, 366, "new, face zoom")):
        d.rectangle((x_ - 4, y_ - 2, x_ + 8 + 12 * len(txt), y_ + 30), fill=(0, 0, 0, 150))
        d.text((x_, y_), txt, font=font(22), fill=(255, 255, 255, 255))
    im.save(d0 / "lab.png")
    ins = []
    for i, (lg, a, b) in enumerate(marks):
        im = Image.new("RGBA", (1280, 720), (0, 0, 0, 0))
        d = ImageDraw.Draw(im)
        txt = {"fusha": "Fusha", "egyptian": "Egyptian", "english": "English"}[lg]
        d.rectangle((560, 330, 720, 390), fill=(0, 0, 0, 170))
        d.text((572, 336), txt, font=font(40), fill=(255, 220, 120, 255))
        im.save(d0 / f"l{i}.png")
        ins += ["-i", str(d0 / f"l{i}.png")]
    x0, y0, ww, hh = ZOOM
    fc = (f"[0:v]crop=640:720:0:0[tc];[1:v]split[n1][n2];[n1]scale=640:360[nt];"
          f"[n2]crop={ww}:{hh}:{x0}:{y0},scale=640:360:flags=bicubic[nb];[nt][nb]vstack[nc];[tc][nc]hstack[v0];"
          f"[v0][2:v]overlay=0:0[v1]")
    last = "v1"
    for i, (lg, a, b) in enumerate(marks):
        fc += f";[{last}][{3 + i}:v]overlay=0:0:enable='between(t,{a},{min(a + 2.5, b)})'[w{i}]"
        last = f"w{i}"
    subprocess.run(["ffmpeg", "-loglevel", "error", "-y", "-i", str(today_mp4), "-i", str(new_mp4), "-i", str(d0 / "lab.png")]
                   + ins + ["-filter_complex", fc, "-map", f"[{last}]", "-map", "1:a", "-c:v", "libx264", "-preset", "veryfast",
                            "-crf", "18", "-pix_fmt", "yuv420p", "-c:a", "aac", "-b:a", "96k", "-shortest", str(out_mp4)],
                   check=True)


if __name__ == "__main__":
    a = sys.argv[1:]
    opts = json.loads(a[6]) if len(a) > 6 else {}
    meta = render(a[0], a[1], a[2], a[3], a[4], opts=opts)
    print("QUALITY " + json.dumps(meta), flush=True)
    if len(a) > 5 and a[5]:
        side_by_side(a[5], Path(a[4]) / "new_720.mp4", meta["marks"], Path(a[4]) / "side_by_side_30s.mp4")
        print("SIDE_BY_SIDE " + str(Path(a[4]) / "side_by_side_30s.mp4"), flush=True)
