// Tests for the beat / bar map (`vfx chart_profile --beatmap`, src/core/beatmap.ts).
//   node editor/tests/beatmap.test.ts
// Synthetic levels built from tile travels (degrees; 180 = one tile beat), each checking one rule:
//   1) constant 120 BPM: one grid segment, music 120, on-beat at beat 0, 4/4 from beat 0, no audio -> at most "mid"
//   2) a ×2 SetSpeed run (Multiplier 2 then 0.5): same music tempo, one segment (not 240)
//   3) a real tempo change (120 -> 137): a new segment at 137
//   4) +3.5% SetSpeed on 12 tiles in a row: an acceleration ("ramp") segment, low confidence
//   5) chords on the half beats: the on-beat moves to the chords (level shift 0.5)
//   6) a Pause of 0.3 beats: the grid is re-anchored after it
//   7) song (synthetic onsets): level 240 with the song at 80 -> one music beat = 3 level beats; level 150 with the song's
//      tempo at 75 (×1/2) -> stays 150 with "high"
//   8) presses: the same press rule as chart_profile; Hold events give a warning
//   3b) a lasting tuplet ratio (×3/4, ×5/4, ×3/2) is its own segment; the song decides tuplet run or tempo change
//       (no song: kept, marked unsure); short tuplet runs are no segment; a return counts only at ×2^k
//   7b) the beat list across a tempo change (boundary beat once, its bar mark), no drift over 3000 beats
//   9) CLI: warning first, --detail lists beats inside --beats, --detail without --beatmap is an error, JSON shape,
//      caps (40 segments, 400 beats, --all), --beatmap with window options is an error
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { AdofaiDoc } from '../src/core/doc.ts';
import { floorTimes, secToBeat } from '../src/core/timing.ts';
import { beatMap, BEATMAP_WARNING } from '../src/core/beatmap.ts';
import { chartProfile } from '../src/core/chartprofile.ts';
import { audioShift } from '../src/core/audio.ts';
import { runVfx } from '../cli/vfx.ts';
const r3 = (x: number) => Math.round(x * 1000) / 1000;

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ED = path.resolve(HERE, '..'), STUDY = path.resolve(ED, '..');
const ROOT = path.join(STUDY, 'work', '_bmtest');
let failN = 0;
const ok = (c: boolean, msg: string, detail?: any) => { console.log((c ? 'ok   ' : 'FAIL ') + msg + (!c && detail !== undefined ? ` — ${JSON.stringify(detail).slice(0, 400)}` : '')); if (!c) failN++; };
const near = (a: number, b: number, e = 1e-3) => Math.abs(a - b) <= e;

/** angleData from tile travels (degrees, no twirl): travel x from the tile before = angle (entry - x) */
function anglesOf(travels: number[]): number[] {
  const A: number[] = []; let ref = 180;
  for (const x of travels) { const cur = (((ref - x) % 360) + 360) % 360; A.push(cur); ref = (cur + 180) % 360; }
  return A;
}
function level(travels: number[], actions: any[] = [], bpm = 120) {
  return { angleData: anglesOf(travels), settings: { version: 15, bpm, offset: 0, pitch: 100, songFilename: '', separateCountdownTime: 'Enabled' }, actions, decorations: [] };
}
function run(lv: any, audio: any = null, extra: any = {}) {
  const doc = new AdofaiDoc(JSON.stringify(lv)), ft = floorTimes(doc.angleData, doc.settings, doc.actions);
  return { doc, ft, M: beatMap(doc, ft, { audio, ...extra }) };
}
const straight = (n: number) => Array(n).fill(180);
const ev = (floor: number, eventType: string, o: Record<string, any> = {}) => ({ floor, eventType, ...o });
/** synthetic song features: onsets (editor seconds, shifted onto the song clock), low band, a given tempo */
function song(ft: any, settings: any, times: number[], tempo: number, dur: number) {
  const sh = audioShift(ft, settings).shift;
  const onT = Float32Array.from(times.map((t) => t + sh));
  return { F: { onT, onS: Float32Array.from(times.map(() => 1)), onB: Uint8Array.from(times.map(() => 0)), tempo: { bpm: tempo, conf: 1, acfBpm: tempo }, duration: dur + sh } as any, report: null };
}

fs.rmSync(ROOT, { recursive: true, force: true });
fs.mkdirSync(ROOT, { recursive: true });
try {
  // ---------------------------------------------------------------- 1. constant tempo
  {
    const { M } = run(level(straight(64), [2, 6, 10, 14, 18, 22].map((f) => ev(f, 'Flash'))));
    const s = M.segments[0];
    ok(M.warning === BEATMAP_WARNING && /^추정값이다/.test(M.warning), '1 the warning is part of every result');
    ok(M.segments.length === 1 && s.kind === 'grid' && near(s.bpm, 120) && near(s.levelBeats, 1), '1 constant 120: one grid segment at 120, 1 level beat per beat', M.segments);
    ok(near(s.onBeat.beat, 0) && s.onBeat.tile === 1 && s.levelShift === 0, '1 on-beat at beat 0 (tile 1)', s.onBeat);
    ok(s.meter === 4 && s.downbeat != null && near(s.downbeat.beat, 1) && s.barBeats === 4, '1 4/4, bar start on beat 1 where the Flash events are (not the tile-1 default)', [s.meter, s.downbeat, s.barBeats]);
    const N = run(level(straight(64))).M.segments[0];
    ok(N.barConf === 'low', '1 no accent evidence at all: bar confidence low', [N.barConf, N.barWhy]);
    ok(s.conf !== 'high' && M.music.why.some((w) => /오디오 없이/.test(w)), '1 no song: never "high", and it says why', [s.conf, M.music.why]);
    ok(s.fit === 1 && s.presses === 64, '1 all presses on the grid', [s.fit, s.presses]);
    ok(!M.beats, '1 no beat list without detail');
    const D = run(level(straight(64)), null, { detail: true, from: 8, to: 16 }).M;
    ok(D.beats!.length === 8 && near(D.beats![0].beat, 8) && D.beats!.every((b) => b.tile === Math.round(b.beat) + 1), '1 detail: beats 8..15 with their tiles', D.beats);
  }
  // ---------------------------------------------------------------- 2. ×2 trick keeps the music tempo
  {
    const { M } = run(level([...straight(20), ...straight(16), ...straight(20)], [ev(20, 'SetSpeed', { speedType: 'Multiplier', bpmMultiplier: 2 }), ev(36, 'SetSpeed', { speedType: 'Multiplier', bpmMultiplier: 0.5 })]));
    ok(M.segments.length === 1 && near(M.segments[0].bpm, 120), '2 ×2 run: one segment, music stays 120', M.segments.map((s) => [s.from.beat, s.bpm]));
  }
  // ---------------------------------------------------------------- 3. real tempo change
  {
    const { M } = run(level(straight(80), [ev(40, 'SetSpeed', { speedType: 'Bpm', beatsPerMinute: 137 })]));
    const b = M.segments.map((s) => s.bpm);
    ok(M.segments.length === 2 && near(b[0], 120) && near(b[1], 137) && near(M.segments[1].from.beat, 39), '3 120 -> 137: a new segment at the speed tile (beat 39)', M.segments.map((s) => [s.from.beat, s.bpm]));
    ok(M.segments[1].why.includes('빠르기 바뀜'), '3 the reason says the tempo changed', M.segments[1].why);
  }
  // ---------------------------------------------------------------- 3w. ornamented rhythm: the tile beat wobbles 89 / 91 around 90
  {
    // 90 for 40 tiles, then 6-tile pieces alternating 89 / 91 (12 pieces), then 90 again for 40 tiles
    const acts: any[] = []; for (let k = 0; k < 12; k++) acts.push(ev(40 + 6 * k, 'SetSpeed', { speedType: 'Bpm', beatsPerMinute: k % 2 ? 91 : 89 }));
    acts.push(ev(112, 'SetSpeed', { speedType: 'Bpm', beatsPerMinute: 90 }));
    const { M } = run(level(straight(152), acts, 90));
    const m = M.segments.find((s) => s.why.some((w) => /장식 리듬으로 박 격자가 흔들려 12구간을 합침/.test(w)));
    ok(M.segments.length === 3 && !!m && near(m.bpm, 90, 0.6) && near(m.from.beat, 39, 0.01) && near(m.to.beat, 111, 1.5), '3w 89/91/89 … pieces: merged into one segment near 90 with the reason', M.segments.map((s) => [s.from.beat, s.to.beat, s.bpm, s.why]));
    // with the song at 90: the merged segment takes the song's tempo exactly
    const lv = level(straight(152), acts, 90), d0 = new AdofaiDoc(JSON.stringify(lv)), f0 = floorTimes(d0.angleData, d0.settings, d0.actions);
    const on: number[] = []; for (let t = 0; t < f0.t[f0.n - 1]; t += 60 / 90) on.push(t);
    const A = run(lv, song(f0, d0.settings, on, 90, f0.t[f0.n - 1] + 1)).M;
    const ma = A.segments.find((s) => s.why.some((w) => /합침\(90 BPM\)/.test(w)));
    ok(!!ma && ma.bpm === 90, '3w with the song at 90: merged at the song tempo', A.segments.map((s) => [s.from.beat, s.bpm, s.why]));
    // a steady move (86 -> 87 -> 88 -> 89, each held 6 tiles) is a tempo change, not ornament: no merge
    const st: any[] = [86, 87, 88, 89].map((b, k) => ev(40 + 6 * k, 'SetSpeed', { speedType: 'Bpm', beatsPerMinute: b }));
    const S = run(level(straight(120), st, 90)).M;
    ok(!S.segments.some((s) => s.why.some((w) => /합침/.test(w))), '3w a steady 86→89 move is not merged', S.segments.map((s) => [s.from.beat, s.bpm]));
    // 120 <-> 137 pieces are real tempo changes (14% apart): never merged
    const big: any[] = []; for (let k = 0; k < 8; k++) big.push(ev(20 + 6 * k, 'SetSpeed', { speedType: 'Bpm', beatsPerMinute: k % 2 ? 120 : 137 }));
    const B2 = run(level(straight(100), big)).M;
    ok(!B2.segments.some((s) => s.why.some((w) => /합침/.test(w))), '3w 120/137 alternation (beyond ±3%) is not merged', B2.segments.map((s) => [s.from.beat, s.bpm]));
  }
  // ---------------------------------------------------------------- 3b. lasting ×3/4 ×5/4 ×3/2 changes split; short tuplet runs and ×2 returns do not
  {
    for (const to of [90, 150, 180]) {
      const lv = level(straight(120), [ev(40, 'SetSpeed', { speedType: 'Bpm', beatsPerMinute: to })]);
      const { M, doc, ft } = run(lv), t2 = M.segments[1];
      ok(M.segments.length === 2 && near(t2.bpm, 120) && t2.fit === 1 && t2.conf !== 'high' && t2.why.some((w) => /잇단 리듬으로 셈.*--with-audio/.test(w)), `3b 120 -> ${to} for 80 tiles, no song: kept at 120 as a tuplet run, marked unsure`, [t2.bpm, t2.fit, t2.conf, t2.why]);
      // the song: 120 until tile 40, then ${to}
      const on: number[] = []; for (let t = ft.t[1]; t < ft.t[40]; t += 0.5) on.push(t); for (let t = ft.t[40]; t < ft.t[ft.n - 1]; t += 60 / to) on.push(t);
      const A = beatMap(doc, ft, { audio: song(ft, doc.settings, on, 120, ft.t[ft.n - 1] + 1) }).segments.filter((x) => x.kind === 'grid'), a2 = A[A.length - 1];
      const q = Math.log2(a2.bpm / to);
      ok(Math.abs(q - Math.round(q)) < 1e-3 && a2.why.some((w) => /곡이 빠르기 변화로 봄/.test(w)), `3b 120 -> ${to}, song changes too: a new tempo ${to}`, A.map((x) => [x.from.beat, x.bpm, x.why]));
      const on2: number[] = []; for (let t = ft.t[1]; t < ft.t[ft.n - 1]; t += 0.5) on2.push(t);
      const K = beatMap(doc, ft, { audio: song(ft, doc.settings, on2, 120, ft.t[ft.n - 1] + 1) }).segments.filter((x) => x.kind === 'grid'), k2 = K[K.length - 1];
      ok(near(k2.bpm, 120) && k2.why.some((w) => /곡은 같은 빠르기/.test(w)), `3b 120 -> ${to}, song stays at 120: a tuplet run`, K.map((x) => [x.from.beat, x.bpm, x.why]));
    }
    const { M } = run(level(straight(80), [ev(30, 'SetSpeed', { speedType: 'Multiplier', bpmMultiplier: 1.25 }), ev(40, 'SetSpeed', { speedType: 'Multiplier', bpmMultiplier: 0.8 })]));
    ok(M.segments.length === 1 && near(M.segments[0].bpm, 120), '3b ×5/4 for 10 tiles (8 beats) then back (quintuplets): one 120 segment', M.segments.map((x) => [x.from.beat, x.bpm]));
    const B = run(level(straight(120), [ev(40, 'SetSpeed', { speedType: 'Bpm', beatsPerMinute: 137 }), ev(80, 'SetSpeed', { speedType: 'Bpm', beatsPerMinute: 160 })])).M;
    ok(B.segments.length === 3 && near(B.segments[2].bpm, 160) && B.segments[2].meter === 4, '3b 120 -> 137 -> 160: the last part is 160, not "back at 120" (4:3)', B.segments.map((x) => [x.from.beat, x.bpm, x.meter]));
    const C = run(level(straight(120), [ev(40, 'SetSpeed', { speedType: 'Bpm', beatsPerMinute: 137 }), ev(80, 'SetSpeed', { speedType: 'Bpm', beatsPerMinute: 240 })])).M;
    ok(near(C.segments[C.segments.length - 1].bpm, 120), '3b 120 -> 137 -> 240: back at 120 (×2)', C.segments.map((x) => [x.from.beat, x.bpm]));
  }
  // ---------------------------------------------------------------- 4. acceleration
  {
    const acts = [] as any[]; let bpm = 120;
    for (let f = 30; f < 42; f++) { bpm *= 1.035; acts.push(ev(f, 'SetSpeed', { speedType: 'Bpm', beatsPerMinute: bpm })); }
    const { M } = run(level(straight(80), acts));
    const r = M.segments.find((s) => s.kind === 'ramp');
    ok(!!r && r.conf === 'low' && r.bpmEnd! > r.bpm && r.why.some((w) => /가속/.test(w)), '4 +3.5% × 12: a ramp segment, low, speeding up', M.segments.map((s) => [s.kind, s.from.beat, s.bpm, s.bpmEnd]));
    ok(M.segments[M.segments.length - 1].kind === 'grid' && near(M.segments[M.segments.length - 1].bpm, bpm, 0.05), '4 after the ramp: a grid at the end tempo', M.segments.map((s) => s.bpm));
    for (const rate of [1.04, 1.03, 1 / 1.04]) {
      const acts2 = [] as any[]; let b2 = 120;
      for (let f = 30; f < 42; f++) { b2 *= rate; acts2.push(ev(f, 'SetSpeed', { speedType: 'Bpm', beatsPerMinute: b2 })); }
      const R = run(level(straight(80), acts2)).M, end = R.segments[R.segments.length - 1];
      ok(R.segments.some((x) => x.kind === 'ramp') && end.kind === 'grid' && near(end.bpm, b2, 0.05) && end.fit === 1, `4 ramp ×${r3(rate)}^12: end grid at ${r3(b2)}`, R.segments.map((x) => [x.kind, x.bpm, x.fit]));
    }
    // a ramp right at the start of a level with an offset: beats still start on tile 1
    const acts3 = [] as any[]; let b3 = 120;
    for (let f = 1; f < 14; f++) { b3 *= 1.04; acts3.push(ev(f, 'SetSpeed', { speedType: 'Bpm', beatsPerMinute: b3 })); }
    const lv3 = level(straight(40), acts3); lv3.settings.offset = 250;
    const R3 = run(lv3, null, { detail: true }).M;
    ok(R3.segments[0].kind === 'ramp' && near(R3.segments[0].onBeat.beat, 0) && R3.beats![0].tile === 1 && R3.beats![0].deg === 0, '4 ramp at the start, offset 250: first beat on tile 1', [R3.segments[0].onBeat, R3.beats!.slice(0, 2)]);
  }
  // ---------------------------------------------------------------- 5. chords mark the beat
  {
    const tr = [180]; for (let k = 0; k < 40; k++) tr.push(90, 5, 85);   // press at 0, then chord at k+0.5, single at k+1
    const { M } = run(level(tr));
    const s = M.segments[0];
    ok(M.segments.length === 1 && near(s.bpm, 120) && near(s.levelShift, 0.5, 0.01) && near(s.onBeat.beat % 1, 0.5, 0.01), '5 chords on the half beats: on-beat moves to them (+0.5)', [s.onBeat, s.levelShift, s.why]);
  }
  // ---------------------------------------------------------------- 6. Pause re-anchors the grid
  {
    const { M } = run(level(straight(64), [ev(30, 'Pause', { duration: 0.3 })]));
    const r = M.segments[M.segments.length - 1];
    ok(M.segments.length === 2 && r.why.some((w) => /다시 잡음/.test(w)) && near(((r.onBeat.beat % 1) + 1) % 1, 0.3, 0.01), '6 Pause 0.3: second segment re-anchored, beats at .3', M.segments.map((s) => [s.from.beat, s.onBeat.beat, s.why]));
    const H = run(level(straight(64), [ev(30, 'Pause', { duration: 0.5 })])).M;
    ok(H.segments.length === 2 && near(H.segments[0].onBeat.beat, 0) && near(((H.segments[1].onBeat.beat % 1) + 1) % 1, 0.5, 0.01), '6 Pause 0.5 (on the 1/48 grid): re-anchored too, tiles before it stay on beat 0', H.segments.map((s) => [s.from.beat, s.onBeat.beat]));
    const W = run(level(straight(64), [ev(30, 'Pause', { duration: 2 })])).M;
    ok(W.segments.length === 1, '6 Pause of whole beats: no re-anchor', W.segments.map((s) => s.from.beat));
  }
  // ---------------------------------------------------------------- 7. the song decides ×3, keeps ×2
  {
    const lv = level(straight(240), [], 240), doc = new AdofaiDoc(JSON.stringify(lv)), ft = floorTimes(doc.angleData, doc.settings, doc.actions);
    const beats: number[] = []; for (let t = ft.t[1]; t < ft.t[ft.n - 1]; t += 0.75) beats.push(t);
    const M = beatMap(doc, ft, { audio: song(ft, doc.settings, beats, 80, ft.t[ft.n - 1] + 1) });
    const s = M.segments.find((x) => x.kind === 'grid')!;
    ok(M.music.multiple === 3 && near(s.bpm, 80) && near(s.levelBeats, 3) && s.barBeats === 12, '7 level 240, song 80: music beat = 3 level beats, bar = 12 level beats', [M.music, s.bpm, s.barBeats]);
    ok(M.audio.used && s.why.some((w) => /채보·오디오 일치/.test(w)), '7 on-beat checked on the onsets', s.why);
    const lv2 = level(straight(128), [], 150), doc2 = new AdofaiDoc(JSON.stringify(lv2)), ft2 = floorTimes(doc2.angleData, doc2.settings, doc2.actions);
    const b2: number[] = []; for (let t = ft2.t[1]; t < ft2.t[ft2.n - 1]; t += 0.4) b2.push(t);
    const M2 = beatMap(doc2, ft2, { audio: song(ft2, doc2.settings, b2, 75, ft2.t[ft2.n - 1] + 1) });
    ok(M2.music.multiple === 1 && near(M2.segments.find((x) => x.kind === 'grid')!.bpm, 150) && M2.music.conf === 'mid' && /미확인/.test(M2.music.why[0]), '7 level 150, song tempo 75: stays 150, but beat / half beat unsure (mid)', M2.music);
    ok(M2.segments.every((x) => x.conf !== 'high'), '7 song tempo at ½: no "high" segment', M2.segments.map((x) => [x.kind, x.conf]));
    const M5 = beatMap(doc2, ft2, { audio: song(ft2, doc2.settings, b2, 150, ft2.t[ft2.n - 1] + 1) });
    ok(M5.music.conf === 'high' && M5.segments.some((x) => x.conf === 'high'), '7 chart and song agree on 150: "high"', [M5.music, M5.segments.map((x) => [x.kind, x.conf, x.why])]);
    const b4: number[] = []; for (let t = ft.t[1]; t < ft.t[ft.n - 1]; t += 0.375) b4.push(t);
    const M4 = beatMap(doc, ft, { audio: song(ft, doc.settings, b4, 160, ft.t[ft.n - 1] + 1) });
    ok(M4.music.multiple === 1 && M4.music.why.some((w) => /모호/.test(w)), '7 level 240, song 160 (3:2): not a triplet chart, level BPM kept and marked unsure', M4.music);
    ok(M.segments.every((x) => x.levelShift >= 0 && x.levelShift < 1), '7 levelShift stays in 0..1');
    // a song longer than the chart: the part after the last press is an audio-only segment
    const M3 = beatMap(doc2, ft2, { audio: song(ft2, doc2.settings, [...b2, ...Array.from({ length: 40 }, (_, i) => ft2.t[ft2.n - 1] + 0.4 * (i + 1))], 75, ft2.t[ft2.n - 1] + 17) });
    const tail = M3.segments[M3.segments.length - 1];
    ok(tail.kind === 'audio' && tail.presses === 0 && tail.why.some((w) => /채보 없음/.test(w)), '7 song after the chart: an audio-only segment', tail);
  }
  // ---------------------------------------------------------------- 7b. beat list across a tempo change
  {
    const { M } = run(level(straight(160), [ev(64, 'SetSpeed', { speedType: 'Bpm', beatsPerMinute: 137 }), ...[1, 5, 9, 13, 17, 21, 25].map((f) => ev(f, 'Flash')), ...[65, 69, 73, 77, 81, 85, 89].map((f) => ev(f, 'Flash'))]), null, { detail: true });
    const bs = M.beats!, s2 = M.segments[1];
    const at = bs.find((b) => Math.abs(b.sec - s2.from.sec) < 0.01);
    ok(!!at && at.seg === 2 && at.bar === (s2.downbeat != null && Math.abs(s2.downbeat.sec - s2.from.sec) < 0.01), '7b the boundary beat is listed once, as the new segment\'s (with its bar mark)', [at, s2.downbeat]);
    ok(bs.every((b, i) => i === 0 || b.sec > bs[i - 1].sec + 0.01), '7b beats strictly increasing, no duplicates');
    const last = bs[bs.length - 1], segL = M.segments[M.segments.length - 1];
    ok(near(last.sec, segL.to.sec) && segL.to.deg === 0, '7b the list ends on the last press, the segment end is the last press (no fake angle)', [last, segL.to]);
    // drift: a long constant level, the 3000th beat is still exactly on its tile
    const L = run(level(straight(3001)), null, { detail: true }).M;
    ok(L.beats!.length === 3001 && L.beats![3000].tile === 3001 && L.beats![3000].deg === 0, '7b no drift over 3000 beats', L.beats![3000]);
  }
  // ---------------------------------------------------------------- 8. presses shared with chart_profile, Hold warning
  {
    const lv = level([...straight(20), 999, 180, ...straight(20)]);
    const { doc, ft, M } = run(lv);
    const P = chartProfile(doc, ft, { noCamera: true });
    ok(M.level.presses === P.level.hits, '8 same presses as chart_profile (midspin pass not counted)', [M.level.presses, P.level.hits]);
    const H = run(level(straight(20), [ev(5, 'Hold', { duration: 1 })])).M;
    ok(H.warnings.some((w) => /Hold/.test(w)), '8 Hold: warning that the timing ignores it', H.warnings);
  }
  // ---------------------------------------------------------------- 9. CLI
  {
    const dir = path.join(ROOT, 'cli'); fs.mkdirSync(dir);
    const lv = path.join(dir, 'level.adofai');
    fs.writeFileSync(lv, JSON.stringify(level(straight(64), [ev(1, 'Flash'), ev(17, 'Flash'), ev(33, 'Flash')]), null, 1));
    const before = fs.readFileSync(lv, 'utf8');
    const t = await runVfx(['chart_profile', lv, '--beatmap'], { cwd: ED });
    ok(t.code === 0 && t.out.split('\n')[0] === `주의: ${BEATMAP_WARNING}` && /음악BPM/.test(t.out) && /--detail/.test(t.out), '9 text: warning on the first line, table, detail hint', t.out.slice(0, 300));
    ok(t.out.split('\n').length < 15, '9 summary stays short', t.out.split('\n').length);
    const d = await runVfx(['chart_profile', lv, '--beatmap', '--detail', '--beats', '8-16'], { cwd: ED });
    ok(d.code === 0 && /\| 8 9 10 11/.test(d.out) && /박 8개/.test(d.out), '9 --detail: the beats of 8-16 with bar marks', d.out);
    const e = await runVfx(['chart_profile', lv, '--detail'], { cwd: ED });
    ok(e.code !== 0 && /--beatmap/.test(e.out + e.err), '9 --detail without --beatmap is an error', e.out + e.err);
    const j = await runVfx(['chart_profile', lv, '--beatmap', '--json'], { cwd: ED });
    const J = JSON.parse(j.out);
    ok(J.ok && J.beatmap?.warning === BEATMAP_WARNING && J.beatmap.segments.length === 1 && !J.windows, '9 JSON: beatmap only (no chart windows)', Object.keys(J));
    const s0 = J.beatmap.segments[0], leanKeys = ['n', 'from', 'to', 'bpm', 'levelBeats', 'onBeat', 'meter', 'downbeat', 'conf', 'barConf', 'why'];
    ok(Object.keys(s0).join() === leanKeys.join() && typeof s0.why === 'string' && Object.keys(s0.from).join() === 'beat,tile,sec' && s0.downbeat && Object.keys(s0.downbeat).join() === 'beat,tile,sec',
      '9 JSON summary: lean segments (positions beat·tile·sec, one-line why)', s0);
    const jdet = JSON.parse((await runVfx(['chart_profile', lv, '--beatmap', '--detail', '--json'], { cwd: ED })).out);
    ok(Array.isArray(jdet.beatmap.segments[0].why) && 'fit' in jdet.beatmap.segments[0] && 'deg' in jdet.beatmap.segments[0].from && jdet.beatmap.beats.length > 0, '9 JSON --detail: full segments and every beat', Object.keys(jdet.beatmap.segments[0]));
    const a = await runVfx(['chart_profile', lv, '--beatmap', '--with-audio'], { cwd: ED });
    ok(a.code === 0 && /곡 분석 실패, 채보만/.test(a.out), '9 --with-audio without a song: chart only, says so', a.out.slice(0, 300));
    const b1 = await runVfx(['chart_profile', lv, '--beatmap', '--by', 'section'], { cwd: ED });
    ok(b1.code !== 0 && /함께 쓰지 않습니다/.test(b1.out + b1.err), '9 --beatmap with --by is an error', b1.out + b1.err);
    const lv2 = path.join(dir, 'long.adofai');
    const acts: any[] = []; for (let f = 20; f < 2000; f += 20) acts.push(ev(f, 'SetSpeed', { speedType: 'Bpm', beatsPerMinute: f % 40 ? 137 : 120 }));
    fs.writeFileSync(lv2, JSON.stringify(level(straight(2000), acts)));
    const jl = JSON.parse((await runVfx(['chart_profile', lv2, '--beatmap', '--json'], { cwd: ED })).out);
    ok(jl.beatmap.segments.length === 40 && jl.beatmap.segmentsTotal > 40 && /--all/.test(jl.beatmap.truncated), '9 JSON summary capped at 40 segments with the total and a hint', [jl.beatmap.segments.length, jl.beatmap.segmentsTotal]);
    const jd = JSON.parse((await runVfx(['chart_profile', lv2, '--beatmap', '--detail', '--json'], { cwd: ED })).out);
    ok(jd.beatmap.beats.length === 400 && jd.beatmap.beatsTotal > 400, '9 JSON detail capped at 400 beats', [jd.beatmap.beats.length, jd.beatmap.beatsTotal]);
    const ja = JSON.parse((await runVfx(['chart_profile', lv2, '--beatmap', '--detail', '--json', '--all'], { cwd: ED })).out);
    ok(ja.beatmap.beats.length === ja.beatmap.beats.length && !ja.beatmap.truncated && ja.beatmap.segments.length > 40, '9 --all lifts both caps');
    ok(fs.readFileSync(lv, 'utf8') === before, '9 the level is not changed');
    // the time units line up with vfx's beat axis
    const doc = new AdofaiDoc(before), ft = floorTimes(doc.angleData, doc.settings, doc.actions);
    ok(J.beatmap.segments[0].onBeat.sec === Math.round(ft.t[1] * 1000) / 1000 && near(secToBeat(ft, J.beatmap.segments[0].onBeat.sec), J.beatmap.segments[0].onBeat.beat), '9 sec / beat of a position agree with timing.ts');
  }
} finally {
  fs.rmSync(ROOT, { recursive: true, force: true });
}
console.log(failN ? `\n${failN} FAILED` : '\nall ok');
if (failN) process.exitCode = 1;
