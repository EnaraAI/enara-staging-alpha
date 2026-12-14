# Fair re-test of the rule flags weak_but_correct and score_jump (track A's rules.ts / rules.config.ts, rules-v1), and of the combined
# rule "weak_but_correct AND (speed OR score_jump) triggers a silent confirmation question; the flag reaches the teacher only if the
# student then fails it". Source: Eedi (real pupils, real classes, real quizzes over a school year; evaluation only, never committed).
#
# Rules as track A wrote them, mapped onto Eedi:
#   objective     the question's level-2 maths topic (69 topics, e.g. "Fractions", "Angles"); the old test used the 308 finest
#                 topics, where few pupils had 3 earlier answers on the same topic, so the rule could hardly fire.
#   level before  the pupil's right-answer rate on the objective in EARLIER quizzes, with 3+ answers: weak < 0.5, very weak < 0.3
#                 (track A: knowledge tracing P(mastery) < 0.5 / < 0.3 with 3+ pieces of evidence).
#   hard          classmates' right rate on the question in the same quiz <= 0.4 (5+ classmates), else everyone's right rate <= 0.4
#                 (Eedi has no 1-5 difficulty).
#   points        1 per hard question answered right on a weak objective, 2 on a very weak one; low 1+, medium 2+, high 4+.
#   score_jump    score >= 60%, 3+ earlier quizzes (last 5), jump >= 25 / 35 / 50 points and >= 2 SD of the earlier scores.
# Cheating (the old test copied from any classmate 0.2 higher, only 50-100%): the cheater copies the answers of a STRONG classmate in
# the same class and quiz (score >= max(80%, own + 20 points)) on a random share f of the questions, f = 0.3, 0.5, 0.8, 1.0. Every
# cheat case is a real attempt; the same attempt is replayed at each f. Results by f and by the cheater's level before the quiz.
# Confirmation question: simulated with the pupil's REAL mastery: their next real answer(s) on the flagged objective in a later quiz
# (preferring hard ones); if they have none, a draw at their earlier rate on it. Innocent and cheating pupils go through the same step.
# Speed: Eedi records times to the minute only, so the speed part of the trigger is bounded instead of guessed: the trigger lies
# between "weak_but_correct AND score_jump" (speed never fires) and "weak_but_correct" alone (speed always fires).
# Usage: python3 eval_rules_eedi2.py <eedi data dir> <eedi_merged.parquet> <out.json> [pupils=40000] [cheat attempts=6000]
import json, sys, ast
import numpy as np, pandas as pd

DATA, SRC, OUT = sys.argv[1], sys.argv[2], sys.argv[3]
NP = int(sys.argv[4]) if len(sys.argv) > 4 else 40000
NC = int(sys.argv[5]) if len(sys.argv) > 5 else 6000
FS = [0.3, 0.5, 0.8, 1.0]
rng = np.random.default_rng(23)

d = pd.read_parquet(SRC, columns=['QuestionId', 'UserId', 'IsCorrect', 'AnswerValue', 'GroupId', 'QuizId', 'DateAnswered'])
d = d.dropna(subset=['QuizId', 'GroupId'])
for c in ['QuestionId', 'UserId', 'QuizId', 'GroupId', 'AnswerValue']: d[c] = d[c].astype('int64')
d['IsCorrect'] = d.IsCorrect.astype('int8')
d['t'] = pd.to_datetime(d.DateAnswered); d = d.drop(columns='DateAnswered')
d = d.drop_duplicates(['UserId', 'QuizId', 'QuestionId'])
pcg = d.groupby('QuestionId').IsCorrect.mean(); d['pcg'] = d.QuestionId.map(pcg).astype('float32')

# objectives: level-2 topics of each question
qm = pd.read_csv(f'{DATA}/metadata/question_metadata_task_1_2.csv'); sm = pd.read_csv(f'{DATA}/metadata/subject_metadata.csv')
lvl = dict(zip(sm.SubjectId, sm.Level))
qobj = {q: [s for s in ast.literal_eval(v) if lvl.get(s) == 2] for q, v in zip(qm.QuestionId, qm.SubjectId)}

# attempts and classes (a class quiz = GroupId x QuizId with 6..60 pupils)
att = d.groupby(['UserId', 'QuizId', 'GroupId']).agg(n=('IsCorrect', 'size'), c=('IsCorrect', 'sum'), t=('t', 'min')).reset_index()
csize = att.groupby(['GroupId', 'QuizId']).UserId.transform('size')
att['csize'] = csize
peer = d.groupby(['GroupId', 'QuizId', 'QuestionId']).IsCorrect.agg(['sum', 'size']).rename(columns={'sum': 'ps', 'size': 'pk'})
d = d.join(peer, on=['GroupId', 'QuizId', 'QuestionId'])
d['peerK'] = d.pk - 1; d['peerRate'] = (d.ps - d.IsCorrect) / d.peerK.clip(lower=1)
d['hard'] = np.where(d.peerK >= 5, d.peerRate <= 0.4, d.pcg <= 0.4)
d = d.drop(columns=['ps', 'pk'])

# pupils with a real history: 6+ quizzes of 8+ questions
a8 = att[att.n >= 8]
cnt = a8.groupby('UserId').size()
users = cnt[cnt >= 6].index.to_numpy()
users = rng.choice(users, size=min(NP, len(users)), replace=False); uset = set(users.tolist())
du = d[d.UserId.isin(uset)].copy()
print('pupils', len(users), 'their answers', len(du), flush=True)

# prior level on each objective before each quiz (strictly earlier quizzes)
du['obj'] = du.QuestionId.map(lambda q: qobj.get(q, []))
ex = du[['UserId', 'QuizId', 'QuestionId', 'IsCorrect', 't', 'obj', 'pcg']].explode('obj').dropna(subset=['obj'])
ex['obj'] = ex.obj.astype('int64')
tq = ex.groupby(['UserId', 'obj', 'QuizId']).agg(n=('IsCorrect', 'size'), c=('IsCorrect', 'sum'), t=('t', 'min')).reset_index().sort_values(['UserId', 'obj', 't', 'QuizId'])
g = tq.groupby(['UserId', 'obj'])
tq['pn'] = g.n.cumsum() - tq.n; tq['pcor'] = g.c.cumsum() - tq.c
ex = ex.merge(tq[['UserId', 'obj', 'QuizId', 'pn', 'pcor']], on=['UserId', 'obj', 'QuizId'])
ex['rate'] = ex.pcor / ex.pn.clip(lower=1)
ex['weak'] = (ex.pn >= 3) & (ex.rate < 0.5); ex['vweak'] = (ex.pn >= 3) & (ex.rate < 0.3)
# the weakest objective of each question (track A: very weak first, then the lowest level)
ex['key'] = np.where(ex.weak, ex.vweak.astype(int) * 10 + (1 - ex.rate), -1)
ex = ex.sort_values('key', ascending=False).drop_duplicates(['UserId', 'QuizId', 'QuestionId'])
du = du.merge(ex[['UserId', 'QuizId', 'QuestionId', 'obj', 'weak', 'vweak', 'rate', 'pn']].rename(columns={'obj': 'wobj'}), on=['UserId', 'QuizId', 'QuestionId'], how='left')
du['weak'] = du.weak.fillna(False).astype(bool); du['vweak'] = du.vweak.fillna(False).astype(bool)
du['wpts'] = np.where(du.vweak, 2, np.where(du.weak, 1, 0)).astype('int8')

# every answer on each objective in time order, for the confirmation question
exs = du[['UserId', 'QuizId', 'QuestionId', 'IsCorrect', 't', 'pcg', 'obj']].explode('obj').dropna(subset=['obj'])
exs['obj'] = exs.obj.astype('int64'); exs = exs.sort_values(['UserId', 'obj', 't'])
conf_idx = {k: (v.t.to_numpy(), v.QuizId.to_numpy(), v.IsCorrect.to_numpy(), v.pcg.to_numpy()) for k, v in exs.groupby(['UserId', 'obj'])}
del exs, ex, tq

# attempts of the sample, with earlier scores (last 5) for score_jump
qa = att[att.UserId.isin(uset) & (att.n >= 8)].sort_values(['UserId', 't']).copy()
qa['score'] = qa.c / qa.n
def prior(s):
    m, sd, k, h = [], [], [], []
    for v in s:
        w = h[-5:]; m.append(np.mean(w) if w else np.nan); sd.append(np.std(w) if w else np.nan); k.append(len(h)); h.append(v)
    return pd.DataFrame({'pm': m, 'psd': sd, 'pk': k}, index=s.index)
qa = qa.join(qa.groupby('UserId', group_keys=False).score.apply(prior))
qa = qa[qa.pk >= 3].reset_index(drop=True)
print('attempts with 3+ earlier quizzes', len(qa), flush=True)

def score_jump(score, pm, psd):
    j = (score - pm) * 100
    ok = (score * 100 >= 60) & (j >= 25) & (j >= 2 * psd * 100)
    return np.where(ok, np.where(j >= 50, 3, np.where(j >= 35, 2, 1)), 0)

# per attempt points (innocent = real)
du['hit'] = (du.IsCorrect == 1) & du.hard & (du.wpts > 0)
du['pts'] = np.where(du.hit, du.wpts, 0)
agg = du.groupby(['UserId', 'QuizId']).agg(pts=('pts', 'sum'), hits=('hit', 'sum')).reset_index()
qa = qa.merge(agg, on=['UserId', 'QuizId'], how='left')
qa['sj'] = score_jump(qa.score.to_numpy(), qa.pm.to_numpy(), qa.psd.to_numpy())
dui = du.set_index(['UserId', 'QuizId']).sort_index()

def confirm(user, quiz, t, objs, nq, rng):
    """The pupil's next real answers on the flagged objective(s) after this quiz (hard ones first), else draws at the earlier rate."""
    out, real = [], True
    for o, rate in objs:
        if len(out) >= nq: break
        v = conf_idx.get((user, o))
        if v is None: continue
        tt, qz, ic, pc = v
        later = (tt > t) & (qz != quiz)
        hardl = later & (pc <= 0.5)
        pick = np.flatnonzero(hardl)[: nq - len(out)]
        if len(pick) < nq - len(out): pick = np.concatenate([pick, np.flatnonzero(later & ~hardl)])[: nq - len(out)]
        out += [int(x) for x in ic[pick]]
    if len(out) < nq:
        real = False
        r = objs[0][1] if objs else 0.3
        out += [int(rng.random() < r) for _ in range(nq - len(out))]
    return out, real

def weak_objs(rows, correct):
    m = (correct == 1) & rows.hard.to_numpy() & (rows.wpts.to_numpy() > 0)
    r = rows[m].sort_values('wpts', ascending=False)
    seen, out = set(), []
    for o, rt in zip(r.wobj, r.rate):
        if o in seen: continue
        seen.add(o); out.append((int(o), float(rt)))
    return out

# ---- cheat cases
cls_rows = d.set_index(['GroupId', 'QuizId']).sort_index()
cand = qa[(qa.csize >= 6) & (qa.csize <= 60)].sample(frac=1, random_state=7)
cases, tried, nosrc = [], 0, 0
for r in cand.itertuples():
    if len(cases) >= NC: break
    tried += 1
    mates = cls_rows.loc[(r.GroupId, r.QuizId)]
    sc = mates.groupby('UserId').IsCorrect.mean()
    strong = sc[(sc.index != r.UserId) & (sc >= max(0.8, r.score + 0.2))]
    if strong.empty: nosrc += 1; continue
    src = int(rng.choice(strong.index.to_numpy()))
    own = dui.loc[(r.UserId, r.QuizId)]
    srcc = mates[mates.UserId == src].set_index('QuestionId').IsCorrect
    sv = own.QuestionId.map(srcc).to_numpy()
    has = ~np.isnan(sv)
    u = rng.random(len(own))  # the same draw for every f: a higher f copies a superset
    for f in FS:
        cp = has & (u < f)
        corr = np.where(cp, np.nan_to_num(sv), own.IsCorrect.to_numpy()).astype(int)
        pts = int(np.where((corr == 1) & own.hard.to_numpy(), own.wpts.to_numpy(), 0).sum())
        score = corr.mean()
        cases.append({'UserId': r.UserId, 'QuizId': r.QuizId, 't': r.t, 'f': f, 'pm': r.pm, 'psd': r.psd, 'score': score,
                      'own': r.score, 'pts': pts, 'copied': int(cp.sum()), 'n': len(own), 'objs': weak_objs(own, corr) if pts else []})
print('cheat attempts', len(cases) // len(FS), 'tried', tried, 'no strong classmate', nosrc, flush=True)
cj = pd.DataFrame(cases)
cj['sj'] = score_jump(cj.score.to_numpy(), cj.pm.to_numpy(), cj.psd.to_numpy())

def lvl_bin(pm): return pd.cut(pm, [-0.01, 0.4, 0.6, 0.8, 1.01], labels=['<40%', '40-60%', '60-80%', '80%+'])
qa['lv'] = lvl_bin(qa.pm); cj['lv'] = lvl_bin(cj.pm)
res = {'pupils': int(len(users)), 'attempts': int(len(qa)), 'cheatAttempts': len(cases) // len(FS), 'noStrongClassmate': [nosrc, tried],
       'innocentByLevel': {str(k): int(v) for k, v in qa.lv.value_counts().items()}, 'wbc': [], 'score_jump': [], 'either': [], 'combined': []}
def rate(m, base): return [int(m.sum()), int(len(base))]

# weak_but_correct alone, by points
for K in [1, 2, 3, 4, 6]:
    fi = qa.pts >= K; fc = cj.pts >= K
    res['wbc'].append({'minPoints': K, 'innocent': rate(fi[fi], qa), 'innocentByLevel': {str(l): rate(fi[(qa.lv == l) & fi], qa[qa.lv == l]) for l in qa.lv.cat.categories},
                       'byF': {str(f): rate(fc[(cj.f == f) & fc], cj[cj.f == f]) for f in FS},
                       'byFLevel': {str(f): {str(l): rate(fc[(cj.f == f) & (cj.lv == l) & fc], cj[(cj.f == f) & (cj.lv == l)]) for l in cj.lv.cat.categories} for f in FS}})
for S in [1, 2, 3]:
    fi = qa.sj >= S; fc = cj.sj >= S
    res['score_jump'].append({'minStrength': ['low', 'medium', 'high'][S - 1], 'innocent': rate(fi[fi], qa),
                              'byF': {str(f): rate(fc[(cj.f == f) & fc], cj[(cj.f == f)]) for f in FS},
                              'byFLevel': {str(f): {str(l): rate(fc[(cj.f == f) & (cj.lv == l) & fc], cj[(cj.f == f) & (cj.lv == l)]) for l in cj.lv.cat.categories} for f in FS}})

# combined: trigger = wbc(points >= K) AND (speed OR score_jump); speed bounded (never / always). Then the confirmation question.
def objs_for(r):
    rows = dui.loc[(r.UserId, r.QuizId)]
    return weak_objs(rows, rows.IsCorrect.to_numpy())
crng = np.random.default_rng(99)
for K in [1, 2, 4]:
    for speed in ['never', 'always']:
        ti = (qa.pts >= K) & ((qa.sj >= 1) | (speed == 'always'))
        tc = (cj.pts >= K) & ((cj.sj >= 1) | (speed == 'always'))
        row = {'minPoints': K, 'speed': speed, 'triggerInnocent': rate(ti[ti], qa), 'triggerByF': {str(f): rate(tc[(cj.f == f) & tc], cj[cj.f == f]) for f in FS}}
        for nq, rule in [(1, 'wrong'), (2, 'both wrong'), (2, 'any wrong')]:
            def fails(ans): return (sum(ans) == 0) if rule == 'both wrong' else (sum(ans) < len(ans))
            fi = 0; real_i = 0
            for r in qa[ti].itertuples():
                ans, real = confirm(r.UserId, r.QuizId, r.t, objs_for(r), nq, crng); real_i += real; fi += fails(ans)
            fc = {str(f): 0 for f in FS}; real_c = 0
            for r in cj[tc].itertuples():
                ans, real = confirm(r.UserId, r.QuizId, r.t, r.objs, nq, crng); real_c += real; fc[str(r.f)] += fails(ans)
            row[f'{nq}q {rule}'] = {'innocentFlagged': [fi, int(len(qa))], 'innocentConfirmFromRealAnswers': [real_i, int(ti.sum())],
                                    'caughtByF': {k: [v, int((cj.f == float(k)).sum())] for k, v in fc.items()}, 'cheatConfirmFromRealAnswers': [real_c, int(tc.sum())]}
        res['combined'].append(row)
        print(json.dumps(row), flush=True)
json.dump(res, open(OUT, 'w'), indent=1)
for k in ['wbc', 'score_jump']:
    for r in res[k]: print(k, {x: r[x] for x in r if x not in ('byFLevel', 'innocentByLevel')})
