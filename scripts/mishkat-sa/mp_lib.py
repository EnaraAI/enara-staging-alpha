# Many-point short answers (PLAN_MP.md): the candidate mark rules, shared by mp_choose.py (non-test only) and mp_report.py (test once).
# A rule applies only when the model answer has n >= MANY points; answers with fewer points keep r3 as today (v3, cutoff 0.52).
import bisect, json
import sa_lib as L

MANY = 5
B0 = {'name': 'B0 r3 as today', 'kind': 'cut', 'w': 'v3', 'tau': 0.52}


def load_all(*paths):
    """Merge r3's point P(1)s from several eval files: {(set, row): {wording: {k: P(1)}}}."""
    A = {}
    for p in paths:
        P, _ = L.load_points(p)
        for key, d in P.get('r3', {}).items():
            for v, ks in d.items(): A.setdefault(key, {}).setdefault(v, {}).update(ks)
    return A


def pvec(d, it, w):
    """P(1) per point for one wording, or for 'min:a+b' the smaller of two wordings; None if any is missing."""
    ws = w[4:].split('+') if w.startswith('min:') else [w]
    out = []
    for k in range(it['n']):
        xs = [d.get(x, {}).get(k) for x in ws]
        if any(x is None for x in xs): return None
        out.append(min(xs))
    return out


def iso_fit(xs, ys):
    """Pool-adjacent-violators on (share, teacher mark); returns knots [(x, y)] for linear interpolation."""
    pts = sorted(zip(xs, ys)); blocks = []
    for x, y in pts:
        blocks.append([x, x, y, 1])   # x_lo, x_hi, mean, weight
        while len(blocks) > 1 and blocks[-2][2] > blocks[-1][2]:
            a, b = blocks[-2], blocks.pop(); w = a[3] + b[3]
            a[1], a[2], a[3] = b[1], (a[2] * a[3] + b[2] * b[3]) / w, w
    knots = []
    for lo, hi, m, _ in blocks: knots += [(lo, m), (hi, m)] if hi > lo else [(lo, m)]
    return knots


def iso_apply(knots, x):
    xs = [k[0] for k in knots]
    if x <= xs[0]: return knots[0][1]
    if x >= xs[-1]: return knots[-1][1]
    i = bisect.bisect_right(xs, x); (x0, y0), (x1, y1) = knots[i - 1], knots[i]
    return y0 if x1 == x0 else y0 + (y1 - y0) * (x - x0) / (x1 - x0)


def mark(c, d, it):
    """Mark out of 5 for one answer under candidate c, or None if a needed P(1) is missing."""
    rule = c if it['n'] >= MANY else B0
    if rule['kind'] in ('cut', 'curve', 'iso', 'cap'):
        w = rule.get('w', 'v3') if rule['kind'] == 'cut' else 'v3'
        tau = rule.get('tau', 0.52) if rule['kind'] == 'cut' else 0.52
        ps = pvec(d, it, w)
        if ps is None: return None
        k = sum(p >= tau for p in ps); n = it['n']
        if rule['kind'] == 'cut': return 5 * k / n
        if rule['kind'] == 'curve': return 5 * (k / n) ** rule['g']
        if rule['kind'] == 'iso': return min(5.0, max(0.0, iso_apply(rule['knots'], k / n)))
        if rule['kind'] == 'cap': c_ = min(rule['cap'], n); return 5 * min(k, c_) / c_
    raise ValueError(rule['kind'])


def marks(c, A, items):
    out = {}
    for it in items:
        m = mark(c, A.get((it['set'], it['row']), {}), it)
        if m is not None: out[(it['set'], it['row'])] = (it['mark'], m)
    return out


def share_v3(A, it):
    ps = pvec(A.get((it['set'], it['row']), {}), it, 'v3')
    return None if ps is None else sum(p >= 0.52 for p in ps) / it['n']


def dump(x): return json.dumps(x, ensure_ascii=False)
