// 강조(accent) 생성기: 바닥 룩(vfx looks) 위에 박·반박마다 짧게 거는 이펙트 패턴을 시드로 결정적으로 뽑는다. 순수 함수(파일·DOM 없음):
// 통계 파일·레벨·룩 후보 파일은 cli/accents.ts 가 읽어 넘긴다.
//   패턴 = 항목 목록 {종류, 주기(박), 박 위치(정박·반박·4분·엇박), 길이(1/4~1/2박), 값}. 강도 단계(core/intensity.ts)가 양(주기)과 세기를,
//   느낌 태그가 재료(필터·이벤트·이징)를 정한다. 근거: src/data/accent-stats.json(tools/gen-accent-stats.mjs) — 없으면 기본 해석(basis "default").
//   종류: filter(SetFilter 짧게 켬→끔) · invert(SetFilter Invert 켬→끔) · flash(Flash 사라지는 모양) · shake(ShakeScreen) ·
//         camera(zoomPulse 또는 kick 매크로) · tile(ScreenTile → 1x1) · framerate(SetFrameRate → 끔) · hom(HallOfMirrors 켬→끔) ·
//         lookSwap(룩 통째 교체: --looks 후보의 lookOps)
// 바닥 룩을 지우지 않기: 강조 SetFilter 는 켬·끔 모두 disableOthers:false, 룩에 있는 필터·HallOfMirrors 는 강조 재료에서 뺀다(끄는 op 가
//   룩 필터까지 끄므로). Bloom 은 바닥 룩 것이라 강조로 쓰지 않는다. 되돌리기: ScreenTile [1,1] · SetFrameRate enabled false.
// 안전장치(기본 켬): 화면 전체 밝기 반전·깜빡임(Flash 불투명도 ≥ 10, Invert, 밝기 차 큰 룩 교체)을 어느 1초 창에서도 3회 이하
//   (WCAG 2.3.1 세 번 깜빡임 기준; 같은 프레임(1/60초 안)의 깜빡임은 한 번으로 셈 — gen-accent-stats 의 셈과 같음), 같은 강조 항목을
//   박마다(간격 ≤ 1박) 이어 쓰는 깜빡임은 maxRun 회까지(accent-stats safety.maxConsecutive 정의), Flash 불투명도는 min(DB p90, 60).
//   연타·화면 밖(off/edge) 위험 창(risk)에서는 강도를 streakStepDown 단계 낮추고 시야를 가리는 강조(Invert · 큰 Flash · HallOfMirrors ·
//   ScreenTile)를 뺀다. 적용 내역은 후보의 safety 에 남는다.
import { rng, lookOps, screenEstimate, SETTINGS_BG_OFF } from './looks.ts';
import type { Rng, Look } from './looks.ts';
import {
  resolveLevel, stepDown, streakStepOf, blendFeels, quantileOf, clampLevel,
} from './intensity.ts';
import type { IntensityStats, IntensityLevel, Scope } from './intensity.ts';
import { DEFAULT_LEVELS } from './intensity.ts';
import { normBpm, normToFieldK } from './normbeat.ts';

// ------------------------------------------------------------------ stats contract (accent-stats.json, version 1)

type Pct = Record<string, number>;
export type AccentStat = {
  maps: number; authors: number; perBeat?: Pct; durBeats?: Pct;
  beatPos?: { onBeat?: number; half?: number; quarter?: number; other?: number };
  value?: Record<string, any>;
  holdout?: { maps?: number; authors?: number; perBeatP50?: number; sameDirection?: boolean };
  lift?: number; basis?: 'db' | 'weak' | 'default' | string;
};
export type AccentStats = {
  version: number;
  source?: { class?: string; fastBpmMin?: number; maps?: number; authors?: number; note?: string };
  accents: Record<string, AccentStat>;
  lookSwap?: { maps?: number; authors?: number; periodBeats?: Pct; holdout?: any; basis?: string };
  safety?: { flashOpacityP90?: number; maxFlashPerSec?: number; maxConsecutive?: number; note?: string };
  streakDowngrade?: number;
};

const isNum = (x: any) => typeof x === 'number' && isFinite(x);
export function checkAccentStats(s: any): string[] {
  const bad: string[] = [];
  if (!s || typeof s !== 'object') return ['JSON 객체가 아님'];
  if (s.version !== 1) bad.push(`version 이 1 이 아님: ${s.version}`);
  if (!s.accents || typeof s.accents !== 'object' || Array.isArray(s.accents)) bad.push('accents 가 없음');
  else for (const [k, v] of Object.entries<any>(s.accents)) {
    if (!v || typeof v !== 'object') { bad.push(`accents.${k} 가 객체가 아님`); continue; }
    for (const f of ['perBeat', 'durBeats', 'beatPos', 'value']) if (v[f] != null && typeof v[f] !== 'object') bad.push(`accents.${k}.${f} 가 객체가 아님`);
    if (v.basis != null && !['db', 'weak', 'default'].includes(v.basis)) bad.push(`accents.${k}.basis 는 db|weak|default: ${v.basis}`);
  }
  if (s.safety != null) {
    if (s.safety.flashOpacityP90 != null && !isNum(s.safety.flashOpacityP90)) bad.push('safety.flashOpacityP90 가 숫자가 아님');
    if (s.safety.maxFlashPerSec != null && !isNum(s.safety.maxFlashPerSec)) bad.push('safety.maxFlashPerSec 가 숫자가 아님');
  }
  if (s.streakDowngrade != null && !isNum(s.streakDowngrade)) bad.push('streakDowngrade 가 숫자가 아님');
  return bad;
}

// ------------------------------------------------------------------ safety constants

/** 고정 상한. maxFlashPerSec 는 WCAG 2.3.1(1초에 세 번 넘게 깜빡이지 않기); 통계가 더 작게 주면 그것을 쓰고, 더 크게 줘도 3 을 넘지 않는다. */
export const SAFETY = {
  maxFlashPerSec: 3,
  /** 같은 강조 항목을 박마다(간격 ≤ runGapBeats) 이어 쓰는 깜빡임 최대 개수 — 기본 해석(통계 maxConsecutive 가 더 작으면 그것) */
  maxRun: 6, runGapBeats: 1,
  /** 이 간격(초) 안의 깜빡임은 같은 프레임 = 한 번으로 셈 */
  sameFrameSec: 1 / 60,
  /** Flash 불투명도 고정 상한(DB p90 과 중 작은 값). 60 = expressions.md §1.2 의 p75 */
  flashOpacityHard: 60,
  /** 이 불투명도 이상 Flash 는 깜빡임으로 센다(10 = WCAG 의 상대 휘도 10% 변화 근사) */
  flashCountMin: 10,
  /** 이 불투명도 이상 Flash 는 "시야 가림"(위험 창에서 뺌) — 기본 해석 */
  flashBig: 30,
  /** 룩 교체에서 추정 화면 휘도(0..255, looks.ts screenEstimate) 차가 이 이상이면 깜빡임으로 센다(≈10%) */
  lookSwapDeltaY: 25,
} as const;

// ------------------------------------------------------------------ pattern types

export type Kind = 'filter' | 'invert' | 'flash' | 'shake' | 'camera' | 'tile' | 'framerate' | 'hom' | 'lookSwap';
export const KINDS: Kind[] = ['filter', 'invert', 'flash', 'shake', 'camera', 'tile', 'framerate', 'hom', 'lookSwap'];
export type Pos = 'onBeat' | 'half' | 'quarter' | 'other';
export type PatternItem = {
  kind: Kind; what: string; period: number; offset: number; len: number; pos: Pos; barFirst?: boolean;
  value: Record<string, any>; basis: string; why?: string; count?: number;
};
export type RiskWindow = { from: number; to: number; reason: string };
export type CustomItem = { kind: Kind; what?: string; period: number; offset?: number; pos?: Pos; len?: number; value?: Record<string, any> };
export type AccentOptions = {
  accentStats?: AccentStats | null; intensityStats?: IntensityStats | null;
  seed?: string | number; n?: number; from?: number; to?: number;
  /** 레벨 기본 BPM·pitch(%) — 안전장치의 초 계산(실제 재생 = 곡 초 ÷ pitch) */
  bpm?: number; pitch?: number;
  /** 카메라 킥의 기준 줌(레벨 settings.zoom; 없으면 100) */
  zoom?: number;
  /** 느낌 키(intensity.ts parseFeels 결과). 비면 후보마다 기본 순환 */
  feels?: string[];
  intensity?: number;
  /** 강도 통계 {all, drop} 중 어느 값(기본 all) */
  scope?: Scope;
  /** breakcore | basic | offbeat | sparse | {name, items} */
  pattern?: string | { name: string; items: CustomItem[] };
  /** 룩 교체 재료: [0] = 바닥 룩(이미 깔린 룩) */
  looks?: (Look & { settingsOps?: any[]; label?: string })[];
  risk?: RiskWindow[];
  /** 레벨·룩에서 이미 쓰는 필터(강조 재료에서 뺌) · HallOfMirrors 사용 여부 */
  avoidFilters?: string[]; avoidHom?: boolean;
  /** false = --no-safety (깜빡임 상한·불투명도 상한 끔, 위반은 warnings 로) */
  safety?: boolean;
};
export type CappedEntry = { rule: 'flashPerSec' | 'flashRun' | 'flashOpacity'; kind: Kind; what: string; count: number; beats: number[]; detail: string };
export type Downgrade = { from: number; to: number; reason: string; intensityFrom: number; intensityTo: number; removed: number; weakened: number };
export type AccentCandidate = {
  index: number; seed: string; feel: string[]; intensity: number;
  pattern: { name: string; items: PatternItem[] };
  ops: any[]; settingsOps?: any[];
  safety: { on: boolean; capped: CappedEntry[]; downgraded: Downgrade[]; flashes: number; maxPerSec: number; warnings: string[] };
  basis: any;
};
export type AccentResult = {
  seed: string; from: number; to: number; bpm: number; pitch: number; zoom: number; pattern: string; intensity: number;
  safetyRules: any; notes: string[]; candidates: AccentCandidate[];
};

// ------------------------------------------------------------------ defaults (기본 해석)

/** 짧은 강조 필터 세기(분위 표). looks-stats pointIntensityGen(맵 DB, 이상값 뺀 짧은 구간 첫 세기)과 expressions.md §1.3 에서 옮김. */
const FILTER_INT: Record<string, Pct> = {
  Compression: { 10: 50, 25: 100, 50: 100, 75: 240, 90: 500 },
  Pixelate: { 10: 5, 25: 20, 50: 35, 75: 100, 90: 240 },
  VHS: { 10: 20, 25: 25, 50: 100, 75: 100, 90: 100 },
  LightWater: { 10: 22, 25: 35, 50: 100, 75: 200, 90: 500 },
  GaussianBlur: { 10: 70, 25: 200, 50: 300, 75: 500, 90: 777 },
  Blur: { 10: 25, 25: 55, 50: 100, 75: 200, 90: 500 },
  Aberration: { 10: 45, 25: 50, 50: 55, 75: 60, 90: 77.5 },
};
/** 값이 늘 100 인 필터(expressions.md §1.3) */
const FIXED100 = new Set(['Glitch', 'Neon', 'Invert', 'EdgeBlackLine', 'Arcade', 'EightiesTV']);
/** ScreenTile 값(looks-stats pointEvents.ScreenTile.topValues 의 맵 수) */
const TILE_VALUES: { v: [number, number]; w: number }[] = [{ v: [-1, -1], w: 18 }, { v: [-1, 1], w: 9 }, { v: [0.5, 1], w: 5 }, { v: [0.8, 1], w: 4 }, { v: [2, 2], w: 3 }];
/** SetFrameRate 끊김 값(낮은 쪽: 20-44 구간 53%, 10-19 12%, <10 16% 중 끊김이 보이는 값) */
const FPS_VALUES = [12, 15, 20, 24];
/** 강도 단계 → 통계 분위(accent-stats value 분위표를 읽을 때) */
const LEVEL_Q: Record<number, number> = { 1: 0.1, 2: 0.25, 3: 0.5, 4: 0.75, 5: 0.9 };
const SHAKE_INTENSITY: Record<number, number> = { 1: 100, 2: 100, 3: 171, 4: 300, 5: 500 };
const ROT_DEG: Record<number, number> = { 1: 4, 2: 5, 3: 6, 4: 10, 5: 15 };
const POP_COLORS = ['ffd1e8', 'c8f0ff', 'fff3b0', 'd9c8ff'];
const ROTATION: Record<string, string[][]> = {
  breakcore: [['glitch'], ['aggressive'], ['glitch', 'aggressive'], ['retro'], ['pop']],
  basic: [['clean'], ['glitch'], ['aggressive'], ['pop'], ['dreamy'], ['retro']],
};

const r3 = (x: number) => Math.round(x * 1000) / 1000;
const r2 = (x: number) => Math.round(x * 100) / 100;
const q16 = (x: number) => Math.round(x * 16) / 16;
const snap = (x: number, steps: number[]) => steps.reduce((b, s) => (Math.abs(Math.log(s / x)) < Math.abs(Math.log(b / x)) ? s : b), steps[0]);
export function posOf(offset: number): Pos {
  const f = ((offset % 1) + 1) % 1;
  if (f < 1e-6 || f > 1 - 1e-6) return 'onBeat';
  if (Math.abs(f - 0.5) < 1e-6) return 'half';
  if (Math.abs(f - 0.25) < 1e-6 || Math.abs(f - 0.75) < 1e-6) return 'quarter';
  return 'other';
}
const POS_OFFSET: Record<Pos, number> = { onBeat: 0, half: 0.5, quarter: 0.25, other: 0.333 };

export function statKey(kind: Kind, what: string): string {
  switch (kind) {
    case 'filter': return 'SetFilter:' + what;
    case 'invert': return 'SetFilter:Invert';
    case 'flash': return 'Flash';
    case 'shake': return 'ShakeScreen';
    case 'camera': return 'MoveCamera';
    case 'tile': return 'ScreenTile';
    case 'framerate': return 'SetFrameRate';
    case 'hom': return 'HallOfMirrors';
    default: return 'lookSwap';
  }
}

// ------------------------------------------------------------------ generator

type Ctx = {
  R: Rng; I: number; L: IntensityLevel; S: AccentStats | null; blend: ReturnType<typeof blendFeels>;
  avoid: Set<string>; avoidHom: boolean; looks: number; notes: string[];
  /** 정규화 박 1 개 = 레벨 박 몇 개(normbeat.ts; 레벨 BPM 150~300 이면 1). 강조 길이(len)에만 쓴다 — 주기·박 위치는 레벨 박 그대로 */
  kLen: number;
};

function entryOf(S: AccentStats | null, key: string): AccentStat | null { const e = S?.accents?.[key]; return e && typeof e === 'object' ? e : null; }
function basisOf(S: AccentStats | null, kind: Kind, what: string): string {
  if (kind === 'lookSwap') return S?.lookSwap ? String(S.lookSwap.basis ?? 'db') : 'default';
  const e = entryOf(S, statKey(kind, what));
  if (!e) return 'default';
  if (e.holdout && e.holdout.sameDirection === false) return 'weak';
  return String(e.basis ?? 'db');
}
/** 길이: 통계 durBeats p25~p75 에서 뽑아 [lo, hi] 로 자르고 1/16박 단위로; 없으면 def */
function lenOf(c: Ctx, kind: Kind, what: string, lo: number, hi: number, def: number): number {
  const d = entryOf(c.S, statKey(kind, what))?.durBeats;
  const a = quantileOf(d, 0.25), b = quantileOf(d, 0.75);
  const x = a != null && b != null ? c.R.uni(Math.min(a, b), Math.max(a, b)) : def;
  return Math.min(hi, Math.max(lo, q16(x)));
}
function pickW<T>(R: Rng, xs: T[], w: number[]): T | null { return xs.length ? R.pick(xs, w) : null; }
function pickEase(c: Ctx, fallback: string[]): string {
  const ks = Object.keys(c.blend.ease);
  return ks.length ? c.R.pick(ks, ks.map((k) => c.blend.ease[k])) : c.R.pick(fallback);
}
/** 강조 필터 고르기: prefer(이 순서 우선, 느낌에 있으면 가중↑) → 없으면 느낌 필터 → 없으면 null. 룩·레벨이 쓰는 필터와 이미 고른 것은 뺌. */
function pickFilter(c: Ctx, prefer: string[], used: Set<string>): string | null {
  const ok = (f: string) => !c.avoid.has(f) && !used.has(f) && f !== 'Invert';
  const pre = prefer.filter(ok);
  if (pre.length) return c.R.pick(pre, pre.map((f) => 1 + 2 * (c.blend.filters[f] ?? 0)));
  const fe = Object.keys(c.blend.filters).filter(ok);
  return pickW(c.R, fe, fe.map((f) => c.blend.filters[f]));
}
function tileValue(c: Ctx): [number, number] {
  const tv = entryOf(c.S, 'ScreenTile')?.value?.topValues;
  if (Array.isArray(tv)) {
    const xs: { v: [number, number]; w: number }[] = [];
    for (const t of tv) { let v: any; try { v = typeof t.v === 'string' ? JSON.parse(t.v) : t.v; } catch { continue; }
      if (Array.isArray(v) && v.length === 2 && v.every(isNum) && !(v[0] === 1 && v[1] === 1) && isNum(t.maps) && t.maps > 0) xs.push({ v: [v[0], v[1]], w: t.maps }); }
    if (xs.length) return c.R.pick(xs, xs.map((x) => x.w)).v;
  }
  return c.R.pick(TILE_VALUES, TILE_VALUES.map((x) => x.w)).v;
}
function fpsValue(c: Ctx): number {
  const p = entryOf(c.S, 'SetFrameRate')?.value?.frameRate;
  const a = quantileOf(p, 0.25), b = quantileOf(p, 0.5);
  if (a != null && b != null && b >= 1) return Math.max(1, Math.trunc(c.R.uni(Math.max(1, a), b)));
  return c.R.pick(FPS_VALUES);
}
function item(c: Ctx, kind: Kind, what: string, period: number, offset: number, len: number, value: Record<string, any>, why: string, barFirst = false): PatternItem {
  // len 은 정규화 박(accent-stats durBeats 는 곡 BPM 박이고 근거 맵이 대부분 곡 BPM 180~260 = 정규화 박과 같음) → 레벨 박. 늘어날 때(레벨 BPM ≥ 300)는
  // 다음 반복과 겹쳐 끄는 op 가 다음 켬을 지우지 않게 주기의 절반까지만
  const L = c.kLen === 1 ? Math.min(len, period) : Math.min(len * c.kLen, Math.max(Math.min(len, period), period / 2));
  return { kind, what, period, offset: r3(offset), len: r3(L), pos: posOf(offset), ...(barFirst ? { barFirst: true } : {}), value, basis: basisOf(c.S, kind, what), why };
}
function cameraItem(c: Ctx, period: number, offset: number, why: string): PatternItem {
  const rot = (c.blend.keys.includes('pop') || c.blend.keys.includes('aggressive')) && c.R.next() < 0.35;
  const len = lenOf(c, 'camera', 'MoveCamera', 0.25, Math.min(1, period), Math.min(0.5, period));
  return item(c, 'camera', rot ? 'kick' : 'zoomPulse', period, offset, len, { mode: rot ? 'rot' : 'zoom', ease: pickEase(c, ['OutCirc', 'OutCubic']) }, why);
}
function flashItem(c: Ctx, period: number, offset: number, why: string, barFirst: boolean): PatternItem {
  const color = c.blend.bloom === 'color' ? c.R.pick(POP_COLORS) : 'ffffff';
  const len = lenOf(c, 'flash', 'Flash', 0.25, 1, c.blend.keys[0] === 'dreamy' ? 1 : 0.5);
  return item(c, 'flash', 'Flash', period, offset, len, { color, plane: 'Foreground', ease: 'Linear' }, why, barFirst);
}

function buildBreakcore(c: Ctx): PatternItem[] {
  const { I } = c, out: PatternItem[] = [], used = new Set<string>();
  out.push(cameraItem(c, I >= 3 ? 1 : I === 2 ? 2 : 4, 0, '박마다 카메라 킥(breakcore)'));
  if (I >= 2) {
    const f = pickFilter(c, ['Glitch', 'Compression'], used);
    if (f) { used.add(f); out.push(item(c, 'filter', f, I >= 3 ? 1 : 2, 0.5, lenOf(c, 'filter', f, 0.25, 0.25, 0.25), {}, '반박 Glitch/Compression 짧게(breakcore)')); }
    else c.notes.push('반박 필터: 룩·레벨이 Glitch·Compression 과 느낌 필터를 모두 써서 뺌');
  }
  const canInvert = !c.avoid.has('Invert') && I >= 3;
  const invW = canInvert ? (c.blend.keys.some((k) => k === 'aggressive' || k === 'glitch') ? 0.6 : 0.3) : 0;
  if (c.R.next() < invW) out.push(item(c, 'invert', 'Invert', 4, 0, lenOf(c, 'invert', 'Invert', 0.25, 0.5, 0.5), {}, '마디 첫 박 Invert(breakcore)', true));
  else out.push(flashItem(c, 4, 0, '마디 첫 박 Flash(breakcore)', true));
  if (I >= 2) { const p = I >= 4 ? 4 : 8; out.push(item(c, 'tile', 'ScreenTile', p, p - 0.5, 0.25, { tile: tileValue(c) }, '순간 ScreenTile(breakcore)')); }
  if (I >= 4) out.push(item(c, 'framerate', 'SetFrameRate', 8, 6, lenOf(c, 'framerate', 'SetFrameRate', 0.25, 0.5, 0.5), { frameRate: fpsValue(c) }, '프레임 끊기(breakcore, 강도 4+)'));
  if (I >= 4 && (c.blend.keys.includes('aggressive') || I >= 5)) out.push(item(c, 'shake', 'ShakeScreen', 4, 0, lenOf(c, 'shake', 'ShakeScreen', 0.25, 0.5, 0.5), {}, '마디 첫 박 흔들림(breakcore, 강도 4+)', true));
  if (c.looks >= 2) out.push(item(c, 'lookSwap', 'look', I >= 5 ? 2 : 4, 0, 0, {}, `${I >= 5 ? 2 : 4}박마다 룩 교체(breakcore)`));
  if (c.looks >= 2 && I >= 5) { const p25 = quantileOf(c.S?.lookSwap?.periodBeats, 0.25); if (p25 != null && p25 > 2) c.notes.push(`룩 교체 2박(breakcore 강도 5)은 DB 주기 p25 ${r2(p25)}박보다 짧음(accent-stats lookSwap: p25/50/75 = ${['25', '50', '75'].map((k) => r2((c.S!.lookSwap!.periodBeats as any)[k])).join('/')}박) — 사용자가 고른 패턴이라 그대로 두되 근거 밖`); }
  return out;
}

function buildBasic(c: Ctx): PatternItem[] {
  const { I, L } = c, ev = c.blend.events, out: PatternItem[] = [], used = new Set<string>();
  let rate = 0;
  if (ev.MoveCamera && L.cameraPerBeat > 0) out.push(cameraItem(c, snap(1 / L.cameraPerBeat, [1, 2, 4, 8]), 0, `카메라 킥 ${r2(L.cameraPerBeat)}/박(강도 ${I})`));
  if (ev.Flash && L.flashPerBeat > 0) { const p = snap(1 / L.flashPerBeat, [2, 4, 8, 16]); rate += 1 / p; out.push(flashItem(c, p, 0, `Flash ${p}박마다(강도 ${I})`, p >= 4)); }
  if (ev.SetFilter) {
    const f = pickFilter(c, [], used);
    if (f) {
      used.add(f);
      const p = snap(1 / Math.max(0.125, L.accentPerBeat - rate), [1, 2, 4, 8]);
      const bp = entryOf(c.S, statKey('filter', f))?.beatPos;
      const ps: Pos[] = ['half', 'quarter', 'other'];
      const w = ps.map((k) => (bp && isNum((bp as any)[k]) ? (bp as any)[k] : k === 'half' ? 0.6 : 0.2));
      const pos = c.R.pick(ps, w);
      out.push(item(c, 'filter', f, p, (p >= 2 ? p - 1 : 0) + POS_OFFSET[pos], lenOf(c, 'filter', f, 0.25, 0.5, 0.25), {}, `${f} 짧게 ${p}박마다(${pos})`));
    }
  }
  if (ev.ShakeScreen && L.shakePerBeat > 0) out.push(item(c, 'shake', 'ShakeScreen', snap(1 / L.shakePerBeat, [4, 8, 16, 32]), 0, lenOf(c, 'shake', 'ShakeScreen', 0.25, 0.5, 0.5), {}, '마디 첫 박 흔들림', true));
  if (ev.ScreenTile && I >= 3) out.push(item(c, 'tile', 'ScreenTile', 8, 7.5, 0.25, { tile: tileValue(c) }, '순간 ScreenTile'));
  if (ev.SetFrameRate && I >= 3) out.push(item(c, 'framerate', 'SetFrameRate', 8, 3.5, lenOf(c, 'framerate', 'SetFrameRate', 0.25, 0.5, 0.5), { frameRate: fpsValue(c) }, '프레임 끊기'));
  if (ev.Invert && I >= 4 && !c.avoid.has('Invert')) out.push(item(c, 'invert', 'Invert', 8, 6, 0.5, {}, 'Invert 순간(강도 4+)'));
  if (c.looks >= 2) { const p = snap(L.lookSwapBeats, [2, 4, 8, 16]); out.push(item(c, 'lookSwap', 'look', p, 0, 0, {}, `${p}박마다 룩 교체`)); }
  return out;
}
function buildOffbeat(c: Ctx): PatternItem[] {
  const out: PatternItem[] = [], used = new Set<string>();
  const f = pickFilter(c, ['Glitch', 'Compression', 'Pixelate'], used);
  if (f) out.push(item(c, 'filter', f, 1, 0.5, 0.25, {}, '반박마다 필터(offbeat)'));
  out.push(flashItem(c, 4, 0, '마디 첫 박 Flash(offbeat)', true));
  out.push(cameraItem(c, 2, 0, '2박마다 카메라(offbeat)'));
  return out;
}
function buildSparse(c: Ctx): PatternItem[] {
  return [flashItem(c, 8, 0, '두 마디 첫 박 Flash(sparse)', true), cameraItem(c, 4, 0, '마디마다 카메라(sparse)')];
}
const KIND_WHAT: Partial<Record<Kind, string>> = { invert: 'Invert', flash: 'Flash', shake: 'ShakeScreen', tile: 'ScreenTile', framerate: 'SetFrameRate', hom: 'HallOfMirrors', lookSwap: 'look' };
function buildCustom(c: Ctx, items: CustomItem[]): PatternItem[] {
  if (!Array.isArray(items) || !items.length) throw new Error('패턴 items 가 비었습니다');
  return items.map((x, i) => {
    if (!x || !KINDS.includes(x.kind)) throw new Error(`패턴 항목 ${i}: kind 는 ${KINDS.join('|')} 중 하나: ${x?.kind}`);
    if (!(isNum(x.period) && x.period > 0)) throw new Error(`패턴 항목 ${i}: period(박) 는 0 보다 큰 수`);
    const what = x.kind === 'filter' ? x.what : x.kind === 'camera' ? (x.what === 'kick' ? 'kick' : 'zoomPulse') : KIND_WHAT[x.kind]!;
    if (!what) throw new Error(`패턴 항목 ${i}: filter 에는 what(필터 이름)이 필요합니다`);
    if (x.kind === 'filter' && (c.avoid.has(what) || what === 'Invert')) throw new Error(`패턴 항목 ${i}: ${what} 은 룩·레벨이 쓰는 필터라 강조로 끄면 룩까지 꺼집니다${what === 'Invert' ? ' (Invert 는 kind "invert")' : ''}`);
    if (x.kind === 'hom' && c.avoidHom) throw new Error(`패턴 항목 ${i}: 룩·레벨이 HallOfMirrors 를 써서 강조로 끌 수 없습니다`);
    const offset = isNum(x.offset) ? x.offset! : POS_OFFSET[x.pos ?? 'onBeat'] ?? 0;
    const len = isNum(x.len) ? x.len! : x.kind === 'lookSwap' ? 0 : 0.25;
    if (x.kind !== 'lookSwap' && !(len > 0 && len <= x.period)) throw new Error(`패턴 항목 ${i}: len 은 0 < len ≤ period`);
    const v: Record<string, any> = { ...(x.value ?? {}) };
    if (x.kind === 'camera' && !v.mode) v.mode = what === 'kick' ? 'rot' : 'zoom';
    if (x.kind === 'camera' && !v.ease) v.ease = pickEase(c, ['OutCirc']);
    if (x.kind === 'flash') { v.color ??= 'ffffff'; v.plane ??= 'Foreground'; v.ease ??= 'Linear'; }
    if (x.kind === 'tile' && !Array.isArray(v.tile)) v.tile = tileValue(c);
    if (x.kind === 'framerate' && !isNum(v.frameRate)) v.frameRate = fpsValue(c);
    return item(c, x.kind, what, x.period, offset, len, v, '사용자 패턴', posOf(offset) === 'onBeat' && x.period >= 4 && offset % 4 === 0);
  });
}

// ------------------------------------------------------------------ values at an intensity

function filterIntensity(c: { S: AccentStats | null }, f: string, q: number): number {
  if (FIXED100.has(f)) return 100;
  const p = entryOf(c.S, 'SetFilter:' + f)?.value?.intensity ?? FILTER_INT[f];
  const v = quantileOf(p, q);
  return v == null ? 100 : Math.round(v);
}

type Occ = { it: PatternItem; idx: number; beat: number; len: number; I: number; risk: RiskWindow | null; ops: any[]; flashy: boolean; opacity?: number; lookIdx?: number; k: number };

/** one occurrence's ops at intensity I. Returns null when the item is dropped (view-blocking in a risk window). */
/** 카메라 킥 줌 비율 폭(0..1). 강도 통계 cameraZoomDelta 가 1 이하면 그 비율, 1 보다 크면(gen-intensity-stats 는 |새 줌 − 직전 줌| 줌 % 절대 차)
 *  킥 비율로 쓸 수 없어 accent-stats MoveCamera.value.zoomDelta(비율) 분위 → 없으면 기본 해석 표. 0.05~0.35 로 자름. */
export function kickDelta(S: AccentStats | null, L: IntensityLevel, I: number): { d: number; from: string } {
  let d: number, from: string;
  const zd = entryOf(S, 'MoveCamera')?.value?.zoomDelta, qd = quantileOf(zd, LEVEL_Q[clampLevel(I)]);
  if (L.cameraZoomDelta > 0 && L.cameraZoomDelta <= 1) { d = L.cameraZoomDelta; from = 'intensity.cameraZoomDelta'; }
  else if (qd != null && qd > 0) { d = qd; from = 'accent-stats MoveCamera.value.zoomDelta'; }
  else { d = DEFAULT_LEVELS[String(clampLevel(I))].cameraZoomDelta; from = 'default'; }
  return { d: Math.min(0.35, Math.max(0.05, d)), from };
}
function occOps(o: Occ, c: { S: AccentStats | null; zoom: number; IS: IntensityStats | null; opCap: number; safety: boolean; looks: Look[]; scope: Scope }, capped: (rule: CappedEntry['rule'], o: Occ, detail: string) => void): any[] {
  const L = resolveLevel(c.IS, o.I, c.scope).v, it = o.it, b = r3(o.beat), e = r3(o.beat + o.len), v = it.value;
  const add = (beat: number, what: string, params: any) => ({ op: 'add', beat, what, params });
  switch (it.kind) {
    case 'filter': case 'invert': {
      const f = it.kind === 'invert' ? 'Invert' : it.what;
      const n = isNum(v.intensity) ? v.intensity : filterIntensity(c, f, L.filterIntensityQ);
      const p = (on: boolean) => ({ filter: f, enabled: on, intensity: n, duration: 0, ease: 'Linear', disableOthers: false });
      return [add(b, 'SetFilter', p(true)), add(e, 'SetFilter', p(false))];
    }
    case 'flash': {
      let op = isNum(v.opacity) ? v.opacity : L.flashOpacity;
      if (op > c.opCap) { if (c.safety) { capped('flashOpacity', o, `${op} → ${c.opCap}`); op = c.opCap; } }
      o.opacity = op;
      return [add(b, 'Flash', { duration: r3(o.len), plane: v.plane ?? 'Foreground', startColor: v.color ?? 'ffffff', startOpacity: op, endColor: v.color ?? 'ffffff', endOpacity: 0, ease: v.ease ?? 'Linear' })];
    }
    case 'shake': {
      const I = clampLevel(o.I);
      return [add(b, 'ShakeScreen', { duration: r3(o.len), strength: isNum(v.strength) ? v.strength : L.shakeStrength, intensity: isNum(v.intensity) ? v.intensity : SHAKE_INTENSITY[I], ease: 'Linear', fadeOut: true })];
    }
    case 'camera': {
      if (v.mode === 'rot') {
        const qr = quantileOf(entryOf(c.S, 'MoveCamera')?.value?.rotation, LEVEL_Q[clampLevel(o.I)]);
        const mag = isNum(v.deg) ? Math.abs(v.deg) : qr != null && qr >= 3 ? Math.min(15, Math.round(qr)) : ROT_DEG[clampLevel(o.I)];
        return [add(b, 'kick', { deg: (o.k % 2 ? -1 : 1) * mag, ret: r3(o.len), ease: v.ease ?? 'OutCirc' })];
      }
      const z = c.zoom, d = isNum(v.zoomDelta) ? v.zoomDelta : kickDelta(c.S, L, o.I).d;
      return [add(b, 'zoomPulse', { from: r2(z * (1 - d)), to: z, beats: r3(o.len), ease: v.ease ?? 'OutCirc' })];
    }
    case 'tile': return [add(b, 'ScreenTile', { tile: v.tile, duration: 0, ease: 'Linear' }), add(e, 'ScreenTile', { tile: [1, 1], duration: 0, ease: 'Linear' })];
    case 'framerate': return [add(b, 'SetFrameRate', { enabled: true, frameRate: Math.max(1, Math.trunc(v.frameRate)) }), add(e, 'SetFrameRate', { enabled: false, frameRate: Math.max(1, Math.trunc(v.frameRate)) })];
    case 'hom': return [add(b, 'HallOfMirrors', { enabled: true }), add(e, 'HallOfMirrors', { enabled: false })];
    case 'lookSwap': return lookOps(c.looks[o.lookIdx!], b);
  }
  return [];
}

/** 시야를 가리는 강조(위험 창에서 뺌): Invert · HallOfMirrors · ScreenTile · 큰 Flash(불투명도 ≥ flashBig) */
const blocksView = (o: Occ) => o.it.kind === 'invert' || o.it.kind === 'hom' || o.it.kind === 'tile' || (o.it.kind === 'flash' && (o.opacity ?? 0) >= SAFETY.flashBig);

export function mergeRisk(ws: RiskWindow[] | undefined): RiskWindow[] {
  const xs = (ws ?? []).filter((w) => isNum(w.from) && isNum(w.to) && w.to >= w.from).map((w) => ({ ...w })).sort((a, b) => a.from - b.from);
  const out: RiskWindow[] = [];
  for (const w of xs) {
    const last = out[out.length - 1];
    if (last && w.from <= last.to) { last.to = Math.max(last.to, w.to); if (!last.reason.includes(w.reason)) last.reason += ' · ' + w.reason; }
    else out.push(w);
  }
  return out.map((w) => ({ from: r3(w.from), to: r3(w.to), reason: w.reason }));
}

/** 같은 프레임(sameFrameSec 안)의 시각을 하나로 합침 */
export function dedupeFrames(ts: number[]): number[] {
  const s = [...ts].sort((a, b) => a - b), out: number[] = [];
  for (const t of s) if (!out.length || t - out[out.length - 1] >= SAFETY.sameFrameSec - 1e-9) out.push(t);
  return out;
}
/** 1초(또는 그 이하) 창에 든 깜빡임 최대 수(같은 프레임은 한 번) */
export function maxPerWindow(ts: number[], win = 1): number {
  const s = dedupeFrames(ts);
  let best = 0;
  for (let i = 0, j = 0; i < s.length; i++) { while (s[i] - s[j] >= win - 1e-9) j++; best = Math.max(best, i - j + 1); }
  return best;
}
export function longestRun(ts: number[], gap: number): number {
  const s = [...ts].sort((a, b) => a - b);
  let best = s.length ? 1 : 0, cur = 1;
  for (let i = 1; i < s.length; i++) { cur = s[i] - s[i - 1] <= gap + 1e-9 ? cur + 1 : 1; best = Math.max(best, cur); }
  return best;
}

export function generateAccents(o: AccentOptions): AccentResult {
  const seed = String(o.seed ?? 'accents');
  const n = Math.max(1, Math.min(32, Math.trunc(o.n ?? 4)));
  const from = isNum(o.from) ? o.from! : 0, to = isNum(o.to) ? o.to! : from + 16;
  if (!(to > from)) throw new Error(`--to(${to}) 는 --from(${from}) 보다 뒤 박이어야 합니다`);
  if (to - from > 4096) throw new Error('범위가 너무 깁니다(4096박 넘음): --from --to 로 구간을 줍니다');
  const bpm = isNum(o.bpm) && o.bpm! > 0 ? o.bpm! : 120, pitch = isNum(o.pitch) && o.pitch! > 0 ? o.pitch! : 100;
  const zoom = isNum(o.zoom) && o.zoom! > 0 ? o.zoom! : 100;
  const I0 = clampLevel(isNum(o.intensity) ? o.intensity! : 3);
  const S = o.accentStats ?? null, IS = o.intensityStats ?? null;
  const safetyOn = o.safety !== false;
  const looks = (o.looks ?? []).filter((l) => l && Array.isArray(l.filters) && l.bloom);
  const patName = typeof o.pattern === 'object' && o.pattern ? o.pattern.name : String(o.pattern ?? 'basic');
  if (typeof o.pattern !== 'object' && !['breakcore', 'basic', 'offbeat', 'sparse'].includes(patName)) throw new Error(`모르는 패턴: ${patName} (breakcore|basic|offbeat|sparse 또는 패턴 JSON 파일)`);
  const step = streakStepOf(IS, S?.streakDowngrade);
  const risk = mergeRisk(o.risk);
  const statsCap = S?.safety?.flashOpacityP90;
  const opCap = Math.min(isNum(statsCap) ? statsCap! : 100, SAFETY.flashOpacityHard);
  const perSec = Math.min(SAFETY.maxFlashPerSec, isNum(S?.safety?.maxFlashPerSec) && S!.safety!.maxFlashPerSec! > 0 ? S!.safety!.maxFlashPerSec! : SAFETY.maxFlashPerSec);
  const avoid = new Set<string>([...(o.avoidFilters ?? []), ...looks.flatMap((l) => l.filters.map((f) => f.filter))]);
  const scope: Scope = o.scope === 'drop' ? 'drop' : 'all';
  const maxRun = Math.min(SAFETY.maxRun, isNum(S?.safety?.maxConsecutive) && S!.safety!.maxConsecutive! >= 1 ? Math.trunc(S!.safety!.maxConsecutive!) : SAFETY.maxRun);
  const avoidHom = !!o.avoidHom || looks.some((l) => l.hom);
  const notes: string[] = [];
  if (!S) notes.push('경고: 강조 통계(accent-stats.json)가 없어 길이·위치·값은 기본 해석(basis "default")');
  if (!IS) notes.push('경고: 강도 통계(intensity-stats.json)가 없어 강도 단계는 기본 해석(expressions.md 분위수 사다리)');
  if (avoid.size) notes.push(`강조 재료에서 뺀 필터(룩·레벨이 씀 → 강조를 끄면 그것까지 꺼짐): ${[...avoid].sort().join(', ')}`);
  if (avoidHom) notes.push('룩·레벨이 HallOfMirrors 를 써서 강조 HoM 은 만들지 않음');
  if (!o.risk) notes.push('레벨(--level) 없이 뽑음: 연타·화면 밖 위험 창은 확인하지 않았음');
  const kLen = normToFieldK(bpm);
  if (kLen !== 1) notes.push(`강조 길이(len)는 정규화 박: 레벨 BPM ${bpm} → 정규화 ${r2(normBpm(bpm))} 이라 1 정규화 박 = 레벨 ${r3(kLen)}박(주기·박 위치는 레벨 박 그대로)`);
  notes.push(`박 위치는 레벨 박 기준이고 --from(${from}) 을 마디 첫 박으로 본다(음악 박 배수 1 가정, rules.md §0)`);
  const secOf = (beat: number) => (beat * 60 / bpm) / (pitch / 100);
  const toSec = (b: number) => r3(secOf(b));

  const candidates: AccentCandidate[] = [];
  for (let ci = 0; ci < n; ci++) {
    const cseed = `${seed}:${ci}`, R = rng(cseed);
    const feelKeys = o.feels && o.feels.length ? o.feels : (ROTATION[patName] ?? ROTATION.basic)[ci % (ROTATION[patName] ?? ROTATION.basic).length];
    const blend = blendFeels(IS, feelKeys);
    const Lr = resolveLevel(IS, I0, scope);
    const cnotes: string[] = [];
    const cavoid = new Set([...avoid, ...(blend.avoidFilters ?? [])]);
    const ctx: Ctx = { R, I: I0, L: Lr.v, S, blend, avoid: cavoid, avoidHom, looks: looks.length, notes: cnotes, kLen };
    let items: PatternItem[];
    if (typeof o.pattern === 'object' && o.pattern) items = buildCustom(ctx, o.pattern.items);
    else items = patName === 'breakcore' ? buildBreakcore(ctx) : patName === 'offbeat' ? buildOffbeat(ctx) : patName === 'sparse' ? buildSparse(ctx) : buildBasic(ctx);
    if (items.some((x) => x.kind === 'lookSwap') && looks.length < 2) items = items.filter((x) => x.kind !== 'lookSwap');
    if (!items.length) cnotes.push(`강도 ${I0} 단계 빈도가 0 이라 항목이 없음(이 단계의 관행은 강조를 거의 안 씀) — --intensity 를 올리거나 --pattern breakcore`);

    // ---- occurrences
    const occs: Occ[] = [];
    const downs = new Map<RiskWindow, Downgrade>();
    const riskAt = (a: number, b: number) => risk.find((w) => a <= w.to + 1e-9 && b >= w.from - 1e-9) ?? null;
    items.forEach((it, idx) => {
      let k = 0;
      const swaps: Occ[] = [];
      for (let b = from + it.offset; b < to - 1e-9; b += it.period, k++) {
        if (it.kind === 'lookSwap' && Math.abs(b - from) < 1e-9) continue;   // the base look is already there at `from`
        const len = it.kind === 'lookSwap' ? 0 : Math.max(0.0625, Math.min(it.len, to - b));
        const w = riskAt(b, b + len);
        const oc: Occ = { it, idx, beat: b, len, I: w ? stepDown(I0, step) : I0, risk: w, ops: [], flashy: false, k };
        if (it.kind === 'lookSwap') { oc.lookIdx = (swaps.length + 1) % looks.length; swaps.push(oc); }
        occs.push(oc);
      }
      // the last swap goes back to the base look: the state at `to` is the base look (its --until off ops then match)
      if (swaps.length >= 2) swaps[swaps.length - 1].lookIdx = 0;
      else if (swaps.length === 1) cnotes.push('룩 교체가 한 번뿐이라 구간 끝이 바닥 룩과 다름(바닥 룩의 끄기 op 와 필터가 다를 수 있음)');
    });

    // ---- ops at the occurrence's intensity; risk windows drop view-blocking ones
    const cappedMap = new Map<string, CappedEntry>();
    const capped = (rule: CappedEntry['rule'], oc: Occ, detail: string) => {
      const key = rule + '|' + oc.idx;
      const e = cappedMap.get(key) ?? { rule, kind: oc.it.kind, what: oc.it.what, count: 0, beats: [], detail };
      e.count++; if (e.beats.length < 8) e.beats.push(r3(oc.beat));
      cappedMap.set(key, e);
    };
    const cc = { S, zoom, IS, opCap, safety: safetyOn, looks, scope };
    let kept: Occ[] = [];
    for (const oc of occs) {
      oc.ops = occOps(oc, cc, capped);
      if (oc.risk) {
        const d = downs.get(oc.risk) ?? { from: oc.risk.from, to: oc.risk.to, reason: oc.risk.reason, intensityFrom: I0, intensityTo: oc.I, removed: 0, weakened: 0 };
        downs.set(oc.risk, d);
        if (blocksView(oc)) { d.removed++; continue; }
        if (oc.I < I0) d.weakened++;
      }
      if (oc.it.kind === 'invert') oc.flashy = true;
      else if (oc.it.kind === 'flash') oc.flashy = (oc.opacity ?? 0) >= SAFETY.flashCountMin;
      else if (oc.it.kind === 'lookSwap') {
        const prev = [...kept].reverse().find((x) => x.it.kind === 'lookSwap');
        const a = looks[prev ? prev.lookIdx! : 0], bL = looks[oc.lookIdx!];
        oc.flashy = Math.abs(screenEstimate(a).est - screenEstimate(bL).est) >= SAFETY.lookSwapDeltaY;
      }
      kept.push(oc);
    }

    // ---- flash rate / run caps (priority: look swaps and bar-first items first, then the rest; chronological inside)
    const warnings: string[] = [];
    const flashy = kept.filter((x) => x.flashy);
    if (flashy.length) {
      const acc: number[] = [], drop = new Set<Occ>(), accRun = new Map<number, number[]>();
      const prio = (x: Occ) => (x.it.kind === 'lookSwap' ? 0 : x.it.barFirst ? 1 : 2);
      const order = [...flashy].sort((a, b) => prio(a) - prio(b) || a.beat - b.beat || a.idx - b.idx);
      for (const x of order) {
        const t = secOf(x.beat), test = [...acc, t];
        const runBeats = [...(accRun.get(x.idx) ?? []), x.beat];
        const overRate = maxPerWindow(test) > perSec, overRun = longestRun(runBeats, SAFETY.runGapBeats) > maxRun;
        if (safetyOn && (overRate || overRun)) {
          drop.add(x);
          capped(overRate ? 'flashPerSec' : 'flashRun', x, overRate ? `1초에 ${perSec}회 넘음 → 뺌` : `같은 강조를 박마다 ${maxRun}회 넘게 이어 씀 → 뺌`);
          continue;
        }
        acc.push(t); accRun.set(x.idx, runBeats);
      }
      if (drop.size) {
        kept = kept.filter((x) => !drop.has(x));
        // a dropped look swap: later swaps are re-judged against the look that is really on (only for the flash count; the ops stay)
      }
      if (!safetyOn) {
        const ts = flashy.map((x) => secOf(x.beat));
        const byIdx = new Map<number, number[]>(); for (const x of flashy) byIdx.set(x.idx, [...(byIdx.get(x.idx) ?? []), x.beat]);
        const m = maxPerWindow(ts), run = Math.max(0, ...[...byIdx.values()].map((bs) => longestRun(bs, SAFETY.runGapBeats)));
        if (m > perSec) warnings.push(`경고(--no-safety): 1초 창에 깜빡임 최대 ${m}회 (기준 ${perSec}회, WCAG 2.3.1)`);
        if (run > maxRun) warnings.push(`경고(--no-safety): 같은 강조를 박마다 이어 쓴 깜빡임 ${run}회 (기준 ${maxRun}회)`);
        const big = flashy.filter((x) => (x.opacity ?? 0) > opCap).length;
        if (big) warnings.push(`경고(--no-safety): Flash 불투명도 상한 ${opCap} 넘는 것 ${big}개`);
      }
    }
    const finalFlash = dedupeFrames(kept.filter((x) => x.flashy).map((x) => secOf(x.beat)));

    // ---- ops: by beat; at one beat: look swap → off ops → on ops (an accent's off never cuts a later one, a swap's
    //      disableOthers never clears an accent that starts on the same beat)
    const tagged: { op: any; beat: number; pr: number; seq: number }[] = [];
    let seq = 0;
    for (const oc of kept) oc.ops.forEach((op, j) => tagged.push({ op, beat: op.beat, pr: oc.it.kind === 'lookSwap' ? 0 : j > 0 && ['filter', 'invert', 'tile', 'framerate', 'hom'].includes(oc.it.kind) ? 1 : 2, seq: seq++ }));
    tagged.sort((a, b) => a.beat - b.beat || a.pr - b.pr || a.seq - b.seq);
    const ops = tagged.map((x) => x.op);
    const usesBg = kept.some((x) => x.it.kind === 'lookSwap' && looks[x.lookIdx!]?.background);
    for (const it of items) it.count = kept.filter((x) => x.it === it).length;

    candidates.push({
      index: ci, seed: cseed, feel: feelKeys, intensity: I0,
      pattern: { name: patName, items },
      ops, ...(usesBg ? { settingsOps: [{ ...SETTINGS_BG_OFF }] } : {}),
      safety: { on: safetyOn, capped: [...cappedMap.values()], downgraded: [...downs.values()], flashes: finalFlash.length, maxPerSec: maxPerWindow(finalFlash), warnings },
      basis: {
        intensity: { level: Lr.level, basis: Lr.basis, scope, note: Lr.note },
        cameraKick: kickDelta(S, Lr.v, I0),
        feels: blend.basis, accentStats: S ? 'db' : 'default',
        items: Object.fromEntries(items.map((x, i) => [`${i}:${x.kind}:${x.what}`, x.basis])),
        ...(cnotes.length ? { notes: cnotes } : {}),
      },
    });
  }
  return {
    seed, from, to, bpm, pitch, zoom, pattern: patName, intensity: I0,
    safetyRules: { on: safetyOn, maxFlashPerSec: perSec, maxRun: maxRun, runGapBeats: SAFETY.runGapBeats, sameFrameSec: r3(SAFETY.sameFrameSec), flashOpacityCap: opCap, flashCountMin: SAFETY.flashCountMin, flashBig: SAFETY.flashBig, lookSwapDeltaY: SAFETY.lookSwapDeltaY, streakStepDown: step, riskWindows: risk, secondsOf: `초 = 박 × 60 / ${bpm}${pitch !== 100 ? ` ÷ ${pitch / 100}` : ''}`, example: toSec(1) + '초/박' },
    notes, candidates,
  };
}
