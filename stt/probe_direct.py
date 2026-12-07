"""Boot probe for the scale test (7 Dec): the same real clips decoded the old way (wav files through the fairseq2 pipeline) and the
direct way (in memory, on the one worker thread), one by one and as one mixed-language batch. Pass: no error, and the direct WER
no worse than the old WER + 1 point. Prints one line: PROBE {...}. Runs on the card inside the scale container.
"""
import json
import re
import sys
import time

import numpy as np
import soundfile as sf

sys.path.insert(0, "/root")
import listen  # noqa: E402

DIAC = re.compile(r"[ً-ْٰـ]")


def norm(t):
    t = DIAC.sub("", t.lower())
    t = re.sub(r"[إأآا]", "ا", t).replace("ى", "ي").replace("ة", "ه")
    return re.sub(r"[^\w\s]", " ", t).split()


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


def main():
    man = json.load(open("/work/sets/manifest.json"))
    clips = []
    for st, lang in (("fusha", "ar"), ("egy", "ar"), ("mixed", "ar"), ("en", "en")):
        for m in sorted([m for m in man if m["set"] == st and 2.0 < m["dur"] <= 10], key=lambda m: m["dur"])[:4]:
            clips.append((st, lang, m["ref"], sf.read(f"/work/sets/{st}/{m['id']}.wav", dtype="float32")[0]))
    t = time.time()
    L = listen.Listener(model="omni")
    out = {"load_s": round(time.time() - t, 1)}
    for mode in ("files", "direct", "fast"):
        L.direct, L.fast = mode != "files", mode == "fast"
        for a in (clips[0][3], clips[1][3]):  # warm this path
            L.decode([a], "ar")
        one, ms1 = [], []
        for st, lang, ref, a in clips:
            t = time.time()
            one.append(L.decode([a], lang)[0])
            ms1.append((time.time() - t) * 1000)
        t = time.time()
        batch = L.decode([c[3] for c in clips], [c[1] for c in clips])
        msb = (time.time() - t) * 1000
        e = n = 0
        per = {}
        for (st, lang, ref, a), h in zip(clips, one):
            de, dn = wer(ref, h)
            e, n = e + de, n + dn
            pe = per.setdefault(st, [0, 0])
            pe[0], pe[1] = pe[0] + de, pe[1] + dn
        eb = sum(wer(c[2], h)[0] for c, h in zip(clips, batch))
        out[mode] = {"wer_one": round(100 * e / n, 1), "wer_batch16": round(100 * eb / n, 1),
                     "wer_per_set": {k: round(100 * v[0] / v[1], 1) for k, v in per.items()},
                     "decode_ms_one_p50": round(float(np.median(ms1))), "decode_ms_batch16": round(msb),
                     "texts": one, "batch_texts": batch}
    f, d, q = out["files"], out["direct"], out["fast"]
    n = len(clips)
    for k, x in (("direct", d), ("fast", q)):
        out[f"{k}_same_text_one"] = f"{sum(1 for a, b in zip(f['texts'], x['texts']) if a == b)}/{n}"
        out[f"{k}_same_text_batch"] = f"{sum(1 for a, b in zip(f['batch_texts'], x['batch_texts']) if a == b)}/{n}"
        out[f"{k}_speedup_one"] = round(f["decode_ms_one_p50"] / max(1, x["decode_ms_one_p50"]), 2)
        out[f"{k}_speedup_batch16"] = round(f["decode_ms_batch16"] / max(1, x["decode_ms_batch16"]), 2)
    same = sum(1 for a, b in zip(f["texts"], q["texts"]) if a == b)
    out["pass"] = same >= n - 1 and q["wer_one"] <= f["wer_one"] and q["wer_batch16"] <= f["wer_batch16"] + 1.0
    for x in (f, d, q):  # keep the line short: the first 4 texts only
        x.pop("batch_texts")
        x["texts"] = x["texts"][:4]
    print("PROBE " + json.dumps(out, ensure_ascii=False), flush=True)


if __name__ == "__main__":
    try:
        main()
    except Exception as e:  # never raise in a loop: one line and out
        print("PROBE " + json.dumps({"pass": False, "error": f"{type(e).__name__}: {e}"[:800]}), flush=True)
