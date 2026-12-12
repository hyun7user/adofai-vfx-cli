// Frame-state snapshots of the web preview (no drawing): what Preview.advance(t) leaves in the camera, background,
// flash, filters, bloom, decorations and track at a list of times. Used to check that moving the state code into
// src/core/state.ts did not change the preview (tests/state.test.ts, and by hand before/after a refactor):
//   node tests/previewsnap.ts LEVEL.adofai OUT.json      (writes the snapshot)
// Runs the real src/ui/preview.ts under a tiny DOM stub (no canvas is ever drawn).
import fs from 'node:fs';
import { AdofaiDoc } from '../src/core/doc.ts';
import { floorTimes } from '../src/core/timing.ts';

/** minimal globals so Preview's constructor (event listeners, an offscreen canvas) runs in Node */
export function stubDom() {
  const g = globalThis as any;
  const el = () => ({ addEventListener() {}, getContext: () => null, style: {}, width: 0, height: 0, getBoundingClientRect: () => ({ left: 0, top: 0, width: 1, height: 1 }) });
  if (!g.document) g.document = { createElement: el };
  if (!g.window) g.window = { addEventListener() {} };
  return el;
}

export async function newPreview(text: string) {
  const el = stubDom();
  const { Preview } = await import('../src/ui/preview.ts');
  const doc = new AdofaiDoc(text);
  const app: any = { doc, ft: floorTimes(doc.angleData, doc.settings, doc.actions), requestDraw() {}, imageUrl: async () => null, showBadges() {} };
  const p = new Preview(el() as any, app);
  p.rebuild();
  return p;
}

const R = (x: any) => (typeof x === 'number' ? (isFinite(x) ? Math.round(x * 1e6) / 1e6 : String(x)) : x);
const tw = (w: any, t: number) => R(w.at(t));
/** everything the frame at t depends on, as plain JSON (after p.advance(t)) */
export function frameState(p: any, t: number) {
  p.advance(t);
  const cam = p.cam, [cx, cy] = p.camCenter(t);
  const sf: any = {}; for (const [k, F] of p.sf) sf[k] = [F.on, tw(F.v, t)];
  const afx: any = {}; for (const [k, F] of p.afx) { const q: any = {}; for (const [n, w] of F.p) q[n] = tw(w, t); afx[k] = [F.on, q, F.c ? Object.fromEntries(F.c) : null]; }
  const B = p.bloom;
  const S = p.S, n = S.L.n, floors = [0, 1, Math.floor(n / 4), Math.floor(n / 2), n - 1].filter((f, i, a) => f >= 0 && a.indexOf(f) === i);
  return {
    t: R(t), i: p.i,
    cam: { rel: cam.rel, mode: cam.mode, c: [R(cx), R(cy)], rot: tw(cam.rot, t), zoom: tw(cam.zoom, t) },
    bg: p.bg, bgImg: p.bgImg, flash: p.flash, filters: Object.fromEntries(p.filters), sf, afx,
    bloom: [B.on, tw(B.th, t), tw(B.amt, t), tw(B.r, t), tw(B.g, t), tw(B.b, t)], hom: p.hom,
    scroll: p.scrollAt(t).map(R), stile: [p.stile.on, tw(p.stile.x, t), tw(p.stile.y, t)], shake: p.shake,
    decos: p.ds.map((s: any, i: number) => { const q = p.decoPose(i, t); return [R(q.x), R(q.y), R(q.rot), R(q.sx), R(q.sy), R(q.alpha), q.vis, q.img, s.text ?? null, s.vis]; }),
    track: floors.map((f) => [f, ...S.at(f, t).map(R), ...S.look(f, t).map(R), ...S.color(f, t).map(R)]),
    planets: [tw(S.fireScale, t), tw(S.iceScale, t)],
  };
}

/** sample times: 80 forward over the level, then 12 jumps back and forth (advance() resets on going back) */
export function sampleTimes(ft: any) {
  const t0 = ft.t[0] - 0.5, t1 = ft.t[ft.n - 1] + 1, out: number[] = [];
  for (let k = 0; k < 80; k++) out.push(t0 + (t1 - t0) * k / 79);
  for (let k = 0; k < 12; k++) out.push(t0 + (t1 - t0) * (((k * 7919) % 97) / 97));
  return out;
}

export async function snapshot(text: string) {
  const p = await newPreview(text);
  return sampleTimes(p.app.ft).map((t) => frameState(p, t));
}

if (process.argv[1] && /previewsnap\.ts$/.test(process.argv[1])) {
  const [file, outFile] = process.argv.slice(2);
  const s = await snapshot(fs.readFileSync(file, 'utf8'));
  fs.writeFileSync(outFile, JSON.stringify(s));
  console.log(`${s.length} frames -> ${outFile}`);
}
