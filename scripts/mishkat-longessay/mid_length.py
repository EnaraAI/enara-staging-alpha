# Mid-length check: r3 on the LAILA essays it never trained on (the 200 re-check essays; r3's builder trains on LAILA minus exactly these),
# split by length (whitespace word count): 150-250 words (Egyptian / Saudi school compositions), > 250, < 150, all.
# r3 levels come from stage 1's GPU job (no new inference). Variants: r3 raw (argmax), r3 raw + checks v1, + checks v2, + checks v2 without
# the near-duplicate part. Checks: off-topic or copy -> task 0; length rule -> organisation at most 1 (same rules as stage 1).
# Usage: python mid_length.py EVAL_V1.json EVAL_V2.json R3_PROBS.jsonl OUT.json
import json, os, sys
import numpy as np
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import common as C

ev1, ev2, r3_path, out_path = sys.argv[1:5]
L = {r['id']: r for r in C.load_laila() if r['heldout']}
assert len(L) == 200
R3 = {}
for l in open(r3_path):
    d = json.loads(l)
    if d['id'].startswith('laila_test:'):
        lv = {}
        for c in d['criteria']:
            v = c['level_index']
            if v is None and c.get('probs'): v = int(np.argmax(c['probs']))   # unreadable JSON: the greedy digit
            lv[c['id']] = v
        R3[d['id'].split(':', 1)[1]] = lv
assert set(R3) == set(L), 'an essay of the 200 is missing from the GPU job'
CH = {}
for tag, p in (('v1', ev1), ('v2', ev2)):
    CH[tag] = {r['id']: r['checks'] for r in json.load(open(p))['sets']['laila_test']['records']}


def with_checks(lv, ch, near_dup_ok=True):
    lv = dict(lv)
    copy = ch['copy']
    if not near_dup_ok and copy and ch['near_dup'] >= 0.5 and ch['prompt_copy_5g'] < 0.1:
        copy = False   # copy flag came only from the near-duplicate part (web markers are not stored separately; v2 web markers fired on none)
    if copy or ch['offtopic']: lv['task_completion'] = 0
    for t, sh in ch['short'].items():
        if sh and lv[t] > 1: lv[t] = 1
    return lv


variants = {
    'r3_raw': lambda i: R3[i],
    'r3+checks_v1': lambda i: with_checks(R3[i], CH['v1'][i]),
    'r3+checks_v2': lambda i: with_checks(R3[i], CH['v2'][i]),
    'r3+checks_v2_no_neardup': lambda i: with_checks(R3[i], CH['v2'][i], near_dup_ok=False),
}
words = {i: len(L[i]['text'].split()) for i in L}
buckets = {'150-250 words': lambda w: 150 <= w <= 250, 'over 250 words': lambda w: w > 250, 'under 150 words': lambda w: w < 150, 'all 200': lambda w: True}
OUT = {'n_words': {b: sum(f(w) for w in words.values()) for b, f in buckets.items()}, 'sets': {}}
for b, f in buckets.items():
    ids = sorted(i for i in L if f(words[i])); n = len(ids)
    res = {'n': n, 'traits': {}}
    for t in C.TRAITS:
        h = np.array([L[i]['y'][t] for i in ids])
        tr = {'human_dist': np.bincount(h, minlength=3).tolist(), 'human_max_share': float(np.bincount(h, minlength=3).max() / n)}
        for v, fn in variants.items():
            p = np.array([fn(i)[t] for i in ids])
            tr[v] = {'qwk': C.qwk(h, p), 'ci': C.boot_ci(lambda idx: C.qwk(h[idx], p[idx]), n), 'exact': float((h == p).mean()),
                     'dist': np.bincount(p, minlength=3).tolist(), 'max_share': float(np.bincount(p, minlength=3).max() / n)}
        pairs = [(L[i]['h2'][t][0], L[i]['h2'][t][1]) for i in ids if None not in L[i]['h2'][t]]
        a = np.array([x for x, _ in pairs]); c = np.array([y for _, y in pairs])
        tr['humans_r1_r2'] = {'n': len(pairs), 'qwk': C.qwk(a, c), 'ci': C.boot_ci(lambda idx: C.qwk(a[idx], c[idx]), len(pairs))}
        res['traits'][t] = tr
    OUT['sets'][b] = res
json.dump(OUT, open(out_path, 'w'), indent=1)
SH = {'task_completion': 'Task', 'grammar_accuracy': 'Grammar', 'vocabulary_range': 'Vocab', 'organisation': 'Org', 'mechanics': 'Mech'}
for b, res in OUT['sets'].items():
    print(f"\n### {b} (n = {res['n']})\n")
    print('| | ' + ' | '.join(SH[t] for t in C.TRAITS) + ' |'); print('|---|' + '---|' * 5)
    for v in variants:
        print(f'| {v} | ' + ' | '.join(f"{res['traits'][t][v]['qwk']:.2f} [{res['traits'][t][v]['ci'][0]:.2f}, {res['traits'][t][v]['ci'][1]:.2f}]" for t in C.TRAITS) + ' |')
    print('| humans r1 vs r2 | ' + ' | '.join(f"{res['traits'][t]['humans_r1_r2']['qwk']:.2f} [{res['traits'][t]['humans_r1_r2']['ci'][0]:.2f}, {res['traits'][t]['humans_r1_r2']['ci'][1]:.2f}]" for t in C.TRAITS) + ' |')
    print('| level shares 0/1/2: r3 raw | ' + ' | '.join('/'.join(f"{x / res['n']:.0%}" for x in res['traits'][t]['r3_raw']['dist']) for t in C.TRAITS) + ' |')
    print('| level shares: humans | ' + ' | '.join('/'.join(f"{x / res['n']:.0%}" for x in res['traits'][t]['human_dist']) for t in C.TRAITS) + ' |')
    print('| level shares: r3 + checks v2 | ' + ' | '.join('/'.join(f"{x / res['n']:.0%}" for x in res['traits'][t]['r3+checks_v2']['dist']) for t in C.TRAITS) + ' |')
