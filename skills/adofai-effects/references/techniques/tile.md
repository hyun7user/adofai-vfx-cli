# 타일 기법 (/타일)

[색인](../techniques.md)의 머리말(사용자 미감 > 원문, 제안 → 승인)을 따른다. "사람 정의"는 `techniques.original.md`에서 그대로 옮긴 것이고 고치지 않는다.

기본값은 매크로 출발값이다. 게임 화면을 보고 조정한다.

**PACL2 한계:** PACL2가 켜져 있으면 실제 재생에서 AnimateTrack(트랙 등장·사라짐)이 만들어지지 않는다. 또 PACL2 타임라인은 지나간 타일이 사라지는 범위가 실제와 다르다. 그래서 트랙 애니 확인은 PACL2를 끈 바닐라 재생이나 사용자 녹화를 정답으로 본다.

**박 단위:** 박 길이는 [색인 공통 규칙](../techniques.md#공통-규칙)의 정규화 박이다. 다만 이 파일의 매크로(`trackDefault`·`offhandMark`)에는 박 길이 인자가 없다. beatsAhead·beatsBehind는 게임 트랙 설정 값(레벨 박)이라 정규화하지 않는다.

목차: [기본 타일 세팅](#기본-타일-세팅) · [왼손 표시](#왼손-표시) · [특수색](#특수색)

---

## 기본 타일 세팅

**정식 항목(승인됨).**

**사람 정의(원문)**
> 언급이 없을시 적당히 8비트정도 이전 서서히 생성후 0비트 이후 서서히 사라짐

**언제 쓰나**
- 사용자가 트랙 등장 방식을 말하지 않으면 늘 쓴다. 맵 전체 설정이라 넣는 박과는 상관없다.
- 다만 원래 맵에 다음 중 하나가 있으면 덮어쓰지 않고 인터뷰에서 묻는다.
  - 완전 기본값(None/3/None/4)이 아닌 설정
  - AnimateTrack 이벤트

**이벤트 패턴**
- 레벨 설정 네 개를 쓴다: `trackAnimation`, `beatsAhead`, `trackDisappearAnimation`, `beatsBehind`. 이벤트는 넣지 않는다.

**레시피**
- `trackDefault`. 인자: `appear`, `beatsAhead`, `disappear`, `beatsBehind`, `overwrite`.
```json
{"op":"add","beat":0,"what":"trackDefault"}
```
- 원래 설정이나 AnimateTrack이 있으면 경고만 하고 아무것도 저장하지 않는다. 인터뷰에서 바꾸기로 했을 때만 `"overwrite":true`를 준다.

**기본값과 범위**

| 인자 | 기본값 | 근거 |
|---|---|---|
| appear | Fade | 원문(승인) |
| beatsAhead | 8 | 원문(승인). 게임 설정 값이라 정규화하지 않는다 |
| disappear | Fade | 원문(승인) |
| beatsBehind | 0 | 원문(승인) |

**하지 말 것**
- 원래 맵 설정이나 AnimateTrack을 말없이 덮어쓰지 않는다.

**확인 방법**
- `vfx_settings`(보기)로 네 값을 확인한다.
- 화면은 PACL2 한계 때문에 게임 실제 재생(PACL2 끔)이나 사용자 녹화로 본다. 타일 0부터 재생해서 첫 몇 박 동안 앞 타일이 서서히 생기는지 확인한다.

**참고**: PACL2 화면에서는 차이가 안 보인다.

**제안**: (없음)

---

## 왼손 표시

**사람 정의(원문)**
> 고속에 손이 꼬이는 맵일시 플레이 편의성을 위해 엇박 타일에 다른 색을 칠하는것(안하는 맵이 많긴함 승인할지 물어봐)

**언제 쓰나**
- **자동으로 넣지 않는다.** `vfx_chart_profile`에서 빠르고 어려운 연타 구간이 보일 때만 인터뷰에서 묻는다. 기준은 연타 간격이 약 120ms 이하이고 손이 꼬이는 패턴이 있는 구간이다. 사용자가 승인해야 넣는다.
- 원문대로 안 하는 맵이 많은 소수 기법이다. 고속·고난도 맵에서 쓴다.

**이벤트 패턴**
- RecolorTrack을 `gapLength=1`로 한 타일 걸러 칠한다. 칠한 타일이 주로 엇박에 온다.
- 같은 색 한 타일짜리 칠하기를 2타일 간격으로 이어 가는 방식도 있다.

**레시피**
- `offhandMark`. 인자: `approved`(필수, true), `range`(필수, [시작, 끝] 상대 타일), `parity`(odd|even), `color`, `gap`, `style`.
```json
{"op":"add","beat":<연타 시작 박>,"what":"offhandMark","params":{"approved":true,"range":[0,31]}}
```
- 첫 칠할 타일이 엇박이 되도록 `parity`를 맞춘다. 엇박이 번갈아 오지 않는 곳은 범위를 나눠서 넣는다.

**기본값과 범위**

| 인자 | 기본값 | 근거 |
|---|---|---|
| gap | 1 | 한 타일 걸러(gapLength 1) |
| parity | odd | 범위의 두 번째 타일부터 칠한다 |
| color | ff6b6b | 임시. 바탕 트랙 색과 채도·밝기 차이가 큰 한 색으로 고른다 |
| style | 레벨 trackStyle | — |

**하지 말 것**
- 승인 없이 넣지 않는다. 매크로도 `approved:true`가 없으면 거부한다.
- 느린 곡이나 쉬운 구간에는 넣지 않는다.

**확인 방법**
- `game_capture`로 연타 구간의 몇 박을 찍어, 엇박 타일만 색이 다른지 본다.
- 색 종류 Stripes가 타일마다 번갈아 칠한다는 것은 추정이다. 아직 게임으로 확인하지 않았다.

**제안**: (없음)

---

## 특수색

**사람 정의(원문)**
> 나도모름 이미지로 타일에 넣는거라는데 보통 색 계열을 정하고 넣는듯

**무엇인지**
- "특수색"은 타일 색 대신 **그림(png/jpg)을 타일 표면에 입히는 기능**이다. ColorTrack·RecolorTrack의 `trackTexture` 칸에 그림을 넣고, 크기는 `trackTextureScale`로 정한다.
- 그림에 타일 색이 곱해져 보인다.
  - 그림 색을 그대로 보이려면 타일 색을 흰색(`ffffff`)으로 둔다. 텍스처를 쓸 때는 대개 흰색이다.
  - 색 계열을 입히려면 타일 색을 그 계열로 둔다. 원문의 "보통 색 계열을 정하고 넣는듯"이 바로 이것이다.
- 사용자가 "특수색"이라고 부를 수 있는 다른 것도 있다. 그림이 아닌 색 종류(`trackColorType`)다.
  - Glow: 두 색 사이를 숨 쉬듯 오간다.
  - Rainbow: 무지개색이 돈다.
  - Blink: 깜빡인다.
  - 이런 색 종류(Single 아님)도 흔하다. 사용자가 어느 쪽을 말하는지 확인한다.

**언제 쓰나**
- 소수 기법이고 스타일을 많이 탄다.
- 레벨 설정보다 곡 중간에 이벤트로 텍스처를 바꾸는 쪽이 보통이다.
- **그림이 있어야 하므로 사람이 그림을 줄 때만** 인터뷰에서 묻고 넣는다.

**이벤트 패턴**
- ColorTrack(또는 RecolorTrack)에 `trackTexture`=<그림>, `trackColor`=ffffff를 준다.
- 함께 쓰는 값:
  - trackTextureScale: 1~5.
  - trackStyle: Basic 또는 Neon.

**레시피** (전용 매크로 없음, `raw`)
```json
{"op":"add","beat":<박>,"what":"raw","params":{"event":{"eventType":"ColorTrack","trackColorType":"Single","trackColor":"ffffff","secondaryTrackColor":"ffffff","trackColorAnimDuration":2,"trackColorPulse":"None","trackPulseLength":10,"trackStyle":"Basic","trackTexture":"<사람이 준 그림>.png","trackTextureScale":1,"trackGlowIntensity":100,"justThisTile":false}}}
```
- ColorTrack은 필드를 모두 줘야 검증을 통과한다. 위 묶음은 빈 시험 레벨에서 dry-run 오류 0을 확인했다.
- 그림은 레벨 폴더에 둔다. 그림 파일이 없어도 검증은 통과하므로, 파일이 있는지 직접 확인한다.
- 색 계열을 입히려면 `trackColor`만 그 계열로 바꾼다.

**기본값과 범위**: trackColor ffffff, trackTextureScale 1(1~5 안에서 화면 보고 조정), trackStyle Basic이다.

**하지 말 것**
- 그림을 지어내거나 남의 그림을 쓰지 않는다.
- 텍스처가 너무 밝거나 복잡해서 타일 모양이 안 보이게 하지 않는다.

**확인 방법**
- `game_capture`로 바꾼 박 뒤를 찍어 그림이 보이는지 확인한다. 타일 모양이 읽히는지도 본다.

**제안**: (없음)
