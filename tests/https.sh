#!/usr/bin/env bash
# Run after npm run build, from repository root.
set -eu
temp=$(mktemp -d)
export PORT=${TEST_PORT:-17443}
export TLS_CERT_PATH="$temp/cert.pem" TLS_KEY_PATH="$temp/key.pem"
openssl req -x509 -newkey rsa:2048 -nodes -days 1 -subj /CN=localhost \
  -addext subjectAltName=DNS:localhost -keyout "$TLS_KEY_PATH" -out "$TLS_CERT_PATH" 2>/dev/null
node apps/web/server.mjs &
pid=$!
trap 'kill "$pid" 2>/dev/null || true; rm -rf "$temp"' EXIT
curl --silent --show-error --retry 15 --retry-connrefused --retry-delay 1 \
  --cacert "$TLS_CERT_PATH" --dump-header "$temp/headers" --output "$temp/body" \
  "https://localhost:$PORT/__missing_page__"
grep -Ei '^HTTP/[^ ]+ 404' "$temp/headers"
grep -Ei '^Referrer-Policy: no-referrer' "$temp/headers"
grep -qi '<html' "$temp/body"
