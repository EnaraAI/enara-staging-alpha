# Vectors for the semantic_similarity unit tests (backend/test/fixtures/similarityClass.*.json) and the reference the live embedding
# service is checked against (deploy/modal/anticheat-embed/check_live.ts): multilingual-e5-small at the service's pinned revision,
# through embed_core.py, the same math as the accuracy test and the service. Rounded to 6 decimals.
#   python3 make_sim_fixture.py <texts.json> <vectors.json>
import json
import sys

from embed_core import Embedder, E5S_REVISION

src, out = sys.argv[1], sys.argv[2]
d = json.load(open(src, encoding='utf-8'))
texts = {}
for lang in ('en', 'ar'):
    c = d[lang]
    for sid, t in c['answers'].items():
        texts[f'{lang}:{sid}'] = t
keys = list(texts)
emb = Embedder('e5s', revision=E5S_REVISION).embed([texts[k] for k in keys])
json.dump({'model': 'intfloat/multilingual-e5-small', 'revision': E5S_REVISION, 'dim': int(emb.shape[1]),
           'vectors': {k: [round(float(x), 6) for x in v] for k, v in zip(keys, emb)}}, open(out, 'w'), separators=(',', ':'))
print('wrote', out, len(keys), emb.shape)
