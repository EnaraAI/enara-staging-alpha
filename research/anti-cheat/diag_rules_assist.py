# Follow-up to diag_rules_eedi.py: does weak_but_correct work on questions that cannot be guessed? Eedi is all 4-option multiple
# choice, where a weak pupil gets 25% right by chance. ASSISTments 2009-10 (skill builder, corrected; real US pupils' maths, 2009-10;
# evaluation only, never committed) has typed numeric / algebra answers (no options: guessing ~0) beside multiple choice, with
# every pupil's history and the skill of each problem.
#   exam        ASSISTments has no exams and no clock times (only the order of answers), so an "exam" is a block of a pupil's next
#               10, 20 or 40 first-try answers to main problems of ONE kind: typed (algebra, fill-in) or multiple choice (choose_1).
#   level       ENARA kt-v1 per skill from every earlier answer (L0 0.2, T 0.1, S 0.1; guess 0.02 for typed answers, as ENARA's
#               guessFor gives a free-response format, and 0.25 for multiple choice; no forgetting: no dates), weak < 0.5, very weak
#               < 0.3, 3+ answers; and the raw right rate on the skill (3+ answers) for comparison.
#   hard        everyone's right rate on the problem <= 0.4 (10+ takers).
#   copying     each copied answer is right with the right rate of STRONG pupils (overall 80%+) on that same problem (3+ of them,
#               else on the skill, else 0.9): copying a strong classmate. Share copied f = 0.3, 0.5, 0.8, 1.0.
#   residual    right answers beyond what the pupil's KT level and the problem's difficulty predict (z), threshold set on innocents.
# Usage: python3 diag_rules_assist.py <skill_builder_data_corrected.csv> <out.json>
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
res = {'answers': int(len(ans)), 'pupils': int(ans.user_id.nunique()), 'blocks': {}}
for kind in ['typed', 'mcq']:
    a = ans[ans.kind == kind]
    for B in [10, 20, 40]:
        blocks = []
        for u, g in a.groupby('user_id', sort=False):
            idx = g.index.to_numpy()
            for s in range(0, len(idx) - B + 1, B): blocks.append(idx[s:s + B])
        if len(blocks) < 200: continue
        inn, ch = [], []
        for b in blocks:
            r = ans.loc[b]
            hard = r.hard.to_numpy(); ok = r.correct.to_numpy()
            lv = np.array([level_at(b[0], sks) for sks in r.skills]); ktv, ratev = lv[:, 0], lv[:, 1]
            pk, pr = pts_of(ktv), pts_of(ratev)
            lvl = np.where(np.isnan(ktv), 0.5, ktv)
            pexp = 1 / (1 + np.exp(-(logit(lvl) + logit(r.pc.fillna(0.6).to_numpy()) - logit(0.65))))
            v = max((pexp * (1 - pexp)).sum(), 1e-6)
            weak_pupil = bool(np.nanmean(ktv) < 0.5) if (~np.isnan(ktv)).any() else False
            def stats(okv):
                return {'kt': int(np.where((okv == 1) & hard, pk, 0).sum()), 'rate': int(np.where((okv == 1) & hard, pr, 0).sum()),
                        'z': float((okv.sum() - pexp.sum()) / math.sqrt(v))}
            inn.append({'weak': weak_pupil, 'weakHardN': int((hard & (pk > 0)).sum()), 'weakHardRight': int((hard & (pk > 0) & (ok == 1)).sum()), **stats(ok)})
            u_ = rng.random(B); w_ = rng.random(B)
            for f in [0.3, 0.5, 0.8, 1.0]:
                cp = u_ < f
                ok2 = np.where(cp, (w_ < r.srcp.to_numpy()).astype(int), ok)
                ch.append({'f': f, 'weak': weak_pupil, **stats(ok2)})
        inn = pd.DataFrame(inn); ch = pd.DataFrame(ch)
        out = {'innocentBlocks': int(len(inn)), 'hardPerBlock': round(float(np.mean([ans.loc[b].hard.sum() for b in blocks])), 2),
               'hardOnWeakSkillRightRate': round(float(inn.weakHardRight.sum() / max(1, inn.weakHardN.sum())), 3), 'hardOnWeakSkillPerBlock': round(float(inn.weakHardN.mean()), 2)}
        for src in ['kt', 'rate']:
            for K in [1, 2, 4]:
                out[f'wbc {src} >={K}'] = {'innocent': [int((inn[src] >= K).sum()), len(inn)], 'innocentWeak': [int((inn[inn.weak][src] >= K).sum()), int(inn.weak.sum())],
                                           **{f'f={f}': [int((ch[ch.f == f][src] >= K).sum()), int((ch.f == f).sum())] for f in [0.3, 0.5, 0.8, 1.0]},
                                           **{f'weak f={f}': [int((ch[(ch.f == f) & ch.weak][src] >= K).sum()), int(((ch.f == f) & ch.weak).sum())] for f in [0.3, 1.0]}}
        for q in [0.01, 0.001]:
            t = float(np.quantile(inn.z, 1 - q))
            out[f'residual FA {q}'] = {'z': round(t, 2), 'innocent': [int((inn.z >= t).sum()), len(inn)], **{f'f={f}': [int((ch[ch.f == f].z >= t).sum()), int((ch.f == f).sum())] for f in [0.3, 0.5, 0.8, 1.0]},
                                       **{f'weak f={f}': [int((ch[(ch.f == f) & ch.weak].z >= t).sum()), int(((ch.f == f) & ch.weak).sum())] for f in [0.3, 1.0]}}
        res['blocks'][f'{kind} {B}'] = out
        print(kind, B, json.dumps(out), flush=True)
json.dump(res, open(OUT, 'w'), indent=1)
