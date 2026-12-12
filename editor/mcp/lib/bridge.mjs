// The real game: connection to the VfxBridge UMM mod (PACL2 timeline) and the one time model every game tool uses.
import http from 'node:http';
import fsp from 'node:fs/promises';
import path from 'node:path';
import { loadCore } from './core.mjs';

// The VfxBridge UMM mod listens on 127.0.0.1 and writes its port and token to <game>/Mods/VfxBridge/bridge.json.
// Clocks (one conversion for every game tool, see timeModel):
//   game   = the game's song clock = tile entryTime = the PACL2 timeline clock (what the mod works in)
//   editor = the clock of vfx_show (tile 1 = 0 s); beat = vfx beat (beat 0 = tile 1)
//   editor <-> game is mapped tile by tile from the level's own tables (the game's entryTime list and the CLI's
//   floorTimes), so offsets, the first tile and pitch are all handled; between tiles it is linear.

// game folder: VFX_GAME_DIR, else Steam's default library (set VFX_GAME_DIR when the game is in another Steam library)
export const GAME_DIR = process.env.VFX_GAME_DIR || (process.platform === 'win32'
  ? 'C:\\Program Files (x86)\\Steam\\steamapps\\common\\A Dance of Fire and Ice'
  : path.join(process.env.HOME || '', 'Library/Application Support/Steam/steamapps/common/A Dance of Fire and Ice'));
export const BRIDGE_JSON = path.join(GAME_DIR, 'Mods', 'VfxBridge', 'bridge.json');
export const HOW_TO_START = [
  '게임 쪽 준비 방법:',
  '1) 게임 켜기: PowerShell에서 Start-Process "steam://rungameid/977950". 켜지는 데 30초쯤 걸림. 게임이 기본 Steam 폴더가 아니면 MCP 서버 환경 변수 VFX_GAME_DIR에 게임 폴더를 준다.',
  '2) UMM 창(기본 Ctrl+F10)에서 PACL2와 VfxBridge가 켜져 있는지 확인. 꺼져 있었다면 켜고 게임을 다시 시작.',
  '3) game_open(level)로 레벨을 연다(메인 메뉴에서도 됨). PACL2 타임라인과 카메라 줌 고정은 모드가 자동으로 켠다.',
].join('\n');
export const TIMEOUTS = { status: 15, timing: 20, open: 160, reload: 110, seek: 40, capture: 50 };

export class GameError extends Error {}

/** POST with only our own time limit: node's fetch gives up on any answer slower than 300 s (undici headersTimeout),
 *  which cut long renders off */
export function httpPost(url, headers, ms) {
  return new Promise((res, rej) => {
    const req = http.request(url, { method: 'POST', headers }, (resp) => {
      const chunks = [];
      resp.on('data', (c) => chunks.push(c));
      resp.on('end', () => res({ status: resp.statusCode, ok: resp.statusCode >= 200 && resp.statusCode < 300, text: Buffer.concat(chunks).toString('utf8') }));
      resp.on('error', rej);
    });
    const t = setTimeout(() => { const e = new Error(`no answer in ${ms} ms`); e.name = 'TimeoutError'; req.destroy(e); }, ms);
    req.on('error', (e) => { clearTimeout(t); rej(e); });
    req.on('close', () => clearTimeout(t));
    req.end();
  });
}

export async function bridge(cmd, q = {}, timeoutS) {
  let info;
  for (let tries = 0; ; tries++) {
    let raw;
    try { raw = await fsp.readFile(BRIDGE_JSON, 'utf8'); }
    catch { throw new GameError(`게임 연결 모드(VfxBridge)가 돌고 있지 않습니다 (${BRIDGE_JSON} 없음: 게임이 꺼져 있거나 모드가 꺼져 있음).\n${HOW_TO_START}`); }
    try { info = JSON.parse(raw.replace(/^﻿/, '')); if (info?.port && info?.token) break; } catch { }
    if (tries >= 2) throw new GameError(`${BRIDGE_JSON} 을 읽을 수 없습니다(내용이 깨짐). 게임을 다시 켜면 새로 만들어집니다.`);
    await new Promise((r) => setTimeout(r, 300));   // the mod may be writing it right now
  }
  const qs = new URLSearchParams(Object.entries(q).filter(([, v]) => v !== undefined && v !== null && v !== '').map(([k, v]) => [k, String(v)])).toString();
  const limit = Math.ceil(timeoutS ?? TIMEOUTS[cmd] ?? 60);   // AbortSignal.timeout needs a whole number of ms
  let r;
  try {
    r = await httpPost(`http://127.0.0.1:${info.port}/api/${cmd}${qs ? '?' + qs : ''}`, { 'X-Vfx-Token': info.token }, limit * 1000);
  } catch (e) {
    const code = e?.cause?.code || e?.code || '';
    const why = e?.name === 'TimeoutError' ? `${limit}초 안에 답이 없음 (게임이 멈췄거나 로딩 중)`
      : code === 'ECONNREFUSED' ? '연결 거부 (게임이 꺼졌거나 비정상 종료되어 bridge.json만 남음)'
      : `요청 실패 (${code || e?.name || 'error'}: ${String(e?.cause?.message || e?.message || e).slice(0, 160)})`;
    throw new GameError(`게임에 연결하지 못했습니다: ${why}.${e?.name === 'TimeoutError' || code === 'ECONNREFUSED' ? '\n' + HOW_TO_START : ''}`);
  }
  let body; try { body = JSON.parse(r.text); } catch { body = { ok: false, error: `HTTP ${r.status} (JSON이 아닌 답)` }; }
  if (!r.ok || body.ok === false) {
    const hint = {
      not_editor: '\n게임에서 편집기를 열고 레벨을 불러오거나 game_open(level)을 쓰세요.',
      pacl2_off: '\nUMM 창에서 PACL2를 켜고 게임을 다시 시작하세요.',
      pacl2_not_ready: '\n편집기가 막 열리는 중일 수 있습니다. 잠시 뒤 다시 시도하세요.',
      pacl2_changed: '\nPACL2가 업데이트되어 연결 모드가 쓰는 내부 이름이 바뀌었을 수 있습니다. 시점 이동·캡처만 쓸 수 없고, game_status·game_open·game_reload·game_playstrip은 됩니다.',
      unsaved: '\n게임 편집기에서 저장(Ctrl+S)하거나 변경을 버린 뒤 다시 시도하세요. force=true면 게임 쪽 변경이 사라집니다.',
      bad_token: '\n게임을 다시 켜면 토큰이 새로 만들어집니다.',
      playing: '\n게임 편집기의 재생을 멈추세요(Esc).',
    }[body.code] || '';
    throw new GameError(`게임 오류 [${body.code || r.status}]: ${body.error || '알 수 없음'}${hint}`);
  }
  return body;
}

const appData = [process.env.APPDATA, process.env.LOCALAPPDATA].filter(Boolean).map((p) => path.resolve(p).toLowerCase());
export const virtWarn = (p) => p && appData.some((a) => path.resolve(p).toLowerCase().startsWith(a + path.sep))
  ? `주의: ${p} 는 AppData 아래입니다. Claude 앱(패키지 앱)이 이 경로에 쓴 변경은 가상화되어 게임에 보이지 않을 수 있습니다. 게임에서 확인할 레벨은 바탕화면이나 D: 같은 곳에 두세요.` : '';
export const samePath = (a, b) => !!a && !!b && path.resolve(a).toLowerCase() === path.resolve(b).toLowerCase();

/** does the game see the same level file (size / mtime) as this process? */
export async function fileCheck(st) {
  const lp = st.levelPath; if (!lp) return '';
  const mine = await fsp.stat(lp).catch(() => null);
  const notes = [virtWarn(lp)];
  if (!mine) notes.push(`경고: MCP 쪽에서 ${lp} 를 읽을 수 없습니다. 편집기 초·박 변환과 vfx_* 편집은 이 파일에 쓸 수 없습니다.`);
  else if (st.levelFile && (mine.size !== st.levelFile.size || Math.abs(mine.mtimeMs - st.levelFile.mtimeMs) > 2000))
    notes.push(`경고: 게임이 보는 파일(크기 ${st.levelFile.size})과 MCP가 보는 파일(크기 ${mine.size})이 다릅니다. 가상화 때문이거나, 고친 뒤 game_reload를 아직 안 했을 수 있습니다.`);
  return notes.filter(Boolean).join('\n');
}

// ---- one time model for every game tool
let tcache = null;
export async function timeModel(st) {
  if (!st.editor || !st.levelPath) throw new GameError('게임 편집기에 레벨이 열려 있지 않습니다. game_open(level)을 먼저 쓰세요.');
  // entrySum changes when an (unsaved) speed edit in the game shifts the tile clock without a reload
  const key = `${st.levelPath}|${st.loadId}|${st.levelFile?.mtimeMs}|${st.tiles}|${st.entrySum}`;
  if (tcache?.key === key) return tcache;
  const tm = await bridge('timing');
  if (tm.loadId !== st.loadId || !samePath(tm.levelPath, st.levelPath))
    throw new GameError('게임의 레벨이 방금 바뀌었습니다(다시 불러오는 중). 잠시 뒤 다시 시도하세요.');
  const entry = tm.entry;
  let ft = null, why = '';
  try {
    const { AdofaiDoc, floorTimes } = await loadCore();
    const d = new AdofaiDoc(await fsp.readFile(st.levelPath, 'utf8'));
    ft = floorTimes(d.angleData, d.settings, d.actions);
  } catch (e) { why = `레벨 파일을 읽지 못해 편집기 초·박 변환을 쓸 수 없음: ${e?.message || e}`; }
  const m = { key, entry, ft, pitch: tm.pitch, bpm: tm.bpm, offset: tm.offset, n: entry.length, why, maxErrMs: null, ratio: null };
  if (ft) {
    const n = Math.min(ft.n, entry.length);
    if (ft.n !== entry.length) m.why = `타일 수가 다름: 게임 ${entry.length}, 파일 ${ft.n} (게임이 다른 내용을 보고 있음 — 가상화 또는 game_reload 필요)`;
    // how well does one straight line (offset + ratio) explain the game clock from the editor clock? (diagnostic)
    const a = 1, b = n - 1;
    m.ratio = b > a ? (entry[b] - entry[a]) / (ft.t[b] - ft.t[a]) : 1;
    let mx = 0; for (let i = 1; i < n; i++) mx = Math.max(mx, Math.abs(entry[i] - (entry[1] + m.ratio * (ft.t[i] - ft.t[1]))));
    m.maxErrMs = mx * 1000;
    m.nn = n;
  }
  tcache = m;
  return m;
}
export const bsearch = (arr, n, v) => { let lo = 0, hi = n - 1; if (v < arr[0]) return 0; while (lo < hi) { const k = (lo + hi + 1) >> 1; if (arr[k] <= v) lo = k; else hi = k - 1; } return lo; };
export function needFt(m) {
  if (!m.ft) throw new GameError(m.why || '편집기 초·박 변환을 쓸 수 없습니다. game= 또는 tile=을 쓰세요.');
  // a different tile count means the game shows other content than the file: editor/beat times would land wrongly
  if (m.why) throw new GameError(`${m.why}
편집기 초·박 변환을 믿을 수 없어 멈췄습니다. game_reload 뒤 다시 하거나 game= / tile=을 쓰세요.`);
}
/** editor seconds -> game seconds (piecewise linear over tiles, extrapolated with the overall ratio) */
export function e2g(m, e) {
  needFt(m); const t = m.ft.t, n = m.nn, E = m.entry;
  // before tile 1 (the countdown) the game's tile 0 sits at 0 s by convention, not on the song clock: extend the line
  // through tile 1 instead (the game clock is the song clock there too, measured with test_audioclock)
  if (e <= t[1]) return E[1] + (e - t[1]) * m.ratio;
  if (e >= t[n - 1]) return E[n - 1] + (e - t[n - 1]) * m.ratio;
  let i = bsearch(t, n, e); while (i + 1 < n && t[i + 1] === t[i]) i++;
  const dt = t[i + 1] - t[i];
  return dt > 0 ? E[i] + (e - t[i]) / dt * (E[i + 1] - E[i]) : E[i];
}
export function g2e(m, g) {
  if (!m.ft) return null; const t = m.ft.t, n = m.nn, E = m.entry;
  if (g <= E[1]) return t[1] + (g - E[1]) / m.ratio;   // see e2g
  if (g >= E[n - 1]) return t[n - 1] + (g - E[n - 1]) / m.ratio;
  let i = bsearch(E, n, g); while (i + 1 < n && E[i + 1] === E[i]) i++;
  const dg = E[i + 1] - E[i];
  return dg > 0 ? t[i] + (g - E[i]) / dg * (t[i + 1] - t[i]) : t[i];
}
export const tileOf = (m, g) => bsearch(m.entry, m.n, g);
export const beatOfE = (m, e) => (m.ft && e != null ? (e - m.ft.t[1]) * m.ft.bpm0 / 60 : null);
/** {editor|game|tile|beat} -> game seconds */
export async function toGame(m, kind, v) {
  v = Number(v);
  if (!Number.isFinite(v)) throw new GameError(`${kind} 값이 숫자가 아닙니다`);
  if (kind === 'game') return v;
  if (kind === 'tile') { const i = Math.round(v); if (i < 0 || i >= m.n) throw new GameError(`타일 번호 범위 밖: ${i} (0~${m.n - 1})`); return m.entry[i] + 0.001; }
  if (kind === 'editor') return e2g(m, v);
  if (kind === 'beat') { needFt(m); const { beatToSec } = await loadCore(); return e2g(m, beatToSec(m.ft, v)); }
  throw new GameError(`알 수 없는 시각 종류: ${kind}`);
}
// PACL2 accepts any time (it does not clamp), so say when a time lies outside the level's tiles
export function where(m, g) { const e = g2e(m, g), last = m.entry[m.n - 1]; return { game: g, editor: e, beat: beatOfE(m, e), tile: tileOf(m, g), past: g > last + 1 ? g - last : 0 }; }
export const f3 = (x) => (x == null || !Number.isFinite(+x) ? '-' : (+x).toFixed(3));
export const describe = (w) => `게임 ${f3(w.game)}초 · 편집기 ${f3(w.editor)}초${w.beat != null ? ` · 박 ${(+w.beat).toFixed(2)}` : ''} · 타일 ${w.tile}${w.past ? ` (주의: 마지막 타일보다 ${w.past.toFixed(1)}초 뒤, 레벨 범위 밖)` : ''}`;
export const tag = (w, i) => `${i != null ? `#${i + 1} ` : ''}E ${f3(w.editor)}S  B ${w.beat != null ? (+w.beat).toFixed(2) : '-'}  T ${w.tile}`;

/** one time from the arguments: {editor|game|tile|beat} or at; null = none given */
export function oneTime(a) {
  const ks = ['editor', 'game', 'tile', 'beat'].filter((k) => a[k] !== undefined && a[k] !== null && a[k] !== '');
  if (ks.length > 1) throw new GameError(`시각은 하나만: ${ks.join(', ')}`);
  if (ks.length && a.at) throw new GameError('at과 시각(editor/game/tile/beat)은 함께 쓸 수 없습니다');
  return ks.length ? { kind: ks[0], v: a[ks[0]] } : null;
}
/** a list of times: editor[] | game[] | tile[] | beats[] | from,to,count(,unit) */
export function manyTimes(a) {
  const ks = ['editor', 'game', 'tile', 'beats'].filter((k) => Array.isArray(a[k]) ? a[k].length : a[k] != null && a[k] !== '');
  if (ks.length > 1) throw new GameError(`시각 목록은 하나만: ${ks.join(', ')}`);
  if (ks.length) { const k = ks[0]; const v = Array.isArray(a[k]) ? a[k] : [a[k]]; return { kind: k === 'beats' ? 'beat' : k, list: v.map(Number) }; }
  if (a.from != null && a.to != null) {
    const n = Math.max(2, Math.min(32, Math.round(+a.count || 8))), unit = a.unit || 'editor';
    if (!['editor', 'game', 'tile', 'beat'].includes(unit)) throw new GameError('unit은 editor, game, tile, beat 중 하나');
    const list = Array.from({ length: n }, (_, i) => +a.from + (+a.to - +a.from) * i / (n - 1));
    return { kind: unit, list: unit === 'tile' ? list.map(Math.round) : list };
  }
  throw new GameError('시각 목록이 필요합니다: editor / game / tile / beats 배열, 또는 from·to·count');
}
export function widthArg(w, def) {
  if (w === undefined || w === null || w === '') return def;
  if (typeof w === 'string' && /^(full|original|원본)$/i.test(w)) return 'full';
  const n = Math.round(+w);
  if (!Number.isFinite(n) || n < 64 || n > 7680) throw new GameError('width는 64~7680 숫자 또는 "full"');
  return n;
}

export async function status() { return bridge('status'); }
export async function editorState(a) {
  const st = await status();
  if (!st.editor || !st.levelPath) throw new GameError('게임 편집기에 레벨이 열려 있지 않습니다. game_open(level)을 먼저 쓰세요.');
  if (a?.level && !samePath(a.level, st.levelPath)) throw new GameError(`게임에 열린 레벨은 ${st.levelPath} 입니다. ${a.level} 를 보려면 game_open을 쓰세요.`);
  return { st, m: await timeModel(st) };
}
