# analyze — 곡 분석(audio_analyze·audio_image)과 차트 특성(vfx_chart_profile)

축은 모두 같다: 박 0 = 타일 1, 레벨 기본 BPM(time 주제). beats "64-96" = 끝 박 제외.

## audio_analyze
- 레벨의 곡을 분석해 연출 위치를 정할 근거를 준다(ffmpeg 디코딩 — 없으면 설치 명령을 알려 준다; 곡 파일 해시로 캐시; 첫 분석 수 초, 다음부터 즉시; no_cache 면 다시 분석).
- views 없이: 요약 — 템포·박자 판정과 구간표(인트로/본편/빌드업/드롭/브레이크/아웃트로, 시작·끝 박·편집기 초·타일, 신뢰도, LUFS·저음·밀도, 이 레벨의 이펙트 밀도).
- views:
  - `section` 구간표.
  - `energy` 박마다 LUFS 근사·RMS·onset 밀도·변화량·저/중/고 dB. beats 를 주면 step 박마다(0.25, 0.5, 1, 2, 4; 기본 1), 아니면 마디마다.
  - `bands` 저음 20–150Hz·중음·고음 5k+ 의 가장 센 박, 강한 타격, 음역이 들어오는 곳.
  - `onsets` 강한 소리마다 박·타일·가장 가까운 타일과 정박에서의 어긋남 ms·박 분할 격자·세기·음역. min = 최소 세기 0~1+(기본 0.15; 센 것만은 0.4).
  - `sync` 16박 창마다 소리와 타일의 어긋남, 확인할 구간, offset 제안, BPM 흐름.
- limit = 표 줄 수, json=true 면 사람용 표 대신 기계용 JSON.
- 연출은 드롭 시작·음역이 들어오는 박·강한 onset 에 맞춘다. 박자가 어긋났다고 나오면 연출 전에 사용자에게 알린다.

## audio_image
- 곡 분석 그림(PNG): 구간 띠, 멜 스펙트로그램, 저/중/고 음역 곡선, LUFS 곡선과 onset 밀도, 박자 검사(16박 창의 어긋남), 박·마디 눈금과 박 번호·타일 번호.
- 아무것도 안 주면 곡 전체(가로 2400). section 이면 그 구간 확대: 번호 "3"(1부터), 이름+순번 "drop2"(두 번째 드롭), "drop"(모든 드롭, 최대 4장), "buildup", 한글 "드롭2" 도 됨. beats 면 그 박 구간 확대(가로 1600). width 400~4000.

## vfx_chart_profile (읽기만)
- 차트(타일)를 구간 창마다 요약: 초당 누름·최소 간격(ms)·연타(간격 ≤ fast_ms(기본 100)가 min_run(기본 4)번 이상, 동타는 한 번으로)·동타(간격 ≤ dup_ms, 기본 25)·미드스핀(999)·트위리(Twirl)·SetSpeed 위치(BPM 전→후)·진행 방향과 꺾임(≥90°, 급꺾임 ≥ turn, 기본 135)·트랙 범위(타일 좌표 bbox)·칠 타일이 카메라 시야 밖인 곳(vfx_state_at 과 같은 카메라 계산: relativeTo·따라가기·줌·회전·MoveTrack; 흔들림·장식 가림은 안 봄; no_camera 면 생략).
- 창은 기본 16박(step 으로 바꿈), beats 로 좁힌다. by="section" 이면 곡 분석 구간을 창으로 쓴다(step 과 함께 쓰지 않음).
- with_audio: 창마다 곡 구간 이름·LUFS·onset/초를 옆에 붙인다(곡 분석 캐시; 첫 분석은 수 초; 곡이 없거나 ffmpeg 가 실패해도 차트 부분은 나오고 audio.ok=false). no_cache = 곡 분석 캐시 무시.
- 결과 JSON(짧게): level·totals·windows{cols, rows}(창마다 한 줄 표: from·to 박, sec 시작 편집기 초, tiles [첫, 마지막 누름 타일], hits, density 초당 누름, minGapMs, streaks·longestRun, dups, midspins, twirls, speed [횟수, 첫 변화 후 BPM, 마지막 변화 후 BPM] 또는 null, sharp 급꺾임 수, arrow 진행 방향, off·edge 화면 밖·가장자리 누름 수; with_audio 면 section·lufs·onsetsPerSec)·camera·audio(sections: name·startBeat·endBeat·conf).
- events=true: 항목별 위치 목록(연타·동타·미드스핀·트위리·속도 변화·급꺾임·화면 밖; 박·초·타일)도 events 에 낸다. 곡 전체면 매우 길다(beats 로 좁힌다). beatmap 과 함께 쓰지 않는다.
- beatmap: 창 표 대신 음악 박·마디 지도(추정).
  - `summary`: 구간마다 from·to(박·타일·초)·음악 BPM·levelBeats·첫 정박 onBeat·박자 meter·마디 첫 박 downbeat·신뢰도 conf·barConf·이유 한 줄. 장식 리듬으로 박 격자가 몇 %씩 흔들리는 짧은 조각들은 한 구간으로 합친다. with_audio 면 곡과 대조.
  - `detail`: 구간 전체 필드와 모든 박(beats 로 좁힌다).
  - 신뢰도 낮은 구간은 game_capture·game_strip 이나 사용자 녹화로 확인한다.
- 쓰임: 연출 전에 그 구간의 차트 특성(연타·속도 변화·화면 밖 위험)을 곡 구간과 같은 박 축으로 확인한다. **연타·화면 밖 위험이 있는 곳엔 시야를 가리는 연출을 피한다**(가독성 정책). 스킬 adofai-effects 는 두 번 부른다: with_audio(창 표) + beatmap "summary"(음악 박 배수·마디 시작).
