#!/bin/sh
set -eu
export HOME="$WORKSPACE/.android-home"
mkdir -p "$HOME" dist
npm ci
cd apps/mobile
npm run build
npx --no-install cap sync android
cd android
./gradlew --no-daemon :app:assembleRelease \
  -PversionName="$APP_VERSION" -PversionCode="$BUILD_NUMBER"
apk=app/build/outputs/apk/release/app-release.apk

# Publish only the certificate fingerprint of the verified release APK.
apksigner verify --print-certs "$apk" > "$WORKSPACE/dist/certs.txt"
cp "$apk" "$WORKSPACE/dist/shaller-$RELEASE_TAG.apk"
cd "$WORKSPACE"
node --input-type=module <<'JS'
import { readFileSync, writeFileSync } from 'node:fs';
const certs = readFileSync('dist/certs.txt', 'utf8');
const digest = certs.match(/^Signer #1 certificate SHA-256 digest: ([a-f0-9]{64})$/im)?.[1];
if (!digest) throw Error('Missing release signing certificate');
const links = JSON.parse(readFileSync('apps/mobile/assetlinks.example.json', 'utf8'));
links[0].target.sha256_cert_fingerprints = [digest.toUpperCase().match(/../g).join(':')];
writeFileSync('dist/assetlinks.json', JSON.stringify(links));
JS
