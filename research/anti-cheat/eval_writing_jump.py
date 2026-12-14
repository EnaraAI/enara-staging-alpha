# writing_level_jump on real Mishkat7B trait scores (lms-test run 46917923146, the Mishkat simulation: 120 simulated Arabic
# students, 3 answers each, graded by the live engine). For each answer, the student's "language level" on that answer is the
# share of the language traits earned (grammar_accuracy, mechanics, and vocabulary_range / organisation on essays); the jump is
# this level minus the mean of the student's other answers. Innocent: every real answer. Cheating: a below-middle student's
# answer is swapped for the answer of the classmate with the best level on that question (outside help / a stronger writer).
# Usage: python3 eval_writing_jump.py <simds.json> <mishkat-sim-results.json> <out.json>
import json, sys, collections
import numpy as np

ds = json.load(open(sys.argv[1])); recs = json.load(open(sys.argv[2]))['records']
ans = {a['id']: a for a in ds['answers']}
LANG = {'grammar_accuracy', 'mechanics', 'vocabulary_range', 'organisation'}
lvl = {}
for r in recs:
    if r.get('pass') != 1 or not r.get('criteria'): continue
    c = [x for x in r['criteria'] if x['code'] in LANG]
    lvl[r['answerId']] = sum(x['points'] for x in c) / sum(x['max'] for x in c)
by_st = collections.defaultdict(list)
for aid, v in lvl.items(): by_st[ans[aid]['studentId']].append(aid)
by_q = collections.defaultdict(list)
for aid in lvl: by_q[(ans[aid]['classKey'], ans[aid]['questionId'])].append(aid)

inn, che = [], []
for st, aids in by_st.items():
    if len(aids) < 3: continue
    for aid in aids:
        prior = [lvl[x] for x in aids if x != aid]
        base = float(np.mean(prior))
        inn.append(lvl[aid] - base)
        if base <= 0.5:
            others = [x for x in by_q[(ans[aid]['classKey'], ans[aid]['questionId'])] if ans[x]['studentId'] != st]
            best = max(lvl[x] for x in others)
            che.append(best - base)
inn, che = np.array(inn), np.array(che)
res = {'students': sum(1 for v in by_st.values() if len(v) >= 3), 'innocent': len(inn), 'cheat': len(che), 'sweep': []}
for t in [0.3, 0.4, 0.5, 0.6, 0.7]:
    res['sweep'].append({'jump': t, 'innocentFlagged': int((inn >= t).sum()), 'caught': int((che >= t).sum())})
res['innocentJumpQuantiles'] = {str(q): float(np.quantile(inn, q)) for q in [0.5, 0.9, 0.95, 0.99, 1.0]}
json.dump(res, open(sys.argv[3], 'w'), indent=1)
print(json.dumps(res, indent=1))
