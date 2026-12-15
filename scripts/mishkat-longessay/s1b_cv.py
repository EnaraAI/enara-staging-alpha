# Stage 1b model choice: repeated 5-fold CV on the 145 unlocked QAES essays only (the QAES 50 is dropped at load and never seen here).
# Candidates per trait (target = human raw score, cuts tuned on inner out-of-fold predictions):
#   r3_raw      r3's argmax level (no fitting; reference)
#   cuts_E      r3 expected score of that trait + cuts
#   iso_E       isotonic map of the expected score + cuts
#   ridge_r3    ridge on r3's per-level log-probabilities and expected scores of all five traits
#   ridge_full  ridge on r3 (all traits) + CPU features + CPU scores + check scores (v1 and v2 as features)
#   lgbm_full   small LightGBM on the same
#   ridge_full+L  ridge_full trained on the 145 plus long LAILA calibration essays (weight 0.25, with an is_laila flag; cuts on QAES rows)
# Usage: python s1b_cv.py FEATURES CPU_DIR R3_PROBS CHECKS_V2 OUT.json
import json, os, sys, itertools
import numpy as np
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import common as C
import s1b_lib as L
from sklearn.model_selection import KFold

feat_path, cpu_dir, r3_path, v2_path, out_path = sys.argv[1:6]
FE, R3, CPU, V2, PARA = L.load_inputs(feat_path, cpu_dir, r3_path, v2_path)
Q = [q for q in C.load_qaes() if not q['in50']]
assert len(Q) == 145 and not any(q['in50'] for q in Q)
laila = [r for r in C.load_laila() if not r['heldout'] and f"calib:{r['id']}" in R3 and f"calib:{r['id']}" in FE]
for r in laila: L._WEB[f"calib:{r['id']}"] = r['text']
names = L.feature_names(FE, f"qaes:{Q[0]['id']}")
REPEATS = 5
RES = {}


def X_of(keys, groups, flag=None):
    M = np.stack([L.row_features(k, FE, R3, CPU, PARA, V2, names, groups) for k in keys])
    return M if flag is None else np.column_stack([M, flag])


qk = [f"qaes:{q['id']}" for q in Q]
lk = [f"calib:{r['id']}" for r in laila]
for t in C.TRAITS:
    smax = 2.0 if t == 'task_completion' else 5.0
    yr = np.array([q['raw'][t] for q in Q]); yl = np.array([q['y'][t] for q in Q])
    lyr = np.array([r['raw'][t] if t in r.get('raw', {}) else np.nan for r in laila]); lyl = np.array([r['y'][t] for r in laila])
    cands = {
        'cuts_E': (L.Model('cuts_E'), X_of(qk, [f'r3own:{t}'])[:, 3:4], None),
        'iso_E': (L.Model('iso_E'), X_of(qk, [f'r3own:{t}'])[:, 3:4], None),
    }
    for a in (3, 10, 30, 100):
        cands[f'ridge_r3_a{a}'] = (L.Model('ridge', a), X_of(qk, ['r3all']), None)
        cands[f'ridge_full_a{a}'] = (L.Model('ridge', a), X_of(qk, ['r3all', 'cpu', 'chk']), None)
    cands['lgbm_full'] = (L.Model('lgbm'), X_of(qk, ['r3all', 'cpu', 'chk']), None)
    okL = ~np.isnan(lyr)
    XL = X_of([k for k, o in zip(lk, okL) if o], ['r3all', 'cpu', 'chk'], flag=np.ones(okL.sum()))
    for a in (10, 30, 100):
        cands[f'ridge_full+L_a{a}'] = (L.Model('ridge', a), X_of(qk, ['r3all', 'cpu', 'chk'], flag=np.zeros(len(qk))), (XL, lyr[okL], lyl[okL]))
    RES[t] = {}
    r3raw = np.array([int(np.argmax(R3[k][t])) if R3[k][t] is not None else 2 for k in qk])
    RES[t]['r3_raw'] = {'qwk_mean': C.qwk(yl, r3raw), 'qwk_sd': 0.0, 'max_share': float(np.bincount(r3raw, minlength=3).max() / len(r3raw))}
    for name, (model, X, extra) in cands.items():
        qs, shares, eces = [], [], []
        for rep in range(REPEATS):
            pred = np.zeros(len(yl), int); conf = np.zeros(len(yl))
            for tr, va in KFold(5, shuffle=True, random_state=C.SEED + rep).split(X):
                m = L.Model(model.kind, model.alpha, seed=C.SEED + rep)
                if extra is None: m.fit(X[tr], yr[tr], yl[tr])
                else:
                    XL_, lyr_, lyl_ = extra
                    m.fit(np.vstack([X[tr], XL_]), np.concatenate([yr[tr], lyr_]), np.concatenate([yl[tr], lyl_]),
                          w=np.concatenate([np.ones(len(tr)), np.full(len(lyr_), 0.25)]), is_q=np.concatenate([np.ones(len(tr), bool), np.zeros(len(lyr_), bool)]))
                lv, P, _ = m.predict(X[va]); pred[va] = lv; conf[va] = P.max(1)
            qs.append(C.qwk(yl, pred)); shares.append(np.bincount(pred, minlength=3).max() / len(pred)); eces.append(C.ece(conf, pred == yl))
        RES[t][name] = {'qwk_mean': float(np.mean(qs)), 'qwk_sd': float(np.std(qs)), 'max_share': float(np.mean(shares)), 'ece': float(np.mean(eces))}
    best = max((k for k in RES[t] if k != 'r3_raw'), key=lambda k: RES[t][k]['qwk_mean'])
    print(f"{t:17s} human dist {np.bincount(yl, minlength=3)} | " + ' '.join(f"{k} {v['qwk_mean']:.3f}" for k, v in RES[t].items()) + f" | best {best}", flush=True)
json.dump(RES, open(out_path, 'w'), indent=1)
