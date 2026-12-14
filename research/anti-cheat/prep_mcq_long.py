# Longer innocent exams for mcq_copying: one real class's answers to 2 or 4 Eedi quizzes, put together as one 20- or 40-question
# exam (the same pupils, each question kept as it was). Most school tests are 20-40 questions, while one Eedi quiz is 10, and a
# copying test's power depends on the number of questions. Licence and source: as prep_mcq.py.
# Usage: python3 prep_mcq_long.py <eedi_merged.parquet> <out prefix> [classes=2000]
import json, random, sys
import pandas as pd

SRC, OUT = sys.argv[1], sys.argv[2]
N = int(sys.argv[3]) if len(sys.argv) > 3 else 2000
rng = random.Random(91)
d = pd.read_parquet(SRC, columns=['QuestionId', 'UserId', 'AnswerValue', 'CorrectAnswer', 'GroupId', 'QuizId'])
d = d.dropna(subset=['GroupId', 'QuizId']).drop_duplicates(['GroupId', 'QuizId', 'UserId', 'QuestionId'])
d['GroupId'] = d.GroupId.astype('int64'); d['QuizId'] = d.QuizId.astype('int64')
st = d.groupby(['GroupId', 'QuizId']).agg(students=('UserId', 'nunique'), questions=('QuestionId', 'nunique')).reset_index()
st = st[(st.questions >= 8) & (st.questions <= 12) & (st.students >= 10) & (st.students <= 40)]
per_group = st.groupby('GroupId').QuizId.apply(list)
groups = [g for g, qs in per_group.items() if len(qs) >= 4]
rng.shuffle(groups)
keep = set(groups)
d = d[d.GroupId.isin(keep)]
out = {2: [], 3: [], 4: []}
for g, df in d.groupby('GroupId'):
    # the class's quizzes with the most pupils, whose pupil sets overlap most
    users = {q: set(df[df.QuizId == q].UserId.unique()) for q in per_group[g]}
    quizzes = sorted(per_group[g], key=lambda q: -len(users[q]))[:8]
    best = max(([a, b, c, e] for a, b, c, e in __import__('itertools').combinations(quizzes, 4)), key=lambda qs: len(set.intersection(*[users[q] for q in qs])))
    quizzes = best
    sub = df[df.QuizId.isin(quizzes)]
    items_by_quiz = {q: sorted(sub[sub.QuizId == q].QuestionId.unique().tolist()) for q in quizzes}
    for k in (2, 3, 4):
        qz = quizzes[:k]
        items = [f'{q}:{i}' for q in qz for i in items_by_quiz[q]]
        s2 = sub[sub.QuizId.isin(qz)]
        students = []
        for uid, s in s2.groupby('UserId'):
            ans = {f'{q}:{i}': int(a) for q, i, a in zip(s.QuizId, s.QuestionId, s.AnswerValue)}
            if len(ans) >= 0.8 * len(items): students.append({'id': f'u{int(uid)}', 'answers': ans})
        if len(students) < 10: continue
        corr = {f'{q}:{i}': int(c) for (q, i), c in s2.groupby(['QuizId', 'QuestionId']).CorrectAnswer.first().items()}
        out[k].append({'id': f'eedi:g{g}:k{k}', 'split': 'dev' if g % 2 == 0 else 'test', 'items': items, 'options': 4, 'correct': corr, 'students': students})
    if len(out[4]) >= N: break
for k in (2, 3, 4):
    json.dump({'exams': out[k]}, open(f'{OUT}_{k * 10}.json', 'w'))
    e = out[k]
    print(k * 10, 'questions: exams', len(e), 'student-exams', sum(len(x['students']) for x in e), 'pairs', sum(len(x['students']) * (len(x['students']) - 1) // 2 for x in e),
          'median items', sorted(len(x['items']) for x in e)[len(e) // 2] if e else 0)
