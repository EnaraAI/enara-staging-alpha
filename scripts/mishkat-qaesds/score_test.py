# The one-time test (PLAN_QAES_DS.md): the 145 held-back QAES essays. r3 as today (top level of job-3 probabilities), the frozen fix 1,
# and v3b (one run). Usage: LE_DATA=<data dir> python score_test.py r3_probs.jsonl frozen_fix.json v3b_test_results.json out.json
import json, os, sys
import numpy as np
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, os.path.join(os.path.dirname(os.path.abspath(__file__)), '..', 'mishkat-longessay'))
import common as C, calib as K, dev

r3p, fixp, v3p, outp = sys.argv[1:5]
DRY = os.environ.get('DRY_DEV') == '1'   # code check on the dev 50 with run 3b's v3b marks; never the test
Q = [q for q in C.load_qaes() if q['in50'] == DRY]
ids = [q['id'] for q in Q]
N = 50 if DRY else 145
assert len(Q) == N and (DRY or not set(ids) & set(str(x) for x in C.SAMPLES['qaes50']['ids']))
R = dev.r3_probs(r3p, 'qaes', set(ids))
assert len(R) == N, len(R)
FIX = json.load(open(fixp))['traits']
VR = json.load(open(v3p)); V = {str(r['id']): r for r in VR['results']}
assert set(V) <= set(ids)
P = np.array([[R[i][t]['p'] for t in K.TRAITS] for i in ids], float)
w = np.array([dev.words(q['text']) for q in Q], float)
vok = np.array([i in V and V[i].get('status') == 'ok' for i in ids])
B = 2000


def q(a, b): return float(K.qwk_many(np.asarray(a, int), np.asarray(b, int)[None])[0])


def ci_sub(fn, sub):
    r = np.random.default_rng(C.SEED + 7); v = []
    for _ in range(B):
        b = sub[r.integers(0, len(sub), len(sub))]; v.append(fn(b))
    return [float(np.percentile(v, 2.5)), float(np.percentile(v, 97.5))]


shares = lambda x: [round(100 * float(np.mean(np.asarray(x) == k)), 1) for k in range(3)]
out = {'n_test': len(ids), 'v3b_reached': int(vok.sum()), 'v3b_summary': VR.get('summary'), 'traits': {}}
allidx = np.arange(len(ids)); com = np.where(vok)[0]
for ti, t in enumerate(K.TRAITS):
    y = np.array([q_['y'][t] for q_ in Q]); h1 = np.array([q_['h2'][t][0] for q_ in Q]); h2 = np.array([q_['h2'][t][1] for q_ in Q])
    raw = P[:, ti].argmax(1); fx = K.apply(FIX[t], P, w, ti)
    v = np.array([int(V[i]['points'][t] + 0.5) if vok[k] and V[i]['points'].get(t) is not None else -1 for k, i in enumerate(ids)])
    c = com[v[com] >= 0]
    res = {'n_common': int(len(c)),
           'humans_r1_r2': {'qwk': q(h1, h2), 'ci': ci_sub(lambda b: q(h1[b], h2[b]), allidx)},
           'shares': {'humans': shares(y), 'r3_raw': shares(raw), 'fix': shares(fx), 'v3b': shares(v[c]), 'humans_on_common': shares(y[c])}}
    for name, pred in (('r3_raw', raw), ('fix', fx)):
        res[name + '_all145'] = {'qwk': q(y, pred), 'ci': ci_sub(lambda b: q(y[b], pred[b]), allidx), 'exact': float(np.mean(y == pred))}
    for name, pred in (('r3_raw', raw), ('fix', fx), ('v3b', v)):
        res[name] = {'qwk': q(y[c], pred[c]), 'ci': ci_sub(lambda b: q(y[b], pred[b]), c), 'exact': float(np.mean(y[c] == pred[c]))}
    for name, pred in (('fix', fx), ('r3_raw', raw)):
        d = res[name]['qwk'] - res['v3b']['qwk']
        res[f'{name}_minus_v3b'] = {'diff': d, 'ci': ci_sub(lambda b: q(y[b], pred[b]) - q(y[b], v[b]), c)}
    out['traits'][t] = res
    print(f"{t:17s} n={len(c)} r3={res['r3_raw']['qwk']:.2f} {np.round(res['r3_raw']['ci'], 2)} fix={res['fix']['qwk']:.2f} {np.round(res['fix']['ci'], 2)} "
          f"v3b={res['v3b']['qwk']:.2f} {np.round(res['v3b']['ci'], 2)} fix-v3b={res['fix_minus_v3b']['diff']:+.2f} {np.round(res['fix_minus_v3b']['ci'], 2)} "
          f"hh={res['humans_r1_r2']['qwk']:.2f} shares h/r3/fix/v3b {res['shares']['humans']} {res['shares']['r3_raw']} {res['shares']['fix']} {res['shares']['v3b']}")
json.dump(out, open(outp, 'w'), indent=1)
