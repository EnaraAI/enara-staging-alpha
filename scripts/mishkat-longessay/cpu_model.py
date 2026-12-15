# The CPU model and the three checks, fitted on calibration data only (LAILA outside its 200 test essays, >= 200 words, plus the
# corrupted essays). QAES is never used here. Writes the fitted settings and every essay's CPU score and check flags.
#   CPU model: one LightGBM regressor per trait on the features (features.py); target = the mean of the two raters' 0-2 levels (real
#     essays) or the known level (corrupted essays). 5-fold GroupKFold by source essay gives out-of-fold scores on the calibration essays;
#     the cut points (0-2 score -> level) and the spread of the probability model are tuned on those out-of-fold scores of REAL essays.
#   Off-topic check: margin = similarity(essay, its prompt) - similarity(essay, the closest other prompt in a fixed bank of public prompts);
#     threshold = the lowest margin that keeps false alarms <= 1% on real calibration essays humans gave task completion >= 1.
#   Copy check: share of the essay's 5-word runs found in the prompt >= a threshold with <= 0.5% false alarms on real calibration essays;
#     or >= 2 web-page markers (fixed); or a near-duplicate (>= 50% shared 8-word runs) of another submission or of a LAILA essay.
#   Length check: words / required words < rho -> that trait at most 1, for task completion and organisation; rho per trait = the largest
#     value in 0.20..0.80 where humans gave level 2 to at most 10% of the LAILA essays (outside the test) below it; no cap if none.
# Usage: python cpu_model.py FEATURES.jsonl CORRUPTED.json OUT_DIR
import json, os, sys, collections
import numpy as np
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import common as C
import features as F
import lightgbm as lgb
from sklearn.model_selection import GroupKFold

feat_path, corr_path, out_dir = sys.argv[1:4]
os.makedirs(out_dir, exist_ok=True)
FE = {}
for l in open(feat_path):
    d = json.loads(l); FE[d['id']] = d['feat']
laila = C.load_laila(); qaes = C.load_qaes(); corr = json.load(open(corr_path))
calib = [r for r in laila if not r['heldout'] and len(r['text'].split()) >= 200 and f"calib:{r['id']}" in FE]
ltest = [r for r in laila if r['heldout'] and f"laila_test:{r['id']}" in FE]
corr = [c for c in corr if f"corrupt:{c['id']}" in FE]
qa = [q for q in qaes if f"qaes:{q['id']}" in FE]
print(f'calib {len(calib)}, corrupted {len(corr)}, laila_test {len(ltest)}, qaes {len(qa)}')
EXCLUDE = {'req_words', 'n_chars'}
NAMES = sorted(k for k in FE[f"calib:{calib[0]['id']}"] if k not in EXCLUDE)
X = lambda key: np.array([np.nan if FE[key].get(k) is None else FE[key][k] for k in NAMES], float)


def target(r, t):
    h = [v for v in r.get('h2', {}).get(t, []) if v is not None]
    return float(np.mean(h)) if len(h) == 2 else float(r['y'][t])


train = [(f"calib:{r['id']}", r, r['id'], 'real') for r in calib] + [(f"corrupt:{c['id']}", c, c['source_id'], 'corrupt') for c in corr]
Xtr = np.stack([X(k) for k, *_ in train]); groups = np.array([g for _, _, g, _ in train]); kind = np.array([k for *_, k in train])
real = kind == 'real'
PARAMS = dict(n_estimators=400, learning_rate=0.03, num_leaves=15, min_child_samples=25, subsample=0.8, subsample_freq=1, colsample_bytree=0.8,
              reg_lambda=1.0, random_state=C.SEED, verbose=-1, n_jobs=4)
settings = {'features': NAMES, 'params': PARAMS, 'traits': {}}
pred = collections.defaultdict(dict)   # essay key -> trait -> cpu score
for t in C.TRAITS:
    y = np.array([target(r, t) for _, r, _, _ in train])
    oof = np.zeros(len(y))
    for f_tr, f_va in GroupKFold(n_splits=5).split(Xtr, y, groups):
        m = lgb.LGBMRegressor(**PARAMS).fit(Xtr[f_tr], y[f_tr]); oof[f_va] = m.predict(Xtr[f_va])
    m = lgb.LGBMRegressor(**PARAMS).fit(Xtr, y)
    yl = np.array([r['y'][t] for _, r, _, _ in train])
    cuts, q = C.tune_cuts(np.clip(oof[real], 0, 2), yl[real])
    # ordinal probabilities: P(level k) = Normal(score, sigma) mass between the cuts; sigma minimises log loss on real OOF
    from scipy.stats import norm as N
    def probs(s, sig):
        s = np.clip(np.asarray(s, float), 0, 2)
        a = N.cdf((cuts[0] - s) / sig); b = N.cdf((cuts[1] - s) / sig)
        return np.clip(np.stack([a, b - a, 1 - b], -1), 1e-6, 1)
    best = min(np.arange(0.05, 1.01, 0.01), key=lambda sg: -np.mean(np.log(probs(oof[real], sg)[np.arange(real.sum()), yl[real]])))
    imp = sorted(zip(NAMES, m.booster_.feature_importance('gain')), key=lambda x: -x[1])[:10]
    lv = C.levels_from_score(np.clip(oof, 0, 2), cuts)
    by_kind = {}
    for c in corr:
        if t in c['damaged']:
            i = [k for k, *_ in train].index(f"corrupt:{c['id']}"); by_kind.setdefault(c['kind'], []).append((int(lv[i]), c['y'][t]))
    settings['traits'][t] = {'cuts': cuts, 'sigma': float(best), 'oof_qwk_real': q, 'oof_qwk_real_all_lengths': None,
                             'top_features': [(a, round(float(b), 1)) for a, b in imp],
                             'corrupted_oof_level_eq_known': {k: round(float(np.mean([a == b for a, b in v])), 3) for k, v in by_kind.items()},
                             'corrupted_oof_level_le_known': {k: round(float(np.mean([a <= b for a, b in v])), 3) for k, v in by_kind.items()}}
    for (k, *_), s in zip(train, oof): pred[k][t] = float(s)
    for r in ltest: pred[f"laila_test:{r['id']}"][t] = float(m.predict(X(f"laila_test:{r['id']}")[None])[0])
    for q_ in qa: pred[f"qaes:{q_['id']}"][t] = float(m.predict(X(f"qaes:{q_['id']}")[None])[0])
    print(f"{t:17s} cuts {cuts} sigma {best:.2f} OOF QWK(real calib) {q:.3f} | damaged-kind level==known {settings['traits'][t]['corrupted_oof_level_eq_known']}")

# ---- checks, thresholds from calibration ----
tc = lambda r: r['y']['task_completion']
neg = [f"calib:{r['id']}" for r in calib if tc(r) >= 1]
marg = np.array([FE[k]['sim_margin'] for k in neg])
tau_off = float(np.quantile(marg, 0.01))
off_pos = [f"corrupt:{c['id']}" for c in corr if c['kind'] == 'offtopic_all']
copy_neg = np.array([FE[f"calib:{r['id']}"]['prompt_copy_5g'] for r in calib])
tau_copy = max(0.10, float(np.quantile(copy_neg, 0.995)))
cp_pos = [f"corrupt:{c['id']}" for c in corr if c['kind'] == 'prompt_copy']
web_fp = float(np.mean([FE[f"calib:{r['id']}"]['web_markers'] >= 2 for r in calib]))
allL = [r for r in laila if not r['heldout']]
reqw = lambda r: F.required_words(r['prompt'])
rho = {}
for t in ('task_completion', 'organisation'):   # per trait: the largest rho in 0.20..0.80 with <= 10% top level below it (None: no cap)
    rho[t] = None
    for cand in np.round(np.arange(0.20, 0.801, 0.05), 2):
        below = [r for r in allL if reqw(r) and len(F.words(r['text'])) / reqw(r) < cand]
        if len(below) >= 30 and np.mean([r['y'][t] == 2 for r in below]) <= 0.10: rho[t] = float(cand)
def below_stats(t):
    if rho[t] is None: return None
    b = [r for r in allL if reqw(r) and len(F.words(r['text'])) / reqw(r) < rho[t]]
    return {'n_below': len(b), 'top_share_below': float(np.mean([r['y'][t] == 2 for r in b]))}
settings['checks'] = {
    'offtopic': {'tau_margin': tau_off, 'false_alarm_calib_task_ge1': float(np.mean(marg < tau_off)),
                 'catch_rate_offtopic_all': float(np.mean([FE[k]['sim_margin'] < tau_off for k in off_pos])),
                 'catch_rate_offtopic_para': float(np.mean([FE[f"corrupt:{c['id']}"]['sim_margin'] < tau_off for c in corr if c['kind'] == 'offtopic_para'])),
                 'calib_task0_caught': float(np.mean([FE[f"calib:{r['id']}"]['sim_margin'] < tau_off for r in calib if tc(r) == 0]))},
    'copy': {'tau_prompt_5g': tau_copy, 'web_markers_min': 2, 'web_false_alarm_calib': web_fp, 'near_dup_8g': 0.5,
             'false_alarm_calib': float(np.mean(copy_neg >= tau_copy)), 'catch_rate_prompt_copy': float(np.mean([FE[k]['prompt_copy_5g'] >= tau_copy for k in cp_pos]))},
    'length': {'rho': rho, 'stats': {t: below_stats(t) for t in rho},
               'top_share_by_ratio': {t: {str(c): float(np.mean([r['y'][t] == 2 for r in allL if reqw(r) and len(F.words(r['text'])) / reqw(r) < c] or [np.nan]))
                                          for c in (0.3, 0.4, 0.5, 0.6, 0.7)} for t in rho}}}
print(json.dumps(settings['checks'], indent=1))
json.dump(settings, open(os.path.join(out_dir, 'cpu_settings.json'), 'w'), indent=1)
json.dump(pred, open(os.path.join(out_dir, 'cpu_scores.json'), 'w'))
