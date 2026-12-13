// Decoration image generator tool:
//   vfx_deco_gen  `vfx deco_gen shape|set|path|curves|palette|list`: code-drawn transparent PNGs (no outside assets) saved in
//                 <level folder>/deco/ with manifest.json (release check counts them as deco-gen images); add=true puts them
//                 in the level as decorations through one vfx batch (validation, _vfxedit_backup/, one history entry).
// Runs `vfx … --json` through the shared text queue (lib/vfx-runner.mjs), like the other vfx_* tools.
import path from 'node:path';
import { LEVEL, DRY } from '../lib/common.mjs';
import { runVfx } from '../lib/vfx-runner.mjs';

const ACTIONS = ['shape', 'set', 'path', 'curves', 'split', 'waveband', 'palette', 'list'];
const SHAPES = ['heart', 'star', 'circle', 'ring', 'diamond', 'sparkle', 'sunburst', 'line', 'stripes', 'grid', 'vignette', 'frame', 'glow', 'particles'];
const SPLIT_MODES = ['radial', 'stripes-h', 'stripes-v', 'diagonal', 'slash', 'shards'];   // = cli/decoflat.ts SPLIT_MODES
const PRESETS = ['ribbon', 'spiral', 'heart-curve', 'heart-curve-fill', 'wave-dash', 'arc-brush', 'zigzag'];
const bad = (msg) => ({ content: [{ type: 'text', text: `오류: ${msg}` }], isError: true });
/** option value -> argv: true → --k, false → --no-k, array → a,b,c, object → JSON */
function optArgs(k, v) {
  if (v === undefined || v === null || v === '') return [];
  if (v === true) return [`--${k}`];
  if (v === false) return [`--no-${k}`];
  if (Array.isArray(v)) return [`--${k}`, v.join(',')];
  if (typeof v === 'object') return [`--${k}`, JSON.stringify(v)];
  return [`--${k}`, String(v)];
}

export const tools = {
  vfx_deco_gen: {
    description: '장식 그림(투명 PNG)을 코드로 그려 <레벨 폴더>/deco/에 넣는다(남의 이미지 안 씀). action shape·set·path·curves·split·waveband·palette·list; base 색 하나에서 팔레트. 같은 이름은 거부(overwrite). add=true면 권장 size로 장식까지(vfx_batch 1회). dry_run 먼저. 옵션: vfx_help topic="deco".',
    props: {
      level: LEVEL,
      action: { type: 'string', enum: ACTIONS },
      shape: { type: 'string', enum: SHAPES, description: 'shape: 도형' },
      base: { type: 'string', description: '기준 색 hex (팔레트가 여기서)' },
      color: { type: 'string', description: '색 hex · "base:light" · 팔레트 역할' },
      size: { type: ['number', 'string'], description: 'shape: px · path: 캔버스 "512x512"' },
      d: { type: 'string', description: 'path: SVG path' },
      preset: { type: 'string', enum: PRESETS, description: 'path: 곡선 프리셋' },
      spec: { type: 'string', description: 'path: PathDoc JSON 경로' },
      frames: { type: 'integer', description: 'path: 그려지는 프레임 수 2~120' },
      mode: { type: 'string', enum: SPLIT_MODES, description: 'split: 나누는 방식 (기본 radial; slash = "/" 사선 띠)' },
      count: { type: 'integer', description: 'split: 조각 수 / particles: 점 수' },
      layers: { type: 'integer', description: 'waveband: 층 수 1~12' },
      beats: { type: 'number', description: 'frames: 전체 박 수 (기본 2)' },
      beat: { type: 'number', description: 'frames + add: 보이기 시작할 박' },
      name: { type: 'string', description: '파일 이름' },
      prefix: { type: 'string', description: '파일 이름 앞말' },
      out: { type: 'string', description: '레벨 폴더 안 하위 폴더 (기본 deco)' },
      overwrite: { type: 'boolean', description: '같은 이름을 다시 그림' },
      add: { type: 'boolean', description: '장식으로 바로 추가' },
      tag: { type: 'string', description: 'add: 장식 태그' },
      deco: { type: 'object', description: 'add: 모든 장식에 덮어쓸 필드' },
      options: { type: 'object', description: '그 밖의 그리기 옵션 (CLI 이름; true → --키, false → --no-키). 목록: vfx_help topic="deco"' },
      dry_run: DRY,
    },
    required: ['action'],
    async call(a) {
      const act = String(a?.action ?? '');
      if (!ACTIONS.includes(act)) return bad(`action 은 ${ACTIONS.join(' | ')} 중 하나입니다 (${act || '없음'})`);
      const argv = ['deco_gen', act];
      if (act !== 'palette') { if (!a.level) return bad('level(레벨 .adofai 파일 경로)이 필요합니다'); argv.push(path.resolve(String(a.level))); }
      if (act === 'shape') { if (!a.shape) return bad(`shape 이 필요합니다: ${SHAPES.join(' ')}`); argv.push(String(a.shape)); }
      for (const k of ['base', 'color', 'size', 'd', 'preset', 'frames', 'mode', 'count', 'layers', 'beats', 'beat', 'name', 'prefix', 'out', 'tag']) argv.push(...optArgs(k, a[k]));
      if (a.spec) argv.push('--spec', path.resolve(String(a.spec)));
      if (a.deco !== undefined) argv.push(...optArgs('deco', a.deco));
      for (const k of ['overwrite', 'add']) if (a[k]) argv.push(`--${k}`);
      if (a.options && typeof a.options === 'object') for (const [k, v] of Object.entries(a.options)) argv.push(...optArgs(k, v));
      if (a.dry_run) argv.push('--dry-run');
      const r = await runVfx([...argv, '--json']);
      let body = r.out.trim();
      try { body = JSON.stringify(JSON.parse(body), null, 1); } catch { /* not JSON: keep text */ }
      const err = r.err.trim();
      const text = body + (err ? `\n[stderr]\n${err}` : '');
      return { content: [{ type: 'text', text: text || '(출력 없음)' }], isError: r.code !== 0 };
    },
  },
};
