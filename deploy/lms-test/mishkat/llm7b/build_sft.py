# Mishkat 7B fine-tune data (owner-approved, 2 Dec 2026): builds the LoRA training set and the held-out evaluation sets for ALLaM-7B.
# Task as served: (rubric JSON, task/prompt, answer) -> JSON with a level and a one-line reason per criterion. The rubric varies (criteria
# subset and order, Arabic/English titles, 2- or 3-level scales, other rubrics such as "overall" or "content"), so the model must read it.
# Corpora are downloaded at run time on the runner; texts go only to private files (a Modal Volume / an Actions artifact), never committed.
# Licences: ELLIPSE, ASAP 2.0 CC BY 4.0; AR-ASAG CC BY 4.0; model-marked pools and the constructed/book data are ENARA's own (synthetic).
# LAILA (CC BY-NC-ND) and AR-AES (no licence; authors' permission needed): evaluation only in round 1; from round 2 also training, by owner
# decision (2 Dec 2026, «شغلهم عادي متقلقش»; he accepts the risk). The 200 LAILA re-check essays always stay held out.
# Usage: python build_sft.py --out DIR --baseline summary.json --pools DIR --constructed constructed-ar.json --books books-train.json
#                            --sim DIR(mishkat_sim) [--saudi saudi.jsonl]
import argparse, io, json, os, random, re, subprocess, zipfile, collections
import numpy as np, pandas as pd

rng = random.Random(20261202)
import sys as _sys; _sys.path.insert(0, os.path.dirname(os.path.abspath(__file__))); import fusha_rules as FR
BADP = None
FUSHA = None   # round 3: a fusha_rules.Checker built from edited MSA text (--fusha_ref), else no cap
SYS = ('You are Mishkat, ENARA\'s marker. Mark the student\'s answer with the rubric given in the message: for each criterion choose one '
       'level number from that criterion\'s own levels, using only the level descriptions. Reply with JSON only: {"criteria": {"<code>": '
       '{"level": <number>, "reason": "<one short line>"}}}, with every rubric code once, in the rubric order. Write the reasons in the '
       'language of the answer.')

L = lambda ar, en: (ar, en)
ESSAY = {  # templates.ts language essay (v3b)
    'task_completion': (L('إنجاز المطلوب', 'Task completion'), [L('لا يتناول الموضوع', 'Off the task'), L('يتناول جزءًا من المطلوب', 'Covers part of the task'), L('يجيب عن الفكرة الرئيسة للمطلوب ولو كانت تفصيلة ضعيفة', 'Answers the main point of the task, even if one detail is thin')]),
    'grammar_accuracy': (L('صحة القواعد', 'Grammar accuracy'), [L('معظم الجمل فيها أخطاء تجعلها صعبة الفهم', 'Most sentences have errors that make them hard to understand'), L('أخطاء في جمل كثيرة لكن كل جملة مفهومة', 'Errors in many sentences, but each one can be understood'), L('معظم الجمل صحيحة', 'Most sentences are correct')]),
    'vocabulary_range': (L('ثراء المفردات', 'Vocabulary range'), [L('مفردات بسيطة جدًا أو مكررة، أو كلمات خاطئة تشوش المعنى', 'Very basic or repeated words, or wrong words blur the meaning'), L('مفردات مناسبة', 'Adequate vocabulary'), L('مفردات متنوعة تناسب الموضوع والمستوى ولو كانت بسيطة', 'Varied words that fit the topic and level, even if simple')]),
    'organisation': (L('التنظيم والترابط', 'Organisation'), [L('لا ترتيب واضح للأفكار', 'No clear order'), L('قائمة أفكار تربطها و/ثم فقط', 'A list of ideas joined only by and/then'), L('ترتيب واضح وأدوات ربط متنوعة وكل فكرة مطورة', 'Clear order, varied linking, each idea developed')]),
    'mechanics': (L('الإملاء وعلامات الترقيم', 'Spelling and punctuation'), [L('أخطاء في معظم الجمل وبعض الكلمات صعبة التعرف', 'Errors in most sentences; some words hard to recognise'), L('أخطاء في عدة جمل', 'Errors in several sentences'), L('أخطاء في جمل قليلة فقط', 'Errors in only a few sentences')]),
}
SHORT = {  # templates.ts language short answer (v3b)
    'task_completion': (L('إنجاز المطلوب', 'Task completion'), [L('لا يجيب عن المطلوب', 'Does not answer the task'), L('يجيب عن جزء من المطلوب', 'Answers part of the task'), L('يجيب عن الفكرة الرئيسة للمطلوب', 'Answers the main point of the task')]),
    'grammar_accuracy': (L('صحة القواعد', 'Grammar accuracy'), [L('أخطاء تعيق الفهم', 'Errors that block the meaning'), L('المعنى واضح رغم بعض الأخطاء', 'Meaning clear, even with some errors')]),
    'mechanics': (L('الإملاء وعلامات الترقيم', 'Spelling and punctuation'), [L('أخطاء تجعل القراءة صعبة', 'Errors make it hard to read'), L('القراءة سهلة رغم بعض الأخطاء', 'Easy to read, even with some errors')]),
}
OVERALL = {'overall': (L('الجودة العامة', 'Overall quality'), [L('ضعيف: أفكار قليلة غير مطورة وأخطاء كثيرة', 'Weak: few undeveloped ideas and many errors'), L('مقبول: يتناول الموضوع بأفكار بسيطة وبعض الأخطاء', 'Adequate: addresses the topic with simple ideas and some errors'), L('جيد: أفكار واضحة ومطورة ولغة سليمة في الغالب', 'Good: clear, developed ideas and mostly accurate language')])}
CONTENT = {'content': (L('صحة المحتوى', 'Content accuracy'), [L('لا يذكر عناصر الإجابة النموذجية أو يذكرها خطأ', 'Misses or gets wrong the points of the model answer'), L('يذكر بعض عناصر الإجابة النموذجية', 'Gives some points of the model answer'), L('يذكر معظم عناصر الإجابة النموذجية بشكل صحيح', 'Gives most points of the model answer correctly')])}

def rubric(base, codes, lang, shuffle=True):
    codes = list(codes); k = 0 if lang == 'ar' else 1
    if rng.random() < 0.15: k = 1 - k   # sometimes the rubric is in the other language
    if shuffle and rng.random() < 0.5: rng.shuffle(codes)
    return [{'code': c, 'title': base[c][0][k], 'levels': [{'level': i, 'description': lv[k]} for i, lv in enumerate(base[c][1])]} for c in codes]

def reason(base, c, lvl, lang, extra=None):
    k = 0 if lang == 'ar' else 1
    return extra or base[c][1][lvl][k]

def example(lang, rub, task, answer, labels, reasons, meta, source=None):
    src = f"\n\nSource ({source[0]}):\n{source[1]}" if source else ''   # round 4: the serving app's format (deploy/modal/mishkat-allam/app.py)
    user = 'Rubric (JSON):\n' + json.dumps({'criteria': rub}, ensure_ascii=False) + (f'\n\nTask:\n{task}' if task else '') + src + f'\n\nStudent answer:\n{answer}'
    out = {'criteria': {r['code']: {'level': int(labels[r['code']]), 'reason': reasons[r['code']]} for r in rub}}
    return {'messages': [{'role': 'system', 'content': SYS}, {'role': 'user', 'content': user}, {'role': 'assistant', 'content': json.dumps(out, ensure_ascii=False)}],
            'meta': {**meta, 'lang': lang, 'labels': {r['code']: int(labels[r['code']]) for r in rub}}}

def sh(c): subprocess.run(c, shell=True, check=True)
def get(url, path):
    if not os.path.exists(path): subprocess.run(['curl', '-sSfL', '-o', path, url], check=True)
    return path

def ellipse(baseline):
    if not os.path.exists('/tmp/ellipse'): sh('git clone -q --depth 1 https://github.com/scrosseye/ELLIPSE-Corpus.git /tmp/ellipse')
    b = lambda v: np.where(v <= 2.5, 0, np.where(v <= 3.5, 1, 2))
    lab = lambda df: pd.DataFrame({'grammar_accuracy': b((df.Grammar + df.Syntax) / 2), 'vocabulary_range': b((df.Vocabulary + df.Phraseology) / 2), 'organisation': b(df.Cohesion), 'mechanics': b(df.Conventions)}, index=df.index)
    tr = pd.read_csv('/tmp/ellipse/ELLIPSE_Final_github_train.csv', encoding_errors='replace')
    pw = re.search(r'password for the zip file is \*\*(\S+?)\*\*', open('/tmp/ellipse/README.md').read()).group(1)  # public; never printed
    z = zipfile.ZipFile('/tmp/ellipse/ELLIPSE_Final_github_test.zip'); te = pd.read_csv(io.BytesIO(z.read(z.namelist()[0], pwd=pw.encode())), encoding_errors='replace')
    ids = [str(x) for x in json.load(open(baseline))['results']['ellipse']['sampledIds']]
    te = te.set_index(te.text_id_kaggle.astype(str)).loc[ids]
    codes = ['grammar_accuracy', 'vocabulary_range', 'organisation', 'mechanics']
    train, ev = [], []
    for df, out, split in ((tr, train, 'train'), (te, ev, 'eval')):
        Y = lab(df)
        for i in range(len(df)):
            task = f'Write an essay on the topic: {df.prompt.iloc[i]}'
            sub = codes if split == 'eval' or rng.random() < 0.6 else rng.sample(codes, rng.randint(1, 4))
            rub = rubric(ESSAY, sub, 'en', shuffle=split == 'train')
            y = {c: int(Y[c].iloc[i]) for c in sub}
            out.append(example('en', rub, task, str(df.full_text.iloc[i]), y, {c: reason(ESSAY, c, y[c], 'en') for c in sub}, {'src': 'ellipse', 'split': split, 'id': str(df.text_id_kaggle.iloc[i])}))
    return train, ev

def asap2(n_train=3000, n_eval=200):
    z = zipfile.ZipFile(get('https://raw.githubusercontent.com/scrosseye/ASAP_2.0/main/ASAP_2_Final_github_train.zip', '/tmp/asap2_train.zip'))
    df = pd.read_csv(io.BytesIO(z.read([n for n in z.namelist() if n.endswith('.csv')][0])))
    pc = 'prompt_name' if 'prompt_name' in df.columns else next(c for c in df.columns if 'prompt' in c.lower())
    prompts = sorted(df[pc].astype(str).unique()); hold = set(prompts[:2])   # held out by prompt
    m = lambda s: 0 if s <= 2 else (1 if s <= 4 else 2)
    train, ev = [], []
    for split, d, n in (('train', df[~df[pc].astype(str).isin(hold)], n_train), ('eval', df[df[pc].astype(str).isin(hold)], n_eval)):
        d = d.sample(n=min(n, len(d)), random_state=7)
        for _, r in d.iterrows():
            y = {'overall': m(int(r.score))}; rub = rubric(OVERALL, ['overall'], 'en')
            (train if split == 'train' else ev).append(example('en', rub, f'Write an essay on the topic: {r[pc]}', str(r.full_text), y, {'overall': reason(OVERALL, 'overall', y['overall'], 'en')}, {'src': 'asap2', 'split': split, 'id': str(r.essay_id), 'prompt': str(r[pc])}))
    return train, ev, sorted(hold)

def arasag():
    raw = get('https://raw.githubusercontent.com/leilaouahrani/AR-ASAG-Dataset/master/TXT-%20Version/Questions-%20Model%20Answers%20-%20Student%20Answers%20-%20Grade1-%20Grade2-%20%20Average%20Gold.txt', '/tmp/arasag.txt')
    R = re.compile(r'^\s*(\d+(?:\.\d+)?)\s+(\d+(?:\.\d+)?)\s+(\d+(?:\.\d+)?)\s+\[\d+\]\s*(.+?)\s*$')
    q = a = None; qi = -1; rows = []
    for line in open(raw, encoding='utf-8', errors='replace').read().splitlines():
        s = line.strip()
        if re.match(r'^(Question|السؤال)\s*[:：]', s): q = s.split(':', 1)[1].strip(); qi += 1; continue
        if re.match(r'^(Answer|الإجابة|الجواب)\s*[:：]', s): a = s.split(':', 1)[1].strip(); continue
        m_ = R.match(line)
        if m_ and m_.group(4).strip(): rows.append({'q': q or '', 'model': a or '', 'qi': qi, 'g1': float(m_.group(1)), 'g2': float(m_.group(2)), 'avg': float(m_.group(3)), 'ans': m_.group(4)})
    mx = max(r['avg'] for r in rows) or 5
    m = lambda v: 0 if v <= mx * 0.3 else (1 if v <= mx * 0.7 else 2)
    qs = sorted({r['qi'] for r in rows}); hold = set(qs[::10])   # every 10th question held out
    train, ev = [], []
    for i, r in enumerate(rows):
        split = 'eval' if r['qi'] in hold else 'train'
        y = {'content': m(r['avg'])}; rub = rubric(CONTENT, ['content'], 'ar')
        task = f"{r['q']}\nالإجابة النموذجية: {r['model']}"
        e = example('ar', rub, task, r['ans'], y, {'content': reason(CONTENT, 'content', y['content'], 'ar')}, {'src': 'arasag', 'split': split, 'id': f'arasag-{i}', 'human2': [m(r['g1']), m(r['g2'])]})
        (ev if split == 'eval' else train).append(e)
    return train, ev

def pools(d):
    out = []
    for lang in ('ar', 'en'):
        pool = {p['id']: p for p in json.load(open(f'{d}/pool-{lang}.json'))}
        for l in json.load(open(f'{d}/labels-{lang}.json')):
            p = pool[l['id']]; base = ESSAY if l['type'] == 'essay' else SHORT; codes = list(l['label'])
            y = {c: int(v) for c, v in l['label'].items()}
            if any(v >= len(base[c][1]) for c, v in y.items()): continue
            if FUSHA and lang == 'ar':
                cp, _ = FR.caps(p['answer'], l['type'], FUSHA)
                for c in ('grammar_accuracy', 'mechanics'):
                    if c in y: y[c] = min(y[c], cp[c])
            out.append(example(lang, rubric(base, codes, lang), p.get('stem') or '', p['answer'], y, {c: reason(base, c, y[c], lang) for c in codes}, {'src': f'pool-{lang}', 'split': 'train', 'id': l['id']}))
    return out

KIND_AR = {'hamza': 'همزة', 'taa': 'تاء مربوطة', 'alif': 'ألف مقصورة', 'punct': 'ترقيم', 'irab': 'إعراب', 'gender': 'تذكير وتأنيث', 'colloquial': 'عامية'}
CRIT_OF = {'hamza': 'mechanics', 'taa': 'mechanics', 'alif': 'mechanics', 'punct': 'mechanics', 'irab': 'grammar_accuracy', 'gender': 'grammar_accuracy', 'colloquial': 'grammar_accuracy'}
def constructed(paths, n):
    rows = [r for p in paths for r in json.load(open(p))]
    rng.shuffle(rows); out = []
    for r in rows[:n]:
        base = ESSAY if r['type'] == 'essay' else SHORT; codes = ['grammar_accuracy', 'mechanics']
        y = {c: int(r['label'][c]) for c in codes}; rs = {}
        for c in codes:
            errs = [e for e in (r.get('errors') or []) if isinstance(e, dict) and CRIT_OF.get(e.get('kind')) == c]
            if errs:
                cnt = collections.Counter(e['kind'] for e in errs)
                rs[c] = base[c][1][y[c]][0] + ' (أخطاء: ' + '، '.join(f'{KIND_AR[k]} ×{n}' for k, n in cnt.items()) + ')'
            else: rs[c] = reason(base, c, y[c], 'ar')
        out.append(example('ar', rubric(base, codes, 'ar'), r.get('stem') or '', r['answer'], y, rs, {'src': r.get('source', 'constructed'), 'split': 'train', 'id': r['id']}))
    return out

def laila(baseline):
    if not os.path.exists('/tmp/laila'): sh('git clone -q --depth 1 https://gitlab.com/bigirqu/laila.git /tmp/laila')
    import glob
    P = {int(json.load(open(f))['prompt_id']): json.load(open(f))['prompt_text'] for f in glob.glob('/tmp/laila/prompts/prompt*.json')}
    ids = [str(x) for x in json.load(open(baseline))['results']['laila']['sampledIds']]
    df = pd.read_csv('/tmp/laila/essays_and_scores/all_essays_with_indivdual_rater_scores.csv', dtype={'essay_id': str}).set_index('essay_id').loc[ids]
    b = lambda v: int(0 if v <= 1 else (1 if v <= 3 else 2))
    codes = ['task_completion', 'grammar_accuracy', 'vocabulary_range', 'organisation', 'mechanics']; col = {'grammar_accuracy': 'Grm', 'vocabulary_range': 'Voc', 'organisation': 'Org', 'mechanics': 'Mec', 'task_completion': 'Rel'}
    ev = []
    for eid, r in df.iterrows():
        y = {'task_completion': int(np.clip(np.rint(r.relevance), 0, 2)), 'grammar_accuracy': b(r.grammar), 'vocabulary_range': b(r.vocabulary), 'organisation': b(r.organization), 'mechanics': b(r.mechanics)}
        h2 = {c: [int(np.clip(np.rint(r[f'{col[c]}_R{k}']), 0, 2)) if c == 'task_completion' else b(r[f'{col[c]}_R{k}']) for k in (1, 2)] for c in codes}
        ev.append(example('ar', rubric(ESSAY, codes, 'ar', shuffle=False), P.get(int(r.prompt_id), ''), str(r.essay), y, {c: '' for c in codes}, {'src': 'laila', 'split': 'eval', 'id': eid, 'human2': h2}))
    return ev

def sim(d):
    A = json.load(open(f'{d}/answers.json')); Q = {q['id']: q for q in json.load(open(f'{d}/questions.json'))}
    MA = {m['id']: m['marks'] for m in json.load(open(f'{d}/marks_A.json'))}; MB = {m['id']: m['marks'] for m in json.load(open(f'{d}/marks_B.json'))}
    ev = []
    for a in A:
        if a.get('repeat'): continue
        base = ESSAY if a['type'] == 'essay' else SHORT; codes = [c for c in MA[a['id']] if c in base]
        agree = [c for c in codes if MA[a['id']][c] == MB[a['id']].get(c)]   # reference = the criteria where markers A (Sonnet) and B (Opus) agree
        if not agree: continue
        ex_ = example('ar', rubric(base, codes, 'ar', shuffle=False), Q[a['question']]['text'], a['text'], {c: MA[a['id']][c] for c in codes}, {c: '' for c in codes},
                          {'src': 'mishkat_sim', 'split': 'eval', 'id': a['id'], 'human2': {c: [MA[a['id']][c], MB[a['id']].get(c)] for c in codes}})
        ex_['meta']['labels'] = {c: MA[a['id']][c] for c in agree}   # the model is asked every criterion; it is scored on the agreed ones
        ev.append(ex_)
    return ev

def saudi(path):
    """Saudi answers (saudi_gen.py): DeepSeek-written pupil answers to questions from the Saudi books/exams, two DeepSeek marks, agreed
    criteria only. Held-out source files (15%) become the 'saudi' evaluation set."""
    tr, ev = [], []
    pages = {}
    pp = os.path.join(os.path.dirname(path), 'pairs.json')
    if os.path.exists(pp):
        for q in json.load(open(pp)): pages[(q['meta']['source_url'], q['question'])] = q.get('page')
    NOT_OPEN = re.compile(r'(صح\s*(أو|او|ام|أم)\s*خط|ضع(ي)?\s*(علامة|كلمة)|اختر|اختاري|اختيار|املأ|املئي|الفراغ|أكمل(ي)?\b|صل(ي)?\s|true or false|choose|circle|fill in|match|tick|underline)', re.I)
    import hashlib
    bad = set(json.load(open(BADP))['bad']) if BADP and os.path.exists(BADP) else set()
    for r in json.load(open(path)):
        if NOT_OPEN.search(r['question']): continue
        if hashlib.md5((r['meta']['source_url'] + '\n' + r['question']).encode()).hexdigest() in bad: continue   # garbled model answer (DeepSeek check)   # round 3: closed items (true/false, choose, fill-in, match) are not open answers
        y = {c: v for c, v in (r.get('agreed') or {}).items()}
        if FUSHA and not r['meta']['language'].startswith('en'):   # round 3: the owner's fusha rule caps grammar and mechanics
            cp, _ = FR.caps(r['answer'], r['type'], FUSHA)
            for c in ('grammar_accuracy', 'mechanics'):
                if c in y: y[c] = min(y[c], cp[c])
        g = re.search(r'(\d{1,2})', r['meta']['grade'] or ''); grade = int(g.group(1)) if g else None
        base = {**(ESSAY if r['type'] == 'essay' else SHORT), **CONTENT}
        y = {c: v for c, v in y.items() if c in base and 0 <= v < len(base[c][1])}
        if not y: continue
        lang = 'en' if r['meta']['language'].startswith('en') else 'ar'
        codes = list(y); task = r['question'] + (('\nالإجابة النموذجية: ' if lang == 'ar' else '\nModel answer: ') + r['model_answer'] if 'content' in codes or rng.random() < 0.5 else '')
        ra = r.get('reasonsA') or {}
        e = example(lang, rubric(base, codes, lang, shuffle=not r['heldOut']), task, r['answer'], y, {c: (ra.get(c) if isinstance(ra.get(c), str) and ra.get(c) else reason(base, c, y[c], lang)) for c in codes},
                    {'src': 'saudi', 'split': 'eval' if r['heldOut'] else 'train', 'id': r['id'], 'subject': r['meta']['subject'], 'grade': grade,
                     'source': r['meta']['source_url'].rsplit('/', 1)[-1], 'page': pages.get((r['meta']['source_url'], r['question'])),
                     'human2': {c: [r['marksA'].get(c), r['marksB'].get(c)] for c in codes}})
        (ev if r['heldOut'] else tr).append(e)
    return tr, ev

def laila_train(baseline):
    """Owner decision 2 Dec 2026 (round 2; «شغلهم عادي متقلقش»; he accepts the CC BY-NC-ND risk): LAILA minus the 200 re-check essays."""
    import glob
    if not os.path.exists('/tmp/laila'): sh('git clone -q --depth 1 https://gitlab.com/bigirqu/laila.git /tmp/laila')
    P = {int(json.load(open(f))['prompt_id']): json.load(open(f))['prompt_text'] for f in glob.glob('/tmp/laila/prompts/prompt*.json')}
    hold = {str(x) for x in json.load(open(baseline))['results']['laila']['sampledIds']}
    df = pd.read_csv('/tmp/laila/essays_and_scores/all_essays_with_indivdual_rater_scores.csv', dtype={'essay_id': str})
    df = df[~df.essay_id.isin(hold)]
    b = lambda v: int(0 if v <= 1 else (1 if v <= 3 else 2))
    codes = ['task_completion', 'grammar_accuracy', 'vocabulary_range', 'organisation', 'mechanics']; out = []
    for _, r in df.iterrows():
        y = {'task_completion': int(np.clip(np.rint(r.relevance), 0, 2)), 'grammar_accuracy': b(r.grammar), 'vocabulary_range': b(r.vocabulary), 'organisation': b(r.organization), 'mechanics': b(r.mechanics)}
        sub = codes if rng.random() < 0.6 else rng.sample(codes, rng.randint(1, 5))
        out.append(example('ar', rubric(ESSAY, sub, 'ar'), P.get(int(r.prompt_id), ''), str(r.essay), {c: y[c] for c in sub}, {c: reason(ESSAY, c, y[c], 'ar') for c in sub}, {'src': 'laila', 'split': 'train', 'id': str(r.essay_id)}))
    return out

def araes():
    """Owner decision 2 Dec 2026 (round 2; he accepts that AR-AES needs the authors' permission): AR-AES, mean of the two raters' final
    scores (0-4) as content 0-2. The dataset has no question text, only the course and a question id."""
    df = pd.read_csv(get('https://huggingface.co/datasets/Rnghazawi-NLP/AR-AES/resolve/main/ARAES%20Dataset%20-%20Essays%20and%20Marks.csv', '/tmp/araes.csv'))
    df.columns = [c.strip() for c in df.columns]
    m = lambda v: 0 if v <= 4 / 3 else (1 if v <= 8 / 3 else 2)
    out = []
    for _, r in df.iterrows():
        if not isinstance(r.Essay, str) or not r.Essay.strip(): continue
        y = {'content': m((float(r.Final_Score_A) + float(r.Final_Score_B)) / 2)}
        out.append(example('ar', rubric(CONTENT, ['content'], 'ar'), f'مقرر: {r.Course_Name} — السؤال {r.Question_ID}', r.Essay, y, {'content': reason(CONTENT, 'content', y['content'], 'ar')},
                           {'src': 'araes', 'split': 'train', 'id': str(r.Essay_ID) + '-' + str(r.Question_ID), 'human2': [m(float(r.Final_Score_A)), m(float(r.Final_Score_B))]}))
    return out

HUM = {  # templates.ts humanities / listening (v3b): accuracy_vs_source and structure; the checklist points come per item
    'accuracy_vs_source': (L('الدقة مقارنة بالنص', 'Accuracy against the source'), [L('ادعاءات تخالف النص أو ليست فيه', 'Claims contradict the source or are not in it'), L('يوافق النص في الغالب مع خطأ بسيط أو ادعاء غير مدعوم', 'Mostly matches the source, with a minor inaccuracy or an unsupported claim'), L('كل ما ذُكر يوافق النص', 'Everything stated matches the source')]),
    'structure_essay': (L('البناء', 'Structure'), [L('لا ترتيب واضح', 'No clear order'), L('بعض الترتيب', 'Some order'), L('مقدمة واضحة ونقاط مرتبة وخاتمة', 'Clear opening, points in order, conclusion')]),
    'structure_short': (L('الوضوح', 'Structure'), [L('غير واضح', 'Unclear'), L('واضح ومباشر', 'Clear and direct')]),
}
POINT_LV = [L('ناقصة أو خاطئة', 'Missing or wrong'), L('مذكورة بشكل صحيح', 'Stated correctly')]
def source_rubric(seed, lang, codes, shuffle=True):
    base = {f'point_{i + 1}': (L(p, p), POINT_LV) for i, p in enumerate(seed['points'])}
    base['accuracy_vs_source'] = HUM['accuracy_vs_source']; base['structure'] = HUM['structure_essay' if seed['type'] == 'essay' else 'structure_short']
    return base, rubric(base, [c for c in codes if c in base], lang, shuffle)

def source_items(path, bench_dir):
    """Round 4: source-grounded items. Train: DeepSeek answers to the bench TRAIN half and to Saudi passages (agreed marks), plus the
    bench train half's own gold answers. Eval ('source'): the bench HELD-OUT half (even-numbered items) with its gold answers."""
    tr, ev = [], []
    d = json.load(open(path)) if path and os.path.exists(path) else {'seeds': [], 'rows': [], 'heldOutBenchItems': []}
    seeds = {s['id']: s for s in d['seeds']}
    def ex(seed, ans, y, reasons, meta, shuffle):
        codes = list(y); base, rub = source_rubric(seed, seed['lang'], codes, shuffle)
        task = seed['question'] + (('\nالإجابة النموذجية: ' if seed['lang'] == 'ar' else '\nModel answer: ') + seed['model_answer'] if seed.get('model_answer') and rng.random() < 0.5 and shuffle else '')
        return example(seed['lang'], rub, task, ans, y, {c: (reasons.get(c) if isinstance(reasons.get(c), str) and reasons.get(c) else reason(base, c, y[c], seed['lang'])) for c in codes},
                       meta, source=(seed['kind'], seed['source'][:6000]))
    for r in d['rows']:
        sd = seeds.get(r['seed'])
        if not sd or not r['agreed']: continue
        tr.append(ex(sd, r['answer'], r['agreed'], r.get('reasonsA') or {}, {'src': f"source-{sd['origin']}", 'split': 'train', 'id': r['id'], 'domain': sd['domain']}, True))
    for dom in ('humanities', 'listening'):
        for lang in ('ar', 'en'):
            fi, fa = f'{bench_dir}/{dom}/{lang}/items.json', f'{bench_dir}/{dom}/{lang}/answers.json'
            if not os.path.exists(fi): continue
            items = json.load(open(fi)); items = items if isinstance(items, list) else items.get('items', [])
            answers = json.load(open(fa)); answers = answers if isinstance(answers, list) else answers.get('answers', [])
            byid = {it['id']: it for it in items}
            for a in answers:
                it = byid[a['itemId']]; heldout = int(re.search(r'(\d+)$', it['id']).group(1)) % 2 == 0
                seed = {'id': it['id'], 'lang': lang, 'type': it['type'], 'question': it['stem'], 'source': it['source'], 'kind': 'transcript' if dom == 'listening' else 'passage',
                        'points': it.get('points') or [], 'model_answer': it.get('model_answer', '')}
                y = {c: int(v) for c, v in a['gold'].items()}
                e = ex(seed, a['answer'], y, {}, {'src': f'bench-{dom}', 'split': 'eval' if heldout else 'train', 'id': a['id'], 'domain': dom, 'band': a.get('band')}, not heldout)
                (ev if heldout else tr).append(e)
    return tr, ev

def main():
    ap = argparse.ArgumentParser()
    for k in ('out', 'baseline', 'pools', 'constructed', 'books', 'sim', 'saudi', 'source', 'bench'): ap.add_argument(f'--{k}')
    ap.add_argument('--n_constructed', type=int, default=5000); ap.add_argument('--laila_araes', type=int, default=0); ap.add_argument('--fusha_ref'); ap.add_argument('--bad_pairs'); ap.add_argument('--ellipse_x', type=int, default=1)
    a = ap.parse_args(); os.makedirs(a.out, exist_ok=True)
    global FUSHA, BADP
    BADP = a.bad_pairs
    if a.fusha_ref and os.path.exists(a.fusha_ref):
        FUSHA = FR.Checker([c['restored'] for c in json.load(open(a.fusha_ref))['candidates'] if c.get('restored')])
    e_tr, e_ev = ellipse(a.baseline); s_tr, s_ev, held = asap2(); g_tr, g_ev = arasag()
    for _ in range(a.ellipse_x - 1): e_tr += ellipse(a.baseline)[0]   # round 4: ELLIPSE weighted up (fresh rubric variants each copy)
    so_tr, so_ev = source_items(a.source, a.bench) if a.bench else ([], [])
    train = e_tr + s_tr + g_tr + pools(a.pools) + constructed([p for p in (a.constructed, a.books) if p and os.path.exists(p)], a.n_constructed)
    if a.laila_araes: train += laila_train(a.baseline) + araes()
    train += so_tr
    sa_tr, sa_ev = saudi(a.saudi) if a.saudi and os.path.exists(a.saudi) else ([], [])
    train += sa_tr
    MAXC = 9000; n0 = len(train); train = [e for e in train if len(e['messages'][1]['content']) <= MAXC]   # 4,096-token context: drop the very long ones
    rng.shuffle(train)
    evals = {'ellipse': e_ev, 'asap2': s_ev, 'arasag': g_ev, 'laila': laila(a.baseline), 'mishkat_sim': sim(a.sim), **({'saudi': sa_ev} if sa_ev else {}), **({'source': so_ev} if so_ev else {})}
    with open(f'{a.out}/train.jsonl', 'w') as f:
        for e in train: f.write(json.dumps(e, ensure_ascii=False) + '\n')
    for k, v in evals.items():
        with open(f'{a.out}/eval-{k}.jsonl', 'w') as f:
            for e in v: f.write(json.dumps(e, ensure_ascii=False) + '\n')
    stats = {'droppedTooLong': n0 - len(train), 'train': dict(collections.Counter(e['meta']['src'] for e in train)), 'trainTotal': len(train), 'eval': {k: len(v) for k, v in evals.items()}, 'asap2HeldOutPrompts': held,
             'trainLang': dict(collections.Counter(e['meta']['lang'] for e in train)),
             'trainLabels': {f"{c}={v}": n for (c, v), n in sorted(collections.Counter((c, v) for e in train for c, v in e['meta']['labels'].items()).items())}}
    json.dump(stats, open(f'{a.out}/stats.json', 'w'), indent=1); print(json.dumps(stats, indent=1))

if __name__ == '__main__': main()
