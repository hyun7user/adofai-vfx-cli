// Storyboard macros -> ADOFAI version-19 events: a line-by-line port of gen/vfxgen/macros.py.
// Field sets and field order follow the game's v19 files (checked by validate.ts). Conventions:
//   duration = beats at the floor's tile bpm, angleOffset = degrees (180 = 1 beat)
//   colours = hex without '#', ease = names, omitted properties = keep
//   MoveDecorations always carries "parallaxOffset": [null, null] (what the editor writes)
// Macro signature: fn(ctx, at, args) -> events, at = [floor, deg].
import { num, vec, pyIntRound } from './util.ts';
import { Chart } from './timing.ts';
import { normBpm } from './normbeat.ts';
import { m_shapePop, m_lineSplit, m_flatWipe } from './flatbasics.ts';   // 플랫 기본기 매크로 (flatbasics.ts)
import { m_bgSplit, m_waveLayers } from './flatmotion.ts';   // 플랫 배경 갈라지기·물결 층 (flatmotion.ts)

type Ev = Record<string, any>;
type At = [number, number];
type Args = Record<string, any>;

/** What a macro may know about the level it expands into (vfx add / batch add). Absent for storyboard
 *  builds, so their output never depends on it. `given` = argument names the caller wrote (not preset defaults). */
export type LevelCtx = {
  decorations: Record<string, any>[];
  settings: Record<string, any>;
  imageSize: (name: string) => { w: number; h: number } | null;
  given?: Set<string>;
  /** level events (current batch state), for macros that must not overwrite what is there (trackDefault) */
  actions?: Record<string, any>[];
  /** song time (s) and tile BPM of a floor, null past the last floor (cameraTileFollow step lengths) */
  floorTime?: (f: number) => { sec: number; bpm: number } | null;
  /** background at a moment (settings + CustomBackground up to `at`, state_at logic): colour, image, and the image's
   *  main colour already tinted by imageColor (null when the image could not be read; `warn` says why) — particleBurst */
  background?: (at: [number, number]) => { color: string; image: string | null; imageMain: string | null; warn?: string } | null;
  /** a file in the level folder (bgSplit · waveLayers read deco_gen manifest.json), null when missing */
  readFile?: (name: string) => Uint8Array | null;
};

// Camera / CameraAspect decorations: measured in game, a MoveDecorations positionOffset moves 1.5x as far
// as the same number in the decoration's `position` (screen = 20 x 20 position units).
export const OFFSET_K = 1.5;

export class Ctx {
  sb: any; meta: any; chart: Chart; palette: Record<string, string>; FS: number; prefix: string; warnings: string[];
  level: LevelCtx | null = null;
  /** level settings a macro wants changed (trackDefault); vfx add / batch add apply it with the events */
  settingsPatch: Record<string, any> | null = null;
  /** the beat unit expand() resolved for the macro being expanded: 'norm' = 정규화 박, 'tile' = 그 타일 BPM 의 박 (game field) */
  beatUnit: 'norm' | 'tile' = 'tile';
  constructor(sb: any, chart: Chart) {
    this.sb = sb; this.meta = sb.meta; this.chart = chart;
    this.palette = sb.palette || {};
    this.FS = Number(this.meta.FS ?? 279);
    this.prefix = this.meta.prefix || '';
    this.warnings = [];
  }
  /** settings.zoom / 300 of the level, or 1 without level context (storyboard builds assume zoom 300) */
  zoomK(): number {
    const z = Number(this.level?.settings?.zoom);
    return this.level && isFinite(z) && z > 0 ? z / 300 : 1;
  }
  /** a zoom default written for base zoom 300, scaled to the level's settings.zoom unless the caller gave `key` */
  zoomDefault(key: string, v: number): number {
    if (!this.level || this.level.given?.has(key)) return v;
    return num(v * this.zoomK(), 2);
  }
  /** `size` (% of screen width; [w, h] = width % of screen width, height % of screen height) -> MoveDecorations
   *  scale for the decorations with `tag`. Measured: scale = size * 1920 / imageWidthPx * FS/100 * zoom/300
   *  (Camera-locked decorations are drawn 300/zoom times bigger, so the zoom factor cancels that). */
  sizeScale(tag: string, size: any): [number, number] {
    const L = this.level;
    if (!L) throw new Error('size 는 레벨 정보(장식 이미지 크기, settings.zoom)가 있어야 씁니다(vfx add · batch add). 여기서는 u(1920px 화면 대비 %)를 쓰세요.');
    const toks = String(tag).split(/\s+/).filter(Boolean);
    let wh: { w: number; h: number } | null = null, img = '';
    for (const t of toks) {
      const ds = L.decorations.filter((d) => String(d.tag ?? '').split(/\s+/).includes(t));
      if (!ds.length) throw new Error(`size: 태그 '${t}' 장식이 레벨에 없습니다 (먼저 deco add, 또는 u/scale 사용)`);
      for (const d of ds) {
        if (!d.decorationImage) throw new Error(`size: 태그 '${t}' 장식에 이미지가 없습니다(글자 장식 등). u 나 scale 을 쓰세요.`);
        const s = L.imageSize(d.decorationImage);
        if (!s) throw new Error(`size: 이미지 크기를 읽지 못했습니다: ${d.decorationImage} (PNG/JPEG만, 파일이 레벨 폴더에 있어야 함)`);
        if (wh && (wh.w !== s.w || wh.h !== s.h)) throw new Error(`size: 태그 '${tag}' 장식들의 이미지 크기가 다릅니다 (${img} ${wh.w}x${wh.h}, ${d.decorationImage} ${s.w}x${s.h}). 태그별로 나눠 넣으세요.`);
        if (!['Camera', 'CameraAspect'].includes(d.relativeTo ?? 'Camera') && !this.warnings.some((w) => w.includes(`'${t}'`)))
          this.warnings.push(`size: 태그 '${t}' 장식은 relativeTo ${d.relativeTo} — size(화면 대비 %)는 Camera/CameraAspect 장식 기준입니다`);
        wh = s; img = d.decorationImage;
      }
    }
    const k = this.FS / 100 * this.zoomK();
    const [sw, sh] = Array.isArray(size) ? [Number(size[0]), Number(size[1])] : [Number(size), null];
    if (!isFinite(sw) || (sh !== null && !isFinite(sh))) throw new Error(`size 는 숫자나 [가로, 세로] 입니다: ${JSON.stringify(size)}`);
    const x = num(sw * 1920 / wh!.w * k, 3);
    return [x, sh === null ? x : num(sh * 1080 / wh!.h * k, 3)];
  }
  color(c: any, alpha = false): any {
    if (c === null || c === undefined) return null;
    c = this.palette[c] ?? c;
    c = String(c).replace(/^#+/, '').toLowerCase();
    if (alpha && c.length === 6) c += 'ff';
    return c;
  }
  scale(u: any): [any, any] {
    if (Array.isArray(u)) return [num(u[0] * this.FS / 100), num(u[1] * this.FS / 100)];
    return [num(u * this.FS / 100), num(u * this.FS / 100)];
  }
  deg(ms: number) { return this.chart.msToDeg(ms); }
  /** 정규화 박(normbeat.ts) 1 개 = 게임 필드 박(duration · angleOffset/180, 그 타일 BPM 의 박) 몇 개인지, `at` 순간 기준.
   *  필드 BPM = at 타일의 BPM(SetSpeed 반영; 레벨이 없으면 chart.bpm), 순간 BPM = at 이 실제로 놓이는 타일의 BPM
   *  (angleOffset 이 다음 타일들을 넘으면 그 타일). 레벨 기본 BPM · 박 0 정의는 바꾸지 않는다. */
  normK(at: At): number {
    const f = Math.trunc(Number(at[0])), ft = this.level?.floorTime, A = ft ? ft(f) : null;
    const fieldBpm = A && A.bpm > 0 ? A.bpm : this.chart.bpm;
    let inst = fieldBpm;
    if (A && ft && Number(at[1]) > 1e-9) {
      const sec = A.sec + Number(at[1]) / 180 * 60 / A.bpm;
      for (let g = f + 1, n = 0; n < 100000; g++, n++) { const B = ft(g); if (!B || B.sec > sec + 1e-9) break; inst = B.bpm; }
    }
    return fieldBpm / normBpm(inst);
  }
  /** normK(at) when the macro reads beats as 정규화 박 (beatUnit 'norm'), else 1 */
  nk(at: At): number { return this.beatUnit === 'norm' ? this.normK(at) : 1; }
}

const ANGLE = Symbol('angle');
type Field = [string | typeof ANGLE, any];
const A: Field = [ANGLE, null];

function at_(at: At, d = 0): [number, any] {
  return [Math.trunc(Number(at[0])), num(Number(at[1]) + Number(d))];
}

/** Ordered event: floor, eventType, <fields in the game's order>, angleOffset, eventTag. null drops a field. */
function ev(eventType: string, at: At, d: number, fields: Field[], eventTag = '', tail = true): Ev {
  const [f, a] = at_(at, d);
  const e: Ev = { floor: f, eventType };
  let placed = false;
  for (const [k, v] of fields) {
    if (k === ANGLE) { if (tail) { e.angleOffset = a; placed = true; } continue; }
    if (v !== null && v !== undefined) e[k] = v;
  }
  if (tail) {
    if (!placed) e.angleOffset = a;
    e.eventTag = eventTag || '';
  }
  return e;
}

const req = (o: Args, k: string) => {
  if (!(k in o) || o[k] === undefined) throw new TypeError(`missing required argument '${k}'`);
  return o[k];
};
const opt = (o: Args, k: string, def: any) => (o[k] === undefined ? def : o[k]);

// ---------------------------------------------------------------- primitive events (v19 shapes)

export function MoveCamera(at: At, o: Args = {}): Ev {
  const { d = 0, duration = 0, relativeTo = null, position = null, rotation = null, zoom = null, ease = 'Linear', eventTag = '' } = o;
  return ev('MoveCamera', at, d, [['duration', num(duration)], ['relativeTo', relativeTo],
    ['position', position !== null ? vec(position) : null], ['rotation', rotation !== null ? num(rotation) : null],
    ['zoom', zoom !== null ? num(zoom) : null], A, ['ease', ease]], eventTag);
}

export function MoveDecorations(at: At, tag: string, o: Args = {}): Ev {
  const { d = 0, duration = 0, decorationImage = null, visible = null, positionOffset = null, rotationOffset = null,
    scale = null, color = null, opacity = null, depth = null, ease = 'Linear', eventTag = '' } = o;
  return ev('MoveDecorations', at, d, [
    ['duration', num(duration)], ['tag', tag], ['decorationImage', decorationImage], ['visible', visible],
    ['positionOffset', positionOffset !== null ? vec(positionOffset) : null],
    ['rotationOffset', rotationOffset !== null ? num(rotationOffset) : null],
    ['scale', scale !== null ? vec(scale) : null], ['color', color],
    ['opacity', opacity !== null ? num(opacity) : null], ['depth', depth !== null ? Math.trunc(depth) : null],
    ['parallaxOffset', [null, null]], A, ['ease', ease]], eventTag);
}

export function SetFilter(at: At, filter: string, enabled: boolean, o: Args = {}): Ev {
  const { intensity = 100, d = 0, duration = 0, ease = 'Linear', disableOthers = false, eventTag = '' } = o;
  return ev('SetFilter', at, d, [['filter', filter], ['enabled', enabled], ['intensity', num(intensity)],
    ['duration', num(duration)], ['ease', ease], ['disableOthers', disableOthers], A], eventTag);
}

export function SetFilterAdvanced(at: At, filter: string, enabled: boolean, props: [string, any][], o: Args = {}): Ev {
  const { d = 0, duration = 0, ease = 'Linear', disableOthers = false, plane = 'Foreground', eventTag = '' } = o;
  if (!filter.startsWith('CameraFilterPack_')) filter = 'CameraFilterPack_' + filter;
  return ev('SetFilterAdvanced', at, d, [
    ['filter', filter], ['enabled', enabled], ['disableOthers', disableOthers], ['duration', num(duration)],
    ['ease', ease], ['targetType', 'Camera'], ['plane', plane], ['targetTag', ''],
    ['filterProperties', Object.fromEntries(props)], A], eventTag);
}

export function Flash(at: At, plane: string, startColor: string, startOpacity: number, endColor: string, endOpacity: number, o: Args = {}): Ev {
  const { d = 0, duration = 0, ease = 'Linear', eventTag = '' } = o;
  return ev('Flash', at, d, [['duration', num(duration)], ['plane', plane], ['startColor', startColor],
    ['startOpacity', pyIntRound(startOpacity)], ['endColor', endColor],
    ['endOpacity', pyIntRound(endOpacity)], A, ['ease', ease]], eventTag);
}

export function Bloom(at: At, enabled: boolean, threshold: number, intensity: number, color: string, o: Args = {}): Ev {
  const { d = 0, duration = 0, ease = 'Linear', eventTag = '' } = o;
  return ev('Bloom', at, d, [['enabled', enabled], ['threshold', pyIntRound(threshold)],
    ['intensity', pyIntRound(intensity)], ['color', color], ['duration', num(duration)], ['ease', ease], A], eventTag);
}

export function ShakeScreen(at: At, strength: number, intensity: number, o: Args = {}): Ev {
  const { d = 0, duration = 0, ease = 'Linear', fadeOut = false, eventTag = '' } = o;
  return ev('ShakeScreen', at, d, [['duration', num(duration)], ['strength', num(strength)],
    ['intensity', num(intensity)], ['ease', ease], ['fadeOut', fadeOut], A], eventTag);
}

export function CustomBackground(at: At, color: string, o: Args = {}): Ev {
  const { d = 0, eventTag = '' } = o;
  return ev('CustomBackground', at, d, [
    ['color', color], ['bgImage', ''], ['imageColor', 'ffffff'], ['parallax', [100, 100]],
    ['bgDisplayMode', 'FitToScreen'], ['imageSmoothing', true], ['lockRot', false], ['loopBG', false],
    ['scalingRatio', 100]], eventTag);
}

export function SetFrameRate(at: At, enabled: boolean, frameRate = 24, o: Args = {}): Ev {
  const { d = 0, eventTag = '' } = o;
  return ev('SetFrameRate', at, d, [['enabled', enabled], ['frameRate', Math.trunc(frameRate)]], eventTag);
}

export function RecolorTrack(at: At, a: number, b: number, color: string, style: string, o: Args = {}): Ev {
  const { d = 0, colorType = 'Single', secondary = 'ffffff', animDur = 2, glow = 0, duration = 0, ease = 'Linear', gapLength = 0, eventTag = '' } = o;
  return ev('RecolorTrack', at, d, [
    ['startTile', [Math.trunc(a), 'ThisTile']], ['endTile', [Math.trunc(b), 'ThisTile']], ['gapLength', Math.trunc(gapLength)],
    ['duration', num(duration)], ['trackColorType', colorType], ['trackColor', color],
    ['secondaryTrackColor', secondary], ['trackColorAnimDuration', num(animDur)],
    ['trackColorPulse', 'None'], ['trackPulseLength', 10], ['trackStyle', style],
    ['trackGlowIntensity', Math.trunc(glow)], A, ['ease', ease]], eventTag);
}

export function MoveTrack(at: At, a: number, b: number, o: Args = {}): Ev {
  const { d = 0, duration = 0, scale = null, positionOffset = null, rotationOffset = null, opacity = null, ease = 'Linear', eventTag = '' } = o;
  return ev('MoveTrack', at, d, [
    ['startTile', [Math.trunc(a), 'ThisTile']], ['endTile', [Math.trunc(b), 'ThisTile']], ['gapLength', 0],
    ['duration', num(duration)],
    ['positionOffset', positionOffset !== null ? vec(positionOffset) : null],
    ['rotationOffset', rotationOffset !== null ? num(rotationOffset) : null],
    ['scale', scale !== null ? vec(scale) : null],
    ['opacity', opacity !== null ? Math.trunc(opacity) : null], A, ['ease', ease]], eventTag);
}

export function RepeatEvents(at: At, tag: string, repetitions: number, interval: number, o: Args = {}): Ev {
  const { repeatType = 'Beat', floorCount = 1, executeOnCurrentFloor = false } = o;
  const [f] = at_(at);
  return { floor: f, eventType: 'RepeatEvents', repeatType, repetitions: Math.trunc(repetitions), floorCount: Math.trunc(floorCount),
    interval: num(interval), gapLength: 1, executeOnCurrentFloor: !!executeOnCurrentFloor, tag };
}

export const NO_TAIL = new Set(['Bookmark', 'EditorComment', 'RepeatEvents', 'Twirl', 'SetSpeed', 'Pause', 'Hide', 'ScaleRadius',
  'SetHitsound', 'AnimateTrack', 'ColorTrack', 'PositionTrack']);

// field order the game writes (version 19), used to order `raw` events
export const ORDER: Record<string, string> = {
  MoveCamera: 'duration relativeTo position rotation zoom angleOffset ease eventTag',
  SetFilter: 'filter enabled intensity duration ease disableOthers angleOffset eventTag',
  SetFilterAdvanced: 'filter enabled disableOthers duration ease targetType plane targetTag filterProperties angleOffset eventTag',
  Flash: 'duration plane startColor startOpacity endColor endOpacity angleOffset ease eventTag',
  Bloom: 'enabled threshold intensity color duration ease angleOffset eventTag',
  ShakeScreen: 'duration strength intensity ease fadeOut angleOffset eventTag',
  CustomBackground: 'color bgImage imageColor parallax bgDisplayMode imageSmoothing lockRot loopBG scalingRatio angleOffset eventTag',
  SetFrameRate: 'enabled frameRate angleOffset eventTag',
  HallOfMirrors: 'enabled angleOffset eventTag',
};

// ---------------------------------------------------------------- macros

type Macro = (ctx: Ctx, at: At, a: Args) => Ev[];

const m_raw: Macro = (ctx, at, a) => {
  const event = req(a, 'event');
  const et = event.eventType;
  const body: Record<string, any> = {};
  for (const [k, v0] of Object.entries(event)) {
    if (k === 'floor' || k === 'eventType') continue;
    let v: any = v0;
    if (['color', 'startColor', 'endColor', 'trackColor'].includes(k) && typeof v === 'string') v = ctx.color(v);
    body[k] = v;
  }
  if (!NO_TAIL.has(et)) {
    if (!('angleOffset' in body)) body.angleOffset = num(at[1]);
    if (!('eventTag' in body)) body.eventTag = '';
  }
  const e: Ev = { floor: Math.trunc(at[0]), eventType: et };
  const order = (ORDER[et] || '').split(' ').filter(Boolean);
  for (const k of order) if (k in body) { e[k] = body[k]; delete body[k]; }
  let tag: any = null;
  if (order.length && 'eventTag' in body) { tag = body.eventTag; delete body.eventTag; }
  Object.assign(e, body);
  if (tag !== null) e.eventTag = tag;
  return [e];
};

const m_show: Macro = (ctx, at, a) => [MoveDecorations(at, req(a, 'tags').join(' '), { visible: true })];
const m_hide: Macro = (ctx, at, a) => [MoveDecorations(at, req(a, 'tags').join(' '), { visible: false })];

/** MoveDecorations options from md-style args: beats, ease, positionOffset (units "screen" = / 1.5),
 *  rotationOffset, one of u / size / scale, opacity, color, visible, eventTag. `easeDef` = ease when beats > 0. */
function motion(ctx: Ctx, a: Args, tag: string, easeDef = 'Linear'): Args {
  const beats = opt(a, 'beats', 0);
  let u = opt(a, 'u', null), size = opt(a, 'size', null), scale = opt(a, 'scale', null);
  let picks = Object.entries({ u, size, scale }).filter(([, v]) => v !== null).map(([k]) => k);
  // vfx add merges preset defaults (md: u) under the caller's args: the caller's choice wins
  const given = ctx.level?.given;
  if (picks.length > 1 && given && picks.some((k) => given.has(k))) picks = picks.filter((k) => given.has(k));
  if (picks.length > 1) throw new Error('u · size · scale 중 하나만 주세요');
  if (!picks.includes('u')) u = null;
  if (!picks.includes('size')) size = null;
  if (!picks.includes('scale')) scale = null;
  const units = opt(a, 'units', 'raw'), po = opt(a, 'positionOffset', null), c = opt(a, 'color', null);
  if (units !== 'raw' && units !== 'screen') throw new Error(`units 는 "raw" 또는 "screen" 입니다: ${units}`);
  return { duration: beats,
    scale: u !== null ? ctx.scale(u) : size !== null ? ctx.sizeScale(tag, size) : scale !== null ? (Array.isArray(scale) ? scale : [scale, scale]) : null,
    rotationOffset: opt(a, 'rotationOffset', null),
    positionOffset: po !== null && units === 'screen' ? po.map((v: any) => (v === null ? null : num(v / OFFSET_K))) : po,
    opacity: opt(a, 'opacity', null), color: c !== null ? ctx.color(c) : null, visible: opt(a, 'visible', null),
    ease: beats ? opt(a, 'ease', easeDef) : 'Linear', eventTag: opt(a, 'eventTag', '') };
}

/** tags as a list: ["a","b"] or "a b" */
function tagList(a: Args, k: string): string[] {
  const v = req(a, k), out = Array.isArray(v) ? v.map(String) : String(v).split(/\s+/).filter(Boolean);
  if (!out.length) throw new Error(`${k} 가 비었습니다`);
  return out;
}

/** one element's events at delay `d` (deg): the optional instant `init` state, then the motion */
function step(ctx: Ctx, at: At, tag: string, d: number, a: Args, easeDef: string): Ev[] {
  const init = opt(a, 'init', null);
  const out: Ev[] = [];
  if (init) out.push(MoveDecorations(at, tag, { ...motion(ctx, { units: a.units, ...init, beats: 0 }, tag), eventTag: a.eventTag ?? '', d }));
  out.push(MoveDecorations(at, tag, { ...motion(ctx, a, tag, easeDef), d }));
  return out;
}

/** helpers that read macro args: macroArgs() (edit.ts) lists their req/opt names too; ARG_HIDDEN = args a macro overrides */
export const ARG_HELPERS: Record<string, Function> = { motion, step };
export const ARG_HIDDEN: Record<string, string[]> = { grid: ['positionOffset'], ring: ['positionOffset'] };

// md: the preset's example u [100,100] is merged under the caller's args by vfx add / batch add; when the caller
// gave no size argument (u / size / scale) it must not reach the event, or a rotate-only / move-only md resizes.
const SIZE_ARGS = ['u', 'size', 'scale'];
const m_md: Macro = (ctx, at, a) => {
  const given = ctx.level?.given;
  if (given && !SIZE_ARGS.some((k) => given.has(k))) { a = { ...a }; for (const k of SIZE_ARGS) delete a[k]; }
  return [MoveDecorations(at, req(a, 'tag'), motion(ctx, a, a.tag))];
};

// ---- pattern macros (deco motion). Delays are beats at the floor's tile BPM (angleOffset 180 deg = 1 beat).

/** deterministic shuffle for order "random" */
function shuffled(n: number, seed: number): number[] {
  let s = (Math.trunc(seed) >>> 0) || 1;
  const rnd = () => { s = (s + 0x6d2b79f5) >>> 0; let t = s; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
  const p = [...Array(n).keys()];
  for (let i = n - 1; i > 0; i--) { const j = Math.floor(rnd() * (i + 1)); [p[i], p[j]] = [p[j], p[i]]; }
  return p;
}

const m_stagger: Macro = (ctx, at, a) => {
  const tags = tagList(a, 'tags'), gap = opt(a, 'gap', 0.125), order = opt(a, 'order', 'asis'), n = tags.length;
  let rank: number[];
  if (order === 'asis') rank = tags.map((_, i) => i);
  else if (order === 'reverse') rank = tags.map((_, i) => n - 1 - i);
  else if (order === 'center') rank = tags.map((_, i) => Math.floor(Math.abs(2 * i - (n - 1)) / 2));
  else if (order === 'random') { const p = shuffled(n, opt(a, 'seed', 1)); rank = []; p.forEach((ti, k) => (rank[ti] = k)); }
  else throw new Error(`order 는 asis · reverse · center · random 입니다: ${order}`);
  return tags.flatMap((t, i) => step(ctx, at, t, rank[i] * gap * 180, a, 'OutExpo'));
};

const m_spinSteps: Macro = (ctx, at, a) => {
  const tag = req(a, 'tag'), stepDeg = req(a, 'step'), count = Math.trunc(req(a, 'count')), every = opt(a, 'every', 1);
  const frm = opt(a, 'from', 0), beats = opt(a, 'beats', 0.5), ease = opt(a, 'ease', 'OutBack');
  const out: Ev[] = [];
  for (let k = 0; k < count; k++) out.push(MoveDecorations(at, tag, { d: k * every * 180, duration: beats,
    rotationOffset: frm + (k + 1) * stepDeg, ease: beats ? ease : 'Linear', eventTag: opt(a, 'eventTag', '') }));
  return out;
};

const m_everyBeat: Macro = (ctx, at, a) => {
  const tag = req(a, 'tag'), count = Math.trunc(req(a, 'count')), every = opt(a, 'every', 1);
  const alt: Record<string, any[]> = opt(a, 'alternate', {}) || {}, flip = opt(a, 'flip', false);
  for (const [k, v] of Object.entries(alt)) if (!Array.isArray(v) || !v.length) throw new Error(`alternate.${k} 는 값 목록이어야 합니다`);
  const out: Ev[] = [];
  for (let k = 0; k < count; k++) {
    const ak: Args = { ...a };
    for (const [f, v] of Object.entries(alt)) ak[f] = v[k % v.length];
    if (flip && k % 2 === 1 && ak.rotationOffset != null) ak.rotationOffset = -ak.rotationOffset;
    out.push(...step(ctx, at, tag, k * every * 180, ak, 'OutExpo'));
  }
  return out;
};

const m_grid: Macro = (ctx, at, a) => {
  const tags = tagList(a, 'tags'), cols = Math.trunc(req(a, 'cols')), dx = req(a, 'dx');
  const rows = Math.trunc(opt(a, 'rows', Math.ceil(tags.length / cols))), dy = opt(a, 'dy', dx);
  const [cx, cy] = opt(a, 'center', [0, 0]), stg = opt(a, 'stagger', 0);
  if (cols < 1 || rows * cols < tags.length) throw new Error(`cols × rows (${cols}×${rows}) 가 태그 수 ${tags.length} 보다 작습니다`);
  return tags.flatMap((t, i) => {
    const c = i % cols - (cols - 1) / 2, r = (rows - 1) / 2 - Math.floor(i / cols);
    const d = stg * Math.hypot(c, r) * 180;
    return step(ctx, at, t, d, { beats: 1, ...a, positionOffset: [num(cx + c * dx), num(cy + r * dy)] }, 'OutExpo');
  });
};

const m_ring: Macro = (ctx, at, a) => {
  const tags = tagList(a, 'tags'), radius = req(a, 'radius'), rx = opt(a, 'rx', radius), ry = opt(a, 'ry', radius);
  const start = opt(a, 'start', 90), [cx, cy] = opt(a, 'center', [0, 0]), stg = opt(a, 'stagger', 0), n = tags.length;
  return tags.flatMap((t, i) => {
    const th = (start + 360 * i / n) * Math.PI / 180;
    return step(ctx, at, t, stg * i * 180, { beats: 1, ...a, positionOffset: [num(cx + rx * Math.cos(th)), num(cy + ry * Math.sin(th))] }, 'OutExpo');
  });
};

const m_cam: Macro = (ctx, at, a) => {
  const beats = opt(a, 'beats', 0);
  return [MoveCamera(at, { duration: beats, relativeTo: opt(a, 'relativeTo', null), position: opt(a, 'position', null),
    rotation: opt(a, 'rotation', null), zoom: opt(a, 'zoom', null), ease: beats ? opt(a, 'ease', 'Linear') : 'Linear', eventTag: opt(a, 'eventTag', '') })];
};

const m_bg: Macro = (ctx, at, a) => [CustomBackground(at, ctx.color(req(a, 'color')))];

const m_shake: Macro = (ctx, at, a) => [ShakeScreen(at, req(a, 'strength'), req(a, 'intensity'),
  { duration: req(a, 'beats'), ease: opt(a, 'ease', 'Linear'), fadeOut: opt(a, 'fadeOut', false) })];

const m_kick: Macro = (ctx, at, a) => {
  const deg = req(a, 'deg'), ret = opt(a, 'ret', 1), ease = opt(a, 'ease', 'OutElastic');
  const out = [MoveCamera(at, { rotation: deg }), MoveCamera(at, { duration: ret, rotation: 0, ease })];
  for (const t of opt(a, 'mirror', []) || []) {
    out.push(MoveDecorations(at, t, { rotationOffset: deg }), MoveDecorations(at, t, { duration: ret, rotationOffset: 0, ease }));
  }
  return out;
};

const m_zoomPump: Macro = (ctx, at, a) => {
  const f = Math.trunc(at[0]);
  const preDeg = 180.0 - ctx.deg(opt(a, 'preLeadSec', 0.43) * 1000.0);
  const preBeats = opt(a, 'preBeats', null);
  const pb = preBeats !== null ? preBeats : (180.0 - preDeg) / 180.0;
  return [MoveCamera([f - 1, preDeg], { zoom: ctx.zoomDefault('pre', opt(a, 'pre', 255)), duration: pb, ease: 'InCirc' }),
    MoveCamera(at, { zoom: ctx.zoomDefault('peak', opt(a, 'peak', 300)), duration: opt(a, 'ret', 1), ease: opt(a, 'ease', 'OutElastic') })];
};

const m_zoomPulse: Macro = (ctx, at, a) => {
  const g = ctx.level?.given;   // a caller's 'frm' wins over the preset's merged 'from'
  const frm = g?.has('frm') && !g.has('from') ? a.frm : ctx.zoomDefault(g?.has('frm') ? 'frm' : 'from', opt(a, 'from', opt(a, 'frm', 270)));
  return [MoveCamera(at, { zoom: frm }), MoveCamera(at, { zoom: ctx.zoomDefault('to', opt(a, 'to', 300)), duration: opt(a, 'beats', 1), ease: opt(a, 'ease', 'OutCirc') })];
};

const m_zoomStairs: Macro = (ctx, at, a) => {
  const frm = req(a, 'from'), to = req(a, 'to'), step = req(a, 'step'), gapDeg = req(a, 'gapDeg');
  const out: Ev[] = [];
  let z = frm, i = 0;
  while ((step > 0 && z >= to) || (step < 0 && z <= to)) {
    out.push(MoveCamera(at, { d: i * gapDeg, zoom: z }));
    z -= step; i++;
    if (i > 10000) throw new Error('zoomStairs never reaches "to"');
  }
  return out;
};

const m_zoomPunchCut: Macro = (ctx, at, a) => [
  MoveCamera(at, { relativeTo: opt(a, 'relativeTo', 'Player'), zoom: req(a, 'cut') }),
  MoveCamera(at, { zoom: req(a, 'to'), duration: req(a, 'beats'), ease: opt(a, 'ease', 'OutExpo') })];

const GLOW_PROPS: [string, any][] = [['filter_Amount', 500], ['filter_FastFilter', 12], ['filter_Threshold', 30],
  ['filter_Intensity', -2250000], ['filter_Precision', 50], ['filter_GlowColor', 'ffffff']];
const VHS_ON: [string, any][] = [['filter_WhiteParasite', 0], ['filter_Calibrage', 0], ['filter_Parasite', 7351], ['filter_Cryptage', 6400]];
const VHS_TO: [string, any][] = [['filter_WhiteParasite', 0], ['filter_Calibrage', 0], ['filter_Parasite', 4506], ['filter_Cryptage', 18995]];
const GLITCH3: [string, any][] = [['filter__Noise', 44], ['filter__Glitch', 41]];

const m_glitchBurst: Macro = (ctx, at, a) => {
  const style = opt(a, 'style', 'bingsu'), toggles = opt(a, 'toggles', 8), gapMs = opt(a, 'gapMs', 45);
  const out: Ev[] = [];
  if (style === 'bingsu') {
    const g1: [string, any][] = [['filter_Glitch', 100]];
    const dist: [string, any][] = [['filter_RGB', 1], ['filter_Distortion', 500]];
    const gap = ctx.deg(gapMs);
    out.push(SetFilterAdvanced(at, 'FX_Glitch1', true, g1));
    out.push(SetFilterAdvanced(at, 'TV_Distorted', true, dist));
    for (let k = 0; k < Math.trunc(toggles); k++) out.push(SetFilterAdvanced(at, 'Glow_Glow_Color', k % 2 === 0, GLOW_PROPS, { d: k * gap }));
    const end = toggles * gap;
    out.push(SetFilterAdvanced(at, 'FX_Glitch1', false, g1, { d: end }));
    out.push(SetFilterAdvanced(at, 'TV_Distorted', false, dist, { d: end }));
    out.push(SetFilterAdvanced(at, 'Glow_Glow_Color', false, GLOW_PROPS, { d: end }));
  } else if (style === 'umma') {
    const end = ctx.deg(650);
    out.push(SetFilterAdvanced(at, 'TV_VHS', true, VHS_ON));
    out.push(SetFilterAdvanced(at, 'TV_VHS', true, VHS_TO, { duration: 1.39, ease: 'OutElastic' }));
    out.push(SetFilterAdvanced(at, 'FX_Glitch3', true, GLITCH3));
    out.push(SetFilterAdvanced(at, 'TV_VHS', false, VHS_TO, { d: end }));
    out.push(SetFilterAdvanced(at, 'FX_Glitch3', false, GLITCH3, { d: end }));
  } else throw new Error('glitchBurst style ' + style);
  return out;
};

const m_blip: Macro = (ctx, at, a) => {
  const kind = opt(a, 'kind', 'mozaic');
  if (kind === 'mozaic') {
    const off = ctx.deg(27.17);
    return [SetFilterAdvanced(at, 'Glitch_Mozaic', true, [['filter_Intensity', 3]]),
      SetFilterAdvanced(at, 'Glitch_Mozaic', false, [['filter_Intensity', 0]], { d: off })];
  }
  if (kind === 'edge') return [SetFilter(at, 'EdgeBlackLine', true), SetFilter(at, 'EdgeBlackLine', false, { d: ctx.deg(55) })];
  if (kind === 'glitch') return [SetFilter(at, 'Glitch', true), SetFilter(at, 'Glitch', false, { d: ctx.deg(108.7) })];
  throw new Error('blip kind ' + kind);
};

const m_bloomPunch: Macro = (ctx, at, a) => {
  const c = ctx.color(opt(a, 'color', 'ffffff')), threshold = opt(a, 'threshold', 0);
  return [Bloom(at, true, threshold, req(a, 'intensity'), c),
    Bloom(at, true, threshold, req(a, 'to'), c, { duration: req(a, 'beats'), ease: opt(a, 'ease', 'OutCirc') })];
};

const m_flashPulse: Macro = (ctx, at, a) => {
  const beats = req(a, 'beats');
  return [Flash(at, req(a, 'plane'), ctx.color(req(a, 'startColor')), req(a, 'start'), ctx.color(req(a, 'endColor')), req(a, 'end'),
    { duration: beats, ease: beats ? opt(a, 'ease', 'Linear') : 'Linear', eventTag: opt(a, 'eventTag', '') })];
};

const m_strobeReveal: Macro = (ctx, at, a) => {
  const tags: string[] = req(a, 'tags'), steps = opt(a, 'steps', 5), slam = opt(a, 'slam', null);
  const gap = ctx.deg(opt(a, 'gapMs', 27.17)), stg = ctx.deg(opt(a, 'staggerMs', 50));
  const out: Ev[] = [];
  tags.forEach((t, i) => {
    const t0 = i * stg;
    if (slam) {
      out.push(MoveDecorations(at, t, { d: t0, scale: ctx.scale(slam.from) }));
      out.push(MoveDecorations(at, t, { d: t0, duration: slam.beats, scale: ctx.scale(slam.to), ease: slam.ease ?? 'OutExpo' }));
    }
    for (let s = 0; s < Math.trunc(steps); s++) out.push(MoveDecorations(at, t, { d: t0 + s * gap, visible: s % 2 === 0 }));
  });
  return out;
};

const m_typeOn: Macro = (ctx, at, a) => {
  const gapDeg = opt(a, 'gapDeg', 45);
  return (req(a, 'tags') as string[]).map((t, i) => MoveDecorations(at, t, { d: i * gapDeg, visible: true }));
};

const m_imageSequence: Macro = (ctx, at, a) => {
  const g = ctx.deg(opt(a, 'gapMs', 32)), tag = req(a, 'tag'), eventTag = opt(a, 'eventTag', '');
  return (req(a, 'images') as string[]).map((img, k) => MoveDecorations(at, tag, { d: k * g, decorationImage: img, eventTag }));
};

const m_imageSwap: Macro = (ctx, at, a) => [MoveDecorations(at, req(a, 'tag'), { decorationImage: req(a, 'image'), eventTag: opt(a, 'eventTag', '') })];

const m_maskWipe: Macro = (ctx, at, a) => {
  const fillTag = req(a, 'fillTag'), maskTag = req(a, 'maskTag');
  return [MoveDecorations(at, fillTag + ' ' + maskTag, { visible: true }),
    MoveDecorations(at, maskTag, { scale: ctx.scale(0) }),
    MoveDecorations(at, maskTag, { duration: req(a, 'beats'), scale: ctx.scale(req(a, 'toU')), ease: opt(a, 'ease', 'OutExpo') })];
};

const m_iris: Macro = (ctx, at, a) => {
  const fillTag = req(a, 'fillTag'), maskTag = req(a, 'maskTag'), ringTag = opt(a, 'ringTag', null);
  const tags = [fillTag, maskTag, ...(ringTag ? [ringTag] : [])];
  const moving = [maskTag, ...(ringTag ? [ringTag] : [])].join(' ');
  return [MoveDecorations(at, tags.join(' '), { visible: true }),
    MoveDecorations(at, moving, { scale: ctx.scale(0) }),
    MoveDecorations(at, moving, { duration: req(a, 'beats'), scale: ctx.scale(req(a, 'toU')), ease: opt(a, 'ease', 'OutExpo') })];
};

const m_tilePop: Macro = (ctx, at, a) => {
  const [p, q] = req(a, 'range'), frm = opt(a, 'from', [25, 400]);
  return [RecolorTrack(at, p, q, ctx.color(req(a, 'color')), opt(a, 'style', 'Neon')),
    MoveTrack(at, p, q, { scale: frm }),
    MoveTrack(at, p, q, { duration: opt(a, 'beats', 1), scale: [100, 100], ease: opt(a, 'ease', 'OutElastic') })];
};

const m_recolorRange: Macro = (ctx, at, a) => {
  const [p, q] = req(a, 'range'), secondary = opt(a, 'secondary', null), animDur = opt(a, 'animDur', null);
  return [RecolorTrack(at, p, q, ctx.color(req(a, 'color')), req(a, 'style'), { colorType: opt(a, 'colorType', 'Single'),
    secondary: secondary ? ctx.color(secondary) : 'ffffff', animDur: animDur !== null ? animDur : 2, glow: opt(a, 'glow', null) || 0 })];
};

const m_recolorProgress: Macro = (ctx, at, a) => {
  const c = ctx.color(req(a, 'color'));
  return [RecolorTrack(at, 0, 0, c, 'NeonLight'), RecolorTrack(at, 1, opt(a, 'ahead', 4), c, 'Neon')];
};

const m_dirBlur: Macro = (ctx, at, a) => {
  const p0: [string, any][] = [['filter_Level', 16], ['filter_Distance', vec(req(a, 'distance'))]];
  const p1: [string, any][] = [['filter_Level', 16], ['filter_Distance', [0, 0]]];
  const [f, d] = at_(at);
  const offAt = req(a, 'offAt');
  const offD = (offAt[0] - f) * 180.0 + offAt[1] - d;
  if (offAt[0] !== f) ctx.warnings.push(`dirBlur offAt on another floor: placed on floor ${f} with angleOffset`);
  return [SetFilterAdvanced(at, 'Blur_Dithering2x2', true, p0),
    SetFilterAdvanced(at, 'Blur_Dithering2x2', true, p1, { duration: req(a, 'beats'), ease: 'OutExpo' }),
    SetFilterAdvanced(at, 'Blur_Dithering2x2', false, p1, { d: offD })];
};

const m_frameDrop: Macro = (ctx, at, a) => {
  const fps = opt(a, 'fps', 24);
  return [SetFrameRate(at, true, fps), SetFrameRate(req(a, 'until'), false, fps)];
};

const m_repeat: Macro = (ctx, at, a) => [RepeatEvents(at, req(a, 'eventTag'), req(a, 'repetitions'), req(a, 'interval'), {
  repeatType: opt(a, 'type', 'Beat'), floorCount: opt(a, 'floorCount', 1), executeOnCurrentFloor: opt(a, 'executeOnCurrentFloor', false) })];

const SUPERCOMPUTER: [string, any][] = [['filter__AlphaHexa', 100], ['filter_ShapeFormula', 1000], ['filter_Shape', 100],
  ['filter__BorderSize', 100], ['filter__BorderColor', '0033ff'], ['filter__SpotSize', 250],
  ['filter_center', [0, 0]], ['filter_Radius', 77]];

const m_resetBlock: Macro = (ctx, at, a) => {
  const out = [MoveDecorations(at, (req(a, 'hideTags') as string[]).join(' '), { visible: false }),
    SetFilter(at, 'Grayscale', false, { intensity: 0, disableOthers: true }),
    SetFilterAdvanced(at, 'AAA_SuperComputer', false, SUPERCOMPUTER, { disableOthers: true, plane: 'Foreground' }),
    SetFilterAdvanced(at, 'AAA_SuperComputer', false, SUPERCOMPUTER, { disableOthers: true, plane: 'Background' }),
    Bloom(at, false, 0, 0, 'ffffff'),
    Flash(at, 'Foreground', 'ffffff', 0, 'ffffff', 0),
    Flash(at, 'Background', 'ffffff', 0, 'ffffff', 0),
    SetFrameRate(at, false, 24),
    ShakeScreen(at, 0, 0, { duration: 0.1 }),
    MoveCamera(at, { rotation: 0, position: [0, 0] })];
  const track = opt(a, 'track', null);
  if (track) {
    const [p, q] = track.range;
    out.push(RecolorTrack(at, p, q, ctx.color(track.color), track.style ?? 'Standard'));
  }
  return out;
};

// ---- technique macros (skills/adofai-effects/references/techniques.md 색인 → techniques/deco·tile·camera.md: 레터박스, 3D, 파티클,
// 왼손 표시, 기본 타일 세팅, 빨려들어갔다 올라오기, 기울기, 진동, 타일 기준). Defaults follow the map DB (p25~p75, work/skill-build/
// techniques-deco.md · techniques-tile-camera.md) unless the user's own words say otherwise ("탄력 있게", "진동이 짧아야 속도감",
// "비슷한 색이면 어울리고 반대면 눈길", "주로 검은색", "8비트 전 서서히 생성 0비트 뒤 사라짐") — 기준은 사용자 미감 > 원문 > DB.
// TECH_SOURCES says where each came from (shown at the end of `vfx macros <name>`).
export const TECH_DEFAULTS = {
  letterbox: { tag: 'lb', axis: 'h', thickness: 15, color: '000000', mode: 'in', beats: 2, ease: 'OutCirc', hold: 0 },
  zoomPunch: { zoom: 210, to: 300, drop: 1, rotation: 0, inBeats: 1, inEase: 'InCubic', ret: 1.5, ease: 'OutBack' },
  tiltBounce: { deg: 5, inBeats: 0.5, inEase: 'OutCubic', beats: 2, ease: 'OutElastic', to: 0, count: 1, every: null as number | null },
  shakeShort: { beats: 0.5, maxSec: 0.5, strength: 30, intensity: 150, fadeOut: true, ease: 'Linear' },
  deco3dPull: { from: 7, to: 30, beats: 4, ease: 'InExpo', fade: true },
  particleBurst: { spread: 6, beats: 2, ease: 'OutCirc', colorMode: 'similar', seed: 1, fade: true, spin: 180 },
  trackDefault: { trackAnimation: 'Fade', beatsAhead: 8, trackDisappearAnimation: 'Fade', beatsBehind: 0 },
  cameraTileFollow: { every: 1, ease: 'Linear', backBeats: 1, backEase: 'OutCubic', position: [0, 0] as [number, number] },
  offhandMark: { color: 'ff6b6b', parity: 'odd', gap: 1 },
};
export const TECH_SOURCES: Record<string, string> = {
  letterbox: '사용자 원문(색 "주로 검은색" = DB 휘도 p50 0) / DB 57맵·34명(두께 한쪽 p25~p75 10~23%, p50 16 → 15; 2.35:1 시네마는 thickness 12) · 여닫기 p50 2.5박(1.6~6) → 2박, 이징 OutCirc(OutCubic 다음 많음), 즉시 켜기도 절반이라 beats 0 도 됨',
  zoomPunch: '사용자 원문("확대하면서 떨어지는 느낌 → 튕겨 올라옴" → In 이징 줌인 + 튕김 복귀, drop 1칸은 원문 "떨어지는 느낌"이라 유지 — DB 미확인) / DB 확대형 49맵·28명(줌 ×0.60~0.75 p50 0.70 = 210/300, 들어감 p50 1박 InCubic, 복귀 p50 1.5박 OutBack 46%·OutElastic 42%)',
  tiltBounce: '사용자 원문("탄력 있게" → 복귀 OutElastic) / DB 128맵·63명(각도 변화 p25~p75 4~8° p50 5, 기울일 때 OutCubic 최다, 탄력 이징 길이 p50 2.4박 → 0.5박 기울임 + 2박 복귀, 반복 간격 기본 = inBeats+beats)',
  shakeShort: '사용자 원문("진동이 짧아야 속도감" → 0.5초 넘지 않게 잘라 줌, maxSec) / DB 짧은 진동 95맵·53명(초 p25~p75 0.14~0.45 p50 0.26 → 0.5박, strength p25~p75 25~50 p50 30, intensity p25~p75 100~500 → 150, fadeOut 76%)',
  deco3dPull: '사용자 원문("멀리서 장식을 끌어와 z축 이동") / DB 다가옴 13맵·10명, 경향 수준(시작 화면 p50 7%, 길이 p25~p75 3.25~4박 → 4박, InExpo·OutCubic·InCirc 갈림 → InExpo) · to 30%는 DB p75 25%보다 조금 큼(임시)',
  particleBurst: '사용자 원문("배경이랑 비슷한 색이면 어울리고 반대·강조색이면 눈길" → colorMode, DB 로 판정 불가라 원문대로 similar) / DB 직접 뿌림 12맵·10명(10개 안팎, 이동 p25~p75 1~4박 p50 2 → 2박, OutCirc 최다) · 반경 6은 임시',
  trackDefault: '사용자 원문(승인: "언급 없으면 8비트 전 서서히 생성, 0비트 뒤 서서히 사라짐" → Fade·8·Fade·0) / DB 와 일치(등장 애니 있을 때 beatsAhead 최빈 8, 사라짐 beatsBehind 0 이 96%)',
  cameraTileFollow: '사용자 원문("낮은 분위기에서 공보다 타일에 초점") / DB 219맵·93명, 맵 단위 경향(낮은 구간 Tile 지정 길이 p50 0.5~p75 2박 Linear 최다, 복귀 Player OutCubic 1박) · 1타일 간격은 임시',
  offhandMark: '사용자 원문("엇박 타일에 다른 색", "승인할지 물어봐") / DB 9맵·8명 소수 기법(빠르고 어려운 맵만, gapLength 1) · 색 ff6b6b 은 임시(바탕과 대비되는 한 색)',
};

/** deterministic [0, 1) numbers from a seed (same generator as `shuffled`) */
function seeded(seed: number): () => number {
  let s = (Math.trunc(seed) >>> 0) || 1;
  return () => { s = (s + 0x6d2b79f5) >>> 0; let t = s; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
}
function hex2hsv(hex: string): [number, number, number] {
  const n = parseInt(String(hex).replace(/^#/, '').slice(0, 6), 16);
  const r = ((n >> 16) & 255) / 255, g = ((n >> 8) & 255) / 255, b = (n & 255) / 255;
  const mx = Math.max(r, g, b), mn = Math.min(r, g, b), dd = mx - mn;
  let h = 0;
  if (dd) h = mx === r ? ((g - b) / dd) % 6 : mx === g ? (b - r) / dd + 2 : (r - g) / dd + 4;
  return [((h * 60) + 360) % 360, mx ? dd / mx : 0, mx];
}
function hsv2hex(h: number, s: number, v: number): string {
  s = Math.min(1, Math.max(0, s)); v = Math.min(1, Math.max(0, v)); h = ((h % 360) + 360) % 360;
  const c = v * s, x = c * (1 - Math.abs(((h / 60) % 2) - 1)), m = v - c;
  const [r, g, b] = h < 60 ? [c, x, 0] : h < 120 ? [x, c, 0] : h < 180 ? [0, c, x] : h < 240 ? [0, x, c] : h < 300 ? [x, 0, c] : [c, 0, x];
  return [r, g, b].map((q) => Math.round((q + m) * 255).toString(16).padStart(2, '0')).join('');
}
/** particle colour from the background: similar = same hue, a little lighter/darker (blends in);
 *  accent = complementary hue, saturated and bright (draws the eye) */
export function particleColor(bg: string, mode: string): string {
  const [h, s, v] = hex2hsv(bg);
  if (mode === 'similar') return v < 0.5 ? hsv2hex(h, s * 0.8, v + 0.25) : hsv2hex(h, s * 0.9, v - 0.2);
  if (mode === 'accent') return hsv2hex(h + 180, Math.max(s, 0.75), Math.max(v, 0.9));
  throw new Error(`colorMode 는 similar(배경과 비슷 = 어울림) · accent(반대·강조색 = 눈길) 입니다: ${mode}`);
}

const hasTag = (ctx: Ctx, t: string) => !ctx.level || ctx.level.decorations.some((d) => String(d.tag ?? '').split(/\s+/).includes(t));

/** Letterbox bars: two Camera decorations of a solid image, each `LB_BAR`% of the screen deep, parked just outside
 *  the screen (top/bottom for axis h, left/right for v). letterbox() slides them in by positionOffset. */
export const LB_BAR = 50;
export function letterboxDecos(o: { tag?: string; axis?: string; image: string; color?: string; depth?: number }) {
  const tag = o.tag ?? TECH_DEFAULTS.letterbox.tag, axis = o.axis ?? 'h', c = String(o.color ?? TECH_DEFAULTS.letterbox.color).replace(/^#/, '');
  if (axis !== 'h' && axis !== 'v') throw new Error(`axis 는 h(위아래) · v(좌우) 입니다: ${axis}`);
  const far = 10 + LB_BAR / 10;   // centre: screen edge (10) + half the bar (LB_BAR% of 20 units / 2)
  const base = { image: o.image, relativeTo: 'Camera', depth: o.depth ?? -100, visible: false, color: c.length === 6 ? c + 'ff' : c,
    size: axis === 'h' ? [120, LB_BAR] : [LB_BAR, 120] };
  return axis === 'h'
    ? [{ ...base, tag: `${tag} ${tag}_a`, position: [0, far] }, { ...base, tag: `${tag} ${tag}_b`, position: [0, -far] }]
    : [{ ...base, tag: `${tag} ${tag}_a`, position: [-far, 0] }, { ...base, tag: `${tag} ${tag}_b`, position: [far, 0] }];
}

const m_letterbox: Macro = (ctx, at, a) => {
  const D = TECH_DEFAULTS.letterbox;
  const tag = opt(a, 'tag', D.tag), axis = opt(a, 'axis', D.axis), mode = opt(a, 'mode', D.mode);
  const t = Number(opt(a, 'thickness', D.thickness)), beats = opt(a, 'beats', D.beats), ease = opt(a, 'ease', D.ease);
  const frm = opt(a, 'from', null), hold = Number(opt(a, 'hold', D.hold)), c = ctx.color(opt(a, 'color', D.color)), eventTag = opt(a, 'eventTag', '');
  if (axis !== 'h' && axis !== 'v') throw new Error(`axis 는 h(위아래) · v(좌우) 입니다: ${axis}`);
  for (const [k, v] of [['thickness', t], ['from', frm ?? 0]] as const)
    if (!(Number(v) >= 0 && Number(v) <= LB_BAR)) throw new Error(`${k} 는 화면의 0~${LB_BAR}% 입니다: ${v}`);
  const A = `${tag}_a`, B = `${tag}_b`;
  for (const x of [A, B]) if (!hasTag(ctx, x)) ctx.warnings.push(`letterbox: 태그 '${x}' 장식이 없습니다 — 먼저 막대를 넣으세요 (node tools/letterbox-bars.ts <레벨>)`);
  // bar inner edge moves th% of the screen in: th/5 position units, positionOffset moves Camera decos 1.5x
  const off = (th: number): [number[], number[]] => { const m = num(th / 5 / OFFSET_K); return axis === 'h' ? [[0, -m], [0, m]] : [[m, 0], [-m, 0]]; };
  const out: Ev[] = [];
  const put = (th: number, o: Args) => { const [pa, pb] = off(th); out.push(MoveDecorations(at, A, { ...o, positionOffset: pa, eventTag }), MoveDecorations(at, B, { ...o, positionOffset: pb, eventTag })); };
  const go = (th: number, d: number, dur: number) => put(th, { d, duration: dur, ease: dur ? ease : 'Linear' });
  if (mode === 'in') { put(frm ?? 0, { visible: true, color: c }); go(t, 0, beats); }
  else if (mode === 'out') { if (frm !== null) put(frm, { visible: true }); go(0, 0, beats); }
  else if (mode === 'narrow') { if (frm !== null) put(frm, { visible: true, color: c }); go(t, 0, beats); }
  else if (mode === 'pulse') { put(t, { visible: true, color: c }); go(frm ?? 0, hold * 180, beats); }
  else throw new Error(`mode 는 in(들어옴) · out(나감) · narrow(지금 두께 → thickness) · pulse(순간 thickness → from) 입니다: ${mode}`);
  return out;
};

const m_zoomPunch: Macro = (ctx, at, a) => {
  const D = TECH_DEFAULTS.zoomPunch;
  const inB = opt(a, 'inBeats', D.inBeats), drop = opt(a, 'drop', D.drop), rot = opt(a, 'rotation', D.rotation);
  const peak = ctx.zoomDefault('zoom', opt(a, 'zoom', D.zoom)), to = ctx.zoomDefault('to', opt(a, 'to', D.to));
  return [MoveCamera(at, { duration: inB, zoom: peak, position: drop ? [0, -drop] : null, rotation: rot ? rot : null, ease: inB ? opt(a, 'inEase', D.inEase) : 'Linear' }),
    MoveCamera(at, { d: inB * 180, duration: opt(a, 'ret', D.ret), zoom: to, position: drop ? [0, 0] : null, rotation: rot ? 0 : null, ease: opt(a, 'ease', D.ease) })];
};

const stay0 = (a: Args) => a.stay === true;
const m_tiltBounce: Macro = (ctx, at, a) => {
  const D = TECH_DEFAULTS.tiltBounce;
  const deg = opt(a, 'deg', D.deg), inB = opt(a, 'inBeats', D.inBeats), beats = opt(a, 'beats', D.beats), ease = opt(a, 'ease', D.ease);
  const to = opt(a, 'to', D.to), count = Math.trunc(opt(a, 'count', D.count)), every = opt(a, 'every', null) ?? D.every ?? (stay0(a) ? beats : inB + beats), stay = opt(a, 'stay', false);
  const out: Ev[] = [];
  for (let k = 0; k < count; k++) {
    const r = k % 2 ? -deg : deg, d = k * every * 180;
    if (stay) { out.push(MoveCamera(at, { d, duration: beats, rotation: r, ease })); continue; }
    out.push(MoveCamera(at, { d, duration: inB, rotation: r, ease: inB ? opt(a, 'inEase', D.inEase) : 'Linear' }));
    out.push(MoveCamera(at, { d: d + inB * 180, duration: beats, rotation: to, ease }));
  }
  return out;
};

const m_shakeShort: Macro = (ctx, at, a) => {
  const D = TECH_DEFAULTS.shakeShort;
  const nb = opt(a, 'beats', D.beats), k = ctx.nk(at), unit = ctx.beatUnit === 'norm' ? '정규화 박' : '박';
  const maxSec = opt(a, 'maxSec', D.maxSec), t = ctx.level?.floorTime?.(Math.trunc(at[0]));
  const bpm = t && t.bpm > 0 ? t.bpm : ctx.chart.bpm;
  let beats = num(nb * k, 4);   // game field: beats at the floor's tile BPM (정규화 박 × normK)
  // "진동이 짧아야 속도감": a long shake past maxSec seconds is cut (0 / null = no cap). With 정규화 박 (150~300 BPM) the
  // default 0.5 beat is 0.1~0.2 s, so the cap only bites when the caller asks for a long shake
  if (maxSec && bpm > 0 && beats * 60 / bpm > maxSec) {
    const cut = num(maxSec * bpm / 60, 3);
    ctx.warnings.push(`shakeShort: ${nb}${unit} = ${num(beats * 60 / bpm, 2)}초라 ${maxSec}초(필드 ${cut}박)로 줄였습니다 — 길게 원하면 maxSec:0`);
    beats = cut;
  }
  return [ShakeScreen(at, opt(a, 'strength', D.strength), opt(a, 'intensity', D.intensity),
    { duration: beats, ease: opt(a, 'ease', D.ease), fadeOut: opt(a, 'fadeOut', D.fadeOut), eventTag: opt(a, 'eventTag', '') })];
};

const screenOff = (v: any) => (v === null ? null : (v as number[]).map((x) => num(Number(x) / OFFSET_K)));

const m_deco3dPull: Macro = (ctx, at, a) => {
  const D = TECH_DEFAULTS.deco3dPull, tag = req(a, 'tag');
  const frm = opt(a, 'from', D.from), to = opt(a, 'to', D.to), beats = opt(a, 'beats', D.beats), fade = opt(a, 'fade', D.fade);
  const fromOffset = opt(a, 'fromOffset', [0, 0]), toOffset = opt(a, 'toOffset', null), spin = opt(a, 'spin', null);
  const eventTag = opt(a, 'eventTag', '');
  return [MoveDecorations(at, tag, { visible: true, scale: ctx.sizeScale(tag, frm), positionOffset: screenOff(fromOffset), opacity: fade ? 0 : null, depth: opt(a, 'fromDepth', null), eventTag }),
    MoveDecorations(at, tag, { duration: beats, scale: ctx.sizeScale(tag, to), positionOffset: screenOff(toOffset), rotationOffset: spin, opacity: fade ? 100 : null,
      depth: opt(a, 'toDepth', null), ease: beats ? opt(a, 'ease', D.ease) : 'Linear', eventTag })];
};

const m_particleBurst: Macro = (ctx, at, a) => {
  const D = TECH_DEFAULTS.particleBurst, tags = tagList(a, 'tags'), n = tags.length;
  const [cx, cy] = opt(a, 'center', [0, 0]), spread = opt(a, 'spread', D.spread), beats = opt(a, 'beats', D.beats), ease = opt(a, 'ease', D.ease);
  const rnd = seeded(opt(a, 'seed', D.seed)), fade = opt(a, 'fade', D.fade), spin = opt(a, 'spin', D.spin), eventTag = opt(a, 'eventTag', '');
  const given = opt(a, 'color', null);
  let bg = opt(a, 'bg', null);
  if (given === null && bg === null) {
    // the background on screen at `at`: its image's main colour when there is one, else its colour (settings / CustomBackground)
    const B = ctx.level?.background?.(at);
    if (B?.warn) ctx.warnings.push(`particleBurst: ${B.warn}`);
    bg = B ? (B.imageMain ?? B.color) : ctx.level?.settings?.backgroundColor ?? '000000';
  }
  const color = given !== null ? ctx.color(given) : particleColor(ctx.color(bg), opt(a, 'colorMode', D.colorMode));
  const u = opt(a, 'u', null), size = opt(a, 'size', null);
  if (u !== null && size !== null) throw new Error('u · size 중 하나만 주세요');
  return tags.flatMap((t, i) => {
    const th = (i + rnd() * 0.8) / n * 2 * Math.PI, r = spread * (0.5 + 0.5 * rnd()), s = spin ? num((rnd() * 2 - 1) * spin, 1) : null;
    return [MoveDecorations(at, t, { visible: true, positionOffset: screenOff([cx, cy]), opacity: 100, color,
      scale: u !== null ? ctx.scale(u) : size !== null ? ctx.sizeScale(t, size) : null, eventTag }),
    MoveDecorations(at, t, { duration: beats, positionOffset: screenOff([cx + r * Math.cos(th), cy + r * Math.sin(th)]), rotationOffset: s,
      opacity: fade ? 0 : null, ease: beats ? ease : 'Linear', eventTag })];
  });
};

const m_trackDefault: Macro = (ctx, at, a) => {
  const L = ctx.level;
  if (!L) throw new Error('trackDefault 는 레벨 설정을 바꾸므로 vfx add · batch add 에서만 씁니다');
  const D = TECH_DEFAULTS.trackDefault;
  const want: Record<string, any> = { trackAnimation: opt(a, 'appear', D.trackAnimation), beatsAhead: opt(a, 'beatsAhead', D.beatsAhead),
    trackDisappearAnimation: opt(a, 'disappear', D.trackDisappearAnimation), beatsBehind: opt(a, 'beatsBehind', D.beatsBehind) };
  const st = L.settings, overwrite = opt(a, 'overwrite', false) === true;
  const now = Object.keys(want).map((k) => `${k} ${JSON.stringify(st[k] ?? null)}`).join(', ');
  const custom = (st.trackAnimation ?? 'None') !== 'None' || (st.trackDisappearAnimation ?? 'None') !== 'None';
  const anim = (L.actions || []).filter((e) => e.eventType === 'AnimateTrack').length;
  if (Object.entries(want).every(([k, v]) => st[k] === v)) { ctx.warnings.push(`trackDefault: 이미 같은 설정입니다 (${now})`); return []; }
  if ((custom || anim) && !overwrite) {
    ctx.warnings.push(`trackDefault: 덮어쓰지 않음 — 원래 맵에 타일 생성·사라짐 설정(${now})${anim ? `과 AnimateTrack ${anim}개` : ''}가 있습니다. 인터뷰에서 물어보고 바꾸기로 했으면 overwrite:true`);
    return [];
  }
  if (anim) ctx.warnings.push(`trackDefault: AnimateTrack ${anim}개가 있어 그 이벤트 뒤로는 레벨 설정 대신 그 값이 쓰입니다`);
  ctx.settingsPatch = want;
  return [];
};

const m_cameraTileFollow: Macro = (ctx, at, a) => {
  const D = TECH_DEFAULTS.cameraTileFollow;
  const tiles = Math.trunc(req(a, 'tiles')), every = Math.max(1, Math.trunc(opt(a, 'every', D.every)));
  const pos = opt(a, 'position', D.position), ease = opt(a, 'ease', D.ease), zoom = opt(a, 'zoom', null), stepBeats = opt(a, 'stepBeats', null);
  const eventTag = opt(a, 'eventTag', ''), f0 = Math.trunc(at[0]), ft = ctx.level?.floorTime;
  if (!(tiles >= 1)) throw new Error(`tiles 는 1 이상입니다: ${tiles}`);
  if (Math.abs(at[1]) > 1e-6) ctx.warnings.push(`cameraTileFollow: 타일 ${f0} 위(angleOffset 0)부터 놓습니다 (박이 타일 사이였음)`);
  const out: Ev[] = [];
  let end = f0 + tiles;
  for (let f = f0; f < f0 + tiles; f += every) {
    const g = Math.min(f0 + tiles, f + every);
    let dur: number;
    const A = ft ? ft(f) : null, B = ft ? ft(g) : null;
    if (ft && !A) { ctx.warnings.push(`cameraTileFollow: 타일 ${f} 이 레벨 끝을 넘어 거기서 멈춥니다`); end = f; break; }
    if (A && B) dur = (B.sec - A.sec) * A.bpm / 60;
    else dur = (stepBeats ?? every) * (g - f) / every * ctx.nk([f, 0]);   // no level: stepBeats in the macro's beat unit
    out.push(MoveCamera([f, 0], { duration: num(dur, 3), relativeTo: 'Tile', position: pos, zoom: f === f0 ? zoom : null, ease: dur ? ease : 'Linear', eventTag }));
  }
  if (opt(a, 'back', true) && (!ft || ft(end))) {
    const bb = num(opt(a, 'backBeats', D.backBeats) * ctx.nk([end, 0]), 4);
    out.push(MoveCamera([end, 0], { duration: bb, relativeTo: 'Player', position: [0, 0], ease: bb ? opt(a, 'backEase', D.backEase) : 'Linear', eventTag }));
  }
  return out;
};

const m_offhandMark: Macro = (ctx, at, a) => {
  if (req(a, 'approved') !== true)
    throw new Error('offhandMark(왼손 표시)는 자동으로 넣지 않습니다. 빠른 곡·손이 꼬이는 패턴일 때 인터뷰에서 물어보고, 사용자가 승인했으면 approved:true');
  const D = TECH_DEFAULTS.offhandMark, [p, q] = req(a, 'range'), parity = opt(a, 'parity', D.parity);
  if (parity !== 'odd' && parity !== 'even') throw new Error(`parity 는 odd(범위 두 번째 타일부터) · even(첫 타일부터) 입니다: ${parity}`);
  const style = opt(a, 'style', null) ?? ctx.level?.settings?.trackStyle ?? 'Standard';
  return [RecolorTrack(at, p + (parity === 'odd' ? 1 : 0), q, ctx.color(opt(a, 'color', D.color)), style,
    { gapLength: Math.max(0, Math.trunc(opt(a, 'gap', D.gap))), eventTag: opt(a, 'eventTag', '') })];
};

/** 정규화 박 (normbeat.ts, 사용자 정의 "bpm 을 2^n 배로 150~300 에 넣고 180° = 한 박"): technique macros read every beat
 *  length / delay argument in 정규화 박 by default (beatUnit "tile" = the old meaning, beats at the floor's tile BPM). */
export const NORM_TECH = new Set(['letterbox', 'zoomPunch', 'tiltBounce', 'shakeShort', 'deco3dPull', 'particleBurst', 'cameraTileFollow',
  'shapePop', 'lineSplit', 'flatWipe',   // flatbasics.ts
  'bgSplit', 'waveLayers']);   // flatmotion.ts
/** general macros whose beat arguments (lengths and delays) all scale together: 정규화 박 only on request (beatUnit "norm"),
 *  default unchanged so existing levels, storyboards and tests keep their output */
export const NORM_OPT = new Set(['md', 'cam', 'shake', 'kick', 'zoomPulse', 'zoomPunchCut', 'bloomPunch', 'flashPulse', 'maskWipe', 'iris',
  'tilePop', 'stagger', 'spinSteps', 'everyBeat', 'grid', 'ring']);
/** macros that apply normK themselves instead of expand()'s uniform scaling */
const NORM_SELF = new Set(['shakeShort', 'cameraTileFollow']);

export const MACROS: Record<string, Macro> = {
  raw: m_raw, show: m_show, hide: m_hide, md: m_md, cam: m_cam, bg: m_bg, shake: m_shake,
  kick: m_kick, zoomPump: m_zoomPump, zoomPulse: m_zoomPulse, zoomStairs: m_zoomStairs,
  zoomPunchCut: m_zoomPunchCut, glitchBurst: m_glitchBurst, blip: m_blip, bloomPunch: m_bloomPunch,
  flashPulse: m_flashPulse, strobeReveal: m_strobeReveal, typeOn: m_typeOn,
  imageSequence: m_imageSequence, imageSwap: m_imageSwap, maskWipe: m_maskWipe, iris: m_iris,
  tilePop: m_tilePop, recolorRange: m_recolorRange, recolorProgress: m_recolorProgress,
  dirBlur: m_dirBlur, frameDrop: m_frameDrop, repeat: m_repeat, resetBlock: m_resetBlock,
  stagger: m_stagger, spinSteps: m_spinSteps, everyBeat: m_everyBeat, grid: m_grid, ring: m_ring,
  letterbox: m_letterbox, zoomPunch: m_zoomPunch, tiltBounce: m_tiltBounce, shakeShort: m_shakeShort,
  deco3dPull: m_deco3dPull, particleBurst: m_particleBurst, trackDefault: m_trackDefault,
  cameraTileFollow: m_cameraTileFollow, offhandMark: m_offhandMark,
  shapePop: m_shapePop, lineSplit: m_lineSplit, flatWipe: m_flatWipe,   // flatbasics.ts
  bgSplit: m_bgSplit, waveLayers: m_waveLayers,   // flatmotion.ts
};

/** One storyboard timeline item -> events. Keys other than at/do/note are the macro's arguments. */
export function expand(ctx: Ctx, item: Record<string, any>): Ev[] {
  const name = item.do, fn = MACROS[name];
  if (!fn) throw new Error(`unknown macro '${name}'`);
  const args: Args = {};
  for (const [k, v] of Object.entries(item)) if (k !== 'at' && k !== 'do' && k !== 'note' && k !== 'beatUnit') args[k] = v;
  const unit = item.beatUnit ?? (NORM_TECH.has(name) ? 'norm' : 'tile');
  if (unit !== 'norm' && unit !== 'tile') throw new Error(`beatUnit 은 "norm"(정규화 박: BPM 을 2^n 배로 150~300 에 넣은 박) · "tile"(그 타일 BPM 의 박) 입니다: ${unit}`);
  if (unit === 'norm' && !NORM_TECH.has(name) && !NORM_OPT.has(name)) throw new Error(`${name} 는 beatUnit "norm" 을 지원하지 않습니다(박 길이 인자가 없거나 ms·위치 인자라서)`);
  const prev = ctx.beatUnit;
  ctx.beatUnit = unit;
  let out: Ev[];
  try { out = fn(ctx, item.at, args); } finally { ctx.beatUnit = prev; }
  // 정규화 박: lengths (duration) and delays (angleOffset past `at` on the same floor) scale together by normK(at);
  // NORM_SELF macros convert their own (seconds caps, real tile times)
  if (unit === 'norm' && !NORM_SELF.has(name)) {
    const k = ctx.normK(item.at), f0 = Math.trunc(Number(item.at[0])), a0 = num(Number(item.at[1]));
    if (k !== 1) for (const e of out) {
      if (typeof e.duration === 'number') e.duration = num(e.duration * k);
      if (typeof e.angleOffset === 'number' && e.floor === f0) e.angleOffset = num(a0 + (e.angleOffset - a0) * k);
    }
  }
  const tag = item.eventTag;
  if (tag && name !== 'repeat') for (const e of out) if ('eventTag' in e) e.eventTag = tag;
  return out;
}

// ---------------------------------------------------------------- decorations

const DECO_ORDER = ['floor', 'eventType', 'visible', 'decorationImage', 'tag', 'position', 'relativeTo', 'stickToFloor',
  'pivotOffset', 'rotation', 'lockRotation', 'scale', 'lockScale', 'tile', 'color', 'opacity', 'depth',
  'syncFloorDepth', 'parallax', 'parallaxOffset', 'imageSmoothing', 'blendMode', 'maskingType',
  'maskingTarget', 'useMaskingDepth', 'maskingFrontDepth', 'maskingBackDepth', 'hitbox',
  'hitboxTriggerType', 'hitboxRepeatInterval', 'hitboxEventTag', 'hitboxDetectTarget',
  'hitboxTargetPlanet', 'hitboxDecoTag', 'failHitboxType', 'failHitboxScale', 'failHitboxOffset',
  'failHitboxRotation'];
const DECO_FIXED: Record<string, any> = { eventType: 'AddDecoration', stickToFloor: false, tile: [1, 1], syncFloorDepth: false,
  maskingTarget: '', hitbox: 'None', hitboxTriggerType: 'Once', hitboxRepeatInterval: 1000,
  hitboxEventTag: '', hitboxDetectTarget: 'Planet', hitboxTargetPlanet: 'Any',
  hitboxDecoTag: '', failHitboxType: 'Box', failHitboxScale: [100, 100],
  failHitboxOffset: [0, 0], failHitboxRotation: 0 };
const DECO_META = new Set(['u', 'image', 'debugOnly', 'calibrate', 'note']);

export function decoration(ctx: Ctx, defaults: Record<string, any>, d: Record<string, any>, calib = false): Ev {
  const src: Record<string, any> = { ...defaults, ...d };
  const vals: Record<string, any> = structuredClone(DECO_FIXED);
  for (const [k, v] of Object.entries(src)) if (!DECO_META.has(k)) vals[k] = v;
  vals.decorationImage = src.image;
  vals.scale = ctx.scale(src.u ?? 100);
  vals.color = ctx.color(vals.color ?? 'ffffffff');
  if (calib && src.debugOnly) vals.visible = true;
  const out: Ev = {};
  for (const k of DECO_ORDER) if (k in vals) out[k] = vals[k];
  const extra = Object.keys(vals).filter((k) => !DECO_ORDER.includes(k));
  if (extra.length) throw new Error(`decoration ${d.tag}: unexpected fields ${extra}`);
  return out;
}
