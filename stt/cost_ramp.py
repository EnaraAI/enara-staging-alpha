"""Listening cost track (6 Dec, owner go; plan PLAN_COST_50EGP): Meta Omnilingual on cheaper cards with many students.

One level = one card type + one engine setting + N students for S seconds, all in one container: listen.py serves on localhost and
N simulated students each hold one lesson socket for the whole level, streaming real stored clips in real time (20 ms frames), one
after another with a 3 s gap. Even students are Arabic lessons (fusha, Egyptian, mixed clips; lang ar = Egyptian, as lessons use),
odd students English lessons (English adults and children; lang en).

Per clip (true speech start/end from Silero VAD, offline):
  final after stop : last final of the clip minus the clip's speech end
  early final      : a final that arrived before the clip's speech end (the engine ended a sentence mid-clip)
  tail lost        : the clip's last final came before its speech end, and nothing after it (the "rest never came" bug)
  missing          : no final at all for the clip within its window
  errors           : finals with a decode error, socket errors
  WER              : the clip's finals joined, against its reference (diacritics/alef/ya/ta-marbuta/punctuation ignored)
Card: GPU busy %, memory. Cost: card $/h / students (continuous speech: the worst case).
Run: modal run stt/cost_ramp.py --gpu L4 --plan '[{"name":"x","students":3,"seconds":180,"args":[]}]' --out out
App "stt-listen-cost" (a test app; the live enara-listen is never touched). Each call stops when done.
"""
import json
import os
import re

import modal

HERE = os.path.dirname(os.path.abspath(__file__))
app = modal.App(os.environ.get("STT_APP") or "stt-listen-cost")  # scale test (7 Dec): one test app per card
vol = modal.Volume.from_name("stt-race-work")
OMNI_CARD = "omniASR_LLM_1B"
PRICE = {"L40S": 1.95, "L4": 0.80, "T4": 0.59, "A10G": 1.10, "H100": 3.95}
CPU_H, MEM_GB_H, EGP = 0.0000131 * 3600, 0.00000222 * 3600, 53.5  # Modal $ per core-hour and per GiB-hour; EGP per USD
# Pass rules (unchanged from the earlier rigs: stt-cost --stop-if-p95-over 1.5 and errors 0; the full-card plan: final p95 < 1.5 s,
# no lost sentence ends; no clip without a final). WER: no worse than the live setting (context decode) at 3 students on the
# L40S (38.5 %).
P95_LIMIT, WER_LIMIT = 1.5, 38.5


def _whisper_download():  # Whisper candidates baked into the image (no download at boot)
    from huggingface_hub import snapshot_download
    for repo, rev in (("openai/whisper-large-v3-turbo", "41f01f3fe87f28c78e2fbf8b568835947dd65ed9"),
                      ("mohammedaly22/whisper-large-v3-turbo-egyptian-code-switching", "2d9f6140a9a4e340541a3183e1700bafb336fd75")):
        snapshot_download(repo, revision=rev, allow_patterns=["*.json", "*.safetensors", "*.txt", "*.model"])


def _omni_download():
    from omnilingual_asr.models.inference.pipeline import ASRInferencePipeline
    ASRInferencePipeline(model_card=OMNI_CARD)


# the same image chain as the live page's Omnilingual card and the bench (cached layers), then the engine
img = (
    modal.Image.debian_slim(python_version="3.11")
    .apt_install("ffmpeg", "libsndfile1", "build-essential", "cmake", "clang", "libboost-all-dev", "zlib1g-dev",
                 "libbz2-dev", "liblzma-dev")
    .pip_install("torch==2.8.0", "torchaudio==2.8.0")
    .pip_install("omnilingual-asr==0.2.0", "torch==2.8.0", "torchaudio==2.8.0", "soundfile==0.13.1",
                 "pyarrow==20.0.0")
    .env({"XDG_CACHE_HOME": "/models/cache", "FAIRSEQ2_CACHE_DIR": "/models/cache/fairseq2"})
    .run_function(_omni_download, gpu="L40S", timeout=1800)
    .pip_install("silero-vad==6.3", "packaging==24.2", "websockets==14.1", "torch==2.8.0")
    .pip_install("transformers==4.46.3", "torch==2.8.0")  # Whisper candidates (7 Dec, smaller models)
    .run_function(_whisper_download, timeout=1200)
)
img_base = img  # (7 Dec, Egyptian track) the same cached layers, before the local files: egy_train.py builds on it
img = (
    img
    .add_local_file(os.path.join(HERE, "listen.py"), "/root/listen.py")
    .add_local_file(os.path.join(HERE, "probe_direct.py"), "/root/probe_direct.py")
    .add_local_file(os.path.join(HERE, "omni_graph.py"), "/root/omni_graph.py")
    .add_local_file(os.path.join(HERE, "probe_models.py"), "/root/probe_models.py")
)

DIAC = re.compile(r"[ً-ْٰـ]")
AR_DIGITS = str.maketrans("٠١٢٣٤٥٦٧٨٩", "0123456789")


def norm(t):
    t = DIAC.sub("", t.lower()).translate(AR_DIGITS)
    t = re.sub(r"[إأآا]", "ا", t).replace("ى", "ي").replace("ة", "ه")
    t = re.sub(r"[^\w\s]", " ", t)
    return t.split()


def wer(ref, hyp):
    r, h = norm(ref), norm(hyp)
    d = list(range(len(h) + 1))
    for i in range(1, len(r) + 1):
        prev, d[0] = d[0], i
        for j in range(1, len(h) + 1):
            cur = d[j]
            d[j] = min(d[j] + 1, d[j - 1] + 1, prev + (r[i - 1] != h[j - 1]))
            prev = cur
    return d[len(h)], max(1, len(r))


def pct(xs, q):
    xs = sorted(xs)
    return round(xs[min(len(xs) - 1, int(q * len(xs)))], 2) if xs else None


def run_level(gpu, lv, keep=None):
    import asyncio
    import subprocess
    import sys
    import time

    import numpy as np
    import soundfile as sf
    import torch
    import websockets
    from silero_vad import get_speech_timestamps, load_silero_vad

    keep = {} if keep is None else keep
    man = json.load(open("/work/sets/manifest.json"))
    vad = load_silero_vad()
    pools = keep.get("pools") or {}
    for st, hi in (("fusha", 10), ("egy", 16), ("mixed", 10), ("en", 10), ("kids", 10)):
        if st in pools:
            continue
        ms = sorted([m for m in man if m["set"] == st and 2.0 < m["dur"] <= hi], key=lambda m: m["dur"])[:14]
        clips = []
        for m in ms:
            a = sf.read(f"/work/sets/{st}/{m['id']}.wav", dtype="float32")[0]
            ts = get_speech_timestamps(torch.from_numpy(a), vad, sampling_rate=16000)
            if ts:
                clips.append({**m, "a": a, "sp0": ts[0]["start"] / 16000, "sp1": ts[-1]["end"] / 16000})
        pools[st] = clips
    keep["pools"] = pools
    arabic = [c for trio in zip(pools["fusha"], pools["egy"], pools["mixed"]) for c in trio]
    english = [c for pair in zip(pools["en"], pools["kids"]) for c in pair]
    GAP = 3.0

    dumps = []
    if lv.get("only"):
        english = [c for c in english if c["id"] in lv["only"]] or english
        arabic = [c for c in arabic if c["id"] in lv["only"]] or arabic

    def smi():
        q = subprocess.run(["nvidia-smi", "--query-gpu=memory.used", "--format=csv,noheader,nounits"], capture_output=True,
                           text=True).stdout
        return round(int(q.strip().splitlines()[0]) / 1024, 2)

    env = dict(os.environ, **({"OMNI_DTYPE": lv["dtype"]} if lv.get("dtype") else {}), **({"LISTEN_DEBUG": "1"} if lv.get("debug") else {}))
    if str(lv.get("model", "")).startswith("omni:"):  # (7 Dec, Egyptian track) a fine-tuned card on the stt-egy-ckpt volume
        env["FAIRSEQ2_USER_ASSET_DIR"] = "/ckpt/cards"
    t = time.time()
    p = keep.get("p")
    if p is not None and (p.poll() is not None or keep.get("args") != lv.get("args", [])):
        p.terminate()
        p.wait(timeout=30)
        p = keep["p"] = None
    kept = p is not None
    p = p or subprocess.Popen([sys.executable, "/root/listen.py", "serve", "--port", "8765", "--model", lv.get("model", "omni"), *lv.get("args", [])],
                         stdout=subprocess.PIPE, stderr=subprocess.STDOUT, text=True, env=env)
    log = []
    while not kept:
        line = p.stdout.readline()
        if not line:
            raise RuntimeError("server died: " + "".join(log[-15:]))
        log.append(line)
        if "listening" in line:
            break
    load_s = round(time.time() - t, 1)
    import threading
    if not kept:
        def drain():  # the server's output must keep flowing (a full pipe would stall it)
            for line in p.stdout:
                if line.startswith("DBG ") or "Traceback" in line or "Error" in line or "Exception" in line:
                    keep.setdefault("srv_log", []).append(line.rstrip()[:600])
        threading.Thread(target=drain, daemon=True).start()
    keep["p"], keep["args"] = p, lv.get("args", [])
    URL = "ws://127.0.0.1:8765/ws"

    async def stats():
        async with websockets.connect(URL) as ws:
            await ws.send(json.dumps({"type": "stats"}))
            return json.loads(await ws.recv())

    async def student(i, res, errs):
        pool = arabic if i % 2 == 0 else english
        lang = "ar" if i % 2 == 0 else "en"
        k0 = (i // 2) * 5
        if lv.get("all_lang") == "en":  # an English-lessons pool (7 Dec routing): every student English, varied clip order
            pool, lang, k0 = english, "en", (i * 3) % len(english)
        prompted = bool(lv.get("prompt")) and i % 2 == 0  # half the students carry the lesson prompt: WER with and without
        plan, off = [], 0.0
        k = 0
        while off < lv["seconds"]:
            c = pool[(k0 + k) % len(pool)]
            plan.append((off, c))
            off += len(c["a"]) / 16000 + GAP
            k += 1
        pcm = bytearray()
        for o, c in plan:
            pad = int(o * 16000) - len(pcm) // 2
            pcm += bytes(max(0, pad) * 2)
            pcm += (np.clip(c["a"], -1, 1) * 32767).astype("<i2").tobytes()
        pcm += bytes(int(GAP * 16000) * 2)
        ev = []
        try:
            # students don't start in lockstep; join_s (scale test): they join spread over that many seconds, in no order
            await asyncio.sleep((i * 0.618034 % 1.0) * lv["join_s"] if lv.get("join_s") else i * 0.37)
            from urllib.parse import quote
            q = f"lang={lang}" + (f"&prompt={quote(lv['prompt'])}" if prompted else "")
            async with websockets.connect(f"{URL}?{q}", max_size=None) as ws:
                async def rx():
                    async for m in ws:
                        ev.append((time.time(), json.loads(m)))
                r = asyncio.create_task(rx())
                t0 = time.time()
                for j, kk in enumerate(range(0, len(pcm), 640)):
                    await ws.send(bytes(pcm[kk:kk + 640]))
                    d = t0 + (j + 1) * 0.02 - time.time()
                    if d > 0:
                        await asyncio.sleep(d)
                await asyncio.sleep(6.0)  # long enough for any late final
                r.cancel()
        except Exception as e:
            errs.append(f"student {i}: {type(e).__name__}: {str(e)[:100]}")
            return
        fins = [(tt - t0, m) for tt, m in ev if m.get("type") == "final"]
        if lv.get("dump"):  # debug: every final and its timing, plus where each clip's speech sits
            dumps.append({"student": i, "finals": [(round(tt - t0, 2), m) for tt, m in ev if m.get("type") == "final"],
                          "clips": [(round(o, 2), c["id"], round(o + c["sp0"], 2), round(o + c["sp1"], 2)) for o, c in plan]})
        for n, (o, c) in enumerate(plan):
            lo = o + c["sp0"]
            hi = plan[n + 1][0] + plan[n + 1][1]["sp0"] if n + 1 < len(plan) else 1e9
            end = o + c["sp1"]
            if end > lv["seconds"] + 1:
                break
            f = [(tt, m) for tt, m in fins if lo <= tt < hi]
            ft = [(tt, m) for tt, m in f if (m.get("text") or "").strip()]
            e, nw = wer(c["ref"], " ".join(m["text"] for _, m in ft))
            res.append({"student": i, "prompted": prompted, "set": c["set"], "id": c["id"], "speech_s": round(c["sp1"] - c["sp0"], 2),
                        "finals": len(ft), "lag_s": round(ft[-1][0] - end, 2) if ft else None,
                        "early": sum(1 for tt, _ in ft if tt < end - 0.05), "tail_lost": bool(ft) and ft[-1][0] < end - 0.05,
                        "missing": not ft, "err": sum(1 for _, m in f if m.get("err")),
                        "empty": sum(1 for _, m in f if not (m.get("text") or "").strip()), "wer_e": e, "wer_n": nw,
                        "text": " ".join(m["text"] for _, m in ft)[:4000], "ref": c["ref"][:4000]})

    async def level():
        s0 = await stats()
        res, errs = [], []
        t = time.time()
        await asyncio.gather(*[student(i, res, errs) for i in range(lv["students"])])
        wall = time.time() - t
        s1 = await stats()
        return res, errs, wall, s0, s1

    mem_idle = smi()

    def proc_cpu(pid):  # seconds of CPU used by a process so far
        f = open(f"/proc/{pid}/stat").read().rsplit(")", 1)[1].split()
        return (int(f[11]) + int(f[12])) / os.sysconf("SC_CLK_TCK")
    util, stop = [], []

    def sample():  # nvidia-smi GPU utilisation, once a second
        while not stop:
            q = subprocess.run(["nvidia-smi", "--query-gpu=utilization.gpu", "--format=csv,noheader,nounits"],
                               capture_output=True, text=True).stdout.strip().splitlines()
            if q:
                util.append(float(q[0]))
            time.sleep(1.0)
    threading.Thread(target=sample, daemon=True).start()
    c0, h0, w0 = proc_cpu(p.pid), sum(os.times()[:2]), time.time()
    res, errs, wall, s0, s1 = asyncio.run(level())
    stop.append(1)
    srv_cores = round((proc_cpu(p.pid) - c0) / (time.time() - w0), 2)
    rig_cores = round((sum(os.times()[:2]) - h0) / (time.time() - w0), 2)
    if not keep.get("hold"):
        p.terminate()
        try:
            p.wait(timeout=30)  # the next level reuses the port and the GPU memory
        except subprocess.TimeoutExpired:
            p.kill()
        keep["p"] = None
    busy = s1["gpu_busy_s"] - s0["gpu_busy_s"]
    lags = [r["lag_s"] for r in res if r["lag_s"] is not None]
    out = {"name": lv["name"], "gpu": gpu, "students": lv["students"], "seconds": lv["seconds"], "args": lv.get("args", []),
           "load_s": load_s, "clips": len(res), "final_p50_s": pct(lags, 0.5), "final_p95_s": pct(lags, 0.95),
           "final_max_s": max(lags) if lags else None, "over_1s": sum(1 for x in lags if x > 1.0),
           "early_finals": sum(r["early"] for r in res), "clips_with_early": sum(1 for r in res if r["early"]),
           "tail_lost": sum(1 for r in res if r["tail_lost"]), "missing": sum(1 for r in res if r["missing"]),
           "errors": sum(r["err"] for r in res) + len(errs), "socket_errors": errs[:5],
           "gpu_busy_pct": round(100 * busy / wall, 1), "gpu_mem_gb": smi(), "gpu_mem_idle_gb": mem_idle,
           "gpu_mem_peak_torch_gb": s1.get("gpu_mem_peak_gb"),
           "usd_per_student_hour": round(PRICE.get(gpu, 0) / lv["students"], 3),
           "empty_finals": sum(r["empty"] for r in res),
           "gpu_share_per_student_pct": round(100 * busy / wall / lv["students"], 1),
           "gpu_util_smi_pct": round(sum(util) / len(util), 1) if util else None, "server_cpu_cores": srv_cores,
           "students_rig_cpu_cores": rig_cores, "decodes": s1.get("decodes", 0) - s0.get("decodes", 0)}
    if lv.get("prompt"):  # WER of the students with the lesson prompt and of those without, per set
        for st in ("en", "kids", "fusha", "egy", "mixed"):
            for flag, tag in ((True, "prompt"), (False, "noprompt")):
                rs = [r for r in res if r["set"] == st and r["prompted"] == flag]
                if rs:
                    out[f"wer_{st}_{tag}"] = round(100 * sum(r["wer_e"] for r in rs) / sum(r["wer_n"] for r in rs), 1)
    for st in ("fusha", "egy", "mixed", "en", "kids"):
        rs = [r for r in res if r["set"] == st]
        if rs:
            out[f"wer_{st}"] = round(100 * sum(r["wer_e"] for r in rs) / sum(r["wer_n"] for r in rs), 1)
    out["wer_all"] = round(100 * sum(r["wer_e"] for r in res) / max(1, sum(r["wer_n"] for r in res)), 1)
    cores = max(1.0, -(-srv_cores // 1))  # a production listener reserves the cores its server used, rounded up
    usd_h = PRICE.get(gpu, 0) + cores * CPU_H + 12 * MEM_GB_H
    out["card_usd_h"], out["egp_per_student_hour"] = round(usd_h, 3), round(usd_h / lv["students"] * EGP, 1)
    why = [w for w, bad in (("final p95", (out["final_p95_s"] or 99) >= P95_LIMIT), ("lost tails", out["tail_lost"] > 0),
                            ("missing finals", out["missing"] > 0), ("errors", out["errors"] > 0),
                            ("WER", out["wer_all"] > WER_LIMIT)) if bad]
    out["pass"], out["why_fail"] = not why, why
    out["bad_examples"] = [r for r in res if r["tail_lost"] or r["missing"] or (r["lag_s"] or 0) > 1.5][:8]
    out["clips_detail"] = res
    if dumps:
        out["dump"] = dumps
    if lv.get("debug"):
        out["server_log"] = keep.get("srv_log", [])[-3000:]
    return out


KW = dict(image=img, volumes={"/work": vol}, timeout=1800, cpu=6, memory=16384)


@app.function(gpu="L40S", **KW)
def ramp_l40s(gpu, lv):
    return run_level(gpu, lv)


@app.function(gpu="L4", **KW)
def ramp_l4(gpu, lv):
    return run_level(gpu, lv)


@app.function(gpu="T4", **KW)
def ramp_t4(gpu, lv):
    return run_level(gpu, lv)


@app.function(gpu="H100", **KW)
def ramp_h100_many(gpu, lvs):  # every level in one container: one start, no idle between levels
    out = []
    for lv in lvs:
        r = run_level(gpu, lv)
        out.append(r)
        print("LEVEL " + json.dumps({k: v for k, v in r.items() if k not in ("clips_detail", "bad_examples", "dump")}), flush=True)
        if r["errors"] > 0:
            break
    return out


FN = {"L40S": ramp_l40s, "L4": ramp_l4, "T4": ramp_t4}
SCALE_KW = dict(image=img, volumes={"/work": vol, "/ckpt": modal.Volume.from_name("stt-egy-ckpt", create_if_missing=True)},
                timeout=1800, cpu=6, memory=12288)


def scale_many(gpu, lvs, budget, probe="probe_direct.py"):
    """Scale test (7 Dec): boot probe (direct vs file decode, same clips), then the levels on one kept server; yields each result
    as it exists; stops at the first failed level, or before a level that would take the container past `budget` dollars."""
    import subprocess
    import sys
    import time
    t0 = time.time()
    rate = (PRICE[gpu] + 6 * CPU_H + 12 * MEM_GB_H) / 3600
    try:
        if lvs and lvs[0].get("no_probe"):  # the same decode path already passed its probe in earlier rounds
            raise StopIteration
        pr = subprocess.run([sys.executable, "/root/" + probe], capture_output=True, text=True, timeout=420)  # bounds the probe cost
        line = [x for x in pr.stdout.splitlines() if x.startswith("PROBE ")]
        probe = json.loads(line[-1][6:]) if line else {"pass": False, "error": (pr.stdout + pr.stderr)[-1500:]}
    except StopIteration:
        probe = {"pass": True, "skipped": "probe passed in earlier rounds (same decode path)"}
    except subprocess.TimeoutExpired as e:  # keep what the probe finished (one MODEL line per model)
        got = (e.stdout or b"").decode() if isinstance(e.stdout, bytes) else (e.stdout or "")
        probe = {"pass": False, "error": "probe time limit", "models": [x for x in got.splitlines() if x.startswith("MODEL ")]}
    except Exception as e:  # never raise at boot: report and stop
        probe = {"pass": False, "error": f"{type(e).__name__}: {e}"[:500]}
    probe["spent_usd"] = round((time.time() - t0) * rate, 3)
    yield {"probe": probe}
    if not probe.get("pass"):
        return
    keep = {"hold": True}
    for lv in lvs:
        est = (time.time() - t0 + lv["seconds"] + 30) * rate
        if est > budget:
            yield {"stop": f"budget: next level would bring this card to ${est:.2f} (> ${budget:.2f})"}
            return
        r = run_level(gpu, lv, keep)
        r["spent_usd"] = round((time.time() - t0) * rate, 3)
        yield r
        if not r["pass"] and not set(r["why_fail"]) <= set(lv.get("go_on_despite", [])):
            return


@app.function(gpu="L4", **SCALE_KW)
def scale_l4(gpu, lvs, budget, probe="probe_direct.py"):
    yield from scale_many(gpu, lvs, budget, probe)


@app.function(gpu="L40S", **SCALE_KW)
def scale_l40s(gpu, lvs, budget, probe="probe_direct.py"):
    yield from scale_many(gpu, lvs, budget, probe)


@app.local_entrypoint()
def scale(gpu: str = "L4", plan: str = "[]", out: str = "out", budget: float = 0.2, probe: str = "probe_direct.py"):
    os.makedirs(out, exist_ok=True)
    fn = {"L4": scale_l4, "L40S": scale_l40s}[gpu]
    for r in fn.remote_gen(gpu, json.loads(plan), budget, probe):
        if "probe" in r:
            json.dump(r["probe"], open(f"{out}/probe_{gpu}.json", "w"), ensure_ascii=False, indent=1)
            print("PROBE " + json.dumps(r["probe"], ensure_ascii=False)[:3000], flush=True)
            continue
        if "stop" in r:
            print("STOP " + r["stop"], flush=True)
            continue
        json.dump(r, open(f"{out}/scale_{gpu}_{r['name']}.json", "w"), ensure_ascii=False, indent=1)
        print("LEVEL " + json.dumps({k: v for k, v in r.items() if k not in ("clips_detail", "bad_examples", "dump")},
                                    ensure_ascii=False), flush=True)
        for b in r["bad_examples"][:3]:
            print("   bad:", json.dumps({k: b[k] for k in ("set", "id", "finals", "lag_s", "early", "tail_lost", "missing", "text")},
                                         ensure_ascii=False), flush=True)


@app.local_entrypoint()
def main(gpu: str = "L4", plan: str = "[]", out: str = "out", stop_if_p95_over: float = 99.0):
    os.makedirs(out, exist_ok=True)
    if gpu == "H100":
        for r in ramp_h100_many.remote(gpu, json.loads(plan)):
            json.dump(r, open(f"{out}/cost_{gpu}_{r['name']}.json", "w"), ensure_ascii=False, indent=1)
            print("LEVEL " + json.dumps({k: v for k, v in r.items() if k not in ("clips_detail", "bad_examples", "dump")},
                                        ensure_ascii=False), flush=True)
        return
    for lv in json.loads(plan):
        r = FN[gpu].remote(gpu, lv)
        json.dump(r, open(f"{out}/cost_{gpu}_{lv['name']}.json", "w"), ensure_ascii=False, indent=1)
        short = {k: v for k, v in r.items() if k not in ("clips_detail", "bad_examples")}
        print("LEVEL " + json.dumps(short, ensure_ascii=False), flush=True)
        for b in r["bad_examples"][:4]:
            print("   bad:", json.dumps({k: b[k] for k in ("set", "id", "finals", "lag_s", "early", "tail_lost", "missing", "text")},
                                         ensure_ascii=False), flush=True)
        if (r["final_p95_s"] or 99) > stop_if_p95_over or r["errors"] > 0:
            print("STOP: this level failed; no bigger level on this card", flush=True)
            break
