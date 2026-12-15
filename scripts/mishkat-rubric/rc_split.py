# Fixed split for rubric-conditioned marking, written BEFORE any scoring (ids only, no text, no marks). Usage: LE_DATA=... python rc_split.py
#   qaes   the 50 dev essays only: sorted by the human total, positions 0-1 of every 5 -> pick (20), the rest -> held (30). Stratified.
#   laila  LAILA outside the 200 (r3 trained on these: in-style reference only): per prompt, seeded; pick 8, held 19 (64 / 152 in all).
#          Essays over 9,000 characters are left out (r3's own cut).
#   laila200  all 200 re-check essays: the final once-only report row (nothing is chosen on it).
#   egypt  pick: the 13 non-test, non-validation questions, 12 answers each (r3 never saw them); held: dev questions 1, 8, 19, 21,
#          50 answers each, 10 per teacher-mark bin (shortfall filled at random). The test questions 3/6/16/17/22 are never loaded.
#   arasag the AR-ASAG questions r3 held out (every 10th): per question, seeded, 40% pick / 60% held.
import json, os, random, sys
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import rc_common as C

r = random.Random(C.SEED)
out = {'seed': C.SEED}
q = C.load_qaes50(with_text=False)
q = sorted(q, key=lambda x: (sum(x['y'].values()), int(x['id'])))
out['qaes'] = {'pick': sorted([x['id'] for i, x in enumerate(q) if i % 5 < 2], key=int), 'held': sorted([x['id'] for i, x in enumerate(q) if i % 5 >= 2], key=int)}

L = C.load_laila(); pick, held = [], []
for p in sorted({x['prompt_id'] for x in L}):
    pool = sorted([x['id'] for x in L if x['prompt_id'] == p and not x['is200'] and len(x['text']) <= 9000], key=int); r.shuffle(pool)
    pick += pool[:8]; held += pool[8:27]
out['laila'] = {'pick': sorted(pick, key=int), 'held': sorted(held, key=int)}
out['laila200'] = {'final': sorted([x['id'] for x in L if x['is200']], key=int)}

E = C.load_egypt(); qs = sorted({x['q'] for x in E}, key=int)
train_q = [x for x in qs if x not in C.EGY_DEV_Q]
assert not (set(qs) & C.EGY_TEST_Q) and len(train_q) == 13, (qs, train_q)
BINS = [(0, 1), (1.5, 2.5), (3, 3.5), (4, 4.5), (5, 5)]


def draw(pool, n):
    pool = sorted(pool, key=lambda x: x['row']); take = []
    for lo, hi in BINS:
        b = [x for x in pool if lo <= x['mark'] <= hi]; r.shuffle(b); take += b[:n // len(BINS)]
    rest = [x for x in pool if x not in take]; r.shuffle(rest); take += rest[:n - len(take)]
    return take


out['egypt'] = {'pick': sorted([x['row'] for qq in train_q for x in draw([y for y in E if y['q'] == qq], 12)]),
                'held': sorted([x['row'] for qq in C.EGY_DEV_Q for x in draw([y for y in E if y['q'] == qq], 50)]),
                'pick_questions': train_q, 'held_questions': C.EGY_DEV_Q}
A = C.load_arasag(); pick, held = [], []
for qi in sorted({x['qi'] for x in A}):
    ids = [x['id'] for x in A if x['qi'] == qi]; r.shuffle(ids); k = round(len(ids) * 0.4)
    pick += ids[:k]; held += ids[k:]
out['arasag'] = {'pick': sorted(pick, key=lambda s: int(s.split('-')[1])), 'held': sorted(held, key=lambda s: int(s.split('-')[1])), 'questions': sorted({x['qi'] for x in A})}
json.dump(out, open(os.path.join(os.path.dirname(os.path.abspath(__file__)), 'split.json'), 'w'), indent=1)
print({k: {kk: len(vv) for kk, vv in v.items() if isinstance(vv, list)} for k, v in out.items() if isinstance(v, dict)})
