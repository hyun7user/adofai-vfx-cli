// `vfx chart_profile`: what the chart (the tiles) does, window by window, on the same beat axis as `vfx audio`
// (beat 0 = floor 1 hit, beats at the level's base BPM; src/core/timing.ts). Reads only — no DOM, no file access.
//   hits      a key press per floor 1..n-1, except the floor right after a midspin (999): the planet passes it at the
//             same instant (timing.ts gives the midspin zero travel), so it is not a press of its own
//   density   a window's presses per song second, measured over the time those presses took: from the press before the
//             window's first press (or the first press itself at the chart start) to its last press. The totals use
//             the same rule over the whole range, so the numbers compare and do not depend on where a window is cut.
//             Editor seconds; pitch is not applied (like vfx audio)
//   streak    (연타) a run of presses whose gaps are all <= fastMs, at least minRun steps; a dup (gap <= dupMs) continues
//             the run but is not a step of its own (a chord of near-simultaneous presses counts once), hits = steps
//   dup       (동타) a gap <= dupMs between two presses (same instant / almost; a full 360° turn is never one)
//   midspin   floors with angle 999; twirl = Twirl events (each one reverses the rotation, as timing.ts counts them)
//   speed     floors whose SetSpeed changes the tile BPM (from -> to, Bpm or Multiplier)
//   turns     the path's direction change at a floor (exit angle minus the previous exit angle, -180..180; midspin
//             reversals left out); bends = |turn| >= 90, sharp = |turn| >= sharpTurn
//   bbox      tile centres (placed positions with PositionTrack / ScaleRadius, src/core/track.ts) from the window's first
//             press to its last press (midspin floors between them included)
//   camera    for every press, the tile to press is checked against the camera view at the previous press (when the
//             player heads for it) and at its own hit, with the camera from LevelState (src/core/state.ts, the code
//             the web preview and `vfx state_at` use: relativeTo, Player follow, eases, zoom, rotation) and the tile's
//             MoveTrack / AnimateTrack displacement. View = 16:9, VIEW(zoom) tiles tall. Not counted: ShakeScreen,
//             decorations covering tiles, tile opacity, the game's own aspect ratio when it is not 16:9.
// --json (compactProfile): the windows as one cols/rows table, the per-item events lists only with --events.
// Windows and events are matched on unrounded beats (only the output is rounded). Events on floor 0 (before beat 0)
// belong to the first window unless a --beats range is given. Floors whose time cannot be computed (SetSpeed 0 or not
// a number) and everything after them are left out with a warning; events on floors outside the level are ignored
// (like timing.ts).
import { secToBeat, beatToSec, timeToFloor } from './timing.ts';
import type { FloorTimes } from './timing.ts';
import { LevelState, VIEW } from './state.ts';
import type { AudioReport } from './audio.ts';

export type ProfileOptions = {
  /** window length in beats (default 16) */
  step?: number;
  /** beat range [from, to) (default: the whole chart) */
  from?: number; to?: number;
  /** windows = the audio report's sections instead of fixed steps (presses outside the song get windows of their own) */
  bySections?: boolean;
  /** streak gap limit in ms (default 100) and minimum presses (default 4) */
  fastMs?: number; minRun?: number;
  /** dup gap limit in ms (default 25) */
  dupMs?: number;
  /** sharp turn limit in degrees (default 135) */
  sharpTurn?: number;
  /** a tile closer than this (tiles) to the screen edge counts as "edge" (default 0.5) */
  edge?: number;
  /** skip the camera check (faster) */
  noCamera?: boolean;
};

type Hit = { f: number; t: number; beat: number };
export type Streak = { beat: number; endBeat: number; sec: number; tile: number; endTile: number; hits: number; minGapMs: number; meanGapMs: number };
export type Dup = { beat: number; sec: number; tile: number; gapMs: number };
export type Mark = { beat: number; sec: number; tile: number };
export type Speed = Mark & { from: number; to: number; ratio: number; kind: string };
export type Turn = Mark & { turn: number };
export type Off = Mark & { margin: number; at: 'before' | 'hit'; zoom: number };
export type Window = {
  n: number; from: number; to: number; fromSec: number; toSec: number; tile: number; tiles: [number, number] | null;
  hits: number; density: number; minGapMs: number | null; streaks: number; longestRun: number; dups: number; midspins: number; twirls: number;
  speed: { beat: number; from: number; to: number }[]; bends: number; sharp: number; meanTurn: number;
  heading: number | null; arrow: string; travel: number;
  bbox: { x: [number, number]; y: [number, number]; w: number; h: number } | null;
  camera: { off: number; edge: number; minMargin: number | null; zoom: [number, number] | null } | null;
  /** --by section: 'before' / 'after' = presses before the song starts / after it ends (no section there) */
  outside?: 'before' | 'after';
  section?: string | null; sectionStart?: string | null;
  audio?: { lufs: number | null; onsetsPerBeat: number | null; onsetsPerSec: number | null } | null;
};
export type ChartProfile = {
  level: { bpm: number; pitch: number; offsetMs: number; tiles: number; hits: number; firstBeat: number; lastBeat: number; seconds: number };
  options: { step: number | null; by: 'step' | 'section'; from: number | null; to: number | null; fastMs: number; minRun: number; dupMs: number; sharpTurn: number; edge: number };
  totals: { hits: number; density: number; maxDensity: number; streaks: number; longestRun: number; dups: number; midspins: number; twirls: number; speedChanges: number; bends: number; sharp: number;
    bbox: { x: [number, number]; y: [number, number]; w: number; h: number } | null; offscreen: number | null; edge: number | null };
  windows: Window[];
  events: { streaks: Streak[]; dups: Dup[]; midspins: Mark[]; twirls: Mark[]; speed: Speed[]; sharpTurns: Turn[]; offscreen: Off[]; edge: Off[] };
  camera: { checked: boolean; basis: string; view: string };
  warnings: string[];
};

const r1 = (x: number) => Math.round(x * 10) / 10, r2 = (x: number) => Math.round(x * 100) / 100, r3 = (x: number) => Math.round(x * 1000) / 1000;
const wrap = (d: number) => { let x = ((d % 360) + 360) % 360; if (x > 180) x -= 360; return x; };
const ARROWS = ['→', '↗', '↑', '↖', '←', '↙', '↓', '↘'];
export const arrowOf = (deg: number | null) => (deg == null ? '·' : ARROWS[((Math.round(deg / 45) % 8) + 8) % 8]);
/** floors that are a key press of their own: 1..nOk-1 except the floor right after a midspin (999), which the planet
 *  passes at the same instant. Shared by chart_profile and the beat map (src/core/beatmap.ts). Hit times come from
 *  timing.ts floorTimes, which matches the game's entryTime (a real level with 2918 presses: all within 0.001 ms; SetSpeed, Twirl,
 *  Pause, midspins). Not modelled there: Hold, MultiPlanet, FreeRoam. */
export function pressFloors(A: number[], nOk: number): number[] {
  const out: number[] = [];
  for (let k = 1; k < nOk; k++) if (!(A[k - 1] === 999)) out.push(k);
  return out;
}
/** floors with a usable time: up to the first one that is not finite (SetSpeed 0 / not a number) */
export function usableFloors(ft: FloorTimes): number {
  for (let k = 0; k < ft.n; k++) if (!isFinite(ft.t[k])) return k;
  return ft.n;
}
/** at most this many windows (a tiny --step over a long range) */
export const MAX_WINDOWS = 20000;

/** the chart profile of a level. `doc` needs angleData, settings, actions (and decorations for the camera state);
 *  `audio` (optional) is analyzeLevel()'s report with step 1, for the per-window music columns and --by section */
export function chartProfile(doc: any, ft: FloorTimes, opt: ProfileOptions = {}, audio: AudioReport | null = null): ChartProfile {
  const A: number[] = doc.angleData || [], n = ft.n;
  const fastMs = opt.fastMs ?? 100, minRun = Math.max(2, opt.minRun ?? 4), dupMs = opt.dupMs ?? 25, sharpTurn = opt.sharpTurn ?? 135, edgeM = opt.edge ?? 0.5;
  const warnings: string[] = [];
  const beatOf = (t: number) => secToBeat(ft, t), tileAt = (t: number) => timeToFloor(ft, t)[0];
  // the raw (unrounded) beat of every reported item: windows and the range are matched on it, the output is rounded
  const RAW = new WeakMap<object, number>();
  const raw = (x: object) => RAW.get(x)!;
  const keep = <X extends object>(x: X, b: number): X => { RAW.set(x, b); return x; };

  // ---------- floors with a usable time: up to the first one that is not finite (SetSpeed 0 / not a number)
  const nOk = usableFloors(ft);
  if (nOk < n) warnings.push(`타일 ${nOk}부터 시간을 계산할 수 없습니다(SetSpeed의 BPM·배수가 0이거나 숫자가 아님). 타일 ${nOk}~${n - 1}은 빼고 봤습니다.`);
  let back = 0; for (let k = 2; k < nOk; k++) if (ft.t[k] < ft.t[k - 1] - 1e-9) back++;
  if (back) warnings.push(`시간이 거꾸로 가는 타일이 ${back}곳 있습니다(음수 BPM?). 그 간격은 동타로 셉니다.`);
  const okFloor = (f: number) => f >= 0 && f < nOk;
  const mark = (f: number): Mark => keep({ beat: r3(beatOf(ft.t[f])), sec: r3(ft.t[f]), tile: f }, beatOf(ft.t[f]));

  // ---------- presses
  const hits: Hit[] = pressFloors(A, nOk).map((k) => ({ f: k, t: ft.t[k], beat: beatOf(ft.t[k]) }));
  const gapMs = (i: number) => (hits[i].t - hits[i - 1].t) * 1000;

  // ---------- streaks, dups (gaps are finite here: only floors with a usable time are presses)
  const streaks: Streak[] = [], dups: Dup[] = [];
  for (let i = 1; i < hits.length; i++) {
    const g = gapMs(i);
    if (g <= dupMs + 1e-9) dups.push(keep({ beat: r3(hits[i].beat), sec: r3(hits[i].t), tile: hits[i].f, gapMs: r1(g) }, hits[i].beat));
  }
  for (let i = 1; i < hits.length;) {
    if (!(gapMs(i) <= fastMs + 1e-9)) { i++; continue; }
    let j = i, mn = Infinity, sum = 0, cnt = 1;
    while (j < hits.length && gapMs(j) <= fastMs + 1e-9) { const g = gapMs(j); if (g > dupMs + 1e-9) { mn = Math.min(mn, g); sum += g; cnt++; } j++; }
    // presses i-1 .. j-1; cnt = steps (dups merged)
    if (cnt >= minRun) {
      const a = hits[i - 1], b = hits[j - 1];
      streaks.push(keep({ beat: r3(a.beat), endBeat: r3(b.beat), sec: r3(a.t), tile: a.f, endTile: b.f, hits: cnt, minGapMs: r1(mn), meanGapMs: r1(sum / (cnt - 1)) }, a.beat));
    }
    i = Math.max(j, i + 1);   // always moves on
  }
  if (dupMs >= fastMs) warnings.push(`동타 기준(${dupMs}ms)이 연타 기준(${fastMs}ms) 이상이라 연타는 잡히지 않습니다.`);

  // ---------- midspins, twirls, speed (events on floors outside the level are ignored, like timing.ts)
  const midspins: Mark[] = [];
  for (let k = 0; k < Math.min(A.length, nOk); k++) if (A[k] === 999) midspins.push(mark(k));
  const twirls: Mark[] = [], speedFloors = new Map<number, any[]>();
  let outside = 0;
  for (const it of doc.actions || []) {
    const a = it.obj ?? it;
    if (a.eventType !== 'Twirl' && a.eventType !== 'SetSpeed') continue;
    const f = a.floor | 0;
    if (f < 0 || f >= n) { outside++; continue; }
    if (!okFloor(f)) continue;
    if (a.eventType === 'Twirl') twirls.push(mark(f));
    else { if (!speedFloors.has(f)) speedFloors.set(f, []); speedFloors.get(f)!.push(a); }
  }
  if (outside) warnings.push(`레벨 타일 범위(0~${n - 1}) 밖의 Twirl·SetSpeed ${outside}개는 게임처럼 무시했습니다.`);
  twirls.sort((p, q) => raw(p) - raw(q));
  const speed: Speed[] = [];
  for (const [f, list] of [...speedFloors].sort((p, q) => p[0] - q[0])) {
    const from = f > 0 ? ft.bpm[f - 1] : ft.bpm0, to = ft.bpm[f];
    if (Math.abs(to - from) < 1e-6) continue;
    const last = list[list.length - 1], m = mark(f);
    speed.push(keep({ ...m, from: r3(from), to: r3(to), ratio: r3(to / from), kind: (last.speedType || 'Bpm') === 'Multiplier' ? 'Multiplier' : 'Bpm' }, raw(m)));
  }

  // ---------- path direction and turns
  const ex = new Float64Array(A.length);
  { let entry = 180; for (let k = 0; k < A.length; k++) { ex[k] = A[k] === 999 ? entry : A[k]; entry = ex[k] + 180; } }
  const turnAt = new Map<number, number>();
  for (let k = 1; k < Math.min(A.length, nOk); k++) if (A[k] !== 999 && A[k - 1] !== 999) turnAt.set(k, wrap(ex[k] - ex[k - 1]));
  const sharpTurns: Turn[] = [];
  for (const [k, d] of turnAt) if (Math.abs(d) >= sharpTurn - 1e-9) { const m = mark(k); sharpTurns.push(keep({ ...m, turn: r1(d) }, raw(m))); }

  // ---------- camera: the tile to press against the view at the previous press and at its own hit
  const S = new LevelState({ doc, ft });
  S.rebuild();
  const pos = S.L.pos;
  const camOff = new Float64Array(hits.length).fill(NaN), camZoom = new Float64Array(hits.length).fill(NaN);
  const offscreen: Off[] = [], edgeList: Off[] = [];
  const checkCam = !opt.noCamera && hits.length > 0;
  if (checkCam) {
    const margin = (f: number, t: number): [number, number] => {
      S.advance(t);
      const [cx, cy] = S.camCenter(t), zoom = Math.max(1, S.cam.zoom.at(t)), rot = S.cam.rot.at(t) * Math.PI / 180;
      const [x, y] = S.tileAt(f, t), dx = x - cx, dy = y - cy;
      const rx = dx * Math.cos(-rot) - dy * Math.sin(-rot), ry = dx * Math.sin(-rot) + dy * Math.cos(-rot);
      const H = VIEW(zoom), W = H * 16 / 9;
      return [Math.min(W / 2 - Math.abs(rx), H / 2 - Math.abs(ry)), zoom];
    };
    for (let i = 0; i < hits.length; i++) {
      const h = hits[i], tPrev = i > 0 ? hits[i - 1].t : Math.min(h.t, ft.t[0]);
      const [m0, z0] = margin(h.f, tPrev), [m1, z1] = margin(h.f, h.t);
      const before = m0 <= m1, m = before ? m0 : m1;
      camOff[i] = m; camZoom[i] = before ? z0 : z1;
      const o: Off = keep({ beat: r3(h.beat), sec: r3(h.t), tile: h.f, margin: r2(m), at: before ? 'before' : 'hit', zoom: r1(before ? z0 : z1) }, h.beat);
      if (m < 0) offscreen.push(o); else if (m < edgeM) edgeList.push(o);
    }
  }

  // ---------- range and windows
  const firstBeat = hits.length ? hits[0].beat : 0, lastBeat = hits.length ? hits[hits.length - 1].beat : 0;
  const from = opt.from != null && isFinite(opt.from) ? opt.from : null, to = opt.to != null && isFinite(opt.to) ? opt.to : null;
  // the chart: floor 0 .. last press; a range never reaches past it (an open or huge --beats stays finite)
  const startBeat = nOk > 0 && isFinite(ft.t[0]) ? Math.min(0, beatOf(ft.t[0])) : 0, endBeat = lastBeat + 1e-3;
  const lo = from != null ? Math.max(from, Math.floor(startBeat) - 1) : Math.min(0, Math.floor(firstBeat));
  const hi = to != null ? Math.min(to, endBeat) : endBeat;
  // where an item is counted: floor-0 events (before beat 0) go to the first window when no range was given
  const at = (b: number) => (from == null ? Math.max(b, lo) : b);
  const inW = (b: number, a: number, e: number) => b >= a - 1e-6 && b < e - 1e-6;
  const spans: { a: number; b: number; outside?: 'before' | 'after' }[] = [];
  const bySections = !!(opt.bySections && audio && audio.sections.length);
  const step = opt.step && opt.step > 0 ? opt.step : 16;
  if (bySections) {
    const secs = audio!.sections, s0 = secs[0].startBeat, s1 = secs[secs.length - 1].endBeat;
    if (Math.min(hi, s0) > lo + 1e-9) spans.push({ a: lo, b: Math.min(hi, s0), outside: 'before' });
    for (const s of secs) { const a = Math.max(lo, s.startBeat), b = Math.min(hi, s.endBeat); if (b > a + 1e-9) spans.push({ a, b }); }
    if (hi > Math.max(lo, s1) + 1e-9) spans.push({ a: Math.max(lo, s1), b: hi, outside: 'after' });
    const out = hits.filter((h) => { const b = at(h.beat); return inW(b, lo, hi) && (b < s0 - 1e-6 || b >= s1 - 1e-6); }).length;
    if (out) warnings.push(`곡 밖(곡이 시작하기 전·끝난 뒤)의 누름 ${out}개는 "곡 밖" 창에 넣었습니다.`);
  } else {
    if ((hi - lo) / step > MAX_WINDOWS) warnings.push(`창이 ${MAX_WINDOWS}개를 넘어 앞 ${MAX_WINDOWS}개만 만들었습니다(--step을 키우세요).`);
    for (let b = lo, k = 0; b < hi - 1e-9 && k < MAX_WINDOWS; k++, b = lo + k * step) spans.push({ a: b, b: Math.min(b + step, hi) });
  }
  /** presses per second over the time the presses i0..i1 took (from the press before i0, if any) */
  const rate = (i0: number, i1: number) => {
    const c = i1 - i0 + 1; if (c <= 0) return 0;
    const t0 = i0 > 0 ? hits[i0 - 1].t : hits[i0].t, cnt = i0 > 0 ? c : c - 1, dt = hits[i1].t - t0;
    return dt > 1e-9 ? cnt / dt : 0;
  };
  const shown = (b: number) => Math.min(b, lastBeat);   // a window cut at the chart end shows the last press beat as its end
  const windows: Window[] = spans.map(({ a, b, outside: os }, wi) => {
    const hs: number[] = [];
    for (let i = 0; i < hits.length; i++) if (inW(at(hits[i].beat), a, b)) hs.push(i);
    const fa = hs.length ? hits[hs[0]].f : null, fb = hs.length ? hits[hs[hs.length - 1]].f : null;
    let minGap = Infinity;
    for (const i of hs) if (i > 0 && inW(at(hits[i - 1].beat), a, b)) minGap = Math.min(minGap, gapMs(i));
    const sel = <X extends object>(xs: X[]) => xs.filter((x) => inW(at(raw(x)), a, b));
    const st = sel(streaks);
    let bends = 0, sharp = 0, tsum = 0, tn = 0;
    let bbox: Window['bbox'] = null, heading: number | null = null, travel = 0;
    if (fa != null && fb != null) {
      let x0 = Infinity, x1 = -Infinity, y0 = Infinity, y1 = -Infinity;
      for (let k = fa; k <= fb; k++) {
        const x = pos[k * 2], y = pos[k * 2 + 1];
        x0 = Math.min(x0, x); x1 = Math.max(x1, x); y0 = Math.min(y0, y); y1 = Math.max(y1, y);
        const d = turnAt.get(k);
        if (d != null) { tsum += Math.abs(d); tn++; if (Math.abs(d) >= 90 - 1e-9) bends++; if (Math.abs(d) >= sharpTurn - 1e-9) sharp++; }
      }
      bbox = { x: [r2(x0), r2(x1)], y: [r2(y0), r2(y1)], w: r2(x1 - x0), h: r2(y1 - y0) };
      // heading: from the floor the planet comes from (before the first press) to the last press
      const pf = Math.max(0, fa - 1), dx = pos[fb * 2] - pos[pf * 2], dy = pos[fb * 2 + 1] - pos[pf * 2 + 1];
      travel = Math.hypot(dx, dy);
      heading = travel >= 0.5 ? r1(((Math.atan2(dy, dx) * 180 / Math.PI) + 360) % 360) : null;
    }
    let cam: Window['camera'] = null;
    if (checkCam) {
      let off = 0, ed = 0, mm = Infinity, z0 = Infinity, z1 = -Infinity;
      for (const i of hs) { const m = camOff[i]; if (m < 0) off++; else if (m < edgeM) ed++; mm = Math.min(mm, m); z0 = Math.min(z0, camZoom[i]); z1 = Math.max(z1, camZoom[i]); }
      cam = { off, edge: ed, minMargin: hs.length ? r2(mm) : null, zoom: hs.length ? [r1(z0), r1(z1)] : null };
    }
    const bEnd = shown(b);
    const w: Window = {
      n: wi + 1, from: r3(a), to: r3(bEnd), fromSec: r3(beatToSec(ft, a)), toSec: r3(beatToSec(ft, bEnd)), tile: tileAt(beatToSec(ft, a)), tiles: fa != null ? [fa, fb!] : null,
      hits: hs.length, density: hs.length ? r2(rate(hs[0], hs[hs.length - 1])) : 0, minGapMs: isFinite(minGap) ? r1(minGap) : null,
      streaks: st.length, longestRun: st.reduce((m, s) => Math.max(m, s.hits), 0), dups: sel(dups).length,
      midspins: sel(midspins).length, twirls: sel(twirls).length,
      speed: sel(speed).map((s) => ({ beat: s.beat, from: s.from, to: s.to })),
      bends, sharp, meanTurn: tn ? r1(tsum / tn) : 0, heading, arrow: arrowOf(heading), travel: r2(travel), bbox, camera: cam,
    };
    if (os) w.outside = os;
    if (audio) {
      let best: string | null = null, bo = 0, start: string | null = null;
      for (const s of audio.sections) {
        const ov = Math.min(b, s.endBeat) - Math.max(a, s.startBeat);
        if (ov > bo + 1e-9) { bo = ov; best = s.name; }
        if (s.startBeat >= a - 1e-6 && s.startBeat < b - 1e-6) start = s.name;
      }
      w.section = os ? null : best; w.sectionStart = start;
      const rows = audio.energy.filter((e) => e.beat >= a - 1e-6 && e.beat < b - 1e-6);
      if (rows.length) {
        const lufs = 10 * Math.log10(rows.reduce((s, e) => s + Math.pow(10, e.lufs / 10), 0) / rows.length);
        const ob = rows.reduce((s, e) => s + e.density, 0) / rows.length;
        w.audio = { lufs: r1(lufs), onsetsPerBeat: r2(ob), onsetsPerSec: r2(ob * ft.bpm0 / 60) };
      } else w.audio = null;
    }
    return w;
  });

  // ---------- totals (inside the range)
  const inR = (b: number) => inW(at(b), lo, hi);
  const hiIdx: number[] = []; hits.forEach((h, i) => { if (inR(h.beat)) hiIdx.push(i); });
  const hr = hiIdx.map((i) => hits[i]);
  let bb: ChartProfile['totals']['bbox'] = null;
  if (hr.length) {
    let x0 = Infinity, x1 = -Infinity, y0 = Infinity, y1 = -Infinity;
    for (let k = hr[0].f; k <= hr[hr.length - 1].f; k++) { const x = pos[k * 2], y = pos[k * 2 + 1]; x0 = Math.min(x0, x); x1 = Math.max(x1, x); y0 = Math.min(y0, y); y1 = Math.max(y1, y); }
    bb = { x: [r2(x0), r2(x1)], y: [r2(y0), r2(y1)], w: r2(x1 - x0), h: r2(y1 - y0) };
  }
  const pick = <X extends object>(xs: X[]) => xs.filter((x) => inR(raw(x)));
  const ev = {
    streaks: pick(streaks), dups: pick(dups), midspins: pick(midspins), twirls: pick(twirls),
    speed: pick(speed), sharpTurns: pick(sharpTurns).sort((p, q) => raw(p) - raw(q)),
    offscreen: pick(offscreen), edge: pick(edgeList),
  };
  let bends = 0; for (const [k, d] of turnAt) if (Math.abs(d) >= 90 - 1e-9 && inR(beatOf(ft.t[k]))) bends++;
  return {
    level: { bpm: ft.bpm0, pitch: Number(doc.settings?.pitch ?? 100) || 100, offsetMs: Number(doc.settings?.offset || 0), tiles: n, hits: hits.length, firstBeat: r3(firstBeat), lastBeat: r3(lastBeat), seconds: r3(hits.length ? hits[hits.length - 1].t - hits[0].t : 0) },
    options: { step: bySections ? null : step, by: bySections ? 'section' : 'step', from, to, fastMs, minRun, dupMs, sharpTurn, edge: edgeM },
    totals: {
      hits: hr.length, density: hiIdx.length ? r2(rate(hiIdx[0], hiIdx[hiIdx.length - 1])) : 0, maxDensity: windows.reduce((m, w) => Math.max(m, w.density), 0),
      streaks: ev.streaks.length, longestRun: ev.streaks.reduce((m, s) => Math.max(m, s.hits), 0), dups: ev.dups.length, midspins: ev.midspins.length, twirls: ev.twirls.length,
      speedChanges: ev.speed.length, bends, sharp: ev.sharpTurns.length, bbox: bb,
      offscreen: checkCam ? ev.offscreen.length : null, edge: checkCam ? ev.edge.length : null,
    },
    windows, events: ev,
    camera: {
      checked: checkCam,
      basis: checkCam ? 'LevelState(src/core/state.ts: vfx state_at·웹 미리보기와 같은 카메라 계산) — 칠 타일을 앞 타일을 친 순간과 자기 순간의 시야에 대어 봄 (MoveTrack 반영, ShakeScreen·장식 가림·타일 투명도는 안 봄)' : '확인 안 함',
      view: '16:9, 세로 = 10×zoom/100/1.5 타일 (줌 100 = 6.67×11.85 타일)',
    },
    warnings,
  };
}

/** columns of the compact window table (compactProfile) */
export const WINDOW_COLS = ['from', 'to', 'sec', 'tiles', 'hits', 'density', 'minGapMs', 'streaks', 'longestRun', 'dups', 'midspins', 'twirls', 'speed', 'sharp', 'arrow'] as const;
/** what the columns mean (MCP tool description, README) */
export const WINDOW_COLS_DOC = 'from·to = 창 박(마지막 창은 마지막 누름에서 끝남) · sec = 시작 편집기 초 · tiles = [첫, 마지막] 누름 타일 · hits = 누름 수 · density = 초당 누름 · minGapMs = 가장 짧은 간격 · streaks·longestRun = 연타 수·최장 누름 수 · dups = 동타 · midspins · twirls · speed = SetSpeed [횟수, 첫 변화 후 BPM, 마지막 변화 후 BPM] 또는 null · sharp = 급꺾임 수 · arrow = 진행 방향 · off·edge = 칠 타일이 화면 밖·가장자리인 누름 수 · section = 곡 구간(곡 밖 = 곡 전·후) · lufs · onsetsPerSec';
/** the compact form of a profile for --json (what an AI reads): the windows as one table (cols + rows), the totals, and
 *  the per-item event lists only when asked (`events`). The full objects stay in chartProfile() (text output, tests). */
export function compactProfile(P: ChartProfile, opt: { events?: boolean; audio?: boolean } = {}) {
  const cam = P.camera.checked, withA = !!opt.audio;
  const cols: string[] = [...WINDOW_COLS, ...(cam ? ['off', 'edge'] : []), ...(withA ? ['section', 'lufs', 'onsetsPerSec'] : [])];
  const rows = P.windows.map((w) => {
    const sp = w.speed.length ? [w.speed.length, r1(w.speed[0].to), r1(w.speed[w.speed.length - 1].to)] : null;
    const row: any[] = [w.from, w.to, r1(w.fromSec), w.tiles, w.hits, r1(w.density), w.minGapMs == null || w.minGapMs < 10 ? w.minGapMs : Math.round(w.minGapMs), w.streaks, w.longestRun, w.dups, w.midspins, w.twirls, sp, w.sharp, w.arrow];
    if (cam) row.push(w.camera?.off ?? 0, w.camera?.edge ?? 0);
    if (withA) row.push(w.outside ? '(곡 밖)' : w.section ?? null, w.audio?.lufs ?? null, w.audio?.onsetsPerSec ?? null);
    return row;
  });
  const T = P.totals;
  const totals = { ...T, bbox: T.bbox ? { w: T.bbox.w, h: T.bbox.h } : null };
  const out: any = {
    level: P.level, options: P.options, totals,
    windows: { cols, rows },
  };
  if (opt.events) out.events = P.events;
  out.camera = opt.events ? P.camera : { checked: cam };
  out.warnings = P.warnings;
  if (!opt.events) out.more = 'events=true(--events): 항목별 박·초·타일';
  return out;
}
