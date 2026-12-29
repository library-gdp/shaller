# 스터디 서비스 구현 설계

[요구사항](../requirements/requirements.md) R01~R26을 [비즈니스 규칙](../requirements/business-rules.md)과 [MVP 범위](../requirements/mvp.md)에 맞춰 구현한다. 한 서버가 스터디마다 하나의 열린 회차를 관리한다. 웹과 Android 앱은 같은 화면과 API를 사용한다.

| 설계 문서 | 구현 시 확인할 내용 |
| --- | --- |
| [데이터와 도메인](data.md) | ERD, 테이블, 회차 전이, 경고 재계산 |
| [화면](screens.md) | 화면별 배치, 권한, 실패 복구 |
| [사용자 흐름](flows.md) | R 번호별 진입점과 결과 |
| [보안과 운영](operations.md) | 인증 경계, 자료, 백업, 비용, 인수 시험 |
| [GitHub Actions 릴리스와 Jenkins 서버 배포](ci.md) | 버전 입력, Docker Hub 태그, 서명 APK, SSH 대상 노드 설정과 서버 교체·복구 |

## 시스템과 기술 스택

```mermaid
flowchart LR
    W["반응형 웹"] -->|HTTPS| P["Nginx Proxy Manager · TLS 종료"]
    A["Android"] -->|HTTPS /api| P
    P -->|HTTP · app-services| B["shaller-server:31765 · Next.js · 정적 리소스 · /api · 타이머"]
    B -->|shaller-net| D["외부 PostgreSQL"]
    B -->|HTTPS| F["FCM"]
    F -->|Android| A
    J["Jenkins 에이전트"] -->|Docker로 실행| C["배포용 SSH 클라이언트"]
    C -->|SSH| H["대상 노드 · /srv/shaller"]
    H -->|백업과 격리 복원 시험| R["일회성 PostgreSQL 17"]
    H -->|동일 이미지 ID| M["status · migrate · verify"]
    M -->|shaller-net| D
    H -->|readiness 통과 후 이름 전환| B
```

| 선택안 | 대안과 선택 이유 | 대가 |
| --- | --- | --- |
| TypeScript, React 19, CSS 변수, Capacitor 8 | 개별 네이티브 UI보다 공통 폼·달력 검증이 쉽다 | 앱 링크, 파일, 푸시는 실제 기기별 시험 필요 |
| Next.js App Router, Node.js 24 런타임, JSON Schema | 기존 Nginx Proxy Manager를 통해 한 도메인에서 화면과 API를 제공한다 | 프록시와 서버 사이의 Docker 네트워크를 관리 |
| PostgreSQL, SQL 마이그레이션 | 행 잠금으로 회차 변경 순서를 제어하고 자료와 메타데이터를 함께 커밋한다 | DB 운영과 파일 증가에 따른 백업 비용 |
| Firebase Admin SDK, 앱의 Firebase Messaging | 서버의 푸시 전송 경로를 FCM 하나로 통일 | 기기 토큰 갱신 필요 |

버전은 도입 후보이며 구현 시작 시 네이티브 빌드 호환성을 확인하고 잠금 파일로 고정한다.

[Nginx Proxy Manager](operations.md#https-운영)가 외부 HTTPS 요청을 [Next.js 커스텀 서버](https://nextjs.org/docs/app/guides/custom-server)에 HTTP로 전달한다. Next.js가 페이지와 정적 리소스를 제공하고 `/api/v1` 아래의 동적 요청은 Route Handler가 처리한다. 모바일 앱은 공통 화면을 패키지에 포함하고 같은 HTTPS API를 호출한다.

## 서비스별 프로젝트 구조

| 경로 | 책임과 의존 방향 |
| --- | --- |
| `packages/contracts` | 요청·응답 스키마와 오류 코드. 양쪽에서 참조하며 DB 모델을 노출하지 않는다 |
| `apps/web/server.mjs` | Next.js 준비, 내부 HTTP 요청 수신, 클라이언트 IP 확인, /api/health/live 및 /api/health/ready 처리, 스키마 확인 후 타이머 작업 실행 |
| `apps/web/src/app/api/v1/**/route.ts` | 세션 확인, 입력 검증, 오류 변환 후 usecases 호출 |
| `apps/web/src/server/usecases` | 권한, 트랜잭션과 이벤트 저장 조율. domain 함수와 db 쿼리 사용 |
| `apps/web/src/server/domain` | membership, meeting, evaluation, board, notifications의 순수 규칙. HTTP·SQL 의존 없음 |
| `apps/web/src/server/db`, `apps/web/migrations` | 매개변수화한 SQL, PostgreSQL 연결 풀, 순번별 DDL |
| `apps/web/src/server/jobs` | 기동 시와 매분 예약 처리 및 푸시 재시도. 명령은 usecases 경유 |
| `apps/web/src/app`, `apps/web/public` | 페이지에서 공통 화면과 브라우저 어댑터를 연결하고 공개 정적 파일 제공 |
| `packages/ui` | 웹과 앱의 공통 화면, 테마, API 클라이언트와 플랫폼 인터페이스 |
| `apps/mobile` | capacitor.config, android, src의 링크·키 저장소·다운로드·푸시 어댑터를 공통 화면에 연결 |
| `tests`, `ci` | 도메인·통합 시험, 서버 이미지 릴리스와 배포 검증 |

## API 경계

`/api/v1` 아래 HTTPS JSON을 기본으로 한다. 표에서 중괄호는 경로의 선택지다. 주체와 시각은 서버에서 결정한다. 인증 후에는 세션의 member.study_id가 현재 스터디를 결정한다. GET study와 PUT study도 이 범위에 한정한다. 목록은 cursor와 limit으로 페이지를 나눈다.

| 화면 | 메서드와 상대 경로 | 입력 → 결과 |
| --- | --- | --- |
| S1 | POST studies | 스터디 이름, 기기 시간대, 요일, 시작 분, 운영자 닉네임·ID·비밀번호 → 스터디와 첫 회차 생성, 운영자 세션 |
| S1 | POST invite/preview, join | 초대 비밀 → 유효 여부. 참여 시 새 ID·비밀번호·닉네임도 입력 → 일반 구성원 세션 |
| S1 | POST sessions | 로그인 ID·비밀번호 → 기존 계정의 새 기기 세션 |
| S1 | POST recovery/open, recovery/finish | 일회용 비밀 → 전체 ID와 변경용 토큰, 만료 시각. 변경용 토큰과 선택적 새 비밀번호 → 복구 종료, 세션 발급 없음 |
| S4 | GET study/invite, POST study/invite, POST study/invite/rotate | 운영자 전용. 조회, 최초 발급 또는 재사용, 명시적 재발급 → 링크와 스터디 버전 |
| S4, S8 | GET members, PATCH me, POST me/{rest,leave}, POST members/:id/{expel,recovery} | 닉네임, 양 끝 날짜 또는 대상 → 상태 또는 계정 복구 링크와 만료 시각 |
| S2, S7 | GET study, PUT study, GET meetings/current | 기본 일정과 의무 규칙 또는 현재 회차와 참석 예정 수 |
| S2, S3 | PUT meetings/:id/response, POST meetings/:id/schedule | 예정 여부 또는 직접 변경·이월 → 갱신 현황 |
| S3 | PUT meetings/:id/signup, POST meetings/:id/materials, GET materials/:id | 선택 제목, multipart 파일 또는 URL → 신청, 자료 ID, 인증 다운로드 또는 링크 |
| S3 | PUT meetings/:id/records/:member, POST meetings/:id/close | 실제 출석·발표 중 지정 필드만 설정 또는 종료 → 평가와 다음 일정 |
| S4, S5 | GET members/:id/history, stats, meetings, meetings/:id, talks | 기간 또는 검색어 → 이력, 집계, 달력, 상세, 발표 목록 |
| S6 | GET posts, posts/:id, POST posts, PATCH 및 DELETE posts/:id | 본문과 선택 부모 ID → 공지 또는 댓글 |
| S8 | GET inbox, GET 및 PUT preferences, PUT devices/current, DELETE sessions/current | 종류별 on/off, 앱 토큰 → 알림, 설정, 기기 등록, 로그아웃 |

S2~S8 화면은 조회 당시의 member.id를 변경 요청의 `If-Member` 헤더에 보낸다. 서버는 세션의 구성원과 다르면 409로 거절한다. 다른 탭에서 로그아웃하고 새로 로그인한 뒤 이전 화면의 설정이 새 스터디에 저장되는 것을 막는다.

계정 생성과 로그인에 성공하면 웹은 세션 쿠키를, Android는 본문의 토큰을 받는다. 생성·참여 요청에서 ID가 중복되면 409로 거절하며 소속을 변경하지 않는다. [입력과 인증 방식](../../apps/web/README.md)을 참고한다.

생성은 201, 조회·갱신은 200, 본문 없는 성공은 204로 응답한다. 변경 가능한 자원에는 version을 제공하고 수정 시 If-Match로 비교한다. 일정에 종속된 쓰기는 회차 버전도 확인한다. 충돌은 409로 최신 내용을 다시 보여 주고 사용자 확인 후 재요청한다. 통신 단절 시 GET으로 결과를 확인하며, 계정 생성 응답을 잃으면 세션을 다시 확인하거나 입력한 ID와 비밀번호로 로그인한다. 자료·글 생성은 클라이언트 UUID를 PK로 보내 같은 작성자와 같은 내용의 재시도만 기존 결과를 돌려준다.
