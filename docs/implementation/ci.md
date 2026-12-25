# Jenkins CI와 릴리스

[구현 설계](README.md)의 Next.js 서버와 Capacitor Android 앱을 한 커밋에서 빌드한다. [Jenkinsfile](../../Jenkinsfile)은 신뢰하는 브랜치에서 수동 실행하는 릴리스 전용 작업이다. 현재 저장소에는 앱과 서버 Dockerfile이 없어 준비 단계에서 중단된다.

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
    Prepare -.->|source.tar 전달| Build
    APK -->|성공 후 진행| Build
    APK -.->|서명된 APK 전달| Archive
```

실선은 실행 순서, 점선은 Jenkins의 `stash`와 `unstash`로 전달하는 파일을 나타낸다. 앞 단계가 실패하면 다음 단계로 진행하지 않는다. 파이프라인은 릴리스 게시까지 담당한다. 운영 서버 배포와 앱 설치는 별도 작업이다.

## 실행 환경

| 위치 | 준비할 도구와 역할 |
| --- | --- |
| Controller | Pipeline from SCM, Pipeline: Declarative, Git, Docker Pipeline, Credentials Binding을 설정한다. 실행기는 0개로 두고 작업 예약과 자격 증명 관리를 담당한다. |
| Agent 라벨 `docker-host` | Git, Docker CLI와 로컬 데몬을 설치한다. Agent 계정에 Docker 실행 권한을 부여한다. |

[Docker Pipeline](https://www.jenkins.io/doc/book/pipeline/docker/)이 컨테이너에 작업 디렉터리를 마운트할 수 있도록 Agent와 Docker 데몬이 같은 경로를 보게 한다. Controller와 Agent 사이에는 공유 디렉터리가 필요 없다. 자격 증명과 Docker 접근 권한이 있는 실행기에서 외부 PR을 실행하지 않는다.

최상위 `agent none` 아래 두 단계가 각각 `docker-host` 라벨의 선언형 Docker agent를 사용한다. Android 컨테이너에서 체크아웃 직후 만든 소스 아카이브와 서명된 APK를 stash로 전달한다. 두 단계는 다른 호스트에 배정될 수 있다. 서버 이미지 빌드와 push는 같은 컨테이너에서 실행한다.

서버 컨테이너에만 호스트의 Docker 소켓을 연결한다. 이 권한으로 호스트를 제어할 수 있으므로 관리자가 검증한 이미지를 사용한다. 두 이미지 모두 Jenkins 실행 UID로 sh와 cat을 실행할 수 있어야 한다.

## Jenkins 설정

| 입력 | 설정 방법 |
| --- | --- |
| `CONTAINER_REGISTRY` | Jenkins 관리자가 전역 환경 변수로 주입하는 레지스트리 호스트와 선택 포트. 예시 `registry.example.org:5000`. 로그인 대상 변경 권한은 관리자에게 둔다. |
| `CONTAINER_REPOSITORY` | 문자열 빌드 파라미터. 기본 경로는 `shaller/server` |
| `ANDROID_IMAGE` | 전역 환경 변수로 주입하는 신뢰된 이미지 참조. Git, Node.js 24, npm, JDK 21, Android SDK와 PATH의 apksigner가 필요하다. 이미지 digest 고정을 권장한다. |
| `RELEASE_IMAGE` | 전역 환경 변수로 지정하는 서버 빌드·게시용 이미지. sh, tar, mktemp, Docker CLI, Buildx, GitHub CLI가 필요하다. |
| `DOCKER_GID` | 전역 환경 변수에 `docker-host`의 `stat -c %g /var/run/docker.sock` 결과를 설정한다. 같은 라벨의 모든 호스트에서 이 그룹 ID를 통일한다. |
| `registry-push` | 대상 저장소에 push 가능한 Username with password |
| `github-release` | library-gdp/shaller의 Contents 쓰기 권한을 가진 Secret text 토큰 |
| `android-keystore` | Secret file 형식의 릴리스 키 저장소 |
| `android-store-password`, `android-key-alias`, `android-key-password` | 각각 Secret text |

## 실행 전 확인

1. Jenkins에서 Pipeline 작업을 만들고 `Pipeline script from SCM`으로 이 저장소의 신뢰하는 브랜치와 루트 `Jenkinsfile`을 지정한다. 비공개 저장소라면 체크아웃용 자격 증명도 연결한다.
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

서버 컨테이너에서 작업 디렉터리를 비우고 `source`를 복원한다. `source.tar`를 푼 `server-context`만 Docker 빌드에 사용하므로 Android 빌드 결과와 서명 파일은 포함되지 않는다. `apps/web/Dockerfile`에 빌드 인자 `APP_VERSION`을 전달하고 이미지의 `org.opencontainers.image.revision` 라벨에 `REVISION`을 기록한다. 이 단계가 끝나면 이미지는 해당 호스트의 Docker 데몬에만 있다.

### 4. Publish

1. `apk`를 복원하고 Jenkins의 `archiveArtifacts`로 파일과 지문을 보관한다.
2. `github-release` 토큰으로 `library-gdp/shaller`의 `refs/tags/$RELEASE_TAG`를 `REVISION`에 생성한다. 기존 태그가 있으면 여기서 중단한다.
3. `registry-push` 자격 증명으로 로그인해 `SERVER_IMAGE`를 push한다. 로그인 정보는 임시 `DOCKER_CONFIG`에 저장하고 셸 종료 시 삭제한다.
4. [GitHub Release](https://cli.github.com/manual/gh_release_create)를 `--verify-tag`로 생성하고 APK를 첨부한다. 릴리스 본문에는 이미지 주소와 커밋 SHA를 기록한다.

## 결과 확인과 실패 복구

성공 후 Git 태그가 가리키는 커밋, 이미지의 revision 라벨, 릴리스 본문의 SHA가 일치하는지 확인한다. Jenkins에 보관된 APK와 GitHub 첨부 파일의 체크섬도 비교한다.

태그 생성, 이미지 push, 릴리스 생성은 각각 별도로 완료된다. 실패 시 자동으로 되돌리지 않으므로 Jenkins 콘솔과 게시 대상의 실제 상태를 함께 확인한다.

| 중단 지점 | 확인 및 조치 |
| --- | --- |
| Docker agent 시작 또는 빌드 | 이미지 접근 권한, 누락된 입력, 서명 설정, Docker 소켓 권한을 확인한다. 태그 생성 전이면 원인을 수정하고 다시 실행한다. |
| Git 태그 생성 | 토큰 권한과 같은 이름의 태그 존재 여부를 확인한다. 기존 릴리스가 있다면 새 버전을 사용한다. |
| 레지스트리 로그인 또는 push | 이미 생성된 Git 태그와 레지스트리의 이미지 유무를 확인한다. 같은 버전으로 재실행하면 태그 생성에서 중단된다. 재빌드가 필요하면 버전을 올린다. |
| 릴리스 생성 또는 APK 첨부 | 태그와 이미지의 커밋을 대조하고 GitHub 초안과 첨부 상태를 확인한다. 일치하면 해당 Jenkins 빌드에 보관한 APK로 같은 태그의 릴리스를 마무리한다. |
