# time — 박·편집기 초·게임 초·타일

- **박** = 레벨 기본 BPM(settings.bpm)의 박. **박 0 = 타일 1을 치는 순간.** 곡 시간과 같은 눈금이다(SetSpeed 는 타일이 오는 속도만 바꾼다). 음악에 맞추는 이펙트는 이 박을 쓴다. 모든 vfx_* 도구와 audio_analyze·vfx_chart_profile 이 같은 축이다.
- 범위 문자열 "a-b" = a 이상 b 미만(끝 박 제외). "16" 은 한 박.
- **이벤트 길이(duration)와 매크로 박 인자는 그 타일 BPM 의 박**이다(게임 규칙). 속도 변화 뒤에서는 초로 계산해 바꾼다 — 예: 타일 BPM 이 레벨 BPM 의 2배인 구간에서 레벨 박 4박 길이를 원하면 duration 8. waveLayers·shapePop 처럼 스스로 바꾸는 매크로도 있다(vfx_macros 로 확인).
- **편집기 초(editor)** = vfx_show 시간 열, vfx_state_at sec. 타일 1 = 레벨 offset 초(대개 0).
- **게임 초(game)** = 게임 곡 시각 = 타일 entryTime = PACL2 타임라인 시각.
- 둘의 차이는 맵마다 다르고 pitch 도 영향을 준다(예: 어떤 맵은 +1.000, offset 4810 인 맵은 −3.477). **단순 덧셈으로 바꾸지 않는다.** 게임 도구는 editor·game·beat·tile 중 무엇을 줘도 레벨의 타일표로 똑같이 바꾼다. game_status 에 그 레벨의 관계(시간 축 검사)가 나온다.
- **tile** = 타일 번호(그 타일을 치는 순간; 게임 도구는 그 직후). vfx_state_at 은 tile + angle(그 타일에서 angleOffset 도만큼 뒤).
- **정규화 박**(기법 길이): BPM 을 2배씩 줄이거나 늘려 [150, 300) 에 넣은 BPM 의 180° 타일 하나를 1박으로 본다. 기법 매크로는 알아서 바꾼다(패턴 매크로는 `beatUnit:"norm"`). 자세히 `vfx_help ref="adofai-effects/references/techniques.md" section="공통 규칙"`.
- **음악 박·마디 지도**(vfx_chart_profile beatmap)는 추정이다. levelBeats(그 구간에서 음악 1박 = 레벨 박 몇 개)가 1 이 아니면 음악 박 위치를 `레벨 박 = 음악 박 × levelBeats` 로 바꾼다(길이는 초로 정해 그 타일 BPM 의 박으로). 신뢰도 낮은 구간에 큰 연출을 맞추기 전에 게임 화면이나 사용자 녹화로 확인한다.
