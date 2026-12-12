# adofai-vfx (beta)

> ⚠️ **베타(0.1.0-beta.1)입니다.** 기능과 명령 인자가 예고 없이 바뀔 수 있고, 게임·PACL2 업데이트로 모드가 동작하지 않을 수 있습니다. 작업할 레벨은 꼭 복사본으로 쓰세요. 문제는 Issues로 알려 주세요. / **Beta** — commands and options may change without notice; always work on a copy of your level.

얼불춤(A Dance of Fire and Ice) `.adofai` 레벨의 이펙트·장식을 명령줄에서 고치는 도구 `vfx`와, 실행 중인 게임 편집기·PACL2 타임라인에 붙는 UMM 모드 `VfxBridge`입니다.

> **English summary.** `vfx` is a dependency-free Node.js CLI for editing effects and decorations in A Dance of Fire and Ice (`.adofai`) levels: inspect events by beat, add/set/move/remove events and macros, batch edits with validation, backups and undo history, draw decoration PNGs from code, analyse the song, and check a level before release. `VfxBridge` is a Unity Mod Manager mod that exposes a local HTTP API (127.0.0.1 + token) to open/reload levels in the game editor, seek the PACL2 timeline, take real in-game screenshots and render video. Game files, UMM, PACL2 and JALib are **not** included — install them yourself. Unofficial; not affiliated with 7th Beat Games. Levels made with this tool may need an AI-use disclosure under the 7th Beat Games UGC rules (see below). **AI use: Major** — most of the code and docs were written with an AI coding agent (Claude Code) under human direction and review. License: MIT.

이 프로젝트는 7th Beat Games와 관계가 없는 비공식 도구입니다.

## AI 사용 표시

**Major AI use.** 이 저장소의 코드와 문서는 대부분 AI 코딩 에이전트(Claude Code)가 사람의 지시와 검토 아래 작성했습니다. 설계 방향, 기능 선택, 게임에서의 확인은 사람이 했습니다.

## 들어 있는 것

| 경로 | 내용 |
|---|---|
| `editor/cli/` | `vfx` 명령줄 도구(`cli/vfx.ts`가 입구) |
| `editor/src/core/`, `editor/src/io/` | 레벨 읽기·쓰기, 박·시간 계산, 검증, 매크로, 상태 계산 등 CLI가 쓰는 코어 |
| `editor/src/data/` | 이벤트 필드 사전, PACL2 이벤트 사전, 룩·강도·강조 도구가 쓰는 **집계 통계**(맵 이름·제작자·원문 없음) |
| `editor/tests/` | 테스트(원본 맵 없이 돌아감) |
| `gen/` | 테스트용 시험 레벨 `out/vfx16/`(직접 만든 레벨·그림·소리)과 그 원본 `storyboard.json` |
| `probe/VfxBridge/` | 게임 연결 UMM 모드(C#). 자세한 것은 [probe/VfxBridge/README.md](probe/VfxBridge/README.md) |

## 설치

**CLI**
- Node.js 23.6 이상(TypeScript를 그대로 실행합니다. npm 패키지는 필요 없습니다).
- 곡 분석(`vfx audio`, `chart_profile --with-audio`)을 쓰려면 ffmpeg가 PATH에 있어야 합니다.

```powershell
cd editor
node cli/vfx.ts help
```

`node tools/build.mjs`로 `dist/`를 만들면 `node dist/vfx.mjs`로도 실행할 수 있습니다.

**모드(선택)** — 게임 화면 확인이 필요할 때만
- 얼불춤(Steam), Unity Mod Manager, **PACL2**, **JALib**을 각자의 배포처에서 따로 설치합니다. 이 저장소에는 이들의 파일이 없고, 앞으로도 넣지 않습니다.
- 빌드와 설치 방법은 [probe/VfxBridge/README.md](probe/VfxBridge/README.md)에 있습니다.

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
- 매크로 목록은 `vfx macros`, 장식 그림 만들기는 `vfx deco_gen help`, 룩 후보는 `vfx looks help`, 강조 층은 `vfx accents help`에서 봅니다.
- 출시 전 검사(순정 플레이 가능 여부, 깜빡임, AI 사용 표시 제안): `node tools/release-check.ts <레벨> --out <레벨 폴더 밖의 폴더>`. 레벨은 읽기만 합니다.
- PACL2 커스텀 이벤트(eventType 33333333~)와 모르는 필드는 지우지 않고 보존합니다.

**지켜 주세요**
- 남의 맵 원본을 고치지 마세요. 맵 폴더를 통째로 복사해서(예: `work/` 아래) 작업하세요. `work/`는 git에서 빠져 있습니다.
- 남의 맵·음악·그림은 이 저장소에 올리지 마세요.

## 모드 기능과 한계 (요약)

- 할 수 있는 것: 편집기에 레벨 열기·다시 불러오기, PACL2 타임라인을 원하는 시각으로 옮기기, 다 그려진 것을 확인한 뒤 진짜 게임 화면 찍기, 컷 시트, 구간 영상 렌더(ffmpeg), 타일 0부터 실제 재생하며 찍기.
- 한계:
  - PACL2 타임라인은 행성을 그리지 않습니다. 지나간 타일이 사라지는 범위도 실제와 조금 다릅니다.
  - 파티클처럼 시간에 따라 흐르는 효과는 한 장으로 판단하기 어렵습니다.
  - PACL2가 업데이트되어 내부 이름이 바뀌면 모드가 `pacl2_changed`를 돌려주고 멈춥니다(확인한 판 2.5.501).
  - 모드는 같은 PC(127.0.0.1)에서 토큰을 가진 프로그램만 받습니다.
  - 이 공개판에는 모드를 감싸는 클라이언트(MCP 서버 등)가 없습니다. HTTP API를 직접 부릅니다.
- 모드는 게임을 불안정하게 만들 수 있습니다. 게임이 업데이트되면 UMM과 모드를 지우고 호환되는 판을 다시 설치하세요.

## 이 도구로 만든 맵을 올릴 때

- 7th Beat Games의 UGC 규칙([ugc-rules](https://7thbeat.notion.site/ugc-rules))은 생성형 AI를 쓴 경우 설명란에 쓴 정도와 쓴 곳을 밝히라고 합니다(No AI / Minor AI use / Major AI use).
  - 이 도구의 매크로·룩·장식 생성은 사람이 고른 값을 코드로 펼치는 것이라 그 자체로 생성형 AI는 아닙니다.
  - 하지만 AI 에이전트가 이 도구로 연출을 만들었다면 AI 사용 표시가 필요할 수 있습니다. 규칙 원문을 확인하고 판단하세요.
  - `tools/release-check.ts` 결과에 AI 사용 표시 제안이 들어 있습니다.
- PACL2 전용 이벤트를 쓴 레벨은 순정 게임에서 플레이할 수 없어서 Workshop에서 숨겨질 수 있습니다.
- 깜빡임이 많은 연출에는 광과민성 경고를 켜 주세요.

## 테스트

```powershell
cd editor
node tests/cli.test.ts
node tests/roundtrip.test.ts ..\gen\out\vfx16\level.adofai
node tests/batch.test.ts
```

다른 테스트도 `node tests/<이름>.test.ts`로 하나씩 돌립니다. 곡 분석 테스트 일부는 ffmpeg가 있어야 돕니다. 테스트는 `work/` 아래 임시 폴더를 만들고 끝나면 지웁니다.

## 라이선스

[MIT](LICENSE). 게임, Unity Mod Manager, PACL2, JALib는 이 저장소에 들어 있지 않으며 각자의 라이선스·이용 조건을 따릅니다.
