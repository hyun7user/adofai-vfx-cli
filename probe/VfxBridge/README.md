# VfxBridge 0.2.0 — 게임 편집기·PACL2 타임라인 연결 모드

**실행 중인 얼불춤 게임**에 붙어, 같은 PC의 프로그램(스크립트)이 다음 일을 하게 해 주는 UMM 모드입니다.

- 편집기에 레벨을 열고, 고친 파일을 다시 불러옵니다.
- PACL2 타임라인을 원하는 시각으로 옮기고, **그 시각이 실제로 다 그려졌는지 확인한 뒤** 진짜 게임 화면을 찍습니다.
- 여러 시각을 찍어 컷 시트를 만들고, 구간을 영상으로 렌더합니다(ffmpeg 필요).
- PACL2가 그리지 않는 행성은 타일 0부터 실제로 재생하며 찍습니다.

이 모드는 레벨 파일, 게임 파일, PACL2 파일을 쓰지 않습니다. PACL2는 빌드 때 참조하지 않고, 실행 중에 이름으로 찾아 부릅니다(6절).

---

## 1. 설치

필요한 것: 얼불춤(Steam), Unity Mod Manager(UMM), **PACL2**와 그 의존 모드 **JALib**(각자 배포처에서 따로 설치), 빌드용 .NET SDK.
이 저장소에는 게임·UMM·PACL2·JALib 파일이 들어 있지 않습니다.

1. **빌드**: 이 폴더에서 아래 명령을 실행합니다. 게임 경로가 기본값(`C:\Program Files (x86)\Steam\steamapps\common\A Dance of Fire and Ice`)과 다르면 `-p:GameDir=...`로 줍니다.
   ```powershell
   dotnet build -c Release -o bin/out -p:GameDir="<게임 폴더>"
   ```
   빌드는 게임 폴더의 `Assembly-CSharp.dll`, Unity, UMM, Harmony DLL을 참조만 합니다(결과물에 복사하지 않음).
2. **게임을 끈 상태에서** `bin/out/VfxBridge.dll`과 `Info.json`을 `<게임 폴더>\Mods\VfxBridge\`에 복사합니다. 게임이 켜져 있으면 dll이 잠겨서 바뀌지 않습니다.
3. 게임을 켭니다.

## 2. 켜기

- UMM 창(기본 Ctrl+F10)에서 **PACL2와 VfxBridge를 둘 다 켭니다.** `Info.json`의 `LoadAfter: ["PACL2"]` 때문에 PACL2 다음에 불립니다.
- 모드가 켜지면 `Mods\VfxBridge\bridge.json`에 `{port, token, pid, version}`을 씁니다. 부르는 쪽은 이 파일에서 포트와 토큰을 읽습니다. 게임을 끄면 파일을 지웁니다.
- 편집기에서 레벨이 열리면 1.5초 뒤 **PACL2 타임라인과 "카메라 줌 고정"을 자동으로 켭니다.**

## 3. 부르는 법 (PowerShell 예)

```powershell
$b = Get-Content "<게임 폴더>\Mods\VfxBridge\bridge.json" | ConvertFrom-Json
$h = @{ "X-Vfx-Token" = $b.token }
$api = "http://127.0.0.1:$($b.port)/api"
Invoke-RestMethod -Method Post -Headers $h "$api/status"
Invoke-RestMethod -Method Post -Headers $h "$api/open?path=$([uri]::EscapeDataString('C:\maps\test\level.adofai'))"
$r = Invoke-RestMethod -Method Post -Headers $h "$api/capture?tile=20&width=960"
[IO.File]::WriteAllBytes("$PWD\cap.png", [Convert]::FromBase64String($r.png))
```

시각은 `game`(게임 곡 시각 = 타일 `entryTime` = PACL2 타임라인 시각), `editor`(`game - entryTime[1]`), `tile`(그 타일에 들어서는 순간) 중 하나로 줍니다. `vfx` CLI의 박(박 0 = 타일 1)은 `timing` 명령이 주는 타일표로 바꿔 `game=`으로 보내면 정확합니다.

> 이 저장소의 MCP 서버(`editor/mcp/`)는 `game_*` 도구로 이 API를 감싸 씁니다. 박·편집기 초 변환도 그쪽이 맡습니다.

## 4. HTTP API

### 요청과 처리 방식

- 요청은 `POST http://127.0.0.1:<port>/api/<명령>?인자` 형식이고, 헤더 `X-Vfx-Token: <token>`이 필요합니다. 토큰은 헤더로만 받습니다(0.2.0부터 `?token=` 쿼리는 받지 않습니다).
- 응답은 JSON이고, 이미지는 base64 PNG(`png` 필드)로 옵니다.
- 포트는 47800~47809 중 비어 있는 것을 씁니다. 다 차 있으면 아무 포트나 씁니다. `127.0.0.1`에만 엽니다. 동시 연결은 16개까지입니다.
- **모든 명령에 시간 제한이 있습니다.** 제한을 넘기면 504 `timeout`을 돌려주고 그 작업을 버립니다. **호출한 쪽이 연결을 끊어도** 버립니다. 모드가 꺼질 때도 마찬가지입니다. 어느 경우든 정리 코드(UI 복구, 자동 연주 끄기, 편집 모드 복귀)는 그대로 실행됩니다.
- 명령은 게임 메인 스레드에서 **한 번에 하나씩, 들어온 순서대로** 처리합니다. 대기열은 32개까지입니다. `status`, `timing`, `events_info`, `render_cancel`은 줄을 서지 않고 바로 답합니다.
- 영상 렌더(`render`) 중에는 다른 명령을 409 `rendering`("영상 렌더 중이라 받지 않음 (n/N프레임)")으로 바로 거절합니다.
- 메인 스레드는 막히지 않습니다. 작업은 프레임마다 조금씩 진행되고, PNG 인코딩은 작업 스레드에서 합니다.

### 명령

| 명령 | 인자 | 시간 제한 | 하는 일 |
|---|---|---|---|
| `status` | — | 10초 | 화면, 레벨 경로, `loadId`, 파일 크기·수정 시각, 타일 수, `entryTime1`, 저장 안 한 변경(`unsaved`, reload·open이 거절에 쓰는 것과 같은 값), 편집기에서 선택한 타일(`selection` = `{count, first, last, contiguous, tiles}`, 0.2.0), 이벤트 수(`events`), PACL2 상태, 사용자 이동(`user.moves/game/at`)을 돌려줍니다. PACL2 상태는 버전, 켜짐, 타임라인, 줌 고정, 현재 시각·타일, 대기 중인 분석, 자동 설정 결과입니다 |
| `events_info` | — | 10초 | (0.2.0) 실행 중인 게임의 레벨 이벤트 정의를 돌려줍니다. 이벤트·설정 탭 이름마다 `type`·`typeId`(PACL2는 33333333~)·`categories`·`executionTime`, 필드마다 `type`·`default`·`min`/`max`·`enum`·`enumType`·`unit`, 기본과 다른 플래그(`encode: false` = 파일에 안 쓰는 필드, `pro`, `invisible` …)입니다. 정해진 멤버만 읽는 읽기 전용 명령입니다. 못 찾은 멤버는 `missingMembers`에 적습니다. 받는 쪽 `editor/tools/events-info.mjs`는 결과를 `work/game-events/`에만 저장합니다(게임 데이터라 저장소에 넣지 않음) |
| `timing` | — | 10초 | 모든 타일의 `entryTime`과 pitch, BPM, offset을 돌려줍니다. |
| `open` | `path`, `force` | 150초 | 편집기에 레벨을 엽니다. 편집기 밖이면 편집기로 들어갑니다. 저장 안 한 변경이 있으면 409를 돌려줍니다. 편집기가 띄운 알림 창(예: "다음 파일을 불러올 수 없습니다")은 확인을 눌러 닫고 그 내용을 `gameNotice`로 돌려줍니다 |
| `reload` | `force`, `keep=1` | 100초 | 같은 파일을 다시 읽습니다. PACL2 분석이 끝날 때까지 기다린 뒤 원래 시각으로 갑니다. 저장 안 한 변경이 있으면 409(`force=1`이면 그 변경을 버리고 읽음). 알림 창은 `open`과 같이 닫고 `gameNotice`로 돌려줍니다 |
| `seek` | `game`/`editor`/`tile` 또는 `at=user\|current` | 30초 | 옮기고 다 그려질 때까지 기다립니다 |
| `capture` | 시각 또는 `at`, `width=960\|full`, `ui=0`, `restore=1`, `source=cameras\|screen`, `nohom=0` | 60초 | 옮겨서 다 그려졌는지 확인하고 찍습니다. 화면 대신 **게임 카메라를 모드의 텍스처에 직접 그려** 찍으므로 편집기 UI, UMM 창, 다른 모드의 IMGUI 오버레이가 들어가지 않습니다. **HallOfMirrors가 켜져 있으면** 켜진 시각(최대 8초 앞까지)부터 1/60초마다 쌓아 실제 재생처럼 그리고, `warning`에 \"N초에 켜짐 → K프레임 누적\"을 적습니다. `source=screen`은 화면 백버퍼를, `ui=1`은 화면에서 UI까지, `nohom=1`은 누적 없이 그 순간만 찍습니다 |
| `strip` | 시각 목록(쉼표, 최대 32), `width=480`, `restore=1`, `source`, `nohom` | 30+8n초 | 차례로 옮기고 `capture`와 같은 방식으로 찍습니다 |
| `render` | `game0`, `game1`(게임 초), `fps=60`, `width=1920\|full`, `ffmpeg`(ffmpeg.exe 경로), `out`, `mode=lossless\|hq\|share`, `codec=av1\|h264\|hevc`(share), `crf`·`preset`(hq·share), `denoise=none\|light\|strong`(hq·share), `audio`(잘라 둔 소리 파일), `dump=k1,k2`(검사용) | 240초 + 프레임당 0.5초(최대 6시간) | 프레임 k를 게임 `game0 + k × pitch / fps`초로 옮기고, PACL2가 그 시각을 다 그린 것을 확인한 뒤 프레임 끝에서 찍어 날 RGB로 ffmpeg 표준 입력에 넘깁니다. `lossless`는 FFV1(RGB, 무손실)로 `.mkv`, `hq`는 x264 slow CRF 18, `share`는 SVT-AV1 preset 6 CRF 32 10비트(또는 x264 slow CRF 23, x265 medium CRF 24)로 `.mp4`를 씁니다. `denoise`는 vflip 뒤에 hqdn3d를 겁니다. `audio`를 주면 같은 ffmpeg가 그 소리를 복사해 넣습니다(두 번째 처리 없음). `dump`의 프레임은 찍은 날 바이트를 `<out>.frame<k>.rgb`(RGB24, 위 줄부터)로도 씁니다. 프레임은 게임 카메라를 W×H 텍스처에 직접 그려 얻습니다. 프레임 사이에 그 텍스처를 지우지 않으므로 HallOfMirrors가 실제처럼 쌓이고, 첫 프레임에 HoM이 켜져 있으면 먼저 쌓은 뒤 시작합니다(`source=screen`이면 화면 백버퍼). 렌더 내내 UI를 숨기고 vsync·프레임 제한을 풀었다가 끝나면 되돌립니다. 진행은 `status.render`(frame, frames, fps, eta, bytes = 지금까지 쓴 크기)에 나옵니다. 취소되거나 실패하면 만들던 파일을 지웁니다. 결과에 `mode`, `codec`, `crf`, `preset`, `denoise`, `bytes`, `loopSeconds`(찍기에 든 시간), `capture`(`cameras` 또는 `screen`)가 붙습니다 |
| `render_cancel` | — | 10초 | 진행 중인 렌더를 지금 프레임 뒤에 멈춥니다. 렌더 요청은 409 `cancelled`로 끝납니다 |
| `playstrip` | 시각 목록, `width=480`, `source` | 마지막 시각 ÷ pitch + 95초(최대 1800초) | 타일 0부터 자동 연주로 재생하며 찍고(게임 화면 텍스처를 보여 주는 오버레이 카메라를 그려 찍음), 편집 모드로 돌아옵니다. 결과에 `playerTile`(행성이 있는 타일)과 `note`(경고)가 붙습니다. 곡이 먼저 끝나면 찍은 장까지만 돌려줍니다 |

- 모드 쪽 `editor=`는 단순히 `game - entryTime[1]`로 바꿉니다. 정확한 변환이 필요하면 `timing`의 타일표로 바꿔 `game=`을 보냅니다.
- **"다 그려졌다"의 판정**: 다음 세 조건이 두 프레임 연속으로 맞을 때입니다.
  - 타임라인 가운데 막대의 시각이 목표와 같다.
  - PACL2가 마지막으로 그린 시각도 목표와 같다.
  - PACL2의 다시 분석·새로 고침 표시가 없다.

  20초 안에 맞지 않으면 찍기는 하고, `warning`에 이유를 적습니다. 레벨 범위 밖 시각을 주면 타임라인이 멈춘 끝 시각으로 찍고, `warning`에 "레벨 범위 밖"이라고 적습니다.

### 오류

오류는 `{ok:false, code, error}`로 돌려줍니다.

| code | 뜻 | 대처 |
|---|---|---|
| `not_editor` | 편집기 화면이 아님 | `open`으로 열기 |
| `loading` | 레벨을 읽는 중 | 잠시 뒤 다시 |
| `playing` | 재생 중 | 게임에서 재생 멈추기(Esc) |
| `unsaved` | 저장 안 한 변경이 있음 | 게임에서 저장하거나 `force` |
| `level_changed` | 명령 도중 레벨이 바뀌었거나 편집기를 나감 | 다시 시도 |
| `pacl2_off` | PACL2가 꺼져 있음 | UMM에서 PACL2를 켜고 게임 다시 시작 |
| `pacl2_not_ready` | PACL2 UI가 아직 없음 | 잠시 뒤 다시 |
| `pacl2_changed` / `pacl2_error` | PACL2가 업데이트되어 내부 이름이 바뀜 / 부르다 예외 | 모드 갱신 필요 |
| `no_file` / `open_failed` | 파일이 없음 / 열지 못함 | 경로와 게임 화면의 오류 창 확인 |
| `play_stopped` | 실제 재생이 멈춤 | 다시 시도 |
| `busy` | 대기열이나 동시 연결이 가득 참 | 잠시 뒤 다시 |
| `timeout` | 시간 제한을 넘김 | 게임이 멈췄는지 확인 |
| `game_quitting` | 게임이 꺼지는 중 | — |
| `bad_args`, `bad_token`, `unknown_command` | 인자 오류, 토큰 불일치, 없는 명령 | — |

PACL2가 없으면 PACL2가 필요한 `seek`, `capture`, `strip`만 실패합니다. `status`, `timing`, `open`, `reload`, `playstrip`은 동작합니다.

### 시험 모드

`Mods\VfxBridge\test-mode.on` 파일이 있을 때만 사람의 동작을 흉내 내는 시험 명령이 답합니다. 소스는 `TestHooks.cs`이고, 자동 시험을 하는 동안만 이 파일을 만들었다가 지웁니다. 평소에는 이 파일이 없어야 합니다.

| 명령 | 하는 일 |
|---|---|
| `test_timeline_click` | PACL2 타임라인 버튼을 포인터 클릭(EventSystem)으로 누름 |
| `test_drag?dx=-240` | 명령이 끝난 뒤 타임라인 패널을 마우스로 끄는 포인터 이벤트를 보냄. 결과는 `status.test.drag` |
| `test_edit?tile=N` | 타일 N을 고르고 Flash 이벤트를 추가(저장 안 한 변경을 만듦) |
| `test_select?from=N[&to=M]` / `none=1` | (0.2.0) 타일 N을 클릭한 것처럼 고르거나 N~M을 범위로 고름 / 선택 해제. 레벨은 바뀌지 않음. 결과에 `selection` |
| `test_play?on=1\|0` | 편집기 재생 시작·멈춤 |
| `test_scene?name=menu` / `name=game&path=…` | 메인 메뉴로 나감 / 게임에서 레벨 플레이 |

## 5. 문제 해결

| 증상 | 원인과 대처 |
|---|---|
| 연결이 안 됨 | 게임이나 VfxBridge가 꺼져 있습니다. 게임을 켜고 UMM에서 VfxBridge를 켭니다. `Mods\VfxBridge\bridge.json`이 있어야 합니다. 게임이 비정상 종료되면 이 파일만 남아 "연결 거부"가 나옵니다. 게임을 다시 켜면 됩니다 |
| `bad_token` | 다른 게임 실행의 `bridge.json`을 읽었습니다. 게임을 다시 켭니다 |
| 고쳤는데 게임 화면이 그대로 | 파일을 고친 프로그램이 파일 가상화(샌드박스) 안에서 돌면 게임이 옛 파일을 볼 수 있습니다. 레벨을 `AppData` 밖으로 옮깁니다. `status`의 파일 크기·수정 시각으로 확인합니다 |
| `unsaved`로 거절 | 게임 편집기에서 손으로 고친 것이 저장되지 않았습니다. 게임에서 저장하거나, 그 변경을 버려도 되면 `force: true`를 줍니다 |
| 화면에 행성이 없음 | PACL2 타임라인은 행성을 그리지 않습니다. `playstrip`을 씁니다 |
| 카메라가 이상함 | PACL2 "카메라 줌 고정"이 꺼진 경우입니다. 레벨을 다시 열면 자동으로 켜집니다. 자동 설정 결과는 `status`에 나옵니다 |
| 결과에 `warning: 갱신 확인 실패` | PACL2가 20초 안에 그 시각을 다 그리지 못했습니다. 큰 레벨의 첫 분석 중일 수 있습니다. 잠시 뒤 다시 찍습니다 |
| `pacl2_changed` | PACL2가 업데이트되어 내부 이름이 바뀌었습니다(확인한 판은 2.5.501). `Main.cs`의 `Pacl2` 클래스 이름들을 새 판에 맞춰야 합니다 |
| 캡처에 UMM 창이나 다른 모드의 오버레이가 보임 | 기본 방식(게임 카메라만 그림)에서는 들어가지 않습니다. `ui=1`·`source=screen`일 때는 모드가 찍기 전에 UMM 창을 닫습니다(그래도 보이면 Ctrl+F10). 이때 다른 모드의 IMGUI 오버레이는 숨길 수 없습니다 |
| HallOfMirrors 구간에 앞 화면이 번져 보임 | HoM은 앞 화면이 남는 효과라서 실제 재생에서도 앞 구간 화면이 번진 채 보입니다. 모드는 켜진 시각부터 쌓아 실제 재생처럼 그립니다 |
| HallOfMirrors 사진이 실제 게임과 조금 다름 | 누적은 60fps 기준입니다. 실제 게임은 모니터 주사율·프레임 제한에 따라 프레임 수가 달라 번지는 정도가 다릅니다. 켜진 지 8초가 넘으면 그 앞 잔상은 배경색으로 대신합니다. 같은 시각이라도 그 앞 화면을 고치면 사진이 바뀝니다 |
| 게임 창이 최소화되어 있음 | 최소화되거나 포커스가 없어도 찍힙니다 |

## 6. PACL2를 부르는 방법

PACL2.dll은 참조하지 않고, 실행 중에 이름으로 찾아 부릅니다. PACL2 코드는 복사하지 않았습니다. 쓰는 이름은 다음과 같습니다(2.5.501에서 확인).

- `PACL2.UI.PACL2Initializer.Instance.UIContainerInstance`
  - `.timelineContainer`: `Enabled`, `Playing`, `ToggleTimeline()`, 마지막으로 그린 위치 `_oldX`
  - `.timelineContainer.handler`: `Move(x, y)`, 정적 `GetTLPositionByTimeSec(sec)`, `CenterBarTimeSec`, `CenterBarFloor`, `_tlPy`, `AddTimelineImmediateMoveListener`, 중첩 대리자 `TimelineUIHandlerListener`
  - `.PreviewManager`: `CameraLockZoomEnabled`, `FloorsTime`, 그리고 다시 분석·새로 고침 표시(bool 필드)
- PACL2 버전은 `Mods\PACL2\Info.json`에서 읽습니다. 어셈블리 버전은 0.0.0.0이라 쓸 수 없습니다.

## 7. 알려진 한계

- 사용자가 직접 옮긴 시각(`user`)은 매 프레임 타임라인 시각을 비교해서 알아냅니다. 마우스 끌기, 휠, 타일 클릭은 PACL2의 이동 리스너를 부르지 않기 때문입니다.
  - 모드가 직접 옮긴 경우, 레벨을 연 직후, 타임라인을 켜고 끈 직후(PACL2가 0초로 되돌림)의 변화는 무시합니다.
  - `user.moves`는 0.5초 이상 쉬었다가 다시 움직인 횟수입니다.
  - 마우스 끌기와 저장 안 한 변경 거절은 시험 명령으로 확인했습니다. Shift·Ctrl·Alt를 누른 끌기와 휠은 흉내 내지 않았습니다.
- PACL2 타임라인은 행성을 그리지 않고, 지나간 타일이 사라지는 범위가 실제와 조금 다릅니다.
- 레벨에 따라 PACL2 화면이 실제 재생과 크게 다를 수 있습니다(예: 시험 레벨의 카메라·배경). 새 레벨은 한 번쯤 `playstrip`으로 같은 시각을 찍어 비교해 보세요.
- `render` 영상도 PACL2 화면이라 행성이 없고, 트랙 등장·사라짐은 근사입니다. 프레임마다 시간을 건너뛰어 찍으므로 파티클처럼 실시간으로 흐르는 효과는 실제와 다르게 보일 수 있습니다. 소리를 넣으려면 곡 파일을 그 구간만큼 잘라 `audio=`로 줍니다. 무손실 모드(FFV1 .mkv)는 1080p60에서 분당 6~8 GB입니다.
- `playstrip`은 타일 0부터 재생하므로 곡 시간만큼 걸립니다. PACL2가 켜져 있으면 트랙 등장 연출(AnimateTrack)이 바닐라 게임과 다를 수 있습니다.

- 모드는 게임을 불안정하게 만들 수 있습니다. 게임이 업데이트되면 UMM·모드를 지우고 호환되는 판을 다시 설치하세요. 이 모드는 7th Beat Games와 관계가 없고 공식 지원을 받지 않습니다.
