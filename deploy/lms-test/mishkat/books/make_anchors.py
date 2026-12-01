# DeepSeek grading Option A (owner, 1 Dec 2026; offline only): anchored examples for the v3b prompt, drawn from TRAINING data only
# (constructed set + training books; never a held-out answer). Per type x criterion x level, one marked example (short answers: one per
# grade band where book data has it). Each anchor shows the answer, the marks and the reason (the injected errors).
# Usage: python make_anchors.py constructed-ar.json books-train.json anchors.txt
import json, sys, difflib, random
cons, books = json.load(open(sys.argv[1])), json.load(open(sys.argv[2]))
rows = [r for r in cons + books if r.get('mapping') == 'v2' or r.get('source') == 'constructed-book']
clean = {r['cleanId']: r['answer'] for r in rows if r.get('plan') == 'clean'}
rng = random.Random(7)
def reason(r):
    if not r['errors']: return 'no errors'
    a, b = clean[r['cleanId']].split(' '), r['answer'].split(' ')
    ch = [f"«{' '.join(a[i1:i2])}»→«{' '.join(b[j1:j2])}»" for t, i1, i2, j1, j2 in difflib.SequenceMatcher(a=a, b=b, autojunk=False).get_opcodes() if t != 'equal']
    return f"{len(r['errors'])} injected errors ({', '.join(sorted({e['kind'] for e in r['errors']}))}): " + '; '.join(ch[:6])
picked = []
for typ, levels in (('short_answer', (0, 1)), ('essay', (0, 1, 2))):
    for crit in ('grammar_accuracy', 'mechanics'):
        for lv in levels:
            pool = [r for r in rows if r['type'] == typ and r['label'][crit] == lv and (typ == 'short_answer' or len(r['answer'].split()) <= 120)]
            if typ == 'short_answer':
                for band in ('1-3', '4-6', '7-9', '10-11'):
                    bp = [r for r in pool if r.get('band') == band]
                    if bp: picked.append(rng.choice(bp))
                if not any(r.get('band') for r in pool) and pool: picked.append(rng.choice(pool))
            elif pool: picked.append(rng.choice(pool))
seen, out = set(), []
for r in picked:
    if r['id'] in seen: continue
    seen.add(r['id'])
    out.append(f"[{r['type']}{' | grade band ' + r['band'] if r.get('band') else ''}] answer: {r['answer']}\n→ grammar_accuracy {r['label']['grammar_accuracy']}, mechanics {r['label']['mechanics']} ({reason(r)})")
head = ('CALIBRATION EXAMPLES for Arabic grammar_accuracy and mechanics (marked by ENARA\'s written rule, not by a model): essays: 2 = fewer than half the '
        'sentences have an error of that kind, 1 = half or more, 0 = 90% or more of the sentences; short answers: any error of that kind = 0, otherwise 1. '
        'Spelling of hamza, ة/ه, ى/ي and missing full stops are mechanics; case endings, agreement and colloquial words are grammar. '
        'Use these examples only to calibrate the levels; never copy their content into feedback.')
open(sys.argv[3], 'w').write(head + '\n\n' + '\n\n'.join(out) + '\n')
print(len(out), 'anchors,', sum(len(x.split()) for x in out), 'words')
