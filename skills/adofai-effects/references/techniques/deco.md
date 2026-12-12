# 장식 기법 (/vfx, 장식)

[색인](../techniques.md)의 머리말(사용자 미감 > 원문, 제안 → 승인)을 따른다. "사람 정의"는 `techniques.original.md`에서 그대로 옮긴 것이고 고치지 않는다.
기본값은 매크로 출발값이다. 게임 화면을 보고 조정한다. 곡 구간은 추정값이다.
장식 만들기(도형·팔레트·선)는 [decorations.md](../decorations.md), 크기·Camera 좌표 규칙은 MCP 안내(`size` = 화면 %, Camera positionOffset 1.5배)를 따른다.

**박 단위:** 이 파일의 박 길이는 모두 **정규화 박**이다([색인 공통 규칙](../techniques.md#공통-규칙)). 1 정규화 박 = 60/정규화BPM 초(0.2~0.4초), 예 BPM 270(=540 곡)에서 0.222초.

목차: [레터박스](#레터박스) · [3D 끌어오기](#3d-끌어오기) · [파티클](#파티클) · [플랫 디자인](#플랫-디자인)(배경 갈라지기·물결 층·단색 와이프) · [모션 그래픽](#모션-그래픽)(도형 팝·선 가르기) · [캐릭터](#캐릭터)

---

## 레터박스

**사람 정의(원문)**
> 가로 혹은 세로 등의 긴 장식으로 화면을 좁힘 주로 검은색
> 모션이 들어간 래터박스 등으로 넓힐수 있다

**언제 쓰나**
- 주로 drop 구간에 쓴다. **구간 경계 직후 0~4박**에 넣는다. 드롭 첫 박에 딱 맞추지 않아도 된다.
- 영화 같은 장면, 분위기 전환, 드롭에서 "화면을 좁혀 집중"할 때 쓴다.

**이벤트 패턴**
- 카메라에 붙은(Camera·CameraAspect, 또는 parallax ≥ 99) 어두운 장식이 화면 위아래(또는 좌우)를 가린다. 흔한 꼴은 셋이다.
  - 프레임 한 장 + scale 여닫기.
  - 화면 전체 검은 장식 + Mask 띠.
  - 띠 2개를 밀어 넣기.
- 우리 매크로는 띠 2개 꼴이다. 화면 결과는 같다.

**레시피**
1. 막대를 넣는다. `node tools/letterbox-bars.ts <레벨> [--axis h|v --tag lb --color 000000]`를 돌리면 레벨 폴더에 흰 PNG를 쓰고 deco 추가 op 2개를 출력한다. 그 op를 `vfx_batch`로 넣는다.
2. `letterbox`를 넣는다.
   - 인자: `tag`, `axis`(h|v), `thickness`(한쪽이 가리는 화면 %), `color`, `mode`(in|out|narrow|pulse), `beats`, `ease`, `from`, `hold`.
   ```json
   {"op":"add","beat":<경계+2>,"what":"letterbox","params":{"mode":"in"}}
   {"op":"add","beat":<구간 끝>,"what":"letterbox","params":{"mode":"out","beats":2}}
   ```
   - 넓히기·좁히기는 `mode:"narrow"`에 `thickness`를 준다. 순간 조였다 풀기는 `mode:"pulse"`다.

**기본값과 범위**

| 인자 | 기본값 | 근거 |
|---|---|---|
| color | `000000` | 원문 "주로 검은색" |
| thickness | 15 | 기본값(화면 보고 조정). 시네마(2.35:1) 느낌은 12 |
| beats | 2 정규화 박 | BPM 270에서 0.444초, 200에서 0.6초. 즉시 여닫으려면 `beats:0`도 된다. pulse의 hold도 정규화 박 |
| ease | OutCirc | 기본값. OutCubic·Linear도 된다 |

**하지 말 것**
- `vfx_chart_profile`에서 화면 밖(off·edge) 누름이 있거나 트랙이 위아래로 크게 움직이는 구간에서는 두껍게 가리지 않는다. 그 구간은 15% 이하로 두거나 빼고, 알린다(가독성).
- 막대를 넣지 않고 매크로만 넣으면 경고가 난다. 막대를 먼저 넣는다.

**확인 방법**
- `vfx_state_at`(들어온 뒤 박)으로 lb_a·lb_b가 보이는지 먼저 본다.
- `game_strip`으로 들어오는 박부터 beats박 뒤까지 본다. `game_capture`로 다 들어온 박을 찍는다. 화면 위아래 띠 두께가 thickness%인지 확인한다.

**제안**: (없음)

---

## 3D 끌어오기

**사람 정의(원문)**
> 필터를 말하는게 아니라 장식으로 3d 느낌을 구현하는것, 멀리서 장식을 끌어와서 z축 이동을 구현한다든지

**언제 쓰나**
- drop·intro에 쓴다. 구간 경계에 꼭 맞출 필요는 없다.
- 반대로 멀어지게(작아지게) 할 수도 있다.
- 넓은 뜻의 3D로는, 같은 이미지에 parallax 값을 3개 이상 다르게 준 겹 장식도 흔히 쓴다.

**이벤트 패턴**
- 화면 15% 이하로 시작한 장식이 0.5박 이상에 걸쳐 3배 이상 커진다. 위치나 불투명도가 함께 바뀐다.

**레시피**
- 인자: `deco3dPull` — `tag`(필수), `from`·`to`(화면 가로 %), `fromOffset`·`toOffset`(Camera 화면 좌표, 1.5배 보정), `spin`, `fade`, `fromDepth`·`toDepth`, `beats`, `ease`.
```json
{"op":"add","beat":<박>,"what":"deco3dPull","params":{"tag":"z0","fromOffset":[0,2]}}
```
- "3D" 요청이면 parallax 겹 장식도 함께 제안할 만하다([색인 제안 칸](../techniques.md#제안-에이전트-제안-승인-전)).

**기본값과 범위**

| 인자 | 기본값 | 근거 |
|---|---|---|
| from | 7 | 기본값(화면 가로 %) |
| to | 30 | 임시, 사용자 미감에 맞춰 조정 |
| beats | 4 정규화 박 | BPM 270에서 0.889초, 200에서 1.2초 |
| ease | InExpo | OutCubic·InCirc도 된다. 원근은 가까울수록 빨라져 In 계열이 자연스럽다 |
| fade | true | 커지면서 불투명도도 함께 바꾼다 |

**하지 말 것**
- 커진 장식이 트랙과 공을 가리지 않게 한다. 연타 구간에서 to를 크게 하면 시야를 가린다. 그때는 `toDepth`로 트랙 뒤에 두거나 to를 줄인다.

**확인 방법**
- `game_strip`으로 시작 박부터 beats박 끝까지 4~6장 찍어 크기가 자연스럽게 커지는지 본다.

**제안**: (없음)

---

## 파티클

**사람 정의(원문)**
> 조그마한 파티클 뿌린다, 배경이랑 비슷한 색이면 잘어울리고 반대나 강조되는 색이면 눈길을 끈다

**언제 쓰나**
- 게임 파티클(AddParticle 장식)과 장식으로 직접 뿌린 파티클 두 가지가 있다. 이 매크로는 장식으로 직접 뿌린다.
- drop·buildup에 쓴다. 구간 경계에 꼭 맞출 필요는 없다.
- 색: 원문대로 간다. 어울리게 할 때는 배경과 비슷한 색, 눈길을 끌 때(드롭·강조)는 반대색이나 강조색을 쓴다.

**이벤트 패턴**
- 같은 이미지의 작은 장식(화면 10% 이하) 6개 이상이 흩어지며 움직인다. 크기는 화면 6% 안팎이다.

**레시피**
1. 입자 이미지는 deco-gen의 sparkle·glow·star 등으로 만든다([decorations.md](../decorations.md)).
2. 같은 이미지로 태그 p0~p9(약 10개)를 `visible:false`로 넣는다.
3. `particleBurst`를 넣는다.
   - 인자: `tags`(필수), `center`, `spread`, `seed`, `colorMode`(similar|accent), `bg`, `color`, `u`/`size`, `spin`, `fade`, `beats`, `ease`.
   ```json
   {"op":"add","beat":<박>,"what":"particleBurst","params":{"tags":["p0","p1","p2","p3","p4","p5","p6","p7","p8","p9"],"colorMode":"similar"}}
   ```

**기본값과 범위**

| 인자 | 기본값 | 근거 |
|---|---|---|
| 개수(tags) | 약 10개 | 기본값(화면 보고 조정) |
| beats | 2 정규화 박 | BPM 270에서 0.444초 |
| ease | OutCirc | 기본값. OutCubic·OutElastic도 된다 |
| colorMode | similar | 원문("비슷하면 어울림"). 강조 구간에서 accent를 쓸지는 인터뷰에서 묻는다 |
| spread | 6 | 임시 |

**하지 말 것**
- accent 색 입자를 박마다 크게 터뜨려 깜빡임처럼 보이게 하지 않는다. 깜빡임은 1초 3회 이하.
- 연타·화면 밖 구간에서 트랙 위를 덮지 않는다.

**확인 방법**
- 파티클은 시간에 따라 변하므로 사진 한 장으로 판단하지 않는다. `game_strip`(시작~beats박)이나 `game_render`로 본다.

**제안**: (없음)

---

## 플랫 디자인

**사람 정의(원문)**
> 주로 심플하고 화사한 색상에 예쁘고 단순? 복잡한 장식들을 쓴다
> 모션 추가시 심플하고 이쁨
> 플랫 느낌으로 단색 배경이 중앙에서 여러장 갈라지고 뭐, 물결모양(코사인) 층 쌓고 그런거

**프로젝트 주력**: 이 프로젝트의 기본 연출은 **가벼운 필터 + 플랫 디자인·장식**이다. 수동 작업·인터뷰 모두 장식·플랫 연출을 먼저 제안하고, 센 필터 조합(필터 2~3개·HallOfMirrors·글리치 연속)은 사용자가 원할 때만 넣는다. 길게 켜 둘 필터는 없거나 가벼운 것 하나(Bloom 약하게, HallOfMirrors 없음)로 둔다.

**언제 쓰나**
- 화사한 단색 장식(채도·명도 높은 색)이 이징 있는 움직임을 한다. drop·verse에 어울린다.
- 아래 매크로는 원문(사용자 말)에서 나온 레시피다.
- 구간 경계(드롭 진입·전환)에 배경 갈라지기·와이프, 몸통에 물결 층을 깐다.

**이벤트 패턴**
- 원색에 가까운 단색 도형이 OutCirc·OutBack으로 몇 박(기본 4박 안팎) 움직인다.
- 화면을 덮는 단색 면이 갈라지거나 한 방향으로 밀려나며 배경색이 바뀐다(CustomBackground).

**레시피** — 재료는 `vfx_deco_gen`([decorations.md §8](../decorations.md)), 움직임은 매크로. 재료 장식은 `visible:false` 로 넣어 두면 매크로가 켠다.

**값은 고정하지 않는다 (원문 "너무 딱 정하진 말고 유동적으로 말한대로")**: 매크로 기본값은 무난한 중립값이고, 사용자 말을 아래 표대로 인자로 바꿔 매번 맞춘다. 마음에 든 결과는 이름 붙인 프리셋으로 남긴다(지금 `bgSplit preset:"slash"` · `waveLayers preset:"depth"` · `waveband --preset depth` = 초안 D). 프리셋은 출발점일 뿐이고 함께 준 인자가 언제나 우선한다.
- **표에 없는 말**은 가장 가까운 인자로 해석해 바꾸고, 바꾼 인자와 값을 사용자에게 짧게 알린다(예: "물결 여유롭게 → pace 8→12").
- **기본 배경 끄기**: 배경 이미지가 없는 레벨에서 settings.showDefaultBGIfNoImage 가 켜져 있으면 bgSplit·waveLayers 가 경고한다. 같은 batch 에 `{"op":"settings","set":{"showDefaultBGIfNoImage":false}}`(작업 복사본에만). 매크로는 이벤트만 만들어 settings 를 직접 못 바꾼다.
- **BPM 이 바뀌는 곳**: 이벤트 길이는 그 이벤트가 놓인 타일 BPM 으로 계산된다. 갈라짐은 경계 타일에 `show:false` 로 넣고, 조각 보이기는 앞 박에 MoveDecorations(visible) 로 따로 넣는다(초안 D 1차에서 너무 빨리 끝난 원인).
- **D 의 흐름(참고)**: 드롭 4박 전 조각 보이기 → 드롭에 `bgSplit preset:"slash"`(틈 먼저 벌어짐 → 멈춤 → 처음 느리고 뒤에 빠르게 양옆으로, 가운데 띠부터, 약 2.9 박) → 갈라짐 끝에 `waveLayers preset:"depth"`(입체 물결 3층이 뒤층부터 올라옴: 먼 것이 먼저 깔리고 가까운 것이 앞을 가리며 들어와야 겹침 순서가 곧 거리로 읽힌다).

### 배경 갈라지기 (bgSplit)
단색 배경처럼 깔린 조각들이 중앙에서 여러 장으로 갈라져 밀려난다(원문 "단색 배경이 중앙에서 여러장 갈라지고", "중앙에서 / 느낌으로 3~5장 정도가 벌어지면서 양옆으로 사라지고").
1. 조각: `vfx deco_gen split $L --mode <radial|stripes-h|stripes-v|diagonal|slash|shards> --count N --base <색> --add` (태그 `deco_split_<mode>`). slash = "/" 사선 띠(기본 4장, `--angle` 띠 기울기 기본 68°): 가운데 기준 왼쪽 띠는 왼쪽 아래, 오른쪽 띠는 오른쪽 위로, `outwardCam` = distance 1 에 화면 밖까지 × (1 + 0.35 × 바깥 순위)라 띠 사이도 벌어진다. 홀수 장의 가운데 띠·중심에 걸친 조각은 제자리에서 사라진다.
2. 매크로: `{"op":"add","beat":<경계-4>,"what":"bgSplit","params":{"tag":"deco_split_slash","delay":4,"bg":"<새 배경>"}}` — at 박에 제자리로 보이고 delay 뒤(= 경계 박) 갈라진다.
   - 중립 기본: 한 단계(`gap` 0), `beats` 1.5, `ease` InOutQuart, `stagger` 0, `order` index, `distance` 1.1.
   - `preset:"slash"`(D): `gap` 0.035(화면 가로 비율 × 중심 순위) · `gapBeats` 0.5 · `gapEase` OutCubic → `hold` 0.25 → `beats` 2 · `ease` InQuart, `stagger` 0.15 · `order` center.
   - 인자: `preset`, `manifest`(+`set`) 또는 `tag`, `show`, `delay`, `distance`(화면 가로 장 수), `beats`, `ease`, `gap`·`gapBeats`·`gapEase`·`hold`, `order`(center · index), `stagger`, `rotate`(도, + 반시계), `fade`, `hide`, `direction`(out · in = 모여 한 장), `bg`, `revealTag`, `center`.
   - `rotate` 는 끝 위치만 중심 기준 회전과 같고 중간 경로는 직선(pivotOffset 단위 미확인이라 안 씀)이라 30° 이상은 게임 화면으로 볼 것.

| 사용자 말 | 인자 |
|---|---|
| 더 천천히 갈라지게 / 여유 있게 | `beats`↑ (2 → 3), 필요하면 `hold`↑ |
| 빠르게 / 확 갈라지게 | `beats`↓ (1 안팎), `gap` 0(한 단계), `ease` OutQuart·OutExpo |
| 틈이 먼저 보이게 / 갈라지는 게 보이게 | `gap`↑ (0.035 → 0.05), `hold`↑, `ease` InQuart(처음 느리게) |
| 부드럽게 | `ease` InOutSine·InOutQuart, `stagger` 작게(0.1) |
| 튀게 / 탄력 있게 | `gapEase` OutBack, `ease` InBack, 아주 약한 `rotate`(±3~5) |
| 가운데부터 차례로 | `order` center, `stagger` 0.1~0.25 |
| 조각 더 많이 / 적게 | 재료 `split --count`↑↓ (slash 3~5, radial 6~12) |
| 가로로 갈라지게 / 세로로 / 비스듬히 | 재료 `split --mode stripes-h` · `stripes-v` · `slash --angle`(68 = 가파른 "/", 30 = 눕힌 사선) |
| 더 멀리 날아가게 | `distance`↑ |
| 모여서 한 장으로 | `direction` in |

### 물결 층 (waveLayers)
코사인 물결 띠 여러 층이 층마다 다른 속도로 옆으로 흐른다(원문 "물결모양(코사인) 층 쌓고", "아래에서 파도모양 3개 올라와서 입체감(거리감)").
1. 층: `vfx deco_gen waveband $L --layers N --base <색> --add` (태그 `deco_waves`, manifest 필수 — 한 바퀴 거리 `loopCam` 을 씀). 기본은 단색 층(중립). `--preset depth`(D) = 입체 출발점: 세로 그라데이션(능선 밝게 → 아래 어둡게)·능선 하이라이트(`--highlight` 3)·능선 위 그림자(`--shadow` 26, 앞층이 뒤층에 드리움)·`--haze` 0.6(뒤층일수록 `--bg` 배경색 쪽으로 섞여 흐리고 대비 낮음). 층마다 크기·속도·높이 시차는 늘 있음(뒤 작고 느리고 위, 앞 크고 빠르고 아래). 그림 폭 2048px 이하(`--max-width`). 옵션은 [decorations.md](../decorations.md) waveband.
2. 매크로: `{"op":"add","beat":<구간 시작>,"what":"waveLayers","params":{"tag":"deco_waves","beats":<구간 길이>}}`.
   - 중립 기본: `enter` 꺼짐, `stagger` 0.25, `pace` 8, `bob` 0.
   - `preset:"depth"`(D): `enter` 켬 · `enterBeats` 2 · `stagger` 0.5(뒤층부터, 앞층이 마지막에 덮음) · `pace` 8.
   - 인자: `preset`, `beats`, `pace`(속도 1 층이 화면 가로 하나를 지나는 박), `dir`(left·right), `loop`(repeat = RepeatEvents · events = 주기마다 이벤트), `show`, `bob`(박마다 아래로 출렁, 화면 높이 %, 앞층 기준), `bobEvery`, `bobLag`, `enter`·`enterBeats`(아래에서 올라옴), `exit`·`exitBeats`, `stagger`, `repeatTag`.
   - repeat 모드에서 `eventTag` 는 거부된다(이름은 `repeatTag`). 같은 타일에 두 번 쓰면 `repeatTag` 를 바꾼다.

| 사용자 말 | 인자 |
|---|---|
| 더 입체감 / 3D 느낌 / 거리감 | 재료 `waveband --preset depth`, `--haze`↑ (0.6 → 0.75), `--shadow`↑, 층 대비↑(`--layers` 3~4); 매크로 앞층 `bob`↑ (1~2), `enter` + `stagger` 0.5 |
| 더 또렷하게 / 선명하게 | 앞층 밝기·대비↑: `--highlight`↑ (3 → 5), `--haze`↓ (0.6 → 0.4) |
| 차분하게 / 잔잔하게 | `pace`↑ (8 → 12, 느리게), `bob`↓ (0) |
| 빠르게 / 신나게 | `pace`↓ (8 → 5), `bob` 1.5~2, `bobEvery` 1 |
| 부드럽게 | `enterBeats`↑, `stagger`↑, `bob` 작게(0.5~1) |
| 튀게 / 통통 | `bob`↑ (2~3), `bobLag` 0.125~0.25 |
| 물결 더 크게 / 높게 | 재료 `--amp`↑ · `--base-height`↑ |
| 층 더 많이 | 재료 `--layers`↑ (5 넘지 않기) |
| 반대로 흐르게 | `dir` right |
| 끝나면 내려가게 | `exit` true, `exitBeats` |

### 단색 와이프 (flatWipe)
단색 면 하나가 한 방향으로 화면을 덮고 지나가며 배경을 바꾼다(곧은 가장자리 전환).
1. 면: 64×64 흰 PNG(`node editor/tools/letterbox-bars.ts $L --image flat_solid.png`, 막대 op 는 무시) 를 `{"image":"flat_solid.png","tag":"wipe","position":[0,0],"visible":false,"depth":-50}` 으로 deco add. `fit`(기본) 이 크기를 맞춘다.
2. 매크로: `{"op":"add","beat":<경계-1>,"what":"flatWipe","params":{"tag":"wipe","dir":"lr","beats":1,"hold":0.5,"bg":"2d5bff","color":"ffd23f"}}`.
   - 인자: `dir`(lr·rl·tb·bt·tl-br·tr-bl·bl-tr·br-tl) 또는 `angle`, `mode`(through·in·out), `beats`, `hold`, `ease`, `outEase`, `bg`, `color`, `fit`, `dist`.
   - 가운데서 원·도형이 열리는 전환은 `maskWipe`·`iris`(마스크 장식 필요)이고, flatWipe 는 마스킹 없이 면 하나를 민다.

**기본값과 범위 (중립 기본 — 값은 사용자 말로 맞춤)**: 모든 박 길이·간격 인자는 **정규화 박**이고 `beatUnit:"tile"` 이면 그 타일 BPM 의 박이다. 넣는 위치(beat)는 레벨 박 그대로.

| 매크로 | 기본값 | 근거 |
|---|---|---|
| bgSplit | delay 4 (show false·in 이면 0) · gap 0(한 단계) · distance 1.1 · beats 1.5 · ease InOutQuart · rotate 0 · stagger 0 · order index · fade false · hide true · direction out. preset slash = gap 0.035 · gapBeats 0.5 OutCubic · hold 0.25 · beats 2 InQuart · stagger 0.15 · order center | 중립 기본 + D 프리셋 |
| waveLayers | beats 16 · pace 8 · dir left · loop repeat · bob 0 · bobEvery 1 · bobLag 0.125 · enter/exit false · enterBeats/exitBeats 2 · stagger 0.25 · repeatTag wl · 층 속도 = manifest layer.speed(뒤 0.35 → 앞 1). preset depth = enter · enterBeats 2 · stagger 0.5 · pace 8 (재료 waveband --preset depth) | 중립 기본 + D 프리셋. 한 바퀴 = loopCam × pace ÷ (20 × 층 속도) 박 |
| (설정) | showDefaultBGIfNoImage false — 켜져 있으면 매크로 경고 | 원문 "기본 배경은 빼고" |
| flatWipe | dir lr · mode through · beats 1 · hold 0 · ease InOutQuart · outEase = ease · fit true | 기본 해석 |
| (공통 도형 움직임) | `md`·`stagger` OutCirc 4박, 탄력은 OutBack | 기본값(화면 보고 조정). 일반 매크로라 정규화하려면 `beatUnit:"norm"` |

**렉 비용** (`vfx lag`, 96타일 120 BPM 시험 레벨)

| 경우 | 이벤트 | 이미지 메모리 | 메모 |
|---|---|---|---|
| bgSplit radial 8조각 | 11 (보이기 1 + 배경 1 + 조각마다 1 + 숨기기 1; in 은 조각마다 2) | 13.4MB | 경고 없음 |
| waveLayers 4층 32박 repeat | 기본 16 · bob·enter·exit 다 켜면 34 (RepeatEvents 5) | 22.1MB | (예전 재료) 물결 그림이 2048px 를 넘는다는 경고(그림 폭 2420~3548px) → 이제 waveband 기본 `--max-width 2048` 로 없음 |
| waveLayers 같은 조건 loop events | 297 | 22.1MB | 파일 이벤트가 repeat 의 약 9배 → 기본 repeat |
| flatWipe | 3~5 | 64×64 면 16KB (화면 크기 split 면이면 약 8MB) | 화면 한 장(대각은 약 2배) 덮는 그리기 1번 |

**하지 말 것**
- 화사한 색을 넓게 깔아 트랙 색과 대비가 사라지게 하지 않는다. 배경 조각·물결 앞 층은 트랙 뒤(depth 큰 값)에 둔다.
- 연타·화면 밖(off·edge) 구간에 화면 전체를 덮는 와이프·갈라지기를 걸지 않는다(가독성). 덮는 동안 트랙이 안 보인다.
- 물결 층을 5층 넘게 쌓지 않는다(층마다 수 MB). `loop:"events"` 는 이유가 있을 때만.
- 플랫 장면 위에 센 필터 조합을 기본으로 얹지 않는다(사용자가 원할 때만).
- `.adofai` 를 직접 고쳐 조각·층 위치를 맞추지 않는다(매크로·`vfx_deco_set`).

**확인 방법**
- 먼저 `vfx_batch dry_run` → `vfx_state_at`(갈라지기 전·중·후, 물결 한 바퀴 뒤 같은 x 인지). 게임 화면은 마지막에 `game_strip`·짧은 `game_render`.
- 게임에서 아직 못 본 것: 물결 bob(y 이동)이 진행 중인 x 이동을 끊는지, bgSplit rotate 30° 이상의 중간 경로, 대각 와이프의 면 회전 방향(기본 45° 는 영향 없음).

**제안**: bgSplit·waveLayers·flatWipe 기본값(위 표) · 원문 + 시험 장면 · 대기(게임 시연 뒤 승인)
**상태**: bgSplit·waveLayers(·waveband 입체) · 고정 기본값 없음, 사용자 말대로 조정, D 프리셋 참고

---

## 모션 그래픽

**사람 정의(원문)**
> 모션 그래픽이다. 국소 부위에 하거나 전체적으로 할수 있다. 창의성을 발휘해보자.

**언제 쓰나**
- 여러 태그의 장식을 짧게(4박 안팎) 몰아 움직인다. drop에 어울리고, 이동은 짧게(1~2박) Out 계열로.
- 국소·전체 모두 가능해 레시피로 고정하지 않는다. 아래 매크로는 재료일 뿐이다.

**이벤트 패턴**
- 여러 태그의 장식이 짧은 시간에 위치·크기·회전을 몰아 바꾼다.

**레시피(가이드)**
- 패턴 매크로를 조합한다: 차례로 `stagger` · 격자 `grid` · 원형 `ring` · 단계 회전 `spinSteps` · 박마다 `everyBeat`.
- 플랫 모션 재료 매크로(아래 둘)와 [플랫 디자인](#플랫-디자인)의 bgSplit·waveLayers·flatWipe 를 섞는다.
- 국소(화면 한쪽, 작은 묶음)인지 전체(화면 가득)인지는 사용자에게 묻는다.

### 도형 팝 (shapePop)
도형들이 점에서 튀어나와 목표 크기가 된다(기존 `tilePop` 은 트랙 타일용).
1. 도형: `vfx deco_gen shape $L circle|star|diamond|heart … --add --tag s0` (도형마다 태그 하나, `visible:false`).
2. 매크로: `{"op":"add","beat":<박>,"what":"shapePop","params":{"tags":["s0","s1","s2","s3"],"size":6,"gap":0.5,"order":"center","hold":2}}`.
   - 필수: `tags` 와 목표 크기 `u`·`size`·`scale` 중 하나. 그 밖에 `gap`·`offsets`(태그마다 지연 박)·`order`(asis·reverse·center·random+`seed`)·`from`·`beats`·`ease`·`spin`·`color`·`hold`(주면 사라짐)·`outMode`(shrink·fade·cut)·`outBeats`·`outEase`.

### 선 긋고 가르기 (lineSplit)
선이 그려진 뒤 그 선을 따라 화면이 두 쪽으로 벌어진다.
1. 선 프레임: `vfx deco_gen path $L --name cut --size 1920x24 --d "M0 12 L1920 12" --width 8 --color "#ffffff" --cap butt --frames 12 --add --tag cut` (굵기 `--width`, 색 `--color`, `--gradient`·`--glow`). 반쪽: `vfx deco_gen split $L --mode stripes-h --count 2 --add` (비스듬하면 `--mode diagonal --count 2 --angle <angle>`).
2. 매크로: `{"op":"add","beat":<박>,"what":"lineSplit","params":{"tag":"cut","prefix":"deco/cut","frames":12,"beats":0.5,"halves":["deco_split_stripes_h_1","deco_split_stripes_h_2"],"hold":0.5}}`.
   - 필수: `tag` 와 `images` 또는 `prefix`+`frames`. 그 밖에 `beats`·`halves`·`angle`(0 = 가로, 반시계)·`open`(1 = 화면 밖까지, 0.3 = 틈만)·`openBeats`·`openEase`·`hold`·`hideLine`.

**기본값과 범위 (중립 기본 — 값은 사용자 말로 맞춤)**: 박 인자는 모두 정규화 박(`beatUnit:"tile"` 이면 타일 BPM 박).

| 매크로 | 기본값 | 근거 |
|---|---|---|
| shapePop | gap 1 · order asis · from 0 · beats 0.5 · ease OutBack · outMode shrink · outBeats 0.25 · outEase InBack · seed 1 | 기본 해석 |
| lineSplit | beats 0.5 · angle 0 · open 1 · openBeats 1 · openEase OutExpo · hold 0 · hideLine(halves 있으면 true) | 기본 해석 |
| 패턴 매크로 | 이동 1~3 정규화 박, Out 계열(OutCirc·OutCubic·OutExpo) | 기본값(화면 보고 조정). 일반 매크로라 `beatUnit:"norm"` 을 주면 길이·간격(gap·stagger·every)이 함께 정규화 |

**렉 비용**
- shapePop: 태그마다 MoveDecorations 2개(사라지기 쓰면 3~4개). 작은 텍스처라 가볍다.
- lineSplit: 이벤트 = 프레임 수 + 5. 텍스처 = 프레임당 약 0.18MB(1920×24) + 반쪽 조각 장당 약 4MB(가로·세로 선이면 64×64 단색 PNG 두 장으로 수 KB 까지 줄일 수 있음).
- 시험 레벨(BPM 540, 세 매크로) `vfx lag`: "눈에 띄는 렉 원인 없음", 메모리 18.5MB(대부분 화면 크기 split 그림).

**하지 말 것**
- 연타·화면 밖 구간에서 화면 전체를 덮는 모션을 하지 않는다(가독성).
- 손으로 op를 길게 나열하지 말고 패턴 매크로·플랫 매크로를 쓴다.
- lineSplit 프레임을 화면 크기 캔버스로 만들지 않는다(가는 캔버스 1920×24 로 텍스처를 줄임).

**확인 방법**
- `vfx_state_at` 으로 프레임 바뀜(f06 → f12)·조각 위치를 먼저 보고, 게임은 `game_render`(짧은 박 범위)로 본다. 움직임이 많아 사진으로는 판단하기 어렵다.

**제안**: shapePop·lineSplit 기본값(위 표) · 기본 해석 · 대기(게임 시연 뒤 승인)

---

## 캐릭터

**사람 정의(원문)**
> 말그대로 캐릭터, 보통 머리 얼굴 몸 팔등 / 몸 일부 + 팔이 움직인다든지 / 얼굴 눈 입이 움직인다든지
> 캐릭터는 따로 준비한 에셋 사용한 경우에만.

**상태**: 사용자 에셋이 있을 때만 쓰는 기법. 레시피는 가이드 수준이다.

**언제 쓰나**
- 게임 장식에는 부모 필드(parentTag 등)가 없다. 그래서 부위 묶음은 태그로만 만든다.
- **사용자가 따로 준비한 캐릭터 에셋(부위별 그림)이 있을 때만** 쓴다(위 원문 둘째 줄). 장식 생성기(deco-gen)·임시 도형으로 캐릭터를 만들지 않는다.
- 수동 작업·인터뷰: 에셋이 없으면 캐릭터를 제안하지 않는다. 에셋이 있으면 부위(머리·몸·팔·눈·입)가 각각 어느 그림인지 묻고 아래 레시피를 쓴다.

**이벤트 패턴(제안)**
- 부위마다 태그를 단다. 예: `ch ch_head`, `ch ch_arm_l`. 공통 태그 `ch`로 전체를 옮기고, 부위 태그로 따로 움직인다. 회전 중심은 장식 pivotOffset으로 관절(어깨 등)에 맞춘다.

**레시피(가이드)**
- 팔: `md`로 rotationOffset ±20° 안팎, OutElastic 또는 InOutSine, 2.5 정규화 박 안팎(`md`에 `beatUnit:"norm"`). 크기 인자(u·size·scale)를 주지 않으면 크기는 그대로다(회전·이동만 주면 됨).
- 눈: `imageSwap`으로 이미지를 바꾸거나 세로 scale로 깜빡인다.

**기본값과 범위**: 회전 20° 안팎에서 시작(크게 흔들 때 50°까지), 길이 2.5 정규화 박 안팎, OutElastic·InOutSine. 화면 보고 조정한다.

**하지 말 것**
- 사용자 에셋 없이 캐릭터를 만들어 넣지 않는다(임시 도형·deco-gen 그림 대용 금지).
- 남의 캐릭터를 재현하지 않는다.

**확인 방법**
- `game_strip`으로 관절이 떨어져 보이지 않는지(pivot) 본다.

**참고**: 실제 연출에서 장식 생성기 도형을 대용 부위로 써서 캐릭터를 만들지 않는다.

**제안**: (없음)
