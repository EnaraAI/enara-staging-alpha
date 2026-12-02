# Mishkat books (owner "start now", 1 Dec 2026): from the restored book candidates, build
#   clean answers (short: 1-3 sentences, 8-40 words; essays: passages of 60-200 words) with a book question each,
#   per-grade-band vocabulary, and injected-error variants (inject.py, mapping v2).
# Held out by WHOLE BOOK (one per grade band): no passage of a held-out book is trained on.
# Usage: python build_books.py books-restored.json outdir   (outdir gets books-train.json, books-holdout.json, books-vocab.json, books-stats.json)
import json, os, random, re, subprocess, sys, difflib, collections
sys.path.insert(0, os.path.join(os.path.dirname(os.path.abspath(__file__)), '..', 'constructed'))
import inject as I

HOLD_BOOKS = {'grade02_arabic_lughti_S2', 'grade05_arabic_lughti_S2', 'grade08_int2_arabic_lughti_S1', 'grade11_sec2_arabic_kifayat_S1'}
DIAC = re.compile(r'[ً-ْـٰ]')
NORM = lambda s: re.sub(r'\s+', ' ', re.sub(r'[^ء-ي\s]', ' ', DIAC.sub('', s))).strip()
COLLOQ = set('عشان علشان مش ده دي دول دلوقتي بتاع كتير اوي ازاي إزاي فين ليه كده عايز عاوز اللي مافيش مفيش بقى احنا إحنا برضو خالص شوية زي ليش ايش وش الحين أبغى نبغى مو وين زين رحنا شفنا وايد'.split())
PER_BAND_CAP = int(os.environ.get('BOOKS_PER_BAND', '450'))   # weighting by grade band: at most this many clean answers per band
HOLD_SHORT_CAP = int(os.environ.get('BOOKS_HOLD_SHORT', '60'))  # held-out books: every essay + this many short answers per band (a fixed sample to score)
SEED = 20261202

def hunspell_unknown(texts):
    out = subprocess.run(['hunspell', '-d', 'ar', '-l'], input='\n'.join(texts), capture_output=True, text=True).stdout.split()
    return collections.Counter(out)

def main(inp, out):
    os.makedirs(out, exist_ok=True)
    d = json.load(open(inp)); C = d['candidates']
    stats = collections.defaultdict(collections.Counter)
    ok = []
    for c in C:
        r = c.get('restored')
        if c['kind'] == 'vocab' or not r: stats[c['band']][f"{c['kind']}_noRestore"] += c['kind'] != 'vocab'; continue
        r = DIAC.sub('', r).replace('ـ', '').strip()
        ratio = difflib.SequenceMatcher(a=NORM(c['ocr']), b=NORM(r), autojunk=False).ratio()
        if ratio < 0.72 or len(r.split()) < 4: stats[c['band']][f"{c['kind']}_tooFar"] += 1; continue
        if any(w.strip('،.؟!؛:"«»()') in COLLOQ for w in r.split()): stats[c['band']][f"{c['kind']}_colloquial"] += 1; continue
        ok.append({**c, 'text': r, 'ratio': round(ratio, 3)})
    unk = hunspell_unknown([x['text'] for x in ok])
    clean = []
    for x in ok:
        ws = [w for w in re.findall(r'[ء-ي]+', x['text'])]
        bad = sum(1 for w in ws if unk.get(w, 0))
        if bad > max(1, len(ws) // 25): stats[x['band']][f"{x['kind']}_spelling"] += 1; continue   # restored text must be clean
        clean.append(x); stats[x['band']][f"{x['kind']}_kept"] += 1
    prompts = collections.defaultdict(list)
    for x in clean:
        if x['kind'] in ('prompt', 'writing_prompt'): prompts[x['book']].append(x)
    rng = random.Random(SEED); items = []
    def question(book, page, essay):
        cand = [p for p in prompts[book] if p['page'] <= page and (p['kind'] == 'writing_prompt' or not essay)] or prompts[book]
        return max(cand, key=lambda p: p['page'])['text'] if cand else ('اكتب فقرة عن موضوع الدرس.' if essay else 'أجب عن السؤال الآتي.')
    for x in clean:
        if x['kind'] != 'passage': continue
        t = x['text'] if x['text'].rstrip().endswith(('.', '؟', '!')) else x['text'].rstrip('،؛: ') + '.'
        ss = I.sentences(t); nw = len(t.split())
        if 60 <= nw <= 200 and len(ss) >= 3:
            items.append({'type': 'essay', 'answer': t, 'x': x})
        i = 0
        while i < len(ss):
            k = rng.choice([1, 2, 3]); chunk = ' '.join(ss[i:i + k]); i += k
            if 8 <= len(chunk.split()) <= 40: items.append({'type': 'short_answer', 'answer': chunk, 'x': x})
    # weighting by grade band: cap clean answers per band; nothing from a held-out book is trained on (they are only sampled for scoring)
    by_band = collections.defaultdict(list)
    for it in items: by_band[(it['x']['band'], it['x']['book'] in HOLD_BOOKS)].append(it)
    sel = []
    for (band, hold), its in by_band.items():
        rng.shuffle(its)
        sel += ([i for i in its if i['type'] == 'essay'] + [i for i in its if i['type'] != 'essay'][:HOLD_SHORT_CAP]) if hold else its[:PER_BAND_CAP]
    train, hold = [], []
    for n, it in enumerate(sel):
        x = it['x']; cid = f"bk-{x['book']}-p{x['page']}-{n}"
        lab, tgt = I.clean_label({'type': it['type']})
        base = {'lang': 'ar', 'type': it['type'], 'subject': 'لغتي', 'grade': x['band'], 'band': x['band'], 'book': x['book'], 'page': x['page'],
                'stem': question(x['book'], x['page'], it['type'] == 'essay'), 'source': 'constructed-book', 'mapping': 'v2',
                'note': 'Saudi MOE textbook text (OCR, restored), errors injected by code, label from the written mapping; development only'}
        rows = [{**base, 'id': cid + '-v0', 'cleanId': cid, 'answer': it['answer'], 'errors': [], 'label': lab, 'target': tgt, 'plan': 'clean'}]
        plans = I.PLANS_ESSAY if it['type'] == 'essay' else I.PLANS_SHORT
        heavy = ('mech_heavy', 1.0) if it['type'] == 'essay' else ('gram_heavy', 0.3)
        for vi, plan in enumerate([heavy] + rng.sample([p for p in plans if p != heavy], 3)):
            v = I.variant({'id': cid, 'type': it['type'], 'answer': it['answer']}, plan, rng)
            if v and v['answer'] != it['answer']: rows.append({**base, 'id': f'{cid}-v{vi + 1}', 'cleanId': cid, **v, 'mapping': 'v2'})
        (hold if x['book'] in HOLD_BOOKS else train).extend(rows)
    # vocabulary per band (from the kept, restored text; words seen 3+ times)
    vocab = {}
    for band in ('1-3', '4-6', '7-9', '10-11'):
        cnt = collections.Counter(w for x in clean if x['band'] == band for w in re.findall(r'[ء-ي]{3,}', x['text']))
        vocab[band] = [w for w, k in cnt.most_common() if k >= 3]
    json.dump(train, open(f'{out}/books-train.json', 'w'), ensure_ascii=False)
    json.dump(hold, open(f'{out}/books-holdout.json', 'w'), ensure_ascii=False)
    json.dump(vocab, open(f'{out}/books-vocab.json', 'w'), ensure_ascii=False)
    cnt = lambda rows: {f"{b}/{t}": n for (b, t), n in sorted(collections.Counter((r['band'], r['type']) for r in rows if r['plan'] == 'clean').items())}
    summary = {'extract': d.get('stats'), 'restore': d.get('usage'), 'filter': {b: dict(c) for b, c in stats.items()},
               'cleanAnswersTrain': cnt(train), 'cleanAnswersHoldout': cnt(hold), 'rowsTrain': len(train), 'rowsHoldout': len(hold),
               'holdoutInjected': sum(1 for r in hold if r['errors']), 'vocabWordsPerBand': {b: len(v) for b, v in vocab.items()},
               'promptsKept': {b: sum(1 for x in clean if x['band'] == b and x['kind'] in ('prompt', 'writing_prompt')) for b in ('1-3', '4-6', '7-9', '10-11')},
               'writingPromptsKept': {b: sum(1 for x in clean if x['band'] == b and x['kind'] == 'writing_prompt') for b in ('1-3', '4-6', '7-9', '10-11')},
               'labelSpreadTrain': {f"{t}/{k}={v}": n for (t, k, v), n in sorted(collections.Counter((r['type'], k, v) for r in train for k, v in r['label'].items()).items())}}
    json.dump(summary, open(f'{out}/books-stats.json', 'w'), ensure_ascii=False, indent=1)
    print(json.dumps(summary, ensure_ascii=False, indent=1))

if __name__ == '__main__': main(sys.argv[1], sys.argv[2])
