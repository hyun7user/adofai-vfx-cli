// 출시 전 검사 테스트 — 남의 맵 없이 합성 레벨만 쓴다(vfx new 로 만든 빈 레벨 + 테스트가 만든 이벤트).
//   node tests/releasecheck.test.ts
// 1) 순정 플레이: requiredMods · PACL2 이벤트(이름·번호) · 모르는 이벤트 · 모르는 필드 · 순정 예외(Checkpoint)
// 2) 광과민성: 초당 2·3·4회 Flash, 빨강, Invert 토글, 같은 순간 묶기, 타일 0 시작 상태, RepeatEvents, 깜빡임 필터,
//    느린 페이드, 경고 문구, 임계값 export(SAFETY 와 같은 값)
// 3) AI 사용: 도구/바깥 걸음 배정, Major/Minor/No AI, 질문 칸, 이미지(deco-gen), 음악, 공개 문구, 단계 차이
// 4) 도구 통합: vfx new → vfx add(도구) → 바깥 편집(파일 직접 저장 흉내) → vfx add → release-check.ts 가 걸음을 잇는지,
//    보고서 두 파일, work/ 밖 레벨 폴더에 쓰지 않는 안전장치
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import {
  vanillaCheck, photoCheck, photoChanges, flashWindows, gradeWindow, warningText, aiUsage, releaseCheck, renderMarkdown,
  loadLevel, PHOTO, mergeChanges, fieldOf, luminance, isRed,
} from '../src/core/releasecheck.ts';
import { SAFETY } from '../src/core/accents.ts';
import { AdofaiDoc } from '../src/core/doc.ts';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ED = path.resolve(HERE, '..');
const VFX = path.join(ED, 'cli/vfx.ts'), RC = path.join(ED, 'tools/release-check.ts');
let fail = 0, n = 0;
const ok = (c: boolean, msg: string) => { n++; console.log((c ? 'ok   ' : 'FAIL ') + msg); if (!c) fail++; };
const run = (bin: string, ...args: string[]) => spawnSync(process.execPath, [bin, ...args], { encoding: 'utf8', maxBuffer: 1 << 26 });

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'releasecheck-'));
try {
  // ---------------------------------------------------------------- fixture: vfx new 의 빈 레벨에서 설정만 빌린다
  const baseFile = path.join(tmp, 'base', 'level.adofai');
  const nr = run(VFX, 'new', baseFile, '--floors', '80', '--bpm', '120');
  ok(nr.status === 0 && fs.existsSync(baseFile), 'fixture: vfx new 로 빈 레벨(타일 80, BPM 120)');
  const BASE = new AdofaiDoc(fs.readFileSync(baseFile, 'utf8'));
  /** 합성 레벨 텍스트: 일자 트랙(1박 = 0.5초 @120), actions·decorations·settings 덮어쓰기 */
  const lvl = (actions: any[], st: Record<string, any> = {}, decorations: any[] = [], floors = 80) =>
    JSON.stringify({ angleData: Array(floors).fill(0), settings: { ...BASE.settings, ...st }, actions, decorations }, null, 1);
  const flash = (floor: number, o: Record<string, any> = {}) => ({ floor, eventType: 'Flash', duration: 0.5, plane: 'Foreground', startColor: 'ffffff', startOpacity: 80, endColor: 'ffffff', endOpacity: 0, angleOffset: 0, ease: 'Linear', eventTag: '', ...o });

  // ---------------------------------------------------------------- 1) 순정 플레이
  {
    const v0 = vanillaCheck(new AdofaiDoc(lvl([flash(4), { floor: 3, eventType: 'Checkpoint' }])));
    ok(v0.verdict === 'ok' && v0.findings.length === 0, `순정 레벨(Flash·Checkpoint) → 순정 OK (${v0.findings.length}개)`);
    // the vanilla list is the game's event list (gameevents.json), not a fixed set: KillPlayer / SetFloorIcon, and a field only the game knows
    const vg = vanillaCheck(new AdofaiDoc(lvl([{ floor: 3, eventType: 'KillPlayer' }, { floor: 4, eventType: 'SetFloorIcon' },
      { floor: 5, eventType: 'RecolorTrack', trackTextureScale: 1 }])));
    ok(vg.verdict === 'ok' && !vg.findings.some((f) => f.kind === 'unknownEvent' || f.kind === 'unknownField'),
      `게임 이벤트 목록에 있는 KillPlayer·SetFloorIcon·RecolorTrack.trackTextureScale → 순정 OK (${vg.findings.map((f) => f.what).join(', ') || '없음'})`);
    const v1 = vanillaCheck(new AdofaiDoc(lvl([
      flash(4, { zzzUnknown: 1 }),
      { floor: 2, eventType: 'KeyLimiter', angleOffset: 0 },
      { floor: 5, eventType: 'Program', angleOffset: 0, script: 'x = 1' },
      { floor: 6, eventType: 'FooBarEvent', angleOffset: 0 },
      { floor: 7, eventType: 33333340, angleOffset: 0 },
    ], { requiredMods: ['PACL2'] })));
    const kinds = new Set(v1.findings.map((f) => f.kind));
    ok(v1.verdict === 'risk', `모드 요소가 있으면 숨김 처리 위험 (${v1.label})`);
    ok(['requiredMods', 'pacl2Event', 'unknownEvent', 'unknownField'].every((k) => kinds.has(k as any)), `근거 종류: ${[...kinds].join(', ')}`);
    ok(v1.findings.find((f) => f.kind === 'unknownField')?.level === 'warn', '모르는 필드는 위험이 아니라 주의');
    ok(v1.findings.some((f) => f.kind === 'pacl2Event' && f.what === '33333340'), 'PACL2 번호 eventType(33333333~)도 잡음');
    ok(v1.findings[0].kind === 'requiredMods', 'requiredMods 가 맨 앞');
    const v2 = vanillaCheck(new AdofaiDoc(lvl([{ floor: 2, eventType: 'KeyLimiter', angleOffset: 0 }])));
    ok(v2.verdict === 'risk' && v2.requiredMods.length === 0, 'requiredMods 없이 KeyLimiter 만 있어도 위험');
  }

  // ---------------------------------------------------------------- 2) 광과민성
  {
    ok(PHOTO.maxFlashesPerSec === 3 && PHOTO.maxFlashesPerSec === SAFETY.maxFlashPerSec && PHOTO.flashMinOpacity === SAFETY.flashCountMin, '임계값이 accents.ts SAFETY 와 같음 (초당 3회, 불투명도 10)');
    ok(Math.abs(luminance('ffffff') - 1) < 1e-9 && luminance('000000') === 0 && isRed('ff0000') && !isRed('ff8080'), '휘도·빨강 판정');
    const range = (a: number, b: number) => Array.from({ length: b - a + 1 }, (_, i) => a + i);
    // 초당 2회 (매 박 = 0.5초): 2초면 낮음, 큰 섬광이 3초 넘게 이어지면 주의
    const p2 = photoCheck(loadLevel(lvl(range(2, 5).map((f) => flash(f)))));
    ok(p2.grade === 'low' && p2.stats.maxPerSec === 2 && p2.segments.length === 0 && !p2.warnRecommended, `초당 2회 2초 → 낮음 (최대 ${p2.stats.maxPerSec})`);
    const p2l = photoCheck(loadLevel(lvl(range(2, 12).map((f) => flash(f)))));
    ok(p2l.grade === 'mid' && p2l.segments[0]?.reason.includes('이어짐'), `초당 2회 큰 섬광 5초 → 주의 (${p2l.segments[0]?.reason})`);
    const p2w = photoCheck(loadLevel(lvl(range(2, 12).map((f) => flash(f, { startOpacity: 30 })))));
    ok(p2w.grade === 'low', `초당 2회라도 약한(30%) 섬광은 낮음 (${p2w.gradeLabel})`);
    // 초당 4회 (반 박마다)
    const p4 = photoCheck(loadLevel(lvl(range(2, 12).flatMap((f) => [flash(f), flash(f, { angleOffset: 90 })]))));
    ok(p4.grade === 'high' && p4.stats.maxPerSec === 4 && p4.warnRecommended, `초당 4회 → 위험 (최대 ${p4.stats.maxPerSec})`);
    const s4 = p4.segments[0];
    ok(p4.segments.length === 1 && s4.from.tile === 2 && s4.from.beat === 1 && Math.abs(s4.from.sec - 0.5) < 1e-6, `위험 구간 위치: 초 ${s4?.from.sec} · 박 ${s4?.from.beat} · 타일 ${s4?.from.tile}`);
    ok(s4.to.beat >= 11 && s4.to.beat <= 13.5, `위험 구간 끝 박 ${s4?.to.beat}`);
    ok(!!p4.warning && p4.warning.ko.includes('광과민성') && /seizure/i.test(p4.warning.en), '경고 문구 초안(한국어·영어)');
    ok(p4.reasons.some((r) => r.includes('seizureWarning')), 'settings.seizureWarning 이 꺼져 있으면 켜기 권장');
    // 초당 정확히 3회 (BPM 180, 매 박) → 주의
    const p3 = photoCheck(loadLevel(lvl(range(2, 12).map((f) => flash(f)), { bpm: 180 })));
    ok(p3.grade === 'mid' && p3.stats.maxPerSec === 3, `초당 3회(WCAG 경계) → 주의 (최대 ${p3.stats.maxPerSec})`);
    // 빨강 초당 4회
    const pr = photoCheck(loadLevel(lvl(range(2, 8).flatMap((f) => [flash(f, { startColor: 'ff0000', endColor: 'ff0000' }), flash(f, { angleOffset: 90, startColor: 'ff0000', endColor: 'ff0000' })]))));
    ok(pr.grade === 'high' && pr.stats.maxRedPerSec === 4 && pr.segments[0].maxRedPerSec === 4, `빨강 섬광 초당 4회 → 위험 (빨강 최대 ${pr.stats.maxRedPerSec})`);
    ok(gradeWindow({ fromSec: 0, flashes: 2, red: 2, big: 0, kinds: ['flash'] }) === 'mid', '빨강 초당 2회 → 주의 (gradeWindow)');
    ok(gradeWindow({ fromSec: 0, flashes: 3.5, red: 0, big: 0, kinds: ['flash'] }) === 'high' && gradeWindow({ fromSec: 0, flashes: 1, red: 0, big: 0, kinds: [] }) === 'low', 'gradeWindow 경계');
    // Invert 토글: 45°(0.125초)마다 켬·끔 → 초당 8번 변화 × 0.5 = 섬광 4
    const inv = range(2, 9).flatMap((f) => [0, 45, 90, 135].map((d, i) => ({ floor: f, eventType: 'SetFilter', filter: 'Invert', enabled: i % 2 === 0, intensity: 100, duration: 0, disableOthers: false, angleOffset: d, ease: 'Linear', eventTag: '' })));
    const pi = photoCheck(loadLevel(lvl(inv)));
    ok(pi.grade === 'high' && pi.stats.maxPerSec === 4 && (pi.stats.byKind.filter || 0) > 0, `Invert 빠른 토글 → 위험 (최대 ${pi.stats.maxPerSec})`);
    // 같은 순간 Flash + Bloom 은 한 번으로
    const both = range(2, 6).flatMap((f) => [flash(f), { floor: f, eventType: 'Bloom', enabled: f % 2 === 0, threshold: 10, intensity: 200, color: 'ffffff', duration: 0, ease: 'Linear', angleOffset: 0, eventTag: '' }]);
    const pb = photoCheck(loadLevel(lvl(both)));
    ok(pb.stats.counted > pb.stats.transitions && pb.stats.maxPerSec === 2, `같은 순간 변화 묶기 (변화 ${pb.stats.counted} → ${pb.stats.transitions}번, 최대 ${pb.stats.maxPerSec})`);
    const mg = mergeChanges([{ sec: 1, mag: 0.3, w: 0.5, red: false, kind: 'bloom', what: 'a', floor: 1 }, { sec: 1.01, mag: 0.8, w: 1, red: true, kind: 'flash', what: 'b', floor: 1 }]);
    ok(mg.length === 1 && mg[0].mag === 0.8 && mg[0].w === 1 && mg[0].red && mg[0].kind === 'bloom+flash', 'mergeChanges: 큰 값·빨강·종류 합침');
    // 타일 0 의 시작 상태는 세지 않음
    const p0 = photoChanges(loadLevel(lvl([{ floor: 0, eventType: 'CustomBackground', color: 'ffffff', bgImage: 'bg.png', imageColor: 'ffffff', parallax: [100, 100], bgDisplayMode: 'FitToScreen', imageSmoothing: true, lockRot: false, loopBG: false, scalingRatio: 100, angleOffset: 0, eventTag: '' }, flash(0)])));
    ok(p0.changes.length === 0, `타일 0 의 배경·Flash 는 시작 상태 (변화 ${p0.changes.length})`);
    // RepeatEvents: 반 박 간격 7번 반복 → 초당 4회
    const rep = [flash(2, { eventTag: 'rep' }), { floor: 2, eventType: 'RepeatEvents', repeatType: 'Beat', repetitions: 7, floorCount: 1, interval: 0.5, gapLength: 0, tag: 'rep', executeOnCurrentFloor: false }];
    const pre = photoCheck(loadLevel(lvl(rep)));
    ok(pre.grade === 'high' && pre.stats.counted === 8, `RepeatEvents 를 풀어 셈 (변화 ${pre.stats.counted}, ${pre.gradeLabel})`);
    // 강한 깜빡임 필터
    const psy = [2, 10].map((f, i) => ({ floor: f, eventType: 'SetFilterAdvanced', filter: 'CameraFilterPack_FX_Psycho', enabled: i === 0, disableOthers: false, duration: 0, ease: 'Linear', filterProperties: '', plane: 'Foreground', targetType: 'Camera', targetTag: '', angleOffset: 0, eventTag: '' }));
    const pp = photoCheck(loadLevel(lvl(psy)));
    ok(pp.grade === 'mid' && pp.flickers.length === 1 && pp.flickers[0].from.tile === 2 && pp.flickers[0].to.tile === 10, `깜빡임 필터 FX_Psycho 켜짐 → 주의 (타일 ${pp.flickers[0]?.from.tile}~${pp.flickers[0]?.to.tile})`);
    // 느린 페이드 하나 / 약한 Flash
    const ps = photoCheck(loadLevel(lvl([flash(4, { startOpacity: 100, duration: 8 }), flash(20, { startOpacity: 5, duration: 8 })])));
    ok(ps.stats.counted === 1 && ps.grade === 'low', `느린 페이드 1개 → 섬광 1, 약한 Flash(5%) 는 안 셈 (${ps.stats.counted})`);
    const pn = photoCheck(loadLevel(lvl([])));
    ok(pn.grade === 'none' && pn.warning === null && warningText('none') === null, '변화 없음 → 없음, 경고 없음');
    ok(flashWindows([]).length === 0, 'flashWindows 빈 입력');
  }

  // ---------------------------------------------------------------- 3) AI 사용
  {
    const chartEv = { floor: 10, eventType: 'SetSpeed', speedType: 'Bpm', beatsPerMinute: 120, bpmMultiplier: 1, angleOffset: 0 };
    const O = lvl([chartEv, flash(30), flash(31)], { songFilename: 'song.ogg' });
    const T1 = lvl([chartEv, flash(30), flash(31), flash(40), flash(41), flash(42), flash(43), { floor: 1, eventType: 'EditorComment', comment: '[direct] M1', angleOffset: 0 }], { songFilename: 'song.ogg' });
    const sf = { floor: 50, eventType: 'SetFilter', filter: 'Grayscale', enabled: true, intensity: 100, duration: 0, disableOthers: false, angleOffset: 0, ease: 'Linear', eventTag: '' };
    const F = lvl([chartEv, flash(30), flash(31), flash(41), flash(42), flash(43), sf], { songFilename: 'song.ogg' });
    const a = aiUsage({ final: F, original: O, originalSource: 'test', transitions: [{ by: 'tool', before: O, after: T1, cmd: 'vfx batch' }, { by: 'outside', before: T1, after: F }] });
    const fx = a.fields.find((f) => f.field === 'effects')!;
    ok(fx.counts!.added.tool === 3 && fx.counts!.added.outside === 1 && fx.counts!.toolRemovedByOutside === 1 && fx.counts!.kept === 2, `이펙트 배정: 도구 ${fx.counts!.added.tool} · 바깥 ${fx.counts!.added.outside} · 사람이 지운 도구 것 ${fx.counts!.toolRemovedByOutside} · 원본 ${fx.counts!.kept}`);
    ok(fx.suggestion === 'major' && fx.aiShare === 0.75 && !fx.question, `도구 75% → Major (${fx.tag})`);
    ok(fieldOf({ eventType: 'EditorComment' }, 'act') === null && fieldOf({ eventType: 'SetSpeed' }, 'act') === 'chart' && fieldOf({ eventType: 'Program' }, 'act') === 'code' && fieldOf({}, 'deco') === 'decorations', 'fieldOf: 편집기 메모 제외, 채보·코딩·장식');
    ok(a.fields.find((f) => f.field === 'chart')!.suggestion === 'none' && !a.fields.find((f) => f.field === 'chart')!.question, '채보는 원본 그대로 → No AI');
    const mu = a.fields.find((f) => f.field === 'music')!;
    ok(mu.question && !!mu.ask && mu.ask.includes('song.ogg'), '음악은 늘 질문 칸');
    ok(a.overall.question && a.overall.suggestion === 'major', `전체: 정해진 것 중 최고 Major, 질문 칸 있음 (${a.overall.tag})`);
    ok(a.disclosure.ko.includes('이펙트: Major AI use') && a.disclosure.en.includes('Effects (VFX): Major AI use') && a.disclosure.ko.includes('[사람이 선택'), '공개 문구 초안: 정해진 분야 + 선택 자리');
    ok(a.disclaimer.includes('사람이 정한다'), '단정하지 않는다는 문구');
    // 바깥 편집만 → No AI / 도구 1 · 바깥 3 → Minor
    const H1 = lvl([chartEv, flash(30), flash(31), flash(60)], { songFilename: 'song.ogg' });
    const b = aiUsage({ final: H1, original: O, transitions: [{ by: 'outside', before: O, after: H1 }] }).fields.find((f) => f.field === 'effects')!;
    ok(b.suggestion === 'none' && !b.question, `바깥 편집만 → No AI (${b.tag})`);
    const M1 = lvl([chartEv, flash(30), flash(31), flash(60)], { songFilename: 'song.ogg' }), M2 = lvl([chartEv, flash(30), flash(31), flash(60), flash(61), flash(62), flash(63)], { songFilename: 'song.ogg' });
    const c = aiUsage({ final: M2, original: O, transitions: [{ by: 'tool', before: O, after: M1 }, { by: 'outside', before: M1, after: M2 }] }).fields.find((f) => f.field === 'effects')!;
    ok(c.suggestion === 'minor' && c.aiShare === 0.25, `도구 25% → Minor (${c.tag})`);
    // 기록 없음: 원본과 현재만 → 모름 → 질문
    const d = aiUsage({ final: M2, original: O }).fields.find((f) => f.field === 'effects')!;
    ok(d.question && d.counts!.added.unknown === 4, '편집 기록이 없으면 이펙트도 질문 칸');
    const e = aiUsage({ final: M2 });
    ok(e.fields.find((f) => f.field === 'effects')!.question && e.basis.notes.some((x) => x.includes('원본을 찾지 못함')), '원본이 없으면 질문 칸 + 메모');
    // 이미지: deco-gen 이 만든 것만 → 정해짐, 출처 모를 이미지 → 질문
    const deco = (img: string) => ({ floor: 0, eventType: 'AddDecoration', decorationImage: img, position: [0, 0], relativeTo: 'Camera', pivotOffset: [0, 0], rotation: 0, scale: [100, 100], tile: [1, 1], color: 'ffffffff', opacity: 100, depth: -1, parallax: [0, 0], tag: 'd', imageSmoothing: true, components: '' });
    const I1 = lvl([], {}, [deco('deco/a.png')]);
    const im = aiUsage({ final: I1, original: lvl([]), transitions: [{ by: 'tool', before: lvl([]), after: I1 }], decoGenImages: ['deco/a.png'] }).fields.find((f) => f.field === 'images')!;
    ok(im.suggestion === 'major' && !im.question, `deco-gen 이미지만 → ${im.tag}`);
    const I2 = lvl([], {}, [deco('deco/a.png'), deco('x.png')]);
    const im2 = aiUsage({ final: I2, original: lvl([]), decoGenImages: ['deco/a.png'] }).fields.find((f) => f.field === 'images')!;
    ok(im2.question && im2.reasons.some((r) => r.includes('x.png')), '출처 모를 이미지 → 질문 칸');
    ok(aiUsage({ final: lvl([], { songFilename: '' }), original: lvl([], { songFilename: '' }) }).fields.find((f) => f.field === 'music')!.suggestion === 'na', '곡이 없으면 음악은 해당 없음');
    // 단계 차이
    const st = aiUsage({ final: F, original: O, stages: [{ name: '00-copy', text: O }, { name: '03-drafts', text: T1 }] });
    ok(st.stages.length === 1 && st.stages[0].added.effects === 4, `단계 00→03 이펙트 +${st.stages[0]?.added.effects}`);
    // 보고서
    const R = releaseCheck(F, { original: O, transitions: [{ by: 'tool', before: O, after: T1 }, { by: 'outside', before: T1, after: F }] }, { level: 'test.adofai', generatedAt: '2026-12-11T00:00:00Z' });
    const md = renderMarkdown(R);
    ok(['## 1. 순정 플레이 검사', '## 2. 광과민성 검사', '## 3. AI 사용 표시 (제안)', '### 질문 칸', '### 설명란 공개 문구 초안', 'notes/release-check.md'].every((h) => md.includes(h)), 'RELEASE-CHECK.md 절이 모두 있음');
    ok(JSON.parse(JSON.stringify(R)).vanilla.verdict === 'ok', '보고서는 JSON 직렬화 가능');
  }

  // ---------------------------------------------------------------- 4) 도구 통합 (편집 기록 사슬)
  {
    const dir = path.join(tmp, 'map'); fs.mkdirSync(dir);
    const level = path.join(dir, 'level.adofai');
    fs.writeFileSync(level, lvl([flash(30)], { songFilename: '' }));   // "사람이 만든 원본"
    const add = (beat: number, et: string, json: string) => run(VFX, 'add', level, '--beat', String(beat), et, json);
    const r1 = add(8, 'Flash', '{"startOpacity":60}'), r2 = add(12, 'Bloom', '{"intensity":80}');
    ok(r1.status === 0 && r2.status === 0 && fs.existsSync(path.join(dir, '_vfxedit_backup', 'level.adofai')), 'vfx add 2번 (첫 쓰기에 원본 백업)');
    // 바깥 편집: 게임 편집기가 저장한 것처럼 파일을 직접 바꾼다(합성 fixture 라 괜찮음): 도구가 넣은 Flash 를 지우고 필터 하나
    const doc = new AdofaiDoc(fs.readFileSync(level, 'utf8'));
    const j = JSON.parse(JSON.stringify({ angleData: doc.angleData, settings: doc.settings, actions: doc.actions.map((x) => x.obj).filter((o) => !(o.eventType === 'Flash' && o.startOpacity === 60)).concat([{ floor: 50, eventType: 'SetFilter', filter: 'Sepia', enabled: true, intensity: 100, duration: 0, disableOthers: false, angleOffset: 0, ease: 'Linear', eventTag: '' }]), decorations: [] }));
    fs.writeFileSync(level, JSON.stringify(j, null, 1));
    const r3 = add(20, 'Flash', '{"startOpacity":70}');
    ok(r3.status === 0, 'vfx add 3번째 (바깥 편집 뒤)');
    const bad = run(RC, level);
    ok(bad.status === 2 && /work\//.test(bad.stderr), 'work/ 밖 레벨은 --out 없이 거절');
    const bad2 = run(RC, level, '--out', path.join(dir, 'rc'));
    ok(bad2.status === 2, 'work/ 밖 레벨 폴더 안 --out 도 거절');
    const out = path.join(tmp, 'out');
    const rr = run(RC, level, '--out', out, '--quiet');
    ok(rr.status === 0 && fs.existsSync(path.join(out, 'RELEASE-CHECK.md')) && fs.existsSync(path.join(out, 'release-check.json')), `보고서 두 파일 (${rr.stderr.trim().slice(0, 200)})`);
    const J = JSON.parse(fs.readFileSync(path.join(out, 'release-check.json'), 'utf8'));
    const bys = J.ai.basis.transitions.map((t: any) => t.by).join(',');
    ok(bys === 'tool,tool,outside,tool', `걸음: ${bys}`);
    const fx = J.ai.fields.find((f: any) => f.field === 'effects');
    ok(fx.counts.added.tool === 2 && fx.counts.added.outside === 1 && fx.counts.toolRemovedByOutside === 1, `이펙트: 도구 ${fx.counts.added.tool} · 바깥 ${fx.counts.added.outside} · 사람이 지운 도구 것 ${fx.counts.toolRemovedByOutside}`);
    ok(fx.suggestion === 'major' && fx.confidence === 'low', `도구 67% 이지만 사람이 크게 고침 → Major(확신 낮음, 경계 표시) (${fx.confidence})`);
    ok(J.ai.basis.original.includes('_vfxedit_backup'), `원본 출처: ${J.ai.basis.original}`);
    const before = fs.readFileSync(level);
    run(RC, level, '--out', out, '--quiet');
    ok(Buffer.compare(before, fs.readFileSync(level)) === 0, '검사기를 돌려도 레벨 파일이 그대로');
    // vfx new 로 만든 레벨: 빈 레벨에서 출발 → 채보도 도구
    const rn = run(RC, baseFile, '--out', path.join(tmp, 'out-new'), '--json');
    const JN = JSON.parse(rn.stdout);
    ok(JN.ai.fields.find((f: any) => f.field === 'chart').suggestion === 'major' && /새로 만듦/.test(JN.ai.basis.original), `vfx new 레벨: 원본 없음, 채보 = 도구 (${JN.ai.basis.original})`);
    ok(run(RC, '--help').status === 0, '--help');
  }
} catch (e: any) {
  fail++; console.log('FAIL 예외: ' + (e?.stack || e));
} finally {
  fs.rmSync(tmp, { recursive: true, force: true });
}
console.log(`\n${n - fail}/${n} 통과${fail ? `, 실패 ${fail}` : ''}`);
process.exitCode = fail ? 1 : 0;
