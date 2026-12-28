#!/usr/bin/env bash
set +x
set -euo pipefail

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
origin=$(sed -n 's/^APP_ORIGIN=//p' server.env)
[[ $origin =~ ^https://[a-z0-9.-]+$ ]] || { echo 'Invalid APP_ORIGIN in server.env' >&2; exit 1; }

# The deployment host manages this shared network.
docker network inspect app-services >/dev/null

image="docker.io/$DOCKERHUB_REPOSITORY:$tag"
(
  DOCKER_CONFIG=$(mktemp -d)
  export DOCKER_CONFIG
  trap 'rm -rf "$DOCKER_CONFIG"' EXIT
  # An explicit Hub entry prevents Docker from selecting a host credential helper.
  printf '%s\n' '{"auths":{"https://index.docker.io/v1/":{}}}' > "$DOCKER_CONFIG/config.json"
  printf '%s' "$DOCKERHUB_PASSWORD" | docker login --username "$DOCKERHUB_USERNAME" --password-stdin
  docker pull "$image"
)
unset DOCKERHUB_USERNAME DOCKERHUB_PASSWORD

names=$(docker ps -a --format '{{.Names}}')
if grep -Fxq shaller-previous <<< "$names"; then
  echo 'Resolve the interrupted deployment first' >&2
  exit 1
fi

# Nginx Proxy Manager reaches shaller-web over app-services.
options=(--pull=never --init --restart unless-stopped
  --network app-services --env-file "$PWD/server.env" -e PORT=3000)
if grep -Fxq 'GOOGLE_APPLICATION_CREDENTIALS=/run/shaller/firebase.json' server.env; then
  options+=(--mount "type=bind,src=$PWD/secrets/firebase.json,dst=/run/shaller/firebase.json,readonly")
fi
candidate=$(docker create "${options[@]}" "$image")
previous=false
running=false
rollback() {
  docker rm -f "$candidate" || true
  if [[ $previous == true ]]; then
    docker rename shaller-previous shaller-web
    if [[ $running == true ]]; then docker start shaller-web; fi
  fi
}
trap rollback EXIT
if grep -Fxq shaller-web <<< "$names"; then
  running=$(docker inspect --format '{{.State.Running}}' shaller-web)
  docker rename shaller-web shaller-previous
  previous=true
  docker stop -t 60 shaller-previous
fi
docker rename "$candidate" shaller-web
docker start "$candidate"
for attempt in {1..20}; do
  if docker exec "$candidate" node --input-type=module -e '
    const response = await fetch("http://127.0.0.1:3000/api/v1/csrf", {
      signal: AbortSignal.timeout(5000), redirect: "error"
    });
    if (!response.ok || !(await response.json()).csrf) process.exit(1);
  ' 2>/dev/null; then
    trap - EXIT
    if [[ $previous == true ]]; then docker rm shaller-previous; fi
    exit 0
  fi
  sleep 2
done
echo 'Server HTTP check failed' >&2
exit 1
