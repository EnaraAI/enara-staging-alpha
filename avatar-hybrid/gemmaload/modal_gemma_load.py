"""Load test (6 Dec, owner GO): how many live lessons can ONE L40S running only the tutor brain (Gemma 4 31B 4-bit,
vLLM) serve? Separate test app "gemma-load"; the live app tutor-gemma is not touched (its weights volume is only read).

Same image, GPU, cpu/memory and `vllm serve` args as modal_llm.py (tutor-gemma). One container: vLLM starts, then the
ramp runs by itself (10, 20, 30, 40 lessons x 3 min, stop at the first fail; if 10 fails, 5 and 2). Each lesson sends a
streamed turn every 30-60 s; its prompt is a saved real ENARA tutor prompt (21 Nov) whose fixed part repeats every turn
(head always; teaching moves + context too when the moves stay the same, half the turns), the conversation grows.
Results go to the modal.Dict "gemma-load-res" (keys L0, L1, ..., end); the workflow's level jobs print them.
A budget cap inside the container (GL_CAP_S of GPU time from container start) ends the ramp before it is passed.
"""
import json
import os
import subprocess
import time
from pathlib import Path

import modal

REPO = "google/gemma-4-31B-it-qat-w4a16-ct"
NAME = "gemma-4-31b"
GPU = os.environ.get("GL_GPU", "L40S")
HERE = Path(__file__).parent

app = modal.App("gemma-load")
work = modal.Volume.from_name("avatar-hybrid-work")
res = modal.Dict.from_name("gemma-load-res", create_if_missing=True)
image = (  # identical to tutor-gemma's image (modal_llm.py) + the 20 saved prompts
    modal.Image.from_registry("nvidia/cuda:12.9.0-devel-ubuntu22.04", add_python="3.12")
    .entrypoint([])
    .pip_install("vllm==0.34.0", "hf_transfer==0.1.9")
    .env({"PYTHONUNBUFFERED": "1", "HF_HOME": "/work/hf_llm", "HF_HUB_OFFLINE": "1"})
    .add_local_file(str(HERE.parent / "cardtest/fullcard_prompts.json"), "/root/prompts.json")
)

SERVE = ["vllm", "serve", REPO, "--served-model-name", NAME, "--host", "127.0.0.1", "--port", "8000",
         "--max-model-len", "8192", "--gpu-memory-utilization", "0.92",
         "--limit-mm-per-prompt", '{"image": 0, "audio": 0}']  # = tutor-gemma's args (host local only)
T0 = time.time()


def _gpu():
    try:
        o = subprocess.run(["nvidia-smi", "--query-gpu=utilization.gpu,memory.used", "--format=csv,noheader,nounits"],
                           capture_output=True, text=True, timeout=5).stdout.strip().split(",")
        return float(o[0]), float(o[1])
    except Exception:  # noqa: BLE001
        return None, None


def _metrics(text: str) -> dict:
    out = {}
    for ln in text.splitlines():
        if not ln.startswith("vllm:"):
            continue
        try:
            k, v = ln.rsplit(" ", 1)
            name = k.split("{", 1)[0]
            out[name] = out.get(name, 0.0) + float(v)
        except ValueError:
            pass
    return out


def _q(v):
    a = sorted(x for x in v if x is not None)
    if not a:
        return None
    return {"p50": a[len(a) // 2], "p95": a[min(len(a) - 1, int(len(a) * .95))], "max": a[-1], "n": len(a)}


class Lessons:
    def __init__(self, prompts):
        import random
        self.rnd = random.Random(7)
        self.P = []
        for p in prompts:
            s = p["prompt"]
            a = s.find("Teaching moves for this reply:\n") + len("Teaching moves for this reply:\n")
            ls, n = s[a:].split("\n"), 0
            while n < len(ls) and ls[n].startswith("- "):
                n += 1
            e = a + sum(len(x) + 1 for x in ls[:n])
            c = s.find("CONVERSATION SO FAR:")
            w = s.rfind("\n\nWrite the tutor")
            self.P.append({"head": s[:a], "moves": s[a:e], "mid": s[e:c], "conv": s[c:w], "end": s[w:],
                           "learner": p["learner"]})
        self.learners = [p["learner"] for p in prompts]

    def build(self, j, st):
        """next turn's (system, user) for lesson j; st = the lesson's own state (moves index, extra exchanges)"""
        b = self.P[j % len(self.P)]
        if st.get("mv") is None:
            st["mv"] = j % len(self.P)
        elif self.rnd.random() < 0.5:  # half the turns the teaching moves change (as in the real prompt pairs)
            st["mv"] = self.rnd.randrange(len(self.P))
        head = b["head"].replace("\n\n", "\n\n(Lesson session %03d)\n\n" % j, 1)  # each lesson its own prefix
        conv = b["conv"] + "".join(st.get("ex", [])[-6:])
        learner = st.get("next_learner") or b["learner"]
        return head + self.P[st["mv"]]["moves"] + b["mid"] + conv + b["end"], learner


@app.function(image=image, gpu=GPU, volumes={"/work": work}, cpu=8, memory=32768, timeout=1800,
              min_containers=0, max_containers=1, scaledown_window=2)
def ramp(cfg: dict):
    import asyncio
    import random
    import re
    import threading
    import urllib.request

    cap_s = float(cfg.get("cap_s", 1260))
    secs = float(cfg.get("secs", 180))
    levels = list(cfg.get("levels", [10, 20, 30, 40]))
    lower = list(cfg.get("lower", [5, 2]))
    info = {"gpu_name": subprocess.run(["nvidia-smi", "--query-gpu=name", "--format=csv,noheader"], capture_output=True,
                                       text=True).stdout.strip()}
    try:  # what vLLM 0.34.0 does when --enable-prefix-caching is not given (tutor-gemma gives none)
        from vllm.engine.arg_utils import EngineArgs
        info["prefix_default_field"] = repr(EngineArgs.enable_prefix_caching)
    except Exception as e:  # noqa: BLE001
        info["prefix_default_field"] = "err " + repr(e)[:120]

    def start(extra):
        lf = open("/tmp/vllm.log", "a")
        return subprocess.Popen(SERVE + extra, stdout=lf, stderr=subprocess.STDOUT)

    def wait_ready(proc, limit=1300):
        t = time.time()
        while time.time() - t < limit:
            if proc.poll() is not None:
                return False
            try:
                if NAME in urllib.request.urlopen("http://127.0.0.1:8000/v1/models", timeout=3).read().decode():
                    return True
            except Exception:  # noqa: BLE001
                pass
            time.sleep(2)
        return False

    def snap():
        try:
            return _metrics(urllib.request.urlopen("http://127.0.0.1:8000/metrics", timeout=5).read().decode())
        except Exception:  # noqa: BLE001
            return {}

    P0 = json.loads(Path("/root/prompts.json").read_text())[0]

    def probe():  # the same real prompt twice: prefix-cache hit tokens > 0 means caching is on
        m0 = snap()
        body = json.dumps({"model": NAME, "max_tokens": 8, "temperature": 0, "messages": [
            {"role": "system", "content": P0["prompt"]}, {"role": "user", "content": P0["learner"]}],
            "chat_template_kwargs": {"thinking": False, "enable_thinking": False}}).encode()
        for _ in range(2):
            rq = urllib.request.Request("http://127.0.0.1:8000/v1/chat/completions", data=body,
                                        headers={"Content-Type": "application/json"})
            urllib.request.urlopen(rq, timeout=120).read()
        m1 = snap()
        hk = [k for k in m1 if "prefix_cache_hits" in k]
        qk = [k for k in m1 if "prefix_cache_queries" in k]
        return {"hit_tok": sum(m1[k] - m0.get(k, 0) for k in hk) if hk else None,
                "query_tok": sum(m1[k] - m0.get(k, 0) for k in qk) if qk else None}

    res["status"] = {"phase": "loading", "t": round(time.time() - T0)}
    proc = start([])
    ok = wait_ready(proc)
    log = Path("/tmp/vllm.log").read_text(errors="replace")
    m = re.findall(r"enable_prefix_caching=(\w+)", log)
    info["prefix_live_args_log"] = m[-1] if m else "not in log"
    info["load_s"] = round(time.time() - T0)
    if ok:
        try:
            info["prefix_live_args_probe"] = probe()
        except Exception as e:  # noqa: BLE001
            info["prefix_live_args_probe"] = "err " + repr(e)[:150]
        pr = info["prefix_live_args_probe"]
        if not (isinstance(pr, dict) and (pr.get("hit_tok") or 0) > 0):  # tutor-gemma's args leave it off: restart with it on
            proc.terminate(); proc.wait(timeout=60)
            proc = start(["--enable-prefix-caching"])
            ok = wait_ready(proc)
            log = Path("/tmp/vllm.log").read_text(errors="replace")
            try:
                info["prefix_after_restart_probe"] = probe() if ok else None
            except Exception as e:  # noqa: BLE001
                info["prefix_after_restart_probe"] = "err " + repr(e)[:150]
    info["ready_s"] = round(time.time() - T0)
    keep = [ln[:300] for ln in log.splitlines() if re.search(
        r"(?i)prefix|KV cache|cache_config|Maximum concurrency|attention backend|quantiz|kernel|cuda graph|compil.*took|"
        r"Error|Traceback|memory", ln)]
    info["log"] = keep[-40:]
    if not ok:
        info["error"] = "vllm did not start"
        info["tail"] = log[-3000:]
        res["end"] = info
        return info
    res["status"] = {"phase": "ready", "t": round(time.time() - T0)}

    L = Lessons(json.loads(Path("/root/prompts.json").read_text()))
    turns = []          # every turn: {lesson, level, start, ttft_ms, total_ms, in, out, err}
    state = {"active": 0, "level": None, "inflight": {}}
    gpu_samples = []

    async def one_turn(sess, j, st, lvl):
        sysm, user = L.build(j, st)
        body = {"model": NAME, "max_tokens": 100, "temperature": 0.3, "stream": True,
                "stream_options": {"include_usage": True},
                "chat_template_kwargs": {"thinking": False, "enable_thinking": False},
                "messages": [{"role": "system", "content": sysm}, {"role": "user", "content": user}]}
        t0, first, txt, usage, err = time.time(), None, [], {}, None
        state["inflight"][lvl] = state["inflight"].get(lvl, 0) + 1
        try:
            async with sess.post("http://127.0.0.1:8000/v1/chat/completions", json=body) as r:
                if r.status != 200:
                    err = "http %d %s" % (r.status, (await r.text())[:200])
                else:
                    async for raw in r.content:
                        line = raw.decode(errors="replace").strip()
                        if not line.startswith("data: ") or line == "data: [DONE]":
                            continue
                        d = json.loads(line[6:])
                        if d.get("usage"):
                            usage = d["usage"]
                        for ch in d.get("choices") or []:
                            c = (ch.get("delta") or {}).get("content")
                            if c:
                                if first is None:
                                    first = time.time()
                                txt.append(c)
        except Exception as e:  # noqa: BLE001
            err = repr(e)[:200]
        t1 = time.time()
        state["inflight"][lvl] -= 1
        if first is None and err is None:
            err = "no tokens"
        reply = re.sub(r"\[\[.*?\]\]\s*", "", "".join(txt)).strip()
        nl = random.choice(L.learners)
        st.setdefault("ex", []).append("\nTUTOR: %s\nSTUDENT: %s" % (reply[:400], nl))
        st["next_learner"] = nl
        turns.append({"lesson": j, "level": lvl, "start": t0, "ttft_ms": round((first - t0) * 1000) if first else None,
                      "total_ms": round((t1 - t0) * 1000), "in": usage.get("prompt_tokens"),
                      "out": usage.get("completion_tokens"), "err": err})

    async def lesson(sess, j):
        st = {}
        await asyncio.sleep(random.uniform(0, 30))  # lessons join spread over the first 30 s
        nxt = time.time()
        while j < state["active"]:
            if time.time() >= nxt:
                nxt = time.time() + random.uniform(30, 60)  # student speaks, teacher replies: one turn per 30-60 s
                await one_turn(sess, j, st, state["level"])
            await asyncio.sleep(0.2)

    async def sampler():
        while True:
            g, mem = _gpu()
            try:
                mt = _metrics(urllib.request.urlopen("http://127.0.0.1:8000/metrics", timeout=3).read().decode())
            except Exception:  # noqa: BLE001
                mt = {}
            kv = mt.get("vllm:kv_cache_usage_perc", mt.get("vllm:gpu_cache_usage_perc"))
            gpu_samples.append({"t": time.time(), "lvl": state["level"], "gpu": g, "kv": kv,
                                "run": mt.get("vllm:num_requests_running"), "wait": mt.get("vllm:num_requests_waiting")})
            await asyncio.sleep(1)

    async def main():
        import aiohttp
        tasks = {}
        conn = aiohttp.TCPConnector(limit=0)
        async with aiohttp.ClientSession(connector=conn, timeout=aiohttp.ClientTimeout(total=60)) as sess:
            # warm-up (not counted): 2 turns
            st = {}
            for _ in range(2):
                await one_turn(sess, 999, st, "warm")
            samp = asyncio.create_task(sampler())
            plan, failed_at, idx, summary, lowering = list(levels), None, 0, [], False
            while plan:
                n = plan.pop(0)
                if time.time() - T0 + secs + 45 > cap_s:
                    res["budget_stop"] = {"before_level": n, "gpu_s": round(time.time() - T0)}
                    break
                state["level"], state["active"] = n, n
                for j in range(n):
                    if j not in tasks or tasks[j].done():
                        tasks[j] = asyncio.create_task(lesson(sess, j))
                m0, t_start = snap(), time.time()
                await asyncio.sleep(secs)
                t_end = time.time()
                m1 = snap()
                # turns of this level still in flight: wait for them (at most 60 s)
                state["level"] = "gap"  # turns starting now are not counted
                for _ in range(300):
                    if not state["inflight"].get(n):
                        break
                    await asyncio.sleep(0.2)
                tl = [t for t in turns if t["level"] == n and t_start <= t["start"] < t_end]
                errs = [t for t in tl if t["err"]]
                d = {k: m1.get(k, 0) - m0.get(k, 0) for k in m1}
                q = d.get("vllm:prefix_cache_queries_total", d.get("vllm:prefix_cache_queries", 0))
                h = d.get("vllm:prefix_cache_hits_total", d.get("vllm:prefix_cache_hits", 0))
                gs = [s for s in gpu_samples if t_start <= s["t"] < t_end]
                gg = [s["gpu"] for s in gs if s["gpu"] is not None]
                kv = [s["kv"] for s in gs if s["kv"] is not None]
                ttft, tot = _q([t["ttft_ms"] for t in tl]), _q([t["total_ms"] for t in tl])
                out_tok = sum(t["out"] or 0 for t in tl)
                r = {"level": n, "turns": len(tl), "errors": len(errs), "err_examples": [e["err"] for e in errs[:3]],
                     "ttft_ms": ttft, "total_ms": tot, "in_tok": _q([t["in"] for t in tl]), "out_tok": _q([t["out"] for t in tl]),
                     "gen_tok_s": round(d.get("vllm:generation_tokens_total", 0) / (t_end - t_start), 1),
                     "gen_tok_s_turns": round(out_tok / (t_end - t_start), 1),
                     "prompt_tok_s": round(d.get("vllm:prompt_tokens_total", 0) / (t_end - t_start), 1),
                     "prefix_hit_pct": round(100 * h / q, 1) if q else None, "prefix_q_tok": q, "prefix_hit_tok": h,
                     "gpu_util_mean": round(sum(gg) / len(gg), 1) if gg else None, "gpu_util_max": max(gg) if gg else None,
                     "kv_pct_mean": round(100 * sum(kv) / len(kv), 1) if kv else None,
                     "kv_pct_max": round(100 * max(kv), 1) if kv else None,
                     "waiting_max": max((s["wait"] or 0) for s in gs) if gs else None,
                     "preemptions": d.get("vllm:num_preemptions_total", d.get("vllm:num_preemptions")),
                     "gpu_s_so_far": round(time.time() - T0)}
                r["pass"] = bool(ttft and ttft["p95"] < 1000 and not errs)
                if idx == 0:
                    r["metric_names"] = sorted(k for k in m1 if "cache" in k or "token" in k)[:30]
                    r["info"] = info
                res["L%d" % idx] = r
                summary.append({k: r[k] for k in ("level", "pass", "turns", "errors")})
                idx += 1
                if lowering and r["pass"]:
                    break  # the highest passing level below the first fail is found
                if not r["pass"]:
                    failed_at = failed_at or n
                    if n == levels[0] and lower:  # fails at the first level: find the real number below it
                        plan, lowering = [x for x in lower if x < n], True
                        lower.clear()
                        continue
                    if lowering:
                        continue
                    break
            state["active"] = 0
            samp.cancel()
            await asyncio.sleep(1)
            return summary, failed_at

    summary, failed_at = asyncio.run(main())
    end = {"summary": summary, "failed_at": failed_at, "gpu_s_total": round(time.time() - T0), "info": info}
    res["end"] = end
    proc.terminate()
    return end
