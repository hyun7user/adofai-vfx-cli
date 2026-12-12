# 트렌지션·카메라 기법 (/트렌지션, 카메라)

[색인](../techniques.md)의 머리말(사용자 미감 > 원문, 제안 → 승인)을 따른다. "사람 정의"는 `techniques.original.md`에서 그대로 옮긴 것이고 고치지 않는다.

기본값은 매크로 출발값이다. 게임 화면을 보고 조정한다. 곡 구간은 추정값이다.

**줌 방향:** zoom 값이 작아지면 확대(가까워짐), 커지면 축소다(`state.ts`). 매크로의 zoom 기본값은 settings.zoom을 따라 바뀐다(300 기준).

**박 단위:** 이 파일의 박 길이는 모두 **정규화 박**이다([색인 공통 규칙](../techniques.md#공통-규칙)). 1 정규화 박 = 60/정규화BPM 초(0.2~0.4초), 예 BPM 270(=540 곡)에서 0.222초. 진동 0.5 정규화 박 = BPM 270에서 0.111초.

목차: [빨려들어갔다 올라오기](#빨려들어갔다-올라오기) · [기울기](#기울기) · [진동](#진동) · [타일 기준](#타일-기준)

---

## 빨려들어갔다 올라오기

**사람 정의(원문)**
> 확대하면서 뭔가 떨어지는 느낌 주다가 튕겨 올라오는 느낌

**언제 쓰나**
- 흔한 기법이 아니라 **스타일 기법**이다. 자주 쓰면 눈에 띈다.
- 드롭 안의 강한 박이나 프레이즈 머리에 쓴다. 구간 경계 표지로는 쓰지 않는다.

**이벤트 패턴**
1. MoveCamera로 zoom을 현재×0.6~0.75까지 In 계열 이징으로 확대한다.
2. 직후 MoveCamera로 원래 zoom에 OutBack·OutElastic으로 돌아온다.

**레시피**
- `zoomPunch`. 인자: `zoom`, `to`, `drop`(낙하 칸), `rotation`, `inBeats`, `inEase`, `ret`, `ease`.
```json
{"op":"add","beat":<강한 박>,"what":"zoomPunch"}
{"op":"add","beat":<강한 박>,"what":"zoomPunch","params":{"ease":"OutElastic"}}
```
- 두 번째 줄은 "탄력 있게"일 때 쓴다.
- position은 지금 relativeTo 기준으로 바뀐다. 카메라를 따로 옮겨 둔 구간이면 `drop:0`을 준다.

**기본값과 범위**

| 인자 | 기본값 | 근거 |
|---|---|---|
| zoom | 210(300 기준 ×0.7) | 기본값(화면 보고 조정). 이벤트 패턴의 ×0.6~0.75 안에서 |
| inBeats / inEase | 1 정규화 박 / InCubic | BPM 270에서 0.222초. In 계열(가속하며 떨어지는 느낌) |
| ret / ease | 1.5 정규화 박 / OutBack | BPM 270에서 0.333초. 더 튕기게 하려면 OutElastic |
| drop | 1칸 | 원문 "떨어지는 느낌"을 따랐다 |

**하지 말 것**
- 연타나 화면 밖 누름 직전에 깊게 확대하지 않는다. 확대하면 보이는 트랙 범위가 줄어든다.
- 한 구간에 너무 자주 쓰지 않는다. 스타일 기법이라 반복하면 질린다.

**확인 방법**
- `game_strip`으로 시작 박, +inBeats(가장 확대), +inBeats+ret(복귀)를 찍는다.
- 튕김은 사진으로 잘 안 보이므로 `game_render`로 짧게 본다.

**제안**: (없음)

---

## 기울기

**사람 정의(원문)**
> 탄력 있게 쓰자

**언제 쓰나**
- 주로 드롭에 쓴다.
- 탄력 이징은 기울일 때보다 0°로 **튕기며 바로 설 때** 쓴다(되돌릴 때 OutElastic·OutBack).
- 사용자 미감("탄력 있게")을 따른 항목이다.

**이벤트 패턴**
1. MoveCamera rotation ±3~8°, 짧게 OutCubic.
2. rotation 0, 길게 OutElastic.

**레시피**
- `tiltBounce`. 인자: `deg`, `inBeats`, `inEase`, `beats`, `ease`, `to`, `count`, `every`, `stay`.
```json
{"op":"add","beat":<박>,"what":"tiltBounce"}
{"op":"add","beat":<박>,"what":"tiltBounce","params":{"count":4}}
```
- 두 번째 줄은 좌우로 번갈아 반복한다. 반복 간격은 기본 inBeats+beats다.
- 덜 튕기게 하려면 `"ease":"OutBack"`을 준다.

**기본값과 범위**

| 인자 | 기본값 | 근거 |
|---|---|---|
| deg | 5 | 기본값(화면 보고 조정). 10°를 넘게는 잘 쓰지 않는다 |
| inBeats / inEase | 0.5 정규화 박 / OutCubic | BPM 270에서 0.111초 |
| beats / ease | 2 정규화 박 / OutElastic | BPM 270에서 0.444초. 반복 간격 every도 정규화 박(기본 inBeats+beats), count는 횟수. 원문 "탄력 있게". 튕김이 보이려면 길어야 한다 |

**하지 말 것**
- plan의 `avoid`에 "회전"이 있으면 쓰지 않는다.
- 연타 구간에서 크게(10° 넘게) 기울이지 않는다.

**확인 방법**
- `game_strip`으로 박, +0.5, +1, +2.5박을 찍어 기울기와 복귀를 본다. 튕김은 `game_render`로 본다.

**제안**: (없음)

---

## 진동

**사람 정의(원문)**
> 흔들리는 빠른 느낌을 줄때 좋다, 진동이 짧아야 속도감을 잘 준다

**언제 쓰나**
- 주로 드롭의 **빠른 연타 위에 짧게** 쓴다. 드롭 진입 표지로는 쓰지 않는다.

**이벤트 패턴**
- ShakeScreen 하나를 짧게 쓰고 fadeOut을 켠다. 이징은 Linear다.

**레시피**
- `shakeShort`. 인자: `beats`, `maxSec`, `strength`, `intensity`, `fadeOut`, `ease`.
```json
{"op":"add","beat":<박>,"what":"shakeShort"}
{"op":"add","beat":<박>,"what":"shakeShort","params":{"strength":50}}
```
- 두 번째 줄은 "세게"일 때다. "약하게"는 `strength:20`이다.

**기본값과 범위**

| 인자 | 기본값 | 근거 |
|---|---|---|
| beats | 0.5 정규화 박 | BPM 270(=540 곡)에서 0.111초. 정규화 박이라 0.5박은 어느 곡이든 0.1~0.2초다(정규화 150~300 BPM; 120 BPM 곡 = 정규화 240 → 0.125초, 540 → 0.111초) |
| maxSec | 0.5초 | 초 단위라 정규화하지 않는다. 원문 "진동이 짧아야 속도감". 0.5초를 넘으면 잘라 주고 경고한다(정규화 박이라 기본 0.5박은 넘지 않고, beats 를 길게 줄 때만 걸린다). `maxSec:0`이면 자르지 않는다 |
| strength | 30 | 기본값(화면 보고 조정) |
| intensity | 150 | 기본값(화면 보고 조정) |
| fadeOut | true | 기본값 |

**하지 말 것**
- 1박 넘게 흔들지 않는다. 사용자가 "길게"나 "계속"이라고 말할 때만 길게 한다.
- 화면 밖 누름이나 긴 연타에서 세게 흔들지 않는다(가독성).
- 멀미를 피하려고 매 박마다 깔지 않는다.

**확인 방법**
- 흔들림은 사진 한 장으로 판단하지 않는다. `game_render`로 짧은 박 범위를 보거나, `game_strip`을 촘촘하게(0.1박 간격) 찍는다.

**참고**: PACL2 화면에서는 기본값 진동이 거의 안 보인다.

**제안**: (없음)

---

## 타일 기준

**사람 정의(원문)**
> 주로 낮은 분위기에서 타일이 일정한 방향으로 갈때 공보단 타일에 초점을 맞춰서 따라감

**언제 쓰나**
- **낮은 분위기**에 쓴다: intro·break·outro나 조용한 verse.
- 원문의 "타일이 일정한 방향으로 갈 때"(직선 트랙)를 따른다. `vfx_chart_profile`의 꺾임·트랙 범위로 직선 구간인지 본다.

**이벤트 패턴**
1. MoveCamera relativeTo Tile을 Linear로 천천히 쓴다.
2. 구간이 끝나면 relativeTo Player로 돌아온다.

**레시피**
- `cameraTileFollow`. 인자: `tiles`(필수), `every`, `position`, `zoom`, `ease`, `back`, `backBeats`, `backEase`, `stepBeats`.
```json
{"op":"add","beat":<낮은 구간 첫 타일 박>,"what":"cameraTileFollow","params":{"tiles":16,"every":2}}
```
- 카메라가 약 `every`타일 늦게 따라온다. 타일 위(angleOffset 0)에 놓인다.

**기본값과 범위**

| 인자 | 기본값 | 근거 |
|---|---|---|
| every | 1타일 | 타일 수라 정규화하지 않는다. 따라가기 각 단계 길이도 실제 타일 시간이라 그대로다. 임시 |
| ease | Linear | 기본값. 원문 "천천히 따라감" |
| back / backBeats / backEase | true / 1 정규화 박 / OutCubic | BPM 270에서 0.222초. 공으로 돌아올 때 Out 계열 |

**하지 말 것**
- 빠른 연타·급한 꺾임 구간에서는 쓰지 않는다. 카메라가 늦게 따라와 다음 타일이 화면 밖으로 나갈 수 있다(chart_profile 화면 밖 위험을 본다).

**확인 방법**
- `vfx_state_at`으로 구간 중간의 relativeTo를 본다.
- `game_strip`으로 구간 시작, 중간, 끝+backBeats를 찍어 공과 타일이 화면 안에 있는지 본다.
- 느낌은 `game_render`로 본다.

**제안**: (없음)
