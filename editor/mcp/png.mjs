// Minimal PNG tools for the MCP server (no npm packages): decode PNGs to RGB, scale, lay out a labelled contact sheet,
// and encode RGB PNGs. Decoding and crc32 are shared with the CLI (cli/png.ts, src/io/zip.ts).
// Labels use a built-in 5x7 pixel font (ASCII letters, digits, a few symbols).
import zlib from 'node:zlib';
import { decodePng as decodeRgba } from '../cli/png.ts';
import { crc32 } from '../src/io/zip.ts';

/** any PNG (every colour type and bit depth, palette, interlace; the shared decoder in cli/png.ts) -> {w, h, rgb}; alpha is dropped */
export function decodePng(buf) {
  let r;
  try { r = decodeRgba(buf); } catch (e) { throw new Error(`PNG를 읽지 못함: ${e.message}`); }
  const { w, h, data } = r, rgb = Buffer.alloc(w * h * 3);
  for (let i = 0, j = 0; i < data.length; i += 4, j += 3) { rgb[j] = data[i]; rgb[j + 1] = data[i + 1]; rgb[j + 2] = data[i + 2]; }
  return { w, h, rgb };
}

// The encoder stays here on purpose: one fixed filter and zlib level 6 make contact sheets ~20x faster than the
// small-file encoder in cli/png.ts (5 adaptive filters, level 9), which is meant for decoration images.
function chunk(t, d) { const l = Buffer.alloc(4); l.writeUInt32BE(d.length); const td = Buffer.concat([Buffer.from(t, 'ascii'), d]); const c = Buffer.alloc(4); c.writeUInt32BE(crc32(td)); return Buffer.concat([l, td, c]); }
export function encodePng(img) {
  const { w, h, rgb } = img, raw = Buffer.alloc(h * (w * 3 + 1));
  for (let y = 0; y < h; y++) { raw[y * (w * 3 + 1)] = 1; for (let i = 0; i < w * 3; i++) raw[y * (w * 3 + 1) + 1 + i] = (rgb[y * w * 3 + i] - (i >= 3 ? rgb[y * w * 3 + i - 3] : 0)) & 255; }
  const ih = Buffer.alloc(13); ih.writeUInt32BE(w); ih.writeUInt32BE(h, 4); ih[8] = 8; ih[9] = 2;
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', ih), chunk('IDAT', zlib.deflateSync(raw, { level: 6 })), chunk('IEND', Buffer.alloc(0))]);
}

export function blank(w, h, v = 0) { return { w, h, rgb: Buffer.alloc(w * h * 3, v) }; }

/** area-average scale to width W (keeps aspect unless H given) */
export function scale(img, W, H) {
  H = H || Math.max(1, Math.round(img.h * W / img.w));
  if (W === img.w && H === img.h) return img;
  const out = blank(W, H);
  for (let y = 0; y < H; y++) {
    const y0 = Math.floor(y * img.h / H), y1 = Math.max(y0 + 1, Math.floor((y + 1) * img.h / H));
    for (let x = 0; x < W; x++) {
      const x0 = Math.floor(x * img.w / W), x1 = Math.max(x0 + 1, Math.floor((x + 1) * img.w / W));
      let r = 0, g = 0, b = 0, n = 0;
      for (let yy = y0; yy < y1; yy++) for (let xx = x0; xx < x1; xx++) { const i = (yy * img.w + xx) * 3; r += img.rgb[i]; g += img.rgb[i + 1]; b += img.rgb[i + 2]; n++; }
      const j = (y * W + x) * 3; out.rgb[j] = r / n; out.rgb[j + 1] = g / n; out.rgb[j + 2] = b / n;
    }
  }
  return out;
}

export function blit(dst, src, dx, dy) {
  for (let y = 0; y < src.h; y++) {
    const ty = dy + y; if (ty < 0 || ty >= dst.h) continue;
    const x0 = Math.max(0, -dx), x1 = Math.min(src.w, dst.w - dx);
    if (x1 > x0) src.rgb.copy(dst.rgb, (ty * dst.w + dx + x0) * 3, (y * src.w + x0) * 3, (y * src.w + x1) * 3);
  }
}

function fill(img, x, y, w, h, c, alpha = 1) {
  for (let yy = Math.max(0, y); yy < Math.min(img.h, y + h); yy++) for (let xx = Math.max(0, x); xx < Math.min(img.w, x + w); xx++) {
    const i = (yy * img.w + xx) * 3;
    for (let k = 0; k < 3; k++) img.rgb[i + k] = Math.round(img.rgb[i + k] * (1 - alpha) + c[k] * alpha);
  }
}

// 5x7 font, each glyph = 7 rows of 5 bits (MSB = left)
const G = {
  ' ': [0, 0, 0, 0, 0, 0, 0], '0': [14, 17, 19, 21, 25, 17, 14], '1': [4, 12, 4, 4, 4, 4, 14], '2': [14, 17, 1, 2, 4, 8, 31], '3': [31, 2, 4, 2, 1, 17, 14],
  '4': [2, 6, 10, 18, 31, 2, 2], '5': [31, 16, 30, 1, 1, 17, 14], '6': [6, 8, 16, 30, 17, 17, 14], '7': [31, 1, 2, 4, 8, 8, 8], '8': [14, 17, 17, 14, 17, 17, 14],
  '9': [14, 17, 17, 15, 1, 2, 12], '.': [0, 0, 0, 0, 0, 12, 12], ',': [0, 0, 0, 0, 12, 4, 8], ':': [0, 12, 12, 0, 12, 12, 0], '-': [0, 0, 0, 31, 0, 0, 0],
  '+': [0, 4, 4, 31, 4, 4, 0], '#': [10, 10, 31, 10, 31, 10, 10], '/': [1, 1, 2, 4, 8, 16, 16], '|': [4, 4, 4, 4, 4, 4, 4], '(': [2, 4, 8, 8, 8, 4, 2],
  ')': [8, 4, 2, 2, 2, 4, 8], '=': [0, 0, 31, 0, 31, 0, 0], '%': [24, 25, 2, 4, 8, 19, 3], '_': [0, 0, 0, 0, 0, 0, 31], '!': [4, 4, 4, 4, 4, 0, 4], '?': [14, 17, 1, 2, 4, 0, 4],
  A: [14, 17, 17, 31, 17, 17, 17], B: [30, 17, 17, 30, 17, 17, 30], C: [14, 17, 16, 16, 16, 17, 14], D: [28, 18, 17, 17, 17, 18, 28], E: [31, 16, 16, 30, 16, 16, 31],
  F: [31, 16, 16, 30, 16, 16, 16], G: [14, 17, 16, 23, 17, 17, 15], H: [17, 17, 17, 31, 17, 17, 17], I: [14, 4, 4, 4, 4, 4, 14], J: [7, 2, 2, 2, 2, 18, 12],
  K: [17, 18, 20, 24, 20, 18, 17], L: [16, 16, 16, 16, 16, 16, 31], M: [17, 27, 21, 21, 17, 17, 17], N: [17, 17, 25, 21, 19, 17, 17], O: [14, 17, 17, 17, 17, 17, 14],
  P: [30, 17, 17, 30, 16, 16, 16], Q: [14, 17, 17, 17, 21, 18, 13], R: [30, 17, 17, 30, 20, 18, 17], S: [15, 16, 16, 14, 1, 1, 30], T: [31, 4, 4, 4, 4, 4, 4],
  U: [17, 17, 17, 17, 17, 17, 14], V: [17, 17, 17, 17, 17, 10, 4], W: [17, 17, 17, 21, 21, 21, 10], X: [17, 17, 10, 4, 10, 17, 17], Y: [17, 17, 17, 10, 4, 4, 4],
  Z: [31, 1, 2, 4, 8, 16, 31],
};
/** draw text (upper-cased; unknown characters become '?') on a dark box; returns the box width */
export function label(img, text, x, y, s = 2) {
  const t = String(text).toUpperCase(), cw = 6 * s, w = t.length * cw + 2 * s + 4, h = 7 * s + 2 * s + 4;
  fill(img, x, y, w, h, [0, 0, 0], 0.7);
  for (let k = 0; k < t.length; k++) {
    const g = G[t[k]] || G['?'];
    for (let r = 0; r < 7; r++) for (let c = 0; c < 5; c++) if (g[r] & (16 >> c)) fill(img, x + 2 + s + k * cw + c * s, y + 2 + s + r * s, s, s, [255, 255, 255]);
  }
  return w;
}

/** grid of images (scaled to cellW) with one label per cell */
export function sheet(imgs, labels, { cellW = 480, cols = 4, gap = 4 } = {}) {
  const cells = imgs.map((im) => scale(im, cellW));
  const cellH = Math.max(...cells.map((c) => c.h));
  cols = Math.min(cols, cells.length);
  const rows = Math.ceil(cells.length / cols);
  const out = blank(cols * cellW + (cols - 1) * gap, rows * cellH + (rows - 1) * gap, 40);
  const s = cellW >= 400 ? 2 : 1;
  cells.forEach((c, i) => {
    const x = (i % cols) * (cellW + gap), y = Math.floor(i / cols) * (cellH + gap);
    blit(out, c, x, y);
    if (labels?.[i]) label(out, labels[i], x + 4, y + 4, s);
  });
  return out;
}

/** mean absolute difference (0-255) of two images after scaling both to 320 px wide */
export function meanDiff(a, b) {
  const A = scale(a, 320), B = scale(b, 320, A.h);
  let s = 0; for (let i = 0; i < A.rgb.length; i++) s += Math.abs(A.rgb[i] - B.rgb[i]);
  return s / A.rgb.length;
}
/** average colour [r, g, b] */
export function meanColor(a) {
  const A = scale(a, 160); const m = [0, 0, 0];
  for (let i = 0; i < A.rgb.length; i += 3) for (let k = 0; k < 3; k++) m[k] += A.rgb[i + k];
  return m.map((v) => v / (A.rgb.length / 3));
}
