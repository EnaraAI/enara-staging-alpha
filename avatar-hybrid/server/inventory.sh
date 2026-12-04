#!/usr/bin/env bash
# Read-only look at the owner's server. Prints no secrets: no env files, no compose files, no keys.
echo "== host"; uname -r; nproc; free -g | sed -n 1,2p; df -h / | tail -1; whoami; id -nG
echo "== containers (name | image | ports | status)"
docker ps --format '{{.Names}} | {{.Image}} | {{.Ports}} | {{.Status}}'
echo "== images with enara / avatar in the name"
docker images --format '{{.Repository}}:{{.Tag}} {{.Size}}' | grep -iE "enara|avatar" | head -20
echo "== /data/enara (names only)"; ls -la /data/enara 2>&1 | head -40
echo "== caddy: mounts and site addresses only"
for c in $(docker ps --format '{{.Names}}' | grep -i caddy); do
  docker inspect "$c" --format '{{range .Mounts}}{{.Source}} -> {{.Destination}} ({{.RW}}){{"\n"}}{{end}}'
  docker exec "$c" sh -c 'for f in /etc/caddy/Caddyfile /etc/caddy/*.caddy /etc/caddy/sites/*; do [ -f "$f" ] && echo "-- $f" && grep -nE "^[^[:space:]#}][^{]*\{|^[[:space:]]*import " "$f"; done' 2>&1 | head -60
done
echo "== livekit: image and listening ports"
docker ps --format '{{.Names}} {{.Image}}' | grep -iE "livekit|turn|coturn"
(ss -lntu 2>/dev/null || netstat -lntu) | awk 'NR==1 || /:(80|443|3478|5349|7880|7881|7882|8080|8443) /' | head -30
echo "== network: time to reach Modal and GitHub (seconds: connect, total)"
for u in https://api.modal.com https://modal.com https://github.com; do curl -s -o /dev/null -m 10 -w "$u %{time_connect} %{time_total}\n" "$u"; done
echo "== tools"; docker --version; docker compose version 2>&1 | head -1; ffmpeg -version 2>&1 | head -1
