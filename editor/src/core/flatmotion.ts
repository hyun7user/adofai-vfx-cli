// Flat-design macros over `vfx deco_gen split` / `waveband` pictures (cli/decoflat.ts):
//   bgSplit    — the split pieces lie in place as one solid background, then slide out from the centre (optional rotate),
//                revealing a new background colour (CustomBackground) or decoration underneath; direction "in" assembles them.
//   waveLayers — cosine wave bands (waveband --layers N) flow sideways at their manifest speed ratios, looped seamlessly
//                (RepeatEvents by default), with an optional beat dip (bob) and rise-in / sink-out.
// Every beat argument is 정규화 박 (both are in macros.ts NORM_TECH; expand() scales durations and same-floor delays by
// normK, RepeatEvents.interval is scaled here). Positions are Camera units (x ±10 = screen width, y ±10 = height);
// MoveDecorations positionOffset moves Camera decorations 1.5x (OFFSET_K), so offsets are divided by it.
// Pivot: pivotOffset is not used. A piece "rotates around the split centre" by rotationOffset (turns about its own
// centre) plus a positionOffset that puts its centre where a rotation about the pivot would (end state exact, the
// path in between is the straight chord, close to the arc for small angles).
// Loaded by macros.ts (MACROS / NORM_TECH) and presets.ts (flatMotionPresets): everything a macro module needs at load time
// is a function declaration, so the import cycle with macros.ts is safe whichever file loads first.
import { num } from './util.ts';
import { MoveDecorations, CustomBackground, RepeatEvents, OFFSET_K } from './macros.ts';
import type { Ctx } from './macros.ts';

type Ev = Record<string, any>;
type At = [number, number];
type Args = Record<string, any>;

function req(o: Args, k: string) {
  if (!(k in o) || o[k] === undefined) throw new TypeError(`missing required argument '${k}'`);
  return o[k];
}
function opt(o: Args, k: string, def: any) { return o[k] === undefined ? def : o[k]; }

/** neutral defaults (functions, not consts: see the header about the import cycle). 플랫·장식 기법은 값을 고정하지 않는다:
 *  기본은 무난한 중립값이고, 사용자 느낌으로 맞춘 값은 이름 붙인 프리셋(flatMotionPresetValues)으로 남긴다 — 프리셋은 출발점, 준 인자가 언제나 우선.
 *  내력: 2026-12-11 초안 D("/" 띠 4장 양옆으로 → 입체 물결 3층 뒤층부터, 2차에서 틈 먼저 벌어지는 2단계) → preset slash · depth.
 *  기본 배경(showDefaultBGIfNoImage)이 켜져 있으면 경고로 안내. */
export function flatMotionDefaults() {
  return {
    bgSplit: { show: true, distance: 1.1, beats: 1.5, ease: 'InOutQuart', rotate: 0, stagger: 0, order: 'index', gap: 0, gapBeats: 0.5, gapEase: 'OutCubic', hold: 0.25,
      fade: false, hide: true, direction: 'out' },
    waveLayers: { beats: 16, pace: 8, dir: 'left', loop: 'repeat', show: true, bob: 0, bobEvery: 1, bobLag: 0.125,
      enter: false, enterBeats: 2, exit: false, exitBeats: 2, stagger: 0.25, repeatTag: 'wl' },
  };
}

/** 플랫 매크로는 단색 배경 위에서 보이도록 만든 것: 배경 이미지 없는 레벨에서 기본 배경(점무늬 도형)이 켜져 있으면 안내 */
function warnDefaultBg(ctx: Ctx, mac: string) {
  const st = (ctx.level as any)?.settings;
  if (!st) return;
  const on = st.showDefaultBGIfNoImage, img = String(st.bgImage ?? '');
  if (on === false || on === 'Disabled' || img) return;
  const w = `${mac}: 기본 배경(settings.showDefaultBGIfNoImage)이 켜져 있어 조각·물결 뒤로 기본 배경 도형이 비칩니다 — 같은 batch 에 {"op":"settings","set":{"showDefaultBGIfNoImage":false}} 를 넣거나 vfx settings <레벨> showDefaultBGIfNoImage=false (작업 복사본에만)`;
  if (!ctx.warnings.includes(w)) ctx.warnings.push(w);
}

/** 이름 붙인 프리셋(사용자 말로 맞춘 결과). bgSplit preset "slash" · waveLayers preset "depth" = 2026-12-11 초안 D 값 */
export function flatMotionPresetValues(): Record<string, Record<string, Record<string, any>>> {
  return {
    bgSplit: {
      // "/" 띠(deco_gen split --mode slash)가 틈부터 벌어져 새 배경이 보이고, 멈췄다가 처음 느리고 뒤에 빠르게, 가운데 띠부터 양옆으로 (약 2.9 박)
      slash: { gap: 0.035, gapBeats: 0.5, gapEase: 'OutCubic', hold: 0.25, beats: 2, ease: 'InQuart', stagger: 0.15, order: 'center', distance: 1.1 },
    },
    waveLayers: {
      // 입체 물결(deco_gen waveband --preset depth)이 아래에서 뒤층부터 0.5 박씩 늦게 올라옴(앞층이 마지막에 덮음 = 거리감)
      depth: { enter: true, enterBeats: 2, stagger: 0.5, pace: 8 },
    },
  };
}
/** 중립 기본값 + 프리셋(있으면). 사용자가 준 인자는 opt() 가 먼저 읽으니 언제나 우선 */
function withPreset(mac: 'bgSplit' | 'waveLayers', name: any): Record<string, any> {
  const base: Record<string, any> = (flatMotionDefaults() as any)[mac];
  if (name == null) return base;
  const P = flatMotionPresetValues()[mac];
  if (!P[name]) throw new Error(`${mac} preset 은 ${Object.keys(P).join(' · ')} 입니다: ${name}`);
  return { ...base, ...P[name] };
}

/** preset 을 쓰면 vfx add 가 채워 넣은 중립 기본값을 걷어 낸다(사용자가 쓴 인자 = ctx.level.given 만 남겨 프리셋보다 우선) */
function givenOnly(ctx: Ctx, a: Args): Args {
  const g = ctx.level?.given;
  if (opt(a, 'preset', null) == null || !g) return a;
  return Object.fromEntries(Object.entries(a).filter(([k]) => k === 'preset' || g.has(k)));
}

function decoder(b: Uint8Array): string { return new TextDecoder().decode(b); }
function tokens(t: any): string[] { return String(t ?? '').split(/\s+/).filter(Boolean); }

type Piece = { tag: string; center: [number, number]; pivot: [number, number]; outward: [number, number]; outwardCam: [number, number]; screen: [number, number]; index: number; rank?: number };
type Layer = { tag: string; loopCam: number; speed: number; index: number; of: number; crest: number };

/** read a manifest.json from the level folder (LevelCtx.readFile) */
function readManifest(ctx: Ctx, rel: string): any {
  const L = ctx.level as any;
  if (!L?.readFile) throw new Error('manifest 를 읽으려면 레벨이 있어야 합니다(vfx add · batch add)');
  const b = L.readFile(rel);
  if (!b) throw new Error(`manifest 가 없습니다: ${rel} (레벨 폴더 기준 경로, 예 "deco/manifest.json")`);
  try { return JSON.parse(decoder(b)); } catch (e: any) { throw new Error(`manifest 를 읽지 못했습니다: ${rel} (${e?.message ?? e})`); }
}

/** manifest entries of one kind (piece | layer), from `manifest`(+`set`) or from the decorations of group tag `tag`
 *  (their manifest is found next to their images). Returns [entries, the decorations of each entry's tag]. */
function flatEntries(ctx: Ctx, kind: 'piece' | 'layer', manifest: any, set: any, tag: any, mac: string): { entries: any[]; source: string } {
  const L = ctx.level;
  if (!L) throw new Error(`${mac} 는 레벨의 장식과 manifest 가 필요합니다(vfx add · batch add)`);
  if (manifest == null && tag == null) throw new Error(`${mac}: manifest(레벨 폴더 기준 manifest.json 경로) 또는 tag(조각·층 묶음 태그, 예 deco_split_radial) 를 주세요`);
  let files: any[] = [];
  let source = '';
  if (manifest != null) {
    files = (readManifest(ctx, String(manifest)).files || []).filter((f: any) => f[kind]);
    source = String(manifest);
  } else {
    const ds = L.decorations.filter((d) => tokens(d.tag).includes(String(tag)));
    if (!ds.length) throw new Error(`${mac}: 태그 '${tag}' 장식이 레벨에 없습니다 (vfx deco_gen ${kind === 'piece' ? 'split' : 'waveband'} … --add 로 먼저 넣기)`);
    const dirs = [...new Set(ds.map((d) => String(d.decorationImage ?? '').split('/').slice(0, -1).join('/')))];
    for (const dir of dirs) {
      const rel = dir ? `${dir}/manifest.json` : 'manifest.json';
      const b = (L as any).readFile?.(rel);
      if (!b) continue;
      let m: any; try { m = JSON.parse(decoder(b)); } catch { continue; }
      const imgs = new Set(ds.map((d) => d.decorationImage));
      files.push(...(m.files || []).filter((f: any) => f[kind] && imgs.has(f.image)));
      source = rel;
    }
    if (!files.length) return { entries: [], source: '' };
  }
  const sets = [...new Set(files.map((f) => f[kind].set))];
  if (set != null) files = files.filter((f) => f[kind].set === set);
  else if (sets.length > 1) throw new Error(`${mac}: manifest 에 ${kind === 'piece' ? '조각' : '층'} 묶음이 여럿입니다(${sets.join(', ')}) — set 으로 고르세요`);
  if (!files.length) throw new Error(`${mac}: ${source} 에 ${set != null ? `set '${set}' ` : ''}${kind === 'piece' ? 'split 조각' : 'waveband 층'}이 없습니다`);
  return { entries: files.sort((p, q) => p[kind].index - q[kind].index), source };
}

/** the decoration tag of a manifest entry: its own (first) tag token, checked against the level */
function entryTag(ctx: Ctx, f: any, mac: string): string {
  const t = tokens(f.decoAdd?.tag)[0];
  if (!t) throw new Error(`${mac}: manifest 항목 ${f.file} 에 decoAdd.tag 가 없습니다`);
  const ds = ctx.level!.decorations.filter((d) => tokens(d.tag).includes(t));
  if (!ds.length) ctx.warnings.push(`${mac}: 태그 '${t}' 장식이 레벨에 없습니다 — vfx deco_gen … --add 로 넣었는지 확인`);
  for (const d of ds) if ((d.relativeTo ?? 'Camera') !== 'Camera') ctx.warnings.push(`${mac}: 태그 '${t}' 장식은 relativeTo ${d.relativeTo} — Camera 좌표로 계산합니다`);
  return t;
}

/** split pieces: from the manifest, or (tag without a manifest) from the decorations' positions around `center` */
function splitPieces(ctx: Ctx, manifest: any, set: any, tag: any, center: [number, number]): Piece[] {
  const r = flatEntries(ctx, 'piece', manifest, set, tag, 'bgSplit');
  if (r.entries.length) return r.entries.map((f) => {
    const p = f.piece;
    return { tag: entryTag(ctx, f, 'bgSplit'), center: p.center, pivot: p.pivot ?? p.center, outward: p.outward, outwardCam: p.outwardCam,
      screen: p.screen ?? [1920, 1080], index: p.index };
  });
  // no manifest next to the images: pieces = decorations tagged `<tag>_<n>`, outward = from `center` to the decoration
  const [cx, cy] = center;
  ctx.warnings.push(`bgSplit: '${tag}' 이미지 옆에 manifest 가 없어 장식 위치로 바깥 방향을 정합니다(회전은 조각 제자리 기준)`);
  const re = new RegExp(`^${String(tag).replace(/[^\w]/g, '\\$&')}_(\\d+)$`);
  const out: Piece[] = [];
  for (const d of ctx.level!.decorations) {
    const t = tokens(d.tag).find((x) => re.test(x));
    if (!t) continue;
    const [x, y] = (d.position ?? [0, 0]).map(Number), SW = 1920, SH = 1080;
    const dx = (x - cx) * SW / 20, dy = (y - cy) * SH / 20, Lh = Math.hypot(dx, dy);
    const u: [number, number] = Lh > 1 ? [dx / Lh, dy / Lh] : [0, 0];
    out.push({ tag: t, center: [x, y], pivot: [x, y], outward: u, outwardCam: [u[0] * 20, u[1] * 20 * SW / SH], screen: [SW, SH], index: Number(re.exec(t)![1]) - 1 });
  }
  if (!out.length) throw new Error(`bgSplit: 태그 '${tag}_<번호>' 조각 장식이 없습니다`);
  return out.sort((p, q) => p.index - q.index);
}

/** Camera offset that moves a piece's centre as if it turned `deg` (CCW, Unity) about its pivot (pixel space, y up) */
function pivotShift(p: Piece, deg: number): [number, number] {
  if (!deg) return [0, 0];
  const [SW, SH] = p.screen, t = deg * Math.PI / 180;
  const vx = (p.center[0] - p.pivot[0]) * SW / 20, vy = (p.center[1] - p.pivot[1]) * SH / 20;
  const rx = vx * Math.cos(t) - vy * Math.sin(t), ry = vx * Math.sin(t) + vy * Math.cos(t);
  return [(rx - vx) * 20 / SW, (ry - vy) * 20 / SH];
}

export function m_bgSplit(ctx: Ctx, at: At, a: Args): Ev[] {
  a = givenOnly(ctx, a);
  const D = withPreset('bgSplit', opt(a, 'preset', null)) as ReturnType<typeof flatMotionDefaults>['bgSplit'];
  warnDefaultBg(ctx, 'bgSplit');
  const pieces = splitPieces(ctx, opt(a, 'manifest', null), opt(a, 'set', null), opt(a, 'tag', null), opt(a, 'center', [0, 0]));
  const show = opt(a, 'show', D.show), direction = opt(a, 'direction', D.direction);
  if (direction !== 'out' && direction !== 'in') throw new Error(`direction 은 out(갈라져 나감) · in(바깥에서 모여 한 장) 입니다: ${direction}`);
  const delay = Number(opt(a, 'delay', null) ?? (show && direction === 'out' ? 4 : 0));
  const dist = Number(opt(a, 'distance', D.distance)), beats = Number(opt(a, 'beats', D.beats)), ease = opt(a, 'ease', D.ease);
  const rot = Number(opt(a, 'rotate', D.rotate)), stagger = Number(opt(a, 'stagger', D.stagger)), fade = opt(a, 'fade', D.fade);
  const hide = opt(a, 'hide', D.hide), bg = opt(a, 'bg', null), revealTag = opt(a, 'revealTag', null), eventTag = opt(a, 'eventTag', '');
  const order = opt(a, 'order', D.order), gap = Number(opt(a, 'gap', D.gap)), gapBeats = Number(opt(a, 'gapBeats', D.gapBeats)), gapEase = opt(a, 'gapEase', D.gapEase), hold = Number(opt(a, 'hold', D.hold));
  if (!(delay >= 0) || !(beats >= 0) || !(stagger >= 0)) throw new Error('delay · beats · stagger 는 0 이상입니다');
  if (order !== 'center' && order !== 'index') throw new Error(`order 는 center(가운데 조각부터) · index(조각 번호 순) 입니다: ${order}`);
  if (!(gap >= 0) || !(gapBeats >= 0) || !(hold >= 0)) throw new Error('gap · gapBeats · hold 는 0 이상입니다');
  // 출발 순서: center = 갈라지는 중심에서 가까운 조각부터(같은 거리는 같이), index = 조각 번호 순
  const ctr0 = opt(a, 'center', [0, 0]) as [number, number];
  const rdist = (p: Piece) => Math.round(Math.hypot((p.center[0] - ctr0[0]) * p.screen[0] / 20, (p.center[1] - ctr0[1]) * p.screen[1] / 20));
  const ds = [...new Set(pieces.map(rdist))].sort((x, y) => x - y);
  const slot = (p: Piece, i: number) => (order === 'center' ? ds.indexOf(rdist(p)) : i);
  const maxSlot = Math.max(0, ...pieces.map(slot));
  // 틈 단계: 바깥 방향으로 gap(화면 가로 비율) × (중심에서의 순위 + 1) — 바깥 조각이 더 가서 모든 띠 사이가 같이 벌어진다
  const gapOn = gap > 0 && direction === 'out';
  const gapPo = (p: Piece) => { const r = ds.indexOf(rdist(p)) + 1, [SW, SH] = p.screen;
    return [num(p.outward[0] * gap * r * 20 / OFFSET_K), num(p.outward[1] * gap * r * 20 * SW / SH / OFFSET_K)]; };
  const stage1 = gapOn ? gapBeats + hold : 0;
  const all = pieces.map((p) => p.tag).join(' ');
  const far = (p: Piece) => {
    const s = pivotShift(p, rot), still = !p.outward[0] && !p.outward[1];
    return { po: [num((p.outwardCam[0] * dist + s[0]) / OFFSET_K), num((p.outwardCam[1] * dist + s[1]) / OFFSET_K)], still };
  };
  const out: Ev[] = [];
  const d0 = delay * 180;
  if (direction === 'out') {
    if (show) out.push(MoveDecorations(at, all, { visible: true, positionOffset: [0, 0], rotationOffset: 0, opacity: 100, eventTag }));
    if (bg != null) out.push(CustomBackground(at, ctx.color(bg), { d: d0, eventTag }));
    if (revealTag != null) out.push(MoveDecorations(at, tokens(revealTag).join(' '), { d: d0, visible: true, eventTag }));
    pieces.forEach((p, i) => {
      const f = far(p), s0 = d0 + slot(p, i) * stagger * 180;
      if (gapOn && !f.still) out.push(MoveDecorations(at, p.tag, { d: s0, duration: gapBeats, positionOffset: gapPo(p), ease: gapBeats ? gapEase : 'Linear', eventTag }));
      out.push(MoveDecorations(at, p.tag, { d: s0 + stage1 * 180, duration: beats, positionOffset: f.po, rotationOffset: rot || null,
        opacity: fade || f.still ? 0 : null, ease: beats ? ease : 'Linear', eventTag }));
    });
    if (hide) out.push(MoveDecorations(at, all, { d: d0 + (stage1 + beats + maxSlot * stagger) * 180, visible: false, eventTag }));
  } else {
    // in: parked outside (rotated, transparent if fading) at `at`, then slide into place from delay on
    pieces.forEach((p) => {
      const f = far(p);
      out.push(MoveDecorations(at, p.tag, { visible: show ? true : null, positionOffset: f.po, rotationOffset: rot || (show ? 0 : null),
        opacity: fade || f.still ? 0 : show ? 100 : null, eventTag }));
    });
    pieces.forEach((p, i) => {
      const f = far(p);
      out.push(MoveDecorations(at, p.tag, { d: d0 + slot(p, i) * stagger * 180, duration: beats, positionOffset: [0, 0], rotationOffset: rot ? 0 : null,
        opacity: fade || f.still ? 100 : null, ease: beats ? ease : 'Linear', eventTag }));
    });
    if (bg != null) out.push(CustomBackground(at, ctx.color(bg), { d: d0 + (beats + maxSlot * stagger) * 180, eventTag }));
    if (revealTag != null) out.push(MoveDecorations(at, tokens(revealTag).join(' '), { d: d0 + (beats + maxSlot * stagger) * 180, visible: false, eventTag }));
  }
  return out;
}

function waveLayersOf(ctx: Ctx, manifest: any, set: any, tag: any): Layer[] {
  const r = flatEntries(ctx, 'layer', manifest, set, tag, 'waveLayers');
  if (!r.entries.length) throw new Error(`waveLayers: '${tag}' 이미지 옆에 manifest.json 이 없습니다 — 층의 한 바퀴 거리(loopCam)·속도를 모르면 끊김 없이 흘릴 수 없습니다. manifest 경로를 주세요`);
  return r.entries.map((f) => ({ tag: entryTag(ctx, f, 'waveLayers'), loopCam: Number(f.layer.loopCam), speed: Number(f.layer.speed) || 1,
    index: f.layer.index, of: f.layer.of, crest: Number(f.layer.crestScreen ?? 0.5) }));
}

export function m_waveLayers(ctx: Ctx, at: At, a: Args): Ev[] {
  a = givenOnly(ctx, a);
  const D = withPreset('waveLayers', opt(a, 'preset', null)) as ReturnType<typeof flatMotionDefaults>['waveLayers'];
  warnDefaultBg(ctx, 'waveLayers');
  const layers = waveLayersOf(ctx, opt(a, 'manifest', null), opt(a, 'set', null), opt(a, 'tag', null)), N = layers.length;
  const beats = Number(opt(a, 'beats', D.beats)), pace = Number(opt(a, 'pace', D.pace)), dir = opt(a, 'dir', D.dir), loop = opt(a, 'loop', D.loop);
  const show = opt(a, 'show', D.show), bob = Number(opt(a, 'bob', D.bob)), bobEvery = Number(opt(a, 'bobEvery', D.bobEvery)), bobLag = Number(opt(a, 'bobLag', D.bobLag));
  const enter = opt(a, 'enter', D.enter), enterBeats = Number(opt(a, 'enterBeats', D.enterBeats)), exit = opt(a, 'exit', D.exit), exitBeats = Number(opt(a, 'exitBeats', D.exitBeats));
  const stagger = Number(opt(a, 'stagger', D.stagger)), rt = String(opt(a, 'repeatTag', D.repeatTag));
  if (dir !== 'left' && dir !== 'right') throw new Error(`dir 은 left · right 입니다: ${dir}`);
  if (loop !== 'repeat' && loop !== 'events') throw new Error(`loop 는 repeat(RepeatEvents, 이벤트 적음) · events(주기마다 이벤트) 입니다: ${loop}`);
  if (!(beats > 0) || !(pace > 0) || !(bobEvery > 0)) throw new Error('beats · pace · bobEvery 는 0 보다 큽니다');
  if (loop === 'repeat' && a.eventTag) throw new Error('waveLayers loop "repeat" 는 eventTag 를 쓸 수 없습니다(RepeatEvents 태그가 덮임) — repeatTag 로 이름을 바꾸거나 loop:"events"');
  const eventTag = loop === 'events' ? opt(a, 'eventTag', '') : '';
  const k = ctx.nk(at), f0 = Math.trunc(Number(at[0]));
  const all = layers.map((l) => l.tag).join(' ');
  // rank: back layers enter first, sink last; the front (frontRank 0) is the reference for bob lag
  const front = (l: Layer) => l.of - 1 - l.index;
  const low = (l: Layer) => num(-((l.crest + 0.04) * 20) / OFFSET_K);
  const enterEnd = enter ? enterBeats + (N - 1) * stagger : 0;
  const flowEnd = beats + (exit ? exitBeats + (N - 1) * stagger : 0);
  // tags already used on this floor (RepeatEvents would pick them up too)
  const used = new Set((ctx.level?.actions || []).filter((e) => (e.floor | 0) === f0).flatMap((e) => tokens(e.eventTag)));
  if (loop === 'repeat') for (const t of [`${rt}_bob`, ...layers.map((_, i) => `${rt}_${i + 1}`)]) if (used.has(t)) ctx.warnings.push(`waveLayers: 타일 ${f0} 에 eventTag '${t}' 이벤트가 이미 있어 같이 반복됩니다 — repeatTag 를 바꾸세요`);
  const out: Ev[] = [];
  const sgn = dir === 'left' ? 1 : -1;
  if (show) for (const l of layers) {
    const h = num(sgn * l.loopCam / 2 / OFFSET_K);
    out.push(MoveDecorations(at, l.tag, { visible: true, positionOffset: [h, enter ? low(l) : 0], opacity: 100, eventTag }));
  }
  layers.forEach((l, i) => {
    // one loop = slide loopCam (one wavelength) from +half to -half (left) at speed l.speed x (20 / pace) Camera units per beat;
    // the band is ≥ screen + one wavelength wide and centred, so ±half keeps both screen edges covered
    const T = num(l.loopCam * pace / (20 * l.speed)), h = num(sgn * l.loopCam / 2 / OFFSET_K), n = Math.max(1, Math.ceil(flowEnd / T - 1e-9));
    const tag = loop === 'repeat' ? `${rt}_${i + 1}` : eventTag;
    const cycles = loop === 'repeat' ? 1 : n;
    for (let c = 0; c < cycles; c++) {
      out.push(MoveDecorations(at, l.tag, { d: c * T * 180, positionOffset: [h, null], eventTag: tag }));
      out.push(MoveDecorations(at, l.tag, { d: c * T * 180, duration: T, positionOffset: [-h, null], ease: 'Linear', eventTag: tag }));
    }
    if (loop === 'repeat' && n > 1) out.push(RepeatEvents(at, tag, n - 1, num(T * k)));
  });
  if (enter) layers.forEach((l) => out.push(MoveDecorations(at, l.tag, { d: l.index * stagger * 180, duration: enterBeats,
    positionOffset: [null, 0], ease: enterBeats ? 'OutCubic' : 'Linear', eventTag })));
  if (bob > 0) {
    // beat dip: down bob% of the screen height (front layer; back layers by their speed ratio) on the beat, back up by the next
    const P = bobEvery, d0max = enterEnd + (N - 1) * bobLag, reps = Math.floor((beats - d0max) / P + 1e-9) - 1;
    if (reps < 0) ctx.warnings.push(`waveLayers: bob 이 들어갈 시간이 없습니다(beats ${beats} < 시작 ${num(d0max)} + ${P})`);
    else {
      const tag = loop === 'repeat' ? `${rt}_bob` : eventTag, cycles = loop === 'repeat' ? 1 : reps + 1;
      for (const l of layers) {
        const amp = num(-(bob / 100 * 20 * l.speed) / OFFSET_K), d0 = enterEnd + front(l) * bobLag;
        for (let c = 0; c < cycles; c++) {
          out.push(MoveDecorations(at, l.tag, { d: (d0 + c * P) * 180, duration: P / 2, positionOffset: [null, amp], ease: 'OutSine', eventTag: tag }));
          out.push(MoveDecorations(at, l.tag, { d: (d0 + c * P + P / 2) * 180, duration: P / 2, positionOffset: [null, 0], ease: 'InOutSine', eventTag: tag }));
        }
      }
      if (loop === 'repeat' && reps > 0) out.push(RepeatEvents(at, tag, reps, num(P * k)));
    }
  }
  if (exit) {
    layers.forEach((l) => out.push(MoveDecorations(at, l.tag, { d: (beats + front(l) * stagger) * 180, duration: exitBeats, positionOffset: [null, low(l)],
      ease: exitBeats ? 'InCubic' : 'Linear', eventTag })));
    out.push(MoveDecorations(at, all, { d: flowEnd * 180, visible: false, eventTag }));
  }
  return out;
}

/** presets.ts entries (vfx macros listing, defaults merged by vfx add) */
export function flatMotionPresets() {
  const D = flatMotionDefaults();
  const NB = ' 박 인자(delay·beats·stagger·gapBeats·hold·pace·bobEvery·bobLag·enterBeats·exitBeats)는 정규화 박(그 순간 타일 BPM 을 2^n 배로 [150, 300) 에 넣은 박; beatUnit:"tile" 이면 타일 BPM 박).';
  const { show: _s, ...bgP } = D.bgSplit;
  return [
    { name: 'bgSplit', category: 'deco', label: '배경 갈라지기(플랫)',
      desc: 'preset: "slash" = 초안 D 값(gap 0.035 · gapBeats 0.5 OutCubic · hold 0.25 · beats 2 InQuart · stagger 0.15 order center; 재료 vfx deco_gen split --mode slash — "/" 사선 띠가 틈부터 벌어져 왼쪽 띠는 왼쪽 아래, 오른쪽 띠는 오른쪽 위로 화면 밖까지). 프리셋은 출발점이고 준 인자가 언제나 우선, 프리셋 없으면 중립 기본(gap 0 한 단계, InOutQuart, stagger 0). 값은 고정하지 않고 사용자 말로 맞춘다. vfx deco_gen split(radial 부채꼴·stripes-h·stripes-v·diagonal·slash·shards 깨진 유리)으로 만든 조각을 제자리에 깔아 단색 배경처럼 보이게 하고(show, at 박), delay 박 뒤 먼저 띠 사이 틈이 벌어지고(gap = 화면 가로 비율 × 중심 순위, gapBeats 박 gapEase, hold 박 멈춤; 틈으로 bg 새 배경이 보임) 이어서 beats 박 동안 ease(기본 InQuart: 처음 느리고 뒤에 빠름)로 중앙에서 바깥으로 밀어 냅니다(order center = 가운데 조각부터 stagger 박씩 늦게, index = 번호 순; gap 0 = 한 단계)(distance = 화면 가로 몇 장만큼, 조각마다 manifest piece.outward 방향, stagger 박 간격). rotate 도(+ = 반시계)는 radial 이면 갈라지는 중심 기준으로 도는 것처럼 끝 위치를 맞춥니다(pivotOffset 은 쓰지 않음, 중간 경로는 직선). 중심에 걸친 조각(바깥 방향 없음)은 사라짐. bg = 갈라지는 순간 CustomBackground 색(조각 뒤 새 배경), revealTag = 그 순간 보이게 할 장식 태그. hide = 끝나면 조각 숨김. direction "in" = 바깥에서 모여 한 장이 됨(끝나는 순간 bg). 조각은 manifest(레벨 폴더 기준 deco/manifest.json, 묶음이 여럿이면 set) 또는 tag(묶음 태그, 예 deco_split_radial — manifest 는 이미지 옆에서 찾음).' + NB,
      params: { preset: null, ...bgP }, example: { preset: 'slash', tag: 'deco_split_slash', delay: 4, bg: '12174d' } },
    { name: 'waveLayers', category: 'deco', label: '물결 층 흐르기(플랫)',
      desc: 'preset: "depth" = 초안 D 값(enter · enterBeats 2 · stagger 0.5 뒤층부터 · pace 8; 재료 vfx deco_gen waveband --layers 3 --preset depth --bg <배경>). 프리셋은 출발점이고 준 인자가 언제나 우선, 프리셋 없으면 중립 기본(enter 꺼짐, stagger 0.25). vfx deco_gen waveband --layers N 으로 만든 물결 층을 층마다 다른 속도(manifest layer.speed, 뒤 0.35 → 앞 1)로 옆으로 흘립니다. 속도 1 층이 pace 박에 화면 가로 하나를 지나고, 한 바퀴(layer.loopCam = 한 파장)마다 제자리로 되돌려 끊김 없이 beats 박 동안 반복합니다(loop "repeat" = RepeatEvents 로 층마다 이벤트 2개 + 반복 1개, "events" = 주기마다 이벤트). dir left · right. bob = 박마다 화면 높이 bob% 만큼 아래로 출렁(앞 층 기준, 뒤 층은 속도 비율만큼 작게, bobEvery 박마다, 층마다 bobLag 박씩 늦게). enter = 아래에서 올라옴(enterBeats, 뒤층부터 stagger 박씩 늦게 — 앞층이 마지막에 덮으며 올라와 거리감), exit = beats 박 뒤 아래로 내려가고 숨김. 층은 manifest(+set) 또는 tag(묶음 태그, 예 deco_waves). 입체 재료: waveband --preset depth(그라데이션·하이라이트·그림자, 뒤층은 --bg 배경색 쪽으로 haze; 그림 폭 2048px 이하 기본). 기본 배경이 켜져 있으면 경고(settings op 를 같은 batch 에). loop repeat 는 eventTag 대신 repeatTag(기본 wl, 같은 타일에 두 번 쓰면 바꿈).' + NB,
      params: { preset: null, ...D.waveLayers }, example: { preset: 'depth', tag: 'deco_waves', beats: 16, exit: true } },
  ];
}
