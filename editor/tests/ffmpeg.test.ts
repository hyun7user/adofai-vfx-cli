// Tests of cli/ffmpeg.ts (where ffmpeg / ffprobe are looked for), with fake environment variables and temp folders:
// each candidate is found in its turn, earlier ones win, and with nothing there the result is null plus an install hint.
// Starts no ffmpeg; the real one on this computer is never used (every folder variable points into the temp folder).
//   node tests/ffmpeg.test.ts
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { findFfmpeg, findFfprobe, ffmpegCandidates, toolCandidates, ffmpegMissing, ffmpegMissingText } from '../cli/ffmpeg.ts';

let fails = 0;
const ok = (c: unknown, m: string) => { console.log((c ? 'ok   ' : 'FAIL ') + m); if (!c) fails++; };
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'vfx-ffmpeg-'));
const touch = (...p: string[]) => { const f = path.join(tmp, ...p); fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, ''); return f; };

try {
  // ---------------------------------------------------------------- Windows layout
  if (process.platform === 'win32') {
    const D = (...p: string[]) => path.join(tmp, ...p);
    // every folder variable inside tmp; nothing there yet
    const env: Record<string, string> = {
      Path: D('pathA') + ';' + D('pathB'), LOCALAPPDATA: D('local'), USERPROFILE: D('home'), ProgramFiles: D('pf'),
      'ProgramFiles(x86)': D('pf86'), ProgramData: D('pd'), SystemDrive: D('drive'),
    };
    const W = { env, platform: 'win32' };
    ok(findFfmpeg(W) === null, 'nothing installed → null');
    ok(findFfprobe(null, W) === null, 'nothing installed → no ffprobe either');

    const c = ffmpegCandidates(W);
    const idx = (s: string) => c.findIndex((x) => x.toLowerCase() === s.toLowerCase());
    const order = [D('pathA', 'ffmpeg.exe'), D('local', 'Microsoft', 'WinGet', 'Links', 'ffmpeg.exe'), D('home', 'scoop', 'shims', 'ffmpeg.exe'),
      D('pd', 'chocolatey', 'bin', 'ffmpeg.exe'), D('drive', 'ffmpeg', 'bin', 'ffmpeg.exe'), D('pf', 'Shotcut', 'ffmpeg.exe')];
    ok(order.every((p) => idx(p) >= 0) && order.every((p, i) => i === 0 || idx(order[i - 1]) < idx(p)),
      'order: PATH → winget Links → scoop → choco → C:\\ffmpeg\\bin → Shotcut (last)');
    ok(idx(D('pf', 'Shotcut', 'ffmpeg.exe')) > idx(D('drive', 'ffmpeg', 'bin', 'ffmpeg.exe')), 'Shotcut after every package manager');
    ok(toolCandidates('ffmpeg', { env: { path: 'X:\\lower' }, platform: 'win32' })[0] === 'X:\\lower\\ffmpeg.exe', 'PATH name is case-insensitive on Windows (path / Path / PATH)');

    // found one by one, from the last candidate to the first: each new file wins over the ones after it
    const steps: [string, string[]][] = [
      ['Shotcut', ['pf', 'Shotcut', 'ffmpeg.exe']],
      ['C:\\ffmpeg\\bin', ['drive', 'ffmpeg', 'bin', 'ffmpeg.exe']],
      ['chocolatey', ['pd', 'chocolatey', 'bin', 'ffmpeg.exe']],
      ['scoop', ['home', 'scoop', 'shims', 'ffmpeg.exe']],
      ['winget Packages (Gyan.FFmpeg*, newest folder)', ['local', 'Microsoft', 'WinGet', 'Packages', 'Gyan.FFmpeg_Microsoft.Winget.Source_8wekyb3d8bbwe', 'ffmpeg-10.0-full_build', 'bin', 'ffmpeg.exe']],
      ['winget Links', ['local', 'Microsoft', 'WinGet', 'Links', 'ffmpeg.exe']],
      ['PATH', ['pathB', 'ffmpeg.exe']],
    ];
    touch('local', 'Microsoft', 'WinGet', 'Packages', 'Other.Tool_x', 'v1', 'bin', 'ffmpeg.exe');   // not Gyan.FFmpeg: ignored
    for (const [name, p] of steps) {
      if (name.startsWith('winget Packages')) touch(...p.slice(0, 5), 'ffmpeg-9.1-full_build', 'bin', 'ffmpeg.exe');   // an older version folder too
      const f = touch(...p);
      ok(findFfmpeg(W)?.toLowerCase() === f.toLowerCase(), `found: ${name}`);
    }
    ok(!ffmpegCandidates(W).some((x) => x.includes('Other.Tool')), 'winget Packages: only Gyan.FFmpeg* folders');
    // SCOOP and ChocolateyInstall move those roots
    const custom = { env: { ...env, Path: '', SCOOP: D('myscoop'), ChocolateyInstall: D('mychoco') }, platform: 'win32' };
    const cc = ffmpegCandidates(custom);
    ok(cc.includes(D('myscoop', 'shims', 'ffmpeg.exe')) && cc.includes(D('mychoco', 'bin', 'ffmpeg.exe')), 'SCOOP / ChocolateyInstall roots are searched');

    // VFX_FFMPEG beats everything: a file, or a folder (ffmpeg.exe or bin\ffmpeg.exe inside)
    const own = touch('own', 'my-ffmpeg.exe');
    ok(findFfmpeg({ env: { ...env, VFX_FFMPEG: own }, platform: 'win32' }) === own, 'VFX_FFMPEG file first');
    ok(findFfmpeg({ env: { ...env, VFX_FFMPEG: `"${own}"` }, platform: 'win32' }) === own, 'VFX_FFMPEG in quotes');
    const dirBin = touch('ownDir', 'bin', 'ffmpeg.exe');
    ok(findFfmpeg({ env: { ...env, VFX_FFMPEG: D('ownDir') }, platform: 'win32' }) === dirBin, 'VFX_FFMPEG folder → bin\\ffmpeg.exe');
    ok(findFfmpeg({ env: { ...env, VFX_FFMPEG: D('missing.exe') }, platform: 'win32' })?.toLowerCase() === D('pathB', 'ffmpeg.exe').toLowerCase(),
      'VFX_FFMPEG pointing at nothing → the normal search goes on');

    // ffprobe: the one beside ffmpeg wins; else the first on the list
    const probeNear = touch('local', 'Microsoft', 'WinGet', 'Links', 'ffprobe.exe');
    const probePath = touch('pathA', 'ffprobe.exe');
    ok(findFfprobe(D('local', 'Microsoft', 'WinGet', 'Links', 'ffmpeg.exe'), W) === probeNear, 'ffprobe beside ffmpeg first');
    ok(findFfprobe(own, W) === probePath, 'no ffprobe beside → first ffprobe on the list');
    fs.rmSync(probeNear);
    ok(findFfprobe(touch('own2', 'ffmpeg-x.exe'), { env: { ...env, Path: '' }, platform: 'win32' }) === null, 'no ffprobe anywhere → null');
  }

  // ---------------------------------------------------------------- macOS / Linux layout (list only: real /usr/bin may hold one)
  const lin = toolCandidates('ffmpeg', { env: { PATH: '/x/bin:/y/bin' }, platform: 'linux' });
  ok(lin[0] === '/x/bin/ffmpeg' && lin[1] === '/y/bin/ffmpeg' && lin.includes('/usr/bin/ffmpeg') && lin.at(-1)?.includes('shotcut'), 'linux: PATH first, system folders, Shotcut last');
  const mac = toolCandidates('ffmpeg', { env: {}, platform: 'darwin' });
  ok(mac[0] === '/opt/homebrew/bin/ffmpeg' && mac.at(-1) === '/Applications/Shotcut.app/Contents/MacOS/ffmpeg', 'macOS: Homebrew first, Shotcut last');
  const pf = touch('posix', 'ffmpeg');
  ok(findFfmpeg({ env: { VFX_FFMPEG: pf, PATH: '' }, platform: 'linux' }) === pf, 'linux: VFX_FFMPEG first');

  // ---------------------------------------------------------------- the "not found" text
  const w = ffmpegMissing('win32'), m = ffmpegMissing('darwin'), l = ffmpegMissing('linux');
  ok(w.message === 'ffmpeg를 찾지 못했습니다.' && w.hint.includes('winget install Gyan.FFmpeg') && w.hint.includes('VFX_FFMPEG'), `windows hint: ${w.hint}`);
  ok(m.hint.includes('brew install ffmpeg') && l.hint.includes('sudo apt install ffmpeg'), 'macOS / Linux hints');
  ok(![w, m, l].some((x) => /shotcut/i.test(x.message + x.hint)), 'no "install Shotcut" in any hint');
  ok(ffmpegMissingText('win32').split('\n').length === 1 && ffmpegMissingText('win32').startsWith(w.message), 'one-line form');
} finally { fs.rmSync(tmp, { recursive: true, force: true }); }

console.log(fails ? `\n${fails} failed` : '\nall ok');
process.exitCode = fails ? 1 : 0;
