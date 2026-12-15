# Rubric-conditioned marking of r3 (LMS track, branch claude/lms-mishkat-rubric-cond; never merged, no PR). Shared helpers.
# The question: if the LMS sends a system's OWN standard rubric (criteria names, level descriptors, the answer key or task) through the
# existing contract (client.ts -> app.py build_prompt; nothing new on the server), does r3 follow it, compared with today's LMS rubric?
# Every variant below is a plain LMS request: rubric [{id, title, levels: [{points, descriptor}]}], question, model_answer, answer.
# Data are read from LE_DATA (downloaded on the runner, pinned) and never committed. Forbidden and never loaded here:
#   - the 145 QAES test essays (only the 50 dev ids are read; every other QAES row is skipped before its text or marks are parsed);
#   - the Egyptian test questions 3, 6, 16, 17, 22 (dropped on load).
# LAILA-200 is scored once as a final report row only; nothing is chosen on it.
import csv, glob, json, os, random, re
import numpy as np

csv.field_size_limit(10 ** 9)
DATA = os.environ.get('LE_DATA', 'data')
HERE = os.path.dirname(os.path.abspath(__file__))
SEED = 20261216
TRAITS = ['task_completion', 'grammar_accuracy', 'vocabulary_range', 'organisation', 'mechanics']
binq = lambda v: 0 if v <= 1 else (1 if v <= 3 else 2)   # CAST 0-5 -> 0-2 (the edges r3 was trained on)


def to_level(trait, v):
    v = float(v)
    return int(np.clip(np.rint(v), 0, 2)) if trait == 'task_completion' else binq(v)


def read_csv(path):
    with open(path, encoding='utf-8-sig') as f:
        return list(csv.DictReader(f))


# ---------------- today's LMS rubrics (templates.ts), as rubricForMishkat7b sends them ----------------
ESSAY_AR = {
    'task_completion': ('إنجاز المطلوب', ['لا يتناول الموضوع', 'يتناول جزءًا من المطلوب', 'يجيب عن الفكرة الرئيسة للمطلوب ولو كانت تفصيلة ضعيفة']),
    'grammar_accuracy': ('صحة القواعد', ['معظم الجمل فيها أخطاء تجعلها صعبة الفهم', 'أخطاء في جمل كثيرة لكن كل جملة مفهومة', 'معظم الجمل صحيحة']),
    'vocabulary_range': ('ثراء المفردات', ['مفردات بسيطة جدًا أو مكررة، أو كلمات خاطئة تشوش المعنى', 'مفردات مناسبة', 'مفردات متنوعة تناسب الموضوع والمستوى ولو كانت بسيطة']),
    'organisation': ('التنظيم والترابط', ['لا ترتيب واضح للأفكار', 'قائمة أفكار تربطها و/ثم فقط', 'ترتيب واضح وأدوات ربط متنوعة وكل فكرة مطورة']),
    'mechanics': ('الإملاء وعلامات الترقيم', ['أخطاء في معظم الجمل وبعض الكلمات صعبة التعرف', 'أخطاء في عدة جمل', 'أخطاء في جمل قليلة فقط']),
}
POINT_LV = ['ناقصة أو خاطئة', 'مذكورة بشكل صحيح']
ACC = ('الدقة مقارنة بالنص', ['ادعاءات تخالف النص أو ليست فيه', 'يوافق النص في الغالب مع خطأ بسيط أو ادعاء غير مدعوم', 'كل ما ذُكر يوافق النص'])
CLAR = ('الوضوح', ['غير واضح', 'واضح ومباشر'])


def crit(cid, title, descs):
    return {'id': cid, 'title': title, 'levels': [{'points': i, 'descriptor': d} for i, d in enumerate(descs)]}


def points_of(model):   # mishkatEvalExams.ts pointsOf
    pts = []
    for raw in re.split(r'\s*[,،]\s*', re.sub(r'[.。]\s*$', '', model)):
        p = re.sub(r'^و\s+', '', raw.strip())
        if not p: continue
        if pts and len(p.split()) < 2: pts[-1] += ' ' + p
        else: pts.append(p)
    return pts or [model.strip()]


# ---------------- Qatari system: CAST (Qatar University Testing Center), the rubric QAES and LAILA were marked with ----------------
# Text: LAILA's published rubric files (rubrics/<trait>/<trait>_rubric_prompt<k>.txt, Arabic, verbatim, read at run time, not committed).
# QAES set 1 = LAILA prompt 4, set 2 = LAILA prompt 3 (same CAST prompts). QAES calls the grammar trait "structure".
CAST_TRAIT = {'task_completion': 'relevance', 'grammar_accuracy': 'grammar', 'vocabulary_range': 'vocabulary', 'organisation': 'organization', 'mechanics': 'mechanics'}
CAST_TITLE = {'relevance': 'الصلة بالموضوع', 'grammar': 'التراكيب النحوية', 'vocabulary': 'المفردات', 'organization': 'التنظيم', 'mechanics': 'الإملاء وعلامات الترقيم والتنسيق'}
CAST_SYS = ('يُصحَّح هذا المقال وفق سلّم اختبار المهارات الأكاديمية الأساسية (CAST) في قطر. طبّق أوصاف الدرجات كما هي بالضبط، '
            'ولا تمنح درجة إلا إذا انطبق وصفها على المقال كله. إذا كانت الصلة بالموضوع صفرًا فكل المعايير الأخرى صفر.')


def cast_levels(prompt_id, trait):
    f = os.path.join(DATA, 'laila', 'rubrics', trait, f'{trait}_rubric_prompt{prompt_id}.txt')
    d = {}
    for line in open(f, encoding='utf-8').read().splitlines():
        m = re.match(r'\s*الدرجة\s*(\d)\s*[:：]\s*(.+?)\s*$', line)
        if m: d[int(m.group(1))] = m.group(2)
    n = 3 if trait == 'relevance' else 6
    assert sorted(d) == list(range(n)), f'CAST rubric {trait} p{prompt_id}: levels {sorted(d)}'
    return [d[i] for i in range(n)]


def cast_rubric(prompt_id, six):
    """six=True: CAST's own 0-5 scale (relevance 0-2), verbatim. six=False: merged onto Mishkat's 3 levels (0-1 / 2-3 / 4-5)."""
    out = []
    for t in TRAITS:
        ct = CAST_TRAIT[t]; lv = cast_levels(prompt_id, ct)
        if ct != 'relevance' and not six:
            lv = [f'{lv[2 * k + 1]} أو: {lv[2 * k]}' for k in range(3)]   # Mishkat level k = CAST 2k+1, or 2k
        out.append(crit(ct, CAST_TITLE[ct], lv))
    return out


# ---------------- answer-key systems (short answers): mark out of 5 against the official model answer ----------------
# Egyptian exams are marked against the ministry's published model answer (نموذج الإجابة), out of the question's marks; the official
# model answers say an answer that gives the meaning in the student's own words is accepted. The Zenodo set carries exactly that:
# the teacher's model answer and a mark out of 5. AR-ASAG (Algeria) is marked the same way (two teachers, 0-5, model answer).
KEY6 = ['لا يذكر أي عنصر صحيح من الإجابة النموذجية، أو الإجابة خاطئة أو خارج السؤال',
        'يذكر فكرة واحدة قريبة من الإجابة النموذجية فقط، ناقصة أو غير دقيقة',
        'يذكر أقل من نصف عناصر الإجابة النموذجية بشكل صحيح',
        'يذكر نحو نصف عناصر الإجابة النموذجية بشكل صحيح',
        'يذكر معظم عناصر الإجابة النموذجية بشكل صحيح مع نقص بسيط',
        'يذكر كل عناصر الإجابة النموذجية بشكل صحيح ولو بأسلوبه الخاص']
KEY3 = ['لا يذكر عناصر الإجابة النموذجية أو يذكرها خطأ', 'يذكر بعض عناصر الإجابة النموذجية', 'يذكر كل عناصر الإجابة النموذجية أو معظمها بشكل صحيح']
KEY_SYS = ('التصحيح وفق نموذج الإجابة الرسمي: الدرجة من 5 بحسب عدد عناصر الإجابة النموذجية التي ذكرها الطالب بشكل صحيح، '
           'وتُقبل الإجابة إذا عبّر الطالب عن المعنى بأسلوبه.')

ESSAY_VARIANTS = ['E0', 'C3', 'C6', 'C3s', 'C6s']   # E0 = today's LMS rubric
SHORT_VARIANTS = ['S0', 'S6', 'S6s', 'S3']          # S0 = today's LMS short-answer rubric (points checklist + accuracy + clarity)


def essay_request(variant, prompt_id, task, answer):
    base = {'lang': 'ar', 'type': 'essay', 'subject': 'arabic', 'grade_level': 12, 'answer': answer}
    if variant == 'E0':
        return {**base, 'question': task, 'rubric': [crit(t, *ESSAY_AR[t]) for t in TRAITS]}
    six = variant.startswith('C6'); q = (CAST_SYS + '\n\n' + task) if variant.endswith('s') else task
    return {**base, 'question': q, 'rubric': cast_rubric(prompt_id, six)}


def essay_levels(variant, crit_out):
    """The job's criteria list -> {LMS trait: 0-2 level or None}."""
    by = {c['id']: c for c in crit_out}; out = {}
    for t in TRAITS:
        c = by.get(t if variant == 'E0' else CAST_TRAIT[t])
        li = None if c is None else c.get('level_index')
        if li is not None and variant.startswith('C6') and t != 'task_completion': li = binq(li)
        out[t] = li
    return out


def short_request(variant, stem, model, answer, subject):
    base = {'lang': 'ar', 'type': 'short_answer', 'subject': subject, 'grade_level': 12, 'answer': answer, 'model_answer': model}
    if variant == 'S0':
        pts = points_of(model)
        rub = [{'id': f'point_{i + 1}', 'title': p, 'levels': [{'points': j, 'descriptor': d} for j, d in enumerate(POINT_LV)]} for i, p in enumerate(pts)]
        rub += [crit('accuracy_vs_source', *ACC), crit('structure', *CLAR)]
        return {**base, 'question': stem, 'rubric': rub}
    if variant == 'S3': return {**base, 'question': stem, 'rubric': [crit('mark', 'الدرجة', KEY3)]}
    q = (KEY_SYS + '\n\n' + stem) if variant.endswith('s') else stem
    return {**base, 'question': q, 'rubric': [crit('mark', 'الدرجة من 5', KEY6)]}


def short_mark(variant, crit_out):
    """The job's criteria -> a mark 0-5 (float) or None. S0: 5 x points present / points (points only, as REPORT5)."""
    if variant == 'S0':
        p = [c for c in crit_out if c['id'].startswith('point_')]
        if not p or any(c.get('level_index') is None for c in p): return None
        return 5.0 * sum(c['level_index'] for c in p) / len(p)
    c = crit_out[0] if crit_out else None
    if not c or c.get('level_index') is None: return None
    return float(c['level_index']) * (2.5 if variant == 'S3' else 1.0)


round_half_up = lambda v: int(np.floor(float(v) + 0.5))

# ---------------- data loaders ----------------
QAES_COL = {'grammar_accuracy': 'structure', 'mechanics': 'mechanics', 'vocabulary_range': 'vocabulary', 'organisation': 'organization', 'task_completion': 'relevance'}
LAILA_COL = {'grammar_accuracy': 'grammar', 'mechanics': 'mechanics', 'vocabulary_range': 'vocabulary', 'organisation': 'organization', 'task_completion': 'relevance'}
LAILA_RCOL = {'grammar_accuracy': 'Grm', 'mechanics': 'Mec', 'vocabulary_range': 'Voc', 'organisation': 'Org', 'task_completion': 'Rel'}
QAES_TO_LAILA_PROMPT = {'1': 4, '2': 3}


def qaes50_ids():
    return [str(x) for x in json.load(open(os.path.join(HERE, '..', 'mishkat-longessay', 'samples.json')))['qaes50']['ids']]


def laila_prompts():
    P = {}
    for f in glob.glob(os.path.join(DATA, 'laila', 'prompts', 'prompt*.json')):
        d = json.load(open(f, encoding='utf-8')); P[int(d['prompt_id'])] = d['prompt_text']
    return P


def load_qaes50(with_text=True):
    """ONLY the 50 dev essays. Other rows are skipped by id before any field but the id is used."""
    keep = set(qaes50_ids()); P = laila_prompts(); out = {}
    for s in read_csv(os.path.join(DATA, 'qaes_scores.csv')):
        if s['essay_id'] not in keep: continue
        es = s['essay_set']
        out[s['essay_id']] = {'id': s['essay_id'], 'prompt_id': QAES_TO_LAILA_PROMPT[es], 'prompt': P[QAES_TO_LAILA_PROMPT[es]],
                              'y': {t: to_level(t, s[f'{QAES_COL[t]}_fn']) for t in TRAITS}}
    if with_text:
        for t in read_csv(os.path.join(DATA, 'qaes_texts.csv')):
            if t['essay_id'] in out: out[t['essay_id']]['text'] = t['text']
    assert len(out) == 50
    return [out[i] for i in sorted(out, key=int)]


def laila_heldout_ids():
    return {str(x) for x in json.load(open(os.path.join(DATA, 'laila_heldout_summary.json')))['results']['laila']['sampledIds']}


def load_laila():
    P = laila_prompts(); hold = laila_heldout_ids(); out = []
    for r in read_csv(os.path.join(DATA, 'laila', 'essays_and_scores', 'all_essays_with_indivdual_rater_scores.csv')):
        out.append({'id': r['essay_id'], 'prompt_id': int(r['prompt_id']), 'prompt': P.get(int(r['prompt_id']), ''), 'text': r['essay'],
                    'y': {t: to_level(t, r[LAILA_COL[t]]) for t in TRAITS}, 'is200': r['essay_id'] in hold})
    return out


EGY_TEST_Q = {'3', '6', '16', '17', '22'}   # forbidden: never loaded
EGY_DEV_Q = ['1', '8', '19', '21']
EGY_STEM = 'سؤال من امتحان الدراسات الاجتماعية (التاريخ) للصف الثالث الثانوي. أجب إجابة قصيرة.'


def load_egypt():
    """mishkatEvalExams.ts cleanRows, with the test questions dropped first."""
    by = {}
    for i, x in enumerate(read_csv(os.path.join(DATA, 'exams.csv'))):
        if x['id'] in EGY_TEST_Q: continue
        ans = (x['StudentAnswer'] or '').strip()
        try: mark = float(x['degree'])
        except ValueError: continue
        if not ans or not (0 <= mark <= 5): continue
        by.setdefault((x['id'], ans), []).append({'row': i + 2, 'q': x['id'], 'model': x['TeacherAnswer'].strip(), 'answer': ans, 'mark': mark})
    return [g[0] for g in by.values() if len({r['mark'] for r in g}) == 1]


def load_arasag():
    """build_sft.py arasag(): the questions r3 held out (every 10th) only. Mark = the two teachers' average (0-5)."""
    R = re.compile(r'^\s*(\d+(?:\.\d+)?)\s+(\d+(?:\.\d+)?)\s+(\d+(?:\.\d+)?)\s+\[\d+\]\s*(.+?)\s*$')
    q = a = None; qi = -1; rows = []
    for line in open(os.path.join(DATA, 'arasag.txt'), encoding='utf-8', errors='replace').read().splitlines():
        s = line.strip()
        if re.match(r'^(Question|السؤال)\s*[:：]', s): q = s.split(':', 1)[1].strip(); qi += 1; continue
        if re.match(r'^(Answer|الإجابة|الجواب)\s*[:：]', s): a = s.split(':', 1)[1].strip(); continue
        m = R.match(line)
        if m and m.group(4).strip(): rows.append({'id': f'arasag-{len(rows)}', 'q': q or '', 'model': a or '', 'qi': qi, 'mark': float(m.group(3)), 'answer': m.group(4)})
    hold = set(sorted({r['qi'] for r in rows})[::10])
    return [r for r in rows if r['qi'] in hold]


# ---------------- metrics ----------------
def qwk(a, b, k):
    a = np.asarray(a, int); b = np.asarray(b, int); n = len(a)
    if n == 0: return float('nan')
    O = np.bincount(a * k + b, minlength=k * k).reshape(k, k).astype(float)
    W = np.array([[(i - j) ** 2 / (k - 1) ** 2 for j in range(k)] for i in range(k)])
    E = np.outer(O.sum(1), O.sum(0)) / n; den = (W * E).sum()
    return float(1 - (W * O).sum() / den) if den else 0.0


def boot_ci(fn, n, reps=2000, seed=SEED):
    r = np.random.default_rng(seed); vals = []
    for _ in range(reps):
        v = fn(r.integers(0, n, n))
        if v == v: vals.append(v)
    return [float(np.percentile(vals, 2.5)), float(np.percentile(vals, 97.5))] if vals else [None, None]
