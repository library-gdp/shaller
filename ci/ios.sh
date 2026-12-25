#!/bin/sh
set -eu
mkdir -p dist
npm ci
cd apps/mobile
npm run build
npx --no-install cap sync ios
cd ios/App
archive="$WORKSPACE/App.xcarchive"
xcodebuild -project App.xcodeproj -scheme App -configuration Release \
  -destination 'generic/platform=iOS' -archivePath "$archive" \
  MARKETING_VERSION="$APP_VERSION" CURRENT_PROJECT_VERSION="$BUILD_NUMBER" archive
xcodebuild -exportArchive -archivePath "$archive" \
  -exportOptionsPlist "$EXPORT_OPTIONS" -exportPath "$WORKSPACE/export"
set -- "$WORKSPACE"/export/*.ipa
test "$#" -eq 1 && test -s "$1" || exit 1
cp "$1" "$WORKSPACE/dist/shaller-$RELEASE_TAG.ipa"
