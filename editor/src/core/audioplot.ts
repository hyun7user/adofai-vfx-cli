// Picture of a song analysis (RGBA raster; the CLI encodes it as PNG). One column per pixel over a beat range:
//   title · sections · mel spectrogram · band curves (low/mid/high) · loudness + onset density · sync (window shifts)
//   · axis with beat/bar ticks and tile numbers. Bar lines and section starts run through every row.

import type { Features, AudioReport, SectionName } from './audio.ts';
import { NMEL } from './audio.ts';
import { secToBeat, beatToSec, timeToFloor } from './timing.ts';
import type { FloorTimes } from './timing.ts';

export type Raster = { w: number; h: number; data: Uint8Array };
type RGB = [number, number, number];

export const SECTION_COLORS: Record<SectionName, RGB> = {
  intro: [92, 136, 196], verse: [64, 168, 140], buildup: [236, 160, 48], drop: [228, 72, 72], break: [150, 110, 210], outro: [122, 128, 140],
};
const SHORT: Record<SectionName, string> = { intro: 'IN', verse: 'VS', buildup: 'BU', drop: 'DR', break: 'BR', outro: 'OUT' };
const BAND_COLORS: RGB[] = [[255, 96, 80], [120, 220, 110], [90, 200, 255]];
const BG: RGB = [18, 19, 24], PANEL: RGB = [26, 28, 34], GRID: RGB = [60, 64, 76], TEXT: RGB = [225, 228, 235], DIM: RGB = [140, 146, 160];
const MAGMA: RGB[] = [[0, 0, 4], [28, 16, 68], [79, 18, 123], [129, 37, 129], [181, 54, 122], [229, 80, 100], [251, 135, 97], [254, 194, 135], [252, 253, 191]];

class Canvas {
  w: number; h: number; data: Uint8Array;
  constructor(w: number, h: number, c: RGB) { this.w = w; this.h = h; this.data = new Uint8Array(w * h * 4); this.rect(0, 0, w, h, c); }
  px(x: number, y: number, c: RGB, a = 1) {
    x |= 0; y |= 0; if (x < 0 || y < 0 || x >= this.w || y >= this.h) return;
    const i = (y * this.w + x) * 4, d = this.data;
    if (a >= 1) { d[i] = c[0]; d[i + 1] = c[1]; d[i + 2] = c[2]; d[i + 3] = 255; return; }
    d[i] = d[i] + (c[0] - d[i]) * a; d[i + 1] = d[i + 1] + (c[1] - d[i + 1]) * a; d[i + 2] = d[i + 2] + (c[2] - d[i + 2]) * a; d[i + 3] = 255;
  }
  rect(x: number, y: number, w: number, h: number, c: RGB, a = 1) {
    const x0 = Math.max(0, Math.floor(x)), y0 = Math.max(0, Math.floor(y)), x1 = Math.min(this.w, Math.ceil(x + w)), y1 = Math.min(this.h, Math.ceil(y + h));
    for (let yy = y0; yy < y1; yy++) for (let xx = x0; xx < x1; xx++) this.px(xx, yy, c, a);
  }
  vline(x: number, y0: number, y1: number, c: RGB, a = 1) { for (let y = y0; y < y1; y++) this.px(x, y, c, a); }
  /** polyline through one y per column (NaN = gap) */
  curve(ys: Float64Array, x0: number, c: RGB, thick = 1) {
    for (let i = 0; i < ys.length; i++) {
      const y = ys[i]; if (!isFinite(y)) continue;
      const p = i > 0 && isFinite(ys[i - 1]) ? ys[i - 1] : y;
      const lo = Math.min(p, y), hi = Math.max(p, y);
      for (let yy = Math.floor(lo); yy <= Math.ceil(hi); yy++) for (let t = 0; t < thick; t++) this.px(x0 + i, yy + t, c);
    }
  }
  text(s: string, x: number, y: number, c: RGB = TEXT, scale = 1) {
    s = s.toUpperCase();
    for (let k = 0; k < s.length; k++) {
      const g = GLYPH[s[k]] || GLYPH['?'];
      for (let r = 0; r < 7; r++) for (let col = 0; col < 5; col++) if (g[r] & (16 >> col)) this.rect(x + (k * 6 + col) * scale, y + r * scale, scale, scale, c);
    }
    return s.length * 6 * scale;
  }
  /** text on a dark box */
  tag(s: string, x: number, y: number, c: RGB = TEXT, scale = 1) {
    const w = s.length * 6 * scale + 3; this.rect(x - 2, y - 2, w + 2, 7 * scale + 4, [0, 0, 0], 0.6); return this.text(s, x, y, c, scale);
  }
}
const textW = (s: string, scale = 1) => s.length * 6 * scale;

// 5x7 font (same glyphs as mcp/png.mjs), rows of 5 bits, MSB = left
const GLYPH: Record<string, number[]> = {
  ' ': [0, 0, 0, 0, 0, 0, 0], '0': [14, 17, 19, 21, 25, 17, 14], '1': [4, 12, 4, 4, 4, 4, 14], '2': [14, 17, 1, 2, 4, 8, 31], '3': [31, 2, 4, 2, 1, 17, 14],
  '4': [2, 6, 10, 18, 31, 2, 2], '5': [31, 16, 30, 1, 1, 17, 14], '6': [6, 8, 16, 30, 17, 17, 14], '7': [31, 1, 2, 4, 8, 8, 8], '8': [14, 17, 17, 14, 17, 17, 14],
  '9': [14, 17, 17, 15, 1, 2, 12], '.': [0, 0, 0, 0, 0, 12, 12], ',': [0, 0, 0, 0, 12, 4, 8], ':': [0, 12, 12, 0, 12, 12, 0], '-': [0, 0, 0, 31, 0, 0, 0],
  '+': [0, 4, 4, 31, 4, 4, 0], '#': [10, 10, 31, 10, 31, 10, 10], '/': [1, 1, 2, 4, 8, 16, 16], '|': [4, 4, 4, 4, 4, 4, 4], '(': [2, 4, 8, 8, 8, 4, 2],
  ')': [8, 4, 2, 2, 2, 4, 8], '=': [0, 0, 31, 0, 31, 0, 0], '%': [24, 25, 2, 4, 8, 19, 3], '_': [0, 0, 0, 0, 0, 0, 31], '!': [4, 4, 4, 4, 4, 0, 4], '?': [14, 17, 1, 2, 4, 0, 4],
  '<': [2, 4, 8, 16, 8, 4, 2], '>': [8, 4, 2, 1, 2, 4, 8], "'": [4, 4, 8, 0, 0, 0, 0], '~': [0, 0, 8, 21, 2, 0, 0],
  A: [14, 17, 17, 31, 17, 17, 17], B: [30, 17, 17, 30, 17, 17, 30], C: [14, 17, 16, 16, 16, 17, 14], D: [28, 18, 17, 17, 17, 18, 28], E: [31, 16, 16, 30, 16, 16, 31],
  F: [31, 16, 16, 30, 16, 16, 16], G: [14, 17, 16, 23, 17, 17, 15], H: [17, 17, 17, 31, 17, 17, 17], I: [14, 4, 4, 4, 4, 4, 14], J: [7, 2, 2, 2, 2, 18, 12],
  K: [17, 18, 20, 24, 20, 18, 17], L: [16, 16, 16, 16, 16, 16, 31], M: [17, 27, 21, 21, 17, 17, 17], N: [17, 17, 25, 21, 19, 17, 17], O: [14, 17, 17, 17, 17, 17, 14],
  P: [30, 17, 17, 30, 16, 16, 16], Q: [14, 17, 17, 17, 21, 18, 13], R: [30, 17, 17, 30, 20, 18, 17], S: [15, 16, 16, 14, 1, 1, 30], T: [31, 4, 4, 4, 4, 4, 4],
  U: [17, 17, 17, 17, 17, 17, 14], V: [17, 17, 17, 17, 17, 10, 4], W: [17, 17, 17, 21, 21, 21, 10], X: [17, 17, 10, 4, 10, 17, 17], Y: [17, 17, 17, 10, 4, 4, 4],
  Z: [31, 1, 2, 4, 8, 16, 31],
};

const lerp = (a: RGB, b: RGB, t: number): RGB => [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t];
function cmap(v: number): RGB {   // v 0..1
  const x = Math.max(0, Math.min(1, v)) * (MAGMA.length - 1), i = Math.min(MAGMA.length - 2, Math.floor(x));
  return lerp(MAGMA[i], MAGMA[i + 1], x - i);
}
const ascii = (s: string) => s.replace(/<[^>]*>/g, '').normalize('NFKD').replace(/[^\x20-\x7e]/g, '').replace(/\s+/g, ' ').trim();

export type PlotOpts = { from: number; to: number; width?: number; title?: string; zoom?: boolean };

/** draw the analysis over beats [from, to) */
export function renderAudio(F: Features, rep: AudioReport, ft: FloorTimes, o: PlotOpts): Raster {
  const from = o.from, to = Math.max(o.from + 1, o.to);
  const LM = 84, RM = 10, W = Math.max(400, Math.min(4000, Math.round(o.width ?? 1800))), PW = W - LM - RM;
  const H_TITLE = 20, H_SEC = 22, H_SPEC = o.zoom ? 200 : 170, H_BAND = 96, H_EN = 96, H_SYNC = 44, H_AXIS = 34, GAP = 4;
  const rows: Record<string, [number, number]> = {};
  let y = 0;
  for (const [k, h] of [['title', H_TITLE], ['sec', H_SEC], ['spec', H_SPEC], ['band', H_BAND], ['en', H_EN], ['sync', H_SYNC], ['axis', H_AXIS]] as [string, number][]) { rows[k] = [y, h]; y += h + (k === 'title' || k === 'axis' ? 0 : GAP); }
  const H = y + 4;
  const C = new Canvas(W, H, BG);
  const shift = rep.song.shift, spb = 60 / ft.bpm0;
  const xOfBeat = (b: number) => LM + (b - from) / (to - from) * PW;
  const beatOfX = (x: number) => from + (x - LM) / PW * (to - from);
  const frameOfBeat = (b: number) => (beatToSec(ft, b) + shift) * F.fps;
  // column -> frame range
  const colF0 = new Int32Array(PW), colF1 = new Int32Array(PW);
  for (let i = 0; i < PW; i++) {
    const f0 = Math.floor(frameOfBeat(beatOfX(LM + i))), f1 = Math.floor(frameOfBeat(beatOfX(LM + i + 1)));
    colF0[i] = f0; colF1[i] = Math.max(f0 + 1, f1);
  }
  const inAudio = (f: number) => f >= 0 && f < F.frames;
  for (const k of ['sec', 'spec', 'band', 'en', 'sync']) C.rect(LM, rows[k][0], PW, rows[k][1], PANEL);

  // ---- title
  const s = rep.song;
  const title = ascii(o.title || '');
  const head = `${title ? title + '  ' : ''}BPM ${s.bpm}  OFFSET ${s.offsetMs}MS  PITCH ${s.pitch}%  BEATS ${fmt(from)}-${fmt(to)}  ${fmtTime(beatToSec(ft, from))}-${fmtTime(beatToSec(ft, to))}`;
  C.text(head.slice(0, Math.floor((W - 8) / 6)), 6, rows.title[0] + 6, TEXT);

  // ---- row labels
  const rl = (k: string, t: string, c: RGB = DIM) => C.text(t, 6, rows[k][0] + 4, c);
  rl('sec', 'SECTION'); rl('spec', 'SPECTRO'); C.text('MEL', 6, rows.spec[0] + 14, DIM);
  rl('band', 'BANDS'); C.text('LOW', 6, rows.band[0] + 16, BAND_COLORS[0]); C.text('MID', 6, rows.band[0] + 26, BAND_COLORS[1]); C.text('HIGH', 6, rows.band[0] + 36, BAND_COLORS[2]);
  rl('en', 'ENERGY'); C.text('LUFS', 6, rows.en[0] + 16, [255, 230, 120]); C.text('DENS', 6, rows.en[0] + 26, [110, 120, 150]);
  rl('sync', 'SYNC'); C.text('MS', 6, rows.sync[0] + 14, DIM);

  // ---- spectrogram
  {
    const [y0, h] = rows.spec;
    for (let i = 0; i < PW; i++) {
      const f0 = colF0[i], f1 = colF1[i];
      if (!inAudio(f0) && !inAudio(f1 - 1)) continue;
      for (let r = 0; r < h; r++) {
        const m = Math.min(NMEL - 1, Math.floor((h - 1 - r) / h * NMEL));
        let v = 0; for (let f = Math.max(0, f0); f < Math.min(F.frames, f1); f++) v = Math.max(v, F.mel[f * NMEL + m]);
        C.px(LM + i, y0 + r, cmap(Math.pow(v / 255, 1.6)));
      }
    }
    // frequency marks
    for (const [hz, t] of [[150, '150'], [1000, '1K'], [5000, '5K']] as [number, string][]) {
      const mlo = 2595 * Math.log10(1 + 30 / 700), mhi = 2595 * Math.log10(1 + Math.min(16000, F.sr / 2 - 1) / 700), mm = 2595 * Math.log10(1 + hz / 700);
      const yy = y0 + h - 1 - Math.round((mm - mlo) / (mhi - mlo) * h);
      C.text(t, LM - 6 - textW(t), yy - 3, DIM);
      for (let x = LM; x < LM + PW; x += 6) C.px(x, yy, [255, 255, 255], 0.35);
    }
  }

  // ---- bands (dB relative to each band's loudest moment in the song, -36..0)
  {
    const [y0, h] = rows.band;
    const top = [0, 1, 2].map((b) => { let m = 0; for (let f = 0; f < F.frames; f++) m = Math.max(m, F.band[b][f]); return 10 * Math.log10(m + 1e-12); });
    for (const d of [-12, -24]) { const yy = y0 + Math.round(-d / 36 * (h - 4)) + 2; for (let x = LM; x < LM + PW; x += 4) C.px(x, yy, GRID); C.text(String(d), LM - 6 - textW(String(d)), yy - 3, DIM); }
    const smooth = Math.max(4, Math.round(0.03 * F.fps));   // at least ~30 ms per point
    for (let b = 0; b < 3; b++) {
      const ys = new Float64Array(PW).fill(NaN);
      for (let i = 0; i < PW; i++) {
        const c = (colF0[i] + colF1[i]) >> 1, a = Math.max(0, Math.min(colF0[i], c - smooth)), z = Math.min(F.frames, Math.max(colF1[i], c + smooth));
        if (z <= a) continue;
        let m = 0; for (let f = a; f < z; f++) m += F.band[b][f];
        const d = 10 * Math.log10(m / (z - a) + 1e-12) - top[b];
        ys[i] = y0 + 2 + Math.min(h - 4, Math.max(0, -d / 36 * (h - 4)));
      }
      C.curve(ys, LM, BAND_COLORS[b], 1);
    }
  }

  // ---- energy: onset density bars (per beat) behind the loudness curve
  {
    const [y0, h] = rows.en;
    let dmax = 4; for (const e of rep.energy) if (e.density > dmax) dmax = e.density;
    for (const e of rep.energy) {
      if (e.beat + rep.step < from || e.beat > to) continue;
      const x0 = Math.max(LM, xOfBeat(e.beat)), x1 = Math.min(LM + PW, xOfBeat(e.beat + rep.step)), bh = e.density / dmax * (h - 6);
      if (x1 <= x0) continue;
      C.rect(x0 + 0.5, y0 + h - bh, Math.max(1, x1 - x0 - 1), bh, [70, 78, 110]);
    }
    let lmax = -Infinity; for (const e of rep.energy) if (e.lufs > lmax) lmax = e.lufs;
    const lo = lmax - 30;
    for (const d of [0, -10, -20]) { const yy = y0 + 3 + Math.round(-d / 30 * (h - 6)); for (let x = LM; x < LM + PW; x += 4) C.px(x, yy, GRID); C.text(String(Math.round(lmax + d)), LM - 6 - textW(String(Math.round(lmax + d))), yy - 3, DIM); }
    const smooth = Math.max(8, Math.round(0.1 * F.fps));
    const ys = new Float64Array(PW).fill(NaN);
    for (let i = 0; i < PW; i++) {
      const c = (colF0[i] + colF1[i]) >> 1, a = Math.max(0, Math.min(colF0[i], c - smooth)), z = Math.min(F.frames, Math.max(colF1[i], c + smooth));
      if (z <= a) continue;
      let m = 0; for (let f = a; f < z; f++) m += F.blkK[f];
      const l = -0.691 + 10 * Math.log10(m / (z - a) + 1e-12);
      ys[i] = y0 + 3 + Math.min(h - 6, Math.max(0, (lmax - l) / 30 * (h - 6)));
    }
    C.curve(ys, LM, [255, 230, 120], 2);
    // onset ticks along the top
    for (const on of rep.onsets) {
      if (on.beat < from || on.beat >= to || on.s < 0.15) continue;
      const x = Math.round(xOfBeat(on.beat)), len = Math.min(14, 3 + on.s * 10);
      C.vline(x, y0, y0 + len, on.band === 'low' ? BAND_COLORS[0] : on.band === 'high' ? BAND_COLORS[2] : [235, 235, 235], 0.85);
    }
  }

  // ---- sync windows (shift of the music against the tiles, ±60 ms)
  {
    const [y0, h] = rows.sync, mid = y0 + (h >> 1);
    let big = 0; for (const w of rep.sync.windows) big = Math.max(big, Math.abs(w.shiftMs));
    const R = Math.max(60, Math.min(200, Math.ceil(big / 20) * 20));   // grows so a big shift is readable
    for (const is of rep.sync.issues) {
      const x0 = Math.max(LM, xOfBeat(is.from)), x1 = Math.min(LM + PW, xOfBeat(is.to));
      if (x1 > x0) C.rect(x0, y0, x1 - x0, h, is.kind === 'shift' ? [150, 40, 40] : [90, 70, 30], 0.6);
    }
    for (let x = LM; x < LM + PW; x += 2) C.px(x, mid, GRID);
    C.text('+' + R, LM - 6 - textW('+' + R), y0 + 1, DIM); C.text('-' + R, LM - 6 - textW('-' + R), y0 + h - 8, DIM);
    for (const w of rep.sync.windows) {
      const xc = xOfBeat((w.from + w.to) / 2); if (xc < LM || xc >= LM + PW) continue;
      const yy = mid - Math.max(-1, Math.min(1, w.shiftMs / R)) * (h / 2 - 3);
      const c: RGB = w.fit < 0.15 ? [110, 110, 110] : Math.abs(w.shiftMs) >= 15 ? [255, 90, 90] : [120, 230, 140];
      C.rect(xc - 2, yy - 2, 5, 5, c);
    }
  }

  // ---- grid: beats, bars, section starts through all plot rows
  const gy0 = rows.sec[0], gy1 = rows.sync[0] + rows.sync[1];
  const pxBeat = PW / (to - from);
  const down = rep.downbeat, BAR = rep.bar || 4;
  const isBar = (b: number) => (((b - down) % BAR) + BAR) % BAR === 0;
  for (let b = Math.ceil(from); b < to; b++) {
    const x = Math.round(xOfBeat(b));
    if (isBar(b) && pxBeat * BAR >= 5) { for (const k of ['spec', 'band', 'en', 'sync']) C.vline(x, rows[k][0], rows[k][0] + rows[k][1], [255, 255, 255], k === 'spec' ? 0.18 : 0.22); }
    else if (pxBeat >= 7) { for (const k of ['band', 'en', 'sync']) C.vline(x, rows[k][0], rows[k][0] + rows[k][1], [255, 255, 255], 0.07); }
  }

  // ---- sections
  {
    const [y0, h] = rows.sec;
    for (const sc of rep.sections) {
      const x0 = Math.max(LM, xOfBeat(sc.startBeat)), x1 = Math.min(LM + PW, xOfBeat(sc.endBeat));
      if (x1 <= x0) continue;
      const col = SECTION_COLORS[sc.name];
      C.rect(x0, y0, x1 - x0, h, col, 0.35 + 0.55 * sc.conf);
      C.vline(Math.round(x0), gy0, gy1, col, 0.9);
      const lab = `${sc.name} ${Math.round(sc.conf * 100)}%`, short = sc.name, tiny = SHORT[sc.name];
      const t = textW(lab) + 6 <= x1 - x0 ? lab : textW(short) + 4 <= x1 - x0 ? short : textW(tiny) + 2 <= x1 - x0 ? tiny : '';
      if (t) C.text(t, x0 + 3, y0 + 4, [255, 255, 255]);
      if (o.zoom) { const sub = `B${fmt(sc.startBeat)} T${sc.startTile}`; if (textW(sub) + 6 <= x1 - x0) C.text(sub, x0 + 3, y0 + 13, [235, 235, 235]); }
    }
  }

  // ---- axis: bar labels (beat number) and tile numbers
  {
    const [y0] = rows.axis;
    // label every k bars so labels do not touch
    const wLab = textW('T00000') + 10;
    let every = BAR; while (every * pxBeat < wLab) every *= 2;
    if (pxBeat >= wLab) every = 1;
    for (let b = Math.ceil(from / every) * every; b < to; b += every) {
      const bb = every >= BAR ? b - ((((b - down) % BAR) + BAR) % BAR) : b;
      if (bb < from) continue;
      const x = Math.round(xOfBeat(bb));
      C.vline(x, y0, y0 + 5, TEXT);
      const tile = timeToFloor(ft, beatToSec(ft, bb))[0];
      const l1 = `B${fmt(bb)}`, l2 = `T${tile}`;
      if (x + textW(l1) < W) C.text(l1, x + 2, y0 + 7, TEXT);
      if (x + textW(l2) < W) C.text(l2, x + 2, y0 + 18, DIM);
    }
    // minor beat ticks
    if (pxBeat >= 4) for (let b = Math.ceil(from); b < to; b++) C.vline(Math.round(xOfBeat(b)), y0, y0 + (isBar(b) ? 4 : 2), DIM);
    C.text('BEAT', 6, y0 + 7, TEXT); C.text('TILE', 6, y0 + 18, DIM);
  }
  // region outside the song file
  const a0 = secToBeat(ft, -shift), a1 = secToBeat(ft, F.duration - shift);
  if (a0 > from) C.rect(LM, gy0, Math.min(PW, xOfBeat(a0) - LM), gy1 - gy0, [0, 0, 0], 0.55);
  if (a1 < to) { const x = Math.max(LM, xOfBeat(a1)); C.rect(x, gy0, LM + PW - x, gy1 - gy0, [0, 0, 0], 0.55); }
  return { w: W, h: H, data: C.data };
}

const fmt = (b: number) => String(Math.round(b * 100) / 100);
function fmtTime(s: number) { const neg = s < 0; s = Math.abs(s); const m = Math.floor(s / 60), r = s - m * 60; return (neg ? '-' : '') + m + ':' + (r < 10 ? '0' : '') + r.toFixed(1); }

/** stack rasters vertically (same width assumed; narrower ones are left-aligned) */
export function stack(rs: Raster[], gap = 6): Raster {
  const w = Math.max(...rs.map((r) => r.w)), h = rs.reduce((s, r) => s + r.h, 0) + gap * (rs.length - 1);
  const C = new Canvas(w, h, [10, 10, 12]);
  let y = 0;
  for (const r of rs) { for (let yy = 0; yy < r.h; yy++) C.data.set(r.data.subarray(yy * r.w * 4, (yy + 1) * r.w * 4), ((y + yy) * w) * 4); y += r.h + gap; }
  return { w, h, data: C.data };
}
