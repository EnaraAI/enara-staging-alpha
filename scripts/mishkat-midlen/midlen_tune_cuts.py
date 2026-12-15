# Mid-length round: cut points on the chosen adapter's expected score, tuned on the 134 LAILA-200 essays OUTSIDE 150-250 words only
# (spread_common's objective and grid, lambda 0.5). The 66 mid-length essays are dropped by word count before any label or output is read.
# Usage: LE_DATA=DIR python midlen_tune_cuts.py EVAL.jsonl ADAPTER OUT_CUTS.json
import json, os, sys
import numpy as np
H = os.path.dirname(os.path.abspath(__file__)); sys.path.insert(0, H); sys.path.insert(0, os.path.join(H, '..', 'mishkat-longessay'))
import common as C
import spread_common as S
import midlen_common as M

ev, adapter, out = sys.argv[1:4]
E, meta = M.load_eval(ev)
L = {r['id']: r for r in C.load_laila() if r['heldout']}
ids = sorted(i for i in L if not S.MID(len(L[i]['text'].split())))
assert len(ids) == 134
rows = E[adapter]['laila_test']
res = {'adapter': adapter, 'lambda': S.LAMBDA, 'tuned_on': 'LAILA-200 essays outside 150-250 words (n = 134)', 'traits': {}}
for t in C.TRAITS:
    h = np.array([L[i]['y'][t] for i in ids]); e = np.array([M.expected(rows[f'laila_test:{i}'][t]) for i in ids])
    best = None
    for a, c0 in enumerate(S.GRID):
        for c1 in S.GRID[a + 1:]:
            p = C.levels_from_score(e, (c0, c1)); key = (round(S.objective(p, h), 6), -abs(c0 - 0.5) - abs(c1 - 1.5))
            if best is None or key > best[0]: best = (key, (float(c0), float(c1)), p)
    res['traits'][t] = {'cuts': best[1], 'tune_qwk': C.qwk(h, best[2]), 'tune_share_gap': S.share_gap(best[2], h)}
    print(t, res['traits'][t])
json.dump(res, open(out, 'w'), indent=1)
