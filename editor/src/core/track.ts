// Track model for the preview and vfx state_at (no drawing): tile layout, colour styles, MoveTrack / AnimateTrack /
// RecolorTrack state and the planets' positions. The canvas drawing is in src/ui/track.ts.
//
// Layout: every floor sits at the end of the previous floor's direction (1 tile = 1 world unit), midspins (999)
// share the previous position, PositionTrack shifts a floor (and, unless justThisTile, every floor after it).
// Shape: each tile is two half-tile arms from its centre, one back toward the previous floor and one toward the
// next, stroked thick with a round join, so straight tiles are bars and turns get the rounded outer corner the
// game shows. A midspin is a single arm with a round end. Each tile has its own outline so the seams show.
// Colour: trackColorType / trackColor / secondaryTrackColor / trackColorAnimDuration / trackColorPulse /
// trackPulseLength / trackStyle from the settings, ColorTrack (static, from its floor on) and RecolorTrack
// (at its time, a tile range). MoveTrack tweens position / rotation / scale / opacity of a tile range,
// AnimateTrack (per tile, set at load time from its floor on) fades tiles in ahead of the planet and out behind it.
// Planets: the pivot sits on the floor last hit, the other one orbits it one tile away, sweeping the same angle
// the timing uses (clockwise; counter-clockwise after a Twirl), so it lands on the next tile on the beat.
import type { FloorTimes } from './timing.ts';
import { ease } from './ease.ts';

// Sizes in tile units (the game: 1.5 units per tile, scrFloor.LongDimensions = (0.75, 0.4125) = arm length and
// half-width for Standard, +0.03 / +0.0375 for the other styles, a 0.11-unit shadow rim around the outside).
export const TRACK = {
  arm: 0.75 / 1.5, half: 0.4125 / 1.5,             // Standard
  armX: 0.78 / 1.5, halfX: 0.45 / 1.5,             // other styles
  rim: 0.11 / 1.5,                                 // shadow rim (black 45% Standard, white 35% Neon/NeonLight)
  edge: 0.05,                                      // inner edge band of the fill (shader edge texture, approximated)
  planet: 0.3,                                     // planet radius (sprite size is an asset: eyeballed)
  fire: '#ff4632', ice: '#3c82ff',
};

/** viewer options. outline: give styles the game draws without a border (Minimal, Basic, …) the Standard
 *  shadow rim and darker edge too, so every tile reads against the background (preview only). */
export const TILE_VIEW = { outline: true,
  /** AnimateTrack appear / disappear (and the level's trackAnimation setting). On = the game's own code. Off = what the
   *  game shows with the PACL2 mod enabled: its level loading never creates ffxFloorAppearPlus / ffxFloorDisappearPlus
   *  (checked with probe/VfxProbe on 2026-12-10: no such components with PACL2 on, present with it off). */
  animate: true };

export type Rgba = [number, number, number, number];
export const rgba = (c: any, fb: Rgba = [255, 255, 255, 1]): Rgba => {
  const s = String(c ?? '').replace('#', '');
  if (!/^[0-9a-fA-F]{6}([0-9a-fA-F]{2})?$/.test(s)) return fb;
  return [parseInt(s.slice(0, 2), 16), parseInt(s.slice(2, 4), 16), parseInt(s.slice(4, 6), 16), s.length >= 8 ? parseInt(s.slice(6, 8), 16) / 255 : 1];
};
export const css = (c: Rgba, a = 1) => `rgba(${c[0] | 0},${c[1] | 0},${c[2] | 0},${Math.max(0, Math.min(1, c[3] * a))})`;
export const mix = (a: Rgba, b: Rgba, k: number): Rgba => [a[0] + (b[0] - a[0]) * k, a[1] + (b[1] - a[1]) * k, a[2] + (b[2] - a[2]) * k, a[3] + (b[3] - a[3]) * k];
export const BLACK: Rgba = [0, 0, 0, 1], WHITE: Rgba = [255, 255, 255, 1];
function hsv(h: number, s: number, v: number): Rgba {
  const i = Math.floor(h * 6), f = h * 6 - i, p = v * (1 - s), q = v * (1 - f * s), u = v * (1 - (1 - f) * s);
  const [r, g, b] = [[v, u, p], [q, v, p], [p, v, u], [p, q, v], [u, p, v], [v, p, q]][((i % 6) + 6) % 6];
  return [r * 255, g * 255, b * 255, 1];
}
function toHsv(c: Rgba): [number, number, number] {
  const r = c[0] / 255, g = c[1] / 255, b = c[2] / 255, mx = Math.max(r, g, b), mn = Math.min(r, g, b), d = mx - mn;
  let h = 0;
  if (d) h = mx === r ? ((g - b) / d) % 6 : mx === g ? (b - r) / d + 2 : (r - g) / d + 4;
  return [h / 6, mx ? d / mx : 0, mx];
}

export type Style = { type: string; c1: Rgba; c2: Rgba; dur: number; pulse: string; plen: number; style: string; glow: number; start: number };
const styleFrom = (o: any, base?: Style, start = 0): Style => ({
  start: o.trackColorType != null || !base ? start : base.start,
  type: o.trackColorType ?? base?.type ?? 'Single',
  c1: o.trackColor != null ? rgba(o.trackColor) : base?.c1 ?? [222, 187, 123, 1],
  c2: o.secondaryTrackColor != null ? rgba(o.secondaryTrackColor) : base?.c2 ?? WHITE,
  dur: Number(o.trackColorAnimDuration ?? base?.dur ?? 2) || 2,
  pulse: o.trackColorPulse ?? base?.pulse ?? 'None',
  plen: Number(o.trackPulseLength ?? base?.plen ?? 10) || 10,
  style: o.trackStyle ?? base?.style ?? 'Standard',
  glow: Number(o.trackGlowIntensity ?? base?.glow ?? 100),
});

class Tw {
  v0: number; v1: number; t0 = 0; d = 0; e = 'Linear';
  constructor(v: number) { this.v0 = v; this.v1 = v; }
  at(t: number) {
    if (this.d <= 0 || t >= this.t0 + this.d) return this.v1;
    if (t <= this.t0) return this.v0;
    return this.v0 + (this.v1 - this.v0) * ease(this.e, (t - this.t0) / this.d);
  }
  to(t: number, v: number, d: number, e?: string) { this.v0 = this.at(t); this.v1 = v; this.t0 = t; this.d = d; this.e = e || 'Linear'; }
}
type TileMove = { x: Tw; y: Tw; rot: Tw; sx: Tw; sy: Tw; op: Tw };

/** resolve [n, 'ThisTile'|'Start'|'End'] */
const tileRef = (v: any, floor: number, n: number) => {
  if (!Array.isArray(v)) return floor;
  const k = +v[0] || 0, rel = v[1] || 'ThisTile';
  const f = rel === 'Start' ? k : rel === 'End' ? n - 1 + k : floor + k;
  return Math.max(0, Math.min(n - 1, f));
};

/** static layout: positions, arm angles, orbit sweep, base colour style per floor */
export class TrackLayout {
  n: number; pos: Float64Array; back: Float64Array; out: Float64Array; mid: Uint8Array;
  ref: Float64Array; sweep: Float64Array; twirl: Uint8Array; speed: Int8Array;
  rot: Float64Array; scale: Float64Array; opacity: Float64Array;
  /** ScaleRadius per floor (1 = normal): tile spacing and orbit radius */
  radius: Float64Array;
  styles: Style[] = []; styleOf: Int32Array;
  // AnimateTrack per floor: animation names and lead / lag in seconds (scnGame + ffxFloorAppearPlus / DisappearPlus)
  appear: string[]; aheadSec: Float64Array; disappear: string[]; behindSec: Float64Array;
  constructor(A: number[], settings: any, actions: { obj: any }[], ft: FloorTimes) {
    const n = A.length + 1; this.n = n;
    const by = new Map<number, any[]>();
    for (const it of actions) { const f = it.obj.floor | 0; if (!by.has(f)) by.set(f, []); by.get(f)!.push(it.obj); }
    // positions with PositionTrack
    const pos = new Float64Array(n * 2), rot = new Float64Array(n), scale = new Float64Array(n).fill(1), op = new Float64Array(n).fill(1);
    // scnGame: the offset (and rotation / scale / opacity) carry over to every later tile unless justThisTile;
    // relativeTo another (earlier) tile adds the difference to that tile's placed position
    // scrLevelMaker.InstantiateFloatFloors: the next floor sits one tile along this floor's exit angle; a midspin's
    // exit angle is its entry angle (pointing back at the previous floor), so the floor after a midspin lands on
    // the floor before it (the other planet is already there: that is the midspin). entry = previous exit + 180.
    // ScaleRadius (scnGame.ApplyCoreEventsToFloors: radiusScale = scale/100, from its floor on). Each floor is then
    // pulled toward the previous one by (1 - radiusScale) tiles, cumulatively along the entry direction,
    // so the step from floor k-1 to k is radiusScale(k) tiles; the planets orbit at
    // tileSize * radiusScale. The tile size itself is not changed (that is PositionTrack / MoveTrack scale).
    const radius = new Float64Array(n).fill(1);
    { let rs = 1; for (let k = 0; k < n; k++) { for (const a of by.get(k) || []) if (a.eventType === 'ScaleRadius' && a.active !== false) rs = (+(a.scale ?? 100)) / 100; radius[k] = rs; } }
    this.radius = radius;
    let ax = 0, ay = 0, bx = 0, by2 = 0, cr = 0, cs = 1, co = 1, entry = 180;
    for (let k = 0; k < n; k++) {
      let jx = 0, jy = 0, kr = cr, ks = cs, ko = co;
      for (const a of by.get(k) || []) {
        if (a.eventType !== 'PositionTrack' || a.editorOnly === true || a.editorOnly === 'Enabled') continue;
        const o = Array.isArray(a.positionOffset) ? a.positionOffset : [0, 0];
        let dx = +o[0] || 0, dy = +o[1] || 0;
        const rf = Array.isArray(a.relativeTo) ? tileRef(a.relativeTo, k, n) : k;
        if (rf < k) { dx += pos[rf * 2] - (bx + ax); dy += pos[rf * 2 + 1] - (by2 + ay); }
        const just = a.justThisTile === true || a.justThisTile === 'Enabled';
        if (just) { jx += dx; jy += dy; } else { ax += dx; ay += dy; }
        if (a.rotation != null) { kr = +a.rotation || 0; if (!just) cr = kr; }
        if (a.scale != null) { ks = (+(Array.isArray(a.scale) ? a.scale[0] : a.scale) || 100) / 100; if (!just) cs = ks; }
        if (a.opacity != null) { ko = (+a.opacity) / 100; if (!just) co = ko; }
      }
      rot[k] = kr; scale[k] = ks; op[k] = ko;
      pos[k * 2] = bx + ax + jx; pos[k * 2 + 1] = by2 + ay + jy;
      if (k < A.length) { const ex = A[k] === 999 ? entry : A[k], r = ex * Math.PI / 180; const step = radius[k + 1]; bx += Math.cos(r) * step; by2 += Math.sin(r) * step; entry = ex + 180; }
    }
    this.pos = pos; this.rot = rot; this.scale = scale; this.opacity = op;
    // arms, midspins, orbit (same rules as core/timing.ts)
    const back = new Float64Array(n), out = new Float64Array(n).fill(NaN), mid = new Uint8Array(n);
    const ref = new Float64Array(n), sweep = new Float64Array(n), speed = new Int8Array(n);
    let r0 = 180;
    for (let k = 0; k < n; k++) {
      const cur = k < A.length ? A[k] : NaN;
      if (k === 0) back[k] = 180;
      else if (A[k - 1] === 999) back[k] = k >= 2 ? A[k - 2] : 180;
      else back[k] = A[k - 1] + 180;
      if (cur === 999) mid[k] = 1;
      else if (!isNaN(cur)) out[k] = cur;
      ref[k] = r0;
      if (isNaN(cur) || cur === 999) { sweep[k] = 0; continue; }
      let x = (((r0 - cur) % 360) + 360) % 360;
      if (ft.twirl[k]) x = (360 - x) % 360;
      if (x < 1e-4 || x > 360 - 1e-4) x = 360;
      let pause = 0;
      for (const a of by.get(k) || []) if (a.eventType === 'Pause') pause += Number(a.duration || 0);
      sweep[k] = x + pause * 180;
      r0 = k + 1 < A.length && A[k + 1] === 999 ? ((cur % 360) + 360) % 360 : (cur + 180) % 360;
    }
    for (let k = 1; k < n; k++) speed[k] = ft.bpm[k] > ft.bpm[k - 1] + 1e-6 ? 1 : ft.bpm[k] < ft.bpm[k - 1] - 1e-6 ? -1 : 0;
    this.back = back; this.out = out; this.mid = mid; this.ref = ref; this.sweep = sweep; this.twirl = ft.twirl; this.speed = speed;
    // AnimateTrack: like ColorTrack, applied while the level loads to its floor and every later one. Beats are
    // counted at the BPM of the floor holding the AnimateTrack that set them (the lead time in seconds is
    // beatsAhead beats at that BPM); before any AnimateTrack, at the level's base BPM. A field left out keeps the old value.
    this.appear = new Array(n); this.disappear = new Array(n);
    this.aheadSec = new Float64Array(n); this.behindSec = new Float64Array(n);
    {
      const base = Number(settings.bpm) || 100;
      let ap = settings.trackAnimation || 'None', ah = Number(settings.beatsAhead ?? 3);
      let dp = settings.trackDisappearAnimation || 'None', bh = Number(settings.beatsBehind ?? 4);
      let animSet = true, prevBpm = base, curBpm = base;   // animSet: the last AnimateTrack gave an appear animation
      for (let k = 0; k < n; k++) {
        for (const a of by.get(k) || []) {
          if (a.eventType !== 'AnimateTrack' || a.active === false) continue;
          animSet = a.trackAnimation != null;
          if (animSet) { ap = a.trackAnimation; ah = Number(a.beatsAhead ?? ah); }
          if (a.trackDisappearAnimation != null) { dp = a.trackDisappearAnimation; bh = Number(a.beatsBehind ?? bh); }
          prevBpm = curBpm; curBpm = ft.bpm[k] || base;
        }
        const spb = 60 / (animSet ? curBpm : prevBpm);
        this.appear[k] = TILE_VIEW.animate ? ap : 'None'; this.aheadSec[k] = ah * spb; this.disappear[k] = TILE_VIEW.animate ? dp : 'None'; this.behindSec[k] = bh * spb;
      }
    }
    // base colours: settings, then ColorTrack from its floor on
    this.styleOf = new Int32Array(n);
    let cur = styleFrom(settings); this.styles.push(cur);
    for (let k = 0; k < n; k++) {
      for (const a of by.get(k) || []) if (a.eventType === 'ColorTrack') { cur = styleFrom(a, cur, k); this.styles.push(cur); }
      this.styleOf[k] = this.styles.length - 1;
    }
  }
}

// deterministic stand-in for the game's Random.Range in Assemble / Scatter
const rnd = (f: number, k: number) => { const r = Math.sin(f * 12.9898 + k * 78.233) * 43758.5453; return (r - Math.floor(r)) * 2 - 1; };
const GU = 1 / 1.5;   // one game unit in tiles

/** time-varying track state. Each tile has ONE position / rotation / scale / opacity that every effect tweens
 *  from its current value, in time order, the last one started winning (scrFloor.moveTweens): MoveTrack and the
 *  AnimateTrack appear / disappear animations (ffxFloorAppearPlus / ffxFloorDisappearPlus, which run as their own
 *  timed effects, see animEvents()). A tile with an appear animation starts in that animation's setup state
 *  (Fade: opacity 0, Grow: scale 0, …). RecolorTrack switches colour styles for a tile range. */
export class TrackState {
  L: TrackLayout; ft: FloorTimes;
  style: Int32Array; styles: Style[]; moves = new Map<number, TileMove>();
  // ScalePlanets (ffxScalePlanetsPlus): planetScale tweened to scale/100; FirePlanet / IcePlanet / All
  fireScale = new Tw(100); iceScale = new Tw(100);
  constructor(L: TrackLayout, ft: FloorTimes, _settings?: any) {
    this.L = L; this.ft = ft; this.styles = L.styles.slice(); this.style = L.styleOf.slice();
  }
  /** The tile's state at level start: [x, y offset, rotation, scale x %, scale y %, opacity %], all ABSOLUTE.
   *  The start values come from PositionTrack (scnGame: rotationOffset, startScale = localScale, opacityVal); every
   *  later effect sets absolute values that replace them, as the game does: MoveTrack rotation goes to
   *  startRot + rotationOffset (startRot excludes the PositionTrack rotation), scale to scale/100 as localScale,
   *  opacity to opacity/100; appear animations to scale 1 / opacity 1 / rotation 0. So a PositionTrack scale of 60
   *  and a MoveTrack scale of 58 give a 58 % tile, not 0.6 x 58 %.
   *  An appear animation's FloorSetup then overrides part of it (Fade: opacity 0, Grow: scale 0, …). */
  init(f: number): [number, number, number, number, number, number] {
    const L = this.L, r = L.rot[f], sc = L.scale[f] * 100, op = L.opacity[f] * 100;
    switch (L.appear[f]) {
      case 'Fade': return [0, 0, r, sc, sc, 0];
      case 'Grow': return [0, 0, r, 0, 0, op];
      case 'Grow_Spin': return [0, 0, -180, 0, 0, op];
      case 'Extend': { const p = Math.max(0, f - 1); return [L.pos[p * 2] - L.pos[f * 2], L.pos[p * 2 + 1] - L.pos[f * 2 + 1], 0, 0, 0, op]; }
      case 'Drop': return [0, 8 * GU, r, 0, 0, op];
      case 'Rise': return [0, -8 * GU, r, 0, 0, op];
      case 'Assemble': return [rnd(f, 1) * 4 * GU, rnd(f, 2) * 4 * GU, rnd(f, 3) * 75, sc, sc, op];
      case 'Assemble_Far': return [rnd(f, 1) * 8 * GU, rnd(f, 2) * 8 * GU, rnd(f, 3) * 75, sc, sc, op];
      default: return [0, 0, r, sc, sc, op];
    }
  }
  move(f: number) {
    let m = this.moves.get(f);
    if (!m) { const [x, y, r, sx, sy, op] = this.init(f); m = { x: new Tw(x), y: new Tw(y), rot: new Tw(r), sx: new Tw(sx), sy: new Tw(sy), op: new Tw(op) }; this.moves.set(f, m); }
    return m;
  }
  /** appear / disappear animations as timed events: appear at max(hit - beatsAhead, 0) (Drop/Rise twice as early),
   *  disappear at the next tile's hit + beatsBehind (never for the last tile); both last min(0.5 beat, 0.5 s),
   *  Drop/Rise last beatsAhead */
  animEvents(): { a: any; t: number; d: number }[] {
    const L = this.L, T = this.ft.t, out: { a: any; t: number; d: number }[] = [];
    for (let f = 0; f < L.n; f++) {
      const spb = 60 / (this.ft.bpm[f] || 100), dur = Math.min(0.5 * spb, 0.5);
      const ap = L.appear[f];
      if (ap && ap !== 'None') {
        const slow = ap === 'Drop' || ap === 'Rise';
        out.push({ a: { eventType: '_Appear', floor: f, anim: ap }, t: Math.max(T[f] - L.aheadSec[f] * (slow ? 2 : 1), 0), d: slow ? L.aheadSec[f] : dur });
      }
      const dp = L.disappear[f];
      if (dp && dp !== 'None' && f < L.n - 1) out.push({ a: { eventType: '_Disappear', floor: f, anim: dp }, t: T[f + 1] + L.behindSec[f], d: dur });
    }
    return out;
  }
  range(a: any, fn: (f: number) => void) {
    const n = this.L.n, f0 = tileRef(a.startTile, a.floor | 0, n), f1 = tileRef(a.endTile, a.floor | 0, n), gap = Math.max(0, +a.gapLength || 0);
    const lo = Math.min(f0, f1), hi = Math.max(f0, f1);
    for (let f = lo; f <= hi; f += gap + 1) fn(f);
  }
  apply(a: any, t: number, d: number) {
    switch (a.eventType) {
      case 'RecolorTrack': {
        const memo = new Map<number, number>();
        this.range(a, (f) => {
          const s = this.style[f];
          let i = memo.get(s);
          if (i == null) { this.styles.push(styleFrom(a, this.styles[s], tileRef(a.startTile, a.floor | 0, this.L.n))); i = this.styles.length - 1; memo.set(s, i); }
          this.style[f] = i;
        });
        break;
      }
      case '_Appear': {
        const m = this.move(a.floor), k = a.anim, slow = k === 'Drop' || k === 'Rise', e = slow ? 'Linear' : 'OutSine';
        m.x.to(t, 0, d, e); m.y.to(t, 0, d, e);
        if (k === 'Fade') m.op.to(t, 100, d);
        if (k === 'Grow' || k === 'Grow_Spin' || k === 'Extend') { m.sx.to(t, 100, d, k === 'Extend' ? 'OutSine' : 'Linear'); m.sy.to(t, 100, d, k === 'Extend' ? 'OutSine' : 'Linear'); }
        if (slow) { m.sx.to(t, 100, d / 8); m.sy.to(t, 100, d / 8); }
        if (k === 'Grow_Spin' || k === 'Assemble' || k === 'Assemble_Far') m.rot.to(t, 0, d, 'OutSine');
        break;
      }
      case '_Disappear': {
        const f = a.floor, m = this.move(f), k = a.anim;
        if (k === 'Fade') m.op.to(t, 0, d);
        else if (k === 'Shrink' || k === 'Shrink_Spin') { m.sx.to(t, 0, d); m.sy.to(t, 0, d); if (k === 'Shrink_Spin') m.rot.to(t, -180, d, 'OutSine'); }
        else if (k === 'Retract') {
          const [nx, ny] = this.at(f + 1, t), P = this.L.pos;
          m.sx.to(t, 0, d, 'OutSine'); m.sy.to(t, 0, d, 'OutSine');
          m.x.to(t, nx - P[f * 2], d, 'OutSine'); m.y.to(t, ny - P[f * 2 + 1], d, 'OutSine');
        } else if (k === 'Scatter' || k === 'Scatter_Far') {
          const r = (k === 'Scatter' ? 4 : 8) * GU;
          m.x.to(t, m.x.at(t) + rnd(f, 4) * r, d, 'OutSine'); m.y.to(t, m.y.at(t) + rnd(f, 5) * r, d, 'OutSine'); m.rot.to(t, rnd(f, 6) * 75, d, 'OutSine');
        }
        break;
      }
      case 'ScalePlanets': {
        const tp = a.targetPlanet || 'All', v = +(a.scale ?? 100);
        if (tp === 'All' || tp === 'FirePlanet') this.fireScale.to(t, v, d, a.ease);
        if (tp === 'All' || tp === 'IcePlanet') this.iceScale.to(t, v, d, a.ease);
        break;
      }
      case 'MoveTrack': {
        const ez = a.ease;
        this.range(a, (f) => {
          const m = this.move(f);
          if (Array.isArray(a.positionOffset)) {
            if (a.positionOffset[0] != null) m.x.to(t, +a.positionOffset[0], d, ez);
            if (a.positionOffset[1] != null) m.y.to(t, +a.positionOffset[1], d, ez);
          }
          if (a.rotationOffset != null) m.rot.to(t, +a.rotationOffset, d, ez);
          if (Array.isArray(a.scale)) {
            if (a.scale[0] != null) m.sx.to(t, +a.scale[0], d, ez);
            if (a.scale[1] != null) m.sy.to(t, +a.scale[1], d, ez);
          } else if (a.scale != null) { m.sx.to(t, +a.scale, d, ez); m.sy.to(t, +a.scale, d, ez); }
          if (a.opacity != null) m.op.to(t, +a.opacity, d, ez);
        });
        break;
      }
    }
  }
  /** displaced centre of floor f at time t */
  at(f: number, t: number): [number, number] {
    const P = this.L.pos, m = this.moves.get(f);
    if (m) return [P[f * 2] + m.x.at(t), P[f * 2 + 1] + m.y.at(t)];
    const a = this.L.appear[f];
    if (a === 'Extend' || a === 'Drop' || a === 'Rise' || a === 'Assemble' || a === 'Assemble_Far') { const s = this.init(f); return [P[f * 2] + s[0], P[f * 2 + 1] + s[1]]; }
    return [P[f * 2], P[f * 2 + 1]];
  }
  /** [rotation, scale x %, scale y %, opacity %] of floor f at time t */
  look(f: number, t: number): [number, number, number, number] {
    const m = this.moves.get(f);
    if (m) return [m.rot.at(t), m.sx.at(t), m.sy.at(t), m.op.at(t)];
    const s = this.init(f);
    return [s[2], s[3], s[4], s[5]];
  }
  color(f: number, t: number): Rgba {
    const s = this.styles[this.style[f]];
    // scrFloor.ColorFloor: phase in periods of D = trackColorAnimDuration, pulse shifts it per tile
    const L = Math.max(1, s.plen | 0);
    let ph = t / s.dur;
    if (s.pulse === 'Forward') ph += 1 - (f % L) / L; else if (s.pulse === 'Backward') ph += (f % L) / L;
    const fr = ((ph % 1) + 1) % 1;
    switch (s.type) {
      case 'Stripes': return (f - s.start) % 2 === 0 ? s.c1 : s.c2;
      case 'Glow': case 'Volume': return mix(s.c1, s.c2, (1 - Math.cos(fr * 2 * Math.PI)) / 2);
      case 'Switch': return fr < 0.5 ? s.c1 : s.c2;
      case 'Blink': return mix(s.c1, s.c2, fr);
      case 'Rainbow': { const [, sat, v] = toHsv(s.c1); const c = hsv(fr, sat, v); c[3] = s.c1[3]; return c; }
      default: return s.c1;
    }
  }

}

/** current floor (last hit) and the fraction of its travel done */
export function floorAt(ft: FloorTimes, t: number): [number, number] {
  const T = ft.t;
  let lo = 0, hi = ft.n - 1;
  if (t <= T[0]) return [0, 0];
  while (lo < hi) { const m = (lo + hi + 1) >> 1; if (T[m] <= t) lo = m; else hi = m - 1; }
  const k = lo < ft.n - 1 && T[lo + 1] > T[lo] ? Math.min(1, (t - T[lo]) / (T[lo + 1] - T[lo])) : 0;
  return [lo, k];
}

/** [pivot x, y, orbit x, y, pivot is fire] at time t */
export function planets(S: TrackState, t: number): [number, number, number, number, boolean] {
  const L = S.L, [f, k] = floorAt(S.ft, t);
  const [px, py] = S.at(f, t);
  let a = L.ref[f];
  if (t > S.ft.t[0] || f > 0) a += (L.twirl[f] ? 1 : -1) * L.sweep[f] * k;
  if (f >= L.n - 1) a = L.back[f];
  const r = a * Math.PI / 180;
  const R = L.radius[Math.min(f + 1, L.n - 1)];
  return [px, py, px + Math.cos(r) * R, py + Math.sin(r) * R, f % 2 === 0];
}
