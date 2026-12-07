# sa-book-load (owner go, 7 Dec 2026): reads the book's pages for each lesson of book.json and writes one text file per lesson into
# OUT_DIR (outside the repository checkout; never committed, never uploaded as an artifact, never printed). A page's text layer is used
# when it has one; otherwise the page is rendered (poppler, 100 dpi) and read with Tesseract OCR (English). Lines that are only the
# printer's file name, page furniture or noise are dropped. Prints counts only: one JSON line per lesson and a total.
# Usage: python3 -I ocr.py book.json book.pdf OUT_DIR
import json, os, re, subprocess, sys, tempfile
from concurrent.futures import ThreadPoolExecutor

MIN_CHARS = 40  # a page with fewer letters and digits than this counts as having no text
NOISE = re.compile(r'indb|COMBO_TEXT|^\W*\d{0,3}\W*$|^\W*Unit\s*\d+\W*$', re.I)


def letters(t):
    return len(re.sub(r'[^A-Za-z0-9]', '', t))


def page_text(pdf, p):
    layer = subprocess.run(['pdftotext', '-f', str(p), '-l', str(p), '-layout', pdf, '-'], capture_output=True, text=True).stdout
    if letters(layer) >= MIN_CHARS:
        return p, 'layer', layer
    with tempfile.TemporaryDirectory() as td:
        subprocess.run(['pdftoppm', '-f', str(p), '-l', str(p), '-r', '100', '-png', pdf, os.path.join(td, 'p')], check=True)
        png = sorted(f for f in os.listdir(td) if f.endswith('.png'))[0]
        out = subprocess.run(['tesseract', os.path.join(td, png), '-', '-l', 'eng', '--psm', '3'], capture_output=True, text=True,
                             env={**os.environ, 'OMP_THREAD_LIMIT': '1'}).stdout
    return p, 'ocr', out


def clean(t):
    lines = [re.sub(r'\s+', ' ', l).strip() for l in t.splitlines()]
    keep = [l for l in lines if l and not NOISE.search(l) and letters(l) >= 2]
    return '\n'.join(keep)


def main(book_path, pdf, out_dir):
    book = json.load(open(book_path))
    os.makedirs(out_dir, exist_ok=True)
    sb, wb = book['studentBookOffset'], book['workbookOffset']
    jobs = []
    for l in book['lessons']:
        for part, (a, b), off in (('Student Book', l['studentBook'], sb), ('Workbook', l['workbook'], wb)):
            for printed in range(a, b + 1):
                jobs.append((l['id'], part, printed, printed - off))
    with ThreadPoolExecutor(max_workers=os.cpu_count() or 2) as ex:
        read = {p: (k, t) for p, k, t in ex.map(lambda j: page_text(pdf, j[3]), jobs)}
    total = {'lessons': 0, 'pages': 0, 'pagesWithText': 0, 'pagesOcr': 0, 'chars': 0}
    for l in book['lessons']:
        parts = [f"{l['title']}\nSuperGoal 1, semester 2 (Ministry of Education, Saudi Arabia, 1447)."]
        stats = {'lesson': l['id'], 'pages': 0, 'pagesWithText': 0, 'pagesOcr': 0}
        for (lid, part, printed, p) in jobs:
            if lid != l['id']:
                continue
            kind, text = read[p]
            stats['pages'] += 1
            stats['pagesOcr'] += kind == 'ocr'
            body = clean(text)
            if letters(body) >= MIN_CHARS:
                stats['pagesWithText'] += 1
                parts.append(f"\n[{part}, page {printed}]\n{body}")
        doc = '\n'.join(parts) + '\n'
        name = f"{book['curriculumId']}-{l['id']}.txt"
        with open(os.path.join(out_dir, name), 'w') as f:
            f.write(doc)
        stats['chars'] = len(doc)
        print(json.dumps(stats))
        total['lessons'] += 1
        for k in ('pages', 'pagesWithText', 'pagesOcr', 'chars'):
            total[k] += stats[k]
    print(json.dumps({'total': total}))


if __name__ == '__main__':
    main(*sys.argv[1:4])
