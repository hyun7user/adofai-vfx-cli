// Level settings: what each settings key is (kind, allowed values, range), checked edits, and what a change
// does to timing. Unknown keys (mods' own, newer game versions) are kept as they are; the editor only writes
// the keys it is asked to change (AdofaiDoc.serialize patches the settings object key by key).
import { refdict } from './validate.ts';
import { coerce, parseOps, suggest } from './fields.ts';
import type { Spec, Op, Problem, Ctx } from './fields.ts';
import { floorTimes } from './timing.ts';

// values the game accepts. Lists from refdict (what real levels use) are merged in, so nothing seen in a real
// level is ever refused.
const observed = (field: string) => {
  const s = new Set<string>();
  for (const E of Object.values(refdict.events)) for (const v of E.fields[field]?.values || []) s.add(v);
  return [...s];
};
const merge = (a: string[], field?: string) => [...new Set([...a, ...(field ? observed(field) : [])])];

export const EASES = ['Linear', 'InSine', 'OutSine', 'InOutSine', 'InQuad', 'OutQuad', 'InOutQuad', 'InCubic', 'OutCubic', 'InOutCubic',
  'InQuart', 'OutQuart', 'InOutQuart', 'InQuint', 'OutQuint', 'InOutQuint', 'InExpo', 'OutExpo', 'InOutExpo', 'InCirc', 'OutCirc', 'InOutCirc',
  'InElastic', 'OutElastic', 'InOutElastic', 'InBack', 'OutBack', 'InOutBack', 'InBounce', 'OutBounce', 'InOutBounce', 'Flash', 'InFlash', 'OutFlash', 'InOutFlash'];
export const HITSOUNDS = merge(['Hat', 'Kick', 'Shaker', 'Sizzle', 'Chuck', 'ShakerLoud', 'None', 'Hammer', 'KickChroma', 'SnareAcoustic2', 'Sidestick', 'Stick',
  'ReverbClack', 'Squareshot', 'PowerDown', 'PowerUp', 'KickHouse', 'KickRupture', 'HatHouse', 'SnareHouse', 'SnareVapor', 'ClapHit', 'ClapHitEcho',
  'ReverbClap', 'FireTile', 'IceTile', 'VehiclePositive', 'VehicleNegative'], 'hitsound');
export const TRACK_COLOR_TYPES = merge(['Single', 'Stripes', 'Glow', 'Blink', 'Switch', 'Rainbow', 'Volume'], 'trackColorType');
export const TRACK_STYLES = merge(['Standard', 'Neon', 'NeonLight', 'Basic', 'Minimal', 'Gems'], 'trackStyle');
const TRACK_ANIMS = merge(['None', 'Assemble', 'Assemble_Far', 'Extend', 'Grow', 'Grow_Spin', 'Fade', 'Drop', 'Rise'], 'trackAnimation');
const TRACK_DISAPPEAR = merge(['None', 'Scatter', 'Scatter_Far', 'Retract', 'Shrink', 'Shrink_Spin', 'Fade'], 'trackDisappearAnimation');
const IMG = /\.(png|jpe?g|gif|bmp)$/i, SONG = /\.(ogg|mp3|wav|aiff?)$/i, VIDEO = /\.(mp4|webm|mov|avi|ogv)$/i;

type SSpec = Spec & { group: string; timing?: string };
const S = (group: string, label: string, spec: Spec, timing?: string): SSpec => ({ ...spec, group, label, timing });

export const GROUPS: [string, string][] = [
  ['song', '곡'], ['info', '레벨 정보'], ['track', '트랙'], ['bg', '배경'], ['camera', '카메라'], ['planet', '행성'], ['text', '글자'], ['legacy', '호환'],
];

export const SETTINGS: Record<string, SSpec> = {
  version: S('info', '파일 버전', { kind: 'int', min: 1 }),
  artist: S('info', '작곡가', { kind: 'str' }),
  specialArtistType: S('info', '작곡가 허가 종류', { kind: 'enum', values: ['None', 'AuthorIsArtist', 'PublicLicense'] }),
  artistPermission: S('info', '허가 증빙 이미지', { kind: 'file', optional: true, ext: IMG }),
  song: S('info', '곡 제목', { kind: 'str' }),
  author: S('info', '제작자', { kind: 'str' }),
  separateCountdownTime: S('song', '카운트다운 따로', { kind: 'bool' }),
  previewImage: S('info', '미리보기 이미지', { kind: 'file', optional: true, ext: IMG }),
  previewIcon: S('info', '미리보기 아이콘', { kind: 'file', optional: true, ext: IMG }),
  previewIconColor: S('info', '아이콘 색', { kind: 'color' }),
  previewSongStart: S('info', '미리듣기 시작(초)', { kind: 'num', min: 0 }),
  previewSongDuration: S('info', '미리듣기 길이(초)', { kind: 'num', min: 0 }),
  seizureWarning: S('info', '광과민 경고', { kind: 'bool' }),
  levelDesc: S('info', '설명', { kind: 'str' }),
  levelTags: S('info', '태그', { kind: 'str' }),
  artistLinks: S('info', '작곡가 링크', { kind: 'str' }),
  speedTrialAim: S('info', '스피드 트라이얼 목표', { kind: 'num', min: 0 }),
  difficulty: S('info', '난이도', { kind: 'int', min: 1, max: 10 }),
  requiredMods: S('info', '필요한 모드', { kind: 'list' }),
  songFilename: S('song', '곡 파일', { kind: 'file', optional: false, ext: SONG }, '곡 파일이 바뀌면 박자 맞춤(offset·BPM)을 다시 확인해야 합니다.'),
  bpm: S('song', 'BPM', { kind: 'num', min: 0, minEx: true, max: 100000 }, 'bpm'),
  volume: S('song', '곡 볼륨', { kind: 'int', min: 0, max: 100 }),
  offset: S('song', '오프셋(ms)', { kind: 'num', min: -100000, max: 100000 }, 'offset'),
  pitch: S('song', '피치(%)', { kind: 'num', min: 1, max: 1000 }, 'pitch'),
  hitsound: S('song', '히트음', { kind: 'sound', values: HITSOUNDS }),
  hitsoundVolume: S('song', '히트음 볼륨', { kind: 'int', min: 0, max: 100 }),
  countdownTicks: S('song', '카운트다운 박', { kind: 'int', min: 0, max: 64 }),
  songURL: S('song', '곡 URL', { kind: 'str' }),
  tileShape: S('track', '타일 모양', { kind: 'enum', values: ['Long', 'Short'] }),
  trackColorType: S('track', '트랙 색 종류', { kind: 'enum', values: TRACK_COLOR_TYPES }),
  trackColor: S('track', '트랙 색', { kind: 'color' }),
  secondaryTrackColor: S('track', '트랙 보조 색', { kind: 'color' }),
  trackColorAnimDuration: S('track', '색 애니 길이(초)', { kind: 'num', min: 0 }),
  trackColorPulse: S('track', '색 펄스', { kind: 'enum', values: merge(['None', 'Forward', 'Backward'], 'trackColorPulse') }),
  trackPulseLength: S('track', '펄스 길이(타일)', { kind: 'int', min: 1 }),
  trackStyle: S('track', '트랙 스타일', { kind: 'enum', values: TRACK_STYLES }),
  trackTexture: S('track', '트랙 텍스처', { kind: 'file', optional: true, ext: IMG }),
  trackTextureScale: S('track', '텍스처 배율', { kind: 'num', min: 0, minEx: true }),
  trackGlowIntensity: S('track', '빛 세기(%)', { kind: 'num', min: 0 }),
  trackAnimation: S('track', '나타나기 애니', { kind: 'enum', values: TRACK_ANIMS }),
  beatsAhead: S('track', '미리 보이는 박', { kind: 'num', min: 0 }),
  trackDisappearAnimation: S('track', '사라지기 애니', { kind: 'enum', values: TRACK_DISAPPEAR }),
  beatsBehind: S('track', '사라지기 전 박', { kind: 'num', min: 0 }),
  backgroundColor: S('bg', '배경색', { kind: 'color' }),
  showDefaultBGIfNoImage: S('bg', '이미지 없으면 기본 배경', { kind: 'bool' }),
  showDefaultBGTile: S('bg', '기본 배경 타일', { kind: 'bool' }),
  defaultBGTileColor: S('bg', '기본 배경 타일 색', { kind: 'color' }),
  defaultBGShapeType: S('bg', '기본 배경 도형', { kind: 'enum', values: merge(['Default', 'SingleColor', 'Disabled'], 'defaultBGShapeType') }),
  defaultBGShapeColor: S('bg', '기본 배경 도형 색', { kind: 'color' }),
  bgImage: S('bg', '배경 이미지', { kind: 'file', optional: true, ext: IMG }),
  bgImageColor: S('bg', '배경 이미지 색', { kind: 'color' }),
  parallax: S('bg', '배경 시차(%)', { kind: 'vec2', scalar: true }),
  bgDisplayMode: S('bg', '배경 표시 방식', { kind: 'enum', values: merge(['FitToScreen', 'Unscaled', 'Tiled'], 'bgDisplayMode') }),
  imageSmoothing: S('bg', '이미지 부드럽게', { kind: 'bool' }),
  lockRot: S('bg', '배경 회전 고정', { kind: 'bool' }),
  loopBG: S('bg', '배경 반복', { kind: 'bool' }),
  scalingRatio: S('bg', '배경 크기(%)', { kind: 'num', min: 0, minEx: true }),
  relativeTo: S('camera', '카메라 기준', { kind: 'enum', values: ['Player', 'Tile', 'Global', 'LastPosition', 'LastPositionNoRotation'] }),
  position: S('camera', '카메라 위치(타일)', { kind: 'vec2' }),
  rotation: S('camera', '카메라 회전(도)', { kind: 'num' }),
  zoom: S('camera', '카메라 줌(%)', { kind: 'num', min: 0, minEx: true }),
  pulseOnFloor: S('camera', '타일마다 카메라 펄스', { kind: 'bool' }),
  bgVideo: S('bg', '배경 영상', { kind: 'file', optional: true, ext: VIDEO }),
  loopVideo: S('bg', '영상 반복', { kind: 'bool' }),
  vidOffset: S('bg', '영상 오프셋(ms)', { kind: 'num' }),
  floorIconOutlines: S('track', '타일 아이콘 외곽선', { kind: 'bool' }),
  stickToFloors: S('track', '장식이 타일에 붙음', { kind: 'bool' }),
  planetEase: S('planet', '행성 이징', { kind: 'enum', values: merge(EASES, 'planetEase') }),
  planetEaseParts: S('planet', '이징 나눔', { kind: 'int', min: 1 }),
  planetEasePartBehavior: S('planet', '나눔 방식', { kind: 'enum', values: ['Mirror', 'Repeat'] }),
  defaultTextColor: S('text', '기본 글자색', { kind: 'color' }),
  defaultTextShadowColor: S('text', '기본 글자 그림자색', { kind: 'color' }),
  congratsText: S('text', '클리어 문구', { kind: 'str' }),
  perfectText: S('text', '완벽 문구', { kind: 'str' }),
  legacyFlash: S('legacy', '옛 플래시', { kind: 'bool' }),
  legacyCamRelativeTo: S('legacy', '옛 카메라 기준', { kind: 'bool' }),
  legacySpriteTiles: S('legacy', '옛 타일 그림', { kind: 'bool' }),
  legacyTween: S('legacy', '옛 트윈', { kind: 'bool' }),
  disableV15Features: S('legacy', 'v15 기능 끄기', { kind: 'bool' }),
};

/** keys a person may type for convenience -> game key */
export const SETTING_ALIASES: Record<string, string> = { song_file: 'songFilename', songfile: 'songFilename', bg: 'backgroundColor', bgColor: 'backgroundColor', camZoom: 'zoom' };

export type SettingChange = { key: string; a: any; b: any; label: string };
export type SettingsResult = { next: any; changes: SettingChange[]; problems: Problem[]; notes: string[]; formatErrors: string[] };

/** Apply "key=value" / "key+=n" / "-key" to a copy of `settings`. Nothing is written here. */
export function applySettings(settings: any, pairs: string[], ctx: Ctx & { force?: boolean }): SettingsResult {
  const { ops, bad } = parseOps(pairs);
  const next = structuredClone(settings), problems: Problem[] = [], notes: string[] = [];
  const keys = new Set([...Object.keys(SETTINGS), ...Object.keys(settings)]);
  for (const op0 of ops) {
    const op: Op = { ...op0, key: SETTING_ALIASES[op0.key] ?? op0.key };
    const k = op.key, spec = SETTINGS[k];
    if (op.op === 'del') {
      if (!(k in next)) { problems.push({ key: k, message: `-${k}: 설정에 없는 키입니다`, hint: suggest(k, keys) ? `${suggest(k, keys)}?` : undefined, hard: true }); continue; }
      if (spec) problems.push({ key: k, message: `-${k}: 게임이 쓰는(v19) 설정 키는 지우지 않습니다`, hint: '값을 바꾸세요. 그래도 지우려면 --force.', hard: false });
      delete next[k];
      continue;
    }
    if (k === 'version') { problems.push({ key: k, message: 'version은 파일 형식 번호라 바꾸지 않습니다', hint: '게임이 저장할 때 정합니다. 그래도 바꾸려면 --force.', hard: false }); }
    if (!spec) {
      if (!(k in settings)) {
        const g = suggest(k, keys);
        problems.push({ key: k, message: `${k}: 알 수 없는 설정 키입니다`, hint: `${g ? `${g}? ` : ''}키 목록: vfx settings <레벨>. 일부러 넣는 것이면 --force.`, hard: false });
      }
      // a key we know nothing about: keep its JSON type when we can
      let v: any = op.raw;
      try { v = JSON.parse(op.raw); } catch { /* text */ }
      if (op.op !== '=') { problems.push({ key: k, message: `${k}: 모르는 키에는 ${op.op} 를 쓸 수 없습니다`, hard: true }); continue; }
      if (typeof settings[k] === 'string') v = op.raw;
      next[k] = v;
      continue;
    }
    const r = coerce(k, spec, op, next[k], ctx);
    problems.push(...r.problems);
    if (r.value !== undefined) next[k] = r.value;
  }
  const changes: SettingChange[] = [];
  for (const k of new Set([...Object.keys(settings), ...Object.keys(next)])) {
    if (JSON.stringify(settings[k]) !== JSON.stringify(next[k])) changes.push({ key: k, a: settings[k], b: next[k], label: SETTINGS[k]?.label ?? '' });
  }
  for (const c of changes) { const t = SETTINGS[c.key]?.timing; if (t && !['bpm', 'offset', 'pitch'].includes(t)) notes.push(t); }
  return { next, changes, problems, notes, formatErrors: bad };
}

export type TimingImpact = { key: string; message: string };
const fmtS = (s: number) => { const neg = s < 0; s = Math.abs(s); const m = Math.floor(s / 60), r = s - m * 60; return (neg ? '-' : '') + m + ':' + (r < 10 ? '0' : '') + r.toFixed(2); };

/** What a bpm / offset / pitch change does to the time of tiles and events (plain-language lines). */
export function timingImpact(angleData: number[], actions: { obj: any }[], a: any, b: any): TimingImpact[] {
  const out: TimingImpact[] = [];
  const nActs = actions.length;
  const fa = floorTimes(angleData, a, actions), fb = floorTimes(angleData, b, actions);
  const endA = fa.t[fa.n - 1], endB = fb.t[fb.n - 1];
  if (Number(a.bpm) !== Number(b.bpm)) {
    out.push({ key: 'bpm', message: `기본 BPM ${a.bpm} → ${b.bpm}: 모든 타일과 이벤트 ${nActs}개의 곡 시간이 바뀜 (레벨 끝 ${fmtS(endA)} → ${fmtS(endB)}). 이벤트는 타일·각도에 붙어 있어 타일 기준 위치는 그대로지만 음악과 어긋나고, 이 도구의 박 번호(기본 BPM 기준)도 다시 매겨짐. 장식 이동·필터 등의 duration(박)도 실제 길이가 달라짐.` });
  }
  if (Number(a.offset || 0) !== Number(b.offset || 0)) {
    const d = Number(b.offset || 0) - Number(a.offset || 0);
    out.push({ key: 'offset', message: `오프셋 ${a.offset ?? 0} → ${b.offset ?? 0} ms: 모든 타일과 이벤트 ${nActs}개의 곡 시간이 ${Math.abs(d)} ms ${d > 0 ? '늦어짐' : '빨라짐'} (타일 1 = ${fmtS(fa.t[1] ?? 0)} → ${fmtS(fb.t[1] ?? 0)}). 박 번호(박 0 = 타일 1)는 그대로, 곡과의 맞춤만 바뀜.` });
  }
  if (Number(a.pitch ?? 100) !== Number(b.pitch ?? 100)) {
    const k = Number(b.pitch ?? 100) / Number(a.pitch ?? 100);
    out.push({ key: 'pitch', message: `피치 ${a.pitch ?? 100} → ${b.pitch ?? 100}%: 곡과 레벨 전체가 ×${Math.round(k * 1000) / 1000} 빠르기로 재생됨 (실제 시간 ÷${Math.round(k * 1000) / 1000}, 레벨 끝 실제 ${fmtS(endA / (Number(a.pitch ?? 100) / 100))} → ${fmtS(endA / (Number(b.pitch ?? 100) / 100))}). 모든 이벤트의 실제 시각이 바뀌지만 곡 안의 박·타일 위치는 그대로.` });
  }
  return out;
}

/** settings grouped for display: [group label, [key, label, value][]], unknown keys last */
export function settingsGroups(settings: any): [string, [string, string, any][]][] {
  const out: [string, [string, string, any][]][] = [];
  for (const [g, name] of GROUPS) {
    const rows = Object.keys(SETTINGS).filter((k) => SETTINGS[k].group === g && k in settings).map((k) => [k, SETTINGS[k].label || '', settings[k]] as [string, string, any]);
    if (rows.length) out.push([name, rows]);
  }
  const other = Object.keys(settings).filter((k) => !SETTINGS[k]).map((k) => [k, '', settings[k]] as [string, string, any]);
  if (other.length) out.push(['그 밖의 키 (그대로 보존)', other]);
  return out;
}

export function settingSpecs() { return SETTINGS; }
