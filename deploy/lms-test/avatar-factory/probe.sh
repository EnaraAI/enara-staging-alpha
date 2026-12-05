#!/usr/bin/env bash
# Read-only: can a job on the self-hosted runner "avatar-server" reach the lms-test backend's env file and restart it?
# Prints names, owners, permissions and yes/no answers only: never a value from any env file, unit or container.
set -u
echo "== who"; whoami; id; sudo -n true 2>/dev/null && echo "sudo: yes (no password)" || echo "sudo: no"
echo "== docker"; docker ps --format '{{.Names}} | {{.Image}} | {{.Status}}' 2>&1 | head -40
for c in $(docker ps --format '{{.Names}}' 2>/dev/null | grep -iE "enara|lms|saudi|backend|api" ); do
  echo "-- $c"
  docker inspect "$c" --format 'compose project={{index .Config.Labels "com.docker.compose.project"}} dir={{index .Config.Labels "com.docker.compose.project.working_dir"}} files={{index .Config.Labels "com.docker.compose.project.config_files"}} service={{index .Config.Labels "com.docker.compose.service"}}' 2>&1
  docker inspect "$c" --format '{{range .Mounts}}mount {{.Source}} -> {{.Destination}} rw={{.RW}}{{"\n"}}{{end}}' 2>&1
  # Env variable NAMES only (values dropped), and whether AVATAR_FACTORY_* is present.
  docker inspect "$c" --format '{{range .Config.Env}}{{println .}}{{end}}' 2>/dev/null | cut -d= -f1 | grep -E "^(AVATAR_FACTORY|MONGODB_URI|TUTOR_LLM_API_KEY|PORT|NODE_ENV|ENARA_STAGING)" | sort | tr '\n' ' '; echo
done
echo "== systemd units (names, ExecStart / EnvironmentFile / WorkingDirectory lines only)"
systemctl list-units --all --type=service,timer --no-pager 2>/dev/null | grep -iE "enara|lms|deploy|saudi" | head -20
for u in $(systemctl list-units --all --type=service,timer --no-pager --plain 2>/dev/null | awk '{print $1}' | grep -iE "enara|lms|deploy|saudi"); do
  echo "-- $u"; systemctl cat "$u" 2>/dev/null | grep -E "^(ExecStart|EnvironmentFile|WorkingDirectory|User|OnUnitActiveSec|OnCalendar)=" | sed -E 's/(TOKEN|KEY|SECRET|PASSWORD)=[^ ]*/\1=***/g'
done
echo "== candidate env files (path, owner, mode, writable by this user, has AVATAR_FACTORY_TOKEN line)"
for d in /opt /srv /data /etc/enara /home /var/lib/enara /root; do
  [ -d "$d" ] || continue
  find "$d" -maxdepth 5 \( -name '*.env' -o -name '.env' -o -name '.env.*' -o -name 'env' -o -name '*.env.*' \) -type f 2>/dev/null | grep -iE "enara|lms|saudi|stack|app" | grep -v node_modules | head -40 | while read -r f; do
    w=no; [ -w "$f" ] && w=yes; sw=no; sudo -n test -w "$f" 2>/dev/null && sw=yes
    if [ -r "$f" ]; then has=$(grep -c '^AVATAR_FACTORY_TOKEN=' "$f"); elif sudo -n test -r "$f" 2>/dev/null; then has=$(sudo -n grep -c '^AVATAR_FACTORY_TOKEN=' "$f"); else has=unreadable; fi
    echo "$f | $(stat -c '%U:%G %a' "$f" 2>/dev/null) | writable=$w sudo-writable=$sw | avatar_token_line=$has"
  done
done
echo "== deploy marker"; curl -s -m 10 https://lms-test.enara.app/__enara/deploy.json | head -c 400; echo
echo "== lms-test deployer scripts (names only)"; ls -la /opt/enara* /srv/enara* /data/enara 2>/dev/null | head -60
