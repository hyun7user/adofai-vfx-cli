# edit — 쓰기 규칙: dry_run · vfx_batch · id · force · 설정 · 되돌리기

## 기본 순서
- 모든 쓰기 도구는 `dry_run: true` 먼저 → 결과(preview·ids·validate) 확인 → dry_run 없이 실행.
- **편집이 둘 이상이면 `vfx_batch` 하나로 묶는다**: 레벨을 한 번 읽고 ops 를 차례로 적용(각 op 는 앞 op 들이 적용된 상태에서 실행) → 한 번 검증 → 한 번 저장, 편집 기록 1개(vfx_undo 한 번에 통째로 되돌아감).
- 저장 전 검증은 이번 편집이 새로 만든 오류만 거부한다(레벨에 원래 있던 오류·경고는 "편집 전 n개"로 알림만). 새 경고는 `validate.newWarnings[]`(where·message·op, 최대 10개).
- 저장이 거부되면 error·hint(고치는 법: 오타 이름 제안 등)대로 고친다.

## vfx_batch
- op 모양: `add{beat | floor+angle, what, params}` · `set{id, set, unset}` · `mv{ids, beat | by}` · `rm{ids}` · `deco{action:"add", deco}` · `deco{action:"set", ids | tag, set, add, unset}` · `deco{action:"tag", ids, add, rm}` · `deco{action:"rename_tag", from, to}` · `deco{action:"rm", ids}` · `settings{set, add, unset}`.
- 예: `[{"op":"add","beat":16,"what":"MoveCamera","params":{"zoom":150}},{"op":"set","id":"$0","set":{"ease":"OutCubic"}}]`
- 실패: 하나라도 실패하면 **아무것도 저장하지 않고** `failed.index`(0부터)·`error`·`hint` 로 몇 번째 op 가 왜 실패했는지 알려 준다. 적용 중 실패가 아니라 마지막 검증에서 거부되면 `failed.stage = "validate"` 이고 `validate.newErrors[].op` 에 문제마다 그것을 만든 op. 의도한 것이면 그 op 에 `"force": true`.
- id 참조: 앞 op 가 만든 id 는 `"$N"`(N번 op 의 id 전부)·`"$N.k"`(그중 k번째). 편집 전 id(batch 전에 본 id)는 앞 op 가 고쳐 id 가 바뀌어도 늘 그 항목을 가리킨다(지운 항목을 가리키면 오류).
- 결과: `ops[i].ids`(그 op 직후 id)·`ops[i].finalIds`(저장된 id)·`ops[i].info`, 전체 `ids`, `idMap`(편집 전 id → 저장 뒤 id, 지운 것은 null). dry_run 이면 add·deco add 의 `ops[i].preview` 에 펼쳐진 이벤트·장식(set 은 요약 문자열과 새 id 만 나오므로 바꾼 필드를 요약에서 확인).
- deco add 의 크기는 size(화면 너비 %)·u(이미지 원래 픽셀의 %, 화면 %가 아님)·scale(coords 주제).

## id
- 이벤트(`e…`)·장식(`d…`) id 는 **내용 기반**이라 고치면 바뀐다. 쓰기 결과의 새 id(ids, 같은 순서)를 다음 편집에 쓴다. 저장 뒤에는 finalIds·idMap. 똑같은 이벤트가 여러 개면 `-2`, `-3` 이 붙는다.
- 이벤트 id 는 vfx_show, 장식 id 는 vfx_deco_list 에서 얻는다. 태그를 바꿔도 장식 id 가 바뀐다.

## 하나만 고칠 때
- `vfx_add(level, beat, what, params?)`: 박 위치에 매크로나 이벤트 하나. what = 매크로 이름 또는 eventType, params = 매크로 인자 또는 이벤트 필드. 매크로가 펼칠 이벤트는 dry_run 으로 본다.
- `vfx_set(level, id, set{필드: 값}, unset[필드])`: 이벤트·장식 하나의 필드.
- `vfx_mv(level, ids, beat | by)`: beat = 하나를 그 박으로, by = 여러 개를 ±N박만큼.
- `vfx_rm(level, ids)`: 이벤트·장식을 지운다(장식만이면 vfx_deco_rm 도 됨).
- 장식은 vfx_deco_add·vfx_deco_set·vfx_deco_tag·vfx_deco_rename_tag·vfx_deco_rm(deco 주제).
- 매크로·이벤트 길이(duration·beats)는 그 타일 BPM 의 박이다(time 주제).

## force
- force = 검증 오류·모르는 필드가 있어도 저장. **이유가 분명할 때만** 쓴다(vfx_batch 에서는 그 op 에 `"force": true`). 먼저 error·hint 대로 고쳐 본다.
- 게임 쪽 force(game_open·game_reload 의 저장 안 한 변경 무시)는 사용자에게 확인받은 뒤에만(game 주제).

## 레벨 설정 vfx_settings
- set·add·unset 이 없으면 보기만 한다(keys 를 주면 그 키의 값과 허용 값). 순서: 보기 → dry_run → 저장.
- 대상: songFilename·bpm·offset(ms)·pitch·volume·hitsound, 트랙 trackColor·trackColorType·trackStyle·trackAnimation, 배경 backgroundColor·bgImage·parallax·showDefaultBGIfNoImage, 카메라 기본값 relativeTo·position·rotation·zoom, planetEase 등.
- set `{키: 값}`(색은 "ff8800", 벡터는 [x,y]) · add `{키: 더할 값}` 상대값(숫자 또는 [dx,dy], 빼려면 음수) · unset `[키]`(게임이 쓰는 키는 force 필요).
- 종류·enum·색 hex·숫자 범위·파일 존재를 검사하고, 모르는 키(모드 것 포함)는 그대로 둔다.
- bpm·offset·pitch 를 바꾸면 모든 이벤트의 곡 시간이 바뀐다: 결과의 timing/warnings 를 읽는다.

## 렉 줄이기
- `vfx_optimize(level, fix)`: fix 는 "images", "events", "unused" 를 쉼표로. dry_run 먼저.

## 기록·되돌리기
- `vfx_history(level, all?)`: vfx 로 저장한 편집마다 시각·명령·바뀐 것·기록 id. cursor = 지금 적용된 기록 수(뒤쪽은 되돌린 것). matches=false 면 마지막 기록 뒤에 게임·편집기에서 파일이 바뀐 것.
- `vfx_undo(level, steps? | to?)`: steps 개(기본 1) 또는 to(기록 id)의 결과 상태까지. 파일이 게임·편집기에서 바뀌었으면(해시가 다르면) 거부한다. force 면 지금 파일을 `_vfxedit_backup/history/` 에 보관하고, 바뀐 줄이 겹치지 않을 때만 적용. dry_run 먼저. `vfx_redo` 는 되돌린 편집을 다시(같은 규칙).
- `vfx_diff(a, b, all?)`: 두 레벨 파일의 이벤트·장식·설정 단위 차이(박 위치; 설정 변경에는 label, bpm·offset·pitch 면 timing 경고). 편집 뒤 a = 레벨 폴더/_vfxedit_backup/<파일>, b = 레벨로 바뀐 것을 요약한다.

## 이벤트 빈 값 함정
- ColorTrack 은 secondaryTrackColor·trackStyle 을 꼭 준다(안 주면 빈 값으로 거부되거나 Neon 으로 바뀜). 배경색만 바꿀 때는 CustomBackground 대신 `bg` 매크로(imageColor 등을 채움).
- 매크로 인자와 기본값은 `vfx_macros name=<매크로>`.
