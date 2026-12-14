# Root cause: why do weak_but_correct and score_jump catch so few simulated copiers? Each condition of the two rules is counted one
# by one (a funnel), for innocent attempts and for copiers, and each suspected cause is switched on its own:
#   mastery source  raw right rate on the objective (3+ answers)  vs  ENARA's own knowledge tracing (services/kt/engine.ts, kt-v1
#                   defaults: L0 0.2, T 0.1, S 0.1, G = 1/options = 0.25, forgetting toward L0 with a 7-day half-life that doubles
#                   after a success at or after the due time and halves after a failure; weak < 0.5, very weak < 0.3, 3+ evidence),
#                   on the level-2 topics (69) and on the finest topics (308).
#   cheaters        any attempt  vs  weak pupils only (earlier average < 50%); the copy source is a classmate scoring >= max(80%,
#                   own + 20 points); share copied f = 0.3 / 0.5 / 0.8 / 1.0.
#   thresholds      points 1 / 2 / 4; score_jump with and without its "2 SD" condition.
#   the information person-fit z: right answers beyond what the pupil's earlier level and each question's difficulty predict; its
#                   threshold set on innocents at 1% and 0.1%. If even this catches little, no threshold on these rules can.
# Usage: python3 diag_rules_eedi.py <eedi data dir> <eedi_merged.parquet> <out.json> [pupils=15000] [cheat attempts=3000]
import json, sys, ast, math
import numpy as np, pandas as pd

DATA, SRC, OUT = sys.argv[1], sys.argv[2], sys.argv[3]
NP = int(sys.argv[4]) if len(sys.argv) > 4 else 15000
NC = int(sys.argv[5]) if len(sys.argv) > 5 else 3000
FS = [0.3, 0.5, 0.8, 1.0]
rng = np.random.default_rng(31)

d = pd.read_parquet(SRC, columns=['QuestionId', 'UserId', 'IsCorrect', 'GroupId', 'QuizId', 'DateAnswered']).dropna(subset=['QuizId', 'GroupId'])
for c in ['QuestionId', 'UserId', 'QuizId', 'GroupId']: d[c] = d[c].astype('int64')
d['IsCorrect'] = d.IsCorrect.astype('int8'); d['t'] = pd.to_datetime(d.DateAnswered); d = d.drop(columns='DateAnswered')
d = d.drop_duplicates(['UserId', 'QuizId', 'QuestionId'])
d['pcg'] = d.QuestionId.map(d.groupby('QuestionId').IsCorrect.mean()).astype('float32')
qm = pd.read_csv(f'{DATA}/metadata/question_metadata_task_1_2.csv'); sm = pd.read_csv(f'{DATA}/metadata/subject_metadata.csv')
lvl = dict(zip(sm.SubjectId, sm.Level))
OBJ = {'L2': {q: [s for s in ast.literal_eval(v) if lvl.get(s) == 2] for q, v in zip(qm.QuestionId, qm.SubjectId)},
       'L3': {q: [s for s in ast.literal_eval(v) if lvl.get(s) == 3] for q, v in zip(qm.QuestionId, qm.SubjectId)}}
att = d.groupby(['UserId', 'QuizId', 'GroupId']).agg(n=('IsCorrect', 'size'), c=('IsCorrect', 'sum'), t=('t', 'min')).reset_index()
att['csize'] = att.groupby(['GroupId', 'QuizId']).UserId.transform('size')
peer = d.groupby(['GroupId', 'QuizId', 'QuestionId']).IsCorrect.agg(['sum', 'size'])
d = d.join(peer, on=['GroupId', 'QuizId', 'QuestionId'])
d['peerK'] = d['size'] - 1; d['peerRate'] = (d['sum'] - d.IsCorrect) / d.peerK.clip(lower=1)
d['hard'] = np.where(d.peerK >= 5, d.peerRate <= 0.4, d.pcg <= 0.4); d = d.drop(columns=['sum', 'size'])
cnt = att[att.n >= 8].groupby('UserId').size()
users = rng.choice(cnt[cnt >= 6].index.to_numpy(), size=min(NP, int((cnt >= 6).sum())), replace=False); uset = set(users.tolist())
du = d[d.UserId.isin(uset)].sort_values(['UserId', 't', 'QuizId']).reset_index(drop=True)
print('pupils', len(users), 'answers', len(du), flush=True)

# ---------- prior level per (answer row, objective set), three sources
DAY = 86400.0
def kt_before(rows):
    """ENARA kt-v1 per (pupil, objective): P(mastery) at the start of each quiz, from answers in earlier quizzes only."""
    L0, T, S, G = 0.2, 0.1, 0.1, 0.25
    out = {}
    for (u, o), g in rows.groupby(['UserId', 'obj'], sort=False):
        p, H, last, n = L0, 7.0, None, 0
        qz = g.QuizId.to_numpy(); ts = g.ts.to_numpy(); ic = g.IsCorrect.to_numpy()
        i = 0
        while i < len(qz):
            j = i
            while j < len(qz) and qz[j] == qz[i]: j += 1
            pb = p if last is None else L0 + (p - L0) * 2 ** (-(ts[i] - last) / DAY / H)
            out[(u, o, qz[i])] = (pb, n)
            for k in range(i, j):
                dt = 0 if last is None else (ts[k] - last) / DAY
                pf = p if last is None else L0 + (p - L0) * 2 ** (-max(dt, 0) / H)
                # half-life rule (unaided, graded): double after a success at/after the due time (P at or below the 0.8 line), halve after a failure
                due_passed = last is not None and (p <= 0.8 or dt >= H * math.log2(max((p - L0) / (0.8 - L0), 1e-9)))
                if last is not None:
                    H = min(180, H * 2) if (ic[k] == 1 and due_passed) else (max(1, H / 2) if ic[k] == 0 else H)
                post = pf * (1 - S) / (pf * (1 - S) + (1 - pf) * G) if ic[k] == 1 else pf * S / (pf * S + (1 - pf) * (1 - G))
                p = post + (1 - post) * T; last = ts[k]; n += 1
            i = j
    return out

du['ts'] = du.t.astype('int64') / 1e9
levels = {}
for name, objmap in OBJ.items():
    ex = du[['UserId', 'QuizId', 'QuestionId', 'IsCorrect', 'ts']].copy()
    ex['obj'] = ex.QuestionId.map(lambda q: objmap.get(q, [])); ex = ex.explode('obj').dropna(subset=['obj']); ex['obj'] = ex.obj.astype('int64')
    # raw rate before each quiz
    tq = ex.groupby(['UserId', 'obj', 'QuizId'], sort=False).agg(n=('IsCorrect', 'size'), c=('IsCorrect', 'sum'), t=('ts', 'min')).reset_index().sort_values(['UserId', 'obj', 't'])
    g = tq.groupby(['UserId', 'obj']); tq['pn'] = g.n.cumsum() - tq.n; tq['pc'] = g.c.cumsum() - tq.c
    raw = {(u, o, q): (c / n if n else None, n) for u, o, q, n, c in zip(tq.UserId, tq.obj, tq.QuizId, tq.pn, tq.pc)}
    kt = kt_before(ex.sort_values(['UserId', 'obj', 'ts', 'QuizId']))
    print('levels', name, len(raw), flush=True)
    for src, tab in [('rate', raw), ('kt', kt)]:
        # per answer row: points of the weakest objective (2 very weak, 1 weak, 0), and whether any objective had 3+ evidence
        pts = np.zeros(len(du), dtype=np.int8); cov = np.zeros(len(du), dtype=bool); pm = np.full(len(du), np.nan)
        for i, (u, q, z) in enumerate(zip(du.UserId.to_numpy(), du.QuestionId.to_numpy(), du.QuizId.to_numpy())):
            best = 0; lo = None
            for o in objmap.get(q, []):
                v = tab.get((u, o, z))
                if not v or v[1] < 3 or v[0] is None: continue
                cov[i] = True; p = v[0]; lo = p if lo is None else min(lo, p)
                best = max(best, 2 if p < 0.3 else 1 if p < 0.5 else 0)
            pts[i] = best; pm[i] = lo if lo is not None else np.nan
        levels[f'{src}-{name}'] = (pts, cov, pm)
        print(' ', src, name, 'answers with 3+ evidence', round(cov.mean(), 3), 'weak share among those', round((pts[cov] > 0).mean(), 3), flush=True)

# ---------- attempts, earlier scores
qa = att[att.UserId.isin(uset) & (att.n >= 8)].sort_values(['UserId', 't']).copy(); qa['score'] = qa.c / qa.n
def prior(s):
    m, sd, k, h = [], [], [], []
    for v in s:
        w = h[-5:]; m.append(np.mean(w) if w else np.nan); sd.append(np.std(w) if w else np.nan); k.append(len(h)); h.append(v)
    return pd.DataFrame({'pm': m, 'psd': sd, 'pk': k}, index=s.index)
qa = qa.join(qa.groupby('UserId', group_keys=False).score.apply(prior)); qa = qa[qa.pk >= 3].reset_index(drop=True)
du['row'] = np.arange(len(du))
rows_of = {k: v.row.to_numpy() for k, v in du.groupby(['UserId', 'QuizId'])}
print('attempts', len(qa), flush=True)

def sj_parts(score, pm, psd):
    j = (score - pm) * 100
    return score * 100 >= 60, j >= 25, j >= 2 * psd * 100

ic = du.IsCorrect.to_numpy(); hard = du.hard.to_numpy(); pcg = du.pcg.to_numpy()
def logit(x): x = np.clip(x, 0.02, 0.98); return np.log(x / (1 - x))
def personfit(r, corr, pmv):
    """z of right answers beyond the prediction from the pupil's earlier level (objective KT level where known, else the earlier
    average) and each question's difficulty (everyone's right rate)."""
    lvl_ = np.where(np.isnan(levels['kt-L2'][2][r]), pmv, levels['kt-L2'][2][r])
    p = 1 / (1 + np.exp(-(logit(lvl_) + logit(pcg[r]) - logit(0.6))))
    return (corr.sum() - p.sum()) / math.sqrt(max((p * (1 - p)).sum(), 1e-6))

# innocent
inn = []
for r in qa.itertuples():
    rr = rows_of[(r.UserId, r.QuizId)]; corr = ic[rr]
    rec = {'pm': r.pm, 'n': len(rr), 'hard': int(hard[rr].sum()), 'hardRight': int((hard[rr] & (corr == 1)).sum()), 'z': personfit(rr, corr, r.pm)}
    for k, (pts, cov, _) in levels.items():
        rec[f'cov:{k}'] = int(cov[rr].sum()); rec[f'weak:{k}'] = int((pts[rr] > 0).sum()); rec[f'pts:{k}'] = int(np.where((corr == 1) & hard[rr], pts[rr], 0).sum())
    a, b, c = sj_parts(r.score, r.pm, r.psd); rec.update({'sj60': bool(a), 'sj25': bool(b), 'sj2sd': bool(c)})
    inn.append(rec)
inn = pd.DataFrame(inn)

# cheaters
cls_rows = d.set_index(['GroupId', 'QuizId']).sort_index()
cand = qa[(qa.csize >= 6) & (qa.csize <= 60)].sample(frac=1, random_state=11)
ch, tried = [], 0
for r in cand.itertuples():
    if len(ch) >= NC * len(FS): break
    tried += 1
    mates = cls_rows.loc[(r.GroupId, r.QuizId)]
    sc = mates.groupby('UserId').IsCorrect.mean()
    strong = sc[(sc.index != r.UserId) & (sc >= max(0.8, r.score + 0.2))]
    if strong.empty: continue
    src = int(rng.choice(strong.index.to_numpy()))
    rr = rows_of[(r.UserId, r.QuizId)]
    srcc = mates[mates.UserId == src].set_index('QuestionId').IsCorrect
    sv = du.QuestionId.to_numpy()[rr]; sv = pd.Series(sv).map(srcc).to_numpy(); has = ~np.isnan(sv)
    u = rng.random(len(rr))
    for f in FS:
        cp = has & (u < f); corr = np.where(cp, np.nan_to_num(sv), ic[rr]).astype(int); score = corr.mean()
        rec = {'f': f, 'pm': r.pm, 'n': len(rr), 'copied': int(cp.sum()), 'gained': int(((corr == 1) & (ic[rr] == 0)).sum()),
               'gainedHard': int(((corr == 1) & (ic[rr] == 0) & hard[rr]).sum()), 'hard': int(hard[rr].sum()), 'hardRight': int((hard[rr] & (corr == 1)).sum()),
               'srcHardRight': int((hard[rr] & (np.nan_to_num(sv) == 1)).sum()), 'z': personfit(rr, corr, r.pm)}
        for k, (pts, cov, _) in levels.items():
            rec[f'cov:{k}'] = int(cov[rr].sum()); rec[f'weak:{k}'] = int((pts[rr] > 0).sum()); rec[f'pts:{k}'] = int(np.where((corr == 1) & hard[rr], pts[rr], 0).sum())
            rec[f'gainedWeakHard:{k}'] = int(((corr == 1) & (ic[rr] == 0) & hard[rr] & (pts[rr] > 0)).sum())
        a, b, c = sj_parts(score, r.pm, r.psd); rec.update({'sj60': bool(a), 'sj25': bool(b), 'sj2sd': bool(c)})
        ch.append(rec)
ch = pd.DataFrame(ch)
print('cheat attempts', len(ch) // len(FS), 'tried', tried, flush=True)

res = {'pupils': int(len(users)), 'innocentAttempts': int(len(inn)), 'cheatAttempts': int(len(ch) // len(FS))}
def cnt_(m): return [int(m.sum()), int(len(m))]
# funnel (means per attempt), innocents and copiers at f = 1.0, all and weak (earlier average < 50%)
def funnel(df):
    out = {'attempts': int(len(df)), 'questions': round(df.n.mean(), 2), 'hard': round(df.hard.mean(), 2), 'hardRight': round(df.hardRight.mean(), 2)}
    for k in levels:
        out[k] = {'with3+evidence': round(df[f'cov:{k}'].mean(), 2), 'onWeakObjective': round(df[f'weak:{k}'].mean(), 2), 'points': round(df[f'pts:{k}'].mean(), 2)}
    for c in ['copied', 'gained', 'gainedHard', 'srcHardRight']:
        if c in df: out[c] = round(df[c].mean(), 2)
    return out
c1 = ch[ch.f == 1.0]
res['funnel'] = {'innocent': funnel(inn), 'innocentWeak': funnel(inn[inn.pm < 0.5]), 'copier100': funnel(c1), 'copier100Weak': funnel(c1[c1.pm < 0.5])}
for k in levels: res['funnel']['copier100'][k]['gainedWeakHard'] = round(c1[f'gainedWeakHard:{k}'].mean(), 2); res['funnel']['copier100Weak'][k]['gainedWeakHard'] = round(c1[c1.pm < 0.5][f'gainedWeakHard:{k}'].mean(), 2)
# grid: mastery source x cheater group x points threshold
grid = []
for k in levels:
    for K in [1, 2, 4]:
        row = {'source': k, 'minPoints': K, 'innocent': cnt_(inn[f'pts:{k}'] >= K), 'innocentWeak': cnt_(inn[inn.pm < 0.5][f'pts:{k}'] >= K)}
        for grp, df in [('all', ch), ('weak', ch[ch.pm < 0.5])]:
            row[grp] = {str(f): cnt_(df[df.f == f][f'pts:{k}'] >= K) for f in FS}
        grid.append(row)
res['wbcGrid'] = grid
# score_jump funnel
def sjf(df): return {'score>=60': round(df.sj60.mean(), 3), 'jump>=25': round(df.sj25.mean(), 3), 'jump>=2SD': round(df.sj2sd.mean(), 3),
                     'all three': cnt_(df.sj60 & df.sj25 & df.sj2sd), 'without 2SD': cnt_(df.sj60 & df.sj25)}
res['scoreJump'] = {'innocent': sjf(inn), **{f'copier f={f}': sjf(ch[ch.f == f]) for f in FS}, **{f'weak copier f={f}': sjf(ch[(ch.f == f) & (ch.pm < 0.5)]) for f in FS}}
res['scoreJumpByLevel'] = {lab: {str(f): cnt_((lambda df: df.sj60 & df.sj25 & df.sj2sd)(ch[(ch.f == f) & (ch.pm >= lo) & (ch.pm < hi)])) for f in FS}
                           for lab, lo, hi in [('<40%', -1, 0.4), ('40-60%', 0.4, 0.6), ('60-80%', 0.6, 0.8), ('80%+', 0.8, 2)]}
# information bound: person-fit z with thresholds set on innocents
zt = {q: float(np.quantile(inn.z, 1 - q)) for q in [0.01, 0.001]}
res['personFit'] = {f'FA {q}': {'z': round(t, 2), 'innocent': cnt_(inn.z >= t), **{f'f={f}': cnt_(ch[ch.f == f].z >= t) for f in FS},
                                **{f'weak f={f}': cnt_(ch[(ch.f == f) & (ch.pm < 0.5)].z >= t) for f in FS}} for q, t in zt.items()}
json.dump(res, open(OUT, 'w'), indent=1)
print(json.dumps(res, indent=1))
