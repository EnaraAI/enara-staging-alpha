"""Method 2 (avatar on the student's device), one-off GPU prep. Ephemeral app; nothing deployed, nothing on lms-test.

On one L40S container, with today's live body renderer (AVTR-1 on the 8 gesture clips, the exact child the live
worker runs), it makes:
  1. ref_left.mp4   the CURRENT server avatar on the 30 s test timeline (real lms-test voice: fusha, Egyptian,
                    English), same scheduler, expressions and logo as the live session: the left side of the video;
  2. frozen.mp4     the listen clip's frame 0 held still while the renderer speaks ~70 s of other real sentences:
                    the source of the device's mouth shapes (cut and clustered on CPU afterwards);
  3. brow_*.png     frame 0 with each expression preset on silence: the source of the brow shapes;
  4. lib/           the 8 gesture clips (1280x720) and, per clip frame, the face crop affine and head rotation, so the
                    device can place a shape on any clip frame.
No secret is read or printed."""
import json
import os
import subprocess
import sys
import time
from pathlib import Path

import modal

sys.path.insert(0, str(Path(__file__).parent))
import modal_live as ml  # noqa: E402

app = modal.App(os.environ.get("AV_APP_NAME", "avatar-device-prep"))
img = ml.av_live.add_local_python_source("modal_live")

DUMP = r"""
import json, sys, torch
from pathlib import Path
D = Path(sys.argv[1]); out = {}
for p in sorted(D.glob("g_*.feat.pt")):
    ft = torch.load(p, map_location="cpu")
    kp = ft.get("kp", {})
    out[p.name[:-8]] = {"n": int(ft["n"]), "M": ft["M"].float().reshape(int(ft["n"]), -1).tolist(),
                        "M_shape": list(ft["M"].shape),
                        "R": kp["R"].float().reshape(int(ft["n"]), -1).tolist() if "R" in kp else None,
                        "scale": kp["scale"].float().reshape(int(ft["n"]), -1).tolist() if "scale" in kp else None}
print(json.dumps(out))
"""


@app.function(image=img, gpu="L40S", volumes={"/work": ml.work}, cpu=8, memory=32768, timeout=1500)
def prep(test_wav: bytes, script: list, train_wav: bytes) -> dict:
    import numpy as np

    t_in = time.time()
    res, files = {"steps": {}}, {}

    def pcm(b):
        Path("/tmp/in.flac").write_bytes(b)
        r = subprocess.run(["ffmpeg", "-loglevel", "error", "-i", "/tmp/in.flac", "-ac", "1", "-ar", "16000", "-f",
                            "f32le", "-"], capture_output=True, check=True)
        return np.frombuffer(r.stdout, np.float32)

    def enc(frames, wav, path, crf):
        raw = b"".join(bytes(f) for f in frames)
        args = ["ffmpeg", "-loglevel", "error", "-y", "-f", "rawvideo", "-pix_fmt", "yuv420p", "-s",
                f"{ml.BW}x{ml.BH}", "-r", "25", "-i", "-"]
        if wav is not None:
            subprocess.run(["ffmpeg", "-loglevel", "error", "-y", "-f", "f32le", "-ar", "16000", "-ac", "1", "-i", "-",
                            "/tmp/a.wav"], input=wav.astype(np.float32).tobytes(), check=True)
            args += ["-i", "/tmp/a.wav", "-c:a", "aac", "-shortest"]
        subprocess.run(args + ["-c:v", "libx264", "-crf", str(crf), "-pix_fmt", "yuv420p", path], input=raw, check=True)
        return Path(path).read_bytes()

    class Me:  # the live worker's per-lesson object, reduced to what the body child calls need
        p, char, body_ms, nospan = None, None, [], False
        brand_body = staticmethod(lambda f: f)

    me = Me()
    t = time.time()
    ml._child_start(me, "", None)
    res["steps"]["child_start_s"] = round(time.time() - t, 1)
    if me.mode != "body":
        return {"error": "body mode not available", **res}
    res["clip_lens"] = me.lens
    logo = ml.LogoI420(ml.LOGO_PNG, ml.BW, ml.BH)

    # 1. today's server avatar on the test timeline (as body_test: same scheduler, HEAD_EXPR per gesture, logo)
    t = time.time()
    a = pcm(test_wav)
    n = len(a) // ml.AV_CHUNK
    a = np.concatenate([a, np.zeros(ml.AV_WIN, np.float32)])
    starts = {int(round(s["t"] * 5)): s for s in script}
    sched, frames, expr, end = ml.BodySched(me.lens), [], "", -1
    for k in range(n):
        if k in starts:
            s = starts[k]
            g = s["gesture"] if s["gesture"] in ml.GESTURES else "explain"
            sched.start(g)
            expr = ml.HEAD_EXPR.get(s["gesture"], "")
            end = k * ml.AV_CHUNK + int(s["secs"] * 16000)
        elif k * ml.AV_CHUNK >= end:
            expr = ""
        frames += ml._child_chunk_body(me, a[k * ml.AV_CHUNK:k * ml.AV_CHUNK + ml.AV_WIN], expr, k == 0, sched.next5(),
                                       brand=logo)
    files["ref_left.mp4"] = enc(frames, a[:n * ml.AV_CHUNK], "/tmp/ref.mp4", 16)
    res["steps"]["ref_s"] = round(time.time() - t, 1)
    res["ref_frames"] = len(frames)

    # 2. frozen listen frame 0, speaking the training sentences (no logo)
    t = time.time()
    a = pcm(train_wav)
    n = len(a) // ml.AV_CHUNK
    a = np.concatenate([a, np.zeros(ml.AV_WIN, np.float32)])
    frames = []
    for k in range(n):
        frames += ml._child_chunk_body(me, a[k * ml.AV_CHUNK:k * ml.AV_CHUNK + ml.AV_WIN], "", k == 0,
                                       [[0, 0, 1.0]] * 5)
    files["frozen.mp4"] = enc(frames, None, "/tmp/frozen.mp4", 8)
    res["steps"]["frozen_s"] = round(time.time() - t, 1)
    res["frozen_frames"] = len(frames)

    # 3. brows: each expression preset on silence, frame 0 held; the settled last frame, plus a speaking sample
    t = time.time()
    sil = np.zeros(ml.AV_WIN, np.float32)
    for ex in ["", *ml.AV_EXPR.keys()]:
        fr = []
        for k in range(14):
            fr += ml._child_chunk_body(me, sil, ex, k == 0, [[0, 0, 1.0]] * 5)
        files[f"brow_{ex or 'neutral'}.yuv"] = bytes(fr[-1])
    res["steps"]["brows_s"] = round(time.time() - t, 1)
    res["presets"] = ml.AV_EXPR

    # 4. the clip library and its per-frame face geometry
    t = time.time()
    D = Path(ml.BODY_DEFAULT)
    res["lib_files"] = sorted(p.name for p in D.iterdir())
    for p in sorted(D.glob("g_*.mp4")) + [D / "start720.png"]:
        if p.exists():
            files[f"lib/{p.name}"] = p.read_bytes()
    Path("/tmp/dump.py").write_text(DUMP)
    r = subprocess.run(["/opt/pixi/bin/pixi", "run", "--frozen", "-e", "renderer", "python", "/tmp/dump.py", str(D)],
                       cwd="/opt/avtr1", capture_output=True, text=True)
    files["lib/geom.json"] = (r.stdout.strip().splitlines() or ["{}"])[-1].encode()
    res["dump_err"] = r.stderr[-400:] if r.returncode else ""
    res["steps"]["lib_s"] = round(time.time() - t, 1)
    res["child_ms"] = ml._pct(me.body_ms[3:], "child_ms")
    res["total_s"] = round(time.time() - t_in, 1)
    me.p.stdin.close()
    return {"res": res, "files": files}


@app.function(image=img, gpu="L40S", volumes={"/work": ml.work}, cpu=8, memory=32768, timeout=900)
def base_clips() -> dict:
    """The 8 gesture clips as today's server shows them on silence (head turn clamped to 12 degrees, the renderer's
    own face and restore, closed mouth, no logo): the device's base layer then looks like today's teacher."""
    import numpy as np

    t_in = time.time()

    class Me:
        p, char, body_ms, nospan = None, None, [], False
        brand_body = staticmethod(lambda f: f)

    me = Me()
    ml._child_start(me, "", None)
    sil = np.zeros(ml.AV_WIN, np.float32)
    files = {}
    for ci, name in enumerate(ml.GESTURES):
        n, fr = me.lens[ci], []
        for k in range(0, n, 5):
            idx = [[ci, min(n - 1, k + j), 1.0] for j in range(5)]
            fr += ml._child_chunk_body(me, sil, "", k == 0, idx)
        fr = fr[:n]
        raw = b"".join(bytes(f) for f in fr)
        subprocess.run(["ffmpeg", "-loglevel", "error", "-y", "-f", "rawvideo", "-pix_fmt", "yuv420p", "-s",
                        f"{ml.BW}x{ml.BH}", "-r", "25", "-i", "-", "-c:v", "libx264", "-crf", "12", "-pix_fmt", "yuv420p",
                        f"/tmp/b_{name}.mp4"], input=raw, check=True)
        files[f"base/g_{name}.mp4"] = Path(f"/tmp/b_{name}.mp4").read_bytes()
    me.p.stdin.close()
    return {"res": {"total_s": round(time.time() - t_in, 1), "lens": me.lens}, "files": files}


@app.function(image=img, gpu="L40S", volumes={"/work": ml.work}, cpu=8, memory=32768, timeout=1500)
def pose_shapes(train_wav: bytes, reps: list, tks: list) -> dict:
    """Fix pass: the shapes rendered ON each head-pose representative frame (not frontal only): neutral, each
    expression preset on silence, and each mouth moment of the training audio (1 s of the audio before it, so the
    renderer's motion state is warm). Returns 300x300 I420 face crops around each frame's face."""
    import numpy as np

    t_in = time.time()

    class Me:
        p, char, body_ms, nospan = None, None, [], False
        brand_body = staticmethod(lambda f: f)

    me = Me()
    ml._child_start(me, "", None)
    Path("/tmp/in.flac").write_bytes(train_wav)
    a = np.frombuffer(subprocess.run(["ffmpeg", "-loglevel", "error", "-i", "/tmp/in.flac", "-ac", "1", "-ar", "16000",
                                      "-f", "f32le", "-"], capture_output=True, check=True).stdout, np.float32)
    a = np.concatenate([a, np.zeros(ml.AV_WIN, np.float32)])
    sil = np.zeros(ml.AV_WIN, np.float32)
    feat = json.loads(subprocess.run(["/opt/pixi/bin/pixi", "run", "--frozen", "-e", "renderer", "python", "-c",
                                      DUMP_M, ml.BODY_DEFAULT], cwd="/opt/avtr1", capture_output=True, text=True)
                      .stdout.strip().splitlines()[-1])
    W, H, B = ml.BW, ml.BH, 150
    crops, index = [], []

    def crop(fr, box):
        x, y = box
        f = np.frombuffer(bytes(fr), np.uint8)
        Y = f[:W * H].reshape(H, W)[y:y + 2 * B, x:x + 2 * B]
        U = f[W * H:W * H * 5 // 4].reshape(H // 2, W // 2)[y // 2:y // 2 + B, x // 2:x // 2 + B]
        V = f[W * H * 5 // 4:].reshape(H // 2, W // 2)[y // 2:y // 2 + B, x // 2:x // 2 + B]
        return Y.tobytes() + U.tobytes() + V.tobytes()

    for pi, (ci, fi) in enumerate(reps):
        M = np.array(feat[ml.GESTURES[ci]][fi]).reshape(3, 3)
        c = M @ np.array([256.0, 256.0, 1.0])
        box = (int(np.clip(round(c[0] - B) // 2 * 2, 0, W - 2 * B)), int(np.clip(round(c[1] - B) // 2 * 2, 0, H - 2 * B)))
        # the clip frames play IN SEQUENCE up to the target frame (9 chunks, 45 frames), as in a lesson: the renderer's
        # head motion has memory, so a held frame shows a different turn than the same frame reached in playback
        NCH = 9
        seq = [max(0, fi - (NCH * 5 - 1 - m)) for m in range(NCH * 5)]
        frs = [[[ci, seq[k * 5 + j], 1.0] for j in range(5)] for k in range(NCH)]
        fr = []
        for k in range(NCH):
            fr = ml._child_chunk_body(me, sil, "", k == 0, frs[k])
        crops.append(crop(fr[-1], box)); index.append({"pose": pi, "kind": "neutral", "box": box})
        for ex in ml.AV_EXPR:
            for k in range(NCH):
                fr = ml._child_chunk_body(me, sil, ex, k == 0, frs[k])
            crops.append(crop(fr[-1], box)); index.append({"pose": pi, "kind": "expr", "name": ex, "box": box})
        for si, t in enumerate(tks):  # the mouth moment lands on the last frame: audio chunks end with the one holding t
            c1 = t // 5
            sh = 4 - (t - c1 * 5)  # shift the audio so t is the 5th frame of the last chunk
            for k in range(NCH):
                st = (c1 - (NCH - 1 - k)) * ml.AV_CHUNK - sh * (ml.AV_CHUNK // 5)
                x = a[max(0, st):max(0, st) + ml.AV_WIN] if st >= 0 else np.concatenate([np.zeros(-st, np.float32), a[:ml.AV_WIN + st]])
                if len(x) < ml.AV_WIN:
                    x = np.concatenate([x, np.zeros(ml.AV_WIN - len(x), np.float32)])
                fr = ml._child_chunk_body(me, x, "", k == 0, frs[k])
            crops.append(crop(fr[-1], box)); index.append({"pose": pi, "kind": "mouth", "k": si, "box": box})
    me.p.stdin.close()
    return {"res": {"total_s": round(time.time() - t_in, 1), "n": len(crops), "crop": 2 * B},
            "files": {"pose/crops.i420": b"".join(crops), "pose/index.json": json.dumps(index).encode()}}


DUMP_M = r"""
import json, sys, torch
from pathlib import Path
D = Path(sys.argv[1]); out = {}
for p in sorted(D.glob("g_*.feat.pt")):
    ft = torch.load(p, map_location="cpu")
    out[p.name[2:-8]] = ft["M"].float().reshape(int(ft["n"]), -1).tolist()
print(json.dumps(out))
"""


@app.local_entrypoint()
def main(out: str = "out", stage: str = "prep"):
    d = Path(__file__).resolve().parents[1] / "avatar-device" / "inputs"
    sc = json.loads((d / "test_script.json").read_text())["script"]
    if stage in ("pose", "pose_extra"):  # pose_extra: only the extra head poses the pack found uncovered
        rp = json.loads((d / "reps.json").read_text())
        r = pose_shapes.remote((d / "train.flac").read_bytes(), rp["extra"] if stage == "pose_extra" else rp["reps"], rp["tks"])
    else:
     r = (base_clips.remote() if stage == "clips" else
         prep.remote((d / "test_30s.flac").read_bytes(), sc, (d / "train.flac").read_bytes()))
    o = Path(out)
    for k, v in (r.get("files") or {}).items():
        (o / k).parent.mkdir(parents=True, exist_ok=True)
        (o / k).write_bytes(v)
    (o / "prep.json").write_text(json.dumps(r.get("res", r), indent=1, default=str))
    print(json.dumps(r.get("res", r), default=str)[:3000])
