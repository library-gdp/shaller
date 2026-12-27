#!/usr/bin/env bash
set -euo pipefail
umask 077
image=${1:?}
revision=${2:?}
origin=${3:?}
push=${4:?}
cd /srv/shaller
exec 9>deploy.lock
flock -n 9 || { echo 'Another Shaller deployment is running' >&2; exit 1; }

docker network inspect app-services shaller-net >/dev/null
docker pull "$image"
[[ $(docker image inspect -f '{{index .Config.Labels "org.opencontainers.image.revision"}}' "$image") == "$revision" ]]
db=(--network shaller-net --env-file "$PWD/postgres.env")
runtime=(-e APP_ORIGIN="$origin" -e ANDROID_ORIGIN=https://localhost -e PORT=443
  --mount "type=bind,src=$PWD/tls,dst=/tls,readonly"
  -e TLS_CERT_PATH=/tls/fullchain.pem -e TLS_KEY_PATH=/tls/privkey.pem)
if [[ $push == true ]]; then
  runtime+=(--env-file "$PWD/push.env" --mount "type=bind,src=$PWD/firebase.json,dst=/firebase.json,readonly"
    -e GOOGLE_APPLICATION_CREDENTIALS=/firebase.json)
fi

# Validate mounts as the actual service user and check schema compatibility before downtime.
pending=$(docker run --rm "${db[@]}" "${runtime[@]}" "$image" node --input-type=module -e '
  import { readFileSync, readdirSync } from "node:fs";
  import { createSecureContext } from "node:tls";
  import { pool } from "./apps/web/src/server/db/index.ts";
  const env = process.env;
  if (!env.PGDATABASE || !env.PGHOST || !env.PGUSER || env.DATABASE_URL) throw Error("Check postgres.env");
  createSecureContext({ cert: readFileSync(env.TLS_CERT_PATH), key: readFileSync(env.TLS_KEY_PATH) });
  if (env.GOOGLE_APPLICATION_CREDENTIALS) {
    JSON.parse(readFileSync(env.GOOGLE_APPLICATION_CREDENTIALS));
    if (Buffer.from(env.PUSH_TOKEN_KEY || "", "base64").length !== 32) throw Error("Invalid PUSH_TOKEN_KEY");
  }
  const files = readdirSync("apps/web/migrations").filter(f => /^\d{3}_[a-z0-9_]+\.sql$/.test(f)).sort();
  const exists = await pool.query("SELECT to_regclass($1) AS name", ["schema_migrations"]);
  const applied = exists.rows[0].name ? (await pool.query("SELECT name FROM schema_migrations ORDER BY name")).rows : [];
  if (!files.length || applied.some((r,i) => r.name !== files[i])) throw Error("Migration history mismatch");
  console.log(files.length - applied.length);
  await pool.end();
')
[[ $pending =~ ^[0-9]+$ ]]
mkdir -p backups
backup="backups/$(date -u +%Y%m%dT%H%M%SZ)-$revision.dump"
docker run --rm "${db[@]}" postgres:17-alpine pg_dump --version
previous=false
candidate=false
compatible=true
recover() {
  local status=$?
  trap - EXIT
  if (( status != 0 )); then
    if $candidate; then docker rm -f shaller-web || true; fi
    if $previous && $compatible; then
      docker rename shaller-previous shaller-web && docker start shaller-web
    else
      echo "Check schema and backup $backup before recovery" >&2
    fi
  fi
  exit "$status"
}
names=$(docker ps -a --format '{{.Names}}')
if grep -Fxq shaller-previous <<< "$names"; then
  echo 'Resolve previous interrupted deployment first' >&2
  exit 1
fi
trap recover EXIT
if grep -Fxq shaller-web <<< "$names"; then
  docker rename shaller-web shaller-previous
  previous=true
  docker stop -t 60 shaller-previous
fi
docker run --rm "${db[@]}" postgres:17-alpine pg_dump -Fc > "$backup.partial"
test -s "$backup.partial"
mv "$backup.partial" "$backup"
if (( pending > 0 )); then compatible=false; fi
docker run --rm "${db[@]}" "$image" npm run migrate
docker create --name shaller-web --init --restart unless-stopped -p 127.0.0.1:8871:443 \
  "${db[@]}" "${runtime[@]}" "$image"
candidate=true
docker network connect app-services shaller-web
docker start shaller-web
probe() {
  curl --noproxy '*' -fsS --max-time 5 --connect-to "${origin#https://}:443:127.0.0.1:8871" "$origin/$1"
}
for attempt in {1..20}; do
  if probe api/v1/csrf | grep -q '"csrf"' && probe .well-known/assetlinks.json | grep -Fq 'app.shaller.mobile'; then
    trap - EXIT
    if $previous; then docker rm shaller-previous; fi
    echo "Deployed $image"
    exit 0
  fi
  sleep 2
done
echo 'Shaller HTTPS check failed' >&2
exit 1
