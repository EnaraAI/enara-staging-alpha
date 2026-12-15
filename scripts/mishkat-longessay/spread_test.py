# Spread fix, step 2: apply the committed cut points (spread_cuts.json) once to the 66 mid-length essays; side views on all 200 and > 250 words.
# Usage: python spread_test.py R3_PROBS.jsonl CUTS.json OUT.json
import json, os, sys
import numpy as np
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import common as C
import spread_common as S

L, E, RAW, words = S.load(sys.argv[1]); CUTS = json.load(open(sys.argv[2]))
sets = {'150-250 words (test)': lambda w: S.MID(w), 'all 200 (134 in-sample)': lambda w: True, 'over 250 words (in-sample)': lambda w: w > 250}
OUT = {}
SH = {'task_completion': 'Task', 'grammar_accuracy': 'Grammar', 'vocabulary_range': 'Vocab', 'organisation': 'Org', 'mechanics': 'Mech'}
for name, f in sets.items():
    ids = sorted(i for i in L if f(words[i])); n = len(ids); res = {'n': n, 'traits': {}}
    for t in C.TRAITS:
        h = np.array([L[i]['y'][t] for i in ids])
        raw = np.array([RAW[i][t] for i in ids])
        fix = C.levels_from_score(np.array([E[i][t] for i in ids]), CUTS['traits'][t]['cuts'])
        pr = [(L[i]['h2'][t][0], L[i]['h2'][t][1]) for i in ids if None not in L[i]['h2'][t]]
        a = np.array([x for x, _ in pr]); b = np.array([y for _, y in pr])
        d = lambda p: {'qwk': C.qwk(h, p), 'ci': C.boot_ci(lambda idx: C.qwk(h[idx], p[idx]), n), 'share': (np.bincount(p, minlength=3) / n).tolist(), 'gap': S.share_gap(p, h)}
        res['traits'][t] = {'raw': d(raw), 'fix': d(fix), 'human_share': (np.bincount(h, minlength=3) / n).tolist(),
                            'raters': {'qwk': C.qwk(a, b), 'ci': C.boot_ci(lambda idx: C.qwk(a[idx], b[idx]), len(a))},
                            'changed': int((raw != fix).sum())}
    OUT[name] = res
    print(f"\n### {name} (n = {n})\n\n| | " + ' | '.join(SH[t] for t in C.TRAITS) + ' |\n|---|' + '---|' * 5)
    for k, lab in (('raw', 'r3 raw'), ('fix', 'expected score + cuts')):
        print(f'| {lab} | ' + ' | '.join(f"{res['traits'][t][k]['qwk']:.2f} [{res['traits'][t][k]['ci'][0]:.2f}, {res['traits'][t][k]['ci'][1]:.2f}]" for t in C.TRAITS) + ' |')
    print('| raters r1 vs r2 | ' + ' | '.join(f"{res['traits'][t]['raters']['qwk']:.2f}" for t in C.TRAITS) + ' |')
    for k, lab in (('raw', 'shares r3 raw'), ('fix', 'shares after'),):
        print(f'| {lab} | ' + ' | '.join('/'.join(f'{x:.0%}' for x in res['traits'][t][k]['share']) for t in C.TRAITS) + ' |')
    print('| shares humans | ' + ' | '.join('/'.join(f'{x:.0%}' for x in res['traits'][t]['human_share']) for t in C.TRAITS) + ' |')
    print('| essays changed | ' + ' | '.join(str(res['traits'][t]['changed']) for t in C.TRAITS) + ' |')
json.dump(OUT, open(sys.argv[3], 'w'), indent=1)
