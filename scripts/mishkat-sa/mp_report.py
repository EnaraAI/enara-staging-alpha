# Many-point short answers (PLAN_MP.md): the test, scored ONCE with the committed mp_choice.json. This is the test's second use (the
# weak spot, q17, was found on its first use). DeepSeek B marks are reused from run 49600196559; no new DeepSeek calls.
# Usage: python mp_report.py TEST_EVAL.jsonl MPTEST.jsonl|- mp_choice.json split.json results-B.json OUT.json > report.md
import json, os, sys
H = os.path.dirname(os.path.abspath(__file__)); sys.path.insert(0, H)
import sa_lib as L, mp_lib as M

ev, evx, ch, sp, rb, out = sys.argv[1:7]
A = M.load_all(*[p for p in (ev, evx) if p != '-' and os.path.exists(p)])
CH = json.load(open(ch)); SP = json.load(open(sp))
items = [x for x in SP['items'] if x['set'] == 'test']; byrow = {x['row']: x for x in items}; old50 = {x['row'] for x in items if x['old50']}
row = lambda m: {k[1]: v for k, v in m.items()}
B = json.load(open(rb))
MS = {'r3 as today (v3, 0.52)': row(M.marks(M.B0, A, items)), f"r3 many-point rule ({CH['chosen']['name']})": row(M.marks(CH['chosen'], A, items)),
      'DeepSeek B (per point)': {r['row']: (byrow[r['row']]['mark'], 5 * sum(r['points']) / len(r['points'])) for r in B['results'] if r.get('status') == 'ok'}}
names = list(MS); b0, mp, ds = names
f2 = lambda x: 'n/a' if x is None or x != x else f'{x:+.2f}' if x < 0 else f'{x:.2f}'
ci = lambda b: f"{b['qwk']:.2f} [{b['qwk_ci95'][0]:.2f}, {b['qwk_ci95'][1]:.2f}]"
R = {'choice': CH['chosen'], 'overall': {}, 'byQuestion': {}, 'old50': {}, 'paired': {}, 'pairedByQuestion': {}}
print('## Test (500 answers; second use of the test)\n\n| Method | n | QWK [95% CI] | Exact | Within 1 | Bias | Mid-range share |\n|---|---|---|---|---|---|---|')
for k, m in MS.items():
    b = L.block(list(m.values()), ci=True); R['overall'][k] = b
    print(f"| {k} | {b['n']} | {ci(b)} | {b['exact']:.0%} | {b['within1']:.0%} | {f2(b['bias'])} | {b['partial_mid']:.0%} ({b['partial_n']}) |")
print('\n## Paired QWK differences on the same answers (2,000 bootstrap resamples)\n\n| Comparison | n | Difference [95% CI] | Share above 0 |\n|---|---|---|---|')
for a, c in [(mp, ds), (b0, ds), (mp, b0)]:
    d = L.paired_diff(set(MS[a]) & set(MS[c]), MS[a], MS[c]); R['paired'][f'{a} - {c}'] = d
    print(f"| {a} - {c} | {d['n']} | {d['diff']:+.3f} [{d['ci95'][0]:+.3f}, {d['ci95'][1]:+.3f}] | {d['share_above_0']:.0%} |")
qs = SP['testQuestions']
print('\n## By question (QWK, bias)\n\n| Method | ' + ' | '.join(f'q{q} ({byrow[next(r for r in byrow if byrow[r]["q"] == q)]["n"]} pts)' for q in qs) + ' | all but q17 |\n|---|' + '---|' * (len(qs) + 1))
for k, m in MS.items():
    cells = []
    for q in qs + ['not17']:
        b = L.block([v for r, v in m.items() if (byrow[r]['q'] != '17' if q == 'not17' else byrow[r]['q'] == q)]); R['byQuestion'].setdefault(k, {})[q] = b
        cells.append(f"{b['qwk']:.2f}, {f2(b['bias'])}")
    print(f'| {k} | ' + ' | '.join(cells) + ' |')
for q in ['17', 'not17']:
    sub = {r for r in byrow if (byrow[r]['q'] == '17') == (q == '17')}
    d = L.paired_diff(sub & set(MS[mp]) & set(MS[ds]), MS[mp], MS[ds]); R['pairedByQuestion'][q] = d
    print(f"\n- {'q17' if q == '17' else 'All but q17'}: many-point rule - DeepSeek B = {d['diff']:+.3f} [{d['ci95'][0]:+.3f}, {d['ci95'][1]:+.3f}] (n {d['n']})")
print('\n## The old 50 (inside the 500)\n\n| Method | n | QWK [95% CI] | Bias |\n|---|---|---|---|')
for k, m in MS.items():
    b = L.block([v for r, v in m.items() if r in old50], ci=True); R['old50'][k] = b
    print(f"| {k} | {b['n']} | {ci(b)} | {f2(b['bias'])} |")
json.dump(R, open(out, 'w'), indent=1, default=float)
