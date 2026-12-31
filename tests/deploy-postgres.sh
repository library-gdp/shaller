#!/usr/bin/env bash
# TEST_SERVER_IMAGE=local/shaller:integration bash tests/deploy-postgres.sh
# Run locally with an already-built image, Docker and postgres:17. No registry or SSH.
set -euo pipefail
: "${TEST_SERVER_IMAGE:?Build apps/web/Dockerfile locally first}"
export REAL_DOCKER=$(command -v docker)
export APP_IMAGE=$("$REAL_DOCKER" image inspect --format '{{.Id}}' "$TEST_SERVER_IMAGE")
[[ -n $APP_IMAGE ]]
"$REAL_DOCKER" image inspect postgres:17 >/dev/null
temp=$(mktemp -d)
export PREFIX=smoke-${temp##*/}-
cleanup() {
  local name
  for name in shaller-server shaller-candidate shaller-previous shaller-migration shaller-backup shaller-restore db; do
    "$REAL_DOCKER" rm -fv "$PREFIX$name" >/dev/null 2>&1 || true
  done
  "$REAL_DOCKER" volume rm "${PREFIX}shaller-audit" >/dev/null 2>&1 || true
  "$REAL_DOCKER" network rm "${PREFIX}app-services" "${PREFIX}shaller-net" >/dev/null
  rm -rf "$temp"
}
trap cleanup EXIT
docker network create --internal "${PREFIX}app-services"
docker network create --internal "${PREFIX}shaller-net"
db=${PREFIX}db
docker run -d --name "$db" --network "${PREFIX}shaller-net" --network-alias db \
  -e POSTGRES_PASSWORD=local-fixture postgres:17
for attempt in {1..30}; do
  if docker exec "$db" pg_isready -q -h 127.0.0.1 -U postgres; then break; fi
  sleep 1
done
cat > "$temp/server.env" <<'ENV'
APP_ORIGIN=https://study.example
DATABASE_URL=postgresql://postgres:local-fixture@db:5432/postgres
ENV
# Intercept registry access only, namespace Docker objects and inject a bad
# archive on demand. All DB, migration and readiness checks run in containers.
cat > "$temp/docker" <<'WRAPPER'
#!/usr/bin/env bash
set -euo pipefail
case "$1" in
  login) cat >/dev/null; exit 0 ;;
  pull) exit 0 ;;
  ps) "$REAL_DOCKER" "$@" | sed -n "s/^${PREFIX}//p"; exit ;;
esac
args=()
for arg in "$@"; do
  case "$arg" in
    type=volume,src=shaller-audit,*) arg=${arg/src=shaller-audit/src=${PREFIX}shaller-audit} ;;
    app-services|shaller-net|shaller-server|shaller-candidate|shaller-previous|shaller-migration|shaller-backup|shaller-restore)
      if [[ $arg == shaller-restore && ${BAD_ARCHIVE:-} == yes ]]; then exec </dev/null; fi
      arg=$PREFIX$arg ;;
    docker.io/test/local:latest*) arg=$APP_IMAGE ;;
  esac
  args+=("$arg")
done
exec "$REAL_DOCKER" "${args[@]}"
WRAPPER
chmod +x "$temp/docker"
export PATH="$temp:$PATH" SHALLER_DIR=$temp DOCKERHUB_REPOSITORY=test/local
export DOCKERHUB_USERNAME=unused DOCKERHUB_PASSWORD=unused
server=${PREFIX}shaller-server
check_api() {
  docker exec "$server" node --input-type=module -e '
    const path = process.argv[1];
    const body = { login_id: "local-owner", password: "local-fixture" };
    if (path === "studies") Object.assign(body, {
      name: "local", nickname: "admin", weekday: 1, start_min: 120, zone: "UTC"
    });
    const response = await fetch("http://127.0.0.1:31765/api/v1/" + path, {
      method: "POST", headers: {"x-platform": "android", "content-type": "application/json"},
      body: JSON.stringify(body), signal: AbortSignal.timeout(5000)
    });
    const { me, token } = await response.json();
    if (response.status !== 201 || me.nickname !== "admin") process.exit(1);
    if (path === "studies") {
      const invite = await fetch("http://127.0.0.1:31765/api/v1/study/invite", {
        method: "POST", headers: { authorization: "Bearer " + token, "if-member": String(me.id), "if-match": "1" },
        signal: AbortSignal.timeout(5000)
      });
      if (invite.status !== 201) process.exit(1);
    }
    console.log(path, response.status);
  ' "$1"
}
bash ci/deploy.sh false
check_api studies
docker logs "$server" 2>&1 | docker exec -i "$server" node -e '
  const lines = require("node:fs").readFileSync(0, "utf8");
  if (/local-fixture|local-owner|invite_link|"actor"|"target"|study\/invite/.test(lines)) process.exit(1);
  const events = lines.split("\n").filter(line => line.startsWith("{")).map(line => JSON.parse(line));
  if (events.length !== 1 || events[0].event !== "server.listening" ||
      events[0].level !== "info" || events[0].logType !== "app") process.exit(1);
'
first=$(docker inspect --format '{{.Id}}' "$server")
if BAD_ARCHIVE=yes bash ci/deploy.sh true; then exit 1; fi
[[ $(docker inspect --format '{{.Id}}' "$server") == "$first" ]]
for attempt in {1..20}; do
  if docker exec "$server" node -e 'fetch("http://127.0.0.1:31765/api/health/ready")
    .then(r => process.exit(r.status === 200 ? 0 : 1))' 2>/dev/null; then break; fi
  sleep 1
done
check_api sessions
bash ci/deploy.sh true
[[ $(docker inspect --format '{{.Id}}' "$server") != "$first" ]]
check_api sessions
# A new server container can read the restricted audit record from the first one.
docker exec "$server" node -e '
  const fs = require("node:fs");
  const dir = process.env.SHALLER_AUDIT_DIR;
  const names = fs.readdirSync(dir).filter(name => name.endsWith(".jsonl"));
  if (names.length !== 1 || (fs.statSync(dir).mode & 0o777) !== 0o700) process.exit(1);
  const path = dir + "/" + names[0];
  const record = JSON.parse(fs.readFileSync(path, "utf8"));
  if ((fs.statSync(path).mode & 0o777) !== 0o600 ||
      record.action !== "POST study/invite" || record.status !== 201) process.exit(1);
'
[[ $(docker exec "$db" psql -U postgres -Atc 'SELECT count(*) FROM study') == 1 ]]
[[ $(find "$temp/backups" -name SHA256SUMS | wc -l) -eq 2 ]]
echo 'Docker deployment and PostgreSQL restore checks passed'
