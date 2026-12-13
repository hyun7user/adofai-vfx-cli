# 바뀐 것 (Changelog)

모드(VfxBridge) 버전은 UMM이 받는 숫자 형식(`0.2.0`)만 쓴다. 저장소 버전은 `editor/package.json`이다.

## 다음 판(미발행)

- ffmpeg 찾기를 한 곳(`editor/cli/ffmpeg.ts`)으로 모았다. 곡 분석·`game_render`·`game_compare_clips`가 같은 순서로 찾는다: `VFX_FFMPEG` → PATH → winget·scoop·choco 설치 폴더 → `C:\ffmpeg\bin` → Shotcut 폴더. 못 찾으면 설치 명령(`winget install Gyan.FFmpeg` 등)을 알려 주고, README에 ffmpeg 설치 방법을 적었다.

## 0.1.0-beta.4

**MCP 서버**
- 도구 설명을 짧게 줄였다(도구·속성 설명 합이 beta.3의 약 45%). 절차·좌표·옵션·결과 필드는 새 도구 `vfx_help`에 주제별로 있다(start·edit·coords·deco·game·time·analyze·pipeline·pacl2). `topic` 없이 부르면 핵심 안내와 주제 목록, `ref`면 스킬 문서 한 절을 읽는다.
- `game_status`에 게임 편집기에서 선택한 타일(없음·한 칸·범위·목록)이 나온다. 사용자가 "이 타일"이라고 할 때 쓴다. VfxBridge 0.2.0이 필요하다.
- `vfx_deco_gen` split에 `mode: "slash"`("/" 사선 띠)를 줄 수 있다(CLI와 같은 목록).

**CLI**
- 레벨 저장이 원자적이다. 같은 폴더의 임시 파일에 쓴 뒤 바꿔 넣으므로, 쓰다가 멈춰도 레벨이 반쯤 쓰인 채로 남지 않는다. undo·redo도 같다.
- `vfx validate`: 참조 레벨에서 본 적 없지만 게임이 아는 이벤트·필드·enum 값(예: `Checkpoint`, `RecolorTrack.trackTextureScale`, 새 `SetHitsound` 소리)은 오류가 아니라 경고다. 게임도 모르는 것은 계속 오류다. 게임 이벤트 목록은 `editor/src/data/gameevents.json`(이름·종류·enum만, 게임 3.4.0)이다.
- 출시 전 검사(`tools/release-check.ts`)도 같은 게임 이벤트 목록으로 순정 이벤트를 판단한다(전에는 4종 고정).
- 숫자 환경 변수(기록 한도 등)는 범위를 벗어나면 범위 안으로 자른다.
- 게임 업데이트 뒤 이벤트 사전을 비교하는 도구: `tools/events-info.mjs`(게임 → `work/game-events/`) → `tools/events-diff.mjs`(보고서, `--write-allow`로 `gameevents.json` 다시 만들기).

**모드 (VfxBridge 0.2.0)**
- 토큰은 `X-Vfx-Token` 헤더로만 받는다. `?token=` 쿼리는 이제 거절한다. 직접 API를 부르는 스크립트는 헤더로 바꿔야 한다.
- `status`에 `selection`(편집기에서 선택한 타일)이 붙는다.
- 새 명령 `events_info`: 실행 중인 게임의 레벨 이벤트 정의(이름·필드 종류·enum)를 돌려준다. 읽기만 한다.

**문서**
- README·모드 README·스킬 문서에서 개발 과정 이야기와 없는 기능 언급을 걷어 내고 짧게 다듬었다.

**시험**
- `npm test`에 MCP 스키마 시험(`mcp/test-schema.mjs`: 도구 목록, 스키마 모양, 설명 길이 상한, 꼭 남길 주의 문구, `vfx_help` 주제·참조)과 원자적 저장·환경 변수·이벤트 사전 비교 시험이 들어갔다.

## 0.1.0-beta.3

**모드 (VfxBridge 0.1.1)**
- 화면 캡처·영상이 게임 카메라를 직접 그려서 찍는다. 편집기 UI, UMM 창, 다른 모드 오버레이가 찍히지 않는다.
- HallOfMirrors 구간은 켜진 시각부터 프레임을 쌓아 실제 재생처럼 번지게 찍는다(60fps 기준). 0.1.0까지는 편집 모드 화면을 그대로 찍어 HoM 구간에 편집기 UI나 앞 화면이 남았다. 옛 방식은 `source=screen`.

**CLI**
- 참조 레벨에서 본 적 없지만 게임에 있는 SetFilter 이름(NightVision, SuperDot, Handheld, Tunnel, Weird3D, Petals 등)은 저장을 막지 않고 경고만 낸다.
- `npm test`가 전체 시험을 돌린다(`tools/test-all.mjs`). 핵심만은 `npm run test:quick`.
- MCP 서버의 PNG 읽기를 CLI와 같은 코드로 합쳤다(팔레트·16비트 PNG도 읽음).

**문서**
- README "검증 범위": 게임 화면으로 확인한 것과 아직 확인 못 한 것, 센 Bloom 주의.

## 0.1.0-beta.2

- MCP 서버 `adofai-vfx`(`editor/mcp/`): `vfx_*`·`audio_*`·`pacl2_*` 도구는 CLI를, `game_*` 도구는 VfxBridge를 부른다.
- 스킬 `adofai-direct`(맵 전체 연출을 단계별로, 단계마다 사람 승인)와 `adofai-effects` 가벼운 판(수동 편집·기법 레시피·장식).
- 남의 맵 분석에서 나온 것(오토이펙트, 관행 규칙·값 분포, 룩·강조 생성, 맵 분석 DB)과 웹 미리보기는 넣지 않았다.

## 0.1.0-beta.1

- 첫 베타: `vfx` CLI와 VfxBridge 모드(소스만). 게임·UMM·PACL2·JALib는 들어 있지 않다.
