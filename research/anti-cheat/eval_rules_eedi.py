# Accuracy of two rule flags (track A's weak_but_correct and score_jump; the rules as described in the plan, with thresholds swept
# here) on real pupils' histories. Source: Eedi (as prep_mcq.py): every pupil's quizzes over time, the topic of each question.
#   score_jump       a quiz score far above the pupil's own recent quizzes.
#   weak_but_correct the pupil was weak on the question's topic before this quiz (few right on it before), the question is hard
#                    (most pupils get it wrong), and the pupil got it right; counted per quiz.
# Innocent: the real histories as they are. Cheating: in a quiz, the pupil copies a share f of answers from a stronger classmate in
# the same class and quiz (real classmate answers), f in {0.5, 0.8, 1.0}.
# Usage: python3 eval_rules_eedi.py <eedi data dir> <eedi_merged.parquet> <out.json> [pupils=30000]
import json, sys, ast, random
import numpy as np, pandas as pd

DATA, SRC, OUT = sys.argv[1], sys.argv[2], sys.argv[3]
NP = int(sys.argv[4]) if len(sys.argv) > 4 else 30000
rng = np.random.default_rng(5)
d = pd.read_parquet(SRC, columns=['QuestionId', 'UserId', 'IsCorrect', 'AnswerValue', 'GroupId', 'QuizId', 'DateAnswered']).dropna(subset=['QuizId', 'GroupId'])
d['QuizId'] = d.QuizId.astype('int64'); d['GroupId'] = d.GroupId.astype('int64')
d['t'] = pd.to_datetime(d.DateAnswered)
# question difficulty over everyone, and its topic (the deepest subject tag)
qm = pd.read_csv(f'{DATA}/metadata/question_metadata_task_1_2.csv'); sm = pd.read_csv(f'{DATA}/metadata/subject_metadata.csv')
lvl = dict(zip(sm.SubjectId, sm.Level))
qm['topic'] = qm.SubjectId.apply(lambda s: max(ast.literal_eval(s), key=lambda x: lvl.get(x, -1)))
topic = dict(zip(qm.QuestionId, qm.topic))
pc = d.groupby('QuestionId').IsCorrect.mean()
d['topic'] = d.QuestionId.map(topic); d['pc'] = d.QuestionId.map(pc)
# pupils with a real history: at least 6 quizzes of 8+ questions
att = d.groupby(['UserId', 'QuizId']).agg(n=('IsCorrect', 'size'), t=('t', 'min')).reset_index()
att = att[att.n >= 8]
cnt = att.groupby('UserId').size()
users = cnt[cnt >= 6].index.to_numpy()
users = rng.choice(users, size=min(NP, len(users)), replace=False)
d = d[d.UserId.isin(set(users.tolist()))]
att = att[att.UserId.isin(set(users.tolist()))]
print('pupils', len(users), 'answers', len(d), 'quiz attempts', len(att), flush=True)

# prior topic record before each quiz (answers of the same quiz never count)
tq = d.groupby(['UserId', 'topic', 'QuizId']).agg(n=('IsCorrect', 'size'), c=('IsCorrect', 'sum'), t=('t', 'min')).reset_index().sort_values(['UserId', 'topic', 't'])
g = tq.groupby(['UserId', 'topic'])
tq['pn'] = g.n.cumsum() - tq.n; tq['pcorr'] = g.c.cumsum() - tq.c
d = d.merge(tq[['UserId', 'topic', 'QuizId', 'pn', 'pcorr']], on=['UserId', 'topic', 'QuizId'], how='left')

# per quiz attempt: score, prior scores
qa = d.groupby(['UserId', 'QuizId', 'GroupId']).agg(n=('IsCorrect', 'size'), c=('IsCorrect', 'sum'), t=('t', 'min')).reset_index()
qa = qa[qa.n >= 8].sort_values(['UserId', 't'])
qa['score'] = qa.c / qa.n
def prior_stats(s):
    out_m, out_s, out_k = [], [], []
    hist = []
    for v in s:
        h = hist[-5:]
        out_m.append(np.mean(h) if h else np.nan); out_s.append(np.std(h) if len(h) >= 2 else np.nan); out_k.append(len(hist)); hist.append(v)
    return pd.DataFrame({'pm': out_m, 'ps': out_s, 'pk': out_k}, index=s.index)
ps = qa.groupby('UserId', group_keys=False).score.apply(prior_stats)
qa = qa.join(ps)
qa = qa[qa.pk >= 3]
print('quiz attempts with 3+ earlier quizzes', len(qa), flush=True)

# weak_but_correct events per attempt
def wbc_count(df, weak_max, prior_min, hard_max):
    weak = (df.pn >= prior_min) & ((df.pcorr / df.pn.clip(lower=1)) <= weak_max)
    return ((weak) & (df.pc <= hard_max) & (df.IsCorrect == 1))

# cheating: copy from a stronger classmate in the same class and quiz
key = d.set_index(['UserId', 'QuizId'])
cls = d.groupby(['GroupId', 'QuizId'])
cheat_rows = []
sample = qa.sample(n=min(6000, len(qa)), random_state=3)
for _, r in sample.iterrows():
    mates = cls.get_group((r.GroupId, r.QuizId)) if (r.GroupId, r.QuizId) in cls.groups else None
    if mates is None: continue
    sc = mates.groupby('UserId').IsCorrect.mean()
    stronger = sc[(sc.index != r.UserId) & (sc > r.score + 0.2)]
    if stronger.empty: continue
    src = rng.choice(stronger.index.to_numpy())
    own = mates[mates.UserId == r.UserId].set_index('QuestionId'); srcd = mates[mates.UserId == src].set_index('QuestionId')
    f = rng.choice([0.5, 0.8, 1.0])
    new = own.copy()
    for q in new.index:
        if q in srcd.index and rng.random() < f: new.loc[q, 'IsCorrect'] = srcd.loc[q, 'IsCorrect']
    cheat_rows.append({'UserId': r.UserId, 'QuizId': r.QuizId, 'f': float(f), 'score': float(new.IsCorrect.mean()), 'pm': r.pm, 'ps': r.ps, 'pk': r.pk, 'ans': new.reset_index()})
print('cheat cases', len(cheat_rows), flush=True)

res = {'pupils': int(len(users)), 'attempts': int(len(qa)), 'cheats': len(cheat_rows), 'score_jump': [], 'weak_but_correct': []}
# --- score_jump sweep ---
cj = pd.DataFrame([{k: v for k, v in c.items() if k != 'ans'} for c in cheat_rows])
for J in [0.2, 0.3, 0.4, 0.5, 0.6]:
    for smin in [0.6, 0.7, 0.8, 0.9, 1.0]:
        for z in [0, 2, 3]:
            def flag(df): return (df.score - df.pm >= J) & (df.score >= smin) & ((df.score - df.pm) >= z * df.ps.fillna(0.15).clip(lower=0.1))
            fi = flag(qa); fc = flag(cj)
            res['score_jump'].append({'jump': J, 'minScore': smin, 'z': z, 'innocent': [int(fi.sum()), int(len(qa))],
                                       'caught': [int(fc.sum()), int(len(cj))], 'byF': {str(f): [int(fc[cj.f == f].sum()), int((cj.f == f).sum())] for f in [0.5, 0.8, 1.0]},
                                       'caughtLowBase': [int(fc[cj.pm <= 0.5].sum()), int((cj.pm <= 0.5).sum())]})
# --- weak_but_correct sweep ---
dq = d.merge(qa[['UserId', 'QuizId']], on=['UserId', 'QuizId'])
meta = d.drop_duplicates(['UserId', 'QuizId', 'QuestionId']).set_index(['UserId', 'QuizId', 'QuestionId'])[['pn', 'pcorr', 'pc']]
for weak_max in [0.25, 0.4]:
    for prior_min in [3, 5]:
        for hard_max in [0.35, 0.5]:
            ev = wbc_count(dq, weak_max, prior_min, hard_max)
            per = ev.groupby([dq.UserId, dq.QuizId]).sum()
            cc = []
            for c in cheat_rows:
                a = c['ans'].copy(); a['UserId'] = c['UserId']; a['QuizId'] = c['QuizId']
                cc.append(int(wbc_count(a, weak_max, prior_min, hard_max).sum()))
            cc = np.array(cc); fs = np.array([c['f'] for c in cheat_rows])
            for K in [1, 2, 3, 4]:
                res['weak_but_correct'].append({'weakMax': weak_max, 'priorMin': prior_min, 'hardMax': hard_max, 'minCount': K,
                                                'innocent': [int((per >= K).sum()), int(len(per))], 'caught': [int((cc >= K).sum()), int(len(cc))],
                                                'byF': {str(f): [int((cc[fs == f] >= K).sum()), int((fs == f).sum())] for f in [0.5, 0.8, 1.0]}})
json.dump(res, open(OUT, 'w'), indent=1)
for r in res['score_jump']:
    if r['z'] == 2 and r['minScore'] in (0.8, 0.9): print('score_jump', r)
for r in res['weak_but_correct']:
    if r['weakMax'] == 0.4 and r['priorMin'] == 3: print('wbc', r)
