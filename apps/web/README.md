# Shaller 웹 서버 실행

저장소 루트에서 Node.js 24와 PostgreSQL을 사용한다. `npm ci` 후 아래 환경 변수를 설정하고 `npm run migrate`, `npm run build`, `npm start` 순으로 실행한다.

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
| PUSH_TOKEN_KEY | 앱 푸시 토큰 암호화에 사용하는 32바이트 키의 Base64 문자열 |
| GOOGLE_APPLICATION_CREDENTIALS | Firebase Admin SDK의 서비스 계정 파일 경로. Jenkins 배포에서 `/run/shaller/firebase.json`을 지정하면 `$SHALLER_DIR/secrets/firebase.json`만 읽기 전용으로 마운트한다. |
| TEST_DATABASE_URL | 통합 시험 전용 PostgreSQL 연결 문자열. 스키마 생성 권한 필요 |

## 시작과 운영자 복구

이번 버전은 빈 PostgreSQL 데이터베이스 또는 빈 스키마에서 초기 SQL을 적용한다. 기존 `001_initial.sql`이 적용된 스키마에서는 같은 이름의 파일을 다시 실행하지 않으므로 새 스키마를 준비한다. 첫 스터디부터 웹이나 Android 앱의 **스터디 만들기**로 시작한다.

스터디 운영자가 계정 복구를 요청하면 서비스 관리자가 대상 스터디 ID를 확인하고 아래 명령의 숫자 1을 해당 ID로 바꿔 실행한다.

```sh
npm run --silent recover-admin -- 1
```

표준 출력의 `recovery_link`를 운영자 본인에게만 직접 전달한다. 출력은 로그에 수집하지 않는다. 표준 오류의 감사 기록에는 비밀값이 없다. 재발급하면 이전 링크와 변경 권한은 즉시 무효화된다. 일반 구성원용 링크는 소속 운영자가 구성원 탭에서 발급한다.

## 인증과 동시 수정

- 웹은 `GET /api/v1/csrf`로 받은 `csrf` 값을 변경 요청의 `X-CSRF-Token` 헤더에 넣는다. 서버는 같은 출처와 보안 쿠키를 확인한다. 앱은 `X-Platform: android`를 보내고 로그인한 뒤 `Authorization: Bearer <token>`을 추가한다.
- `POST studies`는 `name, nickname, login_id, password, weekday, start_min, zone`을 받는다. 월요일은 1, 일요일은 7이며 시작은 현지 자정부터의 분으로 보낸다. 기기의 IANA 시간대를 쓰고 발표 의무는 기본 활성, N=3, M=1이다.
- `POST join`은 초대 `secret`과 `nickname, login_id, password`, `POST sessions`는 `login_id, password`를 받는다. 모두 성공 시 세션을 발급한다. ID는 공백 없이 1~100자이며 대소문자를 구분한다. 비밀번호는 8~128자다. 별도 회원가입은 없다.
- `#invite=<secret>`과 `#recovery=<secret>`은 주소에서 즉시 지운다. `POST invite/preview`는 초대 유효성만 확인한다. `POST recovery/open`은 30분 안에 한 번만 비밀을 전체 ID와 `reset_token`으로 교환한다. `POST recovery/finish`에는 해당 토큰과 선택적으로 새 `password`를 보낸다. 변경한 경우 모든 세션을 폐기한다. 두 경로 모두 세션을 발급하지 않는다.
- 공개 계정 요청은 단일 프로세스에서 60초마다 IP당 120회, 비밀당 60회, 비밀번호 로그인은 ID당 10회까지 처리한다.
- `GET study`에서 `study, me, admin`을 확인한다. 로그인 후 변경 요청에는 조회 당시 `me.id`를 `If-Member`에 담는다. 수정 시 `If-Match`에 자원 버전을 넣는다. 초대 생성·교체는 스터디 버전, 복구 발급과 추방은 대상 구성원 버전을 쓴다.
- 전체 경로와 상태 코드는 [API 경계](../../docs/implementation/README.md#api-경계), 입력 스키마는 [공통 계약](../../packages/contracts/)을 참조한다. 오류 응답은 `{ "error": "..." }` 형식이다.
