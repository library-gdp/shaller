#!/usr/bin/env bash
set -euo pipefail
: "${PROD_HOST:?}" "${PROD_USER:?}" "${PROD_KEY:?}" "${PROD_KNOWN_HOSTS:?}"
[[ $PROD_PORT =~ ^[1-9][0-9]{0,4}$ ]] && (( PROD_PORT <= 65535 )) || exit 1
[[ $DEPLOY_IMAGE =~ ^[a-z0-9.:/_-]+@sha256:[a-f0-9]{64}$ ]] || exit 1
[[ $REVISION =~ ^[a-f0-9]{40}$ && $APP_ORIGIN =~ ^https://[a-z0-9.-]+$ ]] || exit 1
[[ $ENABLE_PUSH == true || $ENABLE_PUSH == false ]] || exit 1

# The remote Bash reads only the deployment script. Keep runtime secrets on the host.
ssh -T -o BatchMode=yes -o IdentitiesOnly=yes -i "$PROD_KEY" \
  -o StrictHostKeyChecking=yes -o "UserKnownHostsFile=\"$PROD_KNOWN_HOSTS\"" \
  -p "$PROD_PORT" -l "$PROD_USER" -- "$PROD_HOST" \
  "bash -s -- $DEPLOY_IMAGE $REVISION $APP_ORIGIN $ENABLE_PUSH" < ci/deploy.sh
