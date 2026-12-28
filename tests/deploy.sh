#!/usr/bin/env bash
# Run from the repo root. No Docker daemon, network or production files needed.
set -euo pipefail
temp=$(mktemp -d)
trap 'rm -rf "$temp"' EXIT
export PATH="$temp:$PATH" CALLS="$temp/calls" SHALLER_DIR="$temp"
export DOCKERHUB_REPOSITORY=example/server
export DOCKERHUB_USERNAME=reader DOCKERHUB_PASSWORD='test pass$word'
export TMPDIR="$temp/configs" DOCKER_CONFIG="$temp/host"
mkdir "$TMPDIR" "$DOCKER_CONFIG"
echo 'APP_ORIGIN=https://study.example' > "$temp/server.env"

cat > "$temp/docker" <<'MOCK'
#!/usr/bin/env bash
set -eu
[[ -z ${DOCKERHUB_PASSWORD+x} ]]
echo "$*" >> "$CALLS"
case "$1" in
  network) [[ $* == 'network inspect app-services shaller-net' && $FAIL != network ]] ;;
  login)
    [[ $* == 'login --username reader --password-stdin' ]]
    [[ $(cat) == 'test pass$word' ]]
    [[ $DOCKER_CONFIG == "$TMPDIR/"* ]]
    touch "$DOCKER_CONFIG/logged-in"
    [[ $FAIL != login ]]
    ;;
  pull) [[ -f $DOCKER_CONFIG/logged-in && $FAIL != pull ]] ;;
  create) [[ $FAIL != create ]] || exit 1; echo candidate ;;
  exec) [[ $2 == candidate && $3 == node && $* == *'http://127.0.0.1:${process.env.PORT}/api/v1/csrf'* && $FAIL != probe ]] ;;
  ps) echo "$EXISTING" ;;
  inspect) echo true ;;
  rename|start|stop|rm) ;;
  *) echo "Unexpected command $*" >&2; exit 1 ;;
esac
MOCK
printf '#!/bin/sh\nexit 0\n' > "$temp/sleep"
chmod +x "$temp"/{docker,sleep}

check_server() {
  grep -Fxq 'network inspect app-services shaller-net' "$CALLS"
  grep -Fxq "pull docker.io/example/server:$1" "$CALLS"
  grep -Eq '^create .* --network app-services --network shaller-net .* -e PORT=31765 ' "$CALLS"
  grep -Fq -- "--env-file $SHALLER_DIR/server.env " "$CALLS"
  grep -Eq "^create .* docker[.]io/example/server:$1$" "$CALLS"
  if grep -Eq '^create (.* )?(-[pP]|--publish|TLS_)' "$CALLS"; then exit 1; fi
  grep -Fxq 'rename candidate shaller-server' "$CALLS"
  grep -Fxq 'start candidate' "$CALLS"
  grep -q '^exec candidate node ' "$CALLS"
}

grep -Fq "booleanParam(name: 'SNAPSHOT', defaultValue: false" Jenkinsfile
grep -Fq "usernamePassword(credentialsId: 'gdp-docker-common-credentials'" Jenkinsfile
grep -Fq "usernameVariable: 'DOCKERHUB_USERNAME'" Jenkinsfile
grep -Fq "passwordVariable: 'DOCKERHUB_PASSWORD'" Jenkinsfile
grep -Fq 'bash ci/deploy.sh ${params.SNAPSHOT}' Jenkinsfile
export EXISTING='' FAIL=''
bash -x ci/deploy.sh false > "$temp/log" 2>&1
if grep -Fq "$DOCKERHUB_PASSWORD" "$temp/log" "$CALLS"; then exit 1; fi
[[ -z $(ls -A "$TMPDIR") ]]
check_server latest
if grep -q -- '--mount' "$CALLS"; then exit 1; fi
if grep -q 'previous' "$CALLS"; then exit 1; fi

export EXISTING=shaller-server
echo 'GOOGLE_APPLICATION_CREDENTIALS=/run/shaller/firebase.json' >> "$temp/server.env"
: > "$CALLS"
SHALLER_NETWORK=bridge bash ci/deploy.sh true
check_server latest-SNAPSHOT
grep -Fq -- "--mount type=bind,src=$temp/secrets/firebase.json,dst=/run/shaller/firebase.json,readonly" "$CALLS"
grep -Fxq 'rename shaller-server shaller-previous' "$CALLS"
grep -Fxq 'stop -t 60 shaller-previous' "$CALLS"
grep -Fxq 'rm shaller-previous' "$CALLS"

: > "$CALLS"
if FAIL=network bash ci/deploy.sh false; then exit 1; fi
[[ $(cat "$CALLS") == 'network inspect app-services shaller-net' ]]

for failure in login pull create; do
  : > "$CALLS"
  if FAIL=$failure bash ci/deploy.sh false; then exit 1; fi
  [[ -z $(ls -A "$TMPDIR") ]]
  if [[ $failure == login ]] && grep -q '^pull ' "$CALLS"; then exit 1; fi
  if grep -Eq '^(rename|stop|rm|start) ' "$CALLS"; then exit 1; fi
done

for current in shaller-server shaller-web; do
  : > "$CALLS"
  if EXISTING=$current FAIL=probe bash ci/deploy.sh true; then exit 1; fi
  grep -Fxq "rename $current shaller-previous" "$CALLS"
  grep -Fxq 'rm -f candidate' "$CALLS"
  grep -Fxq "rename shaller-previous $current" "$CALLS"
  grep -Fxq "start $current" "$CALLS"
done

: > "$CALLS"
EXISTING=shaller-web bash ci/deploy.sh false
check_server latest
grep -Fxq 'rename shaller-web shaller-previous' "$CALLS"
grep -Fxq 'rm shaller-previous' "$CALLS"

: > "$CALLS"
if EXISTING=$'shaller-web\nshaller-server' bash ci/deploy.sh false; then exit 1; fi
if grep -Eq '^(create|rename|stop|rm|start) ' "$CALLS"; then exit 1; fi

: > "$CALLS"
if bash ci/deploy.sh invalid; then exit 1; fi
if DOCKERHUB_REPOSITORY=other.registry/demo bash ci/deploy.sh false; then exit 1; fi
if DOCKERHUB_USERNAME= bash ci/deploy.sh false; then exit 1; fi
if DOCKERHUB_PASSWORD= bash ci/deploy.sh false; then exit 1; fi
echo 'APP_ORIGIN=http://study.example' > "$temp/server.env"
if bash ci/deploy.sh false; then exit 1; fi
[[ ! -s $CALLS ]]

check_access_failure() {
  local expected=$1 user
  user=$(id -un 2>/dev/null) || user=unknown
  shift
  if env "$@" bash -x ci/deploy.sh true > "$temp/log" 2>&1; then exit 1; fi
  grep -Fq "$expected" "$temp/log"
  grep -Fq "user=$user, uid=$EUID" "$temp/log"
  if grep -Fq -e "$DOCKERHUB_PASSWORD" -e 'private-value' "$temp/log"; then exit 1; fi
  [[ ! -s $CALLS ]]
}

SHALLER_DIR="$temp/deploy host"
env_file="$SHALLER_DIR/server.env"
check_access_failure "Cannot enter $SHALLER_DIR"
mkdir "$SHALLER_DIR"
check_access_failure "Expected a regular file at $env_file"
printf 'APP_ORIGIN=https://study.example\nDATABASE_URL=private-value\n' > "$env_file"
chmod 000 "$env_file"
# Root can still read mode 000 in some environments.
if [[ ! -r $env_file ]]; then check_access_failure "Cannot read $env_file"; fi
chmod 400 "$env_file"

# A read error during the Firebase check must also stop before Docker.
mkdir "$temp/fail"
printf '#!/bin/sh\nexit 2\n' > "$temp/fail/grep"
chmod +x "$temp/fail/grep"
check_access_failure "Cannot read $env_file" PATH="$temp/fail:$PATH"
bash ci/deploy.sh true
check_server latest-SNAPSHOT
echo 'Server deployment checks passed'
