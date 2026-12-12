// Song analysis for effects work: sections, energy flow, frequency bands, onsets and a beat-sync check
// against the level's tiles. No dependencies; the caller decodes the song to mono PCM (the CLI uses ffmpeg).
//
// Two stages:
//   computeFeatures(pcm, sr)  -> Features   audio only (cached by the CLI per song file hash)
//   analyzeLevel(feat, level) -> AudioReport  puts the features on the level's clock
//
// Clocks. Everything the report prints uses the shared core clock (timing.ts): editor seconds (tile 1 = settings.offset),
// beats at the level's base BPM (beat 0 = the moment tile 1 is hit). The song file's own clock is
//   audio seconds = editor seconds + shift
// where shift comes from the countdown rule in scrConductor/scrLevelMaker: with separateCountdownTime (the default)
// tile 1 sounds at offset + (floor-0 time - one crotchet), which is exactly the offset for a straight first tile;
// without it the 4-tick countdown is part of the song, so tile 1 sounds 3 crotchets + the floor-0 time later.
// Pitch speeds the song and the tiles up together (entryTimePitchAdj = entryTime / pitch), so it does not move the
// tiles on the song file's clock; it only changes real playback time (audio seconds / pitch) and the heard BPM.

import { RealFFT, hann, kWeighting, melBank, percentile, mean, wmedian, db } from './dsp.ts';
import { secToBeat, beatToSec, timeToFloor, eventTime } from './timing.ts';
import type { FloorTimes } from './timing.ts';
import { laneOf } from './describe.ts';

export const AUDIO_VERSION = 5;
export const SR = 44100, NFFT = 2048, HOP = 256, NMEL = 64, FINE = 64;
export const MEL_LO = 30, MEL_HI = 16000;
export const BAND_EDGES = { low: [20, 150], mid: [150, 5000], high: [5000, 20000] } as const;
export const BAND_NAMES = ['low', 'mid', 'high'] as const;
const MEL_RANGE = 90;   // dB kept in the quantised mel spectrogram

export type Features = {
  version: number; sr: number; hop: number; nfft: number; fine: number; nmel: number;
  samples: number; duration: number; frames: number; fps: number;
  blkMs: Float32Array;        // mean square per hop block (raw)
  blkK: Float32Array;         // mean square per hop block, K-weighted (loudness)
  band: Float32Array[];       // [low, mid, high] power per frame
  flux: Float32Array;         // spectral flux (log-mel, max-filtered), normalised: p99 = 1
  bandFlux: Float32Array[];   // per band, normalised the same way
  mel: Uint8Array;            // frames × nmel, dB quantised over MEL_RANGE below melTop
  melTop: number;
  fineEnv: Float32Array;      // log10 energy per FINE samples of the pre-emphasised signal
  onT: Float32Array;          // onset times (audio seconds)
  onS: Float32Array;          // onset strength (normalised flux, ~0..1+)
  onB: Uint8Array;            // dominant band 0 low 1 mid 2 high
  tempo: { bpm: number; conf: number; acfBpm: number };
};

// ------------------------------------------------------------------ features (audio only)

/** pcm: mono mix for everything; channels (optional): the original channels, whose K-weighted powers are summed for
 *  the loudness (BS.1770 sums channel powers; a mono mix of a stereo song reads 3–6 dB low) */
export function computeFeatures(pcm: Float32Array, sr = SR, channels?: Float32Array[], progress?: (p: number) => void): Features {
  const n = pcm.length, frames = Math.max(1, Math.ceil(n / HOP)), fps = sr / HOP;
  // block energies (raw and K-weighted)
  const blkMs = new Float32Array(frames), blkK = new Float32Array(frames);
  for (let j = 0; j < frames; j++) {
    let a = 0; const e = Math.min(n, (j + 1) * HOP);
    for (let i = j * HOP; i < e; i++) a += pcm[i] * pcm[i];
    blkMs[j] = a / Math.max(1, e - j * HOP);
  }
  const kw = new Float32Array(n);
  for (const ch of channels && channels.length ? channels : [pcm]) {
    const [kShelf, kHp] = kWeighting(sr);
    kShelf.run(ch, kw); kHp.run(kw, kw);
    for (let j = 0; j < frames; j++) {
      let b = 0; const e = Math.min(n, (j + 1) * HOP);
      for (let i = j * HOP; i < e; i++) b += kw[i] * kw[i];
      blkK[j] += b / Math.max(1, e - j * HOP);
    }
  }
  // fine onset envelope: pre-emphasised energy per FINE samples (~1.5 ms)
  const nFine = Math.max(1, Math.ceil(n / FINE)), fineEnv = new Float32Array(nFine);
  { let prev = 0;
    for (let j = 0; j < nFine; j++) {
      let a = 0; const e = Math.min(n, (j + 1) * FINE);
      for (let i = j * FINE; i < e; i++) { const y = pcm[i] - 0.9 * prev; prev = pcm[i]; a += y * y; }
      fineEnv[j] = Math.log10(a / FINE + 1e-12);
    } }
  // STFT
  const fft = new RealFFT(NFFT), win = hann(NFFT), frame = new Float64Array(NFFT), P = new Float64Array(NFFT / 2 + 1);
  let sw = 0; for (const v of win) sw += v;
  const norm = 4 / (sw * sw);                       // full-scale sine -> ~1 in its bin
  const hzBin = sr / NFFT, bins = NFFT / 2 + 1;
  const bandBins = BAND_NAMES.map((b) => [Math.max(1, Math.ceil(BAND_EDGES[b][0] / hzBin)), Math.min(bins - 1, Math.floor(BAND_EDGES[b][1] / hzBin))]);
  const mb = melBank(NMEL, NFFT, sr, MEL_LO, Math.min(MEL_HI, sr / 2 - 1));
  const melBand = mb.center.map((c) => (c < BAND_EDGES.low[1] ? 0 : c < BAND_EDGES.mid[1] ? 1 : 2));
  const melCount = [0, 0, 0]; for (const b of melBand) melCount[b]++;
  const band = [new Float32Array(frames), new Float32Array(frames), new Float32Array(frames)];
  const melDb = new Float32Array(frames * NMEL);
  const flux = new Float32Array(frames), bandFlux = [new Float32Array(frames), new Float32Array(frames), new Float32Array(frames)];
  const LAG = 2, hist: Float64Array[] = [0, 1, 2].map(() => new Float64Array(NMEL));   // log-mel of the last frames (ring)
  const half = NFFT / 2;
  for (let f = 0; f < frames; f++) {
    if (progress && (f & 2047) === 0) progress(0.05 + 0.85 * f / frames);
    const c = f * HOP;
    for (let i = 0; i < NFFT; i++) { const s = c - half + i; frame[i] = s >= 0 && s < n ? pcm[s] * win[i] : 0; }
    fft.power(frame, P);
    for (let k = 0; k < bins; k++) P[k] *= norm;
    for (let b = 0; b < 3; b++) { let s = 0; for (let k = bandBins[b][0]; k <= bandBins[b][1]; k++) s += P[k]; band[b][f] = s; }
    const cur = hist[f % 3], old = hist[(f + 3 - LAG) % 3];
    for (let m = 0; m < NMEL; m++) {
      let s = 0; const w = mb.w[m];
      for (let k = mb.lo[m], q = 0; k <= mb.hi[m]; k++, q++) s += P[k] * w[q];
      melDb[f * NMEL + m] = db(s);
      cur[m] = Math.log10(1 + 1e5 * s);
    }
    if (f >= LAG) {
      let tot = 0; const bt = [0, 0, 0];
      for (let m = 0; m < NMEL; m++) {
        const ref = Math.max(old[m], m > 0 ? old[m - 1] : -Infinity, m + 1 < NMEL ? old[m + 1] : -Infinity);   // max filter (vibrato)
        const d = cur[m] - ref;
        if (d > 0) { tot += d; bt[melBand[m]] += d; }
      }
      flux[f] = tot;
      for (let b = 0; b < 3; b++) bandFlux[b][f] = melCount[b] ? bt[b] / melCount[b] : 0;
    }
  }
  const normalise = (x: Float32Array) => { const p = percentile(x, 99) || 1; for (let i = 0; i < x.length; i++) x[i] /= p; };
  normalise(flux); for (const x of bandFlux) normalise(x);
  // quantised mel spectrogram
  let melTop = -Infinity; for (let i = 0; i < melDb.length; i++) if (melDb[i] > melTop) melTop = melDb[i];
  if (!isFinite(melTop)) melTop = 0;
  const mel = new Uint8Array(melDb.length);
  for (let i = 0; i < melDb.length; i++) mel[i] = Math.max(0, Math.min(255, Math.round((melDb[i] - (melTop - MEL_RANGE)) / MEL_RANGE * 255)));
  // onsets
  const pk = pickPeaks(flux, { preMax: 3, postMax: 3, preAvg: 17, postAvg: 4, delta: 0.06, floor: 0.05, minGap: 4 });
  const onT: number[] = [], onS: number[] = [], onB: number[] = [];
  for (const f of pk) {
    onT.push(refineOnset(fineEnv, f, sr));
    onS.push(flux[f]);
    const v = [0, 1, 2].map((b) => bandFlux[b][f] + bandFlux[b][Math.min(frames - 1, f + 1)]);
    onB.push(v[0] >= v[1] && v[0] >= v[2] ? 0 : v[2] >= v[1] ? 2 : 1);
  }
  for (let i = onT.length - 1; i > 0; i--) if (onT[i] - onT[i - 1] < 0.010) { const k = onS[i] > onS[i - 1] ? i - 1 : i; onT.splice(k, 1); onS.splice(k, 1); onB.splice(k, 1); }
  const feat: Features = {
    version: AUDIO_VERSION, sr, hop: HOP, nfft: NFFT, fine: FINE, nmel: NMEL, samples: n, duration: n / sr, frames, fps,
    blkMs, blkK, band, flux, bandFlux, mel, melTop, fineEnv,
    onT: Float32Array.from(onT), onS: Float32Array.from(onS), onB: Uint8Array.from(onB), tempo: { bpm: 0, conf: 0, acfBpm: 0 },
  };
  feat.tempo = estimateTempo(feat);
  return feat;
}

type PeakOpts = { preMax: number; postMax: number; preAvg: number; postAvg: number; delta: number; floor: number; minGap: number };
/** onset-style peak picking (local max above a moving average + delta), indices in order */
export function pickPeaks(x: Float32Array, o: PeakOpts): number[] {
  const out: number[] = [], n = x.length;
  // prefix sums for the moving average
  const cs = new Float64Array(n + 1); for (let i = 0; i < n; i++) cs[i + 1] = cs[i] + x[i];
  let last = -1e9;
  for (let i = 0; i < n; i++) {
    const v = x[i];
    if (v < o.floor) continue;
    let ok = true;
    for (let j = Math.max(0, i - o.preMax); j <= Math.min(n - 1, i + o.postMax); j++) if (x[j] > v || (x[j] === v && j < i)) { ok = false; break; }
    if (!ok) continue;
    const a = Math.max(0, i - o.preAvg), b = Math.min(n, i + o.postAvg + 1);
    if (v < (cs[b] - cs[a]) / (b - a) + o.delta) continue;
    if (i - last < o.minGap) { if (v > x[out[out.length - 1]]) { out[out.length - 1] = i; last = i; } continue; }
    out.push(i); last = i;
  }
  return out;
}

// onset time from the fine envelope: the steepest rise near the flux peak, then back to where that rise starts.
// Calibrated on synthetic clicks and drum hits (tests/audio.test.ts): reported time = true attack ± ~2 ms.
const RISE = 3;              // slope span in fine blocks (~4.4 ms)
function refineOnset(env: Float32Array, frame: number, sr: number): number {
  const c = frame * HOP / FINE, lo = Math.max(RISE, Math.floor(c - 0.030 * sr / FINE)), hi = Math.min(env.length - 1, Math.ceil(c + 0.012 * sr / FINE));
  let best = -Infinity, at = Math.round(c);
  for (let j = lo; j <= hi; j++) { const g = env[j] - env[j - RISE]; if (g > best) { best = g; at = j; } }
  if (!(best > 0.15)) return frame * HOP / sr - 0.012;          // no clear rise: flux peak minus its typical lag
  // walk back from the steepest point to where the envelope starts climbing (within the slope span)
  let s = at;
  const base = env[at - RISE] + 0.1 * (env[at] - env[at - RISE]);
  while (s > at - RISE && env[s - 1] > base) s--;
  return s * FINE / sr;
}

/** global tempo: autocorrelation of the onset flux (with a prior around 120 BPM), refined on the onset times */
function estimateTempo(F: Features): { bpm: number; conf: number; acfBpm: number } {
  const x = F.flux, n = x.length, fps = F.fps;
  if (n < fps * 8) return { bpm: 0, conf: 0, acfBpm: 0 };
  // remove the slow trend (1 s moving average)
  const w = Math.round(fps), cs = new Float64Array(n + 1); for (let i = 0; i < n; i++) cs[i + 1] = cs[i] + x[i];
  const y = new Float32Array(n); for (let i = 0; i < n; i++) { const a = Math.max(0, i - w), b = Math.min(n, i + w + 1); y[i] = x[i] - (cs[b] - cs[a]) / (b - a); }
  const Lmin = Math.floor(fps * 60 / 320), Lmax = Math.ceil(fps * 60 / 40);
  const r = new Float64Array(Lmax + 2);
  let r0 = 0; for (let i = 0; i < n; i++) r0 += y[i] * y[i];
  if (!(r0 > 1e-9) || F.onT.length < 8) return { bpm: 0, conf: 0, acfBpm: 0 };
  for (let L = Lmin; L <= Lmax + 1; L++) { let s = 0; for (let i = 0; i + L < n; i++) s += y[i] * y[i + L]; r[L] = s / (n - L); }
  const rr = (L: number) => { const i = Math.floor(L), f = L - i; return i + 1 <= Lmax + 1 && i >= Lmin ? r[i] * (1 - f) + r[i + 1] * f : 0; };
  let best = -Infinity, bestL = 0;
  for (let L = Math.ceil(fps * 60 / 250); L <= Math.floor(fps * 60 / 60); L++) {
    const bpm = fps * 60 / L, prior = Math.exp(-0.5 * (Math.log2(bpm / 120) / 1.0) ** 2);
    const s = (rr(L) + 0.5 * rr(2 * L) + 0.5 * rr(L / 2)) * prior;
    if (s > best) { best = s; bestL = L; }
  }
  if (!bestL || !(best > 0)) return { bpm: 0, conf: 0, acfBpm: 0 };
  const a = r[bestL - 1], b = r[bestL], c = r[bestL + 1], den = a - 2 * b + c;
  const Lf = bestL + (den < 0 ? 0.5 * (a - c) / den : 0);
  const acfBpm = fps * 60 / Lf;
  const conf = Math.max(0, Math.min(1, r[bestL] / (r0 / n + 1e-12) * 3));
  return { bpm: refinePeriod(F, acfBpm, 0.02), conf, acfBpm };
}

/** BPM near `bpm` (± frac) where the onsets line up best (comb over onset times, strength weighted) */
// comb strength at the beat frequency and its 2nd/4th harmonics: evenly struck 8th notes cancel at the beat
// frequency alone (alternate onsets are half a period apart) but line up at twice it
export function refinePeriod(F: Features, bpm: number, frac: number, t0 = 0, t1 = Infinity, strict = false): number {
  if (!(bpm > 0)) return bpm;
  const T: number[] = [], S: number[] = [];
  for (let i = 0; i < F.onT.length; i++) if (F.onT[i] >= t0 && F.onT[i] <= t1 && F.onS[i] >= 0.1) { T.push(F.onT[i]); S.push(F.onS[i]); }
  if (T.length < 8) return bpm;
  const score = (b: number) => {
    let m = 0;
    for (const [h, g] of [[1, 1], [2, 1], [4, 0.5]]) {
      const w = 2 * Math.PI * b * h / 60;
      let re = 0, im = 0; for (let i = 0; i < T.length; i++) { re += S[i] * Math.cos(w * T[i]); im += S[i] * Math.sin(w * T[i]); }
      m += g * (re * re + im * im);
    }
    return m;
  };
  let best = -1, bb = bpm, bk = 0;
  const steps = 400;
  for (let k = 0; k <= steps; k++) {
    const b = bpm * (1 - frac + 2 * frac * k / steps), m = score(b);
    if (m > best) { best = m; bb = b; bk = k; }
  }
  // strict: keep the given BPM unless another period is clearly better and not just the edge of the search
  if (strict && (bk === 0 || bk === steps || best < 1.1 * score(bpm))) return bpm;
  return bb;
}

// ------------------------------------------------------------------ level analysis

export type LevelIn = { ft: FloorTimes; settings: any; actions: { obj: any }[] };
export type Section = {
  name: SectionName; startBeat: number; endBeat: number; startSec: number; endSec: number; startTile: number; endTile: number;
  conf: number; lufs: number; low: number; mid: number; high: number; density: number; rise: number; fx: number; why: string;
};
export type SectionName = 'intro' | 'verse' | 'buildup' | 'drop' | 'break' | 'outro';
export type EnergyRow = { beat: number; sec: number; tile: number; lufs: number; rms: number; density: number; delta: number; flux: number; low: number; mid: number; high: number };
export type Onset = { beat: number; sec: number; audio: number; tile: number; tileMs: number; nearBeat: number; offBeat: number; offMs: number; grid: string; s: number; band: string };
export type BandHit = { beat: number; sec: number; tile: number; s: number };
export type Surge = { band: string; beat: number; sec: number; tile: number; db: number };
export type SyncWindow = { from: number; to: number; shiftMs: number; fit: number; fitAt0: number; n: number };
export type SyncIssue = { from: number; to: number; fromSec: number; toSec: number; fromTile: number; toTile: number; shiftMs: number; conf: number; kind: 'shift' | 'nomatch' };
export type AudioReport = {
  song: { duration: number; bpm: number; pitch: number; offsetMs: number; shift: number; separateCountdown: boolean; heardBpm: number; firstBeat: number; lastBeat: number; tiles: number; levelEndBeat: number; speedChanges: number };
  tempo: { estimated: number; acf: number; conf: number; ratio: string; errPct: number; nearLevel: number };
  step: number; unit: number; bar: number; downbeat: number;
  sections: Section[];
  energy: EnergyRow[];
  bands: { hits: Record<string, BandHit[]>; surges: Surge[]; peak: Record<string, BandHit> };
  onsets: Onset[];
  sync: {
    shiftMs: number; fit: number; fitAt0: number; support: number; beatShiftMs: number; conf: number; verdict: string; suggestOffsetMs: number;
    driftMsPerMin: number; impliedBpm: number; bpmCue: number; alternatives: { shiftMs: number; fit: number }[]; windows: SyncWindow[]; issues: SyncIssue[];
  };
};

const GAMEPLAY = new Set(['SetSpeed', 'Twirl', 'Pause', 'Hold', 'MultiPlanet', 'FreeRoam', 'FreeRoamTwirl', 'FreeRoamRemove', 'FreeRoamWarning', 'AutoPlayTiles', 'Checkpoint', 'SetHitsound', 'PlaySound', 'SetPlanetRotation', 'ScaleRadius', 'Hide', 'ScaleMargin', 'EditorComment', 'Bookmark', 'SetHoldSound', 'SetConditionalEvents', 'RepeatEvents']);

/** audio seconds - editor seconds (see the header) */
export function audioShift(ft: FloorTimes, settings: any): { shift: number; separate: boolean } {
  const v = settings?.separateCountdownTime;
  const separate = !(v === 'Disabled' || v === false || v === 'false');
  const c0 = 60 / ft.bpm0, f0 = ft.n > 1 ? ft.t[1] - ft.t[0] : c0;
  return { shift: separate ? f0 - c0 : 3 * c0 + f0, separate };
}

export function analyzeLevel(F: Features, L: LevelIn, opt: { step?: number } = {}): AudioReport {
  if (L.ft.n < 2) throw new Error('타일이 없는 레벨입니다 (angleData가 비어 있음)');
  const ft = L.ft, bpm = ft.bpm0, spb = 60 / bpm;
  const { shift, separate } = audioShift(ft, L.settings);
  const pitch = Number(L.settings?.pitch ?? 100) || 100;
  const step = opt.step && opt.step > 0 ? opt.step : 1;
  const a2e = (a: number) => a - shift;                       // audio -> editor seconds
  const beatAudio = (b: number) => beatToSec(ft, b) + shift;  // beat -> audio seconds
  const tileAt = (e: number) => timeToFloor(ft, e)[0];
  const firstBeat = Math.floor(secToBeat(ft, a2e(0)) + 1e-9), lastBeat = Math.ceil(secToBeat(ft, a2e(F.duration)) - 1e-9);
  const lastTileBeat = secToBeat(ft, ft.t[ft.n - 1]);
  const blkOf = (a: number) => Math.max(0, Math.min(F.frames, Math.round(a * F.fps)));
  // per-interval means over hop blocks / frames
  const meanBlk = (arr: Float32Array, a0: number, a1: number) => { const i = blkOf(a0), j = Math.max(i + 1, blkOf(a1)); return mean(arr, i, j); };

  // ---------- per-beat table (the base grid every other part uses)
  const nb = Math.max(1, lastBeat - firstBeat);
  const B = {
    k: new Float64Array(nb), r: new Float64Array(nb), b: [new Float64Array(nb), new Float64Array(nb), new Float64Array(nb)],
    d: new Float64Array(nb), x: new Float64Array(nb), tim: [] as Float64Array[],
  };
  const TIMB = 16;
  const onBeat = beatsOfOnsets(F, ft, shift);
  for (let i = 0; i < nb; i++) {
    const a0 = beatAudio(firstBeat + i), a1 = beatAudio(firstBeat + i + 1);
    B.k[i] = meanBlk(F.blkK, a0, a1); B.r[i] = meanBlk(F.blkMs, a0, a1);
    for (let b = 0; b < 3; b++) B.b[b][i] = meanBlk(F.band[b], a0, a1);
    B.x[i] = meanBlk(F.flux, a0, a1);
    const f0 = blkOf(a0), f1 = Math.max(f0 + 1, blkOf(a1)), tv = new Float64Array(TIMB);
    for (let f = f0; f < Math.min(F.frames, f1); f++) for (let m = 0; m < NMEL; m++) tv[Math.floor(m * TIMB / NMEL)] += F.mel[f * NMEL + m];
    for (let q = 0; q < TIMB; q++) tv[q] /= Math.max(1, (Math.min(F.frames, f1) - f0) * NMEL / TIMB);
    B.tim.push(tv);
  }
  for (let j = 0; j < onBeat.length; j++) { const i = Math.floor(onBeat[j].beat) - firstBeat; if (i >= 0 && i < nb && onBeat[j].s >= 0.1) B.d[i] += 1; }
  const lufsOf = (ms: number) => -0.691 + db(ms);
  const bandTop = [0, 1, 2].map((b) => db(percentile(B.b[b], 99.5)));

  // ---------- energy rows (step beats)
  const energy: EnergyRow[] = [];
  let prev = NaN, op = 0;
  const onSorted = onBeat.filter((o) => o.s >= 0.1).sort((p, q) => p.beat - q.beat);
  for (let s = firstBeat; s < lastBeat - 1e-9; s += step) {
    const a0 = beatAudio(s), a1 = beatAudio(s + step), e = beatToSec(ft, s);
    const k = lufsOf(meanBlk(F.blkK, a0, a1));
    while (op < onSorted.length && onSorted[op].beat < s) op++;
    let cnt = 0; for (let q = op; q < onSorted.length && onSorted[q].beat < s + step; q++) cnt++;
    energy.push({
      beat: r3(s), sec: r3(e), tile: tileAt(e), lufs: r1(k), rms: r1(db(meanBlk(F.blkMs, a0, a1))), density: r2(cnt / step),
      delta: isFinite(prev) ? r1(k - prev) : 0, flux: r2(meanBlk(F.flux, a0, a1)),
      low: r1(db(meanBlk(F.band[0], a0, a1)) - bandTop[0]), mid: r1(db(meanBlk(F.band[1], a0, a1)) - bandTop[1]), high: r1(db(meanBlk(F.band[2], a0, a1)) - bandTop[2]),
    });
    prev = k;
  }

  // ---------- bands: strong hits per band, surges (band coming in)
  const hits: Record<string, BandHit[]> = {}, peak: Record<string, BandHit> = {};
  for (let b = 0; b < 3; b++) {
    const pk = pickPeaks(F.bandFlux[b], { preMax: 6, postMax: 6, preAvg: 34, postAvg: 6, delta: 0.15, floor: 0.35, minGap: 8 });
    const list = pk.map((f) => { const e = a2e(f * F.hop / F.sr); return { beat: r3(secToBeat(ft, e)), sec: r3(e), tile: tileAt(e), s: r2(F.bandFlux[b][f]) }; });
    hits[BAND_NAMES[b]] = list;
    // the loudest beat of this band
    let bi = 0; for (let i = 1; i < nb; i++) if (B.b[b][i] > B.b[b][bi]) bi = i;
    const e = beatToSec(ft, firstBeat + bi);
    peak[BAND_NAMES[b]] = { beat: firstBeat + bi, sec: r3(e), tile: tileAt(e), s: 0 };
  }
  const surges: Surge[] = [];
  {
    // compare the next W beats with the previous W (W = 4 and 8: a band coming back after a long gap is caught too)
    for (let b = 0; b < 3; b++) {
      const cand: Surge[] = [];
      for (const W of [4, 8]) for (let i = W; i + W <= nb; i++) {
        const before = db(mean(B.b[b], i - W, i)), after = db(mean(B.b[b], i, i + W));
        const jump = after - before;
        if (jump >= 6 && after - bandTop[b] > -18) {
          const e = beatToSec(ft, firstBeat + i);
          cand.push({ band: BAND_NAMES[b], beat: firstBeat + i, sec: r3(e), tile: tileAt(e), db: r1(jump) });
        }
      }
      // keep the biggest jump of each run of nearby candidates
      cand.sort((p, q) => q.db - p.db);
      const kept: Surge[] = [];
      for (const c of cand) if (!kept.some((k) => Math.abs(k.beat - c.beat) < 8)) kept.push(c);
      surges.push(...kept);
    }
    surges.sort((p, q) => p.beat - q.beat);
  }

  // ---------- onsets on the level clock
  const tilesT = tileTimes(ft);
  const onsets: Onset[] = onBeat.map((o) => {
    const e = o.sec, nearBeat = Math.round(o.beat), offBeat = o.beat - nearBeat;
    const [tk, tms] = nearestTile(tilesT, e);
    return {
      beat: r3(o.beat), sec: r3(e), audio: r3(e + shift), tile: tk, tileMs: r1(tms * 1000), nearBeat, offBeat: r3(offBeat), offMs: r1(offBeat * spb * 1000),
      grid: gridName(o.beat, spb), s: r2(o.s), band: BAND_NAMES[o.band],
    };
  });

  // ---------- tempo
  const tempo = relateTempo(F, bpm);

  // ---------- sections
  // level beats per heard beat: charts often write the song at 2× or 3× its BPM; bars then span 8 or 12 level beats
  const per = tempo.conf >= 0.3 && Math.abs(tempo.errPct) < 1.5 ? ({ '1/2': 2, '1/3': 3, '1/4': 4 } as Record<string, number>)[tempo.ratio] || 1 : 1;
  const { sections, unit, bar, downbeat } = findSections(F, L, B, firstBeat, nb, bpm, lufsOf, tileAt, 4 * per);

  // ---------- sync
  const sync = syncCheck(F, L, onBeat, tilesT, shift, firstBeat, lastBeat, tileAt, tempo.nearLevel);

  let speedChanges = 0; for (const it of L.actions) if (it.obj.eventType === 'SetSpeed') speedChanges++;
  return {
    song: { duration: r3(F.duration), bpm, pitch, offsetMs: Number(L.settings?.offset || 0), shift: r3(shift), separateCountdown: separate, heardBpm: r2(bpm * pitch / 100), firstBeat, lastBeat, tiles: ft.n, levelEndBeat: r1(lastTileBeat), speedChanges },
    tempo, step, unit, bar, downbeat, sections, energy, bands: { hits, surges, peak }, onsets, sync,
  };
}

const r1 = (x: number) => Math.round(x * 10) / 10, r2 = (x: number) => Math.round(x * 100) / 100, r3 = (x: number) => Math.round(x * 1000) / 1000;

type OB = { sec: number; beat: number; s: number; band: number };
function beatsOfOnsets(F: Features, ft: FloorTimes, shift: number): OB[] {
  const out: OB[] = [];
  for (let i = 0; i < F.onT.length; i++) { const e = F.onT[i] - shift; out.push({ sec: e, beat: secToBeat(ft, e), s: F.onS[i], band: F.onB[i] }); }
  return out;
}

/** hit times of tiles 1..n-1 (editor seconds), duplicates (midspins, zero-length) removed */
function tileTimes(ft: FloorTimes): { t: Float64Array; k: Int32Array } {
  const t: number[] = [], k: number[] = [];
  for (let i = 1; i < ft.n; i++) if (!t.length || ft.t[i] - t[t.length - 1] > 1e-4) { t.push(ft.t[i]); k.push(i); }
  return { t: Float64Array.from(t), k: Int32Array.from(k) };
}
function nearestIdx(t: Float64Array, x: number): number {
  let lo = 0, hi = t.length - 1;
  if (hi < 0) return -1;
  while (lo < hi) { const m = (lo + hi) >> 1; if (t[m] < x) lo = m + 1; else hi = m; }
  return lo > 0 && Math.abs(t[lo - 1] - x) <= Math.abs(t[lo] - x) ? lo - 1 : lo;
}
function nearestTile(T: { t: Float64Array; k: Int32Array }, e: number): [number, number] {
  const i = nearestIdx(T.t, e);
  return i < 0 ? [0, 0] : [T.k[i], e - T.t[i]];
}
function gridName(beat: number, spb: number): string {
  const tol = 0.025 / spb;   // 25 ms in beats
  for (const [d, name] of [[1, '1'], [2, '1/2'], [4, '1/4'], [3, '1/3'], [6, '1/6'], [8, '1/8']] as [number, string][]) {
    const x = beat * d; if (Math.abs(x - Math.round(x)) <= tol * d) return name;
  }
  return '-';
}

function relateTempo(F: Features, bpm: number) {
  const est = F.tempo.bpm;
  if (!(est > 0)) return { estimated: 0, acf: 0, conf: 0, ratio: '?', errPct: 0, nearLevel: 0 };
  const R: [number, string][] = [[1, '1'], [2, '2'], [0.5, '1/2'], [1.5, '3/2'], [2 / 3, '2/3'], [4, '4'], [0.25, '1/4'], [3, '3'], [1 / 3, '1/3'], [4 / 3, '4/3'], [0.75, '3/4']];
  let best = R[0], err = Infinity;
  for (const r of R) { const e = Math.abs(Math.log(est / (bpm * r[0]))); if (e < err) { err = e; best = r; } }
  // the period that fits the onsets best right next to the level BPM (catches 160 vs 160.4)
  const nearLevel = refinePeriod(F, bpm, 0.01, 0, Infinity, true);
  return { estimated: r2(est), acf: r2(F.tempo.acfBpm), conf: r2(F.tempo.conf), ratio: best[1], errPct: r2((est / (bpm * best[0]) - 1) * 100), nearLevel: r2(nearLevel) };
}

// ------------------------------------------------------------------ sections

type BeatTable = { k: Float64Array; r: Float64Array; b: Float64Array[]; d: Float64Array; x: Float64Array; tim: Float64Array[] };
type Seg = { a: number; b: number; es: number; L: number; lo: number; sl: number; bound: number; name: SectionName; conf: number; why: string };

// Works on beats (index j = beat firstBeat + j). Sections start on bar lines; a bar is 4 heard beats.
//  1. per-beat feature vector (z-scored in the song): loudness, bass, highs, onset density, flux, timbre (16 mel groups)
//  2. novelty per beat = distance between the mean vectors of the bar after and the bar before (+ the same over 2 bars)
//  3. downbeat phase = where the novelty peaks fall within the bar (beat 0 preferred on ties)
//  4. cuts = the strongest bar-line novelty peaks (threshold from the song's inner part, ≥ ~6 s apart);
//     sections longer than ~40 s are split again at their strongest inner peak
//  5. names from the energy score and its trend (labelSections), confidence from margins, contrast, length
function findSections(F: Features, L: LevelIn, B: BeatTable, firstBeat: number, nb: number, bpm: number, lufsOf: (x: number) => number, tileAt: (e: number) => number, bar: number) {
  const ft = L.ft, spb = 60 / bpm;
  const lk = Array.from(B.k, (v) => lufsOf(v)), lb = [0, 1, 2].map((b) => Array.from(B.b[b], (v) => db(v)));
  const dens = Array.from(B.d), flx = Array.from(B.x);
  let Lmax = -Infinity; for (const v of lk) if (v > Lmax) Lmax = v;
  const live = lk.map((v) => v > Lmax - 40);
  const z = (arr: number[]) => {
    const v = arr.filter((_, i) => live[i]); const m = mean(v), sd = Math.sqrt(mean(v.map((x) => (x - m) ** 2))) || 1;
    return arr.map((x) => Math.max(-4, Math.min(4, (x - m) / sd)));
  };
  const zL = z(lk), zLo = z(lb[0]), zHi = z(lb[2]), zD = z(dens), zX = z(flx);
  const zT: number[][] = []; for (let q = 0; q < 16; q++) zT.push(z(B.tim.map((t) => t[q])));
  const W = [1.6, 1.3, 0.8, 0.6, 0.5], cols = [zL, zLo, zHi, zD, zX, ...zT], D = cols.length;
  const wOf = (d: number) => (d < 5 ? W[d] : 0.45);
  // prefix sums per dimension
  const cs = cols.map((c, d) => { const s = new Float64Array(nb + 1); for (let j = 0; j < nb; j++) s[j + 1] = s[j] + c[j] * wOf(d); return s; });
  const nov = (j: number, w: number) => {
    const a = Math.max(0, j - w), b = Math.min(nb, j + w);
    if (j - a < Math.ceil(w / 2) || b - j < Math.ceil(w / 2)) return 0;
    let s = 0; for (let d = 0; d < D; d++) { const x = (cs[d][b] - cs[d][j]) / (b - j) - (cs[d][j] - cs[d][a]) / (j - a); s += x * x; }
    return Math.sqrt(s);
  };
  const V = new Float64Array(nb); for (let j = 0; j < nb; j++) V[j] = nov(j, bar) + 0.6 * nov(j, 2 * bar);
  // audible part
  let first = 0; while (first < nb - 1 && !live[first]) first++;
  let last = nb - 1; while (last > first && !live[last]) last--;
  const inner: number[] = []; for (let j = first + 2 * bar; j <= last - 2 * bar; j++) inner.push(V[j]);
  const med = inner.length ? percentile(inner, 50) : percentile(V, 50);
  // downbeat phase
  const ph = new Array(bar).fill(0);
  for (let j = first + bar; j <= last - bar; j++) if (V[j] > med && V[j] >= V[j - 1] && V[j] >= V[j + 1]) ph[(((firstBeat + j) % bar) + bar) % bar] += (V[j] - med) ** 2;
  // beat 0 unless another phase is clearly (2×) better: charts usually put tile 1 on a downbeat
  let best = 0; for (let p = 1; p < bar; p++) if (ph[p] > ph[best]) best = p;
  const downbeat = ph[best] >= 2 * ph[0] ? best : 0;
  const isBar = (j: number) => (((firstBeat + j - downbeat) % bar) + bar) % bar === 0;
  // cuts at bar lines
  const minLen = Math.max(bar, Math.ceil(6 / spb / bar) * bar), maxLen = Math.max(3 * minLen, Math.ceil(40 / spb / bar) * bar);
  const barV: number[] = []; for (let j = first + 2 * bar; j <= last - 2 * bar; j++) if (isBar(j)) barV.push(V[j]);
  const thr = barV.length ? percentile(barV, 50) + 0.4 * (percentile(barV, 90) - percentile(barV, 50)) : Infinity;
  const peakAt = (j: number) => V[j] >= (j - bar >= 0 ? V[j - bar] : 0) && V[j] >= (j + bar < nb ? V[j + bar] : 0);
  const cand: [number, number][] = [];
  for (let j = first + 1; j <= last; j++) if (isBar(j) && V[j] >= thr && peakAt(j)) cand.push([V[j], j]);
  cand.sort((p, q) => q[0] - p[0]);
  const cuts = [first, last + 1];
  for (const [, j] of cand) if (cuts.every((c) => Math.abs(c - j) >= minLen)) cuts.push(j);
  cuts.sort((p, q) => p - q);
  // split sections that are still too long at their strongest inner bar-line peak
  for (let guard = 0; guard < 64; guard++) {
    let did = false;
    for (let i = 0; i + 1 < cuts.length; i++) {
      const a = cuts[i], b = cuts[i + 1]; if (b - a <= maxLen) continue;
      let best = -1, at = -1;
      for (let j = a + minLen; j <= b - minLen; j++) if (isBar(j) && V[j] > best) { best = V[j]; at = j; }
      if (at > 0 && best >= 0.5 * thr) { cuts.splice(i + 1, 0, at); did = true; break; }
    }
    if (!did) break;
  }
  // the edges: a big loudness jump near the start ends the intro and a fade at the end starts the outro, even when
  // they are shorter than the minimum length or off the bar grid (pickup bars, fade-outs)
  const Lr = (a: number, b: number) => lufsOf(mean(B.k, Math.max(first, a), Math.min(last + 1, b)));
  const songL0 = lufsOf(mean(B.k.filter((_, j) => live[j])));
  const near = (j: number, d: number) => cuts.some((c) => Math.abs(c - j) < d);
  {
    const h = Math.max(2, bar >> 1);
    let bj = -1, bv = 6;
    for (let j = first + Math.max(h, bar); j <= Math.min(last - h, first + 3 * minLen); j++) {
      const v = Lr(j, j + h) - Lr(j - h, j);
      if (v > bv && Lr(j, j + bar) >= songL0 - 6) { bv = v; bj = j; }
    }
    if (bj > first && !near(bj, Math.max(2, bar >> 1))) { cuts.push(bj); cuts.sort((p, q) => p - q); }
  }
  {
    const h = Math.max(2, bar >> 1);
    let k = last; while (k > first + minLen && Lr(k - h, k + h) < songL0 - 4) k--;
    if (last + 1 - k >= 2 * bar && Lr(k, last + 1) <= songL0 - 6) {
      let at = k; for (let d = 0; d < h; d++) { if (isBar(k + d)) { at = k + d; break; } if (isBar(k - d)) { at = k - d; break; } }
      if (!near(at, Math.max(2, bar >> 1)) && last + 1 - at >= bar) { cuts.push(at); cuts.sort((p, q) => p - q); }
    }
  }
  let Vmax = 1e-9; for (const c of cuts) if (c > first && c <= last) Vmax = Math.max(Vmax, V[c]);
  const es = Array.from({ length: nb }, (_, j) => 0.5 * zL[j] + 0.3 * zLo[j] + 0.2 * zD[j]);
  const rise = Array.from({ length: nb }, (_, j) => zL[j] + 0.7 * zHi[j] + 0.7 * zD[j] + 0.5 * zX[j]);
  const powMean = (a: number, b: number) => lufsOf(mean(B.k, a, b));
  let segs: Seg[] = [];
  for (let i = 0; i + 1 < cuts.length; i++) {
    const a = cuts[i], b = cuts[i + 1];
    segs.push({ a, b, es: mean(es, a, b), L: powMean(a, b), lo: db(mean(B.b[0], a, b)), sl: slope(rise, a, b) * bar, bound: i === 0 ? 1 : V[a] / Vmax, name: 'verse', conf: 0.5, why: '' });
  }
  if (!segs.length) segs.push({ a: 0, b: nb, es: mean(es), L: powMean(0, nb), lo: db(mean(B.b[0], 0, nb)), sl: 0, bound: 1, name: 'verse', conf: 0.2, why: '' });
  const songL = lufsOf(mean(B.k.filter((_, j) => live[j])));
  const recalc = (g: Seg) => { g.es = mean(es, g.a, g.b); g.L = powMean(g.a, g.b); g.lo = db(mean(B.b[0], g.a, g.b)); g.sl = slope(rise, g.a, g.b) * bar; };
  labelSections(segs, rise, { bar, minLen, isBar, songL, spb, recalc });
  // merge neighbours with the same name unless the music changes clearly between them (5% above the cut threshold:
  // a boundary right at the threshold must not flip with tiny decoder differences, e.g. browser vs ffmpeg)
  const merged: Seg[] = [];
  for (const s of segs) {
    const p = merged[merged.length - 1];
    if (p && p.name === s.name && (V[s.a] < 1.05 * thr || s.name === 'intro' || s.name === 'outro' || s.name === 'buildup')) {
      const wa = p.b - p.a, wb = s.b - s.a;
      p.es = (p.es * wa + s.es * wb) / (wa + wb); p.L = powMean(p.a, s.b); p.lo = db(mean(B.b[0], p.a, s.b)); p.b = s.b; p.conf = (p.conf * wa + s.conf * wb) / (wa + wb);
    } else merged.push({ ...s });
  }
  // long sections are less certain (a label covering a minute hides structure)
  for (const s of merged) { const sec = (s.b - s.a) * spb; if (sec > 45) s.conf = Math.max(0.05, s.conf - 0.25 * Math.min(1, (sec - 45) / 60)); }
  const sections: Section[] = merged.map((s) => {
    const sb = firstBeat + s.a, eb = firstBeat + s.b;
    const e0 = beatToSec(ft, sb), e1 = beatToSec(ft, eb);
    let fx = 0;
    for (const it of L.actions) {
      if (!isVisualFx(it.obj.eventType)) continue;
      const bt = secToBeat(ft, eventTime(ft, it.obj)); if (bt >= sb && bt < eb) fx++;
    }
    return {
      name: s.name, startBeat: sb, endBeat: eb, startSec: r3(e0), endSec: r3(e1), startTile: tileAt(e0), endTile: tileAt(e1),
      conf: r2(s.conf), lufs: r1(s.L), low: r1(db(mean(B.b[0], s.a, s.b))), mid: r1(db(mean(B.b[1], s.a, s.b))), high: r1(db(mean(B.b[2], s.a, s.b))),
      density: r2(mean(dens, s.a, s.b) / spb), rise: r2(s.sl), fx: r2(fx / Math.max(1, (eb - sb) / 4)), why: s.why,
    };
  });
  return { sections, unit: bar, bar, downbeat };
}

/** visual effect events (what a creator uses for effects), not gameplay or chart layout */
export function isVisualFx(et: string): boolean {
  if (GAMEPLAY.has(et) || et === 'PositionTrack') return false;
  return laneOf(et) !== 'other' || /Filter|Flash|Camera|Deco|Bloom|Text|Particle|Background|Object|Shake|Screen|Hall/.test(et);
}

/** least-squares slope of y[a..b) per index */
function slope(y: number[], a: number, b: number): number {
  const n = b - a; if (n < 2) return 0;
  let sx = 0, sy = 0, sxx = 0, sxy = 0;
  for (let i = a; i < b; i++) { const x = i - a; sx += x; sy += y[i]; sxx += x * x; sxy += x * y[i]; }
  const d = n * sxx - sx * sx; return d ? (n * sxy - sx * sy) / d : 0;
}

type LabelCtx = { bar: number; minLen: number; isBar: (j: number) => boolean; songL: number; spb: number; recalc: (s: Seg) => void };
function labelSections(segs: Seg[], rise: number[], c: LabelCtx) {
  let lo = Infinity, hi = -Infinity; for (const s of segs) { lo = Math.min(lo, s.es); hi = Math.max(hi, s.es); }
  const R = hi - lo;                                   // contrast between the calmest and the loudest section (z units)
  const contrast = Math.max(0, Math.min(1, (R - 0.3) / 1.2));
  const hiThr = hi - 0.32 * R, midThr = lo + 0.5 * R;
  const clamp = (x: number) => Math.max(0.05, Math.min(0.97, x));
  const dB = (s: Seg) => `${s.L >= c.songL ? '+' : ''}${(s.L - c.songL).toFixed(1)}dB`;
  // drops: the loud tier (needs some contrast to mean anything)
  for (const s of segs) if (R > 0.4 && s.es >= hiThr && s.L >= c.songL - 1) { s.name = 'drop'; s.conf = clamp(0.45 + 0.35 * contrast + 0.4 * (s.es - hiThr) / (R || 1) + 0.1 * s.bound); s.why = `곡에서 센 층 (LUFS ${s.L.toFixed(1)}, 곡 평균 대비 ${dB(s)})`; }
  // a loud stretch that keeps rising without the bass of the drop after it is that drop's buildup (snare rolls, risers)
  for (let i = segs.length - 2; i >= 0; i--) {
    const s = segs[i], n = segs[i + 1];
    if (s.name === 'drop' && n.name === 'drop' && s.sl > 0.12 && n.lo - s.lo >= 6) { s.name = 'buildup'; s.conf = clamp(0.45 + Math.min(0.35, s.sl * 0.6) + 0.1 * contrast); s.why = `오르는데 저음이 다음 드롭보다 ${(n.lo - s.lo).toFixed(0)}dB 약함`; }
  }
  const dropIdx = () => segs.map((s, i) => (s.name === 'drop' ? i : -1)).filter((i) => i >= 0);
  let drops = dropIdx();
  const firstDrop = drops.length ? drops[0] : segs.length, lastDrop = drops.length ? drops[drops.length - 1] : -1;
  // intro / outro: calm sections before the first / after the last drop (or at the edges when there is no drop)
  for (let i = 0; i < (drops.length ? firstDrop : 1); i++) { const s = segs[i]; if (s.es < midThr || (i === 0 && s.L < c.songL - 2)) { s.name = 'intro'; s.conf = clamp(0.5 + 0.3 * (midThr - s.es) / (R || 1) + 0.15 * contrast); s.why = `첫 드롭 전 (곡 평균 대비 ${dB(s)})`; } else break; }
  for (let i = segs.length - 1; i > (drops.length ? lastDrop : segs.length - 2); i--) { const s = segs[i]; if (s.es < midThr || (i === segs.length - 1 && s.L < c.songL - 2)) { if (i > 0) { s.name = 'outro'; s.conf = clamp(0.5 + 0.3 * (midThr - s.es) / (R || 1) + 0.15 * contrast); s.why = `마지막 드롭 뒤 (곡 평균 대비 ${dB(s)})`; } } else break; }
  // buildups: a rising stretch right before a drop. Processed from the last drop so splices do not move the others.
  const minTail = Math.max(c.bar, Math.ceil(8 / c.bar) * c.bar);
  for (const d of [...drops].reverse()) {
    const i = d - 1; if (i < 0) continue;
    const s = segs[i]; if (s.name === 'drop') continue;
    let bestSt = -1, bestV = 0, bestSl = 0;
    for (let st = s.a; st <= s.b - minTail; st++) {
      if (st !== s.a && !c.isBar(st)) continue;
      const n = s.b - st, sl = slope(rise, st, s.b) * c.bar;                    // z per bar
      const q = Math.max(1, Math.floor(n / 4)), gain = mean(rise, s.b - q, s.b) - mean(rise, st, st + q);   // last quarter vs first quarter
      const v = sl * Math.sqrt(n / c.bar);
      if (sl > 0.12 && gain > 0.6 && v > bestV) { bestV = v; bestSt = st; bestSl = sl; }
    }
    if (bestSt < 0) continue;
    // the first section is an intro; only its rising tail can be a buildup
    if (i === 0 && bestSt === s.a) continue;
    if (bestSt !== s.a && bestSt - s.a < c.minLen / 2) bestSt = s.a;
    const conf = clamp(0.4 + Math.min(0.4, bestSl * 0.8) + 0.1 * contrast);
    const why = `드롭 직전 상승 (마디당 ${bestSl.toFixed(2)})`;
    if (bestSt === s.a) { s.name = 'buildup'; s.conf = conf; s.why = why; s.sl = bestSl; }
    else {
      const tail: Seg = { a: bestSt, b: s.b, es: 0, L: 0, lo: 0, sl: bestSl, bound: 0.3, name: 'buildup', conf, why };
      s.b = bestSt; c.recalc(s); c.recalc(tail);
      segs.splice(i + 1, 0, tail);
    }
  }
  // a buildup continues backwards while the section before it keeps rising (not into the first section: that is the intro)
  for (let i = segs.length - 1; i > 1; i--) {
    const s = segs[i], p = segs[i - 1];
    if (s.name !== 'buildup' || p.name === 'drop' || p.name === 'buildup' || p.b - p.a > c.minLen) continue;
    const n = p.b - p.a, q = Math.max(1, Math.floor(n / 4));
    const sl = slope(rise, p.a, p.b) * c.bar, gain = mean(rise, p.b - q, p.b) - mean(rise, p.a, p.a + q);
    if (sl > 0.12 && gain > 0.6) { p.name = 'buildup'; p.conf = Math.min(s.conf, clamp(0.4 + Math.min(0.4, sl * 0.8))); p.why = s.why; p.sl = sl; }
  }
  drops = dropIdx();
  // everything else in the middle: break (calm, or clearly quieter than the drops around it) or verse
  segs.forEach((s, i) => {
    if (s.name !== 'verse') return;
    const nb2 = [segs[i - 1], segs[i + 1]].filter(Boolean) as Seg[];
    const dip = nb2.length === 2 && nb2.every((n) => n.L - s.L >= 3);
    if (R > 0.4 && (s.es < midThr || dip)) { s.name = 'break'; s.conf = clamp(0.45 + 0.35 * Math.max(0, midThr - s.es) / (R || 1) + 0.15 * contrast + (dip ? 0.1 : 0)); s.why = dip ? `앞뒤보다 3dB 이상 조용함 (${dB(s)})` : `드롭 사이의 낮은 에너지 (${dB(s)})`; }
    else { s.conf = clamp(0.35 + 0.2 * (1 - contrast) + 0.2 * Math.min(1, Math.abs(s.es - midThr) / (R || 1))); s.why = `중간 에너지 (${dB(s)})`; }
  });
}

// ------------------------------------------------------------------ sync

const SIG = 0.006;   // alignment kernel width (s)
function alignScore(e: number[], w: number[], grid: Float64Array, shift: number): number {
  let s = 0;
  for (let i = 0; i < e.length; i++) {
    const x = e[i] - shift, j = nearestIdx(grid, x); if (j < 0) continue;
    const d = x - grid[j]; s += w[i] * Math.exp(-d * d / (2 * SIG * SIG));
  }
  return s;
}
function bestShift(e: number[], w: number[], grid: Float64Array, lo: number, hi: number, step = 0.0005) {
  let best = -1, at = 0;
  const tot = w.reduce((a, b) => a + b, 0) || 1;
  for (let x = lo; x <= hi + 1e-12; x += step) {
    const s = alignScore(e, w, grid, x);
    if (s > best + 1e-9 || (Math.abs(s - best) <= 1e-9 && Math.abs(x) < Math.abs(at))) { best = s; at = x; }
  }
  // sub-step: parabola through the neighbours
  const a = alignScore(e, w, grid, at - step), c = alignScore(e, w, grid, at + step), den = a - 2 * best + c;
  if (den < 0) at += 0.5 * step * (a - c) / den;
  return { shift: at, fit: best / tot, fit0: alignScore(e, w, grid, 0) / tot };
}

/** "+12 ms" → which side is late, in words */
export const lateText = (ms: number) => (Math.abs(ms) < 0.5 ? '차이 없음' : ms > 0 ? `소리가 타일보다 ${Math.abs(ms).toFixed(0)}ms 늦음` : `타일이 소리보다 ${Math.abs(ms).toFixed(0)}ms 늦음`);

// Global shift: several starting points (no shift, strong onsets against whole beats, the best peaks of a wide scan
// against the tiles, the median of the per-window shifts), each refined against the tiles; the best tile fit wins and
// a smaller shift wins near-ties. A chart whose tiles sit off the beat grid (syncopation, a level beat grid a quarter
// beat off the music) is judged by its tiles, not by the grid.
function syncCheck(F: Features, L: LevelIn, on: OB[], T: { t: Float64Array; k: Int32Array }, shift: number, firstBeat: number, lastBeat: number, tileAt: (e: number) => number, nearBpm: number) {
  const ft = L.ft, spb = 60 / ft.bpm0;
  const tFirst = T.t[0] ?? 0, tLast = T.t[T.t.length - 1] ?? 0;
  const use = on.filter((o) => o.s >= 0.15 && o.sec >= tFirst - 0.2 && o.sec <= tLast + 0.2);
  const E = use.map((o) => o.sec), W = use.map((o) => Math.min(2, o.s));
  const iv: number[] = []; for (let i = 1; i < T.t.length; i++) iv.push(T.t[i] - T.t[i - 1]);
  const medIv = iv.length ? percentile(iv, 50) : spb;
  const fineR = Math.max(0.012, Math.min(0.06, 0.45 * medIv));
  const wideR = Math.min(0.15, Math.max(fineR, 0.45 * spb));
  const none = { shift: 0, fit: 0, fit0: 0 };
  const beats: number[] = []; for (let b = firstBeat; b <= lastBeat; b++) beats.push(beatToSec(ft, b));
  const strong = use.filter((o) => o.s >= 0.4);
  const coarse = strong.length >= 8 ? bestShift(strong.map((o) => o.sec), strong.map((o) => o.s), Float64Array.from(beats), -wideR, wideR, 0.001) : none;
  const starts = [0, coarse.shift];
  if (E.length >= 8) {
    // wide scan against the tiles: local maxima
    const sc: [number, number][] = [];
    for (let x = -wideR; x <= wideR + 1e-9; x += 0.002) sc.push([x, alignScore(E, W, T.t, x)]);
    for (let i = 1; i + 1 < sc.length; i++) if (sc[i][1] >= sc[i - 1][1] && sc[i][1] >= sc[i + 1][1]) starts.push(sc[i][0]);
    starts.sort((a, b) => alignScore(E, W, T.t, b) - alignScore(E, W, T.t, a)); starts.splice(6);
  }
  const fitAt = (x: number) => (E.length >= 8 ? bestShift(E, W, T.t, Math.max(-wideR, x - fineR / 2), Math.min(wideR, x + fineR / 2)) : none);
  const cands = starts.map(fitAt);
  // windows of 16 beats, hop 8, each searched around its own best start (sparse windows skipped)
  const windows: SyncWindow[] = [];
  const wTiles: number[] = [];
  const bFrom = Math.ceil(secToBeat(ft, tFirst)), bTo = Math.floor(secToBeat(ft, tLast));
  const pickBest = (cs: { shift: number; fit: number; fit0: number }[]) => cs.reduce((a, b) => (b.fit > a.fit * 1.03 || (b.fit >= a.fit * 0.97 && Math.abs(b.shift) < Math.abs(a.shift)) ? b : a), cs[0] ?? none);
  let g = pickBest(cands);
  for (let b = bFrom; b < bTo; b += 8) {
    const s0 = beatToSec(ft, b), s1 = beatToSec(ft, b + 16);
    const sel = use.filter((o) => o.sec >= s0 && o.sec < s1);
    let nt = 0; const ivs: number[] = [];
    for (let i = 0; i < T.t.length; i++) if (T.t[i] >= s0 && T.t[i] < s1) { nt++; if (i > 0) ivs.push(T.t[i] - T.t[i - 1]); }
    if (sel.length < 6 || nt < 6) continue;
    const r = Math.max(0.012, Math.min(0.06, 0.45 * (ivs.length ? percentile(ivs, 50) : medIv)));
    const e = sel.map((o) => o.sec), w = sel.map((o) => Math.min(2, o.s));
    // near the song's shift first; the window's own zero only when clearly better (dense tiles alias by one tile)
    const near = bestShift(e, w, T.t, g.shift - r, g.shift + r), zero = bestShift(e, w, T.t, -r, r);
    const x = zero.fit > near.fit * 1.15 ? zero : near;
    windows.push({ from: b, to: b + 16, shiftMs: r1(x.shift * 1000), fit: r2(x.fit), fitAt0: r2(x.fit0), n: sel.length });
    wTiles.push(nt);
  }
  // the windows may agree on a shift the whole-song search missed (a level whose timing is off only after some point)
  const goodW = windows.filter((w) => w.fit >= 0.3);
  if (goodW.length >= 4 && E.length >= 8) {
    const wm = wmedian(goodW.map((w) => w.shiftMs / 1000), goodW.map((w) => w.n * w.fit));
    const c = bestShift(E, W, T.t, wm - 0.004, wm + 0.004);
    cands.push(c);
    if (c.fit > g.fit * 1.05) g = c;
  }
  const alternatives = cands.filter((c) => Math.abs(c.shift - g.shift) >= 0.01 && c.fit >= 0.85 * g.fit)
    .reduce((acc: { shift: number; fit: number }[], c) => (acc.some((a) => Math.abs(a.shift - c.shift) < 0.005) ? acc : [...acc, c]), [])
    .map((c) => ({ shiftMs: r1(c.shift * 1000), fit: r2(c.fit) }));
  // issues: runs of windows that are clearly off (or match nothing)
  const issues: SyncIssue[] = [];
  const bad = (w: SyncWindow, i: number) => w.fit >= 0.3 && w.n >= 8 && Math.abs(w.shiftMs) >= 15 && w.fit >= w.fitAt0 * 1.5 ? 'shift' : w.fit < 0.15 && w.n >= 10 && wTiles[i] >= 8 ? 'nomatch' : '';
  let run: SyncWindow[] = [], kind = '';
  const flush = () => {
    if (!run.length) return;
    const from = run[0].from, to = run[run.length - 1].to, sh = wmedian(run.map((w) => w.shiftMs), run.map((w) => w.n));
    if (run.length === 1 && (kind === 'nomatch' || Math.abs(sh) < 25)) { run = []; kind = ''; return; }   // one window a little off / sparse: noise
    const fromSec = beatToSec(ft, from), toSec = beatToSec(ft, to);
    const conf = kind === 'shift' ? Math.min(0.97, 0.3 + 0.1 * run.length + 0.5 * mean(run.map((w) => w.fit))) : Math.min(0.8, 0.2 + 0.1 * run.length);
    issues.push({ from, to, fromSec: r3(fromSec), toSec: r3(toSec), fromTile: tileAt(fromSec), toTile: tileAt(toSec), shiftMs: r1(sh), conf: r2(conf), kind: kind as any });
    run = []; kind = '';
  };
  windows.forEach((w, i) => {
    const k = bad(w, i);
    if (k && (k === kind || !run.length) && (!run.length || w.from <= run[run.length - 1].to)) { run.push(w); kind = k; }
    else { flush(); if (k) { run.push(w); kind = k; } }
  });
  flush();
  // drift: straight line through the window shifts (good windows only)
  let drift = 0;
  if (goodW.length >= 6) {
    const xs = goodW.map((w) => beatToSec(ft, w.from + 8)), ys = goodW.map((w) => w.shiftMs / 1000);
    const mx = mean(xs), my = mean(ys); let sxy = 0, sxx = 0; for (let i = 0; i < xs.length; i++) { sxy += (xs[i] - mx) * (ys[i] - my); sxx += (xs[i] - mx) ** 2; }
    drift = sxx ? sxy / sxx : 0;   // s per s
  }
  const span = Math.max(1, tLast - tFirst);
  const driftOn = Math.abs(drift * span) >= 0.015;
  const shiftMs = g.shift * 1000;
  const conf = Math.max(0, Math.min(0.99, (g.fit - 0.1) * 2 * Math.min(1, E.length / 60)));
  const offWins = goodW.filter((w) => Math.abs(w.shiftMs) >= 15).length;
  let verdict: string;
  if (E.length < 8) verdict = '판단 불가: 강한 소리가 너무 적음';
  else if (g.fit < 0.15) verdict = '판단 불가: 소리와 타일이 거의 겹치지 않음(리듬이 타일과 무관하거나 곡이 다름)';
  else if (Math.abs(shiftMs) < 8) verdict = offWins >= Math.max(3, goodW.length / 3) ? `대체로 맞지만 창 ${offWins}/${goodW.length}개가 15ms 이상 어긋남` : '맞음';
  else if (Math.abs(shiftMs) < 15) verdict = `거의 맞음 (${lateText(shiftMs)})`;
  else verdict = `어긋남: ${lateText(shiftMs)}`;
  if (driftOn) verdict += ` · 곡 진행에 따라 ${(drift * 60000).toFixed(1)}ms/분씩 벌어짐(BPM 오차)`;
  const bpmOff = nearBpm > 0 && Math.abs(nearBpm / ft.bpm0 - 1) > 0.001;
  if (bpmOff) verdict += ` · BPM 확인: 곡의 박 주기는 ${r2(nearBpm)} BPM에 더 가까움(레벨 ${ft.bpm0})`;
  if (alternatives.length && Math.abs(shiftMs) >= 8) verdict += ` · 한 칸 건너 맞을 수도 있음(${alternatives.map((a) => `${a.shiftMs > 0 ? '+' : ''}${a.shiftMs}ms`).join(', ')})`;
  return {
    shiftMs: r1(shiftMs), fit: r2(g.fit), fitAt0: r2(g.fit0), support: E.length, beatShiftMs: r1(coarse.shift * 1000), conf: r2(conf), verdict,
    suggestOffsetMs: Math.round(Number(L.settings?.offset || 0) + shiftMs), alternatives,
    driftMsPerMin: r1(drift * 60000), impliedBpm: bpmOff ? r2(nearBpm) : driftOn ? r3(ft.bpm0 / (1 + drift)) : ft.bpm0, bpmCue: bpmOff ? r2(nearBpm) : 0, windows, issues,
  };
}
