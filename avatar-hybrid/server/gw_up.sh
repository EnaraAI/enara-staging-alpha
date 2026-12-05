#!/usr/bin/env bash
# Start (or restart) the avatar gateway as its OWN container "avatar-gw", then publish the site. It joins the docker
# network that stack-caddy-1 is on so the existing Caddy can reach it by name; no /opt/stack container is changed.
set -u
HERE="$(cd "$(dirname "$0")" && pwd)"
ENVF="$HOME/avatar-secrets/livekit.env"
[ -f "$ENVF" ] || { echo "no livekit.env; run livekit_key first"; exit 1; }
mkdir -p "$HOME/avatar-gw" && cp "$HERE/gw/gw.py" "$HOME/avatar-gw/gw.py"
NET=$(docker inspect stack-caddy-1 -f '{{range $k,$v := .NetworkSettings.Networks}}{{$k}}{{"\n"}}{{end}}' | head -1)
echo "caddy network: $NET"
W=$(python3 -c "import json;print(json.load(open('$HERE/../run.json'))['server'].get('worker_url',''))")
WB=$(python3 -c "import json;print(json.load(open('$HERE/../run.json'))['server'].get('worker_body_url',''))")
BD=$(python3 -c "import json;print(json.load(open('$HERE/../run.json'))['server'].get('body_default','0'))")
WL=$(python3 -c "import json;print(json.load(open('$HERE/../run.json'))['server'].get('worker_load_url',''))")
# Caddy on the host network -> the gateway listens on the host's loopback only (not reachable from outside);
# Caddy on a docker network -> the gateway joins it and is reached by name.
if [ "$NET" = host ]; then BIND=127.0.0.1; export GW_UPSTREAM=127.0.0.1:8787; else BIND=0.0.0.0; export GW_UPSTREAM=avatar-gw:8787; fi
docker rm -f avatar-gw >/dev/null 2>&1
# 6 Dec: the gateway uploads each sentence's audio to the worker across the world on kept-alive connections; this
# container-only sysctl stops Linux from shrinking their send window after each pause (no effect outside the container)
RUN=(--name avatar-gw --restart unless-stopped --network "$NET" --memory 256m --cpus 0.5 \
  --env-file "$ENVF" -e AVATAR_WORKER_URL="$W" -e AVATAR_WORKER_BODY_URL="$WB" -e AVATAR_WORKER_LOAD_URL="$WL" -e AVATAR_BODY_DEFAULT="$BD" -e AVATAR_BIND="$BIND" -v "$HOME/avatar-gw":/app:ro)
if [ "$NET" != host ] && docker run -d --sysctl net.ipv4.tcp_slow_start_after_idle=0 "${RUN[@]}" python:3.12-alpine python -u /app/gw.py >/dev/null 2>&1; then
  echo "gateway: slow start after idle off (container only)"
else
  docker rm -f avatar-gw >/dev/null 2>&1
  docker run -d "${RUN[@]}" python:3.12-alpine python -u /app/gw.py >/dev/null && echo "gateway: default TCP settings"
fi
sleep 4; ss -ltn 2>/dev/null | grep ':8787' ; docker ps --filter name=avatar-gw --format '{{.Names}} {{.Status}}'; docker logs avatar-gw 2>&1 | tail -5
bash "$HERE/site_up.sh"
echo "--- gateway through Caddy"
curl -s -m 15 https://avatar.84-13-140-120.sslip.io/api/health; echo
curl -s -m 15 https://avatar.84-13-140-120.sslip.io/api/join | python3 -c "
import json,sys; d=json.load(sys.stdin); print('join:', {k:(len(v) if k=='token' else v) for k,v in d.items()})"
