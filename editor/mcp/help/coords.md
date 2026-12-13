# coords — 장식 크기(size·u·scale)와 Camera 좌표

값은 게임에서 잰 것이다.

## 크기 — vfx_deco_add, vfx_batch deco add, 장식 매크로(md·stagger·grid …)
- **size = 화면 너비 %**(`[가로%, 세로%]` 도 됨). 이미지 픽셀 크기와 settings.zoom 으로 scale 을 환산하므로 이미지가 레벨 폴더에 있어야 한다. 화면 대비 크기는 이것을 쓴다(화면 너비 10% → `size: 10`; 화면 그림 1920 폭이면 size 100 = 가로를 꼭 채움).
- **u = 이미지 원래 픽셀 크기의 %**(1920 폭 화면·줌 300 기준, u=100 → 원래 픽셀, scale = u × 2.79). 화면 너비 %가 아니다.
- **scale = 게임 값 그대로**(u·size 가 없으면 그 값을 존중). 셋 중 둘 이상을 같이 주면 거부.
- Camera 계열 장식은 지금 카메라 줌이 아니라 레벨 기본 줌(settings.zoom)을 따라 **300/settings.zoom 배**로 그려진다(설정 줌 150 이면 2배). size 는 이것까지 환산한다. MoveCamera 줌은 장식 크기를 바꾸지 않는다.
- size·u 는 레벨 폴더 이미지 크기를 읽으므로 vfx_add·vfx_batch·vfx_deco_add 전용이다.

## Camera 좌표 (relativeTo, 장식 기본값 Camera)
- **Camera**: x ±10 = 화면 가로 끝, y ±10 = 화면 세로 끝(위가 +). 16:9 에서 y 1칸이 x 1칸보다 짧다.
- **CameraAspect**: 두 축 모두 화면 세로 기준(y ±10 = 세로 끝, x ±17.8 = 가로 끝). 원·정사각형 배치·격자는 CameraAspect 가 편하다. Camera 에서 정사각 격자·원은 dy = dx×16/9 또는 매크로 `units:"screen"`.
- 예: 오른쪽 위, 가장자리에서 화면 10% 안쪽 = Camera `position: [8, 8]`. 그 자리에 화면 너비 10% 크기 = `size: 10`.
- **MoveDecorations positionOffset 1.5배**: Camera·CameraAspect 장식은 positionOffset 의 1.5배를 움직인다(Global·Tile 은 1배, 줌과 무관). 매크로(md·stagger·grid·ring·everyBeat)는 `units:"screen"` 이면 1.5 로 나눠 준다. MoveDecorations 를 이벤트로 직접 넣을 때는 원하는 거리 ÷ 1.5. 장식의 position 필드(제자리)는 그대로다.
- vfx_state_at 의 장식 position 은 1.5배를 반영한 값이다. 위치·크기는 vfx_state_at(그 박, only "decorations") → game_capture 로 확인한다.

## depth
- 0 이상 = 트랙 뒤(배경 층), 음수 = 트랙 앞. 숫자가 작을수록 앞(비네트 −2 는 작은 장식 −5 를 가리지 않고, 프레임 −60 은 맨 앞).
