// Frame-state digest helpers for tests/state.test.ts: what LevelState leaves in the camera, background, flash, filters,
// bloom, decorations and track at a list of times, as plain JSON. The recorded digests in state.test.ts were taken from
// the old web preview (not in this repository) with the same sample times, so core state must still match them.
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
