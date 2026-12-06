"""fushaTashkeel eval: score the tutor model's tashkeel (tashkeel-sentences.json from scripts/tashkeel_eval_fetch.mjs) word by word
against open reference diacritisers run on the same words WITHOUT tashkeel:
  - CAMeL Tools (NYU Abu Dhabi), the BERT unfactored MSA disambiguator (falls back to the MLE one if BERT is not available);
  - Mishkal (rule-based, Taha Zerrouki).
Per word, two scores: "core" (every letter but the last: the word itself) and "full" (with the case ending on the last letter).
Normalised before comparing: sukun dropped (styles differ on writing it), marks on alif / alif maqsura dropped, tatweel removed.
Also written: the words where the model disagrees with the references, for the hand check.
Two readings of the same comparison:
  - strict: every mark must match (the references' own spelling conventions count against the model);
  - relaxed (the headline): conventions that are not errors are set aside on both sides: the short vowel written before its own long
    vowel (fatha before alif, kasra before ya, damma before waw), the shadda of a sun letter after "al", the vowel of the article's lam
    before a wasla alif; and a letter the reference leaves bare is no opinion (its ending likewise). A mark the model leaves out
    where the reference has one counts against it.
  - consensus: only the words where both references agree (relaxed), the most reliable estimate.
Main-model answers and fallback-model answers are scored apart.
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


SHADDA = "ّ"
FATHA, DAMMA, KASRA = "َ", "ُ", "ِ"
LONG = {FATHA: set("اى"), KASRA: {"ي"}, DAMMA: {"و"}}
SUN = set("تثدذرزسشصضطظلن")


def relaxed(w):
    """letters() with the spelling conventions that are not errors set aside."""
    ls = [(ch, set(m)) for ch, m in letters(w)]
    plain = "".join(ch for ch, _ in ls)
    art = plain.find("ال")
    if art != -1 and art <= 3 and art + 2 < len(ls):
        ls[art + 1][1].clear()  # the article's lam (its sukun or a connecting vowel before a wasla alif)
        if ls[art + 2][0] in SUN:
            ls[art + 2][1].discard(SHADDA)
    for i in range(len(ls) - 1):
        nxt, nm = ls[i + 1]
        for v, longs in LONG.items():
            if v in ls[i][1] and nxt in longs and not (nm - {SHADDA}):
                ls[i][1].discard(v)
    return [(ch, frozenset(m)) for ch, m in ls]


def compare_relaxed(model_w, ref_w):
    """(core, full, full_known) or None when the letters differ. A bare letter in the reference is no opinion."""
    a, b = relaxed(model_w), relaxed(ref_w)
    if [x for x, _ in a] != [x for x, _ in b]:
        return None
    ok = lambda i: (not b[i][1]) or a[i][1] == b[i][1]
    core = all(ok(i) for i in range(len(a) - 1))
    known = bool(b[-1][1])
    return core, core and ok(len(a) - 1), known


def ref_words(run, row):
    mw = words(row["sentence"])
    try:
        rw = run([strip(w) for w in mw])
    except Exception as e:  # noqa: BLE001
        print(f"sentence {row['n']} failed: {e}")
        return mw, None
    return mw, (rw if rw and len(rw) == len(mw) else None)


def pct(a, b):
    return round(100 * a / b, 1) if b else None


def score_set(rows, refs):
    out = {"sentences": len(rows), "references": {}, "consensus": None}
    per = {}
    for name, run in refs:
        strict = [0, 0, 0]; rel = [0, 0, 0, 0]; skipped = 0
        forms = {}
        for row in rows:
            mw, rw = ref_words(run, row)
            if rw is None:
                skipped += len(mw)
                continue
            for i, (a, b) in enumerate(zip(mw, rw)):
                forms[(row["n"], i)] = (a, b)
                c = compare(a, b); r = compare_relaxed(a, b)
                if c is None or r is None:
                    skipped += 1
                    continue
                strict[0] += 1; strict[1] += c[0]; strict[2] += c[1]
                rel[0] += 1; rel[1] += r[0]
                if r[2]:
                    rel[2] += 1; rel[3] += r[1]
        per[name] = forms
        out["references"][name] = {
            "words": strict[0], "skipped": skipped,
            "strict_core_pct": pct(strict[1], strict[0]), "strict_full_pct": pct(strict[2], strict[0]),
            "core_pct": pct(rel[1], rel[0]), "full_pct": pct(rel[3], rel[2]), "full_words": rel[2],
        }
        print(name, out["references"][name])
    if len(per) == 2:
        (n1, f1), (n2, f2) = per.items()
        tot = core = known = full = 0
        disagree = []
        for k in sorted(set(f1) & set(f2)):
            a, r1 = f1[k]; _, r2 = f2[k]
            x, y = relaxed(r1), relaxed(r2)
            if [c for c, _ in x] != [c for c, _ in y] or x != y:
                continue  # the references disagree: no consensus on this word
            r = compare_relaxed(a, r1)
            if r is None:
                continue
            tot += 1; core += r[0]
            if r[2]:
                known += 1; full += r[1]
            if not r[1]:
                disagree.append({"n": k[0], "i": k[1], "model": a, "refs": r1})
        out["consensus"] = {"words": tot, "core_pct": pct(core, tot), "full_pct": pct(full, known), "full_words": known, "model_differs": disagree}
        print("consensus", {k: v for k, v in out["consensus"].items() if k != "model_differs"})
    return out


def main(src, dst):
    data = json.load(open(src, encoding="utf-8"))
    refs = []
    for make in (camel_ref, mishkal_ref):
        try:
            refs.append(make())
        except Exception as e:  # noqa: BLE001
            print(f"reference unavailable: {make.__name__}: {e}")
    report = {"model": data["summary"].get("model"), "summary": data["summary"]}
    report["main"] = score_set(data["rows"], refs)
    if data.get("fallbackRows"):
        report["fallback"] = score_set(data["fallbackRows"], refs)
    report["references"] = report["main"]["references"]
    report["sentences_text"] = {row["n"]: row["sentence"] for row in data["rows"] + data.get("fallbackRows", [])}
    # Five voiced examples (what the voice gets), those with numbers or maths symbols first.
    num = re.compile(r"[0-9٠-٩+×÷=−%]")
    rows = sorted(data["rows"], key=lambda r: (not num.search(r["sentence"]), r["n"]))
    report["voiced_examples"] = [{"n": r["n"], "sentence": r["sentence"], "voiced": r.get("voiced")} for r in rows[:5]]
    json.dump(report, open(dst, "w", encoding="utf-8"), ensure_ascii=False, indent=1)


if __name__ == "__main__":
    main(sys.argv[1], sys.argv[2])
