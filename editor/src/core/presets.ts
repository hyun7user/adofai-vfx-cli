// Preset catalog: the gen/vfxgen macros (src/core/macros.ts) with Korean labels and starting values,
// plus event templates for "add event". Starting values come from how gen/storyboard.json uses
// each macro (values measured from real levels, COMPARISON.md 5장). Durations are beats at the
// floor's tile BPM; *Ms are milliseconds; u = % of a full-screen 1920x1080 picture.
// Values written "+1b" (until, offAt) are relative: the editor turns them into [floor, angle].
import { refdict } from './validate.ts';
import { ORDER, TECH_DEFAULTS, TECH_SOURCES, NORM_TECH } from './macros.ts';
import { FLAT_PRESETS } from './flatbasics.ts';
import { flatMotionPresets } from './flatmotion.ts';

/** params = starting values (vfx add merges them under the caller's args); example = a full call for help text
 *  when params alone would not run (pattern macros keep params to true defaults so nothing is filled in silently) */
export type Preset = { name: string; category: string; label: string; desc: string; params: Record<string, any>; example?: Record<string, any> };

export const PALETTE: Record<string, string> = {"INK": "0b0b0f", "PAPER": "f2f0e9", "LIME": "d4ff00", "YELLOW": "ffd400", "PINK": "ff2e63", "BLUE": "2d5bff", "ORANGE": "ff3b00"};

/** Decoration defaults measured for gen/storyboard.json (its decoDefaults): a screen-filling picture on the
 *  camera, hidden until shown. `u` = size in % of the screen width (100 = fills a 1920x1080 frame). */
export const DECO_DEFAULTS: Record<string, any> = {"floor": 0, "relativeTo": "Camera", "position": [0, 0], "pivotOffset": [0, 0], "rotation": 0, "lockRotation": true, "lockScale": true, "parallax": [0, 0], "parallaxOffset": [0, 0], "color": "ffffffff", "opacity": 100, "blendMode": "None", "maskingType": "None", "useMaskingDepth": false, "maskingFrontDepth": -1, "maskingBackDepth": -1, "visible": false, "u": 100, "imageSmoothing": true, "depth": -1};

export const PRESETS: Preset[] = [
 {
  "name": "cam",
  "category": "camera",
  "label": "카메라 이동",
  "desc": "MoveCamera 1개. 생략한 값은 그대로 둡니다.",
  "params": {
   "zoom": 300,
   "rotation": 0,
   "beats": 1,
   "ease": "OutExpo"
  }
 },
 {
  "name": "kick",
  "category": "camera",
  "label": "화면 킥",
  "desc": "회전 즉시값 → 0으로 탄성 복귀. mirror 태그 장식도 같이 기울입니다.",
  "params": {
   "deg": -6,
   "ret": 1,
   "ease": "OutElastic",
   "mirror": []
  }
 },
 {
  "name": "zoomPulse",
  "category": "camera",
  "label": "줌 맥박",
  "desc": "줌을 from으로 순간 이동 후 to로 복귀. 기본값(270→300)은 레벨 줌 300 기준이라, vfx add·batch에서 from/to를 안 주면 settings.zoom/300 배로 맞춥니다(줌 180이면 162→180).",
  "params": {
   "from": 270,
   "to": 300,
   "beats": 1,
   "ease": "OutCirc"
  }
 },
 {
  "name": "zoomPump",
  "category": "camera",
  "label": "줌 펌프",
  "desc": "이전 타일 끝에서 pre로 당겼다가 이 박에 peak로 튕깁니다. 기본값(255/300)은 레벨 줌 300 기준이라, vfx add·batch에서 pre/peak를 안 주면 settings.zoom/300 배로 맞춥니다(줌 180이면 153/180).",
  "params": {
   "pre": 255,
   "peak": 300,
   "preLeadSec": 0.43,
   "ret": 1,
   "ease": "OutElastic"
  }
 },
 {
  "name": "zoomStairs",
  "category": "camera",
  "label": "줌 계단",
  "desc": "gapDeg마다 줌을 step씩 끊어서 바꿉니다.",
  "params": {
   "from": 290,
   "to": 230,
   "step": 10,
   "gapDeg": 45
  }
 },
 {
  "name": "zoomPunchCut",
  "category": "camera",
  "label": "줌 펀치 컷",
  "desc": "줌을 cut으로 순간 이동 → to로 복귀(드롭용).",
  "params": {
   "cut": 200,
   "to": 300,
   "beats": 2,
   "ease": "OutExpo",
   "relativeTo": "Player"
  }
 },
 {
  "name": "shake",
  "category": "camera",
  "label": "화면 흔들기",
  "desc": "ShakeScreen 1개.",
  "params": {
   "strength": 20,
   "intensity": 200,
   "beats": 0.92,
   "ease": "Linear",
   "fadeOut": false
  }
 },
 {
  "name": "glitchBurst",
  "category": "filter",
  "label": "글리치 버스트",
  "desc": "bingsu: Glitch1+TV_Distorted에 Glow를 gapMs마다 깜빡임. umma: VHS+Glitch3(세서 글자가 안 읽힐 수 있음).",
  "params": {
   "style": "bingsu",
   "toggles": 8,
   "gapMs": 45
  }
 },
 {
  "name": "blip",
  "category": "filter",
  "label": "필터 블립",
  "desc": "한 프레임 남짓 켰다 끄기. kind: mozaic / edge / glitch.",
  "params": {
   "kind": "mozaic"
  }
 },
 {
  "name": "dirBlur",
  "category": "filter",
  "label": "방향 블러",
  "desc": "Blur_Dithering2x2를 distance로 켜고 0으로 풀었다가 offAt에 끕니다.",
  "params": {
   "distance": [
    1222,
    0
   ],
   "beats": 0.5,
   "offAt": "+1b"
  }
 },
 {
  "name": "frameDrop",
  "category": "filter",
  "label": "프레임 끊기",
  "desc": "SetFrameRate를 켜고 until에 끕니다.",
  "params": {
   "fps": 24,
   "until": "+1b"
  }
 },
 {
  "name": "resetBlock",
  "category": "filter",
  "label": "전부 리셋",
  "desc": "태그 숨기기 + 필터·블룸·플래시·프레임레이트·흔들림·카메라 리셋.",
  "params": {
   "hideTags": [
    "태그"
   ],
   "track": null
  }
 },
 {
  "name": "flashPulse",
  "category": "flash",
  "label": "플래시",
  "desc": "Flash 1개(시작색·불투명도 → 끝색·불투명도).",
  "params": {
   "plane": "Foreground",
   "startColor": "ffffff",
   "start": 100,
   "endColor": "ffffff",
   "end": 0,
   "beats": 0.5,
   "ease": "OutCubic"
  }
 },
 {
  "name": "bloomPunch",
  "category": "bloom",
  "label": "블룸 펀치",
  "desc": "Bloom을 intensity로 켜고 to로 줄입니다.",
  "params": {
   "intensity": 1555,
   "to": 100,
   "beats": 2,
   "ease": "OutCirc",
   "color": "ffffff"
  }
 },
 {
  "name": "bg",
  "category": "bg",
  "label": "배경색",
  "desc": "CustomBackground 색 바꾸기.",
  "params": {
   "color": "0b0b0f"
  }
 },
 {
  "name": "show",
  "category": "deco",
  "label": "장식 보이기",
  "desc": "태그(그룹) 보이기. 여러 태그는 이벤트 1개로 묶습니다.",
  "params": {
   "tags": [
    "태그"
   ]
  }
 },
 {
  "name": "hide",
  "category": "deco",
  "label": "장식 숨기기",
  "desc": "태그(그룹) 숨기기.",
  "params": {
   "tags": [
    "태그"
   ]
  }
 },
 {
  "name": "md",
  "category": "deco",
  "label": "장식 이동",
  "desc": "MoveDecorations 1개. 크기는 u(1920px 이미지가 화면을 채우는 값 = 100), size(화면 가로 대비 %; [가로%, 세로%]는 화면 가로·세로 대비, Camera 장식, 이미지 크기와 settings.zoom으로 환산, vfx add·batch 전용), scale(게임 값 그대로) 중 하나 — 셋 다 주지 않으면 크기는 그대로(예시의 u는 넣지 않음). rotationOffset, positionOffset(units \"screen\"이면 장식 position 단위로 받아 1.5로 나눔: Camera 장식은 positionOffset이 1.5배로 적용됨), opacity, color, visible.",
  "params": {
   "tag": "태그",
   "u": [
    100,
    100
   ],
   "beats": 0.5,
   "ease": "OutExpo"
  }
 },
 {
  "name": "stagger",
  "category": "deco",
  "label": "차례로 움직이기",
  "desc": "tags 장식들에 같은 MoveDecorations를 gap박씩 늦춰 차례로 줍니다. order: asis(순서대로) · reverse · center(가운데부터 바깥으로, 대칭 쌍은 동시에) · random(seed로 고정). 동작 인자는 md와 같음(beats, ease, positionOffset, rotationOffset, u/size/scale, opacity, color, visible, units). init = 각 장식이 움직이기 직전에 바로 줄 상태(md 인자, 예: {\"visible\":true,\"size\":0}). ease 기본 OutExpo.",
  "params": {
   "gap": 0.125,
   "order": "asis",
   "ease": "OutExpo"
  },
  "example": {
   "tags": [
    "p0",
    "p1",
    "p2",
    "p3"
   ],
   "gap": 0.125,
   "order": "center",
   "init": {
    "visible": true,
    "size": 0
   },
   "size": 8,
   "beats": 0.6,
   "ease": "OutBack"
  }
 },
 {
  "name": "spinSteps",
  "category": "deco",
  "label": "단계 회전",
  "desc": "tag 장식을 every박마다 step도씩 count번 돌립니다. 각 단계는 beats박 동안 ease(기본 OutBack 0.5박). rotationOffset은 절대값이라 from(기본 0)부터 누적합니다(from + step, from + 2·step, …). tag에 공백으로 여러 태그.",
  "params": {
   "every": 1,
   "from": 0,
   "beats": 0.5,
   "ease": "OutBack"
  },
  "example": {
   "tag": "s0",
   "step": 45,
   "count": 7,
   "every": 1,
   "beats": 0.5,
   "ease": "OutBack"
  }
 },
 {
  "name": "everyBeat",
  "category": "deco",
  "label": "박마다 반복",
  "desc": "tag 장식에 같은 동작을 every박마다 count번 줍니다. alternate = {필드: [값…]}로 매번 값을 차례로 바꾸고(예: {\"positionOffset\":[[0,1],[0,-1]]}), flip=true면 홀수 번째 rotationOffset 부호를 뒤집습니다. 펄스는 init(순간 크게) + 동작(작게 복귀). 동작 인자는 md와 같음(beats, ease, positionOffset, rotationOffset, u/size/scale, opacity, color, visible, units). init = 각 장식이 움직이기 직전에 바로 줄 상태(md 인자, 예: {\"visible\":true,\"size\":0}).",
  "params": {
   "every": 1,
   "ease": "OutExpo"
  },
  "example": {
   "tag": "r0",
   "count": 4,
   "every": 2,
   "init": {
    "size": 17
   },
   "size": 12,
   "beats": 1,
   "ease": "OutCirc"
  }
 },
 {
  "name": "grid",
  "category": "deco",
  "label": "격자 배치",
  "desc": "tags 장식(보통 모두 같은 자리에 있는 것)을 positionOffset으로 cols×rows 격자 칸에 옮깁니다(왼쪽 위부터 행 순서, center 기준, 간격 dx·dy). stagger = 가운데에서 1칸 멀어질 때마다 늦출 박. units: \"raw\"(기본, positionOffset 그대로) · \"screen\"(dx·dy·center를 Camera 장식 position 단위로 받아 1.5로 나눔; 화면 = 가로 20 × 세로 20 단위라 정사각 격자는 dy = dx×16/9). beats 기본 1, ease 기본 OutExpo. 동작 인자는 md와 같음(beats, ease, positionOffset, rotationOffset, u/size/scale, opacity, color, visible, units). init = 각 장식이 움직이기 직전에 바로 줄 상태(md 인자, 예: {\"visible\":true,\"size\":0}).",
  "params": {
   "beats": 1,
   "ease": "OutExpo",
   "units": "raw",
   "stagger": 0
  },
  "example": {
   "tags": [
    "g0",
    "g1",
    "g2",
    "g3",
    "g4",
    "g5"
   ],
   "cols": 3,
   "dx": 3,
   "dy": 4,
   "units": "screen",
   "stagger": 0.08,
   "init": {
    "visible": true,
    "positionOffset": [
     0,
     0
    ]
   }
  }
 },
 {
  "name": "ring",
  "category": "deco",
  "label": "원 배치",
  "desc": "tags 장식을 positionOffset으로 원(rx·ry 주면 타원) 위 같은 간격 점에 옮깁니다. start = 첫 장식 각도(도, 기본 90 = 위, 반시계 방향), center 기준, stagger = 장식마다 늦출 박. units는 grid와 같음; Camera 장식은 세로 단위가 짧아 화면에서 원으로 보이려면 ry = radius×16/9. beats 기본 1, ease 기본 OutExpo. 동작 인자는 md와 같음(beats, ease, positionOffset, rotationOffset, u/size/scale, opacity, color, visible, units). init = 각 장식이 움직이기 직전에 바로 줄 상태(md 인자, 예: {\"visible\":true,\"size\":0}).",
  "params": {
   "start": 90,
   "beats": 1,
   "ease": "OutExpo",
   "units": "raw",
   "stagger": 0
  },
  "example": {
   "tags": [
    "o0",
    "o1",
    "o2",
    "o3",
    "o4",
    "o5"
   ],
   "radius": 4,
   "ry": 7.11,
   "units": "screen",
   "stagger": 0.05,
   "init": {
    "visible": true
   }
  }
 },
 {
  "name": "imageSwap",
  "category": "deco",
  "label": "이미지 교체",
  "desc": "장식 이미지를 바꿉니다.",
  "params": {
   "tag": "태그",
   "image": "파일.png"
  }
 },
 {
  "name": "imageSequence",
  "category": "deco",
  "label": "이미지 시퀀스",
  "desc": "gapMs마다 이미지를 차례로 교체(프레임 애니메이션).",
  "params": {
   "tag": "태그",
   "images": [
    "a.png",
    "b.png"
   ],
   "gapMs": 32
  }
 },
 {
  "name": "typeOn",
  "category": "deco",
  "label": "한 글자씩",
  "desc": "gapDeg마다 태그를 하나씩 보이기.",
  "params": {
   "tags": [
    "글자1",
    "글자2"
   ],
   "gapDeg": 45
  }
 },
 {
  "name": "strobeReveal",
  "category": "deco",
  "label": "스트로브 등장",
  "desc": "태그마다 보임/숨김을 gapMs로 반복하며 등장(slam: 크기 쾅).",
  "params": {
   "tags": [
    "글자1",
    "글자2"
   ],
   "steps": 5,
   "gapMs": 27.17,
   "staggerMs": 50,
   "slam": {
    "from": [
     200,
     200
    ],
    "to": [
     100,
     100
    ],
    "beats": 0.5,
    "ease": "OutExpo"
   }
  }
 },
 {
  "name": "maskWipe",
  "category": "deco",
  "label": "마스크 와이프",
  "desc": "채움+마스크를 보이고 마스크를 0 → toU로 키웁니다.",
  "params": {
   "fillTag": "채움태그",
   "maskTag": "마스크태그",
   "toU": 300,
   "beats": 0.25,
   "ease": "OutExpo"
  }
 },
 {
  "name": "iris",
  "category": "deco",
  "label": "아이리스",
  "desc": "원형 마스크(+링)를 열어 장면 전환.",
  "params": {
   "fillTag": "채움태그",
   "maskTag": "마스크태그",
   "ringTag": null,
   "toU": 230,
   "beats": 1.5,
   "ease": "OutExpo"
  }
 },
 {
  "name": "tilePop",
  "category": "track",
  "label": "타일 팝",
  "desc": "범위 타일을 색칠하고 scale from → 100 탄성. range는 이 이벤트의 타일 기준(ThisTile): [0,5] = 이 타일부터 5칸 앞까지.",
  "params": {
   "range": [
    0,
    5
   ],
   "color": "0b0b0f",
   "style": "Neon",
   "from": [
    25,
    400
   ],
   "beats": 1,
   "ease": "OutElastic"
  }
 },
 {
  "name": "recolorRange",
  "category": "track",
  "label": "트랙 색",
  "desc": "RecolorTrack 범위 색·스타일. range는 이 이벤트의 타일 기준(ThisTile): [0,24] = 이 타일부터 24칸 앞까지.",
  "params": {
   "range": [
    0,
    24
   ],
   "color": "f2f0e9",
   "style": "Standard",
   "colorType": "Single"
  }
 },
 {
  "name": "recolorProgress",
  "category": "track",
  "label": "진행 트랙 색",
  "desc": "현재 타일 NeonLight + 앞 ahead개 Neon (이 이벤트의 타일 기준).",
  "params": {
   "ahead": 4,
   "color": "f2f0e9"
  }
 },
 {
  "name": "repeat",
  "category": "other",
  "label": "반복",
  "desc": "RepeatEvents: 이 타일의 eventTag 이벤트를 interval 박마다 repetitions번 더.",
  "params": {
   "eventTag": "태그",
   "repetitions": 3,
   "interval": 4
  }
 },
 {
  "name": "raw",
  "category": "other",
  "label": "원시 이벤트",
  "desc": "이벤트 JSON 하나를 그대로 넣습니다(floor·angleOffset은 자동).",
  "params": {
   "event": {
    "eventType": "EditorComment",
    "comment": "메모"
   }
  }
 }
];

// technique macros (macros.ts TECH_DEFAULTS): params = the defaults (DB p25~p75 unless the user's words say otherwise), desc ends with where they came from
const NB = ' 박 길이·간격 인자는 정규화 박으로 읽습니다(그 순간 타일 BPM 을 2^n 배로 [150, 300) 에 넣은 BPM 의 180° 한 타일 = 60/정규화BPM 초; 예 540 BPM → 270 이라 0.5박 ≈ 0.111초, 120 → 240) — 넣는 위치(beat)는 레벨 박 그대로, beatUnit:"tile" 이면 예전처럼 그 타일 BPM 의 박.';
const T = TECH_DEFAULTS, src = (n: string) => (NORM_TECH.has(n) ? NB : '') + ` 기본값 출처: ${TECH_SOURCES[n]}.`;
PRESETS.push(
  { name: 'letterbox', category: 'deco', label: '레터박스',
    desc: '검은 막대 2개(tag_a 위/왼쪽, tag_b 아래/오른쪽)를 화면 가장자리에서 밀어 넣거나 빼서 화면을 좁히고 넓힙니다. axis h = 위아래, v = 좌우. thickness = 막대 하나가 가리는 화면 %(h는 세로, v는 가로, 0~50). mode in = 화면 밖(또는 from)→thickness, out = 지금(또는 from)→화면 밖, narrow = 지금 두께→thickness(넓히기·좁히기, from 주면 거기서 시작), pulse = 순간 thickness → hold박 뒤 beats박 동안 from(기본 0)으로. 막대 장식은 먼저 넣어야 합니다: node tools/letterbox-bars.ts <레벨> [--axis h|v --tag lb --color 000000] (단색 PNG를 레벨 폴더에 쓰고 vfx batch 로 넣을 deco.add 를 출력). Camera 좌표 규칙(y ±10 = 화면 세로, positionOffset 1.5배 보정)을 따릅니다. 넣는 곳은 구간 경계 직후 0~4박이 흔합니다(드롭 첫 박 고정은 드묾). 시네마(2.35:1) 느낌은 thickness 12, 바로 켜기는 beats 0.' + src('letterbox'),
    params: { ...T.letterbox }, example: { tag: 'lb', axis: 'h', mode: 'in', thickness: 15, beats: 2, ease: 'OutCirc' } },
  { name: 'zoomPunch', category: 'camera', label: '빨려들어갔다 올라오기',
    desc: 'inBeats박 동안 inEase로 zoom까지 확대하며 카메라를 drop칸 아래로(낙하 느낌, rotation 주면 같이 기울임) → ret박 동안 ease(OutBack, 더 튕기게는 OutElastic)로 to 줌·제자리로 튕겨 복귀. zoom·to 기본값은 settings.zoom을 따라 바뀝니다(300 기준 210/300). position은 지금 relativeTo 기준이라 카메라를 따로 옮겨 둔 구간이면 drop:0.' + src('zoomPunch'),
    params: { ...T.zoomPunch }, example: { zoom: 210, drop: 1, inBeats: 1, ret: 1.5, ease: 'OutBack' } },
  { name: 'tiltBounce', category: 'camera', label: '기울기(탄력)',
    desc: '카메라를 deg도 기울였다가(inBeats 0 = 순간, 아니면 inEase) beats박 동안 ease(OutElastic, 덜 튕기게는 OutBack)로 to(기본 0)로 돌아옵니다. count>1이면 every박마다(기본 inBeats+beats, stay면 beats) 방향을 번갈아 반복. stay:true면 돌아오지 않고 beats박 동안 deg로 기울어 머뭅니다.' + src('tiltBounce'),
    params: { ...T.tiltBounce }, example: { deg: 5, inBeats: 0.5, beats: 2, ease: 'OutElastic', count: 2 } },
  { name: 'shakeShort', category: 'camera', label: '짧은 진동',
    desc: '짧은 ShakeScreen 하나(beats박, strength 세기, intensity 강도, fadeOut). 길게 흔들수록 속도감이 줄어드니 길이를 늘리기보다 세기로 조절합니다(세게 strength 50, 약하게 20). 느린 곡에서 beats가 maxSec초(기본 0.5)를 넘으면 maxSec초로 줄이고 경고합니다(maxSec 0 = 자르지 않음).' + src('shakeShort'),
    params: { ...T.shakeShort }, example: { beats: 0.5, strength: 50 } },
  { name: 'deco3dPull', category: 'deco', label: '3D 끌어오기',
    desc: 'tag 장식을 멀리(작게 from, fromOffset 소실점, 투명)에서 가까이(크게 to, toOffset)로 beats박 동안 끌어와 z축 이동처럼 보이게 합니다. from·to = 화면 가로 %(size, 레벨 이미지 크기 필요), fromOffset·toOffset = Camera 화면 좌표(1.5배 보정함), spin = 회전, fade = 투명→불투명. fromDepth·toDepth를 주면 그리는 순서(작을수록 앞)도 바꿉니다(기본은 안 건드림). 원근은 가까울수록 빨라지므로 In 계열 이징이 자연스럽습니다.' + src('deco3dPull'),
    params: { ...T.deco3dPull }, example: { tag: 'z0', from: 7, to: 30, beats: 4, ease: 'InExpo', fromOffset: [0, 1] } },
  { name: 'particleBurst', category: 'deco', label: '파티클 뿌리기',
    desc: '같은 이미지 장식 여러 개(tags)를 center에서 시드(seed)로 흩뿌립니다: 각자 반경 spread(화면 좌표)의 50~100%, 방향은 고르게+흔들림, 회전 ±spin, fade면 사라짐. 색: color를 주면 그 색, 아니면 colorMode — similar = 배경과 비슷한 색(어울림), accent = 보색·강조색(눈길). 기준 배경색은 bg, 없으면 그 순간의 배경(settings·CustomBackground): 배경 그림이 있으면 그림의 주된 색(hue 히스토그램 최빈 칸 평균, imageColor 곱; PNG 만 — JPEG 등은 경고 후 배경색), 없으면 배경색. 이미지는 deco-gen 의 sparkle·glow·star 등(node tools/deco-gen.ts help), 크기는 u/size(처음 순간에 적용).' + src('particleBurst'),
    params: { ...T.particleBurst }, example: { tags: ['p0', 'p1', 'p2', 'p3', 'p4', 'p5', 'p6', 'p7', 'p8', 'p9'], spread: 6, colorMode: 'accent', seed: 3, beats: 2 } },
  { name: 'trackDefault', category: 'track', label: '기본 타일 세팅',
    desc: '레벨 설정을 바꿉니다(이벤트 없음): 타일이 beatsAhead박 전에 appear(Fade)로 서서히 생기고 beatsBehind박 뒤 disappear(Fade)로 서서히 사라짐(trackAnimation·beatsAhead·trackDisappearAnimation·beatsBehind). 원래 맵에 생성·사라짐 설정이나 AnimateTrack이 있으면 경고만 하고 바꾸지 않습니다 — 인터뷰에서 물어보고 바꾸기로 했을 때만 overwrite:true. 넣는 박과 상관없이 맵 전체 설정입니다.' + src('trackDefault'),
    params: { appear: T.trackDefault.trackAnimation, beatsAhead: T.trackDefault.beatsAhead, disappear: T.trackDefault.trackDisappearAnimation, beatsBehind: T.trackDefault.beatsBehind }, example: { beatsAhead: 8, beatsBehind: 0 } },
  { name: 'cameraTileFollow', category: 'camera', label: '타일 기준 카메라',
    desc: '그 타일부터 tiles개 타일 동안 카메라가 공 대신 타일을 따라갑니다: every타일마다 MoveCamera relativeTo Tile(position 오프셋, ease Linear)을 놓고 다음 지점까지의 박을 duration으로 채워 부드럽게 이어 갑니다(카메라가 약 every타일 늦게 따라옴). zoom은 첫 이벤트에만. 끝에서 backBeats박 동안 relativeTo Player로 복귀(back:false면 안 함). 타일 위(angleOffset 0)에 놓이고, 레벨 정보가 없으면 stepBeats(기본 every박)를 씁니다. 낮은 분위기·타일이 한 방향으로 갈 때.' + src('cameraTileFollow'),
    params: { ...T.cameraTileFollow }, example: { tiles: 16, every: 2, ease: 'Linear' } },
  { name: 'offhandMark', category: 'track', label: '왼손 표시(승인 후에만)',
    desc: '엇박 타일에 다른 색을 칠해 손 배분을 보여 줍니다(RecolorTrack, gapLength로 gap개씩 건너뜀). 기본은 쓰지 않습니다: 빠른 곡·손이 꼬이는 패턴일 때 인터뷰에서 물어보고 사용자가 승인했을 때만 approved:true 로 넣습니다. range = [시작, 끝] 이 타일 기준 상대 타일, parity odd = 두 번째 타일부터(기본), even = 첫 타일부터. style은 기본 settings.trackStyle. 엇박이 번갈아 오지 않는 구간은 범위를 나눠 넣습니다.' + src('offhandMark'),
    params: { ...T.offhandMark }, example: { approved: true, range: [0, 31], color: 'ff6b6b', parity: 'odd' } },
);

PRESETS.push(...FLAT_PRESETS);   // 플랫 기본기 매크로 (flatbasics.ts)
PRESETS.push(...flatMotionPresets());   // 배경 갈라지기·물결 층 (flatmotion.ts)

// ------------------------------------------------------------------ event templates
// most frequent v19 key set of each event type (refdict.json), keys in the game's order, simple defaults

const FIRST = ['floor', 'eventType'], TAIL = ['angleOffset', 'ease', 'eventTag'];
const DEFAULTS: Record<string, any> = {
  duration: 0, ease: 'Linear', angleOffset: 0, eventTag: '', plane: 'Foreground', enabled: true, intensity: 100,
  disableOthers: false, color: 'ffffff', startColor: 'ffffff', endColor: 'ffffff', startOpacity: 100, endOpacity: 0,
  relativeTo: 'Player', visible: true, threshold: 50, strength: 100, fadeOut: true, frameRate: 24, tag: '',
  filter: 'Grayscale', startTile: [0, 'ThisTile'], endTile: [0, 'ThisTile'], gapLength: 0, comment: '',
  repetitions: 1, interval: 1, repeatType: 'Beat', floorCount: 1, executeOnCurrentFloor: false,
  parallaxOffset: [null, null], targetType: 'Camera', targetTag: '', filterProperties: {},
};

let _templates: Record<string, Record<string, any>> | null = null;
export function templates(): Record<string, Record<string, any>> {
  if (_templates) return _templates;
  const out: Record<string, Record<string, any>> = {};
  for (const [et, E] of Object.entries(refdict.events)) {
    const ks = E.keysets.find((k) => k.v19) || E.keysets[0];
    if (!ks) continue;
    const keys = ks.keys;
    const order = (ORDER[et] || '').split(' ').filter(Boolean);
    const sorted = [...FIRST.filter((k) => keys.includes(k)), ...order.filter((k) => keys.includes(k) && !FIRST.includes(k))];
    for (const k of keys) if (!sorted.includes(k) && !TAIL.includes(k)) sorted.push(k);
    for (const k of TAIL) if (keys.includes(k) && !sorted.includes(k)) sorted.push(k);
    const t: Record<string, any> = {};
    for (const k of sorted) {
      if (k === 'eventType') { t[k] = et; continue; }
      if (k === 'floor') { t[k] = 0; continue; }
      if (k in DEFAULTS) { t[k] = structuredClone(DEFAULTS[k]); continue; }
      const F = E.fields[k];
      const ty = F ? (F.v19types[0] || F.types[0] || 'str') : 'str';
      if (ty === 'str') t[k] = F?.values?.[0] ?? '';
      else if (ty === 'bool') t[k] = false;
      else if (ty === 'int' || ty === 'float') t[k] = 0;
      else if (ty === 'list') t[k] = F.elem.length === 1 && F.elem[0] === 'null' ? [null, null] : [0, 0];
      else if (ty === 'dict') t[k] = {};
      else t[k] = null;
    }
    out[et] = t;
  }
  return (_templates = out);
}
