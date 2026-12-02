# Mishkat 7B round 4 (owner go, 2 Dec 2026): source-grounded training items (humanities on a passage, listening on a transcript).
# Seeds: the bench humanities/listening items of the TRAIN half (held out by item: even-numbered items are evaluation only), plus Saudi
# reading passages with comprehension questions found by DeepSeek in the fetched Saudi books (private artifacts).
# For each seed DeepSeek writes 6 pupil answers (strong, mid, weak, one contradicting the source, one adding claims not in the source, one
# partial), then two independent marks (different prompts) on the humanities/listening rubric: point_1..n (0-1), accuracy_vs_source (0-2),
# structure (essay 0-2, short 0-1); only the agreed criteria are kept. (The fusha cap applies to grammar/mechanics, which these rubrics
# do not have.) Through lms-test's llm-compare route (does not reserve test spend; counter guard as in saudi_gen.py), 4 calls in flight.
# Usage: python source_gen.py --bench DIR --saudi DIR --out DIR [--max_pages 300] [--budget 6]
import argparse, glob, json, os, random, re, sys
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import saudi_gen as G   # chat(), js(), the usage counter, the lms-test test-spend guard, WORKERS
from concurrent.futures import ThreadPoolExecutor

rng = random.Random(20261203)
held = lambda item_id: int(re.search(r'(\d+)$', item_id).group(1)) % 2 == 0   # even-numbered bench items: evaluation only

EXTRACT = ('You read OCR text of one page of a Saudi school book. If the page contains a reading passage (a paragraph or more of running '
           'text) together with comprehension questions about it, return JSON {"passage": "...the passage, OCR errors fixed...", "items": '
           '[{"question": "...", "points": ["each content point a full answer must contain", ...], "model_answer": "...", "type": '
           '"short_answer" or "essay"}]} with 1-3 open questions that can be answered from the passage alone (2-4 points each). Skip '
           'multiple choice, true/false, fill-in and grammar exercises. If there is no such passage, return {}. JSON only.')
GEN = ('You write realistic answers by school students to a question about a source text (a reading passage or the transcript of a '
       'recording), for training an automatic marker. Write 6 answers by 6 different students of the stated grade, in the language of '
       'the question: (1) strong: all points, accurate; (2) mid: some points; (3) weak: one point or vague; (4) contradicts: states at '
       'least one thing the source contradicts; (5) unsupported: adds a claim that is not in the source; (6) partial: correct but '
       'incomplete. Arabic answers sound like real Saudi pupils (some spelling slips or colloquial words are fine). Short answers are '
       '1-3 sentences; essays 60-150 words. Reply with JSON only: [{"kind": "strong|mid|weak|contradicts|unsupported|partial", "answer": "..."}].')
def rubric_text(seed):
    pts = '\n'.join(f'- point_{i + 1} (0-1): {p}' for i, p in enumerate(seed['points']))
    st = '0 = no clear order, 1 = some order, 2 = clear opening, ordered points, conclusion' if seed['type'] == 'essay' else '0 = unclear, 1 = clear and direct'
    return (pts + '\n- accuracy_vs_source (0-2): 0 = claims contradict the source or are not in it, 1 = mostly matches the source with a minor '
            'inaccuracy or an unsupported claim, 2 = everything stated matches the source\n- structure: ' + st)
MARK_A = ('You are a careful teacher marking answers to a question about a source text. Use only the source to judge accuracy; language '
          'mistakes are not marked. For each answer give every criterion a level. Reply with JSON only: [{"id": "...", "levels": '
          '{"point_1": 0|1, ..., "accuracy_vs_source": 0|1|2, "structure": ...}, "reasons": {"<criterion>": "one short line"}}].')
MARK_B = ('Mark each answer criterion by criterion. First list for yourself which source facts the answer states, which it gets wrong, and '
          'which claims are not in the source at all; then set each point to 1 only if it is clearly stated, accuracy_vs_source by the '
          'worst claim, and structure by clarity. Ignore spelling and grammar. Output JSON only: [{"id": "...", "levels": {...}}] for every answer.')

def bench_seeds(bench):
    seeds, evals = [], []
    for dom in ('humanities', 'listening'):
        for lang in ('ar', 'en'):
            items = json.load(open(f'{bench}/{dom}/{lang}/items.json')); items = items if isinstance(items, list) else items.get('items', [])
            for it in items:
                s = {'id': it['id'], 'domain': dom, 'lang': lang, 'type': it['type'], 'grade': it.get('level'), 'question': it['stem'], 'source': it['source'],
                     'kind': 'transcript' if dom == 'listening' else 'passage', 'points': it.get('points') or [], 'model_answer': it.get('model_answer', ''), 'origin': 'bench'}
                (evals if held(it['id']) else seeds).append(s)
    return seeds, evals

def saudi_seeds(saudi_dir, max_pages):
    files = [f for p in sorted(glob.glob(f'{saudi_dir}/**/saudi-*.json', recursive=True)) for f in json.load(open(p))['files']]
    pages = []
    for f in files:
        m = f['meta']
        if m['type'] not in ('student book', 'solutions', 'activity book') or not any(k in m['subject'] for k in ('arabic', 'social', 'english', 'islamic', 'history', 'geography')): continue
        for p, t in f['pages'].items():
            if len(t.strip()) > 900: pages.append((m, p, t))
    rng.shuffle(pages); pages.sort(key=lambda x: 0 if 'arabic' in x[0]['subject'] or 'social' in x[0]['subject'] else 1)
    pages = pages[:max_pages]
    def run(x):
        m, p, t = x
        r = G.js(G.chat(G.MODEL_A, EXTRACT, t[:5000], 2000, 0.0))
        if not isinstance(r, dict) or not r.get('passage') or not r.get('items'): return []
        out = []
        for i, q in enumerate(r['items'][:3]):
            if isinstance(q, dict) and q.get('question') and isinstance(q.get('points'), list) and 1 <= len(q['points']) <= 5:
                out.append({'id': f"sa-{abs(hash(m['source_url'])) % 10**8}-p{p}-{i}", 'domain': 'humanities', 'lang': 'en' if m['language'].startswith('en') else 'ar',
                            'type': q.get('type') if q.get('type') in ('essay', 'short_answer') else 'short_answer', 'grade': m['grade'], 'question': q['question'],
                            'source': r['passage'][:6000], 'kind': 'passage', 'points': [str(x) for x in q['points']], 'model_answer': q.get('model_answer', ''),
                            'origin': 'saudi', 'file': m['source_url'].rsplit('/', 1)[-1], 'page': p})
        return out
    seeds = []
    with ThreadPoolExecutor(G.WORKERS) as ex:
        for k, r in enumerate(ex.map(run, pages)):
            seeds += r
            if k % 50 == 0: print(f'saudi pages {k}/{len(pages)} seeds={len(seeds)} spent=${G.spent():.2f}', flush=True)
    return seeds

def answers_and_marks(seeds):
    rows = []
    def run(s):
        u = f"Grade: {s.get('grade')}\nType: {s['type']}\nSource ({s['kind']}):\n{s['source'][:5000]}\n\nQuestion: {s['question']}\nPoints a full answer contains: {'; '.join(s['points'])}"
        ans = G.js(G.chat(G.MODEL_A, GEN, u, 2000, 0.9)) or []
        ans = [a for a in ans if isinstance(a, dict) and a.get('answer')][:6]
        if not ans: return []
        for i, a in enumerate(ans): a['id'] = f"{s['id']}-g{i}"
        head = f"Source ({s['kind']}):\n{s['source'][:5000]}\n\nQuestion: {s['question']}\nModel answer: {s.get('model_answer', '')}\nRubric:\n{rubric_text(s)}\n\nAnswers:\n"
        A = G.js(G.chat(G.MODEL_A, MARK_A, head + '\n'.join(f"[{a['id']}] {a['answer']}" for a in ans), 2000, 0.0)) or []
        sh = ans[:]; rng.shuffle(sh)
        B = G.js(G.chat(G.MODEL_A, MARK_B, head + '\n'.join(f"[{a['id']}] {a['answer']}" for a in sh), 2000, 0.0)) or []
        A = {str(x.get('id')).strip('[]'): x for x in A if isinstance(x, dict)}; B = {str(x.get('id')).strip('[]'): x for x in B if isinstance(x, dict)}
        codes = [f'point_{i + 1}' for i in range(len(s['points']))] + ['accuracy_vs_source', 'structure']
        mx = {**{c: 1 for c in codes if c.startswith('point_')}, 'accuracy_vs_source': 2, 'structure': 2 if s['type'] == 'essay' else 1}
        out = []
        for a in ans:
            la, lb = (A.get(a['id']) or {}).get('levels') or {}, (B.get(a['id']) or {}).get('levels') or {}
            agree = {}
            for c in codes:
                try:
                    va, vb = int(la.get(c)), int(lb.get(c))
                    if va == vb and 0 <= va <= mx[c]: agree[c] = va
                except Exception: pass
            out.append({'seed': s['id'], 'id': a['id'], 'kind': a.get('kind'), 'answer': a['answer'], 'agreed': agree, 'marksA': la, 'marksB': lb,
                        'reasonsA': (A.get(a['id']) or {}).get('reasons')})
        return out
    with ThreadPoolExecutor(G.WORKERS) as ex:
        for k, r in enumerate(ex.map(run, seeds)):
            rows += r
            if k % 50 == 0: print(f'answers {k}/{len(seeds)} rows={len(rows)} spent=${G.spent():.2f}', flush=True)
    return rows

def main():
    ap = argparse.ArgumentParser(); ap.add_argument('--bench'); ap.add_argument('--saudi'); ap.add_argument('--out'); ap.add_argument('--max_pages', type=int, default=300); ap.add_argument('--budget', type=float, default=6.0)
    a = ap.parse_args(); os.makedirs(a.out, exist_ok=True); G.BUDGET[0] = a.budget
    G.guard_check(); print('lms-test test-spend counter at start: $', G.GUARD['start'], flush=True)
    bseeds, bevals = bench_seeds(a.bench)
    sseeds = saudi_seeds(a.saudi, a.max_pages)
    rows = answers_and_marks(bseeds + sseeds)
    G.guard_check()
    json.dump({'seeds': bseeds + sseeds, 'rows': rows, 'heldOutBenchItems': [s['id'] for s in bevals]}, open(f'{a.out}/source-train.json', 'w'), ensure_ascii=False)
    crit = {}
    for r in rows:
        for c in set(r['marksA']) & set(r['marksB']):
            k = 'point' if c.startswith('point_') else c; crit.setdefault(k, [0, 0]); crit[k][1] += 1; crit[k][0] += c in r['agreed']
    stats = {'benchTrainSeeds': len(bseeds), 'benchHeldOutItems': len(bevals), 'saudiSeeds': len(sseeds), 'rows': len(rows), 'usage': G.use, 'usdEstimate': round(G.spent(), 2),
             'envCounterStart': G.GUARD['start'], 'envCounterEnd': G.GUARD['last'], 'guardTripped': G.GUARD['tripped'], 'agreementAB': {k: round(x / max(1, n), 3) for k, (x, n) in crit.items()},
             'byLang': {l: sum(1 for s in bseeds + sseeds if s['lang'] == l) for l in ('ar', 'en')}}
    json.dump(stats, open(f'{a.out}/source-stats.json', 'w'), indent=1); print(json.dumps(stats, indent=1))

if __name__ == '__main__': main()
