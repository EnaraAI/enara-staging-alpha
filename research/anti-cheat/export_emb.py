# Writes one model's cached embeddings as a flat float32 file plus an index of sha1(text), for the TypeScript evaluation.
# Usage: python3 export_emb.py <cache dir> <model> <kind docs|sents> <out prefix>
import json, sys
import numpy as np
cache_dir, model, kind, out = sys.argv[1:5]
c = np.load(f'{cache_dir}/{model}-{kind}.npz')
keys = list(c.keys())
M = np.stack([c[k].astype(np.float32) for k in keys])
M /= np.linalg.norm(M, axis=1, keepdims=True).clip(1e-9)
M.astype('<f4').tofile(f'{out}.f32')
json.dump({'dim': int(M.shape[1]), 'keys': keys}, open(f'{out}.json', 'w'))
print(model, kind, M.shape)
