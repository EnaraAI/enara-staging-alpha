# Spread fix, step 1: tune two cut points per trait on r3's expected score, on the 134 LAILA-200 essays OUTSIDE 150-250 words only.
# Objective: QWK against the final human level minus LAMBDA x the level-share gap. The 66 mid-length essays are dropped before any label is read.
# Usage: python spread_tune.py R3_PROBS.jsonl OUT_CUTS.json
import json, os, sys
import numpy as np
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import common as C
import spread_common as S

L, E, RAW, words = S.load(sys.argv[1])
ids = sorted(i for i in L if not S.MID(words[i]))
assert len(ids) == 134
out = {'lambda': S.LAMBDA, 'tuned_on': 'LAILA-200 essays outside 150-250 words (n = 134)', 'ids_sha_n': len(ids), 'traits': {}}
for t in C.TRAITS:
    h = np.array([L[i]['y'][t] for i in ids]); e = np.array([E[i][t] for i in ids]); raw = np.array([RAW[i][t] for i in ids])
    best = None
    for a, c0 in enumerate(S.GRID):
        for c1 in S.GRID[a + 1:]:
            p = C.levels_from_score(e, (c0, c1)); o = S.objective(p, h)
            key = (round(o, 6), -abs(c0 - 0.5) - abs(c1 - 1.5))
            if best is None or key > best[0]: best = (key, (float(c0), float(c1)), p)
    _, cuts, p = best
    out['traits'][t] = {'cuts': cuts, 'tune_qwk': C.qwk(h, p), 'tune_share_gap': S.share_gap(p, h), 'tune_qwk_raw': C.qwk(h, raw), 'tune_share_gap_raw': S.share_gap(raw, h)}
    print(t, out['traits'][t])
json.dump(out, open(sys.argv[2], 'w'), indent=1)
