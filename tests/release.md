# GitHub Actions 수동 릴리스 검증

저장소 루트에서 `actionlint .github/workflows/release.yml`과 `sh -n ci/android.sh`가 오류 없이 끝나야 한다.
실제 게시 검증은 테스트용 GitHub 저장소와 비어 있는 Docker Hub 저장소에서만 수행한다. 테스트용 서명 키와 [Android 설정](../apps/mobile/README.md), Actions 변수 `DOCKERHUB_REPOSITORY` 및 시크릿 `DOCKERHUB_USERNAME`, `DOCKERHUB_TOKEN`을 준비한다. 테스트 저장소의 `main`과 태그에 Actions가 쓸 수 있어야 한다.

| 실행 | 기대 결과 |
| --- | --- |
| 브랜치 push 후 다른 브랜치에서 Release를 수동 실행 | 자동 실행되지 않고 수동 작업은 건너뛴다. |
| `main`에서 `v0.0.33`, `0.00.33`, `0.0.33-snapshot` 각각 입력 | 최초 버전 검사에서 실패하고 원격에 변화가 없다. |
| 유효한 버전과 틀린 키 암호로 실행 | 서명 단계에서 실패하고 원격에 변화가 없다. |
| `main`에서 `0.0.33` 실행 | `VERSION`만 변경한 커밋과 `v0.0.33` Git 태그 SHA가 같다. Docker Hub의 `:0.0.33`, `:latest`, `:latest-SNAPSHOT`은 동일 서버 이미지이며 OCI version 및 revision 라벨은 각각 입력값과 해당 SHA이다. |
| 정규 릴리스 APK 다운로드 | `apksigner verify --print-certs shaller-v0.0.33.apk`로 테스트 키 지문이 확인된다. `apkanalyzer manifest version-name shaller-v0.0.33.apk`는 `0.0.33`이다. 실행 보관본과 SHA-256이 같다. 서버 이미지에는 APK, 키 저장소, Firebase 설정이 없다. |
| `0.0.33` 재실행 | 중복을 거부하며 태그, 이미지와 APK가 바뀌지 않는다. |
| `0.0.34-SNAPSHOT`으로 두 번 새 실행 | 두 번째에는 빈 커밋이 생기지 않는다. `v0.0.34-SNAPSHOT` 태그와 사전 릴리스가 하나씩이고 릴리스 ID는 같다. 첨부된 `shaller-v0.0.34-SNAPSHOT.apk` 한 개는 두 번째 보관본과 SHA-256이 같다. versionName은 입력값, versionCode는 첫 번째보다 크다. 서버의 스냅샷 태그와 `latest-SNAPSHOT`만 갱신된다. |
| `main`에 새 커밋을 추가한 뒤 `0.0.34-SNAPSHOT` 재실행 | 같은 사전 릴리스의 APK가 교체된다. 태그, 릴리스 본문과 서버 이미지의 revision이 새 커밋 SHA와 일치한다. |
| `0.0.35-SNAPSHOT` 실행 | 별도 태그와 사전 릴리스가 생성되고 `v0.0.34-SNAPSHOT`의 태그, 본문과 APK는 유지된다. |
| 새 버전 실행 중 빌드가 끝나기 전에 테스트 저장소의 `main` 변경 | 버전 커밋과 태그 게시가 중단되고 새 변경이 유지된다. 이미지와 릴리스가 게시되지 않는다. |
