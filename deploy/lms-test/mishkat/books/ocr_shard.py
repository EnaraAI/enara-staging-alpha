# Mishkat books OCR part 2 (2 Dec 2026): like ocr_book.py, for one page range of a book, with a deadline; pages finished by the
# deadline are saved. Page 1 (an advert) is skipped. The book text stays in a private Actions artifact; never committed, published or
# used in the product.
import json, os, subprocess, sys, tempfile, time
from concurrent.futures import ProcessPoolExecutor, as_completed, TimeoutError as FTimeout
import pymupdf
from PIL import Image

def ocr_page(args):
    pdf, p = args
    d = pymupdf.open(pdf)
    with tempfile.TemporaryDirectory() as t:
        png = os.path.join(t, 'p.png')
        d[p].get_pixmap(dpi=250).save(png)
        Image.open(png).convert('L').point(lambda v: 255 if v > 150 else 0).save(png)
        r = subprocess.run(['tesseract', png, '-', '-l', 'ara', '--psm', '6'], capture_output=True, text=True)
    return p, r.stdout

if __name__ == '__main__':
    # optional: first page, last page (exclusive) and a deadline in minutes; pages done by the deadline are saved (no all-or-nothing)
    pdf, name, out = sys.argv[1], sys.argv[2], sys.argv[3]
    n = pymupdf.open(pdf).page_count
    a = max(1, int(sys.argv[4])) if len(sys.argv) > 4 else 1
    b = min(n, int(sys.argv[5])) if len(sys.argv) > 5 else n
    end = time.time() + 60 * float(sys.argv[6]) if len(sys.argv) > 6 else None
    os.environ['OMP_THREAD_LIMIT'] = '1'   # one thread per tesseract: with a process per core, extra threads made it ~20x slower
    pages = {}
    ex = ProcessPoolExecutor(max_workers=os.cpu_count() or 2)
    futs = [ex.submit(ocr_page, (pdf, p)) for p in range(a, b)]
    try:
        for f in as_completed(futs, timeout=None if end is None else max(1, end - time.time())):
            p, t = f.result(); pages[p] = t
    except FTimeout:
        print('deadline reached', file=sys.stderr)
    ex.shutdown(wait=False, cancel_futures=True)
    json.dump({'book': name, 'pages': n, 'range': [a, b], 'text': {str(p): pages[p] for p in sorted(pages)}}, open(out, 'w'), ensure_ascii=False)
    print(name, f'{len(pages)} of {b - a} pages')
    os._exit(0)
