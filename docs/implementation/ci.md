# GitHub Actions 릴리스와 Jenkins 서버 배포

두 작업은 각각 수동으로 실행한다. [GitHub Actions](../../.github/workflows/release.yml)가 서버 이미지를 Docker Hub에 게시하고 서명한 Android APK를 GitHub Release에 첨부한다. 릴리스 결과를 확인한 뒤 [Jenkins](../../Jenkinsfile)에서 서버만 배포한다.

## CI 최초 설정

1. Docker Hub에 서버 저장소를 만든다. **Settings → General → Tag mutability settings**에서 [Specific tags are immutable](https://docs.docker.com/docker-hub/repos/manage/hub-images/immutable-tags/)을 선택하고 `^[0-9]+\.[0-9]+\.[0-9]+$`를 저장한다. 정규 버전만 잠그고 스냅샷과 두 최신 태그는 갱신할 수 있게 둔다.
2. 저장소에서 Actions를 활성화한다. 워크플로의 `GITHUB_TOKEN`에 `contents: write`가 필요하다. 브랜치·태그 규칙이 이 작업의 `main` 버전 커밋과 Git 태그 생성, 릴리스 게시를 허용하는지 확인한다.
3. **Settings → Secrets and variables → Actions**에 다음 값을 등록한다. 서명 키와 Firebase 설정은 저장소에 커밋하지 않는다.

| 구분 | 이름 | 값 |
| --- | --- | --- |
| 변수 | `DOCKERHUB_REPOSITORY` | 호스트와 태그를 뺀 `namespace/repository` |
| 변수 | `APP_ORIGIN` | 서버와 동일한 소문자 HTTPS 출처. 예시 `https://study.example.org` |
| 시크릿 | `DOCKERHUB_USERNAME`, `DOCKERHUB_TOKEN` | Docker Hub 사용자명과 대상 저장소 조회·게시용 개인 액세스 토큰 |
| 시크릿 | `ANDROID_KEYSTORE_BASE64`, `ANDROID_STORE_PASSWORD`, `ANDROID_KEY_ALIAS`, `ANDROID_KEY_PASSWORD` | [Android 서명 설정](../../apps/mobile/README.md)에 따른 키 저장소의 한 줄 Base64 값과 서명 정보 |
| 선택 시크릿 | `GOOGLE_SERVICES_JSON_BASE64` | 앱 푸시를 사용할 때 Android 클라이언트용 google-services.json의 한 줄 Base64 값 |

## 릴리스 실행과 확인

**Actions → Release → Run workflow**에서 `main`을 선택하고 `version`에 `0.0.33` 또는 `0.0.34-SNAPSHOT`처럼 입력한다. 숫자 세 부분에 불필요한 앞자리 0을 붙이거나 `v`로 시작하면 실패한다. 워크플로는 한 번에 하나씩 실행한다.

1. [이미지 게시 스크립트](../../ci/image.mjs)가 버전과 기존 태그를 확인한다. [VERSION](../../VERSION)이 바뀌면 해당 파일만 로컬에 커밋하고, 같으면 기존 커밋을 사용한다.
2. 타입 검사와 테스트 후 [서명 스크립트](../../ci/android.sh)가 입력값을 앱의 `versionName`으로 사용해 APK를 만들고 서명을 검증한다. [서버 이미지](../../apps/web/Dockerfile)는 해당 커밋의 `git archive`로 빌드하므로 APK와 임시 서명 파일은 포함되지 않는다.
3. APK를 Actions 아티팩트로 7일간 보관하도록 설정한다. 실행 중 `main`이 바뀌었거나 Git 태그가 이미 있으면 게시를 중단한다. 그 외에는 `main`과 Git 태그를 한 번에 갱신한 후 Docker Hub 태그를 다시 확인하고 이미지를 게시한다.
4. 정규 릴리스는 `v0.0.33`처럼, 스냅샷은 실행마다 `v0.0.34-SNAPSHOT-<run_id>.<run_attempt>` 형식의 사전 릴리스로 게시한다. GitHub Release에 `shaller-<Git 태그>.apk`가 있고 Git 태그의 SHA가 릴리스 본문 및 이미지의 `org.opencontainers.image.revision`과 일치하는지 확인한다.

### Docker Hub 태그 예시

버전 태그는 입력값 그대로다. 정규 버전은 중복을 거부하고 스냅샷은 덮어쓸 수 있다. `latest`는 가장 높은 정규 버전, `latest-SNAPSHOT`은 스냅샷을 포함한 가장 높은 버전이다. 각 숫자를 순서대로 비교하며 같은 번호에서는 정규 버전이 우선한다.

| 빈 저장소부터 순서대로 입력 | `latest` | `latest-SNAPSHOT` |
| --- | --- | --- |
| `0.0.33` | `0.0.33` | `0.0.33` |
| `0.0.34-SNAPSHOT` 두 번 | `0.0.33` | 두 번째 `0.0.34-SNAPSHOT` |
| `0.0.34` | `0.0.34` | `0.0.34` |
| `0.0.32` | `0.0.34` | `0.0.34` |

### 게시 중단 시 복구

Git, Docker Hub, GitHub Release는 각각 결과가 남는다. 배포를 보류하고 실패한 실행의 SHA와 각 게시 대상을 대조한다.

| 확인한 상태 | 조치 |
| --- | --- |
| Git 태그 생성 전 실패 | 설정과 빌드 오류를 수정하고 최신 `main`에서 새로 실행한다. |
| Git 태그는 있고 버전 이미지가 없음 | Docker Hub 인증과 권한을 확인한다. 정규 버전은 새 번호로 실행한다. 스냅샷은 같은 버전으로 새로 실행할 수 있다. |
| 버전 이미지만 게시되고 최신 태그 갱신 실패 | 다른 게시를 멈추고 전체 버전 목록을 다시 비교한다. 누락된 최신 태그만 해당 최고 버전 이미지에 붙여 게시하고 digest 일치를 확인한다. 정규 버전 이미지를 덮어쓰지 않는다. |
| 릴리스 또는 APK 누락 | 같은 SHA의 Git 태그와 이미지를 확인하고 해당 실행의 보관 APK로 릴리스 초안 또는 첨부를 마무리한다. 원본을 확인할 수 없으면 새 릴리스를 만든다. |

## Jenkins 서버 배포

1. **Pipeline script from SCM**으로 신뢰하는 `main`의 루트 `Jenkinsfile`을 지정한다. 대상 Linux 호스트에 `docker-host` 라벨을 붙인다. 에이전트 계정에 Git, Bash, curl, Docker CLI와 로컬 데몬 접근 권한을 준비한다. 비공개 이미지라면 에이전트 계정에서 읽기 전용 토큰으로 Docker Hub에 미리 로그인한다.
2. Jenkins 환경 변수 `DOCKERHUB_REPOSITORY`를 CI와 일치시킨다. `SHALLER_NETWORK`는 PostgreSQL에 접근 가능한 Docker 네트워크로 지정한다. 기본값은 `bridge`다. 배포 전 [운영 절차](operations.md)에 따라 쓰기 중단, 백업과 필요한 스키마 마이그레이션을 별도로 마친다.
3. Jenkins 환경 변수 `SHALLER_DIR`이 가리키는 호스트 디렉터리(기본 `/srv/shaller`)에 다음 파일을 준비한다. [서버 환경 설정](../../apps/web/README.md)을 참고해 접근 권한을 제한한다.

| 경로 | 내용 |
| --- | --- |
| `server.env` | 한 줄에 `이름=값` 하나씩 작성한다. `DATABASE_URL`, CI와 같은 `APP_ORIGIN`, `ANDROID_ORIGIN=https://localhost`를 설정한다. |
| `secrets/fullchain.pem`, `secrets/privkey.pem` | 컨테이너의 `node` 사용자가 읽을 수 있는 인증서 체인과 개인 키. `secrets`는 `/run/shaller`에 읽기 전용으로 마운트된다. |
| `secrets/firebase.json` (선택) | 푸시용 서버 서비스 계정. 사용 시 `server.env`에 `GOOGLE_APPLICATION_CREDENTIALS=/run/shaller/firebase.json`과 `PUSH_TOKEN_KEY`도 설정한다. |

**Build with Parameters**에서 `SNAPSHOT`을 끄면 기본값 `false`로 `latest`를, 켜면 `true`로 `latest-SNAPSHOT`을 가져온다. [배포 스크립트](../../ci/deploy.sh)는 새 컨테이너를 생성한 뒤 기존 서버를 중지하고 `shaller-web`을 `443:443`으로 실행한다.

호스트에서 실제 도메인을 로컬 443 포트로 연결해 TLS와 `/api/v1/csrf` 응답을 확인한다. 성공하면 이전 컨테이너를 제거한다. 이 검사는 DB 연결을 확인하지 않으므로 외부에서 로그인도 시험한다. 기동 또는 HTTPS 검사 실패 시 이전 컨테이너 상태 복구를 시도한다. `shaller-previous`가 남으면 두 컨테이너와 DB 상태를 점검하고 복구를 마친 뒤 다시 실행한다.

## 검증 절차

저장소 루트에서 Node.js 24로 `node --test tests/image.test.mjs`를 실행하면 버전 우선순위, 중복 거부와 조회 실패 처리가 통과해야 한다. `bash tests/deploy.sh`는 두 태그 선택과 교체 실패 복구를 모의 실행하고 `Server deployment checks passed`로 끝나야 한다. 실제 게시 시험은 [릴리스 검증 사례](../../tests/release.md)에 따라 별도 테스트 저장소에서 수행한다.
