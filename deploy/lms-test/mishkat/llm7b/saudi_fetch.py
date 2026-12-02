# Mishkat 7B, Saudi data (owner-authorised 2 Dec 2026, docs/saudi/data/USAGE_AUTHORIZATION.md): fetch one shard of the collection index
# straight from each source_url (one retry; must start with %PDF; dead links logged and skipped), then take each page's text: the PDF's text
# layer where it has one, else Tesseract OCR (ara+eng, one thread per process). Page 1 of mirror files (an advert) is skipped. Output: one
# private JSON per shard (Actions artifact); nothing is committed.  Usage: python saudi_fetch.py index.csv SHARD NSHARDS out.json
import csv, json, os, subprocess, sys, tempfile, time, urllib.parse
from concurrent.futures import ProcessPoolExecutor
os.environ['OMP_THREAD_LIMIT'] = '1'
KEEP_SUB = ['arabic', 'islamic', 'social', 'science', 'biology', 'chemistry', 'physics', 'english', 'quran', 'hadith', 'fiqh', 'tawhid', 'history', 'geography', 'critical', 'all', 'theoretical']
KEEP_TYPE = {'student book', 'solutions', 'exam', 'teacher guide', 'question bank', 'activity book'}
MIRRORS = ('wajibati.net', 'wajibi.net', 'madty.net')
UA = 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0 Safari/537.36'

def selected(index):
    rows = [r for r in csv.DictReader(open(index)) if r['source_url'].startswith('http') and ' ' not in r['source_url']
            and r['type'] in KEEP_TYPE and any(k in r['subject'] for k in KEEP_SUB)]
    rows.sort(key=lambda r: (0 if r['language'].startswith('ar') and ('arabic' in r['subject'] or 'islamic' in r['subject']) else 1 if r['language'].startswith('ar') else 2, r['source_url']))
    return rows

def page_text(args):
    pdf, p, lang = args
    import pymupdf
    d = pymupdf.open(pdf); t = d[p].get_text().strip()
    if len(t) >= 80: return p, 'text', t
    with tempfile.TemporaryDirectory() as td:
        png = os.path.join(td, 'p.png'); d[p].get_pixmap(dpi=220).save(png)
        r = subprocess.run(['tesseract', png, '-', '-l', 'ara+eng' if lang != 'en' else 'eng', '--psm', '6'], capture_output=True, text=True)
    return p, 'ocr', r.stdout

def fetch(url, path):
    u = urllib.parse.quote(url, safe=':/?&=%#')
    for _ in range(2):
        if subprocess.run(['curl', '-sSfL', '--max-time', '300', '-A', UA, '-o', path, u]).returncode == 0 and open(path, 'rb').read(4) == b'%PDF': return True
        time.sleep(3)
    return False

def main(index, shard, n, out):
    rows = selected(index)[int(shard)::int(n)]
    import pymupdf
    res, dead = [], []
    with ProcessPoolExecutor(max_workers=os.cpu_count() or 2) as ex:
        for i, r in enumerate(rows):
            pdf = f'/tmp/f{shard}.pdf'
            if not fetch(r['source_url'], pdf): dead.append(r['source_url']); print('dead', r['source_url'], flush=True); continue
            try: np_ = pymupdf.open(pdf).page_count
            except Exception: dead.append(r['source_url']); continue
            start = 1 if any(m in r['source_url'] for m in MIRRORS) and np_ > 1 else 0
            pages = {p: (k, t) for p, k, t in ex.map(page_text, [(pdf, p, r['language'][:2]) for p in range(start, np_)])}
            res.append({'meta': {k: r[k] for k in ('category', 'subject', 'stage', 'grade', 'semester', 'language', 'type', 'has_answers', 'source_url')},
                        'pages': {str(p): pages[p][1] for p in sorted(pages)}, 'ocrPages': sum(1 for v in pages.values() if v[0] == 'ocr')})
            print(i + 1, '/', len(rows), r['subject'], r['type'], np_, 'pages', flush=True)
    json.dump({'files': res, 'dead': dead}, open(out, 'w'), ensure_ascii=False)
    print(json.dumps({'shard': shard, 'files': len(res), 'dead': len(dead), 'pages': sum(len(f['pages']) for f in res)}))

if __name__ == '__main__': main(*sys.argv[1:])
