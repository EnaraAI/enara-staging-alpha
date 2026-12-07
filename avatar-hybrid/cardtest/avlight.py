"""Light avatar scout, model 3 (claude/lms-avatar-light-scout, 7 Dec owner plan "lighter teacher model"). Test app
avatar-light-scout only: nothing on lms-test or test.enara.app uses it. Avatar only: no brain, voice or listener.

Wav2Lip 256 (LiveTalking's weights) redraws only the lower face over today's real teacher clips; one GPU batch per
200 ms tick for every student (fp16); eyebrows lifted by a light warp driven by the speech and the sentence's mood
(avlight_core.py). Same voice pool, lesson timeline, gesture schedule, logo, frame hand-over, pass bar and metrics as
last night's avscale.py (claude/lms-avatar-scale): 20 fps, no gap over 200 ms, underruns under 5 per student per
minute; step p95 and GPU busy (nvidia-smi every 0.5 s) reported.
Functions: cpu_check (no GPU: weights onto the volume, shapes, face boxes), Light.info (boot probe + a GPU still),
Light.level(n, secs) (n students at once)."""
import os
import sys
import time
from pathlib import Path

import modal

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE.parent))
sys.path.insert(0, str(HERE))
import modal_live as M  # noqa: E402

APP = os.environ.get("AVL_APP", "avatar-light-scout")
GPU = os.environ.get("AVL_GPU", "L40S")
RATE = {"L40S": 1.99, "H100": 4.29}.get(GPU, 1.99) + 8 * 0.0472 + 32 * 0.0080  # $/h all-in: GPU + 8 cores + 32 GiB
W2L_ID = "1wu6XujFL9rF-0P2l44G6kpeapeY0cME7"  # LiveTalking's wav2lip256.pth (its README's Google Drive folder)
YUNET = "https://media.githubusercontent.com/media/opencv/opencv_zoo/main/models/face_detection_yunet/face_detection_yunet_2023mar.onnx"
BODY = M.BODY_DEFAULT  # today's 8 gesture clips (/work/livebody/default), read only
app = modal.App(APP)
wts = modal.Volume.from_name("avatar-light-scout", create_if_missing=True)  # this test's weights and face boxes
IMG = (modal.Image.debian_slim(python_version="3.11")
       .apt_install("ffmpeg", "curl")
       .pip_install("torch==2.5.1", "numpy==2.2.6", "opencv-python-headless==4.10.0.84", "pillow==11.0.0",
                    "imageio-ffmpeg==0.5.1", "livekit==1.3.0", "gdown==5.2.0")
       .run_commands(f"curl -sSL -o /root/yunet.onnx {YUNET} && test $(stat -c %s /root/yunet.onnx) -gt 100000")
       .add_local_file(str(HERE.parent / "modal_live.py"), "/root/modal_live.py")
       .add_local_file(str(HERE.parent / "inputs/brand/enara-logo.png"), M.LOGO_PNG)
       .add_local_file(str(HERE / "avlight_core.py"), "/root/avlight_core.py")
       .add_local_file(str(HERE / "avlight_scene.py"), "/root/avlight_scene.py")
       .add_local_file(str(HERE / "avlight_w2l.py"), "/root/avlight_w2l.py")
       .add_local_file(str(HERE / "avlight_quality.py"), "/root/avlight_quality.py")
       .add_local_dir(str(HERE / "avscale_audio"), "/root/avscale_audio"))
VOLS = {"/work": M.work, "/wts": wts}
RING_N = 8 * 64
MAXB = 64  # 16 students x 4 frames per tick


def _weights():
    p = Path("/wts/wav2lip256.pth")
    if not p.exists() or p.stat().st_size < 100_000_000:
        import gdown
        import shutil
        gdown.download(id=W2L_ID, output="/tmp/w2l.pth", quiet=True)
        if Path("/tmp/w2l.pth").stat().st_size < 100_000_000:
            raise RuntimeError("weights download too small")
        shutil.copyfile("/tmp/w2l.pth", p)
        wts.commit()
    return p


@app.function(image=IMG, cpu=4.0, memory=12288, volumes=VOLS, timeout=900, max_containers=1)
def cpu_check() -> dict:
    """No GPU: weights on the volume (downloaded once), the model's shapes on the CPU, the clips and their face boxes
    (saved to the volume for the GPU boot), 2 ticks through the renderer, the frame hand-over object."""
    import json

    import numpy as np
    import torch

    import avlight_core as C
    import avlight_scene as S
    import avlight_w2l
    t0 = time.time()
    out = {}
    try:
        p = _weights()
        out["weights_mb"] = round(p.stat().st_size / 1e6, 1)
        m = avlight_w2l.load(str(p))
        out["params_m"] = round(sum(x.numel() for x in m.parameters()) / 1e6, 1)
        y = m(torch.zeros(4, 1, 80, 16), torch.zeros(4, 6, 256, 256))
        out["out_shape"] = list(y.shape)
        out["body_files"] = sorted(os.listdir(BODY))[:30]
        cl = S.clips(BODY)
        out["clips"] = [len(c) for c in cl]
        tb = time.time()
        dets = np.concatenate([C.smooth(C.detect_faces([f[:, :, ::-1] for f in c], "/root/yunet.onnx")) for c in cl])
        out["detect_s"] = round(time.time() - tb, 1)
        np.save("/wts/dets.npy", dets)
        wts.commit()
        lib = C.Library([c[:12] for c in cl], "/root/yunet.onnx", "cpu", torch.float32,
                        dets=np.concatenate([dets[o:o + 12] for o in np.cumsum([0] + out["clips"])[:-1]]))
        out["region_px"], out["box0"] = lib.R, [round(float(v)) for v in lib.box[0]]
        pool = S.pool("/root/avscale_audio")
        out["pool"] = {k: len(v) for k, v in pool.items()}
        rd = C.Renderer(m, lib, "cpu", torch.float32, C.logo_boxes(M.LogoI420(M.LOGO_PNG, C.W, C.H), "cpu"), bucket=4)
        ls = [S.Lesson(i, 30, pool, [12] * 8) for i in range(2)]
        for kk in range(2):
            st, tm = rd.render([q.job(kk) for q in ls])
        out["tick"] = {k: (round(v, 1) if isinstance(v, float) else v) for k, v in tm.items()}
        out["frames"] = list(st.shape)
        from livekit import rtc
        rtc.VideoFrame(C.W, C.H, rtc.VideoBufferType.I420, memoryview(st[0].numpy()))
        out["livekit_frame"] = "ok"
    except Exception as e:  # noqa: BLE001
        import traceback
        out["error"] = traceback.format_exc()[-2500:]
    out["s"] = round(time.time() - t0, 1)
    print("AVL_CPUCHECK " + json.dumps(out), flush=True)
    return out


@app.cls(image=IMG, gpu=GPU, cpu=8, memory=32768, volumes=VOLS, timeout=1800, scaledown_window=150, max_containers=1,
         min_containers=0)
class Light:
    @modal.enter()
    def boot(self):
        import json
        import threading

        import numpy as np
        import torch
        self.t_start = time.time()
        self.boot_error, self.boot_log = None, {}
        self.gpu = []
        threading.Thread(target=self._gpu_sampler, daemon=True).start()
        print("AVL boot: enter", flush=True)
        try:  # never raise from enter (a raise restarts the container in a loop, unseen)
            import avlight_core as C
            import avlight_scene as S
            import avlight_w2l
            self.C, self.S = C, S
            torch.backends.cudnn.benchmark = True
            self.pool = S.pool("/root/avscale_audio")
            cl = S.clips(BODY)
            self.lens = [len(c) for c in cl]
            print("AVL boot: clips", self.lens, round(time.time() - self.t_start, 1), flush=True)
            dets = np.load("/wts/dets.npy") if Path("/wts/dets.npy").exists() else None
            self.lib = C.Library(cl, "/root/yunet.onnx", "cuda", torch.float16, dets=dets)
            del cl
            p = Path("/wts/wav2lip256.pth")
            if not p.exists():
                raise RuntimeError("weights missing on the volume: run cpucheck first")
            model = avlight_w2l.load(str(p), "cuda", torch.float16).to(memory_format=torch.channels_last)
            self.rd = C.Renderer(model, self.lib, "cuda", torch.float16,
                                 C.logo_boxes(M.LogoI420(M.LOGO_PNG, C.W, C.H), "cuda"), bucket=16, a_alpha=1.6)
            self.stage = torch.empty((MAXB, C.FB), dtype=torch.uint8, device="cuda")
            self.ring = torch.empty((RING_N, C.FB), dtype=torch.uint8).pin_memory()
            self.ring_np = self.ring.numpy()
            self.rp = 0
            tw = time.time()
            warm = {}
            for nb in range(16, MAXB + 1, 16):  # every batch shape the levels use (cudnn picks its kernels once)
                ls = [S.Lesson(900 + i, 30, self.pool, self.lens) for i in range(nb // 4)]
                ms = []
                for kk in range(4):
                    _st, tm = self.rd.render([q.job(kk) for q in ls], out=self.stage)
                    ms.append(round(tm["wall"], 1))
                warm[nb] = ms
            self.rd.S.clear()
            self.boot_log = {"clips": self.lens, "lib_ms": self.lib.ms, "region_px": self.lib.R, "warm_ms": warm,
                             "warm_s": round(time.time() - tw, 1), "dets_saved": dets is not None,
                             "gpu_mem_mb": round(torch.cuda.memory_allocated() / 1e6)}
            import queue
            self.q = queue.Queue()
            threading.Thread(target=self._render_loop, daemon=True).start()
            print("AVL_BOOT " + json.dumps({"boot_s": round(time.time() - self.t_start, 1), **self.boot_log}), flush=True)
        except Exception:  # noqa: BLE001
            import traceback
            self.boot_error = traceback.format_exc()[-3000:]
            print("AVL_BOOT_ERROR " + self.boot_error, flush=True)

    def _gpu_sampler(self):  # one nvidia-smi query per 0.5 s, stamped when it answers (avscale)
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

    def _render_loop(self):
        """One tick at a time: all students in one batch; the frames go to the pinned ring (slot0 .. slot0 + 4n)."""
        import torch
        while True:
            k, jobs, fut, tq = self.q.get()
            try:
                wait = (time.time() - tq) * 1000
                st, tm = self.rd.render(jobs, out=self.stage)
                n = st.shape[0]
                if self.rp + n > RING_N:
                    self.rp = 0
                s0 = self.rp
                t1 = time.perf_counter()
                self.ring[s0:s0 + n].copy_(st)
                torch.cuda.synchronize()
                tm["d2h"] = (time.perf_counter() - t1) * 1000
                tm["wall"] += tm["d2h"]
                self.rp += n
                tm["wait"] = wait
                fut.set_result({"k": k, "slot0": s0, "n": [4] * len(jobs), "ms": tm, "live": len(jobs)})
            except Exception as e:  # noqa: BLE001
                import traceback
                print("AVL render error " + traceback.format_exc()[-1500:], flush=True)
                fut.set_exception(e)

    def submit(self, k, jobs):
        import concurrent.futures
        f = concurrent.futures.Future()
        self.q.put((k, jobs, f, time.time()))
        return f

    def _cost(self):
        return round((time.time() - self.t_start + 60) / 3600 * RATE, 3)  # + about a minute of start before enter

    @modal.method()
    def info(self) -> dict:
        """The boot probe: boot log, cost so far and one GPU-path frame (JPEG) to check fp16 against the CPU video."""
        if self.boot_error:
            return {"boot_error": self.boot_error, "cost_usd": self._cost()}
        import cv2
        import numpy as np
        segs, t, _m = self.S.video_script(self.pool)
        ls = self.S.Lesson(71, t, None, self.lens, script=segs)
        r = None
        for kk in range(30):
            r = self.submit(kk, [ls.job(kk)]).result(30)
        fr = np.array(self.ring_np[r["slot0"] + 2]).reshape(self.C.H * 3 // 2, self.C.W)
        bgr = cv2.cvtColor(fr, cv2.COLOR_YUV2BGR_I420)
        ok, jpg = cv2.imencode(".jpg", bgr[28:342, 506:1064], [cv2.IMWRITE_JPEG_QUALITY, 92])
        self.rd.S.clear()
        return {"cost_usd": self._cost(), "boot": self.boot_log, "up_s": round(time.time() - self.t_start),
                "still_tick29_ms": {k: round(v, 1) if isinstance(v, float) else v for k, v in r["ms"].items()},
                "_jpg": jpg.tobytes() if ok else b""}

    @modal.method()
    async def level(self, n: int, secs: float = 60.0, delay: float = 0.35, cap_usd: float = 99.0) -> dict:
        """n lessons at once for secs seconds (avscale.level, mode 'new'): one tick per 200 ms for all lessons; each
        lesson's 4 frames handed over at tick + delay, 50 ms apart, as the live worker hands frames to LiveKit."""
        import asyncio
        import json

        import numpy as np
        from livekit import rtc
        if self.boot_error:
            return {"boot_error": self.boot_error, "budget_stop": True, "cost_usd": self._cost()}
        if self._cost() + (secs + 30) / 3600 * RATE > cap_usd:
            return {"budget_stop": True, "cost_usd": self._cost(), "cap_usd": cap_usd}
        C = self.C
        self.rd.S.clear()
        ls = [self.S.Lesson(i, secs, self.pool, self.lens) for i in range(n)]
        steps = []
        for q in ls:
            q.pq = asyncio.Queue()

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
                o = r["slot0"] + 4 * i
                frames = [memoryview(self.ring_np[o + j]) for j in range(4)]
                d = tk - time.time()
                if d > 0:
                    await asyncio.sleep(d)
                elif d < -0.04:
                    q.late += 1
                    q.late_max = max(q.late_max, round(-d * 1000))
                    if len(q.late_at) < 40:
                        q.late_at.append([round(tk - T0, 1), round(-d * 1000)])
                for j, f in enumerate(frames):
                    d = tk + j * 0.05 - time.time()
                    if d > 0:
                        await asyncio.sleep(d)
                    rtc.VideoFrame(C.W, C.H, rtc.VideoBufferType.I420, f)
                    q.ft.append(time.time())

        pubs = [asyncio.ensure_future(publish(q)) for q in ls]
        c0, nt = M._cpu_secs(), int(secs / 0.2)
        T0 = time.time() + 0.5

        def on_reply(f):
            try:
                steps.append(f.result()["ms"] | {"live": f.result()["live"]})
            except Exception:  # noqa: BLE001
                pass

        for kk in range(nt):
            tk = T0 + kk * 0.2
            d = tk - time.time()
            if d > 0:
                await asyncio.sleep(d)
            cf = self.submit(kk, [q.job(kk) for q in ls])
            cf.add_done_callback(on_reply)
            fut = asyncio.wrap_future(cf)
            for i, q in enumerate(ls):
                q.pq.put_nowait((tk + delay, fut, i))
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
        Q = self.S.q
        step = {"tick_ms": Q([s["wall"] for s in steps]), "per_student_ms": Q([s["wall"] / s["live"] for s in steps]),
                "model_ms": Q([s["model"] for s in steps]), "post_ms": Q([s["post"] for s in steps]),
                "d2h_ms": Q([s["d2h"] for s in steps]), "prep_ms": Q([s["prep"] for s in steps]),
                "queue_wait_ms": Q([s["wait"] for s in steps]), "batch": Q([s["batch"] for s in steps])}
        fps_min = min(p["fps"] for p in per)
        lpm = max(p["late_per_min"] for p in per)
        g200 = sum(p["gaps_over_200ms"] for p in per)
        why = [w for w, bad in (("fps", fps_min < 19.5), ("underruns", lpm >= 5), ("gaps", g200 > 0),
                                ("errors", any(p["err"] for p in per))) if bad]
        res = {"model": "wav2lip256 (lower face on the real clip) + brow warp", "out": f"{C.W}x{C.H}", "n": n, "secs": secs,
               "pass": not why, "fail_on": why, "fps_min": fps_min, "underruns_per_student_min_max": lpm,
               "underruns_total": sum(p["late"] for p in per), "gaps_over_200ms": g200,
               "gap_max_ms": max(p["gap_max_ms"] for p in per),
               "step_p95_ms": (step["per_student_ms"] or {}).get("p95", 0), "tick_p95_ms": (step["tick_ms"] or {}).get("p95", 0),
               "step": step, "gpu_busy_pct": {"mean": round(float(np.mean(gs)), 1) if gs else None, "max": max(gs) if gs else None,
                                              "n": len(gs)},
               "gpu_mem_mb": max([m for (tt, _u, m) in self.gpu if T0 <= tt <= t1] or [0]), "cpu_cores": round(cores, 2),
               "teacher_share": Q([p["teacher_share"] for p in per]), "egp_per_student_hour": round(RATE * 53.5 / n, 1),
               "usd_per_card_hour": round(RATE, 2), "cost_usd": self._cost(), "students": per}
        print("AVL_LEVEL " + json.dumps({k: v for k, v in res.items() if k != "students"}), flush=True)
        return res
