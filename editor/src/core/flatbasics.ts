// 플랫 기본기 매크로 (사용자 원문: "플랫 느낌으로 단색 배경이 중앙에서 여러장 갈라지고 뭐, 물결모양(코사인) 층 쌓고 그런거").
//   shapePop  — 도형 장식들이 차례로 작게 → 크게 OutBack 으로 튀어나옴(사라지기 옵션)
//   lineSplit — deco_gen path --frames 의 선 프레임을 decorationImage 로 바꿔 선이 그려지고, 그 선을 따라 두 조각이 벌어짐
//   flatWipe  — 화면을 덮는 단색 면을 한 방향으로 밀어 지나가게 하는 전환(뒤에서 CustomBackground 색 교체 옵션)
// (조각 여러 장 벌리기·물결 층은 flatmotion.ts 의 bgSplit·waveLayers 몫.) 길이·간격 인자는 모두 정규화 박(NORM_TECH, macros.ts expand() 가
// duration·angleOffset 을 normK 배). 그림 재료는 vfx deco_gen (skills/adofai-effects/references/decorations.md §6~8).
// 매크로는 macros.ts MACROS 에 이름만 등록한다. 함수 선언(function)으로 둔 이유: macros.ts ↔ 이 파일이 서로 import 해도 어느 쪽을
// 먼저 읽든 이름이 준비돼 있게(호이스팅). 인자는 함수 몸통에서 req(a,'x') · opt(a,'x',…) 로만 읽는다(edit.ts macroArgs 가 소스에서 뽑음).
import { MoveDecorations, CustomBackground, OFFSET_K } from './macros.ts';
import type { Ctx } from './macros.ts';
import { num } from './util.ts';

type Ev = Record<string, any>;
type At = [number, number];
type Args = Record<string, any>;

function req(o: Args, k: string) {
  if (!(k in o) || o[k] === undefined) throw new TypeError(`missing required argument '${k}'`);
  return o[k];
}
function opt(o: Args, k: string, def: any) { return o[k] === undefined ? def : o[k]; }

export const FLAT_DEFAULTS = {
  shapePop: { gap: 1, order: 'asis', seed: 1, from: 0, beats: 0.5, ease: 'OutBack', outMode: 'shrink', outBeats: 0.25, outEase: 'InBack' },
  lineSplit: { beats: 0.5, angle: 0, open: 1, openBeats: 1, openEase: 'OutExpo', hold: 0 },
  flatWipe: { dir: 'lr', mode: 'through', beats: 1, hold: 0, ease: 'InOutQuart', fit: true },
};

/** tags as a list: ["a","b"] or "a b" */
function basicTags(v: any, k: string): string[] {
  const out = Array.isArray(v) ? v.map(String) : String(v ?? '').split(/\s+/).filter(Boolean);
  if (!out.length) throw new Error(`${k} 가 비었습니다`);
  return out;
}
/** deterministic shuffle (same generator as macros.ts shuffled) */
function basicShuffle(n: number, seed: number): number[] {
  let s = (Math.trunc(seed) >>> 0) || 1;
  const rnd = () => { s = (s + 0x6d2b79f5) >>> 0; let t = s; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
  const p = [...Array(n).keys()];
  for (let i = n - 1; i > 0; i--) { const j = Math.floor(rnd() * (i + 1)); [p[i], p[j]] = [p[j], p[i]]; }
  return p;
}
/** px per Camera unit for a decoration tag: Camera = x 96 · y 54 (x ±10 = 1920, y ±10 = 1080), CameraAspect = 54 both */
function camPx(ctx: Ctx, tag: string): [number, number] {
  const t = String(tag).split(/\s+/)[0];
  const d = ctx.level?.decorations.find((x) => String(x.tag ?? '').split(/\s+/).includes(t));
  return d?.relativeTo === 'CameraAspect' ? [54, 54] : [96, 54];
}
/** a screen-pixel vector (y up) -> MoveDecorations positionOffset for `tag` (Camera units, / OFFSET_K) */
function pxOffset(ctx: Ctx, tag: string, x: number, y: number): [number, number] {
  const [kx, ky] = camPx(ctx, tag);
  return [num(x / kx / OFFSET_K, 3), num(y / ky / OFFSET_K, 3)];
}
const rad = (deg: number) => (deg * Math.PI) / 180;
/** screen 1920x1080 extent along a unit direction at `deg` (visual, CCW from +x) */
const screenExtent = (deg: number) => 1920 * Math.abs(Math.cos(rad(deg))) + 1080 * Math.abs(Math.sin(rad(deg)));
const hasDecoTag = (ctx: Ctx, t: string) => !ctx.level || ctx.level.decorations.some((d) => String(d.tag ?? '').split(/\s+/).includes(t));

// ---------------------------------------------------------------- shapePop

/** 도형 장식(tags)이 gap 정규화 박마다(또는 offsets 목록) 차례로 from 배 크기 → 목표 크기(u · size · scale 중 하나)로 beats 동안
 *  ease(OutBack) 로 튀어나온다. hold 를 주면 다 튄 뒤 hold 박 지나 outMode(shrink 작아짐 · fade 흐려짐 · cut 바로 숨김)로 사라진다. */
export function m_shapePop(ctx: Ctx, at: At, a: Args): Ev[] {
  const D = FLAT_DEFAULTS.shapePop;
  const tags = basicTags(req(a, 'tags'), 'tags'), n = tags.length;
  const gap = Number(opt(a, 'gap', D.gap)), order = opt(a, 'order', D.order), offsets = opt(a, 'offsets', null);
  const frm = Number(opt(a, 'from', D.from)), beats = Number(opt(a, 'beats', D.beats)), ease = opt(a, 'ease', D.ease);
  const spin = opt(a, 'spin', null), hold = opt(a, 'hold', null), outMode = opt(a, 'outMode', D.outMode);
  const outBeats = Number(opt(a, 'outBeats', D.outBeats)), outEase = opt(a, 'outEase', D.outEase), color = opt(a, 'color', null);
  const u = opt(a, 'u', null), size = opt(a, 'size', null), scale = opt(a, 'scale', null), eventTag = opt(a, 'eventTag', '');
  const picks = [u, size, scale].filter((v) => v !== null).length;
  if (picks !== 1) throw new Error('shapePop: 목표 크기 u(1920px 화면 대비 %) · size(화면 가로 %, 레벨 필요) · scale(게임 값) 중 하나만 주세요');
  if (!['shrink', 'fade', 'cut'].includes(outMode)) throw new Error(`outMode 는 shrink(작아짐) · fade(흐려짐) · cut(바로 숨김) 입니다: ${outMode}`);
  if (!(frm >= 0 && frm < 1)) throw new Error(`from 은 목표 크기에 대한 비율 0~1 미만입니다(0 = 점에서 튀어나옴): ${frm}`);
  if (!(beats >= 0) || !(gap >= 0)) throw new Error('beats · gap 은 0 이상입니다');
  let delay: number[];   // 정규화 박 per tag
  if (offsets !== null) {
    if (!Array.isArray(offsets) || offsets.length !== n || offsets.some((x) => !(Number(x) >= 0))) throw new Error(`offsets 는 태그마다 하나씩(${n}개) 0 이상의 정규화 박 목록입니다`);
    delay = offsets.map(Number);
  } else {
    let rank: number[];
    if (order === 'asis') rank = tags.map((_, i) => i);
    else if (order === 'reverse') rank = tags.map((_, i) => n - 1 - i);
    else if (order === 'center') rank = tags.map((_, i) => Math.floor(Math.abs(2 * i - (n - 1)) / 2));
    else if (order === 'random') { const p = basicShuffle(n, opt(a, 'seed', D.seed)); rank = []; p.forEach((ti, k) => (rank[ti] = k)); }
    else throw new Error(`order 는 asis · reverse · center · random 입니다: ${order}`);
    delay = rank.map((r) => r * gap);
  }
  const out: Ev[] = [];
  tags.forEach((t, i) => {
    if (!hasDecoTag(ctx, t)) ctx.warnings.push(`shapePop: 태그 '${t}' 장식이 레벨에 없습니다`);
    const target: [number, number] = u !== null ? ctx.scale(u) : size !== null ? ctx.sizeScale(t, size) : (Array.isArray(scale) ? [Number(scale[0]), Number(scale[1])] : [Number(scale), Number(scale)]);
    const small: [number, number] = [num(target[0] * frm, 3), num(target[1] * frm, 3)];
    const d = delay[i] * 180;
    out.push(MoveDecorations(at, t, { d, visible: true, scale: small, rotationOffset: spin !== null ? -Number(spin) : null,
      opacity: outMode === 'fade' && hold !== null ? 100 : null, color: color !== null ? ctx.color(color) : null, eventTag }));
    out.push(MoveDecorations(at, t, { d, duration: beats, scale: target, rotationOffset: spin !== null ? 0 : null, ease: beats ? ease : 'Linear', eventTag }));
    if (hold !== null) {
      const d2 = d + (beats + Number(hold)) * 180;
      if (outMode === 'cut') out.push(MoveDecorations(at, t, { d: d2, visible: false, eventTag }));
      else {
        out.push(MoveDecorations(at, t, { d: d2, duration: outBeats, ...(outMode === 'shrink' ? { scale: [0, 0] } : { opacity: 0 }), ease: outBeats ? outEase : 'Linear', eventTag }));
        out.push(MoveDecorations(at, t, { d: d2 + outBeats * 180, visible: false, eventTag }));
      }
    }
  });
  return out;
}

// ---------------------------------------------------------------- lineSplit

/** 선 장식(tag)을 선 프레임 그림(images, 또는 prefix + frames → prefix-f01.png …)으로 차례로 바꿔 beats 동안 그리고,
 *  halves [앞쪽, 뒤쪽] 를 주면 hold 박 뒤 그 선의 양쪽으로 openBeats 동안 벌린다. angle = 선 방향(화면 기준 반시계 °, 0 = 가로).
 *  halves[0] = 선의 왼쪽 법선 쪽(가로 선이면 위, 세로 선 90° 면 왼쪽) = deco_gen split --mode diagonal --count 2 --angle <angle> 의 첫 조각. */
export function m_lineSplit(ctx: Ctx, at: At, a: Args): Ev[] {
  const D = FLAT_DEFAULTS.lineSplit;
  const tag = req(a, 'tag'), eventTag = opt(a, 'eventTag', '');
  let images = opt(a, 'images', null);
  const prefix = opt(a, 'prefix', null), frames = opt(a, 'frames', null);
  if (images === null) {
    if (prefix === null || frames === null) throw new Error('lineSplit: images(프레임 그림 목록) 또는 prefix + frames(deco_gen path --frames 의 이름, 예 "deco/cut" + 12 → deco/cut-f01.png …) 가 필요합니다');
    const N = Math.trunc(Number(frames));
    if (!(N >= 2 && N <= 240)) throw new Error(`frames 는 2~240 입니다: ${frames}`);
    const w = Math.max(2, String(N).length);
    images = Array.from({ length: N }, (_, j) => `${prefix}-f${String(j + 1).padStart(w, '0')}.png`);
  }
  if (!Array.isArray(images) || images.length < 2) throw new Error('lineSplit: images 는 2장 이상입니다');
  const beats = Number(opt(a, 'beats', D.beats)), angle = Number(opt(a, 'angle', D.angle)), halves = opt(a, 'halves', null);
  const open = Number(opt(a, 'open', D.open)), openBeats = Number(opt(a, 'openBeats', D.openBeats)), openEase = opt(a, 'openEase', D.openEase);
  const hold = Number(opt(a, 'hold', D.hold)), hideLine = opt(a, 'hideLine', halves !== null);
  if (!(beats >= 0)) throw new Error(`beats 는 0 이상입니다: ${beats}`);
  if (!hasDecoTag(ctx, tag)) ctx.warnings.push(`lineSplit: 선 태그 '${tag}' 장식이 없습니다 — vfx deco_gen path … --frames N --add --tag ${tag}`);
  const N = images.length, gap = beats / (N - 1);
  const out: Ev[] = [MoveDecorations(at, tag, { visible: true, decorationImage: images[0], eventTag })];
  for (let k = 1; k < N; k++) out.push(MoveDecorations(at, tag, { d: num(k * gap * 180, 4), decorationImage: images[k], eventTag }));
  const tOpen = (beats + hold) * 180;
  if (halves !== null) {
    const hs = basicTags(halves, 'halves');
    if (hs.length !== 2) throw new Error('halves 는 [선 왼쪽 법선 쪽 조각 태그, 반대쪽 태그] 2개입니다');
    // normal n = (-sin, cos); a half fully leaves the screen after moving half the screen's extent along n (+4% · 8px margin)
    const nx = -Math.sin(rad(angle)), ny = Math.cos(rad(angle)), L = (screenExtent(angle + 90) / 2) * 1.04 + 8;
    hs.forEach((h, i) => {
      if (!hasDecoTag(ctx, h)) ctx.warnings.push(`lineSplit: 조각 태그 '${h}' 장식이 없습니다 — vfx deco_gen split --mode diagonal --count 2 --angle ${angle} --add`);
      const s = i === 0 ? 1 : -1;
      out.push(MoveDecorations(at, h, { visible: true, positionOffset: [0, 0], eventTag }));
      out.push(MoveDecorations(at, h, { d: tOpen, duration: openBeats, positionOffset: pxOffset(ctx, h, s * nx * L * open, s * ny * L * open), ease: openBeats ? openEase : 'Linear', eventTag }));
    });
  }
  if (hideLine) out.push(MoveDecorations(at, tag, { d: tOpen, visible: false, eventTag }));
  return out;
}

// ---------------------------------------------------------------- flatWipe

const WIPE_DIRS: Record<string, number> = { lr: 0, rl: 180, bt: 90, tb: 270, 'bl-tr': 45, 'br-tl': 135, 'tr-bl': 225, 'tl-br': 315 };

/** 화면을 덮는 단색 면(tag, 기준 위치 = 화면 가운데)을 travel 방향으로 민다. mode in = 화면 밖 → 덮음, out = 덮음 → 반대쪽 밖,
 *  through = in · hold · out(지나가는 와이프). bg 를 주면 면이 화면을 다 덮은 순간(in·through: 다 들어온 때, out: 시작) 뒤로 CustomBackground.
 *  fit(기본) 이면 면 크기를 그 방향에서 화면을 덮는 크기로 맞추고(size, 레벨 필요), 대각선은 면을 진행 방향으로 돌린다. */
export function m_flatWipe(ctx: Ctx, at: At, a: Args): Ev[] {
  const D = FLAT_DEFAULTS.flatWipe;
  const tag = req(a, 'tag'), eventTag = opt(a, 'eventTag', ''), mode = opt(a, 'mode', D.mode), dir = opt(a, 'dir', D.dir);
  const angle0 = opt(a, 'angle', null), beats = Number(opt(a, 'beats', D.beats)), hold = Number(opt(a, 'hold', D.hold));
  const ease = opt(a, 'ease', D.ease), outEase = opt(a, 'outEase', ease), bg = opt(a, 'bg', null), color = opt(a, 'color', null);
  const fit = opt(a, 'fit', D.fit) !== false, dist = opt(a, 'dist', null);
  if (!['in', 'out', 'through'].includes(mode)) throw new Error(`mode 는 in(들어와 덮음) · out(덮은 면이 나감) · through(지나감) 입니다: ${mode}`);
  if (angle0 === null && !(dir in WIPE_DIRS)) throw new Error(`dir 는 ${Object.keys(WIPE_DIRS).join(' · ')} 입니다(또는 angle: 진행 방향 °, 0 = 오른쪽, 반시계): ${dir}`);
  if (!hasDecoTag(ctx, tag)) ctx.warnings.push(`flatWipe: 면 태그 '${tag}' 장식이 없습니다 — 단색 PNG 를 Camera 장식으로 position [0,0] 에 넣으세요(vfx macros flatWipe)`);
  const th = ((angle0 !== null ? Number(angle0) : WIPE_DIRS[dir]) % 360 + 360) % 360;
  const straight = Math.abs(th / 90 - Math.round(th / 90)) < 1e-9;
  // panel in its own axes: straight = not rotated, screen-sized; diagonal = x along travel, rotated by th (decoration rotation is CCW +)
  const rot = straight ? 0 : th;
  const along = screenExtent(th), across = screenExtent(th + 90);
  const [pw, ph] = straight ? [1920 * 1.04 + 16, 1080 * 1.04 + 16] : [along * 1.04 + 16, across * 1.04 + 16];
  const panelAlong = pw * Math.abs(Math.cos(rad(th - rot))) + ph * Math.abs(Math.sin(rad(th - rot)));
  const L = (panelAlong + along) / 2 + 8;   // centre → fully off-screen (px)
  const ux = Math.cos(rad(th)), uy = Math.sin(rad(th));
  const off = (s: number): [number, number] => {
    if (dist === null) return pxOffset(ctx, tag, s * ux * L, s * uy * L);
    const [kx, ky] = camPx(ctx, tag);   // dist in Camera units along the travel (Camera x 1 = 96px, y 1 = 54px)
    return [num(s * ux * Number(dist) * 96 / kx / OFFSET_K, 3), num(s * uy * Number(dist) * 54 / ky / OFFSET_K, 3)];
  };
  let scale: [number, number] | null = null;
  if (fit) {
    if (ctx.level) scale = ctx.sizeScale(tag, [num(pw / 1920 * 100, 3), num(ph / 1080 * 100, 3)]);
    else ctx.warnings.push('flatWipe: 레벨 정보가 없어 면 크기를 맞추지 않았습니다(fit) — 면이 화면을 덮는 크기인지 확인하세요');
  }
  const init = (o: Args) => MoveDecorations(at, tag, { visible: true, scale, rotationOffset: fit ? rot : null, color: color !== null ? ctx.color(color) : null, eventTag, ...o });
  const out: Ev[] = [];
  const bgEv = (d: number) => { if (bg !== null) out.push(CustomBackground(at, ctx.color(bg), { d, eventTag })); };
  if (mode === 'in' || mode === 'through') {
    out.push(init({ positionOffset: off(-1) }));
    out.push(MoveDecorations(at, tag, { duration: beats, positionOffset: [0, 0], ease: beats ? ease : 'Linear', eventTag }));
    bgEv(beats * 180);
  }
  if (mode === 'out' || mode === 'through') {
    const d = mode === 'through' ? (beats + hold) * 180 : 0;
    if (mode === 'out') { out.push(init({ positionOffset: [0, 0] })); bgEv(0); }
    out.push(MoveDecorations(at, tag, { d, duration: beats, positionOffset: off(1), ease: beats ? outEase : 'Linear', eventTag }));
    out.push(MoveDecorations(at, tag, { d: d + beats * 180, visible: false, eventTag }));
  }
  return out;
}

export const FLAT_BASIC_NAMES = ['shapePop', 'lineSplit', 'flatWipe'];

const NBF = ' 박 길이·간격 인자(beats·gap·offsets·hold·outBeats·openBeats)는 정규화 박(그 순간 타일 BPM 을 2^n 배로 [150, 300) 에 넣은 BPM 의 한 박)으로 읽습니다 — 넣는 위치(beat)는 레벨 박 그대로, beatUnit:"tile" 이면 그 타일 BPM 의 박.';
/** vfx macros 목록·도움말 (presets.ts 가 PRESETS 에 붙임). params = 기본값(vfx add 가 인자 밑에 깖) — 크기 인자는 넣지 않음 */
export const FLAT_PRESETS = [
  { name: 'shapePop', category: 'deco', label: '도형 팝(플랫)',
    desc: '도형 장식들(tags)이 gap박마다(또는 offsets: 태그마다 지연 박 목록) order(asis·reverse·center·random+seed) 순서로 from배(기본 0 = 점) → 목표 크기로 beats박 동안 ease(OutBack, 더 튕기게 OutElastic) 튀어나옵니다. 목표 크기는 u · size(화면 가로 %, deco_gen 권장 size) · scale 중 하나 필수. spin 을 주면 -spin° → 0 으로 돌며 등장, color 를 주면 그 색으로. hold 를 주면 다 튄 뒤 hold박 지나 outMode(shrink 작아짐 InBack · fade 흐려짐 · cut 바로 숨김)로 outBeats박 동안 사라지고 숨겨집니다(안 주면 남아 있음). 장식은 처음에 visible:false 로 두면 됩니다(매크로가 켬). 재료: vfx deco_gen shape <레벨> circle|star|diamond|heart … --add --tag s0 (도형마다 태그 하나). 렉: 태그마다 MoveDecorations 2개(사라지기 3개), 작은 텍스처라 가벼움.' + NBF,
    params: { ...FLAT_DEFAULTS.shapePop }, example: { tags: ['s0', 's1', 's2', 's3'], size: 6, gap: 0.5, order: 'center', hold: 2 } },
  { name: 'lineSplit', category: 'deco', label: '선 긋고 가르기(플랫)',
    desc: '선 장식(tag)의 그림을 프레임(images, 또는 prefix+frames → prefix-f01.png …)으로 차례로 바꿔 beats박 동안 선이 그려지고(마지막 프레임이 beats 에 옴), halves:[조각A, 조각B] 를 주면 hold박 뒤 선의 양쪽으로 openBeats박 동안 openEase(OutExpo) 로 벌립니다(open = 화면 밖까지 비율, 1 = 다 나감, 0.3 = 틈만). angle = 선 방향(화면 기준 반시계 °, 0 = 가로) — 조각A = 선의 왼쪽 법선 쪽(가로면 위, 세로 90 이면 왼쪽). hideLine(기본: halves 있으면 true) 이면 벌어질 때 선을 숨깁니다. 재료(색·두께는 deco_gen 인자): 선 프레임 = vfx deco_gen path $L --name cut --size 1920x24 --d "M0 12 L1920 12" --width 8 --color "#ffffff" --cap butt --frames 12 --add --tag cut --deco \'{"size":100,"depth":-20,"visible":false,"rotation":<angle>}\' (가는 캔버스로 텍스처를 작게; 굵기 --width px, 색 --color, 그라데이션 --gradient, 글로우 --glow), 조각 = vfx deco_gen split $L --mode diagonal --count 2 --angle <angle> --base <색> --add (가로 선 angle 0 은 stripes-h 2조각, 세로 90 은 stripes-v 2조각과 같음; 조각 태그는 deco_split_<mode>_1·_2). 렉: 프레임 수만큼 MoveDecorations + 조각 4개; 텍스처 = 프레임 N × (1920×24 ≈ 0.18MB) + 반쪽 조각 2장(split 2조각이면 각 1934×550 ≈ 4MB; 가로·세로 선이면 64×64 단색 PNG 를 size [101,51]·position (0,±5) 로 두 장 넣어 수 KB 로 줄일 수 있음).' + NBF,
    params: { ...FLAT_DEFAULTS.lineSplit }, example: { tag: 'cut', prefix: 'deco/cut', frames: 12, beats: 0.5, halves: ['deco_split_stripes_h_1', 'deco_split_stripes_h_2'], angle: 0, hold: 0.5, openBeats: 1 } },
  { name: 'flatWipe', category: 'deco', label: '단색 와이프(플랫)',
    desc: '화면을 덮는 단색 면(tag, Camera 장식 position [0,0])을 dir 방향(lr 좌→우 · rl · tb 위→아래 · bt · tl-br 대각 · tr-bl · bl-tr · br-tl, 또는 angle: 진행 방향 °, 0 = 오른쪽, 반시계)으로 밉니다. mode through(기본) = 화면 밖 → 덮음(beats박, ease) → hold박 → 반대쪽 밖(beats박, outEase) → 숨김, in = 들어와 덮고 멈춤, out = 덮은 상태에서 나감. bg 를 주면 면이 다 덮은 순간(in·through: 다 들어온 때, out: 시작) 뒤에서 CustomBackground 색을 바꿔 면이 걷히면 새 배경이 보입니다(배경 그림은 지움). fit(기본 true) 이면 면 크기를 그 방향에서 화면을 덮게 맞추고(size, vfx add·batch 에서만) 대각선은 면을 진행 방향으로 돌립니다; fit:false 면 크기·회전을 그대로 두고 dist(Camera 좌표, 진행 방향 거리)로 밀 거리를 줄 수 있습니다. color 로 면 색. maskWipe·iris 와 다른 점: 그것들은 마스크 장식(maskingType)의 크기를 0 → toU 로 키워 가운데서 모양(원·도형)이 열리는 방식이라 채움+마스크 두 장식과 마스킹 설정이 필요하고, flatWipe 는 마스킹 없이 단색 면 하나를 위치로 밀어 곧은 가장자리가 한 방향으로 지나가는 플랫 전환입니다. 재료: 단색 면 = vfx deco_gen split $L --mode stripes-h --count 1 --name panel --base <색> --add --tag wipe --deco \'{"visible":false,"depth":-50}\' (화면 크기 한 장: 파일은 약 10KB 지만 텍스처 메모리 약 8MB, vfx optimize --fix solid 로도 안 줄어듦), 가볍게는 64×64 흰 PNG(node editor/tools/letterbox-bars.ts $L --image flat_solid.png 가 레벨 폴더에 써 줌, 출력되는 막대 op 는 무시) 를 deco add {"image":"flat_solid.png","tag":"wipe","position":[0,0],"visible":false,"depth":-50,"color":"<색>ff"} — fit 이 크기를 맞춤. 렉: 이벤트 3~5개, 텍스처 단색 하나(64×64 면 16KB, 화면 크기면 8MB), 화면 한 장(대각은 약 2배) 덮는 그리기 1번.' + NBF,
    params: { ...FLAT_DEFAULTS.flatWipe }, example: { tag: 'wipe', dir: 'lr', mode: 'through', beats: 1, hold: 0.5, bg: '2d5bff' } },
];
