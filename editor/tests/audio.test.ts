// Tests for the song analysis (src/core/audio.ts, dsp.ts, audioplot.ts, cli/audio.ts, `vfx audio`).
//   node editor/tests/audio.test.ts            (src)     VFX=dist node … (also runs the built dist/vfx.mjs)
// Synthetic signals with known answers:
//   1) FFT against a direct DFT; K-weighting gain at 1 kHz ≈ 0 dB and strong cut at 20 Hz
//   2) click track at 120 BPM: every click found, onset time error, no extras; tempo 120
//   3) bands: 60 Hz / 1 kHz / 8 kHz tones land in low / mid / high, and their entries are found as surges
//   4) sync: level offset right / +40 ms / -30 ms / pitch 150 / wrong BPM (drift) / countdown inside the song
//   5) sections: a built song intro → buildup → drop → break → drop → outro, boundaries within a bar
//   6) CLI (needs ffmpeg): wav/ogg/mp3 decode, --json views, cache hit, --png + --zoom, errors
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { RealFFT, kWeighting, percentile } from '../src/core/dsp.ts';
import { computeFeatures, analyzeLevel, audioShift, SR } from '../src/core/audio.ts';
import type { Features } from '../src/core/audio.ts';
import { floorTimes } from '../src/core/timing.ts';
import { renderAudio } from '../src/core/audioplot.ts';
import { findFfmpeg } from '../cli/audio.ts';
import { decodePng } from '../cli/png.ts';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ED = path.resolve(HERE, '..');
const BIN = process.env.VFX === 'dist' ? path.join(ED, 'dist/vfx.mjs') : path.join(ED, 'cli/vfx.ts');
let failed = 0;
const ok = (c: boolean, msg: string) => { console.log((c ? 'ok   ' : 'FAIL ') + msg); if (!c) failed++; };

// ------------------------------------------------------------------ synthesis helpers
function rng(seed: number) { return () => { seed |= 0; seed = (seed + 0x6d2b79f5) | 0; let t = Math.imul(seed ^ (seed >>> 15), 1 | seed); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; }; }
const rnd = rng(7);
const noise = () => rnd() * 2 - 1;
function click(x: Float32Array, at: number, amp = 0.8) {           // 1.5 kHz ping + noise, sharp attack at sample `at`
  for (let i = 0; i < 0.03 * SR; i++) { const k = at + i; if (k < 0 || k >= x.length) continue; const e = Math.exp(-i / (0.004 * SR)); x[k] += amp * e * (0.6 * Math.sin(2 * Math.PI * 1500 * i / SR) + 0.4 * noise()); }
}
function kick(x: Float32Array, at: number, amp = 0.9) {
  let ph = 0;
  for (let i = 0; i < 0.25 * SR; i++) { const k = at + i; if (k >= x.length) break; const f = 50 + 90 * Math.exp(-i / (0.03 * SR)); ph += 2 * Math.PI * f / SR; x[k] += amp * Math.exp(-i / (0.09 * SR)) * Math.sin(ph) + (i < 0.002 * SR ? 0.3 * amp * noise() : 0); }
}
function hat(x: Float32Array, at: number, amp = 0.25) { let p = 0; for (let i = 0; i < 0.04 * SR; i++) { const k = at + i; if (k >= x.length) break; const n = noise(); x[k] += amp * Math.exp(-i / (0.008 * SR)) * (n - p); p = n; } }
function snare(x: Float32Array, at: number, amp = 0.5) { for (let i = 0; i < 0.12 * SR; i++) { const k = at + i; if (k >= x.length) break; x[k] += amp * Math.exp(-i / (0.03 * SR)) * (0.7 * noise() + 0.3 * Math.sin(2 * Math.PI * 190 * i / SR)); } }
function tone(x: Float32Array, a: number, b: number, f: number, amp: number) { for (let k = Math.max(0, a); k < Math.min(x.length, b); k++) x[k] += amp * Math.sin(2 * Math.PI * f * k / SR); }
function wav(file: string, x: Float32Array) {
  const n = x.length, b = Buffer.alloc(44 + n * 2);
  b.write('RIFF', 0); b.writeUInt32LE(36 + n * 2, 4); b.write('WAVE', 8); b.write('fmt ', 12); b.writeUInt32LE(16, 16); b.writeUInt16LE(1, 20); b.writeUInt16LE(1, 22);
  b.writeUInt32LE(SR, 24); b.writeUInt32LE(SR * 2, 28); b.writeUInt16LE(2, 32); b.writeUInt16LE(16, 34); b.write('data', 36); b.writeUInt32LE(n * 2, 40);
  for (let i = 0; i < n; i++) b.writeInt16LE(Math.max(-32768, Math.min(32767, Math.round(x[i] * 32767))), 44 + i * 2);
  fs.writeFileSync(file, b);
}
/** straight level: `tiles` tiles in a line, one beat each */
function level(o: { bpm: number; offset: number; tiles: number; pitch?: number; song?: string; countdown?: boolean; speed?: [number, number][]; angles?: number[] }) {
  const actions: any[] = (o.speed || []).map(([floor, bpm]) => ({ floor, eventType: 'SetSpeed', speedType: 'Bpm', beatsPerMinute: bpm, bpmMultiplier: 1, angleOffset: 0 }));
  return {
    angleData: o.angles || new Array(o.tiles).fill(0),
    settings: { version: 15, artist: 'test', song: 'synthetic', songFilename: o.song || 'song.wav', bpm: o.bpm, offset: o.offset, pitch: o.pitch ?? 100, separateCountdownTime: o.countdown === false ? 'Disabled' : 'Enabled' },
    actions, decorations: [],
  };
}
const ana = (F: Features, L: any) => analyzeLevel(F, { ft: floorTimes(L.angleData, L.settings, L.actions.map((obj: any) => ({ obj }))), settings: L.settings, actions: L.actions.map((obj: any) => ({ obj })) });

// ------------------------------------------------------------------ 1) DSP
{
  const n = 256, f = new RealFFT(n), x = new Float64Array(n).map(() => noise()), P = new Float64Array(n / 2 + 1);
  f.power(x, P);
  let err = 0;
  for (let k = 0; k <= n / 2; k++) { let r = 0, i = 0; for (let t = 0; t < n; t++) { r += x[t] * Math.cos(2 * Math.PI * k * t / n); i -= x[t] * Math.sin(2 * Math.PI * k * t / n); } err = Math.max(err, Math.abs(r * r + i * i - P[k]) / (1 + r * r + i * i)); }
  ok(err < 1e-9, `RealFFT(256) power matches a direct DFT (max rel err ${err.toExponential(1)})`);
  const gain = (hz: number) => { const s = new Float32Array(SR), y = new Float32Array(SR); tone(s, 0, SR, hz, 0.5); const [a, b] = kWeighting(SR); a.run(s, y); b.run(y, y); let p = 0, q = 0; for (let i = SR / 2; i < SR; i++) { p += y[i] * y[i]; q += s[i] * s[i]; } return 10 * Math.log10(p / q); };
  const g1k = gain(1000), g20 = gain(20), g10k = gain(10000);
  ok(Math.abs(g1k - 0.691) < 0.05 && g20 < -10 && g10k > 3.5 && g10k < 4.5, `K-weighting: 1 kHz +${g1k.toFixed(2)} dB, 20 Hz ${g20.toFixed(1)} dB, 10 kHz +${g10k.toFixed(2)} dB (BS.1770: +0.69 — the -0.691 in LUFS cancels it, <-10, ≈+4)`);
}

// ------------------------------------------------------------------ 2) click track
const BPM = 120, OFF = 0.5, BEATS = 100;
const clickTimes: number[] = [];
const clicks = new Float32Array(Math.round((OFF + BEATS * 60 / BPM + 2) * SR));
for (let b = 0; b < BEATS; b++) { const at = Math.round((OFF + b * 60 / BPM) * SR); clickTimes.push(at / SR); click(clicks, at, b % 4 === 0 ? 0.9 : 0.6); }
for (let i = 0; i < clicks.length; i++) clicks[i] += 0.002 * noise();          // a little noise floor
let t0 = performance.now();
const FC = computeFeatures(clicks, SR);
const msC = performance.now() - t0;
{
  const strong = Array.from(FC.onT).filter((_, i) => FC.onS[i] >= 0.15);
  const errs = clickTimes.map((t) => { let m = Infinity; for (const o of strong) m = Math.min(m, Math.abs(o - t)); return m; });
  const found = errs.filter((e) => e < 0.02).length, extra = strong.filter((o) => !clickTimes.some((t) => Math.abs(o - t) < 0.03)).length;
  const signed = clickTimes.map((t) => { let best = Infinity, d = 0; for (const o of strong) if (Math.abs(o - t) < best) { best = Math.abs(o - t); d = o - t; } return d; });
  ok(found === BEATS, `clicks: ${found}/${BEATS} found within 20 ms`);
  ok(extra === 0, `clicks: ${extra} extra onsets`);
  const med = percentile(errs, 50) * 1000, p95 = percentile(errs, 95) * 1000, bias = percentile(signed, 50) * 1000;
  ok(med < 2 && p95 < 4, `clicks: onset error median ${med.toFixed(2)} ms, p95 ${p95.toFixed(2)} ms (bias ${bias.toFixed(2)} ms)`);
  ok(Math.abs(FC.tempo.bpm - 120) < 0.05, `tempo of a 120 BPM click track: ${FC.tempo.bpm.toFixed(3)}`);
  ok(msC < 3000, `features of ${(clicks.length / SR).toFixed(0)} s in ${msC.toFixed(0)} ms`);
}

// ------------------------------------------------------------------ 3) bands
{
  const x = new Float32Array(SR * 24);
  tone(x, 0, SR * 24, 1000, 0.05);                         // quiet mid tone throughout
  tone(x, SR * 8, SR * 16, 60, 0.6);                       // bass from 8 s
  for (let k = SR * 16; k < SR * 24; k++) x[k] += 0.25 * Math.sin(2 * Math.PI * 8000 * k / SR) * (0.5 + 0.5 * Math.sin(2 * Math.PI * 4 * k / SR));   // hi from 16 s
  const F = computeFeatures(x, SR), L = level({ bpm: 120, offset: 0, tiles: 60 }), r = ana(F, L);
  const at = (s: number) => r.energy.find((e) => Math.abs(e.sec - s) < 0.26)!;
  const a = at(4), b = at(12), c = at(20);
  ok(a.mid > a.low + 15 && a.mid > a.high + 15, `bands: 1 kHz alone -> mid dominates (low ${a.low}, mid ${a.mid}, high ${a.high} dB)`);
  ok(b.low > -3 && b.low > a.low + 30, `bands: 60 Hz -> low at its peak (${b.low} dB vs ${a.low} before)`);
  ok(c.high > -6 && c.high > b.high + 30, `bands: 8 kHz -> high (${c.high} dB vs ${b.high} before)`);
  const su = r.bands.surges;
  ok(su.some((s) => s.band === 'low' && Math.abs(s.beat - 16) <= 1) && su.some((s) => s.band === 'high' && Math.abs(s.beat - 32) <= 1), `bands: surges found where bass (beat 16) and highs (beat 32) come in: ${su.map((s) => `${s.band}@${s.beat}`).join(' ')}`);
}

// ------------------------------------------------------------------ 4) sync
{
  // drum-ish groove so that onsets fall on tiles (kick on beats, hats on 8ths): tiles every beat
  const x = new Float32Array(Math.round((OFF + 130 * 0.5 + 2) * SR));
  for (let b = 0; b < 130; b++) { const t = OFF + b * 0.5; kick(x, Math.round(t * SR)); hat(x, Math.round((t + 0.25) * SR)); }
  const F = computeFeatures(x, SR);
  const run = (o: any) => ana(F, level({ bpm: 120, tiles: 128, ...o })).sync;
  const s0 = run({ offset: 500 }), sP = run({ offset: 540 }), sM = run({ offset: 470 }), sPitch = run({ offset: 500, pitch: 150 });
  ok(Math.abs(s0.shiftMs) < 3 && s0.verdict === '맞음' && s0.issues.length === 0, `sync: right offset -> ${s0.shiftMs} ms, ${s0.verdict}, ${s0.issues.length} issues (fit ${s0.fit})`);
  ok(Math.abs(sP.shiftMs + 40) < 3 && Math.abs(sP.suggestOffsetMs - 500) <= 2 && /어긋남/.test(sP.verdict), `sync: offset +40 ms -> music ${sP.shiftMs} ms vs tiles, suggests offset ${sP.suggestOffsetMs}: ${sP.verdict}`);
  ok(Math.abs(sM.shiftMs - 30) < 3 && Math.abs(sM.suggestOffsetMs - 500) <= 2, `sync: offset -30 ms -> ${sM.shiftMs} ms, suggests ${sM.suggestOffsetMs}`);
  ok(sP.issues.length >= 1 && sP.issues[0].kind === 'shift' && sP.issues[0].from <= 8, `sync: the shifted copy reports an issue range from beat ${sP.issues[0]?.from} to ${sP.issues[sP.issues.length - 1]?.to}`);
  ok(Math.abs(sPitch.shiftMs) < 3, `sync: pitch 150 does not move tiles on the song clock (${sPitch.shiftMs} ms)`);
  // wrong BPM by 0.25%: drift and the implied BPM
  const sD = run({ offset: 500, bpm: 120.3 });
  ok(Math.abs(sD.impliedBpm - 120) < 0.05 && sD.driftMsPerMin > 100, `sync: level BPM 120.3 on a 120 song -> drift ${sD.driftMsPerMin} ms/min, implied BPM ${sD.impliedBpm}`);
  // evenly struck 8th notes cancel at the beat frequency alone: no false "BPM 확인" (review finding)
  {
    const e8 = new Float32Array(Math.round((OFF + 130 * 0.4 + 2) * SR));
    for (let k = 0; k < 260; k++) hat(e8, Math.round((OFF + k * 0.2) * SR));
    const s8 = ana(computeFeatures(e8, SR), level({ bpm: 150, offset: 500, tiles: 128 })).sync;
    ok(s8.bpmCue === 0 && !/BPM 확인/.test(s8.verdict) && Math.abs(s8.shiftMs) < 3, `sync: even 8th notes at 150 BPM -> no BPM cue (${s8.verdict}, cue ${s8.bpmCue})`);
  }
  // a tempo change carried by SetSpeed in the level: song speeds up to 150 BPM at beat 64
  const y = new Float32Array(Math.round((OFF + 64 * 0.5 + 64 * 0.4 + 2) * SR));
  for (let b = 0; b < 128; b++) { const t = OFF + (b < 64 ? b * 0.5 : 32 + (b - 64) * 0.4); kick(y, Math.round(t * SR)); }
  const sS = ana(computeFeatures(y, SR), level({ bpm: 120, offset: 500, tiles: 127, speed: [[65, 150]] })).sync;
  ok(Math.abs(sS.shiftMs) < 3 && sS.issues.filter((i) => i.kind === 'shift').length === 0, `sync: tempo change followed by SetSpeed -> ${sS.shiftMs} ms, no shift issues`);
  // syncopated chart: tiles at beats 0, 0.25, 1.25, 2.25 … (angles 0, 135, 135 …), kicks on the tiles, i.e. a quarter beat
  // off the level's beat grid. The old beat-grid search called this "125 ms off"; the tiles say it is right.
  const z = new Float32Array(Math.round((OFF + 66 * 0.5 + 2) * SR));
  for (let k = 0; k < 64; k++) { const t = OFF + (k + 0.25) * 0.5; kick(z, Math.round(t * SR)); if (k % 2) hat(z, Math.round((t + 0.25) * SR), 0.1); }
  const sY = ana(computeFeatures(z, SR), level({ bpm: 120, offset: 500, tiles: 66, angles: [0, ...new Array(65).fill(135)] })).sync;
  ok(Math.abs(sY.shiftMs) < 4 && sY.issues.filter((i) => i.kind === 'shift').length === 0 && Math.abs(sY.beatShiftMs) > 60, `sync: syncopated tiles off the beat grid -> ${sY.shiftMs} ms (${sY.verdict}); the beat grid alone would say ${sY.beatShiftMs} ms`);
  // silence: no onsets, no tempo, no crash
  const sil = computeFeatures(new Float32Array(SR * 10), SR), rs = ana(sil, level({ bpm: 120, offset: 0, tiles: 16 }));
  ok(sil.onT.length === 0 && rs.tempo.estimated === 0 && /판단 불가/.test(rs.sync.verdict) && rs.sections.length >= 1, `silence: 0 onsets, no tempo, sync '${rs.sync.verdict}', ${rs.sections.length} section`);
  let threw = ''; try { ana(sil, level({ bpm: 120, offset: 0, tiles: 0 })); } catch (e: any) { threw = e.message; }
  ok(/타일이 없는/.test(threw), 'a level without tiles is refused with a message');
  // countdown rule
  const L1 = level({ bpm: 120, offset: 500, tiles: 8 }), L2 = level({ bpm: 120, offset: 500, tiles: 8, countdown: false });
  const ft1 = floorTimes(L1.angleData, L1.settings, []), ft2 = floorTimes(L2.angleData, L2.settings, []);
  ok(audioShift(ft1, L1.settings).shift === 0 && Math.abs(audioShift(ft2, L2.settings).shift - 2.0) < 1e-9, `countdown: separate -> tile 1 at offset; inside the song -> +4 beats (${audioShift(ft2, L2.settings).shift} s)`);
}

// ------------------------------------------------------------------ 5) sections of a built song
let songSections: Float32Array;
{
  const bpm = 128, spb = 60 / bpm, off = 0.25;
  const plan: [string, number][] = [['intro', 16], ['buildup', 8], ['drop', 16], ['break', 8], ['buildup', 8], ['drop', 16], ['outro', 12]];   // bars of 4 beats
  const total = plan.reduce((s, [, n]) => s + n * 4, 0);
  const x = new Float32Array(Math.round((off + total * spb + 1) * SR));
  let b0 = 0; const truth: [string, number][] = [];
  for (const [name, bars] of plan) {
    truth.push([name, b0]);
    for (let b = b0; b < b0 + bars * 4; b++) {
      const t = off + b * spb, at = (q: number) => Math.round((t + q * spb) * SR), prog = (b - b0) / (bars * 4);
      if (name === 'intro' || name === 'outro') { hat(x, at(0), 0.12); hat(x, at(0.5), 0.08); if (b % 2 === 0) tone(x, at(0), at(2), 330, 0.05); }
      if (name === 'buildup') { const n = 1 + Math.floor(prog * 4); for (let q = 0; q < n; q++) snare(x, at(q / n), 0.1 + 0.35 * prog); for (let k = at(0); k < at(1); k++) x[k] += 0.08 * prog * noise(); }
      if (name === 'drop') { kick(x, at(0)); tone(x, at(0), at(1), 55, 0.35); hat(x, at(0.5), 0.3); if (b % 2 === 1) snare(x, at(0), 0.4); tone(x, at(0), at(1), 440, 0.08); }
      if (name === 'break') { tone(x, at(0), at(1), 220, 0.12); tone(x, at(0), at(1), 277, 0.1); if (b % 4 === 0) hat(x, at(0), 0.06); }
    }
    b0 += bars * 4;
  }
  songSections = x;
  const F = computeFeatures(x, SR), r = ana(F, level({ bpm, offset: off * 1000, tiles: total + 4 }));
  const got = r.sections.map((s) => `${s.name}@${s.startBeat}`).join(' ');
  const merged: [string, number][] = []; for (const t of truth) if (!merged.length || merged[merged.length - 1][0] !== t[0]) merged.push(t);
  const matchName = (n: string) => r.sections.filter((s) => s.name === n);
  ok(r.sections[0].name === 'intro' && r.sections[r.sections.length - 1].name === 'outro', `sections: starts with intro, ends with outro (${got})`);
  const drops = matchName('drop');
  ok(drops.length === 2 && Math.abs(drops[0].startBeat - 96) <= 4 && Math.abs(drops[1].startBeat - 224) <= 4, `sections: two drops at beats 96 and 224 (got ${drops.map((d) => d.startBeat).join(', ')})`);
  ok(matchName('break').some((s) => Math.abs(s.startBeat - 160) <= 4), `sections: break at beat 160`);
  const want: [string, number][] = [['intro', 0], ['buildup', 64], ['drop', 96], ['break', 160], ['buildup', 192], ['drop', 224], ['outro', 288]];
  ok(r.sections.length === want.length && want.every(([n, b], i) => r.sections[i].name === n && Math.abs(r.sections[i].startBeat - b) <= 4), `sections: the whole plan matches within a bar (${want.map(([n, b]) => `${n}@${b}`).join(' ')})`);
  ok(matchName('buildup').length >= 1 && matchName('buildup').every((s) => drops.some((d) => d.startBeat === s.endBeat)), `sections: buildup(s) end where a drop starts (${matchName('buildup').map((s) => `${s.startBeat}-${s.endBeat}`).join(', ')})`);
  ok(drops.every((d) => d.conf >= 0.6), `sections: drop confidence ${drops.map((d) => d.conf).join(', ')}`);
  const img = renderAudio(F, r, floorTimes(new Array(total + 4).fill(0), { bpm, offset: off * 1000 }, []), { from: r.song.firstBeat, to: r.song.lastBeat, width: 1200 });
  ok(img.w === 1200 && img.h > 400 && img.data.length === img.w * img.h * 4, `picture: ${img.w}×${img.h} RGBA`);
}

// ------------------------------------------------------------------ 6) CLI with ffmpeg
const ff = findFfmpeg();
if (!ff) console.log('skip CLI tests: no ffmpeg (see cli/ffmpeg.ts for where it is looked for)');
else {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'vfxaudio-'));
  const cacheDir = path.join(tmp, 'cache');
  const env = { ...process.env, VFX_AUDIO_CACHE: cacheDir };
  const run = (...a: string[]) => spawnSync(process.execPath, [BIN, ...a], { encoding: 'utf8', env, maxBuffer: 1 << 26 });
  const J = (...a: string[]) => { const r = run(...a, '--json'); try { return JSON.parse(r.stdout); } catch { throw new Error(`not JSON: ${r.stdout}${r.stderr}`); } };
  const dir = path.join(tmp, 'lv'); fs.mkdirSync(dir);
  wav(path.join(dir, 'song.wav'), songSections);
  const total = Math.floor((songSections.length / SR - 0.25) * 128 / 60) - 2;
  const lv = path.join(dir, 'level.adofai');
  fs.writeFileSync(lv, JSON.stringify(level({ bpm: 128, offset: 250, tiles: total })));
  const t1 = performance.now(); const a = J('audio', lv); const ms1 = performance.now() - t1;
  ok(a.ok && a.song.cached === false && a.sections?.some((s: any) => s.name === 'drop'), `vfx audio (wav): ${a.sections?.map((s: any) => s.name).join(' ')} in ${ms1.toFixed(0)} ms`);
  const b = J('audio', lv, '--sync');
  ok(b.song.cached === true && Math.abs(b.sync.shiftMs) < 4 && Array.isArray(b.sync.windows), `second run hits the cache; --sync ${b.sync.shiftMs} ms, ${b.sync.windows.length} windows`);
  ok(fs.readdirSync(cacheDir).some((f) => f.endsWith('.bin')), 'cache file written under VFX_AUDIO_CACHE');
  const e = J('audio', lv, '--energy', '--step', '0.5', '--beats', '96-104');
  ok(e.energy.length === 16 && e.energy[0].beat === 96 && e.energy[1].beat === 96.5, `--energy --step 0.5 --beats 96-104 -> ${e.energy.length} rows`);
  const on = J('audio', lv, '--onsets', '--beats', '96-100', '--min', '0.3');
  ok(on.onsets.length >= 4 && on.onsets.every((o: any) => o.beat >= 96 && o.beat < 100 && o.s >= 0.3 && typeof o.tile === 'number'), `--onsets in a range: ${on.onsets.length} (beat, tile, offsets)`);
  const bd = J('audio', lv, '--bands');
  ok(bd.bands.hits.low.length > 20 && bd.bands.surges.some((s: any) => s.band === 'low'), `--bands: ${bd.bands.hits.low.length} low hits, surges ${bd.bands.surges.length}`);
  const png = path.join(tmp, 'pic', 'song.png');
  const p = J('audio', lv, '--png', png, '--zoom', 'all');
  const files = fs.readdirSync(path.dirname(png));
  const im = decodePng(new Uint8Array(fs.readFileSync(png)));
  ok(p.png.length === 1 + p.sections.length && files.length === p.png.length && im.w === 2400, `--png --zoom all: overview ${im.w}×${im.h} + ${p.png.length - 1} section pictures`);
  // the same song as ogg and mp3 (decoded through ffmpeg); mp3 adds encoder delay that ffmpeg trims (gapless)
  for (const [ext, args] of [['ogg', ['-c:a', 'libvorbis', '-q:a', '5']], ['mp3', ['-c:a', 'libmp3lame', '-b:a', '192k']]] as [string, string[]][]) {
    const enc = spawnSync(ff, ['-v', 'error', '-y', '-i', path.join(dir, 'song.wav'), ...args, path.join(dir, 'song.' + ext)], { windowsHide: true });
    if (enc.status !== 0) { console.log(`skip ${ext}: this ffmpeg cannot encode it`); continue; }
    const l2 = path.join(dir, ext + '.adofai');
    fs.writeFileSync(l2, JSON.stringify(level({ bpm: 128, offset: 250, tiles: total, song: 'song.' + ext })));
    const r = J('audio', l2, '--sync', '--section');
    ok(r.ok && Math.abs(r.sync.shiftMs) < 6 && r.sections.length >= 4, `${ext}: decoded, sync ${r.sync.shiftMs} ms, ${r.sections.length} sections`);
  }
  // errors
  const l3 = path.join(dir, 'nosong.adofai');
  fs.writeFileSync(l3, JSON.stringify(level({ bpm: 128, offset: 0, tiles: 8, song: 'missing.ogg' })));
  const r3 = run('audio', l3);
  ok(r3.status === 2 && /곡 파일이 레벨 폴더에 없습니다/.test(r3.stderr) && /고치는 법/.test(r3.stderr), 'missing song file -> exit 2 with a hint');
  const r4 = run('audio', lv, '--zoom', 'all');
  ok(r4.status === 2 && /--png/.test(r4.stderr), '--zoom without --png is refused');
  const one = path.join(tmp, 'pic', 'one.png');
  const z1 = J('audio', lv, '--png', one, '--zoom', '드롭2');
  ok(z1.png.length === 1 && fs.existsSync(one) && z1.png[0].what.includes('drop'), `--zoom 드롭2 (Korean name) -> one picture at exactly the --png path (${z1.png[0]?.what})`);
  const z2 = J('audio', lv, '--png', path.join(tmp, 'pic', 'drops.png'), '--zoom', 'drop');
  ok(z2.png.length === 2 && z2.png.every((p: any) => /-s\d+-drop\.png$/.test(p.file)), `--zoom drop -> every drop (${z2.png.length} pictures, suffixed names)`);
  const r5 = run('audio', lv, '--zoom', 'drop9', '--png', png);
  ok(r5.status === 2 && /있는 구간/.test(r5.stderr), 'unknown --zoom section lists the sections');
  const r6 = run('audio', lv, '--zoom', 'drop0', '--png', png);
  ok(r6.status === 2 && /1부터/.test(r6.stderr), '--zoom drop0 is refused (numbers start at 1)');
  const txt = run('audio', lv);
  ok(txt.status === 0 && /구간 \d+개/.test(txt.stdout) && /박자: 맞음/.test(txt.stdout), 'text summary: section table and sync verdict');
  fs.rmSync(tmp, { recursive: true, force: true });
}

console.log(failed ? `\n${failed} FAILED` : '\nall passed');
process.exitCode = failed ? 1 : 0;
