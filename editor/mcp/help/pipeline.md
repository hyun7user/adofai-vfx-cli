# pipeline — 맵 전체 연출: 단계별 진행(원샷 금지)과 그 도구

단계마다 결과를 보여 주고 **사용자가 말로 승인하기 전에는 다음 단계로 가지 않는다**. 절차·검수 화면·인터뷰는 스킬 adofai-direct 에만 있다:
- 단계별 파일·입출력·검수 때 보여 줄 것·되돌리기: `vfx_help ref="adofai-direct/references/pipeline.md"`
- 자연어 설계 인터뷰(열린 질문으로 빈칸만): `vfx_help ref="adofai-direct/references/interview.md"` · plan.json 형식: `ref="adofai-direct/references/plan-schema.md"`

```
0 복사·백업   work/<맵>/ 사본                                → vfx_stage save 00-copy
1 구간 나누기  vfx_sections suggest → set/split/minor/rm      → 01-sections
2 전체 설계   자연어·스케치 → plan.json·plan.md, vfx_comments sync → 02-plan
3 구간별 초안  plan 장면을 사본에 구현(변형은 원할 때만, game_compare_clips) → 03-drafts
4 합체       vfx_merge dry_run → 실행                        → 04-merge
5 다듬기      수동 수정, 끝나면 vfx_comments clear            → 05-polish-01·06-polish-02…(번호는 하나씩 올림)
```

## vfx_sections — 구간 (1단계, 레벨 파일은 읽기만)
- 레벨 옆 `<레벨 이름>.sections.json` 에 대구간(intro|verse|buildup|drop|break|outro|other, 보통 16~64마디)과 소구간(4·8마디 프레이즈). 박 = 레벨 박.
- action(기본 show):
  - `show` 사람이 읽는 표(대구간·소구간·마디·박·편집기 초·신뢰도·고정). json=true 면 JSON(구간마다 fromSec·toSec).
  - `suggest` 곡 분석 구간 + 채보 박·마디 지도로 초안. write=true 일 때만 저장(아니면 미리보기). 고정(pinned) 구간은 바꾸지 않고 주변 경계만 맞춘다. minor_bars(기본 8, 16마디 미만 대구간은 4)·min_bars(기본 16; 빌드업·드롭은 그 절반)·max_bars(기본 64)·no_cache.
  - `set` id 또는 "new"; kind·from·to(끝 제외)·name(사람이 붙이는 이름)·note. 고정되고 이웃 경계가 따라간다.
  - `split` beat 에서 대구간을 둘로. 가장 가까운 마디선에 맞추고(exact=true 면 그 박 그대로) 두 쪽 고정.
  - `minor` id 대구간의 소구간을 bars 마디씩(보통 4 또는 8), 고정. `unpin` id 또는 "all". `rm` 대구간은 앞 구간에, 소구간은 앞 소구간에 합친다.
  - id: 대구간 "M2", 소구간 "M2.1". set·split·minor·unpin·rm 은 바로 저장(dry_run=true 면 미리보기)하고 log 에 by:"user".
- "여기서 나눠": 사용자가 게임에서 보고 있는 지점이면 game_capture at="user"(또는 game_status)로 그 순간의 박을 얻고 → split beat=<그 박>. 결과의 beat(실제로 나눈 마디선)와 snappedFrom(준 박)을 알리고, 그 박 그대로를 원하면 exact=true 로 다시.
- 신뢰도 낮은(lowConf) 경계는 큰 연출 전에 game_capture·game_strip 으로 확인한다.
- 구간 id 는 위치 순서로 다시 매겨진다: plan.json 이 생긴 뒤 split·rm 하면 plan 의 id 를 맞춘다(vfx_sections 경고). 사람이 정한 pinned 는 suggest 가 바꾸지 않는다.

## vfx_comments — 구간 표시 주석(EditorComment)
- 우리 주석은 본문이 `"[direct] "` 로 시작하는 것뿐이고 그것만 고치거나 지운다(사람이 쓴 주석은 절대 안 건드림). EditorComment 는 게임 편집기 표시용이라 플레이에 영향이 없다.
- action: `list`(모든 EditorComment, 우리/사람 구분) | `sync`(sections.json 의 대구간마다 첫 타일(from 박 이상 첫 타일)에 `"[direct] M2 드롭 · 역할 폭발 · 룩 <look> · 전환 M1→M2 화이트아웃(강)"`; 역할·룩·전환은 plan.json 이 있을 때(기본 레벨 옆 plan.json, plan 으로 다른 파일; 없으면 구간 이름만). 같은 문구·같은 타일은 두고, 다르면 바꾸고, 없어진 구간 것은 지움) | `clear`(우리 주석만 전부 지움, 최종본용).
- 쓰기는 vfx_batch 와 같은 경로(검증·_vfxedit_backup/·편집 기록 1개, vfx_undo 로 되돌림). dry_run 먼저.

## vfx_stage — 단계 스냅숏
- `work/<맵 폴더>/stages/NN-<이름>/` 에 레벨·`<레벨 이름>.sections.json`·plan.json·plan.md(있는 것)·note.json 을 복사한다(음악·이미지는 복사 안 함). 레벨은 work/ 아래 맵 폴더의 사본이어야 한다(밖이면 거부).
- action: `save`(name "NN-이름" 예 "01-구간"; 같은 NN 이 있으면 거부; note 메모; time 시각 ISO, 없으면 레벨 파일 수정 시각) | `list`(단계 표, 지금 레벨과 같은 단계 표시) | `restore`(name "NN-이름" 또는 "NN": 그 단계의 레벨과 구간·plan 파일을 지금 자리에 되돌림. 되돌리기 전 지금 것을 `stages/_before-restore-<n>/` 에 자동 저장, 처음 덮어쓸 때 원본은 _vfxedit_backup/, 편집 기록 1개라 vfx_undo 로 되돌아감; dry_run 먼저).

## game_compare_clips — 초안 비교 (3단계)
- 같은 박 범위(beats "a-b")를 레벨마다(levels 1~9개, 번호 순서; 하나면 결과 확인용 한 조각) 게임에서 렌더(game_render, 레벨을 차례로 game_open/game_reload)해 번호·라벨을 붙인 조각을 한 영상으로 나란히(3개까지 가로, 그 이상 격자; layout auto|row|grid) 합치고, 같은 순간들의 프레임 띠 격자 PNG(행 = 레벨, 열 = 같은 순간; frames 열 수 기본 6·최대 12, 또는 frameBeats 박 목록 최대 12)도 만든다.
- 게임 편집기에 저장 안 한 변경이 있으면 거부. 끝나면 원래 열려 있던 레벨을 다시 연다. 라벨(기본 파일 이름)은 PNG 로 겹친다(영문·숫자만, 다른 글자는 ?). 소리는 1번 조각.
- mode 조각 렌더 모드(기본 share; 합친 영상은 늘 H.264 CRF 20) · width 칸 하나 가로(기본 2개 960, 그 이상 640) · fps 기본 30 · out 합친 mp4(기본 work/render/compare_b<a>-<b>_<시각>.mp4; 격자는 <out>_frames.png) · force = game_render 의 디스크 80% 경고를 넘김.
- 조각마다 game_render 한 번이라 시간이 걸린다(한 조각 크기는 game_render estimate 로 먼저).
- 결과를 보여 줄 때는 따로 말이 없으면 만든 것 하나만(나란히 비교는 변형을 원할 때만).

## vfx_merge — 합체 (4단계)
- 초안 레벨(같은 채보의 다른 사본; 타일 수·각도·타일 시각이 다르면 거부)의 박 범위 [a, b) 이펙트 이벤트를 본 레벨로 옮긴다. draft 는 읽기만.
- 옮기지 않는 것(개수 보고): 게임플레이(SetSpeed·Twirl·Pause·Hold·MultiPlanet·FreeRoam·AutoPlayTiles·ScaleMargin·PositionTrack·SetConditionalEvents·KeyLimiter …)·소리(PlaySound·SetHitsound)·EditorComment·Bookmark·모르는 종류. 초안과 똑같은 이벤트는 건너뜀.
- decos=true: 장식 이벤트(MoveDecorations·SetText·SetObject·파티클·PACL2 Follow/OrbitDecoration)와 그들이 쓰는 장식 정의도(본 레벨에 같은 태그의 다른 장식이 있으면 `<태그>_m<n>` 로 바꿔 복사). pacl2=true: PACL2 로직(SetVariable·Program …)도.
- overlap: `keep-base`(기본; 같은 순간·종류·대상이 겹치는 초안 이벤트는 버림) | `both`(다른 것 모두 추가) | `replace`(범위 안 본 레벨의 같은 종류 이펙트를 지우고 초안 것; PACL2 이벤트는 지우지 않음).
- close_state(기본 true): 박 b 직전 SetFilter·SetFilterAdvanced·Bloom·HallOfMirrors·배경·카메라 줌/회전·트랙 색(ColorTrack)이 본 레벨과 다르면 박 b 에 되돌리는 이벤트를 그 순간 본 레벨 이벤트보다 앞에 넣는다(끄기 먼저; 박 b 에서 움직이는 중인 카메라, 카메라 위치·ScreenScroll·ScreenTile 은 보고만). justThisTile ColorTrack 을 잘못 이어 읽는 문제가 있으면 close_state=false.
- 결과: 추가·지움·버림 목록, 진입 표(박 a 직전 켜져 있던 것이 범위 안에서 꺼지는지 본/합친 뒤), 경계 표, b 를 넘어가는 이벤트, batch 결과. 쓰기는 vfx batch 한 번(dry_run 먼저, 검증·백업·편집 기록 1개, vfx_undo 한 번에 되돌림).
- merge 는 settings(예 showDefaultBGIfNoImage)를 옮기지 않는다.
