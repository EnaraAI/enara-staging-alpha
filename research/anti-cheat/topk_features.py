# How many copies score above the k-th highest innocent pair (k = 1, 4, 11), per language and length band, for score formulas
# such as "excess+margin+0.25*rareExcess". Optional: only innocent pairs from some sources (e.g. msim,laila: classes believed free of
# real copying) and only copies from some sources. Used for the encoder and feature comparison in docs/lms/ANTI_CHEAT_ACCURACY.md.
# Usage: python3 topk_features.py <pairs.json> <formula,formula,...> [innocent sources] [copy sources]
import json, sys
import numpy as np
d=json.load(open(sys.argv[1])); C=d['columns']; LV=len(C)
ix={c:i for i,c in enumerate(C)}
names=sys.argv[2].split(',')
srcs=sys.argv[3].split(",") if len(sys.argv)>3 and sys.argv[3] else None
psrcs=sys.argv[4].split(",") if len(sys.argv)>4 else srcs
def f(r,name):
  return sum(float(w)*r[ix[c]] for w,c in (t.split('*') if '*' in t else ('1',t) for t in name.split('+')))
real=lambda r: r[6]>=0.9 and r[7]>=12 and not r[0].startswith('msim')
for lang in ['ar','en']:
 for band in [(15,40),(40,10**6)]:
  I=[r for r in d['innocent'] if r[1]==lang and band[0]<=r[7]<band[1] and not real(r) and (not srcs or r[0].split(':')[0] in srcs)]
  P=[r for r in d['positives'] if r[1]==lang and band[0]<=r[7]<band[1] and (not psrcs or r[0].split(':')[0] in psrcs)]
  if not I or not P: continue
  print(lang,band,'innocent',len(I),'copies',len(P))
  for name in names:
    si=np.array([f(r,name) for r in I])
    out=[]
    for k in [0,3,10]:
      t=np.sort(si)[-1-k] if len(si)>k else -9
      det={lv: np.mean([f(r,name)>t for r in P if r[LV]==lv]) for lv in ['light','paraphrase','heavy','blend']}
      out.append('top%d: '%(k+1)+' '.join('%.0f'%(b*100) for a,b in det.items()))
    print('  %-34s'%name+' | '.join(out))
