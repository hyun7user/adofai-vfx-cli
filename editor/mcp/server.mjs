#!/usr/bin/env node
// MCP server for the ADOFAI VFX editor (stdio, JSON-RPC 2.0, no npm packages). Name: adofai-vfx.
// Run: node editor/mcp/server.mjs   (Claude Code: see the README, .mcp.json example)
//
// This file is only the entry: the JSON-RPC loop, the tool registry and shutdown. The tools live in modules:
//   tools/text.mjs         vfx_* / pacl2_*: run `vfx … --json` (in a resident worker thread, lib/vfx-runner.mjs), so every
//                          safety rule stays the same (validation before saving, refusal of newly introduced errors,
//                          original kept in _vfxedit_backup/, edit history)
//   tools/audio.mjs        audio_analyze, audio_image (vfx audio)
//   tools/game.mjs         game_*: the VfxBridge UMM mod in the running game (PACL2 timeline), the default way to
//                          check the screen; tools/game-render.mjs has game_render's video pipeline
//   tools/pipeline.mjs     vfx_comments, vfx_stage: "[direct] …" section comments and step snapshots (vfx comments / vfx stage)
//   tools/sections.mjs     vfx_sections: <level>.sections.json major/minor sections (vfx sections; suggest on the audio lane)
//   tools/compare.mjs      vfx_merge (vfx merge), game_compare_clips (game_render per level, stacked with ffmpeg + frame grid)
//   tools/decogen.mjs      vfx_deco_gen: code-drawn decoration PNGs in <level folder>/deco/ (+ manifest), optional add via vfx batch
//   lib/                   common helpers, vfx-runner + vfx-worker (one serial queue for every vfx call), bridge (game connection + time model), core
//   tools/help.mjs         vfx_help: the long guide (help/<topic>.md, read on every call; skill references by ref)
//   instructions.mjs       the instructions text sent at initialize (short: order and absolute rules; vfx_help has the rest)
// Each tool module exports `tools = { name: {description, props, required, call(args, ctx)} }` and optionally
// `close()`. To add a tool group, write tools/<group>.mjs and add it to MODULES (the order is the tools/list order).
import { log, EDITOR } from './lib/common.mjs';
import { INSTRUCTIONS } from './instructions.mjs';
import * as text from './tools/text.mjs';
import * as audio from './tools/audio.mjs';
import * as game from './tools/game.mjs';
import * as pipeline from './tools/pipeline.mjs';
import * as sections from './tools/sections.mjs';
import * as compare from './tools/compare.mjs';
import * as decogen from './tools/decogen.mjs';
import * as help from './tools/help.mjs';

const MODULES = [help, text, audio, game, pipeline, sections, compare, decogen];

const TOOLS = {};
for (const m of MODULES) for (const [name, t] of Object.entries(m.tools)) {
  if (TOOLS[name]) throw new Error(`도구 이름이 겹칩니다: ${name}`);
  TOOLS[name] = t;
}
const toolList = () => Object.entries(TOOLS).map(([name, t]) => ({ name, description: t.description, inputSchema: { type: 'object', properties: t.props, required: t.required } }));

const send = (msg) => process.stdout.write(JSON.stringify(msg) + '\n');
const reply = (id, result) => send({ jsonrpc: '2.0', id, result });
const replyErr = (id, code, message) => send({ jsonrpc: '2.0', id, error: { code, message } });
const progress = (progressToken, progress, total, message) => send({ jsonrpc: '2.0', method: 'notifications/progress', params: { progressToken, progress, total, message } });

async function handle(msg) {
  const { id, method, params } = msg;
  if (method === 'initialize') {
    return reply(id, {
      protocolVersion: params?.protocolVersion || '2025-06-18',
      capabilities: { tools: {} },
      serverInfo: { name: 'adofai-vfx', version: '1.0.0' },
      instructions: INSTRUCTIONS,
    });
  }
  if (method === 'ping') return reply(id, {});
  if (method === 'tools/list') return reply(id, { tools: toolList() });
  if (method === 'tools/call') {
    const name = params?.name, a = params?.arguments || {};
    const T = TOOLS[name];
    if (!T) return replyErr(id, -32602, `알 수 없는 도구: ${name}`);
    try { return reply(id, await T.call(a, { meta: params?._meta, progress })); }
    catch (e) { return reply(id, { content: [{ type: 'text', text: `오류: ${e?.message || e}` }], isError: true }); }
  }
  if (id !== undefined && id !== null) return replyErr(id, -32601, `지원하지 않는 메서드: ${method}`);
}

let buf = '';
process.stdin.setEncoding('utf8');
process.stdin.on('data', (d) => {
  buf += d;
  let i;
  while ((i = buf.indexOf('\n')) >= 0) {
    const line = buf.slice(0, i).trim(); buf = buf.slice(i + 1);
    if (!line) continue;
    let msg; try { msg = JSON.parse(line); } catch { log('잘못된 JSON:', line.slice(0, 200)); continue; }
    handle(msg).catch((e) => { log('처리 오류', e?.stack || e); if (msg.id != null) replyErr(msg.id, -32603, String(e?.message || e)); });
  }
});
process.stdin.on('end', async () => {
  const done = Promise.all(MODULES.map((m) => Promise.resolve(m.close?.()).catch(() => {})));
  await Promise.race([done, new Promise((r) => setTimeout(r, 2000))]);
  process.exit(0);
});
log(`시작: editor=${EDITOR}`);
