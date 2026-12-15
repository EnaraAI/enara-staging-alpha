# Spread fix shared code: r3 expected score per trait from its per-level probabilities (GPU job 3), on the LAILA-200 re-check essays.
import json, os, sys
import numpy as np
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import common as C

LAMBDA = 0.5   # objective = QWK - LAMBDA * sum over levels |predicted share - human share| (fixed before tuning)
GRID = np.round(np.arange(0.05, 1.96, 0.025), 3)
MID = lambda w: 150 <= w <= 250   # the 66 test essays (whitespace word count)


def load(r3_path):
    L = {r['id']: r for r in C.load_laila() if r['heldout']}
    E, RAW = {}, {}
    for l in open(r3_path):
        d = json.loads(l)
        if not d['id'].startswith('laila_test:'): continue
        i = d['id'].split(':', 1)[1]; E[i] = {}; RAW[i] = {}
        for c in d['criteria']:
            p = c.get('probs'); v = c['level_index']
            if v is None and p: v = int(np.argmax(p))
            RAW[i][c['id']] = v
            E[i][c['id']] = float(np.dot(p, [0, 1, 2])) if p else float(v)   # no probabilities: the generated level itself
    assert set(L) == set(E) and len(L) == 200
    words = {i: len(L[i]['text'].split()) for i in L}
    return L, E, RAW, words


def share_gap(pred, human):
    return float(np.abs(np.bincount(pred, minlength=3) / len(pred) - np.bincount(human, minlength=3) / len(human)).sum())


def objective(pred, human):
    return C.qwk(human, pred) - LAMBDA * share_gap(pred, human)
