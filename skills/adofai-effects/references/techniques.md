**연출 기법 문서: 읽기 전에**
1. **원문은 한 사람의 메모다.** "사람 정의"는 한 사람이 경험으로 적은 것이라 부정확하거나 취향이 섞여 있을 수 있다.
2. **함께 작업하는 사람의 취향이 원문보다 우선한다.**
3. **원문은 고치지 않는다.** 원문은 `techniques.original.md`(읽기 전용)이고, 고치고 보태는 판은 `techniques.md`와 `techniques/` 분야 파일이다.
4. **에이전트는 제안만 하고 사람이 승인한다.** 기법을 더하거나 고칠 때는 아래 "제안" 칸에 먼저 적고, 승인받은 것만 분야 파일에 옮긴다.
5. **기본값은 출발점이다.** 매크로 기본값에서 시작해 게임 화면을 보고 조정한다. 사람의 취향과 다르게 했으면 이유를 한 줄 남긴다.

# 연출 기법 색인

AI는 이 색인만 먼저 읽고, 필요한 분야 파일 하나만 연다.

## 공통 규칙

**사람 정의(원문 /공통)**
> bpm은 2n배로 낮춰서 150~300 bpm 사이 기준으로 얼불춤 180도를 한박이라 한다

- **정규화 박**: 그 순간 실제 BPM(타일 BPM, SetSpeed 반영)을 2로 거듭 나누거나 곱해 **[150, 300)** 에 넣은 값이 정규화 BPM이다. 1 정규화 박 = 정규화 BPM에서 180°(직선) 타일 하나의 시간 = **60 / 정규화BPM 초**.
- **경계**: 반열린 구간 [150, 300) 하나로 정한다. 300 → 150, 150 → 150, 299.9 → 299.9.
- **예**: 540 → 270(0.5박 ≈ 0.111초), 120 → 240, 600 → 150, 200 → 200(그대로).
- **어디에 쓰나**: 기법 문서와 기법 매크로(letterbox·zoomPunch·tiltBounce·shakeShort·deco3dPull·particleBurst·cameraTileFollow, 플랫 bgSplit·waveLayers·shapePop·lineSplit·flatWipe)의 길이·간격 인자("진동 0.5박", "기울기 2박" 등)는 모두 정규화 박이다. 매크로가 정규화 박 → 초 → 그 타일 BPM의 박(duration·angleOffset)으로 바꿔 넣는다. angleOffset이 SetSpeed 뒤 타일로 넘어가면 실제로 떨어지는 타일의 BPM으로 정규화한다.
- **바뀌지 않는 것**: 넣는 위치(beat)는 레벨 기본 BPM의 박이고 박 0 = 타일 1이다. 레벨 기본 BPM·박 0 정의는 그대로이고, 정규화는 길이 계산에만 쓴다. 횟수(count)·타일 수(every 타일)·초 상한(maxSec)·트랙 설정(beatsAhead·beatsBehind)도 정규화하지 않는다.
- **타일 박·일반 매크로**: 기법 매크로에 `beatUnit:"tile"`을 주면 그 타일 BPM의 박으로 읽는다. 일반 매크로(md·cam·shake·kick·zoomPulse·flashPulse·stagger 등 16개)는 기본이 타일 박이고 `beatUnit:"norm"`을 주면 정규화 박이다. ms·위치 기반 매크로(glitchBurst·blip·zoomPump 등)는 `beatUnit:"norm"`을 거절한다.
- 계산: `editor/src/core/normbeat.ts`(normBpm·normBeatSec·normToFieldK).
- 플랫·장식 기법은 값을 고정하지 않는다. 사용자 말을 인자로 바꿔 매번 맞추고, 마음에 든 결과는 이름 붙인 프리셋으로 남긴다.

## 기법 목록

상태: **레시피 있음** = 매크로·op 예가 있음 / **가이드** = 재료 매크로만 있고 레시피로 고정하지 않음 / **미확인** = 근거 부족. 수치는 매크로 기본값(출발점)이고 사용자 말이 먼저다.

| 기법 | 별칭(사용자가 부를 만한 말) | 한 줄 설명 | 파일 | 매크로 | 상태 |
|---|---|---|---|---|---|
| 레터박스 | 시네마 바, 검은 띠, 화면 좁히기, 와이드 | 검은 긴 장식 두 개로 화면 위아래(좌우)를 가렸다 열기 | [deco.md](techniques/deco.md#레터박스) | `letterbox` | 레시피 있음 |
| 3D 끌어오기 | 3D, 다가오기, z축, 원근, 멀리서 날아옴 | 작은 장식을 커지게 하며 끌어와 깊이감 | [deco.md](techniques/deco.md#3d-끌어오기) | `deco3dPull` | 레시피 있음(경향 수준) |
| 파티클 | 입자, 반짝이, 가루, 뿌리기 | 작은 입자를 흩뿌림. 배경과 비슷한 색은 어울리고, 반대색은 눈길을 끈다 | [deco.md](techniques/deco.md#파티클) | `particleBurst` | 레시피 있음 |
| 플랫 디자인 | 단색 도형, 심플 장식, 화사하게, 플랫 | 화사한 단색 도형 + 단순한 모션. **기본 방향**(가벼운 필터 + 플랫·장식 먼저 제안) | [deco.md](techniques/deco.md#플랫-디자인) | (아래 세 매크로 + deco-gen + `md`·`stagger`) | 레시피 있음(기본값 게임 화면 미확인) |
| 배경 갈라지기 | 화면 갈라지기, 배경 쪼개기, 단색 배경 갈라짐, 부채꼴 갈라짐, 사선 갈라짐 | 조각(radial·띠·"/" 사선 slash·깨진 유리)이 갈라져 밀려나며 새 배경이 드러남(`in` = 모여 한 장). 사용자 말 → 인자 표대로 맞춤, `preset:"slash"` = 틈 먼저 → 느리다 빠르게 양옆으로 | [deco.md](techniques/deco.md#배경-갈라지기-bgsplit) | `bgSplit` | 고정 기본값 없음(말대로 조정, 프리셋 참고) |
| 물결 층 | 물결, 코사인 층, 파도 층, 물결 흐르기 | 코사인 물결 띠 여러 층이 층마다 다른 속도로 흐름(올라옴·출렁·내려감). 사용자 말 → 인자 표대로 맞춤, `preset:"depth"` + `waveband --preset depth` = 입체 3층이 뒤층부터 올라옴 | [deco.md](techniques/deco.md#물결-층-wavelayers) | `waveLayers` | 고정 기본값 없음(말대로 조정, 프리셋 참고) |
| 단색 와이프 | 와이프, 화면 쓸기, 면 전환, 밀어내기 전환 | 단색 면 하나가 한 방향으로 덮고 지나가며 배경색 바꿈 | [deco.md](techniques/deco.md#단색-와이프-flatwipe) | `flatWipe` | 레시피 있음(기본값 게임 화면 미확인) |
| 모션 그래픽 | 모그, 장식 애니, 도형 연출 | 여러 장식을 짧게 몰아 움직이는 창작 연출 | [deco.md](techniques/deco.md#모션-그래픽) | (`stagger`·`grid`·`ring`·`spinSteps` + 아래 두 매크로) | 가이드 |
| 도형 팝 | 팝, 튀어나오기, 뿅, 도형 등장 | 도형들이 점에서 튀어나와 목표 크기로(차례·가운데부터·랜덤) | [deco.md](techniques/deco.md#도형-팝-shapepop) | `shapePop` | 레시피 있음(기본값 게임 화면 미확인) |
| 선 가르기 | 선 긋고 가르기, 칼선, 베기, 화면 가르기 | 선이 그려진 뒤 그 선을 따라 화면이 두 쪽으로 벌어짐 | [deco.md](techniques/deco.md#선-긋고-가르기-linesplit) | `lineSplit` | 레시피 있음(기본값 게임 화면 미확인) |
| 캐릭터 | 캐릭터 장식, 마스코트, 팔 흔들기, 눈 깜빡임 | 사용자가 준비한 캐릭터 에셋이 있을 때만: 부위별 장식(머리·몸·팔·눈·입)을 따로 움직임(에셋 없으면 제안·생성 안 함) | [deco.md](techniques/deco.md#캐릭터) | (`md`·`imageSwap`) | 사용자 에셋 있을 때만, 근거는 미확인 |
| 기본 타일 세팅 | 타일 서서히 생성, 트랙 페이드, 타일 미리 보이기 | 타일이 8박 전에 서서히 생기고 지나면 바로 서서히 사라짐 | [tile.md](techniques/tile.md#기본-타일-세팅) | `trackDefault` | 레시피 있음(원문 기본값) |
| 왼손 표시 | 엇박 색, 손 배분 표시, 반대손 색 | 빠르고 손이 꼬이는 구간에서 엇박 타일만 다른 색. 승인받고만 넣는다 | [tile.md](techniques/tile.md#왼손-표시) | `offhandMark` | 레시피 있음(소수, 승인 필수) |
| 특수색 | 타일 텍스처, 타일 그림, 트랙 이미지 | 타일 표면에 그림(png/jpg)을 입힘. 그림이 있어야 한다 | [tile.md](techniques/tile.md#특수색) | (`raw` ColorTrack) | 레시피 있음(그림 필요, 인터뷰) |
| 빨려들어갔다 올라오기 | 줌 펀치, 튕김 줌, 빨려들기, 쑥 들어갔다 튕기기 | 가속하며 확대·낙하했다가 튕기며 복귀 | [camera.md](techniques/camera.md#빨려들어갔다-올라오기) | `zoomPunch` | 레시피 있음(스타일 기법) |
| 기울기 | 탄력 기울기, 카메라 틸트, 갸웃 | 카메라를 살짝 기울였다 탄력 있게 바로 섬 | [camera.md](techniques/camera.md#기울기) | `tiltBounce` | 레시피 있음 |
| 진동 | 짧은 진동, 흔들기, 셰이크, 화면 떨림 | 짧은 ShakeScreen으로 속도감 | [camera.md](techniques/camera.md#진동) | `shakeShort` | 레시피 있음 |
| 타일 기준 | 타일 기준 카메라, 타일 따라가기, 트랙 시점 | 낮은 분위기에서 공 대신 타일을 천천히 따라감 | [camera.md](techniques/camera.md#타일-기준) | `cameraTileFollow` | 레시피 있음(맵 단위 경향) |

- 매크로 인자와 기본값 출처는 `vfx_macros <이름>`으로 본다(설명 끝 "기본값 출처"). 기본값은 `editor/src/core/macros.ts`의 `TECH_DEFAULTS` 한 곳에 있다. 플랫 매크로는 `flatbasics.ts`(`FLAT_DEFAULTS`: shapePop·lineSplit·flatWipe)·`flatmotion.ts`(`flatMotionDefaults`: bgSplit·waveLayers)에 있다.
- **기본 방향**: 가벼운 필터 + 플랫 디자인·장식이다. 장식·플랫 기법을 먼저 제안하고, 센 필터 조합은 사용자가 원할 때만 넣는다.
- **박 = 정규화 박**: 이 문서와 분야 파일의 박 길이는 모두 정규화 박이다([공통 규칙](#공통-규칙)).
- 특정 제작자·특정 맵을 재현하지 않는다. 예시 화면은 직접 만든 시험 장면으로만 만든다.

## 제안 (에이전트 제안, 승인 전)

사용자가 인터뷰·다듬기 중에 기법 취향을 말하면 여기에 적고, 승인받은 뒤 분야 파일에 옮긴다. 형식: `날짜 · 기법 · 제안 · 근거(사용자 말 / 원문 / 시험 장면) · 상태(대기/승인/거절)`. 처음부터 들어 있는 제안은 날짜를 비워 둔다.

- — · 파티클 · 게임 `AddParticle` 장식을 쓰는 매크로를 새로 만든다 · 원문 · 대기
- — · 플랫 디자인·모션 그래픽 · bgSplit·waveLayers·flatWipe·shapePop·lineSplit 기본값([deco.md](techniques/deco.md#플랫-디자인) 표). bgSplit·waveLayers는 중립 기본 + 프리셋(bgSplit `slash`·waveLayers `depth`·waveband `--preset depth`)이고 사용자 말 → 인자 표로 맞춘다 · 원문 + 시험 장면 · 대기(게임 화면 확인 뒤)
- — · 3D 끌어오기 · "3D" 요청이면 parallax 값이 다른 겹 장식도 함께 제안한다 · 원문 · 대기
