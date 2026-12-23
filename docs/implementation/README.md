# 단일 스터디 구현 설계

[요구사항](../requirements/requirements.md) R01~R21을 [비즈니스 규칙](../requirements/business-rules.md)과 [MVP 범위](../requirements/mvp.md)에 맞춰 구현하는 제안이다. 한 서버가 하나의 열린 회차를 관리한다. 세 플랫폼은 같은 화면과 API를 사용한다.

| 설계 문서 | 구현 시 확인할 내용 |
| --- | --- |
| [데이터와 도메인](data.md) | ERD, 테이블, 회차 전이, 경고 재계산 |
| [화면](screens.md) | 화면별 배치, 권한, 실패 복구 |
| [사용자 흐름](flows.md) | R 번호별 진입점과 결과 |
| [보안과 운영](operations.md) | 인증 경계, 자료, 백업, 비용, 인수 시험 |

## 시스템과 기술 스택

```mermaid
flowchart LR
    W["반응형 웹"] -->|HTTPS| C["Caddy"]
    A["Android · iOS"] -->|HTTPS| C
    C -->|정적 파일| U["웹 빌드"]
    C -->|JSON 또는 파일| B["Fastify API와 타이머"]
    B --> D["로컬 SQLite"]
    B -->|HTTPS| F["FCM"]
    F -->|Android| A
    F --> P["APNs"]
    P -->|iOS| A
```

| 선택안 | 대안과 선택 이유 | 대가 |
| --- | --- | --- |
| TypeScript, React 19, Vite, CSS 변수, Capacitor 8 | 개별 네이티브 UI보다 공통 폼·달력 검증이 쉽다 | 앱 링크, 파일, 푸시는 실제 기기별 시험 필요 |
| Node.js 24, Fastify 5, JSON Schema, Caddy 2 | 서버리스 분산 처리보다 상시 타이머와 로컬 트랜잭션이 단순하다 | 호스트 장애 시 전체 중단 |
| SQLite 3 WAL, better-sqlite3, SQL 마이그레이션 | 관리형 PostgreSQL과 별도 객체 저장소의 고정비 및 파일 정합성 관리 절감 | 단일 작성자, 파일 증가 시 백업 비용 |
| Firebase Admin SDK, 앱의 Firebase Messaging | 서버의 푸시 전송 경로를 FCM 하나로 통일 | iOS용 APNs 자격 설정과 기기 토큰 갱신 필요 |

버전은 도입 후보이며 구현 시작 시 네이티브 빌드 호환성을 확인하고 잠금 파일로 고정한다. 단일 VM에서 서비스 관리자가 API를 재시작한다. 웹은 Caddy가 배포하고 앱은 같은 웹 산출물을 패키지에 포함한다.

## 서비스별 프로젝트 구조

| 경로 | 책임과 의존 방향 |
| --- | --- |
| `packages/contracts` | 요청·응답 스키마와 오류 코드. 양쪽에서 참조하며 DB 모델을 노출하지 않는다 |
| `apps/api/src/http` | 세션 확인, 입력 검증, 오류 변환 후 usecases 호출 |
| `apps/api/src/usecases` | 권한, 트랜잭션과 이벤트 저장 조율. domain 함수와 db 쿼리 사용 |
| `apps/api/src/domain` | membership, meeting, evaluation, board, notifications의 순수 규칙. HTTP·SQL 의존 없음 |
| `apps/api/src/db`, `apps/api/migrations` | 준비된 SQL, 연결, 순번별 DDL |
| `apps/api/src/jobs` | 기동 시와 매분 마감·예약 처리 및 푸시 재시도. 명령은 usecases 경유 |
| `apps/web/src` | pages → features → api, 공통 ui와 theme, platform 인터페이스 및 브라우저 구현 |
| `apps/mobile` | capacitor.config, android, ios, src의 링크·키 저장소·다운로드·푸시 어댑터를 웹 빌드에 주입 |
| `tests`, `deploy` | 도메인·통합·Playwright 시험, Caddy 및 서비스 설정, 백업 절차 |

## API 경계

`/api/v1` 아래 HTTPS JSON을 기본으로 한다. 표에서 중괄호는 경로의 선택지다. 주체와 시각은 서버에서 결정한다. 목록은 cursor와 limit으로 페이지를 나눈다.

| 화면 | 메서드와 상대 경로 | 입력 → 결과 |
| --- | --- | --- |
| S1 | POST join, sessions | 초대 비밀·닉네임 또는 개인 비밀 → 세션과 내 정보, 가입 때만 개인 링크 |
| S4, S7, S8 | GET members, PATCH me, POST me/{rest,leave}, POST members/:id/{expel,reissue}, POST study/invite | 닉네임, 양 끝 날짜 또는 대상 → 상태 또는 새 링크 |
| S2, S7 | GET study, PUT study, GET meetings/current | 기본 설정과 의무 규칙 → 저장된 설정(최초 일정은 초기화 CLI에서만 생성), 현황에는 마감 당시 수와 현재 수 포함 |
| S2, S3 | PUT meetings/:id/response, POST meetings/:id/decision | 예정 여부 또는 진행·변경·이월과 새 시각 → 갱신 현황 |
| S3 | PUT meetings/:id/signup, POST meetings/:id/materials, GET materials/:id | 선택 제목, multipart 파일 또는 URL → 신청, 자료 ID, 인증 다운로드 또는 링크 |
| S3 | PUT meetings/:id/records/:member, POST meetings/:id/close | 실제 출석·발표 중 지정 필드만 설정 또는 종료 → 평가와 다음 일정 |
| S4, S5 | GET members/:id/history, stats, meetings, meetings/:id, talks | 기간 또는 검색어 → 이력, 집계, 달력, 상세, 발표 목록 |
| S6 | GET posts, posts/:id, POST posts, PATCH 및 DELETE posts/:id | 본문과 선택 부모 ID → 공지 또는 댓글 |
| S8 | GET inbox, GET 및 PUT preferences, PUT devices/current, DELETE sessions/current | 종류별 on/off, 앱 토큰 → 알림, 설정, 기기 등록, 로그아웃 |

생성은 201, 조회·갱신은 200, 본문 없는 성공은 204로 응답한다. 변경 가능한 자원에는 version을 제공하고 수정 시 If-Match로 비교한다. 일정에 종속된 쓰기는 회차 버전도 확인한다. 충돌은 409로 최신 내용을 다시 보여 주고 사용자 확인 후 재요청한다. 통신 단절 시 GET으로 결과를 확인하며, 가입 응답 유실은 운영자가 대상 확인 후 재발급으로 복구한다. 자료·글 생성은 클라이언트 UUID를 PK로 보내 같은 작성자와 같은 내용의 재시도만 기존 결과를 돌려준다.
