# Jenkins CI와 릴리스

[구현 설계](README.md)의 Next.js 서버와 Capacitor Android 앱을 한 커밋에서 빌드한다. [Jenkinsfile](../../Jenkinsfile)은 체크아웃한 커밋이 가져온 `origin/main`과 일치할 때 릴리스를 게시하고 운영 서버에 배포한다.

## 파이프라인 흐름

```mermaid
flowchart TD
    Start["Jenkins에서 릴리스 작업 실행"] --> Prepare
    subgraph Android["Android · ANDROID_IMAGE"]
        Prepare["Prepare · 체크아웃과 버전 검증"] --> APK["Build APK · 서명과 검증"]
    end
    subgraph Server["Server and release · RELEASE_IMAGE"]
        Build["Build server image · 이미지 빌드"] --> Archive["Publish · Jenkins에 APK 보관"]
        Archive --> Tag["GitHub에 Git 태그 생성"]
        Tag --> Push["레지스트리에 서버 이미지 push"]
        Push --> Release["GitHub Release 생성과 APK 첨부"]
    end
    Release --> Deploy["Deploy Production · SSH, 백업, 마이그레이션, HTTPS 확인"]
    Prepare -.->|source.tar 전달| Build
    APK -->|성공 후 진행| Build
    APK -.->|서명된 APK 전달| Archive
```

실선은 실행 순서, 점선은 Jenkins의 `stash`와 `unstash`로 전달하는 파일을 나타낸다. 앞 단계가 실패하면 다음 단계로 진행하지 않는다. 운영 서버 배포까지 자동으로 진행한다. Android 설치는 별도 작업이다.

## 실행 환경

| 위치 | 준비할 도구와 역할 |
| --- | --- |
| Controller | Pipeline from SCM, Pipeline: Declarative, Git, Docker Pipeline, Credentials Binding을 설정한다. 실행기는 0개로 두고 작업 예약과 자격 증명 관리를 담당한다. |
| Agent 라벨 `docker-host` | Git, Docker CLI와 로컬 데몬을 설치한다. Agent 계정에 Docker 실행 권한을 부여한다. |

[Docker Pipeline](https://www.jenkins.io/doc/book/pipeline/docker/)이 컨테이너에 작업 디렉터리를 마운트할 수 있도록 Agent와 Docker 데몬이 같은 경로를 보게 한다. Controller와 Agent 사이에는 공유 디렉터리가 필요 없다. 자격 증명과 Docker 접근 권한이 있는 실행기에서 외부 PR을 실행하지 않는다.

최상위 `docker-host`에서 세 단계가 `reuseNode true`로 같은 작업 공간을 사용한다. Android 컨테이너에서 체크아웃 직후 만든 소스 아카이브와 서명된 APK를 stash로 전달한다. docs-hunter와 같은 호스트로 고정하려면 이 작업에서 해당 노드만 라벨에 매칭되도록 설정한다. 서버 이미지 빌드와 push는 같은 컨테이너에서 실행한다.

서버 컨테이너에만 호스트의 Docker 소켓을 연결한다. 이 권한으로 호스트를 제어할 수 있으므로 관리자가 검증한 이미지를 사용한다. 모든 이미지에서 Jenkins 실행 UID로 sh와 cat을 실행할 수 있어야 한다.

## Jenkins 설정

| 입력 | 설정 방법 |
| --- | --- |
| `CONTAINER_REGISTRY` | Jenkins 관리자가 전역 환경 변수로 주입하는 레지스트리 호스트와 선택 포트. 예시 `registry.example.org:5000`. 로그인 대상 변경 권한은 관리자에게 둔다. |
| `CONTAINER_REPOSITORY` | 문자열 빌드 파라미터. 기본 경로는 `shaller/server` |
| `ANDROID_IMAGE` | 전역 환경 변수로 주입하는 신뢰된 이미지 참조. Git, Node.js 24, npm, JDK 21, Android SDK 36, Build Tools 35.0.0과 PATH의 apksigner가 필요하다. 이미지 digest 고정을 권장한다. |
| `RELEASE_IMAGE` | 전역 환경 변수로 지정하는 서버 빌드·게시용 이미지. sh, tar, awk, mktemp, Docker CLI, Buildx, GitHub CLI가 필요하다. |
| `DOCKER_GID` | 전역 환경 변수에 `docker-host`의 `stat -c %g /var/run/docker.sock` 결과를 설정한다. 같은 라벨의 모든 호스트에서 이 그룹 ID를 통일한다. |
| `registry-push` | 대상 저장소에 push 가능한 Username with password |
| `github-release` | library-gdp/shaller의 Contents 쓰기 권한을 가진 Secret text 토큰 |
| `android-keystore` | Secret file 형식의 릴리스 키 저장소 |
| `android-store-password`, `android-key-alias`, `android-key-password` | 각각 Secret text |
| `APP_ORIGIN` | 소문자 HTTPS 출처. 예시 `https://study.example.org`. 포트, 경로, 마지막 슬래시를 제외한다. |
| `PROD_HOST`, `PROD_PORT` | docs-hunter와 같은 호스트 OS의 SSH 주소와 포트. 같은 노드에서는 `host.docker.internal`과 실제 SSH 포트를 지정한다. |
| `shaller-prod-ssh` | SSH Username with private key. 비대화형 배포 계정과 키 |
| `shaller-prod-known-hosts` | Secret file. 호스트 콘솔에서 확인한 공개 키를 등록한다. 기본 포트 외에는 `[host.docker.internal]:포트` 형식을 사용한다. |
| `ENABLE_PUSH`, `firebase-google-services` | 기본값은 꺼짐. 켜면 Android용 google-services.json을 Secret file로 바인딩한다. 서버에도 같은 프로젝트의 자격 증명을 준비한다. |

## 운영 노드 최초 준비

- 배포 계정에 Bash, flock, curl, Docker 실행 권한과 레지스트리 읽기 권한을 부여한다. 비공개 레지스트리는 해당 계정으로 미리 로그인한다. Jenkins 배포 컨테이너는 `node:24.20.0-bookworm`에서 호스트 게이트웨이로 SSH 접속한다.
- Docker 외부 네트워크 `app-services`를 확인하고 `shaller-net`을 만들어 Shaller 전용 PostgreSQL 17에 연결한다. DB 포트는 외부에 공개하지 않는다. docs-hunter의 DB와 네트워크 설정은 변경하지 않는다.
- 배포 계정 소유의 `/srv/shaller`에 아래 파일을 준비한다. 환경 파일은 Docker `--env-file` 형식으로 한 줄에 하나씩 따옴표 없이 작성한다. 접근을 제한하고 컨테이너의 node 사용자(UID 1000)가 마운트된 인증서와 키를 읽을 수 있는지 확인한다.
- 호스트의 8871 포트를 비워 둔다. 외부 도메인 443의 TLS 트래픽을 `127.0.0.1:8871` 또는 `app-services`의 `shaller-web:443`에 전달한다. TLS는 앱에서 종료한다. DNS와 외부 라우팅은 이 작업에서 바꾸지 않는다.

| 경로 | 내용 |
| --- | --- |
| `postgres.env` | `PGHOST`, `PGPORT`, `PGDATABASE`, `PGUSER`, `PGPASSWORD`. 예시 호스트는 `shaller-postgres`다. 앱과 pg_dump에 같은 연결 정보를 제공하므로 DATABASE_URL은 지정하지 않는다. |
| `tls/fullchain.pem`, `tls/privkey.pem` | APP_ORIGIN의 인증서 체인과 개인 키. 마운트 경로 밖을 참조하는 심볼릭 링크는 사용할 수 없다. |
| `firebase.json`, `push.env` | 푸시 사용 시 서비스 계정 JSON과 `PUSH_TOKEN_KEY`. 키는 최초 한 번 `openssl rand -base64 32`로 생성하고 재배포 시 유지한다. |

## 실행 전 확인

1. Jenkins에서 Pipeline 작업을 만들고 `Pipeline script from SCM`으로 이 저장소의 main 브랜치와 루트 `Jenkinsfile`을 지정한다. 비공개 저장소라면 체크아웃용 자격 증명도 연결한다.
2. 위 표의 환경 변수와 자격 증명을 등록하고 `docker-host`에서 두 이미지를 가져올 수 있는지 확인한다.
3. [VERSION](../../VERSION)에 새 버전을 `MAJOR.MINOR.PATCH` 형식으로 기록해 대상 브랜치에 반영한다. 숫자 앞의 불필요한 0과 접두사 `v`는 허용하지 않는다. 같은 버전의 Git 태그와 레지스트리 이미지가 없는지 확인한다. 레지스트리에서도 태그 덮어쓰기를 차단한다.
4. Jenkins의 매개변수 빌드에서 `CONTAINER_REPOSITORY`에 저장소 경로만 입력하고 실행한다. 같은 작업의 동시 실행은 `disableConcurrentBuilds()`로 제한한다. Android 업데이트를 위해 이 작업의 `BUILD_NUMBER`가 계속 증가하도록 유지한다.

예를 들어 레지스트리가 `registry.example.org:5000`, 저장소가 `shaller/server`, 버전이 `1.2.3`, 빌드 번호가 `42`이면 아래 결과를 기대한다.

| 항목 | 기대 결과 |
| --- | --- |
| Android 버전 | `versionName=1.2.3`, `versionCode=42` |
| Jenkins 보관 파일 | `dist/shaller-v1.2.3.apk` |
| 서버 이미지 | `registry.example.org:5000/shaller/server:v1.2.3` |
| GitHub | Git 태그와 릴리스 이름은 `v1.2.3`, 첨부 파일은 `shaller-v1.2.3.apk` |

## 단계별 동작

### 1. Prepare

자동 체크아웃을 생략하고 Android 컨테이너에서 작업 디렉터리를 비운 뒤 `checkout scm`을 한 번 실행한다. `git rev-parse HEAD`로 커밋 SHA를 `REVISION`에 저장한다. 버전과 저장소 경로, 레지스트리와 서버 빌드 이미지 설정, Docker 그룹 ID를 검사하고 `RELEASE_TAG`와 `SERVER_IMAGE`를 결정한다.

`apps/web/Dockerfile`, `package-lock.json`, `apps/mobile/android/gradlew` 중 하나라도 없으면 중단한다. 검사를 통과하면 `git archive`로 해당 커밋을 `source.tar`에 담아 `source`라는 이름으로 보관한다. 이 시점에는 Android 서명 자격 증명을 주입하지 않는다.

### 2. Build APK

[Android 빌드 스크립트](../../ci/android.sh)가 루트에서 `npm ci`를 실행하고 `apps/mobile`에서 `npm run build`와 `npx --no-install cap sync android`를 실행한다. 루트 npm workspaces와 앱의 build 스크립트, Capacitor CLI가 필요하다.

Gradle의 `:app:assembleRelease`에 `versionName`과 `versionCode`를 전달한다. 앱의 Gradle 설정은 이 속성을 읽고 Jenkins가 주입한 `KEYSTORE`, `STORE_PASSWORD`, `KEY_ALIAS`, `KEY_PASSWORD`로 서명해야 한다. `apksigner verify`가 성공하면 APK를 `dist/shaller-$RELEASE_TAG.apk`로 복사하고 `apk`라는 이름으로 다음 컨테이너에 전달한다.

### 3. Build server image

서버 컨테이너에서 작업 디렉터리를 비우고 `source`를 복원한다. `source.tar`를 푼 `server-context`만 Docker 빌드에 사용하므로 Android 빌드 결과와 서명 파일은 포함되지 않는다. APK 서명 검증에서 얻은 인증서 SHA-256 지문으로 생성한 `assetlinks.json`만 웹의 `public/.well-known/`에 추가한다. `apps/web/Dockerfile`에 빌드 인자 `APP_VERSION`을 전달하고 이미지의 `org.opencontainers.image.revision` 라벨에 `REVISION`을 기록한다. 이 단계가 끝나면 이미지는 해당 호스트의 Docker 데몬에만 있다.

### 4. Publish

1. `apk`를 복원하고 Jenkins의 `archiveArtifacts`로 파일과 지문을 보관한다.
2. `github-release` 토큰으로 `library-gdp/shaller`의 `refs/tags/$RELEASE_TAG`를 `REVISION`에 생성한다. 기존 태그가 있으면 여기서 중단한다.
3. `registry-push` 자격 증명으로 로그인해 `SERVER_IMAGE`를 push한다. 로그인 정보는 임시 `DOCKER_CONFIG`에 저장하고 셸 종료 시 삭제한다.
4. [GitHub Release](https://cli.github.com/manual/gh_release_create)를 `--verify-tag`로 생성하고 APK를 첨부한다. 릴리스 본문에는 이미지 주소와 커밋 SHA를 기록한다.

### 5. Deploy Production

[SSH 접속 스크립트](../../ci/production.sh)가 [배포 스크립트](../../ci/deploy.sh)를 표준 입력으로 전달한다. 호스트에서 배포 잠금을 잡고 게시한 digest로 이미지를 받아 revision 라벨을 검사한다. TLS, DB 이력과 선택한 푸시 설정을 점검한 후 기존 컨테이너를 정지하고 `backups/`에 pg_dump 백업을 만든다. 백업은 별도 보관 정책으로 관리한다.

`npm run migrate` 후 새 서버를 시작하고 로컬에서 운영 도메인의 인증서, CSRF API와 App Links를 확인한다. 최초 설치 시 [운영자 등록](../../apps/web/README.md)을 `docker exec -i shaller-web npm run --silent init-study`로 수행한다. 외부 접근은 [운영 점검](operations.md)에 따라 별도로 확인한다.

## 결과 확인과 실패 복구

성공 후 Git 태그가 가리키는 커밋, 이미지의 revision 라벨, 릴리스 본문의 SHA가 일치하는지 확인한다. Jenkins에 보관된 APK와 GitHub 첨부 파일의 체크섬도 비교한다.

태그 생성, 이미지 push, 릴리스 생성은 각각 별도로 완료된다. 실패 시 자동으로 되돌리지 않으므로 Jenkins 콘솔과 게시 대상의 실제 상태를 함께 확인한다.

| 중단 지점 | 확인 및 조치 |
| --- | --- |
| Docker agent 시작 또는 빌드 | 이미지 접근 권한, 누락된 입력, 서명 설정, Docker 소켓 권한을 확인한다. 태그 생성 전이면 원인을 수정하고 다시 실행한다. |
| Git 태그 생성 | 토큰 권한과 같은 이름의 태그 존재 여부를 확인한다. 기존 릴리스가 있다면 새 버전을 사용한다. |
| 레지스트리 로그인 또는 push | 이미 생성된 Git 태그와 레지스트리의 이미지 유무를 확인한다. 같은 버전으로 재실행하면 태그 생성에서 중단된다. 재빌드가 필요하면 버전을 올린다. |
| 릴리스 생성 또는 APK 첨부 | 태그와 이미지의 커밋을 대조하고 GitHub 초안과 첨부 상태를 확인한다. 일치하면 해당 Jenkins 빌드에 보관한 APK로 같은 태그의 릴리스를 마무리한다. |
| 운영 배포 | 스키마 변경이 없으면 실패한 신규 컨테이너를 제거하고 이전 컨테이너를 다시 시작한다. 마이그레이션 변경이 있으면 자동 복구를 중단한다. 쓰기를 막고 이력과 백업을 검증한 뒤 필요 시 pg_restore로 복구하고 `shaller-previous`를 `shaller-web`으로 되돌려 시작한다. |

이미 게시한 릴리스의 배포만 다시 시도할 때는 해당 커밋의 스크립트를 운영 호스트에서 실행한다. GitHub 릴리스 본문의 digest 포함 이미지 주소와 커밋 SHA, 원래 사용한 출처와 푸시 설정을 전달한다.

```sh
bash ci/deploy.sh "$DEPLOY_IMAGE" "$REVISION" "$APP_ORIGIN" "$ENABLE_PUSH"
```
