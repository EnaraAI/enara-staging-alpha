#!/usr/bin/env bash
# Read-only, second look: the lms-test deploy layout and the root deployer, before the one-off token write (owner chose
# the docker-group path once). Names, modes and the deployer's logic only; any value of a secret-looking name is masked.
set -u
mask() { sed -E 's/((TOKEN|KEY|SECRET|PASSWORD|PASS|URI|DSN|KEK)[A-Z0-9_]*[=:][[:space:]]*)[^[:space:]"'"'"']+/\1***/Ig'; }
echo "== /usr/local/sbin/enara-deploy (masked)"; (cat /usr/local/sbin/enara-deploy 2>&1 || echo unreadable) | mask | head -260
echo "== /srv/enara/enara-lms-test tree (names, owner, mode, size) via a read-only mount"
docker run --rm --network none -v /srv/enara/enara-lms-test:/d:ro alpine:3.20 sh -c 'cd /d && find . -maxdepth 3 \( -name .git -o -name node_modules -o -name src \) -prune -o -print | head -80 | while read f; do stat -c "%n | %U:%G %a | %s" "$f"; done' 2>&1
echo "== compose.yaml (masked)"
docker run --rm --network none -v /srv/enara/enara-lms-test:/d:ro alpine:3.20 sh -c 'cat /d/compose.yaml' 2>&1 | mask | head -80
echo "== env file key names (no values), and whether AVATAR_FACTORY_TOKEN is present"
docker run --rm --network none -v /srv/enara/enara-lms-test:/d:ro alpine:3.20 sh -c 'for f in $(find /d -maxdepth 2 -type f \( -name "*.env" -o -name ".env" -o -name ".env.*" -o -name "env" \)); do echo "-- $f $(stat -c "%U:%G %a" $f) keys=$(grep -cE "^[A-Z_][A-Z0-9_]*=" $f) avatar_token=$(grep -c "^AVATAR_FACTORY_TOKEN=" $f)"; done' 2>&1
echo "== lms-test containers (all, incl. stopped) and their compose project"
docker ps -a --format '{{.Names}} | {{.Status}} | {{.Label "com.docker.compose.project"}} | {{.Label "com.docker.compose.project.working_dir"}}' | grep -i lms
echo "== deploy state dir"; ls -la /var/lib/enara-deploy /var/lib/enara 2>&1 | head -20
