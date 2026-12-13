# plan.json 계약과 plan.md 틀

plan.json 은 레벨 옆(sections 파일과 같은 폴더)에 둔다. 필드는 더할 수 있지만 이름 변경·삭제는 하지 않는다(다른 도구 — `vfx comments sync --plan`, `vfx stage` — 가 이 이름으로 읽는다).

## 1. plan.json

```json
{
  "version": 1,
  "level": "<레벨 파일 이름>",
  "answersAreHypothetical": false,
  "theme": "몽환·우주",
  "concept": { "shapes": ["별", "원"], "note": "" },
  "references": [
    { "kind": "words", "value": "차갑게", "note": "" }
  ],
  "grade": "full",
  "avoid": ["강한 번쩍임"],
  "decos": [
    { "file": "star.png", "use": "드롭에서 박마다 튀기기", "sections": ["M3"] }
  ],
  "majors": {
    "M1": { "role": "해소", "feel": ["clean"], "intensity": 1, "look": "retro-calm-01", "camera": "약", "decoUse": "", "variation": "똑같이 반복", "defaults": ["camera"] },
    "M2": { "role": "축적", "feel": ["dreamy"], "intensity": 2, "look": "dream-rise-01", "camera": "약", "decoUse": "", "variation": "갈수록 세게", "defaults": [] },
    "M3": { "role": "폭발", "feel": ["glitch", "aggressive"], "intensity": 5, "techniques": ["letterbox", "zoomPunch"], "accent": { "pattern": "breakcore", "intensity": 5 }, "lookAxes": { "filters": 3, "random": 4 }, "look": "glitch-drop-01", "camera": "중", "decoUse": "star.png 박마다", "variation": "갈수록 세게", "defaults": [] }
  },
  "transitions": [
    { "from": "M2", "to": "M3", "kind": "화이트아웃", "strength": "강", "defaults": [] }
  ],
  "global": {
    "trackDefault": { "apply": true, "overwrite": false },
    "offhandMark": null
  },
  "defaultsUsed": ["majors.M1.camera"],
  "openQuestions": ["M4 아웃트로 길이를 줄일지"]
}
```

`feel`·`intensity`·`accent`·`lookAxes`·`look` 은 설계 메모다. 이 값을 이벤트로 바로 바꾸는 도구는 없다. AI가 메모를 보고 매크로·값으로 옮긴다(adofai-effects SKILL.md §4 "말을 값으로": 매크로 기본값에서 시작해 화면 보고 조정). 도구가 읽는 필드는 `vfx_comments sync` 의 주석 문구에 쓰는 `majors.<id>` 의 `role`·`look`·`feel`·`intensity` 와 `transitions[]` 이다.

| 필드 | 뜻 | 값 |
|---|---|---|
| `version` | 계약 버전 | 1 |
| `level` | 레벨 파일 이름 | 문자열 |
| `answersAreHypothetical` | 사용자가 가정으로 답했는지(시험 인터뷰) | bool |
| `theme` | 곡 테마 한 마디 | 문자열, 기본값이면 "" |
| `concept.shapes` | 반복해서 쓸 모양 | 문자열 목록 |
| `concept.note` | 콘셉트 메모 | 문자열 |
| `references[]` | 참고 자료 | `kind` = `own-map`·`permitted-map`·`words`·`image`, `value`(경로·단어), `note`(허락 여부·색 등). 남의 맵 따라 하기 없음(interview.md §8) |
| `grade` | 등급 | `low` / `full` |
| `avoid[]` | 피할 것 | 문자열 목록(번쩍임·회전·색 이름 등) |
| `decos[]` | 받은 장식 쓰임 | `file`, `use`, `sections`(대구간 id 목록) |
| `majors.<id>.role` | 역할 | `억제`·`축적`·`폭발`·`해소` |
| `majors.<id>.feel` | 느낌(앞이 우선, 설계 메모) | 목록: `clean`·`glitch`·`dreamy`·`aggressive`·`retro`·`pop` (깔끔·글리치·몽환·공격·레트로·귀여움/팝). 기본값이면 `[]`. 매크로 인자·색으로 옮긴다 |
| `majors.<id>.intensity` | 강도(설계 메모) | 정수 1~5 (1 아주 약하게 ~ 5 아주 세게). 기본값이면 역할로(폭발 3, 축적 2, 억제·해소 1). 매크로 기본값을 중간으로 보고 화면 보며 한 단계씩 옮긴다 |
| `majors.<id>.accent` | 강조 층(주로 드롭, 설계 메모) | `{ "pattern": 패턴 이름(예 "breakcore"·"basic"·"offbeat"·"sparse"), "intensity": 1~5 }`. 없으면 강조 층 없음. 박·반박 짧은 이펙트를 매크로(`flashPulse`·`zoomPulse`·`shakeShort` 등)로 옮긴다. 깜빡임은 1초 3회 이하 |
| `majors.<id>.lookAxes` | 룩의 두 축(설계 메모) | `{ "filters": 0~4 또는 "a-b", "random": 1~5 }`. filters = 동시에 켜 둘 긴 필터 개수, random = 흔한 조합에서 벗어나는 정도. 강도(`intensity`)와 다른 축이다. 기본값이면 `{ "filters": 1, "random": 1 }` 이고 `defaults` 에 `"lookAxes"` |
| `majors.<id>.look` | 룩 이름표(설계 메모) | 사람이 붙인 이름(예 `dream-drop-01`). 주석 문구에 들어갈 뿐이고, 필터·Bloom 은 직접 넣는다 |
| `majors.<id>.camera` | 카메라 강도 | `약`·`중`·`강`·`없음` |
| `majors.<id>.decoUse` | 이 구간 장식 쓰임 | 문자열 |
| `majors.<id>.variation` | 소구간 변주 | 문자열 |
| `majors.<id>.defaults` | 이 구간에서 기본값으로 채운 필드 이름 | 목록 |
| `majors.<id>.techniques` | 이 구간에 쓸 연출 기법 | 매크로 이름 목록(`letterbox`·`zoomPunch`·`tiltBounce`·`shakeShort`·`particleBurst`·`deco3dPull`·`cameraTileFollow` 등, 매크로가 없는 기법은 색인 이름 그대로 예 `"플랫 디자인"`). 기본값이면 `[]`. 색인은 adofai-effects references/techniques.md |
| `global.trackDefault` | 기본 타일 세팅 | `{ "apply": bool, "overwrite": bool }`. apply true = `trackDefault` 매크로(Fade·8·Fade·0, 기본값). overwrite 는 원래 맵에 설정·AnimateTrack 이 있는데 사용자가 바꾸기로 했을 때만 true. 값을 바꾸면 `"appear"`·`"beatsAhead"`·`"disappear"`·`"beatsBehind"` 를 더한다. 없으면 `{apply:true, overwrite:false}` 로 본다 |
| `global.offhandMark` | 왼손 표시 | `null`(기본, 넣지 않음) 또는 `{ "approved": true, "ranges": [[시작 박, 끝 박], …], "color": ""(빈 값 = 매크로 기본) }`. 사용자가 인터뷰에서 승인했을 때만 객체. 빠르고 손이 꼬이는 구간(`vfx_chart_profile`)이 있을 때만 묻는다 |
| `majors.<id>.scenes` | 사용자가 말한 장면(시간순, **설계의 중심**) | `[{ "id", "from", "to", "what", "sketch"? }]` — from·to 는 사용자 기준점과 박을 함께("박 190 (타일 315, 가속)") |
| `majors.<id>.userNotes` | 사용자 원문(그대로) | 문자열 목록 |
| `majors.<id>.colors` | 장면 색 | 자유 객체(background·track·… ). AI가 정한 것은 `defaultsUsed` 에 |
| `transitions[]` | 대구간 경계 | `from`, `to`, `kind`(화이트아웃·컷·페이드·…), `strength`(약·중·강), `defaults` |
| `defaultsUsed` | 기본값으로 채운 모든 칸의 경로 | `"majors.M1.camera"`, `"grade"`, `"transitions.0.kind"` 꼴 |
| `openQuestions` | 아직 못 정한 것 | 문자열 목록 |

- `majors` 의 키는 sections 파일의 대구간 id 와 같아야 한다. 구간을 다시 나누면 plan 의 키도 맞춘다(바뀐 키는 사용자에게 알림).
- 주석 문구(`vfx comments sync --plan`)는 이 필드로 만들어 그 대구간 첫 타일에 단다: `[direct] M3 드롭 · 역할 폭발 · 룩 glitch-drop-01 · 느낌 glitch·aggressive 5 · 전환 M2→M3 화이트아웃(강)` (역할·룩·느낌·강도·전환은 있을 때만).

## 2. plan.md 틀

```markdown
# 연출 설계 — <레벨 파일 이름>

- 단계: 2 전체 설계 (승인 대기)
- 테마: 몽환·우주 / 모양: 별, 원
- 등급: 풀이펙
- 피할 것: 강한 번쩍임
- 참고: 분위기 단어 "차갑게"
- 가정 답변: 아니오

## 장식
| 파일 | 쓰임 | 구간 |
|---|---|---|
| star.png | 드롭에서 박마다 튀기기 | M3 |

## 대구간
| id | 종류 | 박 | 마디 | 역할 | 느낌 | 강도 | 강조 층 | 룩 | 카메라 | 장식 | 기법 | 변주 |
|---|---|---|---|---|---|---|---|---|---|---|---|---|
| M1 | intro | 0–64 | 16 | 해소 | 깔끔 | 1 | — | retro-calm-01 | 약 (기본값) | — | — | 똑같이 반복 |
| M3 | drop | 128–256 | 32 | 폭발 | 글리치·공격 | 5 | 브레이크코어 5 | glitch-drop-01 | 중 | star.png 박마다 | 레터박스·줌 펀치 | 갈수록 세게 |

## 맵 전체
- 기본 타일 세팅: 적용(8박 전 서서히 생성, 0박 뒤 서서히 사라짐) (기본값)
- 왼손 표시: 안 함 (기본값)

## 전환
| 경계 | 종류 | 세기 |
|---|---|---|
| M2→M3 | 화이트아웃 | 강 |

## 기본값으로 채운 칸
- majors.M1.camera — 기본값(역할 해소 → 약)

## 남은 질문
- M4 아웃트로 길이를 줄일지

## 다음 단계
승인하면 3단계: plan 의 장면을 그대로 구현한 초안 하나를 만들어 영상으로 보여 드립니다(원하시면 매크로 인자·세기만 다르게 여러 사본으로 비교).
```

- `(기본값)` 표시는 `defaultsUsed` 에 있는 칸마다 붙인다.
- 곡명·제작자 이름은 쓰지 않는다(레벨 파일 이름만).
