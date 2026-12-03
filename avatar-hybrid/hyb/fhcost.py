"""FlashHead Lite cost bench: N students on ONE GPU, each a separate process with its own FlashHead pipeline
(the model is written for batch 1, so concurrency is by process, as a real server would do it without patching the
model). Workers load one by one (the first compiles; the rest reuse the inductor cache), then for k = 1..N the first k
workers stream the same audio at the same wall-clock start. Per stream: chunk ms p50/p95 and fps; per k: the slowest
stream's fps (live needs >= 25 for EVERY student).

Variants (env set in the child before FlashHead is imported):
  bf16    the bench default (SDPA attention, no FP8)
  sage    + SageAttention (if installed in the image)
  fp8     + FLASHHEAD_LOSSY_ACCEL=1 (vLLM FP8 GEMM in the transformer blocks; needs vllm in the image)
"""
import os
import resource
import sys
import time
from collections import deque

import numpy as np

FH_ROOT = os.environ.get("FH_ROOT", "/opt/flashhead")
FH_CK = "/work/flashhead/SoulX-FlashHead-1_3B"
W2V = "/work/flashhead/wav2vec2-base-960h"


def _stream_setup(pipe, get_base_data, get_infer_params, cond_png, seed=42):
    get_base_data(pipe, cond_image_path_or_dir=cond_png, base_seed=seed, use_face_crop=False)
    return get_infer_params()


def _stream(pipe, p, audio, keep_frames=False):
    import torch

    from flash_head.inference import get_audio_embedding, run_pipeline

    sr, fps, cached = p["sample_rate"], p["tgt_fps"], p["cached_audio_duration"]
    frame_num, motion = p["frame_num"], p["motion_frames_num"]
    slice_len = frame_num - motion
    slice_samples = slice_len * sr // fps
    a = np.asarray(audio, np.float32)
    rem = len(a) % slice_samples
    if rem:
        a = np.concatenate([a, np.zeros(slice_samples - rem, np.float32)])
    dq = deque([0.0] * (sr * cached), maxlen=sr * cached)
    end_idx = cached * fps
    start_idx = end_idx - frame_num
    out, ms = [], []
    for sl in a.reshape(-1, slice_samples):
        torch.cuda.synchronize()
        t = time.time()
        dq.extend(sl.tolist())
        emb = get_audio_embedding(pipe, np.array(dq), start_idx, end_idx)
        video = run_pipeline(pipe, emb)[motion:]
        frames = video.cpu().numpy().astype(np.uint8)  # the copy to the host is part of a live step
        torch.cuda.synchronize()
        ms.append((time.time() - t) * 1000)
        if keep_frames:
            out.append(frames)
    return (np.concatenate(out, 0) if keep_frames else None), ms, slice_len


def worker(idx, variant, cmd_q, res_q):
    os.environ["FLASHHEAD_LOSSY_ACCEL"] = "1" if variant == "fp8" else "0"
    os.environ.setdefault("TORCHINDUCTOR_CACHE_DIR", "/tmp/inductor")
    try:
        if variant == "bf16":  # make sure the default path never picks up an optional attention kernel
            for mod in ("sageattention", "flash_attn", "flash_attn_interface"):
                sys.modules[mod] = None
        os.chdir(FH_ROOT)
        sys.path.insert(0, FH_ROOT)
        import torch

        from flash_head.inference import get_base_data, get_infer_params, get_pipeline
        from flash_head.src.modules import flash_head_model as fhm

        t0 = time.time()
        pipe = get_pipeline(world_size=1, ckpt_dir=FH_CK, model_type="lite", wav2vec_dir=W2V)
        load_s = time.time() - t0
        attn = ("sage" if getattr(fhm, "SAGE_ATTN_AVAILABLE", False) else
                "fa3" if getattr(fhm, "FLASH_ATTN_3_AVAILABLE", False) else
                "fa2" if getattr(fhm, "FLASH_ATTN_2_AVAILABLE", False) else "sdpa")
        res_q.put(("loaded", idx, {"load_s": round(load_s, 1), "attn": attn}))
        while True:
            cmd = cmd_q.get()
            if cmd[0] == "stop":
                break
            _, cond_png, audio, start_at, keep = cmd
            p = _stream_setup(pipe, get_base_data, get_infer_params, cond_png)
            while time.time() < start_at:
                time.sleep(0.001)
            t = time.time()
            frames, ms, sl = _stream(pipe, p, audio, keep_frames=keep)
            wall = time.time() - t
            res_q.put(("done", idx, {"ms": ms, "slice": sl, "wall_s": wall, "frames": frames,
                                     "gpu_gb": round(torch.cuda.max_memory_allocated() / 1e9, 2),
                                     "rss_gb": round(resource.getrusage(resource.RUSAGE_SELF).ru_maxrss / 1e6, 2)}))
    except Exception as e:  # noqa: BLE001
        import traceback
        res_q.put(("error", idx, {"error": repr(e)[:500], "tb": traceback.format_exc()[-1500:]}))


def _summ(r):
    ms = r["ms"][1:] if len(r["ms"]) > 2 else r["ms"]  # the first chunk carries warm-up
    p50 = float(np.median(ms))
    return {"chunk_ms_p50": round(p50, 1), "chunk_ms_p95": round(float(np.percentile(ms, 95)), 1),
            "fps": round(r["slice"] / (p50 / 1000), 1),
            "fps_wall": round(r["slice"] * len(r["ms"]) / r["wall_s"], 1)}


def bench(variant, n_streams, cond_png, audio, warm_audio, save_cond=None, log=print, load_timeout=1200,
          save_audio=None):
    """Returns ({'workers': [...], 'k1': {...}, 'k2': ..., ...}, saved) where saved = {cond_png: frames} for the
    k=1 runs on worker 0 of every png in save_cond (for the quality check)."""
    import multiprocessing as mp

    ctx = mp.get_context("spawn")
    res_q = ctx.Queue()
    procs, cmds, out, saved = [], [], {"variant": variant, "workers": []}, {}

    pending = []  # messages that arrived for another worker than the one being waited on

    def wait(kind, idx, timeout):
        t_end = time.time() + timeout
        while time.time() < t_end:
            for j, (k, i, d) in enumerate(pending):
                if i == idx and k in (kind, "error"):
                    pending.pop(j)
                    return k, d
            try:
                pending.append(res_q.get(timeout=5))
            except Exception:  # noqa: BLE001
                if idx < len(procs) and not procs[idx].is_alive():
                    return "error", {"error": f"worker {idx} died (likely out of memory)"}
        return "error", {"error": f"timeout waiting for {kind} from worker {idx}"}

    try:
        for i in range(n_streams):
            q = ctx.Queue()
            p = ctx.Process(target=worker, args=(i, variant, q, res_q), daemon=True)
            p.start()
            procs.append(p)
            cmds.append(q)
            k, d = wait("loaded", i, load_timeout)
            if k == "error":
                out["workers"].append(d)
                log(f"{variant} worker {i} failed to load: {d.get('error')}")
                procs.pop().kill()
                cmds.pop()
                break
            # warm-up (compile) on a short audio, alone on the GPU
            cmds[i].put(("run", cond_png, warm_audio, time.time(), False))
            k2, d2 = wait("done", i, load_timeout)
            if k2 == "error":
                out["workers"].append({**d, **d2})
                log(f"{variant} worker {i} failed in warm-up: {d2.get('error')}")
                procs.pop().kill()
                cmds.pop()
                break
            d["warm_s"] = round(d2["wall_s"], 1)
            out["workers"].append(d)
            log(f"{variant} worker {i} ready {d}")
        for png in (save_cond or []):  # quality outputs: one student alone
            cmds[0].put(("run", png, save_audio if save_audio is not None else audio, time.time() + 0.5, True))
            k, d = wait("done", 0, 600)
            if k == "done":
                saved[png] = d["frames"]
        for k_n in range(1, len(procs) + 1):
            start = time.time() + 3.0
            for i in range(k_n):
                cmds[i].put(("run", cond_png, audio, start, False))
            per = []
            for i in range(k_n):
                k, d = wait("done", i, 900)
                if k == "error":
                    per.append(d)
                    continue
                s = _summ(d)
                s.update(gpu_gb=d["gpu_gb"], rss_gb=d["rss_gb"])
                per.append(s)
            ok = [s for s in per if "fps" in s]
            row = {"streams": per,
                   "min_fps": min(s["fps"] for s in ok) if len(ok) == k_n else None,
                   "max_p95_ms": max(s["chunk_ms_p95"] for s in ok) if ok else None,
                   "agg_fps": round(sum(s["fps"] for s in ok), 1)}
            row["live_ok"] = bool(row["min_fps"] is not None and row["min_fps"] >= 25.0)
            out[f"k{k_n}"] = row
            log(f"{variant} k={k_n} min_fps={row['min_fps']} p95={row['max_p95_ms']} live={row['live_ok']}")
    finally:
        for q in cmds:
            try:
                q.put(("stop",))
            except Exception:  # noqa: BLE001
                pass
        time.sleep(2)
        for p in procs:
            if p.is_alive():
                p.kill()
    return out, saved
