# 데이터와 도메인 모델

## 관계와 테이블 정의

```mermaid
erDiagram
    member ||--o| study : administers
    member ||--o{ session : opens
    member ||--o{ rest : schedules
    study ||--o{ meeting : schedules
    meeting ||--o{ participation : contains
    member ||--o{ participation : records
    participation ||--o{ material : shares
    member ||--o{ post : writes
    post o|--o{ post : replies
    member ||--o{ preference : chooses
    member ||--o{ notification : receives
    notification ||--o{ delivery : queues
    session ||--o{ delivery : targets
```

PostgreSQL에서 I는 BIGINT, T는 TEXT, B는 BYTEA, bool은 BOOLEAN이다. `?`만 NULL 허용. 시간은 UTC 초, 날짜는 스터디 시간대의 YYYY-MM-DD로 저장한다. `id`는 별도 표시가 없으면 I 기본키, `→`는 외래키이며 기본 삭제 정책은 RESTRICT다. 모든 수정 가능 행에 version I 기본 1을 두고 변경 때 증가시킨다. 스터디는 id=1 고정으로 운영자와 함께 초기화한다. 나머지 구성원도 이 스터디 한 곳에만 속한다.

| 테이블 | 필드 | 키·검증 및 용도 |
| --- | --- | --- |
| member | id, nickname T, joined_at I, status T, left_at I?, first_round I, excluded_from I?, personal_hash B? | active, expelled, left. 공백 이름 거부. 재적 회차 범위는 first_round 이상 excluded_from 미만(없으면 계속). 활성일 때만 개인 해시 존재, UNIQUE |
| study | id, admin_id I→member, invite_hash B?, name T, zone T, weekday I, start_min I, end_min I, lead_min I, minimum I, enabled bool, n I, m I, rule_epoch I | 최초 설정을 초기화 명령에 입력. IANA 시간대 고정, ISO 요일 1~7, 하루 중 분 0≤시작<종료≤1440, 마감 선행 분≥0, 최소 인원≥1, 1≤M≤N 제안 |
| session | token_hash B PK, member_id I→member, expires_at I, platform T, push_token B? | web, android, ios. 앱 토큰은 암호화. 구성원 인덱스 |
| rest | id, member_id I→member, first_day T, last_day T | 시작≤종료, 양 끝 포함 |
| meeting | id, study_id I→study, starts I, ends I, deadline I, weekday I, start_min I, end_min I, lead_min I, minimum I, deadline_count I?, decision T, revision I, closed_at I?, enabled bool?, n I?, m I?, rule_epoch I? | deadline≤starts<ends. decision은 pending, sufficient, required, proceed. 종료 시 규칙 복사. `WHERE closed_at IS NULL`인 study_id 부분 유일 인덱스, starts 인덱스 |
| participation | meeting_id I→meeting, member_id I→member, response T?, signed_up bool, title T?, attended bool, presented bool | 앞 두 열 복합 PK, 역순 인덱스. 응답 yes/no, NULL 또는 행 없음은 미응답. bool 기본 false, 제목은 선택 |
| material | id T PK, meeting_id I, member_id I, url T?, filename T?, content B?, created_at I | 두 ID→participation 복합 FK. URL 하나 또는 파일명과 본문 한 쌍. 목록 조회에서 본문 제외 |
| post | id T PK, author_id I→member, parent_id T?→post, body T, created_at I, deleted_at I? | 부모 없으면 공지. 삭제 시 본문 비우고 자식 관계 보존 |
| preference | member_id I→member, kind T, enabled bool | 앞 두 열 PK. 종류는 [알림 표](operations.md) 참조 |
| notification | id, member_id I→member, kind T, event_key T, target T, created_at I, invalid bool | UNIQUE(member_id,kind,event_key), 구성원·생성시각 인덱스. target은 허용된 내부 경로 |
| delivery | notification_id I→notification, token_hash B→session, attempts I, next_at I, state T | 앞 두 열 PK. session 삭제 시 CASCADE. 대기·성공·포기, 상태와 다음 시각 인덱스 |

## 집합과 명령 경계

- **구성원**이 세션과 휴식을 소유한다. 상태 전환은 현재 구성원만 가능하다. 추방 시 이력을 그대로 두고 향후 출석 대상과 평가에서 제외한다. 종료 전 추방된 사람의 기존 실적은 보존하고 이탈 뒤 종료분에는 경고를 부과하지 않는다. meeting.id는 1부터 순차 증가하는 회차 번호다. 초기 운영자의 first_round는 1이고 가입 시 열린 회차 번호를 first_round에, 이탈 시 열린 회차 번호를 excluded_from에 적는다. 두 경계는 회차 생성과 같은 쓰기 잠금 아래 결정하며 시각은 표시 전용이다. 예를 들어 같은 초에 7회 종료 후 추방하면 excluded_from=8이라 7회까지 평가하고, 추방 후 종료하면 7이라 6회까지만 평가한다. 정정 시에도 이 범위를 사용한다.
- **스터디**는 기본 일정과 규칙을 소유한다. 초기화 시 첫 회차를 함께 만들고 설정 수정은 다음 신규 일정부터 적용한다. 신규 회차 생성 시 study의 요일, 시작·종료 분, 마감 선행 분, 최소 인원을 meeting으로 복사한다. 이월은 회차에 복사한 요일·시각을, 직접 변경은 입력 시각을 쓴다. 두 경우 모두 마감은 회차에 복사한 선행 분으로 계산하며 최소 인원도 그대로 둔다. 예를 들어 토요일에서 월요일로 설정을 바꿔도 기존 회차 이월은 다음 토요일이며 종료 후 새 회차부터 월요일이다. 시간대의 요일·시각으로 다음 시작을 정한 뒤 UTC로 변환하고 lead_min을 뺀다. 이월은 현재 예정일 다음 정기일, 종료는 종료 시각과 현재 예정 종료 중 늦은 시점 이후 첫 정기일을 제안한다. 직접 변경 시 기존 종료 회차와 순서가 역전되는 입력은 거부한다.
- **회차**가 참여와 자료를 소유한다. 응답·신청·출석·발표는 서로 독립된 필드다. 제목 없는 신청도 signed_up으로 남긴다. 회차별 한 사람의 실제 발표 여부를 한 번 센다는 가정이다. 누락 정정 시 신청이 없어도 실적 행을 만들 수 있다.
- **게시물**은 소유자를 고정한다. **알림**은 이벤트 발생과 같은 트랜잭션에서 사용자별로 만든다. 발송 결과는 따로 기록한다. 통계는 저장하지 않고 종료된 회차의 참여에서 읽는다.

```mermaid
stateDiagram-v2
    [*] --> pending
    pending --> sufficient : 마감 충족
    pending --> required : 마감 미달
    required --> proceed : 운영자 정상 진행
    required --> pending : 변경 또는 이월
    proceed --> pending : 변경 또는 이월
    sufficient --> pending : 변경 또는 이월
    pending --> pending : 변경 또는 이월
    sufficient --> closed : 수동 종료
    proceed --> closed : 수동 종료
    pending --> closed : 마감 전 수동 종료 제안
    closed --> closed : 운영자 정정
```

### 원자성과 시점

쓰기 명령은 풀에서 빌린 한 연결로 트랜잭션을 시작하고 권한과 버전을 재확인한다. 재적·설정·회차에 영향을 주는 명령과 마감 작업은 먼저 `SELECT id FROM study WHERE id = 1 FOR UPDATE`로 같은 행을 잠근 뒤 열린 회차를 조회한다. 다음 회차 번호는 잠금 안에서 현재 번호에 1을 더해 정한다. 잠금 대기 중 마감이 지날 수 있으므로 시각은 잠금 획득 후 확인한다.

동일 회차를 바꾸는 명령은 회차 version도 올린다. 마감 작업은 주기 실행과 현황 요청, 응답·재적 변경·일정 변경·종료 **직전**에 서버 시각≥deadline이고 pending이면 한 번만 수행한다. 당시 재적자 중 yes 수를 deadline_count에 고정한다. 미달이면 required로 남겨 종료를 막고 뒤늦은 응답은 현재 수만 바꾼다. 마감 처리는 후속 명령 거절 시에도 유지한다. 예를 들어 최소 3명, 마감 때 2명, 이후 3명이면 2와 3을 함께 표시한다.

변경과 이월은 같은 id의 시각과 마감을 다시 정하고 revision을 늘려 옛 예약을 무효화한다. deadline_count를 비우고 pending부터 새 마감을 평가한다. 이월 시 모든 response만 NULL로 바꾼다. 종료는 closed_at과 규칙을 확정하고 평가·알림 저장과 다음 회차 삽입까지 한 번에 커밋한다. 중복 종료 요청은 열린 상태 조건으로 차단한다. 정정은 새 회차를 만들지 않는다.

### 평가 도메인 서비스

[경고 규칙과 N=5, M=2 예시](../requirements/business-rules.md)를 순수 함수로 구현한다. 종료된 회차를 starts, id 순서로 읽고 각 구성원별로 아래 연산을 한다. 정정 시에도 처음부터 재생해 정정 직전 상태를 복원하고 해당 시점 이후 결과를 교체한다. 별도 캐시와 부분 무효화가 필요 없다.

1. 출석과 발표 합계를 각 플래그로 누적하고 마지막 실제 발표일을 갱신한다. 경과 일수는 현지 오늘과 해당 날짜 차이다. 10일에 발표했다면 13일은 3일, 이력이 없으면 ‘발표 없음’이다.
2. 종료 당시 재적자에게 당시 규칙을 적용한다. 아래 rule_epoch 변경 처리를 먼저 하고 비활성은 평가를 건너뛴다. 사전 안내는 열린 회차가 현재 study 규칙으로 종료된다고 가정해 계산한다. 결석이면 평가 상태를 유지한다.
3. 출석했고 경고가 있으며 발표했다면 경고를 0으로 하고 큐를 이번 발표 하나로 교체한 뒤 끝낸다.
4. 나머지 출석에서는 발표 여부를 넣고 최근 N개만 유지한다. N개가 찼고 참의 수가 M 미만이면 경고를 1 더한다.
5. 같은 함수에 다음 출석과 미발표를 가상 입력해 경고 증가 여부를 확인한다. 실제 통계는 바꾸지 않는다.

## 열린 질문과 검증용 가정

[MVP의 미합의 항목](../requirements/mvp.md)은 아래처럼 분리한다. 합의 전에는 수용 기준으로 고정하지 않는다.

| 확인할 정책 | 설계 검증용 선택과 변경 지점 |
| --- | --- |
| 날짜 직접 변경과 마감 후 회복 | 직접 변경은 응답 유지, 미달 판정 유지. 회차 명령에서 변경 |
| 휴식과 탈퇴 | 휴식은 기간 표시와 열람·응답 허용, 리마인드 제외, 기존 경고 유지. 자진 탈퇴는 추방과 같은 보존. 유일 운영자 이탈은 차단 제안 |
| 규칙 변경 | 종료 시 설정 기준. study.rule_epoch는 1부터 시작해 활성 전환 또는 활성 N/M 변경 때마다 1씩 증가한다. 종료된 meeting에 복사해 두고 직전 종료분과 값이 다르면 재적자의 평가 큐와 경고를 새로 시작하고 누적 실적 유지. 평가 함수에서 처리 |
| 댓글 | 공지에 한 단계만 허용하는 안. 부모 종류 검증으로 격리 |
| 수신자와 시각 | [알림 표](operations.md)의 제안 적용 |
| 실제 발표만 있고 출석 누락 | 두 플래그를 유지하고 운영자에게 확인 표시. 미정정 시 발표 통계에만 반영할지 확인 필요 |
