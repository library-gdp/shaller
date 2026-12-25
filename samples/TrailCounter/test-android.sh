#!/bin/sh
# Run with one booted emulator or an Android device selected via ANDROID_SERIAL.
set -eu
cd "$(dirname "$0")"

./gradlew assembleDebug assembleDebugAndroidTest
adb install -r -t app/build/outputs/apk/debug/app-debug.apk
adb install -r -t app/build/outputs/apk/androidTest/debug/app-debug-androidTest.apk

package=com.example.trailcounter
result=$(adb shell am instrument -w "$package.test/androidx.test.runner.AndroidJUnitRunner")
printf '%s\n' "$result"
printf '%s\n' "$result" | grep -q '^OK (1 test)'

mkdir -p screenshots
for state in start progress complete; do
    adb exec-out run-as "$package" cat "files/$state.png" > "screenshots/$state.png"
    test -s "screenshots/$state.png"
done
