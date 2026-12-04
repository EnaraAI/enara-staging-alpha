#!/usr/bin/env bash
# Publish the site (av.html + idle loop), then an end-to-end check of AVTR-1 live: first call wakes the GPU (cold),
# the second is warm. About 1 minute of L40S.
HERE="$(cd "$(dirname "$0")" && pwd)"
bash "$HERE/site_up.sh" 2>&1 | tail -8
python3 "$HERE/live_test.py" av 420 2>&1 | tail -6
sleep 2
python3 "$HERE/live_test.py" av:praise 60 2>&1 | tail -6
