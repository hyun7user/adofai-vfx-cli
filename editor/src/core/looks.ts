// Look candidates ("룩": 2~3 long-held SetFilter filters + 1 Bloom), drawn deterministically from a seed, only inside the
// ranges a stats file (src/data/looks-stats.json, made by tools/gen-look-stats.mjs from the map DB) has checked:
//   - filters only from stats.longFilters, joined only by pairs in stats.pairs (3 filters: all three pairs, or a triple)
//   - filter intensity p25~p75 of that filter, Bloom intensity/threshold p25~p75 of bloomWithFilter[main] (else bloomAll),
//     Bloom colour: free hue, saturation/value in bloomColor sat/val p25~p75
//   - conservative mode: a saved library look with its values nudged inside the distributions (no filter swaps)
// Since the contract extension (background · trackColor · hallOfMirrors · pointEvents · derive, all optional) a look is
//   filters 2~3 + Bloom + background colour (CustomBackground) + track colour (ColorTrack) + sometimes HallOfMirrors,
// with every colour derived from ONE base colour (see deriveColors): Bloom = base, background = base hue, dark (val in
// derive.bgValRange), track = same hue / complement / neutral by derive.trackRel. A missing extension field is never
// replaced by a made-up default: that part is left out and the result's notes say so (statsGaps).
// Not generated on purpose: SetFilterAdvanced, camera / track movement / shake (MoveCamera,
// MoveTrack, PositionTrack, ShakeScreen …), particles and decorations, ScalePlanets.
// No Node APIs here (core): the stats file and the library folder are read by cli/looks.ts.
// 느낌·강도: filterWeights(느낌 → 필터 가중, 0 = 안 씀)와 strength(강도 → 필터·Bloom 세기 분위 창)는 cli 가
// core/intensity.ts(feelToLookOptions · intensityToLookQuantile)로 만들어 넘긴다. 둘 다 없으면 예전과 같은 수를 같은 순서로 뽑는다.
import { quantileOf } from './intensity.ts';

// ------------------------------------------------------------------ stats contract (version 1)

export type Pct = Record<string, number>;   // "10" … "90" -> number (the contract's numeric p keys; "p25" is read too)
/** a percentile of a Pct: numeric key "25" (contract), or "p25" */
export const pv = (p: Pct | undefined, k: number): number | undefined => { const v = p?.[String(k)] ?? p?.['p' + k]; return typeof v === 'number' && isFinite(v) ? v : undefined; };
export type FilterStat = { maps: number; authors: number; longMaps: number; longAuthors: number; longShare: number; intensity: Pct; zeroOnShare: number; dropShare: number; intensityGen?: Pct };
export type PairStat = { a: string; b: string; maps: number; authors: number; holdout?: { maps: number; authors: number } };
export type TripleStat = { f: string[]; maps: number; authors: number };
export type LookStats = {
  version: number;
  source: { class: string; maps: number; authors: number; longMinSec: number; pairMinSec: number; note?: string };
  filters: Record<string, FilterStat>;
  longFilters: string[];
  pointFilters: string[];
  pointIntensity: Record<string, Pct>;
  /** generation ranges with per-map outliers removed (gen-look-stats: map medians, > 10× the median of map medians dropped;
   *  Sharpen also capped). Used over filters[f].intensity / pointIntensity[f] when present. */
  intensityGen?: Record<string, Pct>;
  pointIntensityGen?: Record<string, Pct>;
  pairs: PairStat[];
  triples?: TripleStat[];
  bloomAll: { intensity: Pct; threshold: Pct; withFilterShare: number };
  bloomWithFilter: Record<string, { n: number; intensity: Pct; threshold: Pct }>;
  bloomColor: { coloredShare: number; sat: Pct; val: Pct };
  // ---- contract extension (optional; checked by checkStats when present, reported by statsGaps when missing)
  background?: BackgroundStat;
  trackColor?: TrackColorStat;
  hallOfMirrors?: HomStat;
  pointEvents?: Partial<Record<PointEventName, PointEventStat>>;
  derive?: DeriveStat;
};
/** hue relation shares. Definition (contract): both colours sat ≥ 0.15 → hue difference ≤ 30° same, 150~210° complement, else
 *  other; one of them achromatic → neutral (counted apart, may be absent) */
export type HueRel = { same: number; complement: number; other: number; n: number; neutral?: number };
/** val / sat: all CustomBackground colours; valColored / satColored: only the coloured ones (sat ≥ 0.15), when given */
export type BackgroundStat = { maps: number; authors: number; n: number; coloredShare: number; val: Pct; sat: Pct; valColored?: Pct; satColored?: Pct; blackShare?: number; hueRelToBloom?: HueRel };
export type TrackColorStat = {
  maps: number; authors: number; n: number; val: Pct; sat: Pct; valColored?: Pct; satColored?: Pct;
  styleShare: Record<string, number>; colorTypeShare: Record<string, number>; hueRelToBloom?: HueRel; hueRelToBackground?: HueRel;
};
export type HomStat = { maps: number; authors: number; longShare: number; withLongFilterShare: number; durSec?: Pct; probSuggested: number };
export const POINT_EVENTS = ['ScreenTile', 'SetFrameRate', 'ScreenScroll'] as const;
export type PointEventName = typeof POINT_EVENTS[number];
/** Values, first readable wins: topValues [{v: "[x,y]" | "30", maps}] (weighted by maps; the default state 1x1 / 0 fps / 0,0 is
 *  skipped) · ScreenTile values.tile {"2x2": share …} or values.x/y Pct · SetFrameRate frameRate Pct (on the stat or in values)
 *  or values {"12": share …} · ScreenScroll values.x/y Pct or values.scroll.x/y. None readable: the event is left out (notes).
 *  Length: durBeatsShort (the short, point-like uses) when given, else durBeats. */
export type PointEventStat = { maps: number; authors: number; durBeats: Pct; durBeatsShort?: Pct; durSec?: Pct; values?: any; topValues?: { v: string; maps: number }[]; frameRate?: Pct };
export type DeriveStat = {
  bgValMax?: number; bgValRange?: [number, number]; bgSatRange?: [number, number];
  trackRel?: { same: number; complement: number; neutral: number }; trackValRange?: [number, number]; trackSatRange?: [number, number];
  hallOfMirrorsProb?: number; note?: string;
};

/** problems with a stats object (empty = usable). Checks the fields this module reads. */
export function checkStats(s: any): string[] {
  const bad: string[] = [];
  const isO = (v: any) => v && typeof v === 'object' && !Array.isArray(v);
  const pct = (v: any, keys: string[], at: string) => { if (!isO(v)) { bad.push(`${at} 가 없음`); return; } for (const k of keys) if (pv(v, +k.slice(1)) === undefined) bad.push(`${at}.${k.slice(1)} 가 숫자가 아님`); };
  if (!isO(s)) return ['통계가 JSON 객체가 아님'];
  if (s.version !== 1) bad.push(`version 이 1 이 아님 (${JSON.stringify(s.version)})`);
  if (!isO(s.filters)) bad.push('filters 가 없음');
  for (const k of ['longFilters', 'pointFilters', 'pairs']) if (!Array.isArray(s[k])) bad.push(`${k} 가 배열이 아님`);
  if (bad.length) return bad;
  for (const f of s.longFilters) { if (!isO(s.filters[f])) bad.push(`longFilters 의 ${f} 가 filters 에 없음`); else pct(s.filters[f].intensity, ['p25', 'p75'], `filters.${f}.intensity`); }
  for (const p of s.pairs) if (!isO(p) || typeof p.a !== 'string' || typeof p.b !== 'string') { bad.push('pairs 항목에 a·b 가 없음'); break; }
  pct(s.bloomAll?.intensity, ['p25', 'p75'], 'bloomAll.intensity');
  pct(s.bloomAll?.threshold, ['p25', 'p75'], 'bloomAll.threshold');
  pct(s.bloomColor?.sat, ['p25', 'p75'], 'bloomColor.sat');
  pct(s.bloomColor?.val, ['p25', 'p75'], 'bloomColor.val');
  if (!isO(s.bloomWithFilter)) bad.push('bloomWithFilter 가 없음');
  if (!isO(s.pointIntensity)) bad.push('pointIntensity 가 없음');
  // contract extension: optional, but when present it must have the fields generateLooks reads
  const num = (v: any, at: string, lo = -Infinity, hi = Infinity) => { if (typeof v !== 'number' || !isFinite(v) || v < lo || v > hi) bad.push(`${at} 가 ${lo}~${hi} 숫자가 아님 (${JSON.stringify(v)})`); };
  const share = (v: any, at: string) => { if (!isO(v) || !Object.keys(v).length || Object.values(v).some((x) => typeof x !== 'number' || !isFinite(x as number))) bad.push(`${at} 가 {이름: 비율} 객체가 아님`); };
  if (s.background !== undefined) {
    if (!isO(s.background)) bad.push('background 가 객체가 아님');
    else { pct(s.background.val, ['p25', 'p75'], 'background.val'); pct(s.background.sat, ['p25', 'p75'], 'background.sat'); num(s.background.coloredShare, 'background.coloredShare', 0, 1); }
  }
  if (s.trackColor !== undefined) {
    if (!isO(s.trackColor)) bad.push('trackColor 가 객체가 아님');
    else { pct(s.trackColor.val, ['p25', 'p75'], 'trackColor.val'); pct(s.trackColor.sat, ['p25', 'p75'], 'trackColor.sat'); share(s.trackColor.styleShare, 'trackColor.styleShare'); share(s.trackColor.colorTypeShare, 'trackColor.colorTypeShare'); }
  }
  if (s.hallOfMirrors !== undefined) {
    if (!isO(s.hallOfMirrors)) bad.push('hallOfMirrors 가 객체가 아님'); else if (s.hallOfMirrors.probSuggested !== undefined || typeof s.derive?.hallOfMirrorsProb !== 'number') num(s.hallOfMirrors.probSuggested, 'hallOfMirrors.probSuggested', 0, 1);
  }
  if (s.pointEvents !== undefined) {
    if (!isO(s.pointEvents)) bad.push('pointEvents 가 객체가 아님');
    else for (const e of POINT_EVENTS) if (s.pointEvents[e] !== undefined) { if (!isO(s.pointEvents[e])) bad.push(`pointEvents.${e} 가 객체가 아님`); else pct(s.pointEvents[e].durBeats, ['p25', 'p75'], `pointEvents.${e}.durBeats`); }
  }
  if (s.derive !== undefined) {
    if (!isO(s.derive)) bad.push('derive 가 객체가 아님');
    else {
      if (s.derive.bgValMax !== undefined) num(s.derive.bgValMax, 'derive.bgValMax', 0, 1);
      for (const k of ['bgValRange', 'bgSatRange', 'trackValRange', 'trackSatRange']) if (s.derive[k] !== undefined && !(Array.isArray(s.derive[k]) && s.derive[k].length === 2 && s.derive[k].every((x: any) => typeof x === 'number' && x >= 0 && x <= 1))) bad.push(`derive.${k} 가 [lo, hi] (0~1) 가 아님`);
      if (s.derive.trackRel !== undefined) { if (!isO(s.derive.trackRel)) bad.push('derive.trackRel 가 객체가 아님'); else for (const k of ['same', 'complement', 'neutral']) num(s.derive.trackRel[k], `derive.trackRel.${k}`, 0, 1); }
    }
  }
  if (s.groups !== undefined && !isO(s.groups)) bad.push('groups 가 객체가 아님');
  return bad;
}

/** contract-extension fields this stats object lacks, as warnings (the part they feed is left out, no default is made up) */
export function statsGaps(s: LookStats, o: { point?: boolean; homProb?: number } = {}): string[] {
  const g: string[] = [], re = ' (tools/gen-look-stats.mjs 로 통계를 다시 만들 것)';
  if (!s.background) g.push('경고: 통계에 background 가 없어 배경(CustomBackground) op 를 만들지 않음' + re);
  if (!s.trackColor) g.push('경고: 통계에 trackColor 가 없어 트랙 색(ColorTrack) op 를 만들지 않음' + re);
  else if (!s.derive?.trackRel && !s.trackColor.hueRelToBloom) g.push('경고: 통계에 derive.trackRel 도 trackColor.hueRelToBloom 도 없어 트랙 색 관계를 정할 근거가 없음 → 트랙 op 를 만들지 않음' + re);
  if (!s.derive) g.push('경고: 통계에 derive 가 없어 배경 명도는 background.val p25~p75, 트랙 관계는 trackColor.hueRelToBloom 비율로 씀' + re);
  if (!s.hallOfMirrors && o.homProb == null) g.push('경고: 통계에 hallOfMirrors 가 없어 HallOfMirrors 를 넣지 않음 (--hom-prob 로 확률을 직접 줄 수 있음)' + re);
  if (o.point && !s.pointEvents) g.push('경고: 통계에 pointEvents 가 없어 포인트는 pointFilters 에서만 뽑음 (ScreenTile·SetFrameRate·ScreenScroll 없음)' + re);
  return g;
}

// ------------------------------------------------------------------ seeded PRNG

/** FNV-1a of the seed text -> uint32 */
export function hashSeed(seed: string | number): number {
  let h = 0x811c9dc5;
  for (const ch of String(seed)) { h ^= ch.codePointAt(0)!; h = Math.imul(h, 0x01000193) >>> 0; }
  return h >>> 0;
}
/** mulberry32: small, fast, deterministic; same seed -> same sequence on every platform */
export function rng(seed: string | number) {
  let a = hashSeed(seed) || 0x9e3779b9;
  const next = () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  const uni = (lo: number, hi: number) => (hi <= lo ? lo : lo + (hi - lo) * next());
  const pick = <T>(xs: T[], w?: number[]): T => {
    if (!w) return xs[Math.floor(next() * xs.length)];
    const tot = w.reduce((s, x) => s + Math.max(0, x), 0);
    if (!(tot > 0)) return xs[Math.floor(next() * xs.length)];
    let r = next() * tot;
    for (let i = 0; i < xs.length; i++) { r -= Math.max(0, w[i]); if (r < 0) return xs[i]; }
    return xs[xs.length - 1];
  };
  return { next, uni, pick };
}
export type Rng = ReturnType<typeof rng>;

// ------------------------------------------------------------------ look types

export type LookFilter = { filter: string; intensity: number };
/** off: the look switches Bloom off at its start (bright background, see tameBloom) — intensity is then 0 */
export type LookBloom = { intensity: number; threshold: number; color: string; off?: boolean };
/** a point: a point filter (filter + intensity) or a point event (event + params, reverted by `revert`), on for `beats` beats */
export type LookPoint = { filter?: string; intensity?: number; event?: PointEventName; params?: any; revert?: any; beats: number };
export type TrackRel = 'same' | 'complement' | 'neutral';
export type LookBackground = { color: string };
export type LookTrack = { color: string; secondary: string; style: string; colorType: string; rel?: TrackRel | 'other' };
export type Look = {
  filters: LookFilter[]; bloom: LookBloom; point?: LookPoint;
  baseColor?: string; background?: LookBackground; track?: LookTrack; hom?: boolean;
};
export type LibraryLook = Look & { tag?: string; file?: string; note?: string; source?: any; group?: string };
export type Role = 'drop' | 'calm' | 'build' | 'any';
export type Mode = 'conservative' | 'explore';
export type LookOptions = {
  stats: LookStats; n?: number; seed?: string | number; mood?: string; role?: Role; mode?: Mode;
  library?: LibraryLook[]; at?: number; point?: boolean;
  /** beat where the look's section ends: HallOfMirrors / look filters / Bloom are switched off there */
  until?: number;
  /** HallOfMirrors probability (overrides hallOfMirrors.probSuggested) */
  homProb?: number;
  /** track colours just outside [at, until) (vfx looks --level): riskCheck otherTrackWhite */
  otherTracks?: { color: string; where: string }[];
  /** 묶음: one group, 'mix' (default: groups mixed, dark ≤ 2 unless `mix` gives a ratio) or 'none' (the old path, no group).
   *  Unset: the group the mood word names (파스텔 · 2D · 특이 · 어둡게 …), else 'mix'. */
  group?: GroupKey | 'mix' | 'none' | string;
  /** mix ratio "pastel:2,flat:2,odd:2,dark:1" / {pastel: 2 …} / true (equal) — implies group 'mix' */
  mix?: any;
  /** diversity pick (default true): oversample n × `oversample` (default 12) and pick n by farthest-point; false = the old
   *  "first n in seed order" */
  diverse?: boolean; oversample?: number;
  /** 느낌 → 필터 가중 ×(0 = 그 필터는 안 씀). 가중만 바꾸고 뽑는 수는 그대로 */
  filterWeights?: Record<string, number>;
  /** 강도 → 세기 분위 창: 필터 세기는 그 필터 분포의 intensityPct[0]~[1] 분위(묶음의 필터별 범위는 그 범위 안 같은 비율),
   *  Bloom 세기는 bloomPct 창(없으면 bloomIntensity 가 bloomAll 에서 놓인 분위 ±15, 그것도 없으면 intensityPct). 밝은 배경 Bloom
   *  길들이기(tameBloom)는 그 뒤에 그대로 걸린다. */
  strength?: { level: number; intensityPct: [number, number]; bloomPct?: [number, number]; bloomIntensity?: number; basis?: string };
  /** 랜덤성(모험도) 1~5 (randomLevelOf). 없고 filters 도 없으면 예전 길 그대로(같은 수를 같은 순서로). 2 = 예전 기본. */
  random?: number;
  /** 필터 개수 0~4 또는 범위 [lo, hi] / "2-3" (범위면 시드로, 가중 filterCount.dist). 없으면 예전처럼 2(가끔 3, 묶음 1) */
  filters?: number | string | [number, number];
  /** 필터 0개 룩: true(기본)면 disableOthers 로 그 전 필터를 모두 끄는 op 하나를 넣음, false 면 SetFilter op 없음 */
  clearFilters?: boolean;
};
export type Risk = { score: number; level: 'ok' | 'warn' | 'high'; reasons: { rule: string; text: string; estimated: boolean; points?: number }[] };
export type Candidate = Look & {
  index: number; seed: string; mode: Mode; from?: string;
  basis: any; risk: Risk; ops: any[]; pointOps?: any[];
  /** 묶음 key (absent for group 'none') */
  group?: GroupKey;
  /** level-setting ops, separate from ops (vfx batch format; also `vfx settings <레벨> showDefaultBGIfNoImage=false`): only for
   *  looks with a background op, applied to a work copy only */
  settingsOps?: any[];
  /** index in the oversampled pool (diversity pick) */
  poolIndex?: number;
  /** 랜덤성(모험도) level and filter count (random / filters options) */
  random?: number; filterCount?: number;
  /** filter count ≥ filterCount.rareFrom ("드묾": stricter washout / contrast) */
  rare?: boolean;
  /** 랜덤성 5 */
  experimental?: boolean;
};
export type LookResult = {
  seed: string; mode: Mode; modeUsed: Mode; notes: string[]; mood?: { word: string; key: string | null; note: string };
  group: { kind: 'none' | 'single' | 'mix'; key?: GroupKey; quotas?: Record<GroupKey, number> };
  diverse?: { on: boolean; oversample?: number; pool?: number; picked?: Record<string, number>; minDist?: number; riskSkipped?: number };
  /** 랜덤성(모험도) (random / filters options) */
  random?: { level: number; label: string; experimental: boolean; from: string; spec: RandomLevelSpec; pairPool: number; safetyDropped?: number };
  filterCount?: { range: [number, number]; weights: Record<string, number>; from: string; rareFrom: number; mode: number; picked?: Record<string, number> };
  candidates: Candidate[];
};

// ------------------------------------------------------------------ mood table (기본 해석)

/** mood word -> filter weights (×) and an optional Bloom hue range. From skills/adofai-effects/references/expressions.md §5
 *  ("분위기" table). Which filter means which mood is the skill's 기본 해석, not a DB result; the output says so. */
export const MOODS: { key: string; words: string[]; filters: Record<string, number>; hue?: [number, number]; satScale?: number }[] = [
  { key: '몽환적', words: ['몽환', '꿈', 'dreamy', 'dream'], filters: { GaussianBlur: 3, BlurFocus: 3, LightWater: 3, Blur: 1.5 }, satScale: 0.6 },
  { key: '레트로', words: ['레트로', '옛날', 'retro'], filters: { EightiesTV: 3, VHS: 3, Posterize: 2.5, Pixelate: 2.5, Grain: 2 } },
  { key: '글리치', words: ['글리치', '사이버', '디지털', 'glitch', 'cyber'], filters: { Glitch: 3, LED: 2.5, Compression: 2.5, Aberration: 2.5, Static: 2 } },
  { key: '긴장감', words: ['긴장', '조여', 'tense'], filters: { Grayscale: 3, Grain: 2.5 } },
  { key: '어둡게', words: ['어둡', '음침', 'dark'], filters: { Grayscale: 3 } },
  { key: '흑백', words: ['흑백', '무채색', 'gray', 'grey'], filters: { Grayscale: 4 }, satScale: 0.3 },
  { key: '폭발적', words: ['폭발', '터지', 'explosive'], filters: { Glitch: 2.5, Aberration: 2.5 } },
  { key: '화려하게', words: ['화려', '꽉 차', 'flashy'], filters: { Fisheye: 3 } },
  { key: '정신없게', words: ['정신없', '혼란', 'chaotic'], filters: { Glitch: 2.5, Waves: 2.5 } },
  { key: '밝게', words: ['밝게', '환하', 'bright'], filters: {}, satScale: 0.4 },
  { key: '차갑게', words: ['차갑', '차가', 'cold', 'cool'], filters: { Grayscale: 1.5 }, hue: [190, 235] },
  { key: '따뜻하게', words: ['따뜻', 'warm'], filters: { Sepia: 3 }, hue: [15, 45] },
];
export function moodOf(word: string | undefined) {
  if (!word) return null;
  const w = word.trim().toLowerCase();
  return MOODS.find((m) => m.key === w || m.words.some((x) => w.includes(x))) ?? null;
}

// ------------------------------------------------------------------ look groups (묶음: pastel · flat · odd · dark)

/** 묶음 (8 dark looks were too alike to choose from, so candidates come from distinct groups).
 *  A group changes the filter pool, filter strength (percentiles), Bloom ranges, background / track value·saturation ranges.
 *  Source: stats.groups[<key>] (근거 에이전트, gen-look-stats) when present; else / for missing fields the built-in DEFAULT_GROUPS
 *  (기본 해석, said so in notes and basis). Accepted stats.groups[<key>] fields (all optional; a range is [lo, hi], {lo, hi},
 *  {min, max} or a Pct with 25/75):
 *    filters: string[] | {filter: weight} | [{filter|name, weight}]  · longPoint: point filters this group may hold long
 *    intensityPct: [pLo, pHi] (percentile keys of the filter's intensity distribution, e.g. [10, 50] weak, [50, 90] strong)
 *    bloom: {intensity, threshold, sat?, val?} (or bloomIntensity / bloomThreshold / bloomSat / bloomVal)
 *    bg: {val, sat} (or background / bgVal / bgSat) · track: {val, sat, rel?} (or trackVal / trackSat / trackRel {same, complement, neutral})
 *    filterIntensity: {filter: range} (wins over intensityPct) · filterBasis: {filter: "db"|"default"} · avoid: filters never used
 *    track.valMinusBg: range of (track val − background val) · bg: null / track: null = no group data, use derive
 *    maxFilters: 1~3 · basis: "db" | "default" | text (+ note) · noHom: true
 *  null in the built-in dark group = "use the old path" (all longFilters, bloomWithFilter, derive). */
export const GROUP_KEYS = ['pastel', 'flat', 'odd', 'dark'] as const;
export type GroupKey = typeof GROUP_KEYS[number];
export const GROUP_LABEL: Record<GroupKey, string> = { pastel: '파스텔', flat: '2D(플랫)', odd: '특이(글리치)', dark: '어둡게(기본)' };
export const GROUP_ALIASES: Record<GroupKey, string[]> = {
  pastel: ['pastel', '파스텔', '밝게', '환하', '밝은', 'bright', 'light', 'soft'],
  flat: ['flat', '2d', '플랫', '평면', '만화', '단색', 'cartoon', 'toon'],
  odd: ['odd', '특이', '글리치', 'glitch', '이상', '색다', 'weird', '사이버', 'cyber'],
  dark: ['dark', '어둡', '어두', '다크', '음침', '기본'],
};
/** a mood word / group name → group key, or null */
export function groupOf(word: string | undefined): GroupKey | null {
  if (!word) return null;
  const w = String(word).trim().toLowerCase();
  if ((GROUP_KEYS as readonly string[]).includes(w)) return w as GroupKey;
  for (const k of GROUP_KEYS) if (GROUP_ALIASES[k].some((x) => w === x || w.includes(x))) return k;
  return null;
}
type Range = [number, number];
export type GroupSpec = {
  key: GroupKey; filters: Record<string, number> | null; longPoint: string[]; intensityPct: Range;
  bloomI: Range | null; bloomT: Range | null; bloomSat: Range | null; bloomVal: Range | null;
  bgVal: Range | null; bgSat: Range | null; trVal: Range | null; trSat: Range | null; trackRel: [number, number, number] | null;
  maxFilters: number; noHom: boolean; basis: string; from: 'stats' | 'default' | 'mixed'; defaulted: string[];
  filterIntensity: Record<string, Range>; filterBasis: Record<string, string>; avoid: string[]; trDelta: Range | null;
  /** fields the stats set to null on purpose (no group data → the old derive path) */
  derived: string[];
  /** coloured-background variant (기본 해석) when the stats background is near-black (flat · odd): drawn with ALT_BG_P */
  altBg?: { bgVal: Range; bgSat: Range; trVal: Range; trSat: Range; trackRel: [number, number, number] | null } | null;
  /** this spec is the coloured-background variant */
  variant?: 'altBg';
};
/** flat · odd: the DB background is almost black (clean flat sections and long point filters sit on black). The user asked for
 *  "색다르게", so half the draws use the built-in coloured background (DEFAULT_GROUPS bg / track, 기본 해석) instead. */
export const ALT_BG_P = 0.5, ALT_BG_DARK_MAX = 0.1, ODD_WEAK_W = 0.4;
/** 기본 해석 (not DB results), used where stats.groups lacks a group / field. Ranges are chosen by eye for the look each group
 *  names: pastel = bright low-saturation background, soft weak Bloom, weak filters, dark/saturated track; flat = no blur, almost
 *  no Bloom, saturated mid-bright flat background, near-black track; odd = filters that change the screen a lot, strong, vivid
 *  mid-dark background, bright complementary track; dark = the old look (all null → old path). */
export const DEFAULT_GROUPS: Record<GroupKey, any> = {
  pastel: {
    filters: { Sepia: 2, Grain: 1.5, BlurFocus: 1.5, Fisheye: 1, Contrast: 1, Posterize: 0.7, OilPaint: 1, GaussianBlur: 0.5 }, intensityPct: [10, 50], maxFilters: 2, noHom: true,
    bloom: { intensity: [20, 60], threshold: [30, 70], sat: [0.08, 0.3], val: [0.95, 1] },
    bg: { val: [0.82, 0.95], sat: [0.12, 0.35] }, track: { val: [0.2, 0.5], sat: [0.45, 0.85] },
    basis: '기본 해석: 밝고 채도 낮은 배경·약한 Bloom·약한 필터(세기 p10~p50). 통계 근거: 유채 배경 명도 valColored 가 두 덩어리(p50 0.251 → p75 0.906)라 밝은 배경 맵이 있다(looks-stats background.valColored); 범위 자체는 기본 해석',
  },
  flat: {
    filters: { Posterize: 3, Drawing: 2.5, Sharpen: 2, Contrast: 2, OilPaint: 1.5, Grayscale: 1 }, intensityPct: [25, 75], maxFilters: 3, noHom: true,
    bloom: { intensity: [5, 30], threshold: [60, 90] },
    bg: { val: [0.55, 0.85], sat: [0.5, 0.9] }, track: { val: [0.03, 0.2], sat: [0, 0.5] },
    basis: '기본 해석: 블러 없이 Posterize·Drawing·Sharpen·Contrast 계열, Bloom 거의 없음(세기 5~30 · threshold 60~90), 채도 높은 중간 밝기 단색 배경 + 거의 검은 트랙',
  },
  odd: {
    filters: { Aberration: 2, Arcade: 2, LED: 2, Static: 1.5, EightiesTV: 1.5, Invert: 2, Neon: 2, VHS: 1.5, Glitch: 1.5, Compression: 1 },
    longPoint: ['Invert', 'Neon', 'VHS', 'Glitch', 'Compression'], intensityPct: [50, 90], maxFilters: 2, noHom: false,
    bloom: {}, bg: { val: [0.12, 0.4], sat: [0.75, 1] }, track: { val: [0.85, 1], sat: [0.5, 1], rel: { same: 0.2, complement: 0.6, neutral: 0.2 } },
    basis: '기본 해석: 화면이 확 달라지는 필터(Invert·Aberration 강하게·Neon·LED·Arcade·VHS·Glitch …, 세기 p50~p90), 채도 높은 배경 + 밝은 보색 트랙. HallOfMirrors 는 PACL2 캡처에서 편집기 UI 잔상을 덮어 실제 게임과 다르게 보이므로 특이함의 근거로 쓰지 않는다',
  },
  dark: { filters: null, intensityPct: [25, 75], maxFilters: 3, noHom: false, bloom: {}, bg: {}, track: {}, basis: '기존 어두운 룩: longFilters 전체 · bloomWithFilter · derive 배경(어두움)' },
};
/** [lo, hi] from [a, b] | {lo, hi} | {min, max} | Pct (25/75) */
export function rangeOf(v: any): Range | null {
  const ok = (x: any) => typeof x === 'number' && isFinite(x);
  if (Array.isArray(v) && v.length === 2 && v.every(ok)) return [Math.min(v[0], v[1]), Math.max(v[0], v[1])];
  if (v && typeof v === 'object') {
    for (const [a, b] of [['lo', 'hi'], ['min', 'max']]) if (ok(v[a]) && ok(v[b])) return [Math.min(v[a], v[b]), Math.max(v[a], v[b])];
    const p25 = pv(v, 25), p75 = pv(v, 75);
    if (p25 !== undefined && p75 !== undefined) return [Math.min(p25, p75), Math.max(p25, p75)];
  }
  return null;
}
function filtersOf(v: any): Record<string, number> | null {
  if (Array.isArray(v)) {
    const o: Record<string, number> = {};
    for (const x of v) { if (typeof x === 'string') o[x] = 1; else if (x && typeof (x.filter ?? x.name) === 'string') o[x.filter ?? x.name] = typeof x.weight === 'number' ? x.weight : 1; }
    return Object.keys(o).length ? o : null;
  }
  if (v && typeof v === 'object') {
    const o: Record<string, number> = {};
    for (const [k, x] of Object.entries<any>(v)) o[k] = typeof x === 'number' ? x : typeof x?.weight === 'number' ? x.weight : 1;
    return Object.keys(o).length ? o : null;
  }
  return null;
}
function relOf(v: any): [number, number, number] | null {
  if (!v || typeof v !== 'object') return null;
  const r: [number, number, number] = [v.same, v.complement, v.neutral].map((x) => (typeof x === 'number' && isFinite(x) ? Math.max(0, x) : 0)) as any;
  return r[0] + r[1] + r[2] > 0 ? r : null;
}
/** read one group: stats field first, else the built-in default (field name recorded in `defaulted`) */
function readGroup(k: GroupKey, raw: any): GroupSpec {
  const D = DEFAULT_GROUPS[k], defaulted: string[] = [], derived: string[] = [];
  const nulled = (name: string) => { const top = name.split('.')[0]; return !!raw && ((top === 'bg' && raw.bg === null) || (top === 'track' && raw.track === null)); };
  const get = (name: string, fromRaw: (r: any) => any, fromDef: (d: any) => any, conv: (v: any) => any) => {
    if (nulled(name)) { if (!derived.includes(name.split('.')[0])) derived.push(name.split('.')[0]); return null; }
    const v = raw ? conv(fromRaw(raw)) : null;
    if (v != null) return v;
    const d = conv(fromDef(D));
    if (raw && d != null) defaulted.push(name);
    return d;
  };
  const pct = (v: any) => (Array.isArray(v) && v.length === 2 && v.every((x) => typeof x === 'number' && x >= 0 && x <= 100) ? [Math.min(v[0], v[1]), Math.max(v[0], v[1])] as Range : null);
  const g: GroupSpec = {
    key: k,
    filters: get('filters', (r) => r.filters, (d) => d.filters, filtersOf),
    longPoint: get('longPoint', (r) => r.longPoint ?? r.pointLong ?? r.longPointFilters, (d) => d.longPoint, (v) => (Array.isArray(v) ? v.filter((x: any) => typeof x === 'string') : null)) ?? [],
    intensityPct: get('intensityPct', (r) => r.intensityPct, (d) => d.intensityPct, pct) ?? [25, 75],
    bloomI: get('bloom.intensity', (r) => r.bloom?.intensity ?? r.bloomIntensity, (d) => d.bloom?.intensity, rangeOf),
    bloomT: get('bloom.threshold', (r) => r.bloom?.threshold ?? r.bloomThreshold, (d) => d.bloom?.threshold, rangeOf),
    bloomSat: get('bloom.sat', (r) => r.bloom?.sat ?? r.bloomColor?.sat ?? r.bloomSat, (d) => d.bloom?.sat, rangeOf),
    bloomVal: get('bloom.val', (r) => r.bloom?.val ?? r.bloomColor?.val ?? r.bloomVal, (d) => d.bloom?.val, rangeOf),
    bgVal: get('bg.val', (r) => r.bg?.val ?? r.background?.val ?? r.bgVal, (d) => d.bg?.val, rangeOf),
    bgSat: get('bg.sat', (r) => r.bg?.sat ?? r.background?.sat ?? r.bgSat, (d) => d.bg?.sat, rangeOf),
    trVal: get('track.val', (r) => r.track?.val ?? r.trackColor?.val ?? r.trackVal, (d) => d.track?.val, rangeOf),
    trSat: get('track.sat', (r) => r.track?.sat ?? r.trackColor?.sat ?? r.trackSat, (d) => d.track?.sat, rangeOf),
    trackRel: get('track.rel', (r) => r.track?.rel ?? r.trackRel, (d) => d.track?.rel, relOf),
    maxFilters: Math.max(1, Math.min(3, Math.floor(raw?.maxFilters ?? D.maxFilters ?? 3))),
    noHom: typeof raw?.noHom === 'boolean' ? raw.noHom : !!D.noHom,
    basis: !raw ? D.basis : [raw.basis === 'db' ? 'DB' : raw.basis === 'default' ? '기본 해석' : typeof raw.basis === 'string' ? raw.basis : raw.basis != null ? JSON.stringify(raw.basis) : '', typeof raw.note === 'string' ? raw.note : ''].filter(Boolean).join(': ') || D.basis,
    from: !raw ? 'default' : 'stats', defaulted, derived,
    filterIntensity: Object.fromEntries(Object.entries<any>(raw?.filterIntensity && typeof raw.filterIntensity === 'object' ? raw.filterIntensity : {}).map(([f, v]) => [f, rangeOf(v)]).filter(([, v]) => v)) as Record<string, Range>,
    filterBasis: raw?.filterBasis && typeof raw.filterBasis === 'object' ? raw.filterBasis : {},
    avoid: Array.isArray(raw?.avoid) ? raw.avoid.filter((x: any) => typeof x === 'string') : [],
    trDelta: raw?.track ? rangeOf(raw.track.valMinusBg) : null,
  };
  if (g.filters) for (const a of g.avoid) delete g.filters[a];
  // odd: filters whose long high-intensity use is not backed by the DB (filterBasis default: Static 10~15, VHS …) are drawn at
  // ODD_WEAK_W so the group leans on the ones that change the screen with DB support (Invert · Neon · LED · Arcade · Glitch …)
  if (k === 'odd' && g.filters && raw) for (const f of Object.keys(g.filters)) if (g.filterBasis[f] === 'default') g.filters[f] *= ODD_WEAK_W;
  if ((k === 'flat' || k === 'odd') && g.bgVal && g.bgVal[1] <= ALT_BG_DARK_MAX) {
    const ab = rangeOf(D.bg?.val), as = rangeOf(D.bg?.sat), tv = rangeOf(D.track?.val), ts = rangeOf(D.track?.sat);
    if (ab && as && tv && ts) g.altBg = { bgVal: ab, bgSat: as, trVal: tv, trSat: ts, trackRel: relOf(D.track?.rel) };
  }
  if (Object.keys(g.filterIntensity).length) { const i = defaulted.indexOf('intensityPct'); if (i >= 0) defaulted.splice(i, 1); }   // per-filter ranges given: intensityPct only covers filters without one
  if (raw && defaulted.length) g.from = 'mixed';
  return g;
}
/** the four group specs and warnings about where they came from */
export function groupSpecs(s: LookStats): { specs: Record<GroupKey, GroupSpec>; notes: string[] } {
  const G = (s as any).groups, notes: string[] = [];
  const has = G && typeof G === 'object' && !Array.isArray(G);
  if (!has) notes.push('경고: 통계에 groups 가 없어 묶음(pastel·flat·odd·dark) 범위는 내장 기본 해석(DEFAULT_GROUPS)을 씀 (tools/gen-look-stats.mjs 로 groups 를 만들 것)');
  const specs = {} as Record<GroupKey, GroupSpec>;
  for (const k of GROUP_KEYS) {
    const raw = has && G[k] && typeof G[k] === 'object' ? G[k] : null;
    if (has && !raw) notes.push(`경고: 통계 groups 에 ${k} 가 없어 내장 기본 해석을 씀`);
    specs[k] = readGroup(k, raw);
    if (raw && specs[k].defaulted.length) notes.push(`groups.${k} 에 ${specs[k].defaulted.join('·')} 가 없어 그 부분은 기본 해석`);
  }
  return { specs, notes };
}
/** "pastel:2,flat:2,odd:2,dark:1" (aliases ok) → weights; empty / true → equal weights */
export function parseMix(v: any): { w: Record<GroupKey, number>; given: boolean } {
  const w = { pastel: 1, flat: 1, odd: 1, dark: 1 } as Record<GroupKey, number>;
  if (v == null || v === true || v === '' || v === 'true') return { w, given: false };
  if (typeof v === 'object') { for (const k of GROUP_KEYS) w[k] = typeof v[k] === 'number' && v[k] >= 0 ? v[k] : 0; return { w, given: true }; }
  for (const k of GROUP_KEYS) w[k] = 0;
  const parts = String(v).split(/[,\s]+/).filter(Boolean);
  parts.forEach((p, i) => {
    const m = /^([^:=]+)[:=]([\d.]+)$/.exec(p);
    if (m) { const k = groupOf(m[1]); if (!k) throw new Error(`--mix 의 묶음 이름을 모릅니다: ${m[1]} (pastel·flat·odd·dark)`); w[k] = +m[2]; }
    else if (/^[\d.]+$/.test(p) && i < 4) w[GROUP_KEYS[i]] = +p;   // "2,2,2,1" = pastel,flat,odd,dark
    else { const k = groupOf(p); if (!k) throw new Error(`--mix 형식: pastel:2,flat:2,odd:2,dark:1 (받은 값 ${p})`); w[k] = 1; }
  });
  if (!GROUP_KEYS.some((k) => w[k] > 0)) throw new Error('--mix 비율이 모두 0 입니다');
  return { w, given: true };
}
/** group counts for n looks: dark at most `darkMax` (default 2) unless the ratio was given; the rest by largest remainder */
export function mixQuotas(n: number, mix: { w: Record<GroupKey, number>; given: boolean }, darkMax = 2): Record<GroupKey, number> {
  const tot = GROUP_KEYS.reduce((a, k) => a + mix.w[k], 0);
  const q = { pastel: 0, flat: 0, odd: 0, dark: 0 } as Record<GroupKey, number>;
  let dark = Math.round((n * mix.w.dark) / tot);
  if (!mix.given) dark = Math.min(darkMax, dark);
  if (mix.w.dark > 0 && dark === 0 && n >= 4) dark = 1;
  q.dark = Math.min(n, dark);
  const rest = GROUP_KEYS.filter((k) => k !== 'dark' && mix.w[k] > 0), rt = rest.reduce((a, k) => a + mix.w[k], 0);
  let left = n - q.dark;
  if (!rest.length) { q.dark = n; return q; }
  const raw = rest.map((k) => ({ k, x: (left * mix.w[k]) / rt }));
  for (const r of raw) { q[r.k] = Math.floor(r.x); }
  left -= rest.reduce((a, k) => a + q[k], 0);
  for (const r of [...raw].sort((a, b) => (b.x - Math.floor(b.x)) - (a.x - Math.floor(a.x)) || GROUP_KEYS.indexOf(a.k) - GROUP_KEYS.indexOf(b.k))) { if (left <= 0) break; q[r.k]++; left--; }
  return q;
}

// ------------------------------------------------------------------ screen lift ("화면 뜸") estimate

/** Estimated screen brightness of a look (추정; the DB has no screen brightness). Luminance Y = 0.2126R + 0.7152G + 0.0722B
 *  (0..255), fitted on the mean Y of 19 game captures (notes/looks.md "화면 뜸 추정식 재보정": looks-preview2 c1~c9 without the
 *  HoM c3, looks-preview3 c1~c8, and its Bloom-off copies _exp/c1nb · c6nb · c8nb). Y배경 = the background colour's Y (Invert:
 *  255 − Y). Dark side = Y배경 ≤ darkBgY (a saturated blue #1f35a4 has HSV value 0.64 but Y 56 and behaves like a dark one).
 *  dark background (13 captures, least absolute error, MAE 4.2 · max 19):
 *    Y화면 ≈ (Y배경 + yOff) · exp(kB·B/100·g + kG·G/100 − kC·C/100) − yOff + drawY × (Drawing on) + brightY × (#brightening filters)
 *    B = Bloom intensity, G = Grayscale/Sepia intensity, C = Contrast intensity (positive only), g = 1 while threshold ≤ thrFit
 *    (the fit saw 0~6, one 14), above it 1 / (1 + (threshold − thrFit) / thrHalf) (기본 해석). Drawing (7~9 in both captures that
 *    had it) adds a paper texture: + drawY. est Y ≥ darkYWarn and lift ≥ minLift → warn, est Y ≥ darkYHigh → 2 points.
 *  bright background (6 captures: 3 with Bloom, the same 3 with Bloom off):
 *    Y0 = Y배경 + kCBright·C·(Y배경 − 128) + brightY × (#brightening filters)    (Contrast pushes a bright colour up)
 *    Y화면 ≈ 255 − (255 − Y0) · exp(−kBBright · B/100 · gb),  gb = 1 while threshold ≤ thrBrightFit, else
 *    1 / (1 + (threshold − thrBrightFit) / thrBrightHalf)   (Bloom closes the gap to white; #1 71/5 → 248, #6 220/11 → 254,
 *    #8 300/18 → 251, Bloom off 223 · 195 · 215). The factor exp(…) is capped at bloomCapBright while Bloom is on: weak, high-
 *    threshold Bloom still turned the screen white (looks-preview4 tamed #1 31/46 → 245, #8 24/44 → 243; 2 captures, fitted on
 *    them — not validated). So "weak Bloom" survives only on backgrounds with Y0 ≲ 161; brighter ones get Bloom off.
 *    Y배경 < whiteFromY (background not already white; Y0 is not used here — Contrast lifted a Y 226 pastel to Y0 239 and skipped the check, measured 243) and est ≥ whiteY → warn, ≥ whiteY + 10 → 2.
 *  No background op: value noBgV (grey). stats.washout (or groups.washout / screenLift) overrides any constant by name. */
export const WASHOUT = { yOff: 5, kB: 0.10, kG: 0.20, kC: 1.20, drawY: 28, thrFit: 6, thrHalf: 10, brightY: 15, darkBgY: 110, darkYWarn: 42, darkYHigh: 60, minLift: 8, kCBright: 0.8, kBBright: 2.2, thrBrightFit: 5, thrBrightHalf: 7, whiteY: 235, whiteFromY: 235, noBgV: 0.1, bloomCapBright: 0.32, kTile: 1.0 };
export type WashoutParams = typeof WASHOUT;
export function washoutParams(s: LookStats): { p: WashoutParams; from: string } {
  const S = s as any, raw = S.washout?.params ?? S.washout ?? S.screenLift?.params ?? S.screenLift ?? S.groups?.washout?.params ?? S.groups?.washout ?? S.groups?.screenLift?.params ?? S.groups?.screenLift;
  if (!raw || typeof raw !== 'object') return { p: { ...WASHOUT }, from: '기본값(게임 캡처 19장으로 맞춘 추정식)' };
  const p = { ...WASHOUT }; const used: string[] = [];
  for (const k of Object.keys(WASHOUT) as (keyof WashoutParams)[]) if (typeof raw[k] === 'number' && isFinite(raw[k])) { p[k] = raw[k]; used.push(k); }
  return { p, from: used.length ? `통계 washout(${used.join('·')}) + 나머지 기본값` : '기본값(추정식; 통계 washout 에 아는 키가 없음)' };
}
const GRAY = new Set(['Grayscale', 'Sepia']);
/** luminance (0..255) of a hex colour */
export function hexY(hex: string) {
  const n = parseInt(hex.replace(/^#/, '').slice(0, 6), 16);
  return 0.2126 * ((n >> 16) & 255) + 0.7152 * ((n >> 8) & 255) + 0.0722 * (n & 255);
}
export function screenEstimate(look: Look, p: WashoutParams = WASHOUT) {
  // Invert flips the background colour before Bloom (black → white): judged as that inverted background (추정)
  const inv = look.filters.some((f) => f.filter === 'Invert' && f.intensity > 0);
  const assumed = !look.background;
  const y0 = assumed ? p.noBgV * 255 : hexY(look.background!.color), yBg = inv ? 255 - y0 : y0;
  const bgV0 = assumed ? p.noBgV : hexHsv(look.background!.color)[2], bgV = inv ? 1 - bgV0 : bgV0;
  const thr = Math.max(0, look.bloom.threshold), g = thr <= p.thrFit ? 1 : 1 / (1 + (thr - p.thrFit) / p.thrHalf);
  const B = look.bloom.off ? 0 : Math.max(0, look.bloom.intensity) / 100;
  const sumOf = (set: Set<string>) => look.filters.filter((f) => set.has(f.filter)).reduce((a, f) => a + Math.max(0, f.intensity), 0) / 100;
  const G = Math.min(1, sumOf(GRAY)), C = Math.min(1, look.filters.filter((f) => f.filter === 'Contrast').reduce((a, f) => a + Math.max(0, f.intensity), 0) / 100);
  const nBright = look.filters.filter((f) => BRIGHT.has(f.filter) && f.filter !== 'Invert').length;
  const nDraw = look.filters.some((f) => f.filter === 'Drawing' && f.intensity > 0) ? 1 : 0;
  const dark = yBg <= p.darkBgY;
  let raw: number, yNoBloom = yBg;
  if (dark) raw = (yBg + p.yOff) * Math.exp(p.kB * B * g + p.kG * G - p.kC * C) - p.yOff + p.drawY * nDraw + p.brightY * nBright;
  else {
    yNoBloom = Math.min(255, Math.max(0, yBg + p.kCBright * C * (yBg - 128) + p.brightY * nBright));
    const gb = thr <= p.thrBrightFit ? 1 : 1 / (1 + (thr - p.thrBrightFit) / p.thrBrightHalf);
    // any Bloom on a bright background closes at least (1 − bloomCapBright) of the gap to white, whatever its threshold
    // (looks-preview4: 31/46 → 245 · 24/44 → 243 over Bloom-off 223 · 215; the threshold term alone predicted 229 · 219)
    raw = 255 - (255 - yNoBloom) * Math.min(Math.exp(-p.kBBright * B * gb), B > 0 ? p.bloomCapBright : 1);
  }
  const est = Math.min(255, Math.max(0, raw));
  return { bgV, yBg, y0: yNoBloom, est, raw, lift: est - yBg, nBright, gray: G, contrast: C, dark, assumedBg: assumed, inverted: inv };
}

/** Bloom over a bright screen background (looks-preview3: #1 · #6 · #8 turned white, Bloom off saved them). When the screen
 *  background (after Invert) is not dark (Y > WASHOUT.darkBgY) the generator either switches Bloom off (probability offP =
 *  groups.pastel.bloom.offShare, else 0.5) or keeps it weak and high: intensity ≤ maxI (40, 기본 해석) and threshold drawn in
 *  thr (default: upper half of groups.pastel.bloom.threshold, never below thrMin 19 — threshold 0~18 on a bright background
 *  is never made). If the estimate still reaches whiteY, Bloom is switched off. Always draws three numbers (stream aligned). */
export const BRIGHT_BLOOM = { offP: 0.5, maxI: 40, thrMin: 19, thrTop: 50 };
export type BrightBloomOpts = { offP: number; maxI: number; thr: Range; from: string };
export function brightBloomOpts(s: LookStats): BrightBloomOpts {
  const pb = (s as any).groups?.pastel?.bloom, t = pb?.threshold;
  const off = typeof pb?.offShare === 'number' && isFinite(pb.offShare) && pb.offShare > 0 && pb.offShare < 1 ? pb.offShare : null;
  const okT = Array.isArray(t) && t.length === 2 && t.every((x: any) => typeof x === 'number' && isFinite(x));
  const hi = Math.max(BRIGHT_BLOOM.thrMin, okT ? Math.max(t[0], t[1]) : BRIGHT_BLOOM.thrTop), mid = okT ? (t[0] + t[1]) / 2 : BRIGHT_BLOOM.thrMin;
  const lo = Math.min(hi, Math.max(BRIGHT_BLOOM.thrMin, Math.round(mid)));
  return { offP: off ?? BRIGHT_BLOOM.offP, maxI: BRIGHT_BLOOM.maxI, thr: [lo, hi],
    from: `끌 확률 ${off != null ? `groups.pastel.bloom.offShare ${r3(off)}` : `${BRIGHT_BLOOM.offP} (기본 해석)`} · 세기 ≤ ${BRIGHT_BLOOM.maxI}(기본 해석) · threshold ${lo}~${hi} (${okT ? `groups.pastel.bloom.threshold ${t.join('~')} 상단 절반` : '기본 해석'}, ${BRIGHT_BLOOM.thrMin} 미만 안 씀)` };
}
export function tameBloom(look: Look, R: Rng, p: WashoutParams, o: BrightBloomOpts): string | null {
  const u1 = R.next(), u2 = R.next(), u3 = R.next();
  if (look.bloom.off) return null;
  const e = screenEstimate(look, p);
  if (e.dark) return null;
  const b0 = look.bloom, why = `밝은 화면 배경(휘도 ${Math.round(e.yBg)}${e.inverted ? ', Invert 로 뒤집은 값' : ''} > ${p.darkBgY}): 원래 Bloom ${b0.intensity}/${b0.threshold} → `;
  const off = (t: string) => { look.bloom = { intensity: 0, threshold: b0.threshold, color: b0.color, off: true }; return why + t + ` [${o.from}]`; };
  if (u1 < o.offP) return off('끔');
  const lo = Math.max(1, Math.round(o.maxI / 2));
  const intensity = Math.min(b0.intensity, Math.round(lo + u2 * (o.maxI - lo)));
  const threshold = Math.max(b0.threshold, o.thr[0] + Math.round(u3 * (o.thr[1] - o.thr[0])));
  look.bloom = { intensity, threshold, color: b0.color };
  const e2 = screenEstimate(look, p);
  if (e2.est >= p.whiteY && e2.yBg < p.whiteFromY) return off(`약하게 해도 추정 휘도 ${Math.round(e2.est)} ≥ ${p.whiteY} 이라 끔`);
  return why + `${intensity}/${threshold} (약하게·threshold 높게, 추정 휘도 ${Math.round(e.est)} → ${Math.round(e2.est)}) [${o.from}]`;
}

// ------------------------------------------------------------------ helpers

const isPct = (p: any): boolean => !!p && typeof p === 'object' && pv(p, 25) !== undefined && pv(p, 75) !== undefined;
const r3 = (x: number) => Math.round(x * 1000) / 1000;
const clamp = (x: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, x));
const key = (fs: string[]) => [...fs].sort().join('+');
export function hsvHex(h: number, s: number, v: number) {
  h = ((h % 360) + 360) % 360; s = clamp(s, 0, 1); v = clamp(v, 0, 1);
  const c = v * s, x = c * (1 - Math.abs(((h / 60) % 2) - 1)), m = v - c;
  const [r, g, b] = h < 60 ? [c, x, 0] : h < 120 ? [x, c, 0] : h < 180 ? [0, c, x] : h < 240 ? [0, x, c] : h < 300 ? [x, 0, c] : [c, 0, x];
  return [r, g, b].map((u) => Math.round((u + m) * 255).toString(16).padStart(2, '0')).join('');
}
export function hexHsv(hex: string): [number, number, number] {
  const n = parseInt(hex.replace(/^#/, '').slice(0, 6), 16);
  const r = ((n >> 16) & 255) / 255, g = ((n >> 8) & 255) / 255, b = (n & 255) / 255;
  const mx = Math.max(r, g, b), mn = Math.min(r, g, b), d = mx - mn;
  let h = 0;
  if (d) h = mx === r ? 60 * (((g - b) / d) % 6) : mx === g ? 60 * ((b - r) / d + 2) : 60 * ((r - g) / d + 4);
  return [(h + 360) % 360, mx ? d / mx : 0, mx];
}
/** the stats pair for a, b (either order) */
export function pairOf(s: LookStats, a: string, b: string) { return s.pairs.find((p) => (p.a === a && p.b === b) || (p.a === b && p.b === a)) ?? null; }
export function tripleOf(s: LookStats, fs: string[]) { const k = key(fs); return (s.triples || []).find((t) => key(t.f) === k) ?? null; }
/** 3 filters need every one of the three pairs in stats.pairs with at least this many authors (strict; a triple alone is not
 *  enough) */
export const PAIR_MIN_AUTHORS = 20;
/** are these filters a combination the stats allow? 2: a pair; 3: all three pairs (each ≥ PAIR_MIN_AUTHORS authors) */
export function allowed(s: LookStats, fs: string[]) {
  if (fs.length === 2) return !!pairOf(s, fs[0], fs[1]);
  if (fs.length === 3) { const ok = (a: string, b: string) => { const p = pairOf(s, a, b); return !!p && (p.authors ?? 0) >= PAIR_MIN_AUTHORS; }; return ok(fs[0], fs[1]) && ok(fs[0], fs[2]) && ok(fs[1], fs[2]); }
  return false;
}
// ------------------------------------------------------------------ 랜덤성(모험도) 1~5 · 필터 개수 0~4
// 두 단계 축. 랜덤성(모험도)은 "얼마나 흔한 조합·값에서 벗어나도 되나"이고, 강도(core/intensity.ts: 이벤트 수·Flash·흔들림·세기
// 분위)와는 다른 축이다. 통계 계약(looks-stats.json, 모두 선택): filterCount {dist {"0".."3","4+": 비율}, holdout, mode, rareFrom,
// maps, authors, note} · randomLevels {"1".."5": RandomLevelSpec} · pairsLoose [{a, b, maps, authors}] (제작자 ≥ 5 쌍).
// 없으면 내장 기본값(DEFAULT_FILTER_COUNT · DEFAULT_RANDOM_LEVELS, 기본 해석) + notes "경고:".

export type ColorRel = 'same' | 'derive' | 'wide' | 'any';
export type RandomLevelSpec = {
  /** pair pool: pairs (level ≤ 2) or pairs ∪ pairsLoose (level ≥ 3) with at least this many authors */
  pairMinAuthors: number;
  /** filter / Bloom intensity percentile window (25~75 = the old draw) */
  intensityQ: [number, number];
  /** track hue relation shares (null = derive / groups as before); other = hue 60~150° away (colorRel wide / any) */
  trackRel: { same: number; complement: number; neutral: number; other?: number } | null;
  /** HallOfMirrors probability (null = hallOfMirrors.probSuggested as before) */
  homProb: number | null;
  /** combinations whose pairs never appear together in the DB are allowed (scored low, basis.unpaired) */
  allowUnpaired: boolean;
  /** point filters (Glitch · Invert · Pixelate …) may be held long like long filters */
  allowPointLong: boolean;
  colorRel: ColorRel; note: string;
  // ---- optional (근거 통계가 주면 읽음; 없으면 아래 기본)
  label?: string;
  /** Bloom intensity percentile window (default = intensityQ) */
  bloomQ?: [number, number];
  /** filters outside longFilters that may be held long at this level (drawn from intensityWide / pointIntensity) */
  extraFilters?: string[];
  /** default group when none is asked: 'none' (old dark path) | 'mix' */
  groups?: 'none' | 'mix';
  /** coloured-background variant (flat · odd near-black backgrounds) allowed */
  altBg?: boolean;
  experimental?: boolean;
  /** 'trim1': a window edge at ≤ 1 / ≥ 99 reads intensityWide trim1 (extremes minus one value each) */
  intensityRange?: string;
};
export const RANDOM_LABEL: Record<number, string> = { 1: '밋밋하게', 2: '기본', 3: '탐험', 4: '모험', 5: '실험적' };
/** 내장 기본값 (기본 해석; 근거 통계 randomLevels 가 있으면 그 값이 필드별로 우선) */
export const DEFAULT_RANDOM_LEVELS: Record<string, RandomLevelSpec> = {
  '1': { pairMinAuthors: 35, intensityQ: [40, 60], trackRel: { same: 0.5, complement: 0, neutral: 0.5 }, homProb: 0, allowUnpaired: false, allowPointLong: false, colorRel: 'same', groups: 'none', altBg: false, note: '가장 흔한 쌍(상위 쌍)만, 세기 중앙값 근처, 트랙 무채/같은 계열, HallOfMirrors 없음, 묶음 없음(예전 어두운 길)' },
  '2': { pairMinAuthors: 20, intensityQ: [25, 75], trackRel: null, homProb: null, allowUnpaired: false, allowPointLong: false, colorRel: 'derive', groups: 'mix', altBg: true, note: '제작자 ≥ 20 쌍, 세기 p25~p75, 색은 derive (예전 기본)' },
  '3': { pairMinAuthors: 5, intensityQ: [10, 90], trackRel: null, homProb: null, allowUnpaired: false, allowPointLong: false, colorRel: 'derive', groups: 'mix', altBg: true, note: '제작자 ≥ 5 쌍(pairsLoose), 세기 p10~p90, 묶음 섞기·단색 배경 변형 (예전 explore)' },
  '4': { pairMinAuthors: 5, intensityQ: [10, 90], trackRel: { same: 0.2, complement: 0.4, neutral: 0.1, other: 0.3 }, homProb: 0.3, allowUnpaired: true, allowPointLong: false, colorRel: 'wide', groups: 'mix', altBg: true, note: '드문 긴 필터도(가중 평평하게), DB 에 함께 쓰인 적 없는 조합도(점수 낮음), 트랙 보색·other 자주, HallOfMirrors 확률 올림' },
  '5': { pairMinAuthors: 0, intensityQ: [0, 100], trackRel: { same: 0.25, complement: 0.25, neutral: 0.25, other: 0.25 }, homProb: 0.4, allowUnpaired: true, allowPointLong: true, colorRel: 'any', groups: 'mix', altBg: true, experimental: true, note: '강조용 필터도 길게, 세기 관측 전체(분위 키 끝), 색 관계 완전 랜덤, 결과마다 실험적 표시' },
};
/** filter-weight exponent by level (authors^pow; 0.5 = the old sqrt): 4 flatter, 5 flat — 내장 규칙, 통계 계약 밖 */
const RANDOM_POW: Record<number, number> = { 1: 0.5, 2: 0.5, 3: 0.5, 4: 0.25, 5: 0 };
/** level 1: fewer pairs than this pass pairMinAuthors → the top TOP_PAIRS_MIN pairs by authors (then maps) */
export const TOP_PAIRS_MIN = 3;
/** weight of an unpaired partner next to a paired one (fw × log(1 + authors)); 기본 해석 */
export const UNPAIRED_W = 0.25;
/** 랜덤성 4·5: a filter outside the group's own list (extraFilters / point filter held long) is drawn at this group weight (기본 해석) */
export const OUT_GROUP_W = 0.5;
export type FilterCountStat = { dist: Record<string, number>; holdout?: Record<string, number>; mode?: number; rareFrom?: number; maps?: number; authors?: number; note?: string };
/** 내장 기본값 (기본 해석: DB 분포가 없을 때만) */
export const DEFAULT_FILTER_COUNT: Required<Pick<FilterCountStat, 'dist' | 'mode' | 'rareFrom' | 'note'>> = { dist: { '0': 0.2, '1': 0.25, '2': 0.3, '3': 0.15, '4+': 0.1 }, mode: 2, rareFrom: 4, note: '기본 해석(통계 filterCount 없음)' };
/** rare filter counts (≥ rareFrom): stricter screen-lift / contrast thresholds. 기본 해석: 필터가 많이 겹칠수록 추정식(필터 0~3개
 *  캡처로 맞춤) 밖이고 화면을 더 바꾸므로 문턱을 한 단계 낮춘다 — 어두운 쪽 warn 42→36 · 2점 60→52, 밝은 쪽 235→225, 트랙 대비 0.35→0.45 */
export const RARE_STRICT = { darkYWarn: -6, darkYHigh: -8, whiteY: -10, contrastMin: 0.45 };
/** the stricter thresholds also apply from this many filters whatever the DB says about rarity: the screen-lift fit saw only 0~3
 *  filters (notes/looks.md: DB 에서 4개는 드물지 않음 — rareFrom 11 — 그래도 4개는 추정식 표본 밖, 기본 해석) */
export const STRICT_FROM = 4;
export const MAX_FILTERS = 4;
/** "2" | 2 | "2-3" | [2, 3] → [lo, hi] within 0..MAX_FILTERS */
export function parseFilterCount(v: any): [number, number] {
  let lo: number, hi: number;
  if (Array.isArray(v) && v.length === 2) [lo, hi] = v.map(Number);
  else if (typeof v === 'number') lo = hi = v;
  else { const m = /^\s*(\d+)\s*(?:[-~]\s*(\d+)\s*)?$/.exec(String(v ?? '')); if (!m) throw new Error(`필터 개수는 0~${MAX_FILTERS} 정수 또는 범위 "2-3" 입니다: ${v}`); lo = +m[1]; hi = m[2] != null ? +m[2] : lo; }
  if (![lo, hi].every((x) => Number.isInteger(x) && x >= 0 && x <= MAX_FILTERS)) throw new Error(`필터 개수는 0~${MAX_FILTERS} 입니다: ${JSON.stringify(v)}`);
  return [Math.min(lo, hi), Math.max(lo, hi)];
}
/** the filter-count stats (filterCount, else the built-in default + a "경고:" note) */
export function filterCountOf(s: LookStats): { fc: FilterCountStat & { mode: number; rareFrom: number }; from: 'stats' | 'default'; notes: string[] } {
  const raw = (s as any).filterCount, isO = (v: any) => v && typeof v === 'object' && !Array.isArray(v);
  if (!isO(raw) || !isO(raw.dist) || !Object.values(raw.dist).some((x) => typeof x === 'number' && (x as number) > 0)) {
    return { fc: { ...DEFAULT_FILTER_COUNT }, from: 'default', notes: ['경고: 통계에 filterCount 가 없어 필터 개수 분포·드묾 기준은 내장 기본값(0:0.2 1:0.25 2:0.3 3:0.15 4+:0.1, 4개부터 드묾)을 씀 (tools/gen-look-stats.mjs 로 filterCount 를 만들 것)'] };
  }
  // rareInScale (0~4 눈금 안의 rareFrom) wins; rareFrom beyond MAX_FILTERS = nothing in 0~4 is rare
  const rareFrom = Number.isInteger(raw.rareInScale) && raw.rareInScale >= 1 ? raw.rareInScale : Number.isInteger(raw.rareFrom) && raw.rareFrom >= 1 ? raw.rareFrom : DEFAULT_FILTER_COUNT.rareFrom;
  const mode = Number.isInteger(raw.mode) ? raw.mode : +(Object.entries<any>(raw.dist).sort((a, b) => b[1] - a[1])[0][0].replace('+', ''));
  return { fc: { ...raw, rareFrom, mode }, from: 'stats', notes: raw.rareFrom == null ? ['경고: 통계 filterCount 에 rareFrom 이 없어 4개부터 드묾으로 봄'] : [] };
}
/** share of exactly k filters: filterCount.distExact[k] when given (the "4+" bucket of dist also holds 5~10), else dist[k] / dist["4+"] */
const fcShare = (fc: FilterCountStat, k: number) => { const e = (fc as any).distExact, v = (e && typeof e[String(k)] === 'number' ? e[String(k)] : undefined) ?? fc.dist[String(k)] ?? (k >= 4 ? fc.dist['4+'] : undefined); return typeof v === 'number' && isFinite(v) && v > 0 ? v : 0; };
/** a level's spec: stats randomLevels[level] field by field over DEFAULT_RANDOM_LEVELS */
export function randomLevelOf(s: LookStats, level: number): { level: number; spec: RandomLevelSpec; from: 'stats' | 'default' | 'mixed'; defaulted: string[]; notes: string[] } {
  if (!Number.isInteger(level) || level < 1 || level > 5) throw new Error(`랜덤성(모험도)은 1~5 정수입니다: ${level}`);
  const D = DEFAULT_RANDOM_LEVELS[String(level)], RL = (s as any).randomLevels, raw = RL && typeof RL === 'object' ? RL[String(level)] : null;
  if (!raw || typeof raw !== 'object') return { level, spec: { ...D, label: RANDOM_LABEL[level], bloomQ: D.intensityQ, extraFilters: [], experimental: !!D.experimental }, from: 'default', defaulted: Object.keys(D), notes: [`경고: 통계에 randomLevels.${level} 이 없어 랜덤성(모험도) ${level} 은 내장 기본값을 씀 (tools/gen-look-stats.mjs 로 randomLevels 를 만들 것)`] };
  const defaulted: string[] = [], num = (v: any) => typeof v === 'number' && isFinite(v);
  const take = <K extends keyof RandomLevelSpec>(k: K, ok: (v: any) => boolean, conv: (v: any) => RandomLevelSpec[K] = (v) => v): RandomLevelSpec[K] => { if (raw[k] !== undefined && ok(raw[k])) return conv(raw[k]); defaulted.push(k); return D[k]; };
  const spec: RandomLevelSpec = {
    pairMinAuthors: take('pairMinAuthors', (v) => num(v) && v >= 0),
    intensityQ: take('intensityQ', (v) => Array.isArray(v) && v.length === 2 && v.every((x: any) => num(x) && x >= 0 && x <= 100), (v) => [Math.min(v[0], v[1]), Math.max(v[0], v[1])]),
    trackRel: take('trackRel', (v) => v === null || (v && typeof v === 'object' && ['same', 'complement', 'neutral', 'other'].some((k) => num(v[k]) && v[k] > 0)), (v) => (v === null ? null : { same: num(v.same) ? v.same : 0, complement: num(v.complement) ? v.complement : 0, neutral: num(v.neutral) ? v.neutral : 0, ...(num(v.other) ? { other: v.other } : {}) })),
    homProb: take('homProb', (v) => v === null || (num(v) && v >= 0 && v <= 1)),
    allowUnpaired: take('allowUnpaired', (v) => typeof v === 'boolean'),
    allowPointLong: take('allowPointLong', (v) => typeof v === 'boolean'),
    colorRel: take('colorRel', (v) => ['same', 'derive', 'wide', 'any'].includes(v)),
    note: typeof raw.note === 'string' ? raw.note : D.note,
  };
  // optional fields: read when well-formed, else the default (not reported as missing)
  const q2 = (v: any) => Array.isArray(v) && v.length === 2 && v.every((x: any) => num(x) && x >= 0 && x <= 100);
  spec.label = typeof raw.label === 'string' ? raw.label : RANDOM_LABEL[level];
  spec.bloomQ = q2(raw.bloomQ) ? [Math.min(raw.bloomQ[0], raw.bloomQ[1]), Math.max(raw.bloomQ[0], raw.bloomQ[1])] : spec.intensityQ;
  spec.extraFilters = Array.isArray(raw.extraFilters) ? raw.extraFilters.filter((x: any) => typeof x === 'string') : D.extraFilters ?? [];
  spec.groups = raw.groups === 'none' || raw.groups === 'mix' ? raw.groups : D.groups;
  spec.altBg = typeof raw.altBg === 'boolean' ? raw.altBg : D.altBg;
  spec.experimental = typeof raw.experimental === 'boolean' ? raw.experimental : !!D.experimental;
  if (typeof raw.intensityRange === 'string') spec.intensityRange = raw.intensityRange;
  return { level, spec, from: defaulted.length ? 'mixed' : 'stats', defaulted, notes: defaulted.length ? [`통계 randomLevels.${level} 에 ${defaulted.join('·')} 가 없어 그 부분은 내장 기본값`] : [] };
}
/** the pair pool of a level: pairs (level ≤ 2) or pairs ∪ pairsLoose (level ≥ 3), authors ≥ pairMinAuthors; level 1 keeps at least
 *  the top TOP_PAIRS_MIN pairs */
export function levelPairs(s: LookStats, level: number, spec: RandomLevelSpec): { pairs: PairStat[]; notes: string[]; loose: boolean } {
  const notes: string[] = [];
  const loose = (s as any).pairsLoose, hasLoose = Array.isArray(loose);
  let all: PairStat[] = s.pairs.slice();
  if (level >= 3) {
    if (hasLoose) { for (const p of loose) if (p && typeof p.a === 'string' && typeof p.b === 'string' && !all.some((q) => (q.a === p.a && q.b === p.b) || (q.a === p.b && q.b === p.a))) all.push(p); }
    else notes.push('경고: 통계에 pairsLoose(제작자 ≥ 5 쌍)가 없어 랜덤성 3 이상의 쌍 풀은 pairs 만 씀 (tools/gen-look-stats.mjs 로 pairsLoose 를 만들 것)');
  }
  let pairs = all.filter((p) => (p.authors ?? 0) >= spec.pairMinAuthors);
  if (level === 1 && pairs.length < TOP_PAIRS_MIN) {
    pairs = all.slice().sort((a, b) => (b.authors ?? 0) - (a.authors ?? 0) || (b.maps ?? 0) - (a.maps ?? 0) || (a.a + a.b).localeCompare(b.a + b.b)).slice(0, TOP_PAIRS_MIN);
    notes.push(`랜덤성 1: 제작자 ≥ ${spec.pairMinAuthors} 쌍이 ${TOP_PAIRS_MIN}개 미만이라 제작자 수 상위 ${pairs.length}쌍만 씀`);
  }
  return { pairs, notes, loose: level >= 3 && hasLoose };
}

/** the Bloom distribution for a main filter: bloomWithFilter[main] if it has enough looks (n ≥ 10), else bloomAll */
const BLOOM_MIN_N = 10;
export function bloomDist(s: LookStats, main: string) {
  const w = s.bloomWithFilter?.[main];
  if (w && w.n >= BLOOM_MIN_N && w.intensity && w.threshold) return { d: w, from: `bloomWithFilter.${main} (n ${w.n})` };
  return { d: s.bloomAll, from: w ? `bloomAll (bloomWithFilter.${main} n ${w.n} < ${BLOOM_MIN_N})` : 'bloomAll' };
}
/** a value in p25~p75. Real maps spread some filters over decades (Sharpen p25 1000 · p75 ~114514, Waves, MotionBlur …):
 *  when p75/p25 ≥ 4 the draw is log-uniform and rounded to 2 significant digits (authors write 1000, 20000, not 51263);
 *  always clamped back into [p25, p75]. */
export const WIDE_RATIO = 4;
const sig2 = (x: number) => { if (Math.abs(x) < 100) return Math.round(x); const e = Math.pow(10, Math.floor(Math.log10(Math.abs(x))) - 1); return Math.round(x / e) * e; };
const between = (R: Rng, p: Pct) => betweenLH(R, pv(p, 25)!, pv(p, 75)!);
const betweenLH = (R: Rng, a: number, b: number) => {
  const lo = Math.min(a, b), hi = Math.max(a, b);
  if (lo > 0 && hi / lo >= WIDE_RATIO) return clamp(sig2(Math.exp(R.uni(Math.log(lo), Math.log(hi)))), Math.ceil(lo), Math.floor(hi));
  return Math.round(R.uni(lo, hi));
};

/** where value v sits in a percentile table (0..100): linear between known keys, clamped to the outer keys */
export function pctRank(p: Pct, v: number): number {
  const pts = Object.entries(p).map(([k, x]) => [Number(String(k).replace(/^p/, '')), x] as [number, number]).filter(([k, x]) => isFinite(k) && typeof x === 'number' && isFinite(x)).sort((a, b) => a[0] - b[0]);
  if (!pts.length) return 50;
  if (v <= pts[0][1]) return pts[0][0];
  for (let i = 1; i < pts.length; i++) if (v <= pts[i][1]) { const [k0, x0] = pts[i - 1], [k1, x1] = pts[i]; return x1 === x0 ? k1 : k0 + (k1 - k0) * (v - x0) / (x1 - x0); }
  return pts[pts.length - 1][0];
}
/** the long-filter intensity range used for drawing: filters[f].intensityGen → intensityGen[f] → filters[f].intensity */
export function filterIntDist(s: LookStats, f: string): { p: Pct; from: string } | null {
  const st = s.filters[f];
  if (isPct(st?.intensityGen)) return { p: st.intensityGen!, from: `filters.${f}.intensityGen` };
  if (isPct(s.intensityGen?.[f])) return { p: s.intensityGen![f], from: `intensityGen.${f}` };
  return isPct(st?.intensity) ? { p: st.intensity, from: `filters.${f}.intensity` } : null;
}
/** the point-filter intensity range: pointIntensityGen[f] → pointIntensity[f] */
export function pointIntDist(s: LookStats, f: string): { p: Pct; from: string } | null {
  if (isPct(s.pointIntensityGen?.[f])) return { p: s.pointIntensityGen![f], from: `pointIntensityGen.${f}` };
  return isPct(s.pointIntensity?.[f]) ? { p: s.pointIntensity[f], from: `pointIntensity.${f}` } : null;
}

// ------------------------------------------------------------------ ops

/** vfx batch ops for a look at beat `at`: the first SetFilter has disableOthers:true (clears the legacy filters on before
 *  this look; vfx state / ffxSetFilterPlus: disableOthers switches the other SetFilter filters off, then this one on),
 *  the rest false so they stack (same beat, file order = op order). Bloom replaces the Bloom state (one Bloom at a time).
 *  Then the background (CustomBackground), the track colour (ColorTrack) and HallOfMirrors when the look has them. Every field
 *  is given explicitly, because `add` fills a missing one with an empty / odd value (references/rules.md §4):
 *  CustomBackground imageColor "" and ColorTrack secondaryTrackColor "" are refused by validation, a missing trackStyle becomes
 *  "Neon". The CustomBackground fields are the ones the `bg` macro writes (core/macros.ts CustomBackground: bgImage "" — the
 *  level's background image is cleared —, imageColor ffffff, parallax [100,100], FitToScreen, …); ColorTrack defaults from
 *  core/chart.ts (anim 2 s, pulse None/10, glow 0, no texture). With `until` (> at): HallOfMirrors off, each look filter off
 *  (disableOthers false: a point filter or anything else stays), Bloom off at that beat. Background / track colours have no
 *  previous value to go back to, so they are not undone (the next section sets its own). */
/** a look with no filters (필터 개수 0) clears the filters on before it with one SetFilter off + disableOthers:true (the same
 *  op the "clear" macro writes: core/macros.ts SetFilter Grayscale off, intensity 0, disableOthers true) unless clear is false */
export const CLEAR_FILTERS_OP = (at: number) => ({ op: 'add', beat: at, what: 'SetFilter', params: { filter: 'Grayscale', enabled: false, intensity: 0, duration: 0, ease: 'Linear', disableOthers: true } });
export function lookOps(look: Look, at = 0, until?: number, o: { clear?: boolean } = {}) {
  const ops: any[] = !look.filters.length && o.clear !== false ? [CLEAR_FILTERS_OP(at)] : [];
  ops.push(...look.filters.map((f, i) => ({ op: 'add', beat: at, what: 'SetFilter', params: { filter: f.filter, enabled: true, intensity: f.intensity, duration: 0, ease: 'Linear', disableOthers: i === 0 } })));
  const bloom = (enabled: boolean) => ({ enabled, intensity: look.bloom.intensity, threshold: look.bloom.threshold, color: look.bloom.color, duration: 0, ease: 'Linear' });
  ops.push({ op: 'add', beat: at, what: 'Bloom', params: bloom(!look.bloom.off) });   // off: Bloom switched off (a bright background)
  if (look.background) ops.push({ op: 'add', beat: at, what: 'CustomBackground', params: bgParams(look.background.color) });
  if (look.track) ops.push({ op: 'add', beat: at, what: 'ColorTrack', params: trackParams(look.track) });
  if (look.hom) ops.push({ op: 'add', beat: at, what: 'HallOfMirrors', params: { enabled: true } });
  if (until != null && until > at) {
    if (look.hom) ops.push({ op: 'add', beat: until, what: 'HallOfMirrors', params: { enabled: false } });
    for (const f of look.filters) ops.push({ op: 'add', beat: until, what: 'SetFilter', params: { filter: f.filter, enabled: false, intensity: f.intensity, duration: 0, ease: 'Linear', disableOthers: false } });
    if (!look.bloom.off) ops.push({ op: 'add', beat: until, what: 'Bloom', params: bloom(false) });
  }
  return ops;
}
export const bgParams = (color: string) => ({ color, bgImage: '', imageColor: 'ffffff', parallax: [100, 100], bgDisplayMode: 'FitToScreen', imageSmoothing: true, lockRot: false, loopBG: false, scalingRatio: 100 });
export const trackParams = (t: LookTrack) => ({
  trackColorType: t.colorType, trackColor: t.color, secondaryTrackColor: t.secondary || t.color, trackColorAnimDuration: 2,
  trackColorPulse: 'None', trackPulseLength: 10, trackStyle: t.style, trackGlowIntensity: 0, justThisTile: false, trackTexture: '', trackTextureScale: 1, floorIconOutlines: false,
});
/** a point on for `beats` beats from `at`, then back: a point filter on → off (disableOthers false both times: the look stays);
 *  a point event → its `revert` params (the default state: ScreenTile 1x1, SetFrameRate off, ScreenScroll 0,0) */
export function pointOps(p: LookPoint, at = 0) {
  const end = r3(at + p.beats);
  if (p.event) return [
    { op: 'add', beat: at, what: p.event, params: p.params },
    { op: 'add', beat: end, what: p.event, params: p.revert },
  ];
  return [
    { op: 'add', beat: at, what: 'SetFilter', params: { filter: p.filter, enabled: true, intensity: p.intensity, duration: 0, ease: 'Linear', disableOthers: false } },
    { op: 'add', beat: end, what: 'SetFilter', params: { filter: p.filter, enabled: false, intensity: p.intensity, duration: 0, ease: 'Linear', disableOthers: false } },
  ];
}

// ------------------------------------------------------------------ risk check (rules)

// which filters brighten / darken / blur is a guess from the filter names and how they look in game (추정), not from the DB
const BRIGHT = new Set(['Neon', 'LightWater', 'Blizzard', 'Invert']);
const DARK = new Set(['HexagonBlack', 'EdgeBlackLine', 'Tunnel', 'NightVision', 'Drawing']);
const BLUR = new Set(['GaussianBlur', 'Blur', 'BlurFocus', 'MotionBlur']);
const FLAT = new Set(['Grayscale', 'Sepia', 'Posterize']);

/** rule-based numeric screening: whiteout, too dark, no contrast, blur stacking, bright background, track/background value
 *  too close. Every rule is marked estimated unless it
 *  rests on stats (none does yet: the DB has no screen brightness). score: 0 ok, 1-2 warn, ≥3 high. */
export type RiskCtx = {
  bgValMax?: number;
  /** the look's group means a bright background on purpose (pastel / flat): no bgBright penalty, the track must be darker instead */
  brightBg?: boolean; group?: string;
  /** screen-lift model parameters (default WASHOUT) */
  washout?: WashoutParams;
  /** smallest track/background value gap without a warning (default 0.35; 2 points below contrastMin − 0.15). Rare filter
   *  counts (filterCount.rareFrom) pass a stricter one (RARE_STRICT) */
  contrastMin?: number;
  /** track colours of the level just outside the look's range (the section before and after: passed and upcoming tiles stay on
   *  screen). Strong Bloom turns them white even when the look's own track is fine (fx-check: Bloom 490/12 made the previous
   *  section's #b052f5 white and the next one's #debb7b yellowish white; 177/10 left #6bde72 alone) */
  otherTracks?: { color: string; where: string }[];
};
export function riskCheck(look: Look, o: RiskCtx = {}): Risk {
  const reasons: Risk['reasons'] = [];
  let score = 0;
  const names = look.filters.map((f) => f.filter);
  const val = (n: string) => look.filters.find((f) => f.filter === n)?.intensity;
  const b = look.bloom, [, , bv] = hexHsv(b.color || 'ffffff');
  // whiteout: strong bloom with a low threshold blooms nearly every pixel; brightening filters add to it
  let w = 0;
  // real maps: Bloom intensity p25~p75 ≈ 85~300 with threshold p50 ≈ 1 (looks-stats bloomAll), so only values past that count
  if (b.intensity >= 450 && b.threshold <= 5) w += 2; else if (b.intensity >= 330 && b.threshold <= 2) w += 1;
  if (w && bv >= 0.9) w += 0.5;
  const bright = names.filter((n) => BRIGHT.has(n) || (n === 'Contrast' && (val(n) ?? 0) > 50));
  if (w && bright.length) w += bright.length;
  if (w >= 1) { score += Math.floor(w); reasons.push({ rule: 'whiteout', text: `하얗게 날아갈 위험: Bloom 세기 ${b.intensity} · threshold ${b.threshold}${bright.length ? ` + 밝게 하는 필터 ${bright.join('·')}` : ''}`, estimated: true }); }
  // too dark: darkening filters stacked, or one darkening filter with a dark bloom
  const dark = names.filter((n) => DARK.has(n) || (n === 'Contrast' && (val(n) ?? 0) < 0));
  if (dark.length >= 2) { score += 2; reasons.push({ rule: 'dark', text: `너무 어두울 위험: 어둡게 하는 필터 겹침 ${dark.join('·')}`, estimated: true }); }
  else if (dark.length === 1 && b.intensity < 100) { score += 1; reasons.push({ rule: 'dark', text: `어두울 수 있음: ${dark[0]} + 약한 Bloom(${b.intensity})`, estimated: true }); }
  // no contrast: tone-flattening + blur, or flattening filters stacked
  const flat = names.filter((n) => FLAT.has(n)), blur = names.filter((n) => BLUR.has(n)), soft = blur.filter((n) => n !== 'MotionBlur');   // MotionBlur only smears movement
  if ((flat.length && soft.length) || flat.length >= 2) { score += 1; reasons.push({ rule: 'flat', text: `대비가 없을 위험: ${[...flat, ...soft].join('·')} (색·윤곽을 함께 지움)`, estimated: true }); }
  // blur stack: the track gets hard to read
  if (blur.length >= 2) { score += 2; reasons.push({ rule: 'blur', text: `트랙이 안 보일 위험: 흐림 필터 겹침 ${blur.join('·')}`, estimated: true }); }
  // background too bright: the track (usually bright) loses contrast. Limit = derive.bgValMax when the stats give it, else 0.35
  // (기본 해석). Bloom also lifts a bright background. Both thresholds are guesses about visibility (추정), not DB results.
  const bgV = look.background ? hexHsv(look.background.color)[2] : null;
  if (bgV != null && !o.brightBg) {
    const lim = typeof o.bgValMax === 'number' ? o.bgValMax : 0.35;
    if (bgV > lim) { const k = bgV > lim + 0.2 ? 2 : 1; score += k; reasons.push({ rule: 'bgBright', text: `배경이 밝음(명도 ${bgV.toFixed(2)} > ${lim}${typeof o.bgValMax === 'number' ? ' derive.bgValMax' : ''}): 트랙과 대비가 낮을 위험`, estimated: true }); }
  }
  // track vs background: a small value difference makes the track hard to read whatever the hues
  const cmin = typeof o.contrastMin === 'number' ? o.contrastMin : 0.35;
  // bright background (> 0.5, e.g. pastel / flat): the track must be the darker one (polarity flips)
  if (bgV != null && look.track && bgV > 0.5) {
    const tV = hexHsv(look.track.color)[2], d = bgV - tV;
    if (d < cmin) { const k = d < cmin - 0.15 ? 2 : 1; score += k; reasons.push({ rule: 'trackContrast', text: `밝은 배경 위 트랙이 충분히 어둡지 않음(배경 ${bgV.toFixed(2)} − 트랙 ${tV.toFixed(2)} = ${d.toFixed(2)} < ${cmin}): 트랙이 묻힐 위험${o.group ? ` (묶음 ${o.group})` : ''}`, estimated: true, points: k }); }
  } else if (bgV != null && look.track) {
    const tV = hexHsv(look.track.color)[2], d = tV - bgV;
    if (d < cmin) { const k = d < cmin - 0.15 ? 2 : 1; score += k; reasons.push({ rule: 'trackContrast', text: `트랙과 배경 명도 차가 작음(트랙 ${tV.toFixed(2)} − 배경 ${bgV.toFixed(2)} = ${d.toFixed(2)} < ${cmin}): 트랙이 묻힐 위험`, estimated: true, points: k }); }
  }
  // screen lift ("화면 뜸"): the whole screen floats up (dark background + strong low-threshold Bloom), or turns white (bright one)
  {
    const p = o.washout ?? WASHOUT, e = screenEstimate(look, p);
    let k = 0, text = '';
    const how = `Bloom ${look.bloom.intensity}/${look.bloom.threshold}${e.gray ? ` · 회색 필터 ${Math.round(e.gray * 100)}` : ''}${e.contrast && e.dark ? ` · Contrast ${Math.round(e.contrast * 100)}` : ''}${e.nBright ? ` · 밝게 하는 필터 ${e.nBright}` : ''}`;
    const bgTxt = `${e.inverted ? ', Invert 로 뒤집은 값' : ''}${e.assumedBg ? ', 배경 op 없음 → 가정값' : ''}`;
    if (e.dark) {
      if (e.est >= p.darkYHigh && e.lift >= p.minLift) k = 2; else if (e.est >= p.darkYWarn && e.lift >= p.minLift) k = 1;
      if (k) text = `화면이 떠 버릴 위험: 어두운 배경(명도 ${e.bgV.toFixed(2)}, 휘도 ${Math.round(e.yBg)}${bgTxt})이 ${how} 로 추정 휘도 ${Math.round(e.est)} 까지 뜸(≥ ${k === 2 ? p.darkYHigh : p.darkYWarn}, 추정식)`;
    } else if (e.yBg < p.whiteFromY && e.est >= p.whiteY) {   // "already white" = the background itself, not Y0 lifted by Contrast (looks-preview5 A10: #caeeae Y 226 + Contrast 17 → Y0 239, measured 243 with Bloom, 220 without)
      k = e.est >= p.whiteY + 10 ? 2 : 1;
      text = `하얗게 뜰 위험: 밝은 배경(명도 ${e.bgV.toFixed(2)}, 휘도 ${Math.round(e.yBg)}${bgTxt}) + ${how} → 추정 휘도 ${Math.round(e.est)} ≥ ${p.whiteY}(흰색에 가까움, 추정식)`;
    }
    if (k) { score += k; reasons.push({ rule: 'washout', text, estimated: true, points: k }); }
  }
  // other sections' tiles turned white: Y_tile' ≈ 255 − (255 − Y_tile) · exp(−kTile · B/100 · gb), gb as for a bright background
  // (추정: kTile 1.0 sits between the two fx-check cases above, which allow 0.8~1.14; not validated further)
  if (o.otherTracks?.length && !look.bloom.off && look.bloom.intensity > 0) {
    const p = o.washout ?? WASHOUT, thr = Math.max(0, look.bloom.threshold);
    const gb = thr <= p.thrBrightFit ? 1 : 1 / (1 + (thr - p.thrBrightFit) / p.thrBrightHalf);
    const f = Math.exp(-p.kTile * (look.bloom.intensity / 100) * gb), own = look.track?.color.toLowerCase();
    let worst: { color: string; where: string; y: number; est: number } | null = null;
    for (const t of o.otherTracks) {
      const c = t.color.replace(/^#/, '').slice(0, 6).toLowerCase();
      if (!/^[0-9a-f]{6}$/.test(c) || c === own) continue;
      const y = hexY(c), est = 255 - (255 - y) * f;
      if (y < p.whiteFromY && est >= p.whiteY && (!worst || est > worst.est)) worst = { color: c, where: t.where, y, est };
    }
    if (worst) {
      const k = worst.est >= p.whiteY + 10 ? 2 : 1;
      score += k;
      reasons.push({ rule: 'otherTrackWhite', text: `다른 구간 타일이 하얗게 날아갈 위험: ${worst.where} 트랙 #${worst.color}(휘도 ${Math.round(worst.y)})이 Bloom ${look.bloom.intensity}/${look.bloom.threshold} 로 추정 휘도 ${Math.round(worst.est)} ≥ ${p.whiteY}(추정식)`, estimated: true, points: k });
    }
  }
  return { score, level: score >= 3 ? 'high' : score >= 1 ? 'warn' : 'ok', reasons };
}

// ------------------------------------------------------------------ colour derivation (one base colour)

const lohi = (p: Pct): [number, number] => { const a = pv(p, 25)!, b = pv(p, 75)!; return [Math.min(a, b), Math.max(a, b)]; };
/** the key with the largest share (ties: name order), or null */
export function topShare(m: Record<string, number> | undefined): string | null {
  if (!m) return null;
  const ks = Object.keys(m).filter((k) => /^[A-Za-z]\w*$/.test(k) && typeof m[k] === 'number' && isFinite(m[k])).sort();   // "(없음)" (field missing) is not a value
  return ks.length ? ks.reduce((a, k) => (m[k] > m[a] ? k : a), ks[0]) : null;
}
/** named shares (no "(없음)"), sorted by name: the trackStyle draw (derive.note: "styleShare 에서 뽑아 늘 명시") */
export function shareEntries(m: Record<string, number> | undefined): [string, number][] {
  if (!m) return [];
  return Object.keys(m).filter((k) => /^[A-Za-z]\w*$/.test(k) && typeof m[k] === 'number' && isFinite(m[k]) && m[k] > 0).sort().map((k) => [k, m[k]]);
}
/** hue relation of two colours, by the contract definition (sat ≥ 0.15 both: ≤ 30° same, 150~210° complement, else other;
 *  one achromatic → neutral) */
export function hueRel(a: string, b: string): TrackRel | 'other' {
  const [ha, sa] = hexHsv(a), [hb, sb] = hexHsv(b);
  if (sa < 0.15 || sb < 0.15) return 'neutral';
  const d = Math.abs(((ha - hb) % 360 + 540) % 360 - 180);
  return d <= 30 ? 'same' : d >= 150 ? 'complement' : 'other';
}
export type Base = { h: number; s: number; v: number; white: boolean };
/** the derivation rules generateLooks uses (from the stats; null parts are left out, see statsGaps) */
const rng2 = (r: any): [number, number] | null => (Array.isArray(r) && r.length === 2 && r.every((x) => typeof x === 'number' && isFinite(x)) ? [Math.min(r[0], r[1]), Math.max(r[0], r[1])] : null);
/** a range: derive.<k> → <stat>.<colored> p25~p75 → <stat>.<all> p25~p75 */
function pickRange(dv: any, k: string, st: any, colored: string, all: string, at: string): [[number, number], string] {
  const d = rng2(dv?.[k]); if (d) return [d, `derive.${k}`];
  if (isPct(st?.[colored])) return [lohi(st[colored]), `${at}.${colored} p25~p75`];
  return [lohi(st[all]), `${at}.${all} p25~p75`];
}
export function deriveRules(s: LookStats) {
  const bg = s.background, tr = s.trackColor, dv = s.derive;
  let bgVal: [number, number] | null = null, bgValFrom = '', bgSat: [number, number] | null = null, bgSatFrom = '';
  if (bg) {
    [bgVal, bgValFrom] = pickRange(dv, 'bgValRange', bg, 'valColored', 'val', 'background');
    [bgSat, bgSatFrom] = pickRange(dv, 'bgSatRange', bg, 'satColored', 'sat', 'background');
    if (typeof dv?.bgValMax === 'number' && bgVal[1] > dv.bgValMax) { bgVal = [Math.min(bgVal[0], dv.bgValMax), dv.bgValMax]; bgValFrom += ` (derive.bgValMax ${dv.bgValMax} 로 자름)`; }
  }
  let rel: [number, number, number] | null = null, relFrom = '';
  if (tr) {
    if (dv?.trackRel) { rel = [dv.trackRel.same, dv.trackRel.complement, dv.trackRel.neutral]; relFrom = 'derive.trackRel'; }
    else if (tr.hueRelToBloom) { const h = tr.hueRelToBloom; rel = [h.same || 0, h.complement || 0, h.neutral || 0]; relFrom = 'trackColor.hueRelToBloom (same·complement·neutral 비율, other 는 뺌)'; }
    if (rel && !(rel[0] + rel[1] + rel[2] > 0)) rel = null;
  }
  const [trSat, trSatFrom] = tr ? pickRange(dv, 'trackSatRange', tr, 'satColored', 'sat', 'trackColor') : [null, ''];
  const [trVal, trValFrom] = tr ? pickRange(dv, 'trackValRange', tr, 'valColored', 'val', 'trackColor') : [null, ''];
  // the background is the base colour made dark (user rule): with derive (whose note defines it so) it is always coloured;
  // without derive the stats' coloured share decides (1 − background.coloredShare achromatic)
  const bgColored = !bg ? 0 : dv ? 1 : clamp(bg.coloredShare, 0, 1);
  return {
    bgVal, bgValFrom, bgSat, bgSatFrom, bgColored,
    rel, relFrom, trSat, trSatFrom, trVal, trValFrom,
    style: topShare(tr?.styleShare), styles: shareEntries(tr?.styleShare), colorType: topShare(tr?.colorTypeShare), bgValMax: typeof dv?.bgValMax === 'number' ? dv.bgValMax : undefined,
  };
}
type Rules = ReturnType<typeof deriveRules> & { whiteSat?: number; contrast?: boolean; trDelta?: Range | null };
/** smallest track/background value gap the group draw keeps (riskCheck warns below 0.35) */
const CONTRAST_MIN = 0.4;
/** background and track from a base colour. Draws a fixed count of numbers every time (stream stays aligned whatever is left out).
 *  - background: hue = base hue ± 8°, sat in derive.bgSatRange (else background.satColored, else sat p25~p75), val in
 *    derive.bgValRange (else valColored / val p25~p75), never above derive.bgValMax. Always coloured when derive exists (its rule);
 *    without derive achromatic with probability 1 − background.coloredShare.
 *    White Bloom: the base hue is a separately drawn hue (the Bloom does not use it) and the background sat is × 0.4 (저채도,
 *    기본 해석) — a white Bloom over a strongly coloured background is rare by eye, not a DB result.
 *  - track: relation by derive.trackRel (same / complement / neutral): same = base hue ± 15°, complement = base hue + 180° ± 15°,
 *    neutral = sat 0 (white / grey). sat / val in derive.trackSatRange / trackValRange (else trackColor satColored / valColored,
 *    else sat / val p25~p75); same/complement keep sat ≥ 0.15 so the hue
 *    relation is what the contract counts. style = drawn by trackColor.styleShare (derive.note), colorType = colorTypeShare top (always written:
 *    a missing trackStyle becomes Neon). secondaryTrackColor = the track colour (never empty). */
export function deriveColors(R: Rng, rules: Rules, base: Base): { background?: LookBackground; track?: LookTrack; why: any } {
  const bgC = R.next(), bgJ = R.uni(-8, 8), bgS = R.next(), bgV = R.next(), relR = R.next(), trJ = R.uni(-15, 15), trS = R.next(), trV = R.next(), stR = R.next();
  const at = (u: number, r: [number, number]) => r[0] + (r[1] - r[0]) * u;
  const out: { background?: LookBackground; track?: LookTrack; why: any } = { why: {} };
  if (rules.bgVal && rules.bgSat) {
    const achro = bgC >= rules.bgColored;
    let sat = achro ? 0 : at(bgS, rules.bgSat);
    const ws = rules.whiteSat ?? 0.4;
    if (base.white && !achro) sat *= ws;
    const v = at(bgV, rules.bgVal);
    out.background = { color: hsvHex(base.h + bgJ, sat, v) };
    out.why.background = `${achro ? `무채색 (1−background.coloredShare ${(1 - rules.bgColored).toFixed(2)} 비율)` : `기준 hue ±8° · 채도 ${rules.bgSatFrom}${base.white && (rules.whiteSat ?? 0.4) !== 1 ? ` ×${rules.whiteSat ?? 0.4} (흰 Bloom: 저채도, 기본 해석)` : ''}`} · 명도 ${rules.bgValFrom}`;
  }
  if (rules.rel && rules.trSat && rules.trVal && rules.style && rules.colorType) {
    const tot = rules.rel[0] + rules.rel[1] + rules.rel[2];
    const rel: TrackRel = relR * tot < rules.rel[0] ? 'same' : relR * tot < rules.rel[0] + rules.rel[1] ? 'complement' : 'neutral';
    const sat = rel === 'neutral' ? 0 : Math.max(0.15, at(trS, rules.trSat));
    let tv = at(trV, rules.trVal), adj = '';
    // group mode (rules.contrast): track value relative to the drawn background (valMinusBg) and kept ≥ CONTRAST_MIN away from it —
    // darker on a bright background, brighter on a dark one (대비 규칙, 기본 해석). Same random number, so the stream stays aligned.
    const bgv = out.background ? hexHsv(out.background.color)[2] : null;
    if (rules.contrast && bgv != null) {
      let [lo, hi] = rules.trDelta ? [clamp(bgv + rules.trDelta[0], 0, 1), clamp(bgv + rules.trDelta[1], 0, 1)] : rules.trVal;
      if (bgv > 0.5) hi = Math.min(hi, bgv - CONTRAST_MIN); else lo = Math.max(lo, bgv + CONTRAST_MIN);
      if (lo > hi) { const v = bgv > 0.5 ? clamp(bgv - CONTRAST_MIN, 0, 1) : clamp(bgv + CONTRAST_MIN, 0, 1); lo = hi = v; }
      tv = at(trV, [lo, hi]);
      adj = ` · 대비 규칙: ${bgv > 0.5 ? '밝은 배경 → 트랙을 배경보다' : '어두운 배경 → 트랙을 배경보다'} ${CONTRAST_MIN} 이상 ${bgv > 0.5 ? '어둡게' : '밝게'}${rules.trDelta ? ' (valMinusBg 범위 안)' : ''} (기본 해석)`;
    }
    const color = hsvHex(base.h + (rel === 'complement' ? 180 : 0) + trJ, sat, tv);
    let style = rules.style;
    if (rules.styles.length) { const tw = rules.styles.reduce((a, x) => a + x[1], 0); let acc = 0; style = rules.styles[rules.styles.length - 1][0]; for (const [k, w] of rules.styles) { acc += w; if (stR * tw < acc) { style = k; break; } } }
    out.track = { color, secondary: color, style, colorType: rules.colorType, rel };
    out.why.track = `${rel} (${rules.relFrom} ${rules.rel.map((x) => x.toFixed(2)).join('/')}) · ${rel === 'neutral' ? '무채색' : `${rel === 'complement' ? '기준 hue +180°' : '기준 hue'} ±15°, sat ≥ 0.15`} · 채도 ${rules.trSatFrom} · 명도 ${rules.trValFrom}${adj} · trackStyle ${out.track.style}(styleShare 비율로 뽑음) · ${rules.colorType}(colorTypeShare 최빈)`;
  }
  out.why.base = base.white ? '흰 Bloom → 배경·트랙의 기준 hue 는 따로 뽑은 hue' : 'Bloom 색 = 기준 색';
  return out;
}

// ------------------------------------------------------------------ point events (ScreenTile · SetFrameRate · ScreenScroll)

const shareKeys = (m: any, re: RegExp) => (m && typeof m === 'object' && !Array.isArray(m) ? Object.keys(m).filter((k) => re.test(k) && typeof m[k] === 'number' && m[k] > 0) : []);
/** topValues entries usable for this event: parsed, not the default state (ScreenTile 1x1, SetFrameRate ≤ 0, ScreenScroll 0,0) */
function topVals(e: PointEventName, st: PointEventStat): { v: number[]; w: number }[] {
  if (!Array.isArray(st?.topValues)) return [];
  const out: { v: number[]; w: number }[] = [];
  for (const x of st.topValues) {
    if (!x || typeof x.maps !== 'number' || !(x.maps > 0)) continue;
    let v: any; try { v = JSON.parse(String(x.v)); } catch { continue; }
    if (e === 'SetFrameRate') { if (typeof v === 'number' && v >= 1) out.push({ v: [Math.trunc(v)], w: x.maps }); continue; }
    if (!Array.isArray(v) || v.length !== 2 || !v.every((u) => typeof u === 'number' && isFinite(u))) continue;
    if (e === 'ScreenTile' && v[0] === 1 && v[1] === 1) continue;
    if (e === 'ScreenScroll') { v = v.map(Math.trunc); if (v[0] === 0 && v[1] === 0) continue; }   // scroll is int in the file format
    out.push({ v, w: x.maps });
  }
  return out;
}
/** can this point event's values be read? (decides the candidate pool without drawing) */
export function pointEventReadable(e: PointEventName, st: PointEventStat): boolean {
  if (!st || typeof st !== 'object') return false;
  if (topVals(e, st).length) return true;
  const v = st.values && typeof st.values === 'object' ? st.values : {};
  if (e === 'ScreenTile') return shareKeys(v.tile, /^-?[\d.]+x-?[\d.]+$/).some((k) => k !== '1x1') || (isPct(v.x) && isPct(v.y));
  if (e === 'SetFrameRate') return isPct(st.frameRate) || isPct(v.frameRate) || shareKeys(v, /^\d+$/).some((k) => +k >= 1) || shareKeys(v.frameRate, /^\d+$/).some((k) => +k >= 1);
  return (isPct(v.x) && isPct(v.y)) || (isPct(v.scroll?.x) && isPct(v.scroll?.y));
}
/** params on / revert (the default state) for a point event (formats: PointEventStat); fields per refdict:
 *  ScreenTile {tile:[x,y] (float; negative = flipped), duration(int), ease} (default 1x1) · SetFrameRate {enabled, frameRate(int)}
 *  (default off) · ScreenScroll {scroll:[x,y] ints} (default 0,0) */
function pointEventParams(R: Rng, e: PointEventName, st: PointEventStat): { params: any; revert: any; from: string } {
  const tv = topVals(e, st), v = st.values && typeof st.values === 'object' ? st.values : {};
  const top = tv.length ? R.pick(tv, tv.map((x) => x.w)).v : null;
  if (e === 'ScreenTile') {
    let x: number, y: number, from: string;
    const ks = shareKeys(v.tile, /^-?[\d.]+x-?[\d.]+$/).filter((k) => k !== '1x1').sort();
    if (top) { [x, y] = top; from = 'topValues (맵 수 가중)'; }
    else if (ks.length) { [x, y] = R.pick(ks, ks.map((k) => v.tile[k])).split('x').map(Number); from = 'values.tile 비율'; }
    else { x = between(R, v.x); y = between(R, v.y); from = 'values.x/y p25~p75'; if (x === 1 && y === 1) x = 2; }
    return { params: { tile: [x, y], duration: 0, ease: 'Linear' }, revert: { tile: [1, 1], duration: 0, ease: 'Linear' }, from };
  }
  if (e === 'SetFrameRate') {
    let f: number, from: string;
    if (top) { f = top[0]; from = 'topValues (맵 수 가중)'; }
    else if (isPct(st.frameRate) || isPct(v.frameRate)) { f = between(R, isPct(st.frameRate) ? st.frameRate! : v.frameRate); from = 'frameRate p25~p75'; }
    else { const m = shareKeys(v.frameRate, /^\d+$/).length ? v.frameRate : v; const ks = shareKeys(m, /^\d+$/).filter((k) => +k >= 1).sort(); f = +R.pick(ks, ks.map((k) => m[k])); from = 'values frameRate 비율'; }
    f = Math.max(1, Math.trunc(f));
    return { params: { enabled: true, frameRate: f }, revert: { enabled: false, frameRate: f }, from };
  }
  let x: number, y: number, from: string;
  if (top) { [x, y] = top; from = 'topValues (맵 수 가중)'; }
  else { const src = isPct(v.x) ? v : v.scroll; x = between(R, src.x); y = between(R, src.y); from = 'values.x/y p25~p75'; if (x === 0 && y === 0) y = 1; }   // 0,0 scrolls nothing
  return { params: { scroll: [x, y] }, revert: { scroll: [0, 0] }, from };
}

// ------------------------------------------------------------------ diversity (farthest-point pick)

/** weights of the candidate distance: base hue (circular, /180) · background value · Bloom intensity (|ΔI|/300, ≤ 1) ·
 *  filter-set Jaccard distance · group differs (0/1) */
export const DIVERSE_W = { hue: 1, val: 1.5, bloom: 0.5, filters: 1, group: 0.75 };
type DistLook = Pick<Look, 'filters' | 'bloom' | 'baseColor' | 'background'> & { group?: string };
export function lookDistance(a: DistLook, b: DistLook): number {
  const hue = (x: DistLook) => hexHsv(x.baseColor || x.bloom.color || 'ffffff')[0];
  const dh = Math.abs(((hue(a) - hue(b)) % 360 + 540) % 360 - 180) / 180;
  const v = (x: DistLook) => (x.background ? hexHsv(x.background.color)[2] : WASHOUT.noBgV);
  const fa = new Set(a.filters.map((f) => f.filter)), fb = new Set(b.filters.map((f) => f.filter));
  const inter = [...fa].filter((x) => fb.has(x)).length, uni = new Set([...fa, ...fb]).size;
  return DIVERSE_W.hue * dh + DIVERSE_W.val * Math.abs(v(a) - v(b)) + DIVERSE_W.bloom * Math.min(1, Math.abs(a.bloom.intensity - b.bloom.intensity) / 300)
    + DIVERSE_W.filters * (uni ? 1 - inter / uni : 0) + DIVERSE_W.group * ((a.group ?? '') !== (b.group ?? '') ? 1 : 0);
}
/** the smallest distance between any two looks (Infinity for < 2) */
export function minPairDistance(cs: DistLook[]): number {
  let m = Infinity;
  for (let i = 0; i < cs.length; i++) for (let j = i + 1; j < cs.length; j++) m = Math.min(m, lookDistance(cs[i], cs[j]));
  return m;
}
/** unsafe = never picked: risk high, any washout reason, another section's tiles turned white (otherTrackWhite 2점), or (strict:
 *  랜덤성 path) a track buried by the background (trackContrast 2점) */
export const unsafeLook = (c: Pick<Candidate, 'risk'>, strict = false) => c.risk.level === 'high' || c.risk.reasons.some((r) => r.rule === 'washout' || (r.rule === 'otherTrackWhite' && (r.points ?? 0) >= 2) || (strict && r.rule === 'trackContrast' && (r.points ?? 0) >= 2));
const riskTier = (c: Candidate, strict = false) => (unsafeLook(c, strict) ? 3 : c.risk.level === 'ok' ? 1 : 2);
/** farthest-point pick of n from the pool. Deterministic: the first pick is the first eligible candidate in seed order, then the
 *  candidate whose smallest distance to the picked ones is largest (ties: lower pool index). Phases relax in order: risk ok +
 *  group quotas → also warn without washout → quotas lifted (dark cap kept) → a (group, filter set) already picked allowed.
 *  Risk high and anything with a washout reason (warn or more) are never picked (격자에서 거름).
 *  darkScreenCap: at most this many looks whose screen background is dark (HSV value ≤ DARK_SCREEN_V after Invert), whatever
 *  their group — odd / flat stats backgrounds are near-black, so without it a default grid was half black (looks-preview3:
 *  4 of 8). Phases with the cap come first; group quotas win over the cap when the pool cannot fill them otherwise (사용자 요청 "어두운 배경만 나오지 않게", 기본 해석). */
export const DARK_SCREEN_V = 0.2;
export const isDarkScreen = (c: Pick<Look, 'filters' | 'bloom' | 'background'>) => screenEstimate(c as Look).bgV <= DARK_SCREEN_V;
function diversePick(pool: Candidate[], n: number, quotas: Record<GroupKey, number> | null, darkCap: number, darkScreenCap = Infinity, strict = false) {
  const picked: Candidate[] = [], used = new Set<number>(), fsUsed = new Set<string>(), cnt: Record<string, number> = {};
  const minD = pool.map(() => Infinity);
  const fsk = (c: Candidate) => (c.group ?? '') + '|' + key(c.filters.map((f) => f.filter));
  const base = [{ tier: 1, quota: true, dup: false }, { tier: 2, quota: true, dup: false }, { tier: 1, quota: false, dup: false }, { tier: 2, quota: false, dup: false }, { tier: 2, quota: false, dup: true }];
  // dark-screen cap first within each step (quota phases, then relaxed ones): [quota+cap, quota, relaxed+cap, relaxed]
  const withCap = (ps: typeof base, cap: boolean) => ps.map((p) => ({ ...p, cap }));
  const q = base.filter((p) => p.quota), r = base.filter((p) => !p.quota);
  const phases = [...withCap(q, true), ...withCap(q, false), ...withCap(r, true), ...withCap(r, false)];
  let nDark = 0;
  for (const ph of phases) { const capOn = ph.cap;
    while (picked.length < n) {
      let best = -1;
      for (let i = 0; i < pool.length; i++) {
        const c = pool[i];
        if (used.has(i) || riskTier(c, strict) > ph.tier || (!ph.dup && fsUsed.has(fsk(c)))) continue;
        if (capOn && nDark >= darkScreenCap && isDarkScreen(c)) continue;
        const g = c.group ?? '';
        if (quotas && c.group) { if (ph.quota ? (cnt[g] ?? 0) >= quotas[c.group] : c.group === 'dark' && (cnt[g] ?? 0) >= darkCap) continue; }
        if (best < 0 || (picked.length && minD[i] > minD[best])) best = i;
        if (!picked.length) break;
      }
      if (best < 0) break;
      const c = pool[best];
      if (isDarkScreen(c)) nDark++;
      used.add(best); fsUsed.add(fsk(c)); cnt[c.group ?? ''] = (cnt[c.group ?? ''] ?? 0) + 1; picked.push(c);
      for (let i = 0; i < pool.length; i++) if (!used.has(i)) minD[i] = Math.min(minD[i], lookDistance(pool[i], c));
    }
  }
  return picked;
}

// ------------------------------------------------------------------ generation

const ROLE_NOTE: Record<Role, string> = {
  drop: 'role drop: dropShare 높은 필터 쪽으로 가중 (0.5 + 2×dropShare)',
  calm: 'role calm: dropShare 낮은 필터 쪽으로 가중 (0.5 + 2×(1−dropShare))',
  build: 'role build: dropShare 0.5 근처 쪽으로 약하게 가중 (기본 해석)',
  any: 'role any: 가중 없음',
};
function roleW(role: Role, ds: number | undefined) {
  const d = typeof ds === 'number' && isFinite(ds) ? ds : 0.5;
  return role === 'drop' ? 0.5 + 2 * d : role === 'calm' ? 0.5 + 2 * (1 - d) : role === 'build' ? 1.5 - Math.abs(d - 0.5) : 1;
}
/** point-event weight next to point filters (whose weight is ≈ 0.5~2.5): 1.5 for drop / any (the user asked for them on drops
 *  and strong beats), 1 build, 0.5 calm — 기본 해석 */
const EVENT_W: Record<Role, number> = { drop: 1.5, any: 1.5, build: 1, calm: 0.5 };
/** how many times one (group, filter set) may appear in the oversampled pool (colours / background still differ) */
const POOL_REPEAT = 4;
export const SETTINGS_BG_OFF = { op: 'settings', set: { showDefaultBGIfNoImage: false } };

/** which group(s) the options ask for */
export function resolveGroup(o: Pick<LookOptions, 'group' | 'mood' | 'mix'>): { kind: 'none' | 'single' | 'mix'; key?: GroupKey } {
  const mixOn = o.mix != null && o.mix !== false;
  const g = o.group != null && o.group !== '' ? String(o.group) : null;
  if (g === 'none') { if (mixOn) throw new Error('group none 과 mix 는 함께 쓸 수 없습니다'); return { kind: 'none' }; }
  if (g === 'mix' || (g == null && mixOn)) return { kind: 'mix' };
  if (g != null) {
    const k = groupOf(g);
    if (!k) throw new Error(`묶음 이름을 모릅니다: ${g} (pastel·flat·odd·dark·mix·none, 한국어: 파스텔·2D·플랫·특이·글리치·어둡게)`);
    if (mixOn) throw new Error(`묶음 ${k} 와 mix 는 함께 쓸 수 없습니다`);
    return { kind: 'single', key: k };
  }
  const mk = groupOf(o.mood);
  return mk ? { kind: 'single', key: mk } : { kind: 'mix' };
}

/** draw `n` look candidates. Same stats + options + seed -> the same list. With diverse:false and group 'none' candidate i never
 *  depends on n (the old behaviour); the diversity pick depends on n (save --seed --index needs the same --n). `until` and
 *  `homProb` never change which numbers are drawn. */
export function generateLooks(o: LookOptions): LookResult {
  const s = o.stats, n = Math.max(1, Math.min(50, Math.floor(o.n ?? 8))), role: Role = o.role ?? 'any', at = o.at ?? 0;
  const until = o.until != null && isFinite(o.until) ? o.until : undefined;
  if (until != null && !(until > at)) throw new Error(`until(${until}) 은 at(${at}) 보다 뒤여야 합니다`);
  const seed = String(o.seed ?? 'look');
  const R = rng(seed);
  // 랜덤성(모험도) · 필터 개수: 둘 다 없으면 LV = null → 예전 길 그대로
  const LV = o.random != null || o.filters != null ? randomLevelOf(s, o.random == null ? 2 : Number(o.random)) : null;
  const FCr = o.filters != null ? parseFilterCount(o.filters) : null;
  const FCs = LV ? filterCountOf(s) : null;
  const notes: string[] = statsGaps(s, { point: o.point, homProb: o.homProb ?? LV?.spec.homProb ?? undefined });
  const mood = moodOf(o.mood);
  // 랜덤성 groups 'none'(기본 1단계): 묶음을 말하지 않았으면 묶음 없는 예전 어두운 길(group none) — 밋밋하게
  const lv1None = LV?.spec.groups === 'none' && (o.group == null || o.group === '') && (o.mix == null || o.mix === false) && !groupOf(o.mood);
  const gsel: ReturnType<typeof resolveGroup> = lv1None ? { kind: 'none' } : resolveGroup(o);
  const diverse = o.diverse !== false;
  const oversample = Math.max(1, Math.min(40, Math.floor(o.oversample ?? 12)));
  const mix = gsel.kind === 'mix' ? parseMix(o.mix) : null;
  const quotas = mix ? mixQuotas(n, mix) : null;
  const { specs, notes: gNotes } = groupSpecs(s);
  const hasGroups = !!(s as any).groups && typeof (s as any).groups === 'object';
  const moodInfo = o.mood ? { word: o.mood, key: mood?.key ?? null, note: (mood ? `분위기 "${mood.key}" → 필터 가중 ${JSON.stringify(mood.filters)}${mood.hue ? ` · Bloom 색상 ${mood.hue[0]}~${mood.hue[1]}°` : ''}${mood.satScale ? ` · 채도 ×${mood.satScale}` : ''} (기본 해석: expressions.md §5)` : groupOf(o.mood) ? `분위기 "${o.mood}" 는 필터 가중표에는 없음` : `분위기 "${o.mood}" 는 표에 없어 가중 없이 뽑음 (있는 말: ${MOODS.map((m) => m.key).join('·')})`) + (gsel.kind === 'single' && groupOf(o.mood) === gsel.key && o.group == null ? ` · 묶음 ${gsel.key}(${GROUP_LABEL[gsel.key!]})` : '') } : undefined;
  if (role !== 'any') notes.push(ROLE_NOTE[role]);
  if (mood) {
    const fav = Object.keys(mood.filters), pointOnly = fav.filter((f) => !s.longFilters.includes(f) && (s.pointFilters || []).includes(f)), none = fav.filter((f) => !s.longFilters.includes(f) && !(s.pointFilters || []).includes(f));
    if (pointOnly.length) notes.push(`분위기 필터 ${pointOnly.join('·')} 는 통계상 포인트 필터(길게 켜 두는 쓰임이 적음)라 룩 필터로는 안 뽑고 ${o.point ? '포인트로만 씀' : '--point 일 때 포인트로만 씀'}${gsel.kind !== 'none' ? ' (묶음 odd 의 longPoint 는 예외)' : ''}`);
    if (none.length) notes.push(`분위기 필터 ${none.join('·')} 는 통계(longFilters·pointFilters)에 없어 쓰지 않음`);
  }
  const usedGroups: GroupKey[] = gsel.kind === 'single' ? [gsel.key!] : gsel.kind === 'mix' ? GROUP_KEYS.filter((k) => quotas![k] > 0) : [];
  if (gsel.kind !== 'none') {
    notes.push(...gNotes);
    notes.push(gsel.kind === 'mix' ? `묶음 섞기: ${GROUP_KEYS.map((k) => `${k} ${quotas![k]}`).join(' · ')}${mix!.given ? ' (--mix 비율)' : ' (기본: 같은 비율, dark 는 최대 2)'}` : `묶음 ${gsel.key}(${GROUP_LABEL[gsel.key!]}): ${specs[gsel.key!].basis}`);
    { const ab = usedGroups.filter((k) => specs[k].altBg); if (ab.length) notes.push(`배경 변형: ${ab.join('·')} 는 DB 배경이 거의 검정이라 후보의 약 ${Math.round(ALT_BG_P * 100)}% 를 내장 단색 배경(기본 해석, DEFAULT_GROUPS)으로 뽑음 — 후보 basis.group.variant "altBg"`); }
    if (usedGroups.includes('odd')) notes.push((specs.odd.from !== 'default' ? `특이(odd): 근거 약한 필터(filterBasis default: ${Object.keys(specs.odd.filterBasis).filter((f) => specs.odd.filterBasis[f] === 'default' && specs.odd.filters?.[f] != null).join('·') || '-'})는 가중 ×${ODD_WEAK_W}. ` : '') + '특이(odd): 지난 격자 3번이 특이해 보인 건 HallOfMirrors 가 PACL2 편집기 UI 잔상을 덮은 탓이라 실제 게임과 다를 수 있다 — odd 는 HoM 이 아니라 화면을 바꾸는 필터(Invert·Aberration 강하게·Neon·LED·Arcade·VHS·Glitch …)로 만든다. HoM 이 켜진 후보는 game_playstrip 이나 녹화로 확인할 것');
  }
  const rules = deriveRules(s);
  const wp = washoutParams(s);
  const bbo = brightBloomOpts(s);
  notes.push(`화면 뜸 검사(washout): 추정식 ${wp.from}${diverse ? ' · warn 이상은 다양성 선택에서 거름' : ''}`);
  notes.push(`밝은 화면 배경(휘도 > ${wp.p.darkBgY}, Invert 반영)의 Bloom: ${bbo.from} — threshold 0~${BRIGHT_BLOOM.thrMin - 1} 인 Bloom 은 밝은 배경에 만들지 않음 (basis.bloomBright)`);
  const homStat = typeof s.hallOfMirrors?.probSuggested === 'number' ? ['hallOfMirrors.probSuggested', s.hallOfMirrors.probSuggested] as const : s.hallOfMirrors && typeof s.derive?.hallOfMirrorsProb === 'number' ? ['derive.hallOfMirrorsProb', s.derive.hallOfMirrorsProb] as const : null;
  // 랜덤성 homProb: 4·5 는 "올림"이라 통계 확률보다 낮아지지 않음. --hom-prob 가 늘 우선
  const lvHom = LV && LV.spec.homProb != null ? (LV.level >= 4 && homStat ? Math.max(LV.spec.homProb, homStat[1]) : LV.spec.homProb) : null;
  const homP = o.homProb != null ? clamp(o.homProb, 0, 1) : lvHom != null ? clamp(lvHom, 0, 1) : homStat ? clamp(homStat[1], 0, 1) : null;
  const homFrom = o.homProb != null ? `--hom-prob ${homP}` : lvHom != null ? `랜덤성 ${LV!.level} homProb ${homP}` : homStat ? `${homStat[0]} ${homP}` : null;
  if (until == null) notes.push('구간 끝 박(--until / MCP until)을 주면 그 박에 HallOfMirrors·룩 필터·Bloom 끄기 op 를 넣는다 — 지금 ops 는 켜기만 있음');
  else if (rules.bgVal || rules.rel) notes.push(`박 ${until} 에 HallOfMirrors·룩 필터·Bloom 끄기 op 를 넣음. 배경·트랙 색은 되돌릴 이전 값이 없어 끄지 않음 → 다음 구간에서 바꿀 것`);
  else notes.push(`박 ${until} 에 HallOfMirrors·룩 필터·Bloom 끄기 op 를 넣음`);
  // seen in a game capture (an earlier test): bgImage "" over a level whose settings.showDefaultBGIfNoImage is
  // true (the default) shows the default background shapes (dots) over the colour. A level setting, not an event field →
  // settingsOps, kept apart from ops (user decision: turn it off together with a background-changing look, work copy only).
  if (rules.bgVal || (hasGroups && usedGroups.length)) notes.push('배경(CustomBackground) op 가 있는 후보에는 settingsOps [{"op":"settings","set":{"showDefaultBGIfNoImage":false}}] 를 따로 붙임: 작업 복사본에만 적용 — vfx batch 에 ops 와 함께 넣거나 vfx settings <레벨> showDefaultBGIfNoImage=false --dry-run → 저장. (켜 두면 bgImage "" 위로 기본 배경 도형(점무늬)이 깔림; 배경 이미지가 있던 레벨은 이미지도 사라짐)');
  let mode: Mode = o.mode ?? 'conservative';
  if (FCr && mode === 'conservative' && (o.library || []).length) { mode = 'explore'; notes.push('필터 개수(--filters)를 주면 라이브러리 변형(conservative) 대신 새 조합(explore)으로 뽑음 (저장 룩은 필터 개수가 정해져 있음)'); }
  if (LV && LV.level >= 3 && mode === 'conservative') { mode = 'explore'; if (o.mode === 'conservative') notes.push(`랜덤성 ${LV.level} 은 라이브러리 변형(conservative)을 쓰지 않음(1·2 에서만) → explore`); }
  const lib = (o.library || []).filter((l) => l && Array.isArray(l.filters) && l.filters.length && l.bloom);
  if (mode === 'conservative' && !lib.length) { notes.push('라이브러리(looks/*.json)가 비어 있어 conservative 대신 explore 로 뽑음'); mode = 'explore'; }

  const FW = o.filterWeights ?? null;
  const zeroW = (f: string) => !!FW && FW[f] === 0;
  const pool0 = s.longFilters.filter((f) => s.filters[f] && filterIntDist(s, f) && !zeroW(f));
  /** 랜덤성 allowPointLong: point filters (Glitch · Invert · Pixelate …) held long like long filters */
  const pointLong = (f: string) => !!LV?.spec.allowPointLong && (s.pointFilters || []).includes(f) && !!pointIntDist(s, f) && !zeroW(f);
  /** 랜덤성 intensityWide (근거 통계: filters / point / bloom, 분위 키 1~99 + trim1) */
  const IW = (s as any).intensityWide;
  const wideOf = (f: string): any => { const w = IW?.filters?.[f] ?? IW?.point?.[f]; return w && typeof w === 'object' && isPct(w) ? w : null; };
  /** 랜덤성 extraFilters: filters outside longFilters this level may hold long (need some intensity distribution) */
  const extraOk = (f: string) => !!LV?.spec.extraFilters?.includes(f) && !zeroW(f) && !!(filterIntDist(s, f) ?? pointIntDist(s, f) ?? wideOf(f));
  const pool1 = [...pool0, ...(LV?.spec.allowPointLong ? (s.pointFilters || []).filter((f) => !pool0.includes(f) && pointLong(f)) : [])];
  const pool = [...pool1, ...(LV?.spec.extraFilters ?? []).filter((f) => !pool1.includes(f) && extraOk(f))];
  /** the intensity distribution of a drawn filter: long → filterIntDist, point → pointIntDist, else (extraFilters) intensityWide */
  const dOf = (f: string) => (isLong(f) ? filterIntDist(s, f) : pointIntDist(s, f)) ?? filterIntDist(s, f) ?? (wideOf(f) ? { p: wideOf(f) as Pct, from: `intensityWide.filters.${f}` } : null);
  /** 랜덤성 path: value at percentile q (intensityWide when the stats give it; trim1 at q ≤ 1 / ≥ 99 with intensityRange 'trim1') */
  const lvAt = (p: Pct, wide: any, q: number) => {
    if (wide) { if (LV?.spec.intensityRange === 'trim1' && Array.isArray(wide.trim1)) { if (q <= 1) return wide.trim1[0]; if (q >= 99) return wide.trim1[1]; } return quantileOf(wide, q / 100); }
    return quantileOf(p, q / 100);
  };
  const isLong = (f: string) => s.longFilters.includes(f);
  const POW = LV ? RANDOM_POW[LV.level] : 0.5;
  const fw = (f: string, g?: GroupSpec | null) => {
    const st = s.filters[f];
    const a = Math.max(1, st?.longAuthors ?? st?.authors ?? 1);
    let w = (POW === 0.5 ? Math.sqrt(a) : Math.pow(a, POW)) * roleW(role, st?.dropShare);
    if (mood) w *= mood.filters[f] ?? 1;
    if (g?.filters) w *= g.filters[f] ?? OUT_GROUP_W;
    if (FW && FW[f] != null && FW[f] > 0) w *= FW[f];
    return w;
  };
  /** the filters a group may draw: its filters ∩ (longFilters ∪ its longPoint ∩ pointFilters); null spec / filters → longFilters */
  const gpoolOf = (g: GroupSpec | null) => {
    // 랜덤성 1(가장 흔한 조합만): 필터 1개를 뽑을 때도 상위 쌍에 나오는 필터만 (상위 쌍 밖 필터는 혼자도 안 씀)
    if (LV?.level === 1 && LP) { const top = new Set(LP.pairs.flatMap((p) => [p.a, p.b])); const base = !g?.filters ? pool : pool.filter((f) => (g.filters![f] ?? 0) > 0); return base.filter((f) => top.has(f)); }
    if (!g?.filters) return pool;
    const lp = new Set(g.longPoint.filter((f) => (s.pointFilters || []).includes(f) && pointIntDist(s, f)));
    const own = Object.keys(g.filters).filter((f) => g.filters![f] > 0 && !zeroW(f) && (pool.includes(f) || lp.has(f) || pointLong(f) || extraOk(f)));
    // 랜덤성 4·5: 묶음 필터 목록 밖의 extraFilters(4·5)·강조용 필터 장기(5)도 묶음 안에서 뽑음 (가중 OUT_GROUP_W, 묶음 avoid 는 뺌).
    // 묶음마다 필터 목록이 짧아(pastel 6 · flat 4 …) 그대로 두면 extraFilters·allowPointLong 이 odd 에서만 쓰였다(스윕 확인)
    if (!LV || LV.level < 4) return own;
    return [...own, ...pool.filter((f) => !own.includes(f) && !g.avoid.includes(f) && (pointLong(f) || extraOk(f)))];
  };
  // 랜덤성 쌍 풀 (LP) · 조합 판정
  const LP = LV ? levelPairs(s, LV.level, LV.spec) : null;
  const findPair = (ps: PairStat[] | undefined, a: string, b: string) => (ps || []).find((p) => (p.a === a && p.b === b) || (p.a === b && p.b === a)) ?? null;
  const pairQ = (a: string, b: string) => (LP ? findPair(LP.pairs, a, b) : pairOf(s, a, b));
  /** a pair as the DB knows it (pairs, else pairsLoose), for the basis */
  const pairAny = (a: string, b: string) => pairOf(s, a, b) ?? findPair((s as any).pairsLoose, a, b);
  const comboOk = (fs: string[]) => {
    if (!LV) return allowed(s, fs);
    if (LV.spec.allowUnpaired) return true;
    for (let i = 0; i < fs.length; i++) for (let j = i + 1; j < fs.length; j++) if (!pairQ(fs[i], fs[j])) return false;
    return true;
  };
  /** combination score: mean over pairs of min(1, authors / PAIR_MIN_AUTHORS), a pair the DB never saw together = 0 */
  const comboScore = (fs: string[]) => { const xs: number[] = []; for (let i = 0; i < fs.length; i++) for (let j = i + 1; j < fs.length; j++) { const p = pairAny(fs[i], fs[j]); xs.push(p ? Math.min(1, (p.authors ?? 0) / PAIR_MIN_AUTHORS) : 0); } return xs.length ? r3(xs.reduce((a, x) => a + x, 0) / xs.length) : null; };
  // 랜덤성 세기 분위 창 (25~75 = 예전과 같음 → lvQ null)
  const lvQ: Range | null = LV && !(LV.spec.intensityQ[0] === 25 && LV.spec.intensityQ[1] === 75) ? LV.spec.intensityQ : null;
  /** a group percentile window [a, b] (= the old p25~p75) stretched like 25~75 → lvQ */
  const qOf = (gq: Range): Range => (lvQ ? [clamp(gq[0] + (lvQ[0] - 25) * (gq[1] - gq[0]) / 50, 0, 100), clamp(gq[0] + (lvQ[1] - 25) * (gq[1] - gq[0]) / 50, 0, 100)] : gq);
  /** a value range [lo, hi] (= the old draw) stretched the same way, not below 0 when it started ≥ 0 */
  const lvBQ: Range | null = LV && LV.spec.bloomQ && !(LV.spec.bloomQ[0] === 25 && LV.spec.bloomQ[1] === 75) ? LV.spec.bloomQ : null;
  const vOf = (r: Range, q: Range | null = lvQ): Range => { if (!q) return r; const lo = r[0] + (q[0] - 25) * (r[1] - r[0]) / 50, hi = r[0] + (q[1] - 25) * (r[1] - r[0]) / 50; return [r[0] >= 0 ? Math.max(0, lo) : lo, Math.max(lo, hi)]; };
  if (LV) {
    const sp = LV.spec;
    notes.push(...LV.notes, ...(LP?.notes ?? []));
    notes.push(`랜덤성(모험도) ${LV.level}(${LV.spec.label}): 쌍 풀 ${LP!.pairs.length}쌍(${LV.level >= 3 ? (LP!.loose ? 'pairs ∪ pairsLoose' : 'pairs') : 'pairs'}, 제작자 ≥ ${sp.pairMinAuthors}${LV.level === 1 ? ' · 상위 쌍' : ''}) · 세기 분위 p${sp.intensityQ[0]}~p${sp.intensityQ[1]}${sp.intensityQ[0] <= 0 || sp.intensityQ[1] >= 100 ? '(분위 키 끝까지)' : ''} · 색 관계 ${sp.colorRel}${sp.trackRel ? ` · 트랙 관계 ${Object.entries(sp.trackRel).map(([k, v]) => `${k} ${v}`).join('/')}` : ''} · HallOfMirrors ${homFrom ?? '안 씀'} · DB 에 없는 조합 ${sp.allowUnpaired ? '허용(점수 낮음, basis.unpaired)' : '안 씀'} · 강조용 필터 장기 ${sp.allowPointLong ? '허용' : '안 씀'} · 필터 가중 제작자^${POW} (${LV.from === 'stats' ? '통계 randomLevels' : LV.from === 'mixed' ? '통계 randomLevels + 내장 기본값' : '내장 기본값'}) — ${sp.note}`);
    notes.push('랜덤성(모험도)은 --intensity 축(이벤트 수·Flash·흔들림·세기 분위)과 다른 축. 안전 검사(화면 뜸·트랙 대비·밝은 배경 Bloom 길들이기·어두운 배경 상한·다양성)는 모든 단계에서 그대로이고, 하얗게 뜨거나 트랙이 묻히는 후보(washout · risk high · trackContrast 2점)는 고르지 않음');
    if (o.strength && lvQ) notes.push(`--intensity 를 함께 주면 필터·Bloom 세기 창은 그쪽이 우선(랜덤성 ${LV.level} 의 세기 분위 p${lvQ[0]}~p${lvQ[1]} 는 안 씀)`);
    if (LV.spec.experimental) notes.push(`랜덤성 ${LV.level} = 실험적:`+' DB 관행 밖의 조합·값·색이 나옴. 후보마다 experimental:true — 게임 화면으로 꼭 확인할 것');
  }
  if (FCr) {
    const ks: number[] = []; for (let k = FCr[0]; k <= FCr[1]; k++) ks.push(k);
    notes.push(...FCs!.notes);
    notes.push(`필터 개수 ${FCr[0] === FCr[1] ? FCr[0] : `${FCr[0]}~${FCr[1]}(시드로, 가중 filterCount.dist ${ks.map((k) => `${k}:${r3(fcShare(FCs!.fc, k))}`).join(' ')})`} · 드묾 ${FCs!.fc.rareFrom}개부터(${FCs!.from === 'stats' ? '통계 filterCount.rareFrom' : '내장 기본값'}: 화면 뜸·트랙 대비 문턱을 더 엄격하게, RARE_STRICT)`);
    if (FCs!.fc.rareFrom > MAX_FILTERS) notes.push(`필터 개수: DB 에서 ${MAX_FILTERS}개도 드물지 않음(filterCount.rareFrom ${FCs!.fc.rareFrom}) → "드묾" 표시 없음. 단 ${STRICT_FROM}개 이상은 화면 뜸 추정식 표본(필터 0~3개) 밖이라 화면 뜸·트랙 대비 문턱을 더 엄격하게(basis.strictCheck, 기본 해석)`);
    if (FCr[0] === 0) notes.push(`필터 0개 룩 = Bloom·배경·트랙 색만. ${o.clearFilters === false ? 'SetFilter op 없음(그 전 필터가 남음)' : '그 전 필터를 정리하려고 SetFilter Grayscale 끔 + disableOthers:true op 하나를 넣음(바닥 룩이라 이전 필터를 지우는 게 자연스러움; clearFilters:false 면 안 넣음)'}`);
    { const lim = usedGroups.filter((k) => specs[k].maxFilters < FCr[1]); if (lim.length) notes.push(`필터 개수를 주면 묶음 최대 필터 수(${lim.map((k) => `${k} ${specs[k].maxFilters}`).join(' · ')})보다 필터 개수가 우선`); }
    if (FCr[1] >= 3) notes.push(`필터 3개 이상: 모든 쌍이 ${LV && LV.level >= 3 ? 'pairs ∪ pairsLoose' : 'pairs'}(제작자 ≥ ${LV?.spec.pairMinAuthors})에 있어야 함${LV?.spec.allowUnpaired ? ' — 랜덤성 4·5 는 없는 쌍도 허용하되 basis.combo.score 가 낮고 basis.unpaired 에 적음' : ''}`);
  }
  const colored = typeof s.bloomColor.coloredShare === 'number' && isFinite(s.bloomColor.coloredShare) ? clamp(s.bloomColor.coloredShare, 0, 1) : 1;
  /** the base colour = the Bloom colour. White Bloom (1 − coloredShare): h is still drawn and becomes the derivation hue. */
  const baseOf = (g?: GroupSpec | null): Base & { hex: string } => {
    const sp = s.bloomColor.sat, vp = s.bloomColor.val;
    const sr: Range = g?.bloomSat ?? [Math.min(pv(sp, 25)!, pv(sp, 75)!), Math.max(pv(sp, 25)!, pv(sp, 75)!)];
    const vr: Range = g?.bloomVal ?? [Math.min(pv(vp, 25)!, pv(vp, 75)!), Math.max(pv(vp, 25)!, pv(vp, 75)!)];
    const white = R.next() >= colored;   // always drawn, so later draws do not shift with the mood
    const h = mood?.hue ? R.uni(mood.hue[0], mood.hue[1]) : R.uni(0, 360);
    let sat = R.uni(sr[0], sr[1]);
    const v = R.uni(vr[0], vr[1]);
    if (white && !mood?.hue) return { hex: 'ffffff', h, s: 0, v: 1, white: true };
    if (mood?.satScale && !g?.bloomSat) sat = Math.max(sat * mood.satScale, pv(sp, 10) ?? pv(sp, 25)!);   // 기본 해석: paler, but not below the colored p10
    return { hex: hsvHex(h, sat, v), h, s: sat, v, white: false };
  };
  const src = (g: GroupSpec, field: string) => (g.from === 'default' || g.defaulted.includes(field) ? `기본 해석 ${g.key}.${field}` : `groups.${g.key}.${field}`);
  /** derivation rules for a group: its background / track ranges replace derive's (background only when the stats have a
   *  background or groups); a white Bloom keeps the background saturation (×1) outside dark */
  const rulesFor = (g: GroupSpec | null): Rules => {
    if (!g) return rules;
    const r: Rules = { ...rules, whiteSat: g.key === 'dark' ? 0.4 : 1, contrast: true, trDelta: g.trDelta };
    if (g.bgVal && g.bgSat && (rules.bgVal || hasGroups)) { r.bgVal = g.bgVal; r.bgSat = g.bgSat; r.bgColored = 1; r.bgValFrom = src(g, 'bg.val'); r.bgSatFrom = src(g, 'bg.sat'); }
    if (g.trVal && g.trSat && rules.trVal) { r.trVal = g.trVal; r.trSat = g.trSat; r.trValFrom = src(g, 'track.val') + (g.trDelta ? ` · valMinusBg ${g.trDelta.join('~')}` : ''); r.trSatFrom = src(g, 'track.sat'); }
    else if (g.derived.includes('track')) { r.trValFrom += ` (groups.${g.key}.track 은 null: 근거 없어 derive)`; }
    if (g.trackRel && rules.rel) { r.rel = g.trackRel; r.relFrom = src(g, 'track.rel'); }
    return r;
  };
  /** rare filter counts: stricter screen-lift thresholds (RARE_STRICT) */
  const wpRare: WashoutParams = { ...wp.p, darkYWarn: wp.p.darkYWarn + RARE_STRICT.darkYWarn, darkYHigh: wp.p.darkYHigh + RARE_STRICT.darkYHigh, whiteY: wp.p.whiteY + RARE_STRICT.whiteY };
  const riskCtx = (g: GroupSpec | null, rare = false): RiskCtx => ({
    bgValMax: g?.bgVal ? Math.max(g.bgVal[1], rules.bgValMax ?? 0) : rules.bgValMax,
    brightBg: !!(g?.bgVal && g.bgVal[0] >= 0.5), ...(g ? { group: g.key } : {}), washout: rare ? wpRare : wp.p,
    ...(rare ? { contrastMin: RARE_STRICT.contrastMin } : {}),
    ...(o.otherTracks?.length ? { otherTracks: o.otherTracks } : {}),
  });
  // point pool: point filters, plus point events whose values can be read (only with --point)
  const pe = s.pointEvents || {};
  const events = o.point ? POINT_EVENTS.filter((e) => pe[e] && pointEventReadable(e, pe[e]!)) : [];
  if (o.point) { const bad = POINT_EVENTS.filter((e) => pe[e] && !events.includes(e)); if (bad.length) notes.push(`경고: pointEvents ${bad.join('·')} 의 values 형식을 읽지 못해 포인트 후보에서 뺌 (PointEventStat 주석의 형식)`); }
  const pointOf = (used: string[]): LookPoint | undefined => {
    const pf = (s.pointFilters || []).filter((f) => !used.includes(f) && pointIntDist(s, f));
    const all: string[] = [...pf, ...events];
    if (!all.length) return undefined;
    const w = [...pf.map((x) => roleW(role === 'any' ? 'drop' : role, s.filters[x]?.dropShare) * (mood?.filters[x] ?? 1)), ...events.map(() => EVENT_W[role])];
    const f = R.pick(all, w);
    if ((POINT_EVENTS as readonly string[]).includes(f)) {
      const e = f as PointEventName, st = pe[e]!;
      const [lo, hi] = lohi(isPct(st.durBeatsShort) ? st.durBeatsShort! : st.durBeats);
      const beats = Math.max(0.25, Math.round(R.uni(lo, hi) * 4) / 4);
      const p = pointEventParams(R, e, st);
      return { event: e, params: p.params, revert: p.revert, beats, _from: p.from } as any;
    }
    return { filter: f, intensity: between(R, pointIntDist(s, f)!.p), beats: R.pick([0.5, 1]) };
  };
  const pointBasis = (p: LookPoint) => (p.event
    ? `pointEvents.${p.event}: 길이 ${isPct(s.pointEvents?.[p.event]?.durBeatsShort) ? 'durBeatsShort' : 'durBeats'} p25~p75 (0.25박 단위) · 값 ${(p as any)._from} · 되돌리기 ${JSON.stringify(p.revert)}`
    : `${pointIntDist(s, p.filter!)?.from ?? `pointIntensity.${p.filter}`} p25~p75 · ${p.beats}박 (길이는 기본 해석)`);

  // 강도 → 세기 분위 창 (o.strength). 분위 q(0..100) 의 값은 분포 키 사이 선형 보간(quantileOf).
  const ST = o.strength ?? null;
  const pctAt = (p: Pct, q: number) => quantileOf(p, q / 100);
  const subRange = (lo: number, hi: number, w: [number, number]): [number, number] => [lo + (hi - lo) * w[0] / 100, lo + (hi - lo) * w[1] / 100];
  /** draw in the strength window `win` using exactly as many random numbers as the plain draw over `orig` would (R.uni skips the
   *  draw on an empty range): the later draws (filters, colours, HoM …) stay where they were, only the strength moves */
  const drawLike = (orig: [number, number], win: [number, number]) => {
    const od = Math.max(orig[0], orig[1]) <= Math.min(orig[0], orig[1]), wd = Math.max(win[0], win[1]) <= Math.min(win[0], win[1]);
    if (od) return Math.round((win[0] + win[1]) / 2);
    if (wd) { R.next(); return Math.round(win[0]); }
    return betweenLH(R, win[0], win[1]);
  };
  let bloomW: [number, number] | null = null, bloomWFrom = '';
  if (ST) {
    if (ST.bloomPct) { bloomW = ST.bloomPct; bloomWFrom = 'bloomPct'; }
    else if (typeof ST.bloomIntensity === 'number' && isPct(s.bloomAll?.intensity)) {
      const r = pctRank(s.bloomAll.intensity, ST.bloomIntensity);
      bloomW = [Math.max(5, Math.round(r - 15)), Math.min(95, Math.round(r + 15))]; bloomWFrom = `강도 bloomIntensity ${ST.bloomIntensity} = bloomAll p${Math.round(r)}`;
    } else { bloomW = ST.intensityPct; bloomWFrom = '필터 세기 분위와 같게'; }
    notes.push(`강도 ${ST.level}: 필터 세기 분위 p${ST.intensityPct[0]}~p${ST.intensityPct[1]} · Bloom 세기 분위 p${bloomW[0]}~p${bloomW[1]} (${bloomWFrom})${ST.basis ? ` · 근거 ${ST.basis}` : ''} — 밝은 배경 Bloom 길들이기는 그대로`);
  }
  if (FW) { const z = Object.keys(FW).filter((f) => FW[f] === 0), up = Object.keys(FW).filter((f) => FW[f] > 1); notes.push(`느낌 필터 가중: ${up.map((f) => `${f}×${FW[f]}`).join(' ') || '-'}${z.length ? ` · 안 씀 ${z.join('·')}` : ''} (기본 해석 + 통계 feels)`); }

  const out: Candidate[] = [];
  const finish = (look: Look, basis: any, from: string | undefined, g: GroupSpec | null) => {
    const rare = !!FCs && look.filters.length >= FCs.fc.rareFrom;
    const strict = rare || (!!LV && look.filters.length >= STRICT_FROM);
    const tb = tameBloom(look, R, strict ? wpRare : wp.p, bbo);
    if (tb) basis = { ...basis, bloomBright: tb };
    if (look.point) delete (look.point as any)._from;
    const c: Candidate = {
      index: out.length, seed, mode, ...(from ? { from } : {}), ...(g ? { group: g.key } : {}), filters: look.filters, bloom: look.bloom,
      ...(look.baseColor ? { baseColor: look.baseColor } : {}), ...(look.background ? { background: look.background } : {}),
      ...(look.track ? { track: look.track } : {}), hom: !!look.hom,
      ...(look.point ? { point: look.point } : {}), basis, risk: riskCheck(look, riskCtx(g, strict)), ops: lookOps(look, at, until, { clear: o.clearFilters }),
      ...(LV ? { random: LV.level, filterCount: look.filters.length } : {}), ...(rare ? { rare: true } : {}), ...(LV?.spec.experimental ? { experimental: true } : {}),
    };
    if (rare) c.basis = { ...c.basis, rare: `드묾: 필터 ${look.filters.length}개 ≥ ${FCs!.fc.rareFrom}(${FCs!.from === 'stats' ? 'filterCount.rareFrom' : '내장 기본값'})` };
    if (strict) c.basis = { ...c.basis, strictCheck: `엄격 검사: 필터 ${look.filters.length}개(${rare ? '드묾' : `${STRICT_FROM}개 이상은 화면 뜸 추정식 표본(필터 0~3개) 밖`}) — 화면 뜸 문턱 어두운 쪽 ${wpRare.darkYWarn}/${wpRare.darkYHigh} · 밝은 쪽 ${wpRare.whiteY}, 트랙 대비 ${RARE_STRICT.contrastMin} (기본 해석)` };
    if (LV?.spec.experimental) c.basis = { ...c.basis, experimental: `랜덤성 ${LV.level}(실험적)`+': DB 관행 밖일 수 있음 — 게임 화면으로 확인' };
    if (look.point) c.pointOps = pointOps(look.point, at);
    if (look.background) c.settingsOps = [JSON.parse(JSON.stringify(SETTINGS_BG_OFF))];
    out.push(c);
  };
  const homBasis = (on: boolean, saved?: boolean, g?: GroupSpec | null) => (saved ? `저장값 그대로 (${on ? '켬' : '안 씀'})` : g?.noHom ? `묶음 ${g.key}: HallOfMirrors 안 씀 (기본 해석)` : homP == null ? '통계에 hallOfMirrors 가 없어 안 씀' : `${on ? '켬' : '안 씀'} (확률 ${homFrom})`);
  const cnt = new Map<string, number>();
  /** one explore draw for group g (null = the old path). maxRep: how often one (group, filter set) may repeat. null = skipped. */
  const drawOne = (g: GroupSpec | null, maxRep: number): boolean => {
    const gp = gpoolOf(g);
    // 필터 개수 (filters 옵션일 때만 뽑음 — 없으면 예전처럼 2, 가끔 3, 묶음 1)
    let kWant: number | null = null;
    if (FCr) { const ks: number[] = []; for (let k = FCr[0]; k <= FCr[1]; k++) ks.push(k); kWant = ks.length === 1 ? ks[0] : R.pick(ks, ks.map((k) => fcShare(FCs!.fc, k))); }
    if (kWant !== 0 && !gp.length) return false;
    if (kWant != null && kWant > gp.length) return false;
    const gk = g?.key ?? '';
    const dup = (fs: string[]) => (cnt.get(gk + '|' + key(fs)) ?? 0) >= maxRep;
    /** weight of adding f to cur: fw × Π log(1 + pair authors); a pair the pool lacks (allowUnpaired) × UNPAIRED_W·ln 2 */
    const addW = (f: string, cur: string[]) => { let w = fw(f, g); for (const c of cur) { const p = pairQ(c, f); w *= p ? Math.log(1 + (p.authors || 1)) : UNPAIRED_W * Math.LN2; } return w; };
    let main = '', fs: string[], single = false;
    if (kWant === 0) fs = [];
    else if (kWant != null) {
      main = R.pick(gp, gp.map((f) => fw(f, g)));
      fs = [main];
      while (fs.length < kWant) {
        const cand = gp.filter((f) => !fs.includes(f) && comboOk([...fs, f]));
        if (!cand.length) return false;
        fs.push(R.pick(cand, cand.map((f) => addW(f, fs))));
      }
      if (kWant === 1) single = true;
    } else {
      main = R.pick(gp, gp.map((f) => fw(f, g)));
      const partners = gp.filter((f) => f !== main && (pairQ(main, f) || LV?.spec.allowUnpaired));
      if (!partners.length) {
        if (!g?.filters) return false;   // the old path / dark: a filter without a partner is skipped
        fs = [main]; single = true;
      } else {
        const second = R.pick(partners, partners.map((f) => addW(f, [main])));
        fs = [main, second];
        if (R.next() < 0.4 && (g?.maxFilters ?? 3) >= 3) {
          const thirds = gp.filter((f) => !fs.includes(f) && comboOk([main, second, f]));
          if (thirds.length) { const t = R.pick(thirds, thirds.map((f) => fw(f, g))); if (!dup([...fs, t])) fs = [...fs, t]; }
        }
      }
    }
    if (fs.length && dup(fs)) return false;
    cnt.set(gk + '|' + key(fs), (cnt.get(gk + '|' + key(fs)) ?? 0) + 1);
    const plain = !g || (g.intensityPct[0] === 25 && g.intensityPct[1] === 75);
    const intFrom: string[] = [];
    const filters = fs.map((f) => {
      const d = dOf(f)!;
      const fr = g?.filterIntensity[f];
      if (fr) {
        const fb = g!.filterBasis[f]; const sr = ST ? subRange(fr[0], fr[1], ST.intensityPct) : null; const lr0 = !ST && lvQ ? vOf(fr) : null;
        // the stretched part stays inside the filter's observed range (outer percentile keys); the group range itself is kept
        const oLo = pctAt(d.p, 0), oHi = pctAt(d.p, 100);
        const lr: Range | null = lr0 ? [Math.min(fr[0], oLo != null ? Math.max(lr0[0], oLo) : lr0[0]), Math.max(fr[1], oHi != null ? Math.min(lr0[1], oHi) : lr0[1])] : null;
        intFrom.push(`groups.${g!.key}.filterIntensity.${f} ${fr.join('~')}${ST ? ` 의 ${ST.intensityPct[0]}~${ST.intensityPct[1]}% (강도 ${ST.level})` : ''}${lr ? ` → 랜덤성 ${LV!.level} 창 ${lr.map((x) => r3(x)).join('~')}` : ''}${fb ? ` (${fb === 'db' ? 'DB' : fb === 'default' ? '기본 해석' : fb})` : ''}`);
        return { filter: f, intensity: sr ? drawLike(fr, sr) : lr ? betweenLH(R, lr[0], lr[1]) : betweenLH(R, fr[0], fr[1]) };
      }
      if (ST) {
        const [ql, qh] = ST.intensityPct, lo = pctAt(d.p, ql), hi = pctAt(d.p, qh);
        const orig: [number, number] = plain ? [pv(d.p, 25)!, pv(d.p, 75)!] : [pv(d.p, g!.intensityPct[0]) ?? pv(d.p, 25)!, pv(d.p, g!.intensityPct[1]) ?? pv(d.p, 75)!];
        intFrom.push(`${d.from} p${ql}~p${qh} (강도 ${ST.level})`);
        return { filter: f, intensity: drawLike(orig, [lo ?? pv(d.p, 25)!, hi ?? pv(d.p, 75)!]) };
      }
      if (lvQ) {
        const wd = wideOf(f), [ql, qh] = plain ? lvQ : qOf(g!.intensityPct), lo = lvAt(d.p, wd, ql) ?? pv(d.p, 25)!, hi = lvAt(d.p, wd, qh) ?? pv(d.p, 75)!;
        intFrom.push(`${wd ? `intensityWide.${IW?.filters?.[f] ? 'filters' : 'point'}.${f}${LV!.spec.intensityRange === 'trim1' && (ql <= 1 || qh >= 99) ? '(trim1)' : ''}` : d.from} p${r3(ql)}~p${r3(qh)} (랜덤성 ${LV!.level}${plain ? '' : `: ${src(g!, 'intensityPct')} p${g!.intensityPct.join('~')} 를 같은 비율로`})`);
        return { filter: f, intensity: betweenLH(R, lo, hi) };
      }
      if (plain) { intFrom.push(`${d.from} p25~p75`); return { filter: f, intensity: between(R, d.p) }; }
      const [ql, qh] = g!.intensityPct, lo = pv(d.p, ql), hi = pv(d.p, qh);
      intFrom.push(`${d.from} p${lo !== undefined ? ql : 25}~p${hi !== undefined ? qh : 75} (${src(g!, 'intensityPct')})`);
      return { filter: f, intensity: betweenLH(R, lo ?? pv(d.p, 25)!, hi ?? pv(d.p, 75)!) };
    });
    const bd = bloomDist(s, main);
    // 랜덤성 Bloom 세기 창 bloomQ: 묶음 범위는 같은 비율로 늘리고, 아니면 intensityWide.bloom.intensity(없으면 bloomDist) 의 분위
    const wb = IW?.bloom?.intensity && isPct(IW.bloom.intensity) ? IW.bloom.intensity : null;
    const bLv = !(ST && bloomW) && lvBQ ? (g?.bloomI ? vOf(g.bloomI, lvBQ) : [lvAt(bd.d.intensity, wb, lvBQ[0]) ?? pv(bd.d.intensity, 25)!, lvAt(bd.d.intensity, wb, lvBQ[1]) ?? pv(bd.d.intensity, 75)!] as Range) : null;
    const bi = bLv ? betweenLH(R, bLv[0], bLv[1]) : ST && bloomW ? (g?.bloomI ? drawLike(g.bloomI, subRange(g.bloomI[0], g.bloomI[1], bloomW)) : drawLike([pv(bd.d.intensity, 25)!, pv(bd.d.intensity, 75)!], [pctAt(bd.d.intensity, bloomW[0]) ?? pv(bd.d.intensity, 25)!, pctAt(bd.d.intensity, bloomW[1]) ?? pv(bd.d.intensity, 75)!]))
      : g?.bloomI ? betweenLH(R, g.bloomI[0], g.bloomI[1]) : between(R, bd.d.intensity);
    const bt = g?.bloomT ? betweenLH(R, g.bloomT[0], g.bloomT[1]) : between(R, bd.d.threshold);
    const base = baseOf(g);
    const bloom: LookBloom = { intensity: bi, threshold: bt, color: base.hex };
    // coloured-background variant (flat · odd whose DB background is near-black): always draws, so later draws stay put
    const altR = g?.altBg ? R.next() : 1;
    if (g?.altBg && altR < ALT_BG_P && LV?.spec.altBg !== false) {   // 랜덤성 altBg false(기본 1단계): 단색 배경 변형 안 씀 (수는 그대로 뽑음)
      const A = g.altBg;
      g = { ...g, bgVal: A.bgVal, bgSat: A.bgSat, trVal: A.trVal, trSat: A.trSat, trackRel: A.trackRel ?? g.trackRel, trDelta: null, derived: g.derived.filter((x) => x !== 'track'),
        defaulted: [...new Set([...g.defaulted, 'bg.val', 'bg.sat', 'track.val', 'track.sat', ...(A.trackRel ? ['track.rel'] : [])])], variant: 'altBg',
        basis: `${g.basis} | 배경 변형(기본 해석): DB 배경은 거의 검정(groups.${g.key}.bg.val ${g.bgVal!.join('~')})이라 ${Math.round(ALT_BG_P * 100)}% 확률로 내장 단색 배경 ${A.bgVal.join('~')}·채도 ${A.bgSat.join('~')} + 트랙 ${A.trVal.join('~')} 를 씀` };
    }
    let rl = rulesFor(g);
    // 랜덤성 trackRel: same·complement·neutral 비율은 deriveColors 에 그대로(뽑는 수 같음), other 는 아래에서
    if (LV?.spec.trackRel && rl.rel) { const t = LV.spec.trackRel; if (t.same + t.complement + t.neutral > 0) rl = { ...rl, rel: [t.same, t.complement, t.neutral], relFrom: `랜덤성 ${LV.level} trackRel` }; }
    const der = deriveColors(R, rl, base);
    // 색 관계 wide(4): trackRel.other 비율로 트랙 hue 를 기준 hue ±60~120°(other) 로 · any(5): 배경·트랙 hue 를 따로 뽑음.
    // 명도·채도는 그대로라 대비 규칙(트랙/배경 명도 차)은 유지된다. 이 수는 wide·any 일 때만 뽑는다.
    let colorWhy = '';
    if (LV && (LV.spec.colorRel === 'wide' || LV.spec.colorRel === 'any')) {
      const u1 = R.next(), u2 = R.next(), u3 = R.next();
      const refHex = base.white ? hsvHex(base.h, 1, 1) : base.hex;
      if (LV.spec.colorRel === 'any') {
        if (der.background) { const [, bs, bv] = hexHsv(der.background.color); der.background = { color: hsvHex(u1 * 360, bs, bv) }; }
        if (der.track && der.track.rel !== 'neutral') { const [, ts, tv] = hexHsv(der.track.color); const c = hsvHex(u2 * 360, Math.max(0.15, ts), tv); der.track = { ...der.track, color: c, secondary: c, rel: hueRel(c, refHex) }; }
        colorWhy = '색 관계 완전 랜덤(랜덤성 5): 배경·트랙 hue 를 기준 색과 따로 뽑음, 명도·채도는 그대로';
      } else {
        const t = LV.spec.trackRel, oth = t?.other ?? 0, tot = t ? t.same + t.complement + t.neutral + oth : 0;
        if (der.track && oth > 0 && u1 * tot < oth) {
          const [, ts, tv] = hexHsv(der.track.color);
          const sat = Math.max(0.15, der.track.rel === 'neutral' ? (rl.trSat ? (rl.trSat[0] + rl.trSat[1]) / 2 : 0.5) : ts);
          const c = hsvHex(base.h + (u2 < 0.5 ? 1 : -1) * (60 + u3 * 60), sat, tv);
          der.track = { ...der.track, color: c, secondary: c, rel: 'other' };
          colorWhy = `트랙 other(랜덤성 ${LV.level} trackRel.other ${oth}): 기준 hue ±60~120°`;
        }
      }
    }
    const homR = R.next();
    const look: Look = { filters, bloom, baseColor: base.white ? hsvHex(base.h, 1, 1) : base.hex, ...(der.background ? { background: der.background } : {}), ...(der.track ? { track: der.track } : {}), hom: homP != null && homR < homP && !g?.noHom };
    if (o.point) { const p = pointOf(fs); if (p) look.point = p; }
    const pairs = [];
    for (let i = 0; i < fs.length; i++) for (let j = i + 1; j < fs.length; j++) { const p = LV ? pairAny(fs[i], fs[j]) : pairOf(s, fs[i], fs[j]); pairs.push(p ? { a: p.a, b: p.b, maps: p.maps, authors: p.authors, ...(p.holdout ? { holdout: p.holdout } : {}) } : { a: fs[i], b: fs[j], maps: 0, authors: 0 }); }
    const tri = fs.length === 3 ? tripleOf(s, fs) : null;
    const pb = look.point ? pointBasis(look.point) : null;
    const lpUsed = fs.filter((f) => !isLong(f));
    const bloomFrom = (bLv ? `랜덤성 ${LV!.level} 세기 분위 p${lvBQ![0]}~p${lvBQ![1]} of ${g?.bloomI ? '' : wb ? 'intensityWide.bloom.intensity · ' : ''}` : '') + (ST && bloomW ? `세기 분위 p${bloomW[0]}~p${bloomW[1]}(강도 ${ST.level}) of ` : '') + (g?.bloomI || g?.bloomT ? `${g.bloomI ? src(g, 'bloom.intensity') : bd.from + ' p25~p75'} · threshold ${g.bloomT ? src(g, 'bloom.threshold') : bd.from + ' p25~p75'}` : bd.from + ' p25~p75');
    finish(look, {
      ...(g ? { group: { key: g.key, label: GROUP_LABEL[g.key], from: g.from, basis: g.basis, ...(g.variant ? { variant: g.variant } : {}), ...(g.defaulted.length ? { defaulted: g.defaulted } : {}) } } : {}),
      pairs, ...(single ? { single: kWant === 1 ? `1필터 + Bloom: 필터 개수 1 (${main})` : `1필터 + Bloom: 묶음 ${g!.key} 의 ${main} 는 묶음 안에 pairs(4초 이상 함께 켜진 쌍) 짝이 없음 — 쌍 근거 없이 혼자 씀` } : {}),
      ...(!fs.length ? { noFilters: `필터 0개: Bloom·배경·트랙 색만${o.clearFilters === false ? '' : ' (그 전 필터는 SetFilter Grayscale 끔 + disableOthers 로 정리)'}` } : {}),
      ...(tri ? { triple: { maps: tri.maps, authors: tri.authors } } : {}),
      ...(fs.length === 3 && !LV ? { strict3: `세 쌍 모두 pairs(제작자 ${PAIR_MIN_AUTHORS}명 이상)에 있음` } : {}),
      ...(LV && fs.length >= 2 ? { combo: { score: comboScore(fs), pairs: pairs.length, inDb: pairs.filter((p: any) => p.maps > 0).length, pool: `${LV.level >= 3 && LP!.loose ? 'pairs ∪ pairsLoose' : 'pairs'} 제작자 ≥ ${LV.spec.pairMinAuthors}${LV.level === 1 ? ' (상위 쌍)' : ''}`, note: 'score = 쌍마다 min(1, 제작자/20) 평균, DB 에 함께 쓰인 적 없는 쌍 = 0' } } : {}),
      ...(LV && fs.length === 4 && Array.isArray((s as any).quads) ? (() => { const q = (s as any).quads.find((x: any) => Array.isArray(x?.f) && key(x.f) === key(fs)); return q ? { quad: { maps: q.maps, authors: q.authors } } : {}; })() : {}),
      ...(LV && pairs.some((p: any) => !p.maps) ? { unpaired: pairs.filter((p: any) => !p.maps).map((p: any) => `${p.a}+${p.b}`) } : {}),
      ...(LV ? { random: `랜덤성(모험도) ${LV.level}(${LV.spec.label})${colorWhy ? ` · ${colorWhy}` : ''}` } : {}),
      ...(lpUsed.length ? { longPoint: lpUsed.map((f) => { if (LV?.spec.extraFilters?.includes(f) && !(s.pointFilters || []).includes(f)) return `${f}: 랜덤성 ${LV.level} extraFilters(longFilters 밖에서 길게 쓴 필터, 통계 randomLevels)`; const st = s.filters[f]; const la = st?.longAuthors ?? 0; return `${f}: 통계상 포인트 필터를 길게 씀 — 긴 사용 맵 ${st?.longMaps ?? '?'}·제작자 ${la} (longShare ${st?.longShare ?? '?'})${la >= 8 ? '' : ' → 근거 약함'}${pointLong(f) && !g?.longPoint.includes(f) ? ` · 랜덤성 ${LV!.level} allowPointLong` : g && src(g, 'longPoint').startsWith('기본') ? ' · 묶음 허용은 기본 해석' : ''}`; }) } : {}),
      intensity: intFrom, bloom: bloomFrom,
      color: look.bloom.color === 'ffffff' ? `흰색 (bloomColor 1−coloredShare ${(1 - colored).toFixed(2)} 비율로 뽑힘)` : `hue ${mood?.hue ? `${mood.hue[0]}~${mood.hue[1]}° (기본 해석)` : '자유'} · ${g?.bloomSat ? `채도 ${src(g, 'bloom.sat')}` : 'bloomColor sat'}/${g?.bloomVal ? `명도 ${src(g, 'bloom.val')}` : 'val'} ${g?.bloomSat ? '' : 'p25~p75'}${mood?.satScale && !g?.bloomSat ? ` · 채도 ×${mood.satScale}, p10 아래로는 안 내림 (기본 해석)` : ''}`.trim(),
      baseColor: der.why.base + (base.white ? ` (baseColor 는 그 hue 의 순색 표시용 #${look.baseColor})` : ''),
      ...(der.why.background ? { background: der.why.background } : {}), ...(der.why.track ? { track: der.why.track } : {}),
      hom: homBasis(!!look.hom, false, g),
      ...(pb ? { point: pb } : {}),
    }, undefined, g);
    return true;
  };

  let diverseInfo: LookResult['diverse'] = undefined;
  let safetyDropped = 0;
  let cands: Candidate[];
  if (mode === 'explore') {
    if (pool.length < (FCr ? Math.min(2, FCr[0]) : 2)) throw new Error(`longFilters 에 쓸 수 있는 필터가 ${pool.length}개뿐이라 룩을 만들 수 없습니다`);
    /** 랜덤성 path without the diversity pick: unsafe candidates are dropped, the rest renumbered (save --index sees the same list) */
    const safeList = (xs: Candidate[]) => { const ys = xs.filter((c) => !unsafeLook(c, true)); safetyDropped += xs.length - ys.length; return ys.slice(0, n).every((c, i) => c.index === i) ? ys : ys.map((c, i) => ({ ...c, poolIndex: c.index, index: i })); };
    if (gsel.kind === 'none' && !diverse) {
      // the old behaviour, unchanged: first n distinct filter sets in seed order
      let tries = 0;
      const have = () => (LV ? out.filter((c) => !unsafeLook(c, true)).length : out.length);
      while (have() < n && tries < n * 60) { tries++; drawOne(null, 1); }
      if (LV) { cands = safeList(out).slice(0, n); safetyDropped = out.filter((c) => unsafeLook(c, true)).length; }
      else cands = out;
      if (cands.length < n) notes.push(`통계 안에서 서로 다른 필터 조합이 ${cands.length}개뿐이라 ${n}개를 채우지 못함`);
    } else {
      // per-group targets; the draw order is a smooth weighted round robin over the groups (deterministic)
      const M = diverse ? Math.min(800, n * oversample) : n;
      const keys: (GroupKey | null)[] = gsel.kind === 'none' ? [null] : usedGroups;
      const w = keys.map((k) => (k == null ? 1 : gsel.kind === 'mix' ? quotas![k] : 1));
      const wt = w.reduce((a, x) => a + x, 0);
      const target = new Map<GroupKey | null, number>(keys.map((k, i) => [k, Math.max(1, Math.round((M * w[i]) / wt))]));
      const have = new Map<GroupKey | null, number>(keys.map((k) => [k, 0]));
      const fails = new Map<GroupKey | null, number>(keys.map((k) => [k, 0]));
      const cur = keys.map(() => 0);
      const maxRep = diverse ? POOL_REPEAT : 1;
      const totalT = [...target.values()].reduce((a, x) => a + x, 0);
      let tries = 0;
      while (tries < totalT * 40) {
        const open = keys.map((k, i) => (have.get(k)! < target.get(k)! && fails.get(k)! < 400 ? i : -1)).filter((i) => i >= 0);
        if (!open.length) break;
        let bi = open[0];
        for (const i of open) cur[i] += w[i];
        for (const i of open) if (cur[i] > cur[bi]) bi = i;
        cur[bi] -= open.reduce((a, i) => a + w[i], 0);
        tries++;
        const k = keys[bi];
        if (drawOne(k == null ? null : specs[k], maxRep)) { have.set(k, have.get(k)! + 1); fails.set(k, 0); } else fails.set(k, fails.get(k)! + 1);
      }
      // top-up (랜덤성 path, no diversity pick): draw on (group round robin) until n safe candidates or the limit
      if (LV && !diverse) { let f = 0, i = 0; while (out.filter((c) => !unsafeLook(c, true)).length < n && f < 400) { const k = keys[i++ % keys.length]; if (drawOne(k == null ? null : specs[k], maxRep)) f = 0; else f++; } }
      // top-up (diverse): a group with fewer risk-ok candidates than its quota gets more draws (up to 3× its target), in group order
      if (diverse) for (const k of keys) {
        const need = k == null ? n : gsel.kind === 'mix' ? quotas![k] : n;
        const okN = () => out.filter((c) => (c.group ?? null) === k && riskTier(c) === 1).length;
        let extra = 0, f = 0;
        while (okN() < need * 2 && extra < target.get(k)! * 3 && f < 400) { if (drawOne(k == null ? null : specs[k], maxRep)) { extra++; f = 0; } else f++; }
      }
      for (const k of keys) if (k != null && have.get(k)! === 0) notes.push(`경고: 묶음 ${k} 에서 후보를 만들지 못함 (그 묶음 필터가 longFilters·pointFilters 에 없거나 쌍이 없음)`);
      if (!diverse) {
        cands = LV ? safeList(out).slice(0, n) : out.slice(0, n);
        if (cands.length < n) notes.push(`통계 안에서 서로 다른 조합이 ${cands.length}개뿐이라 ${n}개를 채우지 못함`);
      } else {
        const darkScreenCap = mix && !mix.given ? Math.max(1, Math.ceil(n / 4)) : Infinity;
        const picked = diversePick(out, n, quotas, mix && !mix.given ? 2 : Infinity, darkScreenCap, !!LV);
        cands = picked.map((c, i) => ({ ...c, poolIndex: c.index, index: i }));
        const by: Record<string, number> = {};
        for (const c of cands) by[c.group ?? 'none'] = (by[c.group ?? 'none'] ?? 0) + 1;
        const skipped = out.filter((c) => riskTier(c, !!LV) === 3).length;
        if (LV) safetyDropped = skipped;
        diverseInfo = { on: true, oversample, pool: out.length, picked: by, minDist: r3(minPairDistance(cands)), riskSkipped: skipped };
        notes.push(`다양성 선택: 후보 ${out.length}개(n×${oversample})에서 hue·배경 명도·Bloom 세기·필터 집합·묶음 거리로 farthest-point ${cands.length}개 (첫 후보 = 시드 순서 첫 ok 후보). 위험 high·화면 뜸 warn 이상 ${skipped}개는 뺌. 같은 시드라도 --n 이 다르면 고르는 결과가 다름(save --seed 는 같은 --n)`);
        if (quotas && GROUP_KEYS.some((k) => (by[k] ?? 0) !== quotas[k])) notes.push(`묶음 비율을 다 못 맞춤: 고른 것 ${GROUP_KEYS.map((k) => `${k} ${by[k] ?? 0}`).join(' · ')} (목표 ${GROUP_KEYS.map((k) => `${k} ${quotas[k]}`).join(' · ')}; 쓸 수 있는 후보 부족)`);
        if (isFinite(darkScreenCap)) { const nd = cands.filter(isDarkScreen).length; notes.push(`어두운 화면 배경(명도 ≤ ${DARK_SCREEN_V}, Invert 반영) ${nd}개 (상한 ${darkScreenCap}${nd > darkScreenCap ? ', 후보가 모자라 상한을 풂' : ''}; 기본 mix 에서만, 기본 해석)`); }
        if (cands.length < n) notes.push(`위험 검사를 통과한 서로 다른 후보가 ${cands.length}개뿐이라 ${n}개를 채우지 못함`);
      }
    }
    if (!diverseInfo) diverseInfo = { on: false };
  } else {
    // conservative: library looks in a seeded order, each nudged ±(p75−p25)/4 inside [p10, p90] (stretched to keep the saved
    // value); no filter is swapped. With fewer looks than n, looks repeat with fresh nudges.
    // Each round is shuffled only when the previous one is used up, so candidate i never depends on n (save --seed --index
    // regenerates with n = max(n, index+1)). No diversity pick and no group draw here: a saved look keeps its group (risk context).
    // Background / track / HoM: a saved value is kept (background and track value nudged ±0.03, background not above the
    // allowed range's top); an old-format look (filters + Bloom only) gets them derived from its (nudged) Bloom colour like explore.
    let round: LibraryLook[] = [];
    const nextLook = () => {
      if (!round.length) {
        round = lib.slice();
        for (let i = round.length - 1; i > 0; i--) { const j = Math.floor(R.next() * (i + 1)); [round[i], round[j]] = [round[j], round[i]]; }
      }
      return round.shift()!;
    };
    if (lib.length < n) notes.push(`라이브러리 룩이 ${lib.length}개라 같은 룩을 값만 바꿔 되풀이함`);
    for (let ci = 0; ci < n; ci++) {
      const L = nextLook();
      const gl = groupOf(L.group ?? undefined);
      const g = gl && L.group && (GROUP_KEYS as readonly string[]).includes(L.group) ? specs[gl] : null;
      const nudge = (v: number, p: Pct | undefined) => {
        if (!p || typeof pv(p, 25) !== 'number' || typeof pv(p, 75) !== 'number') return Math.round(v * R.uni(0.9, 1.1));
        const p25 = Math.min(pv(p, 25)!, pv(p, 75)!), p75 = Math.max(pv(p, 25)!, pv(p, 75)!);
        const lo = Math.min(pv(p, 10) ?? p25, v), hi = Math.max(pv(p, 90) ?? p75, v);
        if (p25 > 0 && v > 0 && p75 / p25 >= WIDE_RATIO) {   // wide range: nudge by a factor (¼ of the p25~p75 ratio in log), 2 significant digits
          const k = Math.log(p75 / p25) / 4;
          return clamp(sig2(v * Math.exp(R.uni(-k, k))), Math.ceil(lo), Math.floor(hi));
        }
        const span = (p75 - p25) / 4;
        return Math.round(clamp(v + R.uni(-span, span), lo, hi));
      };
      const filters = L.filters.map((f) => ({ filter: f.filter, intensity: nudge(f.intensity, (filterIntDist(s, f.filter) ?? pointIntDist(s, f.filter))?.p) }));
      const bd = bloomDist(s, filters[0].filter);
      const [h, sa, va] = hexHsv(L.bloom.color || 'ffffff');
      const sp = s.bloomColor.sat, vp = s.bloomColor.val;
      const bloom: LookBloom = {
        intensity: nudge(L.bloom.intensity, bd.d.intensity), threshold: Math.max(0, nudge(L.bloom.threshold, bd.d.threshold)),
        color: sa < 0.15 ? (L.bloom.color || 'ffffff') : hsvHex(h + R.uni(-10, 10), clamp(sa + R.uni(-0.05, 0.05), Math.min(pv(sp, 10) ?? pv(sp, 25), sa), Math.max(pv(sp, 90) ?? pv(sp, 75), sa)), clamp(va + R.uni(-0.05, 0.05), Math.min(pv(vp, 10) ?? pv(vp, 25), va), Math.max(pv(vp, 90) ?? pv(vp, 75), va))),   // white / uncoloured (채도 < 0.15, bloomColor 의 유색 기준) stays as saved
      };
      if (g?.bloomI) bloom.intensity = L.bloom.intensity;   // a group look keeps its own Bloom (the group range is not bloomWithFilter)
      // 강도: 저장 룩의 세기를 강도 분위 창 안으로 옮김(뽑는 수는 그대로). 묶음 룩의 Bloom 은 묶음 범위 안 같은 비율.
      const stNote: string[] = [];
      if (ST) {
        for (const f of filters) { const d = filterIntDist(s, f.filter) ?? pointIntDist(s, f.filter); if (!d) continue; const lo = pctAt(d.p, ST.intensityPct[0]), hi = pctAt(d.p, ST.intensityPct[1]); if (lo != null && hi != null) { const v = clamp(f.intensity, Math.min(lo, hi), Math.max(lo, hi)); if (v !== f.intensity) { stNote.push(`${f.filter} ${f.intensity}→${Math.round(v)}`); f.intensity = Math.round(v); } } }
        if (bloomW) { const [lo, hi] = g?.bloomI ? subRange(g.bloomI[0], g.bloomI[1], bloomW) : [pctAt(bd.d.intensity, bloomW[0]) ?? bloom.intensity, pctAt(bd.d.intensity, bloomW[1]) ?? bloom.intensity]; const v = Math.round(clamp(bloom.intensity, Math.min(lo, hi), Math.max(lo, hi))); if (v !== bloom.intensity) { stNote.push(`Bloom ${bloom.intensity}→${v}`); bloom.intensity = v; } }
      }
      if (g?.bloomT) bloom.threshold = L.bloom.threshold;
      // base: the saved baseColor, else the (nudged) Bloom colour; white / uncoloured → a drawn hue (always drawn: stream aligned)
      const hDraw = R.uni(0, 360);
      const [bh, bs, bv] = hexHsv(bloom.color);
      const savedBase = typeof L.baseColor === 'string' && /^[0-9a-f]{6}$/i.test(L.baseColor) ? hexHsv(L.baseColor) : null;
      const base: Base = savedBase ? { h: savedBase[0], s: savedBase[1], v: savedBase[2], white: bs < 0.15 } : bs < 0.15 ? { h: hDraw, s: 0, v: 1, white: true } : { h: bh, s: bs, v: bv, white: false };
      const rl = rulesFor(g);
      const der = deriveColors(R, rl, base);
      const homR = R.next(), bgN = R.uni(-0.03, 0.03), trN = R.uni(-0.03, 0.03);
      let background = der.background, track = der.track, why: any = { ...der.why };
      if (L.background?.color) {
        const [gh, gs, gv] = hexHsv(L.background.color);
        const top = Math.max(rl.bgVal?.[1] ?? gv, gv);
        background = { color: hsvHex(gh, gs, clamp(gv + bgN, 0, top)) }; why.background = '저장값 · 명도 ±0.03 (허용 범위 위로는 안 올림)';
      }
      if (L.track?.color && L.track.style) {
        const [th, ts, tv] = hexHsv(L.track.color);
        const color = hsvHex(th, ts, clamp(tv + trN, 0, 1));
        track = { color, secondary: L.track.secondary && L.track.secondary !== L.track.color ? L.track.secondary : color, style: L.track.style, colorType: L.track.colorType || rules.colorType || 'Single', ...(L.track.rel ? { rel: L.track.rel } : {}) };
        why.track = '저장값 · 명도 ±0.03 (스타일·색 종류 그대로)';
      }
      const savedHom = typeof L.hom === 'boolean';
      const look: Look = { filters, bloom, baseColor: L.baseColor ?? (base.white ? hsvHex(base.h, 1, 1) : bloom.color), ...(background ? { background } : {}), ...(track ? { track } : {}), hom: savedHom ? L.hom : homP != null && homR < homP && !g?.noHom };
      if (L.point) look.point = L.point.event ? { event: L.point.event, params: L.point.params, revert: L.point.revert, beats: L.point.beats } : { filter: L.point.filter, intensity: L.point.intensity, beats: L.point.beats };
      else if (o.point) { const p = pointOf(filters.map((f) => f.filter)); if (p) look.point = p; }
      const fs = filters.map((f) => f.filter);
      const old = !L.background && !L.track && L.hom == null;
      finish(look, {
        library: L.file ?? L.tag ?? null, ...(g ? { group: { key: g.key, label: GROUP_LABEL[g.key], from: '저장값' } } : {}),
        inStats: fs.length < 2 ? false : allowed(s, fs), ...(old ? { format: '옛 형식(필터+Bloom): 배경·트랙은 Bloom 색에서 파생' } : {}),
        intensity: fs.map((f) => (filterIntDist(s, f) ? `저장값 ± ${filterIntDist(s, f)!.from} (p75−p25)/4 (p75/p25 ≥ ${WIDE_RATIO} 이면 배율), p10~p90 안` : `저장값 ±10% (${f} 통계 없음)`)),
        bloom: g?.bloomI ? '저장값 그대로 (묶음 룩)' : `저장값 ± ${bd.from}`, color: sa < 0.15 ? '저장값 그대로 (흰색·무채색)' : '저장값 hue ±10° · sat/val ±0.05 (bloomColor p10~p90 안)',
        ...(why.background ? { background: why.background } : {}), ...(why.track ? { track: why.track } : {}), baseColor: savedBase ? '저장값' : why.base,
        hom: homBasis(!!look.hom, savedHom, g),
        ...(look.point && !L.point ? { point: pointBasis(look.point) } : {}),
        ...(ST ? { strength: `강도 ${ST.level} 세기 분위 창 안으로: ${stNote.join(' · ') || '바꿀 것 없음'}` } : {}),
      }, L.file ?? L.tag, g);
    }
    cands = out;
    if (diverse) notes.push('conservative: 라이브러리 룩을 값만 바꾸므로 다양성 선택·묶음 뽑기는 하지 않음 (explore 에서만)');
  }
  return {
    seed, mode: o.mode ?? 'conservative', modeUsed: mode, notes, ...(moodInfo ? { mood: moodInfo } : {}),
    group: mode === 'explore' ? { kind: gsel.kind, ...(gsel.key ? { key: gsel.key } : {}), ...(quotas ? { quotas } : {}) } : { kind: 'none' },
    ...(diverseInfo ? { diverse: diverseInfo } : {}),
    ...(LV ? { random: { level: LV.level, label: LV.spec.label, experimental: !!LV.spec.experimental, from: LV.from === 'stats' ? '통계 randomLevels' : LV.from === 'mixed' ? '통계 randomLevels + 내장 기본값' : '내장 기본값', spec: LV.spec, pairPool: LP!.pairs.length, ...(mode === 'explore' ? { safetyDropped } : {}) } } : {}),
    ...(FCr ? { filterCount: (() => { const w: Record<string, number> = {}, picked: Record<string, number> = {}; for (let k = FCr[0]; k <= FCr[1]; k++) w[String(k)] = r3(fcShare(FCs!.fc, k)); for (const c of cands) picked[String(c.filters.length)] = (picked[String(c.filters.length)] ?? 0) + 1; return { range: FCr, weights: w, from: FCs!.from === 'stats' ? '통계 filterCount' : '내장 기본값', rareFrom: FCs!.fc.rareFrom, mode: FCs!.fc.mode, picked }; })() } : {}),
    candidates: cands,
  };
}

/** a tag for the library file name: lower case [a-z0-9-] */
export function normTag(tag: string) {
  return String(tag).toLowerCase().normalize('NFKD').replace(/[^a-z0-9-]+/g, '-').replace(/-+/g, '-').replace(/^-|-$/g, '');
}
