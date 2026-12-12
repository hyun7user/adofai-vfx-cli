// How events are grouped and named on screen and in the command-line tool: lane (kind) per
// eventType, a colour per lane, and a one-line summary of an event's important fields.
import { isPacl2, pacl2Summary } from './pacl2.ts';

export const LANES: [string, string, string][] = [
  ['camera', '카메라', '#5ac8ff'], ['filter', '필터', '#c77dff'], ['flash', '플래시', '#e9e9ee'],
  ['bloom', '블룸', '#ffd400'], ['deco', '장식', '#c6f03c'], ['track', '트랙', '#ff8a3d'],
  ['bg', '배경', '#ff5c86'], ['other', '기타', '#9aa0aa'],
];
const LANE_OF: Record<string, string> = {
  MoveCamera: 'camera', ShakeScreen: 'camera', ScreenTile: 'camera', ScreenScroll: 'camera',
  SetFilter: 'filter', SetFilterAdvanced: 'filter', HallOfMirrors: 'filter', SetFrameRate: 'filter',
  Flash: 'flash', Bloom: 'bloom',
  MoveDecorations: 'deco', SetText: 'deco', SetObject: 'deco', SetParticle: 'deco', EmitParticle: 'deco', SetDefaultText: 'deco',
  RecolorTrack: 'track', MoveTrack: 'track', AnimateTrack: 'track', ColorTrack: 'track', PositionTrack: 'track',
  ScalePlanets: 'track', ScaleRadius: 'track', ScaleMargin: 'track',
  CustomBackground: 'bg',
};
export const laneOf = (et: string) => LANE_OF[et] || 'other';
const LANE_COLOR = Object.fromEntries(LANES.map(([k, , c]) => [k, c]));

const pct = (v: any) => (v == null ? '?' : Math.round(Number(v)) + '%');
const short = (f: any) => String(f ?? '').replace(/^CameraFilterPack_/, '');
const r1 = (v: any) => (typeof v === 'number' ? Math.round(v * 100) / 100 : v);

/** One-line summary drawn on the bar. */
export function summary(a: any): string {
  switch (a.eventType) {
    case 'MoveCamera': {
      const p: string[] = [];
      if (a.zoom != null) p.push('zoom ' + r1(a.zoom));
      if (a.rotation != null) p.push('rot ' + r1(a.rotation));
      if (Array.isArray(a.position)) p.push('pos ' + a.position.map((x: any) => (x == null ? '-' : r1(x))).join(','));
      if (a.relativeTo) p.push(a.relativeTo);
      return 'Camera ' + p.join(' · ');
    }
    case 'SetFilter': return `Filter ${a.enabled === false ? 'OFF' : 'ON'} : ${a.filter}${a.enabled !== false && a.intensity != null ? ' ' + a.intensity : ''}`;
    case 'SetFilterAdvanced': return `Filter ${a.enabled === false ? 'OFF' : 'ON'} : ${short(a.filter)}`;
    case 'Flash': return `Flash : ${pct(a.startOpacity)} → ${pct(a.endOpacity)}`;
    case 'Bloom': return a.enabled === false ? 'Bloom OFF' : `Bloom ON : ${a.intensity}`;
    case 'MoveDecorations': {
      const p: string[] = [];
      if (a.visible === true) p.push('show'); else if (a.visible === false) p.push('hide');
      if (a.decorationImage) p.push('img ' + a.decorationImage);
      if (Array.isArray(a.scale)) p.push('scale');
      if (a.rotationOffset != null) p.push('rot ' + r1(a.rotationOffset));
      if (Array.isArray(a.positionOffset)) p.push('pos');
      if (a.opacity != null) p.push('opa ' + a.opacity);
      if (a.color) p.push('color');
      return `${a.tag} : ${p.join(' ') || 'move'}`;
    }
    case 'CustomBackground': return 'BG #' + (a.color || '');
    case 'ShakeScreen': return `Shake ${a.strength ?? ''}`;
    case 'RecolorTrack': return `Track color #${a.trackColor ?? ''} ${a.trackStyle ?? ''}`;
    case 'MoveTrack': return 'MoveTrack' + (Array.isArray(a.scale) ? ' scale' : '') + (a.opacity != null ? ' opa' : '');
    case 'SetFrameRate': return `FPS ${a.enabled === false ? 'OFF' : a.frameRate}`;
    case 'HallOfMirrors': return `HallOfMirrors ${a.enabled === false ? 'OFF' : 'ON'}`;
    case 'RepeatEvents': return `Repeat ${a.tag} ×${a.repetitions}`;
    case 'SetSpeed': return a.speedType === 'Multiplier' ? `Speed ×${a.bpmMultiplier}` : `BPM ${a.beatsPerMinute}`;
    case 'EditorComment': return '// ' + String(a.comment ?? '').slice(0, 40);
    default: return typeof a.eventType === 'string' && isPacl2(a.eventType) ? pacl2Summary(a) : a.eventType;
  }
}

export const laneColor = (lane: string) => LANE_COLOR[lane];
