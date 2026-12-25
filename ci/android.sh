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
apksigner verify "$apk"
cp "$apk" "$WORKSPACE/dist/shaller-$RELEASE_TAG.apk"
