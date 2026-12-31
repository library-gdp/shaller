# Shaller 웹 서버 실행

저장소 루트에서 Node.js 24와 전용 PostgreSQL 17 DB를 사용한다. `npm ci` 후 아래 환경 변수를 설정하고 `npm run migrate`, `npm run build`, `npm start` 순으로 실행한다.

Shaller는 HTTP로 요청을 받는다. 운영 환경에서는 [Nginx Proxy Manager](../../docs/implementation/operations.md#https-운영)가 HTTPS를 처리하고 `app-services` 네트워크를 통해 `http://shaller-server:31765`로 전달한다. 서버 컨테이너는 `shaller-net`을 통해 별도로 운영하는 PostgreSQL에 접속한다. 두 네트워크는 배포 전에 준비한다.

| 변수 | 설명 |
| --- | --- |
| DATABASE_URL | PostgreSQL 연결 문자열 |
| APP_ORIGIN | 링크 생성과 웹 요청 검증에 쓰는 외부 HTTPS 출처. 예시 `https://study.example` |
| PORT | 내부 HTTP 수신 포트. 기본값과 Jenkins 배포 값은 `31765` |
| TRUSTED_PROXY_IP | 선택 사항. 클라이언트별 로그인 시도를 구분하려면 Nginx Proxy Manager의 고정 내부 IP 하나를 지정한다. 생략 시 소켓 주소를 사용한다. |
| ANDROID_ORIGIN | 앱 WebView에서 사용하는 출처 하나. 예시 `https://localhost`. 생략하면 CORS를 허용하지 않는다. |
| SESSION_TTL_SECONDS | 세션 수명. 기본 2,592,000초 |
| MATERIAL_DISK_PATH | PostgreSQL 디스크 잔량을 확인할 마운트 경로. 기본 현재 디렉터리 |
| SHALLER_AUDIT_DIR | 로컬 실행 시 운영자 감사 파일을 저장할 전용 디렉터리. 기본값은 `~/.local/state/shaller/audit`이다. Jenkins 배포에서는 `/var/lib/shaller/audit`로 고정한다. |
| PUSH_TOKEN_KEY | 앱 푸시 토큰 암호화에 사용하는 32바이트 키의 Base64 문자열 |
| GOOGLE_APPLICATION_CREDENTIALS | Firebase Admin SDK의 서비스 계정 파일 경로. Jenkins 배포에서 `/run/shaller/firebase.json`을 지정하면 `$SHALLER_DIR/secrets/firebase.json`만 읽기 전용으로 마운트한다. |
| TEST_DATABASE_URL | 격리된 통합 시험용 PostgreSQL 연결 문자열. 마이그레이션 시험의 비활성 FK 재현은 일회성 슈퍼유저로만 실행 |

## 시작과 운영자 복구

신규 환경은 전용 빈 DB와 DDL·DML이 가능한 계정을 준비한다. 연결 문자열은 환경 변수로만 주입한다. 저장소 루트에서 아래 명령을 실행한다. 서버 기동 자체는 DDL을 실행하지 않는다. 운영에서는 [Jenkins 자동 배포](../../docs/implementation/ci.md#배포-실행과-복구)를 사용한다.

```sh
npm ci
npm run --silent migrate -- status
npm run migrate
npm run --silent migrate -- verify
npm run build
npm start
```

별도 터미널에서 `curl -fsS http://127.0.0.1:31765/api/health/live`와 `curl -fsS http://127.0.0.1:31765/api/health/ready`가 각각 `live`, `ready`를 반환하는지 확인한다. HTTPS 프록시 뒤에서 **스터디 만들기**를 사용한다.

기존 환경도 같은 명령을 사용하되 먼저 [상태 판별](../../docs/implementation/data.md#마이그레이션-이력)을 확인하고 쓰기·스케줄러 중단, 백업 및 [격리 복원](../../docs/implementation/operations.md#비용과-복구)을 마친다. 실패하면 배포를 중단한다. 파일이나 이력을 직접 바꾸거나 DB를 비우지 않는다.

개인 링크를 쓰던 스터디는 전환 전에 본인 확인 방법과 연락처를 확보한다. 전환 후 기존 링크와 세션은 만료된다. 운영자부터 아래 절차로 복구하고 일반 구성원에게 각자 복구 링크를 발급한다. **첫 복구에서는 반드시 새 비밀번호를 입력하고 비밀번호 변경 후 로그인하기를 선택한다.** 기존 비밀번호로 진행하면 권한이 소진되어 재발급이 필요하다.

스터디 운영자가 계정 복구를 요청하면 서비스 관리자가 대상 스터디 ID를 확인하고 아래 명령의 숫자 1을 해당 ID로 바꿔 실행한다.

```sh
npm run --silent recover-admin -- 1
```

표준 출력의 `recovery_link`를 운영자 본인에게만 직접 전달한다. 출력은 로그에 수집하지 않는다. 표준 오류의 감사 기록에는 비밀값이 없다. 재발급하면 이전 링크와 변경 권한은 즉시 무효화된다. 일반 구성원용 링크는 소속 운영자가 구성원 탭에서 발급한다.

## 서버 로그와 운영자 감사 기록

서버가 직접 기록하는 이벤트는 한 줄에 JSON 객체 하나로 출력한다. 공통 필드는 UTC 시각 `time`, `level`, `event`, `logType="app"`, 앱 버전 `app`, DB 스키마 버전 `schema`다. 버전 확인 전에는 각각 `local`, `unknown`을 쓴다. Next.js 자체 기동 메시지는 평문일 수 있다.

| 이벤트 | 출력 | 의미 |
| --- | --- | --- |
| `server.listening` | stdout · info | HTTP 수신 시작. DB 준비 여부는 별도 readiness로 확인한다. |
| `http.request` | stderr · error | API 5xx 응답 |
| `health.ready_failed` | stderr · error | 준비 검사 503 응답 |
| `job.failed` | stderr · error | 예약 작업 실패 |
| `db.pool_error` | stderr · error | 유휴 PostgreSQL 연결 오류 |
| `audit.write_failed` | stderr · error | 감사 파일 기록 실패. 디렉터리 권한과 디스크 잔량을 확인한다. |

HTTP 오류는 응답의 `X-Request-Id`와 본문의 `requestId`로 대조한다. `path`는 경로 템플릿이고 `durationMs`는 응답을 결정할 때까지 걸린 밀리초다. API 성공·4xx와 정상 상태 검사는 기록하지 않는다. Loki에서 `service_name="shaller-server"`는 수집 측에서 지정한다. 요청 ID는 본문에서 검색한다.

```logql
{project="shaller", service_name="shaller-server"} | json | __error__="" | requestId="요청 ID"
```

운영자 변경의 성공·거절 내역은 UTC 날짜별 `YYYY-MM-DD.jsonl` 파일에 기록한다. 디렉터리는 0700, 파일은 0600 권한으로 만든다. Jenkins 배포는 전용 Docker 볼륨 `shaller-audit`을 서버 교체 후에도 유지한다. 직접 Docker로 실행할 때도 `/var/lib/shaller/audit`에 영속 볼륨을 연결한다. 감사 파일은 공용 로그 수집에서 제외하고 접근을 제한한다. 자동 삭제하지 않으므로 보관 기간과 디스크 잔량을 관리한다.

감사 기록은 트랜잭션 결과가 정해진 뒤에 쓴다. 쓰기 실패 시 API 결과는 유지되고 해당 기록은 누락될 수 있다. 표준 스트림에는 실패 이벤트만 남긴다. 이전 버전의 Docker 출력에는 운영자 식별자가 남아 있을 수 있으므로 공용 수집을 시작하기 전에 대상 컨테이너와 수집 범위를 확인한다.

## 인증과 동시 수정

- 웹은 `GET /api/v1/csrf`로 받은 `csrf` 값을 변경 요청의 `X-CSRF-Token` 헤더에 넣는다. 서버는 같은 출처와 보안 쿠키를 확인한다. 앱은 `X-Platform: android`를 보내고 로그인한 뒤 `Authorization: Bearer <token>`을 추가한다.
- `POST studies`는 `name, nickname, login_id, password, weekday, start_min, zone`을 받는다. 월요일은 1, 일요일은 7이며 시작은 현지 자정부터의 분으로 보낸다. 기기의 IANA 시간대를 쓰고 발표 의무는 기본 활성, N=3, M=1이다.
- `POST join`은 초대 `secret`과 `nickname, login_id, password`, `POST sessions`는 `login_id, password`를 받는다. 모두 성공 시 세션을 발급한다. ID는 공백 없이 1~100자이며 대소문자를 구분한다. 비밀번호는 8~128자다. 별도 회원가입은 없다.
- `#invite=<secret>`과 `#recovery=<secret>`은 주소에서 즉시 지운다. `POST invite/preview`는 초대 유효성만 확인한다. `POST recovery/open`은 30분 안에 한 번만 비밀을 전체 ID와 `reset_token`으로 교환한다. `POST recovery/finish`에는 해당 토큰과 선택적으로 새 `password`를 보낸다. 변경한 경우 모든 세션을 폐기한다. 두 경로 모두 세션을 발급하지 않는다.
- 공개 계정 요청은 단일 프로세스에서 60초마다 IP당 120회, 비밀당 60회, 비밀번호 로그인은 ID당 10회까지 처리한다.
- `GET study`에서 `study, me, admin`을 확인한다. 로그인 후 변경 요청에는 조회 당시 `me.id`를 `If-Member`에 담는다. 수정 시 `If-Match`에 자원 버전을 넣는다. 초대 생성·교체는 스터디 버전, 복구 발급과 추방은 대상 구성원 버전을 쓴다.
- 전체 경로와 상태 코드는 [API 경계](../../docs/implementation/README.md#api-경계), 입력 스키마는 [공통 계약](../../packages/contracts/)을 참조한다. 오류 응답은 `{ "error": "..." }` 형식이다.
