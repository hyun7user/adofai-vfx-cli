# start — 작업 시작 순서, 읽기 도구, 시험용 레벨

## 절대 규칙
- `.adofai` 는 직접 고치지 않고 `vfx_*` 도구로만 고친다(저장 전 검증·`_vfxedit_backup/` 백업·편집 기록이 여기에 걸려 있음).
- 원본 맵이 아니라 `work/` 아래 사본에서 작업한다. 게임에서 확인할 레벨은 AppData 밖(바탕화면 등)에 둔다(Claude 앱이 `AppData\Local` 에 쓴 파일은 가상화되어 게임에서 안 보임).
- PACL2 전용 이벤트(eventType 33333333~)와 모르는 이벤트·필드는 지우지 않는다(pacl2 주제).

## 순서
1. `game_status` — 게임 연결, 열린 레벨, 사용자 시각, 저장 안 한 변경. 작업할 레벨과 다르면 `game_open(level)`.
2. `vfx_summary` — 곡·BPM·타일 수·길이·이벤트 종류별 개수·장식·검증 결과·필요한 모드(requiredMods). 작업 시작 때 먼저 부른다.
3. `audio_analyze` → 드롭 시작·음역이 들어오는 박·강한 onset. `vfx_chart_profile` → 연타·화면 밖 위험(analyze 주제).
4. `vfx_show(beats)` 로 이벤트와 id, 장식은 `vfx_deco_list` → `vfx_deco_show`. `vfx_state_at` 으로 그 순간 켜진 것.
5. 새 연출은 `vfx_macros` 에서 고른다(name 을 주면 그 매크로의 인자와 실측 기본값). 반복 연출은 손으로 op 를 나열하지 말고 패턴 매크로(stagger·grid·ring·spinSteps·everyBeat 등).
6. 고치기 — edit 주제(dry_run → 저장, 둘 이상이면 vfx_batch).
7. 확인 — game 주제(game_reload → game_capture·game_strip).
8. 마무리 — `vfx_validate` · `vfx_lag`(렉이 크면 `vfx_optimize` dry_run) · `vfx_diff`(a = 레벨 폴더/_vfxedit_backup/<파일>, b = 레벨)로 바뀐 것을 요약해 보고. 잘못 고쳤으면 `vfx_history` → `vfx_undo`(dry_run 먼저) / `vfx_redo`.

## 기본 방향
- 기본은 가벼운 필터(0~1개, 약하게) + 플랫 디자인·장식이다.
- 연출은 장식·플랫 매크로(bgSplit·waveLayers·shapePop·lineSplit·flatWipe 등, `vfx_macros`; 그림 재료는 `vfx_deco_gen`)를 먼저 제안한다. 센 필터 조합은 사용자가 원할 때만 넣는다.
- 박마다 번쩍이는 강조는 1초에 3회를 넘기지 않는다(광과민성).
- 맵 전체 연출은 단계별·원샷 금지(pipeline 주제).

## 읽기 도구
- `vfx_show(level, beats?, type?, tag?, limit?, all?, full?)`: 구간 이벤트 목록 — id · 박 · 시간(편집기 초) · 타일@각도 · 종류 · 길이 · 요약. 고칠 이벤트의 id 를 여기서 얻는다. beats "16-24"(끝 박 제외) 또는 "16". type 은 쉼표 목록("MoveCamera,Flash") 또는 묶음 이름("filter", "pacl2"). full = 필드 전체.
- `vfx_state_at(level, beat | sec | tile[+angle])`: 한 시점에 켜져 있는 것 — 카메라(위치·줌·회전·relativeTo·따라가기), 켜진 필터와 세기/속성, Bloom, Flash(진행 중/끝), HallOfMirrors·ScreenScroll·ScreenTile·Shake·SetFrameRate, 배경 색·이미지, 그 타일의 트랙 색, 보이는 장식과 위치·회전·크기·투명도·태그, 아직 끝나지 않은 duration 이벤트, 그리고 각 상태를 만든 이벤트 id(vfx_show 와 같은 id; json 은 최근 3개까지, 마지막이 최신).
  - sec = 편집기 초(vfx_show 시간 열), tile = 그 타일을 치는 순간, angle = 그 타일에서 angleOffset(도)만큼 뒤.
  - only = 쉼표 목록 camera,filters,bloom,flash,screen,background,track,decorations,active. limit = 장식 목록 최대 개수(기본 40), all = 숨긴 장식까지 제한 없이.
  - 연출을 넣기 전과 게임 사진을 찍기 전에 쓴다. 상태를 계산할 뿐이라 화면 효과의 실제 모양은 game_capture 로 본다.
  - 알려진 한계: justThisTile ColorTrack 을 이어지는 색으로 읽는다.
- `vfx_validate(level, info?, all?)`: 오류·경고(PACL2 등 모드 이벤트는 "모드 필요"). info = 정보까지.
- `vfx_lag(level)`: 렉 원인 — 이미지 메모리, 장식 겹침, 필터, 이벤트 밀도.

## 시험용 레벨
- `vfx_new(level, floors, bpm, angle?, song?, zoom?, offset?)`: 빈 일자 레벨. 타일 floors 개(angleData = angle 을 floors 개, angle 기본 0 = 오른쪽 일자), 버전 19 설정, 이벤트·장식 없음. song 이 없으면 곡 없는 레벨(songFilename "", 검증은 정보); song 은 레벨 폴더 안 파일 이름(아직 없으면 알림만). zoom 기본 300(카메라 줌 %), offset 기본 0 ms. 파일이 이미 있으면 거부하고 force 면 덮어쓴다(이전 내용은 _vfxedit_backup/ 과 편집 기록). 검증 오류가 있으면 저장하지 않는다. work/ 아래에 만든다. dry_run 먼저.
- `vfx_apply(level, storyboard | storyboard_json, new?, calib?)`: storyboard(gen/storyboard.json 형식, schema ai16-storyboard/1) 적용. 레벨 파일이 없으면 생성기와 똑같은 새 레벨을 만들고, 있으면 storyboard 의 이벤트·장식을 더한다(같은 태그 장식은 건너뜀, 타일·BPM 은 레벨 것 유지). new=true 면 기존 레벨을 storyboard 로 통째로 다시 만든다(이전 내용은 _vfxedit_backup/ 과 편집 기록 — 사용자가 원할 때만). 새로 만들 때도 검증 오류(validate.blocking)가 있으면 저장하지 않는다(force 면 그래도); 폴더에 아직 없는 이미지·곡은 validate.missingFiles 로 알림만. storyboard(파일 경로)와 storyboard_json(내용) 중 하나만 준다. calib = 보정 타일 포함(생성기의 --calib). 빈 일자 레벨만 필요하면 vfx_new. dry_run 먼저.
