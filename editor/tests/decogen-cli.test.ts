// vfx deco_gen 연결 시험: 레벨 폴더 저장 · 같은 이름 거부 · manifest(generator·cmd) · --add(vfx batch) · dry-run · 프레임 + imageSequence ·
// 출시 전 검사(decoGenImages) · MCP 도구 vfx_deco_gen.   node editor/tests/decogen-cli.test.ts
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { runVfx } from '../cli/vfx.ts';
import { decoGenImages } from '../tools/release-check.ts';
import { decodePng } from '../cli/png.ts';

let failed = 0;
const check = (name: string, ok: boolean, detail = '') => { if (!ok) failed++; console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}${detail ? ` — ${detail}` : ''}`); };
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'decogen-cli-'));
const L = path.join(dir, 'level.adofai');
const vfx = async (...a: string[]) => { const r = await runVfx(a, { cwd: dir }); let j: any = null; try { j = JSON.parse(r.out); } catch {} return { ...r, j }; };
const decos = async () => (await vfx('deco', 'list', L, '--json')).j?.decorations ?? (await vfx('deco', 'list', L, '--json')).j?.items ?? [];

try {
  check('vfx new', (await vfx('new', L, '--floors', '40', '--bpm', '120')).code === 0);
  const before = fs.readFileSync(L, 'utf8');

  // dry-run: 아무것도 쓰지 않음
  const d1 = await vfx('deco_gen', 'shape', L, 'heart', '--base', '#ff6fa8', '--size', '96', '--add', '--deco', '{"position":[0,2]}', '--dry-run', '--json');
  check('dry-run ok', d1.code === 0 && d1.j?.ok && d1.j.dryRun, d1.err);
  check('dry-run 은 파일·레벨을 안 씀', !fs.existsSync(path.join(dir, 'deco')) && fs.readFileSync(L, 'utf8') === before);
  const dryScale = d1.j?.batch?.result?.ops?.[0]?.preview?.[0]?.scale;

  // 실제 실행
  const hist = async () => ((await vfx('history', L, '--json')).j?.entries ?? []).length;
  const h0 = await hist();
  const r1 = await vfx('deco_gen', 'shape', L, 'heart', '--base', '#ff6fa8', '--size', '96', '--add', '--deco', '{"position":[0,2]}', '--json');
  check('shape --add ok', r1.code === 0 && r1.j?.ok, r1.err || JSON.stringify(r1.j?.batch?.result)?.slice(0, 200));
  const png = path.join(dir, 'deco', 'heart.png');
  check('PNG 가 레벨 폴더 deco/ 에', fs.existsSync(png) && (decodePng(new Uint8Array(fs.readFileSync(png))) as any).w > 0);
  const man = JSON.parse(fs.readFileSync(path.join(dir, 'deco', 'manifest.json'), 'utf8'));
  const e = man.files.find((f: any) => f.file === 'heart.png');
  check('manifest generator 에 deco-gen', String(man.generator).includes('deco-gen'), man.generator);
  check('manifest 항목: image·pixels·colors·cmd', e?.image === 'deco/heart.png' && e.pixels?.length === 2 && e.colors?.includes('ff6fa8') && /^vfx deco_gen shape level\.adofai heart /.test(e.cmd ?? ''), e?.cmd);
  const show = await vfx('deco', 'show', L, '--tag', 'deco_heart', '--json');
  const txt = JSON.stringify(show.j);
  check('장식이 들어감 (image·tag·position)', show.code === 0 && txt.includes('deco/heart.png') && txt.includes('[0,2]'), show.err);
  const realScale = show.j?.decorations?.[0]?.scale ?? show.j?.items?.[0]?.scale ?? JSON.parse(txt.match(/"scale":(\[[^\]]*\])/)?.[1] ?? 'null');
  check('dry-run 미리보기 scale = 실제 scale', JSON.stringify(dryScale) === JSON.stringify(realScale), `${JSON.stringify(dryScale)} vs ${JSON.stringify(realScale)}`);
  check('편집 기록 1개 늘어남', (await hist()) === h0 + 1);

  // 같은 이름 거부
  const mtime = fs.statSync(png).mtimeMs;
  const r2 = await vfx('deco_gen', 'shape', L, 'heart', '--base', '#3366ff', '--json');
  check('같은 이름 거부 (코드 2, 안 씀)', r2.code === 2 && r2.j?.ok === false && /이미 있습니다/.test(r2.j.error) && fs.statSync(png).mtimeMs === mtime, r2.j?.error);
  const r3 = await vfx('deco_gen', 'shape', L, 'heart', '--base', '#3366ff', '--overwrite', '--json');
  check('--overwrite 는 다시 그림', r3.code === 0 && r3.j?.overwritten?.[0] === 'deco/heart.png');

  // 레벨 폴더 밖 거부
  const r4 = await vfx('deco_gen', 'shape', L, 'star', '--out', '../x', '--json');
  check('--out 이 레벨 폴더 밖이면 거부', r4.code === 2 && !fs.existsSync(path.join(path.dirname(dir), 'x')));
  const r5 = await vfx('deco_gen', 'shape', L, 'star', '--sizee', '3', '--json');
  check('모르는 옵션은 거부 + 추천', r5.code === 2 && /--size\?/.test(r5.j?.hint ?? ''), r5.j?.hint);

  // 그려지는 프레임 + imageSequence
  const f1 = await vfx('deco_gen', 'path', L, '--preset', 'heart-curve', '--base', '#ff6fa8', '--frames', '4', '--add', '--beat', '8', '--beats', '2', '--json');
  check('path --frames 4 --add --beat 8 ok', f1.code === 0 && f1.j?.ok, f1.err || JSON.stringify(f1.j?.batch?.result)?.slice(0, 300));
  check('프레임 4장 저장', [1, 2, 3, 4].every((k) => fs.existsSync(path.join(dir, 'deco', `heart-curve-f0${k}.png`))));
  check('imageSequence gapMs = 2박/4 @120', f1.j?.sequence?.gapMs === 250, JSON.stringify(f1.j?.sequence));
  const at = async (b: number) => JSON.stringify((await vfx('state_at', L, '--beat', String(b), '--json')).j);
  const s0 = await at(7.5), s1 = await at(8.1), s3 = await at(9.6);
  check('박 8 전에는 숨김', !s0.includes('heart-curve-f0'));
  check('박 8.1 에 f01, 9.6 에 f04', s1.includes('heart-curve-f01') && s3.includes('heart-curve-f04'));

  // 출시 전 검사
  const g = decoGenImages(dir);
  check('release-check decoGenImages 가 알아봄', g.includes('deco/heart.png') && g.includes('deco/heart-curve-f04.png'), g.join(','));

  // list · palette
  const ls = await vfx('deco_gen', 'list', L, '--json');
  check('list', ls.code === 0 && ls.j.files.length === 5 && ls.j.files.every((f: any) => f.exists));
  const pal = await vfx('deco_gen', 'palette', '--base', '#ff6fa8', '--json');
  check('palette (레벨 없이)', pal.code === 0 && pal.j?.colors?.main);

} finally {
  fs.rmSync(dir, { recursive: true, force: true });
}
console.log(failed ? `\n실패 ${failed}개` : '\n모두 통과');
process.exitCode = failed ? 1 : 0;
