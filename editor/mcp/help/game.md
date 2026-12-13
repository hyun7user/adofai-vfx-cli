# game — 게임 화면 확인·캡처·영상, 그리고 한계

- **화면 확인은 게임 도구가 기본이다.** 필터·Bloom·Flash·HallOfMirrors·색감 같은 화면 효과와 장식·카메라 움직임 모두 게임 도구로 본다. 게임 없이 화면을 그리는 도구는 없다.
- 사진을 보기 전에 vfx_state_at 으로 그 순간 상태를 글로 먼저 확인하면 사진 수가 준다.
- 게임 도구가 연결 실패를 알리면 그 안내대로 게임을 켠다(게임 폴더가 Steam 기본 위치가 아니면 VFX_GAME_DIR). 게임은 하나뿐이다.
- 순서: game_status → (작업할 레벨이 아니면) game_open(level) → vfx_* 로 고침 → game_reload → game_capture · game_strip.

## 저장 안 한 변경과 force
- game_open·game_reload·game_compare_clips 는 게임 편집기에 저장 안 한 변경이 있으면 거절한다. 사용자의 변경일 수 있으니 **force(그 변경은 사라짐)는 사용자에게 확인받은 뒤에만** 쓴다.

## 도구
- `game_status(level?, detail?)`: 진짜 게임(편집기 + PACL2 타임라인) 연결 상태를 사람이 읽을 요약으로 — 열린 레벨, 지금 타임라인 시각(게임·편집기·박·타일), 사용자가 직접 옮긴 시각, PACL2 상태, 저장 안 한 변경(있으면 game_open·game_reload 가 거절), 편집기에서 선택한 타일(VfxBridge 0.2.0+: 없음 · 타일 N · N~M 범위 · 목록; 사용자가 "이 타일"이라 할 때 이것을 쓴다), 시간 축 검사(게임 시계와 편집기 시계가 타일마다 맞는지), 파일 가상화 경고. level 을 주면 그 파일이 게임에 열린 파일인지도 본다. detail=true 면 원자료(JSON)도.
- `game_open(level, force?)`: 게임 편집기에 레벨을 연다(편집기 밖이면 편집기 화면으로 들어감, 큰 레벨은 10~20초). 연 뒤 PACL2 타임라인과 카메라 줌 고정을 켜고 첫 분석이 끝날 때까지 기다린다.
- `game_reload(level?, force?, keep?)`: vfx_* 로 고친 뒤 부른다. 열린 레벨 파일을 다시 읽고(약 1초), PACL2 가 새 내용을 분석할 때까지 기다린 뒤 타임라인을 원래 시각으로 되돌린다(keep 기본 true). level 이 게임에 열린 레벨과 다르면 거절하고 game_open 을 안내한다.
- `game_seek(editor | game | tile | beat | at="user")`: PACL2 타임라인(사용자가 보는 게임 화면)을 그 시각으로 옮기고 실제로 다 그려질 때까지 기다린다. at="user" = 사용자가 마지막으로 직접 옮긴 시각.
- `game_capture`: 화면 확인의 기본. 진짜 게임 화면(PACL2 타임라인 미리보기: 필터·Bloom·Flash·장식·카메라 포함, 편집기 UI 는 숨김; ui=true 면 UI 까지)을 PNG 로. 시각(editor/game/tile/beat)을 주면 옮겨 다 그려진 뒤 찍고 원래 시각으로 되돌린다(restore=false 면 그대로 둠). 시각이 없으면 지금 화면(at="current"), at="user" 면 사용자가 마지막으로 직접 옮긴 시각 — 사용자가 "여기"라고 할 때. width 기본 960(예 640·960·1600) 또는 "full"(게임 창 원본 크기).
- `game_strip`: 여러 시각을 차례로 찍어(장당 약 0.1~0.2초) 시각 라벨(E 편집기 초, B 박, T 타일)이 붙은 컷 시트 한 장. editor/game/tile/beats 목록 중 하나, 또는 from·to·count(2~32, 기본 8; unit 기본 editor)로 고르게 나눈다. 최대 32장, width 기본 480, cols 기본 4, sheet=false 면 장마다 따로. 끝나면 원래 시각으로 되돌린다.
- `game_playstrip`: 보조 도구. 타일 0부터 실제로 재생(자동 연주)하면서 주어진 시각들을 찍는다(인자는 game_strip 과 같음). 곡 시간만큼 실시간으로 기다린다(160초 곡이면 마지막 시각까지). PACL2 가 그리지 않는 행성(ScalePlanets·ScaleRadius·행성 색) 확인용.
- 초안 여러 개 비교 `game_compare_clips` 는 pipeline 주제.

## 영상 game_render
- 구간을 영상으로 만든다(곡 소리 포함). PACL2 타임라인을 한 프레임씩 옮겨 다 그려진 것을 확인하고 찍어 ffmpeg로 넘긴다(ffmpeg 필요: VFX_FFMPEG → PATH → winget·scoop·choco 설치 폴더 순으로 찾고, 없으면 설치 명령을 알려 준다). from·to, unit(기본 editor = vfx_show 시간 열; game·beat·tile).
- mode:
  - `hq` 고화질(기본): H.264 CRF 18 preset slow + AAC .mp4. Grain 같은 노이즈 필터가 있으면 매우 커진다.
  - `lossless` 무손실(보관용): FFV1 RGB + FLAC .mkv, 찍은 화면과 바이트까지 같음, 1080p60 에서 분당 6~8 GB. 사용자가 원할 때만.
  - `share` 공유용(보여 주거나 올릴 것): 기본 H.264(x264 CRF 23, 8비트, 폰·메신저 어디서나 재생) + AAC .mp4. codec="av1" 은 더 작지만 많은 폰이 저장·재생 못 해서 사용자가 원할 때만, hevc 는 중간.
  - `target` 목표 용량(target_mb, MB = 1,000,000바이트; 디스코드 10·25·50·500, 업로드는 넉넉히): 무손실로 찍은 뒤 HEVC 2패스(codec hevc 기본 또는 h264; AV1 2패스는 노이즈 화면에서 목표를 넘겨 받지 않음).
- `estimate=true`: 구간 몇 군데를 실제로 시험 인코딩해 예상 용량·예상 시간·남은 디스크만 돌려준다. 렌더 전에 먼저 본다. 예상 용량이 남은 디스크의 80%를 넘으면 force=true 없이는 거절한다.
- crf(hq·share: 낮을수록 좋고 큼; 기본 hq 18, share av1 32·h264 23·hevc 24) · preset(x264·x265 slow 등, AV1 0~13; 기본 hq slow, av1 6, h264 slow, hevc medium) · denoise(압축 모드 전용 hqdn3d, 기본 none; 화면을 바꾼다 — Grain 을 지우며 light 는 잔결이 약간, strong 은 장식·글자 결까지 뭉갬(시험한 곡에서 VMAF 93→79); 용량 절감은 hq 에서만 큼(시험한 곡에서 약 18%), share 는 몇 %) · fps 30|60(기본 60) · width 1280|1920(기본)|3840|"full"(게임 창 크기; 창보다 크면 게임이 크게 그린 뒤 줄임) · audio(기본 true) · out(lossless 는 .mkv, 나머지 .mp4; 기본 <저장소>/work/render/<레벨>_<구간>_<모드>) · thumbs(썸네일 수, 기본 8, 0 이면 없음).
- 결과: 파일 경로, 모드, 최종 용량(예상 대비), 길이, 프레임 수, 걸린 시간, 썸네일 시트. 렌더 중에는 다른 게임 도구가 거절되고 cancel=true 로 멈춘다.

## 한계
- PACL2 타임라인은 **행성을 그리지 않는다**(ScalePlanets·ScaleRadius·행성 색 → game_playstrip). game_render 에도 행성이 없다.
- 지나간 타일이 사라지는 범위·트랙 사라짐 연출은 근사다. 파티클·SetFrameRate·글리치·깜빡임처럼 시간에 따라 변하는 효과는 사진 한 장으로 판단하지 않는다. 진동·흔들림도 PACL2 화면에서 잘 안 보인다.
- PACL2 가 켜져 있으면 실제 재생에서 트랙 등장 연출(AnimateTrack)이 실제와 다를 수 있다. 중간 타일부터 재생하면 그 전 이벤트 상태가 빠지므로 실제 재생 캡처는 타일 0부터 한다.
- 정답 순서: 사용자 게임 녹화 > 게임 실제 재생 > PACL2 타임라인.
