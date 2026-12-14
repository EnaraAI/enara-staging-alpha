# Anti-cheat accuracy test, step 4: INNOCENT multiple-choice exams from real classes.
# Source: Eedi (NeurIPS 2020 Education Challenge, tasks 1-2): real pupils' answers to 4-option maths diagnostic questions, with the
# option each pupil chose, the class (GroupId) and the quiz (QuizId). One "exam" here = one class taking one quiz: real classmates,
# real distractor choices (Eedi's distractors are built from common misconceptions, so innocent pupils often share wrong answers:
# a hard, realistic test for mcq_copying). Licence: CC BY-NC-ND 4.0 (evaluation only; nothing from it is committed or shared).
# Usage: python3 prep_mcq.py <eedi_merged.parquet> <out.json> [exams=4000]
import json, random, sys
import pandas as pd

SRC, OUT = sys.argv[1], sys.argv[2]
N = int(sys.argv[3]) if len(sys.argv) > 3 else 4000
rng = random.Random(77)
d = pd.read_parquet(SRC, columns=['QuestionId', 'UserId', 'AnswerValue', 'CorrectAnswer', 'GroupId', 'QuizId', 'DateAnswered'])
d = d.dropna(subset=['GroupId', 'QuizId'])
d = d.drop_duplicates(['GroupId', 'QuizId', 'UserId', 'QuestionId'])
g = d.groupby(['GroupId', 'QuizId'])
stats = g.agg(students=('UserId', 'nunique'), questions=('QuestionId', 'nunique'))
ok = stats[(stats.questions >= 10) & (stats.students >= 10) & (stats.students <= 40)].index.tolist()
rng.shuffle(ok)
exams = []
for key in ok:
    df = g.get_group(key)
    items = sorted(df.QuestionId.unique().tolist())
    per = df.groupby('UserId')
    students = []
    for uid, s in per:
        if s.QuestionId.nunique() < 0.8 * len(items): continue
        students.append({'id': f'u{int(uid)}', 'answers': {str(int(q)): int(a) for q, a in zip(s.QuestionId, s.AnswerValue)}})
    if len(students) < 10: continue
    correct = {str(int(q)): int(c) for q, c in df.groupby('QuestionId').CorrectAnswer.first().items()}
    exams.append({'id': f'eedi:g{int(key[0])}:q{int(key[1])}', 'quiz': int(key[1]), 'split': 'dev' if int(key[1]) % 2 == 0 else 'test',
                  'items': [str(int(q)) for q in items], 'options': 4, 'correct': correct, 'students': students})
    if len(exams) >= N: break
json.dump({'exams': exams}, open(OUT, 'w'))
import statistics as st
print('exams', len(exams), 'dev', sum(e['split'] == 'dev' for e in exams), 'students/exam', st.median(len(e['students']) for e in exams),
      'items/exam', st.median(len(e['items']) for e in exams), 'pairs', sum(len(e['students']) * (len(e['students']) - 1) // 2 for e in exams),
      'student-exams', sum(len(e['students']) for e in exams))
