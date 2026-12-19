# Essay-type test, step 3 (CPU): r3 vs the teachers per genre and per prompt. Numbers only. Prints tables, writes summary.json, and
# emits GitHub notices (the summary and a per-essay CSV of levels; no text) so results can be read from the check-run annotations.
# Usage: python -I compare.py labels.json r3.jsonl summary.json
import json, sys
import numpy as np
TR = ['task', 'grammar', 'vocab', 'organis', 'mechanics']
L = json.load(open(sys.argv[1])); R = {}
for line in open(sys.argv[2]):
    o = json.loads(line); R[o['id']] = [c['level_index'] for c in o['criteria']]
def qwk(a, b, k=3):
    a = np.asarray(a, int); b = np.asarray(b, int); n = len(a)
    if n < 2: return float('nan')
    O = np.bincount(a * k + b, minlength=k * k).reshape(k, k).astype(float)
    W = np.array([[(i - j) ** 2 for j in range(k)] for i in range(k)], float) / (k - 1) ** 2
    E = np.outer(O.sum(1), O.sum(0)) / n
    return float(1 - (W * O).sum() / (W * E).sum()) if (W * E).sum() else float('nan')
def stats(keys):
    keys = [k for k in keys if k in R and None not in R[k]]
    out = {'n': len(keys)}
    if not keys: return out
    P = np.array([R[k] for k in keys]); Y = np.array([L[k]['y'] for k in keys])
    for i, t in enumerate(TR):
        h = [(L[k]['r1'][i], L[k]['r2'][i]) for k in keys if L[k]['r1'][i] is not None and L[k]['r2'][i] is not None]
        out[t] = {'qwk': round(qwk(P[:, i], Y[:, i]), 2), 'exact': round(float((P[:, i] == Y[:, i]).mean()), 2), 'bias': round(float((P[:, i] - Y[:, i]).mean()), 2),
                  'hh_qwk': round(qwk([a for a, _ in h], [b for _, b in h]), 2) if len(h) > 1 else None, 'hh_exact': round(float(np.mean([a == b for a, b in h])), 2) if h else None}
    out['total10'] = {'qwk': round(qwk(P.sum(1), Y.sum(1), 11), 2), 'bias': round(float((P.sum(1) - Y.sum(1)).mean()), 2), 'mishkat': round(float(P.sum(1).mean()), 2), 'teacher': round(float(Y.sum(1).mean()), 2),
                      'exact': round(float((P.sum(1) == Y.sum(1)).mean()), 2), 'within1': round(float((abs(P.sum(1) - Y.sum(1)) <= 1).mean()), 2)}
    out['words_median'] = int(np.median([L[k]['words'] for k in keys]))
    return out
G = {}
sel = lambda f: [k for k, v in L.items() if f(v)]
G['LAILA explanatory'] = sel(lambda v: v['src'] == 'laila' and v['genre'] == 'explanatory')
G['LAILA persuasive'] = sel(lambda v: v['src'] == 'laila' and v['genre'] == 'persuasive')
G['LAILA P3+P4 (QAES topics)'] = sel(lambda v: v['src'] == 'laila' and v['prompt'] in ('P3', 'P4'))
G['QAES persuasive (all)'] = sel(lambda v: v['src'] == 'qaes')
for p in sorted({v['prompt'] for v in L.values()}): G[f'prompt {p}'] = sel(lambda v, p=p: v['prompt'] == p)
G['LAILA persuasive 250+ words'] = sel(lambda v: v['src'] == 'laila' and v['genre'] == 'persuasive' and v['words'] >= 250)
G['LAILA explanatory 250+ words'] = sel(lambda v: v['src'] == 'laila' and v['genre'] == 'explanatory' and v['words'] >= 250)
S = {g: stats(k) for g, k in G.items()}
S['unreadable'] = [k for k in L if k not in R or None in R[k]]
json.dump(S, open(sys.argv[3], 'w'), indent=1)
lines = []
for g, s in S.items():
    if g == 'unreadable': continue
    if s['n'] == 0: lines.append(f'{g}: n=0'); continue
    t = s['total10']
    lines.append(f"{g}: n={s['n']} words~{s['words_median']} | total/10 Mishkat {t['mishkat']} teacher {t['teacher']} bias {t['bias']:+} QWK {t['qwk']} exact {t['exact']} within1 {t['within1']}")
    lines.append('   ' + ' | '.join(f"{tr} qwk {s[tr]['qwk']} ex {s[tr]['exact']} bias {s[tr]['bias']:+} (hh {s[tr]['hh_qwk']}/{s[tr]['hh_exact']})" for tr in TR))
lines.append(f"unreadable replies: {len(S['unreadable'])}")
print('\n'.join(lines))
enc = lambda s: s.replace('%', '%25').replace('\r', '%0D').replace('\n', '%0A')
half = len(lines) // 2
print(f"::notice title=essay-types summary 1::{enc(chr(10).join(lines[:half]))}")
print(f"::notice title=essay-types summary 2::{enc(chr(10).join(lines[half:]))}")
rows = ['id,prompt,words,pred,human,r1,r2'] + [f"{k},{L[k]['prompt']},{L[k]['words']},{''.join(map(str, R.get(k) or ['x']))},{''.join(map(str, L[k]['y']))},{''.join('x' if v is None else str(v) for v in L[k]['r1'])},{''.join('x' if v is None else str(v) for v in L[k]['r2'])}" for k in L]
for i in range(0, len(rows), 140): print(f"::notice title=essay-types rows {i // 140 + 1}::{enc(chr(10).join(rows[i:i + 140]))}")
