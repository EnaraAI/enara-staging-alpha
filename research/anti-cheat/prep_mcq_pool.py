# Pooling study for mcq_copying: one real class's answers to up to 8 short Eedi quizzes (8-12 questions each), in the order the class
# took them, so a pair of classmates can be judged on several quizzes together (eval_mcq_pool.ts). Most school quizzes are 10-20
# questions, too few for one quiz to show copying; the same pair sitting together week after week leaves evidence that adds up.
# Licence and source: as prep_mcq.py (Eedi, evaluation only, never committed).
# Usage: python3 prep_mcq_pool.py <eedi_merged.parquet> <out.json> [classes=1500]
import json, random, sys
import pandas as pd

SRC, OUT = sys.argv[1], sys.argv[2]
N = int(sys.argv[3]) if len(sys.argv) > 3 else 1500
K = 8
rng = random.Random(17)
d = pd.read_parquet(SRC, columns=['QuestionId', 'UserId', 'AnswerValue', 'CorrectAnswer', 'GroupId', 'QuizId', 'DateAnswered'])
d = d.dropna(subset=['GroupId', 'QuizId']).drop_duplicates(['GroupId', 'QuizId', 'UserId', 'QuestionId'])
d['GroupId'] = d.GroupId.astype('int64'); d['QuizId'] = d.QuizId.astype('int64')
st = d.groupby(['GroupId', 'QuizId']).agg(students=('UserId', 'nunique'), questions=('QuestionId', 'nunique'), t=('DateAnswered', 'min')).reset_index()
st = st[(st.questions >= 8) & (st.questions <= 12) & (st.students >= 10) & (st.students <= 40)]
per_group = st.groupby('GroupId').QuizId.apply(list)
groups = [g for g, qs in per_group.items() if len(qs) >= K]
rng.shuffle(groups)
d = d[d.GroupId.isin(set(groups))]
tq = dict(zip(zip(st.GroupId, st.QuizId), st.t))
out = []
for g, df in d.groupby('GroupId'):
    users = {q: set(df[df.QuizId == q].UserId.unique()) for q in per_group[g]}
    # greedy: start from the biggest quiz, add the quiz keeping the most pupils who took all chosen quizzes
    chosen = [max(per_group[g], key=lambda q: len(users[q]))]
    core = set(users[chosen[0]])
    while len(chosen) < K:
        q = max((q for q in per_group[g] if q not in chosen), key=lambda q: len(core & users[q]))
        chosen.append(q); core &= users[q]
    chosen.sort(key=lambda q: tq[(g, q)])
    sub = df[df.QuizId.isin(chosen)]
    items_by_quiz = {q: sorted(sub[sub.QuizId == q].QuestionId.unique().tolist()) for q in chosen}
    items = [f'{q}:{i}' for q in chosen for i in items_by_quiz[q]]
    students = []
    for uid, s in sub.groupby('UserId'):
        ans = {f'{q}:{i}': int(a) for q, i, a in zip(s.QuizId, s.QuestionId, s.AnswerValue)}
        took = {q for q in chosen if any(f'{q}:{i}' in ans for i in items_by_quiz[q])}
        if len(took) >= K // 2: students.append({'id': f'u{int(uid)}', 'answers': ans})
    if len(students) < 10: continue
    corr = {f'{q}:{i}': int(c) for (q, i), c in sub.groupby(['QuizId', 'QuestionId']).CorrectAnswer.first().items()}
    out.append({'id': f'eedi:g{g}', 'split': 'dev' if g % 2 == 0 else 'test', 'quizzes': [[f'{q}:{i}' for i in items_by_quiz[q]] for q in chosen],
                'items': items, 'options': 4, 'correct': corr, 'students': students})
    if len(out) >= N: break
json.dump({'exams': out}, open(OUT, 'w'))
print('classes', len(out), 'pupils', sum(len(x['students']) for x in out), 'pairs', sum(len(x['students']) * (len(x['students']) - 1) // 2 for x in out))
