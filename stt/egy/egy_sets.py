"""Egyptian listening, plan section 0 (8 Dec, owner GO on STT_EGY_PLAN.md): the bigger human-reference test set (egytest3,
dev/test split) and a read-only check of loop-like training texts. Its own small app (stt-egy-sets) so it only needs the
stt-egy-data volume on the new Modal workspace. Helpers (norm, _audio, SR, image) come from egy_data.py.
Run: modal run stt/egy/egy_sets.py::testset3
"""
import json
import os
import re
import sys

import modal

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)
from egy_data import SR, _audio, img as _img, norm  # noqa: E402

app = modal.App("stt-egy-sets")
data_vol = modal.Volume.from_name("stt-egy-data")  # never create: a missing volume must fail loudly
img = _img.add_local_file(os.path.join(HERE, "egy_data.py"), "/root/egy_data.py")


@app.function(image=img, cpu=4, memory=16384, timeout=1800, retries=0, volumes={"/data": data_vol},
              env={"HF_HUB_DOWNLOAD_TIMEOUT": "60", "HF_HUB_ETAG_TIMEOUT": "60"})  # public dataset: no HF token needed
def build_testset3(n: int = 300, n_dev: int = 100) -> dict:
    """(8 Dec, plan section 0) the bigger human-reference Egyptian set: MasriSpeech-Eval ground-truth recordings (real speech; the
    dataset is a TTS benchmark, its texts look human-written, licence and speakers undocumented), 2-10 s, no digits, text not equal
    to and sharing no 5-word run with any r1/r2 training text, one clip per distinct text. Split at random (seed 13) into dev
    (picking checkpoints and settings) and test (the reported number). No speaker ids exist, so a speaker may be in both halves.
    -> /data/egytest3/{wav, manifest.json}"""
    import random

    import pyarrow.dataset as pds
    import pyarrow.parquet as pq
    import soundfile as sf
    from huggingface_hub import HfApi, hf_hub_download
    grams, sents = set(), set()
    for rnd in ("r1", "r2"):
        root = f"/data/{rnd}/version=0"
        if os.path.isdir(root):
            for t in pds.dataset(root, partitioning="hive", exclude_invalid_files=True).to_table(columns=["text"]).column(
                    "text").to_pylist():
                w = norm(t)
                sents.add(" ".join(w))
                grams.update(tuple(w[i:i + 5]) for i in range(len(w) - 4))
    if not sents:
        raise RuntimeError("no training texts found on the volume: refusing to build an unguarded test set")
    repo = "MohamedGomaa30/MasriSpeech-Eval"
    def _retry(fn, *a, **k):  # HF 502s and timeouts happened on 7 Dec: 5 tries, then fail loudly
        import time
        for i in range(5):
            try:
                return fn(*a, **k)
            except Exception:  # noqa: BLE001
                if i == 4:
                    raise
                time.sleep(15 * (i + 1))

    files = [f for f in _retry(HfApi().list_repo_files, repo, repo_type="dataset") if f.endswith(".parquet")]
    rows = []
    for f in files:
        rows += pq.read_table(_retry(hf_hub_download, repo, f, repo_type="dataset"), columns=["id", "original_text",
                                                                                     "groundtruth_audio"]).to_pylist()
    cnt = {"seen": len(rows), "train_texts_guarded": len(sents), "digits": 0, "text_overlap": 0, "dup_text": 0, "dur": 0,
           "audio": 0, "short_text": 0}
    rng = random.Random(13)
    rng.shuffle(rows)
    out_dir = "/data/egytest3"
    os.system(f"rm -rf {out_dir}")
    os.makedirs(out_dir)
    man, seen = [], set()
    for r in rows:
        if len(man) >= n:
            break
        t = str(r.get("original_text") or "")
        w = norm(t)
        key = " ".join(w)
        if re.search(r"[0-9٠-٩]", t):
            cnt["digits"] += 1
            continue
        if len(w) < 3:
            cnt["short_text"] += 1
            continue
        if key in seen:
            cnt["dup_text"] += 1
            continue
        if key in sents or any(tuple(w[i:i + 5]) in grams for i in range(len(w) - 4)):
            cnt["text_overlap"] += 1
            continue
        g = r["groundtruth_audio"]
        a = _audio((g.get("bytes") if isinstance(g, dict) else g, None))
        if a is None:
            cnt["audio"] += 1
            continue
        if not (2.0 <= len(a) / SR <= 10.0):
            cnt["dur"] += 1
            continue
        seen.add(key)
        cid = f"mse3_{len(man):04d}"
        sf.write(f"{out_dir}/{cid}.wav", a.astype("float32"), SR)
        man.append({"id": cid, "src": "dev" if len(man) < n_dev else "test", "ref": t, "dur": round(len(a) / SR, 2),
                    "orig_id": r["id"], "refs": "MasriSpeech-Eval original_text (human-looking)"})
    json.dump(man, open(f"{out_dir}/manifest.json", "w"), ensure_ascii=False, indent=0)
    data_vol.commit()
    for s in ("dev", "test"):
        ms = [m for m in man if m["src"] == s]
        cnt[f"{s}_clips"] = len(ms)
        cnt[f"{s}_minutes"] = round(sum(m["dur"] for m in ms) / 60, 1)
        cnt[f"{s}_words"] = sum(len(norm(m["ref"])) for m in ms)
    return cnt


def _word_loop(text, min_rep=4):
    w = text.split()
    for n in range(1, 7):
        i = 0
        while i + n <= len(w):
            g, r, j = w[i:i + n], 1, i + n
            while w[j:j + n] == g:
                r, j = r + 1, j + n
            if r >= min_rep:
                return " ".join(g), r
            i += 1
    return None


@app.function(image=img, cpu=4, memory=16384, timeout=1200, retries=0, volumes={"/data": data_vol})
def text_check(rnd: str = "r2") -> dict:
    """(8 Dec, plan section 0) loop-like and too-fast training texts per corpus: a 1-6 word run repeated 4+ times in a row, more
    than 4.5 words per second; read only (nothing is changed)"""
    import pyarrow.dataset as pds
    t = pds.dataset(f"/data/{rnd}/version=0", partitioning="hive", exclude_invalid_files=True).to_table(
        columns=["text", "audio_size", "corpus", "split"])
    st = {}
    ex = {}
    for text, size, corpus, split in zip(*(t.column(c).to_pylist() for c in ("text", "audio_size", "corpus", "split"))):
        if split != "train":
            continue
        s = st.setdefault(corpus, {"rows": 0, "hours": 0.0, "loop": 0, "loop_hours": 0.0, "fast45": 0, "fast45_hours": 0.0})
        sec = size / SR
        s["rows"] += 1
        s["hours"] += sec / 3600
        lp = _word_loop(text)
        if lp:
            s["loop"] += 1
            s["loop_hours"] += sec / 3600
            ex.setdefault(corpus, []).append(f"{lp[0]} x{lp[1]} ({sec:.1f} s)") if len(ex.get(corpus, [])) < 3 else None
        if len(text.split()) / sec > 4.5:
            s["fast45"] += 1
            s["fast45_hours"] += sec / 3600
    for s in st.values():
        for k in ("hours", "loop_hours", "fast45_hours"):
            s[k] = round(s[k], 2)
        s["loop_pct"] = round(100 * s["loop"] / max(1, s["rows"]), 2)
        s["fast45_pct"] = round(100 * s["fast45"] / max(1, s["rows"]), 2)
    return {"round": rnd, "per_corpus": st, "examples": ex}


# (8 Dec, after section 2) fusha-style vs Egyptian-style words, after norm() (alef forms folded, ة -> ه, ى -> ي)
MSA_W = {"الذي", "التي", "الذين", "هذا", "هذه", "هؤلاء", "سوف", "لماذا", "ماذا", "ليس", "ليست", "اريد", "نريد", "يجب", "حيث",
         "لكن", "ولكن", "كيف", "متي", "اين", "الان", "جدا", "لان", "لذلك", "عندما", "شيء", "ايضا"}
EGY_W = {"ده", "دي", "دا", "دول", "اللي", "مش", "عايز", "عايزه", "ليه", "ازاي", "كده", "كدا", "دلوقتي", "بتاع", "بتاعت", "فين",
         "ايه", "بقي", "مفيش", "امتي", "احنا", "انتو", "عشان", "علشان", "حاجه", "اوي", "برضه", "برضو", "يعني"}


def style(text):
    w = norm(text)
    m = sum(x in MSA_W for x in w)
    e = sum(x in EGY_W for x in w)
    return m, e, len(w)


@app.function(image=img, cpu=4, memory=16384, timeout=1200, retries=0, volumes={"/data": data_vol})
def style_check(rnd: str = "r2") -> dict:
    """read-only: per corpus, rows with fusha-style words and their share; the same for the test references (egytest2, egytest3).
    msa_heavy = 2+ fusha-style words and more fusha-style than Egyptian-style words"""
    import pyarrow.dataset as pds
    t = pds.dataset(f"/data/{rnd}/version=0", partitioning="hive", exclude_invalid_files=True).to_table(
        columns=["text", "corpus", "split", "audio_size"])
    out = {}

    def add(key, text, sec=0.0):
        s = out.setdefault(key, {"rows": 0, "words": 0, "msa_words": 0, "egy_words": 0, "msa_heavy": 0, "msa_heavy_hours": 0.0,
                                 "any_msa": 0, "examples": []})
        m, e, n = style(text)
        s["rows"] += 1
        s["words"] += n
        s["msa_words"] += m
        s["egy_words"] += e
        s["any_msa"] += m > 0
        if m >= 2 and m > e:
            s["msa_heavy"] += 1
            s["msa_heavy_hours"] += sec / 3600
            if len(s["examples"]) < 3:
                s["examples"].append(text[:120])
    for text, corpus, split, size in zip(*(t.column(c).to_pylist() for c in ("text", "corpus", "split", "audio_size"))):
        if split == "train":
            add(corpus, text, size / SR)
    for name in ("egytest2", "egytest3"):
        p = f"/data/{name}/manifest.json"
        if os.path.exists(p):
            for m in json.load(open(p)):
                add(f"test:{name}:{m['src']}", m["ref"])
    for s in out.values():
        s["msa_per_100w"] = round(100 * s["msa_words"] / max(1, s["words"]), 2)
        s["egy_per_100w"] = round(100 * s["egy_words"] / max(1, s["words"]), 2)
        s["msa_heavy_pct"] = round(100 * s["msa_heavy"] / max(1, s["rows"]), 1)
        s["msa_heavy_hours"] = round(s["msa_heavy_hours"], 2)
    return out


@app.local_entrypoint()
def stylecheck(rnd: str = "r2"):
    st = style_check.remote(rnd)
    for k, v in st.items():
        print("STYLE " + k + " " + json.dumps({x: y for x, y in v.items() if x != "examples"}, ensure_ascii=False), flush=True)
        for e in v["examples"]:
            print("STYLE   e.g. " + e, flush=True)
    os.makedirs("out", exist_ok=True)
    json.dump(st, open("out/stylecheck.json", "w"), ensure_ascii=False, indent=1)


@app.local_entrypoint()
def testset3(n: int = 300, n_dev: int = 100):
    st = build_testset3.remote(n, n_dev)
    print("TESTSET " + json.dumps(st, ensure_ascii=False), flush=True)
    tc = text_check.remote("r2")
    print("TEXTCHECK " + json.dumps(tc, ensure_ascii=False), flush=True)
    os.makedirs("out", exist_ok=True)
    json.dump({"testset3": st, "text_check": tc}, open("out/testset3.json", "w"), ensure_ascii=False, indent=1)


