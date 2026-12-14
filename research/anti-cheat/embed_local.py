# Embeds the texts listed by dump_texts.ts with the candidate encoders, on CPU, the same way the live service does
# (deploy/modal/anticheat-embed/app.py shares embed_core.py with this script). Results are cached per model by the text's sha1,
# so a later run (new synthetic copies) only embeds what is new.
# Usage: python3 embed_local.py <texts.json> <cache dir> <model> [docs|sents|both]
#   model: minilm  sentence-transformers/paraphrase-multilingual-MiniLM-L12-v2 (paraphrase-trained, 118M)
#          e5s     intfloat/multilingual-e5-small (118M)
#          e5b     intfloat/multilingual-e5-base (278M)
#          e5l     intfloat/multilingual-e5-large (560M)
#          bgem3   BAAI/bge-m3 (568M, CLS pooling)
#          arast   Omartificial-Intelligence-Space/Arabic-Triplet-Matryoshka-V2 (Arabic only, 135M)
#          <model>-norm  the same model on Arabic-normalised text
#          mishkat Mishkat's own encoders: CAMeL-Lab/bert-base-arabic-camelbert-msa (Arabic), microsoft/deberta-v3-base (English)
import json, os, sys, time, hashlib
import numpy as np
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from embed_core import Embedder, is_arabic

texts_f, cache_dir, model = sys.argv[1], sys.argv[2], sys.argv[3]
which = sys.argv[4] if len(sys.argv) > 4 else 'both'
data = json.load(open(texts_f))
os.makedirs(cache_dir, exist_ok=True)
h = lambda t: hashlib.sha1(t.encode('utf-8')).hexdigest()

def run(kind, texts, maxlen):
    path = f'{cache_dir}/{model}-{kind}.npz'
    cache = dict(np.load(path)) if os.path.exists(path) else {}
    todo = [t for t in dict.fromkeys(texts) if h(t) not in cache]
    print(f'{model} {kind}: {len(texts)} texts, {len(todo)} to embed', flush=True)
    if not todo: return
    groups = {'': todo} if not model.startswith('mishkat') else {'ar': [t for t in todo if is_arabic(t)], 'en': [t for t in todo if not is_arabic(t)]}
    for lang, ts in groups.items():
        if not ts: continue
        emb = Embedder(model, lang or None, maxlen)
        t0 = time.time()
        for i in range(0, len(ts), 512):
            vecs = emb.embed(ts[i:i + 512])
            for t, v in zip(ts[i:i + 512], vecs): cache[h(t)] = v.astype(np.float16)
            print(f'  {lang or "all"} {i + len(ts[i:i + 512])}/{len(ts)} {time.time() - t0:.0f}s', flush=True)
            if (i // 512) % 10 == 9: np.savez(path, **cache)
    np.savez(path, **cache)

if which in ('docs', 'both'): run('docs', data['docs'], 256)
if which in ('sents', 'both'): run('sents', data['sents'], 128)
