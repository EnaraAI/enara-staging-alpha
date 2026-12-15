# Mishkat long-essay plan, stage 1 (LMS track, branch claude/lms-mishkat-longessay-s1; never merged). Shared helpers: data loaders,
# the r3 prompt exactly as deploy/modal/mishkat-allam/app.py builds it, the QAES/LAILA -> 0-2 mapping, QWK, bootstrap and ECE.
# Data are read from a local directory (DATA, default ./data) and never committed. QAES is the locked test: nothing here tunes on it.
import csv, glob, json, os, random, re, sys
import numpy as np

csv.field_size_limit(10 ** 9)
DATA = os.environ.get('LE_DATA', 'data')
SAMPLES = json.load(open(os.path.join(os.path.dirname(os.path.abspath(__file__)), 'samples.json')))
SEED = 20261215
TRAITS = ['task_completion', 'grammar_accuracy', 'vocabulary_range', 'organisation', 'mechanics']   # LMS rubric order
QAES_COL = {'grammar_accuracy': 'structure', 'mechanics': 'mechanics', 'vocabulary_range': 'vocabulary', 'organisation': 'organization', 'task_completion': 'relevance'}
LAILA_COL = {'grammar_accuracy': 'grammar', 'mechanics': 'mechanics', 'vocabulary_range': 'vocabulary', 'organisation': 'organization', 'task_completion': 'relevance'}
LAILA_RCOL = {'grammar_accuracy': 'Grm', 'mechanics': 'Mec', 'vocabulary_range': 'Voc', 'organisation': 'Org', 'task_completion': 'Rel'}
binq = lambda v: 0 if v <= 1 else (1 if v <= 3 else 2)   # 0/1-5 -> 0-2 (r3's LAILA training edges)


def to_level(trait, v):
    v = float(v)
    return int(np.clip(np.rint(v), 0, 2)) if trait == 'task_completion' else binq(v)


# The LMS Arabic essay rubric (backend/src/assessment/rubrics/templates.ts, language/essay), as rubricForMishkat7b sends it.
ESSAY_AR = {
    'task_completion': ('إنجاز المطلوب', ['لا يتناول الموضوع', 'يتناول جزءًا من المطلوب', 'يجيب عن الفكرة الرئيسة للمطلوب ولو كانت تفصيلة ضعيفة']),
    'grammar_accuracy': ('صحة القواعد', ['معظم الجمل فيها أخطاء تجعلها صعبة الفهم', 'أخطاء في جمل كثيرة لكن كل جملة مفهومة', 'معظم الجمل صحيحة']),
    'vocabulary_range': ('ثراء المفردات', ['مفردات بسيطة جدًا أو مكررة، أو كلمات خاطئة تشوش المعنى', 'مفردات مناسبة', 'مفردات متنوعة تناسب الموضوع والمستوى ولو كانت بسيطة']),
    'organisation': ('التنظيم والترابط', ['لا ترتيب واضح للأفكار', 'قائمة أفكار تربطها و/ثم فقط', 'ترتيب واضح وأدوات ربط متنوعة وكل فكرة مطورة']),
    'mechanics': ('الإملاء وعلامات الترقيم', ['أخطاء في معظم الجمل وبعض الكلمات صعبة التعرف', 'أخطاء في عدة جمل', 'أخطاء في جمل قليلة فقط']),
}
SYS = ('You are Mishkat, ENARA\'s marker. Mark the student\'s answer with the rubric given in the message: for each criterion choose one '
       'level number from that criterion\'s own levels, using only the level descriptions. Reply with JSON only: {"criteria": {"<code>": '
       '{"level": <number>, "reason": "<one short line>"}}}, with every rubric code once, in the rubric order. Write the reasons in the '
       'language of the answer.')


def lms_essay_request(question, answer):
    rub = [{'id': c, 'title': ESSAY_AR[c][0], 'levels': [{'points': i, 'descriptor': d} for i, d in enumerate(ESSAY_AR[c][1])]} for c in TRAITS]
    return {'lang': 'ar', 'type': 'essay', 'subject': 'arabic', 'grade_level': 12, 'question': question, 'rubric': rub, 'answer': answer}


def build_messages(req):
    """deploy/modal/mishkat-allam/app.py build_prompt (r3: no source section)."""
    lang = 'en' if str(req.get('lang', 'ar')).startswith('en') else 'ar'
    crit = []
    for c in req['rubric']:
        lv = sorted(c['levels'], key=lambda x: float(x['points']))
        crit.append({'code': c['id'], 'title': c.get('title', c['id']), 'levels': [{'level': i, 'description': x.get('descriptor', '')} for i, x in enumerate(lv)]})
    task = str(req.get('question') or '')
    if req.get('model_answer'): task += ('\nالإجابة النموذجية: ' if lang == 'ar' else '\nModel answer: ') + str(req['model_answer'])
    user = 'Rubric (JSON):\n' + json.dumps({'criteria': crit}, ensure_ascii=False) + (f'\n\nTask:\n{task}' if task else '') + f"\n\nStudent answer:\n{req['answer']}"
    return [{'role': 'system', 'content': SYS}, {'role': 'user', 'content': user}]


# ---------------- data ----------------
def read_csv(path):
    with open(path, encoding='utf-8-sig') as f:
        return list(csv.DictReader(f))


def laila_prompts():
    P = {}
    for f in glob.glob(os.path.join(DATA, 'laila', 'prompts', 'prompt*.json')):
        d = json.load(open(f, encoding='utf-8')); P[int(d['prompt_id'])] = d['prompt_text']
    return P


def laila_heldout_ids():
    return {str(x) for x in json.load(open(os.path.join(DATA, 'laila_heldout_summary.json')))['results']['laila']['sampledIds']}


def load_laila():
    rows = read_csv(os.path.join(DATA, 'laila', 'essays_and_scores', 'all_essays_with_indivdual_rater_scores.csv'))
    P = laila_prompts(); hold = laila_heldout_ids(); out = []
    for r in rows:
        y = {t: to_level(t, r[LAILA_COL[t]]) for t in TRAITS}
        raw = {t: float(r[LAILA_COL[t]]) for t in TRAITS}
        def rater(t, k):
            v = r.get(f'{LAILA_RCOL[t]}_R{k}', '')
            try: return to_level(t, float(v))
            except ValueError: return None
        h2 = {t: [rater(t, 1), rater(t, 2)] for t in TRAITS}
        out.append({'id': r['essay_id'], 'src': 'laila', 'prompt_id': int(r['prompt_id']), 'prompt': P.get(int(r['prompt_id']), ''), 'text': r['essay'],
                    'y': y, 'raw': raw, 'h2': h2, 'heldout': r['essay_id'] in hold})
    return out


# QAES: the two QCAW tasks. LAILA reuses the two QAES prompt texts (LAILA prompts 4 and 3); r3's live run used our own translation.
QAES_TASK_TRANSLATED = {
    '1': 'هل توافق أم لا على العبارة التالية: «جعلت الهواتف ورسائل البريد الإلكتروني التواصل بين الناس أقل طابعًا شخصيًا». اكتب مقالًا تستخدم فيه أسبابًا وأمثلة محددة لدعم رأيك.',
    '2': 'هل توافق أم لا على العبارة التالية: «مكّنت التكنولوجيا طلاب اليوم من تعلّم معلومات أكثر بسرعة». اكتب مقالًا تستخدم فيه أسبابًا وأمثلة محددة لدعم رأيك.',
}
QAES_TO_LAILA_PROMPT = {'1': 4, '2': 3}


def load_qaes():
    S = {r['essay_id']: r for r in read_csv(os.path.join(DATA, 'qaes_scores.csv'))}
    T = {r['essay_id']: r for r in read_csv(os.path.join(DATA, 'qaes_texts.csv'))}
    P = laila_prompts(); sample = set(str(x) for x in SAMPLES['qaes50']['ids'])
    out = []
    for eid, s in S.items():
        t = T[eid]
        for tr, col in QAES_COL.items():
            assert int(float(t[col])) == int(float(s[f'{col}_fn'])), f'join mismatch {eid} {col}'
        y = {tr: to_level(tr, s[f'{QAES_COL[tr]}_fn']) for tr in TRAITS}
        h2 = {tr: [to_level(tr, s[f'{QAES_COL[tr]}_r1']), to_level(tr, s[f'{QAES_COL[tr]}_r2'])] for tr in TRAITS}
        raw = {tr: float(s[f'{QAES_COL[tr]}_fn']) for tr in TRAITS}
        es = s['essay_set']
        out.append({'id': eid, 'src': 'qaes', 'set': es, 'prompt': P[QAES_TO_LAILA_PROMPT[es]], 'prompt_translated': QAES_TASK_TRANSLATED[es],
                    'text': t['text'], 'y': y, 'h2': h2, 'raw': raw, 'in50': eid in sample})
    return sorted(out, key=lambda r: int(r['id']))


# ---------------- metrics ----------------
def qwk(a, b, k=3):
    a = np.asarray(a, int); b = np.asarray(b, int); n = len(a)
    if n == 0: return float('nan')
    O = np.bincount(a * k + b, minlength=k * k).reshape(k, k).astype(float)
    W = np.array([[(i - j) ** 2 / (k - 1) ** 2 for j in range(k)] for i in range(k)])
    E = np.outer(O.sum(1), O.sum(0)) / n
    den = (W * E).sum()
    return float(1 - (W * O).sum() / den) if den else 0.0


def boot_ci(fn, n, reps=2000, seed=SEED):
    r = np.random.default_rng(seed); vals = []
    for _ in range(reps):
        idx = r.integers(0, n, n); v = fn(idx)
        if v == v: vals.append(v)
    vals.sort()
    return [float(np.percentile(vals, 2.5)), float(np.percentile(vals, 97.5))] if vals else [None, None]


def ece(conf, correct, bins=10):
    conf = np.asarray(conf, float); correct = np.asarray(correct, float); e = 0.0
    edges = np.linspace(0, 1, bins + 1)
    for i in range(bins):
        m = (conf > edges[i]) & (conf <= edges[i + 1]) if i else (conf >= 0) & (conf <= edges[1])
        if m.any(): e += m.mean() * abs(conf[m].mean() - correct[m].mean())
    return float(e)


def levels_from_score(s, cuts):
    s = np.asarray(s, float)
    return np.where(s < cuts[0], 0, np.where(s < cuts[1], 1, 2)).astype(int)


def tune_cuts(score, y, grid=None):
    """Two cut points on a continuous 0-2 score that maximise QWK against y (ties: closest to 0.5/1.5)."""
    grid = grid if grid is not None else np.round(np.arange(0.05, 2.0, 0.025), 3)
    best = (-9, 0, (0.5, 1.5))
    for i, c0 in enumerate(grid):
        for c1 in grid[i + 1:]:
            q = qwk(y, levels_from_score(score, (c0, c1)))
            tie = -abs(c0 - 0.5) - abs(c1 - 1.5)
            if (q, tie) > (best[0], best[1]): best = (q, tie, (float(c0), float(c1)))
    return best[2], best[0]
