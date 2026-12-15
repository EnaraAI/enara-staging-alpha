# Markdown tables from pipeline_eval.py's output (for the report): QWK per step and trait, the gate, essays 220 and 188.
# Usage: python make_tables.py EVAL.json [SET=qaes50]
import json, sys
import numpy as np
sys.path.insert(0, __import__('os').path.dirname(__import__('os').path.abspath(__file__)))
import common as C

E = json.load(open(sys.argv[1])); name = sys.argv[2] if len(sys.argv) > 2 else 'qaes50'
s = E['sets'][name]; SHORT = {'task_completion': 'Task', 'grammar_accuracy': 'Grammar', 'vocabulary_range': 'Vocabulary', 'organisation': 'Organisation', 'mechanics': 'Mechanics'}
V3B = {'grammar_accuracy': 0.45, 'mechanics': 0.16, 'vocabulary_range': 0.06, 'organisation': 0.33, 'task_completion': 0.09}
LABEL = {'r3_raw': 'r3 raw (argmax)', 'r3_E': '→ expected score', 'r3_cal': '→ + calibration', 'r3_chk': '→ + checks', 'blend': '→ + CPU blend', 'cpu_chk': 'CPU model + checks (alone)'}
print(f'### QWK per trait, {name}\n')
print('| Step | n | ' + ' | '.join(SHORT[t] for t in C.TRAITS) + ' | ECE (pooled) |'); print('|---|---|' + '---|' * 6)
for st, m in s['steps'].items():
    if not m: print(f'| {LABEL[st]} | — | ' + ' | '.join('waiting' for _ in C.TRAITS) + ' | — |'); continue
    print(f"| {LABEL[st]} | {m['n']} | " + ' | '.join(f"{m['traits'][t]['qwk']:.2f} [{m['traits'][t]['qwk_ci'][0]:.2f}, {m['traits'][t]['qwk_ci'][1]:.2f}]" for t in C.TRAITS) + f" | {m['ece_pooled']:.3f} |")
if name == 'qaes50': print('| v3b (bar to beat; today\'s run, n = 49) | 49 | ' + ' | '.join(f'{V3B[t]:.2f}' for t in C.TRAITS) + ' | — |')
print('| Humans: rater 1 vs rater 2 | | ' + ' | '.join(f"{s['humans'][t]['qwk_r1_r2']:.2f} [{s['humans'][t]['ci'][0]:.2f}, {s['humans'][t]['ci'][1]:.2f}]" for t in C.TRAITS) + ' | |')
print('\n### Level shares (pred vs human, levels 0/1/2)\n')
for st, m in s['steps'].items():
    if m: print(f"- {LABEL[st]}: " + '; '.join(f"{SHORT[t]} {m['traits'][t]['dist_pred']} vs {m['traits'][t]['dist_human']} (max {m['traits'][t]['max_share_pred']:.0%} [{m['traits'][t]['max_share_ci'][0]:.0%}, {m['traits'][t]['max_share_ci'][1]:.0%}], ECE {m['traits'][t]['ece']:.2f})" for t in C.TRAITS))
print('\n### Essays 220 and 188\n')
for r in s['records']:
    if r['id'] in ('220', '188'):
        print(f"- {r['id']} ({r['words']} words): human {r['human']}; checks {r['checks']}")
        for st, v in r['steps'].items(): print(f"  - {st}: {v['levels']}")
