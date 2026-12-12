// Node image codec for the shared optimizer (src/core/perf.ts), with no dependencies:
//   PNG  decode: every colour type and bit depth, palette + tRNS, Adam7 interlace -> RGBA8
//        encode: RGBA8, per-row adaptive filter (min sum of |bytes|), zlib level 9
//   JPEG size only (SOF header): counted for memory, skipped by pixel fixes
import { inflateSync, deflateSync } from 'node:zlib';
import { crc32 } from '../src/io/zip.ts';
import type { ImageCodec, Raster, Bytes } from '../src/core/perf.ts';

const SIG = [137, 80, 78, 71, 13, 10, 26, 10];
const u8 = async (b: Bytes) => (b instanceof Uint8Array ? b : new Uint8Array(await b.arrayBuffer()));

export function decodePng(b: Uint8Array): Raster {
  for (let i = 0; i < 8; i++) if (b[i] !== SIG[i]) throw new Error('not a PNG');
  const dv = new DataView(b.buffer, b.byteOffset, b.byteLength);
  let w = 0, h = 0, depth = 8, ctype = 6, interlace = 0;
  let pal: Uint8Array | null = null, trns: Uint8Array | null = null;
  const idat: Uint8Array[] = [];
  for (let o = 8; o + 8 <= b.length;) {
    const len = dv.getUint32(o), type = String.fromCharCode(b[o + 4], b[o + 5], b[o + 6], b[o + 7]), data = b.subarray(o + 8, o + 8 + len);
    if (type === 'IHDR') { w = dv.getUint32(o + 8); h = dv.getUint32(o + 12); depth = b[o + 16]; ctype = b[o + 17]; interlace = b[o + 20]; }
    else if (type === 'PLTE') pal = data;
    else if (type === 'tRNS') trns = data;
    else if (type === 'IDAT') idat.push(data);
    else if (type === 'IEND') break;
    o += 12 + len;
  }
  const ch = ({ 0: 1, 2: 3, 3: 1, 4: 2, 6: 4 } as Record<number, number>)[ctype];
  if (!ch || !w || !h) throw new Error('unsupported PNG');
  const raw = inflateSync(Buffer.concat(idat));
  const out = new Uint8Array(w * h * 4);
  const bpp = Math.max(1, (ch * depth) >> 3);
  const passes = interlace ? [[0, 0, 8, 8], [4, 0, 8, 8], [0, 4, 4, 8], [2, 0, 4, 4], [0, 2, 2, 4], [1, 0, 2, 2], [0, 1, 1, 2]] : [[0, 0, 1, 1]];
  const sample = (row: Uint8Array, i: number) => {   // i-th sample in a row, scaled to 8 bits
    if (depth === 8) return row[i];
    if (depth === 16) return row[i * 2];
    const per = 8 / depth, byte = row[Math.floor(i / per)], shift = 8 - depth * (i % per + 1), v = (byte >> shift) & ((1 << depth) - 1);
    return ctype === 3 ? v : Math.round(v * 255 / ((1 << depth) - 1));
  };
  const raw16 = (row: Uint8Array, i: number) => (depth === 16 ? (row[i * 2] << 8) | row[i * 2 + 1] : depth < 8 ? (() => { const per = 8 / depth, byte = row[Math.floor(i / per)]; return (byte >> (8 - depth * (i % per + 1))) & ((1 << depth) - 1); })() : row[i]);
  let pos = 0;
  for (const [x0, y0, dx, dy] of passes) {
    const pw = Math.ceil((w - x0) / dx), ph = Math.ceil((h - y0) / dy);
    if (pw <= 0 || ph <= 0) continue;
    const stride = Math.ceil(pw * ch * depth / 8);
    let prevOff = -1;
    for (let y = 0; y < ph; y++) {
      // undo the row filter in place
      const f = raw[pos], ro = pos + 1;
      pos += 1 + stride;
      if (f === 1) for (let i = bpp; i < stride; i++) raw[ro + i] = (raw[ro + i] + raw[ro + i - bpp]) & 255;
      else if (f === 2 && prevOff >= 0) for (let i = 0; i < stride; i++) raw[ro + i] = (raw[ro + i] + raw[prevOff + i]) & 255;
      else if (f === 3) for (let i = 0; i < stride; i++) { const a = i >= bpp ? raw[ro + i - bpp] : 0, up = prevOff >= 0 ? raw[prevOff + i] : 0; raw[ro + i] = (raw[ro + i] + ((a + up) >> 1)) & 255; }
      else if (f === 4) for (let i = 0; i < stride; i++) {
        const a = i >= bpp ? raw[ro + i - bpp] : 0, up = prevOff >= 0 ? raw[prevOff + i] : 0, c = i >= bpp && prevOff >= 0 ? raw[prevOff + i - bpp] : 0;
        const p = a + up - c, pa = p > a ? p - a : a - p, pb = p > up ? p - up : up - p, pc = p > c ? p - c : c - p;
        raw[ro + i] = (raw[ro + i] + (pa <= pb && pa <= pc ? a : pb <= pc ? up : c)) & 255;
      }
      prevOff = ro;
      const row = raw.subarray(ro, ro + stride), Y = y0 + y * dy;
      if (!interlace && depth === 8 && ctype === 6) { out.set(row, Y * w * 4); continue; }
      if (!interlace && depth === 8 && ctype === 2 && !trns) {
        for (let x = 0, o = Y * w * 4; x < w; x++, o += 4) { out[o] = row[x * 3]; out[o + 1] = row[x * 3 + 1]; out[o + 2] = row[x * 3 + 2]; out[o + 3] = 255; }
        continue;
      }
      for (let x = 0; x < pw; x++) {
        const X = x0 + x * dx, o = (Y * w + X) * 4;
        if (ctype === 3) {
          const k = sample(row, x);
          out[o] = pal ? pal[k * 3] : 0; out[o + 1] = pal ? pal[k * 3 + 1] : 0; out[o + 2] = pal ? pal[k * 3 + 2] : 0;
          out[o + 3] = trns && k < trns.length ? trns[k] : 255;
        } else if (ctype === 0 || ctype === 4) {
          const g = sample(row, x * (ctype === 4 ? 2 : 1));
          out[o] = out[o + 1] = out[o + 2] = g;
          if (ctype === 4) out[o + 3] = sample(row, x * 2 + 1);
          else out[o + 3] = trns && trns.length >= 2 && raw16(row, x) === (depth === 16 ? (trns[0] << 8) | trns[1] : trns[1]) ? 0 : 255;
        } else {
          const n = ctype === 6 ? 4 : 3;
          out[o] = sample(row, x * n); out[o + 1] = sample(row, x * n + 1); out[o + 2] = sample(row, x * n + 2);
          if (ctype === 6) out[o + 3] = sample(row, x * n + 3);
          else {
            const t = trns && trns.length >= 6 && [0, 1, 2].every((c) => raw16(row, x * 3 + c) === (depth === 16 ? (trns![c * 2] << 8) | trns![c * 2 + 1] : trns![c * 2 + 1]));
            out[o + 3] = t ? 0 : 255;
          }
        }
      }
    }
  }
  return { w, h, data: out };
}

function chunk(type: string, data: Uint8Array) {
  const b = new Uint8Array(12 + data.length), dv = new DataView(b.buffer);
  dv.setUint32(0, data.length);
  for (let i = 0; i < 4; i++) b[4 + i] = type.charCodeAt(i);
  b.set(data, 8);
  dv.setUint32(8 + data.length, crc32(b.subarray(4, 8 + data.length)));
  return b;
}

export function encodePng(w: number, h: number, rgba: Uint8Array | Uint8ClampedArray): Uint8Array {
  const stride = w * 4, raw = new Uint8Array((stride + 1) * h), cand = Array.from({ length: 5 }, () => new Uint8Array(stride));
  for (let y = 0; y < h; y++) {
    const row = rgba.subarray(y * stride, (y + 1) * stride), prev = y ? rgba.subarray((y - 1) * stride, y * stride) : null;
    let best = 0, bestSum = Infinity;
    for (let f = 0; f < 5; f++) {
      const c = cand[f]; let sum = 0;
      for (let i = 0; i < stride; i++) {
        const a = i >= 4 ? row[i - 4] : 0, up = prev ? prev[i] : 0, ul = prev && i >= 4 ? prev[i - 4] : 0;
        let p = 0;
        if (f === 1) p = a; else if (f === 2) p = up; else if (f === 3) p = (a + up) >> 1;
        else if (f === 4) { const q = a + up - ul, pa = Math.abs(q - a), pb = Math.abs(q - up), pc = Math.abs(q - ul); p = pa <= pb && pa <= pc ? a : pb <= pc ? up : ul; }
        const v = (row[i] - p) & 255; c[i] = v; sum += v < 128 ? v : 256 - v;
        if (sum >= bestSum) break;
      }
      if (sum < bestSum) { bestSum = sum; best = f; }
    }
    // recompute the winner fully (the loop above may have stopped early for other filters)
    const c = cand[best];
    for (let i = 0; i < stride; i++) {
      const a = i >= 4 ? row[i - 4] : 0, up = prev ? prev[i] : 0, ul = prev && i >= 4 ? prev[i - 4] : 0;
      let p = 0;
      if (best === 1) p = a; else if (best === 2) p = up; else if (best === 3) p = (a + up) >> 1;
      else if (best === 4) { const q = a + up - ul, pa = Math.abs(q - a), pb = Math.abs(q - up), pc = Math.abs(q - ul); p = pa <= pb && pa <= pc ? a : pb <= pc ? up : ul; }
      c[i] = (row[i] - p) & 255;
    }
    raw[y * (stride + 1)] = best; raw.set(c, y * (stride + 1) + 1);
  }
  const ihdr = new Uint8Array(13), dv = new DataView(ihdr.buffer);
  dv.setUint32(0, w); dv.setUint32(4, h); ihdr[8] = 8; ihdr[9] = 6;
  const parts = [new Uint8Array(SIG), chunk('IHDR', ihdr), chunk('IDAT', deflateSync(raw, { level: 9 })), chunk('IEND', new Uint8Array(0))];
  return new Uint8Array(Buffer.concat(parts));
}

/** width/height from a JPEG's SOF marker */
export function jpegSize(b: Uint8Array): { w: number; h: number } | null {
  if (b[0] !== 0xff || b[1] !== 0xd8) return null;
  for (let o = 2; o + 9 < b.length;) {
    if (b[o] !== 0xff) { o++; continue; }
    const m = b[o + 1], len = (b[o + 2] << 8) | b[o + 3];
    if (m >= 0xc0 && m <= 0xcf && m !== 0xc4 && m !== 0xc8 && m !== 0xcc) return { h: (b[o + 5] << 8) | b[o + 6], w: (b[o + 7] << 8) | b[o + 8] };
    o += 2 + len;
  }
  return null;
}

export const nodeCodec: ImageCodec = {
  async decode(bytes) {
    const b = await u8(bytes);
    if (b[0] === 137 && b[1] === 80) return decodePng(b);
    const j = jpegSize(b);
    return j ? { ...j, data: null } : null;
  },
  async encodePng(w, h, rgba) { return encodePng(w, h, rgba); },
};

/** Main colour of an image (particleBurst colorMode on a background image): a small histogram of 12 hue bins plus one
 *  grey bin (saturation < 0.15, or very dark), weighted by alpha; the mean RGB of the heaviest bin, as "rrggbb".
 *  PNG only (no JPEG decoder here): other formats return { error }. Samples at most ~64k pixels. */
export function imageMainColor(b: Uint8Array): { hex: string } | { error: string } {
  if (!(b[0] === 137 && b[1] === 80 && b[2] === 78 && b[3] === 71)) return { error: jpegSize(b) ? 'JPEG 은 색을 읽지 못합니다(PNG 만 지원)' : 'PNG 가 아닙니다' };
  let r: Raster;
  try { r = decodePng(b); } catch (e: any) { return { error: `PNG 를 읽지 못했습니다: ${e.message}` }; }
  const d = r.data!, n = r.w * r.h, step = Math.max(1, Math.floor(Math.sqrt(n / 65536)));
  const W = new Float64Array(13), R = new Float64Array(13), G = new Float64Array(13), B = new Float64Array(13);
  for (let y = 0; y < r.h; y += step) for (let x = 0; x < r.w; x += step) {
    const i = (y * r.w + x) * 4, a = d[i + 3] / 255;
    if (a <= 0) continue;
    const rr = d[i], gg = d[i + 1], bb = d[i + 2], mx = Math.max(rr, gg, bb), mn = Math.min(rr, gg, bb);
    let k = 12;
    if (mx >= 20 && (mx - mn) / mx >= 0.15) {
      const dd = mx - mn;
      let h = mx === rr ? ((gg - bb) / dd) % 6 : mx === gg ? (bb - rr) / dd + 2 : (rr - gg) / dd + 4;
      h = ((h * 60) + 360) % 360;
      k = Math.floor(h / 30) % 12;
    }
    W[k] += a; R[k] += rr * a; G[k] += gg * a; B[k] += bb * a;
  }
  let best = 0;
  for (let k = 1; k < 13; k++) if (W[k] > W[best]) best = k;
  if (!(W[best] > 0)) return { error: '보이는 픽셀이 없습니다(전부 투명)' };
  const h2 = (v: number) => Math.max(0, Math.min(255, Math.round(v))).toString(16).padStart(2, '0');
  return { hex: h2(R[best] / W[best]) + h2(G[best] / W[best]) + h2(B[best] / W[best]) };
}
