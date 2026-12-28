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

access_error() {
  local user
  user=$(id -un 2>/dev/null) || user=unknown
  printf '%s (user=%s, uid=%s). Check SHALLER_DIR and host permissions. See docs/implementation/operations.md.\n' \
    "$1" "$user" "$EUID" >&2
  exit 1
}

deploy_dir=${SHALLER_DIR:-/srv/shaller}
cd -- "$deploy_dir" || access_error "Cannot enter $deploy_dir"
env_file="$PWD/server.env"
[[ -f "$env_file" ]] || access_error "Expected a regular file at $env_file"
if [[ ! -r "$env_file" ]] || ! origin=$(sed -n 's/^APP_ORIGIN=//p' "$env_file"); then
  access_error "Cannot read $env_file"
fi
[[ $origin =~ ^https://[a-z0-9.-]+$ ]] || { echo 'Invalid APP_ORIGIN in server.env' >&2; exit 1; }

options=(--pull=never --init --restart unless-stopped
  --network app-services --network shaller-net
  --env-file "$env_file" -e PORT=31765)
if grep -Fxq 'GOOGLE_APPLICATION_CREDENTIALS=/run/shaller/firebase.json' "$env_file"; then
  options+=(--mount "type=bind,src=$PWD/secrets/firebase.json,dst=/run/shaller/firebase.json,readonly")
elif [[ $? -ne 1 ]]; then
  # Only status 1 means that the optional Firebase setting is absent.
  access_error "Cannot read $env_file"
fi

# The host manages the proxy and database networks.
docker network inspect app-services shaller-net >/dev/null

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

# On the first upgrade, restore the original name if the new server fails.
server=shaller-server
current=$server
if grep -Fxq shaller-web <<< "$names"; then
  if grep -Fxq "$server" <<< "$names"; then
    echo 'Both server names are in use. Resolve the duplicate deployment first' >&2
    exit 1
  fi
  current=shaller-web
fi

candidate=$(docker create "${options[@]}" "$image")
previous=false
running=false
rollback() {
  docker rm -f "$candidate" || true
  if [[ $previous == true ]]; then
    docker rename shaller-previous "$current"
    if [[ $running == true ]]; then docker start "$current"; fi
  fi
}
trap rollback EXIT
if grep -Fxq "$current" <<< "$names"; then
  running=$(docker inspect --format '{{.State.Running}}' "$current")
  docker rename "$current" shaller-previous
  previous=true
  docker stop -t 60 shaller-previous
fi
docker rename "$candidate" "$server"
docker start "$candidate"
for attempt in {1..20}; do
  if docker exec "$candidate" node --input-type=module -e '
    const response = await fetch(`http://127.0.0.1:${process.env.PORT}/api/v1/csrf`, {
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
