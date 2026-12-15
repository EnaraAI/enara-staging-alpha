# Rubric training round: the report (run locally on the evaluation artifact, with the local data copies). Nothing is chosen here.
# Usage: LE_DATA=DIR python rt_report.py EVAL.jsonl SA_TEST_DIR(run 49600196559: split.json results-B.json results-v3b.json)
#        ESSAY_V3B.json(run 49610890384) QAES50_V3B.json OUT.json
import json, os, sys
import numpy as np
H = os.path.dirname(os.path.abspath(__file__)); sys.path[:0] = [H, os.path.join(H, '..', 'mishkat-sa')]
import rt_common as T
import sa_lib as L
RC = T.RC
ev, sad, ev3, q3, outp = sys.argv[1:6]
TR5 = RC.TRAITS; S = json.load(open(os.path.join(H, '..', 'mishkat-rubric', 'split.json')))

# ---- predictions ----
P, ADP = {}, []
for l in open(ev):
    d = json.loads(l)
    if 'rows' not in d or d['group'].startswith('points'): continue
    if d['adapter'] not in ADP: ADP.append(d['adapter'])
    for r in d['rows']:
        P[(d['adapter'], d['group'], r['id'].split(':', 1)[1])] = {c['id']: c['level_index'] for c in r['criteria']}
NEW = [a for a in ADP if a != 'r3'][0]
PTS, meta = L.load_points(ev)
unread = {}


def lv(x, fb):
    return fb if x is None else x


def pred4(adp, src, i):
    """4 common criteria from a set: *_c4 directly, *_e0 via the fixed LMS->4 mapping."""
    k = (adp, f'{src}_c4', i)
    if k in P: d = P[k]; unread[(adp, src, 'c4')] = unread.get((adp, src, 'c4'), 0) + any(v is None for v in d.values()); return {c: lv(d.get(c), 1) for c in T.CODES}
    return None


def pred_e0(adp, src, i):
    d = P.get((adp, f'{src}_e0', i))
    return None if d is None else {t: lv(d.get(t), 1) for t in TR5}


def short_mark(adp, src, var, i):
    d = P.get((adp, f'{src}_{var}', i))
    if d is None: return None
    if var == 's0':
        p = [v for k, v in d.items() if k.startswith('point_')]
        return 0.0 if not p or any(v is None for v in p) else 5.0 * sum(p) / len(p)
    if var == 's6': return float(lv(d.get('mark'), 0))
    if var == 's3': return 2.5 * lv(d.get('mark'), 0)
    return T.content_to_mark(lv(d.get('content'), 0))


# ---- truth ----
def raw_rows(path, key, ids):
    return {r[key]: r for r in RC.read_csv(path) if r[key] in ids}


q50 = RC.qaes50_ids()
QR = raw_rows(os.path.join(RC.DATA, 'qaes_scores.csv'), 'essay_id', set(q50))
Y4 = {('qaes', i): T.cast_to_c4(r['relevance_fn'], r['organization_fn'], r['structure_fn'], r['vocabulary_fn'], r['style_fn'], r['mechanics_fn']) for i, r in QR.items()}
Y5 = {('qaes', x['id']): x['y'] for x in RC.load_qaes50(with_text=False)}
l200 = set(S['laila200']['final'])
LR = raw_rows(os.path.join(RC.DATA, 'laila', 'essays_and_scores', 'all_essays_with_indivdual_rater_scores.csv'), 'essay_id', l200)
Y4.update({('laila200', i): T.cast_to_c4(r['relevance'], r['organization'], r['grammar'], r['vocabulary'], r['style'], r['mechanics']) for i, r in LR.items()})
Y5.update({('laila200', x['id']): x['y'] for x in RC.load_laila() if x['id'] in l200})
MK = {('egypt', str(x['row'])): x['mark'] for x in RC.load_egypt()}
MK.update({('arasag', x['id']): x['mark'] for x in RC.load_arasag()})

# ---- DeepSeek (reused) ----
V3Q = {r['id']: {t: int(r['points'][t]) for t in TR5} for r in json.load(open(q3))['results'] if r.get('status') == 'ok'}
V3L = {r['id'].split(':', 1)[1]: {t: min(2, T.rhu(r['points'][t])) for t in TR5} for r in json.load(open(ev3))['results'] if r.get('status') == 'ok'}


def qci(y, p, k):
    y, p = np.asarray(y), np.asarray(p)
    return {'qwk': RC.qwk(y, p, k), 'ci': RC.boot_ci(lambda ix: RC.qwk(y[ix], p[ix], k), len(y)), 'n': int(len(y)), 'pred': np.bincount(p, minlength=k).tolist(), 'human': np.bincount(y, minlength=k).tolist()}


def pdiff(y, a, b, k):
    y, a, b = map(np.asarray, (y, a, b))
    return {'diff': RC.qwk(y, a, k) - RC.qwk(y, b, k), 'ci': RC.boot_ci(lambda ix: RC.qwk(y[ix], a[ix], k) - RC.qwk(y[ix], b[ix], k), len(y))}


R = {'adapter': NEW, 'meta': {k: v for k, v in meta.items() if k in ('shortReadCheck', 'gpuSec', 'usd', 'meta')}}
# ---- essays: QAES 50 and LAILA-200, on the 4 criteria; LAILA-200 also on its 5 traits (gate 1) ----
for src, ids, v3 in (('qaes', q50, V3Q), ('laila200', sorted(l200, key=int), V3L)):
    M = {'r3 default (LMS rubric)': {i: T.lms5_to_c4(pred_e0('r3', src, i)) for i in ids},
         'r3 + 4-criteria rubric (prompt only)': {i: pred4('r3', src, i) for i in ids},
         'new adapter (4-criteria rubric)': {i: pred4(NEW, src, i) for i in ids},
         'new adapter on the LMS rubric': {i: T.lms5_to_c4(pred_e0(NEW, src, i)) for i in ids},
         'DeepSeek v3b': {i: T.lms5_to_c4(v3[i]) for i in ids if i in v3}}
    out = {'c4': {}, 'paired': {}}
    for m, pr in M.items():
        ii = [i for i in ids if pr.get(i) is not None]
        out['c4'][m] = {c: qci([Y4[(src, i)][c] for i in ii], [pr[i][c] for i in ii], 3) for c in T.CODES}
    for other in ('r3 default (LMS rubric)', 'DeepSeek v3b'):
        ii = [i for i in ids if i in M[other]]
        out['paired'][f'new - {other}'] = {c: pdiff([Y4[(src, i)][c] for i in ii], [M['new adapter (4-criteria rubric)'][i][c] for i in ii], [M[other][i][c] for i in ii], 3) for c in T.CODES}
    # 5 original traits (the LAILA gate): r3 as served vs the new adapter mapped back
    F5 = {'r3 default (LMS rubric)': {i: pred_e0('r3', src, i) for i in ids}, 'new adapter, 4 criteria mapped back': {i: T.c4_to_lms5(M['new adapter (4-criteria rubric)'][i]) for i in ids},
          'new adapter on the LMS rubric': {i: pred_e0(NEW, src, i) for i in ids}, 'DeepSeek v3b': {i: v3[i] for i in ids if i in v3}}
    out['lms5'] = {m: {t: qci([Y5[(src, i)][t] for i in pr], [pr[i][t] for i in pr], 3) for t in TR5} for m, pr in F5.items()}
    out['lms5_drop'] = {m: {t: out['lms5'][m][t]['qwk'] - out['lms5']['r3 default (LMS rubric)'][t]['qwk'] for t in TR5} for m in F5}
    R[src] = out
# ---- short answers (content criterion: 3 levels; and the 0-5 mark) ----
for src, ids, prompt_var in (('egypt', [str(x) for x in S['egypt']['held']], 's6'), ('arasag', S['arasag']['held'], 's3')):
    M = {'r3 default (LMS checklist)': {i: short_mark('r3', src, 's0', i) for i in ids}, f'r3 + answer-key prompt ({prompt_var.upper()})': {i: short_mark('r3', src, prompt_var, i) for i in ids},
         'r3 + 4-criteria rubric (prompt only)': {i: short_mark('r3', src, 'c4', i) for i in ids}, 'new adapter (4-criteria rubric)': {i: short_mark(NEW, src, 'c4', i) for i in ids}}
    y3 = [T.key_to_content(MK[(src, i)]) for i in ids]; y6 = [T.rhu(MK[(src, i)]) for i in ids]
    out = {'content': {m: qci(y3, [T.key_to_content(pr[i]) for i in ids], 3) for m, pr in M.items()},
           'mark05': {m: qci(y6, [T.rhu(pr[i]) for i in ids], 6) for m, pr in M.items()}, 'paired_content': {}}
    nw = [T.key_to_content(M['new adapter (4-criteria rubric)'][i]) for i in ids]
    for other in M:
        if other.startswith('new'): continue
        out['paired_content'][f'new - {other}'] = pdiff(y3, nw, [T.key_to_content(M[other][i]) for i in ids], 3)
    R[src] = out
# ---- gate 2: the 500 test answers, the served per-point method (v3 wording, cutoff 0.52; no tuning) ----
SP = json.load(open(os.path.join(sad, 'split.json'))); items = [x for x in SP['items'] if x['set'] == 'test']; byrow = {x['row']: x for x in items}
G = {a: L.marks_from_p(PTS[a], items, ['v3'], 0.52) for a in PTS}
B = json.load(open(os.path.join(sad, 'results-B.json')))
G['DeepSeek B'] = {r['row']: (byrow[r['row']]['mark'], 5 * sum(r['points']) / len(r['points'])) for r in B['results'] if r.get('status') == 'ok'}
V = json.load(open(os.path.join(sad, 'results-v3b.json')))
G['DeepSeek v3b'] = {r['row']: (byrow[r['row']]['mark'], 5 * sum(r['points'].get(k, 0) for k in r['max']) / sum(r['max'].values())) for r in V['results'] if r.get('status') == 'ok'}
R['test500'] = {'methods': {k: L.block(list(v.values()), ci=True) for k, v in G.items()},
                'paired': {f'{NEW} - {o}': L.paired_diff(list(G[NEW]), G[NEW], G[o]) for o in ('r3', 'DeepSeek B', 'DeepSeek v3b') if o in G}}
R['unreadable_c4'] = {f'{a}|{s}': n for (a, s, _), n in unread.items()}
json.dump(R, open(outp, 'w'), indent=1)
print('written', outp)
