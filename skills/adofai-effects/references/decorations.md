# 장식 이미지 만들기와 넣기 (deco-gen)

보는 사람이 "이쁘다"고 느끼는 화면은 필터보다 **테마 색에 맞춘 장식 그림**(하트·햇살 배경·반짝이·모서리 장식)에서 나오는 경우가 많다. 남의 에셋을 쓰지 않고, 기준 색 하나에서 색을 파생해 투명 PNG를 코드로 그린다.

- **장식 그림이 필요하면 `vfx deco_gen`(MCP `vfx_deco_gen`)으로 그린다.** 남의 이미지를 가져오지 않는다. 그림은 `<레벨 폴더>/deco/` 에 PNG + `manifest.json`(파일·크기·색·권장 size/depth·만든 명령)으로 저장되고, 같은 이름이 있으면 아무것도 쓰지 않고 알린다(`--name`·`--prefix` 또는 일부러 `--overwrite`).
- `--add`(MCP `add:true`)를 주면 권장 size·depth 로 장식까지 넣는다(`vfx batch` 한 번: 검증·백업·편집 기록 1개). `--dry-run` 먼저. 배치·움직임은 그 뒤 `vfx deco set`·패턴 매크로(ring·grid·stagger·everyBeat·spinSteps).
- 코드: `editor/cli/decogen.ts`(도형·팔레트·manifest·명령), `editor/cli/decopath.ts`(선·곡선). 레벨 없이 시험할 때는 `node editor/tools/deco-gen.ts …`(같은 코드, `--out` 아무 폴더, `preview` 비교 격자).

## 1. 뽑기

```bash
L=work/<맵>/level.adofai
# 팔레트 색만 보기 (기준 색 → bg bg2 deep main soft light white accent)
vfx deco_gen palette --base "#ff6fa8" --seed s1

# 한 테마 묶음 16장 + manifest.json 을 <레벨 폴더>/deco/ 에
vfx deco_gen set $L --base "#ff6fa8" --seed s1 --prefix pink

# 도형 하나 (색은 hex · base · base:light · base:dark:0.5 · base:comp · 팔레트 역할 이름)
vfx deco_gen shape $L heart --base "#ff6fa8" --color base:light --style outline --size 256 --glow 24 --name heart-ol
vfx deco_gen shape $L sunburst --base "#3fa9ff" --color bg --color2 bg2 --glow-color deep --rays 12

# 그리면서 바로 장식으로 (dry-run 먼저; --deco 는 모든 장식에 덮어쓸 필드)
vfx deco_gen shape $L heart --base "#ff6fa8" --size 128 --glow 12 --add --tag hearts --deco '{"position":[0,3]}' --dry-run

# 그 폴더 그림 목록 · 여러 폴더를 한 장으로 비교(레벨 없이 쓰는 입구)
vfx deco_gen list $L
node editor/tools/deco-gen.ts preview work/<맵>/deco work/<다른>/deco --out work/<맵>/deco-preview.png
```

MCP: `vfx_deco_gen {level, action:"shape", shape:"heart", base:"#ff6fa8", size:128, add:true, deco:{"position":[0,3]}, dry_run:true}` — 그 밖의 옵션은 `options:{glow:12, style:"outline"}`.

- 같은 시드 = 같은 바이트. 시드는 팔레트의 범위 안 색(배경 명도·강조색 등)과 파티클 배치에만 쓰인다.
- `--out`(기본 `deco`)은 레벨 폴더 안 하위 폴더다. manifest 의 `image` 는 레벨 폴더 기준 경로(`deco/pink-heart.png`)라 장식이 그대로 참조한다. 레벨 폴더 밖은 거부.
- 같은 이름 PNG 가 있으면 거부(아무것도 안 씀). `--overwrite` 로 다시 그리면 manifest 는 같은 파일 항목만 바꾼다(다른 항목 유지).
- manifest 의 `generator` 는 `deco-gen …` 이다. 출시 전 검사(`tools/release-check.ts`)가 이것으로 "장식 생성기 그림"을 알아보고 그림 분야 AI 사용으로 센다.

## 2. 도형

| 도형 | 캔버스 | 옵션 | 권장 size(화면 가로 %) · depth | 쓰임 |
|---|---|---|---|---|
| `sunburst` 햇살 배경 | 화면(1920×1080) | `rays` `color2` `glow-color`(가운데 빛) `rotation` | 125 · 90 | 트랙 뒤 배경. 회전해도 모서리가 비지 않게 125 |
| `vignette` 비네트 | 화면 | `width`(투명 안쪽 비율) `alpha` | 100 · −2 | 가장자리 물들이기. 작은 장식(−5 이하)보다 뒤 |
| `frame` 코너 프레임 | 화면 | `stroke` `glow` `color2` | 100 · −60 | 네 모서리 ㄱ자 + 작은 마름모 |
| `stripes` 줄무늬 | 화면 | `angle` `period` `width`(비율) `alpha` | 110 · 80 | 배경 질감. positionOffset 으로 흘리기 |
| `grid` 격자 | 화면 | `cell` `stroke` `alpha` | 110 · 80 | 배경 격자 |
| `heart` 하트 | size | `style fill\|outline` `stroke` `shade` | 7 · −5 | 주 장식 |
| `star` 별 | size | `points` `inner` `round` `rotation` | 6 · −5 | 강조 |
| `sparkle` 반짝이 | size | `inner`(오목함) `cross false`(45° 갈래 끄기) `color2`(심 색) | 4 · −5 | 흩뿌리고 차례로 팝 |
| `diamond` | size | `aspect`(세로/가로) | 5 · −5 | 흩뿌림 |
| `circle` · `ring` | size | `stroke`(링 두께) | 6 · −5 / 18 · 40 | 점 / 충격파 |
| `glow` 글로우 점 | size | `color2`(심) | 14 · 70 | 빛 번짐. 박마다 펄스 |
| `line` 선 | size×두께 | `stroke`(두께) | 40 · −5 | 가로선·속도선, rotation 으로 기울이기 |
| `particles` 파티클 묶음 | size | `colors a,b,c` `count` `spread` `minR` `maxR` `seed` | 30 · 60 | 반짝이 가루 |

공통: `--color` `--size`(px) `--stroke`(px) `--glow`(px, 반경) `--glow-color` `--no-aa`(안티에일리어싱 끔) `--alpha` `--seed`.

- **depth**: 0 이상 = 트랙 뒤(배경 층), 음수 = 트랙 앞. 숫자가 작을수록 앞이다. 그래서 비네트(−2)는 하트·반짝이(−5)를 가리지 않고, 프레임(−60)은 맨 앞이다. 게임 캡처에서 비네트를 −50 에 두면 반짝이가 어둡게 덮이는 것을 확인했다.
- **size** 는 `vfx deco add` 의 size(화면 가로 %)로 그대로 쓴다. 이미지 픽셀 폭과 settings.zoom 으로 scale 이 환산된다. 화면 도형은 1920 폭이라 size 100 = 화면 가로를 꼭 채움.

## 3. 팔레트 (기준 색 하나에서 파생)

기준 색 B 하나에서:

| 역할 | 만드는 법 | 근거 |
|---|---|---|
| `bg` | B 의 hue ±8°, 채도 bgSatRange, 명도 bgValRange(≤ bgValMax 0.3) | 어두운 배경(트랙이 묻히지 않게) |
| `bg2` | bg 명도 ×1.5+0.03(≤ 0.3) | 햇살 두 번째 색 |
| `deep` `main` `soft` `light` `white` | 같은 hue 계열(어둡게 / B / 채도↓ / 밝게 / 흰색에 가까움) | 같은 계열 |
| `accent` | B 의 hue +180° ±15°, 채도 trackSatRange, 명도 trackValRange | 보색(눈길 끄는 강조) |

무채 기준 색(채도 < 0.15)이면 bg·accent 도 무채가 된다. 강조색이 테마와 너무 튀면 `--color accent` 대신 `soft`·`light`를 쓴다(보색은 아껴 쓴다).

## 4. 레벨에 넣기 (vfx CLI · MCP)

가장 쉬운 길은 `vfx deco_gen … --add` 다(위). 손으로 넣을 때는 manifest 의 `decoAdd` 가 그대로 `deco add` 값이다(`visible: true` 포함 — 기본값 `gen/storyboard.json` decoDefaults 는 visible false).

```bash
L=work/<맵>/level.adofai
vfx deco add $L '{"image":"deco/pink-sunburst.png","tag":"bg_sun","size":125,"depth":90,"visible":true}' --dry-run
```

여러 개는 `vfx batch` 한 번으로(dry-run 먼저). 하트 6개를 원으로 두는 예:

```json
[
 {"op":"deco","action":"add","deco":{"image":"deco/pink-sunburst.png","tag":"bg_sun","size":125,"depth":90,"visible":true}},
 {"op":"deco","action":"add","deco":{"image":"deco/pink-vignette.png","tag":"vig","size":100,"depth":-2,"visible":true}},
 {"op":"deco","action":"add","deco":{"image":"deco/pink-frame.png","tag":"frame","size":100,"depth":-60,"visible":true}},
 {"op":"deco","action":"add","deco":{"image":"deco/pink-heart.png","tag":"h0 hearts","size":7,"depth":-5,"visible":true}},
 {"op":"deco","action":"add","deco":{"image":"deco/pink-heart-outline.png","tag":"h1 hearts","size":7,"depth":-5,"visible":true}},
 … h2 ~ h5 …,
 {"op":"deco","action":"add","deco":{"image":"deco/pink-sparkle.png","tag":"sp0 sp","size":4,"depth":-6,"position":[-8,-7],"visible":true}},
 {"op":"add","what":"ring","beat":0,"params":{"tags":["h0","h1","h2","h3","h4","h5"],"radius":4.5,"ry":8,"units":"screen","beats":0.5,"ease":"OutBack"}}
]
```

움직임은 매크로로:
- 반짝이 차례로 팝: `stagger` `{"tags":["sp0","sp1","sp2"],"gap":0.125,"init":{"visible":true,"size":0},"size":4,"beats":0.6,"ease":"OutBack"}`
- 하트 박마다 펄스: `everyBeat` `{"tag":"hearts","count":8,"init":{"size":9},"size":7,"beats":1,"ease":"OutCirc"}`
- 별 회전: `spinSteps` `{"tag":"st","step":45,"count":7}`
- 격자로 흩뿌리기: `grid` `{"tags":[…],"cols":4,"dx":4,"dy":7.11,"units":"screen","stagger":0.08}`
- 드롭 진입 충격파: ring PNG 를 `size 0 → 40`, `opacity 100 → 0`(md, OutCirc)
- 햇살 천천히 돌리기: MoveDecorations `tag bg_sun` `rotationOffset 360` 을 긴 duration 으로

Camera 좌표: x ±10 = 화면 가로, y ±10 = 화면 세로(위가 +), 원·정사각 배치는 dy = dx×16/9 또는 `units:"screen"`.

## 5. 확인

`game_reload` → `game_capture`(그 박). 작은 장식이 비네트에 덮이지 않는지, 배경 햇살이 트랙을 묻지 않는지(트랙 색과 배경 명도 대비) 본다. 화면 전체 PNG(1920×1080)는 파일은 10~300KB(햇살 약 290KB)라도 게임 텍스처는 장당 약 8MB 이니 한 레벨에 너무 많이 두지 말고 `vfx lag` 로 확인한다.

## 6. 선과 곡선 (path)

도형 말고 선·곡선을 직접 그린다. 코드는 `editor/cli/decopath.ts`(경로 해석·잘게 나누기·선·채우기), 명령은 `vfx deco_gen path`·`curves`.

```bash
# SVG path 짧은 문법: M L H V Q T C S A Z (소문자 = 상대 좌표). 좌표는 출력 px, 또는 --view 로 준 좌표계(가운데 맞춤)
vfx deco_gen path $L --name qwave --size 768x192 --view 0,0,400,100 \
  --d "M10 50 Q 60 0 110 50 T 210 50 T 310 50 T 390 50" --width 6 --gradient light,main,accent --taper 0.2,1 --glow 10 --glow-color main --base "#ff6fa8"
# 닫힌 경로 채우기 (단색 --fill 색 / --fill-gradient a,b [--fill-radial] [--fill-angle 도]), 선 없이 --no-stroke
vfx deco_gen path $L --name tri --size 256 --view 0,0,100,100 --d "M50 10 L90 90 L10 90 Z" --fill-gradient white,main --fill-radial --base "#3fa9ff" --width 3 --color white
# 프리셋 묶음: ribbon(물결 리본) spiral(나선) heart-curve(곡선 하트 선) heart-curve-fill wave-dash(점선 물결) arc-brush(붓 호) zigzag(miter 이음)
vfx deco_gen curves $L --base "#ff6fa8" --prefix pink [--scale 0.25]
# 여러 레이어·직접 쓴 문서: --spec doc.json  ({"size":[512,512],"viewBox":[0,0,100,100],"layers":[{"d":"…","stroke":{…},"fill":{…}}]})
```

| 선 옵션 | 뜻 |
|---|---|
| `--width` | 굵기(출력 px). 1px 미만은 1px 로 그리고 알파를 줄여 끊기지 않게 |
| `--cap butt\|round\|square` | 끝 모양 (기본 round) |
| `--join round\|bevel\|miter` · `--miter-limit 4` | 이음 모양. 명령 경계이면서 10° 넘게 꺾인 곳에만 적용(곡선 안은 늘 매끄럽게). 한계를 넘는 miter 는 bevel |
| `--dash 12,8` · `--dash-offset` | 점선(px, 켬·끔 반복). 각 조각에 끝 모양이 붙음 |
| `--color` / `--gradient a,b,c` | 단색 / 경로 시작→끝 그라데이션. 닫힌 경로는 시작·끝 색을 같게 하면 이음매가 안 보임(heart-curve 프리셋처럼 a,b,c,b,a) |
| `--taper 0.2,0.1` · `--taper-len 0.35` | 시작·끝 굵기 비율(붓 느낌), 양 끝 이 비율 구간에서 부드럽게 1 로 |
| `--glow px` · `--glow-color` · `--glow-alpha` | 글로우 |
| `--progress 0..1` | 경로를 처음부터 이만큼만(그려지는 효과). 굵기·색은 완성본과 같고, 채우기는 0.8 이후 나타남 |
| `--frames N` · `--beats B` | 1/N … N/N 그린 N장(`이름-f01.png` …), imageSequence 인자(gapMs = B박, 레벨 BPM)를 알려 줌. `--add --beat 박` 이면 장식·이벤트까지 |

품질: 곡선을 출력 픽셀 기준 0.02px 오차로 잘게 나눈 뒤 픽셀마다 정확한 거리로 1px 안티에일리어싱을 한다(원 가장자리 알파가 이상값과 0.021 안에서 맞음, 테스트). 작은 크기(46px)도 계단이 없다 — 시연 격자의 확대 줄.

## 7. 그려지는 효과 (프레임 바꾸기)

**얼불춤은 장식 이미지를 이벤트로 바꿀 수 있다.** `MoveDecorations` 에 `decorationImage` 필드가 있고(duration 0 이면 그 순간 교체), vfx 에 매크로가 이미 있다:
- `imageSwap` `{tag, image}` — 한 번 교체
- `imageSequence` `{tag, images:[…], gapMs}` — gapMs 마다 차례로 교체(그 타일 BPM 으로 angleOffset 이 됨). 실제 맵에서도 쓰는 방식이다(30ms 마다 사진 교체).

한 번에: `vfx deco_gen path $L --preset heart-curve --base "#ff6fa8" --frames 8 --beats 2 --add --beat 8 --dry-run` → 확인 뒤 `--dry-run` 없이.
프레임 8장을 그리고, 첫 프레임을 장식(`tag deco_heart_curve`, 처음엔 숨김)으로 넣고, 박 8 에 `MoveDecorations visible:true` + `imageSequence`(gapMs = 2박 ÷ 8, 레벨 BPM)를 넣는다 — vfx batch 한 번. 위치·크기는 `--deco '{"position":[0,2],"size":22}'`.

손으로 하는 순서(같은 결과):
1. `vfx deco_gen path $L --preset heart-curve --base "#ff6fa8" --frames 8 --beats 2` → `deco/heart-curve-f01.png` … `f08.png` (모든 프레임이 같은 캔버스 크기라 장식 크기가 바뀌지 않음) + 붙여 쓸 imageSequence 인자 출력.
2. 첫 프레임을 장식으로 넣는다: `{"op":"deco","action":"add","deco":{"image":"deco/heart-curve-f01.png","tag":"hdraw","size":22,"depth":-8,"visible":true}}`. 처음엔 안 보이게 하려면 `visible:false` 로 넣고 시작 박에 md `visible:true`.
3. `{"op":"add","what":"imageSequence","beat":8,"params":{"tag":"hdraw","images":["deco/heart-curve-f01.png", …, "deco/heart-curve-f08.png"],"gapMs":125}}` (2박·BPM 120·8장이면 125ms = 0.25박 간격).
4. `vfx state_at --beat 8.6 --only deco` 로 그 박의 이미지 이름을 본다(시연: 8.1 f01 · 8.6 f03 · 9.1 f05 · 9.6 f07 · 10 f08).

주의:
- 프레임 수 × 이미지 크기만큼 텍스처가 늘어난다(512² 8장 ≈ 8MB). 매끄러움은 8~16장이면 충분하다. 사이에 SetSpeed 가 있으면 gapMs→각도 변환이 어긋날 수 있다(macros 문서).
- 같은 효과를 반복하려면 imageSequence 에 `eventTag` 를 주고 RepeatEvents 를 쓰거나, 다시 f01 로 바꾸는 imageSwap 을 넣는다.

대안(이미지 교체를 쓰지 않을 때): 프레임 N장을 모두 같은 위치에 장식으로 겹쳐 두고(`visible:false`, 태그 `hd1`…`hdN`), `stagger` 로 차례로 `visible:true`(또는 opacity 0→100) 를 준다. 뒤 프레임이 앞 프레임을 덮으므로 끄지 않아도 된다. 장식 수가 N배라 편집이 무겁고, 다 그린 뒤엔 앞 프레임들을 꺼 두는 것이 좋다.

## 8. 플랫 재료: 화면 조각 · 물결 띠

단색 배경이 중앙에서 여러 장으로 갈라지거나, 코사인 물결 층이 겹쳐 흐르는 플랫 연출의 그림이다. 여기서는 그림과 manifest 만 만든다(움직임은 매크로로).

**움직임 매크로**: 조각은 `bgSplit`(tag `deco_split_<mode>` 또는 manifest+set; 중앙에서 갈라져 밀려남, `bg` 로 그 순간 배경색), 물결 층은 `waveLayers`(tag `deco_waves`, manifest 의 `loopCam`·`speed` 로 끊김 없이 반복), 단색 면은 `flatWipe`, 도형은 `shapePop`, 선 프레임(§7)+반쪽 조각은 `lineSplit` 이 맡는다. 박 인자는 정규화 박이고 레시피·기본값(제안)·렉 비용은 [techniques/deco.md 플랫 디자인](techniques/deco.md#플랫-디자인)·[모션 그래픽](techniques/deco.md#모션-그래픽), 인자는 `vfx macros <이름>`.

```bash
# 화면 조각: 모두 제자리면 틈 없는 한 장의 단색 배경 (조각마다 PNG, 조각 범위만)
vfx deco_gen split $L --mode radial --count 8 --angle 0 --base "#ff6fa8" --add --dry-run   # 중앙 부채꼴 (0° = 위, 시계 방향)
vfx deco_gen split $L --mode stripes-h --count 6 --base "#ff6fa8"                          # 가로 띠 (stripes-v 세로)
vfx deco_gen split $L --mode diagonal --count 7 --angle 45 --colors main,soft --base "#ff6fa8"   # 대각선 띠, 두 색 번갈아
vfx deco_gen split $L --mode shards --count 10 --seed s1 --base "#ff6fa8"                  # 깨진 유리(시드 고정)
vfx deco_gen split $L --mode slash --count 4 --base "#5b7cfa" --add                        # "/" 사선 띠(기본 68°), 양옆으로 빠짐 — bgSplit 기본 재료
# 그림 조각: 화면 대신 그림 하나(1 px = 1920 폭 화면 1 px, 중심 Camera 좌표 --at)를 나눔. 그림이 거의 없는 조각은 뺌(--min-alpha 0.03)
#   --crack px = 금 간 그림 <이름>-cracked 한 장 더(조각 경계선을 그림 있는 곳에만). 원래 그림을 size = 폭px/19.2, position = at 에 두면 셋이 같은 자리
vfx deco_gen split $L --mode shards --count 14 --seed glass3 --source deco/door.png --at 1.5,1 --crack 3 --name glass   # 깨지는 유리 문
# 물결 띠: 폭 = 파장의 정수 배(≥ 화면 폭 + 파장)라 이음새 없이 흘린다
vfx deco_gen waveband $L --base "#3fa9ff" --wavelength 480 --amp 36 --base-height 320 --line-width 6
vfx deco_gen waveband $L --layers 3 --base "#5b7cfa" --bg "#12174d" --preset depth --add  # 입체 3층(초안 D 프리셋): 그라데이션·하이라이트·그림자, 뒤층은 배경색 쪽으로 흐리게
#   기본은 단색 층(중립). --preset depth = --gradient true --haze 0.6 --highlight 3 --shadow 26 (준 옵션이 우선)
#   --haze 0~1 (뒤층이 --bg 쪽으로 섞이는 비율; 밝은 배경이면 밝은 쪽으로, 기본 0) · --bg 색(기본 기준색:dark:0.7)
#   --gradient true|false (세로 그라데이션·하이라이트·그림자) · --highlight px (능선 선, 뒤층일수록 가늘게) · --shadow px (능선 위 그림자, 맨 뒤 층 없음)
#   --max-width px (기본 2048: 넘는 층은 낮은 해상도로 그려 size 로 늘림 → lag 2048px 경고 없음)
```

| manifest | 뜻 |
|---|---|
| `piece.center` | 제자리 위치(Camera 좌표: x ±10 = 화면 가로, y ±10 = 세로, 위가 +). `--add` 의 position |
| `piece.pivot` · `pivotPx` | 회전 기준점: radial 은 갈라지는 중심(꼭짓점), 나머지는 조각 무게중심. pivotPx 는 이미지 왼쪽 위 기준 px |
| `piece.outward` · `outwardCam` | 바깥 방향 단위 벡터(화면 px, 위가 +) · 화면 폭 1장만큼 밀 때의 Camera 거리. 가운데 띠처럼 중심에 걸친 조각은 [0,0] |
| `piece.angle` · `t` | radial 부채꼴 가운데 각 · 띠의 법선 방향 범위 |
| `layer.order` · `frontRank` | back · mid · front (0 = 맨 앞). depth 도 뒤 층일수록 큼(90, 86, 82 …, 트랙 뒤) |
| `layer.haze` · `gradient` · `highlightPx` · `shadowPx` · `renderScale` | 입체 그리기 값(배경 섞기 비율, 능선 선·그림자 px) · 2048px 상한 때문에 줄여 그린 비율 |
| `piece.slash` | slash 띠: rank(가운데 0) · spread 0.35 · distancePx(distance 1 에 가는 거리, 바깥일수록 김) |
| `layer.wavelengthPx` · `loopCam` | 파장 px · 한 바퀴 흘릴 Camera 거리(이만큼 옮긴 뒤 제자리로 되돌리면 끊김 없음) |
| `layer.baseHeightScreen` · `crestScreen` · `troughScreen` | 화면 높이 대비 곡선 가운데·마루·골 높이 |
| `layer.speed` | 시차 권장 속도 비율(뒤 0.35 → 앞 1) |

- 경계: 조각마다 `--grow 1`px 넓혀 칠해서 이웃이 같은 색으로 1~2px 겹친다. 그래서 안티에일리어싱 반투명 줄이 비치지 않는다(테스트: 제자리 합성 최소 알파 1, 색 하나). 화면 바깥으로 `--bleed 4`px 더 칠한다.
- 벌릴 때: MoveDecorations positionOffset 은 Camera 장식을 1.5배 움직인다(매크로는 `units:"screen"` 으로 보정). 회전은 pivot 을 기준으로 해야 부채꼴이 꼭짓점에서 돈다. pivotOffset 단위는 게임에서 확인하지 않았다.
- 텍스처: radial 8조각은 조각마다 화면의 1/4~1/2 크기다. 물결 띠는 화면보다 넓어서(2400~3600px) 층마다 수 MB 다. 층 수는 4~5가 적당하다.
- 시험: `node editor/tests/decoflat.test.ts`(조각 합이 빈틈없이 화면을 덮는지, 물결 좌우 끝이 이어지는지).

