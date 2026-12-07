"""Light avatar scout: the lesson side of the test, shared by the card test (avlight.py) and the quality video.
Same voice pool, same lesson timeline, same gesture schedule and same 30 s video script as last night's avscale.py."""
import json
import subprocess
from pathlib import Path

import numpy as np

import modal_live as M

LANGS = ["fusha", "egyptian", "english"]


def pool(audio_dir):  # avscale._pool: the real ENARA tutor voice, cut at its sentence ends, with mood tags
    meta = json.loads(Path(audio_dir, "sentences.json").read_text())
    out = {}
    for lg in LANGS:
        a = np.frombuffer(subprocess.run(["ffmpeg", "-loglevel", "error", "-i", str(Path(audio_dir, f"{lg}.flac")), "-ac", "1",
                                          "-ar", "16000", "-f", "f32le", "-"], capture_output=True, check=True).stdout,
                          np.float32)
        out[lg] = [{"a16": a[int(r["a"] * 16000):int(r["b"] * 16000)].copy(), "mood": r["mood"], "gesture": r["gesture"],
                    "text": r["text"]} for r in meta[lg]]
    return out


def clips(body_dir):
    """The 8 gesture clips (1280x720, 25 fps) as today's live body runner reads them: frames [:n], n from feat.pt
    when it is there (the volume), else every frame (a local copy). Order = M.GESTURES."""
    import imageio_ffmpeg
    out = []
    for g in M.GESTURES:
        rd = imageio_ffmpeg.read_frames(str(Path(body_dir, f"g_{g}.mp4")), pix_fmt="rgb24")
        meta = next(rd)
        w, h = meta["size"]
        fr = [np.frombuffer(b, np.uint8).reshape(h, w, 3).copy() for b in rd]
        fp = Path(body_dir, f"g_{g}.feat.pt")
        if fp.exists():
            try:
                import torch
                n = int(torch.load(fp, map_location="cpu", weights_only=False)["n"])  # our own volume file
                fr = fr[:n]
            except Exception:  # noqa: BLE001
                pass
        out.append(fr)
    return out


class Lesson:
    """avscale.Lesson: one student's lesson (the teacher's sentences on a sample timeline, listening between turns)."""

    def __init__(self, idx, secs, pool_, lens, seed=0, script=None):
        import random
        self.idx = idx
        self.sched = M.BodySched(lens)
        self.segs, t, turn = [], 0.6 + 0.37 * (idx % 7), 0
        rng = random.Random(1000 + idx + seed)
        if script is not None:
            self.segs = script
        else:
            while t < secs - 3.0:
                lg = LANGS[(idx + turn) % 3]
                ps = pool_[lg]
                j = (idx * 3 + turn * 2) % len(ps)
                for q in range(rng.choice((2, 2, 3))):
                    s = ps[(j + q) % len(ps)]
                    self.segs.append({"start": int(t * 16000), "a16": s["a16"], "mood": s["mood"], "gesture": s["gesture"],
                                      "lang": lg})
                    t += len(s["a16"]) / 16000 + 0.12
                t += rng.uniform(5.5, 9.5)
                turn += 1
        self.teach_s = sum(len(s["a16"]) for s in self.segs if s["start"] < secs * 16000) / 16000
        self.mood, self.late, self.late_max, self.ft, self.late_at = "calm", 0, 0, [], []

    def mix(self, a, b):
        o = np.zeros(b - a, np.float32)
        for s in self.segs:
            lo, hi = max(a, s["start"]), min(b, s["start"] + len(s["a16"]))
            if hi > lo:
                o[lo - a:hi - a] = s["a16"][lo - s["start"]:hi - s["start"]]
        return o

    def job(self, kk):
        a = kk * M.AV_CHUNK
        for s in self.segs:
            if a <= s["start"] < a + M.AV_CHUNK:
                self.sched.start(s["gesture"] if s["gesture"] in M.GESTURES else "explain")
                break
        cur = next((s for s in self.segs if s["start"] <= a + M.AV_CHUNK // 2 < s["start"] + len(s["a16"])), None)
        if cur is not None:
            self.mood = cur["mood"]
        return {"sid": self.idx, "reset": kk == 0, "fr": self.sched.next5(), "mood": self.mood,
                "x": self.mix(a, a + M.AV_WIN)}


def video_script(pool_, secs_each=9.0):  # avscale.AvScale.video: about 9 s each of fusha, Egyptian, English
    segs, t, marks = [], 0.3, []
    for lg in LANGS:
        a0, used = t, 0.0
        for s in pool_[lg]:
            segs.append({"start": int(t * 16000), "a16": s["a16"], "mood": s["mood"], "gesture": s["gesture"], "lang": lg})
            t += len(s["a16"]) / 16000 + 0.12
            used += len(s["a16"]) / 16000
            if used >= secs_each - 1.0:
                break
        t += 0.4
        marks.append((lg, round(a0, 2), round(t, 2)))
    return segs, t, marks


def q(v):
    v = sorted(x for x in v if x is not None)
    if not v:
        return None
    return {"p50": round(v[len(v) // 2], 1), "p95": round(v[min(len(v) - 1, int(len(v) * 0.95))], 1),
            "max": round(v[-1], 1), "n": len(v)}
