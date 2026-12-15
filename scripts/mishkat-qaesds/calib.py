# Fix 1 (PLAN_QAES_DS.md): per-trait score from r3's level probabilities -> two cut points. Tuned on the dev 50 only.
import numpy as np

TRAITS = ['task_completion', 'grammar_accuracy', 'vocabulary_range', 'organisation', 'mechanics']
EPS = 1e-9
CANDS = [f'{b}{"_len" if l else ""}' for l in (0, 1) for b in ('own_logit', 'own_exp', 'mean_logit', 'half')]


def logit2(p):
    p = np.asarray(p, float)
    return np.log(p[..., 2] + EPS) - np.log(p[..., 0] + p[..., 1] + EPS)


def base_scores(P):
    """P: array (n, 5 traits, 3) -> dict base -> (n, 5)."""
    L = logit2(P)
    M = L.mean(1, keepdims=True).repeat(P.shape[1], 1)
    return {'own_logit': L, 'own_exp': P[..., 1] + 2 * P[..., 2], 'mean_logit': M, 'half': 0.5 * L + 0.5 * M}


def qwk_many(y, L, k=3):
    """y: (n,), L: (m, n) predicted levels -> (m,) QWK."""
    Y = np.eye(k)[y]                       # n,k
    Lh = np.eye(k)[L]                      # m,n,k
    O = np.einsum('ni,mnj->mij', Y, Lh)    # m,k,k
    n = len(y)
    W = np.array([[(i - j) ** 2 for j in range(k)] for i in range(k)], float) / (k - 1) ** 2
    E = np.einsum('mi,mj->mij', O.sum(2), O.sum(1)) / n
    num = (W * O).sum((1, 2)); den = (W * E).sum((1, 2))
    return np.where(den > 0, 1 - num / np.where(den > 0, den, 1), 0.0)


def tune_cuts(s, y):
    """Amendment 1 (9:54 PM Cairo, dev nested CV only): cut points that reproduce the training human level shares (counts rounded).
    More stable than max-QWK cuts on 40 essays (nested CV 0.24-0.42 against 0.12-0.39 on the 5 traits)."""
    n = len(s); ss = np.sort(s); h = np.bincount(y, minlength=3)
    k0 = int(round(h[0] / n * n)); k1 = int(round((h[0] + h[1]) / n * n))
    cut = lambda k: -np.inf if k <= 0 else (np.inf if k >= n else float((ss[k - 1] + ss[k]) / 2))
    c0, c1 = cut(k0), cut(k1)
    L = (s >= c0).astype(int) + (s >= c1).astype(int)
    return c0, c1, float(qwk_many(y, L[None])[0])


def tune_cuts_maxqwk(s, y):
    u = np.unique(s)
    grid = np.concatenate([[-np.inf], (u[1:] + u[:-1]) / 2, [np.inf]])
    i, j = np.triu_indices(len(grid))
    c0, c1 = grid[i], grid[j]
    L = (s[None, :] >= c0[:, None]).astype(int) + (s[None, :] >= c1[:, None]).astype(int)
    q = qwk_many(y, L)
    hs = np.bincount(y, minlength=3) / len(y)
    ps = np.stack([(L == k).mean(1) for k in range(3)], 1)
    gap = np.abs(ps - hs).sum(1)
    best = np.lexsort((gap, -q))[0]        # max QWK, then smallest share gap
    return float(c0[best]), float(c1[best]), float(q[best])


def fit(cand, P, w, y, t):
    """Fit one candidate for trait index t on training data. Returns settings dict."""
    base = cand.replace('_len', '')
    s = base_scores(P)[base][:, t]
    slope = 0.0
    if cand.endswith('_len'):
        lw = np.log(w); slope = float(np.polyfit(lw, s, 1)[0])
        s = s - slope * lw
    c0, c1, q = tune_cuts(s, y)
    return {'cand': cand, 'base': base, 'slope': slope, 'cuts': [c0, c1], 'train_qwk': q}


def apply(st, P, w, t):
    s = base_scores(P)[st['base']][:, t] - st['slope'] * np.log(w)
    c0, c1 = st['cuts']
    return (s >= c0).astype(int) + (s >= c1).astype(int)


def strat_folds(y, k, rng):
    f = np.empty(len(y), int)
    for c in np.unique(y):
        idx = np.where(y == c)[0]; rng.shuffle(idx)
        start = rng.integers(k)
        f[idx] = (np.arange(len(idx)) + start) % k
    return f


def cv_qwk(cand, P, w, y, t, reps, k=5, seed=20261215):
    rng = np.random.default_rng(seed); out = []
    for _ in range(reps):
        f = strat_folds(y, k, rng); pred = np.empty(len(y), int)
        for i in range(k):
            tr, te = f != i, f == i
            pred[te] = apply(fit(cand, P[tr], w[tr], y[tr], t), P[te], w[te], t)
        out.append(qwk_many(y, pred[None])[0])
    return float(np.mean(out)), float(np.std(out))


def choose(P, w, y, t, reps, seed=20261215):
    sc = {c: cv_qwk(c, P, w, y, t, reps, seed=seed)[0] for c in CANDS}
    return max(CANDS, key=lambda c: (sc[c], -CANDS.index(c))), sc


def nested_cv(P, w, y, t, outer_reps=20, inner_reps=5, k=5, seed=20261215):
    rng = np.random.default_rng(seed + 1); out = []; picks = {}
    for r in range(outer_reps):
        f = strat_folds(y, k, rng); pred = np.empty(len(y), int)
        for i in range(k):
            tr, te = f != i, f == i
            c, _ = choose(P[tr], w[tr], y[tr], t, inner_reps, seed=seed + 100 * r + i)
            picks[c] = picks.get(c, 0) + 1
            pred[te] = apply(fit(c, P[tr], w[tr], y[tr], t), P[te], w[te], t)
        out.append(qwk_many(y, pred[None])[0])
    return float(np.mean(out)), float(np.std(out)), picks
