// Where ffmpeg (and the ffprobe next to it) is found, for every caller: song analysis (cli/audio.ts),
// game_render and game_compare_clips (mcp/tools/game-render.mjs, compare.mjs). One list, so they never disagree.
//   VFX_FFMPEG (a file, or a folder holding ffmpeg / bin/ffmpeg)
//   → PATH
//   → Windows package managers: winget Links, winget Packages\Gyan.FFmpeg*\…\bin, scoop shims, chocolatey bin
//   → C:\ffmpeg\bin → Shotcut's bundled copy (kept for older setups; last)
//   (macOS / Linux: Homebrew and system bin folders, then Shotcut)
// Only file existence is checked (no process is started), so a call is cheap and an ffmpeg installed while a
// long-lived caller (the MCP server) runs is seen on its next call. Pure Node (no packages); erasable TypeScript only,
// so the MCP's .mjs files import this file directly.
import fs from 'node:fs';
import path from 'node:path';

type Env = Record<string, string | undefined>;
export interface FfmpegLookup { env?: Env; platform?: string }

const isFile = (p: string): boolean => { try { return fs.statSync(p).isFile(); } catch { return false; } };
const isDir = (p: string): boolean => { try { return fs.statSync(p).isDirectory(); } catch { return false; } };
const newestFirst = (a: string, b: string) => b.localeCompare(a, 'en', { numeric: true });   // ffmpeg-10.0 before ffmpeg-9.1
const subdirs = (d: string): string[] => { try { return fs.readdirSync(d, { withFileTypes: true }).filter((e) => e.isDirectory()).map((e) => e.name); } catch { return []; } };
/** env value by name; Windows names are case-insensitive (Path vs PATH) even in a plain object */
function envGet(env: Env, name: string, win: boolean): string | undefined {
  if (env[name] !== undefined || !win) return env[name];
  const k = Object.keys(env).find((x) => x.toUpperCase() === name.toUpperCase());
  return k === undefined ? undefined : env[k];
}

/** every place `tool` ('ffmpeg' or 'ffprobe') may be, in search order (paths; not checked for existence) */
export function toolCandidates(tool: string, o: FfmpegLookup = {}): string[] {
  const env = o.env ?? process.env, plat = o.platform ?? process.platform, win = plat === 'win32';
  const P = win ? path.win32 : path.posix, exe = win ? `${tool}.exe` : tool;
  const get = (n: string) => envGet(env, n, win);
  const c: string[] = [];
  const add = (...dirs: (string | undefined)[]) => { for (const d of dirs) if (d) c.push(P.join(d, exe)); };
  for (const d of (get('PATH') || '').split(win ? ';' : ':')) add(d.trim().replace(/^"(.*)"$/, '$1'));
  if (win) {
    // fixed folders come from the usual variables (defaults only when one is unset), so a test can point all of them
    const drive = get('SystemDrive') || 'C:', local = get('LOCALAPPDATA'), home = get('USERPROFILE');
    const pf = get('ProgramFiles') || `${drive}\\Program Files`, pd = get('ProgramData') || `${drive}\\ProgramData`;
    const wingetRoots = [local && P.join(local, 'Microsoft', 'WinGet'), P.join(pf, 'WinGet')];
    for (const r of wingetRoots) add(r && P.join(r, 'Links'));
    for (const r of wingetRoots) {                       // Packages\Gyan.FFmpeg[.Essentials]_<source>\ffmpeg-<ver>-<build>\bin
      if (!r) continue;
      const pk = P.join(r, 'Packages');
      for (const p of subdirs(pk).filter((n) => /^Gyan\.FFmpeg/i.test(n)).sort(newestFirst))
        for (const v of subdirs(P.join(pk, p)).sort(newestFirst)) add(P.join(pk, p, v, 'bin'));
    }
    const scoop = get('SCOOP'), choco = get('ChocolateyInstall');
    add(scoop && P.join(scoop, 'shims'), home && P.join(home, 'scoop', 'shims'), P.join(pd, 'scoop', 'shims'));
    add(choco && P.join(choco, 'bin'), P.join(pd, 'chocolatey', 'bin'));
    add(P.join(`${drive}\\`, 'ffmpeg', 'bin'));
    for (const root of [pf, get('ProgramFiles(x86)'), local && P.join(local, 'Programs')]) add(root && P.join(root, 'Shotcut'));
  } else {
    add('/opt/homebrew/bin', '/usr/local/bin', '/usr/bin', '/snap/bin');   // an app started outside a shell may lack PATH
    if (plat === 'darwin') add('/Applications/Shotcut.app/Contents/MacOS');
    else add('/usr/share/shotcut', '/opt/shotcut');
  }
  return [...new Set(c)];
}

/** VFX_FFMPEG as a candidate: the file itself, or ffmpeg / bin/ffmpeg inside a folder */
function fromEnv(o: FfmpegLookup): string[] {
  const env = o.env ?? process.env, win = (o.platform ?? process.platform) === 'win32', P = win ? path.win32 : path.posix;
  const v = (envGet(env, 'VFX_FFMPEG', win) || '').trim().replace(/^"(.*)"$/, '$1');
  if (!v) return [];
  const exe = win ? 'ffmpeg.exe' : 'ffmpeg';
  return isDir(v) ? [P.join(v, exe), P.join(v, 'bin', exe)] : [v];
}

/** every place ffmpeg may be, in search order (VFX_FFMPEG first) */
export function ffmpegCandidates(o: FfmpegLookup = {}): string[] {
  return [...new Set([...fromEnv(o), ...toolCandidates('ffmpeg', o)])];
}

/** path of the first ffmpeg found, or null */
export function findFfmpeg(o: FfmpegLookup = {}): string | null {
  return ffmpegCandidates(o).find(isFile) ?? null;
}

/** ffprobe for this ffmpeg: the one beside it (same name pattern, e.g. a shim folder holds both), else the first
 *  ffprobe on the same search list, or null */
export function findFfprobe(ff: string | null, o: FfmpegLookup = {}): string | null {
  const win = (o.platform ?? process.platform) === 'win32', P = win ? path.win32 : path.posix;
  if (ff) {
    const near = P.join(P.dirname(ff), P.basename(ff).replace(/ffmpeg/i, 'ffprobe'));
    if (near !== ff && isFile(near)) return near;
  }
  return toolCandidates('ffprobe', o).find(isFile) ?? null;
}

/** the "not found" text: message + one-line install hint for this platform */
export function ffmpegMissing(platform: string = process.platform): { message: string; hint: string } {
  const how = platform === 'win32' ? 'winget install Gyan.FFmpeg (설치 후에도 못 찾으면 MCP·터미널을 다시 열기)'
    : platform === 'darwin' ? 'brew install ffmpeg' : 'sudo apt install ffmpeg (또는 배포판의 패키지 관리자)';
  return { message: 'ffmpeg를 찾지 못했습니다.', hint: `설치: ${how} · 또는 환경 변수 VFX_FFMPEG에 ffmpeg${platform === 'win32' ? '.exe' : ''} 경로` };
}
/** the same as one line (for errors without a separate hint) */
export const ffmpegMissingText = (platform: string = process.platform): string => {
  const m = ffmpegMissing(platform);
  return `${m.message} ${m.hint}`;
};
