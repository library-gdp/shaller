# 데이터와 도메인 모델

## 관계와 테이블 정의

```mermaid
erDiagram
    study ||--|{ member : includes
    member ||--o| study : administers
    member ||--o{ session : opens
    member ||--o| account_recovery : recovers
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

타입은 PostgreSQL 기준이며 `?`가 붙은 필드만 NULL을 허용한다. 시각은 UTC 기준 초로, 날짜는 스터디 시간대의 `YYYY-MM-DD` 형식으로 저장한다. 외래키의 기본 삭제 정책은 `RESTRICT`다. 각 테이블의 `id`는 모든 스터디에 걸쳐 고유하다.

일회용 복구 행을 제외한 수정 가능한 행에는 아래 공통 필드를 추가한다.

| 필드 | 타입 | 설명과 제약 |
| --- | --- | --- |
| `version` | BIGINT | 동시 수정 감지에 쓰는 행 버전. 1부터 시작해 변경할 때마다 증가한다. |

### 구성원 (`member`)

스터디에 가입한 한 사람의 접속 정보와 재적 범위를 기록한다. 구성원은 정확히 한 스터디에 속한다. 같은 사람이 다른 스터디에 가입하면 별도 행을 만든다. 복합 외래키 참조를 위해 `UNIQUE(study_id, id)`를 둔다.

| 필드 | 타입 | 설명과 제약 |
| --- | --- | --- |
| `id` | BIGINT | 기본키. 구성원 식별자 |
| `study_id` | BIGINT | 외래키 → `study.id`. 가입 후 변경할 수 없다. |
| `nickname` | TEXT | 표시 이름. 공백만으로 된 이름은 허용하지 않는다. |
| `joined_at` | BIGINT | 가입 시각 |
| `status` | TEXT | 재적 상태. 활동 중 `active`, 추방 `expelled`, 탈퇴 `left` |
| `left_at` | BIGINT? | 추방 또는 탈퇴 시각 |
| `first_round` | BIGINT | 재적에 포함되는 첫 회차 번호 |
| `excluded_from` | BIGINT? | 재적에서 제외되는 첫 회차 번호. NULL이면 이후에도 계속 포함한다. |
| `login_id` | TEXT | 서비스 전체 고유 ID. 닉네임과 분리하며 탈퇴·추방 이후에도 같은 ID를 다시 등록할 수 없다. |
| `password_hash` | BYTEA? | 활동 중인 계정의 개별 salt와 scrypt 결과. 이탈 시 제거한다. |

### 계정 복구 (`account_recovery`)

한 구성원에 한 행만 둔다. 발급과 재발급 시 링크 해시만 저장한다. 링크를 열면 재설정 전용 해시로 교체하고 완료·탈퇴·추방 시 행을 삭제한다. 두 해시 중 하나만 존재할 수 있다.

| 필드 | 타입 | 설명과 제약 |
| --- | --- | --- |
| `member_id` | BIGINT | 기본키이자 `member.id` 외래키 |
| `link_hash` | BYTEA? | 아직 사용하지 않은 복구 비밀의 고유 해시 |
| `reset_hash` | BYTEA? | ID 확인 후 같은 화면에서만 쓰는 일회용 토큰의 고유 해시 |
| `expires_at` | BIGINT | 발급 시각 + 1,800초. 두 단계 모두 이 시각부터 거절 |

### 스터디 (`study`)

스터디별로 운영자 한 명을 지정하고 신규 회차의 기본 일정과 발표 의무 규칙을 관리한다. N과 M의 범위는 `1 ≤ M ≤ N`으로 제한한다.

| 필드 | 타입 | 설명과 제약 |
| --- | --- | --- |
| `id` | BIGINT | 기본키. 스터디 식별자 |
| `admin_id` | BIGINT | 같은 스터디의 운영자. 지연 복합 외래키 `(id, admin_id)` → `member(study_id, id)` |
| `invite_code` | TEXT? | 재공유용 고유 난수. 운영자 초대 API에서만 반환하며 일반 스터디 응답에서 제외한다. |
| `name` | TEXT | 스터디 이름 |
| `zone` | TEXT | 고정된 IANA 시간대 |
| `weekday` | BIGINT | 정기 모임의 ISO 요일. 월요일 1부터 일요일 7까지 |
| `start_min` | BIGINT | 자정부터 시작까지의 분. 0~1439. |
| `enabled` | BOOLEAN | 발표 의무 규칙의 활성화 여부. 기본값 true |
| `n` | BIGINT | 평가에 사용하는 최근 실제 출석 횟수 N. 기본값 3 |
| `m` | BIGINT | 최근 N회 출석 중 필요한 최소 발표 횟수 M. 기본값 1 |
| `rule_epoch` | BIGINT | 평가 구간 번호. 변경 기준은 [열린 질문](#열린-질문과-검증용-가정) 참조 |

### 기기 세션 (`session`)

구성원이 웹이나 앱에 접속할 때 발급한 세션을 기록한다. 구성원별 조회를 위해 `member_id`에 인덱스를 둔다.

| 필드 | 타입 | 설명과 제약 |
| --- | --- | --- |
| `token_hash` | BYTEA | 기본키. 세션 토큰 해시 |
| `member_id` | BIGINT | 외래키 → `member.id`. 세션을 발급받은 구성원 |
| `expires_at` | BIGINT | 세션 만료 시각 |
| `platform` | TEXT | 접속 환경. `web`, `android` |
| `push_token` | BYTEA? | 암호화한 앱 푸시 토큰 |

### 휴식 (`rest`)

구성원이 등록한 휴식 기간 한 건을 기록한다. 시작일과 종료일을 모두 포함한다.

| 필드 | 타입 | 설명과 제약 |
| --- | --- | --- |
| `id` | BIGINT | 기본키. 휴식 식별자 |
| `member_id` | BIGINT | 외래키 → `member.id`. 휴식을 등록한 구성원 |
| `first_day` | TEXT | 휴식 시작일 |
| `last_day` | TEXT | 휴식 종료일. 시작일과 같거나 이후여야 한다. |

### 회차 (`meeting`)

한 회차의 시작 일정과 실제 종료를 기록한다. 생성할 때 기본 일정을 복사하고 종료할 때 발표 의무 규칙을 복사한다. `starts`에 인덱스를 두고, `study_id`에 `WHERE closed_at IS NULL` 조건의 부분 유일 인덱스를 두어 스터디마다 열린 회차를 하나로 제한한다. `UNIQUE(study_id, id)`와 `UNIQUE(study_id, round_no)`를 둔다.

| 필드 | 타입 | 설명과 제약 |
| --- | --- | --- |
| `id` | BIGINT | 기본키. 회차 식별자 |
| `study_id` | BIGINT | 외래키 → `study.id`. 회차가 속한 스터디 |
| `round_no` | BIGINT | 스터디별로 1부터 순차 증가하는 회차 번호 |
| `starts` | BIGINT | 예정 시작 시각 |
| `weekday` | BIGINT | 이월에 사용할 정기 요일 |
| `start_min` | BIGINT | 자정부터 정기 시작 시각까지의 분 |
| `revision` | BIGINT | 일정 변경이나 이월 때 증가하는 번호. 이전 알림 예약을 무효화한다. |
| `closed_at` | BIGINT? | 실제 종료 처리 시각. NULL이면 열린 회차 |
| `enabled` | BOOLEAN? | 종료 당시 발표 의무 규칙의 활성화 여부 |
| `n` | BIGINT? | 종료 당시 평가 대상 출석 횟수 N |
| `m` | BIGINT? | 종료 당시 최소 발표 횟수 M |
| `rule_epoch` | BIGINT? | 종료 당시 평가 구간 번호 |

### 참여 (`participation`)

한 회차에서 구성원 한 명의 참석 응답, 발표 신청, 실제 출석과 실제 발표를 각각 기록한다. `(meeting_id, member_id)`가 복합 기본키이며 구성원별 조회를 위해 역순 인덱스도 둔다. 모든 BOOLEAN 필드의 기본값은 `false`다.

| 필드 | 타입 | 설명과 제약 |
| --- | --- | --- |
| `meeting_id` | BIGINT | 대상 회차. `study_id`와 함께 `meeting` 참조 |
| `member_id` | BIGINT | 참여자. `study_id`와 함께 `member` 참조 |
| `study_id` | BIGINT | 회차와 참여자가 함께 속한 스터디 |
| `response` | TEXT? | 참석 예정 `yes` 또는 불참 예정 `no`. NULL이거나 행이 없으면 미응답 |
| `signed_up` | BOOLEAN | 발표 신청 여부. 제목 없이도 신청할 수 있다. |
| `title` | TEXT? | 발표 제목 |
| `attended` | BOOLEAN | 실제 출석 여부 |
| `presented` | BOOLEAN | 실제 발표 여부 |

### 발표 자료 (`material`)

참여자가 공유한 자료 한 건을 저장한다. `(meeting_id, member_id)`는 `participation`의 복합 기본키를 참조한다. URL만 저장하거나 파일명과 본문을 한 쌍으로 저장한다.

| 필드 | 타입 | 설명과 제약 |
| --- | --- | --- |
| `id` | TEXT | 기본키. 자료 식별자 |
| `meeting_id` | BIGINT | 자료를 공유한 회차 |
| `member_id` | BIGINT | 자료를 공유한 구성원 |
| `url` | TEXT? | 외부 자료 주소 |
| `filename` | TEXT? | 업로드한 파일 이름 |
| `content` | BYTEA? | 파일 본문. 목록 조회에서는 제외한다. |
| `created_at` | BIGINT | 자료 등록 시각 |

### 게시물 (`post`)

공지와 댓글을 같은 테이블에 저장한다. 댓글의 부모를 참조하기 위해 `UNIQUE(study_id, id)`를 둔다. 삭제할 때 본문을 비우고 댓글과의 연결은 유지한다.

| 필드 | 타입 | 설명과 제약 |
| --- | --- | --- |
| `id` | TEXT | 기본키. 게시물 식별자 |
| `study_id` | BIGINT | 작성자와 부모 게시물이 속한 스터디 |
| `author_id` | BIGINT | 작성자. `study_id`와 함께 `member`를 참조한다. 작성 후 변경할 수 없다. |
| `parent_id` | TEXT? | 부모 게시물. `study_id`와 함께 `post`를 참조한다. NULL이면 공지, 값이 있으면 댓글 |
| `body` | TEXT | 게시물 본문 |
| `created_at` | BIGINT | 작성 시각 |
| `deleted_at` | BIGINT? | 삭제 시각 |

### 알림 수신 설정 (`preference`)

구성원별로 어떤 알림을 받을지 저장한다. `(member_id, kind)`가 복합 기본키다.

| 필드 | 타입 | 설명과 제약 |
| --- | --- | --- |
| `member_id` | BIGINT | 외래키 → `member.id`. 설정을 소유한 구성원 |
| `kind` | TEXT | [알림 계약](operations.md#알림-계약)에 정의한 알림 종류 |
| `enabled` | BOOLEAN | 해당 종류의 알림 수신 허용 여부 |

### 알림 (`notification`)

구성원의 알림함에 표시할 이벤트 한 건을 기록한다. `(member_id, kind, event_key)` 조합은 유일하며, 알림함 조회를 위해 `(member_id, created_at)`에 인덱스를 둔다.

| 필드 | 타입 | 설명과 제약 |
| --- | --- | --- |
| `id` | BIGINT | 기본키. 알림 식별자 |
| `member_id` | BIGINT | 외래키 → `member.id`. 수신자 |
| `kind` | TEXT | 알림 종류 |
| `event_key` | TEXT | 같은 이벤트의 중복 알림을 막는 식별값 |
| `target` | TEXT | 알림을 열 때 이동할 허용된 내부 경로 |
| `created_at` | BIGINT | 알림 생성 시각 |
| `invalid` | BOOLEAN | 알림 무효 여부. 무효가 되면 발송을 중지한다. |

### 푸시 발송 (`delivery`)

알림 한 건의 발송 상태를 기기 세션별로 추적한다. `(notification_id, token_hash)`가 복합 기본키이며, 발송 대상을 찾기 위해 `(state, next_at)`에 인덱스를 둔다.

| 필드 | 타입 | 설명과 제약 |
| --- | --- | --- |
| `notification_id` | BIGINT | 외래키 → `notification.id`. 발송할 알림 |
| `token_hash` | BYTEA | 외래키 → `session.token_hash`. 대상 세션. 세션 삭제 시 발송 행도 삭제한다(`CASCADE`). |
| `attempts` | BIGINT | 발송 시도 횟수 |
| `next_at` | BIGINT | 다음 발송 시도 시각 |
| `state` | TEXT | 발송 상태. 대기, 성공, 포기 |

## 스터디 생성과 참조 무결성

- S1에서 세션이 없는 사용자가 스터디를 생성한다. 새 ID가 전역 유일 제약에 걸리면 계정·스터디·회차·세션을 전부 롤백한다. 초대 가입에서도 같은 제약을 적용한다.
- 새 운영자용 member.id를 먼저 할당한다. 이 값을 admin_id로 지정해 study를 넣고, 새 study.id를 가진 운영자 member와 첫 meeting(round_no=1), 로그인 세션을 한 트랜잭션에서 만든다. 운영자 FK는 `DEFERRABLE INITIALLY DEFERRED`로 커밋 시 검사한다. 실패하면 모두 롤백한다. 첫 시작은 생성 시각 이후 첫 정기 일정으로 잡는다.
- participation은 (study_id,meeting_id)와 (study_id,member_id)를 각각 meeting과 member의 (study_id,id)에 연결한다. post도 (study_id,author_id)와 (study_id,parent_id)를 각각 member와 post에 연결한다. 다른 스터디의 구성원으로 출석을 기록하거나 다른 게시판에 댓글을 달 수 없다.
- 자료는 participation, 세션·휴식·알림 설정·알림은 member를 통해 소속을 확인한다. delivery는 알림 수신자와 세션 소유자가 동일한 경우에만 생성하고 발송한다.

## 집합과 명령 경계

- **구성원**이 세션과 휴식을 소유한다. 상태 전환은 현재 구성원만 가능하다. 추방 시 이력을 그대로 두고 향후 출석 대상과 평가에서 제외한다. 종료 전 추방된 사람의 기존 실적은 보존하고 이탈 뒤 종료분에는 경고를 부과하지 않는다. meeting.round_no는 스터디별로 1부터 순차 증가한다. 초기 운영자의 first_round는 1이고 가입 시 열린 회차 번호를 first_round에, 이탈 시 열린 회차 번호를 excluded_from에 적는다. 두 경계는 회차 생성과 같은 쓰기 잠금 아래 결정하며 시각은 표시 전용이다. 예를 들어 같은 초에 7회 종료 후 추방하면 excluded_from=8이라 7회까지 평가하고, 추방 후 종료하면 7이라 6회까지만 평가한다. 정정 시에도 이 범위를 사용한다.
- **스터디**는 기본 일정과 규칙을 소유한다. 신규 회차마다 요일과 시작 분을 복사한다. 이월은 현재 예정일 다음 정기일을 회차에 복사한 일정으로 정한다. 직접 변경은 입력 시각을 쓰며 직전 회차 시작과 같거나 이르면 거부한다. 종료 시 현재 회차 시작과 실제 종료 중 늦은 시각 이후 첫 정기 일정을 최신 설정으로 생성한다. 예를 들어 토요일에서 월요일로 설정을 바꾸면 기존 회차 이월은 다음 토요일이며 종료 후 새 회차부터 월요일이다.
- **회차**가 참여와 자료를 소유한다. 응답·신청·출석·발표는 서로 독립된 필드다. 제목 없는 신청도 signed_up으로 남긴다. 회차별 한 사람의 실제 발표 여부를 한 번 센다는 가정이다. 누락 정정 시 신청이 없어도 실적 행을 만들 수 있다.
- **게시물**은 소유자를 고정한다. **알림**은 이벤트 발생과 같은 트랜잭션에서 사용자별로 만든다. 발송 결과는 따로 기록한다. 통계는 저장하지 않고 종료된 회차의 참여에서 읽는다.

```mermaid
stateDiagram-v2
    [*] --> open
    open --> open : 변경 또는 이월
    open --> closed : 운영자 수동 종료
    closed --> closed : 운영자 정정
```

### 원자성과 시점

쓰기 명령은 한 연결의 트랜잭션에서 권한과 버전을 재확인한다. 스터디 행을 `FOR UPDATE`로 잠그고 해당 스터디의 재적·일정·참여·알림·복구를 처리한다. 로그인은 비밀번호 검증 후 잠금 안에서 계정 상태와 해시가 그대로인지 확인한다. 복구도 잠금 획득 후 해시와 만료 시각을 다시 검사한다.

회차를 바꾸는 명령은 회차 version을 올린다. 변경과 이월은 같은 id의 시작 시각을 다시 정하고 revision을 늘려 이전 알림을 무효화한다. 직접 변경은 참석 응답을 유지하며 이월은 모든 response만 NULL로 바꾼다. 종료는 closed_at과 규칙을 확정하고 평가·알림 저장과 다음 회차 삽입까지 한 번에 커밋한다. 중복 종료 요청은 열린 상태 조건으로 차단한다. 정정은 새 회차를 만들지 않는다.

### 평가 도메인 서비스

[경고 규칙과 N=5, M=2 예시](../requirements/business-rules.md)를 순수 함수로 구현한다. 해당 스터디에서 종료된 회차를 round_no 순서로 읽고 각 구성원별로 아래 연산을 한다. 정정 시에도 처음부터 재생해 정정 직전 상태를 복원하고 해당 시점 이후 결과를 교체한다. 별도 캐시와 부분 무효화가 필요 없다.

1. 출석과 발표 합계를 각 플래그로 누적하고 마지막 실제 발표일을 갱신한다. 경과 일수는 현지 오늘과 해당 날짜 차이다. 10일에 발표했다면 13일은 3일, 이력이 없으면 ‘발표 없음’이다.
2. 종료 당시 재적자에게 당시 규칙을 적용한다. 아래 rule_epoch 변경 처리를 먼저 하고 비활성은 평가를 건너뛴다. 사전 안내는 열린 회차가 현재 study 규칙으로 종료된다고 가정해 계산한다. 결석이면 평가 상태를 유지한다.
3. 출석했고 경고가 있으며 발표했다면 경고를 0으로 하고 큐를 이번 발표 하나로 교체한 뒤 끝낸다.
4. 나머지 출석에서는 발표 여부를 넣고 최근 N개만 유지한다. N개가 찼고 참의 수가 M 미만이면 경고를 1 더한다.
5. 같은 함수에 다음 출석과 미발표를 가상 입력해 경고 증가 여부를 확인한다. 실제 통계는 바꾸지 않는다.

## 열린 질문과 검증용 가정

[MVP의 미합의 항목](../requirements/mvp.md)은 아래처럼 분리한다. 합의 전에는 수용 기준으로 고정하지 않는다.

| 확인할 정책 | 설계 검증용 선택과 변경 지점 |
| --- | --- |
| 휴식과 탈퇴 | 휴식은 기간 표시와 열람·응답 허용, 리마인드 제외, 기존 경고 유지. 자진 탈퇴는 추방과 같은 보존. 유일 운영자 이탈은 차단 제안 |
| 규칙 변경 | 종료 시 설정 기준. study.rule_epoch는 1부터 시작해 활성 전환 또는 활성 N/M 변경 때마다 1씩 증가한다. 종료된 meeting에 복사해 두고 직전 종료분과 값이 다르면 재적자의 평가 큐와 경고를 새로 시작하고 누적 실적 유지. 평가 함수에서 처리 |
| 댓글 | 공지에 한 단계만 허용하는 안. 부모 종류 검증으로 격리 |
| 미응답 외 수신자와 시각 | [알림 표](operations.md)의 제안 적용 |
| 실제 발표만 있고 출석 누락 | 두 플래그를 유지하고 운영자에게 확인 표시. 미정정 시 발표 통계에만 반영할지 확인 필요 |
