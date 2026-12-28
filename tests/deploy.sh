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
echo 'APP_ORIGIN=https://study.example' > "$temp/server.env"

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
  TARGET_DIR="$target" CALLS="$CALLS" EXISTING="$EXISTING" FAIL="$FAIL" bash -c "${!#}"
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
  create) [[ $FAIL != create ]] || exit 1; echo candidate ;;
  exec) [[ $2 == candidate && $3 == node && $* == *'http://127.0.0.1:${process.env.PORT}/api/v1/csrf'* && $FAIL != probe ]] ;;
  ps) echo "$EXISTING" ;;
  inspect) echo true ;;
  rename|start|stop|rm) ;;
  *) echo "Unexpected command $*" >&2; exit 1 ;;
esac
MOCK
printf '#!/bin/sh\nexit 0\n' > "$temp/sleep"
chmod +x "$temp"/{ssh,docker,sleep}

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
export EXISTING='' FAIL=''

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
if grep -q -- '--mount' "$CALLS"; then exit 1; fi
if grep -q 'previous' "$CALLS"; then exit 1; fi

export EXISTING=shaller-server
echo 'GOOGLE_APPLICATION_CREDENTIALS=/run/shaller/firebase.json' >> "$temp/server.env"
: > "$CALLS"
PROD_HOST=target.example PROD_PORT=2222 SHALLER_NETWORK=bridge bash ci/deploy-ssh.sh true
check_server latest-SNAPSHOT
grep -Fq -- "--mount type=bind,src=$temp/secrets/firebase.json,dst=/run/shaller/firebase.json,readonly" "$CALLS"
grep -Fxq 'rename shaller-server shaller-previous' "$CALLS"
grep -Fxq 'stop -t 60 shaller-previous' "$CALLS"
grep -Fxq 'rm shaller-previous' "$CALLS"

: > "$CALLS"
if FAIL=network bash ci/deploy-ssh.sh false; then exit 1; fi
[[ $(cat "$CALLS") == 'network inspect app-services shaller-net' ]]

for failure in login pull create; do
  : > "$CALLS"
  if FAIL=$failure bash ci/deploy-ssh.sh false; then exit 1; fi
  [[ -z $(ls -A "$TMPDIR") ]]
  if [[ $failure == login ]] && grep -q '^pull ' "$CALLS"; then exit 1; fi
  if grep -Eq '^(rename|stop|rm|start) ' "$CALLS"; then exit 1; fi
done

for current in shaller-server shaller-web; do
  : > "$CALLS"
  if EXISTING=$current FAIL=probe bash ci/deploy-ssh.sh true; then exit 1; fi
  grep -Fxq "rename $current shaller-previous" "$CALLS"
  grep -Fxq 'rm -f candidate' "$CALLS"
  grep -Fxq "rename shaller-previous $current" "$CALLS"
  grep -Fxq "start $current" "$CALLS"
done
[[ ! -e $CALLS.local ]]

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
if DOCKERHUB_USERNAME='' bash ci/deploy.sh false; then exit 1; fi
if DOCKERHUB_PASSWORD='' bash ci/deploy.sh false; then exit 1; fi
echo 'APP_ORIGIN=http://study.example' > "$temp/server.env"
if bash ci/deploy.sh false; then exit 1; fi
[[ ! -s $CALLS ]]
echo 'Server deployment checks passed'
