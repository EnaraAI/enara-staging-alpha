# Mid-length round: the before/after report from ONE evaluation job (midlen_ft.py). r3 and the chosen adapter on the same prompts.
#   main test   the 66 LAILA-200 essays of 150-250 words: QWK [95% CI], level shares vs humans, rater vs rater; plus expected score +
#               committed cut points (r3: spread_cuts.json; new adapter: cuts tuned on the 134 by midlen_tune_cuts.py, committed first)
#   regression  LAILA-200 all 200 (drop <= 0.03 per trait), > 250 words (side check), the 50 Egyptian short answers (QWK >= 0.70, stage-1
#               method), the per-point partial-credit cutoff method (variant + cutoff chosen on the tuning answers; r3 reproduces 0.869),
#               QAES 50 (reference only); and r3 in this job vs r3 in stage-1 job 3 (same requests) as a reproduction check.
# Usage: LE_DATA=DIR python midlen_report.py EVAL.jsonl NEW_CUTS.json R3_CUTS.json POINTS_ITEMS.json JOB3_R3.jsonl OUT.json
import json, math, os, sys
import numpy as np
H = os.path.dirname(os.path.abspath(__file__)); sys.path.insert(0, H); sys.path.insert(0, os.path.join(H, '..', 'mishkat-longessay'))
import common as C
import spread_common as S
import midlen_common as M

ev, new_cuts, r3_cuts, pitems, job3, out = sys.argv[1:7]
E, meta = M.load_eval(ev); chosen = meta['chosen']
CUT = {'r3': json.load(open(r3_cuts)), chosen: json.load(open(new_cuts))}
L = {r['id']: r for r in C.load_laila() if r['heldout']}
W = {i: len(L[i]['text'].split()) for i in L}
SH = {'task_completion': 'Task', 'grammar_accuracy': 'Grammar', 'vocabulary_range': 'Vocabulary', 'organisation': 'Organisation', 'mechanics': 'Mechanics'}
R = {'chosen': chosen, 'validation': meta['val'], 'sets': {}}
ads = ['r3'] + ([chosen] if chosen != 'r3' else [])
fmt = lambda m: f"{m['qwk']:.2f} [{m['ci'][0]:.2f}, {m['ci'][1]:.2f}]"
shr = lambda s: '/'.join(f'{x:.0%}' for x in s)

print(f"## Validation (320 non-200 LAILA essays, 150-250 words): chosen = {chosen}\n")
print('| Candidate | objective | ' + ' | '.join(SH[t] for t in C.TRAITS) + ' |\n|---|---|' + '---|' * 5)
for k, v in meta['val'].items():
    print(f"| {k} | {v['objective']:.3f} | " + ' | '.join(f"{v['traits'][t]['qwk']:.2f} ({'/'.join(str(x) for x in v['traits'][t]['dist'])})" for t in C.TRAITS) + ' |')
print('| humans (level counts) | | ' + ' | '.join('/'.join(str(x) for x in meta['val']['r3']['traits'][t]['human']) for t in C.TRAITS) + ' |')

sets = {'150-250 words (main test, n = 66)': lambda w: S.MID(w), 'all 200': lambda w: True, 'over 250 words (n = 39)': lambda w: w > 250}
for name, f in sets.items():
    ids = sorted(i for i in L if f(W[i])); n = len(ids); res = {'n': n, 'traits': {}}
    print(f'\n## LAILA-200, {name}\n')
    rows = {}
    for t in C.TRAITS:
        h = np.array([L[i]['y'][t] for i in ids]); tr = {'human_share': (np.bincount(h, minlength=3) / n).tolist()}
        for a in ads:
            got = E[a]['laila_test']
            raw = np.array([got[f'laila_test:{i}'][t][0] for i in ids])
            fix = C.levels_from_score(np.array([M.expected(got[f'laila_test:{i}'][t]) for i in ids]), CUT[a]['traits'][t]['cuts'])
            for key, p in ((f'{a} raw', raw), (f'{a} + cuts', fix)):
                tr[key] = {'qwk': C.qwk(h, p), 'ci': C.boot_ci(lambda idx: C.qwk(h[idx], p[idx]), n), 'share': (np.bincount(p, minlength=3) / n).tolist()}
        pr = [(L[i]['h2'][t][0], L[i]['h2'][t][1]) for i in ids if None not in L[i]['h2'][t]]
        x = np.array([a for a, _ in pr]); y = np.array([b for _, b in pr])
        tr['raters'] = {'qwk': C.qwk(x, y), 'ci': C.boot_ci(lambda idx: C.qwk(x[idx], y[idx]), len(x))}
        res['traits'][t] = tr
    keys = [k for k in res['traits'][C.TRAITS[0]] if k not in ('human_share', 'raters')]
    print('| | ' + ' | '.join(SH[t] for t in C.TRAITS) + ' |\n|---|' + '---|' * 5)
    for k in keys: print(f'| {k} | ' + ' | '.join(fmt(res['traits'][t][k]) for t in C.TRAITS) + ' |')
    print('| rater 1 vs rater 2 | ' + ' | '.join(fmt(res['traits'][t]['raters']) for t in C.TRAITS) + ' |')
    for k in keys: print(f'| shares 0/1/2, {k} | ' + ' | '.join(shr(res['traits'][t][k]['share']) for t in C.TRAITS) + ' |')
    print('| shares, humans | ' + ' | '.join(shr(res['traits'][t]['human_share']) for t in C.TRAITS) + ' |')
    if len(ads) == 2:
        print('| change, new raw - r3 raw | ' + ' | '.join(f"{res['traits'][t][f'{chosen} raw']['qwk'] - res['traits'][t]['r3 raw']['qwk']:+.3f}" for t in C.TRAITS) + ' |')
    R['sets'][name] = res

# Egyptian short answers (stage-1 method: mark = 5 x sum(levels) / sum(max), both rounded half up, QWK on 6 levels; unreadable left out)
rows = C.read_csv(os.path.join(C.DATA, 'exams.csv')); rh = lambda v: int(math.floor(v + 0.5)); R['exams'] = {}
print('\n## Egyptian short answers (50)\n')
for a in ads:
    hu, mk = [], []
    for k, crit in E[a]['exams'].items():
        if any(c[2] or c[0] is None for c in crit.values()): continue
        tot = sum(c[0] for c in crit.values()); mx = sum(2 if cid == 'accuracy_vs_source' else 1 for cid in crit)
        mk.append(rh(5 * tot / mx)); hu.append(rh(float(rows[int(k.split(':')[1]) - 2]['degree'])))
    hu, mk = np.array(hu), np.array(mk)
    R['exams'][a] = {'n': len(hu), 'qwk': C.qwk(hu, mk, 6), 'ci': C.boot_ci(lambda i: C.qwk(hu[i], mk[i], 6), len(hu))}
    print(f"- {a}: QWK {fmt(R['exams'][a])}, n = {len(hu)}")

# partial credit: per point P(1); a point counts when P(1) >= cutoff; mark = 5 x count / n (rounded half up); variant + cutoff on tuning
items = json.load(open(pitems)); R['points'] = {}
print('\n## Partial-credit cutoff method (50 test answers; variant and cutoff chosen on the 100 tuning answers)\n')


def marks(a, S_, v, c):
    pts = E[a]['points']; out = []
    for it in items:
        if it['set'] != S_: continue
        cnt = 0
        for k in range(it['n']):
            r = pts.get(f"{S_}:{it['row']}:{k}:{v}", {}).get('point_1')
            if r is None: continue
            p1 = r[1][1] if r[1] else (1.0 if r[0] == 1 else 0.0)
            cnt += p1 >= c
        out.append((rh(it['mark']), rh(5 * cnt / it['n'])))
    return np.array([x for x, _ in out]), np.array([y for _, y in out])


for a in ads:
    best = None
    for v in ('v1', 'v2', 'v3'):
        for c in np.round(np.arange(0.05, 0.96, 0.05), 2):
            hu, mk = marks(a, 'tune', v, c); q = C.qwk(hu, mk, 6)
            if best is None or q > best[0]: best = (q, v, float(c))
    hu, mk = marks(a, 'test', best[1], best[2])
    R['points'][a] = {'variant': best[1], 'cutoff': best[2], 'tune_qwk': best[0], 'qwk': C.qwk(hu, mk, 6), 'ci': C.boot_ci(lambda i: C.qwk(hu[i], mk[i], 6), len(hu)), 'n': len(hu)}
    print(f"- {a}: variant {best[1]}, cutoff {best[2]}, test QWK {fmt(R['points'][a])} (tuning {best[0]:.3f})")

# QAES 50, reference only
Q = {q['id']: q for q in C.load_qaes() if q['in50']}; R['qaes50'] = {}
print('\n## QAES 50 (reference only), top-level QWK and level-2 share\n')
for a in ads:
    got = E[a]['qaes50']; R['qaes50'][a] = {}
    for t in C.TRAITS:
        ids = sorted(Q); h = np.array([Q[i]['y'][t] for i in ids]); p = np.array([got[f'qaes:{i}'][t][0] for i in ids])
        R['qaes50'][a][t] = {'qwk': C.qwk(h, p), 'share2': float((p == 2).mean())}
    print(f'- {a}: ' + ', '.join(f"{SH[t]} {R['qaes50'][a][t]['qwk']:.2f} ({R['qaes50'][a][t]['share2']:.0%} at 2)" for t in C.TRAITS))

# reproduction: r3 here vs r3 in stage-1 job 3 (identical requests)
J3 = {}
for l in open(job3):
    d = json.loads(l)
    J3[d['id']] = {c['id']: (c['level_index'] if c['level_index'] is not None else (int(np.argmax(c['probs'])) if c.get('probs') else None)) for c in d['criteria']}
same = tot = 0
for g, key in (('laila_test', lambda k: k), ('exams', lambda k: k), ('qaes50', lambda k: k)):
    for k, crit in E['r3'][g].items():
        for cid, c in crit.items(): tot += 1; same += J3.get(key(k), {}).get(cid) == c[0]
R['reproduction'] = {'same': same, 'total': tot}
print(f'\nReproduction, r3 here vs stage-1 job 3: {same} of {tot} levels identical'); print('criteria with no level digit (top level used):', meta.get('no_level', {}))
json.dump(R, open(out, 'w'), indent=1, default=float)
