# unexpected_correct (owner-approved replacement for weak_but_correct): the residual check on non-guessable (typed) items, with ENARA's
# KT level, on ASSISTments 2009-10 (as diag_rules_assist.py; evaluation only). Per block length: the z threshold at 1% and 0.1% of
# innocent blocks, the catch rate for weak pupils copying all or half of a block, and whether a silent confirmation question
# separates flagged innocents from flagged copiers: the pupil's next REAL typed answer(s) on the skill of the right answer the model
# least expected (copiers answer it with their own, real mastery: the copy was only in the block).
# Usage: python3 diag_unexpected_assist.py <skill_builder_data_corrected.csv> <out.json>
import json, sys, math
import numpy as np, pandas as pd

SRC, OUT = sys.argv[1], sys.argv[2]
rng = np.random.default_rng(41)
d = pd.read_csv(SRC, encoding='latin-1', low_memory=False, usecols=['order_id', 'user_id', 'problem_id', 'original', 'correct', 'answer_type', 'skill_id'])
d = d[(d.original == 1) & d.answer_type.isin(['algebra', 'fill_in_1', 'choose_1'])].copy()
d['skill'] = d.skill_id.astype(str)
# one row per answer (the file repeats an answer once per skill): keep every skill for the level, one row for the exam
d = d.sort_values(['user_id', 'order_id'])
d['kind'] = np.where(d.answer_type == 'choose_1', 'mcq', 'typed')
d['correct'] = d.correct.astype(int)
ans = d.drop_duplicates(['user_id', 'order_id']).reset_index(drop=True)
skills = d.groupby(['user_id', 'order_id']).skill.apply(lambda s: sorted(set(s) - {'nan'}))
ans['skills'] = [skills.get((u, o), []) for u, o in zip(ans.user_id, ans.order_id)]
pc = ans.groupby('problem_id').correct.agg(['mean', 'size'])
ans['pc'] = ans.problem_id.map(pc['mean']); ans['pn'] = ans.problem_id.map(pc['size'])
ans['hard'] = (ans.pn >= 10) & (ans.pc <= 0.4)
acc = ans.groupby('user_id').correct.mean(); ans['uacc'] = ans.user_id.map(acc)
strong = ans[ans.uacc >= 0.8]
sp = strong.groupby('problem_id').correct.agg(['mean', 'size']); sp = sp[sp['size'] >= 3]['mean']
sk = strong.explode('skills').groupby('skills').correct.mean()
def src_rate(r):
    if r.problem_id in sp.index: return sp[r.problem_id]
    v = [sk[s] for s in r.skills if s in sk.index]
    return float(np.mean(v)) if v else 0.9
ans['srcp'] = [src_rate(r) for r in ans.itertuples()]
print('answers', len(ans), ans.kind.value_counts().to_dict(), 'right rate by kind', ans.groupby('kind').correct.mean().round(3).to_dict(),
      'hard share', ans.groupby('kind').hard.mean().round(3).to_dict(), flush=True)

# the pupil's level on each skill as it stood BEFORE each answer (KT and raw counts), kept so an exam block can read the level at its
# start (the rule's "level before the test"), over the pupil's earlier answers of any kind
L0, T, S = 0.2, 0.1, 0.1
snap = [None] * len(ans)
for u, g in ans.groupby('user_id', sort=False):
    st = {}
    for i, sks, ok, kind in zip(g.index, g.skills, g.correct, g.kind):
        snap[i] = dict(st)
        G = 0.25 if kind == 'mcq' else 0.02
        for s_ in sks:
            p, n, c = st.get(s_, (L0, 0, 0))
            post = p * (1 - S) / (p * (1 - S) + (1 - p) * G) if ok else p * S / (p * S + (1 - p) * (1 - G))
            st[s_] = (post + (1 - post) * T, n + 1, c + ok)
def level_at(start, sks):
    """(KT p, raw rate) of the weakest skill with 3+ earlier answers, at the block's start; NaN when none."""
    st = snap[start]; best = None
    for s_ in sks:
        v = st.get(s_)
        if v and v[1] >= 3 and (best is None or v[0] < best[0]): best = (v[0], v[2] / v[1])
    return best if best else (np.nan, np.nan)
def pts_of(lv):
    return np.where(np.isnan(lv), 0, np.where(lv < 0.3, 2, np.where(lv < 0.5, 1, 0)))

def logit(x): x = np.clip(x, 0.02, 0.98); return np.log(x / (1 - x))
CENTER = 0.65  # the typical right rate: a pupil at level 0.5 on an item of average difficulty

# every later typed answer per (pupil, skill), for the confirmation question
later = {}
for i, (u, sks, kind) in enumerate(zip(ans.user_id, ans.skills, ans.kind)):
    if kind != 'typed': continue
    for s_ in sks: later.setdefault((u, s_), []).append(i)

def block_stats(b, okv):
    r = ans.loc[b]
    lv = np.array([level_at(b[0], sks) for sks in r.skills]); ktv = lv[:, 0]
    lvl = np.where(np.isnan(ktv), 0.5, ktv)
    pexp = 1 / (1 + np.exp(-(logit(lvl) + logit(r.pc.fillna(0.6).to_numpy()) - logit(CENTER))))
    z = (okv.sum() - pexp.sum()) / math.sqrt(max((pexp * (1 - pexp)).sum(), 1e-6))
    weak = bool(np.nanmean(ktv) < 0.5) if (~np.isnan(ktv)).any() else False
    # the skill to confirm: the right answer the model least expected
    right = np.flatnonzero(okv == 1)
    skill = None
    if len(right):
        k = right[np.argmin(pexp[right])]; sks = r.skills.iloc[k]; skill = sks[0] if sks else None
    return z, weak, skill

def confirm(u, skill, after, n):
    idx = [i for i in later.get((u, skill), []) if i > after][:n]
    return [int(ans.correct.iat[i]) for i in idx]

res = {}
a = ans[ans.kind == 'typed']
for B in [10, 15, 20, 30, 40]:
    blocks = []
    for u, g in a.groupby('user_id', sort=False):
        idx = g.index.to_numpy()
        for s in range(0, len(idx) - B + 1, B): blocks.append(idx[s:s + B])
    inn, ch = [], []
    for b in blocks:
        r = ans.loc[b]; ok = r.correct.to_numpy(); u = int(r.user_id.iloc[0])
        z, weak, skill = block_stats(b, ok)
        inn.append({'z': z, 'weak': weak, 'u': u, 'skill': skill, 'end': int(b[-1])})
        w_ = rng.random(B)
        ok2 = (w_ < r.srcp.to_numpy()).astype(int)  # full copy (f = 100%)
        u_ = rng.random(B); ok5 = np.where(u_ < 0.5, ok2, ok)  # half copied
        for f, okc in [(1.0, ok2), (0.5, ok5)]:
            z2, _, skill2 = block_stats(b, okc)
            ch.append({'z': z2, 'weak': weak, 'u': u, 'skill': skill2, 'end': int(b[-1]), 'f': f})
    inn = pd.DataFrame(inn); ch = pd.DataFrame(ch)
    row = {'blocks': len(inn)}
    for q in [0.01, 0.001]:
        t = float(np.quantile(inn.z, 1 - q))
        fi = inn[inn.z >= t]; fc = ch[(ch.z >= t) & ch.weak & (ch.f == 1.0)]
        cell = {'z': round(t, 2), 'innocentFlagged': [len(fi), len(inn)],
                'weakCopiersCaught f=1.0': [len(fc), int((ch.weak & (ch.f == 1.0)).sum())],
                'weakCopiersCaught f=0.5': [int(((ch.z >= t) & ch.weak & (ch.f == 0.5)).sum()), int((ch.weak & (ch.f == 0.5)).sum())],
                'allCopiersCaught f=1.0': [int(((ch.z >= t) & (ch.f == 1.0)).sum()), int((ch.f == 1.0).sum())]}
        for n, rule in [(1, 'wrong'), (2, 'both wrong'), (2, 'any wrong')]:
            def fails(df):
                out, have = 0, 0
                for x in df.itertuples():
                    if x.skill is None: continue
                    c = confirm(x.u, x.skill, x.end, n)
                    if len(c) < n: continue
                    have += 1
                    out += (sum(c) == 0) if rule == 'both wrong' else (sum(c) < n)
                return [out, have]
            cell[f'confirm {n}q {rule}: innocent fail'] = fails(fi)
            cell[f'confirm {n}q {rule}: weak copier fail'] = fails(fc)
        row[f'FA {q}'] = cell
    res[f'typed {B}'] = row
    print(B, json.dumps(row), flush=True)
# a single threshold for every length
json.dump(res, open(OUT, 'w'), indent=1)
