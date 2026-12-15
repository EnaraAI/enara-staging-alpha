# Mishkat mid-length LoRA round (owner go, 15 Dec 2026; LMS track; branch claude/lms-mishkat-midlen-train, never merged, no PR).
# Builds, on the Actions runner only (never committed, never stored on Modal), the rows for ONE small LoRA round on top of r3 whose aim is
# to make r3 SEPARATE levels on 150-250-word Arabic essays:
#   pool        LAILA (pinned commit) minus the 200 re-check essays (never the 134 nor the 66), >= 120 words; every pool essay is
#               already in r3's training, so the round changes the weighting, not the data: levels are balanced per trait.
#   val         320 pool essays of 150-250 words (40 per LAILA prompt, seeded), kept OUT of this round's rows; used only to choose the
#               checkpoint (r3 trained on them, so this validation is optimistic for every candidate alike).
#   full        1,000 full-rubric rows (the LMS Arabic essay rubric in serving order, exactly the serving prompt), essays drawn with
#               probability proportional to the sum over traits of 1 / (share of the essay's level for that trait), at most 3 copies.
#   single      for each trait, 80 rows per level (0/1/2) with that criterion alone (drawn with replacement where a level is short),
#               so the rarer levels 0 and 2 are seen as often as level 1.
#   mix         r3's OTHER human-marked rows, rebuilt with r3's own builder (build_sft.py at r3's commit, read-only): AR-ASAG train
#               questions 300, AR-AES 200, ELLIPSE train 200. Never model-marked, synthetic, Saudi/DeepSeek, QAES or Egyptian-history rows.
#   Ordered pairs were left out: they need a pairwise prompt the service never sends, so they are not cheap in this recipe.
# Reasons in the replies are the level's own description, as in r3's training. Output: train.jsonl, val.jsonl, build-stats.json.
# Usage: LE_DATA=DIR python build_train.py --sft DIR_WITH_r3_build_sft.py --baseline summary.json --out DIR
import argparse, collections, importlib.util, json, os, random, sys
import numpy as np
sys.path.insert(0, os.path.join(os.path.dirname(os.path.abspath(__file__)), '..', 'mishkat-longessay'))
import common as C

ap = argparse.ArgumentParser(); ap.add_argument('--sft', required=True); ap.add_argument('--baseline', required=True); ap.add_argument('--out', required=True)
a = ap.parse_args(); os.makedirs(a.out, exist_ok=True)
SEED = C.SEED + 30; rs = random.Random(SEED)
N_FULL, N_PER_LEVEL, MIX = 1000, 80, {'arasag': 300, 'araes': 200, 'ellipse': 200}
VAL_PER_PROMPT = 40
words = lambda t: len(t.split())

laila = C.load_laila(); held = C.laila_heldout_ids()
assert len(held) == 200 and sum(r['heldout'] for r in laila) == 200
pool = sorted([r for r in laila if not r['heldout'] and words(r['text']) >= 120], key=lambda r: r['id'])
mid = [r for r in pool if 150 <= words(r['text']) <= 250]
val = []
for p in sorted({r['prompt_id'] for r in mid}):
    c = [r for r in mid if r['prompt_id'] == p]; rs.shuffle(c); val += c[:VAL_PER_PROMPT]
val_ids = {r['id'] for r in val}
T = [r for r in pool if r['id'] not in val_ids]


def row(r, codes, kind):
    req = C.lms_essay_request(r['prompt'], r['text']); req['rubric'] = [c for c in req['rubric'] if c['id'] in codes]
    msgs = C.build_messages(req)
    reply = {'criteria': {c: {'level': int(r['y'][c]), 'reason': C.ESSAY_AR[c][1][r['y'][c]]} for c in codes}}
    return {'messages': msgs + [{'role': 'assistant', 'content': json.dumps(reply, ensure_ascii=False)}],
            'meta': {'src': f'laila-{kind}', 'split': 'train', 'id': r['id'], 'labels': {c: int(r['y'][c]) for c in codes}, 'words': words(r['text'])}}


rows = []
# full-rubric rows, rarity-weighted
share = {t: np.bincount([r['y'][t] for r in T], minlength=3) / len(T) for t in C.TRAITS}
wt = np.array([sum(1 / share[t][r['y'][t]] for t in C.TRAITS) for r in T]); wt = wt / wt.sum()
npr = np.random.default_rng(SEED); copies = collections.Counter()
while sum(copies.values()) < N_FULL:
    i = int(npr.choice(len(T), p=wt))
    if copies[i] < 3: copies[i] += 1
for i, k in sorted(copies.items()):
    rows += [row(T[i], C.TRAITS, 'full')] * k
# single-criterion rows, balanced per level
for t in C.TRAITS:
    for lv in range(3):
        c = [r for r in T if r['y'][t] == lv]
        pick = rs.sample(c, N_PER_LEVEL) if len(c) >= N_PER_LEVEL else [rs.choice(c) for _ in range(N_PER_LEVEL)]
        rows += [row(r, [t], 'single') for r in pick]
# r3's other human-marked rows, with r3's own builder (read-only)
sys.path.insert(0, a.sft)
spec = importlib.util.spec_from_file_location('build_sft', f'{a.sft}/build_sft.py'); bs = importlib.util.module_from_spec(spec); spec.loader.exec_module(bs)
src = {'arasag': bs.arasag()[0], 'araes': bs.araes(), 'ellipse': bs.ellipse(a.baseline)[0]}
for k, n in MIX.items():
    c = [e for e in src[k] if e['meta']['split'] == 'train' and len(e['messages'][1]['content']) <= 9000]
    rows += rs.sample(c, min(n, len(c)))
rs.shuffle(rows)

# guards
bad_ids = [r['meta']['id'] for r in rows if r['meta']['src'].startswith('laila') and (r['meta']['id'] in held or r['meta']['id'] in val_ids)]
assert not bad_ids, f'held-out or validation essay in the rows: {bad_ids[:5]}'
assert {r['meta']['src'] for r in rows} <= {'laila-full', 'laila-single', 'arasag', 'araes', 'ellipse'}
with open(f'{a.out}/train.jsonl', 'w') as f:
    for r in rows: f.write(json.dumps(r, ensure_ascii=False) + '\n')
with open(f'{a.out}/val.jsonl', 'w') as f:
    for r in val: f.write(json.dumps({'id': f"val:{r['id']}", 'group': 'val', 'labels': r['y'], 'req': C.lms_essay_request(r['prompt'], r['text'])}, ensure_ascii=False) + '\n')
lvl = lambda kind: {t: np.bincount([r['meta']['labels'][t] for r in rows if r['meta']['src'] == kind and t in r['meta']['labels']], minlength=3).tolist() for t in C.TRAITS}
stats = {'rows': len(rows), 'bySource': dict(collections.Counter(r['meta']['src'] for r in rows)), 'pool': len(pool), 'trainPool': len(T), 'val': len(val),
         'valByPrompt': dict(collections.Counter(r['prompt_id'] for r in val)), 'levelsFull': lvl('laila-full'), 'levelsSingle': lvl('laila-single'),
         'poolLevels': {t: np.bincount([r['y'][t] for r in T], minlength=3).tolist() for t in C.TRAITS},
         'fullWords': {'p10': float(np.percentile([r['meta']['words'] for r in rows if r['meta']['src'] == 'laila-full'], 10)),
                       'p50': float(np.percentile([r['meta']['words'] for r in rows if r['meta']['src'] == 'laila-full'], 50)),
                       'p90': float(np.percentile([r['meta']['words'] for r in rows if r['meta']['src'] == 'laila-full'], 90))},
         'chars': sum(len(m['content']) for r in rows for m in r['messages'])}
json.dump(stats, open(f'{a.out}/build-stats.json', 'w'), indent=1); print(json.dumps(stats))
