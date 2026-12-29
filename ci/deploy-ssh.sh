#!/usr/bin/env bash
set +x
set -euo pipefail

: "${PROD_HOST:?}" "${PROD_USER:?}" "${PROD_KEY:?}" "${PROD_KNOWN_HOSTS:?}"
: "${DOCKERHUB_REPOSITORY:?}" "${DOCKERHUB_USERNAME:?}" "${DOCKERHUB_PASSWORD:?}"
export -n DOCKERHUB_USERNAME DOCKERHUB_PASSWORD

port=${PROD_PORT:-22}
if [[ ! $PROD_HOST =~ ^[a-zA-Z0-9:][a-zA-Z0-9_.:-]*$ ||
      ! $port =~ ^[1-9][0-9]{0,4}$ ]] || (( port > 65535 )); then
  echo 'Invalid PROD_HOST or PROD_PORT' >&2
  exit 1
fi
if [[ ! -s $PROD_KEY || ! -s $PROD_KNOWN_HOSTS ]]; then
  echo 'Missing SSH key or known_hosts file' >&2
  exit 1
fi

# Bash parses the complete block before reading the NUL-delimited values.
# Keep Docker Hub credentials out of shell code and SSH arguments.
{
  cat <<'REMOTE'
set +x
set -eu
{
  IFS= read -r -d '' snapshot
  IFS= read -r -d '' SHALLER_DIR
  IFS= read -r -d '' DOCKERHUB_REPOSITORY
  IFS= read -r -d '' DOCKERHUB_USERNAME
  IFS= read -r -d '' DOCKERHUB_PASSWORD
  set -- "$snapshot"
  # Use the SSH target's local Docker daemon even if the account uses another context.
  unset DOCKER_HOST
  export DOCKER_CONTEXT=default
REMOTE
  cat ci/deploy.sh
  printf '\n}\n'
  printf '%s\0' "${1:?}" "${SHALLER_DIR:-}" "$DOCKERHUB_REPOSITORY" "$DOCKERHUB_USERNAME" "$DOCKERHUB_PASSWORD"
} | ssh -F /dev/null -T -o BatchMode=yes -o ConnectTimeout=15 -o ServerAliveInterval=15 -o ServerAliveCountMax=3 -o IdentitiesOnly=yes -i "$PROD_KEY" \
  -o StrictHostKeyChecking=yes -o GlobalKnownHostsFile=/dev/null \
  -o "UserKnownHostsFile=\"$PROD_KNOWN_HOSTS\"" \
  -p "$port" -l "$PROD_USER" -- "$PROD_HOST" 'bash -s'
