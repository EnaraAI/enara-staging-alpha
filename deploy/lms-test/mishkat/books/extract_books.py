# Mishkat books (owner "start now", 1 Dec 2026): from the OCR of the 18 Saudi MOE Arabic books, pick
#   (a) exercise / writing prompts (the "questions"), (b) running-text passages and sentences (clean answers after restoration),
#   (c) per-grade vocabulary (word frequencies of the restored text + lines on vocabulary pages).
# Pages that must never become training answers are skipped: Quran / hadith text, error-finding exercises (their text has errors on
# purpose), handwriting (khatt) pages. Usage: python extract_books.py <dir with ocr-*.json> candidates.json
import glob, json, re, sys, collections

AR = re.compile(r'[ء-ي]')
DIAC = re.compile(r'[ً-ْـٰ]')
NUM = re.compile(r'^\s*(?:[٠-٩\d]+|[أابجده])\s*[-.)–]\s*')
PROMPT = re.compile(r'(?:^|\s)(أكتب|اكتب|أجب|أجيب|أذكر|اذكر|أوضح|وضح|أستخرج|استخرج|أكمل|علل|أعلل|لماذا|كيف|ماذا|هل|مثل|أمثل|أعبر|عبر|أحدد|حدد|أقارن|أرتب|أختار|اختر|أبين|بين|أصف|صف|أناقش|ناقش|أبدي|أقترح|اقترح|أتحدث|تحدث)(?:\s|$)')
WRITE = re.compile(r'(أكتب|اكتب|أعبر|عبر|التعبير|الكتابة|فقرة|موضوع|مقال|رسالة|قصة|أصف|صف|أتحدث)')
SKIP_PAGE = re.compile(r'(﴿|﴾|قال تعالى|سورة|ﷺ|صلى الله عليه وسلم|رضي الله|رسول الله|النبي|حديث|صحح|صوب|أصوب|الخطأ|الأخطاء|الصواب|خط الرقعة|خط النسخ)')
VOCAB_PAGE = re.compile(r'(معاني المفردات|المعجم|معجمي|مفرداتي|أتعرف معاني|معنى الكلمة|المفردات الجديدة|الثروة اللغوية)')
BAND = lambda b: '1-3' if b[:7] in ('grade01', 'grade02', 'grade03') else '4-6' if b[:7] in ('grade04', 'grade05', 'grade06') else '7-9' if b[:7] in ('grade07', 'grade08', 'grade09') else '10-11'

def usable(line):
    toks = line.split()
    if len(toks) < 4: return False
    chars = [ch for ch in line if not ch.isspace()]
    letters = sum(1 for ch in chars if AR.match(ch))
    latin = sum(1 for ch in chars if ch.isascii() and ch.isalpha())
    junk = sum(1 for t in toks if len(DIAC.sub('', t)) <= 1)
    return letters >= 0.78 * len(chars) and latin == 0 and junk <= len(toks) * 0.2

def main(src, out):
    cands, stats, seen = [], collections.defaultdict(lambda: collections.Counter()), set()
    for f in sorted(glob.glob(f'{src}/**/ocr-*.json', recursive=True)):
        d = json.load(open(f)); book = d['book']; band = BAND(book)
        for p, text in d['text'].items():
            if (book, p) in seen: continue   # a page can come from both OCR runs
            seen.add((book, p))
            lines = [l.strip() for l in text.splitlines() if l.strip()]
            stats[band]['pages'] += 1
            if SKIP_PAGE.search(DIAC.sub('', text)): stats[band]['pagesSkipped'] += 1; continue
            vocab_page = bool(VOCAB_PAGE.search(DIAC.sub('', text)))
            block = []
            def flush():
                if block:
                    t = ' '.join(block); nw = len(t.split())
                    if nw >= 8: cands.append({'id': f'{book}-p{p}-b{len(cands)}', 'book': book, 'band': band, 'page': int(p), 'kind': 'passage', 'ocr': t, 'words': nw}); stats[band]['passages'] += 1
                    block.clear()
            for l in lines:
                if not usable(l): flush(); continue
                l2 = NUM.sub('', l)
                if PROMPT.search(DIAC.sub('', l2)) or l2.rstrip().endswith((':', '؟')):
                    flush()
                    cands.append({'id': f'{book}-p{p}-q{len(cands)}', 'book': book, 'band': band, 'page': int(p), 'kind': 'writing_prompt' if WRITE.search(DIAC.sub('', l2)) else 'prompt', 'ocr': l2, 'words': len(l2.split())})
                    stats[band]['writingPrompts' if WRITE.search(DIAC.sub('', l2)) else 'prompts'] += 1
                elif vocab_page and len(l2.split()) <= 6:
                    cands.append({'id': f'{book}-p{p}-v{len(cands)}', 'book': book, 'band': band, 'page': int(p), 'kind': 'vocab', 'ocr': l2, 'words': len(l2.split())}); stats[band]['vocabLines'] += 1
                else:
                    block.append(l2)
            flush()
    json.dump({'candidates': cands, 'stats': {b: dict(c) for b, c in stats.items()}}, open(out, 'w'), ensure_ascii=False)
    print(json.dumps({b: dict(c) for b, c in stats.items()}, ensure_ascii=False))

if __name__ == '__main__': main(sys.argv[1], sys.argv[2])
