#!/usr/bin/env bash
# 8 Dec (Modal move): restart the avatar gateway container "avatar-gw" with the worker addresses on the new Modal workspace.
#   gw_move.sh <body worker url> <load worker url>
# Same container settings as gw_up.sh (its gw.py already in ~/avatar-gw, LiveKit key from ~/avatar-secrets/livekit.env, the
# Caddy network), but no site publish and no Caddy change. The head worker address and AVATAR_BODY_DEFAULT stay as they were.
# Prints host names only (never the env file or any key).
set -u
WB=$1; WL=$2
ENVF="$HOME/avatar-secrets/livekit.env"
[ -f "$ENVF" ] && [ -f "$HOME/avatar-gw/gw.py" ] || { echo "GW_MOVE no env file or gw.py on this server"; exit 1; }
cur() { docker inspect avatar-gw -f '{{range .Config.Env}}{{println .}}{{end}}' 2>/dev/null | grep -E "^$1=" | head -1 | cut -d= -f2-; }
W=$(cur AVATAR_WORKER_URL); BD=$(cur AVATAR_BODY_DEFAULT); BD=${BD:-1}
echo "GW_BEFORE body $(cur AVATAR_WORKER_BODY_URL | sed -E 's#https://([^/]+).*#\1#') load $(cur AVATAR_WORKER_LOAD_URL | sed -E 's#https://([^/]+).*#\1#') body_default $BD"
NET=$(docker inspect stack-caddy-1 -f '{{range $k,$v := .NetworkSettings.Networks}}{{$k}}{{"\n"}}{{end}}' | head -1)
if [ "$NET" = host ]; then BIND=127.0.0.1; else BIND=0.0.0.0; fi
docker rm -f avatar-gw >/dev/null 2>&1
RUN=(--name avatar-gw --restart unless-stopped --network "$NET" --memory 256m --cpus 0.5 \
  --env-file "$ENVF" -e AVATAR_WORKER_URL="$W" -e AVATAR_WORKER_BODY_URL="$WB" -e AVATAR_WORKER_LOAD_URL="$WL" -e AVATAR_BODY_DEFAULT="$BD" -e AVATAR_BIND="$BIND" -v "$HOME/avatar-gw":/app:ro)
if [ "$NET" != host ] && docker run -d --sysctl net.ipv4.tcp_slow_start_after_idle=0 "${RUN[@]}" python:3.12-alpine python -u /app/gw.py >/dev/null 2>&1; then
  echo "gateway: slow start after idle off (container only)"
else
  docker rm -f avatar-gw >/dev/null 2>&1
  docker run -d "${RUN[@]}" python:3.12-alpine python -u /app/gw.py >/dev/null && echo "gateway: default TCP settings"
fi
sleep 4
docker ps --filter name=avatar-gw --format 'GW_CONTAINER {{.Names}} {{.Status}}'
echo "GW_AFTER body $(cur AVATAR_WORKER_BODY_URL | sed -E 's#https://([^/]+).*#\1#') load $(cur AVATAR_WORKER_LOAD_URL | sed -E 's#https://([^/]+).*#\1#')"
echo "GW_HEALTH $(curl -s -m 15 https://avatar.84-13-140-120.sslip.io/api/health)"
