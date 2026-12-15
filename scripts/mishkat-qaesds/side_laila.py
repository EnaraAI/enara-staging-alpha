# Side check (PLAN_QAES_DS.md): the frozen QAES fix applied to LAILA-200 essays of 250+ words (the long-essay path), the rest keep r3's
# top level. r3 probabilities from stage-1 job 3 (group laila_test). Usage: LE_DATA=<data> python side_laila.py r3_probs.jsonl frozen_fix.json
import json, os, sys
import numpy as np
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, os.path.join(os.path.dirname(os.path.abspath(__file__)), '..', 'mishkat-longessay'))
import common as C, calib as K, dev

L = [e for e in C.load_laila() if e['heldout']]
R = dev.r3_probs(sys.argv[1], 'laila_test', {e['id'] for e in L})
L = [e for e in L if e['id'] in R]
FIX = json.load(open(sys.argv[2]))['traits']
P = np.array([[R[e['id']][t]['p'] for t in K.TRAITS] for e in L], float); w = np.array([dev.words(e['text']) for e in L], float)
long_ = w >= 250
print('LAILA-200 scored', len(L), 'of which 250+ words', int(long_.sum()))
for ti, t in enumerate(K.TRAITS):
    y = np.array([e['y'][t] for e in L]); raw = P[:, ti].argmax(1); fx = np.where(long_, K.apply(FIX[t], P, w, ti), raw)
    q = lambda a, b: float(K.qwk_many(a, b[None])[0])
    print(f'{t:17s} all200 raw={q(y, raw):.3f} with-fix={q(y, fx):.3f} diff={q(y, fx) - q(y, raw):+.3f} | 250+ raw={q(y[long_], raw[long_]):.3f} fix={q(y[long_], fx[long_]):.3f} '
          f'changed={int((fx != raw).sum())}')
