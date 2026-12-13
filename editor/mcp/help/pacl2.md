# pacl2 — PACL2 커스텀 이벤트(사전·스크립트 검사·보존 규칙)

- **레벨의 PACL2 전용 이벤트(eventType 33333333~)와 모르는 이벤트·필드는 지우지 않는다.** vfx_merge replace 도 PACL2 이벤트는 지우지 않는다.
- PACL2 2.5.501 커스텀 이벤트 10종: KeyLimiter, JudgeLimiter, DetailedJudgement, SetVariable, OperateVariable, CompareVariable, FollowDecoration, OrbitDecoration, ExecuteEvent, Program.
- `pacl2_events(event?)`: event 없이 부르면 10종 목록(id·이름·하는 일)과 Program 함수·판정 태그. event 를 주면 그 이벤트의 필드(종류·허용 값·기본값·가리키는 태그/변수·보이는 조건)와 기본 구성. `"functions"` 면 Program 함수 표.
- 넣기·고치기: vfx_add(what = 이벤트 이름, params = 필드)로 넣고 vfx_set 으로 고친다. 넣으면 settings.requiredMods 에 PACL2 가 자동으로 들어간다. 검증은 모드 이벤트를 오류가 아니라 "모드 필요"로 본다. vfx_show type "pacl2" 로 모아 본다.
- `pacl2_check(script, type?)`: Program 스크립트를 게임에서 실행하지 않고 PACL2 컴파일 규칙으로 검사 — 괄호·;·함수 이름·인자 수·리터럴 타입·enum 이름·판정 태그·지역 변수·라벨. type = programType High(기본) | Low. 결과에 요약(무엇을 하는지), 읽는/쓰는 변수, Execute 태그. ok=false 면 오류가 있다.
- PACL2 연출은 오토 이펙트에서 기본으로 넣지 않는다.
- 게임 쪽: PACL2 타임라인이 화면 확인 도구의 바탕이다. 한계는 game 주제(행성 없음, 트랙 등장 연출 차이).
