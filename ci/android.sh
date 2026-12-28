#!/bin/sh
set -eu
: "${APP_ORIGIN:?}" "${KEYSTORE_BASE64:?}" "${STORE_PASSWORD:?}" "${KEY_ALIAS:?}" "${KEY_PASSWORD:?}"

umask 077
keys=$(mktemp -d)
trap 'rm -rf "$keys"' EXIT
export KEYSTORE="$keys/release.jks"
printf '%s' "$KEYSTORE_BASE64" | base64 --decode > "$KEYSTORE"
if [ -n "${GOOGLE_SERVICES_JSON_BASE64:-}" ]; then
  export GOOGLE_SERVICES_JSON="$keys/google-services.json"
  printf '%s' "$GOOGLE_SERVICES_JSON_BASE64" | base64 --decode > "$GOOGLE_SERVICES_JSON"
fi
unset KEYSTORE_BASE64 GOOGLE_SERVICES_JSON_BASE64

# Seconds since 2020-01-01 UTC also increase on re-runs of the same workflow.
version_code=$(( $(date +%s) - 1577836800 ))
cd apps/mobile/android
./gradlew --no-daemon :app:assembleRelease \
  -PversionName="$APP_VERSION" -PversionCode="$version_code"
apk=app/build/outputs/apk/release/app-release.apk
apksigner verify "$apk"
mkdir -p "$GITHUB_WORKSPACE/dist"
cp "$apk" "$GITHUB_WORKSPACE/dist/shaller-$RELEASE_TAG.apk"
