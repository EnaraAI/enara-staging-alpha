# Stage-1 pipeline and gate. Every setting is fitted on calibration data (LAILA outside its test, >= 200 words, and corrupted essays);
# QAES is only scored. Long-essay path = Arabic essays of >= 200 words (fixed before any result); shorter essays and short answers keep
# r3's own level (the live path), so the short-answer check is r3's live path re-measured.
# Steps on the long path, each adding to the one before:
#   r3_raw    r3's chosen level (argmax), as served
#   r3_E      expected score sum_k k*p_k from r3's per-level probabilities; cut points tuned on calibration (max QWK)
#   r3_cal    + temperature scaling per trait (min log loss on calibration); cut points re-tuned on the calibrated expected score
#   r3_chk    + checks (copy or off-topic -> task completion 0; much shorter than required -> task completion and organisation <= 1)
#   blend     + CPU blend: w * r3_cal score + (1 - w) * CPU score, w per trait and cut points tuned on calibration (max QWK); then checks
#   cpu_chk   the CPU model alone + checks (shown for reference)
# Confidence = the model's probability of the level it gives (r3: calibrated probabilities; CPU and blend: ordinal normal model with
# the spread tuned on calibration; a check-forced 0 gets the check's precision on calibration). Low confidence -> send to the teacher.
# Usage: python pipeline_eval.py FEATURES.jsonl CPU_DIR CORRUPTED.json OUT.json [R3_PROBS.jsonl] [--final]   (--final: also the locked rest)
import json, os, re, sys, collections
import numpy as np
from scipy.stats import norm as N
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import common as C
import features as F

args = [a for a in sys.argv[1:] if not a.startswith('--')]; FINAL = '--final' in sys.argv
feat_path, cpu_dir, corr_path, out_path = args[:4]; r3_path = args[4] if len(args) > 4 else None
FE = {json.loads(l)['id']: json.loads(l)['feat'] for l in open(feat_path)}
S = json.load(open(os.path.join(cpu_dir, 'cpu_settings.json'))); CPU = json.load(open(os.path.join(cpu_dir, 'cpu_scores.json')))
CK = S['checks']
laila = C.load_laila(); qaes = C.load_qaes(); corr = {c['id']: c for c in json.load(open(corr_path))}
LONG = 200

# ---------- r3 probabilities ----------
R3 = {}
if r3_path and os.path.exists(r3_path):
    for l in open(r3_path):
        d = json.loads(l)
        for c in d['criteria']:   # JSON wrapper unreadable but the level digit was generated: the digit is greedy = argmax of its probabilities
            if c['level_index'] is None and c.get('probs'): c['level_index'] = int(np.argmax(c['probs'])); c['unreadable'] = True
        R3[d['id']] = d
else:   # no GPU job yet: r3_raw for the quick-test 50 from the live run (levels and live confidence only)
    live = json.load(open(os.path.join(C.DATA, 'r3_live_qaes50.json')))
    for x in live['results']:
        if x.get('status') == 'ok':
            R3[f"qaes_tr50:{x['id']}"] = {'criteria': [{'id': c['id'], 'level_index': c['level'], 'probs': None, 'confidence': c['confidence']} for c in x['criteria']], 'live': True}


def r3_of(key, t):
    d = R3.get(key)
    if not d: return None
    return next((c for c in d['criteria'] if c['id'] == t), None)


# ---------- near-duplicate (copy) index: LAILA essays + every submission in the same batch ----------
def g8(text): w = F.words(F.norm(text)); return {tuple(w[i:i + 8]) for i in range(max(0, len(w) - 7))}
LAILA8 = {r['id']: g8(r['text']) for r in laila}


def near_dup(key_id, text, batch):
    a = g8(text)
    if not a: return 0.0
    best = 0.0
    for oid, b in list(batch.items()) + [(k, v) for k, v in LAILA8.items() if k != key_id]:
        if oid == key_id or not b: continue
        best = max(best, len(a & b) / len(a))
    return best


CHECKS_V2 = os.environ.get('LE_CHECKS_V2')   # path to checks_v2.json: off-topic v2 (paragraph margin) and copy v2 (phrase markers) replace v1
V2 = json.load(open(CHECKS_V2)) if CHECKS_V2 else None


def checks(fk, r, batch):
    f = FE[fk]
    dup = near_dup(r['id'], r['text'], batch)
    if V2:
        g = V2['flags'][fk]; off = g['offtopic_v2']
        copy = f['prompt_copy_5g'] >= CK['copy']['tau_prompt_5g'] or g['web_v2'] >= V2['copy_v2']['min_markers'] or dup >= CK['copy']['near_dup_8g']
    else:
        off = f['sim_margin'] is not None and f['sim_margin'] < CK['offtopic']['tau_margin']
        copy = f['prompt_copy_5g'] >= CK['copy']['tau_prompt_5g'] or f['web_markers'] >= CK['copy']['web_markers_min'] or dup >= CK['copy']['near_dup_8g']
    req = F.required_words(r['prompt']); ratio = len(F.words(r['text'])) / req if req else None
    short = {t: bool(ratio is not None and rh is not None and ratio < rh) for t, rh in CK['length']['rho'].items()}
    return {'offtopic': bool(off), 'copy': bool(copy), 'short': short, 'len_ratio': ratio, 'near_dup': round(dup, 3), 'web_markers': f['web_markers'],
            'prompt_copy_5g': round(f['prompt_copy_5g'], 3), 'sim_margin': f['sim_margin']}


def apply_checks(lv, conf, ch, prec):
    lv = dict(lv); conf = dict(conf)
    if ch['copy'] or ch['offtopic']: lv['task_completion'] = 0; conf['task_completion'] = prec
    for t, sh in ch['short'].items():
        if sh and lv[t] > 1: lv[t] = 1
    return lv, conf


# ---------- calibration fits (r3 parts need the GPU job) ----------
calib = [r for r in laila if not r['heldout'] and len(r['text'].split()) >= LONG]
temp = lambda p, T: (lambda q: q / q.sum(-1, keepdims=True))(np.power(np.clip(np.asarray(p, float), 1e-9, 1), 1.0 / T))
fit = {'r3': {}, 'blend': {}}
have_r3_calib = any(k.startswith('calib:') and R3[k]['criteria'][0].get('probs') is not None for k in R3)
cal_rows = [r for r in calib if f"calib:{r['id']}" in R3] if have_r3_calib else []
for t in C.TRAITS:
    if not cal_rows: break
    P, Y, CPUs, ok = [], [], [], []
    for r in cal_rows:
        c = r3_of(f"calib:{r['id']}", t)
        if c is None or c['probs'] is None or f"calib:{r['id']}" not in CPU: continue
        P.append(c['probs']); Y.append(r['y'][t]); CPUs.append(CPU[f"calib:{r['id']}"][t])
    P = np.array(P); Y = np.array(Y); CPUs = np.clip(np.array(CPUs), 0, 2)
    E = P @ np.arange(3); cutE, qE = C.tune_cuts(E, Y)
    Ts = np.round(np.exp(np.linspace(np.log(0.25), np.log(20), 120)), 4)
    T = float(min(Ts, key=lambda T: -np.mean(np.log(temp(P, T)[np.arange(len(Y)), Y]))))
    Pc = temp(P, T); Ec = Pc @ np.arange(3); cutC, qC = C.tune_cuts(Ec, Y)
    best = None
    for w in np.round(np.arange(0, 1.01, 0.1), 2):
        sc = w * Ec + (1 - w) * CPUs; cu, q = C.tune_cuts(sc, Y, grid=np.round(np.arange(0.05, 2.0, 0.05), 3))
        if best is None or q > best[1] + 1e-9: best = (float(w), q, cu)
    w = best[0]; sc = w * Ec + (1 - w) * CPUs; cuB, qB = C.tune_cuts(sc, Y)
    fit['r3'][t] = {'n': int(len(Y)), 'cuts_E': cutE, 'qwk_E_calib': qE, 'T': T, 'cuts_cal': cutC, 'qwk_cal_calib': qC, 'raw_qwk_calib': C.qwk(Y, P.argmax(1))}
    fit['blend'][t] = {'w': w, 'cuts': cuB, 'qwk_calib': qB, 'scores': (sc, Y)}


def ordp(s, cuts, sig):
    s = np.clip(np.asarray(s, float), 0, 2); a = N.cdf((cuts[0] - s) / sig); b = N.cdf((cuts[1] - s) / sig)
    return np.clip(np.stack([a, b - a, 1 - b], -1), 1e-6, 1)


for t, b in fit['blend'].items():
    sc, Y = b.pop('scores')
    b['sigma'] = float(min(np.arange(0.05, 1.01, 0.01), key=lambda sg: -np.mean(np.log(ordp(sc, b['cuts'], sg)[np.arange(len(Y)), Y]))))

# check precision on calibration (the confidence a forced 0 carries): share of flagged calibration+corrupted essays whose task is 0
flag_keys = [(f"calib:{r['id']}", r) for r in calib] + [(f"corrupt:{c['id']}", c) for c in corr.values() if f"corrupt:{c['id']}" in FE]
fl = [r['y']['task_completion'] == 0 for k, r in flag_keys if k in FE and ((FE[k]['sim_margin'] is not None and FE[k]['sim_margin'] < CK['offtopic']['tau_margin'])
                                                                           or FE[k]['prompt_copy_5g'] >= CK['copy']['tau_prompt_5g'] or FE[k]['web_markers'] >= 2)]
CHECK_PREC = float(np.mean(fl)) if fl else 0.9


# ---------- score one evaluation set ----------
def score_set(rows, prefix, r3prefix, batch):
    out = []
    for r in rows:
        fk = f'{prefix}:{r["id"]}'; long_ = len(r['text'].split()) >= LONG
        ch = checks(fk, r, batch) if fk in FE else None
        rec = {'id': r['id'], 'words': len(r['text'].split()), 'long': long_, 'human': r['y'], 'checks': ch, 'steps': {}}
        # r3_raw
        raw = {t: r3_of(f'{r3prefix}:{r["id"]}', t) for t in C.TRAITS}
        if all(v is not None and v.get('level_index') is not None for v in raw.values()):
            lv = {t: int(raw[t]['level_index']) for t in C.TRAITS}
            cf = {t: (raw[t]['probs'][lv[t]] if raw[t].get('probs') else raw[t]['confidence']) for t in C.TRAITS}
            rec['steps']['r3_raw'] = (lv, cf)
            if long_ and fit['r3'] and all(raw[t].get('probs') for t in C.TRAITS):
                P = {t: np.array(raw[t]['probs']) for t in C.TRAITS}
                E = {t: float(P[t] @ np.arange(3)) for t in C.TRAITS}
                lvE = {t: int(C.levels_from_score([E[t]], fit['r3'][t]['cuts_E'])[0]) for t in C.TRAITS}
                rec['steps']['r3_E'] = (lvE, {t: float(P[t][lvE[t]]) for t in C.TRAITS})
                Pc = {t: temp(P[t][None], fit['r3'][t]['T'])[0] for t in C.TRAITS}
                Ec = {t: float(Pc[t] @ np.arange(3)) for t in C.TRAITS}
                lvC = {t: int(C.levels_from_score([Ec[t]], fit['r3'][t]['cuts_cal'])[0]) for t in C.TRAITS}
                cfC = {t: float(Pc[t][lvC[t]]) for t in C.TRAITS}
                rec['steps']['r3_cal'] = (lvC, cfC)
                rec['steps']['r3_chk'] = apply_checks(lvC, cfC, ch, CHECK_PREC) if ch else (lvC, cfC)
                if fk in CPU:
                    sc = {t: fit['blend'][t]['w'] * Ec[t] + (1 - fit['blend'][t]['w']) * float(np.clip(CPU[fk][t], 0, 2)) for t in C.TRAITS}
                    lvB = {t: int(C.levels_from_score([sc[t]], fit['blend'][t]['cuts'])[0]) for t in C.TRAITS}
                    cfB = {t: float(ordp([sc[t]], fit['blend'][t]['cuts'], fit['blend'][t]['sigma'])[0][lvB[t]]) for t in C.TRAITS}
                    rec['steps']['blend'] = apply_checks(lvB, cfB, ch, CHECK_PREC) if ch else (lvB, cfB)
            elif not long_:
                for st in ('r3_E', 'r3_cal', 'r3_chk', 'blend'): rec['steps'][st] = (lv, cf)   # short essays keep r3's own level
        if fk in CPU and long_:
            lvP = {t: int(C.levels_from_score([np.clip(CPU[fk][t], 0, 2)], S['traits'][t]['cuts'])[0]) for t in C.TRAITS}
            cfP = {t: float(ordp([CPU[fk][t]], S['traits'][t]['cuts'], S['traits'][t]['sigma'])[0][lvP[t]]) for t in C.TRAITS}
            rec['steps']['cpu_chk'] = apply_checks(lvP, cfP, ch, CHECK_PREC) if ch else (lvP, cfP)
        elif not long_ and 'r3_raw' in rec['steps']:
            rec['steps']['cpu_chk'] = rec['steps']['r3_raw']
        out.append(rec)
    return out


def metrics(recs, step, human_pairs=None):
    rs = [x for x in recs if step in x['steps']]
    if not rs: return None
    n = len(rs); m = {'n': n, 'traits': {}}
    allc, allok = [], []
    for t in C.TRAITS:
        h = np.array([x['human'][t] for x in rs]); p = np.array([x['steps'][step][0][t] for x in rs]); cf = np.array([x['steps'][step][1][t] for x in rs], float)
        dist_p = [int((p == k).sum()) for k in range(3)]; dist_h = [int((h == k).sum()) for k in range(3)]
        m['traits'][t] = {'qwk': C.qwk(h, p), 'qwk_ci': C.boot_ci(lambda i: C.qwk(h[i], p[i]), n), 'exact': float((h == p).mean()),
                          'dist_pred': dist_p, 'dist_human': dist_h, 'max_share_pred': max(dist_p) / n, 'max_share_human': max(dist_h) / n,
                          'max_share_ci': C.boot_ci(lambda i: max(np.bincount(p[i], minlength=3)) / len(i), n),
                          'ece': C.ece(cf, p == h)}
        allc += list(cf); allok += list(p == h)
    allc = np.array(allc); allok = np.array(allok, float)
    m['ece_pooled'] = C.ece(allc, allok)
    k = len(C.TRAITS); A = allc.reshape(k, n); B = allok.reshape(k, n)   # trait-major
    m['ece_pooled_ci'] = C.boot_ci(lambda i: C.ece(A[:, i].ravel(), B[:, i].ravel()), n)
    return m


def humans(rows):
    out = {}
    for t in C.TRAITS:
        a = np.array([r['h2'][t][0] for r in rows]); b = np.array([r['h2'][t][1] for r in rows])
        out[t] = {'qwk_r1_r2': C.qwk(a, b), 'ci': C.boot_ci(lambda i: C.qwk(a[i], b[i]), len(a))}
    return out


res = {'settings': {'long_words': LONG, 'r3': fit['r3'], 'blend': fit['blend'], 'checks': CK, 'check_precision': CHECK_PREC,
                    'cpu': {t: {k: S['traits'][t][k] for k in ('cuts', 'sigma', 'oof_qwk_real')} for t in C.TRAITS}}, 'sets': {}}
q50 = [q for q in qaes if q['in50']]; qrest = [q for q in qaes if not q['in50']]
batch_q = {q['id']: g8(q['text']) for q in qaes}   # the QAES submissions themselves (same assignment) for the near-duplicate check
r3q = 'qaes' if any(k.startswith('qaes:') for k in R3) else 'qaes_tr50'
sets = {'qaes50': (q50, 'qaes', r3q), 'laila_test': ([r for r in laila if r['heldout']], 'laila_test', 'laila_test')}
if FINAL: sets['qaes_rest'] = (qrest, 'qaes', 'qaes')
for name, (rows, pre, r3pre) in sets.items():
    batch = batch_q if pre == 'qaes' else {r['id']: LAILA8[r['id']] for r in rows}
    recs = score_set(rows, pre, r3pre, batch)
    steps = ['r3_raw', 'r3_E', 'r3_cal', 'r3_chk', 'blend', 'cpu_chk']
    res['sets'][name] = {'humans': humans(rows), 'steps': {s: metrics(recs, s) for s in steps},
                         'records': [{'id': x['id'], 'words': x['words'], 'human': x['human'], 'checks': x['checks'],
                                      'steps': {s: {'levels': v[0], 'conf': {t: round(c, 3) for t, c in v[1].items()}} for s, v in x['steps'].items()}} for x in recs]}
# reproduction check: the job's argmax on the quick-test 50 with the translated task vs the live run's levels
if any(k.startswith('qaes_tr50:') and not R3[k].get('live') for k in R3):
    live = {x['id']: x for x in json.load(open(os.path.join(C.DATA, 'r3_live_qaes50.json')))['results'] if x.get('status') == 'ok'}
    same = tot = 0
    for i, x in live.items():
        d = R3.get(f'qaes_tr50:{i}')
        if not d: continue
        for c in x['criteria']:
            j = next(cc for cc in d['criteria'] if cc['id'] == c['id']); tot += 1; same += int(j['level'] == c['level'])
    res['reproduction_live_vs_job'] = {'same_levels': same, 'total': tot}
# short answers (Egyptian exams, live run 2's 50): r3's own path, unchanged by stage 1; mark /5 = 5 * sum(levels) / sum(max), both sides
# rounded half up to whole marks, QWK on 6 levels (REPORT2's method; answers with an unreadable criterion are left out, as there)
ex_rows = [k for k in R3 if k.startswith('exams:')]
if ex_rows and os.path.exists(os.path.join(C.DATA, 'exams.csv')):
    rows = C.read_csv(os.path.join(C.DATA, 'exams.csv')); hu, mk = [], []
    rh = lambda v: int(np.floor(v + 0.5))
    for k in ex_rows:
        crit = R3[k]['criteria']
        if any(c['level_index'] is None for c in crit): continue
        tot = sum(c['level_index'] for c in crit); mx = sum(2 if c['id'] == 'accuracy_vs_source' else 1 for c in crit)
        mk.append(rh(5 * tot / mx)); hu.append(rh(float(rows[int(k.split(':')[1]) - 2]['degree'])))
    hu, mk = np.array(hu), np.array(mk)
    res['exams'] = {'n': int(len(hu)), 'qwk': C.qwk(hu, mk, 6), 'qwk_ci': C.boot_ci(lambda i: C.qwk(hu[i], mk[i], 6), len(hu)), 'exact': float((hu == mk).mean()), 'live_run_qwk': 0.75}
json.dump(res, open(out_path, 'w'), indent=1, default=float)
for name, s in res['sets'].items():
    print(f'== {name}')
    for st, m in s['steps'].items():
        if not m: print(f'  {st:8s} (not available)'); continue
        print(f"  {st:8s} n={m['n']} " + ' '.join(f"{t[:5]} {m['traits'][t]['qwk']:+.2f}" for t in C.TRAITS) + f"  ECE {m['ece_pooled']:.3f}")
    print('  humans  ' + ' '.join(f"{t[:5]} {s['humans'][t]['qwk_r1_r2']:+.2f}" for t in C.TRAITS))
