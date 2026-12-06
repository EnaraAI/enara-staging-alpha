"""fushaTashkeel eval: score the tutor model's tashkeel (tashkeel-sentences.json from scripts/tashkeel_eval_fetch.mjs) word by word
against open reference diacritisers run on the same words WITHOUT tashkeel:
  - CAMeL Tools (NYU Abu Dhabi), the BERT unfactored MSA disambiguator (falls back to the MLE one if BERT is not available);
  - Mishkal (rule-based, Taha Zerrouki).
Per word, two scores: "core" (every letter but the last: the word itself) and "full" (with the case ending on the last letter).
Normalised before comparing: sukun dropped (styles differ on writing it), marks on alif / alif maqsura dropped, tatweel removed.
Also written: the words where the model disagrees with the references, for the hand check.
Usage: python -I tashkeel_eval_score.py tashkeel-sentences.json tashkeel-score.json
"""
import json
import re
import sys

MARKS = set(chr(c) for c in range(0x064B, 0x0653)) | {"ٰ"}
SUKUN = "ْ"
NO_MARK = set("اىآٱ")
ARABIC = re.compile(r"[ء-ي]")
PUNCT = re.compile(r"^[^ء-ي]+|[^ء-يً-ْٰ]+$")


def strip(w):
    return "".join(ch for ch in w if ch not in MARKS and ch != "ـ")


def letters(w):
    """[(letter, frozenset(marks))], normalised."""
    out = []
    for ch in w.replace("ـ", ""):
        if ch in MARKS:
            if out:
                out[-1][1].add(ch)
        else:
            out.append((ch, set()))
    norm = []
    for ch, m in out:
        m = set(m) - {SUKUN, "ٰ"}
        if ch in NO_MARK:
            m = set()
        norm.append((ch, frozenset(m)))
    return norm


def words(text):
    out = []
    for raw in text.split():
        w = PUNCT.sub("", raw)
        if w and ARABIC.search(w):
            out.append(w)
    return out


def compare(model_w, ref_w):
    a, b = letters(model_w), letters(ref_w)
    if [x for x, _ in a] != [x for x, _ in b]:
        return None
    core = all(a[i][1] == b[i][1] for i in range(len(a) - 1))
    full = core and a[-1][1] == b[-1][1]
    return core, full


def camel_ref():
    from camel_tools.tokenizers.word import simple_word_tokenize  # noqa: F401
    try:
        from camel_tools.disambig.bert import BERTUnfactoredDisambiguator
        d = BERTUnfactoredDisambiguator.pretrained("msa")
        name = "CAMeL Tools BERT unfactored (MSA)"
    except Exception:  # noqa: BLE001
        from camel_tools.disambig.mle import MLEDisambiguator
        d = MLEDisambiguator.pretrained()
        name = "CAMeL Tools MLE (calima-msa-r13)"

    def run(ws):
        res = d.disambiguate(ws)
        return [(r.analyses[0].analysis.get("diac") if r.analyses else w) or w for r, w in zip(res, ws)]
    return name, run


def mishkal_ref():
    import mishkal.tashkeel
    v = mishkal.tashkeel.TashkeelClass()

    def run(ws):
        out = words(v.tashkeel(" ".join(ws)))
        return out if [strip(x) for x in out] == ws else None
    return "Mishkal", run


def main(src, dst):
    data = json.load(open(src, encoding="utf-8"))
    refs = []
    for make in (camel_ref, mishkal_ref):
        try:
            refs.append(make())
        except Exception as e:  # noqa: BLE001
            print(f"reference unavailable: {make.__name__}: {e}")
    report = {"model": data["summary"].get("model"), "sentences": len(data["rows"]), "references": {}, "disagreements": []}
    per_ref = {}
    for name, run in refs:
        tot = core = full = skipped = 0
        diffs = []
        for row in data["rows"]:
            mw = words(row["sentence"])
            plain = [strip(w) for w in mw]
            try:
                rw = run(plain)
            except Exception as e:  # noqa: BLE001
                print(f"{name}: sentence {row['n']} failed: {e}")
                rw = None
            if not rw or len(rw) != len(mw):
                skipped += len(mw)
                continue
            for i, (a, b) in enumerate(zip(mw, rw)):
                c = compare(a, b)
                if c is None:
                    skipped += 1
                    continue
                tot += 1
                core += c[0]
                full += c[1]
                if not c[1]:
                    diffs.append({"n": row["n"], "i": i, "model": a, "ref": b, "core": c[0]})
        per_ref[name] = diffs
        report["references"][name] = {
            "words": tot, "skipped": skipped,
            "core_agree_pct": round(100 * core / tot, 1) if tot else None,
            "full_agree_pct": round(100 * full / tot, 1) if tot else None,
        }
        print(name, report["references"][name])
    # For the hand check: every word where the model disagrees with any reference, with what each reference wrote.
    keyed = {}
    for name, diffs in per_ref.items():
        for d in diffs:
            k = (d["n"], d["i"])
            keyed.setdefault(k, {"n": d["n"], "i": d["i"], "model": d["model"], "refs": {}})["refs"][name] = d["ref"]
    report["disagreements"] = [keyed[k] for k in sorted(keyed)]
    report["sentences_text"] = {row["n"]: row["sentence"] for row in data["rows"]}
    # Five voiced examples (what the voice gets), those with numbers or maths symbols first.
    num = re.compile(r"[0-9٠-٩+×÷=−%]")
    rows = sorted(data["rows"], key=lambda r: (not num.search(r["sentence"]), r["n"]))
    report["voiced_examples"] = [{"n": r["n"], "sentence": r["sentence"], "voiced": r.get("voiced")} for r in rows[:5]]
    report["summary"] = data["summary"]
    json.dump(report, open(dst, "w", encoding="utf-8"), ensure_ascii=False, indent=1)


if __name__ == "__main__":
    main(sys.argv[1], sys.argv[2])
