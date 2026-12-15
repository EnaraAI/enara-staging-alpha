# Fix 1 on the dev 50: CV over the candidates, nested CV, then refit the winners on all 50 and write frozen_fix.json.
# Usage: LE_DATA=<data dir> python tune_dev.py r3_probs.jsonl v3b_results3.json out_dir
import json, os, sys, time
import numpy as np
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import dev, calib as K

r3p, v3p, out = sys.argv[1:4]
os.makedirs(out, exist_ok=True)
rows = dev.load_dev(r3p, v3p)
P = np.array([[r['r3'][t]['p'] for t in K.TRAITS] for r in rows], float)
w = np.array([r['w'] for r in rows], float)
res = {'n': len(rows), 'ids': [r['id'] for r in rows], 'traits': {}, 'frozen': {}}
for ti, t in enumerate(K.TRAITS):
    y = np.array([r['y'][t] for r in rows])
    v = np.array([-1 if r['v3b'][t] is None else r['v3b'][t] for r in rows]); m = v >= 0
    raw = P[:, ti].argmax(1)
    t0 = time.time()
    cv = {c: K.cv_qwk(c, P, w, y, ti, 40) for c in K.CANDS}
    best = max(K.CANDS, key=lambda c: (cv[c][0], -K.CANDS.index(c)))
    nm, ns, picks = K.nested_cv(P, w, y, ti)
    st = K.fit(best, P, w, y, ti)
    lv = K.apply(st, P, w, ti)
    res['frozen'][t] = st
    res['traits'][t] = {'cv': cv, 'best': best, 'nested_cv': [nm, ns], 'nested_picks': picks, 'v3b_dev_qwk': float(K.qwk_many(y[m], v[m][None])[0]),
                        'r3_raw_dev_qwk': float(K.qwk_many(y, raw[None])[0]), 'fix_in_sample_qwk': float(K.qwk_many(y, lv[None])[0]),
                        'human_shares': np.bincount(y, minlength=3).tolist(), 'fix_shares_in_sample': np.bincount(lv, minlength=3).tolist()}
    print(f'{t:17s} best={best:15s} cv={cv[best][0]:.3f} nested={nm:.3f}±{ns:.3f} v3b={res["traits"][t]["v3b_dev_qwk"]:.3f} raw={res["traits"][t]["r3_raw_dev_qwk"]:.3f} '
          f'in-sample={res["traits"][t]["fix_in_sample_qwk"]:.3f} shares={res["traits"][t]["fix_shares_in_sample"]} hum={res["traits"][t]["human_shares"]} ({time.time()-t0:.0f}s)', flush=True)
    print('   cv all:', {c: round(x[0], 3) for c, x in cv.items()}, 'picks:', picks, flush=True)
json.dump(res, open(os.path.join(out, 'tune_dev.json'), 'w'), indent=1)
json.dump({'version': 'qaes-fix1', 'rule': 'per trait: score from r3 probs (base), minus slope*log(words), then cuts -> levels 0/1/2', 'traits': res['frozen']},
          open(os.path.join(out, 'frozen_fix.json'), 'w'), indent=1)
