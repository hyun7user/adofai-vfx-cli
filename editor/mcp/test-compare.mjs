#!/usr/bin/env node
// Test of game_compare_clips' game-free half (editor/mcp/tools/compare.mjs): composeClips() and stripGrid() on small fake
// videos made with ffmpeg lavfi (solid colours, one with a tone). Skips (exit 0) when no ffmpeg is found.
//   node editor/mcp/test-compare.mjs
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { composeClips, stripGrid, gridOf } from './tools/compare.mjs';
import { findFfmpeg, findFfprobe, runExe, splitPngs } from './tools/game-render.mjs';
import { decodePng } from './png.mjs';

let fails = 0;
const ok = (c, m) => { console.log((c ? 'ok   ' : 'FAIL ') + m); if (!c) fails++; };
const ff = findFfmpeg();
if (!ff) { console.log('skip: ffmpeg 없음'); process.exit(0); }
const ffprobe = findFfprobe(ff);
if (!ffprobe) { console.log('skip: ffprobe 없음'); process.exit(0); }
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'vfx-test-compare-'));
const probe = async (f) => JSON.parse(String((await runExe(ffprobe, ['-v', 'error', '-show_entries', 'stream=codec_type,width,height,nb_frames:format=duration', '-of', 'json', f])).out));
const frameAt = async (f, t) => decodePng(splitPngs((await runExe(ff, ['-v', 'error', '-ss', String(t), '-i', f, '-frames:v', '1', '-pix_fmt', 'rgb24', '-f', 'image2pipe', '-vcodec', 'png', '-'])).out)[0]);
const px = (im, x, y) => { const i = (y * im.w + x) * 3; return [im.rgb[i], im.rgb[i + 1], im.rgb[i + 2]]; };
try {
  const colors = ['red', 'lime', 'blue', 'yellow'], clips = [];
  for (const [i, c] of colors.entries()) {
    const f = path.join(dir, `c${i}.mp4`);
    const args = ['-y', '-v', 'error', '-f', 'lavfi', '-i', `color=c=${c}:s=${i === 2 ? '320x240' : '320x180'}:r=30:d=1.2`];
    if (i === 0) args.push('-f', 'lavfi', '-i', 'sine=frequency=440:duration=1.2', '-c:a', 'aac', '-shortest');
    args.push('-c:v', 'libx264', '-pix_fmt', 'yuv420p', f);
    const r = await runExe(ff, args); if (r.code) throw new Error(r.err);
    clips.push(f);
  }
  ok(gridOf(2).cols === 2 && gridOf(3).rows === 1 && gridOf(4).cols === 2 && gridOf(4).rows === 2 && gridOf(5).cols === 3 && gridOf(3, 'grid').cols === 2, 'gridOf: up to 3 in a row, else near-square');

  // 3 clips in a row (one 4:3 clip letterboxed), labels drawn, sound from clip 1
  const row = path.join(dir, 'row.mp4');
  const r1 = await composeClips({ ff, clips: clips.slice(0, 3), labels: ['draft a', 'draft b', '한글'], out: row, cellW: 320 });
  const p1 = await probe(row), v1 = p1.streams.find((s) => s.codec_type === 'video');
  ok(r1.cols === 3 && r1.rows === 1 && v1.width === 960 && v1.height === 180, `row: 3×1, ${v1.width}×${v1.height}`);
  ok(p1.streams.some((s) => s.codec_type === 'audio') && r1.audioFrom === 0, 'row: sound from clip 1');
  ok(Math.abs(+p1.format.duration - 1.2) < 0.15, `row: duration ${(+p1.format.duration).toFixed(2)} s`);
  const f1 = await frameAt(row, 0.6);
  const mid = [px(f1, 160, 120), px(f1, 480, 120), px(f1, 800, 120)];
  ok(mid[0][0] > 200 && mid[0][1] < 60 && mid[1][1] > 200 && mid[1][0] < 60 && mid[2][2] > 200 && mid[2][0] < 60, `row: cells in order red · lime · blue (${JSON.stringify(mid)})`);
  const white = (x0) => { let n = 0; for (let y = 8; y < 40; y++) for (let x = x0 + 8; x < x0 + 80; x++) { const [r, g, b] = px(f1, x, y); if (r > 200 && g > 200 && b > 200) n++; } return n; };
  ok(white(0) > 10 && white(320) > 10 && white(640) > 10, `row: number labels drawn on each cell (white px ${white(0)}, ${white(320)}, ${white(640)})`);
  const bar = px(f1, 645, 120);
  ok(bar[0] < 40 && bar[1] < 40 && bar[2] < 40, `row: 4:3 clip pillarboxed in its 16:9 cell (black bar ${JSON.stringify(bar)})`);

  // 4 clips -> 2×2 grid (xstack)
  const grid = path.join(dir, 'grid.mp4');
  const r2 = await composeClips({ ff, clips, labels: ['A', 'B', 'C', 'D'], out: grid, cellW: 320 });
  const v2 = (await probe(grid)).streams.find((s) => s.codec_type === 'video');
  const f2 = await frameAt(grid, 0.6);
  ok(r2.cols === 2 && r2.rows === 2 && v2.width === 640 && v2.height === 360, `grid: 2×2, ${v2.width}×${v2.height}`);
  ok(px(f2, 480, 300)[0] > 200 && px(f2, 480, 300)[1] > 200 && px(f2, 480, 300)[2] < 60, 'grid: cell 4 (bottom right) is yellow');
  // 3 clips forced into a grid: the empty cell is black
  const g3 = path.join(dir, 'g3.mp4');
  await composeClips({ ff, clips: clips.slice(0, 3), out: g3, layout: 'grid', cellW: 320 });
  const f3 = await frameAt(g3, 0.6), e = px(f3, 480, 270);
  ok(e[0] < 30 && e[1] < 30 && e[2] < 30, `grid of 3: empty cell black (${JSON.stringify(e)})`);

  // frame-strip grid: rows = clips, columns = moments
  const g = await stripGrid({ ff, clips: clips.slice(0, 2), count: 4, cellW: 160, cellLabels: (i, j) => `${i + 1} B${j}` });
  const im = decodePng(g.png);
  ok(g.rows === 2 && g.cols === 4 && im.w === 4 * 160 + 3 * 4 && Math.abs(g.fracs[0] - 0.125) < 1e-9, `strip grid: 2 rows × 4 columns, ${im.w}×${im.h}`);
  ok(px(im, 80, 60)[0] > 200 && px(im, 80, im.h - 20)[1] > 200 && px(im, 80, im.h - 20)[0] < 60, 'strip grid: row 1 red, row 2 lime');

  const one = path.join(dir, 'one.mp4');
  const r3 = await composeClips({ ff, clips: clips.slice(1, 2), labels: ['only'], out: one, cellW: 320 });
  const v3 = (await probe(one)).streams.find((s) => s.codec_type === 'video');
  ok(r3.cols === 1 && v3.width === 320 && v3.height === 180, 'one clip: labelled single video');
  let threw = false; try { await composeClips({ ff, clips: [], out: path.join(dir, 'x.mp4') }); } catch { threw = true; }
  ok(threw, 'no clips refused');
} finally { fs.rmSync(dir, { recursive: true, force: true }); }
console.log(fails ? `${fails} FAIL` : 'all ok');
process.exit(fails ? 1 : 0);
