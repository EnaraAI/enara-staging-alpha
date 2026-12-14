# Root cause for the speed rule: track A's rules-v1 numbers exactly (a right answer to a hard question in at most 35% of the usual
# time for that question AND at most 50% of the student's own median time in this sitting; hard = at most 40% of takers right;
# low 1, medium 2, high 3 such answers), on real EdNet response times (as eval_speed_ednet.py; evaluation only, never committed).
# Copiers: in a sitting, k hard questions (1, 2, 3, 5) become right with a time of u x the question's usual time. Nobody knows u for
# real copying, so the catch rate is reported for each u band: 0.1-0.2 (pasting a known answer), 0.2-0.35, 0.35-0.5, 0.5-0.8
# (reading the question, then a neighbour's sheet), 0.8-1.2 (copying at normal pace).
# Usage: python3 diag_speed_ednet.py <kt1 parquet> <questions.csv> <out.json>
import json, sys
import numpy as np, pandas as pd

KT, QF, OUT = sys.argv[1:4]
rng = np.random.default_rng(13)
q = pd.read_csv(QF)
bsize = q.groupby('bundle_id').size(); single = set(q[q.bundle_id.map(bsize) == 1].question_id)
d = pd.read_parquet(KT, columns=['timestamp', 'question_id', 'elapsed_time', 'subject_id', 'is_correct']).rename(columns={'subject_id': 'user'})
d['is_correct'] = d.is_correct.astype(int); d['elapsed_time'] = d.elapsed_time.astype(float)
d = d[d.question_id.isin(single) & (d.elapsed_time >= 1000) & (d.elapsed_time <= 300_000)].sort_values(['user', 'timestamp'])
gap = d.groupby('user').timestamp.diff().fillna(10**12)
d['sit'] = (gap > 30 * 60 * 1000).groupby(d.user).cumsum()
d = d[d.groupby(['user', 'sit']).question_id.transform('size') >= 10]
d['qmed'] = d.question_id.map(d.groupby('question_id').elapsed_time.median()); d['pc'] = d.question_id.map(d.groupby('question_id').is_correct.mean())
d = d[d.question_id.map(d.groupby('question_id').size()) >= 30].copy()
d['own'] = d.groupby(['user', 'sit']).elapsed_time.transform('median')
d['uacc'] = d.user.map(d.groupby('user').is_correct.mean())
print('sittings', d.groupby(['user', 'sit']).ngroups, 'answers', len(d), flush=True)

def events(et, qmed, own, ok, pc):
    return (ok == 1) & (pc <= 0.4) & (et <= 0.35 * qmed) & (et <= 0.5 * own)
d['ev'] = events(d.elapsed_time, d.qmed, d.own, d.is_correct, d.pc)
per = d.groupby(['user', 'sit']).ev.sum()
res = {'sittings': int(len(per)), 'innocent': {f'>={K}': [int((per >= K).sum()), int(len(per))] for K in [1, 2, 3]}}
med_acc = float(d.groupby('user').is_correct.mean().median())
weak_s = d[d.uacc <= med_acc].groupby(['user', 'sit']).ev.sum()
res['innocentBelowMedian'] = {f'>={K}': [int((weak_s >= K).sum()), int(len(weak_s))] for K in [1, 2, 3]}
# why innocents fire: fast right answers to hard questions are often quick guesses
fast_hard = d[(d.pc <= 0.4) & (d.elapsed_time <= 0.35 * d.qmed)]
res['fastHardAnswersRightRate'] = round(float(fast_hard.is_correct.mean()), 3)
res['hardAnswersRightRate'] = round(float(d[d.pc <= 0.4].is_correct.mean()), 3)

groups = list(d.groupby(['user', 'sit']).groups.items()); rng.shuffle(groups)
U = [(0.1, 0.2), (0.2, 0.35), (0.35, 0.5), (0.5, 0.8), (0.8, 1.2)]
tab = {f'k={k}': {f'u {a}-{b}': [0, 0, 0, 0] for a, b in U} for k in [1, 2, 3, 5]}
n = 0
for key, idx in groups:
    s = d.loc[idx]
    if s.uacc.iloc[0] > med_acc: continue
    hard = s.index[s.pc <= 0.4].to_numpy()
    if len(hard) < 5: continue
    for k in [1, 2, 3, 5]:
        for a, b in U:
            pick = rng.choice(hard, size=k, replace=False); u = rng.uniform(a, b)
            et = s.elapsed_time.copy(); ok = s.is_correct.copy()
            et.loc[pick] = (s.qmed.loc[pick] * u).clip(lower=1000); ok.loc[pick] = 1
            own = et.median()
            c = int(events(et, s.qmed, own, ok, s.pc).sum())
            r = tab[f'k={k}'][f'u {a}-{b}']; r[3] += 1
            for i, K in enumerate([1, 2, 3]): r[i] += int(c >= K)
    n += 1
    if n >= 2000: break
res['copiers'] = {k: {u: {'low(>=1)': [v[0], v[3]], 'medium(>=2)': [v[1], v[3]], 'high(>=3)': [v[2], v[3]]} for u, v in t.items()} for k, t in tab.items()}
json.dump(res, open(OUT, 'w'), indent=1)
print(json.dumps(res, indent=1))
