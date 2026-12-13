# adofai-vfx (beta)

> ⚠️ **베타(0.1.0-beta.4)입니다.** CLI·모드·MCP 서버·스킬의 기능과 인자, 도구 이름은 예고 없이 바뀔 수 있습니다. 게임·PACL2 업데이트로 모드가 멈출 수 있습니다. 작업할 레벨은 꼭 복사본으로 쓰세요. 바뀐 것은 [CHANGELOG.md](CHANGELOG.md), 문제는 Issues로 알려 주세요. / **Beta** — the CLI, mod, MCP server and skills may change without notice; always work on a copy of your level. See [CHANGELOG.md](CHANGELOG.md).

얼불춤(A Dance of Fire and Ice) `.adofai` 레벨의 이펙트·장식을 명령줄에서 고치는 도구 `vfx`, 실행 중인 게임 편집기·PACL2 타임라인에 붙는 UMM 모드 `VfxBridge`, 그리고 AI 에이전트(Claude Code 등)가 이 둘을 쓰게 해 주는 MCP 서버와 스킬 2개입니다.

> **English summary.** `vfx` is a dependency-free Node.js CLI for editing effects and decorations in A Dance of Fire and Ice (`.adofai`) levels: inspect events by beat, add/set/move/remove events and macros, batch edits with validation, backups and undo history, draw decoration PNGs from code, analyse the song, and check a level before release. `VfxBridge` is a Unity Mod Manager mod that exposes a local HTTP API (127.0.0.1 + token) to open/reload levels in the game editor, seek the PACL2 timeline, take real in-game screenshots and render video. An MCP server (`editor/mcp/server.mjs`, stdio, no npm packages) exposes the CLI and the mod as tools for AI agents, and two Claude Code skills (`skills/adofai-effects` — a light edition: manual edits, technique recipes and decorations only; `skills/adofai-direct`) describe how to apply effects and how to run a whole-map, step-by-step, human-reviewed workflow (beta). Game files, UMM, PACL2 and JALib are **not** included — install them yourself. Unofficial; not affiliated with 7th Beat Games. Levels made with this tool may need an AI-use disclosure under the 7th Beat Games UGC rules (see below). **AI use: Major** — most of the code and docs were written with an AI coding agent (Claude Code) under human direction and review. License: MIT.

이 프로젝트는 7th Beat Games와 관계가 없는 비공식 도구입니다.

## AI 사용 표시

**Major AI use.** 이 저장소의 코드와 문서는 대부분 AI 코딩 에이전트(Claude Code)가 사람의 지시와 검토 아래 작성했습니다. 설계 방향, 기능 선택, 게임에서의 확인은 사람이 했습니다.

## 들어 있는 것

| 경로 | 내용 |
|---|---|
| `editor/cli/` | `vfx` 명령줄 도구(`cli/vfx.ts`가 입구) |
| `editor/src/core/`, `editor/src/io/` | 레벨 읽기·쓰기, 박·시간 계산, 검증, 매크로, 상태 계산 등 CLI가 쓰는 코어 |
| `editor/src/data/` | 이벤트 필드 사전, PACL2 이벤트 사전(직접 쓴 라벨) |
| `editor/tests/` | 테스트(원본 맵 없이 돌아감) |
| `gen/` | 테스트용 시험 레벨 `out/vfx16/`(직접 만든 레벨·그림·소리)과 그 원본 `storyboard.json` |
| `probe/VfxBridge/` | 게임 연결 UMM 모드(C#). 자세한 것은 [probe/VfxBridge/README.md](probe/VfxBridge/README.md) |
| `editor/mcp/` | MCP 서버 `adofai-vfx`(베타): `vfx_*`·`audio_*`·`pacl2_*` 도구는 CLI를, `game_*` 도구는 VfxBridge 모드를 부름. 긴 안내는 `vfx_help`(`mcp/help/*.md`) |
| `skills/adofai-effects/` | 스킬(베타, **가벼운 판: 수동·기법·장식**): 사람 말을 듣고 그 부분만 고치는 법, 카메라·장식·타일 기법 레시피, 장식 그림 만들기, 장면(사물·이야기) 연출 절차 |
| `skills/adofai-direct/` | 스킬(베타): 맵 전체 연출을 단계별로(복사 → 구간 → 자연어 설계 → 초안 → 합체 → 다듬기), 단계마다 사람 승인 |

## 설치

**CLI**
- Node.js 23.6 이상(TypeScript를 그대로 실행합니다. npm 패키지는 필요 없습니다).
- 곡 분석(`vfx audio`, `chart_profile --with-audio`)에는 ffmpeg가 필요합니다(아래 **ffmpeg**).

```powershell
cd editor
node cli/vfx.ts help
```

`node tools/build.mjs`로 `dist/`를 만들면 `node dist/vfx.mjs`로도 실행할 수 있습니다.

**ffmpeg(선택)** — 곡 분석(`vfx audio`·`audio_analyze`·`chart_profile --with-audio`에서 곡 디코딩), `game_render` 영상, `game_compare_clips` 비교 영상에만 씁니다. 이 기능을 쓰지 않으면 없어도 됩니다.
- Windows: `winget install Gyan.FFmpeg` · `scoop install ffmpeg` · `choco install ffmpeg` 중 하나, 또는 [ffmpeg.org 다운로드 페이지](https://ffmpeg.org/download.html)에서 직접 받기
- macOS: `brew install ffmpeg` · Linux: `sudo apt install ffmpeg`(또는 배포판의 패키지 관리자)
- 설치 뒤 새 터미널에서 `ffmpeg -version`이 나오면 됩니다. 도구는 `VFX_FFMPEG` → PATH → winget·scoop·choco 설치 폴더 → `C:\ffmpeg\bin` 순서로 찾으므로, PATH에 없어도 이 위치면 잡힙니다.
- 다른 곳에 두었으면 환경 변수 `VFX_FFMPEG`에 ffmpeg 실행 파일 경로를 줍니다. `ffprobe`는 ffmpeg와 같은 폴더에 있어야 합니다(위 설치 방법은 모두 함께 깝니다).

**모드(선택)** — 게임 화면 확인이 필요할 때만
- 얼불춤(Steam), Unity Mod Manager, **PACL2**, **JALib**을 각자의 배포처에서 따로 설치합니다. 이 저장소에는 이들의 파일이 없고, 앞으로도 넣지 않습니다.
- 빌드와 설치 방법은 [probe/VfxBridge/README.md](probe/VfxBridge/README.md)에 있습니다.

**MCP 서버(선택, 베타)** — Claude Code 같은 AI 에이전트에서 쓸 때
- 따로 설치할 패키지는 없습니다(Node.js만). 서버는 이 저장소의 CLI를 그대로 부르므로 저장 전 검증·백업·편집 기록이 똑같이 걸립니다.
- 프로젝트 폴더의 `.mcp.json` 예시(경로는 이 저장소를 받은 곳으로 바꾸세요):

```json
{
  "mcpServers": {
    "adofai-vfx": {
      "command": "node",
      "args": ["C:/path/to/adofai-vfx-cli/editor/mcp/server.mjs"],
      "env": {
        "VFX_GAME_DIR": "C:/Program Files (x86)/Steam/steamapps/common/A Dance of Fire and Ice"
      }
    }
  }
}
```

- 환경 변수(모두 선택):
  - `VFX_GAME_DIR`: 게임 폴더. 기본은 Steam 기본 폴더이고, 다른 Steam 라이브러리에 깔았으면 꼭 줍니다(`game_*` 도구가 `Mods/VfxBridge/bridge.json`을 여기서 찾습니다).
  - `VFX_FFMPEG`: ffmpeg 실행 파일 경로(`game_render`·`game_compare_clips`·곡 분석). 없으면 위 **ffmpeg** 순서대로 찾습니다.
- `game_*` 도구는 게임이 켜져 있고 UMM에서 PACL2와 VfxBridge가 켜져 있어야 동작합니다. 나머지 도구는 게임 없이 됩니다. `game_status`의 "선택한 타일"은 VfxBridge 0.2.0 이상에서 나옵니다.
- 도구 설명은 짧게 두고, 절차·좌표·옵션·결과 필드는 `vfx_help`에 주제별로 있습니다(`topic` 없이 부르면 주제 목록).
- 맵 분석 DB(`vfx db`), 룩·강조 생성(`vfx looks`·`vfx accents`), 웹 미리보기는 들어 있지 않습니다. CLI에서 그 명령을 부르면 안내만 하고 끝납니다.
- `node tools/build.mjs`로 `dist/`를 만들어 두면 서버가 빌드본을 쓰고, 고친 뒤 다시 빌드하면 다음 호출부터 새 코드를 씁니다. `dist/`가 없으면 `cli/vfx.ts`를 바로 씁니다.

**스킬(선택, 베타)** — Claude Code
- `skills/adofai-effects`와 `skills/adofai-direct` 폴더를 Claude Code 스킬 폴더에 복사하거나 링크합니다. 프로젝트에만 쓰려면 그 프로젝트의 `.claude/skills/`, 모든 프로젝트에서 쓰려면 `~/.claude/skills/`입니다.

```powershell
# 예: 작업 프로젝트 폴더에서, 저장소를 C:\path\to\adofai-vfx-cli 에 받았을 때(링크라 저장소를 갱신하면 스킬도 갱신됨)
New-Item -ItemType Directory -Force .claude\skills
New-Item -ItemType Junction -Path .claude\skills\adofai-effects -Target C:\path\to\adofai-vfx-cli\skills\adofai-effects
New-Item -ItemType Junction -Path .claude\skills\adofai-direct -Target C:\path\to\adofai-vfx-cli\skills\adofai-direct
```

- 스킬은 위 MCP 서버(`adofai-vfx`)의 도구를 쓴다고 가정합니다. MCP 서버를 먼저 연결하세요.
- 이펙트 스킬은 **가벼운 판**입니다. 사람 말을 듣고 그 부분만 고치는 수동 편집, 기법 레시피, 장식 만들기만 들어 있습니다. 구간 전체에 관행대로 까는 오토이펙트와 남의 맵에서 뽑은 관행 규칙·값 분포는 없습니다.
- 스킬의 기본 방향은 가벼운 필터 + 플랫 디자인·장식 위주, 단계마다 사람 승인, 남의 맵 스타일 따라 하지 않기입니다. 필요하면 고쳐 쓰세요.

## CLI 사용 예

```powershell
cd editor
# 시험용 빈 레벨(일자 트랙 64타일, 150 BPM)
node cli/vfx.ts new ..\work\test\test.adofai --floors 64 --bpm 150
# 무엇이 있나
node cli/vfx.ts summary ..\work\test\test.adofai
node cli/vfx.ts show ..\work\test\test.adofai --beats 0-32
# 박 16에 Flash: 인자는 JSON(파일은 @이름). 먼저 --dry-run 으로 확인, 그다음 저장
Set-Content flash.json '{"duration":1}'
node cli/vfx.ts add ..\work\test\test.adofai --beat 16 Flash '@flash.json' --dry-run
node cli/vfx.ts add ..\work\test\test.adofai --beat 16 Flash '@flash.json'
# 여러 편집을 한 번에(하나라도 실패하면 아무것도 저장하지 않음)
node cli/vfx.ts batch ..\work\test\test.adofai '@ops.json' --dry-run
# 그 순간 화면에 켜져 있는 것, 검증, 렉 원인
node cli/vfx.ts state_at ..\work\test\test.adofai --beat 20
node cli/vfx.ts validate ..\work\test\test.adofai
node cli/vfx.ts lag ..\work\test\test.adofai
# 되돌리기
node cli/vfx.ts history ..\work\test\test.adofai
node cli/vfx.ts undo ..\work\test\test.adofai
```

- 박 0은 타일 1을 치는 순간이고, 레벨 기본 BPM(`settings.bpm`)의 박입니다.
- 처음 쓸 때 원본을 `_vfxedit_backup/`에 남기고, 편집마다 기록을 남깁니다(`vfx history`·`vfx undo`).
- 매크로 목록은 `vfx macros`, 장식 그림 만들기는 `vfx deco_gen help`에서 봅니다.
- 출시 전 검사(순정 플레이 가능 여부, 깜빡임, AI 사용 표시 제안): `node tools/release-check.ts <레벨> --out <레벨 폴더 밖의 폴더>`. 레벨은 읽기만 합니다.
- PACL2 커스텀 이벤트(eventType 33333333~)와 모르는 필드는 지우지 않고 보존합니다.

**지켜 주세요**
- 남의 맵 원본을 고치지 마세요. 맵 폴더를 통째로 복사해서(예: `work/` 아래) 작업하세요. `work/`는 git에서 빠져 있습니다.
- 남의 맵·음악·그림은 이 저장소에 올리지 마세요.

## 모드 기능과 한계 (요약)

- 할 수 있는 것: 편집기에 레벨 열기·다시 불러오기, PACL2 타임라인을 원하는 시각으로 옮기기, 다 그려진 것을 확인한 뒤 진짜 게임 화면 찍기(게임 카메라를 직접 그려 찍으므로 편집기 UI·UMM 창·다른 모드 오버레이가 들어가지 않음), 컷 시트, 구간 영상 렌더(ffmpeg), 타일 0부터 실제 재생하며 찍기.
- 한계:
  - PACL2 타임라인은 행성을 그리지 않습니다. 지나간 타일이 사라지는 범위도 실제와 조금 다릅니다.
  - 파티클처럼 시간에 따라 흐르는 효과는 한 장으로 판단하기 어렵습니다.
  - HallOfMirrors는 켜진 시각(최대 8초 앞)부터 60fps로 쌓아 실제 재생처럼 그립니다. 실제 게임은 주사율·프레임 제한에 따라 번지는 정도가 조금 다릅니다.
  - PACL2가 업데이트되어 내부 이름이 바뀌면 모드가 `pacl2_changed`를 돌려주고 멈춥니다(확인한 판 2.5.501).
  - 모드는 같은 PC(127.0.0.1)에서 토큰을 가진 프로그램만 받습니다.
  - 모드를 부르는 방법은 MCP 서버의 `game_*` 도구(베타)나 HTTP API 직접 호출입니다.
- 게임이 업데이트되면 `node tools/events-info.mjs`(게임의 이벤트 정의를 `work/game-events/`에 저장) → `node tools/events-diff.mjs`(이 저장소의 사전과 비교)로 새 이벤트·필드를 확인할 수 있습니다. 모드 0.2.0 이상이 필요합니다.
- 모드는 게임을 불안정하게 만들 수 있습니다. 게임이 업데이트되면 UMM과 모드를 지우고 호환되는 판을 다시 설치하세요.

## 검증 범위

단위 테스트는 모두 통과하지만, **게임 화면으로 충분히 확인한 것은 일부**입니다.

- **실제 맵 작업에서 써 본 것:** 장식·플랫 연출(장식 그림 만들기, 장식 이동, 물결·갈라지기), 트랙 색, 구간 나누기, 초안 합치기, 단계 스냅숏.
- **일자 시험맵에서 게임 화면으로 확인한 것:** 필터(SetFilter)·Bloom을 켜고 구간 끝에서 끄기, 박마다 줌 펄스·짧은 필터·Flash·ScreenTile, 카메라 매크로(줌 펀치, 탄력 기울기: 끝나면 원래 줌·각도로 돌아옴), HallOfMirrors(편집기 캡처에서 실제 재생처럼 누적, 60fps 기준).
- **실전 검증이 부족한 것:** 실제 곡 맵에서 필터 조합이 보기 좋은지, 흔들림(ShakeScreen: 게임 미리보기 화면에 그려지지 않아 확인 못 함), 타일 기준 카메라.
  - 써 보고 결과를 알려 주시면 큰 도움이 됩니다.
- **알려진 점:** 센 Bloom(세기가 높고 threshold가 낮은 것)은 앞뒤 구간 색으로 칠한 타일까지 하얗게 날릴 수 있습니다. 구간마다 트랙 색을 바꿨다면 Bloom을 약하게 하거나 게임 화면으로 확인하세요.

## 기여·문제 알리기

써 보고 이상하면 [Issues](../../issues)로 알려 주세요.
- **어떤 레벨, 어떤 박, 어떤 명령(인자까지)** 이었는지 적어 주세요. 스크린샷이나 영상이 있으면 더 좋습니다.
- 남의 맵 파일은 올리지 말고, 가능하면 `vfx new`로 만든 시험 레벨로 재현해 주세요.
- 버그 템플릿: `.github/ISSUE_TEMPLATE/bug.md`.

## 이 도구로 만든 맵을 올릴 때

- 7th Beat Games의 UGC 규칙([ugc-rules](https://7thbeat.notion.site/ugc-rules))은 생성형 AI를 쓴 경우 설명란에 쓴 정도와 쓴 곳을 밝히라고 합니다(No AI / Minor AI use / Major AI use).
  - 이 도구의 매크로와 장식 그림 생성은 사람이 고른 값을 코드로 펼치는 것이라 그 자체로 생성형 AI는 아닙니다.
  - 하지만 AI 에이전트가 이 도구로 연출을 만들었다면 AI 사용 표시가 필요할 수 있습니다. 규칙 원문을 확인하고 판단하세요.
  - `tools/release-check.ts` 결과에 AI 사용 표시 제안이 들어 있습니다.
- PACL2 전용 이벤트를 쓴 레벨은 순정 게임에서 플레이할 수 없어서 Workshop에서 숨겨질 수 있습니다.
- 깜빡임이 많은 연출에는 광과민성 경고를 켜 주세요.

## 테스트

```powershell
cd editor
node tools/test-all.mjs
```

`tests/`의 테스트와 MCP 서버 시험(`mcp/test-*.mjs`, 게임 없이 도는 도구만)을 차례로 다 돌리고, 실패한 것만 출력을 보여 줍니다. 몇 분 걸립니다. 이름 일부를 주면 그것만 돌립니다(예: `node tools/test-all.mjs merge`). 빠르게 핵심만 보려면 `npm run test:quick`입니다.

곡 분석 테스트 일부는 ffmpeg가 있어야 돕니다. 테스트는 `work/` 아래 임시 폴더를 만들고 끝나면 지웁니다.

## 라이선스

[MIT](LICENSE). 게임, Unity Mod Manager, PACL2, JALib는 이 저장소에 들어 있지 않으며 각자의 라이선스·이용 조건을 따릅니다.
