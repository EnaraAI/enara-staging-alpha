#!/usr/bin/env bash
# Deploy guard for the live app "avatar-live": the commit of its newest deploy must be an ancestor of (or equal to) the
# commit being deployed, so a deploy never rolls back someone else's live work. Needs a full git history checkout.
# Exit 0 = safe to deploy; anything else = refuse. Prints commits and versions only.
set -u
modal app history avatar-live --json > /tmp/hist.json 2>/tmp/hist.err || { echo "GUARD: no app history"; exit 3; }
dep=$(python3 - <<'PY'
import json, re
rows = json.load(open("/tmp/hist.json"))
rows = rows if isinstance(rows, list) else rows.get("data", [])
def ver(r):
    v = next((r[k] for k in r if "version" in k.lower()), "0")
    return int(re.sub(r"\D", "", str(v)) or 0)
rows.sort(key=ver, reverse=True)
for r in rows[:1]:
    c = next((str(r[k]) for k in r if "commit" in k.lower()), "")
    m = re.search(r"[0-9a-f]{7,40}", c)
    print(f"{ver(r)} {m.group(0) if m else '-'} {'dirty' if '+' in c else 'clean'}")
PY
)
echo "GUARD: newest avatar-live deploy (version commit state): ${dep:-none}"
set -- $dep
c=${2:--}
[ "$c" = "-" ] && { echo "GUARD: deployed commit unknown -> refuse"; exit 4; }
git cat-file -e "$c^{commit}" 2>/dev/null || git fetch -q origin "$c" 2>/dev/null || true
if git merge-base --is-ancestor "$c" HEAD 2>/dev/null; then
  echo "GUARD: deployed $c is an ancestor of $(git rev-parse --short HEAD) -> ok"
else
  echo "GUARD: deployed $c is NOT an ancestor of $(git rev-parse --short HEAD) -> refuse"; exit 5
fi
