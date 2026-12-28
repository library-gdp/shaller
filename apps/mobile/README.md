# Shaller Android

Android 12(API 31) 이상과 최신 Android System WebView를 사용한다. 앱은 번들에 포함된 공용 React 화면을 로컬 출처 `https://localhost`에서 열고 지정된 서버로 HTTPS 요청을 보낸다.

## 빌드

Node.js 24, JDK 21, Android SDK 36과 Build Tools 35.0.0을 준비하고 ANDROID_HOME을 지정한다. 저장소 루트에서 실행한다.

```sh
npm ci
cd apps/mobile
npm run build
npx --no-install cap sync android
cd android
export APP_ORIGIN=https://study.example.org
./gradlew --max-workers=2 :app:assembleDebug :app:testDebugUnitTest
```

- APP_ORIGIN에는 서버와 같은 HTTPS 출처를 소문자로 지정한다. 포트, 경로와 마지막 슬래시는 생략한다. 생략 시 디버그 빌드만 허용하며 접속할 수 없는 `https://study.invalid`를 사용한다. 서버에는 `ANDROID_ORIGIN=https://localhost`를 설정한다.
- 푸시를 사용하려면 빌드 환경의 GOOGLE_SERVICES_JSON에 Firebase 프로젝트의 Android 클라이언트(`app.shaller.mobile`)용 google-services.json 절대 경로를 지정한다. 미설정 시 앱은 알림함만 사용한다. 같은 프로젝트의 서버용 서비스 계정은 서버의 GOOGLE_APPLICATION_CREDENTIALS로만 주입한다. 서버에는 32바이트 난수를 Base64로 인코딩한 PUSH_TOKEN_KEY도 설정한다.
- [GitHub Actions 릴리스](../../.github/workflows/release.yml)에서는 저장소 변수 `APP_ORIGIN`과 시크릿 `ANDROID_KEYSTORE_BASE64`, `ANDROID_STORE_PASSWORD`, `ANDROID_KEY_ALIAS`, `ANDROID_KEY_PASSWORD`를 설정한다. 푸시를 사용하면 `GOOGLE_SERVICES_JSON_BASE64`도 설정한다. 두 파일은 각각 줄바꿈 없이 Base64로 인코딩해 등록한다. 저장소에 키와 Firebase 설정 파일을 넣지 않는다.
- [서명 스크립트](../../ci/android.sh)는 Capacitor 동기화 이후에 실행한다. 입력 버전을 `versionName`으로, 2020년 1월 1일 UTC부터 경과한 초를 `versionCode`로 사용한다. 전환 전에 기존 배포 APK의 코드보다 큰지 확인한다.

## Android App Links

`apksigner verify --print-certs app-release.apk`로 서명 인증서 SHA-256 지문을 확인한다. [템플릿](assetlinks.example.json)의 값을 대문자 16진수 바이트를 콜론으로 구분한 지문으로 바꾸고 웹 서버의 `apps/web/public/.well-known/assetlinks.json`에 배치한다. 서버 시작 전에 파일을 마운트하거나 서버 빌드에 포함한다. `$APP_ORIGIN/.well-known/assetlinks.json`에서 리디렉션 없이 HTTP 200과 application/json으로 제공해야 한다. 운영 환경에 디버그 지문을 포함하지 않는다.

Android가 해당 호스트를 검증한 경우에만 앱에서 루트 경로의 초대·계정 복구 링크를 읽는다. 로그인은 ID와 비밀번호를 사용한다. 세션은 Android Keystore로 보호하고 초대 공유에는 시스템 공유 창을 사용한다. 서명이나 도메인이 다른 테스트 빌드는 별도 검증용 호스트를 사용한다. [검증 시나리오](../../tests/mobile.md)를 참고한다.
