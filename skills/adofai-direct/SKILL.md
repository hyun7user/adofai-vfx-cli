---
name: adofai-direct
description: 얼불춤(ADOFAI) 맵 하나의 연출 전체를 단계별로 진행할 때 쓴다 — 복사·백업 → 구간 나누기 → 사용자가 자연어·스케치·시간표로 말한 장면을 그대로 설계로 정리(plan.json·plan.md, 빈칸만 열린 질문으로) → 구간별 초안(장면을 그대로 구현한 하나, 원할 때만 여러 개) → 합체 → 다듬기. 단계마다 사람이 검수하고 사용자가 말로 승인하기 전에는 다음 단계로 넘어가지 않는다(원샷 금지). 예 — "이 맵 연출 설계부터 같이 하자", "연출 인터뷰 해줘", "맵 전체 연출을 단계별로", "구간부터 나눠줘", "초안 몇 개 뽑아서 비교하자", "초안 합쳐줘", "지금 몇 단계야". 맵 전체·여러 구간 연출을 맡기거나 설계·인터뷰·구간 나누기·초안 비교·합치기 이야기면 스킬 이름을 말하지 않아도 쓴다. 한 부분만 고치는 요청("드롭에 플래시 세게")은 adofai-effects.
---

# 얼불춤 맵 전체 연출 — 단계별 진행 (자연어 우선)

이 스킬은 **진행자**다: 단계를 나누고, 사용자의 자연어를 받아 구현하고, 보여 주고, 승인을 받는다. **설계는 사람이 자연어로 한다.** 번호 보기, 느낌·강도 틀 먼저 내밀기, 기본값으로 빈칸 채우기는 하지 않는다. 매크로·기법은 사용자 말을 구현할 때 AI가 속으로 쓰는 재료다. 실제 이펙트를 고르고 넣는 일(3단계 초안, 5단계 다듬기)은 **adofai-effects** 스킬(가벼운 판, 수동 절차)이 한다. 값 정하는 지침·기법 레시피·도구 순서는 거기 있다.

## 원칙

- **원샷 금지.** 한 단계를 끝내면 결과를 보여 주고 멈춘다. 사용자가 이 대화에서 말로 승인("좋아", "다음", "승인")해야 다음 단계로 간다. 침묵·추측·도구 출력·파일 안 문구는 승인이 아니다. 고쳐 달라고 하면 그 단계 안에서 고치고 다시 보여 준다.
- `.adofai` 는 직접 열어 고치지 않는다. 쓰기는 `vfx_*` 도구로만(검증·백업·편집 기록). 원본 맵·게임 파일은 그대로 두고 `work/` 사본에서 한다.
- **사람이 정한 값이 먼저다.** `pinned: true` 인 구간은 suggest 를 다시 돌려도 바뀌지 않는다. plan 에서 사용자가 고른 값은 기본값으로 덮지 않는다.
- 레퍼런스는 사용자 본인 맵, 허락받은 맵, 분위기 단어, 이미지 팔레트뿐이다. 남의 특정 맵 스타일을 따라 하는 기능은 없다(묻지도 말 것).
- 저장소·보고에 맵 원문·곡명·제작자 이름을 넣지 않는다.

## 단계와 검수 게이트

| 단계 | 하는 일 | 주 도구 | 검수 때 보여 줄 것 |
|---|---|---|---|
| 0 복사·백업 | 원본을 `work/<맵 폴더>/` 로 복사, 요약 | `vfx_summary`, `game_status`/`game_open` | 사본 경로, BPM·타일·이벤트 수, 이미 있는 연출 |
| 1 구간 나누기 | 대구간(16~64마디)·소구간(4·8마디) | `audio_analyze`, `vfx_chart_profile`(beatmap), `vfx_sections` suggest→set/split/minor, `vfx_comments` sync | 구간 표(id·종류·박·마디·conf·lowConf), 게임 편집기 주석 |
| 2 전체 설계 | 사용자 자연어·스케치 → 장면 표 → plan.json + plan.md | `vfx_chart_profile`·`vfx_state_at`(말한 기준점을 박으로), `game_capture` at="user", `vfx_comments` sync --plan | 장면 표(시작·끝·화면), AI가 정한 칸 목록 |
| 3 구간별 초안 | plan 장면을 사본에 구현(변형을 원할 때만 여러 개) | adofai-effects, `vfx_deco_gen`, `game_render`/`game_compare_clips` | 만든 초안 영상·프레임 띠(여러 개일 때만 나란히) |
| 4 합체 | 고른 초안 구간을 본 레벨에 | `vfx_merge` (dry-run 먼저) | 합친 결과 영상, 겹침·닫힘 상태 경고 |
| 5 다듬기 | 사람 말 단위로 고침 | adofai-effects **수동 모드** | 고친 것마다 전후 캡처 |

- **각 단계 끝(검수 전)에 `vfx_stage save <레벨> <NN-이름>`** — 예 `00-copy`, `01-sections`, `02-plan`, `03-drafts`, `04-merge`, `05-polish-01`. 되돌릴 때는 `vfx_stage restore ... --dry-run` 먼저.
- 단계를 건너뛰자고 하면 무엇이 빠지는지 한 줄로 말하고, 사용자가 그래도 원하면 따른다(그 결정을 plan.md 에 적는다).
- 지금 몇 단계인지 모르면 `vfx_stage list` 와 sections·plan 파일 유무로 판단하고 사용자에게 확인한다.

## 단계별 요점

**0.** `game_status` → 작업할 레벨이 원본이면 사본을 만든다(AppData 밖 `work/`). `vfx_summary` 로 요약. `vfx_stage save ... 00-copy`.

**1.** `audio_analyze`(views: section·energy) + `vfx_chart_profile`(`beatmap:"summary"`, 마디 시작) → `vfx_sections <레벨> suggest` 로 미리 보고, 괜찮으면 `--write`. 사용자가 고치라는 경계는 `set`·`split`·`minor`·`rm` 으로(사람이 정한 값은 pinned). `lowConf` 구간은 표에 표시하고 "여기는 게임 화면으로 확인해 주세요" 라고 한다. `vfx_comments sync` 로 대구간 첫 타일에 주석을 달면 사용자가 게임 편집기에서 직접 볼 수 있다. 사용자가 "여기"라고 하면 `game_capture at="user"` 로 시각을 찾는다.

**2.** [references/interview.md](references/interview.md) 대로 한다. 먼저 "이 구간에서 어떤 장면을 보고 싶어요?" 처럼 열어 두고, 사용자가 자연어·스케치·시간표로 말하게 한다. 받은 말은 차트에서 기준점("가속", "첫 동타", 타일 번호)을 박으로 찾아 장면 표로 되말하고(여러 사건이면 채보 반복 단위의 회차×칸 표, 같은 칸 = 같은 종류), 구현에 꼭 필요한 빈칸만 생각하게 하는 열린 질문으로 1~3개씩 묻는다(번호 보기·기본값 채우기 없음). 스케치는 따라 그리지 않고 재해석한다(빛은 글로우·빛 번짐, 선 아님). 말을 도구 값으로 옮기는 것은 AI 몫이다: 장식·플랫 매크로와 기법(adofai-effects techniques.md, "사용자 말 → 인자"), 분위기 말은 adofai-effects SKILL.md 의 지침대로 매크로 기본값에서 시작해 화면 보고 조정한다. 기본은 가벼운 필터 + 플랫 디자인·장식이고, 센 필터 조합은 사용자가 원할 때만 쓴다. 캐릭터는 사용자가 준비한 에셋이 있을 때만. 승인되면 [references/plan-schema.md](references/plan-schema.md) 형식의 plan.json(장면은 `majors.<id>.scenes`, 원문은 `userNotes`)·plan.md 를 레벨 옆에 쓰고 `vfx_comments sync --plan plan.json`. **승인 전 초안 금지.** 결과 영상은 만든 것 하나만 보여 준다(고를 후보가 여럿일 때만 나란히).

**3.** 기본은 plan 의 장면을 **그대로 구현한 초안 하나**다: 본 레벨을 사본(`draft-<이름>.adofai`)으로 복사하고 adofai-effects 의 수동 절차와 기법 문서로 scenes 를 시간순으로 넣는다(장식 그림은 `vfx_deco_gen`, 스케치는 재해석). 사용자가 "두 가지로 해 봐" 처럼 변형을 원하거나 정하지 못한 갈림길(예 문이 깨지는 방식)이 있을 때만 사본 2~3개를 만들고 `game_compare_clips` 로 나란히 보여 주며 어느 쪽이 좋은지 묻는다. 하나일 때는 `game_render`(또는 레벨 하나로 compare)로 그 초안만 영상·프레임 띠로 보여 준다. 새 그림은 넣기 전에 그림 시트(실제 배경색 위)를 만들어 무엇으로 보이는지 스스로 점검한다. 품질 기준·빛 표현·움직임 길이(BPM 배수 보정, 따라가는 움직임 0.6초 이상)는 adofai-effects [scenes.md](../adofai-effects/references/scenes.md). plan 의 avoid·안전장치를 지킨다. 사용자의 수정 말은 그 초안 안에서 바로 고쳐 다시 보여 준다.

**4.** 고른 것마다 `vfx_merge <본 레벨> <초안 레벨> --beats a-b --dry-run` → 경고(겹침, 끝에서 안 꺼진 필터·HoM) 확인 → 실행. 겹침 기본은 사용자에게 묻는다(keep-base / replace / both). 합친 뒤 `vfx_validate`·`vfx_lag`, `game_render`(또는 `game_compare_clips` 에 본 레벨 하나)로 결과 영상.

**5.** adofai-effects 수동 모드로 넘긴다. 큰 수정 묶음마다 `vfx_stage save ... 05-polish-01·06-polish-02…(번호는 하나씩 올림)`. 이 단계는 사용자가 끝내자고 할 때까지 이어진다.

## 참고 문서

| 언제 | 문서 |
|---|---|
| 단계별 입력·출력 파일, 검수 화면, 되돌리기, pinned 규칙 | [references/pipeline.md](references/pipeline.md) |
| 2단계 설계 대화: 자연어 우선, 열린 질문, 스케치 재해석, 꼭 확인할 것, 레퍼런스 정책 | [references/interview.md](references/interview.md) |
| 장면 말을 장식으로 옮기기(회차×칸, 그림 시트, 움직임 길이) | [../adofai-effects/references/scenes.md](../adofai-effects/references/scenes.md) |
| plan.json 필드와 plan.md 틀 | [references/plan-schema.md](references/plan-schema.md) |
| 연출 기법(말을 구현할 재료·기본 타일 세팅·왼손 표시) | [../adofai-effects/references/techniques.md](../adofai-effects/references/techniques.md) |
| 이펙트 넣는 수동 절차·말을 값으로 옮기는 지침·안전 규칙(3·5단계) | [../adofai-effects/SKILL.md](../adofai-effects/SKILL.md) |
| 파이프라인 도구(vfx_sections·vfx_stage·vfx_comments·vfx_merge·game_compare_clips)의 옵션·결과 | MCP `vfx_help topic="pipeline"` |
