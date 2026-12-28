# Shaller 웹 서버 실행

저장소 루트에서 Node.js 24와 PostgreSQL을 사용한다. `npm ci` 후 아래 환경 변수를 설정하고 `npm run migrate`, 최초 운영자 등록, `npm run build`, `npm start` 순으로 실행한다.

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

## 운영자 등록과 복구

빈 데이터베이스에서 다음 예시의 UUID를 새 값으로 교체하고 운영 정보를 입력한다. 시작·종료 시각은 현지 자정부터의 분, 요일은 월요일 1부터 일요일 7까지다.

```sh
npm run --silent init-study <<'JSON'
{
  "name": "토요 스터디", "zone": "Asia/Seoul", "nickname": "운영자",
  "create_key": "a12c3aa8-99a6-42fe-a1f3-8063a9240809",
  "weekday": 6, "start_min": 600, "end_min": 720, "lead_min": 60,
  "minimum": 3, "enabled": true, "n": 5, "m": 2
}
JSON
```

표준 출력의 `personal_link`로 운영자 계정에 접속할 수 있다. 안전하게 보관하고 명령 출력을 로그에 수집하지 않는다. 이후에는 기존 운영자만 같은 형식으로 `POST /api/v1/studies`를 호출할 수 있다. 응답을 잃었다면 같은 UUID로 재시도한다. 409와 `already_created`가 돌아오면 호스트 관리자가 `study.create_key`로 생성된 스터디 ID를 확인한다.

운영자 본인과 대상 스터디 ID를 별도로 확인한 뒤 호스트 관리자가 `npm run --silent recover-admin -- 1`에서 1을 대상 ID로 바꿔 실행한다. 기존 개인 링크와 모든 기기 세션이 폐기된다. 새 링크를 본인에게만 전달한다. 운영자 변경 감사 로그는 접근이 제한된 곳에 보관한다.

## 인증과 동시 수정

- 웹은 `GET /api/v1/csrf`로 받은 `csrf` 값을 변경 요청의 `X-CSRF-Token` 헤더에 넣는다. 서버는 같은 출처와 보안 쿠키를 확인한다. 앱은 링크 교환 시 `X-Platform: android`를 보내고 이후 요청에는 `Authorization: Bearer <token>`을 보낸다.
- 링크 조각은 `#invite=<secret>` 또는 `#personal=<secret>`이다. 주소에서 즉시 지우고 `POST links/preview`에 `{ kind, secret }`을 보내 `valid`와 `same`을 확인한다. `POST join`은 `{ secret, nickname }`, `POST sessions`는 `{ secret }`을 받는다. 단일 서버에서 60초마다 IP당 120회, 비밀당 60회까지 허용한다.
- `GET study`에서 `study`, `me`, `admin`을 확인한다. 접속 이후 모든 변경 요청은 조회 당시 `me.id`를 `If-Member`에 담는다. 수정할 때는 대상의 `version`을 `If-Match`에 담는다. 초대 교체는 스터디 버전, 개인 링크 재발급과 추방은 대상 구성원 버전을 쓴다.
- 전체 경로와 상태 코드는 [API 경계](../../docs/implementation/README.md#api-경계), 입력 스키마는 [공통 계약](../../packages/contracts/)을 참조한다. 오류 응답은 `{ "error": "..." }` 형식이다.
