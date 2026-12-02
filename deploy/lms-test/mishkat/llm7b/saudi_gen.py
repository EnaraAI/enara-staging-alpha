# Mishkat 7B, Saudi data (owner decisions 2 Dec 2026: Saudi data central; DeepSeek, not Anthropic, budget ~$30, stop at $30).
# From the fetched Saudi files (saudi_fetch.py output, private artifacts):
#   1. extract (question, model answer) pairs from solutions files, exams with answers and teacher guides (DeepSeek reads OCR'd pages);
#   2. write Saudi student answers to open questions at 3 levels with realistic errors and colloquial slips (simulation style; Arabic, and
#      English for English books);
#   3. mark every answer twice, independently: marker A and marker B (a second DeepSeek model when the endpoint serves one, else the same
#      model with a different prompt and answer order); keep only the criteria where A and B agree.
# A fixed 15% of source files (by subject and grade) is held out of training. Everything goes to private files only; nothing is committed.
# The endpoint is our own DeepSeek on Modal (TUTOR_LLM_ENDPOINT); the key (TUTOR_LLM_API_KEY) is read from the environment, never printed.
# Spend is estimated from token usage at RATE (stated in the stats) and the run stops at BUDGET.
# Usage: python saudi_gen.py --in DIR(saudi-*.json) --out DIR [--budget 30]
import argparse, glob, hashlib, json, os, random, re, sys, time, threading, urllib.request
from concurrent.futures import ThreadPoolExecutor

EP = os.environ.get('TUTOR_LLM_ENDPOINT', '').rstrip('/'); KEY = os.environ.get('TUTOR_LLM_API_KEY', ''); MODEL_A = os.environ.get('TUTOR_LLM_MODEL', 'deepseek-ai/DeepSeek-V4.1-Flash-1017')
# Fallback when the repository has no TUTOR_LLM_API_KEY: the same DeepSeek through lms-test's maintenance route (llm-compare), as in the
# earlier Mishkat data rounds; LMSTEST_MAINTENANCE_TOKEN is never printed. That route serves one model only.
MT = os.environ.get('LMSTEST_MAINTENANCE_TOKEN', ''); VIA = 'endpoint' if KEY else 'llm-compare'
RATE = {'in': 0.50, 'out': 2.00}   # $ per million tokens: a stated proxy for our own endpoint (its real cost is the Modal GPU time of that app)
use = {'in': 0, 'out': 0, 'calls': 0, 'failed': 0}; lock = threading.Lock(); BUDGET = [30.0]
spent = lambda: use['in'] / 1e6 * RATE['in'] + use['out'] / 1e6 * RATE['out']
rng = random.Random(20261202)
WORKERS = 4   # at most 4 calls in flight, so lms-test's real grading is not throttled

def chat(model, system, user, max_tokens=1500, temperature=0.3):
    if spent() >= BUDGET[0] or GUARD['tripped']: return None
    if VIA == 'llm-compare':
        body = json.dumps({'system': system, 'messages': [{'role': 'user', 'content': user}], 'max_tokens': max_tokens}).encode()
        for i in range(3):
            try:
                req = urllib.request.Request('https://lms-test.enara.app/api/maintenance/llm-compare', data=body, headers={'Authorization': f'Bearer {MT}', 'Content-Type': 'application/json'})
                j = json.loads(urllib.request.urlopen(req, timeout=180).read())
                if j.get('ok'):
                    u = j.get('usage') or {}
                    with lock: use['in'] += u.get('input_tokens', 0); use['out'] += u.get('output_tokens', 0); use['calls'] += 1; n = use['calls']
                    if n % 200 == 0: guard_check()
                    return j.get('text')
            except Exception:
                pass
            time.sleep(5 * (i + 1))
        with lock: use['failed'] += 1
        return None
    body = json.dumps({'model': model, 'messages': [{'role': 'system', 'content': system}, {'role': 'user', 'content': user}], 'max_tokens': max_tokens, 'temperature': temperature}).encode()
    for i in range(3):
        try:
            req = urllib.request.Request(f'{EP}/chat/completions', data=body, headers={'Authorization': f'Bearer {KEY}', 'Content-Type': 'application/json'})
            j = json.loads(urllib.request.urlopen(req, timeout=180).read())
            u = j.get('usage') or {}
            with lock: use['in'] += u.get('prompt_tokens', 0); use['out'] += u.get('completion_tokens', 0); use['calls'] += 1
            return j['choices'][0]['message']['content']
        except Exception as e:
            time.sleep(5 * (i + 1))
    with lock: use['failed'] += 1
    return None

GUARD = {'start': None, 'last': None, 'tripped': False}
def env_counter():
    """lms-test's environment test-spend counter (read only, release-exposure scan): committed USD, or None if unreadable."""
    if VIA != 'llm-compare': return None
    try:
        body = json.dumps({'action': 'scan', 'counters': ['test_spend:__environment__'], 'since': time.strftime('%Y-%m-%dT00:00:00Z', time.gmtime())}).encode()
        req = urllib.request.Request('https://lms-test.enara.app/api/maintenance/release-exposure', data=body, headers={'Authorization': f'Bearer {MT}', 'Content-Type': 'application/json'})
        j = json.loads(urllib.request.urlopen(req, timeout=60).read())
        return float(j['counters'][0]['committedUsd'])
    except Exception: return None
def guard_check():
    """Stop if lms-test's test-spend counter moves by more than $0.50 during the run (our calls must not count against the $25 cap)."""
    c = env_counter(); GUARD['last'] = c
    if GUARD['start'] is None: GUARD['start'] = c
    if c is not None and GUARD['start'] is not None and c - GUARD['start'] > 0.5:
        GUARD['tripped'] = True; BUDGET[0] = 0.0; print(f'GUARD: lms-test test-spend counter rose by ${c - GUARD["start"]:.2f}; stopping', flush=True)

def js(t):
    if not t: return None
    t = re.sub(r'<think>.*?</think>', '', t, flags=re.S)
    for a, b in (('[', ']'), ('{', '}')):
        try: return json.loads(t[t.index(a): t.rindex(b) + 1])
        except Exception: pass
    return None

def models():
    if VIA == 'llm-compare': return [MODEL_A]
    try:
        req = urllib.request.Request(f'{EP}/models', headers={'Authorization': f'Bearer {KEY}'})
        return [m['id'] for m in json.loads(urllib.request.urlopen(req, timeout=60).read()).get('data', [])]
    except Exception: return []

def held(meta):   # fixed 15% of source files held out, by subject+grade+source
    h = int(hashlib.md5((meta['subject'] + meta['grade'] + meta['source_url']).encode()).hexdigest(), 16)
    return h % 100 < 15

# ---------- 1. question + model-answer pairs ----------
EXTRACT_SYS = ('You read OCR text of pages from Saudi school materials (solutions books, exams with answer keys, teacher guides). The OCR has '
               'misreadings; fix obvious OCR errors. Extract open-ended questions (short written answers or essays) that have a model answer '
               'on the page. Skip multiple choice, true/false, fill-one-word, matching, maths calculations, Quran verses to recite, and '
               'anything without a usable answer. Reply with JSON only: a list of {"question": "...", "model_answer": "...", "type": '
               '"short_answer" or "essay"}. Use [] when there is nothing usable. Keep the language of the page.')
def extract(files, max_pages_per_file=8, max_jobs=10**9):
    jobs = []
    for f in files:
        if f['meta']['type'] not in ('solutions', 'exam', 'teacher guide', 'question bank'): continue
        if f['meta']['type'] == 'exam' and not str(f['meta']['has_answers']).lower().startswith(('yes', 'likely')): continue
        pages = [(p, t) for p, t in f['pages'].items() if len(t.strip()) > 200]
        if len(pages) > max_pages_per_file: pages = rng.sample(pages, max_pages_per_file)
        for i in range(0, len(pages), 2):   # two pages per call
            jobs.append((f['meta'], pages[i:i + 2]))
    jobs = jobs[:max_jobs]
    out = []
    def run(j):
        meta, pg = j
        r = js(chat(MODEL_A, EXTRACT_SYS, '\n\n'.join(f'--- page {p} ---\n{t[:3500]}' for p, t in pg), 1800, 0.0))
        return [dict(q, meta=meta, page=pg[0][0]) for q in (r or []) if isinstance(q, dict) and q.get('question') and q.get('model_answer')]
    with ThreadPoolExecutor(WORKERS) as ex:
        for k, r in enumerate(ex.map(run, jobs)):
            out += r
            if k % 100 == 0: print(f'extract {k}/{len(jobs)} pairs={len(out)} spent=${spent():.2f}', flush=True)
    return out

# ---------- 2. Saudi student answers ----------
GEN_SYS = ('You write realistic answers by Saudi school students, for training an automatic marker. For the question and its model answer, '
           'write 3 answers by 3 different students of the stated grade: one strong, one mid, one weak. Write as a real pupil of that age would, '
           'in the language of the question. Mid and weak answers contain realistic errors: for Arabic, hamza, taa marbuta/ha, alif maqsura, '
           'case endings, gender agreement, missing punctuation and run-on sentences, and colloquial (Saudi/Gulf) words or phrases for weak '
           'pupils; for English, typical Arabic-speaker learner errors (articles, verb forms, prepositions, spelling). Content quality also '
           'varies: the weak answer misses or confuses parts of the model answer. Do not copy the model answer word for word. Short answers '
           'are 1-3 sentences; essays follow the length the question asks (default 60-150 words). Reply with JSON only: a list of 3 objects '
           '{"level": "strong"|"mid"|"weak", "answer": "...", "errors": ["short list of the errors you planted"]}.')
def generate(pairs):
    def run(q):
        u = f"Grade: {q['meta']['grade']} ({q['meta']['stage']})\nSubject: {q['meta']['subject']}\nType: {q.get('type', 'short_answer')}\nQuestion: {q['question']}\nModel answer: {q['model_answer']}"
        r = js(chat(MODEL_A, GEN_SYS, u, 2000, 0.9))
        if not r: r = js(chat(MODEL_A, GEN_SYS + ' Keep each answer short and reply with the JSON list only, no thinking aloud.', u, 2000, 0.7))   # one retry
        return [dict(q=q, level=a.get('level'), answer=a['answer'], planted=a.get('errors')) for a in (r or []) if isinstance(a, dict) and a.get('answer')]
    out = []
    with ThreadPoolExecutor(WORKERS) as ex:
        for k, r in enumerate(ex.map(run, pairs)):
            out += r
            if k % 100 == 0: print(f'generate {k}/{len(pairs)} answers={len(out)} spent=${spent():.2f}', flush=True)
    return out

# ---------- 3. two independent marks ----------
RUB_SHORT = {'task_completion': ['does not answer the task', 'answers part of the task', 'answers the main point of the task'],
             'content': ['misses or gets wrong the points of the model answer', 'gives some points of the model answer', 'gives most points of the model answer correctly'],
             'grammar_accuracy': ['errors that block the meaning', 'meaning clear, even with some errors'],
             'mechanics': ['errors make it hard to read', 'easy to read, even with some errors']}
RUB_ESSAY = {'task_completion': ['off the task', 'covers part of the task', 'answers the main point of the task, even if one detail is thin'],
             'content': RUB_SHORT['content'],
             'grammar_accuracy': ['most sentences have errors that make them hard to understand', 'errors in many sentences, but each one can be understood', 'most sentences are correct'],
             'vocabulary_range': ['very basic or repeated words, or wrong words blur the meaning', 'adequate vocabulary', 'varied words that fit the topic and level, even if simple'],
             'organisation': ['no clear order', 'a list of ideas joined only by and/then', 'clear order, varied linking, each idea developed'],
             'mechanics': ['errors in most sentences; some words hard to recognise', 'errors in several sentences', 'errors in only a few sentences']}
MARK_A = ('You are an experienced Saudi teacher marking student answers with a rubric. For each answer and each criterion choose one level '
          'number, strictly by the level descriptions; judge content against the model answer and the grade. Reply with JSON only: a list, '
          'one object per answer in the same order: {"id": "...", "levels": {"<criterion>": <number>, ...}, "reasons": {"<criterion>": "one short line"}}.'
          ' For Arabic answers, Modern Standard Arabic (fusha) is the standard: any colloquial word (e.g. عشان، مو، يصير، وش، ليش) is a grammar error, and clear hamza, taa marbuta/ha or alif maqsura misspellings (e.g. سنه، بداء، خطاء، زايده) are mechanics errors; for short answers any such error makes that criterion 0.')
MARK_B = ('Mark each student answer criterion by criterion. Read the answer once for content (compare with the model answer), then once only '
          'for language: count the grammar errors and the spelling/punctuation errors you can see, then map the counts to the level '
          'descriptions. Be strict and consistent; do not reward length. Output JSON only: [{"id": "...", "levels": {"<criterion>": <number>}}] '
          'for every answer, in any order.'
          ' For Arabic answers, Modern Standard Arabic (fusha) is the standard: any colloquial word (e.g. عشان، مو، يصير، وش، ليش) is a grammar error, and clear hamza, taa marbuta/ha or alif maqsura misspellings (e.g. سنه، بداء، خطاء، زايده) are mechanics errors; for short answers any such error makes that criterion 0.')
def mark(answers, model_b):
    def batch(items, sysm, model, shuffle):
        it = list(items)
        if shuffle: rng.shuffle(it)
        q = it[0]['q']; rub = RUB_ESSAY if q.get('type') == 'essay' else RUB_SHORT
        u = (f"Grade: {q['meta']['grade']}  Subject: {q['meta']['subject']}\nQuestion: {q['question']}\nModel answer: {q['model_answer']}\n"
             f"Rubric (criterion: levels 0..n):\n" + '\n'.join(f'- {c}: ' + '; '.join(f'{i} = {d}' for i, d in enumerate(lv)) for c, lv in rub.items()) +
             '\n\nAnswers:\n' + '\n'.join(f"[{a['id']}] {a['answer']}" for a in it))
        r = js(chat(model, sysm, u, 2000, 0.0)) or js(chat(model, sysm + ' Reply with the JSON list only.', u, 2000, 0.0)) or []   # one retry
        return {str(x.get('id')).strip('[]'): x for x in r if isinstance(x, dict)}
    by_q = {}
    for i, a in enumerate(answers): a['id'] = f's{i}'; by_q.setdefault(id(a['q']), []).append(a)
    groups = list(by_q.values())
    def run(g):
        return batch(g, MARK_A, MODEL_A, False), batch(g, MARK_B, model_b, True)
    with ThreadPoolExecutor(WORKERS) as ex:
        for k, (g, (ma, mb)) in enumerate(zip(groups, ex.map(run, groups))):
            for a in g:
                A = (ma.get(a['id']) or {}); B = (mb.get(a['id']) or {})
                a['marksA'] = A.get('levels'); a['marksB'] = B.get('levels'); a['reasonsA'] = A.get('reasons')
            if k % 100 == 0: print(f'mark {k}/{len(groups)} spent=${spent():.2f}', flush=True)
    return answers

def main():
    ap = argparse.ArgumentParser(); ap.add_argument('--in', dest='inp'); ap.add_argument('--out'); ap.add_argument('--budget', type=float, default=30.0)
    ap.add_argument('--max_pairs', type=int, default=1500); ap.add_argument('--max_extract', type=int, default=10**9)
    a = ap.parse_args(); BUDGET[0] = a.budget; os.makedirs(a.out, exist_ok=True)
    guard_check(); print('lms-test test-spend counter at start: $', GUARD['start'], flush=True)
    ms = models(); model_b = next((m for m in ms if m != MODEL_A and 'deepseek' in m.lower()), MODEL_A)
    print('endpoint models:', ms, '| marker A:', MODEL_A, '| marker B:', model_b, flush=True)
    files = [f for p in sorted(glob.glob(f'{a.inp}/**/saudi-*.json', recursive=True)) for f in json.load(open(p))['files']]
    files.sort(key=lambda f: (0 if 'arabic' in f['meta']['subject'] or 'islamic' in f['meta']['subject'] else 1 if f['meta']['language'].startswith('ar') else 2))
    pairs = extract(files, max_jobs=a.max_extract); rng.shuffle(pairs)
    seen, uniq = set(), []
    for p in pairs:
        k = re.sub(r'\W+', '', p['question'])[:80]
        if k and k not in seen: seen.add(k); uniq.append(p)
    pairs = uniq[:a.max_pairs]; json.dump(pairs, open(f'{a.out}/pairs.json', 'w'), ensure_ascii=False)
    ans = generate(pairs); ans = mark(ans, model_b)
    rows = []
    for s in ans:
        A, B = s.get('marksA') or {}, s.get('marksB') or {}
        agree = {c: int(A[c]) for c in A if c in B and str(A[c]).isdigit() and str(B[c]).isdigit() and int(A[c]) == int(B[c])}
        rows.append({'id': s['id'], 'meta': s['q']['meta'], 'heldOut': held(s['q']['meta']), 'type': s['q'].get('type', 'short_answer'), 'question': s['q']['question'],
                     'model_answer': s['q']['model_answer'], 'answer': s['answer'], 'level': s.get('level'), 'planted': s.get('planted'),
                     'marksA': A, 'marksB': B, 'agreed': agree, 'reasonsA': s.get('reasonsA')})
    json.dump(rows, open(f'{a.out}/saudi-answers.json', 'w'), ensure_ascii=False)
    crit = {}
    for r in rows:
        for c in set(r['marksA']) & set(r['marksB']):
            crit.setdefault(c, [0, 0]); crit[c][1] += 1; crit[c][0] += c in r['agreed']
    guard_check()
    stats = {'via': VIA, 'envCounterStart': GUARD['start'], 'envCounterEnd': GUARD['last'], 'guardTripped': GUARD['tripped'], 'models': ms, 'markerA': MODEL_A, 'markerB': model_b, 'sameModelBothMarkers': model_b == MODEL_A, 'rate': RATE, 'usage': use, 'usdEstimate': round(spent(), 2),
             'budget': a.budget, 'stoppedByBudget': spent() >= a.budget, 'filesRead': len(files), 'pairs': len(pairs), 'answers': len(rows),
             'answersHeldOut': sum(r['heldOut'] for r in rows), 'agreementAB': {c: round(x / max(1, n), 3) for c, (x, n) in crit.items()},
             'bySubject': {}, 'byLang': {}}
    for r in rows:
        stats['bySubject'][r['meta']['subject']] = stats['bySubject'].get(r['meta']['subject'], 0) + 1
        stats['byLang'][r['meta']['language'][:2]] = stats['byLang'].get(r['meta']['language'][:2], 0) + 1
    json.dump(stats, open(f'{a.out}/saudi-stats.json', 'w'), indent=1); print(json.dumps(stats, indent=1, ensure_ascii=False))

if __name__ == '__main__': main()
