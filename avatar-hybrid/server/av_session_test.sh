#!/usr/bin/env bash
# Restart the gateway (new limits) and publish the site, then the session test (about 1 minute of L40S).
HERE="$(cd "$(dirname "$0")" && pwd)"
bash "$HERE/gw_up.sh" 2>&1 | tail -6
sleep 2
python3 "$HERE/av_session_test.py" 2>&1 | tail -12
