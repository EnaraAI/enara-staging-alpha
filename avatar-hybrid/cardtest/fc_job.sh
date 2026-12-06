#!/bin/bash
# full-stack card test job step: fc_job.sh deploy | level <n> | stop   (test app enara-fullstack-card only)
set -o pipefail
cd "$(dirname "$0")/../.."
pip install -q modal numpy==2.2.6
J=avatar-hybrid/run.json
eval "$(jq -r '.fullcard.env // {} | to_entries[] | "export \(.key)=\(.value | tostring | @sh)"' $J)"
export AV_APP_NAME=enara-fullstack-card AV_BODY=1 AV_LOAD=1
export AV_LOGO_ALPHA=$(jq -r '.live.logo_alpha // "0.55"' $J) AV_LOGO_HEIGHT_1080=$(jq -r '.live.logo_height_1080 // "75"' $J) AV_LOGO_POS=$(jq -r '.live.logo_pos // "top-right"' $J) AV_LOGO_MARGIN_1080=$(jq -r '.live.logo_margin_1080 // "16"' $J) AV_DELAY_S=$(jq -r '.livebody.delay_s // .live.delay_s // "0.35"' $J)
F='token|secret|password|libwebrtc'
mkdir -p out
case "$1" in
  deploy) modal deploy avatar-hybrid/modal_live.py 2>&1 | grep --line-buffered -viE "$F" | grep -vE "Created (web )?function|Created Function|Created objects" ;;
  level) BUD=$(git fetch -q origin claude/lms-fullstack-card 2>/dev/null && git show FETCH_HEAD:avatar-hybrid/run.json | jq -r '.fullcard.budget_usd // empty')  # the budget as it is NOW on the branch
        [ -n "$BUD" ] || BUD=$(jq -r '.fullcard.budget_usd // 2.0' $J)
        SP=$(git show FETCH_HEAD:avatar-hybrid/run.json 2>/dev/null | jq -r '.fullcard.spent_before_usd // empty'); [ -n "$SP" ] || SP=$(jq -r '.fullcard.spent_before_usd // 0' $J); BUD=$(python3 -c "print(round($BUD - $SP, 2))")  # total budget minus earlier starts
        echo "budget for this card: $BUD (total minus $SP spent before this start)"
        N=$( (git show FETCH_HEAD:avatar-hybrid/run.json 2>/dev/null || cat $J) | jq -r --arg k "$2" '.fullcard.level_map[$k] // $k'); [ "$N" = skip ] && { echo "level $2 not in this run"; exit 0; }; echo "level job $2 runs $N students"
        python3 avatar-hybrid/cardtest/fc_level.py "$N" "$(jq -r '.fullcard.secs // 180' $J)" "$BUD" "$(jq -r '.fullcard.rate_usd_h // 5.37' $J)" out $([ "$2" = 2 ] && jq -r '.fullcard.env.AV_LOAD_GPU' $J || echo later) "$(jq -r '.fullcard.engine_rate_usd_h // 7.5' $J)" 2>&1 | grep --line-buffered -viE "$F" ;;
  logs) echo "=== tutor-gemma (read only: which attention backend / kernels it uses)"
        timeout 50 modal app logs tutor-gemma --timestamps 2>&1 | grep -viE "$F" | grep -iE "backend|flashinfer|attention|kernel|compil|cuda|torch|version|error|machete|marlin|quantiz|memory|KV cache|graph" | head -60 || true
        timeout 60 modal app logs enara-fullstack-card --timestamps 2>&1 | grep -viE "$F" | grep -iE "LLM_|VOX|error|Error|exception|Traceback|raise|CUDA|memory|failed" | tail -150 || true
        modal volume ls avatar-hybrid-work fullcard/logs 2>&1 | tail -10
        for f in llm.log vox.log; do echo "=== $f"; modal volume get avatar-hybrid-work fullcard/logs/$f /tmp/$f --force >/dev/null 2>&1 && grep -iE "error|exception|raise|memory|cuda|fail" /tmp/$f | grep -viE "$F" | tail -60; done ;;
  stop) timeout 40 modal app logs enara-fullstack-card 2>&1 | grep -viE "$F" | grep -E "LLM_|VOX|FC_|Error" | tail -40 || true
        modal app stop -y enara-fullstack-card 2>&1 | grep -viE "$F" || true
        sleep 5; modal app list 2>/dev/null | grep -i fullstack || echo "no enara-fullstack-card app listed"
        modal container list 2>/dev/null | grep -i fullstack || echo "no enara-fullstack-card container running"
        modal billing report --for today --resolution h --show-resources --json > out/bill.json 2>/dev/null || modal billing report --for today --json > out/bill.json 2>/dev/null || true
        python3 - <<'PY'
import json
try:
    d = json.load(open("out/bill.json"))
except Exception as e:
    print("no bill json", type(e).__name__); raise SystemExit
rows = d if isinstance(d, list) else d.get("data", d.get("rows", []))
tot = 0.0
for r in rows:
    if "fullstack" in json.dumps(r):
        tot += float(r.get("cost") or 0)
        print("BILL", {k: v for k, v in r.items() if k in ("interval_start", "description", "object_name", "resource", "resource_type", "cost")})
print("BILL_TOTAL enara-fullstack-card today $%.3f" % tot)
PY
        ;;
esac
