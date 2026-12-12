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
    description: '장식 그림(투명 PNG)을 코드로 그려 레벨 폴더에 넣는다(남의 에셋 없음, 플랫 디자인 장식용). '
      + 'action: shape(도형 하나: ' + SHAPES.join(' ') + ') | set(base 색 하나로 팔레트 묶음 16장) | '
      + 'path(선·곡선: d = SVG path M/L/H/V/Q/T/C/S/A/Z, 또는 preset ' + PRESETS.join(' ') + ', 또는 spec 문서 JSON; 굵기·끝·이음·점선·그라데이션·taper·글로우·채우기는 options) | '
      + 'curves(곡선 프리셋 7장) | split(화면 전체를 덮는 단색 조각 count 장, mode radial|stripes-h|stripes-v|diagonal|shards; 제자리면 틈 없는 한 장, '
      + 'manifest piece = center·pivot(회전 기준점)·outward(바깥 방향)로 갈라지는 연출 재료) | waveband(코사인 물결 띠, 폭 = 파장 정수 배라 이음새 없이 흘림; layers N 이면 '
      + '뒤→앞 색·높이·위상이 다른 N층, manifest layer = order·wavelengthPx·baseHeightScreen·loopCam·speed) | palette(팔레트 색만, level 불필요) | list(그 폴더 manifest 의 그림). '
      + '저장: <레벨 폴더>/<out, 기본 deco>/ 에 PNG + manifest.json(파일·크기·색·권장 size/depth·만든 명령; 출시 전 검사가 deco-gen 그림으로 셈). '
      + '같은 이름 파일이 있으면 아무것도 쓰지 않고 오류 → name·prefix 로 다른 이름, 일부러 다시 그리면 overwrite. '
      + 'add=true: 만든 그림마다 vfx_batch 의 deco add(권장 size = 화면 너비 %, depth, Camera, tag deco_<이름>; tag·deco 로 덮어씀), 편집 기록 1개라 vfx_undo 로 통째로 되돌림. '
      + 'frames=N(path): 1/N…N/N 만큼 그린 N장 + imageSequence 인자(gapMs = beats 박, 레벨 BPM); add 면 첫 프레임만 장식으로, beat 를 주면 처음엔 숨겼다가 박 beat 에 보이게 + imageSequence. '
      + 'dry_run 먼저(아무것도 쓰지 않고 그림 목록과 batch 미리보기). 넣은 뒤 vfx_state_at 으로 그 박의 장식·이미지를 확인한다.',
    props: {
      level: LEVEL,
      action: { type: 'string', enum: ACTIONS },
      shape: { type: 'string', enum: SHAPES, description: 'action=shape: 도형' },
      base: { type: 'string', description: '기준 색 hex (예 "#ff6fa8"). 팔레트 역할 bg bg2 deep main soft light white accent 가 여기서 나옴' },
      color: { type: 'string', description: '색: "#ff66aa" · "base" · "base:light" · "base:dark:0.5" · "base:comp" · 팔레트 역할 이름' },
      size: { type: ['number', 'string'], description: 'shape: 픽셀 크기(숫자) · path: 캔버스 "512x512"' },
      d: { type: 'string', description: 'action=path: SVG path (예 "M0 0 C40 -60 120 60 160 0")' },
      preset: { type: 'string', enum: PRESETS, description: 'action=path: 곡선 프리셋' },
      spec: { type: 'string', description: 'action=path: PathDoc JSON 파일 경로 ({size, viewBox?, layers:[{d, stroke?, fill?}]})' },
      frames: { type: 'integer', description: 'action=path: 그려지는 프레임 수 (2~120)' },
      mode: { type: 'string', enum: ['radial', 'stripes-h', 'stripes-v', 'diagonal', 'shards'], description: 'action=split: 나누는 방식 (기본 radial)' },
      count: { type: 'integer', description: 'action=split: 조각 수 (기본 radial 8 · 띠 6 · shards 9) / shape particles: 점 수' },
      layers: { type: 'integer', description: 'action=waveband: 층 수 (1~12, 기본 1)' },
      beats: { type: 'number', description: 'frames: 프레임 전체가 걸리는 박 수 (기본 2, gapMs 계산)' },
      beat: { type: 'number', description: 'frames + add: 이 박에 장식을 보이게 하고 imageSequence 시작' },
      name: { type: 'string', description: '파일 이름 (기본 도형·프리셋 이름)' },
      prefix: { type: 'string', description: '파일 이름 앞말 (set·curves 묶음을 여러 벌 만들 때)' },
      out: { type: 'string', description: '레벨 폴더 안 하위 폴더 (기본 "deco")' },
      overwrite: { type: 'boolean', description: '같은 이름 그림을 일부러 다시 그림 (그 그림을 쓰는 장식도 바뀜)' },
      add: { type: 'boolean', description: '만든 그림을 장식으로 바로 추가 (vfx batch 한 번)' },
      tag: { type: 'string', description: 'add: 장식 태그 (그림이 하나면 바꾸고, 여럿이면 덧붙임)' },
      deco: { type: 'object', description: 'add: 모든 장식에 덮어쓸 필드 (예 {"position":[0,2],"depth":-3,"size":10})' },
      options: { type: 'object', description: '그 밖의 그리기 옵션 (CLI 이름 그대로; true → --키, false → --no-키, 배열 → a,b). '
        + '도형: stroke glow style(fill|outline) points inner rays angle period width cell count rotation screen("1920x1080") alpha seed color2 glow-color colors aa. '
        + '선: width cap(butt|round|square) join(round|bevel|miter) miter-limit dash([12,8]) dash-offset gradient(["light","main"]) taper([0.2,1]) taper-len glow glow-color glow-alpha '
        + 'fill fill-gradient fill-radial fill-angle fill-rule(evenodd|nonzero) stroke(false = 선 없음). 빛 면(feather·glow·innerGlow·칸 알파 [u,색,알파]·radial center/radius/aspect)은 spec 문서의 fill 에 view([x,y,w,h]) pad progress scale. '
        + 'split: angle(radial 첫 경계, 0° = 위·시계 방향 / diagonal 띠 방향) center([0.5,0.5]) colors(번갈아 칠할 색) grow(1) bleed(4) seed depth. split 그림 조각: source(그림 png, 레벨 폴더 기준) at([x,y] 그림 중심 Camera 좌표) crack(금 간 그림 한 장 더, 선 굵기 px) crack-color min-alpha(0.03) glass(true = 빛나는 유리 파편: 가장자리 하이라이트·윤기·반짝이) glass-rim(7) glass-alpha(0.85) glass-light(-135 = 왼쪽 위) glass-sheen(0.18) glass-sparkle(8 px) glass-color. '
        + 'waveband: wavelength amp phase base-height side(below|above) line-width line-color seed depth min-width' },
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
