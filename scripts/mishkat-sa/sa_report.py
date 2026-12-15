# Mishkat short answers vs DeepSeek: the one-time test report (PLAN_SA.md step 3). Settings come from the committed sa_choice.json only.
# Usage: LE_DATA=DIR python sa_report.py TEST_EVAL.jsonl sa_choice.json split.json results-B.json results-v3b.json OUT.json > report.md
import json, os, sys
import numpy as np
H = os.path.dirname(os.path.abspath(__file__)); sys.path.insert(0, H); sys.path.insert(0, os.path.join(H, '..', 'mishkat-longessay'))
import sa_lib as L

ev, ch, sp, rb, rv, out = sys.argv[1:7]
P, meta = L.load_points(ev); CH = json.load(open(ch)); SP = json.load(open(sp))
items = [x for x in SP['items'] if x['set'] == 'test']; byrow = {x['row']: x for x in items}
old50 = {x['row'] for x in items if x['old50']}
M = {}   # method -> {row: (teacher, mark)}
cfgs = {'r3 as today (v3, τ 0.52)': CH['r3AsToday'], **CH['configs']}
for n, c in cfgs.items():
    if c['model'] in P: M[n] = L.marks_from_p(P[c['model']], items, c['variants'], c['tau'])
B = json.load(open(rb)) if os.path.exists(rb) else {'results': []}
M['DeepSeek B (per point)'] = {r['row']: (byrow[r['row']]['mark'], 5 * sum(r['points']) / len(r['points'])) for r in B['results'] if r.get('status') == 'ok'}
V = json.load(open(rv)) if os.path.exists(rv) else {'results': []}
vok = [r for r in V['results'] if r.get('status') == 'ok']
M['DeepSeek v3b engine (whole rubric)'] = {r['row']: (byrow[r['row']]['mark'], 5 * sum(r['points'].get(k, 0) for k in r['max']) / sum(r['max'].values())) for r in vok}
M['DeepSeek v3b engine (points only)'] = {r['row']: (byrow[r['row']]['mark'], 5 * sum(r['points'].get(k, 0) for k in r['max'] if k.startswith('point_')) / sum(v for k, v in r['max'].items() if k.startswith('point_'))) for r in vok}
M = {k: v for k, v in M.items() if v}
prim = CH['primary']; R = {'primary': prim, 'checkpoint': CH['checkpoint'], 'methods': {}, 'paired': {}, 'byQuestion': {}, 'old50': {}, 'laila': {}}
f2 = lambda x: 'n/a' if x is None or x != x else f'{x:+.2f}' if x < 0 else f'{x:.2f}'
pc = lambda x: 'n/a' if x is None else f'{x:.0%}'

common = set.intersection(*[set(v) for k, v in M.items() if 'v3b' not in k])
print(f"## Test: 500 answers, questions 3, 6, 16, 17, 22 (scored once)\n\nPrimary Mishkat entry (chosen on validation): **{prim}**. Checkpoint: {CH['checkpoint']}.\n")
print('| Method | n | QWK [95% CI] | Pearson | Exact | Within 1 | Bias | Mid-range share | QWK on the common answers |\n|---|---|---|---|---|---|---|---|---|')
for k, m in M.items():
    b = L.block(list(m.values()), ci=True); bc = L.block([m[r] for r in common if r in m]) if common <= set(m) else {'qwk': None}
    R['methods'][k] = {'all': b, 'common': bc}
    print(f"| {k} | {b['n']} | {b['qwk']:.2f} [{b['qwk_ci95'][0]:.2f}, {b['qwk_ci95'][1]:.2f}] | {f2(b['pearson'])} | {pc(b['exact'])} | {pc(b['within1'])} | {f2(b['bias'])} | {pc(b['partial_mid'])} ({b['partial_n']}) | {f2(bc.get('qwk'))} (n {len(common)}) |")

print('\n## Mishkat minus DeepSeek, paired on the same answers (QWK difference, 95% bootstrap CI)\n\n| Comparison | n | Difference [95% CI] | Share of resamples above 0 |\n|---|---|---|---|')
for a in [k for k in M if 'DeepSeek' not in k]:
    for b in [k for k in M if 'DeepSeek' in k and 'points only' not in k]:
        d = L.paired_diff(set(M[a]) & set(M[b]), M[a], M[b]); R['paired'][f'{a} vs {b}'] = d
        print(f"| {a} vs {b} | {d['n']} | {d['diff']:+.3f} [{d['ci95'][0]:+.3f}, {d['ci95'][1]:+.3f}] | {d['share_above_0']:.0%} |")

print('\n## By question (QWK, n)\n\n| Method | ' + ' | '.join(f'q{q}' for q in SP['testQuestions']) + ' |\n|---|' + '---|' * len(SP['testQuestions']))
for k, m in M.items():
    row = []
    for q in SP['testQuestions']:
        b = L.block([v for r, v in m.items() if byrow[r]['q'] == q]); R['byQuestion'].setdefault(k, {})[q] = b
        row.append(f"{f2(b.get('qwk'))} ({b['n']})")
    print(f'| {k} | ' + ' | '.join(row) + ' |')

print('\n## The old 50 (run 2\'s answers, inside the 500)\n\n| Method | n | QWK [95% CI] | Bias | Mid-range share |\n|---|---|---|---|---|')
for k, m in M.items():
    b = L.block([v for r, v in m.items() if r in old50], ci=True); R['old50'][k] = b
    if b['n'] >= 2: print(f"| {k} | {b['n']} | {b['qwk']:.2f} [{b['qwk_ci95'][0]:.2f}, {b['qwk_ci95'][1]:.2f}] | {f2(b['bias'])} | {pc(b['partial_mid'])} ({b['partial_n']}) |")

# LAILA-200 regression: top level per trait, r3 vs the checkpoint in the same job
import common as C
lab = {r['id']: r for r in C.load_laila() if r['heldout']}
lv = {}
for l in open(ev):
    d = json.loads(l)
    if d.get('group') == 'laila_test':
        for r in d['rows']:
            lv.setdefault(d['adapter'], {})[r['id'].split(':', 1)[1]] = {c['id']: (c['level_index'] if c['level_index'] is not None else (int(np.argmax(c['probs'])) if c['probs'] else 2)) for c in r['criteria']}
ads = [a for a in ['r3', CH['checkpoint']] if a in lv]
if ads:
    print('\n## LAILA-200 regression (QWK per trait; pass = no drop over 0.03)\n\n| Trait | ' + ' | '.join(ads) + ' | Change | 66 mid-length: ' + ' | '.join(ads) + ' |\n|---|' + '---|' * (2 * len(ads) + 1))
    for t in C.TRAITS:
        ids = sorted(lab); mid = [i for i in ids if 150 <= len(lab[i]['text'].split()) <= 250]
        q = {a: C.qwk(np.array([lab[i]['y'][t] for i in ids]), np.array([lv[a][i][t] for i in ids])) for a in ads}
        qm = {a: C.qwk(np.array([lab[i]['y'][t] for i in mid]), np.array([lv[a][i][t] for i in mid])) for a in ads}
        ch_ = q[ads[-1]] - q['r3'] if len(ads) > 1 else 0.0
        R['laila'][t] = {'qwk': q, 'mid66': qm, 'change': ch_, 'pass': ch_ >= -0.03, 'nMid': len(mid)}
        print(f"| {t} | " + ' | '.join(f'{q[a]:.2f}' for a in ads) + f" | {ch_:+.2f} {'pass' if ch_ >= -0.03 else 'FAIL'} | " + ' | '.join(f'{qm[a]:.2f}' for a in ads) + ' |')
R['meta'] = {k: v for k, v in meta.items() if k in ('shortReadCheck', 'gpuSec', 'usd', 'meta')}
R['deepseek'] = {'B': B.get('summary'), 'v3b': V.get('summary')}
json.dump(R, open(out, 'w'), indent=1, default=float)
