# Essay exam, Mishkat vs DeepSeek (owner go 15 Dec 2026, 6:04 PM UTC): LAILA-200 per trait, r3 (reused scores) vs DeepSeek (direct prompt D,
# v3b engine). QWK on 3 levels with 95% bootstrap CIs, the paired difference r3 - DeepSeek on the same essays, rater 1 vs rater 2, level shares.
# Usage: LE_DATA=DIR python essay_report.py R3_EVAL.jsonl essay-D.json essay-v3b.json OUT.json [REPRO_EVAL.jsonl] > essay.md
import json, os, random, sys
import numpy as np
H = os.path.dirname(os.path.abspath(__file__)); sys.path.insert(0, os.path.join(H, '..', 'mishkat-longessay'))
import common as C

r3p, dp, vp, out = sys.argv[1:5]; repro = sys.argv[5] if len(sys.argv) > 5 else None
L = {r['id']: r for r in C.load_laila() if r['heldout']}; assert len(L) == 200


def r3_levels(path):
    lv = {}
    for l in open(path):
        d = json.loads(l)
        if d.get('group') == 'laila_test' and d.get('adapter') == 'r3':
            for r in d['rows']:
                lv[r['id'].split(':', 1)[1]] = {c['id']: (c['level_index'] if c['level_index'] is not None else (int(np.argmax(c['probs'])) if c['probs'] else 2)) for c in r['criteria']}
    return lv


M = {'Mishkat r3': r3_levels(r3p)}
D = json.load(open(dp)); V = json.load(open(vp)) if os.path.exists(vp) else {'results': [], 'summary': None}
M['DeepSeek direct per-trait prompt'] = {r['id'].split(':', 1)[1]: r['levels'] for r in D['results'] if r.get('status') == 'ok'}
M['DeepSeek v3b engine'] = {r['id'].split(':', 1)[1]: {t: int(r['points'][t] + 0.5) for t in C.TRAITS} for r in V['results'] if r.get('status') == 'ok' and all(t in r['points'] for t in C.TRAITS)}
R = {'n': {k: len(v) for k, v in M.items()}, 'sets': {}}
if repro:
    o = r3_levels(repro); ids = sorted(set(o) & set(M['Mishkat r3']))
    R['r3_repro'] = {'essays': len(ids), 'same_levels': sum(o[i][t] == M['Mishkat r3'][i][t] for i in ids for t in C.TRAITS), 'levels': len(ids) * 5}


def boot_diff(h, a, b, reps=2000, seed=C.SEED):
    r = random.Random(seed); n = len(h); v = []
    for _ in range(reps):
        idx = np.array([r.randrange(n) for _ in range(n)])
        x = C.qwk(h[idx], a[idx]) - C.qwk(h[idx], b[idx])
        if x == x: v.append(x)
    v.sort(); return [v[int(.025 * len(v))], v[int(.975 * len(v)) - 1]]


f = lambda q: f"{q['qwk']:.2f} [{q['ci'][0]:.2f}, {q['ci'][1]:.2f}]"
for name, sel in (('all 200', lambda i: True), ('150-250 words (n = 66)', lambda i: 150 <= len(L[i]['text'].split()) <= 250)):
    S = R['sets'][name] = {'traits': {}}
    print(f'\n### LAILA-200, {name}\n')
    print('| Trait | Rater 1 vs rater 2 | ' + ' | '.join(M) + ' | r3 − direct [95% CI] | r3 − v3b [95% CI] |\n|---|---|' + '---|' * (len(M) + 2))
    for t in C.TRAITS:
        T = S['traits'][t] = {}
        pr = [(L[i]['h2'][t][0], L[i]['h2'][t][1]) for i in L if sel(i) and None not in L[i]['h2'][t]]
        x = np.array([a for a, _ in pr]); y = np.array([b for _, b in pr])
        T['raters'] = {'n': len(pr), 'qwk': C.qwk(x, y), 'ci': C.boot_ci(lambda idx: C.qwk(x[idx], y[idx]), len(x))}
        for k, m in M.items():
            ids = sorted(i for i in m if sel(i)); h = np.array([L[i]['y'][t] for i in ids]); p = np.array([m[i][t] for i in ids])
            T[k] = {'n': len(ids), 'qwk': C.qwk(h, p), 'ci': C.boot_ci(lambda idx: C.qwk(h[idx], p[idx]), len(ids)),
                    'share': (np.bincount(p, minlength=3) / len(ids)).tolist(), 'human_share': (np.bincount(h, minlength=3) / len(ids)).tolist()}
        diffs = []
        for k in list(M)[1:]:
            ids = sorted(i for i in set(M['Mishkat r3']) & set(M[k]) if sel(i))
            h = np.array([L[i]['y'][t] for i in ids]); a = np.array([M['Mishkat r3'][i][t] for i in ids]); b = np.array([M[k][i][t] for i in ids])
            d = {'n': len(ids), 'diff': C.qwk(h, a) - C.qwk(h, b), 'ci': boot_diff(h, a, b) if len(ids) > 10 else None}; T[f'r3 - {k}'] = d
            diffs.append(f"{d['diff']:+.2f} [{d['ci'][0]:+.2f}, {d['ci'][1]:+.2f}] (n {d['n']})" if d['ci'] else 'n/a')
        print(f"| {t} | {f(T['raters'])} | " + ' | '.join(f(T[k]) + f" (n {T[k]['n']})" for k in M) + ' | ' + ' | '.join(diffs) + ' |')
    print('\nLevel shares 0/1/2 (humans | ' + ' | '.join(M) + '):\n')
    for t in C.TRAITS:
        T = S['traits'][t]; sh = lambda s: '/'.join(f'{v:.0%}' for v in s)
        print(f"- {t}: humans {sh(T['Mishkat r3']['human_share'])} | " + ' | '.join(f"{k} {sh(T[k]['share'])}" for k in M))
    print('\nMean QWK over the 5 traits: ' + ', '.join(f"{k} {np.mean([S['traits'][t][k]['qwk'] for t in C.TRAITS]):.2f}" for k in M) + f", raters {np.mean([S['traits'][t]['raters']['qwk'] for t in C.TRAITS]):.2f}")
R['deepseek'] = {'D': D.get('summary'), 'v3b': V.get('summary')}
json.dump(R, open(out, 'w'), indent=1, default=float)
if 'r3_repro' in R: print(f"\nr3 reuse check: {R['r3_repro']}")
