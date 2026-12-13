#!/usr/bin/env node
// Compares the game's own level event definitions (saved by editor/tools/events-info.mjs from VfxBridge events_info)
// with what our tools know, to find what a game or PACL2 update added, removed or renamed:
//   - vanilla events (typeId < 33333333) ↔ editor/src/data/refdict.json (fields seen in real levels; what vfx validate checks)
//     + the SetFilter names in src/core/gamefilters.ts
//   - PACL2 events (typeId 33333333~) ↔ editor/src/data/pacl2.json and MOD_EVENTS.PACL2 in src/core/mods.ts, as their own group
//   - level settings (GCS.settingsInfo, all tabs together) ↔ refdict.settings19
// Report sections: events / fields only in the game, only in ours, enum value differences, value type differences,
// fields the game does not write to the file (encode false: editor-only or a mod's virtual field), PACL2 defaults.
//
//   node editor/tools/events-diff.mjs [<events-info.json>] [--out <report.md>] [--json <report.json>] [--quiet] [--write-allow [<file>]]
//
//   <events-info.json>  default: the newest work/game-events/events-info-*.json
//   --out               default: next to the input, events-diff-<game version>.md (work/, not in git: it quotes game data)
//   --quiet             only the totals on stdout
//   --write-allow       also (re)write editor/src/data/gameevents.json (or <file>): the minimal list vfx validate uses to turn
//                       "never seen in real levels" into a WARN when the game knows the event / field / enum value. Only names:
//                       vanilla event names (no PACL2 typeId 33333333~), the fields the game writes to the file (encode false
//                       left out) with their property type, and enum value lists (INTERNAL_* and Unset left out). No defaults,
//                       ranges, labels or internal structure. Commit that file after checking `git diff`; the dump stays in work/.
// refdict.json is built from real levels, so "only in the game" is often just "no level we read used it": the report
// says which of those vfx validate would refuse (ERROR unknown eventType) and which it lets through.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { GAME_FILTERS } from '../src/core/gamefilters.ts';
import { MOD_EVENTS } from '../src/core/mods.ts';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '..', '..');
const DIR = path.join(ROOT, 'work', 'game-events');
const IS_MAIN = !!process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
const PACL2_MIN = 33333333;

/** the minimal allow list (src/data/gameevents.json) from an events_info answer */
export function allowList(game) {
  const internal = (v) => /^INTERNAL_/.test(v) || v === 'Unset';
  const enums = {}, events = {};
  for (const name of Object.keys(game.events || {}).sort()) {
    const e = game.events[name];
    if ((e?.typeId ?? 0) >= PACL2_MIN) continue;
    const fields = {};
    for (const [k, f] of Object.entries(e.fields || {})) {
      if (f.encode === false || !f.type) continue;
      if (Array.isArray(f.enum)) {
        const et = f.enumType || `${name}.${k}`;
        const vals = f.enum.filter((v) => !internal(v) && !(f.enumExceptions || []).includes(v));
        const key = enums[et] && JSON.stringify(enums[et]) !== JSON.stringify(vals) ? `${et}@${name}.${k}` : et;   // same enum type, other exceptions
        enums[key] = vals;
        fields[k] = `Enum:${key}`;
      } else fields[k] = f.type;
    }
    events[name] = fields;
  }
  return {
    about: 'ADOFAI level event names the game itself defines: per vanilla event the fields it writes to level files with their property type, and enum value lists. Names only (no defaults, ranges or labels): what level files contain, like refdict.json. vfx validate uses it to WARN instead of ERROR for an event / field / enum value no reference level used but the game knows.',
    game: game.game, pacl2: game.pacl2 || null,
    source: 'VfxBridge events_info (node editor/tools/events-info.mjs) -> node editor/tools/events-diff.mjs --write-allow',
    enums, events,
  };
}

export function diff(game, REF, P2) {
  const out = { game: game.game, pacl2: game.pacl2, vanilla: {}, pacl2Group: {}, settings: {} };
  const gEv = game.events || {};
  const isP2 = (n, e) => (e?.typeId ?? 0) >= PACL2_MIN;
  const gVan = Object.keys(gEv).filter((n) => !isP2(n, gEv[n])).sort();
  const gP2 = Object.keys(gEv).filter((n) => isP2(n, gEv[n])).sort();
  const SKIP = new Set(['eventType']);   // written in every event, not a property in the game's lists
  // optional keys every event (active) or decoration (visible, locked) may carry; the game reads them outside the property lists
  const COMMON_OPT = new Set(['active', 'visible', 'locked']);
  const internal = (v) => /^INTERNAL_/.test(v) || v === 'Unset';   // enum members the editor never offers
  const enc = (f) => f.encode !== false;
  // game property type → the JSON value types it can be written as (refdict: str int float bool list dict)
  const TYPES = { Bool: ['bool'], Int: ['int'], Float: ['int', 'float'], String: ['str'], LongString: ['str'], Color: ['str'], File: ['str'],
    Enum: ['str', 'int'], Vector2: ['list'], Tile: ['list'], FloatPair: ['list'], Vector2Range: ['list'], Array: ['list'], List: ['list'],
    MinMaxGradient: ['dict', 'list'], FilterProperties: ['dict', 'str'], ParticlePlayback: ['str', 'int'], Rating: ['int', 'str'] };

  // ---- vanilla events ↔ refdict
  const V = out.vanilla;
  const ours = Object.keys(REF.events);
  const p2names = new Set([...Object.keys(P2.events || {}), ...(MOD_EVENTS.PACL2 || [])]);
  V.onlyGame = gVan.filter((n) => !REF.events[n]).map((n) => ({ name: n, typeId: gEv[n].typeId, fields: Object.keys(gEv[n].fields || {}).filter((k) => enc(gEv[n].fields[k])).length, categories: gEv[n].categories }));
  V.onlyOurs = ours.filter((n) => !gEv[n] && !p2names.has(n));
  V.fieldsOnlyGame = []; V.fieldsOnlyOurs = []; V.enum = []; V.types = []; V.notEncoded = [];
  for (const n of gVan.filter((x) => REF.events[x])) {
    const gf = gEv[n].fields || {}, rf = REF.events[n].fields || {};
    const gk = Object.keys(gf).filter((k) => !SKIP.has(k));
    const ne = gk.filter((k) => !enc(gf[k]));
    if (ne.length) V.notEncoded.push({ event: n, fields: ne });
    const ge = gk.filter((k) => enc(gf[k]));
    const g1 = ge.filter((k) => !rf[k]);
    if (g1.length) V.fieldsOnlyGame.push({ event: n, fields: g1.map((k) => ({ name: k, type: gf[k].type, default: gf[k].default })) });
    const r1 = Object.keys(rf).filter((k) => !SKIP.has(k) && !COMMON_OPT.has(k) && !gf[k]);
    if (r1.length) V.fieldsOnlyOurs.push({ event: n, fields: r1, notEncodedInGame: r1.filter((k) => gf[k] && !enc(gf[k])) });
    for (const k of ge.filter((x) => rf[x])) {
      const g = gf[k], r = rf[k];
      if (Array.isArray(g.enum)) {
        const seen = (r.values || []).filter((v) => typeof v === 'string' && !v.startsWith('@'));   // "@Start" = tile reference
        const gs = new Set(g.enum);
        let extra = seen.filter((v) => !gs.has(v));
        // custom sound files (hitsound "x.wav") are level content, not game names
        if (k === 'hitsound') extra = extra.filter((v) => !/\.(ogg|wav|mp3|aiff?)$/i.test(v));
        const unseen = g.enum.filter((v) => !seen.includes(v) && !internal(v) && !(g.enumExceptions || []).includes(v));
        // what vfx validate says for a value the level DB did not see on this event: ERROR if no event had it, else WARN;
        // SetFilter names in gamefilters.ts are WARN
        const anywhere = (v) => Object.values(REF.events).some((G) => (G.fields?.[k]?.values || []).includes(v));
        const refused = REF.enumFields.includes(k) ? unseen.filter((v) => !anywhere(v) && !(n === 'SetFilter' && k === 'filter' && GAME_FILTERS.includes(v))) : [];
        const filterList = n === 'SetFilter' && k === 'filter';
        const notInFilters = filterList ? g.enum.filter((v) => !GAME_FILTERS.includes(v)) : [];
        const filtersNotInGame = filterList ? GAME_FILTERS.filter((v) => !gs.has(v)) : [];
        if (extra.length || notInFilters.length || filtersNotInGame.length || (unseen.length && seen.length))
          V.enum.push({ event: n, field: k, enumType: g.enumType, oursNotInGame: extra, gameNotSeen: unseen, refused, inRefEnumFields: REF.enumFields.includes(k),
            ...(filterList ? { gameFiltersMissing: notInFilters, gameFiltersExtra: filtersNotInGame } : {}) });
      }
      const want = TYPES[g.type];
      const have = (r.v19types?.length ? r.v19types : r.types) || [];
      if (want && have.length && !have.some((t) => want.includes(t))) V.types.push({ event: n, field: k, game: g.type, ours: have });
    }
  }
  // enum fields the game has whose name refdict does not treat as an enum (validate then checks no values there)
  const gameEnumFields = new Set();
  for (const n of gVan) for (const [k, f] of Object.entries(gEv[n].fields || {})) if (Array.isArray(f.enum) && enc(f)) gameEnumFields.add(k);
  V.enumFieldsNotChecked = [...gameEnumFields].filter((k) => !REF.enumFields.includes(k)).sort();

  // ---- PACL2 events ↔ pacl2.json / MOD_EVENTS
  const P = out.pacl2Group;
  const pj = P2.events || {};
  P.ourVersion = P2.version; P.gameVersion = game.pacl2;
  P.onlyGame = gP2.filter((n) => !pj[n]).map((n) => ({ name: n, typeId: gEv[n].typeId }));
  P.onlyOurs = Object.keys(pj).filter((n) => !gEv[n]);
  P.modEventsMissing = gP2.filter((n) => !(MOD_EVENTS.PACL2 || []).includes(n));
  P.modEventsExtra = (MOD_EVENTS.PACL2 || []).filter((n) => !gEv[n]);
  P.idDiff = gP2.filter((n) => pj[n] && pj[n].id != null && pj[n].id !== gEv[n].typeId).map((n) => ({ name: n, ours: pj[n].id, game: gEv[n].typeId }));
  P.fieldsOnlyGame = []; P.fieldsOnlyOurs = []; P.defaults = []; P.enum = []; P.notEncoded = [];
  const COMMON = new Set(['floor', 'eventType']);
  for (const n of gP2.filter((x) => pj[x])) {
    const gf = gEv[n].fields || {}, rf = pj[n].fields || {};
    const ge = Object.keys(gf).filter((k) => !COMMON.has(k) && enc(gf[k]));
    const ne = Object.keys(gf).filter((k) => !enc(gf[k])); if (ne.length) P.notEncoded.push({ event: n, fields: ne });
    const g1 = ge.filter((k) => !rf[k]); if (g1.length) P.fieldsOnlyGame.push({ event: n, fields: g1.map((k) => ({ name: k, type: gf[k].type, default: gf[k].default })) });
    const r1 = Object.keys(rf).filter((k) => !COMMON.has(k) && !gf[k]); if (r1.length) P.fieldsOnlyOurs.push({ event: n, fields: r1 });
    for (const k of ge.filter((x) => rf[x])) {
      const g = gf[k], r = rf[k];
      if (r.default !== undefined && g.default !== undefined && !sameVal(r.default, g.default)) P.defaults.push({ event: n, field: k, ours: r.default, game: g.default });
      if (Array.isArray(g.enum)) {
        const ev = r.enum && P2.enums?.[r.enum] ? P2.enums[r.enum] : Array.isArray(r.values) ? r.values : null;
        if (ev) {
          const a = ev.filter((v) => !g.enum.includes(v)), b = g.enum.filter((v) => !ev.includes(v));
          if (a.length || b.length) P.enum.push({ event: n, field: k, enumType: g.enumType, oursNotInGame: a, gameNotInOurs: b });
        }
      }
    }
  }

  // ---- settings ↔ refdict.settings19 (game tabs merged)
  const S = out.settings;
  const gs = {};
  for (const [tab, info] of Object.entries(game.settings || {})) for (const [k, f] of Object.entries(info.fields || {})) gs[k] = { ...f, tab };
  const rs = new Set(REF.settings19 || []);
  S.onlyGame = Object.keys(gs).filter((k) => !rs.has(k) && enc(gs[k])).map((k) => ({ name: k, tab: gs[k].tab, type: gs[k].type, default: gs[k].default }));
  S.notEncoded = Object.keys(gs).filter((k) => !enc(gs[k]));
  S.onlyOurs = [...rs].filter((k) => !gs[k]);
  return out;
}

function sameVal(a, b) {
  if (typeof a === 'number' && typeof b === 'number') return Math.abs(a - b) < 1e-6;
  if (typeof a === 'string' && typeof b === 'string') return a.toLowerCase() === b.toLowerCase();
  return JSON.stringify(a) === JSON.stringify(b);
}

// ---------------------------------------------------------------- report
function main() {
const argv = process.argv.slice(2);
const opt = (k) => (argv.includes(k) ? argv[argv.indexOf(k) + 1] : null);
const QUIET = argv.includes('--quiet');
const pos = argv.filter((a, i) => !a.startsWith('--') && !['--out', '--json', '--write-allow'].includes(argv[i - 1]));

let input = pos[0];
if (!input) {
  const c = fs.existsSync(DIR) ? fs.readdirSync(DIR).filter((f) => /^events-info-.*\.json$/.test(f)).map((f) => path.join(DIR, f)) : [];
  if (!c.length) { console.error(`비교할 파일이 없습니다. 게임을 켜고 먼저: node editor/tools/events-info.mjs  (찾은 곳: ${DIR})`); process.exit(1); }
  input = c.sort((a, b) => fs.statSync(b).mtimeMs - fs.statSync(a).mtimeMs)[0];
}
const game = JSON.parse(fs.readFileSync(input, 'utf8'));
const REF = JSON.parse(fs.readFileSync(path.join(HERE, '..', 'src', 'data', 'refdict.json'), 'utf8'));
const P2 = JSON.parse(fs.readFileSync(path.join(HERE, '..', 'src', 'data', 'pacl2.json'), 'utf8'));
const d = diff(game, REF, P2);
const L = [];
const list = (xs, n = 30) => (xs.length > n ? xs.slice(0, n).join(', ') + ` … (+${xs.length - n})` : xs.join(', '));
const V = d.vanilla, P = d.pacl2Group, S = d.settings;
const cnt = (a) => a.reduce((n, x) => n + x.fields.length, 0);
L.push(`# 게임 이벤트 사전 비교 — 게임 ${d.game} · PACL2 ${d.pacl2 || '-'}`);
L.push('');
L.push(`입력 ${path.relative(ROOT, input).replace(/\\/g, '/')} (VfxBridge ${game.bridge}, ${game.taken}) · 우리 사전 refdict.json(실제 맵에서 본 필드)·pacl2.json ${P.ourVersion}·gamefilters.ts·mods.ts`);
L.push('이 보고서는 게임 데이터를 옮겨 적으므로 work/ 에만 둔다(git·공개 안 함).');
L.push('');
L.push('## 요약');
L.push(`| 묶음 | 게임에만 | 우리에만 | 그 밖 |`);
L.push(`|---|---|---|---|`);
L.push(`| 일반 이벤트 | 이벤트 ${V.onlyGame.length} · 필드 ${cnt(V.fieldsOnlyGame)} | 이벤트 ${V.onlyOurs.length} · 필드 ${cnt(V.fieldsOnlyOurs)} | enum 차이 ${V.enum.length}곳(우리에만 값 ${V.enum.reduce((a, e) => a + e.oursNotInGame.length, 0)} · 참조 사전이 못 본 게임 값 ${V.enum.reduce((a, e) => a + e.refused.length, 0)}) · 종류 차이 ${V.types.length} · 파일에 안 쓰는 필드 ${cnt(V.notEncoded)} |`);
L.push(`| PACL2 (33333333~) | 이벤트 ${P.onlyGame.length} · 필드 ${cnt(P.fieldsOnlyGame)} | 이벤트 ${P.onlyOurs.length} · 필드 ${cnt(P.fieldsOnlyOurs)} | 기본값 차이 ${P.defaults.length} · enum 차이 ${P.enum.length} · id 차이 ${P.idDiff.length} |`);
L.push(`| 레벨 설정 | 필드 ${S.onlyGame.length} | 필드 ${S.onlyOurs.length} | 파일에 안 쓰는 필드 ${S.notEncoded.length} |`);
L.push('');
L.push('## 일반 이벤트 (refdict.json)');
L.push(`### 게임에만 있는 이벤트 ${V.onlyGame.length}종 — refdict 에 없음. gameevents.json(--write-allow)에 있으면 vfx validate 는 WARN "the game knows it", 없으면 ERROR`);
for (const e of V.onlyGame) L.push(`- ${e.name} (id ${e.typeId}, 필드 ${e.fields}개${e.categories?.length ? ', ' + e.categories.join('/') : ''})`);
L.push('');
L.push(`### 우리 사전에만 있는 이벤트 ${V.onlyOurs.length}종 — 게임 업데이트로 빠졌거나 이름이 바뀜`);
for (const n of V.onlyOurs) L.push(`- ${n}`);
L.push('');
L.push(`### 게임에만 있는 필드 (${V.fieldsOnlyGame.length}종 이벤트, ${cnt(V.fieldsOnlyGame)}개) — refdict 에 없음. gameevents.json 에 있으면 vfx validate 는 WARN 하고 게임 정의의 종류·enum 으로 값을 검사`);
for (const e of V.fieldsOnlyGame) L.push(`- ${e.event}: ${list(e.fields.map((f) => `${f.name}(${f.type}${f.default !== undefined && f.default !== null ? ' = ' + JSON.stringify(f.default) : ''})`), 12)}`);
L.push('');
L.push(`### 우리 사전에만 있는 필드 (${V.fieldsOnlyOurs.length}종 이벤트, ${cnt(V.fieldsOnlyOurs)}개) — 게임 ${d.game} 정의에 없음(옛 판 필드거나 게임이 이름을 바꿈). vfx validate 는 지우지 않고 그대로 받음 (공통 선택 키 active·visible·locked 는 뺌)`);
for (const e of V.fieldsOnlyOurs) L.push(`- ${e.event}: ${e.fields.join(', ')}`);
L.push('');
L.push(`### enum 값 차이 ${V.enum.length}곳`);
L.push('"우리에만" = 실제 맵에서 봤는데 게임 목록에 없음(옛 이름·오타·모드 값 → 먼저 볼 것). "참조 사전이 못 본 값" = 게임엔 있는데 참조 사전이 어느 이벤트에서도 못 본 값(gameevents.json 에 있으면 validate WARN, 없으면 ERROR). 나머지는 다른 이벤트에서는 본 값이라 WARN. INTERNAL_*·Unset 은 뺌.');
for (const e of V.enum) {
  const parts = [];
  if (e.oursNotInGame.length) parts.push(`**우리에만**: ${list(e.oursNotInGame, 15)}`);
  if (e.refused.length) parts.push(`**참조 사전이 못 본 값** ${e.refused.length}: ${list(e.refused, 15)}`);
  const warn = e.gameNotSeen.filter((v) => !e.refused.includes(v));
  if (warn.length) parts.push(`참조 사전이 이 이벤트에서 못 본 값 ${warn.length}${e.inRefEnumFields ? '(WARN)' : ''}: ${list(warn, 15)}`);
  if (e.gameFiltersMissing?.length) parts.push(`**gamefilters.ts 에 없음**: ${list(e.gameFiltersMissing)}`);
  if (e.gameFiltersExtra?.length) parts.push(`**gamefilters.ts 에만**: ${list(e.gameFiltersExtra)}`);
  L.push(`- ${e.event}.${e.field} (${e.enumType}${e.inRefEnumFields ? '' : ', refdict enumFields 아님 → 값 검사 안 함'}): ${parts.join(' · ')}`);
}
L.push('');
L.push(`### 게임은 enum 인데 refdict.enumFields 에 없는 필드 ${V.enumFieldsNotChecked.length}개 (validate 가 값을 안 봄)`);
L.push(V.enumFieldsNotChecked.length ? list(V.enumFieldsNotChecked, 60) : '(없음)');
L.push('');
L.push(`### 값 종류 차이 ${V.types.length}곳 (게임 속성 종류와 실제 맵의 JSON 값 종류가 겹치지 않음)`);
for (const t of V.types) L.push(`- ${t.event}.${t.field}: 게임 ${t.game} · 맵 ${t.ours.join('/')}`);
L.push('');
L.push(`### 파일에 안 쓰는 필드 (encode false: 편집기 전용이거나 모드가 끼운 가상 필드, 비교에서 뺌)`);
for (const e of V.notEncoded) L.push(`- ${e.event}: ${e.fields.join(', ')}`);
L.push('');
L.push(`## PACL2 전용 이벤트 (eventType 33333333~, pacl2.json ${P.ourVersion} · 게임 ${P.gameVersion || '-'})`);
L.push(`- 게임에만: ${P.onlyGame.length ? P.onlyGame.map((e) => `${e.name}(${e.typeId})`).join(', ') : '없음'}`);
L.push(`- 우리에만: ${P.onlyOurs.length ? P.onlyOurs.join(', ') : '없음'}`);
L.push(`- mods.ts MOD_EVENTS.PACL2 에 빠짐: ${P.modEventsMissing.length ? P.modEventsMissing.join(', ') : '없음'} · 거기에만: ${P.modEventsExtra.length ? P.modEventsExtra.join(', ') : '없음'}`);
L.push(`- id 차이: ${P.idDiff.length ? P.idDiff.map((x) => `${x.name} ${x.ours}→${x.game}`).join(', ') : '없음'}`);
for (const e of P.fieldsOnlyGame) L.push(`- 게임에만 있는 필드 ${e.event}: ${e.fields.map((f) => `${f.name}(${f.type})`).join(', ')}`);
for (const e of P.fieldsOnlyOurs) L.push(`- 우리에만 있는 필드 ${e.event}: ${e.fields.join(', ')}`);
for (const e of P.defaults) L.push(`- 기본값 ${e.event}.${e.field}: 우리 ${JSON.stringify(e.ours)} · 게임 ${JSON.stringify(e.game)}`);
for (const e of P.enum) L.push(`- enum ${e.event}.${e.field} (${e.enumType}): 우리에만 [${e.oursNotInGame.join(', ')}] · 게임에만 [${e.gameNotInOurs.join(', ')}]`);
for (const e of P.notEncoded) L.push(`- 파일에 안 쓰는 필드 ${e.event}: ${e.fields.join(', ')}`);
L.push('');
L.push('## 레벨 설정 (refdict.settings19, 게임 탭은 합쳐 봄)');
L.push(`- 게임에만 ${S.onlyGame.length}: ${list(S.onlyGame.map((f) => `${f.name}(${f.tab.replace(/Settings$/, '')})`), 40) || '없음'}`);
L.push(`- 우리에만 ${S.onlyOurs.length}: ${list(S.onlyOurs, 40) || '없음'}`);
L.push(`- 파일에 안 쓰는 필드: ${list(S.notEncoded, 40) || '없음'}`);
if (game.missingMembers?.length) { L.push(''); L.push(`게임에서 못 읽은 멤버(게임 업데이트로 이름이 바뀜?): ${game.missingMembers.join(', ')}`); }

const md = L.join('\n') + '\n';
const outMd = opt('--out') ? path.resolve(opt('--out')) : path.join(path.dirname(path.resolve(input)), `events-diff-${String(d.game).replace(/[^0-9A-Za-z._-]+/g, '_')}.md`);
fs.writeFileSync(outMd, md);
if (opt('--json')) fs.writeFileSync(path.resolve(opt('--json')), JSON.stringify(d, null, 1) + '\n');
  if (argv.includes('--write-allow')) {
    const nx = argv[argv.indexOf('--write-allow') + 1];
    const file = nx && !nx.startsWith('--') ? path.resolve(nx) : path.join(HERE, '..', 'src', 'data', 'gameevents.json');
    const A = allowList(game);
    fs.writeFileSync(file, JSON.stringify(A, null, 1) + '\n');
    console.log(`허용 목록: ${file} (게임 ${A.game}, 이벤트 ${Object.keys(A.events).length}종, enum ${Object.keys(A.enums).length}개) — git diff 로 보고 커밋`);
  }
  if (QUIET) console.log(L.slice(0, 12).join('\n'));
else console.log(md);
console.log(`보고서: ${outMd}`);
}
if (IS_MAIN) main();
