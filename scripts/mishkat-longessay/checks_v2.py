# Checks v2 (coordinator request, 4:15 PM Cairo, 15 Dec 2026, after the v1 checks gave 17 false alarms on the QAES 50).
# Re-tuned on calibration data ONLY (LAILA outside its test set + corrupted essays); QAES is only scored. Because the request came after
# the QAES-50 false alarms were seen, the QAES 50 is no longer a clean test of the checks; v1 (fixed before any result) is reported too.
#   Off-topic v2: compare each PARAGRAPH with its own prompt and with every other prompt in the fixed public bank (the 8 LAILA prompts).
#     para_off_share = share of paragraphs (>= 10 words) whose closest prompt is not their own; para_margin_mean = mean over paragraphs of
#     sim(own) - max sim(other). Flag when para_off_share >= tau_share AND para_margin_mean <= tau_mean. Both thresholds are set so that,
#     on EVERY LAILA prompt separately, at most 1% of the on-task calibration essays (task >= 1) are flagged (the worst prompt decides,
#     so prompts with a close sister prompt, like LAILA 3 and 4 = the two QAES prompts, are covered). Among the pairs that pass, the one
#     catching the most wrong-prompt corrupted essays wins.
#   Copy v2: web-page markers counted only as multi-word phrases or URL pieces; single common words ("sources", "the writer", "by", ...)
#     dropped (a principle fixed without looking at which words fired on QAES). Threshold >= 2, false alarms read on calibration.
# Usage: python checks_v2.py MODELS_DIR CORRUPTED.json FEATURES.jsonl OUT_DIR
import json, os, sys
import numpy as np
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import common as C
import features as F

models, corr_path, feat_path, out_dir = sys.argv[1:5]
WEB_V2 = ['اقرا ايضا', 'اقرا المزيد', 'مقالات ذات صله', 'مواضيع ذات صله', 'جدول المحتويات', 'اخر تحديث', 'تاريخ النشر', 'نشر في', 'تم النشر',
          'شارك المقال', 'اضغط هنا', 'تابعونا علي', 'حقوق النشر', 'جميع الحقوق محفوظه', 'مقال ذو صله', 'http', 'www', '.com']
laila = C.load_laila(); qaes = C.load_qaes(); corr = json.load(open(corr_path))
bank = sorted(set(C.laila_prompts().values()))
items = ([('calib', r) for r in laila if not r['heldout'] and len(r['text'].split()) >= 200] + [('laila_test', r) for r in laila if r['heldout']] +
         [('corrupt', c) for c in corr] + [('qaes', q) for q in qaes])
cache_path = os.path.join(out_dir, 'para_sims.jsonl'); os.makedirs(out_dir, exist_ok=True)
done = {}
if os.path.exists(cache_path):
    for l in open(cache_path): d = json.loads(l); done[d['id']] = d
E = F.Embedder(os.path.join(models, 'e5s')); B = E.embed(bank, batch=8); bidx = {p: i for i, p in enumerate(bank)}
with open(cache_path, 'a') as f:
    for g, r in items:
        key = f"{g}:{r['id']}"
        if key in done: continue
        P = [p for p in F.paragraphs(r['text']) if len(p.split()) >= 10] or [r['text']]
        if len(P) == 1 and len(P[0].split()) > 120:   # one long block: windows of about 80 words
            w = P[0].split(); P = [' '.join(w[i:i + 80]) for i in range(0, len(w), 80) if len(w[i:i + 80]) >= 10]
        V = E.embed(P, batch=32); S = V @ B.T; own = bidx[r['prompt']] if r['prompt'] in bidx else None
        if own is None: continue
        oth = np.delete(S, own, axis=1).max(1); m = S[:, own] - oth
        d = {'id': key, 'para_off_share': float((m < 0).mean()), 'para_margin_mean': float(m.mean()), 'para_margin_min': float(m.min()), 'n_para': len(P)}
        f.write(json.dumps(d) + '\n'); done[key] = d
FE = {json.loads(l)['id']: json.loads(l)['feat'] for l in open(feat_path)}
D = done
calib = [r for r in laila if not r['heldout'] and len(r['text'].split()) >= 200]
neg = [(r['prompt_id'], D[f"calib:{r['id']}"]) for r in calib if r['y']['task_completion'] >= 1 and f"calib:{r['id']}" in D]
pos = [D[f"corrupt:{c['id']}"] for c in corr if c['kind'] == 'offtopic_all' and f"corrupt:{c['id']}" in D]
pos_para = [D[f"corrupt:{c['id']}"] for c in corr if c['kind'] == 'offtopic_para' and f"corrupt:{c['id']}" in D]
best = None
for ts in np.round(np.arange(0.0, 1.001, 0.05), 2):
    for tm in np.round(np.arange(-0.10, 0.0501, 0.0025), 4):
        flag = lambda d: d['para_off_share'] >= ts and d['para_margin_mean'] <= tm
        worst = max(np.mean([flag(d) for p, d in neg if p == pid]) for pid in sorted({p for p, _ in neg}))
        if worst > 0.01: continue
        catch = np.mean([flag(d) for d in pos])
        if best is None or catch > best[0] + 1e-9: best = (float(catch), float(ts), float(tm), float(worst))
catch, ts, tm, worst = best
flag = lambda d: d is not None and d['para_off_share'] >= ts and d['para_margin_mean'] <= tm
per_prompt = {int(pid): round(float(np.mean([flag(d) for p, d in neg if p == pid])), 4) for pid in sorted({p for p, _ in neg})}
webc = lambda text: sum(k in F.norm(text).lower() for k in WEB_V2)
web_fa = float(np.mean([webc(r['text']) >= 2 for r in calib]))
res = {'offtopic_v2': {'tau_share': ts, 'tau_mean': tm, 'worst_prompt_false_alarm': worst, 'false_alarm_by_prompt': per_prompt,
                       'catch_offtopic_all': catch, 'catch_offtopic_para': float(np.mean([flag(d) for d in pos_para]))},
       'copy_v2': {'markers': WEB_V2, 'min_markers': 2, 'false_alarm_calib': web_fa,
                   'catch_prompt_copy': float(np.mean([FE[f"corrupt:{c['id']}"]['prompt_copy_5g'] >= 0.1 for c in corr if c['kind'] == 'prompt_copy']))},
       'flags': {}}
for g, r in items:
    key = f"{g}:{r['id']}"
    if g in ('qaes', 'laila_test'):
        res['flags'][key] = {'offtopic_v2': bool(flag(D.get(key))), 'web_v2': webc(r['text']), 'para': D.get(key)}
json.dump(res, open(os.path.join(out_dir, 'checks_v2.json'), 'w'), indent=1)
print(json.dumps({k: v for k, v in res.items() if k != 'flags'}, indent=1))
