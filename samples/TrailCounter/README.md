# Trail Counter

Shaller와 의존성을 공유하지 않는 독립 Android 샘플입니다. Pine Ridge 등산로의 체크포인트 5개를 기록하고 완주 후 다시 시작할 수 있습니다.

## 실행

Android Studio에서 이 폴더를 열거나 JDK 17 또는 21, Android SDK 35, Build Tools 35.0.0을 설치한 환경에서 실행합니다. SDK 경로는 `ANDROID_HOME` 또는 `local.properties`의 `sdk.dir`로 지정합니다.

```sh
./gradlew assembleDebug
```

## Android 화면 테스트

잠금이 풀린 API 26 이상 테스트용 에뮬레이터 한 대를 연결하고 `adb`를 PATH에 추가합니다. 화면 전체를 캡처하므로 개인 알림이 뜨지 않는 환경을 사용합니다.

```sh
./test-android.sh
```

스크립트는 디버그 앱과 테스트 APK를 설치하고 AndroidJUnitRunner로 테스트를 실행합니다. 버튼을 누를 때마다 진행 상태를 확인하고, 3번째 체크포인트에서 Activity 재생성 후 상태 유지 여부를 검사합니다. 완주 후 다시 시작하면 진행도가 0으로 돌아오는지도 확인합니다.

테스트 중 UiAutomation으로 캡처한 화면은 성공 시 `screenshots/` 아래에 `start.png`, `progress.png`, `complete.png`로 저장됩니다. 이 폴더는 Git에서 제외됩니다.

## 에뮬레이터 없이 Android 화면 테스트

```sh
./gradlew testDebugUnitTest
```

Robolectric의 네이티브 그래픽 모드에서 Android API 34의 Activity를 실행합니다. 체크포인트 진행, Activity 재생성, 완주와 재시작을 확인하고 앱 콘텐츠를 360 × 640 px로 렌더링해 `app/build/screenshots/`에 저장합니다. 시스템 UI와 실제 기기 입력은 검증 범위에서 제외됩니다. 결과 파일을 다시 생성하려면 `--rerun-tasks`를 추가합니다.
