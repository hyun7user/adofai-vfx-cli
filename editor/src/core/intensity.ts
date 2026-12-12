// 강도(1~5)·느낌(clean · glitch · dreamy · aggressive · retro · pop) 해석. 순수 함수(파일·DOM 없음): 통계 파일은 cli 가 읽어 넘긴다.
// 통계 계약: src/data/intensity-stats.json (tools/gen-intensity-stats.mjs, version 1)
//   { version:1, levels:{ "1".."5": { eventsPerBeat, flashOpacity, flashPerBeat, shakeStrength, shakePerBeat, cameraZoomDelta,
//       cameraPerBeat, filterIntensityQ (분위 0..1), bloomIntensity, lookSwapBeats, accentPerBeat } },
//     basis:{ "1":"로우 맵 중앙값…", "3":"풀이펙 중앙값", "5":"풀이펙 상위 10%", … },
//     feels:{ clean|glitch|dreamy|aggressive|retro|pop: { aliases[], events[], filters[], ease[], bloom, notes, basis:"db|default" } },
//     streakStepDown: 1, note }
// 통계 파일이 없거나 값이 빠지면 아래 DEFAULT_* (기본 해석: skills/adofai-effects/references/expressions.md §1·§3·§5 의 분위수
// 사다리에서 옮긴 값)를 쓰고 basis 에 "default" 로 적는다.
// 쓰는 곳: core/accents.ts (강조 양·세기·재료), 룩 도구 연결용 feelToLookOptions · intensityToLookQuantile (looks.ts 는 건드리지 않음).

export type IntensityLevel = {
  eventsPerBeat: number; flashOpacity: number; flashPerBeat: number; shakeStrength: number; shakePerBeat: number;
  cameraZoomDelta: number; cameraPerBeat: number; filterIntensityQ: number; bloomIntensity: number; lookSwapBeats: number; accentPerBeat: number;
};
export type FeelKey = 'clean' | 'glitch' | 'dreamy' | 'aggressive' | 'retro' | 'pop';
export type Feel = { aliases: string[]; events: string[]; filters: string[]; ease: string[]; bloom: string; notes?: string; basis?: string; avoidFilters?: string[] };
/** 단계 값: 숫자, 또는 {all, drop}(gen-intensity-stats: all = 맵 전체, drop = 곡 drop 구간 안) */
export type LevelValue = number | { all?: number | null; drop?: number | null };
export type Scope = 'all' | 'drop';
export type IntensityStats = {
  version: number;
  levels: Record<string, Partial<Record<keyof IntensityLevel, LevelValue>>>;
  basis?: Record<string, string>;
  feels?: Partial<Record<string, Partial<Feel>>>;
  streakStepDown?: number;
  note?: string;
};

export const LEVEL_KEYS = ['eventsPerBeat', 'flashOpacity', 'flashPerBeat', 'shakeStrength', 'shakePerBeat', 'cameraZoomDelta', 'cameraPerBeat',
  'filterIntensityQ', 'bloomIntensity', 'lookSwapBeats', 'accentPerBeat'] as const;
export const FEEL_KEYS: FeelKey[] = ['clean', 'glitch', 'dreamy', 'aggressive', 'retro', 'pop'];

/** 기본 해석. 세기 값은 expressions.md §1.2 의 p10·p25·p50·p75·p90 을 단계 1~5 에 그대로 놓았다(Flash startOpacity 10·20·50·60·100 은
 *  1단계를 20 으로 올림 — 10 은 거의 안 보임). 빈도(…PerBeat)는 §3.1·§3.2 의 드롭 간격(카메라 ~1박, Flash ~2박, Shake 3~5박)을
 *  3단계로 두고 위아래로 반·두 배. lookSwapBeats 는 단계가 오를수록 짧게(16 → 2박). */
export const DEFAULT_LEVELS: Record<string, IntensityLevel> = {
  '1': { eventsPerBeat: 0.5, flashOpacity: 20, flashPerBeat: 0.0625, shakeStrength: 20, shakePerBeat: 0, cameraZoomDelta: 0.09, cameraPerBeat: 0.25, filterIntensityQ: 0.25, bloomIntensity: 100, lookSwapBeats: 16, accentPerBeat: 0.25 },
  '2': { eventsPerBeat: 0.9, flashOpacity: 35, flashPerBeat: 0.125, shakeStrength: 25, shakePerBeat: 0.03125, cameraZoomDelta: 0.13, cameraPerBeat: 0.5, filterIntensityQ: 0.4, bloomIntensity: 150, lookSwapBeats: 8, accentPerBeat: 0.5 },
  '3': { eventsPerBeat: 1.5, flashOpacity: 50, flashPerBeat: 0.25, shakeStrength: 34, shakePerBeat: 0.0625, cameraZoomDelta: 0.19, cameraPerBeat: 1, filterIntensityQ: 0.5, bloomIntensity: 200, lookSwapBeats: 8, accentPerBeat: 1 },
  '4': { eventsPerBeat: 2.5, flashOpacity: 60, flashPerBeat: 0.25, shakeStrength: 50, shakePerBeat: 0.125, cameraZoomDelta: 0.26, cameraPerBeat: 1, filterIntensityQ: 0.75, bloomIntensity: 300, lookSwapBeats: 4, accentPerBeat: 1.5 },
  '5': { eventsPerBeat: 4, flashOpacity: 100, flashPerBeat: 0.5, shakeStrength: 70, shakePerBeat: 0.25, cameraZoomDelta: 0.33, cameraPerBeat: 2, filterIntensityQ: 0.9, bloomIntensity: 500, lookSwapBeats: 2, accentPerBeat: 2 },
};
export const DEFAULT_BASIS: Record<string, string> = {
  '1': '기본 해석: expressions.md §1.2 p10~p25 세기 · 드문 빈도', '2': '기본 해석: p25~p40', '3': '기본 해석: p50(풀이펙 중앙값 근처)',
  '4': '기본 해석: p75', '5': '기본 해석: p90(풀이펙 상위 10%)',
};
/** 느낌 → 재료. 어떤 필터·이벤트가 어떤 느낌인지는 expressions.md §5 분위기 표의 기본 해석(DB 결과 아님). */
export const DEFAULT_FEELS: Record<FeelKey, Feel> = {
  clean: { aliases: ['깔끔', '미니멀', '단정', 'clean', 'minimal'], events: ['MoveCamera', 'Flash'], filters: [], ease: ['OutCubic', 'OutCirc', 'OutSine'], bloom: 'keep',
    notes: '종류 2~3개(카메라 + Flash), Out 계열 이징, 필터·Shake 빼기 (expressions.md §5 "깔끔하게")', basis: 'default' },
  glitch: { aliases: ['글리치', '사이버', '디지털', 'glitch', 'cyber', 'digital'], events: ['SetFilter', 'ScreenTile', 'SetFrameRate', 'MoveCamera', 'Flash'],
    filters: ['Glitch', 'Compression', 'Pixelate', 'VHS'], ease: ['Linear', 'OutExpo'], bloom: 'keep',
    notes: 'Glitch·Compression·Pixelate 짧게, 프레임 끊기, ScreenTile (expressions.md §5 "글리치")', basis: 'default' },
  dreamy: { aliases: ['몽환', '꿈', '나른', 'dreamy', 'dream'], events: ['MoveCamera', 'Flash', 'SetFilter'], filters: ['GaussianBlur', 'LightWater', 'Blur'],
    ease: ['OutSine', 'OutCubic'], bloom: 'white', notes: '블러·물결 짧게, 긴 흰 Flash 약하게, 카메라 길게 (expressions.md §5 "몽환적")', basis: 'default' },
  aggressive: { aliases: ['공격', '세게', '폭발', '터지', '강렬', 'aggressive', 'hard'], events: ['MoveCamera', 'ShakeScreen', 'Flash', 'SetFilter', 'Invert', 'ScreenTile'],
    filters: ['Glitch', 'Compression'], ease: ['OutExpo', 'OutCirc', 'Linear'], bloom: 'keep',
    notes: '흔들림·Invert·Flash·왜곡 필터 (expressions.md §5 "폭발적"·"정신없게")', basis: 'default' },
  retro: { aliases: ['레트로', '옛날', '복고', 'retro', 'vintage'], events: ['SetFilter', 'SetFrameRate', 'MoveCamera'], filters: ['VHS', 'Pixelate', 'EdgeBlackLine'],
    ease: ['Linear', 'OutQuad'], bloom: 'keep', notes: 'VHS·Pixelate 짧게, 프레임 끊기, 회전 적게 (expressions.md §5 "레트로")', basis: 'default' },
  pop: { aliases: ['귀여움', '귀엽', '팝', '통통', 'pop', 'cute'], events: ['MoveCamera', 'Flash', 'ScreenTile'], filters: ['Neon', 'LightWater'],
    ease: ['OutBack', 'OutElastic'], bloom: 'color', notes: '튀는 이징 카메라, 유색 Flash, 짧은 화면 반전·찌그러짐 (기본 해석)', basis: 'default' },
};
export const DEFAULT_STREAK_STEP_DOWN = 1;

const isNum = (x: any) => typeof x === 'number' && isFinite(x);

/** 형식 검사: 문제 목록(빈 배열 = 사용 가능). 값이 빠진 것은 오류가 아니라 기본 해석으로 채운다(resolveLevel). */
export function checkIntensityStats(s: any): string[] {
  const bad: string[] = [];
  if (!s || typeof s !== 'object') return ['JSON 객체가 아님'];
  if (s.version !== 1) bad.push(`version 이 1 이 아님: ${s.version}`);
  if (!s.levels || typeof s.levels !== 'object') bad.push('levels 가 없음');
  else for (const [k, v] of Object.entries<any>(s.levels)) {
    if (!/^[1-5]$/.test(k)) { bad.push(`levels 키는 "1"~"5": ${k}`); continue; }
    if (!v || typeof v !== 'object') { bad.push(`levels.${k} 가 객체가 아님`); continue; }
    for (const f of LEVEL_KEYS) {
      const x = v[f];
      if (x == null || isNum(x)) continue;
      if (typeof x !== 'object' || ['all', 'drop'].some((s) => x[s] != null && !isNum(x[s]))) bad.push(`levels.${k}.${f} 는 숫자 또는 {all, drop}`);
    }
    for (const s of ['all', 'drop']) { const q = levelNum(v.filterIntensityQ, s as Scope); if (q != null && (q < 0 || q > 1)) bad.push(`levels.${k}.filterIntensityQ 는 0..1`); }
  }
  if (s.feels != null) {
    if (typeof s.feels !== 'object') bad.push('feels 가 객체가 아님');
    else for (const [k, v] of Object.entries<any>(s.feels)) {
      if (!v || typeof v !== 'object') { bad.push(`feels.${k} 가 객체가 아님`); continue; }
      for (const f of ['aliases', 'events', 'filters', 'ease']) if (v[f] != null && (!Array.isArray(v[f]) || v[f].some((x: any) => typeof x !== 'string'))) bad.push(`feels.${k}.${f} 는 문자열 배열`);
    }
  }
  if (s.streakStepDown != null && !(isNum(s.streakStepDown) && s.streakStepDown >= 0 && s.streakStepDown <= 4)) bad.push('streakStepDown 은 0~4');
  return bad;
}

/** 단계 값 하나: 숫자 그대로, {all, drop} 이면 scope 값(없으면 all) */
export function levelNum(x: any, scope: Scope = 'all'): number | null {
  if (isNum(x)) return x;
  if (x && typeof x === 'object') { const v = x[scope] ?? x.all; return isNum(v) ? v : null; }
  return null;
}
export const clampLevel = (x: number) => Math.min(5, Math.max(1, Math.round(x)));

/** 강도 단계의 값: 통계 levels[k] 의 숫자, 빠진 필드는 DEFAULT_LEVELS. basis 는 필드별 db/default. */
export function resolveLevel(stats: IntensityStats | null, level: number, scope: Scope = 'all'): { level: number; v: IntensityLevel; basis: 'db' | 'default' | 'mixed'; from: Record<string, 'db' | 'default'>; note: string; scope: Scope } {
  const k = String(clampLevel(level)), d = DEFAULT_LEVELS[k], got = stats?.levels?.[k] ?? {};
  const v: any = {}, from: Record<string, 'db' | 'default'> = {};
  for (const f of LEVEL_KEYS) { const x = levelNum((got as any)[f], scope); if (x != null) { v[f] = x; from[f] = 'db'; } else { v[f] = d[f]; from[f] = 'default'; } }
  const kinds = new Set(Object.values(from));
  return { level: +k, v, basis: kinds.size === 2 ? 'mixed' : kinds.has('db') ? 'db' : 'default', from, note: stats?.basis?.[k] ?? DEFAULT_BASIS[k], scope };
}

/** 연타·화면 밖 창에서 낮춘 단계 (최소 1) */
export function stepDown(level: number, by: number): number { return Math.max(1, clampLevel(level) - Math.max(0, Math.round(by))); }
export function streakStepOf(stats: IntensityStats | null, fallback?: number): number {
  const v = stats?.streakStepDown;
  return isNum(v) ? v! : isNum(fallback) ? fallback! : DEFAULT_STREAK_STEP_DOWN;
}

/** 느낌 표: 통계 feels 가 있으면 필드별로 덮어씀(빈 배열도 그대로 씀), 없으면 기본 해석 */
export function feelTable(stats: IntensityStats | null): Record<string, Feel & { basis: string }> {
  const out: Record<string, Feel & { basis: string }> = {};
  for (const k of FEEL_KEYS) {
    const d = DEFAULT_FEELS[k], s: any = stats?.feels?.[k] ?? null;
    const pick = <T>(f: string, dv: T): T => (s && s[f] != null ? s[f] : dv);
    out[k] = { aliases: [...new Set([...d.aliases, ...(pick<string[]>('aliases', []))])], events: pick('events', d.events), filters: pick('filters', d.filters),
      ease: pick('ease', d.ease), bloom: pick('bloom', d.bloom), notes: pick('notes', d.notes ?? ''), basis: s ? String(s.basis ?? 'db') : 'default',
      avoidFilters: pick<string[]>('avoidFilters', d.avoidFilters ?? []) };
  }
  // extra feels only in the stats file
  for (const [k, s] of Object.entries<any>(stats?.feels ?? {})) if (!out[k] && s) {
    out[k] = { aliases: s.aliases ?? [k], events: s.events ?? [], filters: s.filters ?? [], ease: s.ease ?? ['Linear'], bloom: s.bloom ?? 'keep', notes: s.notes ?? '', basis: String(s.basis ?? 'db'), avoidFilters: s.avoidFilters ?? [] };
  }
  return out;
}

/** 말 하나 → 느낌 키 (키 그대로, 또는 aliases 가 포함됨) */
export function feelOf(stats: IntensityStats | null, word: string): string | null {
  const w = String(word || '').trim().toLowerCase();
  if (!w) return null;
  const T = feelTable(stats);
  if (T[w]) return w;
  for (const [k, f] of Object.entries(T)) if (f.aliases.some((a) => w.includes(a.toLowerCase()))) return k;
  return null;
}

/** "glitch,aggressive" / ["글리치","세게"] → 느낌 키 목록(순서 유지, 중복 제거) + 모르는 말 */
export function parseFeels(stats: IntensityStats | null, v: string | string[] | undefined): { keys: string[]; unknown: string[] } {
  const words = (Array.isArray(v) ? v : String(v ?? '').split(/[,\s]+/)).map((x) => x.trim()).filter(Boolean);
  const keys: string[] = [], unknown: string[] = [];
  for (const w of words) { const k = feelOf(stats, w); if (k) { if (!keys.includes(k)) keys.push(k); } else unknown.push(w); }
  return { keys, unknown };
}

/** 여러 느낌의 재료를 합친 것: 첫 느낌 가중 1, 나머지 0.6 */
export function blendFeels(stats: IntensityStats | null, keys: string[]) {
  const T = feelTable(stats);
  const events: Record<string, number> = {}, filters: Record<string, number> = {}, ease: Record<string, number> = {};
  let bloom = 'keep';
  const basis: Record<string, string> = {}, avoid = new Set<string>();
  keys.forEach((k, i) => {
    const f = T[k]; if (!f) return;
    const w = i === 0 ? 1 : 0.6;
    for (const e of f.events) events[e] = Math.max(events[e] ?? 0, w);
    for (const e of f.filters) filters[e] = Math.max(filters[e] ?? 0, w);
    for (const e of f.ease) ease[e] = Math.max(ease[e] ?? 0, w);
    if (i === 0) bloom = f.bloom;
    basis[k] = f.basis;
    if (i === 0) for (const a of f.avoidFilters ?? []) avoid.add(a);
  });
  for (const a of avoid) delete filters[a];   // the first feel's avoidFilters win over a later feel's filters
  return { keys, events, filters, ease, bloom, basis, avoidFilters: [...avoid] };
}

// ------------------------------------------------------------------ 룩 도구 연결용 (looks.ts 의 LookOptions 에 붙일 값)

/** 느낌 → 룩 옵션: mood(looks.ts MOODS 키)·group(pastel|flat|odd|dark)·필터 가중. 연결 단계에서 generateLooks 에 넘긴다.
 *  대응은 기본 해석: glitch → 글리치·odd, dreamy → 몽환적, retro → 레트로, aggressive → 폭발적·odd, clean → flat, pop → pastel. */
export function feelToLookOptions(stats: IntensityStats | null, feels: string[] | string): { mood?: string; group?: string; filterWeights: Record<string, number>; notes: string[] } {
  const { keys, unknown } = parseFeels(stats, feels);
  const MAP: Record<string, { mood?: string; group?: string }> = {
    glitch: { mood: '글리치', group: 'odd' }, dreamy: { mood: '몽환적' }, retro: { mood: '레트로' },
    aggressive: { mood: '폭발적', group: 'odd' }, clean: { group: 'flat' }, pop: { group: 'pastel' },
  };
  const T = feelTable(stats), filterWeights: Record<string, number> = {};
  keys.forEach((k, i) => { for (const f of T[k]?.filters ?? []) filterWeights[f] = Math.max(filterWeights[f] ?? 1, i === 0 ? 3 : 2); });
  const first = keys.find((k) => MAP[k]);
  const notes = [`느낌 → 룩: ${keys.join('·') || '(없음)'} (mood 대응은 기본 해석)`];
  if (unknown.length) notes.push(`모르는 느낌 말: ${unknown.join(', ')}`);
  const out: { mood?: string; group?: string; filterWeights: Record<string, number>; notes: string[] } = { ...(first ? MAP[first] : {}), filterWeights, notes };
  // the stats file's lookGroups.prefer (gen-intensity-stats) wins over the built-in group
  const pref = keys.length ? (stats?.feels?.[keys[0]] as any)?.lookGroups?.prefer : null;
  if (Array.isArray(pref) && typeof pref[0] === 'string') { out.group = pref[0]; notes.push(`묶음 ${pref[0]}: 통계 feels.${keys[0]}.lookGroups.prefer`); }
  for (const k of keys.slice(0, 1)) for (const a of T[k]?.avoidFilters ?? []) filterWeights[a] = 0;
  return out;
}

/** 강도 → 룩 세기 분위: 필터 세기 분위 q(0..1), 그 둘레 분위 범위(looks.ts groups 의 intensityPct 형식 [pLo, pHi]), Bloom 세기 */
export function intensityToLookQuantile(stats: IntensityStats | null, level: number, scope: Scope = 'all'): { level: number; filterQ: number; intensityPct: [number, number]; bloomIntensity: number; basis: string } {
  const L = resolveLevel(stats, level, scope);
  const q = Math.min(1, Math.max(0, L.v.filterIntensityQ));
  const lo = Math.max(10, Math.round(q * 100 - 15)), hi = Math.min(90, Math.round(q * 100 + 15));
  return { level: L.level, filterQ: q, intensityPct: [Math.min(lo, hi), Math.max(lo, hi)], bloomIntensity: L.v.bloomIntensity, basis: L.from.filterIntensityQ === 'db' ? 'db' : 'default' };
}

/** 분위수 표(Pct: "10","25","50","75","90" 또는 "p25")에서 q(0..1) 값: 아는 키 사이 선형 보간, 밖은 끝값 */
export function quantileOf(p: Record<string, number> | undefined | null, q: number): number | undefined {
  if (!p || typeof p !== 'object') return undefined;
  const pts: [number, number][] = [];
  for (const [k, v] of Object.entries(p)) { const m = /^p?(\d+(?:\.\d+)?)$/.exec(k); if (m && isNum(v)) pts.push([+m[1] / 100, v]); }
  if (!pts.length) return undefined;
  pts.sort((a, b) => a[0] - b[0]);
  if (q <= pts[0][0]) return pts[0][1];
  if (q >= pts[pts.length - 1][0]) return pts[pts.length - 1][1];
  for (let i = 1; i < pts.length; i++) if (q <= pts[i][0]) { const [x0, y0] = pts[i - 1], [x1, y1] = pts[i]; return y0 + (y1 - y0) * (q - x0) / (x1 - x0); }
  return pts[pts.length - 1][1];
}

/** 느낌 → 룩 묶음: 통계 feels.<k>.lookGroups.prefer(없으면 feelToLookOptions 의 내장 대응)를 모아 한 묶음이면 group, 여럿이면 mix 비율.
 *  가중: 첫 느낌의 첫 선호 3 · 첫 느낌의 나머지 선호 2 · 다른 느낌의 선호 1. 첫 느낌의 avoid 묶음은 빼되 모두 빠지면 그대로 둔다. */
export function feelLookGroups(stats: IntensityStats | null, feels: string[] | string): { group?: string; mix?: Record<string, number>; from: string } {
  const { keys } = parseFeels(stats, feels);
  const BUILTIN: Record<string, string[]> = { glitch: ['odd'], aggressive: ['odd'], clean: ['flat'], pop: ['pastel'], dreamy: [], retro: [] };
  const w: Record<string, number> = {};
  let from = 'default';
  keys.forEach((k, i) => {
    const lg = (stats?.feels?.[k] as any)?.lookGroups;
    const pref: string[] = Array.isArray(lg?.prefer) ? lg.prefer.filter((x: any) => typeof x === 'string') : BUILTIN[k] ?? [];
    if (Array.isArray(lg?.prefer)) from = 'stats';
    pref.forEach((g, j) => { const v = i === 0 ? (j === 0 ? 3 : 2) : 1; w[g] = Math.max(w[g] ?? 0, v); });
  });
  const avoid: string[] = keys.length ? ((stats?.feels?.[keys[0]] as any)?.lookGroups?.avoid ?? []) : [];
  const kept = Object.keys(w).filter((g) => !avoid.includes(g));
  const use = kept.length ? kept : Object.keys(w);
  if (!use.length) return { from };
  if (use.length === 1) return { group: use[0], from };
  return { mix: Object.fromEntries(use.map((g) => [g, w[g]])), from };
}
