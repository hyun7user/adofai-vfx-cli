#!/usr/bin/env node
// Saves the running game's level event definitions (VfxBridge 0.2.0+ command events_info) to
//   <repo>/work/game-events/events-info-<game version>.json
// The file is game data: it stays under work/ (not in git, not published). Compare it with our dictionaries with
//   node editor/tools/events-diff.mjs
//
//   node editor/tools/events-info.mjs [--out <file.json>]
//
// Needs the game running with VfxBridge 0.2.0 or newer (it reads Mods/VfxBridge/bridge.json like the MCP game tools).
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { bridge } from '../mcp/lib/bridge.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
export const EVENTS_DIR = path.resolve(HERE, '..', '..', 'work', 'game-events');
const argv = process.argv.slice(2);
const OUT = argv.includes('--out') ? argv[argv.indexOf('--out') + 1] : null;

let body;
try { body = await bridge('events_info', {}, 30); }
catch (e) {
  const old = /unknown_command|알 수 없는 명령/.test(e.message);
  console.error(e.message + (old ? '\n→ 게임의 VfxBridge 가 0.2.0 보다 옛 판입니다. probe/VfxBridge 를 빌드해 Mods/VfxBridge 에 설치하세요.' : ''));
  process.exit(1);
}
const safe = (s) => String(s || 'unknown').replace(/[^0-9A-Za-z._-]+/g, '_');
const file = OUT ? path.resolve(OUT) : path.join(EVENTS_DIR, `events-info-${safe(body.game)}.json`);
fs.mkdirSync(path.dirname(file), { recursive: true });
fs.writeFileSync(file, JSON.stringify(body, null, 1) + '\n');
const ev = Object.keys(body.events || {}), st = Object.keys(body.settings || {});
const fields = ev.reduce((n, k) => n + Object.keys(body.events[k].fields || {}).length, 0);
console.log(`저장: ${file}`);
console.log(`게임 ${body.game} · PACL2 ${body.pacl2 || '-'}${body.pacl2Active ? '' : ' (꺼짐)'} · VfxBridge ${body.bridge}`);
console.log(`이벤트 ${ev.length}종 (필드 ${fields}개) · 설정 묶음 ${st.length}개${body.missingMembers?.length ? ` · 못 읽은 멤버: ${body.missingMembers.join(', ')}` : ''}`);
console.log('비교: node editor/tools/events-diff.mjs ' + JSON.stringify(path.relative(process.cwd(), file)));
