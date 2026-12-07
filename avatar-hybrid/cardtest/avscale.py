"""Avatar card scale test (claude/lms-avatar-scale, 6 Dec owner plan "avatar cost", method 1). Test app only
(avatar-scale-test): nothing in production or on lms-test uses it. Avatar only: no brain, voice or listener.

One L40S container runs two renderer children side by side:
  - "base": today's live body renderer exactly as the card runs it (AV_BATCH=1, idle cache, SPAN off, 20 fps,
    logo on the CPU), driven per lesson as _session_run does (each lesson its own 200 ms clock);
  - "new": the same renderer code plus cardtest/avscale_child.py (one GPU step per tick for all lessons, motion on
    its own stream, frames through shared memory, logo on the GPU, eyebrows-to-chin blend, eyebrows with speech
    and mood).
Each lesson's frames are handed over on time to a counting sink (as the full-stack card rig: no WebRTC encode).
Methods: video() = 30 s side by side (today left, new right), level(mode, n, secs) = n lessons at once.
"""
import os
import sys
import time
from pathlib import Path

import modal

if not modal.is_local():
    print("AVS module import start", time.strftime("%H:%M:%S"), flush=True)
HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE.parent))
import modal_live as M  # noqa: E402

APP = os.environ.get("AVS_APP", "avatar-scale-test")
GPU = os.environ.get("AVS_GPU", "L40S")
# Modal list per second (pricing page read 7 Dec 1:08 AM Cairo): H100 0.001192, L40S 0.000553; core 0.0000131; GiB 0.00000222
RATE = {"L40S": 1.99, "H100": 4.29, "L4": 0.80}.get(GPU, 1.99) + 8 * 0.0472 + 32 * 0.0080  # $/h: GPU + 8 cores + 32 GiB
DECS_ON = os.environ.get("AVS_DECS", "1" if GPU == "L40S" else "0") == "1"  # the smaller face decoders (L40S test only)
BASE_ON = os.environ.get("AVS_BASE", "1") == "1"  # today's per-lesson child too (the video and baseline levels need it)
app = modal.App(APP)
# the run's settings reach the container as environment (from_dict: plain settings, no secret in it; the image ends
# with local files, so no .env layer can follow)
MB = int(os.environ.get("AVS_MB", "0"))  # batched lip motion: engine batch (0 = today's one lesson after another)
CFG_ENV = modal.Secret.from_dict({"AVS_GPU": GPU, "AVS_DECS": "1" if DECS_ON else "0", "AVS_BASE": "1" if BASE_ON else "0",
                                  "AVS_MB": str(MB),
                                  "AVTR1_LOCAL_STORAGE": f"/work/avtr1/{GPU}"})  # this card's engines
IMG = (M.av_live.add_local_file(str(HERE.parent / "modal_live.py"), "/root/modal_live.py")
       .add_local_file(str(HERE / "avscale_child.py"), "/root/avscale_child.py")
       .add_local_file(str(HERE / "avscale_dec.py"), "/root/avscale_dec.py")
       .add_local_dir(str(HERE / "avscale_audio"), "/root/avscale_audio"))
FB = M.BW * M.BH * 3 // 2
W4, H4 = 854, 480
FB4 = W4 * H4 * 3 // 2
MODES = {"720": (40, 720), "480": (28, 480), "today": (64, 720)}  # face decoder S (face 8S px) and output height
if not modal.is_local():
    print("AVS module import done", time.strftime("%H:%M:%S"), flush=True)
RING_N = 8 * 64
LANGS = ["fusha", "egyptian", "english"]
# AV_WARP_MAX 5: the L40S warp engine's TensorRT profile takes 1..5 frames (start 3's log, 12:04 AM 7 Dec); with 40 the
# shape is refused and the engine silently keeps its last shape (the new child crashed on it at warm-up)
BASE_ENV = {"AV_BATCH": "1", "AV_IDLE_CACHE": "1", "AV_SPAN": "0", "AV_FPS_OUT": "20", "AV_WARP_MAX": "5"}


def _pool():  # the real ENARA tutor voice (lms-test voice check, 6 Dec), cut at its sentence ends, with mood tags
    import json
    import subprocess

    import numpy as np
    meta = json.loads(Path("/root/avscale_audio/sentences.json").read_text())
    pool = {}
    for lg in LANGS:
        a = np.frombuffer(subprocess.run(["ffmpeg", "-loglevel", "error", "-i", f"/root/avscale_audio/{lg}.flac", "-ac", "1",
                                          "-ar", "16000", "-f", "f32le", "-"], capture_output=True, check=True).stdout,
                          np.float32)
        pool[lg] = [{"a16": a[int(r["a"] * 16000):int(r["b"] * 16000)].copy(), "mood": r["mood"], "gesture": r["gesture"],
                     "text": r["text"]} for r in meta[lg]]
    return pool


@app.function(image=IMG, cpu=1.0, memory=2048, volumes={"/work": M.work}, timeout=300, max_containers=1)
def ping() -> dict:
    """CPU-only check (no GPU): does the image start, does the log come back, are the files, volume and renderer env there."""
    import subprocess
    t0 = time.time()
    print("AVS ping: enter", flush=True)
    out = {"root": sorted(os.listdir("/root"))[:40], "pixi": os.path.exists("/opt/pixi/bin/pixi"),
           "avtr1_src": os.path.isdir("/opt/avtr1"), "store_env": os.environ.get("AVTR1_LOCAL_STORAGE"),
           "work_avtr1": sorted(os.listdir("/work/avtr1"))[:30] if os.path.isdir("/work/avtr1") else None,
           "store": sorted(os.listdir("/work/avtr1/L40S"))[:40] if os.path.isdir("/work/avtr1/L40S") else None,
           "body_dir": M.BODY_DEFAULT, "body_ok": Path(M.BODY_DEFAULT, "g_listen.feat.pt").exists()}
    print("AVS ping: files", round(time.time() - t0, 1), flush=True)
    try:
        out["pool"] = {k: len(v) for k, v in _pool().items()}
    except Exception as e:  # noqa: BLE001
        out["pool_err"] = repr(e)[:300]
    try:
        out["logo_boxes"] = len(M.LogoI420(M.LOGO_PNG, M.BW, M.BH).boxes)
    except Exception as e:  # noqa: BLE001
        out["logo_err"] = repr(e)[:300]
    print("AVS ping: pool and logo", round(time.time() - t0, 1), flush=True)
    t = time.time()
    try:
        r = subprocess.run(["/opt/pixi/bin/pixi", "run", "--frozen", "-e", "renderer", "python", "-c",
                            "import sys, torch; print('PY', sys.version.split()[0], torch.__version__)"],
                           cwd="/opt/avtr1", capture_output=True, text=True, timeout=180)
        out["pixi_run"] = {"rc": r.returncode, "s": round(time.time() - t, 1), "out": r.stdout[-300:], "err": r.stderr[-600:]}
    except Exception as e:  # noqa: BLE001
        out["pixi_run"] = {"err": repr(e)[:300], "s": round(time.time() - t, 1)}
    print("AVS ping: pixi", out["pixi_run"].get("s"), out["pixi_run"].get("rc"), flush=True)
    out["total_s"] = round(time.time() - t0, 1)
    print("AVS_PING " + __import__("json").dumps(out), flush=True)
    return out


@app.function(image=IMG, cpu=1.0, memory=1024, volumes={"/work": M.work}, timeout=120, max_containers=1, secrets=[CFG_ENV])
def volcheck(card: str = "H100") -> dict:
    """CPU only: are this card's TensorRT engines on the volume (read only)."""
    import json
    st = Path(f"/work/avtr1/{card}")
    eng = sorted(st.rglob("*.engine")) if st.is_dir() else []
    out = {"card": card, "dir": st.is_dir(), "engines_ok": (st / "engines_ok.txt").read_text()[:200] if (st / "engines_ok.txt").exists() else None,
           "engines": [{"f": str(e.relative_to(st)), "mb": round(e.stat().st_size / 1e6, 1),
                        "mtime": time.strftime("%Y-%m-%d %H:%M", time.gmtime(e.stat().st_mtime))} for e in eng]}
    print("AVS_VOLCHECK " + json.dumps(out), flush=True)
    return out


@app.function(image=IMG, cpu=4.0, memory=8192, volumes={"/work": M.work}, timeout=600, max_containers=1)
def dec_check() -> dict:
    """CPU only (no GPU): the smaller face decoder's graph surgery, run with ONNX Runtime on the CPU at S=64/40/28."""
    import json
    import subprocess
    t = time.time()
    r = subprocess.run(["/opt/pixi/bin/pixi", "run", "--frozen", "-e", "renderer", "python", "/root/avscale_dec.py", "check"],
                       cwd="/opt/avtr1", capture_output=True, text=True, timeout=540)
    res = next((json.loads(x[10:]) for x in r.stdout.splitlines() if x.startswith("DEC_CHECK ")), None)
    out = {"ok": res is not None, "res": res, "s": round(time.time() - t, 1),
           "tail": "" if res else (r.stdout[-1500:] + r.stderr[-2500:])}
    print("AVS_DECCHECK " + json.dumps(out), flush=True)
    return out


MB_CHECK = r"""
import json, re, os
from pathlib import Path
out = {}
import roma  # noqa
from avtr1_renderer.avtr1_motion_generator import AVTR1State, _truncnorm_conditional, AVTR1MotionGenerator  # noqa
from avtr1_renderer.components.hubert import run_hubert  # noqa
from avtr1_renderer.components.liveportrait.motion_stitch import MotionFrame  # noqa
from avtr1_renderer.models.avtr1 import Avtr1DecodeInput, Avtr1DecodeOutput, Avtr1EncodeInput, Avtr1EncodeOutput  # noqa
from avtr1_renderer.models.hubert import HubertInput, HubertOutput  # noqa
from avtr1_renderer.runtime import load_engine  # noqa
from avtr1_renderer.avtr1_artifact_manager import get_artifact_manager, get_trt_engine_path, get_storage_root
out["imports"] = "ok"
a = Path("scripts/build_avtr1_engines.py").read_text()
h = Path("scripts/build_hubert_engine.py").read_text()
out["avtr1_build_args"] = {k: (k in a) for k in ("--batch", "--out-dir", "Static batch")}
out["hubert_build_args"] = {k: (k in h) for k in ("--max-batch", "--opt-batch", "--out", "--min-batch")}
out["hubert_default_batch"] = re.findall(r'"--(min|opt|max)-batch", type=int, default=(\d+)', h)
out["avtr1_default_batch"] = re.findall(r'"--batch", type=int, default=(\d+)', a)
mgr = get_artifact_manager()
for k in ("avtr1_scripted", "hubert_onnx"):
    try:
        p_ = mgr.storage_path(k)
        out[k] = {"path": str(p_), "exists": p_.exists(), "mb": round(p_.stat().st_size / 1e6, 1) if p_.exists() else None}
    except Exception as e:
        out[k] = {"error": repr(e)[:300]}
for k in ("hubert_lbs", "avtr1_encode", "avtr1_decode"):
    p_ = get_trt_engine_path(k)
    out[k + "_engine"] = {"exists": p_.exists(), "mb": round(p_.stat().st_size / 1e6, 1) if p_.exists() else None}
mb = Path(get_storage_root()).parent / "mb13"
out["mb13_dir"] = sorted(x.name for x in mb.iterdir()) if mb.is_dir() else None
print("MB_CHECK " + json.dumps(out), flush=True)
"""


@app.function(image=IMG, cpu=2.0, memory=4096, volumes={"/work": M.work}, timeout=600, max_containers=1,
              secrets=[CFG_ENV])
def mb_check() -> dict:
    """CPU only (no GPU): the batched lip-motion path's imports, the engine build scripts' batch options, and the
    checkpoint / HuBERT ONNX the rebuild needs, on this card's volume folder (read only)."""
    import json
    import subprocess
    t = time.time()
    Path("/tmp/mb_check.py").write_text(MB_CHECK)
    r = subprocess.run(["/opt/pixi/bin/pixi", "run", "--frozen", "-e", "renderer", "python", "/tmp/mb_check.py"],
                       cwd="/opt/avtr1", capture_output=True, text=True, timeout=540)
    res = next((json.loads(x[9:]) for x in r.stdout.splitlines() if x.startswith("MB_CHECK ")), None)
    out = {"ok": res is not None, "res": res, "s": round(time.time() - t, 1),
           "tail": "" if res else (r.stdout[-1500:] + r.stderr[-2500:])}
    print("AVS_MBCHECK " + json.dumps(out), flush=True)
    return out


class Lesson:
    """One student's lesson: the teacher's sentences (real voice) on a sample timeline, idle (listening) between
    turns while the student speaks; the chunk requests are built exactly as _session_run builds them."""

    def __init__(self, idx, secs, pool, lens, seed=0, script=None):
        import random

        import numpy as np
        self.idx, self.np = idx, np
        self.sched = M.BodySched(lens)
        self.segs, t, turn = [], 0.6 + 0.37 * (idx % 7), 0
        rng = random.Random(1000 + idx + seed)
        if script is not None:
            self.segs = script
        else:
            while t < secs - 3.0:
                lg = LANGS[(idx + turn) % 3]
                ps = pool[lg]
                j = (idx * 3 + turn * 2) % len(ps)
                for q in range(rng.choice((2, 2, 3))):
                    s = ps[(j + q) % len(ps)]
                    self.segs.append({"start": int(t * 16000), "a16": s["a16"], "mood": s["mood"], "gesture": s["gesture"],
                                      "lang": lg})
                    t += len(s["a16"]) / 16000 + 0.12
                t += rng.uniform(5.5, 9.5)  # the student's turn: their clip, 1.5 s of silence, brain, first audio
                turn += 1
        self.teach_s = sum(len(s["a16"]) for s in self.segs if s["start"] < secs * 16000) / 16000
        self.mood, self.late, self.late_max, self.ft, self.late_at = "calm", 0, 0, [], []

    def mix(self, a, b):
        o = self.np.zeros(b - a, self.np.float32)
        for s in self.segs:
            lo, hi = max(a, s["start"]), min(b, s["start"] + len(s["a16"]))
            if hi > lo:
                o[lo - a:hi - a] = s["a16"][lo - s["start"]:hi - s["start"]]
        return o

    def job(self, kk):
        a = kk * M.AV_CHUNK
        for s in self.segs:  # a sentence starting in this chunk starts its gesture here
            if a <= s["start"] < a + M.AV_CHUNK:
                self.sched.start(s["gesture"] if s["gesture"] in M.GESTURES else "explain")
                break
        cur = next((s for s in self.segs if s["start"] <= a + M.AV_CHUNK // 2 < s["start"] + len(s["a16"])), None)
        if cur is not None:
            self.mood = cur["mood"]
        return ({"sid": self.idx, "expr": M.HEAD_EXPR.get(cur["gesture"], "") if cur else "", "reset": kk == 0,
                 "fr": self.sched.next5(), "mood": self.mood}, self.mix(a, a + M.AV_WIN))


ERR = {}


def _tee(name, f):  # a child's stderr: into the container log (prefixed) and the last lines kept for error reports
    import collections
    d = ERR.setdefault(name, collections.deque(maxlen=60))
    for raw in iter(f.readline, b""):
        line = raw.decode(errors="replace").rstrip()
        if line.startswith("[W") or "Warning" in line or "warn(" in line:
            continue
        d.append(line)
        print(f"[{name}] {line}", flush=True)


def _tail(name, n=2500):
    return "\n".join(ERR.get(name) or [])[-n:]


def _q(v):
    v = sorted(x for x in v if x is not None)
    if not v:
        return None
    return {"p50": round(v[len(v) // 2], 1), "p95": round(v[min(len(v) - 1, int(len(v) * 0.95))], 1),
            "max": round(v[-1], 1), "n": len(v)}


@app.cls(image=IMG, gpu=GPU, cpu=8, memory=32768, volumes={"/work": M.work}, timeout=3600, scaledown_window=200,
         secrets=[CFG_ENV],
         max_containers=1, min_containers=0)
class AvScale:
    @modal.enter()
    def boot(self):
        import json
        import subprocess
        import threading

        import numpy as np
        self.t_start = time.time()
        self.boot_error = None
        print("AVS boot: enter", flush=True)
        self.gpu = []
        threading.Thread(target=self._gpu_sampler, daemon=True).start()
        self.pool = _pool()
        print("AVS boot: voice clips", {k: len(v) for k, v in self.pool.items()}, round(time.time() - self.t_start, 1), flush=True)
        lg = M.LogoI420(M.LOGO_PNG, M.BW, M.BH)
        z = {"n": np.array(len(lg.boxes))}
        for i, (off, pw, ys, xs, bh, bw, inv, pre) in enumerate(lg.boxes):
            z[f"g{i}"], z[f"inv{i}"], z[f"pre{i}"] = np.array([off, pw, ys, xs, bh, bw]), inv, pre
        np.savez("/tmp/avs_logo.npz", **z)
        lg4 = M.LogoI420(M.LOGO_PNG, W4, H4)
        z4 = {"n": np.array(len(lg4.boxes))}
        for i, (off, pw, ys, xs, bh, bw, inv, pre) in enumerate(lg4.boxes):
            z4[f"g{i}"], z4[f"inv{i}"], z4[f"pre{i}"] = np.array([off, pw, ys, xs, bh, bw]), inv, pre
        np.savez("/tmp/avs_logo480.npz", **z4)
        # the smaller face decoders (TensorRT, this card), built at start in /tmp only (nothing written to the volume)
        self.dec_build = {}
        tb = time.time()
        # batched lip motion: encode/decode rebuilt at static batch MB and HuBERT at 1..2*MB, once, kept on the volume
        # under /work/avtr1/<card>/mb<MB>/ (the shipped engines stay as they are)
        self.mb_dir = f"/work/avtr1/{GPU}/mb{MB}"
        self.mb_build = {}
        mbp = {}
        if MB:
            Path(self.mb_dir).mkdir(parents=True, exist_ok=True)
            pyx = ["/opt/pixi/bin/pixi", "run", "--frozen", "-e", "renderer", "python"]
            if not (Path(self.mb_dir) / "avtr1_decode_fp16.engine").exists():
                mbp["avtr1"] = pyx + ["scripts/build_avtr1_engines.py", "--batch", str(MB), "--out-dir", self.mb_dir]
            if not (Path(self.mb_dir) / f"hubert_b{2 * MB}.engine").exists():
                mbp["hubert"] = pyx + ["scripts/build_hubert_engine.py", "--out", f"{self.mb_dir}/hubert_b{2 * MB}.engine",
                                       "--min-batch", "1", "--opt-batch", str(2 * MB), "--max-batch", str(2 * MB)]
        mbp = {k_: subprocess.Popen(c_, cwd="/opt/avtr1", stdout=open(f"/tmp/mb_{k_}.log", "w"),
                                    stderr=subprocess.STDOUT) for k_, c_ in mbp.items()}
        bs = {S_: subprocess.Popen(["/opt/pixi/bin/pixi", "run", "--frozen", "-e", "renderer", "python", "/root/avscale_dec.py",
                                    "build", str(S_), f"/tmp/dec{S_}.engine"], cwd="/opt/avtr1",
                                   stdout=open(f"/tmp/dec{S_}.log", "w"), stderr=subprocess.STDOUT)
              for S_ in ((40, 28) if DECS_ON else ())}
        for S_, bp in bs.items():
            try:
                bp.wait(timeout=max(5, 600 - (time.time() - tb)))
            except Exception:  # noqa: BLE001
                bp.kill()
            o_ = Path(f"/tmp/dec{S_}.log").read_text(errors="replace")
            ln = next((x for x in o_.splitlines() if x.startswith("DEC_BUILT ")), None)
            self.dec_build[S_] = json.loads(ln[10:]) if ln else {"error": o_[-2000:]}
        print("AVS decoders built", round(time.time() - tb, 1), json.dumps(self.dec_build)[:1500], flush=True)
        for k_, bp in mbp.items():
            try:
                bp.wait(timeout=max(5, 900 - (time.time() - tb)))
            except Exception:  # noqa: BLE001
                bp.kill()
                bp.wait()
            self.mb_build[k_] = {"rc": bp.returncode, "s": round(time.time() - tb, 1)}
            if bp.returncode != 0:
                self.mb_build[k_]["error"] = Path(f"/tmp/mb_{k_}.log").read_text(errors="replace")[-2500:]
        if mbp:
            M.work.commit()
        print("AVS motion engines", round(time.time() - tb, 1), json.dumps(self.mb_build)[:3000], flush=True)
        if any("error" in v for v in self.mb_build.values()):
            self.boot_error = "motion engine build: " + json.dumps(self.mb_build)[-2500:]
            print("AVS_BOOT_ERROR " + self.boot_error, flush=True)
            return
        if any("error" in v for v in self.dec_build.values()):
            self.boot_error = "decoder build: " + json.dumps(self.dec_build)[-2500:]
            print("AVS_BOOT_ERROR " + self.boot_error, flush=True)
            return
        with open("/tmp/avring.bin", "wb") as f:
            f.truncate(RING_N * FB)
        body = {"dir": M.BODY_DEFAULT, "names": [f"g_{g}" for g in M.GESTURES], "presets": M.AV_EXPR,
                "dirs": "/work/avtr1/expr_dirs.json", "head_clamp": 12}
        Path("/tmp/av_body_runner.py").write_text(M.AV_BODY_RUNNER)
        src = M.AV_BODY_RUNNER
        Path("/tmp/avscale_runner.py").write_text(src[:src.index("# warm-up (TensorRT, allocator)")]
                                                  + Path("/root/avscale_child.py").read_text())
        scale = {"ring": "/tmp/avring.bin", "ring_frames": RING_N, "logo": "/tmp/avs_logo.npz", "region": 1, "brows": 1,
                 "logo480": "/tmp/avs_logo480.npz",
                 "dec_engines": {"40": "/tmp/dec40.engine", "28": "/tmp/dec28.engine"} if DECS_ON else {},
                 "overlap": int(os.environ.get("AVS_OVERLAP", "1")), "max_frames": 72}
        pix = ["/opt/pixi/bin/pixi", "run", "--frozen", "-e", "renderer", "python"]
        self.boot_log = {}

        def start(name, script, cfg, env):
            t = time.time()
            p = subprocess.Popen(pix + [script, json.dumps(cfg)], cwd="/opt/avtr1", stdin=subprocess.PIPE,
                                 stdout=subprocess.PIPE, stderr=subprocess.PIPE, env={**os.environ, **env})
            threading.Thread(target=_tee, args=(name, p.stderr), daemon=True).start()
            print("AVS starting", name, flush=True)
            while True:
                line = p.stdout.readline()
                if not line:
                    raise RuntimeError(name + " child did not start: " + _tail(name))
                if line.startswith(b"READY {"):
                    self.boot_log[name] = {"s": round(time.time() - t, 1), **json.loads(line[6:])}
                    print("AVS ready", name, self.boot_log[name]["s"], flush=True)
                    return p
        res = {}

        def go(name, *a):
            try:
                res[name] = start(name, *a)
            except Exception as e:  # noqa: BLE001
                res[name] = e
        kids = ((("base", ("/tmp/av_body_runner.py", body, BASE_ENV)),) if BASE_ON else ()) + \
            (("new", ("/tmp/avscale_runner.py", {**body, "scale": scale},
                      {**BASE_ENV, "AV_MB": str(MB), "AV_MB_DIR": self.mb_dir})),)
        for nm_, a_ in kids:
            th = threading.Thread(target=go, args=(nm_, *a_), daemon=True)
            th.start()
            th.join(420)
            if th.is_alive():
                res[nm_] = RuntimeError(nm_ + " child not ready after 420 s: " + _tail(nm_))
            if isinstance(res.get(nm_), Exception):
                break
        for k_, v in res.items():
            if isinstance(v, Exception):  # never raise from enter (a raise restarts the container in a loop, unseen)
                for v2 in res.values():
                    if not isinstance(v2, Exception):
                        v2.kill()
                self.boot_error = repr(v)[-3000:]
                print("AVS_BOOT_ERROR " + self.boot_error, flush=True)
                return
        self.pbase, self.pnew = res.get("base"), res["new"]
        self.newc = _NewChild(self.pnew)
        self.tick = 0
        print("AVS_BOOT " + json.dumps({"boot_s": round(time.time() - self.t_start, 1), **self.boot_log}), flush=True)

    def _gpu_sampler(self):
        # one nvidia-smi query per 0.5 s, stamped when it answers: the earlier "-lms 500" stream went through a block
        # buffered pipe, so its lines arrived in late bursts and were stamped minutes after they were measured
        import subprocess
        while True:
            t0 = time.time()
            try:
                r = subprocess.run(["nvidia-smi", "--query-gpu=utilization.gpu,memory.used", "--format=csv,noheader,nounits"],
                                   capture_output=True, text=True, timeout=5)
                u, m = (float(x) for x in r.stdout.strip().splitlines()[0].split(","))
                self.gpu.append((time.time(), u, m))
            except Exception:  # noqa: BLE001
                pass
            time.sleep(max(0.05, 0.5 - (time.time() - t0)))

    def _cost(self):
        return round((time.time() - self.t_start + 60) / 3600 * RATE, 3)  # + about a minute of start before enter

    @modal.method()
    def info(self) -> dict:
        if self.boot_error:
            return {"boot_error": self.boot_error, "cost_usd": self._cost()}
        return {"cost_usd": self._cost(), "boot": self.boot_log, "dec_build": self.dec_build, "mb_build": self.mb_build,
                "up_s": round(time.time() - self.t_start)}

    def _slot(self, sid):
        import threading
        from types import SimpleNamespace
        if not hasattr(self, "_plock"):
            self._plock = threading.Lock()
            self._logo = M.LogoI420(M.LOGO_PNG, M.BW, M.BH)
        return SimpleNamespace(p=self.pbase, plock=self._plock, sid=sid, body_ms=[], brand_body=self._logo)

    @modal.method()
    async def video(self, secs_each: float = 9.0) -> dict:
        """About 30 s side by side on the same audio and gestures: today (1280x720, face 512) | new 1280x720 with a
        320 px face | new 854x480 with a 224 px face (both with eyebrows); fusha / Egyptian / English; top row the whole
        frame, bottom row the face zoomed (the same part of the frame in each)."""
        import asyncio
        import json
        import subprocess
        import wave

        import numpy as np
        from PIL import Image, ImageDraw, ImageFont
        if self.boot_error:
            return {"meta": {"boot_error": self.boot_error}, "mp4": b""}
        t0 = time.time()
        segs, t, marks = [], 0.3, []
        for lg in LANGS:
            a0, used = t, 0.0
            for s in self.pool[lg]:
                segs.append({"start": int(t * 16000), "a16": s["a16"], "mood": s["mood"], "gesture": s["gesture"]})
                t += len(s["a16"]) / 16000 + 0.12
                used += len(s["a16"]) / 16000
                if used >= secs_each - 1.0:
                    break
            t += 0.4
            marks.append((lg, round(a0, 2), round(t, 2)))
        n_ch = int(t * 16000) // M.AV_CHUNK + 1
        lens_b, lens_n = self.boot_log["base"]["clips"], self.boot_log["new"]["clips"]
        lb = Lesson(70, t, None, lens_b, script=segs)
        lns = {m: Lesson(71 + i, t, None, lens_n, script=segs) for i, m in enumerate(("720", "480"))}
        slot = self._slot(70)
        loop = asyncio.get_running_loop()
        fo = {"today": open("/tmp/c_today.yuv", "wb"), "720": open("/tmp/c_720.yuv", "wb"), "480": open("/tmp/c_480.yuv", "wb")}
        ms = {"today": [], "720": [], "480": []}
        try:
            for kk in range(n_ch):
                jb, xb = lb.job(kk)
                tb = time.time()
                frames = await asyncio.wait_for(loop.run_in_executor(None, M._child_body_send(
                    slot, xb, jb["expr"], jb["reset"], jb["fr"], None)), 60)
                ms["today"].append((time.time() - tb) * 1000)
                for f in frames:
                    fo["today"].write(f)
                for m, ln in lns.items():
                    jn, xn = ln.job(kk)
                    tn = time.time()
                    r = await asyncio.wait_for(asyncio.wrap_future(self.newc.submit(self._next_tick(), [jn], [xn], MODES[m])), 60)
                    ms[m].append((time.time() - tn) * 1000)
                    for j in range(r["n"][0]):
                        fo[m].write(self.newc.frame(r["slot0"] + j, FB4 if m == "480" else FB))
        except Exception as e:  # noqa: BLE001
            raise RuntimeError(f"{e!r} | new child: {_tail('new')} | base child: {_tail('base')}") from None
        for f in fo.values():
            f.close()
        audio = np.zeros(n_ch * M.AV_CHUNK, np.float32)
        for s in segs:
            audio[s["start"]:s["start"] + len(s["a16"])] = s["a16"]
        with wave.open("/tmp/avs_audio.wav", "wb") as w:
            w.setnchannels(1); w.setsampwidth(2); w.setframerate(16000)
            w.writeframes((np.clip(audio, -1, 1) * 32767).astype(np.int16).tobytes())
        cx, cy, side = self.boot_log["new"]["crop0"]
        fs = side / 2.4
        hh = int(min(M.BH, 2.6 * fs)) // 2 * 2
        ww = int(min(M.BW, hh * 16 / 9)) // 2 * 2
        x0 = int(min(max(cx - ww / 2, 0), M.BW - ww)) // 2 * 2
        y0 = int(min(max(cy + 0.1 * fs - hh / 2, 0), M.BH - hh)) // 2 * 2
        k4 = H4 / M.BH

        def font(sz):
            try:
                return ImageFont.load_default(size=sz)
            except Exception:  # noqa: BLE001
                return ImageFont.load_default()
        im = Image.new("RGBA", (1920, 720), (0, 0, 0, 0))
        d = ImageDraw.Draw(im)
        for (x_, y_, txt) in ((8, 6, "TODAY 1280x720, face 512"), (648, 6, "NEW 1280x720, face 320, brows"),
                              (1288, 6, "NEW 854x480, face 224, brows"), (8, 366, "today, face zoom"),
                              (648, 366, "720 new, face zoom"), (1288, 366, "480 new, face zoom")):
            d.rectangle((x_ - 4, y_ - 2, x_ + 8 + 13 * len(txt), y_ + 30), fill=(0, 0, 0, 150))
            d.text((x_, y_), txt, font=font(24), fill=(255, 255, 255, 255))
        im.save("/tmp/avs_lab.png")
        ins = []
        for i, (lg, a, b) in enumerate(marks):
            im = Image.new("RGBA", (1920, 720), (0, 0, 0, 0))
            d = ImageDraw.Draw(im)
            txt = {"fusha": "Fusha", "egyptian": "Egyptian", "english": "English"}[lg]
            d.rectangle((880, 330, 1040, 390), fill=(0, 0, 0, 170))
            d.text((892, 336), txt, font=font(40), fill=(255, 220, 120, 255))
            im.save(f"/tmp/avs_l{i}.png")
            ins += ["-i", f"/tmp/avs_l{i}.png"]
        cz = f"crop={ww}:{hh}:{x0}:{y0},scale=640:360"
        cz4 = (f"crop={int(ww * k4) // 2 * 2}:{int(hh * k4) // 2 * 2}:{int(x0 * k4) // 2 * 2}:{int(y0 * k4) // 2 * 2},"
               f"scale=640:360:flags=bicubic")
        fc = (f"[0:v]split[a1][a2];[1:v]split[b1][b2];[2:v]split[c1][c2];[a1]scale=640:360[at];[b1]scale=640:360[bt];"
              f"[c1]scale=640:360[ct];[a2]{cz}[ab];[b2]{cz}[bb];[c2]{cz4}[cb];[at][bt][ct]hstack=3[top];"
              f"[ab][bb][cb]hstack=3[bot];[top][bot]vstack[v0];[v0][4:v]overlay=0:0[v1]")
        last = "v1"
        for i, (lg, a, b) in enumerate(marks):
            fc += f";[{last}][{5 + i}:v]overlay=0:0:enable='between(t,{a},{min(a + 2.5, b)})'[w{i}]"
            last = f"w{i}"
        raw = ["-f", "rawvideo", "-pix_fmt", "yuv420p", "-r", "20"]
        cmd = (["ffmpeg", "-loglevel", "error", "-y"] + raw + ["-s", f"{M.BW}x{M.BH}", "-i", "/tmp/c_today.yuv"]
               + raw + ["-s", f"{M.BW}x{M.BH}", "-i", "/tmp/c_720.yuv"] + raw + ["-s", f"{W4}x{H4}", "-i", "/tmp/c_480.yuv"]
               + ["-i", "/tmp/avs_audio.wav", "-i", "/tmp/avs_lab.png"] + ins
               + ["-filter_complex", fc, "-map", f"[{last}]", "-map", "3:a", "-c:v", "libx264", "-preset", "veryfast",
                  "-crf", "20", "-pix_fmt", "yuv420p", "-c:a", "aac", "-b:a", "96k", "-shortest", "/tmp/avs_side.mp4"])
        er = subprocess.run(cmd, capture_output=True, text=True)
        mp4 = Path("/tmp/avs_side.mp4").read_bytes() if Path("/tmp/avs_side.mp4").exists() else b""
        meta = {"child_err": _tail("new", 1200) if self.pnew.poll() is not None else "", "secs": round(t, 2), "chunks": n_ch,
                "marks": marks, "zoom": [x0, y0, ww, hh], "chunk_ms": {k: _q(v) for k, v in ms.items()},
                "ffmpeg_err": er.stderr[-800:], "wall_s": round(time.time() - t0, 1), "cost_usd": self._cost(),
                "dec_build": self.dec_build}
        print("AVS_VIDEO " + json.dumps(meta), flush=True)
        return {"meta": meta, "mp4": mp4}

    def _next_tick(self):
        self.tick += 1
        return self.tick

    @modal.method()
    async def level(self, mode: str, n: int, secs: float = 150.0, delay: float = 0.35, cap_usd: float = 99.0,
                    res: str = "today", rec: str = "", clip: float = 35.0) -> dict:
        """n lessons at once for secs seconds. mode 'base' = today's path, 'new' = the batched path; res (new only):
        'today' (face 512, 1280x720), '720' (face 320, 1280x720), '480' (face 224, 854x480)."""
        md = MODES.get(res, MODES["today"])
        fb, ow, oh = (FB4, W4, H4) if md[1] == 480 else (FB, M.BW, M.BH)
        import asyncio
        import json

        import numpy as np
        from livekit import rtc
        if self.boot_error:
            return {"boot_error": self.boot_error, "budget_stop": True, "cost_usd": self._cost()}
        if self._cost() + (secs + 45) / 3600 * RATE > cap_usd:
            return {"budget_stop": True, "cost_usd": self._cost(), "cap_usd": cap_usd}
        lens = self.boot_log[mode]["clips"]
        ls = [Lesson(i, secs, self.pool, lens) for i in range(n)]
        loop = asyncio.get_running_loop()
        steps = []
        slots = [self._slot(i) for i in range(n)] if mode == "base" else None
        recs = {int(x) for x in rec.split(",") if x.strip()}
        for q in ls:
            q.pq = asyncio.Queue()
            q.rt, q.rf = [], (open(f"/tmp/rec{q.idx}.yuv", "wb") if q.idx in recs else None)

        async def publish(q):
            while True:
                it = await q.pq.get()
                if it is None:
                    return
                tk, fut, i = it
                try:
                    r = await asyncio.wait_for(asyncio.shield(fut), 30)
                except Exception as e:  # noqa: BLE001
                    q.err = repr(e)[:200]
                    return
                if mode == "new":
                    o = r["slot0"] + sum(r["n"][:i])
                    frames = [self.newc.frame(o + j, fb) for j in range(r["n"][i])]
                else:
                    frames = r
                d = tk - time.time()
                if d > 0:
                    await asyncio.sleep(d)
                elif d < -0.04:
                    q.late += 1
                    q.late_max = max(q.late_max, round(-d * 1000))
                    if len(q.late_at) < 40:
                        q.late_at.append([round(tk - T0, 1), round(-d * 1000)])
                for j, f in enumerate(frames):
                    d = tk + j * 0.2 / max(1, len(frames)) - time.time()
                    if d > 0:
                        await asyncio.sleep(d)
                    rtc.VideoFrame(ow, oh, rtc.VideoBufferType.I420, f)  # as the live worker hands each frame over
                    q.ft.append(time.time())
                    if q.rf is not None and T0 + delay + 1.0 <= q.ft[-1] <= T0 + delay + clip + 3.0:
                        q.rf.write(bytes(f))  # what this student's client gets, stamped when it is handed over
                        q.rt.append(q.ft[-1])

        pubs = [asyncio.ensure_future(publish(q)) for q in ls]
        c0, nt = M._cpu_secs(), int(secs / 0.2)
        T0 = time.time() + 0.5

        def on_reply(f):
            try:
                steps.append(f.result()["ms"] | {"live": f.result()["live"]})
            except Exception:  # noqa: BLE001
                pass

        if mode == "new":
            for kk in range(nt):
                tk = T0 + kk * 0.2
                d = tk - time.time()
                if d > 0:
                    await asyncio.sleep(d)
                js = [q.job(kk) for q in ls]
                cf = self.newc.submit(self._next_tick(), [j for j, _x in js], [x for _j, x in js], md)
                cf.add_done_callback(on_reply)
                fut = asyncio.wrap_future(cf)
                for i, q in enumerate(ls):
                    q.pq.put_nowait((tk + delay, fut, i))
        else:
            async def one(q, s):  # today's lesson loop (_session_run, AV_BATCH): its own clock, its chunks asked on time
                t0 = T0 + 0.2 * ((q.idx * 0.37) % 1.0)
                for kk in range(nt):
                    d = t0 + kk * 0.2 - time.time()
                    if d > 0:
                        await asyncio.sleep(d)
                    j, x = q.job(kk)
                    fut = loop.run_in_executor(None, M._child_body_send(s, x, j["expr"], j["reset"], j["fr"], None))
                    q.pq.put_nowait((t0 + delay + kk * 0.2, fut, 0))
            await asyncio.gather(*[one(q, s) for q, s in zip(ls, slots)])
        for q in ls:
            q.pq.put_nowait(None)
        await asyncio.gather(*pubs)
        t1 = time.time()
        cores = (M._cpu_secs() - c0) / max(1e-3, t1 - T0)
        per = []
        for q in ls:
            v = np.array([x for x in q.ft if x >= T0 + delay + 1.0])
            g = np.diff(v) if len(v) > 1 else np.array([0.0])
            per.append({"idx": q.idx, "fps": round((len(v) - 1) / max(1e-3, v[-1] - v[0]), 2) if len(v) > 1 else 0.0,
                        "frames": int(len(v)), "late": q.late, "late_per_min": round(q.late / (secs / 60), 2),
                        "late_max_ms": q.late_max, "gaps_over_200ms": int((g > 0.2).sum()),
                        "gaps_over_100ms": int((g > 0.1).sum()), "gap_max_ms": round(float(g.max()) * 1000),
                        "teacher_share": round(q.teach_s / secs, 3), "late_at": q.late_at[:12], "err": getattr(q, "err", None)})
        gs = [u for (tt, u, _m) in self.gpu if T0 + 2 <= tt <= t1]
        if mode == "new":
            st_ = [s for s in steps if s.get("live")]
            step = {"tick_ms": _q([s["wall"] for s in steps]),
                    "per_student_ms": _q([(s.get("motion", 0) + s.get("warp", 0) + s.get("dec", 0) + s.get("post", 0)
                                           + s.get("d2h", 0)) / s["live"] for s in st_]),
                    "motion_ms": _q([s.get("motion") for s in st_]), "warp_ms": _q([s.get("warp") for s in st_]),
                    "lip_motion_ms": _q([s.get("lip") for s in st_ if s.get("lip") is not None]),
                    "decoder_ms": _q([s.get("dec") for s in st_]), "post_ms": _q([s.get("post") for s in st_]),
                    "d2h_ms": _q([s.get("d2h") for s in st_]), "queue_wait_ms": _q([s.get("wait") for s in steps]),
                    "live_chunks": _q([s["live"] for s in steps]), "frames_rendered": _q([s.get("frames") for s in st_])}
            step_p95 = (step["per_student_ms"] or {}).get("p95", 0)
        else:
            bm = [m for s in slots for m in s.body_ms[3:]]
            step = {"chunk_ms": _q(bm)}
            step_p95 = (step["chunk_ms"] or {}).get("p95", 0)
        fps_min = min(p["fps"] for p in per)
        lpm = max(p["late_per_min"] for p in per)
        g200 = sum(p["gaps_over_200ms"] for p in per)
        why = [w for w, bad in (("fps", fps_min < 19.5), ("underruns", lpm >= 5), ("gaps", g200 > 0),
                                ("errors", any(p["err"] for p in per))) if bad]  # owner: judged on fps, underruns,
        # gaps (step p95 reported, not judged)
        res_ = res
        res = {"mode": mode, "res": res_, "face_px": 8 * md[0], "out": f"{ow}x{oh}", "n": n, "secs": secs,
               "pass": not why, "fail_on": why, "fps_min": fps_min,
               "underruns_per_student_min_max": lpm, "underruns_total": sum(p["late"] for p in per),
               "gaps_over_200ms": g200, "gap_max_ms": max(p["gap_max_ms"] for p in per), "step_p95_ms": step_p95,
               "step": step, "gpu_busy_pct": {"mean": round(float(np.mean(gs)), 1) if gs else None,
                                              "max": max(gs) if gs else None},
               "gpu_mem_mb": max([m for (tt, _u, m) in self.gpu if T0 <= tt <= t1] or [0]), "cpu_cores": round(cores, 2),
               "teacher_share": _q([p["teacher_share"] for p in per]), "egp_per_student_hour": round(RATE * 53.5 / n, 1),
               "usd_per_card_hour": round(RATE, 2), "cost_usd": self._cost(), "students": per,
               "child_err": _tail(mode, 1500) if any(p["err"] for p in per) or self.pnew.poll() is not None else ""}
        print("AVS_LEVEL " + json.dumps({k: v for k, v in res.items() if k != "students"}), flush=True)
        if recs:
            for q in ls:
                if q.rf is not None:
                    q.rf.close()
            try:
                res["_mp4"], res["video_meta"] = self._rec_video([q for q in ls if q.idx in sorted(recs)], T0 + delay,
                                                                 clip, n, fb, ow, oh)
            except Exception as e:  # noqa: BLE001
                res["_mp4"], res["video_meta"] = b"", {"error": repr(e)[:1500]}
            print("AVS_RECVIDEO " + json.dumps(res["video_meta"])[:3000], flush=True)
        return res

    def _rec_video(self, qs, P0, clip, n, fb, ow, oh):
        """Side by side of what two students' clients got during the level: each output tick (20 fps) shows the last
        frame handed over by then, so a late frame shows as a freeze; the teacher audio on the lesson clock (student A
        left channel, B right). Top row the whole frame, bottom row the face zoomed."""
        import bisect
        import subprocess
        import wave

        import numpy as np
        from PIL import Image, ImageDraw, ImageFont
        t0 = time.time()
        off = 2.0  # seconds after the first frame time, so the clip starts in the steady state
        no = int(clip * 20)
        meta = {"clip_s": clip, "students": []}
        for c, q in enumerate(qs):
            src = open(f"/tmp/rec{q.idx}.yuv", "rb")
            dst = open(f"/tmp/out{c}.yuv", "wb")
            last, run_, frz = -1, 0, []
            for i in range(no):
                k = max(0, bisect.bisect_right(q.rt, P0 + off + i * 0.05) - 1)
                run_ = run_ + 1 if k == last else 0
                if run_ == 0 and last >= 0:
                    frz.append(0)
                if run_ >= 2:  # the same frame on 3+ ticks in a row = the client waited
                    frz.append(run_)
                last = k
                src.seek(k * fb)
                dst.write(src.read(fb))
            src.close(); dst.close()
            gaps = np.diff([x for x in q.rt if P0 + off <= x <= P0 + off + clip]) if q.rt else np.array([0.0])
            meta["students"].append({"idx": q.idx, "frames_in_clip": int(len(gaps) + 1),
                                     "gap_max_ms": round(float(gaps.max()) * 1000) if len(gaps) else None,
                                     "gaps_over_200ms": int((gaps > 0.2).sum()), "gaps_over_100ms": int((gaps > 0.1).sum())})
        a0 = int(off * 16000)
        L = qs[0].mix(a0, a0 + int(clip * 16000))
        R = qs[1].mix(a0, a0 + int(clip * 16000)) if len(qs) > 1 else L
        st = np.stack([L, R], 1)
        with wave.open("/tmp/rec_audio.wav", "wb") as w:
            w.setnchannels(2); w.setsampwidth(2); w.setframerate(16000)
            w.writeframes((np.clip(st, -1, 1) * 32767).astype(np.int16).tobytes())

        def font(sz):
            try:
                return ImageFont.load_default(size=sz)
            except Exception:  # noqa: BLE001
                return ImageFont.load_default()
        LN = {"fusha": "Fusha", "egyptian": "Egyptian", "english": "English"}
        ins, ov = [], []
        for c, q in enumerate(qs):  # the language label follows the student's current teacher turn
            segs = sorted(q.segs, key=lambda z: z["start"])
            cuts = []
            for z in segs:
                tt = max(0.0, (z["start"] - a0) / 16000)
                if tt >= clip:
                    break
                if not cuts or cuts[-1][1] != z["lang"]:
                    if cuts and tt <= 0:
                        cuts[-1] = (0.0, z["lang"])
                    else:
                        cuts.append((tt, z["lang"]))
            if not cuts or cuts[0][0] > 0:
                cuts.insert(0, (0.0, cuts[0][1] if cuts else "fusha"))
            for j, (ta, lg) in enumerate(cuts):
                tb = cuts[j + 1][0] if j + 1 < len(cuts) else clip + 1
                im = Image.new("RGBA", (1280, 720), (0, 0, 0, 0))
                d = ImageDraw.Draw(im)
                txt = f"Student {'AB'[c]}  \u00b7  H100 \u00b7 {n} students at once  \u00b7  {LN.get(lg, lg)}"
                x_ = 8 + 640 * c
                d.rectangle((x_ - 4, 4, x_ + 12 * len(txt) + 8, 36), fill=(0, 0, 0, 160))
                d.text((x_, 6), txt, font=font(22), fill=(255, 255, 255, 255))
                d.rectangle((x_ - 4, 364, x_ + 150, 394), fill=(0, 0, 0, 160))
                d.text((x_, 366), "face zoom", font=font(22), fill=(255, 255, 255, 255))
                fn = f"/tmp/rec_lab{c}_{j}.png"
                im.save(fn)
                ins += ["-i", fn]
                ov.append((ta, tb))
        cx, cy, side = self.boot_log["new"]["crop0"]
        fs = side / 2.4
        hh = int(min(oh, 2.6 * fs)) // 2 * 2
        ww = int(min(ow, hh * 16 / 9)) // 2 * 2
        x0 = int(min(max(cx - ww / 2, 0), ow - ww)) // 2 * 2
        y0 = int(min(max(cy + 0.1 * fs - hh / 2, 0), oh - hh)) // 2 * 2
        cz = f"crop={ww}:{hh}:{x0}:{y0},scale=640:360:flags=bicubic"
        fc = (f"[0:v]split[a1][a2];[1:v]split[b1][b2];[a1]scale=640:360[at];[b1]scale=640:360[bt];[a2]{cz}[ab];[b2]{cz}[bb];"
              f"[at][bt]hstack=2[top];[ab][bb]hstack=2[bot];[top][bot]vstack[v0]")
        last = "v0"
        for i, (ta, tb) in enumerate(ov):
            fc += f";[{last}][{3 + i}:v]overlay=0:0:enable='between(t,{ta:.2f},{tb:.2f})'[w{i}]"
            last = f"w{i}"
        raw = ["-f", "rawvideo", "-pix_fmt", "yuv420p", "-r", "20", "-s", f"{ow}x{oh}"]
        cmd = (["ffmpeg", "-loglevel", "error", "-y"] + raw + ["-i", "/tmp/out0.yuv"] + raw
               + ["-i", f"/tmp/out{1 if len(qs) > 1 else 0}.yuv", "-i", "/tmp/rec_audio.wav"] + ins
               + ["-filter_complex", fc, "-map", f"[{last}]", "-map", "2:a", "-c:v", "libx264", "-preset", "veryfast",
                  "-crf", "20", "-pix_fmt", "yuv420p", "-c:a", "aac", "-b:a", "128k", "-shortest", "/tmp/rec_side.mp4"])
        er = subprocess.run(cmd, capture_output=True, text=True)
        mp4 = Path("/tmp/rec_side.mp4").read_bytes() if Path("/tmp/rec_side.mp4").exists() else b""
        meta.update(ffmpeg_err=er.stderr[-800:], build_s=round(time.time() - t0, 1), mp4_bytes=len(mp4),
                    zoom=[x0, y0, ww, hh], labels=[[round(a, 2), round(b, 2)] for a, b in ov], cost_usd=self._cost())
        return mp4, meta


class _NewChild:
    """The batched child: one request per tick (all lessons), a JSON answer per tick, frames in the shared ring."""

    def __init__(self, p):
        import mmap
        import queue
        import threading
        self.p, self.futs, self.lock, self.wq = p, {}, threading.Lock(), queue.Queue()
        self.rf = open("/tmp/avring.bin", "r+b")
        self.ring = mmap.mmap(self.rf.fileno(), RING_N * FB)
        self.mv = memoryview(self.ring)
        threading.Thread(target=self._write, daemon=True).start()
        threading.Thread(target=self._read, daemon=True).start()

    def _write(self):
        while True:
            b = self.wq.get()
            self.p.stdin.write(b)
            self.p.stdin.flush()

    def _read(self):
        import json
        while True:
            line = self.p.stdout.readline()
            if not line:
                with self.lock:
                    for f in self.futs.values():
                        f.set_exception(RuntimeError("new child ended"))
                    self.futs.clear()
                return
            try:
                r = json.loads(line)
            except ValueError:
                continue
            with self.lock:
                f = self.futs.pop(r.get("k"), None)
            if f is not None:
                f.set_result(r)

    def submit(self, k, jobs, X, mode=(64, 720)):
        import concurrent.futures
        import json

        import numpy as np
        f = concurrent.futures.Future()
        with self.lock:
            self.futs[k] = f
        self.wq.put((json.dumps({"k": k, "jobs": jobs, "S": mode[0], "oh": mode[1]}) + "\n").encode()
                    + b"".join(np.ascontiguousarray(x, np.float32).tobytes() for x in X))
        return f

    def frame(self, slot, fb=FB):
        return self.mv[slot * FB:slot * FB + fb]
