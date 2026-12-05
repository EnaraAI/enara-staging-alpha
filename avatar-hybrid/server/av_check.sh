#!/usr/bin/env bash
# Read-only checks + one session test from the owner's server (5 Dec: owner saw no teacher after 40 s). Does NOT restart the
# gateway or touch Caddy / LiveKit / /opt/stack. About 1-2 minutes of one L40S on Modal.
HERE="$(cd "$(dirname "$0")" && pwd)"
echo "== reachability"
for u in https://avatar.84-13-140-120.sslip.io/av.html https://live.84-13-140-120.sslip.io https://enaraai--avatar-live-speak.us-east.modal.run; do
  echo "$u -> $(curl -s -o /dev/null -w '%{http_code} %{time_total}s' -m 20 "$u")"; done
echo "== TURN TLS 5349 certificate"
echo | timeout 10 openssl s_client -connect turn.84-13-140-120.sslip.io:5349 -servername turn.84-13-140-120.sslip.io 2>/dev/null | openssl x509 -noout -subject -enddate 2>&1 | head -3
echo "== listening ports (names only)"; ss -lntu 2>/dev/null | grep -E ":(443|80|3478|5349|7880|7881)\b" | awk '{print $1, $5}' | sort -u
echo "== session test"
python3 "$HERE/av_session_test.py" 2>&1 | tail -12
