# Mishkat short answers vs DeepSeek (owner go 15 Dec 2026, 6:16 PM Cairo; LMS track; branch claude/lms-mishkat-sa-train, never merged).
# Builds, on the Actions runner only (never committed, never stored on Modal), the per-point rows of the small LoRA round on r3
# (PLAN_SA.md, step 1), from the 13 TRAINING questions of the Egyptian short-answer set (mishkatSaSplit.ts; test and validation questions
# never appear) and r3's own human-marked rows:
#   certain   mark 0 -> every point absent (label 0); mark 5 -> every point present (label 1, each point in 2 wordings so the two labels
#             are about even). One wording per row, drawn with a seed from v1-v5 (the served requests, built by mishkatSaSplit.ts).
#   soft      (config B only) answers marked 0.5-4.5: one row per point, target P(1) = mark / 5 at the level digit (answer-level soft
#             target; the trainer uses a soft cross-entropy on the digit only). 1,500 rows drawn with a seed.
#   mix       r3's other human-marked rows, rebuilt with r3's builder (build_sft.py at r3's commit, read-only): AR-ASAG train 300,
#             LAILA outside the 200 re-check essays 150.
# No word-overlap guesses, no cross-question negatives, no model-made or DeepSeek labels.
# Usage: python build_sa.py --priv DIR (train-points.jsonl) --sft DIR_WITH_r3_build_sft.py --baseline summary.json --out DIR
import argparse, collections, importlib.util, json, os, random, sys
sys.path.insert(0, os.path.join(os.path.dirname(os.path.abspath(__file__)), '..', 'mishkat-longessay'))
import common as C

TEST_Q, VAL_Q = {'3', '6', '16', '17', '22'}, {'1', '8', '19', '21'}
REASON = ['لا تذكر الإجابة هذه النقطة.', 'تذكر الإجابة هذه النقطة.']
N_SOFT, MIX = 1500, {'arasag': 300, 'laila': 150}
VARS = ['v1', 'v2', 'v3', 'v4', 'v5']


def reply(level):
    return json.dumps({'criteria': {'point_1': {'level': int(level), 'reason': REASON[int(level)]}}}, ensure_ascii=False)


def row(d, label, kind, soft=None):
    m = C.build_messages(d['req'])
    meta = {'src': kind, 'split': 'train', 'id': f"ex-{d['row']}-p{d['k'] + 1}-{d['v']}", 'q': d['q'], 'mark': d['mark'], 'variant': d['v'], 'labels': {'point_1': int(label)}}
    if soft is not None: meta['soft'] = round(soft, 4)
    return {'messages': m + [{'role': 'assistant', 'content': reply(label)}], 'meta': meta}


def main():
    ap = argparse.ArgumentParser(); ap.add_argument('--priv', required=True); ap.add_argument('--sft', required=True); ap.add_argument('--baseline', required=True); ap.add_argument('--out', required=True)
    a = ap.parse_args(); os.makedirs(a.out, exist_ok=True); rs = random.Random(20261220)
    by = collections.defaultdict(dict)   # (row, k) -> {variant: line}
    for l in open(f'{a.priv}/train-points.jsonl'):
        d = json.loads(l)
        assert d['q'] not in TEST_Q and d['q'] not in VAL_Q, f"question {d['q']} must not be trained on"
        by[(d['row'], d['k'])][d['v']] = d
    keys = sorted(by)
    certain, soft = [], []
    for key in keys:
        vs = by[key]; d0 = vs['v1']
        if d0['mark'] == 0: certain.append(row(vs[rs.choice(VARS)], 0, 'ex-certain'))
        elif d0['mark'] == 5:
            for v in rs.sample(VARS, 2): certain.append(row(vs[v], 1, 'ex-certain'))
    mids = [k for k in keys if 0 < by[k]['v1']['mark'] < 5]
    for key in sorted(rs.sample(mids, min(N_SOFT, len(mids)))):
        d = by[key][rs.choice(VARS)]; q = d['mark'] / 5
        soft.append(row(d, 1 if q >= 0.5 else 0, 'ex-soft', soft=q))
    # r3's other human-marked rows (r3's own builder, read-only)
    sys.path.insert(0, a.sft)
    spec = importlib.util.spec_from_file_location('build_sft', f'{a.sft}/build_sft.py'); bs = importlib.util.module_from_spec(spec); spec.loader.exec_module(bs)
    held = C.laila_heldout_ids()
    pools = {'arasag': [e for e in bs.arasag()[0] if e['meta']['split'] == 'train'],
             'laila': [e for e in bs.laila_train(a.baseline) if str(e['meta']['id']) not in held and len(e['messages'][1]['content']) <= 9000]}
    mix = []
    for k, n in MIX.items(): mix += rs.sample(pools[k], min(n, len(pools[k])))
    assert not any(e['meta']['src'] == 'laila' and str(e['meta']['id']) in held for e in mix), 'a LAILA-200 essay is in the mix'
    cfg = {'A': certain + mix, 'B': certain + soft + mix}
    for name, rows in cfg.items():
        rows = list(rows); random.Random(7).shuffle(rows)
        with open(f'{a.out}/train-{name}.jsonl', 'w') as f:
            for r in rows: f.write(json.dumps(r, ensure_ascii=False) + '\n')
    cnt = lambda rows: dict(collections.Counter(f"{r['meta']['src']}:{r['meta'].get('labels', {}).get('point_1', '-')}" for r in rows))
    stats = {'certain': cnt(certain), 'soft': len(soft), 'softTargets': dict(collections.Counter(r['meta']['soft'] for r in soft)), 'mix': dict(collections.Counter(e['meta']['src'] for e in mix)),
             'rowsA': len(cfg['A']), 'rowsB': len(cfg['B']), 'variants': dict(collections.Counter(r['meta']['variant'] for r in certain + soft)),
             'questions': sorted({r['meta']['q'] for r in certain + soft}, key=int), 'chars': {k: sum(len(m['content']) for r in v for m in r['messages']) for k, v in cfg.items()}}
    json.dump(stats, open(f'{a.out}/build-stats.json', 'w'), indent=1); print(json.dumps(stats))


if __name__ == '__main__':
    main()
