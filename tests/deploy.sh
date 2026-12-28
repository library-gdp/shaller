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
  network) [[ $* == 'network inspect app-services' && $FAIL != network ]] ;;
  login)
    [[ $* == 'login --username reader --password-stdin' ]]
    [[ $(cat) == 'test pass$word' ]]
    [[ $DOCKER_CONFIG == "$TMPDIR/"* ]]
    touch "$DOCKER_CONFIG/logged-in"
    [[ $FAIL != login ]]
    ;;
  pull) [[ -f $DOCKER_CONFIG/logged-in && $FAIL != pull ]] ;;
  create) [[ $FAIL != create ]] || exit 1; echo candidate ;;
  ps) echo "$EXISTING" ;;
  inspect) echo true ;;
  rename|start|stop|rm) ;;
  *) echo "Unexpected command $*" >&2; exit 1 ;;
esac
MOCK
cat > "$temp/curl" <<'MOCK'
#!/usr/bin/env bash
[[ $FAIL != probe ]] || exit 1
echo '{"csrf":"ok"}'
MOCK
printf '#!/bin/sh\nexit 0\n' > "$temp/sleep"
chmod +x "$temp"/{docker,curl,sleep}

grep -Fq "booleanParam(name: 'SNAPSHOT', defaultValue: false" Jenkinsfile
grep -Fq "usernamePassword(credentialsId: 'gdp-docker-common-credentials'" Jenkinsfile
grep -Fq "usernameVariable: 'DOCKERHUB_USERNAME'" Jenkinsfile
grep -Fq "passwordVariable: 'DOCKERHUB_PASSWORD'" Jenkinsfile
grep -Fq 'bash ci/deploy.sh ${params.SNAPSHOT}' Jenkinsfile
export EXISTING='' FAIL=''
bash -x ci/deploy.sh false > "$temp/log" 2>&1
if grep -Fq "$DOCKERHUB_PASSWORD" "$temp/log" "$CALLS"; then exit 1; fi
[[ -z $(ls -A "$TMPDIR") ]]
grep -Fxq 'network inspect app-services' "$CALLS"
grep -Fxq 'pull docker.io/example/server:latest' "$CALLS"
grep -Eq '^create .* --network app-services -p 443:443 .* docker.io/example/server:latest$' "$CALLS"
grep -Fxq 'start candidate' "$CALLS"
if grep -q 'previous' "$CALLS"; then exit 1; fi

export EXISTING=shaller-web
: > "$CALLS"
SHALLER_NETWORK=bridge bash ci/deploy.sh true
grep -Fxq 'pull docker.io/example/server:latest-SNAPSHOT' "$CALLS"
grep -Eq '^create .* --network app-services .* docker.io/example/server:latest-SNAPSHOT$' "$CALLS"
grep -Fxq 'stop -t 60 shaller-previous' "$CALLS"
grep -Fxq 'rm shaller-previous' "$CALLS"

: > "$CALLS"
if FAIL=network bash ci/deploy.sh false; then exit 1; fi
[[ $(cat "$CALLS") == 'network inspect app-services' ]]

for FAIL in login pull create; do
  : > "$CALLS"
  if bash ci/deploy.sh false; then exit 1; fi
  [[ -z $(ls -A "$TMPDIR") ]]
  if [[ $FAIL == login ]] && grep -q '^pull ' "$CALLS"; then exit 1; fi
  if grep -Eq '^(rename|stop|rm|start) ' "$CALLS"; then exit 1; fi
done

: > "$CALLS"
if FAIL=probe bash ci/deploy.sh true; then exit 1; fi
grep -Fxq 'rm -f candidate' "$CALLS"
grep -Fxq 'rename shaller-previous shaller-web' "$CALLS"
grep -Fxq 'start shaller-web' "$CALLS"

: > "$CALLS"
if bash ci/deploy.sh invalid; then exit 1; fi
if DOCKERHUB_REPOSITORY=other.registry/demo bash ci/deploy.sh false; then exit 1; fi
if DOCKERHUB_USERNAME= bash ci/deploy.sh false; then exit 1; fi
if DOCKERHUB_PASSWORD= bash ci/deploy.sh false; then exit 1; fi
[[ ! -s $CALLS ]]
echo 'Server deployment checks passed'
