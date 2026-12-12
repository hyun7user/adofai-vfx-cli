// A small made-up level for tests/state.test.ts: 16 straight tiles at 120 BPM (one beat per tile, beat b = floor b + 1),
// a Grayscale filter switched on and off, a Flash, Bloom, a Tile-relative camera move with zoom, decorations hidden and
// shown again, a background colour and a track recolour.
export function stateLevel() {
  const ev = (floor: number, eventType: string, o: Record<string, any> = {}) => ({ floor, eventType, ...o });
  return {
    angleData: Array(16).fill(0),
    settings: { version: 15, bpm: 120, offset: 0, pitch: 100, zoom: 100, position: [0, 0], rotation: 0, relativeTo: 'Player', backgroundColor: '000000', trackColor: 'debb7b', songFilename: '' },
    actions: [
      ev(2, 'SetFilter', { filter: 'Grayscale', enabled: true, intensity: 100, duration: 0, disableOthers: false, angleOffset: 0 }),
      ev(2, 'Bloom', { enabled: true, threshold: 50, intensity: 100, color: 'ffffffff', duration: 0, angleOffset: 0 }),
      ev(3, 'Flash', { duration: 2, plane: 'Foreground', startColor: 'ffffff', startOpacity: 100, endColor: 'ffffff', endOpacity: 0, angleOffset: 0, ease: 'Linear' }),
      ev(4, 'MoveCamera', { duration: 2, relativeTo: 'Tile', position: [2, 0], rotation: 0, zoom: 200, angleOffset: 0, ease: 'Linear' }),
      ev(5, 'MoveDecorations', { duration: 0, tag: 'a', visible: false, angleOffset: 0 }),
      ev(5, 'CustomBackground', { color: 'ff0000', bgImage: '', angleOffset: 0 }),
      ev(6, 'SetFilter', { filter: 'Grayscale', enabled: false, intensity: 100, duration: 0, disableOthers: false, angleOffset: 0 }),
      ev(6, 'RecolorTrack', { startTile: [0, 'Start'], endTile: [0, 'End'], trackColorType: 'Single', trackColor: '00ff00', duration: 0, angleOffset: 0 }),
      ev(7, 'MoveDecorations', { duration: 2, tag: 'a', visible: true, positionOffset: [2, 0], opacity: 50, angleOffset: 0, ease: 'Linear' }),
      ev(9, 'MoveCamera', { duration: 0, relativeTo: 'Player', position: [0, 0], angleOffset: 0 }),
    ],
    decorations: [
      { floor: 0, eventType: 'AddDecoration', decorationImage: '', position: [0, 0], relativeTo: 'Global', scale: [100, 100], rotation: 0, opacity: 100, tag: 'a', depth: -1 },
      { floor: 0, eventType: 'AddText', decText: 'hi', position: [1, 1], relativeTo: 'Camera', scale: [100, 100], rotation: 0, opacity: 100, tag: 'b', depth: -1 },
    ],
  };
}
export const stateLevelText = () => JSON.stringify(stateLevel(), null, 1);
