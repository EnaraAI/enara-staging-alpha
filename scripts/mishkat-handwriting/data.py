# Handwriting test, step 1 (CPU, free): pair the KHATT paragraph images with their transcriptions and draw a fixed sample.
# Usage: python data.py <images_dir> <texts_dir> <n> <out.json>   (paths on the runner only; no text or image is committed)
import json, random, sys
from pathlib import Path

img_dir, txt_dir, n, out = Path(sys.argv[1]), Path(sys.argv[2]), int(sys.argv[3]), sys.argv[4]
skip = int(sys.argv[5]) if len(sys.argv) > 5 else 0   # round 2: skip the 80 pages of round 1 (same shuffle)
IMG = {'.png', '.jpg', '.jpeg', '.tif', '.tiff', '.bmp'}
imgs = {p.stem: p for p in img_dir.rglob('*') if p.suffix.lower() in IMG}
txts = {p.stem: p for p in txt_dir.rglob('*.txt')}


def read(p):
    for enc in ('windows-1256', 'utf-8'):
        try:
            return ' '.join(l.strip() for l in p.read_text(encoding=enc).splitlines() if l.strip())
        except UnicodeDecodeError:
            continue
    return ''


both = sorted(set(imgs) & set(txts))
print(f'images {len(imgs)}, texts {len(txts)}, paired {len(both)}; example stems: {both[:3]}')
pairs = [(s, read(txts[s])) for s in both]
pairs = [(s, t) for s, t in pairs if len(t.split()) >= 25]   # a whole paragraph, long enough to mark as an answer
random.Random(20261219).shuffle(pairs)
sample = [{'id': s, 'image': str(imgs[s]), 'text': t} for s, t in pairs[skip:skip + n]]
words = sorted(len(x['text'].split()) for x in sample)
print(f'paragraphs with >= 25 words: {len(pairs)}; sample {len(sample)}; words median {words[len(words)//2] if words else 0}, max {words[-1] if words else 0}')
json.dump(sample, open(out, 'w'), ensure_ascii=False)
