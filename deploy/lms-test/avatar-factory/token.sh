#!/usr/bin/env bash
# ONE-OFF (owner's choice (a), 5 Dec 2026): the avatar factory token, with no person and no hand-off.
#   set     new token (openssl, masked) -> Modal secret avatar-factory-auth (key AVATAR_FACTORY_TOKEN, --force) -> the
#           AVATAR_FACTORY_TOKEN line of /srv/enara/enara-lms-test/app.env (backup first, nothing else changed, root 600).
#           Skips everything if the line is already there (never rotates by accident). No restart here: the root
#           deployer (enara-deploy blue/green) starts the next colour from app.env on the next lms-test-live commit.
#   verify  the running lms-test container has the variable (length only), health, the admin API refuses others.
# The value is never echoed, never on a command line, never in a log. Through the docker group (the runner has no sudo).
set +x
set -euo pipefail
DIR=/srv/enara/enara-lms-test
IMG=alpine:3.20
mode=${1:?set, verify, factory or site}

present() { docker run --rm --network none -v "$DIR:/d:ro" "$IMG" sh -c 'grep -c "^AVATAR_FACTORY_TOKEN=" /d/app.env || true'; }

if [ "$mode" = set ]; then
  if [ "$(present)" != "0" ]; then echo "AVATAR_FACTORY_TOKEN is already in app.env: nothing done (no rotation)."; exit 0; fi
  tok=$(openssl rand -hex 32 2>/dev/null || od -An -tx1 -N32 /dev/urandom | tr -d ' \n')
  echo "::add-mask::$tok"
  [ "${#tok}" -eq 64 ] || { echo "token generation failed"; exit 1; }
  export AVATAR_FACTORY_TOKEN="$tok"
  # 1. Modal secret first: if it fails, app.env is not touched. The value goes through a file inside the container
  #    (printf is a shell builtin, so it is never on a command line).
  docker run --rm -e MODAL_TOKEN_ID -e MODAL_TOKEN_SECRET -e AVATAR_FACTORY_TOKEN python:3.12-slim sh -c '
    set -eu
    pip install -q --disable-pip-version-check --root-user-action=ignore modal >/dev/null 2>&1
    umask 077; printf "{\"AVATAR_FACTORY_TOKEN\": \"%s\"}" "$AVATAR_FACTORY_TOKEN" > /tmp/s.json
    modal secret create avatar-factory-auth --from-json /tmp/s.json --force >/dev/null
    rm -f /tmp/s.json
    if modal secret list 2>/dev/null | grep -q "avatar-factory-auth"; then echo "modal secret avatar-factory-auth: present"; else echo "modal secret avatar-factory-auth: NOT FOUND"; exit 1; fi'
  # 2. app.env: backup (mode and owner kept), then only the AVATAR_FACTORY_TOKEN line added; root:root 600; atomic rename.
  docker run --rm --network none -e AVATAR_FACTORY_TOKEN -v "$DIR:/d" "$IMG" sh -c '
    set -eu
    f=/d/app.env; b="$f.bak-$(date -u +%Y%m%d-%H%M)"; t="$f.tmp.$$"
    cp -p "$f" "$b"
    umask 077
    { grep -v "^AVATAR_FACTORY_TOKEN=" "$f" || true; printf "AVATAR_FACTORY_TOKEN=%s\n" "$AVATAR_FACTORY_TOKEN"; } > "$t"
    chown root:root "$t"; chmod 600 "$t"; mv "$t" "$f"
    grep -v "^AVATAR_FACTORY_TOKEN=" "$b" > /tmp/a || true; grep -v "^AVATAR_FACTORY_TOKEN=" "$f" > /tmp/c || true
    if cmp -s /tmp/a /tmp/c; then same=yes; else same=NO; fi
    echo "backup: $(basename "$b") $(stat -c "%U:%G %a" "$b")"
    echo "app.env: $(stat -c "%U:%G %a" "$f"), lines $(wc -l < "$b") -> $(wc -l < "$f"), every other line unchanged: $same"
    echo "AVATAR_FACTORY_TOKEN lines: $(grep -c "^AVATAR_FACTORY_TOKEN=" "$f"), value length $(grep "^AVATAR_FACTORY_TOKEN=" "$f" | cut -d= -f2- | tr -d "\n" | wc -c)"'
  unset AVATAR_FACTORY_TOKEN tok
  echo "set: done. The running container keeps its old env until the deployer starts the next colour."
fi

if [ "$mode" = verify ]; then
  echo "app.env AVATAR_FACTORY_TOKEN lines: $(present)"
  for c in $(docker ps --format '{{.Names}}' | grep '^enara-lms-test'); do
    n=$(docker exec "$c" sh -c 'printf %s "${AVATAR_FACTORY_TOKEN:-}" | wc -c')
    u=$(docker exec "$c" sh -c '[ -n "${AVATAR_FACTORY_URL:-}" ] && echo yes || echo no')
    echo "container $c: AVATAR_FACTORY_TOKEN length $n; AVATAR_FACTORY_URL set: $u; health $(docker inspect -f '{{.State.Health.Status}}' "$c")"
  done
  echo "deployed: $(curl -s -m 10 https://lms-test.enara.app/__enara/deploy.json | head -c 300)"
  for p in /api/admin/avatar-characters /api/admin/avatar-characters/voices; do
    echo "no session $p -> $(curl -s -o /dev/null -w '%{http_code}' -m 15 "https://lms-test.enara.app$p")"
  done
fi

if [ "$mode" = factory ]; then
  # lms-test -> factory GET /voices from inside the running lms-test container, with its own AVATAR_FACTORY_URL and
  # AVATAR_FACTORY_TOKEN (status and voice count only; the token stays inside the container's process). A 401/403 (an old
  # warm factory container with the previous key) is retried once after 5 minutes.
  c=$(docker ps --format '{{.Names}}' | grep '^enara-lms-test' | head -1)
  probe() { docker exec "$c" node -e '
    const u = process.env.AVATAR_FACTORY_URL, t = process.env.AVATAR_FACTORY_TOKEN;
    if (!u || !t) { console.log("not configured"); process.exit(0); }
    fetch(u.replace(/\/+$/, "") + "/voices", { headers: { Authorization: "Bearer " + t }, signal: AbortSignal.timeout(60000) })
      .then(async (r) => { const j = await r.json().catch(() => null); console.log(r.status, Array.isArray(j) ? "array of " + j.length + (j[0] ? ", fields " + Object.keys(j[0]).sort().join(",") : "") : "object keys " + Object.keys(j || {}).join(",")); })
      .catch((e) => console.log("error", String(e && e.name)));'; }
  r=$(probe); echo "container $c: factory GET /voices -> $r"
  case "$r" in 401*|403*) echo "waiting 5 min for old factory containers to idle out"; sleep 300; r=$(probe); echo "container $c: factory GET /voices (retry) -> $r";; esac
  case "$r" in 200*) echo "factory check: PASS";; *) echo "factory check: FAIL"; exit 1;; esac
fi
