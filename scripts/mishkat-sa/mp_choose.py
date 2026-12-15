# Many-point short answers (PLAN_MP.md): diagnosis and EVERY choice on non-test data only (dev q1, 8, 19, 21 + the training questions
# with 2+ points: 5, 7, 13, 14, 15; r3 never trained on this set). Writes mp_choice.json, committed before the test is scored once.
# Usage: python mp_choose.py VAL_EVAL.jsonl MPDIAG.jsonl split.json mp-split.json OUT.json > diag.md
import collections, json, os, sys
H = os.path.dirname(os.path.abspath(__file__)); sys.path.insert(0, H)
import sa_lib as L, mp_lib as M

ev_val, ev_mp, sp, msp, out = sys.argv[1:6]
A = M.load_all(ev_val, ev_mp)
items = [x for x in json.load(open(sp))['items'] if x['set'] == 'val'] + json.load(open(msp))['items']
items = [x for x in items if x['n'] >= 2]
miss = [x for x in items if M.share_v3(A, x) is None]; items = [x for x in items if M.share_v3(A, x) is not None]
if miss: print(f'(answers without r3 v3 P(1)s, left out: {len(miss)})\n')
many = [x for x in items if x['n'] >= M.MANY]
qs = sorted({x['q'] for x in items}, key=int)
f2 = lambda x: f'{x:+.2f}' if x < 0 else f'{x:.2f}'
blk = lambda c, its: L.block(list(M.marks(c, A, its).values()))
key = lambda b: (b['qwk'] if b['qwk'] == b['qwk'] else -9, b['pearson'] if b['pearson'] == b['pearson'] else -9)

print('## Diagnosis (non-test only)\n\n### Per question, r3 as today (v3, 0.52)\n\n| q | set | points | answers | teacher mean | QWK | bias | share of mark-0 answers given any point | points found on mark-5 answers |\n|---|---|---|---|---|---|---|---|---|')
D = {'perQuestion': {}, 'pointRates': {}, 'curve': {}, 'spread': {}}
for q in qs:
    its = [x for x in items if x['q'] == q]; b = blk(M.B0, its)
    z = [x for x in its if x['mark'] == 0]; f = [x for x in its if x['mark'] == 5]
    anyfp = sum((M.share_v3(A, x) or 0) > 0 for x in z) / len(z) if z else None
    rec = sum(M.share_v3(A, x) or 0 for x in f) / len(f) if f else None
    D['perQuestion'][q] = {'set': its[0]['set'], 'n': its[0]['n'], 'answers': len(its), 'block': b, 'mark0AnyPoint': anyfp, 'mark5Recall': rec}
    print(f"| {q} | {its[0]['set']} | {its[0]['n']} | {len(its)} | {sum(x['mark'] for x in its) / len(its):.2f} | {b['qwk']:.2f} | {f2(b['bias'])} | "
          f"{'n/a' if anyfp is None else f'{anyfp:.0%} of {len(z)}'} | {'n/a' if rec is None else f'{rec:.0%} of {len(f)}'} |")

print('\n### Per-point rates by wording (false = P(1) over the cutoff on mark-0 answers; found = on mark-5 answers), cutoff 0.52\n\n| q | points | wording | false | found |\n|---|---|---|---|---|')
for q in qs:
    its = [x for x in items if x['q'] == q]; z = [x for x in its if x['mark'] == 0]; f = [x for x in its if x['mark'] == 5]
    for w in ['v3', 'v1', 'v5', 'v6', 'v7']:
        def rate(xs):
            v = [M.pvec(A.get((x['set'], x['row']), {}), x, w) for x in xs]; v = [p for ps in v if ps for p in ps]
            return (sum(p >= 0.52 for p in v) / len(v), len(v)) if v else (None, 0)
        fp, rc = rate(z), rate(f); D['pointRates'].setdefault(q, {})[w] = {'false': fp, 'found': rc}
        if fp[0] is not None or rc[0] is not None:
            print(f"| {q} | {its[0]['n']} | {w} | {'n/a' if fp[0] is None else f'{fp[0]:.0%} ({fp[1]})'} | {'n/a' if rc[0] is None else f'{rc[0]:.0%} ({rc[1]})'} |")

print('\n### Teacher curve on the n >= 5 answers: mean teacher mark by share of points found (v3, 0.52)\n\n| share found | answers | teacher mean | points/n x 5 |\n|---|---|---|---|')
cur = collections.defaultdict(list)
for x in many:
    s = M.share_v3(A, x)
    if s is not None: cur[round(s * 6) / 6 if x['n'] == 6 else round(s, 2)].append(x['mark'])
for s in sorted(cur):
    D['curve'][s] = {'n': len(cur[s]), 'teacher': sum(cur[s]) / len(cur[s])}
    print(f'| {s:.2f} | {len(cur[s])} | {sum(cur[s]) / len(cur[s]):.2f} | {5 * s:.2f} |')

print('\n### Level spread on the n >= 5 answers (rounded marks 0-5, share of answers)\n')
mb = M.marks(M.B0, A, many)
for nm, ix in [('teacher', 0), ('r3 today', 1)]:
    c = collections.Counter(L.rnd(v[ix]) for v in mb.values()); D['spread'][nm] = {k: c[k] / len(mb) for k in range(6)}
    print(f'- {nm}: ' + ' / '.join(f'{c[k] / len(mb):.0%}' for k in range(6)))

# ---- candidates (PLAN_MP.md step 2); each one's parameter is chosen on the n >= 5 non-test answers
GRID = L.GRID
cands = []
for w in ['v3', 'v1', 'v2', 'v5', 'v6', 'v7', 'min:v3+v6', 'min:v3+v7']:
    fam = {'v3': 'C1 n-dependent cutoff (v3)', 'min:v3+v6': 'C10 consensus min(v3, v6)', 'min:v3+v7': 'C10 consensus min(v3, v7)'}.get(w, f'C2-6 wording {w}')
    best = max(({'name': fam, 'kind': 'cut', 'w': w, 'tau': t} for t in GRID), key=lambda c: key(blk(c, many)))
    cands.append(best)
cands.append(max(({'name': 'C7 curve (share)^g', 'kind': 'curve', 'g': round(0.5 + 0.05 * i, 2)} for i in range(51)), key=lambda c: key(blk(c, many))))
cands.append(max(({'name': 'C9 cap n', 'kind': 'cap', 'cap': c} for c in range(2, 7)), key=lambda c: key(blk(c, many))))
# C8 isotonic: scored leave-one-question-out (a fitted function, so in-sample would flatter it); the final fit uses all n >= 5 answers
mq = sorted({x['q'] for x in many}, key=int); loqo = {}
for q in mq:
    tr = [x for x in many if x['q'] != q and M.share_v3(A, x) is not None]
    kn = M.iso_fit([M.share_v3(A, x) for x in tr], [x['mark'] for x in tr])
    loqo.update(M.marks({'kind': 'iso', 'knots': kn}, A, [x for x in many if x['q'] == q]))
allfit = [x for x in many if M.share_v3(A, x) is not None]
iso = {'name': 'C8 isotonic share -> mark', 'kind': 'iso', 'knots': M.iso_fit([M.share_v3(A, x) for x in allfit], [x['mark'] for x in allfit])}
cands.append(iso)

b0m, b0a = blk(M.B0, many), blk(M.B0, items)
print(f"\n## Candidates (selection: QWK on the {b0m['n']} non-test answers with n >= 5; must gain >= +0.01 and not lower the QWK on all {b0a['n']} non-test multi-point answers)\n")
print('| Candidate | Setting | QWK n >= 5 | Pearson | Bias n >= 5 | QWK all multi-point | Passes |\n|---|---|---|---|---|---|---|')
print(f"| B0 r3 as today | v3, 0.52 | {b0m['qwk']:.3f} | {b0m['pearson']:.3f} | {f2(b0m['bias'])} | {b0a['qwk']:.3f} | (baseline) |")
rows = []
for c in cands:
    bm = L.block(list(loqo.values())) if c['kind'] == 'iso' else blk(c, many); ba = blk(c, items)
    ok = bm['qwk'] >= b0m['qwk'] + 0.01 and ba['qwk'] >= b0a['qwk']
    setting = {'cut': lambda: f"{c['w']}, {c['tau']}", 'curve': lambda: f"g {c['g']}", 'cap': lambda: f"cap {c['cap']}", 'iso': lambda: 'scored leave-one-question-out'}[c['kind']]()
    rows.append({'cand': c, 'many': bm, 'all': ba, 'passes': ok, 'setting': setting})
    print(f"| {c['name']} | {setting} | {bm['qwk']:.3f} | {bm['pearson']:.3f} | {f2(bm['bias'])} | {ba['qwk']:.3f} | {'yes' if ok else 'no'} |")
passing = [r for r in rows if r['passes']]
win = max(passing, key=lambda r: key(r['many'])) if passing else None
chosen = win['cand'] if win else M.B0
new = sorted({x for x in (chosen.get('w', 'v3')[4:].split('+') if chosen.get('w', '').startswith('min:') else [chosen.get('w', 'v3')]) if x in ('v6', 'v7')})
print(f"\n**Choice:** {chosen['name']} ({win['setting'] if win else 'v3, 0.52'}). New test wordings needed: {new or 'none'}.")
print('\n### Chosen rule by non-test question (QWK, bias)\n\n| q | points | B0 | chosen |\n|---|---|---|---|')
for q in qs:
    its = [x for x in items if x['q'] == q]; a, b = blk(M.B0, its), blk(chosen, its)
    print(f"| {q} | {its[0]['n']} | {a['qwk']:.2f}, {f2(a['bias'])} | {b['qwk']:.2f}, {f2(b['bias'])} |")
json.dump({'plan': 'PLAN_MP.md', 'rule': 'n >= 5 only; QWK on non-test n >= 5 answers, gain >= +0.01, all non-test multi-point QWK not lower',
           'chosen': chosen, 'changed': win is not None, 'newTestWordings': new, 'baseline': {'many': b0m, 'all': b0a},
           'candidates': [{'name': r['cand']['name'], 'setting': r['setting'], 'qwkMany': r['many']['qwk'], 'qwkAll': r['all']['qwk'], 'biasMany': r['many']['bias'], 'passes': r['passes']} for r in rows],
           'diagnosis': D}, open(out, 'w'), indent=1, default=float)
