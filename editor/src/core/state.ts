// Level state at a moment, without drawing: what the web preview (src/ui/preview.ts, which extends LevelState) and
// `vfx state_at` both compute. Camera (relativeTo rules, Player follow, eases), background colour / image, Flash,
// SetFilter / SetFilterAdvanced / Bloom / Hall of Mirrors / screen scroll / tile / shake state, decorations
// (MoveDecorations, SetText, SetObject), track (MoveTrack, RecolorTrack, AnimateTrack, ScalePlanets) and
// RepeatEvents. Rules follow the game (see notes/preview-review/README.md); the code is written fresh.
// `host` is anything with { doc, ft } (the editor app, or a plain object in the CLI).
import { eventTime, durationSec } from './timing.ts';
import { ease } from './ease.ts';
import { TrackLayout, TrackState, floorAt, planets, rgba, TRACK } from './track.ts';

export const VIEW = (zoom: number) => 10 * zoom / 100 / 1.5;
/** MoveDecorations positionOffset moves a Camera / CameraAspect decoration 1.5 times as far as the same value in its
 *  position (game_strip, work/g14-probe; Global and Tile decorations move 1:1) */
export const camOffsetK = (rel: string) => (rel === 'Camera' || rel === 'CameraAspect' ? 1.5 : 1);

export class Tw {
  v0: number; v1: number; t0: number; d: number; e: string;
  constructor(v: number) { this.v0 = v; this.v1 = v; this.t0 = 0; this.d = 0; this.e = 'Linear'; }
  at(t: number): number {
    if (this.d <= 0 || t >= this.t0 + this.d) return this.v1;
    if (t <= this.t0) return this.v0;
    return this.v0 + (this.v1 - this.v0) * ease(this.e, (t - this.t0) / this.d);
  }
  to(t: number, v: number, d: number, e?: string) { this.v0 = this.at(t); this.v1 = v; this.t0 = t; this.d = d; this.e = e || 'Linear'; }
  set(v: number) { this.v0 = this.v1 = v; this.d = 0; }
}
export const PREVIEW_TYPES = new Set(['MoveCamera', 'CustomBackground', 'Flash', 'MoveDecorations', 'SetFilter',
  'SetFilterAdvanced', 'Bloom', 'HallOfMirrors', 'SetFrameRate', 'SetText', 'SetObject', 'RecolorTrack', 'MoveTrack', 'ScalePlanets',
  'SetParticle', 'EmitParticle', 'ShakeScreen', 'ScreenScroll', 'ScreenTile']);
/** SetFilter defaults when a filter is first tweened (ffxSetFilterPlus) and SetFilterAdvanced fields set without the /100 */
export const LEGACY_DEFAULT: Record<string, number> = { Aberration: 0.5, Blizzard: 1, Fisheye: 0.5, LED: 1, Pixelate: 0.01 };
export const INT_FIELDS = new Set(['FastFilter', 'Level']);
/** SetFilterAdvanced.filterProperties: `"filter_Name": value, ...` (a JSON object body) -> { Name: value } */
export const filterProps = (s: any): Record<string, any> => {
  if (s && typeof s === 'object') return Object.fromEntries(Object.entries(s).map(([k, v]) => [k.replace(/^filter_/, ''), v]));
  try { return filterProps(JSON.parse('{' + String(s || '').trim().replace(/,\s*$/, '') + '}')); } catch { return {}; }
};

export type Ev = { a: any; t: number; d: number; src?: any };

export class LevelState {
  app: any;
  evs: Ev[] = []; decos: any[] = []; byTag = new Map<string, number[]>();
  cam: any; bg = '000000'; bgImg: any = null; flash: Record<string, any> = {}; filters = new Map<string, boolean>(); ds: any[] = []; i = 0; tDone = -Infinity;
  L!: TrackLayout; S!: TrackState;
  /** SetFilterAdvanced camera filters: on/off and property values (ffxSetFilterAdvancedPlus rules); plane Background
   *  ones are kept under name + '@bg' */
  afx = new Map<string, { on: boolean; init: boolean; p: Map<string, Tw>; c?: Map<string, string> }>();
  /** SetFilter (legacy) filters: on/off and intensity (ffxSetFilterPlus), Bloom (ffxBloomPlus / VideoBloom), screen
   *  scroll / tile / shake, Hall of Mirrors */
  sf = new Map<string, { on: boolean; v: Tw }>();
  bloom = { on: false, th: new Tw(0.75), amt: new Tw(0.5), r: new Tw(1), g: new Tw(1), b: new Tw(1) };
  scroll = { on: false, t0: 0, ox: 0, oy: 0, sx: 0, sy: 0 };
  stile = { on: false, x: new Tw(1), y: new Tw(1), end: -Infinity, endOn: false };
  shake: { t: number; d: number; str: number; vib: number; fade: boolean; ease: string; seed: number } | null = null;
  hom = false; fps: { t: number; on: boolean; fps: number }[] = [];
  constructor(app: any) { this.app = app; }
  rebuild() { this.buildEvents(); this.reset(); }
  /** the timed events (RepeatEvents copies and AnimateTrack included), sorted, and the decoration list */
  buildEvents() {
    const app = this.app, ft = app.ft, doc = app.doc;
    this.L = new TrackLayout(doc.angleData, doc.settings, doc.actions, ft);
    // RepeatEvents (scnGame): events on the same floor whose eventTag matches are applied again,
    // Beat: every `interval` beats `repetitions` times; Floor: on the next `floorCount` floors, `gapLength` apart
    const rep = new Map<number, Map<string, any>>();
    for (const it of doc.actions as any[]) {
      const a = it.obj; if (a.eventType !== 'RepeatEvents' || a.active === false) continue;
      const f = a.floor | 0; if (!rep.has(f)) rep.set(f, new Map());
      for (const tag of String(a.tag || '').split(' ')) rep.get(f)!.set(tag, a);
    }
    this.evs = [];
    for (const it of doc.actions as any[]) {
      const a = it.obj;
      if (!PREVIEW_TYPES.has(a.eventType) || a.active === false) continue;
      const t = eventTime(ft, a), d = durationSec(ft, a);
      this.evs.push({ a, t, d });
      const R = rep.get(a.floor | 0);
      if (!R || !a.eventTag) continue;
      const r = String(a.eventTag).split(' ').map((k) => R.get(k)).find(Boolean);
      if (!r) continue;
      if ((r.repeatType || 'Beat') === 'Beat' && +r.interval > 0) {
        const spb = 60 / ft.bpm[Math.max(0, Math.min(ft.n - 1, a.floor | 0))];
        for (let k = 1; k <= (r.repetitions | 0); k++) this.evs.push({ a, t: t + k * +r.interval * spb, d });
      } else {
        const gap = Math.max(1, r.gapLength | 0);
        for (let k = 1; k <= (r.floorCount | 0); k++) {
          const f = (a.floor | 0) + k * gap; if (f >= ft.n) break;
          const b = { ...a, floor: f };
          this.evs.push({ a: b, t: eventTime(ft, b), d: durationSec(ft, b), src: a });
        }
      }
    }
    // stable by time: same-time events keep file order
    // AnimateTrack appear / disappear animations are timed per tile and share the tile state with MoveTrack
    this.evs = new TrackState(this.L, ft).animEvents().concat(this.evs);
    this.evs = this.evs.map((e, i) => [e, i] as [Ev, number]).sort((p, q) => p[0].t - q[0].t || p[1] - q[1]).map((p) => p[0]);
    const kinds = (d: any) => d.eventType === 'AddDecoration' || d.eventType === 'AddText' || d.eventType === 'AddObject' || d.eventType === 'AddParticle';
    this.decos = doc.decorations.map((it: any) => it.obj).filter(kinds);
    // position of each preview decoration in the level file's decorations array (for the game comparison)
    this.decoDocIdx = doc.decorations.map((it: any, i: number) => (kinds(it.obj) ? i : -1)).filter((i: number) => i >= 0);
    this.byTag = new Map();
    this.decos.forEach((d: any, i: number) => { for (const tok of String(d.tag || '').split(/\s+/)) if (tok) { if (!this.byTag.has(tok)) this.byTag.set(tok, []); this.byTag.get(tok)!.push(i); } });
    this.fps = this.evs.filter((e) => e.a.eventType === 'SetFrameRate').map((e) => ({ t: e.t, on: e.a.enabled !== false, fps: +(e.a.frameRate ?? 0) }));
  }
  reset() {
    const st = this.app.doc.settings;
    const pos = st.position || [0, 0];
    const rel = st.relativeTo || 'Player';
    // follow modes keep an offset from the planet; Tile/Global/LastPosition keep an absolute position
    const abs = rel !== 'Player';
    const base = rel === 'Tile' ? this.tileAt(0, 0) : [0, 0];
    this.cam = {
      rel: abs ? 'Abs' : 'Player',
      x: new Tw((+pos[0] || 0) + (abs ? base[0] : 0)), y: new Tw((+pos[1] || 0) + (abs ? base[1] : 0)),
      rot: new Tw(+st.rotation || 0), zoom: new Tw(+st.zoom || 100), last: [+pos[0] || 0, +pos[1] || 0], mode: rel,
      lastRel: rel === 'Tile' ? [this.L.pos[0], this.L.pos[1]] : [0, 0], lastTileFloor: rel === 'Tile' ? 0 : -1,
    };
    // settings.legacyCamRelativeTo: an event without relativeTo moves relative to where the camera is (old levels)
    this.legacyCamRel = st.legacyCamRelativeTo === true || st.legacyCamRelativeTo === 'Enabled';
    this.zoom0 = +st.zoom || 100;
    this.bg = st.backgroundColor || '000000';
    this.bgImg = st.bgImage ? { img: st.bgImage, color: st.bgImageColor || 'ffffff', mode: st.bgDisplayMode || 'FitToScreen', par: st.parallax || [100, 100], scale: +st.scalingRatio || 100, tiled: st.bgDisplayMode === 'Tiled' } : null;
    this.flash = { Foreground: null, Background: null };
    this.filters = new Map();
    this.afx = new Map(); this.sf = new Map();
    this.bloom = { on: false, th: new Tw(0.75), amt: new Tw(0.5), r: new Tw(1), g: new Tw(1), b: new Tw(1) };
    this.scroll = { on: false, t0: 0, ox: 0, oy: 0, sx: 0, sy: 0 };
    this.stile = { on: false, x: new Tw(1), y: new Tw(1), end: -Infinity, endOn: false };
    this.shake = null; this.hom = false;
    this.S = new TrackState(this.L, this.app.ft, st);
    this.ds = this.decos.map((d: any) => {
      const c = rgba(d.color || 'ffffffff');
      // AddObject (scrObjectDecoration): a floor or planet drawn with the game's own mesh; its starting opacity is
      // trackOpacity (not opacity), the deco colour is not used, MoveDecorations opacity applies to it
      const obj = d.eventType === 'AddObject';
      return {
        ...(obj ? { kind: d.objectType || 'Floor', ang: new Tw(+(d.trackAngle ?? 180)), mid: d.trackType === 'Midspin', tc: d.trackColor || 'debb7b', ts: d.trackStyle || 'Standard',
          icon: d.trackIcon || 'None', glow: 100, pc: d.planetColorType === 'DefaultBlue' ? TRACK.ice : d.planetColorType === 'Custom' ? '#' + String(d.planetColor || 'ff0000').slice(0, 6) : TRACK.fire,
          // planet objects ignore the decoration opacity (scrObjectDecoration.ApplyColor only touches floors); their alpha is
          // the custom planet colour's alpha
          pa: d.planetColorType === 'Custom' ? rgba(d.planetColor || 'ff0000')[3] : 1 } : {}),
        vis: d.visible !== false, img: d.decorationImage, text: d.decText, px: new Tw(0), py: new Tw(0), rot: new Tw(+d.rotation || 0),
        sx: new Tw(+(d.scale?.[0] ?? 100)), sy: new Tw(+(d.scale?.[1] ?? 100)), op: new Tw(+((obj ? d.trackOpacity : d.opacity) ?? 100)),
        cr: new Tw(c[0]), cg: new Tw(c[1]), cb: new Tw(c[2]), ca: new Tw(c[3]),
        pvx: new Tw(+(d.pivotOffset?.[0] ?? 0)), pvy: new Tw(+(d.pivotOffset?.[1] ?? 0)),
        parx: new Tw(+(d.parallax?.[0] ?? 0)), pary: new Tw(+(d.parallax?.[1] ?? 0)),
        pox: new Tw(+(d.parallaxOffset?.[0] ?? 0)), poy: new Tw(+(d.parallaxOffset?.[1] ?? 0)),
      };
    });
    this.i = 0; this.tDone = -Infinity;
  }
  floorPos(f: number): [number, number] { const k = Math.max(0, Math.min(this.L.n - 1, f)); return [this.L.pos[k * 2], this.L.pos[k * 2 + 1]]; }
  zoom0 = 100; legacyCamRel = false; decoDocIdx: number[] = [];
  /** Where decoration i is at time t, in the game's terms, for the probe comparison (no drawing): pivot position in
   *  world tiles, world rotation (degrees, counter-clockwise), scale (%), alpha 0..1, visible, current image.
   *  Mirrors place(): camera-relative decorations are converted from their screen spot back to world coordinates. */
  decoPose(i: number, t: number) {
    const d = this.decos[i], s = this.ds[i];
    const [cx, cy] = this.camCenter(t), zoom = Math.max(1, this.cam.zoom.at(t)), crot = this.cam.rot.at(t);
    const p = d.position || [0, 0];
    const rel = d.relativeTo || 'Global';
    const ko = camOffsetK(rel);
    const ox = (+p[0] || 0) + s.px.at(t) * ko, oy = (+p[1] || 0) + s.py.at(t) * ko;
    let r = s.rot.at(t), x: number, y: number;
    if (rel === 'Camera' || rel === 'CameraAspect') {
      const W = 1920, H = 1080, ppt = H / VIEW(zoom);
      const dxs = ox * (rel === 'Camera' ? W / 20 : H / 20), dys = -oy * H / 20;   // screen pixels from the centre, y down
      const a = -crot * Math.PI / 180, ux = dxs * Math.cos(a) - dys * Math.sin(a), uy = dxs * Math.sin(a) + dys * Math.cos(a);
      x = cx + ux / ppt; y = cy - uy / ppt;
      if (d.lockRotation !== false) r += crot;
    } else {
      let bx = 0, by = 0;
      // the floor's placed position (scrDecoration: pivotPosVec from the floor at load); a decoration follows MoveTrack only
      // with stickToFloor
      if (rel === 'Tile') [bx, by] = d.stickToFloor === true ? this.tileAt(d.floor | 0, t) : this.floorPos(d.floor | 0);
      else if (rel === 'RedPlanet' || rel === 'BluePlanet' || rel === 'GreenPlanet') { const [px, py, qx, qy, fire] = planets(this.S, t); [bx, by] = (rel === 'RedPlanet') === fire ? [px, py] : [qx, qy]; }
      x = bx + ox; y = by + oy;
      const kx = s.parx.at(t) / 100, ky = s.pary.at(t) / 100;
      if (kx || ky) { x += (cx - x) * kx; y += (cy - y) * ky; }
      // + parallaxOffset (scrParallax: parallaxOffset * camScale / textureScale; both multipliers are ~1 here)
      x += s.pox.at(t); y += s.poy.at(t);   // scrParallax, see place()
      if (d.lockRotation === true) r += crot;
    }
    const sx = s.sx.at(t), sy = s.sy.at(t);
    const alpha = s.kind === 'Planet' ? s.pa : Math.max(0, Math.min(1, s.op.at(t) / 100)) * Math.max(0, Math.min(1, s.ca.at(t)));
    return { x, y, rot: r, sx, sy, alpha, vis: !!s.vis && alpha > 0.002 && !!sx && !!sy, img: s.img || '' };
  }
  tileAt(f: number, t: number): [number, number] {
    const n = this.L.n;
    return this.S ? this.S.at(Math.max(0, Math.min(n - 1, f)), t) : [this.L.pos[Math.max(0, Math.min(n - 1, f)) * 2], this.L.pos[Math.max(0, Math.min(n - 1, f)) * 2 + 1]];
  }
  /** Player follow (scrCamera.UpdateFollowCam): on every hit the camera moves linearly toward the pivot over two
   *  beats (up to 1.5x faster when it is more than 5 game units = 3.33 tiles away) */
  followBase(t: number): [number, number] {
    const ft = this.app.ft;
    if (!this.L || !isFinite(t)) return [0, 0];
    const [f] = floorAt(ft, t);
    let f0 = Math.max(0, f - 16);
    let [x, y] = this.tileAt(f0, t);
    // entering Player mode resets the follow position to the pivot planet (ffxCameraPlus: camParent -= planet,
    // UpdateFollowCam(force) -> frompos = topos = planet), so the history before that point does not matter
    const rs = this.cam?.followReset;
    if (rs && rs.t <= t && rs.f >= f0) { f0 = rs.f; x = rs.x; y = rs.y; }
    for (let k = f0 + 1; k <= f; k++) {
      const t1 = k < f ? ft.t[k + 1] : t;
      const [tx, ty] = this.tileAt(k, t);
      const dist = Math.hypot(tx - x, ty - y) * 1.5;
      const fast = dist > 5 ? 1 + 0.5 * Math.min(1, (dist - 5) / 5) : 1;
      const span = 2 * 60 / (ft.bpm[k] || 100) / fast;
      const q = Math.max(0, Math.min(1, (t1 - ft.t[k]) / span));
      x += (tx - x) * q; y += (ty - y) * q;
    }
    return [x, y];
  }
  apply(e: Ev) {
    const a = e.a, t = e.t, d = e.d, ez = a.ease;
    switch (a.eventType) {
      case 'MoveCamera': {
        // ffxCameraPlus.StartEffect (positions in tiles here, the game multiplies by tileSize):
        //  - camParent is the planet offset while following (Player), otherwise the absolute camera position
        //  - a relativeTo equal to the last one, with one position axis left empty (and for Tile the same floor),
        //    counts as not given; with relativeTo, empty axes are 0; without it, an empty axis is not moved
        //  - no position: lastEventRelativePosition - camParent (Tile: the last Tile event's floor, Global: 0)
        //  - Tile / Global leave follow mode at the camera's current position; Player enters it
        //  - LastPosition(NoRotation): camParent + position; rotation goes to rotation (+ current angle for LastPosition)
        const c = this.cam, f = a.floor | 0;
        const posUsed = Array.isArray(a.position);
        let vx = posUsed && a.position[0] != null ? +a.position[0] : NaN, vy = posUsed && a.position[1] != null ? +a.position[1] : NaN;
        let mtUsed = a.relativeTo != null;
        const type = a.relativeTo, last = (x: string) => x === 'LastPosition' || x === 'LastPositionNoRotation';
        if (mtUsed && (type !== 'Tile' || f === c.lastTileFloor) && posUsed && (isNaN(vx) || isNaN(vy)) && type === c.mode && type !== 'Global' && !last(type)) mtUsed = false;
        if (mtUsed) { if (isNaN(vx)) vx = 0; if (isNaN(vy)) vy = 0; }
        const mode = mtUsed ? type : c.mode;
        const cp = [c.x.at(t), c.y.at(t)];
        const v2 = posUsed ? [vx, vy] : [c.lastRel[0] - cp[0], c.lastRel[1] - cp[1]];
        let fx = NaN, fy = NaN, addRot = 0;
        const leaveFollow = () => { if (c.rel === 'Player') { const [cx, cy] = this.camCenter(t); c.x.set(cx); c.y.set(cy); c.rel = 'Abs'; } };
        if (this.legacyCamRel && !mtUsed) { fx = cp[0] + (posUsed ? vx : 0); fy = cp[1] + (posUsed ? vy : 0); }
        else if (mode === 'Player') {
          if (c.rel !== 'Player') {
            const [cx, cy] = this.camCenter(t), [px, py, pf] = this.player(t);
            c.followReset = { t, f: pf, x: px, y: py };
            c.x.set(cx - px); c.y.set(cy - py); c.rel = 'Player';
          }
          [fx, fy] = v2;
        } else if (mode === 'Tile') {
          leaveFollow();
          const fp = [this.L.pos[f * 2], this.L.pos[f * 2 + 1]];
          c.lastRel = fp; c.lastTileFloor = f;
          fx = v2[0] + fp[0]; fy = v2[1] + fp[1];
        } else if (mode === 'Global') {
          leaveFollow(); c.lastRel = [0, 0];
          [fx, fy] = v2;
        } else if (last(mode)) {
          const p = [c.x.at(t), c.y.at(t)];
          if (mode === 'LastPosition') addRot = c.rot.at(t);
          fx = p[0] + (posUsed ? vx : 0); fy = p[1] + (posUsed ? vy : 0);
        }
        if (mtUsed) c.mode = type;
        if (posUsed || mtUsed) { if (!isNaN(fx)) c.x.to(t, fx, d, ez); if (!isNaN(fy)) c.y.to(t, fy, d, ez); }
        if (a.rotation != null || (mtUsed && last(type))) c.rot.to(t, (+(a.rotation ?? 0)) + addRot, d, ez);
        if (a.zoom != null) c.zoom.to(t, +a.zoom, d, ez);
        break;
      }
      case 'CustomBackground':
        if (a.color) this.bg = a.color;
        if (a.bgImage != null) this.bgImg = a.bgImage ? { img: a.bgImage, color: a.imageColor || 'ffffff', mode: a.bgDisplayMode || 'FitToScreen', par: a.parallax || [100, 100], scale: +a.scalingRatio || 100, tiled: a.bgDisplayMode === 'Tiled' } : null;
        break;
      case 'Flash': this.flash[a.plane === 'Background' ? 'Background' : 'Foreground'] = { c0: a.startColor ?? 'ffffff', o0: +(a.startOpacity ?? 100), c1: a.endColor ?? 'ffffff', o1: +(a.endOpacity ?? 0), t0: t, d, e: ez }; break;
      case 'SetObject':
        // ffxSetObjectPlus: floor angle / colour / style / opacity of object decorations with the tag
        for (const tok of String(a.tag || '').split(/\s+/)) for (const i of this.byTag.get(tok) || []) {
          const s = this.ds[i]; if (!s.kind) continue;
          if (a.trackAngle != null) s.ang.to(t, +a.trackAngle, d, ez);
          if (a.trackColor) s.tc = a.trackColor;
          if (a.trackStyle) s.ts = a.trackStyle;
          if (a.trackIcon) s.icon = a.trackIcon;
          if (a.trackType) s.mid = a.trackType === 'Midspin';
          if (a.trackOpacity != null) s.op.to(t, +a.trackOpacity, d, ez);
          if (a.planetColorType) { s.pc = a.planetColorType === 'DefaultBlue' ? TRACK.ice : a.planetColorType === 'Custom' ? '#' + String(a.planetColor || 'ff0000').slice(0, 6) : TRACK.fire; s.pa = a.planetColorType === 'Custom' ? rgba(a.planetColor || 'ff0000')[3] : 1; }
        }
        break;
      case 'SetText':
        for (const tok of String(a.tag || '').split(/\s+/)) for (const i of this.byTag.get(tok) || []) this.ds[i].text = a.decText;
        break;
      case 'RecolorTrack': case 'MoveTrack': case '_Appear': case '_Disappear': case 'ScalePlanets': this.S.apply(a, t, d); break;
      case 'MoveDecorations': {
        for (const tok of String(a.tag || '').split(/\s+/)) for (const i of this.byTag.get(tok) || []) {
          const s = this.ds[i];
          if (a.visible != null) s.vis = !!a.visible;
          if (a.decorationImage) s.img = a.decorationImage;
          if (Array.isArray(a.positionOffset)) {
            if (a.positionOffset[0] != null) s.px.to(t, +a.positionOffset[0], d, ez);
            if (a.positionOffset[1] != null) s.py.to(t, +a.positionOffset[1], d, ez);
          }
          if (a.rotationOffset != null) s.rot.to(t, (+this.decos[i].rotation || 0) + +a.rotationOffset, d, ez);
          if (Array.isArray(a.scale)) {
            if (a.scale[0] != null) s.sx.to(t, +a.scale[0], d, ez);
            if (a.scale[1] != null) s.sy.to(t, +a.scale[1], d, ez);
          }
          if (Array.isArray(a.pivotOffset)) {
            if (a.pivotOffset[0] != null) s.pvx.to(t, +a.pivotOffset[0], d, ez);
            if (a.pivotOffset[1] != null) s.pvy.to(t, +a.pivotOffset[1], d, ez);
          }
          if (Array.isArray(a.parallaxOffset)) {
            if (a.parallaxOffset[0] != null) s.pox.to(t, +a.parallaxOffset[0], d, ez);
            if (a.parallaxOffset[1] != null) s.poy.to(t, +a.parallaxOffset[1], d, ez);
          }
          if (Array.isArray(a.parallax)) {
            if (a.parallax[0] != null) s.parx.to(t, +a.parallax[0], d, ez);
            if (a.parallax[1] != null) s.pary.to(t, +a.parallax[1], d, ez);
          }
          if (a.opacity != null) s.op.to(t, +a.opacity, d, ez);
          if (a.color) { const c = rgba(a.color); s.cr.to(t, c[0], d); s.cg.to(t, c[1], d); s.cb.to(t, c[2], d); s.ca.to(t, c[3], d); }
        }
        break;
      }
      case 'SetFilter': {
        // ffxSetFilterPlus.StartEffect: the running tween of this filter completes; duration 0 sets the intensity, else it
        // tweens from the current intensity (from the filter's default when it was off) and the on/off state applies at
        // once; disableOthers switches the other legacy filters off (not the advanced ones)
        const name = String(a.filter), I = +(a.intensity ?? 100) / 100;
        let F = this.sf.get(name);
        if (!F) { F = { on: false, v: new Tw(LEGACY_DEFAULT[name] ?? 0) }; this.sf.set(name, F); }
        F.v.set(F.v.v1);
        if (d > 0) { F.v.set(F.on ? F.v.at(t) : (LEGACY_DEFAULT[name] ?? 0)); F.v.to(t, I, d, ez); } else F.v.set(I);
        F.on = a.enabled !== false;
        if (a.disableOthers) for (const [k, G] of this.sf) if (k !== name) { G.v.set(G.v.v1); G.on = false; }
        this.filters.set(name, F.on); if (a.disableOthers) this.clearOthers(name);
        break;
      }
      case 'SetFilterAdvanced': {
        // ffxSetFilterAdvancedPlus.StartEffect (camera target only):
        //  - disableOthers (ResetFilters): every advanced filter used so far is switched off, its tweens completed
        //  - enabled: each property = value/100 (percent unit) at once, or tweened over the duration from the current value
        //    (from 0 when the filter was off); a property left out keeps its value (0 before the filter was first set)
        //  - disabled: values are kept, running tweens complete; the filter is switched off
        if ((a.targetType || 'Camera') !== 'Camera') { this.filters.set(String(a.filter).replace('CameraFilterPack_', ''), a.enabled !== false); break; }
        const done = (F: any) => { for (const w of F.p.values()) w.set(w.v1); };
        // disableOthers resets the filters of this event's own camera only (ResetFilters(targetObject)): a Background-plane
        // reset leaves the foreground filters on (seen in a real level: the letterbox keeps its size and opens from there)
        const bgPlane = a.plane === 'Background';
        if (a.disableOthers) for (const [k, F] of this.afx) {
          if (k.endsWith('@bg') !== bgPlane) continue;
          done(F); F.on = false; this.filters.set(k.replace('CameraFilterPack_', '').replace('@bg', ''), false);
        }
        // plane Background puts the filter on the background camera (ffxSetFilterAdvancedPlus.planeToCamera: BGcam),
        // a separate component from the foreground one, so it is kept apart under name + '@bg' and drawn over the
        // background only (see render)
        const name = String(a.filter) + (a.plane === 'Background' ? '@bg' : '');
        let F = this.afx.get(name);
        if (!F) { F = { on: false, init: false, p: new Map() }; this.afx.set(name, F); }
        if (a.enabled !== false) {
          const props = filterProps(a.filterProperties);
          // Vector2 fields ([x, y]) are set raw, without the /100 (ffxSetFilterAdvancedPlus: the value is used as it is)
          const raw = new Set<string>();
          for (const [k, x] of Object.entries(props)) if (Array.isArray(x) && x.length === 2) {
            props[k + '.x'] = +x[0] || 0; props[k + '.y'] = +x[1] || 0; raw.add(k + '.x'); raw.add(k + '.y'); delete props[k];
          }
          // colour fields (hex strings) are set at once
          for (const [k, x] of Object.entries(props)) if (typeof x === 'string' && /^[0-9a-f]{6,8}$/i.test(x)) (F.c ||= new Map()).set(k, x);
          const keys = new Set([...Object.keys(props).filter((k) => typeof props[k] === 'number' || (props[k] !== '' && isFinite(+props[k]))), ...F.p.keys()]);
          for (const k of keys) {
            let w = F.p.get(k); if (!w) { w = new Tw(0); F.p.set(k, w); }
            const cur = F.init ? w.at(t) : 0;
            const v = props[k] != null && isFinite(+props[k]) ? +props[k] / (INT_FIELDS.has(k) || raw.has(k) ? 1 : 100) : cur;
            if (d > 0) { w.set(F.on ? cur : 0); w.to(t, v, d, ez); } else w.set(v);
          }
          F.init = true;
        } else done(F);
        F.on = a.enabled !== false;
        this.filters.set(name.replace('CameraFilterPack_', '').replace('@bg', ''), F.on || !!this.afx.get(name.endsWith('@bg') ? name.slice(0, -3) : name + '@bg')?.on);
        break;
      }
      case 'Bloom': {
        // ffxBloomPlus: on/off at once; threshold, intensity (MasterAmount) and tint tween from their current values
        const B = this.bloom, c = rgba(a.color || 'ffffffff');
        B.on = a.enabled !== false;
        B.th.to(t, +(a.threshold ?? 50) / 100, d, ez); B.amt.to(t, +(a.intensity ?? 100) / 100, d, ez);
        B.r.to(t, c[0] / 255, d, ez); B.g.to(t, c[1] / 255, d, ez); B.b.to(t, c[2] / 255, d, ez);
        this.filters.set('Bloom', B.on);
        break;
      }
      case 'HallOfMirrors': this.hom = a.enabled !== false; this.filters.set('HallOfMirrors', this.hom); break;
      case 'ScreenScroll': {
        // ffxScreenScrollPlus / ScreenScroll: on while the speed is not 0; the offset (screen fractions) grows by speed per
        // second and starts again at 0 when the effect is switched on
        const S = this.scroll, sx = +(a.scroll?.[0] ?? 0) / 100, sy = +(a.scroll?.[1] ?? 0) / 100;
        const [ox, oy] = this.scrollAt(t);
        const on = sx !== 0 || sy !== 0;
        this.scroll = { on, t0: t, ox: S.on && on ? ox : 0, oy: S.on && on ? oy : 0, sx, sy };
        break;
      }
      case 'ScreenTile': {
        // ffxScreenTilePlus: tileX / tileY tween; on at once when the target is not 1x1, off at the end when it is
        const T = this.stile, tx = +(a.tile?.[0] ?? 1), ty = +(a.tile?.[1] ?? 1), on = tx !== 1 || ty !== 1;
        T.x.set(T.x.v1); T.y.set(T.y.v1);
        if (!(d > 0)) { T.x.set(tx); T.y.set(ty); T.on = on; T.end = -Infinity; }
        else { if (on) T.on = true; T.x.to(t, tx, d, ez); T.y.to(t, ty, d, ez); T.end = t + d; T.endOn = on; }
        break;
      }
      case 'ShakeScreen': {
        // ffxShakeScreenPlus: DOTween.Shake of the camera, strength (game units) = strength / 100, vibrato = 20 * intensity
        if (!(d > 0)) break;
        this.shake = { t, d, str: +(a.strength ?? 100) / 100, vib: Math.max(1, Math.round(20 * +(a.intensity ?? 100) / 100)), fade: a.fadeOut !== false, ease: ez || 'Linear', seed: Math.round(t * 1000) };
        break;
      }
      case 'SetFrameRate': this.filters.set('FPS ' + (a.frameRate || ''), a.enabled !== false); break;
    }
  }
  clearOthers(keep: string) { for (const k of this.filters.keys()) if (k !== keep && !k.startsWith('FPS') && k !== 'Bloom') this.filters.set(k, false); }
  advance(t: number) {
    if (t < this.tDone) this.reset();
    while (this.i < this.evs.length && this.evs[this.i].t <= t) this.apply(this.evs[this.i++]);
    this.tDone = t;
  }
  /** pivot planet position (the floor last hit) */
  player(t: number): [number, number, number] {
    const [f] = floorAt(this.app.ft, t);
    const [x, y] = this.tileAt(f, t);
    return [x, y, f];
  }
  camCenter(t: number): [number, number] {
    const c = this.cam;
    if (c.rel === 'Player') { const [bx, by] = this.followBase(t); return [bx + c.x.at(t), by + c.y.at(t)]; }
    return [c.x.at(t), c.y.at(t)];
  }
  /** the Flash plane's colour at t (ffxFlashPlus: start -> end colour over the duration, then it stays at the end
   *  colour): r, g, b 0..255, a = opacity 0..1 (can exceed 1), k = progress 0..1; null before the first Flash */
  flashAt(plane: string, t: number): { r: number; g: number; b: number; a: number; k: number } | null {
    const f = this.flash[plane]; if (!f) return null;
    const k = f.d > 0 ? Math.min(1, Math.max(0, (t - f.t0) / f.d)) : 1, e = ease(f.e, k);
    const c0 = rgba(f.c0), c1 = rgba(f.c1);
    const a = (c0[3] * f.o0 + (c1[3] * f.o1 - c0[3] * f.o0) * e) / 100;
    return { r: c0[0] + (c1[0] - c0[0]) * e, g: c0[1] + (c1[1] - c0[1]) * e, b: c0[2] + (c1[2] - c0[2]) * e, a, k };
  }
  scrollAt(t: number): [number, number] {
    const S = this.scroll; if (!S.on) return [0, 0];
    const dt = Math.max(0, t - S.t0); return [S.ox + S.sx * dt, S.oy + S.sy * dt];
  }
}
