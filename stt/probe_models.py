"""Smaller listening models (7 Dec, owner pick "option 2"): accuracy and speed on the SAME probe clips as today's Omnilingual 1B
(LLM). Per model: WER per set (fusha, Egyptian, code-switch, English, kids) and overall, decode time of one sentence (p50, max)
and of a batch of 8, GPU memory. Models load one after another in this process; a model that fails to load is reported, not fatal.
Prints PROBE {...} (one line).  Models: argv, default all candidates.
"""
import gc
import json
import sys
import time

import numpy as np
import soundfile as sf

sys.path.insert(0, "/root")
import listen  # noqa: E402
from probe_direct import wer  # noqa: E402

CANDIDATES = ["omni", "omni_ctc1b", "omni_ctc300m", "turbo", "egy"]


def clips():
    man = json.load(open("/work/sets/manifest.json"))
    out = []
    for st, lang, hi in (("fusha", "ar", 10), ("egy", "ar", 16), ("mixed", "ar", 10), ("en", "en", 10), ("kids", "en", 10)):
        for m in sorted([m for m in man if m["set"] == st and 2.0 < m["dur"] <= hi], key=lambda m: m["dur"])[:6]:
            out.append((st, lang, m["ref"], sf.read(f"/work/sets/{st}/{m['id']}.wav", dtype="float32")[0]))
    return out


def run(name, cs):
    import torch
    t = time.time()
    L = listen.Listener(model=name, direct=True, fast=name == "omni")
    load_s = round(time.time() - t, 1)
    L.decode([cs[0][3]], "ar")
    texts, ms = [], []
    for st, lang, ref, a in cs:
        torch.cuda.synchronize()
        t = time.time()
        texts.append(L.decode([a], lang)[0])
        torch.cuda.synchronize()
        ms.append((time.time() - t) * 1000)
    b8 = []
    for k in range(0, 24, 8):  # batches of 8, one language per batch where the model needs one
        grp = cs[k:k + 8]
        langs = [c[1] for c in grp]
        t = time.time()
        L.decode([c[3] for c in grp], langs if L.kind == "omni" else langs[0])
        torch.cuda.synchronize()
        b8.append((time.time() - t) * 1000)
    per, e, n = {}, 0, 0
    for (st, lang, ref, a), h in zip(cs, texts):
        de, dn = wer(ref, h)
        e, n = e + de, n + dn
        pe = per.setdefault(st, [0, 0])
        pe[0], pe[1] = pe[0] + de, pe[1] + dn
    out = {"load_s": load_s, "wer_all": round(100 * e / n, 1), **{f"wer_{k}": round(100 * v[0] / v[1], 1) for k, v in per.items()},
           "decode_ms_one_p50": round(float(np.median(ms))), "decode_ms_one_max": round(max(ms)),
           "decode_ms_batch8_p50": round(float(np.median(b8))),
           "gpu_mem_gb": round(torch.cuda.max_memory_allocated() / 2**30, 2), "sample": texts[:2] + texts[18:19]}
    L.q, L.pipe, L.model = None, None, None
    del L
    gc.collect()
    torch.cuda.empty_cache()
    torch.cuda.reset_peak_memory_stats()
    return out


def main():
    cs = clips()
    res = {"clips": len(cs)}
    for name in (sys.argv[1:] or CANDIDATES):
        try:
            res[name] = run(name, cs)
        except Exception as e:  # report and go on with the next model
            res[name] = {"error": f"{type(e).__name__}: {e}"[:400]}
        print("MODEL " + name + " " + json.dumps(res[name], ensure_ascii=False), flush=True)
    res["pass"] = True
    print("PROBE " + json.dumps(res, ensure_ascii=False), flush=True)


if __name__ == "__main__":
    try:
        main()
    except Exception as e:
        print("PROBE " + json.dumps({"pass": False, "error": f"{type(e).__name__}: {e}"[:800]}), flush=True)
