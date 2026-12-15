# Scoring for rubric-conditioned marking. Two modes, run locally on the job's artifacts with the local data copies (LE_DATA):
#   python rc_eval.py choose PICK.jsonl            -> choice.json (one variant per education system, from the pick parts ONLY)
#   python rc_eval.py report SEALED.jsonl OUT.json -> the held-out tables (r3 default vs r3 + the chosen system rubric, all variants
#                                                     shown as secondary rows) and the LAILA-200 final row
# Choice rule (fixed in PLAN_RUBRIC_COND.md before scoring): per system, the non-default variant with the highest pick-part score;
#   Qatari (CAST): mean over the two sources (QAES pick, LAILA pick) of the mean trait QWK (0-2 levels);
#   Egyptian answer key: QWK of the 0-5 mark on the Egyptian pick part; Algerian answer key: the same on the AR-ASAG pick part.
#   Ties go to the shorter request (C3 < C6 < C3s < C6s; S3 < S6 < S6s). An item with an unreadable level counts at the default
#   fallback (the LMS keeps v3b's mark there), so here it is scored as level 1 for essays / mark 0 for short answers, and counted.
import json, os, sys
import numpy as np
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import rc_common as C

HERE = os.path.dirname(os.path.abspath(__file__))
SYSTEMS = {'qatar': (['qaes', 'laila'], ['C3', 'C6', 'C3s', 'C6s']), 'egypt': (['egypt'], ['S3', 'S6', 'S6s']), 'algeria': (['arasag'], ['S3', 'S6', 'S6s'])}


def truth():
    T = {}
    for x in C.load_qaes50(with_text=False): T[('qaes', x['id'])] = x['y']
    for x in C.load_laila(): T[('laila', x['id'])] = x['y']; T[('laila200', x['id'])] = x['y']
    for x in C.load_egypt(): T[('egypt', str(x['row']))] = C.round_half_up(x['mark'])
    for x in C.load_arasag(): T[('arasag', x['id'])] = C.round_half_up(x['mark'])
    return T


def load(path):
    R = {}
    for l in open(path):
        o = json.loads(l); v, src, i = o['id'].split('|'); R[(v, src, i)] = o
    return R


def preds(R, v, src):
    """{item: prediction} for one variant and source; essays -> {trait: level}, short answers -> rounded mark. Missing -> fallback."""
    out, bad = {}, 0
    for (vv, s, i), o in R.items():
        if vv != v or s != src: continue
        if src in ('egypt', 'arasag'):
            m = C.short_mark(v, o['criteria']); bad += m is None
            out[i] = C.round_half_up(m) if m is not None else 0
        else:
            lv = C.essay_levels(v, o['criteria']); bad += any(x is None for x in lv.values())
            out[i] = {t: (1 if lv[t] is None else lv[t]) for t in C.TRAITS}
    return out, bad


def table(R, T, v, src, ci=True):
    P, bad = preds(R, v, src); ids = sorted(P)
    if not ids: return None
    res = {'n': len(ids), 'unreadable': bad}
    if src in ('egypt', 'arasag'):
        y = np.array([T[(src, i)] for i in ids]); p = np.array([P[i] for i in ids])
        res['mark'] = {'qwk': C.qwk(y, p, 6), **({'ci': C.boot_ci(lambda ix: C.qwk(y[ix], p[ix], 6), len(ids))} if ci else {})}
        res['bias'] = float((p - y).mean()); res['shares_pred'] = np.bincount(p, minlength=6).tolist(); res['shares_human'] = np.bincount(y, minlength=6).tolist()
    else:
        for t in C.TRAITS:
            y = np.array([T[(src, i)][t] for i in ids]); p = np.array([P[i][t] for i in ids])
            res[t] = {'qwk': C.qwk(y, p, 3), **({'ci': C.boot_ci(lambda ix: C.qwk(y[ix], p[ix], 3), len(ids))} if ci else {}),
                      'shares_pred': np.bincount(p, minlength=3).tolist(), 'shares_human': np.bincount(y, minlength=3).tolist()}
        res['mean'] = float(np.mean([res[t]['qwk'] for t in C.TRAITS]))
    return res


def score_of(res):
    return res['mark']['qwk'] if 'mark' in res else res['mean']


def choose(pick_path):
    R = load(pick_path); T = truth(); out = {'per_source': {}, 'choice': {}}
    for sysname, (srcs, vs) in SYSTEMS.items():
        allv = (['E0'] if srcs[0] in ('qaes', 'laila') else ['S0']) + vs
        for src in srcs: out['per_source'][src] = {v: table(R, T, v, src, ci=False) for v in allv}
        sc = {v: float(np.mean([score_of(out['per_source'][s][v]) for s in srcs])) for v in allv}
        best = max(vs, key=lambda v: (round(sc[v], 6), -vs.index(v)))
        out['choice'][sysname] = {'variant': best, 'pick_scores': sc}
    json.dump(out, open(os.path.join(HERE, 'choice.json'), 'w'), indent=1)
    print(json.dumps(out['choice'], indent=1))


def report(sealed_path, out_path):
    R = load(sealed_path); T = truth(); ch = json.load(open(os.path.join(HERE, 'choice.json')))['choice']; out = {}
    for src in ('qaes', 'laila', 'laila200', 'egypt', 'arasag'):
        vs = C.ESSAY_VARIANTS if src in ('qaes', 'laila', 'laila200') else C.SHORT_VARIANTS
        out[src] = {v: table(R, T, v, src) for v in vs}
    # paired difference chosen - default on each source
    for src, sysname in (('qaes', 'qatar'), ('laila', 'qatar'), ('laila200', 'qatar'), ('egypt', 'egypt'), ('arasag', 'algeria')):
        v = ch[sysname]['variant']
        base = 'E0' if src in ('qaes', 'laila', 'laila200') else 'S0'
        P0, _ = preds(R, base, src); P1, _ = preds(R, v, src); ids = sorted(set(P0) & set(P1)); diff = {}
        if src in ('egypt', 'arasag'):
            y = np.array([T[(src, i)] for i in ids]); a = np.array([P0[i] for i in ids]); b = np.array([P1[i] for i in ids])
            diff['mark'] = C.boot_ci(lambda ix: C.qwk(y[ix], b[ix], 6) - C.qwk(y[ix], a[ix], 6), len(ids))
        else:
            for t in C.TRAITS:
                y = np.array([T[(src, i)][t] for i in ids]); a = np.array([P0[i][t] for i in ids]); b = np.array([P1[i][t] for i in ids])
                diff[t] = C.boot_ci(lambda ix: C.qwk(y[ix], b[ix], 3) - C.qwk(y[ix], a[ix], 3), len(ids))
        out[src]['_chosen'] = v; out[src]['_diff_ci'] = diff
    json.dump(out, open(out_path, 'w'), indent=1)


if __name__ == '__main__':
    {'choose': lambda: choose(sys.argv[2]), 'report': lambda: report(sys.argv[2], sys.argv[3])}[sys.argv[1]]()
