"""Egyptian listening (7 Dec, owner go; PLAN_EGYPTIAN_LISTENING): training data for the Omnilingual 1B LLM-ASR fine-tune.

One container per source, in parallel. Each source is read as data only (parquet / wav / flac / yaml through pyarrow,
soundfile, ffmpeg and yaml.safe_load; nothing from a download is ever imported or executed), cut to 16 kHz mono, cleaned,
checked against EVERY test clip, and written in Omnilingual's own training layout (hive-partitioned parquet: text,
audio_bytes = flac bytes as list<int8>, audio_size) on the volume stt-egy-data:
    /data/<round>/version=0/corpus=<src>/split=<train|dev>/language=<arz_Arab|arb_Arab|eng_Latn>/part-*.parquet
plus language_distribution_0.tsv (the recipe's mixture weights) and inventory.json (hours per source, kept and dropped).

Test-clip guard: the refs of every clip in the probe / ramp sets (stt-race-work /work/sets/manifest.json), all 100 rows of the
Egyptian test source and the 50 code-switch test rows; a training row is dropped if it shares any 5-word run with a test ref
(after the same normalisation as the WER), or is a 3+ word piece of one. Sources that share an origin with a test set are not
used at all (see SKIP). speechocean762: train speakers checked against the test speakers.
Run: modal run stt/egy/egy_data.py --round r1
"""
import json
import os
import re

import modal

app = modal.App(os.environ.get("EGY_APP") or "stt-egy-data")
data_vol = modal.Volume.from_name("stt-egy-data", create_if_missing=True)
race_vol = modal.Volume.from_name("stt-race-work")
cache_vol = modal.Volume.from_name("avatar-data-cache")
hw_vol = modal.Volume.from_name("avatar-hybrid-work")
SR = 16000

img = (modal.Image.debian_slim(python_version="3.11").apt_install("ffmpeg", "libsndfile1").env({"HF_HUB_DOWNLOAD_TIMEOUT": "60"})
       .pip_install("huggingface_hub==0.26.2", "pyarrow==20.0.0", "soundfile==0.13.1", "numpy==1.26.4", "soxr==0.5.0.post1",
                    "pyyaml==6.0.2", "polars==1.31.0"))

# name -> how to read it; hours = cap per round. lang = the Omnilingual code the row trains with.
SRC = {
    # Egyptian (real human speech only)
    "masri_podcast": dict(repo="masterofaudio2077/masri-podcast-300h-egyptian-only", pat=r"^data2/train-\d+\.parquet$",
                          text="transcript", spk="speaker_id", conf="asr_confidence", lang="arz_Arab", kind="podcasts (YouTube), machine transcripts"),
    "masri100": dict(repo="ehabnegm/masri-100h-egyptian-tts-enhanced", pat=r"^data/[AB]-\d+\.parquet$", text="text",
                     ok="train_ok", lang="arz_Arab", kind="YouTube talks, denoised, 3-ASR consensus transcripts"),
    "masri_elders": dict(repo="MohamedGomaa30/Masri-Elders", rev="refs/convert/parquet", pat=r"^default/train/\d+\.parquet$",
                         text="text", spk="video_id", lang="arz_Arab", kind="elderly speakers (YouTube)"),
    # replay against forgetting
    "mtedx_ar": dict(vol="muavic", lang="arb_Arab", kind="TEDx Arabic talks (MuAViC / mTEDx), human transcripts"),
    "clartts": dict(vol="voice", lang="arb_Arab", kind="studio fusha, one speaker"),
    "libritts": dict(vol="voice", lang="eng_Latn", kind="English audiobooks (LibriTTS-R)"),
    "so762_kids": dict(repo="mispeech/speechocean762", pat=r"^data/train-.*\.parquet$", text="text", spk="speaker",
                       lang="eng_Latn", kind="children (12 or under) reading English, train speakers only"),
}
ROUND_HOURS = {"r1": {"masri_podcast": 30, "masri100": 12, "masri_elders": 10, "mtedx_ar": 4, "clartts": 1.5, "libritts": 3,
                      "so762_kids": 1.5},
               "r2": {"masri_podcast": 110, "masri100": 60, "masri_elders": 10, "mtedx_ar": 10, "clartts": 3, "libritts": 8,
                      "so762_kids": 2}}
SKIP = {  # found, not used, and why (reported in the inventory)
    "MightyStudent/Egyptian-ASR-MGB-3": "same origin as the Egyptian test clips (MGB-3 style YouTube programmes)",
    "Marwan101/egyptian-arabic-asr-stt": "unknown origin, has MGB-3 'adapt' splits: possible test-source overlap",
    "ArzEn (MBZUAI) / arabic-english-code-switching": "the code-switch test clips are built on it: same speakers",
    "google/fleurs ar_eg / en_us": "the fusha and English test clips are FLEURS: possible speaker overlap",
    "NileTTS (voice track)": "synthetic speech (TTS), 2 voices",
    "egyptian-emotion-tts (voice track)": "synthetic speech, one cloned voice",
    "LRW-AR (avatar-data-cache)": "single isolated words, no sentences",
    "ArVoice / ViSpeR": "ArVoice is partly synthetic; ViSpeR has no audio on the volume",
}

DIAC = re.compile(r"[ً-ْٰـ]")


def norm(t):  # the WER normalisation (cost_ramp.norm)
    t = DIAC.sub("", t.lower()).translate(str.maketrans("٠١٢٣٤٥٦٧٨٩", "0123456789"))
    t = re.sub(r"[إأآا]", "ا", t).replace("ى", "ي").replace("ة", "ه")
    return re.sub(r"[^\w\s]", " ", t).split()


def clean(t):
    """training text: no diacritics / punctuation / line breaks, Latin lower case; None if it has digits or odd script"""
    import unicodedata
    t = unicodedata.normalize("NFKC", str(t or "")).replace("\n", " ")
    t = DIAC.sub("", t).lower()
    t = re.sub(r"[^\w\s']|_", " ", t)
    t = re.sub(r"(^|\s)'+|'+(\s|$)", " ", t)
    t = " ".join(t.split())
    if not t or re.search(r"\d", t) or re.search(r"[^ء-يa-z' ]", t):
        return None
    return t


def test_guard():
    """5-grams and texts of every test clip ref (all sets in the manifest + all Egyptian test rows + code-switch rows)"""
    import io

    import pyarrow.parquet as pq
    from huggingface_hub import hf_hub_download
    refs = [m["ref"] for m in json.load(open("/race/sets/manifest.json"))]
    cache = "/data/guard_egy_test_refs.json"  # the 100 Egyptian test refs, fetched once (HF timeouts hit 5 parallel fetches)
    if os.path.exists(cache):
        refs += json.load(open(cache))
    else:
        for k in range(5):
            try:
                p = hf_hub_download("MohamedEssam/Egyptian-ASR-Test-YouTube", "data/test-00000-of-00001.parquet",
                                    repo_type="dataset")
                break
            except Exception:  # noqa: BLE001
                import time
                time.sleep(10 * (k + 1))
        egy = [r for r in pq.read_table(p, columns=["sentence"]).column("sentence").to_pylist()]
        json.dump(egy, open(cache, "w"), ensure_ascii=False)
        refs += egy
    grams, texts = set(), []
    for r in refs:
        w = norm(r)
        texts.append(" " + " ".join(w) + " ")
        grams.update(tuple(w[i:i + 5]) for i in range(len(w) - 4))
    return grams, texts, len(refs)


def overlaps(text, grams, texts):
    w = norm(text)
    if any(tuple(w[i:i + 5]) in grams for i in range(len(w) - 4)):
        return True
    if 3 <= len(w) < 5:
        s = " " + " ".join(w) + " "
        return any(s in t for t in texts)
    return False


def _audio(args):
    """(raw bytes | path | (path, offset, dur), src sr or None) -> 16 kHz mono float32, or None"""
    import io
    import subprocess

    import numpy as np
    import soundfile as sf
    import soxr
    raw, sr = args
    try:
        if isinstance(raw, tuple):  # (flac path, offset s, dur s)
            path, off, dur = raw
            with sf.SoundFile(path) as f:
                f.seek(int(off * f.samplerate))
                y, sr = f.read(int(dur * f.samplerate), dtype="float32", always_2d=True), f.samplerate
        elif isinstance(raw, str):
            y, sr = sf.read(raw, dtype="float32", always_2d=True)
        else:
            try:
                y, sr = sf.read(io.BytesIO(raw), dtype="float32", always_2d=True)
            except Exception:  # noqa: BLE001  (mp3 / m4a): ffmpeg decodes it, as data
                out = subprocess.run(["ffmpeg", "-v", "quiet", "-i", "pipe:0", "-f", "s16le", "-ac", "1", "-ar", str(SR),
                                      "pipe:1"], input=raw, capture_output=True, timeout=60).stdout
                y, sr = (np.frombuffer(out, "<i2").astype("float32") / 32768)[:, None], SR
        y = y.mean(1)
        if sr != SR:
            y = soxr.resample(y, sr, SR)
        return y.astype("float32")
    except Exception:  # noqa: BLE001
        return None


def _flac(y):
    import io

    import numpy as np
    import soundfile as sf
    b = io.BytesIO()
    sf.write(b, np.clip(y, -1, 1), SR, format="FLAC", subtype="PCM_16")
    return np.frombuffer(b.getvalue(), dtype=np.int8)


def _job(item):
    raw, sr, text = item
    y = _audio((raw, sr))
    if y is None:
        return None
    dur = len(y) / SR
    if dur < 1.0 or dur > 25.0:
        return None
    nw = len(text.split())
    if nw / dur > 5.5 or nw / dur < 0.3:  # misaligned text
        return None
    return _flac(y), len(y)


@app.function(image=img, cpu=8, memory=32768, timeout=3600, retries=0,
              volumes={"/data": data_vol, "/race": race_vol, "/cache": cache_vol, "/hw": hw_vol},
              secrets=[modal.Secret.from_name("stt-race-hf")])
def build(src: str, rnd: str) -> dict:
    import random
    import tarfile
    import time
    from multiprocessing import Pool

    import pyarrow as pa
    import pyarrow.parquet as pq

    t0 = time.time()
    c = SRC[src]
    cap = ROUND_HOURS[rnd][src] * 3600
    grams, texts, nref = test_guard()
    st = {"src": src, "lang": c["lang"], "kind": c["kind"], "seen": 0, "kept": 0, "hours": 0.0, "dev": 0,
          "drop_text": 0, "drop_test_overlap": 0, "drop_audio": 0, "drop_speaker": 0, "speakers": set(), "test_refs": nref}
    root = f"/data/{rnd}/version=0/corpus={src}"
    os.system(f"rm -rf '{root}'")
    buf = {"train": [], "dev": []}
    nparts = {"train": 0, "dev": 0}
    rng = random.Random(7)
    pool = Pool(8)

    def flush(split, force=False):
        rows = buf[split]
        if not rows or (len(rows) < 2000 and not force):
            return
        d = f"{root}/split={split}/language={c['lang']}"
        os.makedirs(d, exist_ok=True)
        t = pa.table({"text": pa.array([r[0] for r in rows], pa.string()),
                      "audio_bytes": pa.array([r[1] for r in rows], pa.list_(pa.int8())),
                      "audio_size": pa.array([r[2] for r in rows], pa.int64())})
        pq.write_table(t, f"{d}/part-{nparts[split]:04d}.parquet", row_group_size=100)
        nparts[split] += 1
        buf[split] = []

    def add(items):  # items: (raw, sr, text, speaker)
        todo = []
        for raw, sr, tx, spk in items:
            st["seen"] += 1
            t = clean(tx)
            if t is None:
                st["drop_text"] += 1
                continue
            if overlaps(t, grams, texts):
                st["drop_test_overlap"] += 1
                continue
            todo.append((raw, sr, t, spk))
        res = pool.map(_job, [(r, s, t) for r, s, t, _ in todo], chunksize=8)
        for (raw, sr, t, spk), out in zip(todo, res):
            if out is None:
                st["drop_audio"] += 1
                continue
            split = "dev" if (st["dev"] < 60 and rng.random() < 0.02) else "train"
            buf[split].append((t, out[0], out[1]))
            if split == "dev":
                st["dev"] += 1
            else:
                st["kept"] += 1
                st["hours"] += out[1] / SR / 3600
                st["speakers"].add(spk)
            flush(split)

    if "repo" in c:
        from huggingface_hub import HfApi, hf_hub_download
        files = [f for f in HfApi().list_repo_files(c["repo"], repo_type="dataset", revision=c.get("rev"))
                 if re.match(c["pat"], f)]
        rng.shuffle(files)
        bad_spk = set()
        if src == "so762_kids":
            tp = hf_hub_download(c["repo"], "data/test-00000-of-00001.parquet", repo_type="dataset")
            bad_spk = {str(s) for s in pq.read_table(tp, columns=["speaker"]).column("speaker").to_pylist()}
        for f in files:
            if st["hours"] * 3600 > cap:
                break
            lp = hf_hub_download(c["repo"], f, repo_type="dataset", revision=c.get("rev"))
            pf = pq.ParquetFile(lp)
            for b in pf.iter_batches(batch_size=256):
                items = []
                for r in b.to_pylist():
                    if c.get("ok") and not r.get(c["ok"]):
                        continue
                    if c.get("conf") and (r.get(c["conf"]) or 0) < 0.8:
                        continue
                    if src == "so762_kids" and int(r.get("age") or 99) > 12:
                        continue
                    spk = str(r.get(c["spk"])) if c.get("spk") else src
                    if spk in bad_spk:
                        st["drop_speaker"] += 1
                        continue
                    a = r.get("audio")
                    raw = a.get("bytes") if isinstance(a, dict) else a
                    if raw is None:
                        st["drop_audio"] += 1
                        continue
                    items.append((raw, None, r.get(c["text"]), spk))
                add(items)
                if st["hours"] * 3600 > cap:
                    break
            os.remove(lp)
    elif c["vol"] == "voice":
        rows = [json.loads(ln) for ln in open(f"/hw/voice/ft/data/{src}.jsonl", encoding="utf-8")]
        rng.shuffle(rows)
        want, tot = {}, 0.0
        for r in rows:
            if tot > cap * 1.15:
                break
            want[r["id"]] = r
            tot += r["dur"]
        items = []
        with tarfile.open(f"/hw/voice/ft/data/{src}.tar") as tf:
            for m in tf:  # read members as bytes only; nothing is extracted to disk
                k = os.path.splitext(os.path.basename(m.name))[0]
                if m.isfile() and k in want:
                    items.append((tf.extractfile(m).read(), None, want[k]["text"], want[k]["spk"]))
                    if len(items) >= 512:
                        add(items)
                        items = []
        add(items)
    elif c["vol"] == "muavic":
        import yaml
        base = None
        for dp, _, fs in os.walk("/cache/datasets/muavic_ar/mtedx"):
            if "train.yaml" in fs and "train.ar" in fs:
                base = dp
                break
        segs = yaml.safe_load(open(f"{base}/train.yaml", encoding="utf-8"))
        txt = open(f"{base}/train.ar", encoding="utf-8").read().splitlines()
        wavs = {}
        for dp, _, fs in os.walk("/cache/datasets/muavic_ar/mtedx"):
            for f in fs:
                if f.endswith((".flac", ".wav")):
                    wavs.setdefault(os.path.splitext(f)[0], os.path.join(dp, f))
        talks = sorted({s["wav"] for s in segs})
        rng.shuffle(talks)
        tot, keep_t = 0.0, set()
        per_talk = {}
        for s in segs:
            per_talk[s["wav"]] = per_talk.get(s["wav"], 0) + float(s["duration"])
        for t in talks:
            if tot > cap * 1.2:
                break
            keep_t.add(t)
            tot += per_talk[t]
        items = []
        for s, tx in zip(segs, txt):
            w = wavs.get(os.path.splitext(os.path.basename(str(s["wav"])))[0])
            if s["wav"] in keep_t and w:
                items.append(((w, float(s["offset"]), float(s["duration"])), None, tx, s.get("speaker_id") or s["wav"]))
                if len(items) >= 512:
                    add(items)
                    items = []
        add(items)
        st["talks"] = len(keep_t)
        st["audio_files"] = len(wavs)
        st["example_wav"] = str(segs[0]["wav"]) if segs else None
    flush("train", True)
    flush("dev", True)
    pool.close()
    data_vol.commit()
    st["speakers"] = len(st["speakers"])
    st["hours"] = round(st["hours"], 2)
    st["s"] = round(time.time() - t0)
    return st


@app.function(image=img, cpu=2, memory=8192, timeout=1200, volumes={"/data": data_vol, "/cache": cache_vol, "/hw": hw_vol})
def finalize(rnd: str, stats: list) -> dict:
    import polars as pl
    import pyarrow.dataset as ds
    data_vol.reload()
    root = f"/data/{rnd}/version=0"
    t = ds.dataset(root, partitioning="hive", exclude_invalid_files=True).to_table(
        columns=["language", "corpus", "split", "audio_size"])
    df = pl.from_arrow(t)
    tr = df.filter(pl.col("split") == "train").group_by(["corpus", "language"]).agg(
        (pl.col("audio_size").sum() / 3600 / 16000).alias("hours"))
    tr.write_csv(f"/data/{rnd}/language_distribution_0.tsv", separator="\t")
    found = {}  # what the earlier work left on the volumes (hours), for the inventory
    for ds_ in ("nile", "egyemo", "fleurs", "arvoice", "clartts", "libritts"):
        p = f"/hw/voice/ft/data/{ds_}.jsonl"
        if os.path.exists(p):
            found[f"voice:{ds_}"] = round(sum(json.loads(x)["dur"] for x in open(p, encoding="utf-8")) / 3600, 2)
    found["cache:lrwar"] = 6.76
    found["cache:muavic_ar(train)"] = 16.1
    old = f"/data/{rnd}/inventory.json"
    if os.path.exists(old):  # a partial rebuild (--only) keeps the other sources' lines
        done = {x["src"] for x in stats}
        stats = [x for x in json.load(open(old))["sources"] if x["src"] not in done] + stats
    inv = {"round": rnd, "sources": stats, "train_hours_by_lang":
           {r["language"]: round(r["hours"], 2) for r in tr.group_by("language").agg(pl.col("hours").sum()).to_dicts()},
           "on_volumes": found, "not_used": SKIP}
    json.dump(inv, open(f"/data/{rnd}/inventory.json", "w"), ensure_ascii=False, indent=1)
    data_vol.commit()
    return inv


@app.local_entrypoint()
def main(round: str = "r1", only: str = ""):
    srcs = [s for s in SRC if s in ROUND_HOURS[round] and (not only or s in only.split(","))]
    stats = []
    for st in build.starmap([(s, round) for s in srcs], return_exceptions=True):
        if isinstance(st, Exception):
            print("SRCFAIL " + repr(st)[:400], flush=True)
            continue
        print("SRC " + json.dumps(st, ensure_ascii=False), flush=True)
        stats.append(st)
    inv = finalize.remote(round, stats)
    print("INV " + json.dumps(inv, ensure_ascii=False), flush=True)
    os.makedirs("out", exist_ok=True)
    json.dump(inv, open("out/inventory.json", "w"), ensure_ascii=False, indent=1)
