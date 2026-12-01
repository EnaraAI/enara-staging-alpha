# Mishkat books (owner "start now", 1 Dec 2026): OCR one Saudi MOE Arabic book (scanned images, no text layer) with Tesseract (ara).
# Page 1 (an advert) is skipped. Output: one JSON with each page's text. The book text stays in a private Actions artifact; it is never
# committed, never published and never used in the product.
import json, os, subprocess, sys, tempfile
from concurrent.futures import ProcessPoolExecutor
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
    pdf, name, out = sys.argv[1], sys.argv[2], sys.argv[3]
    n = pymupdf.open(pdf).page_count
    with ProcessPoolExecutor(max_workers=os.cpu_count() or 2) as ex:
        pages = dict(ex.map(ocr_page, [(pdf, p) for p in range(1, n)]))
    json.dump({'book': name, 'pages': n, 'text': {str(p): pages[p] for p in sorted(pages)}}, open(out, 'w'), ensure_ascii=False)
    print(name, n - 1, 'pages')
