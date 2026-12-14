# Second opinion on the "innocent" pairs the detector raises. The real corpora contain real copying (identical typos and all), so a
# raised "innocent" pair is not always a false alarm. DeepSeek (judge_pairs.mjs) reads each pair blind and says whether the two
# answers were copied from each other, copied from the same outside text, or written independently.
# Pairs sent (all with 15+ words, shuffled, no labels in the file):
#   - every innocent pair the candidate rules could raise (e5s excess >= 0.03, or excess + rareExcess/2 >= 0.13; essays 40+ words
#     from 0.02 / 0.05), LAILA left out (its licence forbids publishing it; its raised pairs stay counted as false alarms);
#   - a check set so the judge itself can be scored: 100 synthetic copies (25 per level) and 100 innocent pairs on the same
#     questions picked at random from the middle of the similarity range (same topic, not raised).
# The labels stay in a local file next to the output (never committed).
# Usage: python3 make_judge_jobs.py <written.json> <jobs.json> <copies.json> <pairs.json> <out jobs.json> <out labels.json>
import json, sys, random
import numpy as np

W, JOBS, COPIES, PAIRS, OUT, LAB = sys.argv[1:7]
rng = random.Random(5)
w = json.load(open(W)); cls = {c['id']: c for c in w['classes']}
ans = {a['id']: (c['id'], a['text']) for c in w['classes'] for a in c['answers']}
d = json.load(open(PAIRS)); LV = len(d['columns'])  # positives: features, then level, job
jobs = {j['id']: j for j in json.load(open(JOBS))['jobs']}
copies = {(c['jobId'], c['level']): c['text'] for c in json.load(open(COPIES))['copies']}

def cand(r):
    if r[7] < 15 or r[0].startswith('laila'): return False
    ex, rex = r[5], r[11]
    return ex >= 0.03 or ex + rex / 2 >= 0.13 or (r[7] >= 40 and (ex >= 0.02 or ex + rex / 2 >= 0.05))
items, labels = [], {}
def add(kind, c, ta, tb, meta):
    i = f'p{len(items):04d}'
    if rng.random() < 0.5: ta, tb = tb, ta
    items.append({'id': i, 'lang': c['lang'], 'question': c['question'], 'reference': c.get('reference'), 'a': ta, 'b': tb})
    labels[i] = {'set': kind, **meta}
for r in d['innocent']:
    if cand(r):
        c = cls[r[0]]
        add('raised', c, ans[r[8]][1], ans[r[9]][1], {'cls': r[0], 'lang': r[1], 'ex': r[5], 'rex': r[11], 'lex': r[6], 'w': r[7], 'pair': [r[8], r[9]]})
n_raised = len(items)
pos = [r for r in d['positives'] if r[7] >= 15 and not r[0].startswith('laila')]
for lv in ['light', 'paraphrase', 'heavy', 'blend']:
    for r in rng.sample([p for p in pos if p[LV] == lv], 25):
        j = jobs[r[LV + 1]]; c = cls[j['classId']]
        add('copy', c, j['sourceText'], copies[(r[LV + 1], lv)], {'cls': r[0], 'lang': r[1], 'level': lv, 'ex': r[5], 'rex': r[11], 'lex': r[6], 'w': r[7]})
mid = [r for r in d['innocent'] if r[7] >= 15 and not r[0].startswith('laila') and not cand(r) and 0.0 <= r[5] <= 0.02]
for r in rng.sample(mid, 100):
    add('quiet', cls[r[0]], ans[r[8]][1], ans[r[9]][1], {'cls': r[0], 'lang': r[1], 'ex': r[5], 'rex': r[11], 'lex': r[6], 'w': r[7]})
order = list(range(len(items))); rng.shuffle(order)
items = [items[k] for k in order]
att = ('Answers: AR-ASAG (Ouahrani & Bennouar, CC BY 4.0), AR-AES (Ghazawi et al., CC BY 4.0), SciEntsBank (Dzikovska et al., CC BY 4.0), '
       'PERSUADE 2.0 (Crossley et al., CC BY 4.0), the ENARA lms-test Mishkat simulation (synthetic), and synthetic copies written by DeepSeek.')
json.dump({'attribution': att, 'pairs': items}, open(OUT, 'w'), ensure_ascii=False)
json.dump(labels, open(LAB, 'w'), ensure_ascii=False)
print('raised', n_raised, 'total', len(items), 'by lang', {l: sum(1 for x in items if x['lang'] == l) for l in ['ar', 'en']})
