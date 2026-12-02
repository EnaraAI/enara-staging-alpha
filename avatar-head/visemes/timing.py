"""Timing for our phonemes, taken from the TTS.

Piper (espeak-ng phonemes, run as its own process: GPL stays outside our code) returns per-phoneme sample counts.
espeak's Arabic phonemes differ from ours in places (gemination written as repeated letters, 'dʒ' split in two,
stress and length marks with their own duration, diphthongs as two vowels), so we
  1. turn its tokens into phoneme spans (merging marks into the phoneme they belong to),
  2. align our sequence to them with a small edit-distance alignment on articulatory classes,
  3. give each of our phonemes the time of its matched span(s); unmatched ones share their neighbour's time.
Without alignments (another TTS), `nominal` spreads typical Fusha durations over the audio length.
"""
from .g2p import Ph

MODIFIERS = {"ː", "̪", "ˤ", "ʲ", "ʰ", "̩", "ˠ"}
STRESS = {"ˈ", "ˌ"}
PAUSES = {",", ".", "?", "!", ";", ":", "،", "؟"}
SKIP = {"^", "$", "_"}
VOWELS = set("aeiouɑɐəɛɪʊæɔ")

CLASS = {
    "b": "lab", "m": "lab", "p": "lab", "f": "labdent", "v": "labdent", "w": "w", "j": "j",
    "θ": "dental", "ð": "dental", "ðˤ": "dental", "t": "alv", "d": "alv", "tˤ": "alv", "dˤ": "alv", "n": "nas",
    "l": "liq", "r": "liq", "s": "sib", "z": "sib", "sˤ": "sib", "ʃ": "post", "dʒ": "post", "ʒ": "post",
    "k": "vel", "g": "vel", "q": "vel", "x": "vel", "χ": "vel", "ɣ": "vel", "ʁ": "vel",
    "ħ": "phar", "ʕ": "phar", "ʔ": "glot", "h": "glot",
}


def _cls(sym):
    b = sym.rstrip("ː")
    if b and b[0] in VOWELS:
        return "V" + {"ɑ": "a", "ɐ": "a", "æ": "a", "e": "i", "ɪ": "i", "ɛ": "i", "o": "u", "ʊ": "u", "ɔ": "u"}.get(b[0], b[0])
    if b in ("_",):
        return "P"
    return CLASS.get(b, CLASS.get(b.rstrip("ˤ"), "other"))


def espeak_spans(alignment, sample_rate):
    """alignment: [(phoneme_str, num_samples)] from Piper -> [{'sym', 'cls', 't0', 't1', 'gem'}]."""
    t = 0.0
    spans = []
    carry = 0.0  # stress-mark time goes to the next phoneme
    for ph, n in alignment:
        d = float(n) / sample_rate
        if ph in SKIP:
            t += d
            continue
        if ph in STRESS:
            carry += d
            continue
        if ph in MODIFIERS or ph == " ":
            if spans:
                if ph == "ː":
                    if spans[-1]["cls"].startswith("V"):
                        spans[-1]["sym"] = spans[-1]["sym"].rstrip("ː") + "ː"
                    else:
                        spans[-1]["gem"] = True
                spans[-1]["t1"] += d
            t += d
            continue
        if ph in PAUSES:
            spans.append({"sym": "_", "cls": "P", "t0": t, "t1": t + d, "gem": False})
            t += d
            continue
        t0 = t - carry
        carry = 0.0
        t += d
        if spans:
            last = spans[-1]
            if last["sym"] == "d" and ph == "ʒ":  # dʒ comes as two tokens
                last["sym"], last["cls"], last["t1"] = "dʒ", "post", t
                continue
            if last["sym"] == ph and not last["cls"].startswith("V"):  # gemination as a repeated letter
                last["gem"], last["t1"] = True, t
                continue
        spans.append({"sym": ph, "cls": _cls(ph), "t0": t0, "t1": t, "gem": False})
    return spans, t


def _score(a, b):
    if a == b:
        return 3 if a != "other" else 1
    if a[0] == "V" and b[0] == "V":
        return 1
    if {a, b} <= {"alv", "nas", "liq", "dental", "sib"}:
        return 0
    if {a, b} <= {"vel", "phar", "glot"}:
        return 0
    return -2


def align(phs, alignment, sample_rate):
    """Sets t0/t1 on our phonemes in place and returns them."""
    spans, total = espeak_spans(alignment, sample_rate)
    A = [_cls(p.sym) if p.kind != "P" else "P" for p in phs]
    B = [s["cls"] for s in spans]
    n, m = len(A), len(B)
    gap = -1
    S = [[0] * (m + 1) for _ in range(n + 1)]
    bt = [[None] * (m + 1) for _ in range(n + 1)]
    for i in range(1, n + 1):
        S[i][0], bt[i][0] = i * gap, "up"
    for j in range(1, m + 1):
        S[0][j], bt[0][j] = j * gap, "left"
    for i in range(1, n + 1):
        for j in range(1, m + 1):
            c = [(S[i - 1][j - 1] + _score(A[i - 1], B[j - 1]), "diag"), (S[i - 1][j] + gap, "up"),
                 (S[i][j - 1] + gap, "left")]
            S[i][j], bt[i][j] = max(c)
    i, j = n, m
    match = [[] for _ in range(n)]
    pending = []  # espeak spans with no partner: merge them into the nearest matched neighbour on our side
    while i > 0 or j > 0:
        mv = bt[i][j]
        if mv == "diag":
            match[i - 1].append(j - 1)
            match[i - 1].extend(pending)
            pending = []
            i, j = i - 1, j - 1
        elif mv == "up":
            i -= 1
        else:
            pending.append(j - 1)
            j -= 1
    if pending:
        k = next((k for k in range(n) if match[k]), None)
        if k is not None:
            match[k].extend(pending)
    for k, p in enumerate(phs):
        if match[k]:
            p.t0 = min(spans[x]["t0"] for x in match[k])
            p.t1 = max(spans[x]["t1"] for x in match[k])
        else:
            p.t0 = p.t1 = None
    _fill(phs, total)
    return phs


def _fill(phs, total):
    """Unmatched phonemes share time with their matched neighbours; then make the timeline continuous."""
    n = len(phs)
    k = 0
    while k < n:
        if phs[k].t0 is not None:
            k += 1
            continue
        j = k
        while j < n and phs[j].t0 is None:
            j += 1
        left = phs[k - 1] if k > 0 else None
        right = phs[j] if j < n else None
        a = left.t0 + 0.5 * (left.t1 - left.t0) if left else 0.0
        b = right.t0 + 0.5 * (right.t1 - right.t0) if right else total
        if left:
            left.t1 = a
        if right:
            right.t0 = b
        step = (b - a) / (j - k)
        for q in range(k, j):
            phs[q].t0, phs[q].t1 = a + (q - k) * step, a + (q - k + 1) * step
        k = j
    for q in range(1, n):
        if phs[q].t0 < phs[q - 1].t1:
            phs[q].t0 = phs[q - 1].t1 = 0.5 * (phs[q].t0 + phs[q - 1].t1)
        elif phs[q].t0 > phs[q - 1].t1 and phs[q].kind != "P" and phs[q - 1].kind != "P":
            mid = 0.5 * (phs[q].t0 + phs[q - 1].t1)  # close tiny gaps inside connected speech
            phs[q - 1].t1, phs[q].t0 = mid, mid
        phs[q].t1 = max(phs[q].t1, phs[q].t0)


NOMINAL = {"C": 0.075, "V": 0.085, "VL": 0.17, "P": 0.25}


def nominal(phs, total=None, start=0.0):
    """Typical durations (geminates and long vowels about twice as long), optionally scaled to `total` s."""
    d = []
    for p in phs:
        if p.kind == "P":
            d.append(NOMINAL["P"])
        elif p.kind == "V":
            d.append(NOMINAL["VL"] if p.long else NOMINAL["V"])
        else:
            d.append(NOMINAL["C"] * (2.0 if p.gem else 1.0))
    s = sum(d)
    k = (total - start) / s if total else 1.0
    t = start
    for p, x in zip(phs, d):
        p.t0, p.t1 = t, t + x * k
        t = p.t1
    return phs
