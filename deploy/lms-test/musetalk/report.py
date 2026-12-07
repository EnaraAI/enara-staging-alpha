# The lesson proof's model report: for each tutor turn (from lesson.json), the requests our Gemma app and the DeepSeek
# fallback app logged in that turn's window (markers from modelwatch.py), and so which model most likely drew the board.
# Usage: python report.py <lesson out dir> <gemma markers> <deepseek markers>
import json, os, sys

out, gm, dm = sys.argv[1], sys.argv[2], sys.argv[3]


def marks(p):
    if not os.path.exists(p):
        return []
    r = []
    for ln in open(p):
        a = ln.split()
        if len(a) == 2 and a[0].isdigit():
            r.append((int(a[0]), a[1]))
    return r


G, D = marks(gm), marks(dm)
for k in sorted(os.listdir(out)):
    f = os.path.join(out, k, 'lesson.json')
    if not os.path.exists(f):
        continue
    L = json.load(open(f))
    reqs = [x['epoch'] for x in L.get('turns', []) if x.get('kind') == 'tutor_turn_request']
    rows = []
    for i, t0 in enumerate(reqs):
        t1 = reqs[i + 1] if i + 1 < len(reqs) else t0 + 60000
        g = [m for t, m in G if t0 - 1000 <= t < t1]
        d = [m for t, m in D if t0 - 1000 <= t < t1]
        bat = L.get('board_after_turn') or []
        b = bat[i] if i < len(bat) else {}
        drew = b.get('board_page_ms') is not None or b.get('first_item_ms') is not None
        who = ('gemma' if 'BOARD' in g else 'deepseek' if 'BOARD' in d else
               ('gemma (2+ requests)' if len(g) >= 2 else 'deepseek (fallback)' if d else 'not seen in either log')) if drew else 'no board this turn'
        # the server's own word (the model that answered the drawing request), then the Modal app logs
        rows.append({'turn': i + 1, 'server_model': b.get('model'), 'server_by': (b.get('board_log') or {}).get('by'),
                     'first_item_ms': b.get('first_item_ms'), 'steps': b.get('steps_counted'), 'heard': b.get('heard'),
                     'board_page_ms': b.get('board_page_ms'), 'first_step_shown_ms': b.get('first_step_shown_ms'),
                     'gemma_reqs': len(g), 'gemma_board': g.count('BOARD'), 'deepseek_reqs': len(d), 'deepseek_board': d.count('BOARD'),
                     'board_model': who})
    json.dump(rows, open(os.path.join(out, k, 'board_model.json'), 'w'), indent=1)
    for r in rows:
        print(f"BOARD_MODEL {k} " + json.dumps(r))
print(f"MODEL_LOGS gemma markers {len(G)} (board-shaped {sum(1 for _, m in G if m == 'BOARD')}), "
      f"deepseek markers {len(D)} (board-shaped {sum(1 for _, m in D if m == 'BOARD')})")
