#!/usr/bin/env bash
set +x
set -euo pipefail
umask 077

case ${1:-} in
  false) tag=latest ;;
  true) tag=latest-SNAPSHOT ;;
  *) echo 'Expected SNAPSHOT=true or false' >&2; exit 1 ;;
esac
if [[ ! ${DOCKERHUB_REPOSITORY:-} =~ ^[a-z0-9_-]+/[a-z0-9][a-z0-9._-]*$ ]]; then
  echo 'Set DOCKERHUB_REPOSITORY to namespace/repository' >&2
  exit 1
fi
: "${DOCKERHUB_USERNAME:?}" "${DOCKERHUB_PASSWORD:?}"
export -n DOCKERHUB_USERNAME DOCKERHUB_PASSWORD

cd "${SHALLER_DIR:-/srv/shaller}"
# Unlike a process lock, this survives SIGKILL, a host reboot and a lost SSH client.
mkdir .deploy || { echo 'Deployment active or interrupted. Inspect .deploy before retrying.' >&2; exit 1; }
phase=preflight
candidate=''
previous=false
running=false
migrating=false
committed=false
interrupted=false
old_ready=false
accepted=false
server=shaller-server
current=$server
log_deploy() {
  printf '%s deploy stage=%s result=%s\n' "$(date -u +%FT%TZ)" "$phase" "$1" >&2
}
stage() {
  log_deploy success
  phase=$1
  echo "$phase" > .deploy/stage
  log_deploy start
}
ready() {
  docker exec "$1" node --input-type=module -e '
    const response = await fetch(`http://127.0.0.1:${process.env.PORT}/api/health/ready`, {
      signal: AbortSignal.timeout(5000), redirect: "error"
    });
    if (response.status !== 200 || (await response.json()).status !== "ready") process.exit(1);
  ' 2>/dev/null
}
migration() {
  docker run --rm --name shaller-migration "${db_options[@]}" "$image" node apps/web/src/server/db/migrate.ts "$@"
}
rollback() {
  if [[ -n $candidate ]]; then docker rm -f "$candidate" || return 1; fi
  # Loss of the Docker client does not imply that COMMIT failed. Do not race a
  # still-running one-off. Even after an error, prove the original schema remains.
  if [[ $migrating == true ]]; then
    [[ $interrupted == false ]] || return 1
    local active after
    active=$(docker ps -a --format '{{.Names}}') || return 1
    if grep -Fxq shaller-migration <<< "$active"; then return 1; fi
    if [[ $committed == true ]]; then
      [[ $before == current && $old_ready == true ]] || return 1
      after=$(migration verify) || return 1
    else
      # "pending" may describe multiple distinct historical versions.
      [[ $before != pending ]] || return 1
      after=$(migration status) || return 1
    fi
    [[ $after == "$before" ]] || return 1
  fi
  if [[ $previous == true ]]; then
    docker rename shaller-previous "$current" || return 1
    if [[ $running == true ]]; then docker start "$current" || return 1; fi
  fi
}
finish_deploy() {
  local result=$?
  trap - EXIT
  trap '' HUP INT TERM PIPE
  set +e
  if [[ $result != 0 ]]; then log_deploy failure; fi
  if [[ $accepted == true ]] || rollback; then
    rm -f .deploy/server.env .deploy/pg.env .deploy/stage .deploy/backup .deploy/before .deploy/image
    rmdir .deploy || exit 1
  else
    rm -f .deploy/server.env .deploy/pg.env
    echo 'Recovery required. Inspect .deploy and the database. Do not restart the previous server blindly.' >&2
    exit 1
  fi
  exit "$result"
}
trap finish_deploy EXIT
trap 'interrupted=true; exit 130' HUP INT TERM PIPE
echo "$phase" > .deploy/stage
log_deploy start
names=$(docker ps -a --format '{{.Names}}')
if grep -Eq '^shaller-(previous|candidate|migration|backup|restore)$' <<< "$names"; then
  echo 'Resolve the interrupted deployment first' >&2
  exit 1
fi
if grep -Fxq shaller-web <<< "$names"; then
  if grep -Fxq "$server" <<< "$names"; then
    echo 'Both server names are in use. Resolve the duplicate deployment first' >&2
    exit 1
  fi
  current=shaller-web
fi

stage pull
ref="docker.io/$DOCKERHUB_REPOSITORY:$tag"
(
  DOCKER_CONFIG=$(mktemp -d)
  export DOCKER_CONFIG
  trap 'rm -rf "$DOCKER_CONFIG"' EXIT
  printf '%s\n' '{"auths":{"https://index.docker.io/v1/":{}}}' > "$DOCKER_CONFIG/config.json"
  printf '%s' "$DOCKERHUB_PASSWORD" | docker login --username "$DOCKERHUB_USERNAME" --password-stdin
  docker pull "$ref"
  docker pull postgres:17
)
unset DOCKERHUB_USERNAME DOCKERHUB_PASSWORD
image=$(docker image inspect --format '{{.Id}}' "$ref")
pg=$(docker image inspect --format '{{.Id}}' postgres:17)
# Older images silently treat "status" as a request to run migrations.
[[ $(docker image inspect --format '{{index .Config.Labels "cloud.mypersonalagent.shaller.migration-cli"}}' "$image") == 1 ]] ||
  { echo 'Image does not support read-only preflight' >&2; exit 1; }

echo "$image" > .deploy/image

stage configuration
command -v sync >/dev/null
command -v sha256sum >/dev/null
docker network inspect app-services shaller-net >/dev/null
cat server.env > .deploy/server.env
envfile="$PWD/.deploy/server.env"
# Reject bare names (Docker would inherit them from the host) and malformed lines
# before invoking Docker, whose parser can echo the offending line on stderr.
awk '
  /^[[:space:]]*(#|$)/ { next }
  !/^[A-Za-z_][A-Za-z0-9_]*=/ { exit 1 }
  { name=$0; sub(/=.*/, "", name); if (seen[name]++) exit 1 }
  /^APP_ORIGIN=https:\/\/[a-z0-9.-]+$/ { origin=1 }
  /^DATABASE_URL=postgres(ql)?:\/\/.+/ { db=1 }
  END { if (!db || !origin) exit 1 }
' "$envfile" || { echo 'Invalid server.env' >&2; exit 1; }
db_options=(--pull=never --network shaller-net --env-file "$envfile")
server_options=(--env-file "$envfile")
# Older images have no node-owned mount point and must not initialize this volume.
audit=$(docker image inspect --format '{{index .Config.Labels "cloud.mypersonalagent.shaller.audit-volume"}}' "$image")
if [[ $audit == 1 ]]; then
  server_options+=(--mount type=volume,src=shaller-audit,dst=/var/lib/shaller/audit
    -e SHALLER_AUDIT_DIR=/var/lib/shaller/audit)
fi
options=(--pull=never --init --name shaller-candidate --network app-services --network shaller-net
  "${server_options[@]}" -e PORT=31765)
if grep -Fxq 'GOOGLE_APPLICATION_CREDENTIALS=/run/shaller/firebase.json' "$envfile"; then
  options+=(--mount "type=bind,src=$PWD/secrets/firebase.json,dst=/run/shaller/firebase.json,readonly")
fi
# Resolve the same URI with the application's pg driver. Never put credentials
# in pg_dump argv, the SSH stream, the database helper's logs or shell variables.
docker run --rm --log-driver=none --network none "${server_options[@]}" "$image" node -e '
  const env = process.env;
  if (env.SHALLER_AUDIT_DIR) {
    const fs = require("node:fs");
    const audit = fs.lstatSync(env.SHALLER_AUDIT_DIR);
    if (!audit.isDirectory() || (audit.mode & 0o077)) process.exit(1);
    fs.accessSync(env.SHALLER_AUDIT_DIR, fs.constants.W_OK | fs.constants.X_OK);
  }
  const url = new URL(env.DATABASE_URL);
  const ttl = Number(env.SESSION_TTL_SECONDS ?? 2592000);
  const mode = url.searchParams.get("sslmode") ?? "disable";
  if (new URL(env.APP_ORIGIN).origin !== env.APP_ORIGIN ||
      (env.ANDROID_ORIGIN && new URL(env.ANDROID_ORIGIN).origin !== env.ANDROID_ORIGIN) ||
      !Number.isSafeInteger(ttl + Math.floor(Date.now()/1000)) || ttl <= 0 ||
      (env.TRUSTED_PROXY_IP && !require("node:net").isIP(env.TRUSTED_PROXY_IP)) ||
      (env.GOOGLE_APPLICATION_CREDENTIALS && (env.GOOGLE_APPLICATION_CREDENTIALS !== "/run/shaller/firebase.json" ||
        Buffer.from(env.PUSH_TOKEN_KEY ?? "", "base64").length !== 32)) ||
      !["postgres:", "postgresql:"].includes(url.protocol) || !url.hostname || !url.username ||
      url.pathname.length < 2 || url.hash || [...url.searchParams.keys()].some(k => k !== "sslmode") ||
      url.searchParams.getAll("sslmode").length > 1 || !["disable","require","verify-full"].includes(mode) ||
      env.PGSSLMODE) process.exit(1);
  const conn = new (require("pg").Client)({connectionString: env.DATABASE_URL}).connectionParameters;
  for (const [key,val] of Object.entries({HOST: conn.host, PORT: conn.port, DATABASE: conn.database,
      USER: conn.user, PASSWORD: conn.password ?? "", SSLMODE: mode})) {
    if (/[\r\n\0]/.test(val)) process.exit(1);
    console.log("PG" + key + "=" + val);
  }
' > .deploy/pg.env 2>/dev/null
[[ -s .deploy/pg.env ]]
mkdir -p backups
candidate=$(docker create "${options[@]}" "$image")
stage status
before=$(migration status)
case $before in empty|legacy|journey|pending|current) ;; *) exit 1 ;; esac
echo "$before" > .deploy/before
echo "schema=$before image=$image" >&2

stage stop
if grep -Fxq "$current" <<< "$names"; then
  running=$(docker inspect --format '{{.State.Running}}' "$current")
  if [[ $before == current && $running == true ]] && ready "$current"; then old_ready=true; fi
  # Record intent first. A signal can arrive after Docker changed the name
  # but before its client returned. An uncertain reversal must keep the lock.
  previous=true
  docker rename "$current" shaller-previous
  docker stop -t 60 shaller-previous
  [[ $(docker inspect --format '{{.State.Running}}' shaller-previous) == false ]]
fi

stage backup
backup=$(mktemp -d "backups/$(date -u +%Y%m%dT%H%M%SZ).XXXXXXXX")
echo "$backup" > .deploy/backup
docker run --rm --name shaller-backup --log-driver=none --network shaller-net \
  --env-file "$PWD/.deploy/pg.env" "$pg" pg_dump --no-password -Fc > "$backup/pre.dump" 2>/dev/null
[[ -s $backup/pre.dump ]]
stage restore-test
# No external network, published port or production credentials. The temporary
# postmaster used during initdb only serves sockets. Wait for the final TCP server.
docker run --rm --name shaller-restore --network none --log-driver=none -i \
  -e POSTGRES_HOST_AUTH_METHOD=trust "$pg" bash -ec '
    docker-entrypoint.sh postgres >/dev/null 2>&1 &
    for attempt in {1..60}; do
      if pg_isready -q -h 127.0.0.1 -U postgres; then
        exec pg_restore -h 127.0.0.1 -U postgres -d postgres --exit-on-error --no-owner --no-acl
      fi
      sleep 1
    done
    exit 1
  ' < "$backup/pre.dump" 2>/dev/null
(cd "$backup" && sha256sum pre.dump > SHA256SUMS)
# Read-back alone may have come from the page cache. Flush the archive and
# directory entries before any incompatible transaction can commit.
if [[ $(uname -s) == Linux ]]; then
  sync "$backup/pre.dump" "$backup/SHA256SUMS" "$backup" backups .deploy .
else
  sync
fi
echo "Verified backup: $backup" >&2

stage migrate
migrating=true
migration
committed=true
stage verify
after=$(migration verify)
[[ $after == current ]]
stage start
docker start "$candidate"
stage readiness
for attempt in {1..20}; do
  if ready "$candidate"; then
    stage activate
    docker rename "$candidate" "$server"
    docker update --restart unless-stopped "$candidate"
    accepted=true
    stage cleanup
    if [[ $previous == true ]]; then docker rm shaller-previous; fi
    log_deploy success
    exit 0
  fi
  sleep 2
done
echo 'Server readiness failed' >&2
exit 1
