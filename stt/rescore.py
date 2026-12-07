"""Re-score ramp outputs (no card time): WER per language, raw and normalised (7 Dec, owner ask).
raw        : lower-case only, words split on spaces (punctuation, diacritics, letter variants and number forms all count)
normalised : the ramp's own rules (Arabic diacritics and tatweel, alef/ya/ta-marbuta variants, Arabic digits, punctuation, case)
             plus number words as digits (English 0-99 and simple hundreds/thousands; Arabic 0-10 and tens) and English
             contractions split the same way on both sides.
Clips whose stored reference was cut (outputs before 7 Dec 1:40 PM kept 140 characters) are left out; the count is shown.
Run: python rescore.py <dir with scale_*.json> ...
"""
import glob
import json
import re
import sys

DIAC = re.compile(r"[ً-ْٰـ]")
AR_DIGITS = str.maketrans("٠١٢٣٤٥٦٧٨٩", "0123456789")
EN_NUM = {w: i for i, w in enumerate("zero one two three four five six seven eight nine ten eleven twelve thirteen fourteen "
                                     "fifteen sixteen seventeen eighteen nineteen".split())}
EN_TENS = {w: 10 * (i + 2) for i, w in enumerate("twenty thirty forty fifty sixty seventy eighty ninety".split())}
AR_NUM = {"صفر": 0, "واحد": 1, "واحده": 1, "اثنين": 2, "اتنين": 2, "اثنان": 2, "ثلاثه": 3, "تلاته": 3, "اربعه": 4, "خمسه": 5,
          "سته": 6, "سبعه": 7, "ثمانيه": 8, "تمانيه": 8, "تسعه": 9, "عشره": 10, "عشرين": 20, "ثلاثين": 30, "اربعين": 40,
          "خمسين": 50, "مئه": 100, "ميه": 100, "الف": 1000}
CONTR = {"n't": " not", "'re": " are", "'ll": " will", "'ve": " have", "'m": " am", "'d": " would"}


def raw(t):
    return t.lower().split()


def norm(t):
    t = DIAC.sub("", t.lower()).translate(AR_DIGITS)
    for k, v in CONTR.items():
        t = t.replace(k, v)
    t = re.sub(r"[إأآا]", "ا", t).replace("ى", "ي").replace("ة", "ه")
    t = re.sub(r"[^\w\s]", " ", t)
    out = []
    for w in t.split():
        if w in AR_NUM:
            out.append(str(AR_NUM[w]))
            continue
        if w in EN_NUM:
            n = EN_NUM[w]
            if out and out[-1].isdigit() and int(out[-1]) % 10 == 0 and 20 <= int(out[-1]) < 100 and n < 10:
                out[-1] = str(int(out[-1]) + n)  # twenty one -> 21
            else:
                out.append(str(n))
            continue
        if w in EN_TENS:
            out.append(str(EN_TENS[w]))
            continue
        if w in ("hundred", "thousand") and out and out[-1].isdigit():
            out[-1] = str(int(out[-1]) * (100 if w == "hundred" else 1000))
            continue
        out.append(w)
    return out


def ed(r, h):
    d = list(range(len(h) + 1))
    for i in range(1, len(r) + 1):
        prev, d[0] = d[0], i
        for j in range(1, len(h) + 1):
            cur = d[j]
            d[j] = min(d[j] + 1, d[j - 1] + 1, prev + (r[i - 1] != h[j - 1]))
            prev = cur
    return d[len(h)]


def score(path):
    d = json.load(open(path))
    per, cut = {}, 0
    for c in d["clips_detail"]:
        if len(c["ref"]) >= 140 and not d.get("full_text"):  # reference cut when stored
            cut += 1
            continue
        for kind, f in (("raw", raw), ("norm", norm)):
            r, h = f(c["ref"]), f(c["text"])
            e = per.setdefault((c["set"], kind), [0, 0])
            e[0] += ed(r, h)
            e[1] += max(1, len(r))
    row = {"run": f"{d['gpu']} {d['name']}", "students": d["students"], "clips_left_out": cut}
    for st in ("fusha", "egy", "mixed", "en", "kids"):
        for kind in ("raw", "norm"):
            e = per.get((st, kind))
            row[f"{st}_{kind}"] = round(100 * e[0] / e[1], 1) if e else None
    for kind in ("raw", "norm"):
        es = [v for (st, k), v in per.items() if k == kind]
        row[f"all_{kind}"] = round(100 * sum(e[0] for e in es) / max(1, sum(e[1] for e in es)), 1)
    return row


if __name__ == "__main__":
    for a in sys.argv[1:]:
        for p in sorted(glob.glob(f"{a}/**/scale_*.json", recursive=True)):
            print(json.dumps(score(p), ensure_ascii=False))
