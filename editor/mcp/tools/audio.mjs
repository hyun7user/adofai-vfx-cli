// Song analysis tools (vfx audio): audio_analyze, audio_image.
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { STUDY, LEVEL, lvl, flag, opt } from '../lib/common.mjs';
import { runVfx } from '../lib/vfx-runner.mjs';

const AUDIO_VIEWS = ['section', 'energy', 'bands', 'onsets', 'sync'];
const BEATS = { type: 'string', description: '박 구간 "64-96"(끝 제외), 박 0 = 타일 1' };
const AUDIO_TOOLS = {
  audio_analyze: {
    description: '곡 분석(캐시): views 없이 요약(템포·구간표·LUFS), views로 section·energy·bands·onsets·sync. 연출은 드롭 시작·음역이 들어오는 박·강한 onset에 맞춘다. 박자 어긋남이 나오면 연출 전에 사용자에게 알린다. 뷰 설명: vfx_help topic="analyze".',
    props: {
      level: LEVEL, views: { type: 'array', items: { type: 'string', enum: AUDIO_VIEWS }, description: '보고 싶은 표 (없으면 요약)' },
      beats: BEATS, step: { type: 'number', description: 'energy 간격 박 (기본 1)' },
      min: { type: 'number', description: 'onsets 최소 세기 (기본 0.15)' }, limit: { type: 'number', description: '표 줄 수' },
      json: { type: 'boolean', description: 'JSON으로' }, no_cache: { type: 'boolean', description: '다시 분석' },
    }, required: ['level'],
  },
  audio_image: {
    description: '곡 분석 그림(PNG: 구간 띠·스펙트로그램·음역·LUFS·박자 검사·박/타일 눈금). 없으면 곡 전체, section이나 beats면 그 부분 확대.',
    props: {
      level: LEVEL, section: { type: 'string', description: '구간 번호 "3" 또는 이름 "drop2"("drop" = 모든 드롭)' }, beats: BEATS,
      width: { type: 'number', description: '가로 픽셀 400~4000' },
    }, required: ['level'],
  },
};
async function callAudio(name, a) {
  const level = lvl(a);
  if (name === 'audio_analyze') {
    const views = (a.views || []).map(String);
    for (const v of views) if (!AUDIO_VIEWS.includes(v)) throw new Error(`views에 없는 값: ${v} (${AUDIO_VIEWS.join(', ')})`);
    const args = ['audio', level, ...views.map((v) => '--' + v), ...opt(a.beats, 'beats'), ...opt(a.step, 'step'), ...opt(a.min, 'min'), ...opt(a.limit, 'limit'), ...flag(a.no_cache, 'no-cache'), ...flag(a.json, 'json')];
    const r = await runVfx(args, { timeoutMs: 300_000, lane: 'audio' });
    let body = r.out;
    if (a.json) try { body = JSON.stringify(JSON.parse(r.out), null, 1); } catch { /* keep */ }
    return { content: [{ type: 'text', text: (body || '(출력 없음)') + (r.err ? `\n[stderr]\n${r.err}` : '') }], isError: r.code !== 0 };
  }
  // audio_image
  const dir = await fsp.mkdtemp(path.join(os.tmpdir(), 'vfx-audio-img-'));
  try {
    const png = path.join(dir, 'song.png');
    const args = ['audio', level, '--json', '--png', png, ...opt(a.width, 'width')];
    if (a.section != null && a.section !== '') args.push('--zoom', String(a.section));
    else if (a.beats) args.push('--beats', String(a.beats));
    const r = await runVfx(args, { timeoutMs: 300_000, lane: 'audio' });
    let j = null; try { j = JSON.parse(r.out); } catch { /* error text */ }
    if (r.code !== 0 || !j?.ok) {
      const msg = j?.error ? `${j.error}${j.hint ? `\n고치는 법: ${j.hint}` : ''}` : (r.out || r.err || '그림을 만들지 못했습니다');
      return { content: [{ type: 'text', text: msg }], isError: true };
    }
    const zoomed = a.section != null && a.section !== '';
    const all = zoomed ? j.png.filter((p) => p.what !== '전체') : j.png, pics = all.slice(0, 4);
    const imgs = await Promise.all(pics.map(async (p) => ({ type: 'image', data: (await fsp.readFile(path.resolve(STUDY, p.file))).toString('base64'), mimeType: 'image/png' })));
    const secs = (j.sections || []).map((s) => `${s.n}:${s.name} ${s.startBeat}–${s.endBeat}박(T${s.startTile}) ${Math.round(s.conf * 100)}%`).join(' · ');
    const text = `${path.basename(level)} · ${pics.map((p) => `${p.what} 박 ${p.from}–${p.to}`).join(', ')}${all.length > pics.length ? ` (${all.length}장 중 ${pics.length}장)` : ''} · ${j.song.bpm} BPM · 박자 ${j.sync.verdict}${secs ? `\n구간: ${secs}` : ''}\n줄: SECTION(구간 띠) · SPECTRO(멜 스펙트로그램, 아래가 저음) · BANDS(빨강 저음·초록 중음·파랑 고음, 곡 최대 대비 dB) · ENERGY(노랑 LUFS, 회색 막대 박당 onset 수, 위쪽 눈금 = onset) · SYNC(초록 = 맞음, 빨강 = 15ms 이상 어긋남, 회색 = 판단 불가; 위 = 소리가 늦음) · 아래 B = 박, T = 타일`;
    return { content: [{ type: 'text', text }, ...imgs] };
  } finally { await fsp.rm(dir, { recursive: true, force: true }).catch(() => {}); }
}

export const tools = Object.fromEntries(Object.entries(AUDIO_TOOLS).map(([name, t]) => [name, { ...t, call: (a) => callAudio(name, a) }]));
