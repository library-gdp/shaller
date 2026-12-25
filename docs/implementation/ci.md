# Jenkins CI와 릴리스

[구현 설계](README.md)의 Next.js 서버와 Capacitor Android 앱을 한 커밋에서 빌드한다. [Jenkinsfile](../../Jenkinsfile)은 신뢰하는 브랜치에서 수동 실행하는 릴리스 전용 작업이다. 현재 저장소에는 앱과 서버 Dockerfile이 없어 준비 단계에서 중단된다.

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

## 빌드와 버전

1. [VERSION](../../VERSION)에 `MAJOR.MINOR.PATCH`를 기록한다. 최초 값은 제안값 `0.1.0`이다. 릴리스마다 버전을 올리고 같은 Jenkins 작업의 증가하는 `BUILD_NUMBER`를 유지한다.
2. Android 빌드 컨테이너에서 npm ci, 앱 build, Capacitor sync를 수행한다. 루트 npm workspaces와 package-lock.json, apps/mobile의 build 스크립트와 Capacitor CLI가 필요하다.
3. [Android](../../ci/android.sh)의 Gradle 앱 설정은 프로젝트 속성 `versionName`, `versionCode`를 읽고 환경 변수 `KEYSTORE`, `STORE_PASSWORD`, `KEY_ALIAS`, `KEY_PASSWORD`로 release 서명을 구성해야 한다. APK 서명을 확인한 뒤 보관한다.
4. 서버 컨테이너는 전달받은 소스 아카이브를 별도 디렉터리에 풀고 apps/web/Dockerfile로 이미지를 빌드한다. Dockerfile은 APP_VERSION 빌드 인자를 받아야 한다. 서버 빌드 컨텍스트에 Android 빌드 결과와 서명 파일을 포함하지 않는다.

예를 들어 버전 `1.2.3`, 빌드 번호 `42`이면 Android 앱의 표시 버전은 `1.2.3`, versionCode는 `42`다. 서버 이미지 태그와 Git 태그는 `v1.2.3`이다.

## 게시와 복구

두 빌드가 성공하면 Jenkins에 설치 파일을 보관하고 해당 커밋에 Git 태그를 생성한다. 기존 태그가 있으면 중단한다. 이미지 push 후 [GitHub Release](https://cli.github.com/manual/gh_release_create)에 `shaller-v1.2.3.apk`를 첨부한다. 레지스트리에서도 태그 덮어쓰기를 차단한다.

태그 생성 이후 실패하면 태그와 이미지, GitHub 초안이 일부 남을 수 있다. 태그의 SHA와 이미지 revision, Jenkins 보관 파일을 대조한다. 이미지가 정상이라면 해당 빌드의 보관 파일로 같은 태그의 릴리스를 마무리한다. 재빌드가 필요하면 버전을 올린다.
