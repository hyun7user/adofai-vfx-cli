// Sections of a level for staged effects work (step 1 of the staged flow: split into sections → human review).
// Pure logic (no Node API): the bar grid, the suggestion (major sections from the song analysis, minor phrases of 4 / 8
// bars), the edits a person makes (set · split · minor · unpin · rm) and the coverage check. cli/sections.ts reads and
// writes <level>.sections.json next to the level; the level itself is never touched.
//
// File contract (version 1; fields may be added, never renamed or removed):
//   { version:1, level, beatsPerBar, source:{audio, beatmap, generatedAt?},
//     majors:[{id:"M1", kind, name, from, to, bars, conf, lowConf, pinned, note}],
//     minors:[{id:"M1.1", major:"M1", from, to, bars, conf, pinned}],
//     log:[{op, args, by:"user"|"suggest"}] }
//   beats are level beats (beat 0 = tile 1). Majors and the minors of each major cover their range with no gap and no
//   overlap; the majors cover 0 .. the level end. pinned = a person's value: suggest never changes it.
//   Added field: grid {lines, spans, end} = the bar grid suggest used, so later edits snap and count bars the same way
//   without the song.
//
// Suggest:
//   grid    bar lines from the beat map (each segment: downbeat + k × barBeats, barBeats already in level beats, so a
//           song at ×N of the level beat has N×4-beat bars); segments without bars (ramps) step by their 4 music beats;
//           no beat map: the audio bar / downbeat; nothing: 4 level beats from beat 0
//   majors  the song analysis sections (kind = section name), boundaries snapped to the nearest bar line, the first
//           stretched to 0 and the last to the level end; shorter than minBars (16; buildup / drop 8) merged into a
//           neighbour (buildup / outro into the one before, intro into the one after, else the shorter neighbour; the
//           longer one's kind wins); longer than maxBars (64) cut into equal parts on bar lines (multiples of 8 bars when
//           possible). No song: one "other" range cut the same way.
//   pinned  pinned majors stay as they are; the draft is clipped around them (the neighbours' boundaries move), the
//           short-merge runs again only among the free pieces; a free leftover shorter than that stays (lowConf, note)
//   minors  minorBars bars each (default 8, majors under 16 bars 4), from the major start along the bar lines; a
//           remainder under half a phrase joins the last phrase. Pinned minors that still fit are kept.
//   conf    min(song section conf, beat/bar confidence over the range); lowConf when < 0.5, when the bar grid is uncertain
//           there, when a boundary is not on a bar line, or when the song-to-level beat multiple is uncertain (note).

export const SECTION_KINDS = ['intro', 'verse', 'buildup', 'drop', 'break', 'outro', 'other'] as const;
export type Kind = (typeof SECTION_KINDS)[number];
export const KIND_KO: Record<Kind, string> = { intro: '인트로', verse: '본편', buildup: '빌드업', drop: '드롭', break: '브레이크', outro: '아웃트로', other: '기타' };
const KIND_ALIAS: Record<string, Kind> = { 인트로: 'intro', 본편: 'verse', 벌스: 'verse', 빌드업: 'buildup', 드롭: 'drop', 브레이크: 'break', 브릿지: 'break', 아웃트로: 'outro', 기타: 'other', build: 'buildup' };

export type Major = { id: string; kind: Kind; name: string; from: number; to: number; bars: number; conf: number; lowConf: boolean; pinned: boolean; note: string };
export type Minor = { id: string; major: string; from: number; to: number; bars: number; conf: number; pinned: boolean };
export type LogEntry = { op: string; args: Record<string, any>; by: 'user' | 'suggest' };
export type GridSpan = { from: number; to: number; conf: number; note?: string };
export type Grid = { lines: number[]; spans: GridSpan[]; end: number };
export type SectionsFile = {
  version: 1; level: string; beatsPerBar: number;
  source: { audio?: any; beatmap?: any; generatedAt?: string };
  majors: Major[]; minors: Minor[]; log: LogEntry[];
  grid?: Grid;
};

export class SectionsError extends Error { hint: string; constructor(m: string, hint = '') { super(m); this.hint = hint; } }
const fail = (m: string, hint = ''): never => { throw new SectionsError(m, hint); };

const EPS = 1e-6;
const r2 = (x: number) => Math.round(x * 100) / 100, r3 = (x: number) => Math.round(x * 1000) / 1000;
const CONF_NUM: Record<string, number> = { high: 0.9, mid: 0.6, low: 0.3 };

export function normKind(k: string | undefined | null): Kind | null {
  if (k == null) return null;
  const s = String(k).trim().toLowerCase();
  if ((SECTION_KINDS as readonly string[]).includes(s)) return s as Kind;
  return KIND_ALIAS[s] ?? KIND_ALIAS[String(k).trim()] ?? null;
}

// ------------------------------------------------------------------ grid

/** beat-map segment in plain level beats (cli: from BeatMap.segments) */
export type BeatSegIn = { from: number; to: number; barBeats: number | null; downbeat: number | null; levelBeats: number; meter?: number; conf: string; barConf: string; kind?: string };
export type GridInput = { end: number; segments?: BeatSegIn[]; audio?: { bar: number; downbeat: number } | null };

/** bar lines over [0, end) (0 always first), with confidence spans */
export function buildGrid(inp: GridInput): Grid {
  const end = r3(inp.end);
  if (!(end > 0)) fail(`레벨 끝 박이 0 이하입니다: ${inp.end}`, '타일이 있는 레벨이어야 합니다.');
  const lines: { b: number; bb: number }[] = [], spans: GridSpan[] = [];
  const segs = (inp.segments ?? []).filter((s) => s.to > 0 && s.from < end).sort((a, b) => a.from - b.from);
  if (segs.length) {
    segs.forEach((s, i) => {
      const a = Math.max(0, s.from), z = Math.min(end, s.to);
      const lb = s.levelBeats > 0 ? s.levelBeats : 1;
      const bb = s.barBeats && s.barBeats > 0 ? s.barBeats : (s.meter || 4) * lb;
      let conf = Math.min(CONF_NUM[s.conf] ?? 0.3, CONF_NUM[s.barConf] ?? 0.3);
      const notes: string[] = [];
      if (s.conf === 'low') notes.push('박 신뢰도 낮음');
      if (s.barConf === 'low' || !(s.barBeats && s.downbeat != null)) notes.push('마디 위치 불확실');
      if (!(s.barBeats && s.downbeat != null)) conf = Math.min(conf, 0.3);
      spans.push({ from: r3(a), to: r3(z), conf: r2(conf), ...(notes.length ? { note: notes.join('·') } : {}) });
      const d = s.downbeat != null && s.barBeats ? s.downbeat : s.from;
      let first = d - Math.floor((d - s.from) / bb + EPS) * bb;
      if (i > 0 && first - s.from > 0.25 * bb) lines.push({ b: s.from, bb });
      for (let b = first; b < s.to - EPS; b += bb) lines.push({ b, bb });
    });
  } else if (inp.audio && inp.audio.bar > 0) {
    const bb = inp.audio.bar, d = inp.audio.downbeat || 0;
    for (let b = d - Math.ceil(d / bb) * bb; b < end - EPS; b += bb) lines.push({ b, bb });
    spans.push({ from: 0, to: end, conf: 0.5, note: '채보 박 지도 없음: 곡 분석 마디' });
  } else {
    for (let b = 0; b < end - EPS; b += 4) lines.push({ b, bb: 4 });
    spans.push({ from: 0, to: end, conf: 0.3, note: '박 지도·곡 분석 없음: 4박 마디로 가정' });
  }
  lines.sort((p, q) => p.b - q.b);
  const out: number[] = [0];
  let lastBb = 4;
  for (const { b, bb } of lines) {
    if (b < EPS || b > end - EPS) continue;
    const prev = out[out.length - 1];
    if (b - prev < 0.2 * Math.min(bb, lastBb)) continue;
    out.push(r3(b)); lastBb = bb;
  }
  return { lines: out, spans: fillSpans(spans, end), end };
}
/** spans covering [0, end) without gaps (gaps get conf 0.3) */
function fillSpans(spans: GridSpan[], end: number): GridSpan[] {
  const s = spans.filter((x) => x.to > x.from).sort((a, b) => a.from - b.from), out: GridSpan[] = [];
  let at = 0;
  for (const x of s) {
    if (x.from > at + EPS) out.push({ from: r3(at), to: r3(x.from), conf: 0.3, note: '박 지도 밖' });
    const from = Math.max(at, x.from);
    if (x.to > from + EPS) { out.push({ ...x, from: r3(from) }); at = x.to; }
  }
  if (at < end - EPS) out.push({ from: r3(at), to: end, conf: 0.3, note: '박 지도 밖' });
  return out;
}

/** the typical bar length (level beats): the most common gap between bar lines, weighted by length */
export function beatsPerBarOf(g: Grid): number {
  const w = new Map<number, number>();
  for (let i = 0; i + 1 < g.lines.length; i++) { const d = r2(g.lines[i + 1] - g.lines[i]); w.set(d, (w.get(d) ?? 0) + d); }
  let best = 4, bw = -1; for (const [d, x] of w) if (x > bw) { bw = x; best = d; }
  return best;
}

const bounds = (g: Grid) => [...g.lines, g.end];
/** nearest bar line (or the level end) */
export function snapBeat(g: Grid, b: number): number {
  let best = 0, bd = Infinity;
  for (const x of bounds(g)) { const d = Math.abs(x - b); if (d < bd) { bd = d; best = x; } }
  return best;
}
export const onLine = (g: Grid, b: number) => bounds(g).some((x) => Math.abs(x - b) < 1e-3);
/** bars between a and b (fractional where a or b is not on a bar line), 2 decimals */
export function barsBetween(g: Grid, a: number, b: number): number {
  const B = bounds(g); let n = 0;
  for (let i = 0; i + 1 < B.length; i++) {
    const lo = Math.max(a, B[i]), hi = Math.min(b, B[i + 1]);
    if (hi > lo) n += (hi - lo) / denom(B, i);
  }
  return r2(n);
}
/** length of bar i; the first (pickup before the first downbeat) and the last (level end mid-bar) are measured by
 *  the bar next to them when shorter, so a 1-beat pickup counts as 1/4 bar, not a whole bar */
function denom(B: number[], i: number) {
  const len = B[i + 1] - B[i], n = B.length - 1;
  if (n >= 2 && i === 0) return Math.max(len, B[2] - B[1]);
  if (n >= 2 && i === n - 1) return Math.max(len, B[n - 1] - B[n - 2]);
  return len;
}
/** bar length at beat b */
function barLenAt(g: Grid, b: number) {
  const B = bounds(g);
  for (let i = 0; i + 1 < B.length; i++) if (b < B[i + 1] - EPS) return B[i + 1] - B[i];
  return B.length > 1 ? B[B.length - 1] - B[B.length - 2] : 4;
}
/** bar lines strictly inside (a, b), with a first */
function linesFrom(g: Grid, a: number, b: number) { return [a, ...g.lines.filter((x) => x > a + EPS && x < b - EPS)]; }
/** lowest grid confidence over [a, b) and the notes of the uncertain spans there */
export function gridConf(g: Grid, a: number, b: number): { conf: number; notes: string[] } {
  let conf = 1; const notes: string[] = [];
  for (const s of g.spans) if (s.to > a + EPS && s.from < b - EPS) {
    conf = Math.min(conf, s.conf);
    if (s.conf < 0.5) notes.push(`${s.note ?? '박 신뢰도 낮음'}(박 ${r2(Math.max(a, s.from))}–${r2(Math.min(b, s.to))})`);
  }
  return { conf: g.spans.length ? conf : 0.3, notes };
}

// ------------------------------------------------------------------ suggest

export type AudioSectionIn = { name: string; startBeat: number; endBeat: number; conf: number };
export type SuggestInput = {
  level: string; grid: Grid;
  audioSections?: AudioSectionIn[] | null;
  /** beat-map song-to-level multiple and its confidence (high/mid/low); note when ≠ 1 and not high */
  multiple?: { value: number; conf: string } | null;
  source?: SectionsFile['source'];
};
export type SuggestOptions = { minorBars?: number; minBars?: number; maxBars?: number };
type Piece = { kind: Kind; name: string; from: number; to: number; conf: number; notes: string[]; pinned: boolean; note0?: string; lowConf?: boolean };

const kindOfAudio = (n: string): Kind => normKind(n) ?? 'other';

function draftPieces(inp: SuggestInput, g: Grid): Piece[] {
  const end = g.end, P: Piece[] = [];
  const secs = (inp.audioSections ?? []).filter((s) => s.endBeat > 0 && s.startBeat < end && s.endBeat > s.startBeat).sort((a, b) => a.startBeat - b.startBeat);
  if (!secs.length) return [{ kind: 'other', name: '', from: 0, to: end, conf: 0.3, notes: ['곡 분석 구간 없음: 채보 마디로만 나눔'], pinned: false }];
  for (const s of secs) {
    const a0 = Math.max(0, s.startBeat), z0 = Math.min(end, s.endBeat);
    const a = snapBeat(g, a0), z = snapBeat(g, z0), notes: string[] = [];
    if (Math.abs(a - a0) > 0.5) notes.push(`곡 구간 시작 ${r2(a0)}→${r2(a)}박(마디에 맞춤)`);
    P.push({ kind: kindOfAudio(s.name), name: '', from: a, to: z, conf: s.conf, notes, pinned: false });
  }
  // chain: no gap, no overlap, 0 .. end
  const out: Piece[] = [];
  for (const p of P) {
    const prev = out[out.length - 1];
    if (prev) p.from = prev.to; else if (p.from > EPS) { if (p.from > 2 * barLenAt(g, 0)) p.notes.push(`곡 시작 전 ${r2(p.from)}박을 포함`); p.from = 0; }
    if (p.to > p.from + EPS) out.push(p);
  }
  const last = out[out.length - 1];
  if (!last) return [{ kind: 'other', name: '', from: 0, to: end, conf: 0.3, notes: ['곡 분석 구간이 레벨 밖'], pinned: false }];
  if (last.to < end - EPS) { if (end - last.to > 2 * barLenAt(g, last.to)) last.notes.push(`곡 끝 뒤 ${r2(end - last.to)}박을 포함`); last.to = end; }
  return out;
}

/** merge pieces shorter than the minimum into a neighbour (pinned pieces never change) */
function mergeShort(ps: Piece[], g: Grid, minBars: number): Piece[] {
  const P = ps.map((p) => ({ ...p, notes: [...p.notes] }));
  const minOf = (p: Piece) => (p.kind === 'buildup' || p.kind === 'drop' ? Math.min(minBars, Math.max(4, minBars / 2)) : minBars);
  for (let guard = 0; guard < 1000; guard++) {
    let k = -1, kb = Infinity;
    P.forEach((p, i) => { if (p.pinned) return; const b = barsBetween(g, p.from, p.to); if (b < minOf(p) - 1e-3 && b < kb) { kb = b; k = i; } });
    if (k < 0) break;
    const p = P[k], L = P[k - 1], R = P[k + 1];
    const ok = (x: Piece | undefined) => !!x && !x.pinned && Math.abs((x === L ? x.to : x.from) - (x === L ? p.from : p.to)) < EPS;
    let to: Piece | undefined;
    const pref = p.kind === 'buildup' || p.kind === 'outro' ? L : p.kind === 'intro' ? R : undefined;
    if (pref && ok(pref)) to = pref;
    else if (ok(L) && ok(R)) to = barsBetween(g, L!.from, L!.to) <= barsBetween(g, R!.from, R!.to) ? L : R;
    else to = ok(L) ? L : ok(R) ? R : undefined;
    if (!to) { p.pinned = true; (p as any)._kept = !!(L || R); continue; }   // nothing to merge into (between pinned pieces): keep it
    const bp = barsBetween(g, p.from, p.to), bt = barsBetween(g, to.from, to.to);
    const kind = bt >= bp ? to.kind : p.kind;
    to.notes.push(`${KIND_KO[p.kind]} ${bp}마디를 합침`);
    to.conf = (to.conf * bt + p.conf * bp) / Math.max(1e-9, bt + bp);
    to.kind = kind;
    if (to === L) to.to = p.to; else to.from = p.from;
    P.splice(k, 1);
  }
  for (const p of P) if ((p as any)._kept !== undefined) {
    const fenced = (p as any)._kept; p.pinned = false; delete (p as any)._kept;
    if (!fenced) continue;
    p.notes.push(`사람 구간 사이 남은 짧은 구간(${barsBetween(g, p.from, p.to)}마디)`); p.lowConf = true;
  }
  return P;
}

/** cut pieces longer than maxBars into equal parts on bar lines */
function splitLong(ps: Piece[], g: Grid, maxBars: number): Piece[] {
  const out: Piece[] = [];
  for (const p of ps) {
    const bars = barsBetween(g, p.from, p.to);
    if (p.pinned || bars <= maxBars + 1e-3) { out.push(p); continue; }
    const n = Math.ceil(bars / maxBars), L = linesFrom(g, p.from, p.to);
    let per = Math.round(bars / n);
    for (const q of [8, 4]) { const r = Math.round(bars / n / q) * q; if (r > 0 && r <= maxBars && Math.ceil(bars / r) <= n + 1 && bars - r * (Math.ceil(bars / r) - 1) >= Math.min(8, r / 2)) { per = r; break; } }
    const cuts: number[] = [];
    for (let i = per; i < L.length; i += per) if (L.length - i >= Math.min(per, 4) || barsBetween(g, L[i], p.to) >= Math.min(per / 2, 8)) cuts.push(L[i]);
    const pts = [p.from, ...cuts, p.to];
    for (let i = 0; i + 1 < pts.length; i++) {
      if (pts[i + 1] - pts[i] < EPS) continue;
      out.push({ ...p, from: pts[i], to: pts[i + 1], conf: p.conf * 0.9, notes: [...p.notes, `${bars}마디 ${KIND_KO[p.kind]}를 ${pts.length - 1}개로 나눔(${i + 1}/${pts.length - 1})`] });
    }
  }
  return out;
}

/** draft clipped around the pinned majors: the free stretches keep the draft's cuts, the neighbours' boundaries move */
function aroundPinned(draft: Piece[], pinned: Major[], g: Grid, minBars: number): Piece[] {
  const pins = [...pinned].sort((a, b) => a.from - b.from);
  const free: [number, number][] = []; let at = 0;
  for (const p of pins) { if (p.from > at + EPS) free.push([at, p.from]); at = Math.max(at, p.to); }
  if (at < g.end - EPS) free.push([at, g.end]);
  const out: Piece[] = pins.map((m) => ({ kind: m.kind, name: m.name, from: m.from, to: m.to, conf: m.conf, notes: [], pinned: true, note0: m.note, lowConf: m.lowConf }));
  for (const [a, z] of free) {
    const ps: Piece[] = [];
    for (const d of draft) {
      const lo = Math.max(a, d.from), hi = Math.min(z, d.to);
      if (hi - lo < EPS) continue;
      const moved = (lo > d.from + EPS && !onLine(g, lo)) || (hi < d.to - EPS && !onLine(g, hi));
      ps.push({ ...d, from: lo, to: hi, notes: [...d.notes, ...(lo > d.from + EPS || hi < d.to - EPS ? ['사람 구간에 맞춰 경계 조정'] : []), ...(moved ? ['경계가 마디선 밖(사람 구간 경계)'] : [])] });
    }
    // fences: the pinned neighbours keep the free pieces from merging across
    const fenced = [...(a > EPS ? [{ kind: 'other' as Kind, name: '', from: a - 1, to: a, conf: 1, notes: [], pinned: true }] : []), ...ps,
      ...(z < g.end - EPS ? [{ kind: 'other' as Kind, name: '', from: z, to: z + 1, conf: 1, notes: [], pinned: true }] : [])];
    out.push(...mergeShort(fenced, g, minBars).filter((p) => p.from >= a - EPS && p.to <= z + EPS));
  }
  return out.sort((p, q) => p.from - q.from);
}

function finishMajor(p: Piece, g: Grid, multNote: string | null, multLow = false): Major {
  const bars = barsBetween(g, p.from, p.to);
  if (p.pinned) return { id: '', kind: p.kind, name: p.name, from: r3(p.from), to: r3(p.to), bars, conf: r2(p.conf), lowConf: !!p.lowConf, pinned: true, note: p.note0 ?? '' };
  const gc = gridConf(g, p.from, p.to), notes = [...p.notes];
  const conf = r2(Math.max(0, Math.min(1, Math.min(p.conf, gc.conf))));
  let low = !!p.lowConf || conf < 0.5;
  if (p.conf < 0.5) notes.push(`곡 구간 신뢰도 낮음(${r2(p.conf)})`);
  if (gc.notes.length) { low = true; notes.push(...gc.notes.slice(0, 2)); }
  if (!onLine(g, p.from) || !onLine(g, p.to)) { low = true; if (!notes.some((n) => n.includes('마디선 밖'))) notes.push('경계가 마디선에 맞지 않음'); }
  if (multNote) { if (multLow) low = true; notes.push(multNote); }
  return { id: '', kind: p.kind, name: p.name, from: r3(p.from), to: r3(p.to), bars, conf, lowConf: low, pinned: false, note: [...new Set(notes)].join(' · ') };
}

/** minors of one major: phrases of `bars` bars from the start along the bar lines, around the kept (pinned) minors */
export function makeMinors(m: { from: number; to: number; bars: number }, g: Grid, bars?: number, keep: Minor[] = [], pinNew = false): Minor[] {
  const per = bars && bars > 0 ? bars : m.bars >= 16 - 1e-3 ? 8 : 4;
  const kept = keep.filter((x) => x.from >= m.from - EPS && x.to <= m.to + EPS).sort((a, b) => a.from - b.from);
  const free: [number, number][] = []; let at = m.from;
  for (const k of kept) { if (k.from > at + EPS) free.push([at, k.from]); at = Math.max(at, k.to); }
  if (at < m.to - EPS) free.push([at, m.to]);
  const out: Minor[] = kept.map((k) => ({ ...k }));
  for (const [a, z] of free) {
    const L = linesFrom(g, a, z), pts: number[] = [];
    // a pickup shorter than 0.9 bar at the start belongs to the first phrase
    const lead = L.length > 1 && barsBetween(g, L[0], L[1]) < 0.9 ? 1 : 0;
    pts.push(L[0]);
    for (let i = lead + per; i < L.length; i += per) pts.push(L[i]);
    pts.push(z);
    // a remainder shorter than half a phrase joins the phrase before it
    if (pts.length > 2 && barsBetween(g, pts[pts.length - 2], z) < per / 2 - 1e-3) pts.splice(pts.length - 2, 1);
    for (let i = 0; i + 1 < pts.length; i++) {
      const gc = gridConf(g, pts[i], pts[i + 1]);
      out.push({ id: '', major: '', from: r3(pts[i]), to: r3(pts[i + 1]), bars: barsBetween(g, pts[i], pts[i + 1]), conf: r2(gc.conf), pinned: pinNew });
    }
  }
  return out.sort((a, b) => a.from - b.from);
}

/** ids by position: majors M1.., minors <major>.1.. (minors belong to the major containing them) */
export function renumber(f: SectionsFile): SectionsFile {
  f.majors.sort((a, b) => a.from - b.from);
  f.majors.forEach((m, i) => { m.id = `M${i + 1}`; });
  f.minors.sort((a, b) => a.from - b.from);
  const cnt = new Map<string, number>();
  for (const x of f.minors) {
    const m = f.majors.find((M) => x.from >= M.from - EPS && x.from < M.to - EPS) ?? f.majors[f.majors.length - 1];
    const k = (cnt.get(m.id) ?? 0) + 1; cnt.set(m.id, k);
    x.major = m.id; x.id = `${m.id}.${k}`;
  }
  return f;
}

/** the suggestion. `prev` (the file as it is) gives the pinned majors / minors, which stay as they are. */
export function suggest(inp: SuggestInput, prev: SectionsFile | null, o: SuggestOptions = {}): { file: SectionsFile; warnings: string[] } {
  const g = inp.grid, minBars = o.minBars ?? 16, maxBars = o.maxBars ?? 64, warnings: string[] = [];
  if (o.minorBars != null && !(Number.isInteger(o.minorBars) && o.minorBars >= 1 && o.minorBars <= 64)) fail(`--minor-bars 는 1~64 정수입니다: ${o.minorBars}`, '보통 4 또는 8');
  if (!(minBars >= 1 && maxBars >= 2 * minBars)) fail(`대구간 길이 범위가 맞지 않습니다: 최소 ${minBars} · 최대 ${maxBars}마디`, '최대는 최소의 2배 이상');
  const mult = inp.multiple && inp.multiple.value !== 1 && inp.multiple.conf !== 'high'
    ? `곡 박 배수 ×${inp.multiple.value} 불확실(마디 = 레벨 박 ${r2(beatsPerBarOf(g))}로 봄)` : null;
  let pins: Major[] = [];
  if (prev) {
    pins = prev.majors.filter((m) => m.pinned).map((m) => ({ ...m, from: Math.max(0, m.from), to: Math.min(g.end, m.to) })).filter((m) => m.to > m.from + EPS);
    const lost = prev.majors.filter((m) => m.pinned && !pins.some((p) => p.id === m.id));
    for (const m of lost) warnings.push(`고정 구간 ${m.id} 가 레벨 범위(0–${g.end}) 밖이라 뺐습니다`);
    pins.sort((a, b) => a.from - b.from);
    for (let i = 1; i < pins.length; i++) if (pins[i].from < pins[i - 1].to - EPS) fail(`고정 구간 ${pins[i - 1].id}·${pins[i].id} 가 겹칩니다`, `vfx sections <레벨> unpin ${pins[i].id} 로 하나를 풀고 다시 suggest 하세요.`);
  }
  let draft = splitLong(mergeShort(draftPieces(inp, g), g, minBars), g, maxBars);
  if (pins.length) draft = aroundPinned(draft, pins, g, minBars);
  const majors = draft.map((p) => finishMajor(p, g, mult, inp.multiple?.conf === 'low'));
  // minors: pinned majors keep theirs when they still cover the major; pinned minors elsewhere are kept where they fit
  const prevMinors = prev?.minors ?? [];
  const minors: Minor[] = [];
  for (const m of majors) {
    const inside = prevMinors.filter((x) => x.from >= m.from - EPS && x.to <= m.to + EPS);
    if (m.pinned) {
      const own = prev!.minors.filter((x) => { const pm = prev!.majors.find((P) => P.id === x.major); return pm && pm.pinned && Math.abs(pm.from - m.from) < EPS && Math.abs(pm.to - m.to) < EPS; });
      if (own.length && coversExactly(own, m.from, m.to)) { minors.push(...own.map((x) => ({ ...x }))); continue; }
    }
    minors.push(...makeMinors(m, g, o.minorBars, inside.filter((x) => x.pinned)));
  }
  const dropped = prevMinors.filter((x) => x.pinned && !minors.some((y) => y.pinned && Math.abs(y.from - x.from) < EPS && Math.abs(y.to - x.to) < EPS));
  for (const x of dropped) warnings.push(`고정 소구간 ${x.id}(${x.from}–${x.to})는 새 대구간 경계에 걸려 다시 나눴습니다`);
  const file: SectionsFile = {
    version: 1, level: inp.level, beatsPerBar: beatsPerBarOf(g), source: inp.source ?? {},
    majors, minors, log: [...(prev?.log ?? []), { op: 'suggest', args: { ...(o.minorBars ? { minorBars: o.minorBars } : {}), ...(o.minBars ? { minBars: o.minBars } : {}), ...(o.maxBars ? { maxBars: o.maxBars } : {}), kept: pins.map((p) => p.id) }, by: 'suggest' }],
    grid: g,
  };
  renumber(file);
  const bad = checkSections(file, g.end);
  if (bad.length) fail(`구간 제안 결과가 검사에 걸렸습니다(내부 오류): ${bad.slice(0, 3).join('; ')}`);
  return { file, warnings };
}
function coversExactly(xs: { from: number; to: number }[], a: number, b: number) {
  const s = [...xs].sort((p, q) => p.from - q.from);
  if (!s.length || Math.abs(s[0].from - a) > 1e-3 || Math.abs(s[s.length - 1].to - b) > 1e-3) return false;
  for (let i = 1; i < s.length; i++) if (Math.abs(s[i].from - s[i - 1].to) > 1e-3) return false;
  return s.every((x) => x.to > x.from);
}

// ------------------------------------------------------------------ check

/** problems: gaps, overlaps, ranges, ids, kinds. Empty = ok. */
export function checkSections(f: SectionsFile, end?: number): string[] {
  const P: string[] = [];
  if (!f || f.version !== 1) return ['version 이 1 이 아님'];
  if (!Array.isArray(f.majors) || !f.majors.length) return ['majors 가 비었음'];
  if (!Array.isArray(f.minors)) P.push('minors 가 배열이 아님');
  if (!Array.isArray(f.log)) P.push('log 가 배열이 아님');
  const M = [...f.majors].sort((a, b) => a.from - b.from);
  const ids = new Set<string>();
  for (const m of M) {
    if (ids.has(m.id)) P.push(`대구간 id 중복: ${m.id}`); ids.add(m.id);
    if (!(SECTION_KINDS as readonly string[]).includes(m.kind)) P.push(`${m.id}: kind "${m.kind}" 는 ${SECTION_KINDS.join('|')} 가 아님`);
    if (!(typeof m.from === 'number' && typeof m.to === 'number' && m.to > m.from)) P.push(`${m.id}: from(${m.from}) < to(${m.to}) 가 아님`);
  }
  if (Math.abs(M[0].from) > 1e-3) P.push(`첫 대구간 ${M[0].id} 가 박 0 에서 시작하지 않음(${M[0].from})`);
  if (end != null && Math.abs(M[M.length - 1].to - end) > 1e-3) P.push(`마지막 대구간 ${M[M.length - 1].id} 가 레벨 끝 ${end} 에서 끝나지 않음(${M[M.length - 1].to})`);
  for (let i = 1; i < M.length; i++) {
    const d = M[i].from - M[i - 1].to;
    if (d > 1e-3) P.push(`빈틈: ${M[i - 1].id}(…${M[i - 1].to}) 와 ${M[i].id}(${M[i].from}…)`);
    if (d < -1e-3) P.push(`겹침: ${M[i - 1].id}(…${M[i - 1].to}) 와 ${M[i].id}(${M[i].from}…)`);
  }
  if (Array.isArray(f.minors)) {
    const mid = new Set<string>();
    for (const x of f.minors) { if (mid.has(x.id)) P.push(`소구간 id 중복: ${x.id}`); mid.add(x.id); if (!ids.has(x.major)) P.push(`소구간 ${x.id}: 대구간 ${x.major} 가 없음`); }
    for (const m of M) {
      const xs = f.minors.filter((x) => x.major === m.id);
      if (!xs.length) { P.push(`${m.id}: 소구간이 없음`); continue; }
      if (!coversExactly(xs, m.from, m.to)) P.push(`${m.id}: 소구간이 ${m.from}–${m.to} 를 빈틈·겹침 없이 덮지 않음 (${xs.map((x) => `${x.from}–${x.to}`).join(', ')})`);
    }
  }
  return P;
}

// ------------------------------------------------------------------ edits (by: user)

export type EditResult = { file: SectionsFile; warnings: string[]; changed: string[] };
const clone = (f: SectionsFile): SectionsFile => JSON.parse(JSON.stringify(f));
function gridOf(f: SectionsFile, end: number): Grid { return f.grid ?? buildGrid({ end }); }
function findMajor(f: SectionsFile, id: string) { return f.majors.find((m) => m.id.toLowerCase() === String(id).toLowerCase()) ?? null; }
function findMinor(f: SectionsFile, id: string) { return f.minors.find((m) => m.id.toLowerCase() === String(id).toLowerCase()) ?? null; }
const idsHint = (f: SectionsFile) => `대구간: ${f.majors.map((m) => m.id).join(' ')} (vfx sections <레벨> show)`;
function finishEdit(f: SectionsFile, g: Grid, op: string, args: Record<string, any>, warnings: string[], changed: string[]): EditResult {
  for (const m of f.majors) m.bars = barsBetween(g, m.from, m.to);
  for (const x of f.minors) x.bars = barsBetween(g, x.from, x.to);
  f.log.push({ op, args, by: 'user' });
  renumber(f);
  const bad = checkSections(f, g.end);
  if (bad.length) fail(`편집 결과가 검사에 걸렸습니다: ${bad.slice(0, 3).join('; ')}`, '값을 확인하세요(구간은 0..레벨 끝을 빈틈·겹침 없이 덮어야 함).');
  return { file: f, warnings, changed };
}
/** minors of a major whose range changed: pinned minors that still fit stay, the rest are made again */
function remakeMinors(f: SectionsFile, g: Grid, m: Major, oldMinors: Minor[]) {
  const keep = oldMinors.filter((x) => x.pinned && x.from >= m.from - EPS && x.to <= m.to + EPS);
  f.minors.push(...makeMinors(m, g, undefined, keep));
}
function num(v: any, what: string): number {
  const x = Number(v);
  if (v == null || v === '' || !isFinite(x)) fail(`${what} 가 숫자가 아닙니다: ${v}`, `예: --${what} 64`);
  return x;
}

/** place a major on [from, to): others are trimmed / removed / split, gaps it leaves are taken by the neighbour */
function placeMajor(f: SectionsFile, g: Grid, target: Major, warnings: string[]) {
  const oldMinors = f.minors; f.minors = [];
  const others = f.majors.filter((m) => m !== target), next: Major[] = [], touched = new Set<Major>([target]);
  for (const m of others) {
    if (m.to <= target.from + EPS || m.from >= target.to - EPS) { next.push(m); continue; }
    if (m.pinned) warnings.push(`고정 구간 ${m.id}(${m.from}–${m.to})도 바뀝니다`);
    if (m.from >= target.from - EPS && m.to <= target.to + EPS) { warnings.push(`${m.id}(${KIND_KO[m.kind]} ${m.from}–${m.to})는 덮여서 없어졌습니다`); continue; }
    if (m.from < target.from && m.to > target.to) {
      const right: Major = { ...m, from: target.to, note: m.note };
      m.to = target.from; next.push(m, right); touched.add(m); touched.add(right); continue;
    }
    if (m.from < target.from) m.to = target.from; else m.from = target.to;
    next.push(m); touched.add(m);
  }
  next.push(target); next.sort((a, b) => a.from - b.from);
  // gaps: the neighbour that is not the target takes it; at the edges a new section
  const filled: Major[] = [];
  for (let i = 0; i < next.length; i++) {
    const m = next[i], prev = filled[filled.length - 1];
    if (!prev && m.from > EPS) {
      if (m !== target) { m.from = 0; touched.add(m); }
      else { const n: Major = { id: '', kind: 'other', name: '', from: 0, to: m.from, bars: 0, conf: 0.3, lowConf: true, pinned: false, note: '사람 구간 앞 남은 범위' }; filled.push(n); touched.add(n); }
    } else if (prev && m.from > prev.to + EPS) {
      if (prev !== target) { prev.to = m.from; touched.add(prev); } else { m.from = prev.to; touched.add(m); }
    }
    filled.push(m);
  }
  const last = filled[filled.length - 1];
  if (last.to < g.end - EPS) {
    if (last !== target) { last.to = g.end; touched.add(last); }
    else { const n: Major = { id: '', kind: 'other', name: '', from: last.to, to: g.end, bars: 0, conf: 0.3, lowConf: true, pinned: false, note: '사람 구간 뒤 남은 범위' }; filled.push(n); touched.add(n); }
  }
  f.majors = filled;
  // minors: untouched majors keep theirs (by range), touched ones are made again
  for (const m of filled) {
    const own = oldMinors.filter((x) => x.from >= m.from - EPS && x.to <= m.to + EPS);
    if (!touched.has(m) && coversExactly(own, m.from, m.to)) f.minors.push(...own);
    else { remakeMinors(f, g, m, oldMinors); }
  }
}

/** vfx sections set <id|new> [--kind] [--from] [--to] [--name] [--note] */
export function setSection(f0: SectionsFile, id: string, p: { kind?: string; from?: any; to?: any; name?: string; note?: string }, end: number): EditResult {
  const f = clone(f0), g = gridOf(f, end), warnings: string[] = [], args: Record<string, any> = { id };
  const kind = p.kind != null ? normKind(p.kind) ?? fail(`kind "${p.kind}" 를 모릅니다`, `${SECTION_KINDS.join('|')} (한글 ${Object.values(KIND_KO).join('·')} 도 됨)`) : undefined;
  if (kind) args.kind = kind; if (p.name != null) args.name = p.name; if (p.note != null) args.note = p.note;
  const from = p.from != null ? num(p.from, 'from') : undefined, to = p.to != null ? num(p.to, 'to') : undefined;
  if (from != null) args.from = from; if (to != null) args.to = to;
  if (String(id).toLowerCase() === 'new') {
    if (from == null || to == null) fail('새 대구간에는 --from 과 --to 가 필요합니다', '예: vfx sections <레벨> set new --kind drop --from 128 --to 192');
    if (!(from! >= -EPS && to! <= end + EPS && to! > from!)) fail(`범위가 0–${end} 안의 from < to 가 아닙니다: ${from}–${to}`);
    const m: Major = { id: '', kind: kind ?? 'other', name: p.name ?? '', from: r3(Math.max(0, from!)), to: r3(Math.min(end, to!)), bars: 0, conf: 1, lowConf: false, pinned: true, note: p.note ?? '' };
    f.majors.push(m);
    placeMajor(f, g, m, warnings);
    return finishEdit(f, g, 'set', args, warnings, ['new']);
  }
  const M = findMajor(f, id);
  if (M) {
    if (kind) M.kind = kind; if (p.name != null) M.name = p.name; if (p.note != null) M.note = p.note;
    M.pinned = true;
    if (from != null || to != null) {
      const a = from ?? M.from, z = to ?? M.to;
      if (!(a >= -EPS && z <= end + EPS && z > a)) fail(`범위가 0–${end} 안의 from < to 가 아닙니다: ${a}–${z}`);
      M.from = r3(Math.max(0, a)); M.to = r3(Math.min(end, z)); M.lowConf = false;
      placeMajor(f, g, M, warnings);
    }
    return finishEdit(f, g, 'set', args, warnings, [M.id]);
  }
  const X = findMinor(f, id);
  if (!X) return fail(`구간 ${id} 가 없습니다`, idsHint(f));
  if (kind || p.name != null) fail('소구간에는 --kind·--name 이 없습니다', '대구간 id(M2)에 주거나, 소구간은 --from·--to 만 바꿉니다.');
  if (from == null && to == null) fail('소구간은 --from 또는 --to 를 바꿉니다');
  const maj = f.majors.find((m) => m.id === X.major)!;
  const a = from ?? X.from, z = to ?? X.to;
  if (!(a >= maj.from - EPS && z <= maj.to + EPS && z > a)) fail(`소구간 범위는 대구간 ${maj.id}(${maj.from}–${maj.to}) 안의 from < to 여야 합니다: ${a}–${z}`, '대구간을 넘으면 대구간을 먼저 set 하세요.');
  const sibs = f.minors.filter((x) => x.major === maj.id && x !== X);
  X.from = r3(a); X.to = r3(z); X.pinned = true;
  const rest: Minor[] = [];
  for (const s of sibs) {
    if (s.to <= X.from + EPS || s.from >= X.to - EPS) { rest.push(s); continue; }
    if (s.from >= X.from - EPS && s.to <= X.to + EPS) { warnings.push(`소구간 ${s.id} 는 덮여서 없어졌습니다`); continue; }
    if (s.from < X.from && s.to > X.to) { rest.push({ ...s, to: X.from }, { ...s, from: X.to }); continue; }
    if (s.from < X.from) s.to = X.from; else s.from = X.to;
    rest.push(s);
  }
  const all = [...rest, X].sort((p2, q) => p2.from - q.from);
  // gaps go to the neighbour that is not X
  for (let i = 0; i < all.length; i++) {
    const c = all[i], pv = all[i - 1];
    if (!pv && c.from > maj.from + EPS) { if (c !== X) c.from = maj.from; else all.splice(0, 0, { id: '', major: maj.id, from: maj.from, to: c.from, bars: 0, conf: c.conf, pinned: false }); }
    else if (pv && c.from > pv.to + EPS) { if (pv !== X) pv.to = c.from; else c.from = pv.to; }
  }
  const lst = all[all.length - 1];
  if (lst.to < maj.to - EPS) { if (lst !== X) lst.to = maj.to; else all.push({ id: '', major: maj.id, from: lst.to, to: maj.to, bars: 0, conf: lst.conf, pinned: false }); }
  f.minors = [...f.minors.filter((x) => x.major !== maj.id), ...all];
  return finishEdit(f, g, 'set', args, warnings, [X.id]);
}

/** vfx sections split <박>: cut the major containing the beat (snapped to the nearest bar line unless exact) */
export function splitAt(f0: SectionsFile, beat: any, end: number, o: { exact?: boolean } = {}): EditResult & { beat: number; snappedFrom?: number } {
  const f = clone(f0), g = gridOf(f, end), warnings: string[] = [];
  const b0 = num(beat, 'beat'), b = o.exact ? r3(b0) : snapBeat(g, b0);
  if (!o.exact && Math.abs(b - b0) > 1e-3) warnings.push(`박 ${r3(b0)} → 가장 가까운 마디선 ${b} 에서 나눔 (그대로는 --exact)`);
  const M = f.majors.find((m) => b > m.from + EPS && b < m.to - EPS);
  if (!M) return fail(`박 ${b} 는 대구간 경계이거나 범위(0–${end}) 밖입니다`, f.majors.some((m) => Math.abs(m.from - b) < EPS) ? '이미 그 박에서 나뉘어 있습니다 (show 로 확인)' : '0 과 레벨 끝 사이의 박을 주세요.');
  const right: Major = { ...M, from: b, name: M.name, note: M.note };
  M.to = b; M.pinned = true; right.pinned = true;
  const old = f.minors.filter((x) => x.major === M.id);
  f.minors = f.minors.filter((x) => x.major !== M.id);
  // pinned minors across the cut are cut too
  const keep: Minor[] = [];
  for (const x of old) if (x.pinned) { if (x.to <= b + EPS || x.from >= b - EPS) keep.push(x); else keep.push({ ...x, to: b }, { ...x, from: b }); }
  f.majors.push(right);
  for (const m of [M, right]) { m.bars = barsBetween(g, m.from, m.to); f.minors.push(...makeMinors(m, g, undefined, keep)); }
  const r = finishEdit(f, g, 'split', { beat: b0, at: b, ...(o.exact ? { exact: true } : {}) }, warnings, []);
  r.changed = f.majors.filter((m) => Math.abs(m.to - b) < EPS || Math.abs(m.from - b) < EPS).map((m) => m.id);
  return { ...r, beat: b, ...(Math.abs(b - b0) > 1e-3 ? { snappedFrom: r3(b0) } : {}) };
}

/** vfx sections minor <대구간id> --bars N: phrases of N bars for that major (pinned: a person chose them) */
export function setMinorBars(f0: SectionsFile, id: string, bars: any, end: number): EditResult {
  const f = clone(f0), g = gridOf(f, end);
  const n = num(bars, 'bars');
  if (!(Number.isInteger(n) && n >= 1 && n <= 64)) fail(`--bars 는 1~64 정수입니다: ${bars}`, '보통 4 또는 8');
  const M = findMajor(f, id) ?? fail(`대구간 ${id} 가 없습니다`, idsHint(f));
  f.minors = [...f.minors.filter((x) => x.major !== M.id), ...makeMinors(M, g, n, [], true)];
  return finishEdit(f, g, 'minor', { id: M.id, bars: n }, [], [M.id]);
}

/** vfx sections unpin <id|all> */
export function unpin(f0: SectionsFile, id: string, end: number): EditResult {
  const f = clone(f0), g = gridOf(f, end), changed: string[] = [];
  if (String(id).toLowerCase() === 'all') {
    for (const x of [...f.majors, ...f.minors]) if (x.pinned) { x.pinned = false; changed.push(x.id); }
  } else {
    const x = findMajor(f, id) ?? findMinor(f, id) ?? fail(`구간 ${id} 가 없습니다`, idsHint(f));
    x.pinned = false; changed.push(x.id);
  }
  return finishEdit(f, g, 'unpin', { id }, changed.length ? [] : ['고정된 구간이 없습니다'], changed);
}

/** vfx sections rm <id>: a major joins the one before it (the first: the one after); a minor likewise inside its major */
export function removeSection(f0: SectionsFile, id: string, end: number): EditResult {
  const f = clone(f0), g = gridOf(f, end), warnings: string[] = [];
  const M = findMajor(f, id);
  if (M) {
    if (f.majors.length < 2) fail('대구간이 하나뿐이라 지울 수 없습니다', 'set 으로 바꾸거나 split 으로 나누세요.');
    const i = f.majors.indexOf(M), into = f.majors[i - 1] ?? f.majors[i + 1];
    if (into.pinned) warnings.push(`고정 구간 ${into.id} 의 범위가 넓어집니다`);
    if (into === f.majors[i - 1]) into.to = M.to; else into.from = M.from;
    const old = f.minors.filter((x) => x.major === M.id || x.major === into.id);
    f.minors = f.minors.filter((x) => x.major !== M.id && x.major !== into.id);
    f.majors.splice(i, 1);
    into.bars = barsBetween(g, into.from, into.to);
    remakeMinors(f, g, into, old);
    return finishEdit(f, g, 'rm', { id: M.id, into: into.id }, warnings, [into.id]);
  }
  const X = findMinor(f, id) ?? fail(`구간 ${id} 가 없습니다`, idsHint(f));
  const sibs = f.minors.filter((x) => x.major === X.major).sort((a, b) => a.from - b.from);
  if (sibs.length < 2) fail(`소구간 ${X.id} 가 ${X.major} 의 유일한 소구간이라 지울 수 없습니다`, `vfx sections <레벨> minor ${X.major} --bars N 으로 다시 나누세요.`);
  const k = sibs.indexOf(X), into = sibs[k - 1] ?? sibs[k + 1];
  if (into === sibs[k - 1]) into.to = X.to; else into.from = X.from;
  f.minors = f.minors.filter((x) => x !== X);
  return finishEdit(f, g, 'rm', { id: X.id, into: into.id }, warnings, [into.id]);
}

/** shape check of a file read from disk (before any edit) */
export function parseSectionsFile(j: any): SectionsFile {
  if (!j || typeof j !== 'object') fail('구간 파일이 JSON 객체가 아닙니다');
  if (j.version !== 1) fail(`구간 파일 version 이 1 이 아닙니다: ${j.version}`);
  if (!Array.isArray(j.majors) || !Array.isArray(j.minors)) fail('구간 파일에 majors·minors 배열이 없습니다', 'vfx sections <레벨> suggest --write 로 다시 만드세요.');
  for (const m of j.majors) {
    if (typeof m.id !== 'string' || typeof m.from !== 'number' || typeof m.to !== 'number') fail(`대구간 형식이 맞지 않습니다: ${JSON.stringify(m).slice(0, 120)}`);
    m.kind = normKind(m.kind) ?? m.kind; m.name ??= ''; m.note ??= ''; m.pinned = !!m.pinned; m.lowConf = !!m.lowConf; m.conf ??= 0.5;
  }
  for (const x of j.minors) {
    if (typeof x.id !== 'string' || typeof x.from !== 'number' || typeof x.to !== 'number') fail(`소구간 형식이 맞지 않습니다: ${JSON.stringify(x).slice(0, 120)}`);
    x.pinned = !!x.pinned; x.conf ??= 0.5;
  }
  j.log ??= []; j.source ??= {};
  return j as SectionsFile;
}
