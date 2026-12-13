# 파이프라인 — 단계별 파일, 검수 화면, 되돌리기

목차: §1 파일 놓는 곳 · §2 단계별 입력·출력 · §3 검수 때 보여 줄 것 · §4 되돌리기 · §5 사람 지정 우선 · §6 구간 파일 계약

## 1. 파일 놓는 곳

```
work/<맵 폴더>/
  <레벨>.adofai              ← 본 레벨(사본). 원본은 건드리지 않음
  <레벨>.sections.json       ← 1단계, 레벨 옆
  plan.json, plan.md         ← 2단계, 레벨 옆
  draft-A.adofai, draft-B.adofai … ← 3단계 초안 사본. 레벨과 같은 폴더에 둔다(곡·이미지 경로가 레벨 폴더 기준)
  stages/NN-<이름>/          ← vfx_stage save: 레벨·sections·plan.json·plan.md 복사
  _vfxedit_backup/           ← vfx 도구가 만드는 백업
```

- `work/` 는 `.gitignore` 에 들어 있다. 작업 파일은 모두 `work/` 아래에 두고 도구 저장소의 다른 곳에는 쓰지 않는다.
- 게임에서 열 레벨은 AppData 밖에 둔다(`AppData\Local` 아래 파일은 가상화되어 게임에서 안 보일 수 있다).

## 2. 단계별 입력·출력

| 단계 | 입력 | 출력 | stage 이름 |
|---|---|---|---|
| 0 복사·백업 | 원본 맵 폴더 | `work/<맵 폴더>/` 사본, 요약 | `00-copy` |
| 1 구간 | 사본 레벨, 곡 분석, 박 지도 | `<레벨>.sections.json`, `[direct]` 주석 | `01-sections` |
| 2 설계 | sections, 인터뷰 답 | `plan.json`, `plan.md`, 주석 갱신 | `02-plan` |
| 3 초안 | 본 레벨, plan | 초안 사본(기본 하나, 원할 때만 여럿), 결과 영상·프레임 띠 | `03-drafts` (본 레벨 기준; 초안 사본 경로는 `--note`) |
| 4 합체 | 본 레벨, 고른 초안·박 범위 | 합친 본 레벨, 결과 영상 | `04-merge` |
| 5 다듬기 | 합친 레벨, 사람 말 | 고친 레벨 | `05-polish-01·06-polish-02…(번호는 하나씩 올림)` |

- 1단계 명령: `vfx sections <레벨> suggest` (미리 보기) → `suggest --write [--minor-bars 4|8]` → `set <id|new> --kind --from --to --name`, `split <박>`, `minor <대구간id> --bars N`, `unpin <id>`, `rm <id>`. MCP 는 `vfx_sections {level, action, ...}`.
- 주석: `vfx comments <레벨> sync [--plan plan.json] [--dry-run]` — 대구간 첫 타일의 EditorComment. 이 도구가 다는 주석은 본문이 `[direct] ` 로 시작하고, 그것만 고치거나 지운다(`clear`). 사람이 쓴 주석은 건드리지 않는다. 문구 예: `[direct] M2 드롭 · 역할 폭발 · 룩 dream-drop-01 · 전환 M1→M2 화이트아웃(강)`.
- 3단계 초안 구현은 adofai-effects 의 수동 절차와 기법 문서(techniques·decorations·scenes)로 한다. 변형을 원할 때는 **같은 구간·같은 장면에 같은 매크로를 넣고 세기·길이·속도 인자만 바꾼다**(예: 기본 / 한 단계 세게). 사용자가 다른 축(갈라지는 방식·색 등)을 원하면 그 축으로 바꾼다.
- 3단계 비교: `game_compare_clips {levels:[A,B,C], beats:"a-b", labels:["soft","base","strong"]}` → 번호 붙은 한 영상(가로/격자) + 프레임 띠 PNG. 라벨 글꼴은 영문·숫자만 그리고 다른 글자는 `?` 로 나오므로, 한국어 이름(한 단계 약하게·기본·한 단계 세게)은 보고에 번호와 함께 적는다.
- 4단계: `vfx merge <본 레벨> <초안 레벨> --beats a-b [--decos] [--overlap keep-base|replace|both] [--close-state|--no-close-state] --dry-run` → 실행.

## 3. 검수 때 보여 줄 것

| 단계 | 보여 줄 것 | 묻는 말 |
|---|---|---|
| 0 | 사본 경로, BPM·타일 수·길이, 이미 있는 연출 개수 | "이 사본으로 시작할까요?" |
| 1 | 구간 표(id·kind·이름·박·마디·conf, lowConf 는 "확인 필요" 표시), 소구간 수, 게임 편집기에 단 주석 | "경계 고칠 곳 있나요? 없으면 승인해 주세요" |
| 2 | plan.md 전체(기본값 칸 표시, openQuestions) | "plan 승인하면 초안을 만들게요" |
| 3 | 만든 초안 영상·프레임 띠 하나(변형을 원했을 때만 나란히, 사본마다 한 줄 차이). 새로 만든 장식 그림이 있으면 그 전에 그림 미리보기 격자 | "보시고 고칠 곳을 말로 알려 주세요" (변형이면 "어느 쪽이 가까워요?") |
| 4 | merge dry-run 요약(가져올 이벤트 수, 겹침, 닫힘 상태), 결과 영상, validate·lag | "합친 결과 승인할까요?" |
| 5 | 고친 결과 영상(만든 것만) 또는 캡처, 무엇을 어떤 값으로, AI가 정한 것·남은 문제 | "더 고칠 곳?" |

- 표·영상 경로는 절대 경로로 준다.
- 숫자와 패턴으로 말하고 곡명·제작자 이름은 쓰지 않는다.

## 4. 되돌리기

- 한 단계 안의 작은 실수: `vfx_history` → `vfx_undo`(dry_run 먼저).
- 단계 단위로 돌아가기: `vfx_stage list <레벨>` → `vfx_stage restore <레벨> <NN-이름> --dry-run` → 확인 → 실행. 돌아간 뒤 그 단계부터 다시 검수 게이트를 거친다.
- restore 는 본 레벨·sections·plan 을 그 시점으로 덮는다. 덮기 전 상태는 도구가 `stages/_before-restore-<n>/` 에 자동 저장하고, 편집 기록 1개라 `vfx_undo` 한 번으로도 돌아온다. 지금 상태를 남길 가치가 있으면 그 전에 이름 붙여 `vfx_stage save` 하자고 제안한다.

## 5. 사람 지정 우선

- `pinned: true` = 사람이 정한 구간. `suggest` 를 다시 돌려도 경계·kind·이름을 바꾸지 않는다. `set`·`split` 으로 사람이 고친 대구간은 pinned 가 된다. `minor` 는 그 대구간의 소구간만 pinned 로 만들고 대구간 경계는 고정하지 않는다(대구간도 지키려면 `set <id>` 로 한 번 정한다). 풀려면 사람이 `unpin` 을 말해야 한다.
- plan 에서 사용자가 고른 값은 기본값 채우기가 덮지 않는다. 기본값은 빈칸에만.
- 3단계 초안에서 adofai-effects 기법 기본값이 plan 과 부딪치면 plan 이 먼저다(예: avoid "회전" 이면 `tiltBounce` 같은 카메라 회전 대신 이동만). 부딪친 곳은 초안 보고서에 적는다.
- 구간 id(M1, M2 …)는 위치 순서로 다시 매겨진다. plan.json 이 생긴 뒤 split·rm·`set new` 를 하면 plan 의 id 가 다른 범위를 가리킬 수 있다. `vfx_sections` 결과에 "plan.json 의 M2 는 이제 다른 범위…" 경고가 나오면 plan.json 의 majors·transitions id 를 사용자와 맞춰 고친 뒤 `vfx_comments sync` 한다.
- 구간 파일의 `log` 에는 사람이 한 것 `by:"user"`, suggest 가 한 것 `by:"suggest"` 가 남는다.

## 6. 구간 파일 계약 (요약)

```
{ "version":1, "level":"<파일 이름>", "beatsPerBar":N,
  "source":{"audio":{…},"beatmap":{…},"generatedAt":"(호출 쪽이 넣음)"},
  "majors":[{"id":"M1","kind":"intro|verse|buildup|drop|break|outro|other","name":"","from":박,"to":박,"bars":N,"conf":0..1,"lowConf":bool,"pinned":bool,"note":""}],
  "minors":[{"id":"M1.1","major":"M1","from":박,"to":박,"bars":4|8|N,"conf":0..1,"pinned":bool}],
  "log":[{"op":"…","args":{…},"by":"user|suggest"}] }
```

- 박 = 레벨 박(박 0 = 타일 1). 대구간 보통 16~64마디, 소구간 4·8마디 프레이즈.
- 필드는 더할 수 있지만 이름 변경·삭제는 하지 않는다.
