#!/usr/bin/env bash
# Run from the repository root after npm run build.
set -euo pipefail
export PORT=${TEST_PORT:-17300}
export APP_ORIGIN=https://study.example
export DATABASE_URL=${TEST_DATABASE_URL:-postgresql://127.0.0.1:1/test}
node apps/web/server.mjs &
pid=$!
trap 'kill "$pid" 2>/dev/null || true; wait "$pid" 2>/dev/null || true' EXIT

url="http://127.0.0.1:$PORT"
response=$(curl --noproxy '*' -isf --max-time 5 --retry 15 --retry-connrefused --retry-delay 1 \
  -H 'Host: study.example' -H 'X-Forwarded-Proto: https' "$url/api/v1/csrf") || {
  echo 'HTTP startup check failed' >&2
  exit 1
}
kill -0 "$pid"
grep -Eqi '^Set-Cookie: __Host-shaller-csrf=.*; Secure; HttpOnly; SameSite=Lax' <<< "$response"
grep -q '"csrf":' <<< "$response"

missing=$(curl --noproxy '*' -isS --max-time 5 "$url/__missing_page__")
grep -Eq '^HTTP/[^ ]+ 404' <<< "$missing"
grep -Eqi '^Referrer-Policy: no-referrer' <<< "$missing"
grep -qi '<html' <<< "$missing"
echo 'HTTP and secure cookie checks passed'
