#!/usr/bin/env bash
# Run from the repo root. No Docker daemon, network or production files needed.
set -euo pipefail
temp=$(mktemp -d)
trap 'rm -rf "$temp"' EXIT
export PATH="$temp:$PATH" CALLS="$temp/calls" SHALLER_DIR="$temp"
export DOCKERHUB_REPOSITORY=example/server
export DOCKERHUB_USERNAME=reader DOCKERHUB_PASSWORD=$'test pass$word\n"quoted" \\ data'
export TMPDIR="$temp/configs" DOCKER_CONFIG="$temp/host"
mkdir "$TMPDIR" "$DOCKER_CONFIG"
printf '%s\n' 'APP_ORIGIN=https://study.example' 'DATABASE_URL=postgres://fixture:fixture-secret@db/fixture' > "$temp/server.env"

export PROD_HOST=host.docker.internal PROD_USER=deployer PROD_PORT=''
export PROD_KEY="$temp/deploy key" PROD_KNOWN_HOSTS="$temp/known hosts"
echo key > "$PROD_KEY"
echo host > "$PROD_KNOWN_HOSTS"

# Map the default target directory into the fixture without touching /srv.
cat > "$temp/remote-init" <<'MOCK'
cd() {
  if [[ ${!#} == /srv/shaller ]]; then
    builtin cd "$TARGET_DIR"
  else
    builtin cd "$@"
  fi
}
MOCK
cat > "$temp/ssh" <<'MOCK'
#!/usr/bin/env bash
set -eu
[[ -z ${DOCKERHUB_USERNAME+x} && -z ${DOCKERHUB_PASSWORD+x} ]]
printf '%s\n' "$@" > "$CALLS.ssh"
[[ $* == *" -o BatchMode=yes "* && $* == *" -o StrictHostKeyChecking=yes "* ]]
[[ $* == *" -o IdentitiesOnly=yes -i $PROD_KEY "* ]]
[[ $* == *" -o UserKnownHostsFile=\"$PROD_KNOWN_HOSTS\" "* ]]
[[ $* == *" -p ${PROD_PORT:-22} -l deployer -- $PROD_HOST bash -s" ]]
if [[ $FAIL == ssh ]]; then exit 255; fi
# Run outside the checkout without any Jenkins variables.
target=${CALLS%/*}
cd "$TMPDIR"
exec env -i PATH="$PATH" TMPDIR="$TMPDIR" BASH_ENV="$target/remote-init" \
  DOCKER_HOST=tcp://other.example:2376 DOCKER_CONTEXT=other \
  TARGET_DIR="$target" CALLS="$CALLS" EXISTING="$EXISTING" FAIL="$FAIL" SCHEMA="$SCHEMA" bash -c "${!#}"
MOCK

cat > "$temp/docker" <<'MOCK'
#!/usr/bin/env bash
set -eu
if [[ -z ${TARGET_DIR:-} ]]; then
  touch "$CALLS.local"
else
  [[ -z ${DOCKER_HOST+x} && $DOCKER_CONTEXT == default ]]
fi
[[ -z ${DOCKERHUB_PASSWORD+x} ]]
echo "$*" >> "$CALLS"
case "$1" in
  network) [[ $* == 'network inspect app-services shaller-net' && $FAIL != network ]] ;;
  login)
    [[ $* == 'login --username reader --password-stdin' ]]
    [[ $(cat) == $'test pass$word\n"quoted" \\ data' ]]
    [[ $DOCKER_CONFIG == "$TMPDIR/"* ]]
    touch "$DOCKER_CONFIG/logged-in"
    [[ $FAIL != login ]]
    ;;
  pull) [[ -f $DOCKER_CONFIG/logged-in && $FAIL != pull ]] ;;
  image)
    case "$*" in
      *migration-cli*) if [[ $FAIL != outdated ]]; then echo 1; fi ;;
      *audit-volume*) if [[ $FAIL != legacy-audit ]]; then echo 1; fi ;;
      *postgres:17*) echo sha256:postgres ;;
      *) echo sha256:app ;;
    esac ;;
  create) [[ $FAIL != create ]] || exit 1; echo candidate ;;
  exec)
    [[ $3 == node && $* == *'http://127.0.0.1:${process.env.PORT}/api/health/ready'* ]]
    if [[ $2 == candidate ]]; then [[ $FAIL != probe && $FAIL != both-unready ]]
    else [[ $FAIL != both-unready ]]; fi ;;
  ps) echo "$EXISTING" ;;
  inspect) if [[ ${!#} == shaller-previous ]]; then echo false; else echo true; fi ;;
  run)
    case "$*" in
      *' node -e '*)
        [[ $FAIL != config ]] || exit 1
        echo 'PGPASSWORD=fixture-secret' ;;
      *' pg_dump '*)
        [[ $FAIL != backup ]] || exit 1
        grep -Fxq 'PGPASSWORD=fixture-secret' .deploy/pg.env
        if [[ $FAIL == hold-backup ]]; then
          touch "$TARGET_DIR/holding"
          read -r release < "$TARGET_DIR/backup-gate"
        fi
        echo snapshot ;;
      *' pg_restore '*)
        [[ $(cat) == snapshot && $* == *'--network none'* && $FAIL != restore ]] ;;
      *'migrate.ts status')
        [[ $FAIL != offline && $FAIL != drift ]] || exit 1
        if [[ -e "$CALLS.commit" ]]; then echo current; else echo "$SCHEMA"; fi ;;
      *'migrate.ts verify') [[ $FAIL != verify ]] || exit 1; echo current ;;
      *'migrate.ts')
        [[ $FAIL != migrate ]] || exit 1
        touch "$CALLS.commit"
        if [[ $FAIL == interrupt ]]; then kill -HUP "$PPID"; fi
        [[ $FAIL != lost-commit ]] ;;
      *) exit 1 ;;
    esac ;;
  start) [[ $2 != candidate || $FAIL != start ]] ;;
  rename)
    if [[ $FAIL == rename-hup && $2 == shaller-server ]]; then kill -HUP "$PPID"; fi ;;
  stop|rm|update) ;;
  *) echo "Unexpected command $*" >&2; exit 1 ;;
esac
MOCK
printf '#!/bin/sh\nexit 0\n' > "$temp/sleep"
cat > "$temp/sync" <<'MOCK'
#!/usr/bin/env bash
[[ $FAIL != sync && -s "$(cat .deploy/backup)/SHA256SUMS" ]]
MOCK
chmod +x "$temp"/{ssh,docker,sleep,sync}

check_server() {
  grep -Fxq 'network inspect app-services shaller-net' "$CALLS"
  grep -Fxq "pull docker.io/example/server:$1" "$CALLS"
  grep -Eq '^create .* --network app-services --network shaller-net .* -e PORT=31765 ' "$CALLS"
  grep -Eq '^create .* --mount type=volume,src=shaller-audit,dst=/var/lib/shaller/audit ' "$CALLS"
  grep -Eq '^run .* --mount type=volume,src=shaller-audit,dst=/var/lib/shaller/audit .* node -e ' "$CALLS"
  grep -Fq -- "--env-file $SHALLER_DIR/.deploy/server.env " "$CALLS"
  grep -Eq '^create .* sha256:app$' "$CALLS"
  grep -Eq '^run .* --network shaller-net .* sha256:app node apps/web/src/server/db/migrate.ts$' "$CALLS"
  grep -Eq '^run .* sha256:postgres pg_dump --no-password -Fc$' "$CALLS"
  grep -Fq 'pg_restore -h 127.0.0.1' "$CALLS"
  [[ ! -e $temp/.deploy ]]
  [[ $(awk '
    /migrate.ts status$/ {print "status"}
    /^stop / {print "stop"}
    / pg_dump / {print "backup"}
    / pg_restore / {print "restore"}
    /migrate.ts$/ {print "migrate"}
    /migrate.ts verify$/ {print "verify"}
    /^start candidate/ {print "start"}
    /^exec candidate/ {print "ready"}
    /^rename candidate/ {print "activate"}
  ' "$CALLS" | paste -sd " " -) == "status ${2:-}backup restore migrate verify start ready activate" ]]
  if grep -Eq '^create (.* )?(-[pP]|--publish|TLS_)' "$CALLS"; then exit 1; fi
  grep -Fxq 'rename candidate shaller-server' "$CALLS"
  grep -Fxq 'start candidate' "$CALLS"
  grep -q '^exec candidate node ' "$CALLS"
}

grep -Fq "booleanParam(name: 'SNAPSHOT', defaultValue: false" Jenkinsfile
test -f ci/ssh/Dockerfile
grep -Fq "dir 'ci/ssh'" Jenkinsfile
grep -Fq 'additionalBuildArgs "--build-arg AGENT_UID=' Jenkinsfile
grep -Fq 'reuseNode true' Jenkinsfile
grep -Fq "args '--add-host=host.docker.internal:host-gateway'" Jenkinsfile
grep -Fq "usernamePassword(credentialsId: 'gdp-docker-common-credentials'" Jenkinsfile
grep -Fq "usernameVariable: 'DOCKERHUB_USERNAME'" Jenkinsfile
grep -Fq "passwordVariable: 'DOCKERHUB_PASSWORD'" Jenkinsfile
grep -Fq "sshUserPrivateKey(credentialsId: 'shaller-prod-ssh'" Jenkinsfile
grep -Fq "file(credentialsId: 'shaller-prod-known-hosts', variable: 'PROD_KNOWN_HOSTS')" Jenkinsfile
grep -Fq 'bash ci/deploy-ssh.sh "$SNAPSHOT"' Jenkinsfile
export EXISTING='' FAIL='' SCHEMA=empty
reset_calls() {
  : > "$CALLS"
  rm -f "$CALLS.commit"
}

if PROD_HOST='' bash ci/deploy-ssh.sh false; then exit 1; fi
if PROD_HOST='-oProxyCommand=bad' bash ci/deploy-ssh.sh false; then exit 1; fi
if PROD_PORT=65536 bash ci/deploy-ssh.sh false; then exit 1; fi
if PROD_KEY="$temp/missing" bash ci/deploy-ssh.sh false; then exit 1; fi
if PROD_KNOWN_HOSTS="$temp/missing" bash ci/deploy-ssh.sh false; then exit 1; fi
[[ ! -s $CALLS.ssh && ! -s $CALLS ]]
status=0
FAIL=ssh bash ci/deploy-ssh.sh false || status=$?
[[ $status == 255 && ! -s $CALLS ]]

SHALLER_DIR='' bash -x ci/deploy-ssh.sh false > "$temp/log" 2>&1
if grep -Fq "$DOCKERHUB_PASSWORD" "$temp/log" "$CALLS" "$CALLS.ssh"; then exit 1; fi
[[ -z $(ls -A "$TMPDIR") ]]
check_server latest
if grep -Fq 'fixture-secret' "$temp/log" "$CALLS" "$CALLS.ssh"; then exit 1; fi
if grep -q -- '--mount type=bind' "$CALLS"; then exit 1; fi
if grep -q 'previous' "$CALLS"; then exit 1; fi

reset_calls
FAIL=legacy-audit bash ci/deploy-ssh.sh false
grep -Fxq 'rename candidate shaller-server' "$CALLS"
if grep -q -- 'src=shaller-audit' "$CALLS"; then exit 1; fi

export EXISTING=shaller-server SCHEMA=legacy
echo 'GOOGLE_APPLICATION_CREDENTIALS=/run/shaller/firebase.json' >> "$temp/server.env"
reset_calls
PROD_HOST=target.example PROD_PORT=2222 SHALLER_NETWORK=bridge bash ci/deploy-ssh.sh true
check_server latest-SNAPSHOT "stop "
grep -Fq -- "--mount type=bind,src=$temp/secrets/firebase.json,dst=/run/shaller/firebase.json,readonly" "$CALLS"
grep -Fxq 'rename shaller-server shaller-previous' "$CALLS"
grep -Fxq 'stop -t 60 shaller-previous' "$CALLS"
grep -Fxq 'rm shaller-previous' "$CALLS"

# Failure before stopping the old server must leave it untouched.
for failure in network login pull outdated config create offline drift; do
  reset_calls
  if FAIL=$failure bash ci/deploy-ssh.sh false; then exit 1; fi
  [[ -z $(ls -A "$TMPDIR") && ! -e $temp/.deploy && ! -e $CALLS.commit ]]
  if [[ $failure == login ]] && grep -q '^pull ' "$CALLS"; then exit 1; fi
  if grep -Eq '^(rename|stop|start) |migrate.ts$' "$CALLS"; then exit 1; fi
done

# Backup/restore failure never starts a migration. If the transaction failed
# and schema status remained unchanged, bring back the original server.
for failure in rename-hup backup restore sync migrate; do
  reset_calls
  if FAIL=$failure bash ci/deploy-ssh.sh false; then exit 1; fi
  [[ ! -e $temp/.deploy && ! -e $CALLS.commit ]]
  grep -Fxq 'rename shaller-previous shaller-server' "$CALLS"
  grep -Fxq 'start shaller-server' "$CALLS"
  if grep -q '^start candidate' "$CALLS"; then exit 1; fi
  if [[ $failure == migrate ]]; then
    [[ $(grep -c 'migrate.ts status$' "$CALLS") == 2 ]]
  elif grep -q 'migrate.ts$' "$CALLS"; then exit 1; fi
done

# Incompatible or ambiguous commit: preserve previous stopped, no automatic
# DB restore, block retry until the operator inspects and resolves the state.
for failure in verify start probe lost-commit interrupt; do
  reset_calls
  if FAIL=$failure bash ci/deploy-ssh.sh true; then exit 1; fi
  [[ -e $CALLS.commit && -d $temp/.deploy && ! -e $temp/.deploy/pg.env && ! -e $temp/.deploy/server.env ]]
  [[ -s $temp/$(cat "$temp/.deploy/backup")/SHA256SUMS ]]
  if grep -Eq '^start shaller-|^rename shaller-previous|^rm shaller-previous' "$CALLS"; then exit 1; fi
  if [[ $failure == verify ]] && grep -q '^start candidate' "$CALLS"; then exit 1; fi
  reset_calls
  if bash ci/deploy-ssh.sh true; then exit 1; fi
  [[ ! -s $CALLS ]]
  mv "$temp/.deploy" "$temp/interrupted-$failure"
done

# A second deployment cannot race the first at the backup boundary.
mkfifo "$temp/backup-gate"
FAIL=hold-backup bash ci/deploy-ssh.sh false &
first=$!
for attempt in {1..100}; do
  if [[ -f $temp/holding ]]; then break; fi
  /bin/sleep 0.05
done
[[ -f $temp/holding ]]
if bash ci/deploy-ssh.sh true; then exit 1; fi
echo release > "$temp/backup-gate"
wait "$first"
[[ $(grep -c 'migrate.ts$' "$CALLS") == 1 && ! -e $temp/.deploy ]]

export SCHEMA=current
reset_calls
if FAIL=both-unready bash ci/deploy-ssh.sh true; then exit 1; fi
[[ -d $temp/.deploy ]]
if grep -q '^start shaller-server' "$CALLS"; then exit 1; fi
mv "$temp/.deploy" "$temp/both-unready"
for current in shaller-server shaller-web; do
  reset_calls
  if EXISTING=$current FAIL=probe bash ci/deploy-ssh.sh true; then exit 1; fi
  grep -Fxq "rename $current shaller-previous" "$CALLS"
  grep -Fxq 'rm -f candidate' "$CALLS"
  grep -Fxq "rename shaller-previous $current" "$CALLS"
  grep -Fxq "start $current" "$CALLS"
  [[ $(grep -c 'migrate.ts verify$' "$CALLS") == 2 ]]
done
[[ ! -e $CALLS.local ]]

reset_calls
EXISTING=shaller-web bash ci/deploy.sh false
check_server latest "stop "
grep -Fxq 'rename shaller-web shaller-previous' "$CALLS"
grep -Fxq 'rm shaller-previous' "$CALLS"
reset_calls
bash ci/deploy-ssh.sh false
check_server latest "stop "

reset_calls
if EXISTING=$'shaller-web\nshaller-server' bash ci/deploy.sh false; then exit 1; fi
if grep -Eq '^(create|rename|stop|rm|start) ' "$CALLS"; then exit 1; fi

: > "$CALLS"
if bash ci/deploy.sh invalid; then exit 1; fi
if DOCKERHUB_REPOSITORY=other.registry/demo bash ci/deploy.sh false; then exit 1; fi
if DOCKERHUB_USERNAME='' bash ci/deploy.sh false; then exit 1; fi
if DOCKERHUB_PASSWORD='' bash ci/deploy.sh false; then exit 1; fi
[[ ! -s $CALLS ]]
reset_calls
echo 'APP_ORIGIN=http://study.example' > "$temp/server.env"
if bash ci/deploy.sh false; then exit 1; fi
if grep -Eq '^(create|rename|stop|rm|start) ' "$CALLS"; then exit 1; fi
echo 'Server deployment checks passed'
