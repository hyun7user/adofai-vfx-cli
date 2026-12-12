// Small DSP kit for the audio analysis (src/core/audio.ts). No dependencies, erasable TypeScript only.
//   RealFFT   power spectrum of a real frame (radix-2, n/2 complex FFT + split)
//   hann      window
//   Biquad    direct form I filter (K-weighting for the loudness approximation)
//   melBank   triangular mel filters over FFT bins

export class RealFFT {
  n: number; m: number; levels: number;
  cos: Float64Array; sin: Float64Array;     // twiddles for the n/2-point complex FFT
  wc: Float64Array; ws: Float64Array;       // split twiddles e^{-2πik/n}, k = 0..n/2
  rev: Uint32Array; re: Float64Array; im: Float64Array;
  constructor(n: number) {
    if (n < 4 || (n & (n - 1))) throw new Error(`FFT size must be a power of two: ${n}`);
    this.n = n; this.m = n >> 1;
    const m = this.m;
    this.levels = Math.round(Math.log2(m));
    this.cos = new Float64Array(m / 2); this.sin = new Float64Array(m / 2);
    for (let i = 0; i < m / 2; i++) { this.cos[i] = Math.cos(2 * Math.PI * i / m); this.sin[i] = Math.sin(2 * Math.PI * i / m); }
    this.wc = new Float64Array(m + 1); this.ws = new Float64Array(m + 1);
    for (let k = 0; k <= m; k++) { this.wc[k] = Math.cos(2 * Math.PI * k / n); this.ws[k] = -Math.sin(2 * Math.PI * k / n); }
    this.rev = new Uint32Array(m);
    for (let i = 0; i < m; i++) {
      let r = 0;
      for (let b = 0; b < this.levels; b++) r = (r << 1) | ((i >>> b) & 1);
      this.rev[i] = r;
    }
    this.re = new Float64Array(m); this.im = new Float64Array(m);
  }
  /** |X[k]|² for k = 0..n/2 of the real frame x (length n) into out (length n/2+1) */
  power(x: Float64Array | Float32Array, out: Float64Array) {
    const { m, re, im, rev, cos, sin } = this;
    for (let i = 0; i < m; i++) { const j = rev[i]; re[j] = x[2 * i]; im[j] = x[2 * i + 1]; }
    for (let size = 2; size <= m; size <<= 1) {
      const half = size >> 1, step = m / size;
      for (let i = 0; i < m; i += size) {
        for (let j = i, k = 0; j < i + half; j++, k += step) {
          const l = j + half, c = cos[k], s = sin[k];
          const tr = re[l] * c + im[l] * s, ti = im[l] * c - re[l] * s;   // × e^{-iθ}
          re[l] = re[j] - tr; im[l] = im[j] - ti;
          re[j] += tr; im[j] += ti;
        }
      }
    }
    const { wc, ws } = this;
    for (let k = 0; k <= m; k++) {
      const a = k % m, b = (m - k) % m;
      const ar = re[a], ai = im[a], br = re[b], bi = im[b];
      const er = (ar + br) * 0.5, ei = (ai - bi) * 0.5;      // even part
      const or = (ai + bi) * 0.5, oi = -(ar - br) * 0.5;     // odd part
      const c = wc[k], s = ws[k];
      const xr = er + c * or - s * oi, xi = ei + c * oi + s * or;
      out[k] = xr * xr + xi * xi;
    }
  }
}

export function hann(n: number): Float64Array {
  const w = new Float64Array(n);
  for (let i = 0; i < n; i++) w[i] = 0.5 - 0.5 * Math.cos(2 * Math.PI * i / n);   // periodic
  return w;
}

export class Biquad {
  b0: number; b1: number; b2: number; a1: number; a2: number;
  x1 = 0; x2 = 0; y1 = 0; y2 = 0;
  constructor(b0: number, b1: number, b2: number, a1: number, a2: number) { this.b0 = b0; this.b1 = b1; this.b2 = b2; this.a1 = a1; this.a2 = a2; }
  run(x: Float32Array, out: Float32Array) {
    let { x1, x2, y1, y2 } = this;
    const { b0, b1, b2, a1, a2 } = this;
    for (let i = 0; i < x.length; i++) {
      const v = x[i], y = b0 * v + b1 * x1 + b2 * x2 - a1 * y1 - a2 * y2;
      x2 = x1; x1 = v; y2 = y1; y1 = y; out[i] = y;
    }
    this.x1 = x1; this.x2 = x2; this.y1 = y1; this.y2 = y2;
  }
}

/** ITU-R BS.1770 K-weighting (pre-filter shelf + RLB high-pass) for any sample rate (libebur128's formulas) */
export function kWeighting(sr: number): Biquad[] {
  let f0 = 1681.974450955533, G = 3.999843853973347, Q = 0.7071752369554196;
  let K = Math.tan(Math.PI * f0 / sr);
  const Vh = Math.pow(10, G / 20), Vb = Math.pow(Vh, 0.4996667741545416);
  let a0 = 1 + K / Q + K * K;
  const shelf = new Biquad((Vh + Vb * K / Q + K * K) / a0, 2 * (K * K - Vh) / a0, (Vh - Vb * K / Q + K * K) / a0, 2 * (K * K - 1) / a0, (1 - K / Q + K * K) / a0);
  f0 = 38.13547087602444; Q = 0.5003270373238773;
  K = Math.tan(Math.PI * f0 / sr);
  a0 = 1 + K / Q + K * K;
  const hp = new Biquad(1, -2, 1, 2 * (K * K - 1) / a0, (1 - K / Q + K * K) / a0);
  return [shelf, hp];
}

export const hzToMel = (f: number) => 2595 * Math.log10(1 + f / 700);
export const melToHz = (m: number) => 700 * (Math.pow(10, m / 2595) - 1);

/** triangular mel filters: for band b, bins lo[b]..hi[b] (inclusive) with weights w[b] */
export function melBank(nBands: number, nfft: number, sr: number, fmin: number, fmax: number) {
  const mlo = hzToMel(fmin), mhi = hzToMel(fmax), bins = nfft / 2 + 1, hzPerBin = sr / nfft;
  const edges: number[] = [];
  for (let i = 0; i < nBands + 2; i++) edges.push(melToHz(mlo + (mhi - mlo) * i / (nBands + 1)) / hzPerBin);
  const lo = new Int32Array(nBands), hi = new Int32Array(nBands), w: Float64Array[] = [];
  for (let b = 0; b < nBands; b++) {
    const l = edges[b], c = edges[b + 1], r = edges[b + 2];
    let a = Math.max(0, Math.floor(l)), z = Math.min(bins - 1, Math.ceil(r));
    const ws: number[] = [];
    for (let k = a; k <= z; k++) ws.push(k <= c ? (c > l ? (k - l) / (c - l) : 1) : (r > c ? (r - k) / (r - c) : 1));
    // a band narrower than a bin still takes the nearest bin
    if (!ws.some((v) => v > 0)) { a = z = Math.min(bins - 1, Math.round(c)); ws.length = 0; ws.push(1); }
    let s = 0; for (const v of ws) s += Math.max(0, v);
    lo[b] = a; hi[b] = z; w.push(Float64Array.from(ws, (v) => Math.max(0, v) / (s || 1)));
  }
  return { lo, hi, w, center: Array.from({ length: nBands }, (_, b) => edges[b + 1] * hzPerBin) };
}

// ------------------------------------------------------------------ small statistics helpers

export function percentile(a: ArrayLike<number>, p: number): number {
  const s = Float64Array.from(a as any).sort();
  if (!s.length) return 0;
  const x = Math.min(s.length - 1, Math.max(0, p / 100 * (s.length - 1))), i = Math.floor(x), f = x - i;
  return i + 1 < s.length ? s[i] * (1 - f) + s[i + 1] * f : s[i];
}
export function mean(a: ArrayLike<number>, from = 0, to = a.length): number {
  let s = 0, n = 0;
  for (let i = Math.max(0, from); i < Math.min(a.length, to); i++) { s += a[i]; n++; }
  return n ? s / n : 0;
}
/** weighted median of values v with weights w */
export function wmedian(v: number[], w: number[]): number {
  const idx = v.map((_, i) => i).sort((a, b) => v[a] - v[b]);
  let tot = 0; for (const x of w) tot += x;
  let acc = 0;
  for (const i of idx) { acc += w[i]; if (acc >= tot / 2) return v[i]; }
  return v.length ? v[idx[idx.length - 1]] : 0;
}
export const db = (p: number) => 10 * Math.log10(p + 1e-12);
