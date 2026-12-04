#!/usr/bin/env bash
# Owner-approved: copy the existing LiveKit key into ~/avatar-secrets/livekit.env (0600). Prints no secret.
python3 "$(dirname "$0")/livekit_key.py" 2>/dev/null
echo "--- stack containers (must be unchanged)"
docker ps --format '{{.Names}} {{.Status}}' | grep '^stack-'
