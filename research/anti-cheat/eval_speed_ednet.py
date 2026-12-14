# Accuracy of the speed rule (track A's "speed": a right answer to a hard question in far less time than other students take on it
# AND than this student usually takes), with thresholds swept, on real response times.
# Source: EdNet KT1 (Santa, an English test-prep app; CC BY-NC 4.0, evaluation only): every answer with the time spent on it in ms.
# Only one-question items are used (EdNet gives a group's total time to every question of a passage group). An "exam" here is one
# sitting: a student's answers with no gap over 30 minutes, at least 10 questions.
# Innocent: the real sittings. Cheating: in a sitting of a below-median student, k hard questions (k = 2, 3 or 5) become right
# with a time of u x the question's median time, u from 0.15 to 0.5 (copying a neighbour's or a leaked answer still takes a few
# seconds to read the question and click).
# weakMax: only students whose overall accuracy is at most this (a strong student answering fast and right is normal).
# Usage: python3 eval_speed_ednet.py <kt1 parquet> <questions.csv> <out.json>
import json, sys
import numpy as np, pandas as pd

KT, QF, OUT = sys.argv[1:4]
rng = np.random.default_rng(11)
q = pd.read_csv(QF)
bsize = q.groupby('bundle_id').size()
single = set(q[q.bundle_id.map(bsize) == 1].question_id)
d = pd.read_parquet(KT, columns=['timestamp', 'question_id', 'elapsed_time', 'subject_id', 'is_correct'])
d = d.rename(columns={'subject_id': 'user'})
d['is_correct'] = d.is_correct.astype(int)
d['elapsed_time'] = d.elapsed_time.astype(float)
d = d[d.question_id.isin(single) & (d.elapsed_time >= 1000) & (d.elapsed_time <= 300_000)].copy()
d = d.sort_values(['user', 'timestamp'])
gap = d.groupby('user').timestamp.diff().fillna(10**12)
d['sit'] = (gap > 30 * 60 * 1000).groupby(d.user).cumsum()
size = d.groupby(['user', 'sit']).question_id.transform('size')
d = d[size >= 10]
med_t = d.groupby('question_id').elapsed_time.median(); pcor = d.groupby('question_id').is_correct.mean(); nq = d.groupby('question_id').size()
d['qmed'] = d.question_id.map(med_t); d['pc'] = d.question_id.map(pcor); d['qn'] = d.question_id.map(nq)
d = d[d.qn >= 30]  # a question's usual time needs enough takers
d['ratio'] = d.elapsed_time / d.qmed
# the student's own usual pace: median ratio over their OTHER sittings (their history), at least 20 answers
um = d.groupby('user').ratio.median(); un = d.groupby('user').size()
d['upace'] = d.user.map(um); d['un'] = d.user.map(un)
d = d[d.un >= 40]
acc = d.groupby('user').is_correct.mean(); d['uacc'] = d.user.map(acc)
sits = d.groupby(['user', 'sit'])
print('students', d.user.nunique(), 'sittings', sits.ngroups, 'answers', len(d), flush=True)

def events(df, hard, r_item, r_self, floor_ms, weak=1.0):
    return (df.uacc <= weak) & (df.is_correct == 1) & (df.pc <= hard) & (df.ratio <= r_item) & (df.ratio <= r_self * df.upace) & (df.elapsed_time <= df.qmed) & (df.elapsed_time >= floor_ms)

# cheating cases
keys = list(sits.groups.keys()); rng.shuffle(keys)
cheats = []
for k in keys:
    s = sits.get_group(k)
    if s.uacc.iloc[0] > acc.median(): continue
    hard = s[s.pc <= 0.6]
    if len(hard) < 2: continue
    m = int(rng.choice([2, 3, 5])); m = min(m, len(hard))
    u = float(rng.uniform(0.15, 0.5))
    idx = rng.choice(hard.index.to_numpy(), size=m, replace=False)
    s2 = s.copy(); s2.loc[idx, 'is_correct'] = 1; s2.loc[idx, 'elapsed_time'] = (s2.loc[idx, 'qmed'] * u).clip(lower=1500); s2['ratio'] = s2.elapsed_time / s2.qmed
    cheats.append((m, u, s2))
    if len(cheats) >= 4000: break
print('cheat sittings', len(cheats), flush=True)
res = {'students': int(d.user.nunique()), 'sittings': int(sits.ngroups), 'cheats': len(cheats), 'sweep': []}
print('median student accuracy', float(acc.median()), flush=True)
for weak in [1.0, float(acc.median()), 0.5]:
  for hard in [0.4, 0.55]:
    for r_item in [0.25, 0.35, 0.5]:
        for r_self in [0.5]:
            ev = events(d, hard, r_item, r_self, 1000, weak)
            per = ev.groupby([d.user, d.sit]).sum()
            cc = np.array([int(events(s2, hard, r_item, r_self, 1000, weak).sum()) for _, _, s2 in cheats])
            ms = np.array([m for m, _, _ in cheats]); us = np.array([u for _, u, _ in cheats])
            for K in [1, 2, 3, 4]:
                res['sweep'].append({'weakMax': weak, 'hardMax': hard, 'itemRatio': r_item, 'selfRatio': r_self, 'minCount': K,
                                     'innocent': [int((per >= K).sum()), int(len(per))], 'caught': [int((cc >= K).sum()), len(cc)],
                                     'byK': {str(m): [int((cc[ms == m] >= K).sum()), int((ms == m).sum())] for m in [2, 3, 5]},
                                     'fastCopy(u<0.3)': [int((cc[us < 0.3] >= K).sum()), int((us < 0.3).sum())]})
json.dump(res, open(OUT, 'w'), indent=1)
for r in res['sweep']:
    if r['minCount'] in (2, 3): print(r)
