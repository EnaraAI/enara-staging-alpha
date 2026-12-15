# Builds the ONE batch of r3 requests for the stage-1 GPU job (r3 per-level probabilities; inference only). Every request is exactly
# what the LMS sends for that item (client.ts -> app.py), so the job's prompts equal the live service's prompts. Output: JSON lines
# {id, group, req}; the texts stay on the runner and in the ephemeral Modal job, and only ids and numbers come back.
#   qaes          all 195 QAES essays, task = the original Arabic prompt (LAILA prompts 4 and 3 are the two QAES prompts). The 145
#                 outside the quick-test 50 are the locked final test: scored here so no second GPU job is needed, read once at the end.
#   qaes_tr50     the quick-test 50 with the translated task the live run used (checks the job reproduces the live marks)
#   laila_test    LAILA's 200 test essays (the no-regression check)
#   calib         LAILA outside the test: every essay >= 300 words, plus 300 drawn from 200-299 words (seeded)
#   corrupt       60 corrupted essays per kind (corrupt.py, seeded), so r3's reaction to each kind of damage is measured
#   sens          sensitivity: 12 quick-test essays and 12 long calibration essays, each with paragraphs shuffled, first half, second half
#   exams         the 50 Egyptian short answers of the live run 2 (same rubric, model answer and stem)
# Usage: python build_gpu_requests.py CORRUPTED.json OUT.jsonl   (LE_DATA = data dir with exams.csv and exams50_sample.json)
import json, os, random, re, sys
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import common as C
import features as F

corr_path, out_path = sys.argv[1:3]
r = random.Random(C.SEED + 7)
laila = C.load_laila(); qaes = C.load_qaes(); corr = json.load(open(corr_path))
out = []
add = lambda i, g, req: out.append({'id': i, 'group': g, 'req': req})
for q in qaes:
    add(f'qaes:{q["id"]}', 'qaes', C.lms_essay_request(q['prompt'], q['text']))
    if q['in50']: add(f'qaes_tr50:{q["id"]}', 'qaes_tr50', C.lms_essay_request(q['prompt_translated'], q['text']))
for x in laila:
    if x['heldout']: add(f'laila_test:{x["id"]}', 'laila_test', C.lms_essay_request(x['prompt'], x['text']))
tr = [x for x in laila if not x['heldout']]
long_ = [x for x in tr if len(x['text'].split()) >= 300]
mid = sorted([x for x in tr if 200 <= len(x['text'].split()) < 300], key=lambda x: x['id']); r.shuffle(mid)
for x in long_ + mid[:300]: add(f'calib:{x["id"]}', 'calib', C.lms_essay_request(x['prompt'], x['text']))
kinds = sorted({c['kind'] for c in corr})
for k in kinds:
    pool = sorted([c for c in corr if c['kind'] == k], key=lambda c: c['id']); r.shuffle(pool)
    for c in pool[:60]: add(f'corrupt:{c["id"]}', 'corrupt', C.lms_essay_request(c['prompt'], c['text']))


def variants(text):
    P = F.paragraphs(text); S = F.sentences(text); v = {}
    if len(P) >= 3:
        q = P[:]
        while q == P: r.shuffle(q)
        v['para_shuffle'] = '\n'.join(q)
    else:
        q = S[:]; r.shuffle(q); v['para_shuffle'] = ' '.join(q)
    h = max(1, len(S) // 2); v['first_half'] = ' '.join(S[:h]); v['second_half'] = ' '.join(S[h:])
    return v


q50 = sorted([q for q in qaes if q['in50']], key=lambda q: int(q['id'])); r.shuffle(q50)
cl = sorted([x for x in long_ if len(x['text'].split()) >= 350], key=lambda x: x['id']); r.shuffle(cl)
for base, g, items in (('qaes', 'sens', q50[:12]), ('calib', 'sens', cl[:12])):
    for x in items:
        for name, t in variants(x['text']).items():
            add(f'sens:{base}:{x["id"]}:{name}', 'sens', C.lms_essay_request(x['prompt'], t))

# Egyptian short answers (mishkatEvalExams.ts, run 49522346810): same rows, points, rubric, stem and model answer.
STEM = 'سؤال من امتحان الدراسات الاجتماعية (التاريخ) للصف الثالث الثانوي. أجب إجابة قصيرة.'
POINT_LV = ['ناقصة أو خاطئة', 'مذكورة بشكل صحيح']
ACC = ('الدقة مقارنة بالنص', ['ادعاءات تخالف النص أو ليست فيه', 'يوافق النص في الغالب مع خطأ بسيط أو ادعاء غير مدعوم', 'كل ما ذُكر يوافق النص'])
CLAR = ('الوضوح', ['غير واضح', 'واضح ومباشر'])


def points_of(model):
    pts = []
    for raw in re.split(r'\s*[,،]\s*', re.sub(r'[.。]\s*$', '', model)):
        p = re.sub(r'^و\s+', '', raw.strip())
        if not p: continue
        if pts and len(p.split()) < 2: pts[-1] += ' ' + p
        else: pts.append(p)
    return pts or [model.strip()]


ex_path = os.path.join(C.DATA, 'exams.csv'); smp_path = os.path.join(C.DATA, 'exams50_sample.json')
if os.path.exists(ex_path):
    smp = json.load(open(smp_path)) if os.path.exists(smp_path) else C.SAMPLES['exams50']
    rows = C.read_csv(ex_path)
    for s in smp['rows']:
        x = rows[s['row'] - 2]
        assert x['id'] == s['q'] and x['StudentAnswer'].strip() and ('mark' not in s or abs(float(x['degree']) - s['mark']) < 1e-9), f"exam row mismatch {s['row']}"
        model = x['TeacherAnswer'].strip(); pts = points_of(model)
        rub = [{'id': f'point_{i + 1}', 'title': p, 'levels': [{'points': j, 'descriptor': d} for j, d in enumerate(POINT_LV)]} for i, p in enumerate(pts)]
        rub += [{'id': 'accuracy_vs_source', 'title': ACC[0], 'levels': [{'points': j, 'descriptor': d} for j, d in enumerate(ACC[1])]},
                {'id': 'structure', 'title': CLAR[0], 'levels': [{'points': j, 'descriptor': d} for j, d in enumerate(CLAR[1])]}]
        if 'rubrics' in smp:
            ids = [c['id'] for c in rub]; want = [c['id'] for c in smp['rubrics'][s['q']]]
            assert ids == want, f'rubric mismatch q{s["q"]}: {ids} vs {want}'
        add(f'exams:{s["row"]}', 'exams', {'lang': 'ar', 'type': 'short_answer', 'subject': 'social_studies', 'grade_level': 12, 'question': STEM,
                                           'model_answer': model, 'rubric': rub, 'answer': x['StudentAnswer'].strip()})
with open(out_path, 'w') as f:
    for o in out: f.write(json.dumps(o, ensure_ascii=False) + '\n')
import collections
print(len(out), 'requests', dict(collections.Counter(o['group'] for o in out)))
