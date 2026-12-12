// `vfx state_at`: what is on at one moment of a level — filters and their strength, Bloom, Flash, camera, background,
// track colour, visible decorations, the duration events still running — and which events made each of those.
// The state itself comes from LevelState (src/core/state.ts), the same code the web preview draws from; this file
// only records which event touched what and turns the state into a report.
import { LevelState, INT_FIELDS, Tw, camOffsetK } from './state.ts';
import type { Ev } from './state.ts';
import { eventTime, durationSec, secToBeat, timeToFloor } from './timing.ts';
import type { FloorTimes } from './timing.ts';
import { rgba } from './track.ts';

export const STATE_SECTIONS = ['camera', 'filters', 'bloom', 'flash', 'screen', 'background', 'track', 'decorations', 'active'] as const;
export const SECTION_ALIASES: Record<string, string> = { cam: 'camera', filter: 'filters', bg: 'background', deco: 'decorations', decos: 'decorations', running: 'active', events: 'active' };

export type StateAtOptions = {
  /** event id for an action object (vfx show ids); undefined = no id */
  actId?: (obj: any) => string | undefined;
  /** decoration id by its index in doc.decorations */
  decoId?: (docIndex: number) => string | undefined;
  /** sections to report (default all, see STATE_SECTIONS) */
  only?: Set<string>;
  /** at most this many decorations in the list (default 40) */
  limit?: number;
  /** list hidden decorations too */
  hidden?: boolean;
};

const r3 = (x: number) => Math.round(x * 1000) / 1000;
const hex2 = (x: number) => Math.max(0, Math.min(255, Math.round(x))).toString(16).padStart(2, '0');
const hexOf = (c: number[]) => hex2(c[0]) + hex2(c[1]) + hex2(c[2]) + (c[3] != null && c[3] < 0.999 ? hex2(c[3] * 255) : '');
/** a tween running at t that actually changes the value */
const moving = (w: Tw, t: number) => w.d > 0 && t >= w.t0 && t < w.t0 + w.d && Math.abs(w.v1 - w.v0) > 1e-9;
const last = (x: string) => x === 'LastPosition' || x === 'LastPositionNoRotation';

/** LevelState that remembers, per piece of state, the events that set it last (newest last, up to 3) */
class Probe extends LevelState {
  src = new Map<string, any[]>();
  /** SetFilterAdvanced on targets other than the camera: on / off only */
  other = new Map<string, { name: string; target: string; on: boolean }>();
  /** RecolorTrack / MoveTrack in the order applied: the event as applied (floor of a RepeatEvents copy) and its source */
  trackEv: { a: any; o: any }[] = [];
  reset() { super.reset(); this.src = new Map(); this.other = new Map(); this.trackEv = []; }
  note(k: string, a: any) {
    const l = this.src.get(k) || [];
    const i = l.indexOf(a); if (i >= 0) l.splice(i, 1);
    l.push(a); if (l.length > 3) l.shift();
    this.src.set(k, l);
  }
  tags(a: any) { const s = new Set<number>(); for (const tok of String(a.tag || '').split(/\s+/)) for (const i of this.byTag.get(tok) || []) s.add(i); return s; }
  apply(e: Ev) {
    const a = e.a, o = e.src || e.a;
    switch (a.eventType) {
      case 'MoveCamera':
        if (Array.isArray(a.position) || a.relativeTo != null) this.note('cam.pos', o);
        if (a.rotation != null || last(a.relativeTo)) this.note('cam.rot', o);
        if (a.zoom != null) this.note('cam.zoom', o);
        break;
      case 'CustomBackground':
        if (a.color) this.note('bg.color', o);
        if (a.bgImage != null) this.note('bg.image', o);
        break;
      case 'Flash': this.note('flash.' + (a.plane === 'Background' ? 'Background' : 'Foreground'), o); break;
      case 'SetFilter':
        if (a.disableOthers) for (const k of this.sf.keys()) this.note('sf.' + k, o);
        this.note('sf.' + a.filter, o);
        break;
      case 'SetFilterAdvanced': {
        if ((a.targetType || 'Camera') !== 'Camera') {
          const target = a.targetType + (a.targetTag ? ' ' + a.targetTag : ''), k = a.filter + '@' + target;
          this.other.set(k, { name: String(a.filter).replace('CameraFilterPack_', ''), target, on: a.enabled !== false });
          this.note('afx.' + k, o); break;
        }
        const bg = a.plane === 'Background';
        if (a.disableOthers) for (const k of this.afx.keys()) if (k.endsWith('@bg') === bg) this.note('afx.' + k, o);
        this.note('afx.' + a.filter + (bg ? '@bg' : ''), o);
        break;
      }
      case 'Bloom': this.note('bloom', o); break;
      case 'HallOfMirrors': this.note('hom', o); break;
      case 'ScreenScroll': this.note('scroll', o); break;
      case 'ScreenTile': this.note('tile', o); break;
      case 'ShakeScreen': this.note('shake', o); break;
      case 'SetFrameRate': this.note('fps', o); break;
      case 'MoveDecorations': case 'SetText': case 'SetObject': for (const i of this.tags(a)) this.note('deco.' + i, o); break;
      case 'RecolorTrack': case 'MoveTrack': this.trackEv.push({ a, o }); break;
      case 'ScalePlanets': this.note('planets', o); break;
    }
    super.apply(e);
  }
}

/** Load a level's state engine once; ask it for any number of moments with at(). */
export class StateAt {
  P: Probe; ft: FloorTimes; doc: any; opt: StateAtOptions;
  constructor(doc: any, ft: FloorTimes, opt: StateAtOptions = {}) {
    this.doc = doc; this.ft = ft; this.opt = opt;
    this.P = new Probe({ doc, ft });
    this.P.rebuild();
  }
  ids(k: string): string[] { const id = this.opt.actId; return (this.P.src.get(k) || []).map((a) => (id ? id(a) : undefined) ?? '?'); }
  /** the last (up to 3, newest last) RecolorTrack / MoveTrack events whose tile range holds floor f */
  trackIds(f: number): string[] {
    const hit: any[] = [];
    for (let k = this.P.trackEv.length - 1; k >= 0 && hit.length < 3; k--) {
      const { a, o } = this.P.trackEv[k];
      let inRange = false;
      this.P.S.range(a, (g: number) => { if (g === f) inRange = true; });
      if (inRange && !hit.includes(o)) hit.unshift(o);
    }
    return hit.map((a) => this.opt.actId?.(a) ?? '?');
  }
  /** Event times within `tol` seconds of t: the moment moves to the latest of them (at least t), so an event that sits
   *  on the asked beat counts as applied even when the beat -> seconds sum and the tile table differ in the last bits,
   *  or the beat was copied rounded from vfx show (2.333 for a triplet). The preview never snaps. */
  snap(t: number, tol: number): number {
    if (!(tol > 0)) return t;
    let best = t;
    const near = (x: number) => { if (Math.abs(x - t) <= tol && x > best) best = x; };
    for (const e of this.P.evs) near(e.t);
    for (const it of this.doc.actions) near(eventTime(this.ft, it.obj));
    return best;
  }
  /** the report for editor time t (seconds, tile 1 = level offset); tol = snap tolerance in seconds (see snap) */
  at(t0: number, tol = 0) {
    const P = this.P, ft = this.ft, only = this.opt.only, want = (s: string) => !only || only.has(s);
    const t = this.snap(t0, tol);
    P.advance(t);
    const [floor, angle] = timeToFloor(ft, t);
    const out: any = { time: { sec: r3(t), beat: r3(secToBeat(ft, t)), floor, angle: r3(angle) } };
    if (want('camera')) {
      const c = P.cam, [x, y] = P.camCenter(t);
      out.camera = {
        x: r3(x), y: r3(y), zoom: r3(c.zoom.at(t)), rotation: r3(c.rot.at(t)), relativeTo: c.mode, following: c.rel === 'Player',
        moving: [moving(c.x, t) || moving(c.y, t) ? 'position' : '', moving(c.zoom, t) ? 'zoom' : '', moving(c.rot, t) ? 'rotation' : ''].filter(Boolean),
        ids: { position: this.ids('cam.pos'), zoom: this.ids('cam.zoom'), rotation: this.ids('cam.rot') },
      };
    }
    if (want('filters')) {
      const list: any[] = [];
      for (const [name, F] of P.sf) if (F.on) list.push({ name, kind: 'SetFilter', intensity: r3(F.v.at(t) * 100), tweening: moving(F.v, t), ids: this.ids('sf.' + name) });
      for (const [key, F] of P.afx) if (F.on) {
        const props: Record<string, any> = {};
        for (const [k, w] of F.p) props[k] = r3(w.at(t) * (INT_FIELDS.has(k) || /\.[xy]$/.test(k) ? 1 : 100));
        for (const [k, v] of F.c || []) props[k] = v;
        list.push({ name: key.replace('CameraFilterPack_', '').replace(/@bg$/, ''), kind: 'SetFilterAdvanced', plane: key.endsWith('@bg') ? 'Background' : 'Foreground', props,
          tweening: [...F.p.values()].some((w) => moving(w, t)), ids: this.ids('afx.' + key) });
      }
      // filters on other targets (a decoration's camera etc.) are only tracked as on / off
      for (const [k, x] of P.other) if (x.on) list.push({ name: x.name, kind: 'SetFilterAdvanced', target: x.target, ids: this.ids('afx.' + k) });
      out.filters = list;
    }
    if (want('bloom')) {
      const B = P.bloom;
      out.bloom = { on: B.on, threshold: r3(B.th.at(t) * 100), intensity: r3(B.amt.at(t) * 100), color: hexOf([B.r.at(t) * 255, B.g.at(t) * 255, B.b.at(t) * 255]), tweening: B.on && [B.th, B.amt, B.r, B.g, B.b].some((w) => moving(w, t)), ids: this.ids('bloom') };
    }
    if (want('flash')) {
      out.flash = (['Foreground', 'Background'] as const).map((plane) => {
        const f = P.flashAt(plane, t); if (!f) return null;
        const F = P.flash[plane];
        return { plane, color: hexOf([f.r, f.g, f.b]), opacity: r3(Math.max(0, f.a) * 100), running: F.d > 0 && t < F.t0 + F.d, progress: r3(f.k), ids: this.ids('flash.' + plane) };
      }).filter(Boolean);
    }
    if (want('screen')) {
      const fps = (() => { let cur: any = null; for (const e of P.fps) { if (e.t > t) break; cur = e; } return cur && cur.on && cur.fps > 0 ? cur.fps : null; })();
      const T = P.stile, tileOn = t >= T.end && isFinite(T.end) ? T.endOn : T.on;
      const sh = P.shake && t >= P.shake.t && t < P.shake.t + P.shake.d ? P.shake : null;
      out.screen = {
        hallOfMirrors: P.hom, hallOfMirrorsIds: P.hom ? this.ids('hom') : [],
        scroll: P.scroll.on ? { speed: [r3(P.scroll.sx * 100), r3(P.scroll.sy * 100)], ids: this.ids('scroll') } : null,
        tile: tileOn ? { x: r3(T.x.at(t)), y: r3(T.y.at(t)), ids: this.ids('tile') } : null,
        shake: sh ? { strength: r3(sh.str * 100), endsSec: r3(sh.t + sh.d), ids: this.ids('shake') } : null,
        frameRate: fps, frameRateIds: fps ? this.ids('fps') : [],
      };
    }
    if (want('background')) {
      out.background = { color: P.bg, image: P.bgImg ? P.bgImg.img : null, ids: { color: this.ids('bg.color'), image: this.ids('bg.image') } };
    }
    if (want('track')) {
      const S = P.S, f = Math.max(0, Math.min(S.L.n - 1, floor)), st = S.styles[S.style[f]];
      let ct: any = null;
      for (const it of this.doc.actions) { const a = it.obj; if (a.eventType === 'ColorTrack' && a.active !== false && (a.floor | 0) <= f && (!ct || (a.floor | 0) >= (ct.floor | 0))) ct = a; }
      const [, , , op] = S.look(f, t);
      out.track = {
        floor: f, color: hexOf(S.color(f, t)), style: { type: st.type, color: hexOf(st.c1), secondary: hexOf(st.c2), trackStyle: st.style }, opacity: r3(op),
        planetScale: { fire: r3(S.fireScale.at(t)), ice: r3(S.iceScale.at(t)) },
        ids: { colorTrack: ct ? [this.opt.actId?.(ct) ?? '?'] : [], recolorMove: this.trackIds(f), planets: this.ids('planets') },
      };
    }
    if (want('decorations')) {
      const list: any[] = [];
      let vis = 0;
      P.ds.forEach((s: any, i: number) => {
        const d = P.decos[i], q = P.decoPose(i, t);
        if (q.vis) vis++;
        if (!q.vis && !this.opt.hidden) return;
        const p = d.position || [0, 0];
        list.push({
          id: this.opt.decoId?.(P.decoDocIdx[i]) ?? null, kind: d.eventType, tag: d.tag || '', visible: q.vis,
          ...(!q.vis ? { why: !s.vis ? 'visible=false' : q.alpha <= 0.002 ? 'opacity 0' : 'scale 0' } : {}),
          ...(d.eventType === 'AddText' ? { text: s.text ?? '' } : d.eventType === 'AddDecoration' ? { image: q.img } : d.eventType === 'AddObject' ? { object: s.kind } : {}),
          relativeTo: d.relativeTo || 'Global', position: [r3((+p[0] || 0) + s.px.at(t) * camOffsetK(d.relativeTo)), r3((+p[1] || 0) + s.py.at(t) * camOffsetK(d.relativeTo))], world: [r3(q.x), r3(q.y)],
          rotation: r3(q.rot), scale: [r3(q.sx), r3(q.sy)], opacity: r3(q.alpha * 100), depth: +d.depth || 0,
          moving: [s.px, s.py, s.rot, s.sx, s.sy, s.op, s.ca].some((w: Tw) => moving(w, t)), ids: this.ids('deco.' + i),
        });
      });
      const limit = this.opt.limit ?? 40;
      out.decorations = { total: P.ds.length, visible: vis, hidden: P.ds.length - vis, shown: Math.min(limit, list.length), list: list.slice(0, limit) };
    }
    if (want('active')) {
      const seen = new Set<string>(), act: any[] = [];
      const add = (a: any, t0: number, d: number) => {
        if (!(d > 0) || !(t0 <= t && t < t0 + d)) return;
        const id = this.opt.actId?.(a) ?? '?', k = id + '@' + t0.toFixed(6);
        if (seen.has(k)) return; seen.add(k);
        act.push({ id, eventType: a.eventType, beat: r3(secToBeat(ft, t0)), endBeat: r3(secToBeat(ft, t0 + d)), progress: r3((t - t0) / d), ...(a.tag ? { tag: a.tag } : {}), ...(a.filter ? { filter: a.filter } : {}) });
      };
      for (const it of this.doc.actions) { const a = it.obj; if (a.active !== false && a.duration != null) add(a, eventTime(ft, a), durationSec(ft, a)); }
      for (const e of P.evs) if (!String(e.a.eventType).startsWith('_')) add(e.src || e.a, e.t, e.d);
      act.sort((p, q) => p.beat - q.beat);
      out.active = act;
    }
    return out;
  }
}

/** colour hex of an rgba() value, for tests */
export const colorHex = (c: any) => hexOf(rgba(c));
