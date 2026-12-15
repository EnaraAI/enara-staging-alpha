# Stage 1b shared code: QAES-adapted recalibration and stacking. The 145 unlocked QAES essays are the only QAES rows used for fitting;
# the QAES 50 (samples.json) is the test and is never passed to fit().
import json, os, sys
import numpy as np
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import common as C
from scipy.stats import norm
from sklearn.isotonic import IsotonicRegression
from sklearn.linear_model import Ridge
from sklearn.model_selection import KFold
import lightgbm as lgb

EXCLUDE = {'req_words', 'n_chars'}


def load_inputs(feat_path, cpu_dir, r3_path, v2_path):
    FE = {}
    for l in open(feat_path):
        d = json.loads(l); FE[d['id']] = d['feat']
    R3 = {}
    for l in open(r3_path):
        d = json.loads(l)
        crit = {}
        for c in d['criteria']:
            p = c.get('probs')
            crit[c['id']] = np.array(p, float) if p else None
        R3[d['id']] = crit
    CPU = json.load(open(os.path.join(cpu_dir, 'cpu_scores.json')))
    V2 = json.load(open(v2_path))
    PARA = {}
    for l in open(os.path.join(os.path.dirname(v2_path), 'para_sims.jsonl')):
        d = json.loads(l); PARA[d['id']] = d
    return FE, R3, CPU, V2, PARA


def feature_names(FE, key):
    return sorted(k for k in FE[key] if k not in EXCLUDE)


def row_features(key, FE, R3, CPU, PARA, V2, names, groups):
    """Feature vector for one essay. groups: subset of {'r3own:<trait>', 'r3all', 'cpu', 'chk'}."""
    out = []
    for g in groups:
        if g.startswith('r3own:') or g == 'r3all':
            ts = [g.split(':')[1]] if g.startswith('r3own:') else C.TRAITS
            for t in ts:
                p = R3.get(key, {}).get(t)
                if p is None: out += [np.nan] * 4
                else:
                    lp = np.log(np.clip(p, 1e-6, 1)); out += list(lp) + [float(p @ [0, 1, 2])]
        elif g == 'cpu':
            f = FE[key]; out += [np.nan if f.get(k) is None else float(f[k]) for k in names]
            c = CPU.get(key, {}); out += [float(c.get(t, np.nan)) if isinstance(c, dict) else np.nan for t in C.TRAITS]
        elif g == 'chk':
            f = FE[key]; p = PARA.get(key, {})
            web2 = V2['flags'][key]['web_v2'] if key in V2['flags'] else web_v2_count(key, V2)
            out += [f['sim_margin'] if f.get('sim_margin') is not None else np.nan, f['prompt_copy_5g'], f['web_markers'],
                    p.get('para_off_share', np.nan), p.get('para_margin_mean', np.nan), p.get('para_margin_min', np.nan), web2]
    return np.array(out, float)


_WEB = {}   # essay key -> text, for essays checks_v2.json holds no flag for (calibration rows)


def web_v2_count(key, V2):
    import features as F
    t = F.norm(_WEB[key]).lower()
    return sum(k in t for k in V2['copy_v2']['markers'])


def ordinal_probs(s, cuts, sig):
    s = np.asarray(s, float)
    a = norm.cdf((cuts[0] - s) / sig); b = norm.cdf((cuts[1] - s) / sig)
    return np.clip(np.stack([a, b - a, 1 - b], -1), 1e-6, 1)


def fit_sigma(score, y, cuts):
    y = np.asarray(y, int)
    grid = np.arange(0.03, 2.01, 0.01)
    return float(min(grid, key=lambda sg: -np.mean(np.log(ordinal_probs(score, cuts, sg)[np.arange(len(y)), y]))))


class Model:
    """kind: 'cuts_E' (r3 expected score + cuts), 'iso_E' (isotonic E->raw + cuts), 'ridge', 'lgbm'.
    Target = the human raw score (0-5; task 0-2). Cuts and the spread of the ordinal probabilities are tuned on inner 5-fold
    out-of-fold predictions of the training rows (QAES rows only when extra LAILA rows are mixed in)."""

    def __init__(self, kind, alpha=10.0, seed=C.SEED, scale_max=5.0):
        self.kind, self.alpha, self.seed, self.smax = kind, alpha, seed, scale_max

    def _fit_core(self, X, y, w):
        if self.kind == 'cuts_E': return None
        if self.kind == 'iso_E':
            return IsotonicRegression(out_of_bounds='clip').fit(X[:, 0], y, sample_weight=w)
        self.mu = np.nanmean(X, 0); self.mu = np.where(np.isnan(self.mu), 0, self.mu)
        Xi = np.where(np.isnan(X), self.mu, X); self.sd = Xi.std(0) + 1e-9
        Z = (Xi - self.mu) / self.sd
        if self.kind == 'ridge': return Ridge(alpha=self.alpha).fit(Z, y, sample_weight=w)
        if self.kind == 'lgbm':
            return lgb.LGBMRegressor(n_estimators=200, learning_rate=0.03, num_leaves=4, min_child_samples=10, subsample=0.8, subsample_freq=1,
                                     colsample_bytree=0.5, reg_lambda=5.0, random_state=self.seed, verbose=-1, n_jobs=4).fit(Z, y, sample_weight=w)

    def _pred_core(self, m, X):
        if self.kind == 'cuts_E': return X[:, 0]
        if self.kind == 'iso_E': return m.predict(X[:, 0])
        Z = (np.where(np.isnan(X), self.mu, X) - self.mu) / self.sd
        return m.predict(Z)

    def _copy(self):
        return Model(self.kind, self.alpha, self.seed, self.smax)

    def fit(self, X, y_raw, y_lvl, w=None, is_q=None):
        """X rows; y_raw human raw score; y_lvl human 0-2 level; is_q marks QAES rows (cuts are tuned on these only)."""
        n = len(y_raw); w = np.ones(n) if w is None else w; is_q = np.ones(n, bool) if is_q is None else is_q
        if self.kind == 'cuts_E': oof = X[:, 0].copy()
        else:
            oof = np.zeros(n)
            for tr, va in KFold(5, shuffle=True, random_state=self.seed).split(X):
                sub = self._copy(); m = sub._fit_core(X[tr], y_raw[tr], w[tr]); oof[va] = sub._pred_core(m, X[va])
        self.m = self._fit_core(X, y_raw, w)
        lo, hi = float(np.nanmin(oof[is_q])), float(np.nanmax(oof[is_q]))
        grid = np.unique(np.round(np.quantile(oof[is_q], np.linspace(0.01, 0.99, 99)), 4))
        self.cuts, _ = C.tune_cuts(oof[is_q], y_lvl[is_q], grid=grid)
        self.sigma = fit_sigma(oof[is_q], y_lvl[is_q], self.cuts)
        return self

    def predict(self, X):
        s = self._pred_core(self.m, X)
        P = ordinal_probs(s, self.cuts, self.sigma)
        return C.levels_from_score(s, self.cuts), P, s
