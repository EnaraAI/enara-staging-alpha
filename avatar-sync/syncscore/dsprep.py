"""Clip preparation shared by the video datasets: MediaPipe face crop at 25 fps + 16 kHz mono WAV.

process_clip(src, out_stem, start, end) writes, for one time range of one source video:
  <stem>.mp4   face crop, SIZE x SIZE, 25 fps, H.264 (no audio), box smoothed over time
  <stem>.wav   16 kHz mono PCM, same time range (frame i <-> audio [i*640, (i+1)*640) samples)
  <stem>.npz   per frame: crop box in source pixels (x0, y0, side), face-found flag, and the 40 MediaPipe
               lip landmarks in crop-normalised xy (float16), for the mouth work in r3
Returns a dict with status ("ok" or a reason) and numbers. MediaPipe FaceMesh (Apache-2.0), CPU.
"""
import json
import subprocess
from pathlib import Path

import numpy as np

FPS = 25
SIZE = 256
SR = 16000
MAX_H = 720
MIN_FACE_FRAC = 0.8


def _probe(src):
    r = subprocess.run(["ffprobe", "-v", "error", "-select_streams", "v:0", "-show_entries",
                        "stream=width,height", "-of", "json", str(src)], capture_output=True, text=True, check=True)
    s = json.loads(r.stdout)["streams"][0]
    return int(s["width"]), int(s["height"])


def _frames(src, start, end, w, h):
    args = ["ffmpeg", "-v", "error", "-nostdin"]
    if start is not None:
        args += ["-ss", f"{start:.3f}"]
    args += ["-i", str(src)]
    if end is not None:
        args += ["-t", f"{end - (start or 0):.3f}"]
    args += ["-an", "-vf", f"fps={FPS},scale={w}:{h}", "-f", "rawvideo", "-pix_fmt", "rgb24", "-"]
    p = subprocess.Popen(args, stdout=subprocess.PIPE)
    n = w * h * 3
    while True:
        b = p.stdout.read(n)
        if len(b) < n:
            break
        yield np.frombuffer(b, np.uint8).reshape(h, w, 3)
    p.wait()


_LIPS = None


def _lip_idx():
    global _LIPS
    if _LIPS is None:
        import mediapipe as mp

        _LIPS = sorted({i for e in mp.solutions.face_mesh.FACEMESH_LIPS for i in e})
    return _LIPS


def _smooth(a, k=9):
    if len(a) < 3:
        return a
    k = min(k, len(a) // 2 * 2 + 1)
    pad = np.pad(a, ((k // 2, k // 2), (0, 0)), mode="edge")
    ker = np.ones(k) / k
    return np.stack([np.convolve(pad[:, j], ker, mode="valid") for j in range(a.shape[1])], 1)


def process_clip(src, out_stem, start=None, end=None, size=SIZE):
    import mediapipe as mp

    out_stem = Path(out_stem)
    W, H = _probe(src)
    sc = min(1.0, MAX_H / H)
    w, h = int(W * sc) // 2 * 2, int(H * sc) // 2 * 2
    lips = _lip_idx()
    boxes, found, lipxy = [], [], []
    with mp.solutions.face_mesh.FaceMesh(static_image_mode=False, max_num_faces=1, refine_landmarks=False,
                                         min_detection_confidence=0.5, min_tracking_confidence=0.5) as fm:
        for fr in _frames(src, start, end, w, h):
            r = fm.process(fr)
            if r.multi_face_landmarks:
                lm = np.array([[p.x * w, p.y * h] for p in r.multi_face_landmarks[0].landmark], np.float32)
                x0, y0 = lm.min(0)
                x1, y1 = lm.max(0)
                side = max(x1 - x0, y1 - y0) * 1.5
                boxes.append([(x0 + x1) / 2, (y0 + y1) / 2 + 0.05 * side, side])
                found.append(True)
                lipxy.append(lm[lips])
            else:
                boxes.append([np.nan] * 3)
                found.append(False)
                lipxy.append(np.full((len(lips), 2), np.nan, np.float32))
    n = len(found)
    if n < FPS // 2:
        return {"status": "too_short", "frames": n}
    frac = float(np.mean(found))
    if frac < MIN_FACE_FRAC:
        return {"status": "no_face", "frames": n, "face_frac": round(frac, 3)}
    b = np.array(boxes, np.float64)
    idx = np.arange(n)
    for j in range(3):  # fill gaps, then smooth
        ok = ~np.isnan(b[:, j])
        b[:, j] = np.interp(idx, idx[ok], b[ok, j])
    b = _smooth(b)
    side = np.full(n, np.median(b[:, 2]))  # constant zoom per clip: no breathing crop
    x0 = b[:, 0] - side / 2
    y0 = b[:, 1] - side / 2
    # crop + encode (pad with edge pixels when the box leaves the frame)
    enc = subprocess.Popen(["ffmpeg", "-v", "error", "-y", "-f", "rawvideo", "-pix_fmt", "rgb24", "-s",
                            f"{size}x{size}", "-r", str(FPS), "-i", "-", "-c:v", "libx264", "-preset", "veryfast",
                            "-crf", "20", "-pix_fmt", "yuv420p", str(out_stem) + ".mp4"], stdin=subprocess.PIPE)
    import cv2

    for i, fr in enumerate(_frames(src, start, end, w, h)):
        if i >= n:
            break
        s = side[i]
        M = np.array([[size / s, 0, -x0[i] * size / s], [0, size / s, -y0[i] * size / s]], np.float32)
        enc.stdin.write(cv2.warpAffine(fr, M, (size, size), flags=cv2.INTER_AREA,
                                       borderMode=cv2.BORDER_REPLICATE).tobytes())
    enc.stdin.close()
    enc.wait()
    # audio, same range
    a = ["ffmpeg", "-v", "error", "-y", "-nostdin"]
    if start is not None:
        a += ["-ss", f"{start:.3f}"]
    a += ["-i", str(src)]
    a += ["-t", f"{n / FPS:.3f}", "-vn", "-ac", "1", "-ar", str(SR), "-c:a", "pcm_s16le", str(out_stem) + ".wav"]
    ra = subprocess.run(a, capture_output=True)
    lx = np.array(lipxy, np.float32)
    lx = (lx - np.stack([x0, y0], 1)[:, None, :]) / side[:, None, None]
    np.savez_compressed(str(out_stem) + ".npz", box=np.stack([x0 / sc, y0 / sc, side / sc], 1).astype(np.float32),
                        found=np.array(found), lips=lx.astype(np.float16), lip_idx=np.array(lips, np.int16))
    return {"status": "ok" if enc.returncode == 0 else "encode_failed", "frames": n, "face_frac": round(frac, 3),
            "audio": ra.returncode == 0, "sec": round(n / FPS, 2)}
