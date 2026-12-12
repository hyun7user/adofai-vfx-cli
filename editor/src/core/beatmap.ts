// `vfx chart_profile --beatmap`: an ESTIMATE of the music's beat and bar grid, from the chart (and the song when given).
// Reads only. The level BPM often is not the music's beat (charts write rhythms with angles, or switch the tile speed
// ×2 for runs), so effects that should land on music beats and bars need this map. It can be wrong: low-confidence
// parts must be checked (game_capture · game_strip, or a user recording) before a big effect is timed to them.
//
// Rules taken (re-written, not copied) from FingerLab's beat engine (Macro/FingerLab Beat.cs · Planner.cs RampFind):
//   tempo    the chart's tile beat changes by a simple ratio (×2, ×1/2, ×3/2 …) = same music tempo, keep counting;
//            any other change = the tempo changed (new segment); many small same-direction changes close together =
//            an acceleration (ramp) segment (FingerLab: RampFind, ≥ 12 presses, total ≥ 25%; here ≥ 4 changes, ≥ 10%)
//            short pieces whose beat wobbles by a few % around one value (ornamented rhythm) = one segment (mergeWobble)
//   grid     chart times are exact (timing.ts matches the game), so a press either sits on the 1/48 grid of the
//            segment's tile beat or it does not; 3 presses in a row off the grid by the same amount = the grid moved
//            (a Pause, an odd angle) and the grid is re-anchored there (FingerLab: GridTol, re-anchor after 3)
//   on-beat  evidence for "this press is on a beat" (weights as FingerLab's BeatEngine): the song's first press 2.0,
//            chords (2 presses ≤ 25 ms 1.0, 3+ 0.6 more, 5+ 0.5 more), a press after a long rest 1.2 (short rest 0.4),
//            a speed-change tile 1.0, a Pause tile 0.8; every press counts 1. Here also: effect events of the level
//            (charters put them on beats) and, with the song, onsets (bass weighted 2×).
//   bars     accents per beat (chart evidence above minus the base, effect events, bass onsets, audio section starts),
//            meter 4 unless 3 is clearly stronger, the bar start = the beat phase with the highest mean accent
// Not taken: hands, keys, fingers (FingerLab's purpose), swing / tuplet hand rules.
// The song: onsets and band of each onset (src/core/audio.ts features, cached), local periodicity, bass-onset rate
// (beat vs half beat), audio section starts; song parts without presses get the neighbouring grid, checked on onsets.
import { secToBeat, timeToFloor } from './timing.ts';
import type { FloorTimes } from './timing.ts';
import type { Features, AudioReport } from './audio.ts';
import { audioShift, isVisualFx, BAND_NAMES } from './audio.ts';
import { pressFloors, usableFloors } from './chartprofile.ts';

export const BEATMAP_WARNING = '추정값이다. 신뢰도 낮은 구간은 game_capture·game_strip이나 사용자 녹화로 확인할 것';

export type Conf = 'high' | 'mid' | 'low';
export const CONF_KO: Record<Conf, string> = { high: '높음', mid: '중간', low: '낮음' };
/** a time in every vfx unit: editor seconds, level beat (beat 0 = tile 1, level base BPM), tile @ angle */
export type Pos = { sec: number; beat: number; tile: number; deg: number };
export type BeatSeg = {
  n: number;
  /** grid = constant tempo from the chart · ramp = accelerating / slowing chart · audio = no presses, grid carried over */
  kind: 'grid' | 'ramp' | 'audio';
  from: Pos; to: Pos;
  /** music beat (ramp: at the start; bpmEnd at the end) */
  bpm: number; beatMs: number; bpmEnd?: number;
  /** level base beats per music beat (2 = one music beat spans 2 level beats) */
  levelBeats: number;
  /** first music beat at or after `from` (the on-beat reference) */
  onBeat: Pos;
  /** where the music beats sit against whole level beats: fraction of a level beat (0 = on level beats, 0.5 = halfway) */
  levelShift: number;
  meter: number;
  /** first bar start at or after `from` (bar = meter music beats); alt = the runner-up bar phase when close */
  downbeat: Pos | null; downbeatAlt?: Pos | null;
  /** level beats per bar (grid / audio segments): bar k starts at downbeat.beat + k × barBeats */
  barBeats: number | null;
  presses: number;
  /** share of presses on the music grid (1/16 · 1/12 of a beat), null without presses */
  fit: number | null;
  conf: Conf; barConf: Conf; why: string[]; barWhy: string[];
};
export type BeatMap = {
  warning: string;
  level: { bpm: number; offsetMs: number; presses: number };
  audio: { used: boolean; tempo: number | null; shiftSec: number | null };
  /** the music beat against the chart's beat for the whole song (×3 = one music beat is 3 chart beats), and why */
  music: { multiple: number; conf: Conf; why: string[] };
  segments: BeatSeg[];
  totals: { segments: number; high: number; mid: number; low: number; barHigh: number; seconds: { high: number; mid: number; low: number } };
  /** --detail only: every music beat (level beats) and the bar starts among them */
  beats?: { beat: number; sec: number; tile: number; deg: number; bar: boolean; seg: number }[];
  warnings: string[];
};
export type BeatMapOptions = {
  /** song features (cached analysis) and, optionally, the level analysis report (audio section starts) */
  audio?: { F: Features; report?: AudioReport | null } | null;
  /** use the level's effect events as on-beat / bar evidence (default true) */
  events?: boolean;
  /** list every beat */
  detail?: boolean;
  /** beat range [from, to) of the output (segments overlapping it, beats inside it) */
  from?: number; to?: number;
};

// ------------------------------------------------------------------ helpers
const r1 = (x: number) => Math.round(x * 10) / 10, r2 = (x: number) => Math.round(x * 100) / 100, r3 = (x: number) => Math.round(x * 1000) / 1000;
// same tempo, another rhythm: a / b where one side is a power of two and the other ≤ 16 (×2, ×3/2, quintuplets ×5/4,
// septuplets ×7/4 …; FingerLab SnapFine allows denominators 1–8, 12, 16 the same way). 7/5 or 29/30 is a tempo change.
const SIMPLE: number[] = (() => {
  const out = new Set<number>();
  for (const p of [1, 2, 4, 8, 16]) for (let q = 1; q <= 16; q++) { out.add(p / q); out.add(q / p); }
  return [...out].filter((x) => x >= 1 / 16 && x <= 16).sort((a, b) => a - b);
})();
/** the simple ratio nearest x within a log error tol, else 0 (FingerLab Snap) */
function snap(x: number, tol: number): number {
  let best = 0, be = tol;
  for (const q of SIMPLE) { const e = Math.abs(Math.log(x / q)); if (e < be) { be = e; best = q; } }
  return best;
}
/** x divided by the power of two that brings it nearest 1 */
const norm2 = (x: number) => x / Math.pow(2, Math.round(Math.log2(x)));
const frac = (x: number) => x - Math.round(x);   // -0.5..0.5
/** x is a power of two (×2, ×1/2 …: the same music tempo written with a faster / slower tile speed) */
const pow2 = (x: number) => Math.abs(Math.log(norm2(x))) < 1e-3;
/** a tuplet ratio (×3/2, ×5/4 …) counts as the same tempo only while it lasts at most this many presses before the
 *  tile beat comes back to a power of two of the reference; longer, it is a tempo change (120 -> 90 / 150 / 180) */
const TUPLET_RUN = 32;
const confMin = (a: Conf, b: Conf): Conf => (a === 'low' || b === 'low' ? 'low' : a === 'mid' || b === 'mid' ? 'mid' : 'high');
const capConf = (c: Conf, cap: Conf) => confMin(c, cap);
const CHORD_MS = 0.025;
/** weight of the song's onset share against the chart's evidence share when choosing the on-beat (tools/beatmap-eval.ts: 1 lost
 *  on-beats in streams where hi-hats sit between the beats; 0.5 keeps the chart in charge, the song breaks ties) */
const AUDIO_W = 0.5;

type Grp = { t: number; f: number; fl: number; n: number; lb: number; rest: number; speed: boolean; pause: boolean; pauseBeats: number };
type Raw = { a: number; b: number; kind: 'grid' | 'ramp'; resync?: boolean; mixed?: boolean; merged?: number };
/** ornamented rhythm: adjacent short grid pieces whose beats differ by at most this (log ratio, ±3%) around one value */
const MERGE_TOL = Math.log(1.03);

/** the beat map of a level. `doc` needs angleData, settings, actions */
export function beatMap(doc: any, ft: FloorTimes, opt: BeatMapOptions = {}): BeatMap {
  const A: number[] = doc.angleData || [], warnings: string[] = [];
  const useEv = opt.events !== false;
  const bpm0 = ft.bpm0, L0 = 60 / bpm0;
  const nOk = usableFloors(ft);
  if (nOk < ft.n) warnings.push(`타일 ${nOk}부터 시간을 계산할 수 없어(SetSpeed 0 등) 그 앞까지만 봤습니다.`);
  const kinds = new Set<string>(); for (const it of doc.actions || []) kinds.add((it.obj ?? it).eventType);
  const unmodelled = ['Hold', 'MultiPlanet', 'FreeRoam'].filter((k) => kinds.has(k));
  if (unmodelled.length) warnings.push(`${unmodelled.join('·')} 이벤트가 있습니다. 타격 시각 계산(timing.ts)이 이것을 반영하지 않아 그 뒤 박이 어긋날 수 있습니다.`);
  const pos = (sec: number): Pos => { const [tile, deg] = timeToFloor(ft, sec); return { sec: r3(sec), beat: r3(secToBeat(ft, sec)), tile, deg: r1(deg) }; };

  // ---------- presses grouped into chords
  const pauseF = new Map<number, number>(), evT: number[] = [];
  for (const it of doc.actions || []) {
    const a = it.obj ?? it, f = a.floor | 0;
    if (a.eventType === 'Pause') pauseF.set(f, (pauseF.get(f) ?? 0) + Number(a.duration || 0));
    else if (useEv && f >= 0 && f < nOk && isVisualFx(a.eventType)) evT.push(ft.t[f] + Number(a.angleOffset || 0) / 180 * 60 / ft.bpm[f]);
  }
  evT.sort((p, q) => p - q);
  const evU: number[] = []; for (const t of evT) if (!evU.length || t - evU[evU.length - 1] > 0.005) evU.push(t);
  const G: Grp[] = [];
  for (const f of pressFloors(A, nOk)) {
    const t = ft.t[f], last = G[G.length - 1];
    const sp = f > 0 && Math.abs(ft.bpm[f] - ft.bpm[f - 1]) > 1e-6;
    if (last && t - last.t <= CHORD_MS) { last.n++; last.fl = f; last.speed ||= sp; last.pause ||= pauseF.has(f); last.pauseBeats += pauseF.get(f) ?? 0; continue; }
    G.push({ t, f, fl: f, n: 1, lb: 60 / ft.bpm[Math.max(0, f - 1)], rest: last ? t - last.t : Infinity, speed: sp, pause: pauseF.has(f), pauseBeats: pauseF.get(f) ?? 0 });
  }

  // ---------- audio
  const F = opt.audio?.F ?? null;
  const shift = F ? audioShift(ft, doc.settings).shift : 0;
  const AO = F ? audioOnsets(F, shift) : null;
  const secStarts: number[] = [];
  if (F && opt.audio?.report) for (const s of opt.audio.report.sections) secStarts.push(s.startSec);

  const segs: BeatSeg[] = [];
  let glob: { c: number; conf: Conf; why: string[] } = { c: 1, conf: 'low', why: [] };
  if (!G.length) {
    warnings.push('누름(타격)이 없습니다.');
    return finish();
  }

  // ---------- tempo segments (chart): change points, ramps, grid re-anchoring
  const raws: Raw[] = tempoSegments(G);
  const split: Raw[] = [];   // (filled below; let-like)
  for (const s of raws) if (s.kind === 'grid') split.push(...reanchor(G, s)); else split.push(s);
  // runs of short pieces (≥ 2 in a row, each shorter than max(1 s, 4 tile beats)): one speed-change ("변속") piece,
  // counted like a ramp. A single short piece between long ones stays a grid of its own.
  {
    const short = (r: Raw) => G[r.b].t - G[r.a].t < Math.max(1, 4 * (G[r.a + 1] ?? G[r.a]).lb);
    const out: Raw[] = [];
    for (let i = 0; i < split.length;) {
      let j = i; while (j < split.length && !split[j].resync && short(split[j])) j++;
      if (j - i >= 2) { out.push({ a: split[i].a, b: split[j - 1].b, kind: 'ramp', mixed: true }); i = j; }
      else { out.push(split[i]); i++; }
    }
    split.length = 0; split.push(...out);
  }

  // ---------- pass 1: the chart's beat per segment. The first segment follows the level BPM when it is a simple ratio
  // of the tile beat; later ones stay closest to the beat before (a ×2 trick keeps it, a real tempo change moves it)
  const T: { t0: number; t1: number; ref: number; Pc: number; tup?: string }[] = [];
  {
    let prevP = 0, lastG = 0;   // lastG: the last grid segment's beat (a ramp or speed-change piece in between does not reset it)
    const est: number[] = [];   // music beats met for ≥ 8 beats, latest first
    for (let si = 0; si < split.length; si++) {
      const s = split[si], g0 = G[s.a];
      const t0 = si === 0 ? Math.min(g0.t, ft.t[1]) : g0.t;
      const t1 = si + 1 < split.length ? G[split[si + 1].a].t : G[s.b].t + 1e-3;
      const ref = s.a === 0 ? G[0].lb : (G[s.a + 1] ?? g0).lb;
      let Pc: number;
      const base = lastG || prevP;
      // a tempo met before for a while (≥ 8 beats) that this tile beat is ×2^k of: the music is back at it
      const back = s.kind === 'grid' ? est.find((e) => pow2(e / ref)) : undefined;
      if (s.kind === 'ramp') Pc = prevP || ref;
      else if (s.resync && prevP) Pc = prevP;
      else if (!prevP) Pc = snap(L0 / ref, 1e-3) ? L0 : ref * Math.pow(2, Math.round(Math.log2(L0 / ref)));
      else if (back) Pc = back;
      else Pc = ref * Math.pow(2, Math.round(Math.log2(base / ref)));
      // a lasting tuplet ratio of the beat before (×3/4, ×3/2, ×5/4 …): a long triplet / dotted run or a tempo change.
      // The song decides; without it the beat before is kept and the segment is marked unsure.
      let tup: string | undefined;
      const rr = Pc / base;
      if (s.kind === 'grid' && !s.resync && base && !back && !pow2(rr) && snap(rr, 1e-3)) {
        const w = AO ? audioWhich(AO, base, Pc, t0, t1) : 0;
        const fr = `${r1(60 / base)} → ${r1(60 / Pc)}`;
        if (w === 2) tup = `곡이 빠르기 변화로 봄(${fr})`;
        else if (w === 1) { Pc = base; tup = `채보 빠르기 ${fr}는 잇단 리듬, 곡은 같은 빠르기`; }
        else { Pc = base; tup = `채보 빠르기 ${fr}가 길게 이어짐: 잇단 리듬으로 셈(빠르기 변화일 수 있음${AO ? '' : ', --with-audio'})`; }
      }
      T.push({ t0, t1, ref, Pc, tup });
      if (s.kind === 'grid' && t1 - t0 >= 8 * Pc && !est.some((e) => Math.abs(Math.log(e / Pc)) < 1e-4)) est.unshift(Pc);
      prevP = s.kind === 'ramp' ? 0 : Pc;
      if (s.kind === 'grid') lastG = Pc; else if (!s.mixed) lastG = 0;   // after a real ramp the new tempo stands
      if (s.kind === 'ramp') { const lb = G[s.b].lb, m = Pc / G[s.a].lb; prevP = s.mixed && lastG ? lastG : lb * m; }   // a speed-change piece leaves the tempo
    }
  }
  // ---------- the music beat against the chart's beat, once for the song (×1 unless the song says otherwise)
  glob = globalMultiple();
  mergeWobble();

  // ---------- pass 2: each segment: on-beat phase, bars, confidence
  let prevP = 0, prevPhase = 0;
  // the longest grid segment's music BPM: its octave is the song-level decision; other segments are checked against τ
  let mainBpm = 0;
  { let best = -1; for (let i = 0; i < split.length; i++) if (split[i].kind === 'grid' && T[i].t1 - T[i].t0 > best) { best = T[i].t1 - T[i].t0; mainBpm = 60 / (T[i].Pc * glob.c); } }
  for (let si = 0; si < split.length; si++) {
    const s = split[si], { t0, t1, Pc, tup, ref } = T[si], g0 = G[s.a];
    if (s.kind === 'ramp') {
      const seg = rampSeg(s, t0, t1, (prevP || Pc), si === 0 ? G[s.a].t : prevPhase);
      segs.push(seg.seg); prevP = seg.endP; prevPhase = seg.endPhase;
      continue;
    }
    let P = Pc * glob.c;
    const why: string[] = [];
    let lenConf: Conf = glob.conf;
    // a music beat outside 60–300 BPM is a chart speed effect, not a tempo: folded by ×2 and marked low
    if (60 / P > 300 || 60 / P < 60) {
      const b0 = 60 / P; while (60 / P > 300) P *= 2; while (60 / P < 60) P /= 2;
      lenConf = 'low'; why.push(`채보 빠르기 ${r1(b0)}을 2배수로 접어 ${r1(60 / P)}으로 셈`);
    }
    if (F && F.tempo.bpm > 0 && mainBpm && Math.abs(Math.log(60 / P / mainBpm)) > Math.log(1.03)) {
      // the comb test can't tell a beat from its half: a segment at ×2 / ½ of the song's tempo is unsure
      const k = Math.log2(60 / P / F.tempo.bpm), rk = Math.round(k);
      if (rk !== 0 && Math.abs(k - rk) < Math.log2(1.04)) { lenConf = capConf(lenConf, 'mid'); why.push(`곡 빠르기 ${r1(F.tempo.bpm)}의 ${r3(Math.pow(2, rk))}배(박/반박 미확인)`); }
    }
    if (AO) {
      const per = audioPeriodic(AO, P, t0, t1);
      if (per.n < 8 || (t1 - t0) / P < 8) { lenConf = capConf(lenConf, 'mid'); why.push('구간이 짧아 오디오로 박 길이 확인 못 함'); }
      else if (!per.ok) { lenConf = 'low'; why.push('오디오가 이 박 길이로 규칙적이지 않음'); }
    }
    // grid fit: presses on the 1/48 grid of the beat (the chart's beat when the music beat is longer)
    const u = Math.min(P, Pc * glob.c, Pc, tup ? ref : Infinity) / 48, tolG = Math.min(0.0015, u * 0.3);
    let on = 0;
    for (let i = s.a; i <= s.b; i++) if (Math.abs(frac((G[i].t - g0.t) / u)) * u <= tolG) on++;
    const presses = s.b - s.a + 1, fit = on / presses;
    const ph = phaseOf(s, P, t0, t1, si === 0);
    const phase = ph.phase;
    const bar = barsOf(P, phase, t0, t1, s);
    let conf = confMin(lenConf, ph.conf);
    why.push(...ph.why);
    if (fit < 0.7) { conf = 'low'; why.push(`누름의 ${Math.round(fit * 100)}%만 박 격자 위`); }
    if (presses < 8) { conf = capConf(conf, 'mid'); why.push(`누름이 ${presses}개뿐`); }
    if (s.resync) why.push('앞 구간과 박 위치가 어긋나 다시 잡음(Pause·특이 각도)');
    if (s.merged) why.push(`장식 리듬으로 박 격자가 흔들려 ${s.merged}구간을 합침(${r1(60 / P)} BPM)`);
    if (tup) { why.push(tup); if (!/곡이/.test(tup)) conf = capConf(conf, /곡은/.test(tup) ? 'high' : 'mid'); }
    else if (si > 0 && !s.resync && split[si - 1].kind === 'grid') why.push('빠르기 바뀜');
    let maxGap = 0; for (let i = s.a + 1; i <= s.b; i++) maxGap = Math.max(maxGap, G[i].t - G[i - 1].t);
    if (maxGap > 16 * P) { conf = capConf(conf, 'mid'); why.push(`누름 없는 ${Math.round(maxGap / P)}박이 있음(채보 시간 계산으로만 이어 셈)`); }
    segs.push(mkSeg('grid', t0, t1, P, P, phase, bar, presses, fit, conf, why));
    prevP = P; prevPhase = phase;
  }

  // ---------- song parts without presses (audio only)
  if (AO && F) {
    const songA = -shift, songB = F.duration - shift;
    const first = segs[0], last = segs[segs.length - 1];
    if (first.from.sec - songA > 4 * first.beatMs / 1000) segs.unshift(audioSeg(songA, first.from.sec, first, 'before'));
    if (songB - last.to.sec > 4 * last.beatMs / 1000 && last.kind !== 'ramp') segs.push(audioSeg(last.to.sec, songB, last, 'after'));
  }
  segs.forEach((s, i) => (s.n = i + 1));
  return finish();

  // ================================================================== pieces
  function finish(): BeatMap {
    let out = segs;
    const lo = opt.from ?? -Infinity, hi = opt.to ?? Infinity;
    if (opt.from != null || opt.to != null) out = segs.filter((s) => s.to.beat > lo - 1e-6 && s.from.beat < hi - 1e-6);
    const sec = { high: 0, mid: 0, low: 0 };
    for (const s of out) sec[s.conf] += Math.max(0, s.to.sec - s.from.sec);
    const res: BeatMap = {
      warning: BEATMAP_WARNING,
      level: { bpm: bpm0, offsetMs: Number(doc.settings?.offset || 0), presses: G.reduce((m, g) => m + g.n, 0) },
      audio: { used: !!F, tempo: F ? r2(F.tempo.bpm) : null, shiftSec: F ? r3(shift) : null },
      music: { multiple: r3(glob.c), conf: glob.conf, why: glob.why },
      segments: out,
      totals: { segments: out.length, high: out.filter((s) => s.conf === 'high').length, mid: out.filter((s) => s.conf === 'mid').length, low: out.filter((s) => s.conf === 'low').length,
        barHigh: out.filter((s) => s.barConf === 'high').length, seconds: { high: r1(sec.high), mid: r1(sec.mid), low: r1(sec.low) } },
      warnings,
    };
    if (opt.detail) res.beats = listBeats(out, lo, hi);
    return res;
  }

  function listBeats(list: BeatSeg[], lo: number, hi: number) {
    const outB: NonNullable<BeatMap['beats']> = [];
    for (const s of list) {
      for (const b of beatTimes(s)) {
        const p = pos(b.t);
        if (p.beat < lo - 1e-6 || p.beat >= hi - 1e-6) continue;
        const e = { beat: p.beat, sec: p.sec, tile: p.tile, deg: p.deg, bar: b.bar, seg: s.n };
        // the shared boundary beat once: the later segment's (it starts there), keeping a bar mark of either
        if (outB.length && Math.abs(b.t - outB[outB.length - 1].sec) < 0.01) { e.bar ||= outB[outB.length - 1].bar; outB[outB.length - 1] = e; continue; }
        outB.push(e);
      }
    }
    return outB;
  }

  /** beat times of a segment (the ramp keeps its own list) */
  function beatTimes(s: BeatSeg): { t: number; bar: boolean }[] {
    const ramp = rampBeats.get(s);
    if (ramp) return ramp.map((t) => ({ t, bar: false }));
    // from the unrounded values (the output fields are rounded: 0.01 ms per beat adds up over a long segment)
    const R = rawOf.get(s)!, P = R.P, out: { t: number; bar: boolean }[] = [];
    const d0 = R.down;
    for (let t = R.on, k = 0; t <= R.t1 + 1e-6 && k < 100000; k++, t = R.on + k * P) {
      if (t > R.t1 - 1e-6 && !R.last) break;   // the end of a segment is the start of the next
      const bar = isFinite(d0) && Math.abs(frac((t - d0) / (P * s.meter))) * s.meter < 0.01;
      out.push({ t, bar });
    }
    return out;
  }

  function mkSeg(kind: BeatSeg['kind'], t0: number, t1: number, P: number, Pend: number, phase: number, bar: Bars | null, presses: number, fit: number | null, conf: Conf, why: string[]): BeatSeg {
    const firstOn = phase + Math.ceil((t0 - phase) / P - 1e-6) * P;
    const lvlBeats = P / L0, onB = r3(secToBeat(ft, firstOn)), sh = ((onB % 1) + 1) % 1;
    // the chart part ends on its last press (not the small margin kept inside for matching)
    const last = kind !== 'audio' && t1 >= G[G.length - 1].t;
    const tEnd = last ? Math.min(t1, G[G.length - 1].t) : t1;
    const seg: BeatSeg = {
      n: 0, kind, from: pos(t0), to: pos(tEnd), bpm: r2(60 / P), beatMs: r2(P * 1000), levelBeats: r3(lvlBeats), onBeat: pos(firstOn),
      levelShift: sh >= 0.9995 ? 0 : r3(sh), meter: bar?.meter ?? 4,
      downbeat: bar ? pos(bar.down) : null, barBeats: bar ? r3(bar.meter * lvlBeats) : null,
      presses, fit: fit == null ? null : r2(fit), conf, barConf: bar?.conf ?? 'low', why, barWhy: bar?.why ?? ['마디 추정 없음'],
    };
    if (kind === 'ramp') { seg.bpmEnd = r2(60 / Pend); seg.barBeats = null; }
    if (bar?.alt != null) seg.downbeatAlt = pos(bar.alt);
    rawOf.set(seg, { P, on: firstOn, t1: tEnd, down: bar ? bar.down : NaN, last: last || kind === 'audio' });
    return seg;
  }

  // ---------- phase (which grid points are beats)
  function phaseOf(s: Raw, P: number, t0: number, t1: number, songStart: boolean): { phase: number; conf: Conf; why: string[] } {
    const g0 = G[s.a];
    const cands: number[] = [];
    for (const D of [12, 16]) for (let j = 0; j < D; j++) { const o = j * P / D; if (!cands.some((c) => Math.abs(c - o) < 1e-4)) cands.push(o); }
    const tolB = Math.max(0.004, Math.min(0.012, P / 24));
    const near = (t: number, ph: number) => Math.abs(frac((t - ph) / P)) * P <= tolB;
    const wOf = (i: number) => {
      const g = G[i]; let w = 1;
      if (g.n >= 2) w += 1; if (g.n >= 3) w += 0.6; if (g.n >= 5) w += 0.5;
      if (g.rest >= 1.75 * P) w += 1.2; else if (g.rest >= 0.75 * P) w += 0.4;
      if (g.speed) w += 1; if (g.pause) w += 0.8;
      if (i === 0) w += 2; else if (i === s.a) w += 1;
      return w;
    };
    const W: number[] = []; let Wt = 0;
    for (let i = s.a; i <= s.b; i++) { W.push(wOf(i)); Wt += W[W.length - 1]; }
    const ev = evU.filter((t) => t >= t0 - 1e-6 && t < t1);
    Wt += ev.length * 0.7;
    const chart = (ph: number) => {
      let sc = 0;
      for (let i = s.a; i <= s.b; i++) if (near(G[i].t, ph)) sc += W[i - s.a];
      for (const t of ev) if (near(t, ph)) sc += 0.7;
      return Wt > 0 ? sc / Wt : 0;
    };
    const aud = AO ? (ph: number) => audioPhaseShare(AO, P, ph, t0, t1) : null;
    let best = -Infinity, bi = 0, second = -Infinity;
    const sc: number[] = [];
    for (const o of cands) {
      const ph = g0.t + o;
      let v = chart(ph);
      if (Math.abs(frac(secToBeat(ft, ph))) < 0.01) v += 0.02;   // on a whole level beat: tie-break
      const a = aud ? aud(ph) : 0;
      sc.push(v + AUDIO_W * a);
    }
    for (let j = 0; j < cands.length; j++) if (sc[j] > best) { best = sc[j]; bi = j; }
    for (let j = 0; j < cands.length; j++) if (j !== bi && sc[j] > second) second = sc[j];
    const phase = g0.t + cands[bi], phaseRaw = phase;
    const margin = best > 0 ? (best - second) / best : 0;
    const why: string[] = [];
    let conf: Conf = margin >= 0.25 ? 'high' : margin >= 0.1 ? 'mid' : 'low';
    if (conf === 'low') why.push('고른 타격이라 정박/엇박 모호');
    if (aud) {
      // the song decides among the coarse positions only (quarter / third beats from the chart's choice): the fine
      // position is the chart's, and a few ms of sync between song and tiles must not move it
      const coarse = [0, 0.25, 0.5, 0.75, 1 / 3, 2 / 3].map((x) => phaseRaw + x * P);
      const tolC = Math.min(0.035, P / 6);
      const sa = coarse.map((ph) => audioPhaseShare(AO, P, ph, t0, t1, tolC));
      const other = Math.max(...sa.slice(1));
      if (sa[0] > 0 && sa[0] >= 1.2 * other) why.push('정박: 채보·오디오 일치');
      else if (other > 0 && other >= 1.2 * sa[0]) { conf = capConf(conf, 'mid'); why.push('정박: 오디오는 다른 자리'); }
      else { conf = capConf(conf, 'mid'); why.push('정박: 오디오로는 판단 못 함'); }
    } else if (!songStart || conf !== 'low') conf = capConf(conf, 'mid');
    return { phase, conf, why };
  }

  type Bars = { meter: number; down: number; alt: number | null; conf: Conf; why: string[] };
  function barsOf(P: number, phase: number, t0: number, t1: number, s: Raw | null): Bars | null {
    const k0 = Math.ceil((t0 - phase) / P - 1e-6), k1 = Math.floor((t1 - phase) / P - 1e-6);
    const K = k1 - k0 + 1;
    if (K < 6) return null;
    const tol = Math.max(0.004, Math.min(0.03, P / 8));
    const idx = (t: number) => { const x = (t - phase) / P, k = Math.round(x); return Math.abs(x - k) * P <= tol && k >= k0 && k <= k1 ? k - k0 : -1; };
    const srcs: Float64Array[] = [];
    // chart accents
    if (s) {
      const c = new Float64Array(K);
      for (let i = s.a; i <= s.b; i++) {
        const j = idx(G[i].t); if (j < 0) continue;
        const g = G[i]; let w = 0.2;
        if (g.n >= 2) w += 1; if (g.n >= 3) w += 0.6; if (g.n >= 5) w += 0.5;
        // the song's first press has no rest before it (Infinity): not a bar accent (the tile-1 prior covers it)
        if (isFinite(g.rest)) { if (g.rest >= 1.75 * P) w += 1.2; else if (g.rest >= 0.75 * P) w += 0.4; }
        if (g.speed) w += 1; if (g.pause) w += 0.8;
        c[j] += w;
      }
      srcs.push(c);
    }
    if (evU.length) { const c = new Float64Array(K); for (const t of evU) { const j = idx(t); if (j >= 0) c[j] += 1; } srcs.push(c); }
    if (AO) {
      const c = new Float64Array(K);
      const [i0, i1] = AO.range(phase + (k0 - 0.5) * P, phase + (k1 + 0.5) * P);
      for (let i = i0; i < i1; i++) { const j = idx(AO.t[i]); if (j >= 0) c[j] += AO.s[i] * (AO.b[i] === 0 ? 1.5 : 0.3); }
      srcs.push(c);
      if (secStarts.length) { const d = new Float64Array(K); for (const t of secStarts) { const j = idx(t); if (j >= 0) d[j] += 1; } srcs.push(d); }
    }
    const acc = new Float64Array(K);
    let nSrc = 0;
    for (const c of srcs) {
      let m = 0; for (const v of c) m += v; m /= K;
      let sd = 0; for (const v of c) sd += (v - m) ** 2; sd = Math.sqrt(sd / K);
      if (!(sd > 1e-9)) continue;
      nSrc++;
      for (let j = 0; j < K; j++) acc[j] += (c[j] - m) / sd;
    }
    const why: string[] = [];
    if (!nSrc) return { meter: 4, down: phase + k0 * P, alt: null, conf: 'low', why: ['강세 근거 없음, 첫 박을 마디 첫 박으로 둠'] };
    // the level's beat 0 (tile 1) is often a bar start: a small prior for the phase holding it
    const k00 = Math.round((ft.t[1] - phase) / P);
    const best = (m: number) => {
      const r: { d: number; c: number }[] = [];
      for (let d = 0; d < m; d++) {
        let sum = 0, cnt = 0;
        for (let j = d; j < K; j += m) { sum += acc[j]; cnt++; }
        let c = cnt ? sum / cnt : 0;
        if (((k0 + d - k00) % m + m) % m === 0) c += 0.05;
        r.push({ d, c });
      }
      r.sort((p, q) => q.c - p.c);
      return r;
    };
    const b4 = best(4), b3 = best(3);
    let meter = 4, B = b4;
    if (K >= 12 && b3[0].c > 1.4 * b4[0].c && b3[0].c > 0.5) { meter = 3; B = b3; why.push(60 / P > 180 ? '3박 강세가 뚜렷(빠른 박이면 음악 한 박 = 이 3박일 수 있음, --with-audio 로 확인)' : '3박 강세가 4박보다 뚜렷'); }
    const margin = B[0].c - B[1].c, bars = Math.floor(K / meter);
    let conf: Conf = margin >= 0.6 ? 'high' : margin >= 0.25 ? 'mid' : 'low';
    if (bars < 4) { conf = capConf(conf, 'mid'); why.push(`${bars}마디뿐`); }
    if (meter === 3) conf = capConf(conf, 'mid');
    if (nSrc < 2) { conf = capConf(conf, 'mid'); why.push('강세 근거가 한 가지뿐'); }
    why.unshift(`마디 강세 차 ${r2(margin)}(${srcs.length > 0 ? ['채보', evU.length ? '이펙트 이벤트' : '', AO ? '저음 onset' : '', AO && secStarts.length ? '곡 구간' : ''].filter(Boolean).join('·') : ''})`);
    const down = phase + (k0 + B[0].d) * P;
    const alt = margin < 0.25 ? phase + (k0 + B[1].d) * P : null;
    return { meter, down, alt, conf, why };
  }

  // ---------- ramp: beats follow the tile speed (scaled to the music beat before it)
  function rampSeg(s: Raw, t0: number, t1: number, Pin: number, phaseIn: number) {
    let m = Pin / G[s.a].lb;
    const beats: number[] = [];
    // position in music beats at the ramp start, carried over from the grid before
    let x = Pin > 0 ? (t0 - phaseIn) / Pin : 0;
    let P = Pin, Pstart = 0;
    for (let i = s.a + 1; i <= s.b; i++) {
      const g = G[i], lbPrev = G[i - 1].lb;
      const q = g.lb / lbPrev;
      if ([2, 0.5, 4, 0.25].some((v) => Math.abs(Math.log(q / v)) < 0.006)) m /= q;   // a ×2 trick inside the ramp keeps the music speed
      P = g.lb * m; if (!Pstart) Pstart = P;
      const ta = G[i - 1].t, dt = g.t - ta, x1 = x + dt / P;
      for (let k = Math.ceil(x - 1e-9); k < x1 - 1e-9; k++) beats.push(ta + (k - x) * P);
      x = x1;
    }
    const seg = mkSeg('ramp', t0, t1, Pstart || Pin, P, beats.length ? beats[0] : t0, null, s.b - s.a + 1, null, 'low', [s.mixed ? '짧은 빠르기 변화가 이어짐(박은 타일 빠르기를 따라 셈)' : '가속·감속 구간(박은 타일 빠르기를 따라 셈)']);
    seg.barWhy = [s.mixed ? '변속 구간은 마디를 세지 않음' : '가속 구간은 마디를 세지 않음'];
    if ([seg.bpm, seg.bpmEnd!].some((b) => b > 300 || b < 60)) seg.why.push('BPM이 음악 범위(60~300) 밖: 채보의 속도 연출일 수 있음');
    if (beats.length) seg.onBeat = pos(beats[0]);
    rampBeats.set(seg, beats);
    return { seg, endP: P, endPhase: beats.length ? beats[beats.length - 1] : t0 };
  }

  // ---------- song part without presses: the neighbouring grid carried over, checked on the onsets
  function audioSeg(a: number, b: number, nb: BeatSeg, side: 'before' | 'after'): BeatSeg {
    const P = nb.beatMs / 1000, phase = nb.onBeat.sec;
    const t0 = a, t1 = b;
    const why = ['채보 없음, ' + (side === 'before' ? '뒤' : '앞') + ' 구간 박을 이어 붙임'];
    let conf: Conf = 'low';
    if (AO) {
      const span = (t1 - t0) / P;
      const cands: number[] = []; for (let j = 0; j < 8; j++) cands.push(phase + j * P / 8);
      const sc = cands.map((ph) => audioPhaseShare(AO, P, ph, t0, t1));
      let bi = 0; for (let j = 1; j < 8; j++) if (sc[j] > sc[bi]) bi = j;
      const per = audioPeriodic(AO, P, t0, t1);
      if (span >= 8 && per.ok && bi === 0) { conf = 'mid'; why.push('오디오만: 박 길이·정박이 이어 붙인 격자와 맞음'); }
      else why.push(span < 8 ? '짧음' : per.ok ? '오디오만: 정박 자리가 다름' : '오디오만: 이 박 길이로 규칙적이지 않음');
    }
    const bar = nb.downbeat ? barsOf(P, phase, t0, t1, null) : null;
    // keep the neighbour's bar phase unless the audio accents clearly move it
    let barUse: Bars | null = null;
    if (nb.downbeat) {
      const d = nb.downbeat.sec, M = nb.meter * P;
      const down = d + Math.ceil((t0 - d) / M - 1e-6) * M;
      barUse = { meter: nb.meter, down, alt: bar && bar.conf !== 'low' && Math.abs(frac((bar.down - d) / M)) * M > P / 2 ? bar.down : null, conf: capConf(nb.barConf, 'mid'), why: ['옆 구간 마디를 이어 붙임'] };
      if (barUse.alt != null) { barUse.conf = 'low'; barUse.why.push('오디오 강세는 다른 자리'); }
    }
    const seg = mkSeg('audio', t0, t1, P, P, phase, barUse, 0, null, conf, why);
    return seg;
  }

  /** music beat = chart beat × c for the whole song. Without the song: ×1 (the level BPM), flagged when it is outside
   *  60–300 BPM. With the song: its tempo τ (onset autocorrelation, conf ≥ 0.3) against the longest grid segment's
   *  beat. Agree up to ×2: the level BPM stays (halved / doubled into 60–300 when outside; a song's τ often is half the
   *  official BPM, so τ does not pick the octave). Related by ×3 (×6, ×12): the music beat is 3 chart beats (triplet
   *  charts at 3× the BPM; e.g. level 240, song 80). Anything else (×2/3 …): the level BPM stays, marked unsure. */
  function globalMultiple(): { c: number; conf: Conf; why: string[] } {
    let li = -1, best = -1;
    for (let i = 0; i < split.length; i++) if (split[i].kind === 'grid' && T[i].t1 - T[i].t0 > best) { best = T[i].t1 - T[i].t0; li = i; }
    if (li < 0) return { c: 1, conf: 'low', why: [] };
    const bpm = 60 / T[li].Pc, inRange = (b: number) => b >= 60 && b <= 300;
    if (!F || !(F.tempo.bpm > 0) || F.tempo.conf < 0.3) {
      if (F) return { c: 1, conf: 'mid', why: ['곡 빠르기를 못 잡아 레벨 BPM 그대로(박/반박 미확인)'] };
      return { c: 1, conf: 'mid', why: [inRange(bpm) ? '오디오 없이 레벨 BPM 기준(박/반박 미확인)' : `오디오 없이 레벨 BPM 기준(${r1(bpm)}이라 음악 박의 2배 이상일 수 있음)`] };
    }
    const tau = F.tempo.bpm;
    const oct = (x: number) => { const k = Math.log2(x / tau); return Math.abs(k - Math.round(k)) < Math.log2(1.03); };
    if (oct(bpm)) {
      // same octave: high. ×2 / ½ of τ: the beat length fits, but beat or half beat is not settled (τ's octave is unsure too)
      if (inRange(bpm)) return Math.abs(Math.log(bpm / tau)) < Math.log(1.03) ? { c: 1, conf: 'high', why: ['박 길이: 채보 BPM·곡 빠르기 일치'] } : { c: 1, conf: 'mid', why: [`박 길이: 채보 BPM이 곡 빠르기 ${r1(tau)}의 2배수(박/반박 미확인)`] };
      let c = 1; while (bpm / c > 300) c *= 2; while (bpm / c < 60) c /= 2;
      return { c, conf: 'mid', why: [`가장 긴 구간의 채보 BPM ${r1(bpm)}을 음악 박의 ${r3(1 / c)}배로 보고 ${r1(bpm / c)}으로 셈(박/반박 모호)`] };
    }
    // the song's own octave only: a 3:2 level/song ratio (bpm / 3 an octave below τ) is not a triplet chart
    const cands = [3, 6, 12].filter((c) => inRange(bpm / c) && Math.abs(Math.log(bpm / c / tau)) < Math.log(1.03)).sort((p, q) => Math.abs(Math.log(bpm / p / tau)) - Math.abs(Math.log(bpm / q / tau)));
    if (cands.length) return { c: cands[0], conf: 'mid', why: [`곡 빠르기 ${r1(tau)}에 맞춰 박 = 레벨 박 ${cands[0]}개(셋잇단 채보)`] };
    return { c: 1, conf: 'mid', why: [`곡 빠르기 ${r1(tau)}와 가장 긴 구간의 채보 BPM ${r1(bpm)}이 2배수·3배 관계가 아님(박 길이 모호)`] };
  }

  /** ornamented rhythm makes the chart's beat wobble: the tile beat alternates by a few % (89 / 91 / 89 … BPM around a
   *  90 BPM song) and every change starts a short grid piece of its own. A run of ≥ 2 such pieces (each shorter than 8
   *  beats, not a re-anchored grid) whose music beats all lie within ±3% of one value C is merged into one segment at C:
   *  C = the song's tempo (×2^k) when it is within 3% of every piece, else their time-weighted mean, and then the beats
   *  must go up and down (≥ 3 pieces, not monotonic). A steady move (89 → 90 → 91) or a long piece is a tempo change. */
  function mergeWobble() {
    const c = glob.c, bpmOf = (k: number) => 60 / (T[k].Pc * c);
    const frag = (k: number) => split[k].kind === 'grid' && !split[k].resync && !T[k].tup && T[k].t1 - T[k].t0 < 8 * T[k].Pc;
    const tau = F && F.tempo.bpm > 0 && F.tempo.conf >= 0.3 ? F.tempo.bpm : 0;
    const center = (i: number, j: number): number => {
      const xs: number[] = []; for (let k = i; k <= j; k++) xs.push(bpmOf(k));
      let wsum = 0, lsum = 0; for (let k = i; k <= j; k++) { const w = T[k].t1 - T[k].t0; wsum += w; lsum += w * Math.log(bpmOf(k)); }
      const mean = Math.exp(lsum / Math.max(1e-9, wsum));
      const within = (C: number) => xs.every((x) => Math.abs(Math.log(x / C)) <= MERGE_TOL + 1e-9);
      const straddle = (C: number) => xs.some((x) => Math.log(x / C) > 0.003) && xs.some((x) => Math.log(x / C) < -0.003);
      if (tau) { const C = tau * Math.pow(2, Math.round(Math.log2(mean / tau))); if (within(C) && straddle(C)) return C; }
      if (xs.length < 3 || !within(mean)) return 0;
      let ups = 0, downs = 0; for (let k = 1; k < xs.length; k++) { if (xs[k] > xs[k - 1] * 1.003) ups++; else if (xs[k] < xs[k - 1] / 1.003) downs++; }
      return ups && downs ? mean : 0;
    };
    const outS: Raw[] = [], outT: typeof T = [];
    for (let i = 0; i < split.length;) {
      let j = i;
      // the longest run from i whose pieces all fit one value
      if (frag(i)) { let k = i + 1; while (k < split.length && frag(k)) { if (center(i, k)) j = k; k++; } }
      if (j > i) {
        const C = center(i, j);
        outS.push({ a: split[i].a, b: split[j].b, kind: 'grid', merged: j - i + 1, ...(split[i].resync ? { resync: true } : {}) });
        outT.push({ t0: T[i].t0, t1: T[j].t1, ref: T[i].ref, Pc: 60 / C / c });
        i = j + 1;
      } else { outS.push(split[i]); outT.push(T[i]); i++; }
    }
    if (outS.length !== split.length) { split.length = 0; split.push(...outS); T.length = 0; T.push(...outT); }
  }

  function tempoSegments(G: Grp[]): Raw[] {
    // change points: the tile beat is not a simple ratio of the reference any more
    const ch: { i: number; lr: number }[] = [];
    let ref = G[0].lb;
    for (let i = 1; i < G.length; i++) {
      const r = G[i].lb / ref;
      if (pow2(r)) continue;
      if (snap(r, 1e-3)) {
        // a tuplet ratio: the same tempo when the tile beat is back at ×2^k of the reference soon (or the chart ends)
        let j = i; while (j < G.length && j - i < TUPLET_RUN && !pow2(G[j].lb / ref)) j++;
        if (j - i < TUPLET_RUN) { i = j - 1; continue; }
      }
      ch.push({ i, lr: Math.log(norm2(r)) });
      ref = G[i].lb;
    }
    // ramps: ≥ 4 small same-direction changes, ≤ 16 presses apart, ≥ 10% in all
    const starts: { a: number; kind: 'grid' | 'ramp' }[] = [{ a: 0, kind: 'grid' }];
    for (let c = 0; c < ch.length;) {
      let e = c;
      const dir = Math.sign(ch[c].lr), small = (x: number) => Math.abs(x) <= Math.log(1.25) && Math.abs(x) > 1e-4;
      if (small(ch[c].lr)) while (e + 1 < ch.length && ch[e + 1].i - ch[e].i <= 16 && small(ch[e + 1].lr) && Math.sign(ch[e + 1].lr) === dir) e++;
      let tot = 0; for (let k = c; k <= e; k++) tot += ch[k].lr;
      if (e - c + 1 >= 4 && Math.abs(tot) >= Math.log(1.1)) {
        starts.push({ a: Math.max(0, ch[c].i - 1), kind: 'ramp' }, { a: Math.max(0, ch[e].i - 1), kind: 'grid' });
        c = e + 1;
      } else { starts.push({ a: Math.max(0, ch[c].i - 1), kind: 'grid' }); c++; }
    }
    const st: typeof starts = [];
    for (const x of starts) { if (st.length && st[st.length - 1].a >= x.a) st[st.length - 1] = { a: st[st.length - 1].a, kind: x.kind }; else st.push(x); }
    return st.map((x, k) => ({ a: x.a, b: k + 1 < st.length ? st[k + 1].a : G.length - 1, kind: x.kind })).filter((x) => x.b > x.a || G.length === 1);
  }

  /** splits a grid segment where 3 presses in a row are off its 1/48 grid by the same amount */
  function reanchor(G: Grp[], s: Raw): Raw[] {
    const out: Raw[] = [];
    let a = s.a, anchor = G[s.a].t, run = 0, runStart = -1, runRes = 0;
    const u0 = (G[s.a + 1] ?? G[s.a]).lb / 48;
    for (let i = s.a + 1; i <= s.b; i++) {
      // after a Pause that is not a whole number of tile beats the grid moves (0.5 lands on the 1/48 grid, so the
      // check below would not see it)
      const pb = G[i - 1].pauseBeats;
      if (pb && Math.abs(frac(pb)) > 1e-3) {
        if (i - 1 >= a) { out.push({ a, b: i - 1, kind: 'grid' }); a = i; }
        anchor = G[i].t; run = 0; continue;
      }
      const uu = Math.min(u0, G[i].lb / 48), tol = Math.min(0.0015, uu * 0.3);
      const res = frac((G[i].t - anchor) / uu) * uu;
      if (Math.abs(res) <= tol) { run = 0; continue; }
      if (run > 0 && Math.abs(frac((res - runRes) / uu)) * uu <= tol) run++;
      else { run = 1; runStart = i; runRes = res; }
      if (run >= 3) {
        if (runStart - 1 > a) { out.push({ a, b: runStart - 1, kind: 'grid' }); a = runStart; }
        anchor = G[runStart].t; run = 0;
      }
    }
    out.push({ a, b: s.b, kind: 'grid' });
    for (let k = 1; k < out.length; k++) out[k].resync = true;
    return out;
  }
}

// ------------------------------------------------------------------ audio helpers
type AOn = { t: Float64Array; s: Float64Array; b: Uint8Array; range: (a: number, b: number) => [number, number] };
function audioOnsets(F: Features, shift: number): AOn {
  const n = F.onT.length, t = new Float64Array(n), s = new Float64Array(n), b = new Uint8Array(n);
  for (let i = 0; i < n; i++) { t[i] = F.onT[i] - shift; s[i] = F.onS[i]; b[i] = F.onB[i]; }
  const lb = (x: number) => { let lo = 0, hi = n; while (lo < hi) { const m = (lo + hi) >> 1; if (t[m] < x) lo = m + 1; else hi = m; } return lo; };
  return { t, s, b, range: (a, c) => [lb(a), lb(c)] };
}
const bandW = (b: number) => (b === 0 ? 2 : b === 1 ? 1 : 0.6);

/** share of the (band-weighted) onset strength in [t0, t1) that lies on the beats of phase ph */
function audioPhaseShare(AO: AOn, P: number, ph: number, t0: number, t1: number, tol = Math.min(0.03, P / 8)): number {
  const [i0, i1] = AO.range(t0, t1);
  let on = 0, all = 0;
  for (let i = i0; i < i1; i++) { if (AO.s[i] < 0.1) continue; const w = AO.s[i] * bandW(AO.b[i]); all += w; if (Math.abs(frac((AO.t[i] - ph) / P)) * P <= tol) on += w; }
  return all > 0 ? on / all : 0;
}

/** comb strength of the onsets at period P (with its 2nd and 4th harmonics) against slightly detuned periods */
function combScore(AO: AOn, i0: number, i1: number, p: number, H: number[][]): number {
  let m = 0;
  for (const [h, g] of H) {
    let re = 0, im = 0, sw = 0;
    for (let i = i0; i < i1; i++) { if (AO.s[i] < 0.1) continue; const w = AO.s[i] * bandW(AO.b[i]), a = 2 * Math.PI * h * AO.t[i] / p; re += w * Math.cos(a); im += w * Math.sin(a); sw += w; }
    if (sw > 0) m += g * (re * re + im * im) / (sw * sw);
  }
  return m;
}
/** which of two beat lengths the onsets follow: beat and half beat only (higher harmonics are shared by 3:4 lengths).
 *  1 = a, 2 = b, 0 = can't tell (or too few onsets) */
function audioWhich(AO: AOn, a: number, b: number, t0: number, t1: number): 0 | 1 | 2 {
  const [i0, i1] = AO.range(t0, t1);
  if (i1 - i0 < 8 || (t1 - t0) / Math.max(a, b) < 8) return 0;
  const H = [[1, 1], [2, 0.5]], sa = combScore(AO, i0, i1, a, H), sb = combScore(AO, i0, i1, b, H);
  return sa >= 1.5 * sb && sa >= 0.1 ? 1 : sb >= 1.5 * sa && sb >= 0.1 ? 2 : 0;
}
function audioPeriodic(AO: AOn, P: number, t0: number, t1: number): { ok: boolean; ratio: number; n: number } {
  const [i0, i1] = AO.range(t0, t1);
  const N = (t1 - t0) / P;
  if (i1 - i0 < 8 || N < 8) return { ok: false, ratio: 0, n: i1 - i0 };
  const H = [[1, 1], [2, 1], [3, 0.5], [4, 0.5]], score = (p: number) => combScore(AO, i0, i1, p, H);
  const d = Math.min(0.06, Math.max(0.003, 0.6 / N));
  const s0 = score(P), side = (score(P * (1 + d)) + score(P * (1 - d)) + score(P * (1 + 2 * d)) + score(P * (1 - 2 * d))) / 4;
  const ratio = side > 0 ? s0 / side : 0;
  return { ok: ratio >= 2, ratio, n: i1 - i0 };
}

const rampBeats = new WeakMap<BeatSeg, number[]>();
/** unrounded beat, first on-beat, end, bar start of each segment (the beat list is built from these) */
const rawOf = new WeakMap<BeatSeg, { P: number; on: number; t1: number; down: number; last: boolean }>();
export { BAND_NAMES };

/** the short form of a segment (`--beatmap` summary JSON; `--detail` keeps the full segments and every beat):
 *  positions as beat · tile · editor second (no angle), the music beat, the on-beat and bar start, confidences and the
 *  reasons in one line (the bar reasons only when the bar is unsure) */
export type LeanPos = { beat: number; tile: number; sec: number };
export type LeanSeg = {
  n: number; kind?: 'ramp' | 'audio'; from: LeanPos; to: LeanPos; bpm: number; bpmEnd?: number; levelBeats: number;
  onBeat: LeanPos; meter: number; downbeat: LeanPos | null; conf: Conf; barConf: Conf; why: string;
};
const leanPos = (p: Pos): LeanPos => ({ beat: p.beat, tile: p.tile, sec: p.sec });
export function leanSegment(s: BeatSeg): LeanSeg {
  const why = [...s.why, ...(s.barConf !== 'high' && s.downbeat ? s.barWhy.slice(0, 1) : [])];
  return {
    n: s.n, ...(s.kind !== 'grid' ? { kind: s.kind } : {}), from: leanPos(s.from), to: leanPos(s.to), bpm: s.bpm, ...(s.bpmEnd != null ? { bpmEnd: s.bpmEnd } : {}),
    levelBeats: s.levelBeats, onBeat: leanPos(s.onBeat), meter: s.meter, downbeat: s.downbeat ? leanPos(s.downbeat) : null,
    conf: s.conf, barConf: s.barConf, why: why.join('; '),
  };
}
