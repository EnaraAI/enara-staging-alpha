# Word counts of the Egyptian short-answer set (Zenodo 18630360) for the rows Mishkat's partial-credit test used. Prints numbers only, never answer text.
import csv, json, sys, statistics as st
rows = json.load(open(sys.argv[2]))
recs = list(csv.DictReader(open(sys.argv[1], encoding='utf-8')))
by = {i + 2: r for i, r in enumerate(recs)}   # same row numbering as cleanRows (record index + 2)
def pct(xs, p):
    xs = sorted(xs); k = (len(xs) - 1) * p; f = int(k); c = min(f + 1, len(xs) - 1); return xs[f] + (xs[c] - xs[f]) * (k - f)
def show(name, texts):
    w = [len(t.split()) for t in texts]
    print(f"{name}: n={len(w)} median={st.median(w)} p90={pct(w,0.9):.1f} max={max(w)} min={min(w)} mean={st.mean(w):.1f}")
for s in ('test', 'tune'):
    show(s + ' answers', [by[r]['StudentAnswer'].strip() for r in rows[s]])
show('test model answers (per row)', [by[r]['TeacherAnswer'].strip() for r in rows['test']])
show('whole dataset answers (non-empty)', [r['StudentAnswer'].strip() for r in recs if (r.get('StudentAnswer') or '').strip()])
