"""Egyptian listening (7 Dec, owner go; PLAN_EGYPTIAN_LISTENING): fine-tune and evaluate the Omnilingual 1B LLM-ASR.

train    Meta's own fairseq2 recipe (omnilingual-asr 0.2.0, workflows/recipes/wav2vec2/asr, the llm-finetune setting: a full
         fine-tune; the recipe has no LoRA) on one GPU, from omniASR_LLM_1B, on the stt-egy-data round (stt-egy-data volume).
         Checkpoints (model only) -> volume stt-egy-ckpt /ckpt/<run>/checkpoints/step_N/model; a fairseq2 card for each
         -> /ckpt/cards/<card>.yaml. progress.json beside it (read by the status stage).
evaluate On the L40S (the Arabic pool's card): base vs fine-tuned, the same decode as the live pool (direct, fast greedy), lang as
         lessons use it ("ar" = arz_Arab for every Arabic clip, "en"), on the stored test clips (stt-race-work): the probe pick
         (6 per set), the ramp pick (14 per set) and every clip of each set; normalised WER (cost_ramp.norm) per set, and decode
         ms per sentence (one at a time and in batches of 4).
pipeline train then evaluate, in one run.
status   prints progress.json of a run.
Apps stt-egy-*; the live enara-listen is never touched.
"""
import json
import os
import sys
import time

import modal

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)
sys.path.insert(0, os.path.dirname(HERE))
from cost_ramp import img_base, norm  # noqa: E402  (the cached Omnilingual image; the WER normalisation)

app = modal.App(os.environ.get("EGY_APP") or "stt-egy-train")
data_vol = modal.Volume.from_name("stt-egy-data")  # never create: a missing volume must fail loudly
ckpt_vol = modal.Volume.from_name("stt-egy-ckpt")  # never create: a missing volume must fail loudly
race_vol = modal.Volume.from_name("stt-race-work")
OASR_TAG = "0.2.0"  # the recipe code of the installed library version

img = (img_base.apt_install("git")
       .run_commands(f"git clone -q --depth 1 --branch {OASR_TAG} https://github.com/facebookresearch/omnilingual-asr /opt/oasr")
       .pip_install("polars==1.31.0", "tensorboard==2.18.0", "torch==2.8.0")
       .env({"FAIRSEQ2_USER_ASSET_DIR": "/root/cards", "PYTHONUNBUFFERED": "1"})
       .add_local_file(os.path.join(os.path.dirname(HERE), "cost_ramp.py"), "/root/cost_ramp.py")
       .add_local_file(os.path.join(os.path.dirname(HERE), "listen.py"), "/root/listen.py")
       .add_local_file(os.path.join(os.path.dirname(HERE), "omni_graph.py"), "/root/omni_graph.py")
       .add_local_file(os.path.join(HERE, "loopfix.py"), "/root/loopfix.py"))


def _cards(extra=()):
    """the user asset dir: our dataset rounds and every fine-tuned checkpoint card on the volume"""
    os.makedirs("/root/cards", exist_ok=True)
    for rnd in ("r1", "r2"):
        open(f"/root/cards/egy_{rnd}.yaml", "w").write(
            f"name: egy_{rnd}\ndataset_family: mixture_parquet_asr_dataset\ndataset_config:\n  data: /data/{rnd}/version=0\n"
            "tokenizer_ref: omniASR_tokenizer_v1\n")
    if os.path.isdir("/ckpt/cards"):
        for f in os.listdir("/ckpt/cards"):
            open(f"/root/cards/{f}", "w").write(open(f"/ckpt/cards/{f}").read())
    for name, path in extra:
        open(f"/root/cards/{name}.yaml", "w").write(f"name: {name}\nbase: omniASR_LLM_1B\ncheckpoint: {path}\n")


CONFIG = """
model:
  name: "{init}"
dataset:
  name: "egy_{rnd}"
  train_split: "train"
  valid_split: "dev"
  storage_mode: "MIXTURE_PARQUET"
  task_mode: "ASR"
  mixture_parquet_storage_config:
    dataset_summary_path: "{tsv}"
    beta_corpus: {beta}
    beta_language: 1.0
  asr_task_config:
    min_audio_len: 16_000
    max_audio_len: 400_000
    max_num_elements: {elems}
    batch_shuffle_window: 20
    normalize_audio: true
    example_shuffle_window: 1000
tokenizer:
  name: "omniASR_tokenizer_v1"
optimizer:
  config:
    lr: {lr}
trainer:
  data_parallelism: "ddp"
  freeze_encoder_for_n_steps: {freeze}
  mixed_precision:
    dtype: "torch.bfloat16"
  grad_accumulation:
    num_batches: {accum}
  max_grad_norm: 1.0
  activation_checkpointing:
    mode: "{ckpt_mode}"
regime:
  num_steps: {steps}
  validate_after_n_steps: {steps}
  validate_every_n_steps: {steps}
  checkpoint_every_n_steps: {save_every}
  save_model_only: "all"
  keep_last_n_checkpoints: 4
  publish_metrics_every_n_steps: 25
common:
  no_sweep_dir: true
"""


# corpus -> its Omnilingual language code (egy_data.SRC), for a hand-set mixture (round 3)
CORPUS_LANG = {"masri_podcast": "arz_Arab", "masri100": "arz_Arab", "masri_elders": "arz_Arab", "mtedx_ar": "arb_Arab",
               "clartts": "arb_Arab", "libritts": "eng_Latn", "so762_kids": "eng_Latn"}


def _train(run, rnd, steps, lr, beta, elems, accum, freeze, save_every, ckpt_mode, max_min, init="omniASR_LLM_1B",
           weights=""):
    import re
    import subprocess
    import threading

    ckpt_vol.reload()
    data_vol.reload()
    _cards()
    out = f"/ckpt/{run}"
    os.makedirs(out, exist_ok=True)
    tsv = f"/data/{rnd}/language_distribution_0.tsv"
    if weights:  # (round 3) a hand-set mixture: the tsv only sets sampling weights; with beta 1 they are these shares
        tsv = f"{out}/mixture.tsv"
        rows = [w.split(":") for w in weights.split(",") if w]
        open(tsv, "w").write("corpus\tlanguage\thours\n" + "".join(f"{c}\t{CORPUS_LANG[c]}\t{float(h)}\n" for c, h in rows))
        beta = 1.0
    cfg = CONFIG.format(init=init, tsv=tsv, rnd=rnd, beta=beta, elems=elems, lr=lr, freeze=freeze, accum=accum, steps=steps,
                        save_every=save_every, ckpt_mode=ckpt_mode)
    open(f"{out}/config.yaml", "w").write(cfg)
    prog = {"run": run, "round": rnd, "steps": steps, "step": 0, "start": time.time(), "lines": [], "state": "starting"}

    def save():
        prog["elapsed_min"] = round((time.time() - prog["start"]) / 60, 1)
        if prog["step"]:
            per = (time.time() - prog["t_first"]) / max(1, prog["step"] - prog["step_first"]) if "t_first" in prog else None
            if per:
                prog["s_per_step"] = round(per, 2)
                prog["eta_min"] = round(per * (steps - prog["step"]) / 60, 1)
        json.dump(prog, open(f"{out}/progress.json", "w"), indent=1)
        ckpt_vol.commit()

    log = open(f"{out}/train.log", "w")
    p = subprocess.Popen([sys.executable, "-m", "workflows.recipes.wav2vec2.asr", out, "--config-file", f"{out}/config.yaml"],
                         cwd="/opt/oasr", stdout=subprocess.PIPE, stderr=subprocess.STDOUT, text=True, bufsize=1)
    last = [0.0]

    def tick():
        while p.poll() is None:
            time.sleep(60)
            if time.time() - prog["start"] > max_min * 60 and p.poll() is None:
                print(f"LOG time limit {max_min} min: stopping (the last saved checkpoint stays)", flush=True)
                prog["state"] = "time_limit"
                p.terminate()
            try:
                save()
            except Exception:  # noqa: BLE001
                pass
    threading.Thread(target=tick, daemon=True).start()
    tail = []
    for ln in p.stdout:
        log.write(ln)
        tail = (tail + [ln.rstrip()])[-40:]
        m = re.search(r"[Ss]tep (\d+)", ln)
        if m and ("Loss" in ln or "loss" in ln):
            s = int(m.group(1))
            if "t_first" not in prog:
                prog["t_first"], prog["step_first"] = time.time(), s
            prog["step"], prog["state"] = s, "training"
            prog["lines"] = (prog["lines"] + [ln.strip()[-300:]])[-6:]
            if time.time() - last[0] > 120 or s == steps:
                last[0] = time.time()
                print(f"STEP {s}/{steps} t={round((time.time() - prog['start']) / 60, 1)}min " + ln.strip()[-260:], flush=True)
        elif re.search(r"rror|Traceback|OutOfMemory|CUDA out of|[Vv]alid|WER|Saving|checkpoint", ln):
            print("LOG " + ln.strip()[-400:], flush=True)
    rc = p.wait()
    log.close()
    prog["rc"] = rc
    prog["state"] = "done" if rc == 0 else prog["state"] if prog["state"] == "time_limit" else "failed"
    if rc not in (0,) and prog["state"] == "failed":
        prog["tail"] = tail[-25:]
        for t in tail[-25:]:
            print("LOG tail| " + t[-300:], flush=True)
    steps_saved = sorted(int(d.split("_")[1]) for d in os.listdir(f"{out}/checkpoints") if re.fullmatch(r"step_\d+", d)) \
        if os.path.isdir(f"{out}/checkpoints") else []
    prog["saved_steps"] = steps_saved
    cards = []
    os.makedirs("/ckpt/cards", exist_ok=True)
    for s in steps_saved:
        name = f"omniASR_LLM_1B_egy_{run}_s{s}"
        open(f"/ckpt/cards/{name}.yaml", "w").write(
            f"name: {name}\nbase: omniASR_LLM_1B\ncheckpoint: {out}/checkpoints/step_{s}/model\n")
        cards.append(name)
    prog["cards"] = cards
    save()
    print("TRAIN " + json.dumps({k: v for k, v in prog.items() if k not in ("lines", "tail")}), flush=True)
    return prog


@app.function(image=img, gpu="H100", cpu=8, memory=65536, timeout=3 * 3600, retries=0,
              volumes={"/data": data_vol, "/ckpt": ckpt_vol})
def train(run: str, rnd: str = "r1", steps: int = 2000, lr: float = 5e-5, beta: float = 0.6, elems: int = 960_000,
          accum: int = 2, freeze: int = 0, save_every: int = 500, ckpt_mode: str = "off", max_min: int = 90,
          init: str = "omniASR_LLM_1B", weights: str = "") -> dict:
    return _train(run, rnd, steps, lr, beta, elems, accum, freeze, save_every, ckpt_mode, max_min, init, weights)


def _sets_egy2():
    """(8 Dec, owner choice B) the student-like Egyptian test (egy_data.build_testset): pod = held-out podcast speakers
    (machine refs), mse = MasriSpeech-Eval (human-looking refs); all lang "ar" as lessons use it"""
    import soundfile as sf
    man = json.load(open("/data/egytest2/manifest.json"))
    out = {}
    for m in man:  # one set; the per-source and question splits are scored from the same decode (see _eval_one)
        out.setdefault("egy2", []).append(dict(id=m["id"], ref=m["ref"], lang="ar", dur=m["dur"], probe=False, ramp=False,
                                               src=m["src"], question=bool(m.get("question")),
                                               a=sf.read(f"/data/egytest2/{m['id']}.wav", dtype="float32")[0]))
    return out


def _sets_egy3():
    """(8 Dec, plan section 0) MasriSpeech-Eval 300 (egy_sets.build_testset3): src dev / test; lang "ar" as lessons use it"""
    import soundfile as sf
    man = json.load(open("/data/egytest3/manifest.json"))
    return {"egy3": [dict(id=m["id"], ref=m["ref"], lang="ar", dur=m["dur"], probe=False, ramp=False, src=m["src"],
                          a=sf.read(f"/data/egytest3/{m['id']}.wav", dtype="float32")[0]) for m in man]}


def _sets():
    """the stored test clips: probe pick (cost_ramp / probe_direct: 2 s < dur <= hi, shortest 6), ramp pick (shortest 14), all"""
    import soundfile as sf
    man = json.load(open("/work/sets/manifest.json"))
    out = {}
    for key, lang, hi in (("egy", "ar", 16), ("fusha", "ar", 10), ("en", "en", 10), ("mixed", "ar", 10),
                          ("kids", "en", 10)):
        st = key.split("_")[0]  # fusha_msa: the fusha clips with the fusha hint (lessons with lang msa)
        ms = [m for m in man if m["set"] == st]
        pick = sorted([m for m in ms if 2.0 < m["dur"] <= hi], key=lambda m: m["dur"])
        probe, ramp = {m["id"] for m in pick[:6]}, {m["id"] for m in pick[:14]}
        out[key] = [dict(id=m["id"], ref=m["ref"], lang=lang, dur=m["dur"], probe=m["id"] in probe, ramp=m["id"] in ramp,
                        a=sf.read(f"/work/sets/{st}/{m['id']}.wav", dtype="float32")[0]) for m in ms if m["dur"] <= 40]
    return out


def _wer(ref, hyp):
    r, h = norm(ref), norm(hyp)
    d = list(range(len(h) + 1))
    for i in range(1, len(r) + 1):
        prev, d[0] = d[0], i
        for j in range(1, len(h) + 1):
            cur = d[j]
            d[j] = min(d[j] + 1, d[j - 1] + 1, prev + (r[i - 1] != h[j - 1]))
            prev = cur
    return d[len(h)], max(1, len(r))


def _eval_one(card_key, sets, variant=None):
    import numpy as np
    sys.path.insert(0, "/root")
    import listen
    t = time.time()
    L = listen.Listener(model=card_key, direct=True, fast=True)
    load_s = round(time.time() - t, 1)
    if variant:  # (8 Dec, plan section 2) the loop-fix decode (loopfix.py); v0 = today's tokens, with per-row logging
        import loopfix
        loopfix.attach(L, variant)
    res = {"load_s": load_s, "sets": {}, "texts": {}, "variant": variant, "clips": {}}
    ms_one, ms_b4 = [], []
    for st, clips in sets.items():
        hyps = []
        fix = []
        for c in clips:
            t = time.time()
            n0 = len(getattr(L, "_fix_log", []))
            hyps.append(L.decode([c["a"]], c["lang"])[0])
            if c["dur"] <= 16:
                ms_one.append((time.time() - t) * 1000)
            lg = getattr(L, "_fix_log", [])
            fix.append(lg[-1] if len(lg) > n0 else {})
        short = [c for c in clips if c["dur"] <= 10][:16]
        for k in range(0, len(short) - 3, 4):
            t = time.time()
            L.decode([c["a"] for c in short[k:k + 4]], [c["lang"] for c in short[k:k + 4]])
            ms_b4.append((time.time() - t) * 1000)
        agg = {}
        for c, h in zip(clips, hyps):
            e, n = _wer(c["ref"], h)
            for key in ("all",) + (("probe",) if c["probe"] else ()) + (("ramp",) if c["ramp"] else ()) + \
                    ((c["src"],) if c.get("src") else ()) + (("questions",) if c.get("question") else ()):
                a = agg.setdefault(key, [0, 0, 0])
                a[0], a[1], a[2] = a[0] + e, a[1] + n, a[2] + 1
        res["sets"][st] = {k: {"wer": round(100 * v[0] / v[1], 1), "clips": v[2]} for k, v in agg.items()}
        res["texts"][st] = [(c["id"], h) for c, h in zip(clips, hyps)]
        if variant:  # per clip: errors, ref words, seconds, tokens and which stop fired (the offline fallback is built from these)
            import loopfix
            res["clips"][st] = [dict(id=c["id"], e=_wer(c["ref"], h)[0], n=_wer(c["ref"], h)[1], dur=c["dur"], src=c.get("src"),
                                     tok=f.get("tokens"), stop=f.get("stop"), wloop=bool(loopfix.word_loop(h)),
                                     fast=loopfix.too_fast(h, c["dur"])) for c, h, f in zip(clips, hyps, fix)]
    res["decode_ms_one_p50"] = round(float(np.median(ms_one)))
    res["decode_ms_one_p90"] = round(float(np.percentile(ms_one, 90)))
    res["decode_ms_batch4_p50"] = round(float(np.median(ms_b4)))
    del L
    import gc

    import torch
    gc.collect()
    torch.cuda.empty_cache()
    return res


# EGY_NO_RACE=1 (8 Dec, new Modal workspace without stt-race-work): the main-sets evaluation is left without its volume
_EV_VOLS = {"/ckpt": ckpt_vol, "/data": data_vol, **({} if os.environ.get("EGY_NO_RACE") == "1" else {"/work": race_vol})}


@app.function(image=img, gpu="L40S", cpu=8, memory=49152, timeout=3600, retries=0, volumes=_EV_VOLS)
def evaluate(cards: str, base: bool = True, tag: str = "", which: str = "main") -> dict:
    """cards: comma list of fine-tuned card names (from /ckpt/cards); base: also the live model"""
    return _evaluate(cards, base, tag, which)


@app.function(image=img, gpu="L40S", cpu=8, memory=49152, timeout=3600, retries=0,
              volumes={"/ckpt": ckpt_vol, "/data": data_vol})
def evaluate_egy2(cards: str, base: bool = True, tag: str = "") -> dict:
    """(8 Dec, new Modal workspace) the student-like test only: needs stt-egy-ckpt and stt-egy-data, not stt-race-work"""
    return _evaluate(cards, base, tag, "egy2")


def _evaluate(cards, base, tag, which):
    sys.path.insert(0, "/root")
    ckpt_vol.reload()
    _cards()
    import listen
    keys = []
    if base:
        keys.append(("base", "omni"))
    for c in [c for c in cards.split(",") if c]:
        listen.OMNI_CARDS["omni_" + c] = c
        keys.append((c, "omni_" + c))
    if which == "egy2":
        data_vol.reload()
    sets = _sets_egy2() if which == "egy2" else {**_sets(), **_sets_egy2()} if which == "both" else _sets()
    out = {"tag": tag, "which": which, "models": {}}
    for name, key in keys:
        try:
            r = _eval_one(key, sets)
        except Exception as e:  # noqa: BLE001
            r = {"error": f"{type(e).__name__}: {e}"[:600]}
        out["models"][name] = r
        print("EVAL " + json.dumps({"model": name, **{k: v for k, v in r.items() if k != "texts"}}, ensure_ascii=False),
              flush=True)
    os.makedirs("/ckpt/evals", exist_ok=True)
    json.dump(out, open(f"/ckpt/evals/{tag or int(time.time())}.json", "w"), ensure_ascii=False, indent=1)
    ckpt_vol.commit()
    return out


@app.function(image=img, gpu="L40S", cpu=8, memory=49152, timeout=2400, retries=0, volumes=_EV_VOLS)
def evaluate_fix(name: str, variant: str, which: str, tag: str) -> dict:
    """(8 Dec, plan sections 0 and 2) one model x one decode variant on the chosen sets, one container each (run in parallel).
    name: "base" or a fine-tuned card; which: comma list of main, egy2, egy3"""
    sys.path.insert(0, "/root")
    ckpt_vol.reload()
    data_vol.reload()
    _cards()
    import listen
    key = "omni"
    if name != "base":
        listen.OMNI_CARDS["omni_" + name] = name
        key = "omni_" + name
    sets = {}
    for w in which.split(","):
        sets.update({"main": _sets, "egy2": _sets_egy2, "egy3": _sets_egy3}[w]())
    try:
        r = _eval_one(key, sets, variant)
    except Exception as e:  # noqa: BLE001
        r = {"error": f"{type(e).__name__}: {e}"[:600]}
    out = {"tag": tag, "which": which, "model": name, "variant": variant, "result": r}
    os.makedirs("/ckpt/evals", exist_ok=True)
    json.dump(out, open(f"/ckpt/evals/{tag}_{name}_{variant}.json", "w"), ensure_ascii=False, indent=1)
    ckpt_vol.commit()
    return out


@app.function(image=img, cpu=1, memory=2048, timeout=300, volumes={"/ckpt": ckpt_vol})
def read_status(run: str) -> dict:
    ckpt_vol.reload()
    p = f"/ckpt/{run}/progress.json"
    return json.load(open(p)) if os.path.exists(p) else {"run": run, "state": "no progress file"}


def _table(ev):
    rows = []
    for name, r in ev["models"].items():
        if "error" in r:
            rows.append(f"{name}: ERROR {r['error'][:300]}")
            continue
        cells = " | ".join(f"{st} {v.get('all', {}).get('wer')} (probe {v.get('probe', {}).get('wer')}, ramp {v.get('ramp', {}).get('wer')})"
                           for st, v in r["sets"].items())
        rows.append(f"{name}: {cells} | decode ms one {r['decode_ms_one_p50']} (p90 {r['decode_ms_one_p90']}), batch4 {r['decode_ms_batch4_p50']}")
    return rows


def _save_local(name, obj):
    os.makedirs("out", exist_ok=True)
    json.dump(obj, open(f"out/{name}.json", "w"), ensure_ascii=False, indent=1)


@app.local_entrypoint()
def pipeline(run: str, rnd: str = "r1", steps: int = 2000, lr: float = 5e-5, beta: float = 0.6, elems: int = 960_000,
             accum: int = 2, freeze: int = 0, save_every: int = 500, ckpt_mode: str = "off", max_min: int = 90,
             eval_all: bool = False, eval_base: bool = True, init: str = "omniASR_LLM_1B", weights: str = "",
             eval_last: int = 1, which: str = "main"):
    tr = train.remote(run, rnd, steps, lr, beta, elems, accum, freeze, save_every, ckpt_mode, max_min, init, weights)
    _save_local(f"train_{run}", tr)
    cards = tr.get("cards") or []
    if not cards:
        print("DONE no checkpoint to evaluate", flush=True)
        return
    pick = cards if eval_all else cards[-eval_last:]
    ev = evaluate.remote(",".join(pick), eval_base, f"{run}", which)
    _save_local(f"eval_{run}", ev)
    for r in _table(ev):
        print("EVAL TABLE " + r, flush=True)
    print("DONE", flush=True)


@app.local_entrypoint()
def eval_only(cards: str = "", base: bool = True, tag: str = "eval", which: str = "main"):
    ev = evaluate_egy2.remote(cards, base, tag) if which == "egy2" else evaluate.remote(cards, base, tag, which)
    _save_local(f"eval_{tag}", ev)
    for r in _table(ev):
        print("EVAL TABLE " + r, flush=True)
    print("DONE", flush=True)


@app.local_entrypoint()
def eval_fix(models: str = "base", variants: str = "v0", which: str = "egy2,egy3", tag: str = "fix"):
    """every model x every variant in parallel (one L40S each); prints one EVAL line per pair and saves out/evalfix_<tag>.json"""
    pairs = [(m, v) for m in models.split(",") if m for v in variants.split(",") if v]
    res = []
    for o in evaluate_fix.starmap([(m, v, which, tag) for m, v in pairs], return_exceptions=True):
        if isinstance(o, Exception):
            print("EVAL ERROR " + repr(o)[:400], flush=True)
            continue
        r = o["result"]
        if "error" in r:
            print(f"EVAL {o['model']} {o['variant']} ERROR {r['error'][:300]}", flush=True)
        else:
            cells = " | ".join(f"{st} " + " ".join(f"{k} {v['wer']}" for k, v in sv.items()) for st, sv in r["sets"].items())
            loops = sum(c["wloop"] for cl in r["clips"].values() for c in cl)
            stops = sum(1 for cl in r["clips"].values() for c in cl if c.get("stop"))
            print(f"EVAL {o['model']} {o['variant']}: {cells} | word-loop clips {loops} | stops {stops} | ms one "
                  f"{r['decode_ms_one_p50']} (p90 {r['decode_ms_one_p90']})", flush=True)
        res.append(o)
    _save_local(f"evalfix_{tag}", res)
    print("DONE", flush=True)


@app.local_entrypoint()
def status(run: str):
    print("TRAIN " + json.dumps(read_status.remote(run), ensure_ascii=False)[:3000], flush=True)
