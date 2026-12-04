#!/usr/bin/env bash
# Publish the static avatar test page through the EXISTING Caddy (stack-caddy-1) using its own extension point:
# a snippet in /data/enara/*.caddy (host: /opt/stack/caddy_data/enara). Nothing else in /opt/stack is changed.
# If the new config does not validate, the snippet is removed again and Caddy is left as it was.
set -u
HOST=avatar.84-13-140-120.sslip.io
SRC="$(cd "$(dirname "$0")" && pwd)/site"
docker run --rm -v /opt/stack/caddy_data:/data -v "$SRC":/src:ro alpine:3 sh -c '
  mkdir -p /data/enara/avatar-site && rm -rf /data/enara/avatar-site/* && cp -r /src/* /data/enara/avatar-site/ &&
  chmod -R a+rX /data/enara/avatar-site && ls -la /data/enara /data/enara/avatar-site'
docker run --rm -v /opt/stack/caddy_data:/data alpine:3 sh -c "cat > /data/enara/avatar.caddy <<CADDY
$HOST {
	root * /data/enara/avatar-site
	header X-Robots-Tag \"noindex, nofollow\"
	handle /api/* {
		reverse_proxy ${GW_UPSTREAM:-127.0.0.1:8787}
	}
	handle {
		file_server
	}
}
CADDY"
if docker exec stack-caddy-1 caddy validate --config /etc/caddy/Caddyfile --adapter caddyfile >/tmp/caddy_validate.txt 2>&1; then
  echo "validate ok"; docker exec stack-caddy-1 caddy reload --config /etc/caddy/Caddyfile --adapter caddyfile 2>&1 | tail -2; echo "reloaded"
else
  echo "VALIDATE FAILED, removing the snippet"; tail -5 /tmp/caddy_validate.txt
  docker run --rm -v /opt/stack/caddy_data:/data alpine:3 rm -f /data/enara/avatar.caddy
  exit 1
fi
sleep 20
for u in https://$HOST/ https://$HOST/idle.mp4 https://live.84-13-140-120.sslip.io/ https://api.84-13-140-120.sslip.io/; do
  curl -s -o /dev/null -m 20 -w "$u %{http_code} %{time_total}\n" "$u"; done
docker ps --format '{{.Names}} {{.Status}}'
