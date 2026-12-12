// Lag analysis and one-click optimizations.
//
// Analysis (static, from the level + its images):
//   image memory   decoded RGBA32 = w*h*4 bytes per referenced image (the game keeps them as textures)
//   visible decos  how many decorations are visible at once, and their screen area ("overdraw" in
//                  full screens; a 1920x1080 picture at scale 279 = 1 screen, measured at the
//                  decoration's initial scale and capped at 1 screen per decoration)
//   filters        filters on at the same time, heavy ones weighted
//   event density  events per 1/60 s frame, and toggles closer than one frame (lost at 60 fps)
//
// Fixes (all undoable except file writes, which keep a backup in <level>/_vfxedit_backup/):
//   events  exact duplicates, out-of-range floors, MoveDecorations tags that match nothing,
//           and same-instant MoveDecorations with identical fields merged into one event
//   unused  decorations that are never shown; image files no version references (moved, not deleted)
//   dedupe  pixel-identical images -> one file
//   crop    transparent margins cut equally on both sides, so the picture's centre (= the pivot)
//           stays put and no position / pivot / scale correction is needed; re-encoded PNG
//   solid   single-colour opaque pictures -> a tiny picture (new file <name>_solidK.png) with the
//           decoration's scale and its scale events multiplied back by K
//
// Shared by the browser editor and the `vfx` command-line tool. Everything that touches files or
// pixels goes through a PerfHost: the editor decodes/encodes with canvas, the CLI with a small PNG
// codec on node:zlib.
import { eventTime } from './timing.ts';
import type { FloorTimes } from './timing.ts';
import type { Item } from './doc.ts';
import { canon } from './util.ts';

export type Bytes = Blob | Uint8Array;
/** decoded RGBA8 pixels; data null = size known but pixels not readable here (e.g. JPEG in the CLI) */
export type Raster = { w: number; h: number; data: Uint8Array | Uint8ClampedArray | null };
export interface ImageCodec {
  decode(bytes: Bytes, name: string): Promise<Raster | null>;
  encodePng(w: number, h: number, rgba: Uint8Array | Uint8ClampedArray): Promise<Bytes>;
}
export interface PerfHost {
  doc: { actions: Item[]; decorations: Item[] };
  ft: FloorTimes;
  /** file path -> size in bytes, for every file in the level folder */
  files: Map<string, number>;
  pixelCache: Map<string, PixelInfo>;
  codec: ImageCodec;
  readFile(name: string): Promise<Bytes | null>;
  writeFile(name: string, data: Bytes): Promise<void>;
  progress?(msg: string): void;
}

const FRAME = 1 / 60;
const SCREEN_PX = 1920 * 1080 * 2.79 * 2.79;   // px^2 * (scale/100)^2 that cover one screen at zoom 300
const HEAVY: Record<string, number> = { Bloom: 2, HallOfMirrors: 2, Blur: 2, Glow: 2, VHS: 2, Glitch3: 2, Distorted: 1.5, Mozaic: 1, Grain: 1, Pixelate: 1, Edge: 1 };
const heavyWeight = (name: string) => { for (const k in HEAVY) if (name.includes(k)) return HEAVY[k]; return 1; };

export const imgNames = (doc: { actions: Item[]; decorations: Item[] }) => {
  const s = new Set<string>();
  for (const it of doc.decorations) if (it.obj.decorationImage) s.add(it.obj.decorationImage);
  for (const it of doc.actions) if (it.obj.eventType === 'MoveDecorations' && it.obj.decorationImage) s.add(it.obj.decorationImage);
  return s;
};
const tokens = (tag: any): string[] => String(tag || '').split(/\s+/).filter(Boolean);

/** missing = no such file / not an image; nodata = size known but pixels unreadable (skipped by fixes) */
export type PixelInfo = { missing?: boolean; nodata?: boolean; w: number; h: number; bbox: number[] | null; solid: boolean; color: number[]; hash: string };

async function raster(app: PerfHost, name: string): Promise<Raster | null> {
  const blob = await app.readFile(name);
  if (!blob) return null;
  try { return await app.codec.decode(blob, name); } catch { return null; }
}

/** Pixel facts about one image (cached; the pixels themselves are not kept). */
export async function pixelInfo(app: PerfHost, name: string): Promise<PixelInfo> {
  if (app.pixelCache.has(name)) return app.pixelCache.get(name)!;
  const im = await raster(app, name);
  if (!im) { const r = { missing: true } as PixelInfo; app.pixelCache.set(name, r); return r; }
  const w = im.w, h = im.h, d = im.data;
  if (!d) { const r: PixelInfo = { nodata: true, w, h, bbox: [0, 0, w - 1, h - 1], solid: false, color: [0, 0, 0, 0], hash: 'nodata:' + name }; app.pixelCache.set(name, r); return r; }
  let minX = w, minY = h, maxX = -1, maxY = -1, solid = true;
  const r0 = d[0], g0 = d[1], b0 = d[2], a0 = d[3];
  for (let y = 0; y < h; y++) {
    const row = y * w * 4;
    for (let x = 0; x < w; x++) {
      const o = row + x * 4;
      if (d[o + 3] > 0) { if (x < minX) minX = x; if (x > maxX) maxX = x; if (y < minY) minY = y; if (y > maxY) maxY = y; }
      if (solid && (d[o] !== r0 || d[o + 1] !== g0 || d[o + 2] !== b0 || d[o + 3] !== a0)) solid = false;
    }
  }
  const hash = Array.from(new Uint8Array(await crypto.subtle.digest('SHA-1', d as Uint8Array<ArrayBuffer>))).map((x) => x.toString(16).padStart(2, '0')).join('') + `_${w}x${h}`;
  const r: PixelInfo = { w, h, bbox: maxX < 0 ? null : [minX, minY, maxX, maxY], solid: solid && a0 === 255, color: [r0, g0, b0, a0], hash };
  app.pixelCache.set(name, r);
  return r;
}

export async function analyze(app: PerfHost) {
  const doc = app.doc, ft = app.ft;
  const names = [...imgNames(doc)].sort();
  const imgs: any[] = [];
  for (const [k, n] of names.entries()) {
    if (k % 25 === 0) app.progress?.(`이미지 픽셀 읽는 중 ${k}/${names.length}`);
    const p = await pixelInfo(app, n);
    imgs.push({ name: n, ...p, bytes: app.files.get(n) ?? 0, mem: p.missing ? 0 : p.w * p.h * 4 });
  }
  const IMG = /\.(png|jpe?g|gif|webp)$/i;
  // only files in the level folder itself or in a subfolder the level takes images from count: screenshots in
  // captures/, the editor's _vfxedit_backup/ and other side folders are not level assets
  const dirOf = (n: string) => n.replace(/\\/g, '/').replace(/\/?[^/]*$/, '');
  const assetDirs = new Set(names.map(dirOf));
  const unusedFiles = [...app.files.keys()].filter((n: string) => IMG.test(n) && !names.includes(n)
    && !/(^|[\\/])_vfxedit_backup[\\/]/.test(n) && (dirOf(n) === '' || assetDirs.has(dirOf(n))));
  // decoration visibility over time
  const decos: any[] = doc.decorations.map((it: Item) => it.obj);
  const cache = app.pixelCache;
  const byTok = new Map<string, number[]>();
  decos.forEach((d, i) => { for (const t of tokens(d.tag)) { if (!byTok.has(t)) byTok.set(t, []); byTok.get(t)!.push(i); } });
  const area = decos.map((d) => {
    const p = cache.get(d.decorationImage);
    if (!p || p.missing) return 0;
    const s = d.scale || [100, 100];
    // one decoration cannot cover more than the screen (the rest is clipped)
    return Math.min(1, p.w * p.h * Math.abs(+s[0] || 0) / 100 * Math.abs(+s[1] || 0) / 100 / SCREEN_PX);
  });
  const vis = decos.map((d) => (d.eventType === 'AddDecoration' || d.eventType === 'AddText') && d.visible !== false && d.maskingType !== 'Mask');
  const evs = doc.actions.map((it: Item) => ({ a: it.obj, t: eventTime(ft, it.obj) })).sort((p: any, q: any) => p.t - q.t);
  let nVis = vis.filter(Boolean).length, over = vis.reduce((s, v, i) => s + (v ? area[i] : 0), 0);
  let maxVis = nVis, maxVisT = 0, maxOver = over, maxOverT = 0;
  // filters
  const on = new Map<string, boolean>(); let maxF = 0, maxFT = 0, maxHeavy = 0, maxHeavyT = 0, heavySec = 0, lastT = evs[0]?.t ?? 0;
  const heavyNow = () => [...on].filter(([, v]) => v).reduce((s, [k]) => s + (heavyWeight(k) >= 2 ? 1 : 0), 0);
  // density
  const bins = new Map<number, number>(); let subFrame = 0; const lastTog = new Map<string, number>();
  for (const { a, t } of evs) {
    const b = Math.floor(t / FRAME); bins.set(b, (bins.get(b) || 0) + 1);
    if (heavyNow() >= 2) heavySec += t - lastT;
    lastT = t;
    const et = a.eventType;
    if (et === 'MoveDecorations' && a.visible != null) {
      for (const tok of tokens(a.tag)) for (const i of byTok.get(tok) || []) {
        const v = !!a.visible && decos[i].maskingType !== 'Mask';
        if (v !== vis[i]) { vis[i] = v; nVis += v ? 1 : -1; over += v ? area[i] : -area[i]; }
      }
      if (nVis > maxVis) { maxVis = nVis; maxVisT = t; }
      if (over > maxOver) { maxOver = over; maxOverT = t; }
    }
    let fk: string | null = null;
    if (et === 'SetFilter') fk = a.filter; else if (et === 'SetFilterAdvanced') fk = String(a.filter).replace('CameraFilterPack_', '');
    else if (et === 'Bloom') fk = 'Bloom'; else if (et === 'HallOfMirrors') fk = 'HallOfMirrors';
    if (fk) {
      if (a.disableOthers) for (const k of on.keys()) on.set(k, false);
      on.set(fk, a.enabled !== false);
      const n = [...on.values()].filter(Boolean).length, hv = heavyNow();
      if (n > maxF) { maxF = n; maxFT = t; }
      if (hv > maxHeavy) { maxHeavy = hv; maxHeavyT = t; }
    }
    const tk = et === 'MoveDecorations' ? 'md:' + a.tag + ':' + (a.visible != null ? 'v' : a.decorationImage ? 'i' : '-') : fk ? 'f:' + fk : null;
    if (tk) { const p = lastTog.get(tk); if (p != null && t - p > 0 && t - p < FRAME) subFrame++; lastTog.set(tk, t); }
  }
  let maxBin = 0, maxBinT = 0, busy = 0;
  for (const [b, n] of bins) { if (n > maxBin) { maxBin = n; maxBinT = b * FRAME; } if (n > 40) busy++; }
  const mem = imgs.reduce((s: number, x: any) => s + x.mem, 0), bytes = imgs.reduce((s: number, x: any) => s + x.bytes, 0);
  const cropMem = imgs.reduce((s: number, x: any) => s + (x.missing ? 0 : symCrop(x).w * symCrop(x).h * 4), 0);
  const m: any = {
    images: imgs.length, mem, bytes, cropMem, actions: doc.actions.length, decorations: decos.length,
    maxVis, maxVisT, maxOver, maxOverT, maxF, maxFT, maxHeavy, maxHeavyT, heavySec, maxBin, maxBinT, busy, subFrame,
    unusedFiles, imgs, missing: imgs.filter((x: any) => x.missing).map((x: any) => x.name),
    big: imgs.filter((x: any) => !x.missing && Math.max(x.w, x.h) > 2048).map((x: any) => `${x.name} ${x.w}×${x.h}`),
  };
  m.warn = warnings(m);
  return m;
}

function warnings(m: any) {
  const W: [string, string][] = [], MB = 1 << 20;
  if (m.mem > 256 * MB) W.push(['e', `이미지 메모리 ${(m.mem / MB).toFixed(0)} MB (256 MB 초과). 크롭·중복 합치기·단색 축소를 해 보세요.`]);
  else if (m.mem > 128 * MB) W.push(['w', `이미지 메모리 ${(m.mem / MB).toFixed(0)} MB (128 MB 초과).`]);
  if (m.big.length) W.push(['w', `2048 px보다 큰 이미지 ${m.big.length}장: ${m.big.slice(0, 4).join(', ')}${m.big.length > 4 ? ' …' : ''}`]);
  if (m.missing.length) W.push(['e', `레벨 폴더에 없는 이미지 ${m.missing.length}장: ${m.missing.slice(0, 4).join(', ')}`]);
  if (m.maxVis > 30) W.push(['w', `동시에 보이는 장식 최대 ${m.maxVis}개 (${m.maxVisT.toFixed(2)} s).`]);
  if (m.maxOver > 4) W.push(['w', `겹쳐 그리는 면적 최대 화면 ${m.maxOver.toFixed(1)}장 분량 (${m.maxOverT.toFixed(2)} s). 큰 투명 PNG가 많으면 GPU가 빈 픽셀까지 그립니다.`]);
  if (m.maxHeavy >= 2) W.push(['w', `무거운 필터(블룸·블러·글로·VHS 등) ${m.maxHeavy}개가 동시에 켜짐 (${m.maxHeavyT.toFixed(2)} s, 합계 ${m.heavySec.toFixed(2)} s).`]);
  if (m.maxF >= 4) W.push(['w', `필터 ${m.maxF}개가 동시에 켜짐 (${m.maxFT.toFixed(2)} s).`]);
  if (m.maxBin > 40) W.push(['w', `한 프레임(1/60 s)에 이벤트 최대 ${m.maxBin}개 (${m.maxBinT.toFixed(2)} s), 40개 넘는 프레임 ${m.busy}개.`]);
  if (m.subFrame) W.push(['i', `같은 대상을 1프레임(16.7 ms)보다 짧은 간격으로 바꾸는 이벤트 ${m.subFrame}개: 60 fps에서는 일부가 보이지 않습니다.`]);
  if (m.unusedFiles.length) W.push(['i', `레벨이 쓰지 않는 이미지 파일 ${m.unusedFiles.length}개.`]);
  if (!W.length) W.push(['ok', '눈에 띄는 렉 원인이 없습니다.']);
  return W;
}

// equal crop on both sides of each axis -> picture centre unchanged
export function symCrop(p: PixelInfo) {
  if (!p.bbox) return { x: Math.floor((p.w - (p.w % 2 ? 1 : 2)) / 2), y: Math.floor((p.h - (p.h % 2 ? 1 : 2)) / 2), w: p.w % 2 ? 1 : 2, h: p.h % 2 ? 1 : 2 };
  const [x0, y0, x1, y1] = p.bbox;
  const cx = Math.min(x0, p.w - 1 - x1), cy = Math.min(y0, p.h - 1 - y1);
  return { x: cx, y: cy, w: p.w - 2 * cx, h: p.h - 2 * cy };
}

export function metricRows(m: any): [string, any][] {
  const MB = 1 << 20;
  return [
    ['이미지 수', m.images], ['이미지 메모리 (MB, RGBA)', (m.mem / MB).toFixed(1)], ['이미지 파일 합 (KB)', (m.bytes / 1024).toFixed(0)],
    ['이벤트 수', m.actions], ['장식 수', m.decorations], ['동시 장식 최대', m.maxVis], ['겹침 면적 최대 (화면)', m.maxOver.toFixed(2)],
    ['필터 동시 최대', m.maxF], ['무거운 필터 동시 최대', m.maxHeavy], ['프레임당 이벤트 최대', m.maxBin],
  ];
}

// ------------------------------------------------------------------ fixes

const deepCanon = canon;

export function fixEvents(app: { ft: FloorTimes }, acts: Item[], decos: Item[]) {
  const n = app.ft.n, known = new Set<string>();
  for (const it of decos) for (const t of tokens(it.obj.tag)) known.add(t);
  const seen = new Set<string>(), out: Item[] = [];
  const st = { dup: 0, range: 0, tag: 0, merged: 0 };
  for (const it of acts) {
    const a = it.obj;
    if (typeof a.floor === 'number' && (a.floor < 0 || a.floor >= n)) { st.range++; continue; }
    const k = deepCanon(a);
    if (seen.has(k) && a.eventType !== 'Bookmark') { st.dup++; continue; }
    seen.add(k);
    if (a.eventType === 'MoveDecorations') {
      const ts = tokens(a.tag), keep = ts.filter((t) => known.has(t));
      if (keep.length !== ts.length) {
        st.tag++;
        if (!keep.length) continue;
        out.push(it.edited({ ...a, tag: keep.join(' ') }));
        continue;
      }
    }
    out.push(it);
  }
  // merge same-instant, zero-duration MoveDecorations with identical fields when no two
  // events of that instant touch the same tag (order cannot matter then)
  const groups = new Map<string, number[]>();
  out.forEach((it, i) => {
    const a = it.obj;
    if (a.eventType !== 'MoveDecorations' || Number(a.duration || 0) !== 0) return;
    const key = a.floor + '@' + Number(a.angleOffset || 0);
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key)!.push(i);
  });
  const drop = new Set<number>(), repl = new Map<number, Item>();
  for (const idx of groups.values()) {
    if (idx.length < 2) continue;
    const toks = idx.flatMap((i) => tokens(out[i].obj.tag));
    if (new Set(toks).size !== toks.length) continue;
    const byFields = new Map<string, number[]>();
    for (const i of idx) { const { tag, ...rest } = out[i].obj; const k = deepCanon(rest); if (!byFields.has(k)) byFields.set(k, []); byFields.get(k)!.push(i); }
    for (const same of byFields.values()) {
      if (same.length < 2) continue;
      const first = same[0];
      repl.set(first, out[first].edited({ ...out[first].obj, tag: same.map((i) => out[i].obj.tag).join(' ') }));
      for (const i of same.slice(1)) drop.add(i);
      st.merged += same.length - 1;
    }
  }
  const res = out.map((it, i) => repl.get(i) || it).filter((_, i) => !drop.has(i));
  return { acts: res, st };
}

export function fixUnusedDecos(acts: Item[], decos: Item[]) {
  const shown = new Set<string>();
  for (const it of acts) { const a = it.obj; if (a.eventType === 'MoveDecorations' && a.visible === true) for (const t of tokens(a.tag)) shown.add(t); }
  const keep: Item[] = [], removed: Item[] = [];
  for (const it of decos) {
    const d = it.obj;
    const never = (d.eventType === 'AddDecoration' || d.eventType === 'AddText') && d.visible === false && (d.hitbox ?? 'None') === 'None'
      && !tokens(d.tag).some((t) => shown.has(t));
    (never ? removed : keep).push(it);
  }
  return { decos: keep, removed: removed.map((it) => it.obj.tag || it.obj.decorationImage) };
}

export async function fixDedupe(app: PerfHost, acts: Item[], decos: Item[]) {
  const names = [...imgNames({ actions: acts, decorations: decos })].sort();
  const canonOf = new Map<string, string>(), byHash = new Map<string, string>();
  for (const n of names) {
    const p = await pixelInfo(app, n); if (p.missing || p.nodata) continue;
    if (byHash.has(p.hash)) canonOf.set(n, byHash.get(p.hash)!); else byHash.set(p.hash, n);
  }
  if (!canonOf.size) return { acts, decos, merged: [] };
  const swap = (it: Item) => (canonOf.has(it.obj.decorationImage) ? it.edited({ ...it.obj, decorationImage: canonOf.get(it.obj.decorationImage) }) : it);
  return { acts: acts.map(swap), decos: decos.map(swap), merged: [...canonOf].map(([a, b]) => `${a} → ${b}`) };
}

const size = (b: Bytes) => (b instanceof Uint8Array ? b.length : b.size);

export async function fixCrop(app: PerfHost, acts: Item[], decos: Item[], minSave = 0.05) {
  const names = [...imgNames({ actions: acts, decorations: decos })].sort();
  const done: any[] = [];
  for (const n of names) {
    const p = await pixelInfo(app, n); if (p.missing || p.nodata || p.solid) continue;
    const c = symCrop(p);
    const save = 1 - (c.w * c.h) / (p.w * p.h);
    if (save < minSave) continue;
    const im = await raster(app, n); if (!im?.data) continue;
    const out = new Uint8Array(c.w * c.h * 4);
    for (let y = 0; y < c.h; y++) out.set(im.data.subarray(((c.y + y) * p.w + c.x) * 4, ((c.y + y) * p.w + c.x + c.w) * 4), y * c.w * 4);
    const png = await app.codec.encodePng(c.w, c.h, out);
    const before = app.files.get(n) || 0;
    await app.writeFile(n, png);
    done.push({ name: n, from: `${p.w}×${p.h}`, to: `${c.w}×${c.h}`, memSaved: (p.w * p.h - c.w * c.h) * 4, bytes: [before, size(png)] });
  }
  return done;
}

function gcd(a: number, b: number) { while (b) [a, b] = [b, a % b]; return a; }

export async function fixSolid(app: PerfHost, acts: Item[], decos: Item[]) {
  const swapped = new Set<string>();
  for (const it of acts) if (it.obj.eventType === 'MoveDecorations' && it.obj.decorationImage) swapped.add(it.obj.decorationImage);
  const byTok = new Map<string, Set<number>>();
  decos.forEach((it, i) => { for (const t of tokens(it.obj.tag)) { if (!byTok.has(t)) byTok.set(t, new Set()); byTok.get(t)!.add(i); } });
  const done: any[] = [];
  let A = acts.slice(), D = decos.slice();
  const names = [...new Set(decos.map((it) => it.obj.decorationImage).filter(Boolean))].sort();
  for (const n of names) {
    if (swapped.has(n)) continue;
    const p = await pixelInfo(app, n); if (p.missing || p.nodata || !p.solid || p.w * p.h < 64 * 64) continue;
    let k = gcd(p.w, p.h); while (k > 128) { const d = [2, 3, 5].find((q) => k % q === 0); if (!d) break; k /= d; }
    if (k < 4) continue;
    const users = new Set(D.map((it, i) => (it.obj.decorationImage === n ? i : -1)).filter((i) => i >= 0));
    // every scale-changing MoveDecorations must target only these decorations or none of them
    let ok = true; const scaleEv: number[] = [];
    A.forEach((it, i) => {
      const a = it.obj; if (a.eventType !== 'MoveDecorations' || !Array.isArray(a.scale)) return;
      const tgt = new Set(tokens(a.tag).flatMap((t) => [...(byTok.get(t) || [])]));
      const hit = [...tgt].filter((j) => users.has(j)).length;
      if (hit && hit !== tgt.size) ok = false; else if (hit) scaleEv.push(i);
    });
    if (!ok) continue;
    const mul = (s: any) => (Array.isArray(s) ? s.map((v: any) => (v == null ? v : Math.round(v * k * 1e4) / 1e4)) : s);
    // written under a new name, so the original file stays valid for undo / the unsaved level
    const nn = n.replace(/(\.[^.]+)?$/, `_solid${k}.png`);
    for (const i of users) D[i] = D[i].edited({ ...D[i].obj, decorationImage: nn, scale: mul(D[i].obj.scale || [100, 100]) });
    for (const i of scaleEv) A[i] = A[i].edited({ ...A[i].obj, scale: mul(A[i].obj.scale) });
    const w = p.w / k, h = p.h / k, px = new Uint8Array(w * h * 4);
    for (let i = 0; i < px.length; i += 4) { px[i] = p.color[0]; px[i + 1] = p.color[1]; px[i + 2] = p.color[2]; px[i + 3] = 255; }
    await app.writeFile(nn, await app.codec.encodePng(w, h, px));
    done.push({ name: n, file: nn, from: `${p.w}×${p.h}`, to: `${w}×${h}`, k, memSaved: (p.w * p.h - w * h) * 4, decos: users.size, events: scaleEv.length });
  }
  return { acts: A, decos: D, done };
}
