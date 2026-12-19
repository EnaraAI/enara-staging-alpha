# Handwriting test helpers: Arabic text normalisation and edit distances (CER/WER), and quadratic weighted kappa.
import re, unicodedata

DIAC = re.compile('[\u064B-\u0652\u0670\u0640]')
PUNCT = re.compile(r'[^\w\s]', re.UNICODE)


def raw(t: str) -> str:
    return re.sub(r'\s+', ' ', unicodedata.normalize('NFKC', t or '')).strip()


def norm(t: str) -> str:
    t = DIAC.sub('', raw(t))
    t = re.sub('[أإآٱ]', 'ا', t)
    t = PUNCT.sub(' ', t)
    return re.sub(r'\s+', ' ', t).strip()


def lev(a, b) -> int:
    if len(a) < len(b): a, b = b, a
    prev = list(range(len(b) + 1))
    for i, x in enumerate(a, 1):
        cur = [i]
        for j, y in enumerate(b, 1):
            cur.append(min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (x != y)))
        prev = cur
    return prev[-1]


def cer(ref: str, hyp: str) -> float:
    return lev(ref, hyp) / max(1, len(ref))


def wer(ref: str, hyp: str) -> float:
    r = ref.split()
    return lev(r, hyp.split()) / max(1, len(r))


def qwk(a, b, k: int) -> float:
    n = len(a)
    if n == 0: return float('nan')
    O = [[0] * k for _ in range(k)]
    for x, y in zip(a, b): O[x][y] += 1
    ha = [sum(O[i]) for i in range(k)]; hb = [sum(O[i][j] for i in range(k)) for j in range(k)]
    num = den = 0.0
    for i in range(k):
        for j in range(k):
            w = (i - j) ** 2 / (k - 1) ** 2
            num += w * O[i][j]; den += w * ha[i] * hb[j] / n
    return 1.0 if den == 0 else 1 - num / den
