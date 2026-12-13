// Game tools (game_*): talk to the VfxBridge UMM mod in the running game (PACL2 timeline). The default way to check
// the screen; the web picture tools are an approximation for when the game is not running.
import path from 'node:path';
import { decodePng, encodePng, sheet, label, scale, blit, blank, meanDiff } from '../png.mjs';
import { LEVEL, IMG, lvl, textResult } from '../lib/common.mjs';
import {
  GameError, bridge, status, editorState, timeModel, virtWarn, samePath, fileCheck,
  toGame, where, describe, tag, f3, oneTime, manyTimes, widthArg,
} from '../lib/bridge.mjs';
import { gameRender } from './game-render.mjs';

const TIME_PROPS = {
  editor: { type: 'number', description: '편집기 초 (vfx_show 시간 열)' },
  game: { type: 'number', description: '게임 곡 시각 초 (PACL2 타임라인)' },
  tile: { type: 'number', description: '타일 번호' },
  beat: { type: 'number', description: '박 (0 = 타일 1)' },
};
const LIST = (d) => ({ type: 'array', items: { type: 'number' }, description: d });
const LIST_PROPS = {
  editor: LIST('편집기 초 목록'), game: LIST('게임 초 목록'), tile: LIST('타일 번호 목록'), beats: LIST('vfx 박 목록'),
  from: { type: 'number', description: '구간 시작 (unit 단위)' }, to: { type: 'number', description: '구간 끝' },
  count: { type: 'number', description: '장 수 2~32 (기본 8)' }, unit: { type: 'string', enum: ['editor', 'game', 'tile', 'beat'], description: 'from·to 단위 (기본 editor)' },
};
const WIDTH = (d) => ({ type: ['number', 'string'], description: `가로 픽셀 또는 "full" (기본 ${d})` });

const GAME_TOOLS = {
  game_status: {
    description: '게임(편집기 + PACL2 타임라인) 연결 상태: 열린 레벨, 지금·사용자 시각, 저장 안 한 변경, 편집기에서 선택한 타일, 시간 축 검사. 작업 시작 때 먼저 부른다.',
    props: { level: { type: 'string', description: '(선택) 이 파일이 열려 있는지' }, detail: { type: 'boolean', description: '원자료 JSON도' } }, required: [],
  },
  game_open: {
    description: '게임 편집기에 레벨을 연다(큰 레벨 10~20초). 저장 안 한 변경이 있으면 거절; force(그 변경이 사라짐)는 사용자 확인 후에만.',
    props: { level: LEVEL, force: { type: 'boolean', description: '저장 안 한 변경을 버림 (사용자 확인 후에만)' } }, required: ['level'],
  },
  game_reload: {
    description: 'vfx_*로 고친 뒤 부른다: 열린 레벨을 다시 읽고 원래 시각으로. 게임 편집기에 저장 안 한 변경이 있으면 거절; force(그 변경이 사라짐)는 사용자 확인 후에만.',
    props: { level: { type: 'string', description: '(선택) 고친 레벨 (열린 것과 다르면 거절)' }, force: { type: 'boolean', description: '저장 안 한 변경을 버림 (사용자 확인 후에만)' }, keep: { type: 'boolean', description: '원래 시각으로 (기본 true)' } }, required: [],
  },
  game_seek: {
    description: '게임 화면(PACL2 타임라인)을 그 시각으로 옮기고 다 그려질 때까지 기다린다. editor·game·tile·beat 중 하나, 또는 at="user".',
    props: { ...TIME_PROPS, at: { type: 'string', enum: ['user'], description: 'user = 사용자가 마지막으로 옮긴 시각' } }, required: [],
  },
  game_capture: {
    description: '화면 확인의 기본: 진짜 게임 화면 PNG(필터·Bloom·장식·카메라). 시각을 주면 옮겨 찍고 되돌린다; at="user"면 사용자가 보는 시각("여기"). 찍기 전에 vfx_state_at으로 상태를 먼저 본다. 행성은 안 그려진다(game_playstrip).',
    props: { ...TIME_PROPS, at: { type: 'string', enum: ['user', 'current'], description: 'user | current(기본)' }, width: WIDTH(960), ui: { type: 'boolean', description: '편집기 UI까지' }, restore: { type: 'boolean', description: '찍은 뒤 원래 시각으로 (기본 true)' } }, required: [],
  },
  game_strip: {
    description: '여러 시각을 찍어 라벨 붙은 컷 시트 한 장으로(최대 32장, 장당 0.1~0.2초). 시각 목록 하나 또는 from·to·count. 끝나면 원래 시각으로.',
    props: { ...LIST_PROPS, width: WIDTH(480), cols: { type: 'number', description: '열 수 (기본 4)' }, sheet: { type: 'boolean', description: '한 장으로 (기본 true)' } }, required: [],
  },
  game_playstrip: {
    description: '보조: 타일 0부터 실제 재생하며 찍는다(곡 길이만큼 실시간). 행성(ScalePlanets·ScaleRadius·행성 색) 확인용.',
    props: { ...LIST_PROPS, width: WIDTH(480), cols: { type: 'number' }, sheet: { type: 'boolean' } }, required: [],
  },
  game_render: {
    description: '구간을 영상으로(곡 소리 포함, 행성 없음). 기본 hq(mp4); 보여 줄 것은 share, 크기 제한은 target, lossless는 사용자가 원할 때만. estimate=true로 용량을 먼저 본다. 렌더 중엔 다른 게임 도구가 거절되고 cancel=true로 멈춘다. 옵션: vfx_help topic="game".',
    props: {
      from: { type: 'number', description: '구간 시작 (unit 기준)' }, to: { type: 'number', description: '구간 끝' },
      unit: { type: 'string', enum: ['editor', 'game', 'beat', 'tile'], description: 'from·to 단위 (기본 editor)' },
      mode: { type: 'string', enum: ['lossless', 'hq', 'share', 'target'], description: 'hq(기본) | share | target | lossless' },
      target_mb: { type: 'number', description: 'target: 최종 크기 상한 MB' },
      codec: { type: 'string', enum: ['av1', 'h264', 'hevc'], description: 'share: h264(기본)·hevc·av1(폰 재생 안 될 수 있음) / target: hevc(기본)·h264' },
      denoise: { type: 'string', enum: ['none', 'light', 'strong'], description: '노이즈 제거 (화면이 바뀜, 기본 none)' },
      estimate: { type: 'boolean', description: '예상 용량·시간만 (렌더 안 함)' },
      force: { type: 'boolean', description: '예상 용량이 남은 디스크 80%를 넘어도' },
      fps: { type: 'number', description: '30 | 60 (기본 60)' },
      width: { description: '1280 | 1920(기본) | 3840 | "full"', anyOf: [{ type: 'number' }, { type: 'string' }] },
      audio: { type: 'boolean', description: '곡 소리 (기본 true)' },
      out: { type: 'string', description: '파일 경로 (기본 work/render/…)' },
      crf: { type: 'number', description: 'hq·share 화질 값 (낮을수록 좋고 큼)' },
      preset: { type: 'string', description: 'hq·share 인코더 속도' },
      thumbs: { type: 'number', description: '썸네일 수 (기본 8)' },
      cancel: { type: 'boolean', description: '진행 중인 렌더를 멈춤' },
    }, required: [],
  },
};

async function statusText(a) {
  const st = await status();
  const L = [];
  L.push(`게임 연결: 됨 (VfxBridge ${st.bridge}) · 화면 ${st.scene}${st.busy ? ` · 처리 중인 명령: ${st.busy}` : ''}${st.focused ? '' : ' · 게임 창이 뒤에 있음(동작에는 지장 없음)'}`);
  if (!st.editor || !st.levelPath) {
    L.push('편집기에 레벨이 열려 있지 않습니다 → game_open(level).');
  } else {
    L.push(`레벨: ${st.levelPath}`);
    L.push(`  타일 ${st.tiles} · 저장 안 한 변경 ${st.unsaved ? '있음 (game_reload가 거절함)' : '없음'}${st.playMode ? ' · 지금 재생 중' : ''}${st.loading ? ' · 불러오는 중' : ''}${st.noticePopup ? ' · 게임 화면에 편집기 알림 창이 떠 있음(사람의 클릭을 막음, game_reload가 닫음)' : ''}`);
    L.push(`  선택한 타일: ${selText(st.selection)}`);
    let m = null; try { m = await timeModel(st); } catch (e) { L.push(`  시간 축: 읽지 못함 — ${e.message}`); }
    const p = st.pacl2 || {};
    if (p.ok) {
      L.push(`PACL2 ${p.version}: 타임라인 ${p.timeline ? '켜짐' : '꺼짐'} · 카메라 줌 고정 ${p.cameraZoomLock ? '켜짐' : '꺼짐'}${p.pending ? ` · 갱신 대기 ${p.pending}` : ''}`);
      if (m) L.push(`  지금 화면: ${describe(where(m, p.game))}`);
    } else L.push(`PACL2 ${p.version || ''}: 시점 이동·캡처를 쓸 수 없음 — ${p.error || '알 수 없음'}`);
    if (st.user?.game != null && m) L.push(`사용자가 마지막으로 직접 옮긴 시각: ${describe(where(m, st.user.game))} (${new Date(st.user.at).toLocaleTimeString('ko-KR')})`);
    else L.push('사용자가 타임라인을 직접 옮긴 기록 없음 (at="user"는 지금 화면을 씀)');
    if (m) {
      L.push(`시간 축: 게임 초 = 편집기 초 + ${f3(m.entry[1] - (m.ft ? m.ft.t[1] : 0))} (타일 1 기준)${m.pitch != null ? ` · pitch ${m.pitch}%` : ''}`);
      if (m.ft) L.push(`  검사: 타일 ${m.nn}개에서 게임 시계와 편집기 시계의 직선 관계 오차 최대 ${m.maxErrMs.toFixed(3)}ms, 비율 ${m.ratio.toFixed(6)}${m.maxErrMs > 2 ? ' → 타일마다 변환하므로 도구는 정확하지만, 단순 덧셈으로는 틀림' : ' (정상)'}`);
      if (m.why) L.push(`  주의: ${m.why}`);
    }
  }
  if (a.level) {
    if (st.levelPath && !samePath(a.level, st.levelPath)) L.push(`주의: 게임에 열린 레벨은 위 파일입니다. ${a.level} 를 보려면 game_open을 쓰세요.`);
    const w = virtWarn(path.resolve(String(a.level))); if (w) L.push(w);
  }
  const fc = await fileCheck(st); if (fc) L.push(fc);
  if (a.detail) L.push('\n' + JSON.stringify(st, null, 1));
  return { content: [{ type: 'text', text: L.join('\n') }] };
}

/** the editor's tile selection (VfxBridge 0.2.0+): none / one / a range / a list */
function selText(sel) {
  if (!sel) return '알 수 없음 (VfxBridge 0.2.0 이상에서 나옴)';
  if (!sel.count) return '없음';
  if (sel.count === 1) return `타일 ${sel.first}`;
  if (sel.contiguous) return `타일 ${sel.first}~${sel.last} (${sel.count}개)`;
  const t = sel.tiles || [];
  return `${sel.count}개: ${t.slice(0, 12).join(', ')}${sel.count > 12 ? ' …' : ''} (${sel.first}~${sel.last} 사이)`;
}

/** pictures from the mod -> one labelled sheet (default) or one image per time with a text label */
function pictures(items, labels, a, cellDefault) {
  const out = [];
  if (a.sheet === false) { items.forEach((it, i) => { out.push({ type: 'text', text: labels[i] }); out.push(IMG(it.png)); }); return out; }
  const imgs = items.map((it) => decodePng(Buffer.from(it.png, 'base64')));
  // width "full" keeps each picture as is, but a sheet of many full-size cells gets huge: cells stay at most 960 wide
  const cw = Math.min(...imgs.map((im) => im.w)), cell = Math.min(960, typeof cellDefault === 'number' ? Math.min(cellDefault, cw) : cw);
  const sh = sheet(imgs, items.map((_, i) => labels.tags[i]), { cellW: cell, cols: Math.max(1, Math.round(+a.cols || 4)) });
  out.push(IMG(encodePng(sh)));
  return out;
}

/** the editor's own popup after loading (e.g. files it could not load), closed by the mod with its OK button */
const noticeText = (t) => {
  if (!t) return '';
  const s = String(t).replace(/<[^>]+>/g, '').replace(/\s+/g, ' ').trim();
  return `게임 편집기 알림(모드가 확인을 눌러 닫음): ${s.length > 400 ? `${s.slice(0, 400)} … (전체 ${s.length}자)` : s}`;
};

async function callGame(name, a, ctx) {
  const text = textResult;
  if (name === 'game_status') return statusText(a);
  if (name === 'game_render' && a.cancel) {
    const r = await bridge('render_cancel');
    return text(r.cancelling ? '렌더를 멈추는 중입니다(지금 프레임을 마치고 멈추며, 만들던 파일은 지웁니다).' : '진행 중인 렌더가 없습니다.');
  }
  if (name === 'game_open') {
    const level = lvl(a);
    const w0 = virtWarn(level);
    const r = await bridge('open', { path: level, force: a.force ? 1 : undefined });
    const st = await status(); const m = await timeModel(st).catch(() => null);
    return text([`열었습니다: ${r.levelPath} (타일 ${r.tiles}, ${(+r.seconds).toFixed(1)}초)`, `PACL2 준비: ${r.pacl2Setup || '이미 켜져 있음'}${r.warning ? ` · ${r.warning}` : ''}`,
      m ? `시간 축: 게임 초 = 편집기 초 + ${f3(m.entry[1] - (m.ft ? m.ft.t[1] : 0))}${m.ft ? ` (타일별 검사 오차 최대 ${m.maxErrMs.toFixed(3)}ms)` : ''}` : '', noticeText(r.gameNotice), w0 || await fileCheck(st)].filter(Boolean).join('\n'));
  }
  if (name === 'game_reload') {
    const st = await status();
    if (!st.editor || !st.levelPath) throw new GameError('게임 편집기에 레벨이 열려 있지 않습니다. game_open(level)을 쓰세요.');
    if (a.level && !samePath(a.level, st.levelPath)) throw new GameError(`게임에 열린 레벨은 ${st.levelPath} 입니다. ${a.level} 를 보려면 game_open을 쓰세요.`);
    const r = await bridge('reload', { force: a.force ? 1 : undefined, keep: a.keep === false ? 0 : undefined });
    const st2 = await status(); const m = await timeModel(st2).catch(() => null);
    const notes = [`다시 불러왔습니다: ${r.levelPath} (타일 ${r.tiles}, ${(+r.seconds).toFixed(2)}초)`];
    if (r.restoredTo && m) notes.push(`타임라인: ${describe(where(m, r.restoredTo.game))}`);
    if (r.warning) notes.push(`주의: ${r.warning}`);
    if (r.pacl2Setup) notes.push(`PACL2 준비: ${r.pacl2Setup}`);
    if (r.gameNotice) notes.push(noticeText(r.gameNotice));
    const fc = await fileCheck(st2); if (fc) notes.push(fc);
    return text(notes.join('\n'));
  }
  const { st, m } = await editorState(null);
  if (name === 'game_seek') {
    const t = oneTime(a);
    if (!t && a.at !== 'user') throw new GameError('editor, game, tile, beat 중 하나 또는 at="user"가 필요합니다.');
    const q = t ? { game: await toGame(m, t.kind, t.v) } : { at: 'user' };
    const r = await bridge('seek', q);
    return text(`옮김: ${describe(where(m, r.at.game))}${r.at.note ? ` (${r.at.note})` : ''}${r.warning ? `\n주의: ${r.warning}` : ''}`);
  }
  if (name === 'game_capture') {
    const t = oneTime(a);
    const q = t ? { game: await toGame(m, t.kind, t.v) } : a.at === 'user' ? { at: 'user' } : {};
    const w = widthArg(a.width, 960);
    const r = await bridge('capture', { ...q, width: w === 'full' ? 'full' : w, ui: a.ui ? 1 : undefined, restore: a.restore === false ? 0 : undefined });
    const wh = where(m, r.at.game);
    return text(`게임 화면(PACL2 타임라인) ${r.width}×${r.height} · ${describe(wh)}${r.at.note ? ` (${r.at.note})` : ''} · ${path.basename(st.levelPath)}${r.warning ? `\n주의: ${r.warning}` : ''}`, [IMG(r.png)]);
  }
  if (name === 'game_strip' || name === 'game_playstrip') {
    const { kind, list } = manyTimes(a);
    if (list.length > 32) throw new GameError('한 번에 32장까지');
    const games = []; for (const v of list) games.push(await toGame(m, kind, v));
    const w = widthArg(a.width, 480);
    const play = name === 'game_playstrip';
    const r = play
      ? await bridge('playstrip', { game: games.map((g) => g.toFixed(6)).join(','), width: w }, Math.max(...games) / Math.max(0.1, (+m.pitch || 100) / 100) + 120)   // playback runs at the level's pitch
      : await bridge('strip', { game: games.map((g) => g.toFixed(6)).join(','), width: w }, 40 + 5 * games.length);
    const ws = r.images.map((it) => where(m, play ? it.game : it.at.game));
    const lines = ws.map((x, i) => `${i + 1}. ${describe(x)}${r.images[i].warning ? ` (주의: ${r.images[i].warning})` : ''}${play && r.images[i].playerTile >= 0 ? ` · 행성 위치 타일 ${r.images[i].playerTile}` : ''}`);
    const labels = Object.assign(lines.slice(), { tags: ws.map((x, i) => tag(x, i)) });
    const head = play
      ? `실제 재생 캡처 ${r.captured}/${games.length}장 (${(+r.seconds).toFixed(0)}초 걸림)\n${r.note}`
      : `게임 화면(PACL2 타임라인) ${r.images.length}장${a.sheet === false ? '' : ', 컷 시트(왼쪽 위부터 시간순, 라벨 E=편집기 초 B=박 T=타일)'}`;
    return text(`${head}\n${lines.join('\n')}`, pictures(r.images, labels, a, typeof w === 'number' ? w : null));
  }
  if (name === 'game_render') return gameRender(a, st, m, ctx);
  throw new GameError(`알 수 없는 게임 도구: ${name}`);
}

export const tools = Object.fromEntries(Object.entries(GAME_TOOLS).map(([name, t]) => [name, { ...t, call: (a, ctx) => callGame(name, a, ctx) }]));
