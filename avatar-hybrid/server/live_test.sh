#!/usr/bin/env bash
# End-to-end check of the real model: first call wakes the GPU (cold), second call is warm. About 1 minute of L40S.
HERE="$(cd "$(dirname "$0")" && pwd)"
python3 "$HERE/live_test.py" live 420 2>&1 | tail -6
sleep 2
python3 "$HERE/live_test.py" live:praise 60 2>&1 | tail -6
