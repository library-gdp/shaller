# GitHub Actions 릴리스와 Jenkins 서버 배포

두 작업은 각각 수동으로 실행한다. [GitHub Actions](../../.github/workflows/release.yml)가 서버 이미지를 Docker Hub에 게시하고 서명한 Android APK를 GitHub Release에 첨부한다. 릴리스 결과를 확인한 뒤 [Jenkins](../../Jenkinsfile)에서 서버만 배포한다.

## 마이그레이션 검사

`main` 대상 PR에서 [Migration safety](../../.github/workflows/migrations.yml)를 실행한다. 이전 SQL과 PR #24 이력 원본, 생성된 스키마 정의, 타입, PostgreSQL 17 통합 시험, 모의 배포, 실제 Docker 배포와 복원 시험을 확인한다. 릴리스 전 이 검사를 필수로 지정한다. 새 SQL은 [작성 절차](data.md#개발자-변경-절차)를 따른다.

## CI 최초 설정

1. Docker Hub에 서버 저장소를 만든다. **Settings → General → Tag mutability settings**에서 [Specific tags are immutable](https://docs.docker.com/docker-hub/repos/manage/hub-images/immutable-tags/)을 선택하고 `^[0-9]+\.[0-9]+\.[0-9]+$`를 저장한다. 정규 버전만 잠그고 스냅샷과 두 최신 태그는 갱신할 수 있게 둔다.
2. 저장소에서 Actions를 활성화한다. 워크플로의 `GITHUB_TOKEN`에 `contents: write`가 필요하다. 브랜치·태그 규칙이 이 작업의 `main` 버전 커밋과 Git 태그 생성, 릴리스 게시를 허용하는지 확인한다. 스냅샷을 다시 게시하려면 `v*-SNAPSHOT` 태그와 사전 릴리스의 첨부 파일을 수정할 수 있어야 한다.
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
3. 실행 시도별로 APK를 Actions 아티팩트에 7일간 보관한다. 실행 중 `main`이 바뀌었거나 정규 버전 태그가 이미 있으면 게시를 중단한다. 새 태그는 `main`과 함께 한 번에 게시한다. 기존 스냅샷 태그는 `main`을 게시한 뒤 새 커밋으로 전진시킨다. 이어서 Docker Hub 태그를 다시 확인하고 이미지를 게시한다.
4. 정규 버전은 `v0.0.33`처럼 게시한다. 스냅샷은 버전별로 `v0.0.34-SNAPSHOT`처럼 태그와 사전 릴리스를 하나씩 유지한다. 같은 버전을 다시 게시하면 커밋이 같아도 기존 릴리스의 APK와 본문을 갱신한다. 과거에 실행 번호를 붙여 게시한 태그와 릴리스는 그대로 남는다.
5. GitHub Release에 `shaller-<Git 태그>.apk`가 있고 Git 태그의 SHA가 릴리스 본문 및 이미지의 `org.opencontainers.image.revision`과 일치하는지 확인한다.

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
| 스냅샷 갱신 중 실패 | 태그와 사전 릴리스 수정 권한을 확인한다. APK 교체 시 기존 파일을 먼저 삭제하므로 업로드 실패 후 첨부가 비어 있을 수 있다. 최신 `main`에서 같은 버전으로 새로 실행한 뒤 태그, 이미지, 릴리스 본문과 APK를 대조한다. |
| Git 태그는 있고 버전 이미지가 없음 | Docker Hub 인증과 권한을 확인한다. 정규 버전은 새 번호로 실행한다. 스냅샷은 같은 버전으로 새로 실행할 수 있다. |
| 버전 이미지만 게시되고 최신 태그 갱신 실패 | 다른 게시를 멈추고 전체 버전 목록을 다시 비교한다. 누락된 최신 태그만 해당 최고 버전 이미지에 붙여 게시하고 digest 일치를 확인한다. 정규 버전 이미지를 덮어쓰지 않는다. |
| 릴리스 또는 APK 누락 | 같은 SHA의 Git 태그와 이미지를 확인하고 해당 실행의 보관 APK로 릴리스 초안 또는 첨부를 마무리한다. 원본을 확인할 수 없으면 새 릴리스를 만든다. |

## Jenkins 서버 배포

[Jenkinsfile](../../Jenkinsfile)의 `Deploy server` 단계가 [SSH 클라이언트 컨테이너](../../ci/ssh/Dockerfile)를 띄우고 그 안에서 [SSH 접속 스크립트](../../ci/deploy-ssh.sh)를 실행한다. 대상 노드의 Bash가 [배포 스크립트](../../ci/deploy.sh)를 표준 입력으로 받아 `/srv/shaller`에서 실행한다. 대상 노드에 저장소 사본을 둘 필요가 없다.

### Jenkins 설정

**Pipeline script from SCM**에서 신뢰하는 `main`의 루트 `Jenkinsfile`을 지정한다. Jenkins에 [Docker Pipeline 플러그인](https://plugins.jenkins.io/docker-workflow/)이 필요하다. `docker-host` 에이전트는 Git과 Docker CLI를 사용할 수 있고, 작업 공간을 마운트할 수 있는 Docker 데몬에서 이미지를 빌드하고 컨테이너를 실행할 권한이 있어야 한다. 파이프라인은 에이전트의 UID를 자동으로 확인해 OpenSSH에 필요한 사용자 항목을 이미지에 준비한다.

Docker 데몬이 실행되는 호스트 OS로 배포하려면 `PROD_HOST=host.docker.internal`을 사용한다. Jenkinsfile이 [`--add-host=host.docker.internal:host-gateway`](https://docs.docker.com/reference/cli/docker/container/run/#add-host) 옵션을 SSH 클라이언트 컨테이너에만 적용한다. 에이전트의 호스트 설정은 그대로 둔다. 별도 서버로 배포할 때는 그 서버의 호스트명이나 IP 주소를 사용한다.

| 구분 | 이름 | 설정 |
| --- | --- | --- |
| 환경 변수 | `PROD_HOST` | 대상 노드의 호스트명 또는 IP 주소. 계정과 포트는 제외한다. |
| 환경 변수 | `PROD_PORT` | SSH 포트. 생략하면 `22`를 사용한다. |
| 환경 변수 | `DOCKERHUB_REPOSITORY` | GitHub Actions와 같은 `namespace/repository` |
| 환경 변수 | `SHALLER_DIR` | 대상 노드의 배포 디렉터리. 기본값은 `/srv/shaller`다. |
| SSH Username with private key | `shaller-prod-ssh` | 배포 계정 이름과 비대화형 인증이 가능한 개인 키 |
| Secret file | `shaller-prod-known-hosts` | 신뢰할 수 있는 경로로 확인한 대상의 OpenSSH `known_hosts` 파일. `PROD_HOST`와 같은 이름을 사용한다. 예를 들어 기본 포트는 `host.docker.internal`, 2222 포트는 `[host.docker.internal]:2222`로 적는다. |
| Username with password | `gdp-docker-common-credentials` | 기존 Docker Hub 사용자명과 이미지 조회용 토큰 |

### 대상 노드 준비

1. 배포 계정의 `~/.ssh/authorized_keys`에 배포용 공개 키를 등록한다. 이 계정으로 Bash와 Docker CLI를 실행하고 Docker의 `default` 컨텍스트로 로컬 데몬에 접근할 수 있어야 한다.
2. [운영 절차](operations.md#https-운영)에 따라 Docker 네트워크 `app-services`와 `shaller-net`을 준비한다. Shaller 전용 PostgreSQL 17 DB와 전체 DB를 백업하고 스키마를 변경할 수 있는 계정을 사용한다. 같은 DB에 별도 쓰기 프로세스가 있으면 배포 전에 중지한다.
3. 대상 노드의 `/srv/shaller` 아래에 다음 파일을 준비한다. 배포 계정에 디렉터리 쓰기와 `server.env` 읽기 권한이 필요하다. `sha256sum`과 `sync`, 백업을 보관할 암호화된 디스크, Docker에 복원 시험용 DB를 만들 여유 공간을 준비한다. 변수의 의미는 [서버 환경 설정](../../apps/web/README.md)을 참고한다.

| 경로 | 내용 |
| --- | --- |
| `server.env` | 한 줄에 `이름=값` 하나씩 중복 없이 작성한다. `DATABASE_URL`은 `postgresql://계정:비밀번호@호스트:포트/DB` 형식으로 특수 문자를 퍼센트 인코딩한다. 배포 스크립트는 선택적으로 `sslmode=disable`, `require`, `verify-full` 중 하나만 받는다. `PGSSLMODE`는 분리해서 지정하지 않는다. CI와 같은 `APP_ORIGIN`, `ANDROID_ORIGIN=https://localhost`를 설정한다. |
| `secrets/firebase.json` (선택) | 컨테이너의 `node` 사용자가 읽을 수 있는 푸시용 서비스 계정 파일. `server.env`에 `GOOGLE_APPLICATION_CREDENTIALS=/run/shaller/firebase.json`과 `PUSH_TOKEN_KEY`를 설정하면 이 파일을 읽기 전용으로 마운트한다. |

### 배포 실행과 복구

**Build with Parameters**에서 `SNAPSHOT`을 끄면 `latest`를, 켜면 `latest-SNAPSHOT`을 배포한다. SSH 인증이나 호스트 키 검증에 실패하면 배포를 중단한다. Docker Hub 인증 정보는 SSH 표준 입력으로 전달하며 대상 노드에서 로그인과 이미지 다운로드에 사용한 임시 Docker 설정은 삭제한다.

1. Jenkins는 같은 Job의 중복 실행을 막고 60분 제한을 둔다. 모든 배포는 같은 대상 노드와 경로를 사용한다. 대상의 `.deploy` 디렉터리 생성이 실패하거나 이전 작업의 컨테이너가 남아 있으면 교체를 시작하지 않는다.
2. 대상 태그와 `postgres:17`을 받고 각각 이미지 ID를 고정한다. `cloud.mypersonalagent.shaller.migration-cli=1` 라벨이 없는 구버전은 거부한다. 구버전 CLI에서는 `status` 인자도 SQL을 실행할 수 있다.
3. 두 네트워크, 설정 파일과 연결 문자열을 검사한다. 이번 배포용으로 복사한 같은 `server.env`로 후보를 생성하고 일회성 컨테이너에서 `node apps/web/src/server/db/migrate.ts status`로 현재 DB와 이력을 확인한다.
4. 기존 `shaller-server` 또는 `shaller-web`을 `shaller-previous`로 바꿔 중지한다. HTTP 쓰기와 스케줄러가 중단된 뒤 `pg_dump -Fc`를 실행한다. `--network none`인 일회성 PostgreSQL 17에 `pg_restore --exit-on-error --no-owner --no-acl`로 전체 복원에 성공하고 덤프와 체크섬, 경로를 디스크에 동기화한 뒤 다음 단계로 진행한다. 역할, 권한과 외부 설정은 별도 관리한다.
5. 후보와 같은 이미지 ID로 일회성 마이그레이션을 실행하고, 별도 `verify` 명령으로 스키마와 데이터를 검증한다. 서버는 `31765` 포트를 호스트에 공개하지 않는다. 후보가 기동한 뒤 내부 `GET /api/health/ready`에서 HTTP 200과 `{"status":"ready"}`를 확인해야 `shaller-server`로 이름을 바꾸고 재시작 정책을 적용한다. 마지막으로 이전 컨테이너를 삭제한다.
6. [HTTPS 운영 절차](operations.md#https-운영)에 따라 외부 접속과 로그인도 확인한다. 백업은 `backups/<UTC 시각>.<난수>/pre.dump`에 남는다. 같은 경로에서 `sha256sum -c SHA256SUMS`로 확인하고 암호화한 별도 위치로 옮겨 관리한다. 체크섬 파일이 없는 덤프는 검증 완료본으로 사용하지 않는다. 자동 삭제하지 않으므로 보관 기간과 디스크 잔량을 점검한다.

### 중단 및 실패 처리

배포 로그의 시각, `stage`, `result`와 마이그레이션 로그를 대조한다. 명령 오류는 SSH를 통해 Jenkins에 실패로 전달한다. 이미 쓰기가 재개됐을 수 있으므로 운영 DB를 자동 복원하지 않는다.

| 실패 지점 | 처리 |
| --- | --- |
| 구성·연결·이력 검사 | 기존 컨테이너를 건드리지 않는다. 설정, DB 권한, 이력과 실제 스키마를 대조한다. |
| 기존 서버 중지 이후, 마이그레이션 시작 전 | 백업 또는 복원 시험 실패를 포함한다. 후보를 제거하고 기존 이름과 실행 상태를 복구한다. |
| 마이그레이션 명령 실패 | 작업 컨테이너가 종료되고 다시 확인한 스키마가 이전과 같은 경우에만 원래 상태로 재시작한다. 여러 버전이 가능한 `pending`이나 상태가 불명확하면 중단한다. |
| 커밋 이후 검증·시작·readiness 실패 | 배포 전 이미 `current`이고 기존 서버의 readiness도 정상이었으며 재검증에도 성공한 경우에만 원래 상태로 복귀한다. 스키마가 바뀌었다면 이전 서버를 중지한 채 호환되는 수정 이미지를 준비한다. |
| 활성화 후 정리 실패 | 새 서버와 DB 상태를 먼저 확인한다. 정상이라면 남아 있는 중지된 이전 컨테이너만 정리한다. |
| SSH 종료·빌드 중단·노드 재기동 | 원격 작업은 계속될 수 있다. 아래 절차로 실제 상태부터 확인한다. |

**수동 재개** 시 대상에서 동시 실행을 차단하고 원격 작업 및 `shaller-migration`, `shaller-backup`, `shaller-restore` 종료 여부를 확인한다. `.deploy`가 남았다면 `stage`, `image`, `before`, `backup` 파일과 `docker ps -a`로 진행 위치를 판단한다. 비밀이 포함된 임시 환경 파일과 전체 `docker inspect` 출력은 공유하지 않는다.

배포 디렉터리에서 기록된 라벨 확인 완료 이미지로 다음 검사를 실행한다. `verify`는 최신 상태에서만 통과한다.

```sh
docker run --rm --network shaller-net --env-file server.env "$(cat .deploy/image)" node apps/web/src/server/db/migrate.ts status
docker run --rm --network shaller-net --env-file server.env "$(cat .deploy/image)" node apps/web/src/server/db/migrate.ts verify
```

스키마가 그대로이고 이전 서버와의 호환성을 확인했다면 중지된 후보를 정리하고 기존 이름과 실행 상태를 복구한다. 스키마 변경 후라면 이전 컨테이너를 시작하지 않는다. 보존할 컨테이너는 배포 스크립트가 쓰지 않는 별도 이름으로 옮기고, 재시작 정책을 끈다. [복구 절차](operations.md#비용과-복구)에 따라 백업과 현재 DB를 확보한다. 운영자가 진행 중인 작업이 없음을 확인한 뒤 남은 임시 환경 파일을 안전하게 삭제하고 `.deploy`를 별도 경로로 옮긴다. 검증된 호환 이미지로 다시 배포한다.

## 검증 절차

- 저장소 루트에서 Node.js 24로 `node --test tests/image.test.mjs`를 실행하면 버전 우선순위, 중복 거부와 조회 실패 처리가 통과해야 한다.
- `bash tests/deploy.sh`는 두 태그, SSH 및 DB 오류, 동시 실행, 중단, 스키마 변경 여부에 따른 복구를 모의 실행한다.
- 로컬에 서버 이미지와 `postgres:17`을 준비하고 `TEST_SERVER_IMAGE=local/shaller:integration bash tests/deploy-postgres.sh`를 실행한다. 격리된 Docker 네트워크에서 초기 배포와 스터디 생성, 손상된 복원 입력 차단과 이전 서버 로그인, 같은 이미지 재배포 후 로그인과 스터디 보존을 확인한다. 원격 SSH 및 레지스트리 통신은 수행하지 않는다.
- 실제 게시 시험은 [릴리스 검증 사례](../../tests/release.md)에 따라 별도 테스트 저장소에서 수행한다.
