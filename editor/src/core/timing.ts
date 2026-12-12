// Floor / event timing — a port of tools/adofai_timing.py floor_times().
//   t[f]   song time (s) at which floor f is hit; t[1] = settings.offset
//   bpm[f] tile BPM on floor f (SetSpeed on the floor included)
// Event time = t[floor] + angleOffset/180 * 60/bpm[floor]; durations are beats at bpm[floor].
// Also lays the tiles out (positions in tile units) for the preview.

const EPS = 1e-4;

export type FloorTimes = { t: Float64Array; bpm: Float64Array; twirl: Uint8Array; n: number; pos: Float64Array; bpm0: number };

export function floorTimes(angleData: number[], settings: any, actions: { obj: any }[]): FloorTimes {
  const A = angleData;
  const n = A.length + 1;
  const byFloor = new Map<number, any[]>();
  for (const it of actions) {
    const a = it.obj, et = a.eventType;
    if (et !== 'SetSpeed' && et !== 'Twirl' && et !== 'Pause') continue;
    const f = a.floor | 0;
    if (!byFloor.has(f)) byFloor.set(f, []);
    byFloor.get(f)!.push(a);
  }
  let bpm = Number(settings.bpm) || 100, twirl = false;
  const t = new Float64Array(n), bpmAt = new Float64Array(n), travel = new Float64Array(n), pause = new Float64Array(n);
  const tw = new Uint8Array(n);
  let ref = 180;
  for (let k = 0; k < n; k++) {
    for (const a of byFloor.get(k) || []) {
      if (a.eventType === 'SetSpeed') {
        if ((a.speedType || 'Bpm') === 'Multiplier') bpm *= Number(a.bpmMultiplier ?? 1);
        else bpm = Number(a.beatsPerMinute ?? bpm);
      } else if (a.eventType === 'Twirl') twirl = !twirl;
      else if (a.eventType === 'Pause') pause[k] += Number(a.duration || 0);
    }
    bpmAt[k] = bpm; tw[k] = twirl ? 1 : 0;
    if (k >= A.length) break;
    const cur = A[k];
    if (k === 0) ref = 180;
    if (cur === 999) { travel[k] = 0; continue; }
    let x = (((ref - cur) % 360) + 360) % 360;
    if (twirl) x = (360 - x) % 360;
    if (x < EPS || x > 360 - EPS) x = 360;
    travel[k] = x;
    ref = k + 1 < A.length && A[k + 1] === 999 ? ((cur % 360) + 360) % 360 : (cur + 180) % 360;
  }
  const off = Number(settings.offset || 0) / 1000;
  if (n > 1) {
    t[1] = off;
    t[0] = off - (travel[0] / 180 + pause[0]) * 60 / bpmAt[0];
    for (let k = 1; k < n - 1; k++) t[k + 1] = t[k] + (travel[k] / 180 + pause[k]) * 60 / bpmAt[k];
  }
  // tile positions (1 unit = 1 tile), as scrLevelMaker places them: one tile along the exit angle; a midspin
  // (999) exits along its entry angle, so the floor after it lands on the floor before it
  const pos = new Float64Array(n * 2);
  let entry = 180;
  for (let k = 0; k < A.length; k++) {
    const ex = A[k] === 999 ? entry : A[k], r = ex * Math.PI / 180;
    pos[(k + 1) * 2] = pos[k * 2] + Math.cos(r);
    pos[(k + 1) * 2 + 1] = pos[k * 2 + 1] + Math.sin(r);
    entry = ex + 180;
  }
  return { t, bpm: bpmAt, twirl: tw, n, pos, bpm0: Number(settings.bpm) || 100 };
}

export function eventTime(ft: FloorTimes, a: any): number {
  let f = a.floor | 0;
  if (f < 0) f = 0; else if (f >= ft.n) f = ft.n - 1;
  return ft.t[f] + Number(a.angleOffset || 0) / 180 * 60 / ft.bpm[f];
}

export function durationSec(ft: FloorTimes, a: any): number {
  let f = a.floor | 0;
  if (f < 0) f = 0; else if (f >= ft.n) f = ft.n - 1;
  return Number(a.duration || 0) * 60 / ft.bpm[f];
}

// song time -> [floor, angleOffset] on the last floor hit at or before `sec`
export function timeToFloor(ft: FloorTimes, sec: number): [number, number] {
  let lo = 0, hi = ft.n - 1;
  if (sec <= ft.t[0]) return [0, 0];
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1;
    if (ft.t[mid] <= sec + 1e-9) lo = mid; else hi = mid - 1;
  }
  const deg = (sec - ft.t[lo]) * ft.bpm[lo] / 60 * 180;
  return [lo, Math.round(deg * 1e4) / 1e4];
}

// Beats are counted at the level's base BPM from floor 1 (beat 0 = floor 1 hit), i.e. song time.
// Not per-floor BPM on purpose: SetSpeed changes how fast tiles come, not the song's tempo (charts double
// the BPM for 8th-note runs), so effects that follow the music line up on base-BPM beats.
export const secToBeat = (ft: FloorTimes, s: number) => (s - ft.t[1]) * ft.bpm0 / 60;
export const beatToSec = (ft: FloorTimes, b: number) => ft.t[1] + b * 60 / ft.bpm0;

// [floor, deg] after moving `beats` (at each floor's own bpm) from `sec`
export function addBeats(ft: FloorTimes, sec: number, beats: number): [number, number] {
  const [f] = timeToFloor(ft, sec);
  return timeToFloor(ft, sec + beats * 60 / ft.bpm[f]);
}

// ------------------------------------------------------------------ storyboard chart (gen/vfxgen/timing.py)
// Straight chart, one tile per beat at meta.bpm: floor f is hit at offset + (f - 1) * secPerBeat.

export class Chart {
  bpm: number; spb: number; offset: number; floors: number; n: number; reel1: number; degPerMs: number; reelStart: number;
  constructor(meta: any) {
    this.bpm = Number(meta.bpm ?? 128);
    this.spb = 60 / this.bpm;
    this.offset = Number(meta.offsetMs ?? 0) / 1000;
    this.floors = Math.trunc(Number(meta.floors ?? 24));
    this.n = this.floors + 1;
    this.reel1 = Number(meta.reelBeatOfFloor1 ?? 1);
    this.degPerMs = 180 / (60000 / this.bpm);
    this.reelStart = Number(meta.song?.reelStartSec ?? 0);
    if (meta.secPerBeat != null && Math.abs(Number(meta.secPerBeat) - this.spb) > 1e-9) throw new Error(`meta.secPerBeat ${meta.secPerBeat} != 60/bpm ${this.spb}`);
    if (meta.degPerMs != null && Math.abs(Number(meta.degPerMs) - this.degPerMs) > 1e-9) throw new Error(`meta.degPerMs ${meta.degPerMs} != ${this.degPerMs}`);
  }
  msToDeg(ms: number) { return ms * this.degPerMs; }
  floorSec(f: number) { return this.offset + (f - 1) * this.spb; }
  reelBeat(f: number, deg = 0) { return this.reel1 - 1 + f + deg / 180; }
  reelSec(f: number, deg = 0) { return this.reelBeat(f, deg) * this.spb; }
  checkReelAlignment() { return Math.abs(this.reelStart + this.floorSec(1) - this.reelSec(1)) < 1e-6; }
}
