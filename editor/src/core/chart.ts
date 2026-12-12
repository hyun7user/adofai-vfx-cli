// Straight chart (angleData) and a version-19 settings block — port of gen/vfxgen/chart.py.
// The template has the 78 keys, in order, that the game writes in version-19 files.

export const V19_SETTINGS: [string, any][] = [
  ['version', 19], ['artist', ''], ['specialArtistType', 'None'], ['artistPermission', ''],
  ['song', ''], ['author', 'AI test'], ['separateCountdownTime', true], ['previewImage', ''],
  ['previewIcon', ''], ['previewIconColor', '003f52'], ['previewSongStart', 0], ['previewSongDuration', 10],
  ['seizureWarning', false], ['levelDesc', ''], ['levelTags', ''], ['artistLinks', ''],
  ['speedTrialAim', 0], ['difficulty', 1], ['requiredMods', []], ['songFilename', 'song.wav'],
  ['bpm', 128], ['volume', 100], ['offset', 0], ['pitch', 100], ['hitsound', 'Kick'],
  ['hitsoundVolume', 100], ['countdownTicks', 4], ['tileShape', 'Long'], ['trackColorType', 'Single'],
  ['trackColor', 'debb7b'], ['secondaryTrackColor', 'ffffff'], ['trackColorAnimDuration', 2],
  ['trackColorPulse', 'None'], ['trackPulseLength', 10], ['trackStyle', 'Standard'], ['trackTexture', ''],
  ['trackTextureScale', 1], ['trackGlowIntensity', 0], ['trackAnimation', 'None'], ['beatsAhead', 3],
  ['trackDisappearAnimation', 'None'], ['beatsBehind', 0], ['backgroundColor', '000000'],
  ['showDefaultBGIfNoImage', true], ['showDefaultBGTile', false], ['defaultBGTileColor', '101121'],
  ['defaultBGShapeType', 'Disabled'], ['defaultBGShapeColor', 'ffffff'], ['bgImage', ''],
  ['bgImageColor', 'ffffff'], ['parallax', [100, 100]], ['bgDisplayMode', 'FitToScreen'],
  ['imageSmoothing', true], ['lockRot', false], ['loopBG', false], ['scalingRatio', 100],
  ['relativeTo', 'Player'], ['position', [0, 0]], ['rotation', 0], ['zoom', 300], ['pulseOnFloor', false],
  ['bgVideo', ''], ['loopVideo', false], ['vidOffset', 0], ['floorIconOutlines', false],
  ['stickToFloors', true], ['planetEase', 'Linear'], ['planetEaseParts', 1],
  ['planetEasePartBehavior', 'Mirror'], ['defaultTextColor', 'ffffff'],
  ['defaultTextShadowColor', '00000050'], ['congratsText', ''], ['perfectText', ''],
  ['legacyFlash', false], ['legacyCamRelativeTo', false], ['legacySpriteTiles', false],
  ['legacyTween', false], ['disableV15Features', false],
];

export function angleData(floors: number, angle = 0): number[] {
  return new Array(Math.trunc(floors)).fill(angle);
}

export function settings(meta: any, palette?: Record<string, string>): Record<string, any> {
  const s: Record<string, any> = {};
  for (const [k, v] of V19_SETTINGS) s[k] = structuredClone(v);
  const over = meta.settings || {};
  const unknown = Object.keys(over).filter((k) => !(k in s));
  if (unknown.length) throw new Error(`meta.settings keys not in the version-19 settings list: ${unknown}`);
  for (const [k, v0] of Object.entries(over)) {
    let v: any = v0;
    if (palette && typeof v === 'string' && v in palette) v = palette[v];
    s[k] = v;
  }
  s.bpm = meta.bpm ?? s.bpm;
  s.offset = Math.round(meta.offsetMs ?? s.offset);
  if (meta.song?.file) s.songFilename = meta.song.file;
  if (!s.author) s.author = 'AI test';
  return s;
}

export function buildLevel(meta: any, actions: any[], decorations: any[], palette?: Record<string, string>) {
  return { angleData: angleData(meta.floors ?? 24), settings: settings(meta, palette), actions, decorations };
}
