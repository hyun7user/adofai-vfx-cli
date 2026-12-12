// Decoration properties (AddDecoration / AddText / AddObject / AddParticle in decorations[]): which fields a
// decoration of each kind has, and checked "key=value" / "key+=n" edits on one or many decorations.
import { refdict } from './validate.ts';
import { coerce, parseOps, suggest } from './fields.ts';
import type { Spec, Op, Problem, Ctx } from './fields.ts';
import { templates } from './presets.ts';
import { EASES, TRACK_COLOR_TYPES, TRACK_STYLES } from './settings.ts';

const COLOR = new Set(refdict.colorFields);
const VEC2 = new Set(['position', 'pivotOffset', 'scale', 'parallax', 'parallaxOffset', 'tile', 'failHitboxOffset', 'failHitboxScale']);
const IMG = /\.(png|jpe?g|gif|bmp)$/i;
export const FONTS = ['Default', 'Arial', 'ComicSansMS', 'CourierNew', 'Georgia', 'Impact', 'TimesNewRoman'];

/** labels for the fields people ask about (others show their game name only) */
export const DECO_LABELS: Record<string, string> = {
  position: '위치(타일)', pivotOffset: '피벗', scale: '크기(%)', rotation: '회전(도)', depth: '깊이', opacity: '투명도(%)', color: '색',
  parallax: '시차(%)', parallaxOffset: '시차 오프셋', lockRotation: '회전 고정', lockScale: '크기 고정', visible: '보임', tag: '태그',
  relativeTo: '기준', floor: '붙은 타일', decorationImage: '이미지', decText: '글자', font: '글꼴', imageSmoothing: '부드럽게',
  blendMode: '혼합', maskingType: '마스킹', useMaskingDepth: '마스킹 깊이 사용', maskingFrontDepth: '마스킹 앞 깊이',
  maskingBackDepth: '마스킹 뒤 깊이', maskingTarget: '마스킹 대상', tile: '타일 반복', locked: '편집기 잠금', syncFloorDepth: '타일 깊이 맞춤',
  stickToFloor: '타일에 붙음', hitbox: '히트박스', objectType: '오브젝트 종류', planetColorType: '행성 색 종류', planetColor: '행성 색',
  planetTailColor: '꼬리 색', trackType: '트랙 종류', trackAngle: '트랙 각도', trackColorType: '트랙 색 종류', trackColor: '트랙 색',
  secondaryTrackColor: '트랙 보조 색', trackStyle: '트랙 스타일', trackOpacity: '트랙 투명도', trackIcon: '트랙 아이콘',
};

/** short names people type -> game field. `hidden` is the inverse of `visible`. */
export const DECO_ALIASES: Record<string, string> = { image: 'decorationImage', text: 'decText', pivot: 'pivotOffset', hidden: 'visible', img: 'decorationImage' };

// full value lists where the game's set is known; other enums use what real levels show (soft: --force passes)
const HARD_ENUMS: Record<string, string[]> = {
  relativeTo: ['Tile', 'Global', 'RedPlanet', 'BluePlanet', 'GreenPlanet', 'Camera', 'CameraAspect', 'LastPosition', 'Player'],
  maskingType: ['None', 'Mask', 'VisibleInsideMask', 'VisibleOutsideMask'],
  blendMode: ['None', 'Screen', 'LinearDodge', 'Overlay', 'SoftLight', 'Difference', 'Multiply'],
  hitbox: ['None', 'Kill', 'Event'],
  hitboxTriggerType: ['Once', 'PerTouch', 'Repeat'],
  hitboxDetectTarget: ['Planet', 'Decoration'],
  objectType: ['Floor', 'Planet'],
  planetColorType: ['DefaultRed', 'DefaultBlue', 'Gold', 'Overseer', 'Custom'],
  trackType: ['Normal', 'Midspin'],
  trackColorType: TRACK_COLOR_TYPES, trackStyle: TRACK_STYLES, ease: EASES,
};
const RANGES: Record<string, { min?: number; max?: number }> = {
  opacity: { min: 0, max: 100 }, trackOpacity: { min: 0, max: 100 }, hitboxRepeatInterval: { min: 0 }, maskingFrontDepth: {}, maskingBackDepth: {},
};

/** fields a decoration of this eventType can have (real levels + the starting template) */
export function decoFields(eventType: string): Set<string> {
  const E = refdict.events[eventType], s = new Set<string>();
  if (E) { for (const ks of E.keysets) for (const k of ks.keys) s.add(k); for (const k of Object.keys(E.fields)) s.add(k); }
  for (const k of Object.keys(templates()[eventType] || {})) s.add(k);
  s.delete('eventType');
  return s;
}

/** spec of one decoration field */
export function decoSpec(eventType: string, key: string, floors: number): Spec | null {
  const F = refdict.events[eventType]?.fields[key];
  const label = DECO_LABELS[key];
  if (key === 'floor') return { kind: 'int', min: 0, max: Math.max(0, floors - 1), label };
  if (key === 'decorationImage') return { kind: 'file', optional: true, ext: IMG, label };
  if (key === 'font') return { kind: 'enum', values: FONTS, soft: true, label };
  if (key === 'tag' || key === 'decText' || key === 'maskingTarget' || key === 'hitboxEventTag' || key === 'hitboxDecoTag') return { kind: 'str', label };
  if (COLOR.has(key)) return { kind: 'color', label };
  if (VEC2.has(key)) return { kind: 'vec2', scalar: key === 'scale' || key === 'parallax' || key === 'failHitboxScale', intElems: key === 'tile', label };
  const tplV = templates()[eventType]?.[key];
  if (HARD_ENUMS[key]) return { kind: 'enum', values: [...new Set([...HARD_ENUMS[key], ...(F?.values || []), ...(typeof tplV === 'string' ? [tplV] : [])])], label };
  if (!F) return null;
  const t = F.v19types.length ? F.v19types : F.types;
  if (t.includes('dict') || (t.includes('list') && F.elem.some((x) => x === 'list' || x === 'dict'))) return { kind: 'json', label };
  if (F.values?.length) return { kind: 'enum', values: F.values, soft: true, label };
  if (t.includes('bool')) return { kind: 'bool', label };
  if (t.includes('float')) return { kind: 'num', ...RANGES[key], label };
  if (t.includes('int')) return { kind: key === 'rotation' ? 'num' : 'int', ...RANGES[key], label };
  if (t.includes('list')) return { kind: 'vec2', label };
  return { kind: 'str', label };
}

export type DecoEdit = { obj: any; changes: { key: string; a: any; b: any }[] };
export type DecoResult = { edits: DecoEdit[]; problems: Problem[]; formatErrors: string[] };

/** Apply the same "key=value" list to each decoration object. Relative ops use each one's own value. */
export function applyDecoProps(objs: any[], pairs: string[], ctx: Ctx & { floors: number }): DecoResult {
  const { ops, bad } = parseOps(pairs);
  const problems: Problem[] = [], seen = new Set<string>();
  const once = (p: Problem) => { const k = p.message; if (!seen.has(k)) { seen.add(k); problems.push(p); } };
  const edits = objs.map((o0) => {
    const o = structuredClone(o0), et = o.eventType, known = decoFields(et), tpl = templates()[et] || {};
    for (const op0 of ops) {
      let key = DECO_ALIASES[op0.key] ?? op0.key;
      const op: Op = { ...op0, key };
      if (op0.key === 'hidden' && op.op === '=') {
        const s = op.raw.trim().toLowerCase();
        op.raw = ['true', '1', 'yes', 'on', 'y'].includes(s) ? 'false' : ['false', '0', 'no', 'off', 'n'].includes(s) ? 'true' : op.raw;
      }
      if (key === 'eventType') { once({ key, message: 'eventType은 바꿀 수 없습니다', hint: '지우고(vfx deco rm) 새로 넣으세요(vfx deco add).', hard: true }); continue; }
      if (key === 'decorationImage' && !known.has(key)) { once({ key, message: `${et}에는 이미지가 없습니다`, hint: '이미지가 있는 장식(AddDecoration, AddParticle)에만 씁니다.', hard: true }); continue; }
      if ((key === 'decText' || key === 'font') && !known.has(key)) { once({ key, message: `${key}는 글자 장식(AddText)에만 있습니다`, hard: true }); continue; }
      if (!known.has(key)) {
        const g = suggest(key, [...known, ...Object.keys(DECO_ALIASES)]);
        once({ key, message: `${et}에 없는 필드: ${key}`, hint: `${g ? `${g}? ` : ''}필드 목록: vfx deco show <레벨> <id>. 일부러 넣는 것이면 --force.`, hard: false });
        if (op.op === 'del') { delete o[key]; continue; }
        if (op.op !== '=') { once({ key, message: `${key}: 모르는 필드에는 ${op.op} 를 쓸 수 없습니다`, hard: true }); continue; }
        let v: any = op.raw; try { v = JSON.parse(op.raw); } catch { /* text */ }
        o[key] = v;
        continue;
      }
      if (op.op === 'del') {
        if (key === 'floor') { once({ key, message: 'floor는 지울 수 없습니다', hard: true }); continue; }
        delete o[key];
        continue;
      }
      const spec = decoSpec(et, key, ctx.floors);
      if (!spec) { once({ key, message: `${key}: 값의 종류를 모릅니다`, hard: true }); continue; }
      const base = key in o ? o[key] : tpl[key];
      const r = coerce(key, spec, op, base, ctx);
      for (const p of r.problems) once(p);
      if (r.value !== undefined) o[key] = r.value;
    }
    const changes: { key: string; a: any; b: any }[] = [];
    for (const k of new Set([...Object.keys(o0), ...Object.keys(o)])) if (JSON.stringify(o0[k]) !== JSON.stringify(o[k])) changes.push({ key: k, a: o0[k], b: o[k] });
    return { obj: o, changes };
  });
  return { edits, problems, formatErrors: bad };
}
