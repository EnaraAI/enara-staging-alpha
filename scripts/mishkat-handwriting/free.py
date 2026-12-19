# Handwriting test, free round (owner, 19 Dec 2026: «دور علي حل ببلاش», and his «موافق» to run it): no Claude, no Modal. On a
# GitHub runner's CPU only:
#   A  arabicocr-khatt (MIT, CRNN-CTC trained on KHATT lines; its own page-to-line cutting)
#   B  HAFITH (Apache-2.0, 642M encoder-decoder for Arabic text lines) on lines cut by our own OpenCV horizontal projection
# Same 80 KHATT paragraphs as round 1 (Claude whole page: CER 9.8% / WER 26.9% normalised). Caveat: both models were trained on KHATT,
# and these paragraphs come from KHATT too, so their numbers here are likely better than on our own students' pages.
# Usage: python free.py sample.json out_ocr.json out_summary.json
import json, os, sys, time
import numpy as np
from PIL import Image
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from common import cer, norm, raw, wer

sample = json.load(open(sys.argv[1]))


def lines_of(path):
    """Our own line cutting: Otsu threshold, horizontal ink profile, gaps between rows of ink."""
    import cv2
    g = cv2.imread(path, cv2.IMREAD_GRAYSCALE)
    _, bw = cv2.threshold(g, 0, 255, cv2.THRESH_BINARY_INV + cv2.THRESH_OTSU)
    prof = np.convolve(bw.sum(axis=1) / 255.0, np.ones(9) / 9, mode='same')
    on = prof > max(3.0, 0.08 * prof.max())
    spans, start = [], None
    for y, v in enumerate(on):
        if v and start is None: start = y
        if not v and start is not None: spans.append((start, y)); start = None
    if start is not None: spans.append((start, len(on)))
    h = [b - a for a, b in spans]
    med = float(np.median(h)) if h else 0
    spans = [s for s in spans if s[1] - s[0] >= 0.35 * med]
    out = []
    for a, b in spans:
        pad = int(0.25 * (b - a))
        crop = g[max(0, a - pad): min(g.shape[0], b + pad), :]
        cols = np.where((255 - crop).sum(axis=0) > 255 * 2)[0]
        if len(cols): crop = crop[:, max(0, cols[0] - 10): cols[-1] + 10]
        out.append(Image.fromarray(crop).convert('RGB'))
    return out


def run_a():
    from arabicocr_khatt import ArabicOCR
    ocr = ArabicOCR.from_pretrained('FixFips/arabicocr-khatt')
    return lambda p: ocr.recognize(p)


def run_b():
    import torch
    from transformers import AutoModel
    m = AutoModel.from_pretrained('mdnaseif/hafith', trust_remote_code=True).eval()
    torch.set_num_threads(4)
    def read(p):
        with torch.no_grad():
            parts = []
            for im in lines_of(p):
                t = m.generate(im, max_length=128)
                parts.append(t[0] if isinstance(t, (list, tuple)) else str(t))
            return ' '.join(parts)
    return read


rows = [{'id': s['id'], 'words': len(s['text'].split())} for s in sample]
summary = {}
for name, make in (('A_arabicocr_khatt', run_a), ('B_hafith_our_lines', run_b)):
    try:
        read = make()
    except Exception as e:
        print(f'{name}: could not load: {type(e).__name__}: {str(e)[:300]}'); summary[name] = {'error': str(e)[:300]}; continue
    t0, fails = time.time(), 0
    c = []
    for s, r in zip(sample, rows):
        try: hyp = str(read(s['image']) or '')
        except Exception as e:
            fails += 1; hyp = ''
            if fails <= 3: print(f'{name} page failed: {type(e).__name__}: {str(e)[:200]}')
        r[name] = hyp
        c.append((cer(raw(s['text']), raw(hyp)), wer(raw(s['text']), raw(hyp)), cer(norm(s['text']), norm(hyp)), wer(norm(s['text']), norm(hyp))))
    m = np.mean(np.array(c), axis=0) if c else [float('nan')] * 4
    summary[name] = {'pages': len(c), 'failed': fails, 'cer_raw': round(float(m[0]), 4), 'wer_raw': round(float(m[1]), 4), 'cer_norm': round(float(m[2]), 4), 'wer_norm': round(float(m[3]), 4), 'seconds': round(time.time() - t0)}
    print('FREE', name, json.dumps(summary[name]))
summary['claude_whole_page_round1'] = {'cer_norm': 0.098, 'wer_norm': 0.269, 'cer_raw': 0.122, 'wer_raw': 0.389, 'usd': 0.88}
json.dump({'rows': rows}, open(sys.argv[2], 'w'), ensure_ascii=False)
json.dump(summary, open(sys.argv[3], 'w'), indent=1)
print('SUMMARY', json.dumps(summary))
