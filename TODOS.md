# TODOS

## API

### API 인스턴스를 늘리기 전 LISTEN/NOTIFY + advisory lock

**What:** SSE 이벤트 전달용 `EventBus`를 Postgres LISTEN/NOTIFY 구현으로 바꾸고, 보존 배치에 advisory lock을 건다.

**Why:** v1은 API 1대 고정이라 프로세스 안 버스로 충분하다. 2대 이상이면 다른 인스턴스에 붙은 사용자가 실시간 알림을 못 받고 보존 배치가 중복 실행된다.

**Context:** 설계 문서 docs/designs/commenter-sdk.md의 SSE 절과 결정 D13·D23. Prisma는 LISTEN을 지원하지 않으므로 풀 밖 상시 `pg` 연결(예: pg-listen)과 재연결 처리가 필요하다. Railway 인스턴스 수를 바꾸기 전에 끝낸다.

**Effort:** M
**Priority:** P3
**Depends on:** W3(API) 병합

## Anchor

### 비네이티브 그리드 어댑터(react-datasheet-grid, react-spreadsheet)

**What:** div 기반·가상화 그리드의 행·열 식별 어댑터를 anchor 엔진에 추가하고, 그리드 안 데이터 셀 캡처 차단을 푼다.

**Why:** GL의 주 목록이 react-datasheet-grid라 v1에서는 셀 댓글을 달 수 없다. GL로 시범을 넓히려면 필요하다.

**Context:** 설계 문서 전제 5, 캡처 규칙 0, 열린 질문 7, 결정 D24. 일반 요소 앵커로 다루면 같은 값을 가진 다른 행에 핀이 꽂힌다. 가상화 그리드의 행 식별(보이지 않는 행) 설계가 먼저 필요하다.

**Effort:** L
**Priority:** P2
**Depends on:** W1(anchor 엔진) 병합
