# Mishkat short answers vs DeepSeek: shared scoring (PLAN_SA.md). Marks out of 5 from per-point P(1), the run-5 metric definitions.
import json, math, random
import numpy as np

VARS = ['v1', 'v2', 'v3', 'v4', 'v5']
GRID = [round(0.02 * i, 2) for i in range(1, 50)]
rnd = lambda v: int(math.floor(v + 0.5))


def load_points(path):
    """eval.jsonl from sa_ft.py -> {adapter: {(set, row): {variant: [P(1) per point or None]}}}, plus meta."""
    P, meta = {}, {}
    for l in open(path):
        d = json.loads(l)
        if 'rows' in d and d['group'].startswith('points'):
            A = P.setdefault(d['adapter'], {})
            for r in d['rows']:
                s, row, k, v = r['id'].split(':'); c = r['criteria'][0]
                p = c['probs'][1] if c['probs'] else None
                A.setdefault((s, int(row)), {}).setdefault(v, {})[int(k)] = p
        elif 'rows' not in d: meta.update({k: v for k, v in d.items()})
    return P, meta


def qwk(a, b, k=6):
    n = len(a); O = [[0] * k for _ in range(k)]
    for x, y in zip(a, b): O[x][y] += 1
    ha = [sum(O[i]) for i in range(k)]; hb = [sum(O[i][j] for i in range(k)) for j in range(k)]
    num = sum((i - j) ** 2 * O[i][j] for i in range(k) for j in range(k)); den = sum((i - j) ** 2 * ha[i] * hb[j] / n for i in range(k) for j in range(k))
    return 1 - num / den if den else float('nan')


def pearson(a, b):
    a, b = np.asarray(a, float), np.asarray(b, float)
    return float(np.corrcoef(a, b)[0, 1]) if a.std() and b.std() else float('nan')


def marks_from_p(A, items, variants, tau):
    """{row: (teacher, mark)} for answers where every chosen wording gave P(1) for every point; P(1) averaged over the wordings."""
    out = {}
    for it in items:
        d = A.get((it['set'], it['row']), {})
        ps = []
        for k in range(it['n']):
            xs = [d.get(v, {}).get(k) for v in variants]
            if any(x is None for x in xs): ps = None; break
            ps.append(sum(xs) / len(xs))
        if ps is None: continue
        out[it['row']] = (it['mark'], 5 * sum(p >= tau for p in ps) / it['n'])
    return out


def block(pairs, ci=False, seed=20261215):
    n = len(pairs)
    if n < 2: return {'n': n}
    T = [rnd(t) for t, _ in pairs]; M = [rnd(m) for _, m in pairs]
    part = [(t, m) for t, m in pairs if 2 <= t <= 3.5]
    b = {'n': n, 'qwk': qwk(T, M), 'pearson': pearson([t for t, _ in pairs], [m for _, m in pairs]), 'exact': sum(a == c for a, c in zip(T, M)) / n,
         'within1': sum(abs(a - c) <= 1 for a, c in zip(T, M)) / n, 'bias': sum(m - t for t, m in pairs) / n,
         'partial_n': len(part), 'partial_mid': sum(1.5 <= m <= 3.5 for _, m in part) / len(part) if part else None}
    if ci:
        r = random.Random(seed); v = []
        for _ in range(2000):
            idx = [r.randrange(n) for _ in range(n)]; q = qwk([T[i] for i in idx], [M[i] for i in idx])
            if q == q: v.append(q)
        v.sort(); b['qwk_ci95'] = [v[int(.025 * len(v))], v[int(.975 * len(v)) - 1]]
    return b


def paired_diff(rows, ma, mb, seed=20261215, reps=2000):
    """QWK(a) - QWK(b) on the same answers, 95% bootstrap CI. ma, mb: {row: (teacher, mark)}."""
    ids = sorted(set(ma) & set(mb) & set(rows)); n = len(ids)
    T = [rnd(ma[i][0]) for i in ids]; A = [rnd(ma[i][1]) for i in ids]; B = [rnd(mb[i][1]) for i in ids]
    d0 = qwk(T, A) - qwk(T, B); r = random.Random(seed); v = []
    for _ in range(reps):
        idx = [r.randrange(n) for _ in range(n)]; t = [T[i] for i in idx]
        x = qwk(t, [A[i] for i in idx]) - qwk(t, [B[i] for i in idx])
        if x == x: v.append(x)
    v.sort()
    return {'n': n, 'diff': d0, 'ci95': [v[int(.025 * len(v))], v[int(.975 * len(v)) - 1]], 'share_above_0': sum(x > 0 for x in v) / len(v)}


def choose(A, items):
    """Validation choices for one model: per-wording best cutoff, then K = 1..5 (top K wordings by their own best QWK) with a cutoff."""
    key = lambda b: (b['qwk'] if b['qwk'] == b['qwk'] else -9, b['pearson'] if b['pearson'] == b['pearson'] else -9)
    def best_tau(vs):
        best = None
        for t in GRID:
            b = block(list(marks_from_p(A, items, vs, t).values()))
            if b.get('n', 0) >= 2 and (best is None or key(b) > key(best[1])): best = (t, b)
        return best
    per = {v: best_tau([v]) for v in VARS}
    order = sorted(VARS, key=lambda v: key(per[v][1]), reverse=True)
    K = {}
    for k in range(1, 6):
        t, b = best_tau(order[:k]); K[k] = {'variants': order[:k], 'tau': t, 'val': b}
    k_sc = max(range(2, 6), key=lambda k: key(K[k]['val']))
    return {'perVariant': {v: {'tau': per[v][0], 'val': per[v][1]} for v in VARS}, 'order': order, 'K': K, 'cutoff': K[1], 'sc': {**K[k_sc], 'k': k_sc},
            'bestQwk': max(K[1]['val']['qwk'], K[k_sc]['val']['qwk'])}
