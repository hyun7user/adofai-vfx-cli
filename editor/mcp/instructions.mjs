// The MCP `instructions` text (sent once at initialize): how an AI should use these tools, step by step.
export const INSTRUCTIONS = `얼불춤(ADOFAI) .adofai 레벨의 이펙트를 고치는 도구입니다. .adofai 파일은 직접 고치지 말고 반드시 vfx_* 도구로 고칩니다(저장 전 검증·백업·편집 기록이 여기에 걸려 있음).

[1. 시작]
- game_status: 게임 연결과 열린 레벨 확인. 필요하면 game_open(level). 게임에서 확인할 레벨은 AppData 밖(바탕화면 등)에 둔다.
- vfx_summary: 곡·BPM·타일·이벤트·장식·검증·필요한 모드 요약.
- 시험용 빈 레벨이 필요하면 vfx_new(level, floors, bpm[, angle, song, zoom]): 일자 트랙, 곡 없으면 songFilename "". work/ 아래에 만든다.

[2. 곡 분석으로 연출할 박 정하기]
- audio_analyze(요약; 필요하면 views: section·energy·bands·onsets·sync), audio_image(그림).
- 드롭 시작, 음역이 들어오는 박, 강한 onset에 맞춘다.
- 박자가 어긋났다고 나오면 연출 전에 사용자에게 알린다.
- vfx_chart_profile(beats, with_audio, beatmap): 연출할 구간의 차트 특성(초당 누름·연타·동타·미드스핀·트위리·속도 변화·꺾임·트랙 범위·화면 밖 위험)을 곡 구간과 같은 박 축으로 먼저 확인한다. 연타·화면 밖 위험이 있는 곳엔 시야를 가리는 연출을 피한다. 음악 박·마디에 맞출 때는 beatmap(추정; 신뢰도 낮은 곳은 화면으로 확인).

[3. 구간과 id 보기]
- vfx_show(beats): 이벤트와 id. 장식은 vfx_deco_list → vfx_deco_show.
- vfx_state_at(beat|sec|tile): 연출을 넣기 전에 그 순간 화면에 무엇이 켜져 있는지(필터·Bloom·Flash·카메라·배경·트랙 색·보이는 장식·진행 중 이벤트)와 그것을 만든 이벤트 id를 확인한다.
- 새 연출은 vfx_macros로 고른다. PACL2 커스텀 이벤트(KeyLimiter·SetVariable·Program …)는 pacl2_events로 필드를 본다(스크립트만 검사는 pacl2_check).
- 주력은 가벼운 필터(0~1개, 약하게) + 플랫 디자인·장식이다. 연출은 장식·플랫 매크로(bgSplit·waveLayers·shapePop·lineSplit·flatWipe 등, vfx_macros)를 먼저 제안하고, 센 필터 조합은 사용자가 원할 때만 넣는다.
- 필터·Bloom 세기는 매크로 기본값에서 시작해 게임 화면을 보고 조정한다. 박마다 번쩍이는 강조는 1초에 3회를 넘기지 않는다(광과민성).

[4. 고치기 — 편집이 둘 이상이면 vfx_batch]
- vfx_batch 한 번으로 묶는다: 한 번 읽고 모두 적용 → 한 번 검증 → 한 번 저장, 편집 기록 1개. 하나라도 실패하면 아무것도 저장하지 않고 failed.index·error·hint를 준다(마지막 검증에서 거부되면 failed.stage="validate", 문제마다 만든 op는 validate.newErrors[].op).
- 순서: vfx_batch dry_run=true → 결과(ops[i].preview·ids, validate) 확인 → dry_run 없이 실행.
- 앞 op가 만든 id는 "$N"·"$N.k". 편집 전 id(batch 전에 본 id)도 그대로 써도 된다(앞 op가 고쳐 id가 바뀌어도 그 항목을 가리킴). 저장 뒤 id는 결과의 finalIds·ids·idMap.
- 하나만 고칠 때는 vfx_add · vfx_set · vfx_mv · vfx_rm, 장식은 vfx_deco_add · vfx_deco_set(ids 또는 tag, 상대값 add) · vfx_deco_tag · vfx_deco_rename_tag · vfx_deco_rm. 모두 dry_run 먼저.
- 장식 크기: size = 화면 너비 %(이미지 크기·settings.zoom으로 환산), u = 이미지 원래 픽셀의 %(1920 폭·줌 300 기준, 화면 %가 아님), scale = 게임 값. Camera 기준 장식은 300/settings.zoom 배로 그려진다.
- 장식 그림이 필요하면 vfx_deco_gen(action shape·set·path·curves, base 색 하나에서 팔레트): 코드로 그린 투명 PNG를 <레벨 폴더>/deco/에 저장(같은 이름은 거부, manifest.json), add=true면 권장 size·depth로 장식까지 추가(vfx_batch 1회, dry_run 먼저). 그려지는 선은 path frames=N + beat로 imageSequence까지 넣는다. 플랫 배경 재료는 split(화면을 덮는 단색 조각, manifest piece에 중심·회전 기준점·바깥 방향)과 waveband(이음새 없는 코사인 물결 띠, layers N층). 남의 이미지를 가져오지 않는다.
- Camera 좌표: x ±10 = 화면 가로, y ±10 = 화면 세로(16:9에서 y 1칸이 짧음); CameraAspect는 두 축 모두 세로 기준(x ±17.8). MoveDecorations positionOffset은 Camera/CameraAspect 장식을 1.5배 움직인다(매크로 units:"screen"으로 보정). 원·정사각형 격자는 CameraAspect가 편하다.
- 레벨 설정은 vfx_settings(보기 → dry_run → 저장). bpm·offset·pitch를 바꾸면 모든 이벤트의 곡 시간이 바뀌니 경고를 읽는다.
- storyboard 전체를 넣을 때는 vfx_apply.
- 쓰기 결과의 새 id를 다음 편집에 쓴다(id는 내용 기반이라 고치면 바뀜).
- 저장이 거부되면 error·hint(고치는 법)대로 고친다. force는 이유가 분명할 때만(vfx_batch에서는 그 op에 "force":true).

[5. 화면 확인 — 게임 도구가 기본]
- 고친 뒤 game_reload → game_capture · game_strip(PACL2 타임라인, 진짜 게임 화면). 사용자가 보고 있는 시점은 game_capture at="user".
- 필터·Bloom·Flash·HallOfMirrors·색감 같은 화면 효과와 장식·카메라 움직임 모두 게임 도구로 본다. 사진을 보기 전에 vfx_state_at으로 그 순간의 상태를 글로 먼저 확인하면 사진 수를 줄일 수 있다.
- 행성(ScalePlanets·ScaleRadius·행성 색)은 PACL2가 그리지 않으니 game_playstrip(타일 0부터 실제 재생, 느림).
- 게임 도구가 연결 실패를 알리면 그 안내대로 게임을 켠다(게임 경로가 기본 Steam 폴더가 아니면 VFX_GAME_DIR). 게임 없이 화면을 그리는 도구는 이 공개판에 없다.

[6. 마무리]
- vfx_validate · vfx_lag(렉이 크면 vfx_optimize dry_run).
- vfx_diff(a=레벨 폴더/_vfxedit_backup/<파일>, b=레벨)로 바뀐 것을 요약해 보고한다.
- 잘못 고쳤으면 vfx_history → vfx_undo(dry_run 먼저) / vfx_redo. 쓰는 명령은 모두 편집 기록을 남긴다(vfx_batch는 1개).

[7. 영상]
- game_render(소리 포함, 행성 없음). 기본은 고화질(hq) mp4다; 무손실(mode="lossless", mkv, 매우 큼)은 사용자가 원할 때만. estimate=true로 용량을 먼저 본다. 보여 주거나 올릴 것은 mode="share", 크기 제한이 있으면 mode="target"+target_mb.
- 초안 비교·합치기: game_compare_clips(levels, beats "a-b")로 같은 박 범위를 번호 붙인 한 영상 + 프레임 띠로, 고른 초안은 vfx_merge(level, draft, beats, dry_run 먼저)로 본 레벨에(게임플레이 이벤트 제외, 박 b에 상태 되돌림).

[8. 맵 전체 연출 — 단계별, 원샷 금지]
- 0 복사 → 1 구간(vfx_sections) → 2 설계(인터뷰 → plan.json, vfx_comments sync) → 3 구간별 초안 여러 개(game_compare_clips) → 4 합체(vfx_merge) → 5 다듬기. 단계마다 결과를 보여 주고 사용자가 말로 승인하기 전에는 다음 단계로 가지 않는다. 각 단계 끝에 vfx_stage save(되돌리기는 vfx_stage restore dry_run 먼저). 절차는 스킬 adofai-direct.
- 구간 id는 위치 순서로 다시 매겨진다: plan.json이 생긴 뒤 split·rm하면 plan의 id를 맞춘다(vfx_sections 경고).

[시간 단위]
- 박 0 = 타일 1을 치는 순간(레벨 기본 BPM의 박).
- editor(편집기 초) = vfx_show 시간 열(타일 1 = 레벨 offset초, 대개 0). game = 게임 곡 시각(타일 entryTime).
- 게임 도구는 editor·game·beat·tile 무엇을 줘도 레벨의 타일표로 똑같이 바꾼다. 단순 덧셈으로 바꾸지 않는다.`;
