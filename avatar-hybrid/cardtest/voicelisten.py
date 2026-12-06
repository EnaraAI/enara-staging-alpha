"""6 Dec card test (owner): listening (Meta Omnilingual omniASR_LLM_1B) + speaking (VoxCPM2 + the live fine-tune e1_s1400)
together on ONE card, no avatar. How many simultaneous students does one card serve?

One ephemeral test app ("vl-cardtest", modal run; no live app touched). Everything runs in one GPU container: the
listener (one process, it batches across students), VoxCPM2 replicas (one process each, one sentence at a time each: at
this VoxCPM commit the KV cache is fixed at batch 1, so concurrent sentences cannot be batched; replicas are the way to
run several at once), and the simulated students (asyncio in the same container: no network in the numbers).

Each simulated student, in a loop: a real tutor-length reply (2-3 sentences, fusha / Egyptian / English / mixed, a mood
each) asked for one sentence at a time like the LMS's per-lesson queue (the next sentence is sent when the one before it
is made), then waits while it "plays"; then a real student clip streamed to the listener in real time (20 ms frames,
then silence) and waits for the final words; then 1.5 s for the tutor's LLM; again.
Levels: 2, 4, 6, ... students for `secs` each; stops at the first level that fails, or when the card time would pass
`max_card_s` (the spend cap).
Pass per level: voice first audio p95 < 1 s (from the request, queue included), every sentence's RTF < 1, listening
final p95 < 1 s after the clip's speech ends, 0 errors.
"""
import json
import os
import time
from pathlib import Path

import modal

HERE = Path(__file__).parent
GPU = os.environ.get("VL_GPU", "L40S")
VOX_SHA = "300e4260b509066151d623dc9c0aa922cf82232b"
VOX_REV = "7936080b41163874f38610f46f438e2c0757f9fd"

image = (
    modal.Image.debian_slim(python_version="3.11")
    .apt_install("git", "ffmpeg", "libsndfile1", "build-essential", "zlib1g-dev", "libbz2-dev", "liblzma-dev")
    .run_commands(f"python3 -m venv /opt/vox && /opt/vox/bin/pip install -q git+https://github.com/OpenBMB/VoxCPM@{VOX_SHA} soundfile==0.12.1",
                  f"HF_HOME=/tmp/hfc /opt/vox/bin/python -c \"from huggingface_hub import snapshot_download as d; d('openbmb/VoxCPM2', revision='{VOX_REV}', local_dir='/opt/voxcpm2')\" && rm -rf /tmp/hfc")
    .add_local_file(str(HERE / "stt/requirements.txt"), "/opt/stt_req.txt", copy=True)
    .run_commands("python3 -m pip install -q uv==0.5.11 && uv venv -q --python-preference only-managed -p 3.11 /opt/stt && "
                  "export CPATH=$(/opt/stt/bin/python -c 'import sysconfig; print(sysconfig.get_paths()[\"include\"])') && "
                  "VIRTUAL_ENV=/opt/stt uv pip install -q -r /opt/stt_req.txt")
    .run_commands("HF_HOME=/opt/stt/hf FAIRSEQ2_CACHE_DIR=/opt/stt/fs2 XDG_CACHE_HOME=/opt/stt/cache /opt/stt/bin/python -c \"from "
                  "omnilingual_asr.models.inference.pipeline import ASRInferencePipeline as P; P(model_card='omniASR_LLM_1B')\"",
                  gpu="L40S")
    .pip_install("websockets==14.1", "numpy==2.1.3")
    .add_local_file(str(HERE / "stt/listen.py"), "/opt/stt/listen.py", copy=True)
)
app = modal.App("vl-cardtest", image=image)
work = modal.Volume.from_name("avatar-hybrid-work")
voicevol = modal.Volume.from_name("enara-voice")
sttw = modal.Volume.from_name("stt-race-work")
board = modal.Dict.from_name("vl-cardtest-levels", create_if_missing=True)  # each level's numbers the moment it ends (peek)

VOX_W = r"""
# one VoxCPM2 replica (own venv /opt/vox), one sentence at a time. POST {text, lang, gender, mood} -> timings only.
import json, os, sys, threading, time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import numpy as np, torch
from voxcpm import VoxCPM
PREFIX = {"neutral": "", "calm": "(calm, slow and clear teaching tone)", "gentle": "(gentle, soft and kind tone)",
          "happy": "(happy, warm and praising tone)", "curious": "(curious, interested questioning tone)",
          "excited": "(excited, energetic and enthusiastic tone)"}
port = int(sys.argv[1])
t0 = time.time()
LORA = "/voice/lora/e1_s1400"
m = VoxCPM.from_pretrained("/opt/voxcpm2", load_denoiser=False, optimize=True,
                           **({"lora_weights_path": LORA} if os.path.isdir(LORA) else {}))
SR = m.tts_model.sample_rate
lock = threading.Lock()
def ref(lang, g):
    return "/work/voice/refs/%s_%s_calm.wav" % ("en" if lang == "en" else "ar", g if g in ("m", "f") else "m")
def synth(text, lang="ar", gender="m", mood="neutral"):
    t_in = time.time()
    with lock:
        t_go, first, n = time.time(), None, 0
        for c in m.generate_streaming(text=PREFIX.get(mood, "") + text, reference_wav_path=ref(lang, gender),
                                      cfg_value=2.0, inference_timesteps=10):
            if first is None:
                first = time.time()
            n += np.asarray(c).size
        t_end = time.time()
    return {"ttfa_ms": round((first - t_in) * 1000, 1), "queue_ms": round((t_go - t_in) * 1000, 1),
            "gen_ms": round((t_end - t_go) * 1000, 1), "audio_s": round(n / SR, 3),
            "rtf": round((t_end - t_go) / max(1e-3, n / SR), 3)}
for _ in range(2):
    synth("Hello, let's begin.", "en")
print("VOX_READY", port, "lora" if os.path.isdir(LORA) else "base", round(time.time() - t0, 1), "s",
      torch.cuda.max_memory_allocated() // 2**20, "MB", flush=True)
class H(BaseHTTPRequestHandler):
    def log_message(self, *a):
        pass
    def do_POST(self):
        req = json.loads(self.rfile.read(int(self.headers.get("Content-Length") or 0)) or b"{}")
        try:
            out = {"ok": True, **synth(str(req.get("text", "")), str(req.get("lang", "ar")), str(req.get("gender", "m")),
                                       str(req.get("mood", "neutral")))}
        except Exception as e:
            out = {"ok": False, "why": repr(e)[:300]}
        d = json.dumps(out).encode()
        self.send_response(200); self.send_header("Content-Length", str(len(d))); self.end_headers()
        self.wfile.write(d)
ThreadingHTTPServer(("127.0.0.1", port), H).serve_forever()
"""

STU_TURNS = [  # student turns on the volume stt-race-work (the STT bench's own clips), as the earlier card tests
    ("fusha/fusha_0007", "msa"), ("en/en_0076", "en"), ("mixed/mixed_0000", "ar"), ("kids/kids_0000", "en"),
    ("fusha/fusha_0010", "msa"), ("en/en_0079", "en"), ("mixed/mixed_0002", "ar"), ("kids/kids_0001", "en"),
    ("egy/egy_0001", "ar"), ("fusha/fusha_0016", "msa"), ("en/en_0080", "en"), ("mixed/mixed_0003", "ar"),
    ("kids/kids_0002", "en")]


def _replies() -> list:
    """tutor-length replies from the voice bake-off sentences (fusha fully diacritised), as the earlier card tests"""
    S = json.loads(Path("/work/voice/ft/eval_sentences.json").read_text())
    by = {x["sid"]: x for x in S["base"]}
    plan = [("f01 f04 f06", "calm"), ("e01 e03 e10", "happy"), ("n01 n05 n06", "calm"), ("m01 m03 m05", "neutral"),
            ("e02 e04 e08", "gentle"), ("n03 n07", "happy"), ("f05 f08 f09", "calm"), ("n04 n08", "curious"),
            ("f10 f12 f13", "neutral"), ("e05 e07 e09", "curious"), ("m02 m04 n10", "excited"), ("f11 f15 f07", "gentle")]
    return [[{"text": by[i]["text"], "lang": "en" if by[i]["set"] == "en" else "ar", "mood": mo} for i in ids.split()]
            for ids, mo in plan]


def _pct(v, p):
    a = sorted(x for x in v if x is not None)
    return round(a[min(len(a) - 1, int(len(a) * p))], 1) if a else None


@app.function(gpu=GPU, cpu=4, memory=32768, timeout=2400, retries=0,
              volumes={"/work": work.read_only(), "/voice": voicevol.read_only(), "/sttw": sttw.read_only()})
def card(levels: str = "2,4,6,8,10", secs: float = 300.0, replicas: int = 3, max_card_s: float = 1080.0,
         stt_args: str = "", tag: str = "", stt_limit_ms: float = 1000.0) -> dict:
    import asyncio
    import random
    import subprocess
    import threading
    import urllib.request

    import websockets

    T0 = time.time()
    res = {"gpu": GPU, "replicas": replicas, "secs": secs, "levels": []}
    smi = lambda: [float(x) for x in subprocess.run(  # noqa: E731
        ["nvidia-smi", "--query-gpu=utilization.gpu,memory.used,memory.total", "--format=csv,noheader,nounits"],
        capture_output=True, text=True).stdout.strip().split(",")]

    # ------------------------------------------------------------------ servers (fail fast: no crash loop, no retry)
    env = {**os.environ, "FAIRSEQ2_CACHE_DIR": "/opt/stt/fs2", "XDG_CACHE_HOME": "/opt/stt/cache", "HF_HOME": "/opt/stt/hf"}
    stt = subprocess.Popen(["/opt/stt/bin/python", "/opt/stt/listen.py", "serve", "--port", "8765", *stt_args.split()],
                           stdout=subprocess.PIPE, stderr=subprocess.STDOUT, text=True, env=env)
    stt_log = []

    def pump(p, sink, mark, ev):
        for line in p.stdout:
            sink.append(line.rstrip()[:300])
            if mark in line:
                ev.set()
    stt_ev = threading.Event()
    threading.Thread(target=pump, args=(stt, stt_log, "listening on", stt_ev), daemon=True).start()
    if not stt_ev.wait(600) or stt.poll() is not None:
        print("VL_BOOT_FAILED listener", stt_log[-15:], flush=True)
        stt.kill()
        return {**res, "error": "listener did not start", "log": stt_log[-30:]}
    res["boot_stt_s"] = round(time.time() - T0, 1)
    res["gpu_after_stt"] = smi()
    Path("/tmp/vox_w.py").write_text(VOX_W)
    vox, vlogs, vevs = [], [], []
    for k in range(replicas):  # all at once (card time is the cost)
        lg, ev = [], threading.Event()
        p = subprocess.Popen(["/opt/vox/bin/python", "/tmp/vox_w.py", str(8771 + k)], stdout=subprocess.PIPE,
                             stderr=subprocess.STDOUT, text=True)
        threading.Thread(target=pump, args=(p, lg, "VOX_READY", ev), daemon=True).start()
        vox.append(p); vlogs.append(lg); vevs.append(ev)
    for k, (p, lg, ev) in enumerate(zip(vox, vlogs, vevs)):
        if not ev.wait(max(1.0, 600 - (time.time() - T0))) or p.poll() is not None:
            print("VL_BOOT_FAILED voice", k, lg[-15:], flush=True)
            for q in [stt, *vox]:
                q.kill()
            return {**res, "error": f"voice replica {k} did not start", "log": lg[-30:]}
        print("VOX", k, [x for x in lg if "VOX_READY" in x], flush=True)
    res["boot_s"] = round(time.time() - T0, 1)
    res["gpu_after_boot"] = smi()
    try:
        board[f"{tag}:boot"] = {k: res[k] for k in ("boot_stt_s", "boot_s", "gpu_after_stt", "gpu_after_boot")} | {"at": time.time()}
    except Exception:  # noqa: BLE001
        pass
    print("VL_BOOT", json.dumps({k: res[k] for k in ("boot_stt_s", "boot_s", "gpu_after_stt", "gpu_after_boot")}), flush=True)

    # ------------------------------------------------------------------ inputs
    replies = _replies()
    man = json.loads(Path("/sttw/sets/manifest.json").read_text())
    ref_of = {}
    for it in (man.get("items") if isinstance(man, dict) else man) or []:
        if isinstance(it, dict) and it.get("id"):
            ref_of[f"{it.get('set', '')}/{it['id']}"] = it.get("ref") or it.get("text")
    clips = {}
    for cid, _ in STU_TURNS:
        pcm = subprocess.run(["ffmpeg", "-loglevel", "error", "-i", f"/sttw/sets/{cid}.wav", "-ac", "1", "-ar", "16000",
                              "-f", "s16le", "-"], capture_output=True).stdout
        clips[cid] = pcm

    inflight = [0] * replicas

    def tts_call(port, body):
        rq = urllib.request.Request(f"http://127.0.0.1:{port}/", data=json.dumps(body).encode(),
                                    headers={"Content-Type": "application/json"})
        return json.loads(urllib.request.urlopen(rq, timeout=180).read())

    async def sentence(s, gender):
        k = min(range(replicas), key=lambda i: inflight[i])  # the least busy replica
        inflight[k] += 1
        t = time.time()
        try:
            r = await asyncio.to_thread(tts_call, 8771 + k, {**s, "gender": gender})
        except Exception as e:  # noqa: BLE001
            r = {"ok": False, "why": repr(e)[:200]}
        finally:
            inflight[k] -= 1
        r["client_ms"] = round((time.time() - t) * 1000, 1)
        r["first_audio_ms"] = round(r["ttfa_ms"] + (r["client_ms"] - r["queue_ms"] - r["gen_ms"]), 1) if r.get("ok") else None
        r["replica"] = k
        return r

    async def listen(cid, lang):
        pcm = clips[cid]
        speech_s = len(pcm) / 32000
        pcm = pcm + bytes(int(1.2 * 32000))
        ev = []
        try:
            async with websockets.connect("ws://127.0.0.1:8765/ws?lang=" + lang, max_size=None) as ws:
                t0 = time.time()

                async def rx():
                    async for m in ws:
                        if isinstance(m, str):
                            e = json.loads(m)
                            e["t"] = round(time.time() - t0, 3)
                            ev.append(e)
                r = asyncio.create_task(rx())
                for i in range(0, len(pcm), 640):
                    await ws.send(pcm[i:i + 640])
                    dl = t0 + (i + 640) / 32000 - time.time()
                    if dl > 0:
                        await asyncio.sleep(dl)
                forced = False
                await asyncio.sleep(0.6)
                if not any(e.get("type") == "final" and e["t"] > speech_s - 0.3 for e in ev):
                    forced = True
                    await ws.send(json.dumps({"type": "end"}))
                    for _ in range(60):
                        if any(e.get("type") == "final" and e["t"] > speech_s - 0.3 for e in ev):
                            break
                        await asyncio.sleep(0.1)
                r.cancel()
        except Exception as e:  # noqa: BLE001
            return {"ok": False, "why": repr(e)[:200], "clip": cid}
        fin = [e for e in ev if e.get("type") == "final" and e["t"] > speech_s - 0.3]
        par = [e for e in ev if e.get("type") == "partial"]
        return {"ok": bool(fin), "clip": cid, "lang": lang, "speech_s": round(speech_s, 2), "forced_end": forced,
                "final_after_end_ms": round((fin[0]["t"] - speech_s) * 1000) if fin else None,
                "final_lag_ms": fin[0].get("lag_ms") if fin else None, "partials": len(par),
                "text": " ".join(e.get("text", "") for e in ev if e.get("type") == "final").strip(),
                "ref": ref_of.get(cid)}

    async def student(idx, n, end, out):
        rnd = random.Random(idx)
        await asyncio.sleep(rnd.uniform(0, min(8.0, 1.0 * n)))  # students do not all start on the same frame
        gender = "f" if idx % 2 else "m"
        k = 0
        while time.time() < end["at"]:
            rep = replies[(k + idx * 5) % len(replies)]
            play_end = 0.0
            for s in rep:
                t_send = time.time()
                r = await sentence(s, gender)
                r.update(student=idx, lang=s["lang"], chars=len(s["text"]))
                out["tts"].append(r)
                if r.get("ok"):
                    start = max(play_end, t_send + r["first_audio_ms"] / 1000)
                    play_end = start + r["audio_s"]
            if play_end > time.time():
                await asyncio.sleep(play_end - time.time())  # the student listens to the reply
            if time.time() >= end["at"]:
                break
            cid, lang = STU_TURNS[(k + idx * 4) % len(STU_TURNS)]
            out["stt"].append({**await listen(cid, lang), "student": idx})
            await asyncio.sleep(1.5)  # the tutor's LLM
            k += 1

    async def level(n):
        out = {"tts": [], "stt": []}
        samples, stop = [], threading.Event()

        def sample():
            while not stop.is_set():
                try:
                    samples.append(smi())
                except Exception:  # noqa: BLE001
                    pass
                stop.wait(1.0)
        th = threading.Thread(target=sample, daemon=True)
        th.start()
        t = time.time()
        end = {"at": t + secs, "early": None}

        async def watch():  # a clear failure (twice a limit, on enough samples) ends the level early: no burnt card time
            while time.time() < end["at"]:
                await asyncio.sleep(15)
                fa = [x["first_audio_ms"] for x in out["tts"] if x.get("ok")]
                fs = [x["final_after_end_ms"] for x in out["stt"] if x.get("ok")]
                errs = sum(1 for x in out["tts"] + out["stt"] if not x.get("ok"))
                why = [w for w, bad in (("first audio p95 > 2 s", len(fa) >= 12 and _pct(fa, .95) > 2000),
                                        ("listening p95 > 2x limit", len(fs) >= 6 and _pct(fs, .95) > 2 * stt_limit_ms),
                                        ("rtf > 1.2", any(x.get("rtf", 0) > 1.2 for x in out["tts"] if x.get("ok"))),
                                        ("errors", errs >= 3)) if bad]
                if why and time.time() - t >= 60:
                    end["early"] = why
                    end["at"] = time.time()
                    print(f"VL_EARLY level {n} clearly fails at {time.time() - t:.0f} s: {why}", flush=True)
        wt = asyncio.create_task(watch())
        await asyncio.gather(*(student(i, n, end, out) for i in range(n)))
        wt.cancel()
        stop.set()
        tt, ss = out["tts"], out["stt"]
        ok_t = [x for x in tt if x.get("ok")]
        ok_s = [x for x in ss if x.get("ok")]
        errs = (len(tt) - len(ok_t)) + (len(ss) - len(ok_s))
        rtf_max = max((x["rtf"] for x in ok_t), default=None)
        summ = {"n": n, "wall_s": round(time.time() - t, 1), "ended_early": end["early"], "sentences": len(tt), "turns": len(ss), "errors": errs,
                "tts_first_audio_ms": {"p50": _pct([x["first_audio_ms"] for x in ok_t], .5),
                                       "p95": _pct([x["first_audio_ms"] for x in ok_t], .95),
                                       "max": _pct([x["first_audio_ms"] for x in ok_t], 1.0)},
                "tts_queue_ms": {"p50": _pct([x["queue_ms"] for x in ok_t], .5), "p95": _pct([x["queue_ms"] for x in ok_t], .95)},
                "tts_rtf": {"p50": _pct([x["rtf"] for x in ok_t], .5), "p95": _pct([x["rtf"] for x in ok_t], .95), "max": rtf_max},
                "tts_audio_s": round(sum(x["audio_s"] for x in ok_t), 1),
                "stt_final_after_end_ms": {"p50": _pct([x["final_after_end_ms"] for x in ok_s], .5),
                                           "p95": _pct([x["final_after_end_ms"] for x in ok_s], .95),
                                           "max": _pct([x["final_after_end_ms"] for x in ok_s], 1.0)},
                "stt_forced": sum(1 for x in ss if x.get("forced_end")),
                "gpu_util": {"mean": round(sum(s[0] for s in samples) / max(1, len(samples)), 1),
                             "max": max((s[0] for s in samples), default=None)},
                "gpu_mem_mb": {"max": max((s[1] for s in samples), default=None), "total": samples[0][2] if samples else None}}
        fa95, f95 = summ["tts_first_audio_ms"]["p95"], summ["stt_final_after_end_ms"]["p95"]
        # stt_limit_ms: the listening limit the ramp goes on with (1 s = the owner's; one student alone is at about
        # 1.4 s on this listener, so a ramp may use a higher one to find where the card itself runs out); the 1 s verdict is kept
        summ["listening_under_1s"] = f95 is not None and f95 < 1000
        summ["pass"] = bool(ok_t and ok_s and errs == 0 and fa95 is not None and fa95 < 1000 and rtf_max is not None
                            and rtf_max < 1 and f95 is not None and f95 < stt_limit_ms)
        summ["why_fail"] = [w for w, bad in (("first audio p95", fa95 is None or fa95 >= 1000),
                                             ("rtf", rtf_max is None or rtf_max >= 1),
                                             (f"listening p95 >= {stt_limit_ms:.0f} ms", f95 is None or f95 >= stt_limit_ms), ("errors", errs > 0)) if bad]
        return summ, out

    async def run():
        for n in [int(x) for x in levels.split(",") if x.strip()]:
            if time.time() - T0 + secs > max_card_s:
                print(f"VL_STOP card-time cap: level {n} would end past {max_card_s:.0f} s of card time", flush=True)
                res["stopped"] = f"cap before {n}"
                break
            summ, out = await level(n)
            res["levels"].append(summ)
            Path(f"/tmp/vl_level{n}.json").write_text(json.dumps({"summary": summ, **out}, ensure_ascii=False))
            res.setdefault("raw", {})[str(n)] = out
            print("VL_LEVEL", json.dumps(summ), flush=True)
            try:
                board[f"{tag}:{n}"] = {**summ, "card_s": round(time.time() - T0, 1), "at": time.time()}
            except Exception as e:  # noqa: BLE001
                print("board", repr(e)[:200], flush=True)
            if not summ["pass"]:
                print(f"VL_STOP level {n} fails ({', '.join(summ['why_fail'])}): no bigger level", flush=True)
                res["stopped"] = f"fail at {n}"
                break
    asyncio.run(run())
    res["card_s"] = round(time.time() - T0, 1)
    for p in [stt, *vox]:
        p.kill()
    return res


@app.local_entrypoint()
def main(out: str = "out", levels: str = "2,4,6,8,10", secs: float = 300.0, replicas: int = 3,
         max_card_s: float = 1080.0, stt_args: str = "", tag: str = "run", stt_limit_ms: float = 1000.0):
    t = time.time()
    r = card.remote(levels, secs, replicas, max_card_s, stt_args, tag, stt_limit_ms)
    Path(out).mkdir(parents=True, exist_ok=True)
    raw = r.pop("raw", {})
    for n, o in raw.items():
        Path(out, f"level{n}.json").write_text(json.dumps(o, ensure_ascii=False, indent=1))
    Path(out, "voicelisten.json").write_text(json.dumps(r, ensure_ascii=False, indent=1))
    print("VL_DONE", json.dumps({k: v for k, v in r.items() if k != "levels"}), round(time.time() - t, 1), "s", flush=True)


@app.local_entrypoint()
def peek(out: str = "out", tag: str = "run"):
    """the numbers of each level that has ended so far (no GPU)"""
    for k, v in sorted(board.items(), key=lambda kv: kv[1].get("at", 0)):
        if k.startswith(tag + ":"):
            print("VL_PEEK", k, json.dumps(v), flush=True)
