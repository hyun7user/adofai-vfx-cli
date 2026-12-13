// vfx_help: the long guide that the tool descriptions and the initialize instructions leave out (procedures, coordinates,
// recipes, every option and result field). Topics are editor/mcp/help/<topic>.md, read on every call, so an edit shows without
// reconnecting the server. With no topic it returns the instructions text and the topic list (for clients that ignore
// initialize instructions). `ref` serves a skill reference (skills/<skill>/references/*.md, or a skill's SKILL.md), whole or
// one section, so the help files point at the skill text instead of keeping a second copy of it.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { INSTRUCTIONS, HELP_TOPICS } from '../instructions.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
export const HELP_DIR = path.resolve(HERE, '..', 'help');
export const SKILLS_DIR = path.resolve(HERE, '..', '..', '..', 'skills');

const text = (t, isError = false) => ({ content: [{ type: 'text', text: t }], isError });

/** the topics on disk: [{name, summary, chars}], in HELP_TOPICS order, then any other file */
export function topics() {
  const files = fs.existsSync(HELP_DIR) ? fs.readdirSync(HELP_DIR).filter((f) => f.endsWith('.md')).map((f) => f.slice(0, -3)) : [];
  const order = [...HELP_TOPICS.filter((n) => files.includes(n)), ...files.filter((n) => !HELP_TOPICS.includes(n)).sort()];
  return order.map((name) => {
    const body = fs.readFileSync(path.join(HELP_DIR, name + '.md'), 'utf8');
    const first = body.split('\n')[0].replace(/^#\s*/, '');
    return { name, summary: first.replace(new RegExp(`^${name}\\s*[—-]\\s*`), ''), chars: body.length };
  });
}

/** skill reference files a ref may name (relative to skills/, forward slashes) */
export function refs() {
  const out = [];
  const walk = (dir) => {
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      const p = path.join(dir, e.name);
      if (e.isDirectory()) walk(p);
      else if (e.name.endsWith('.md')) out.push(path.relative(SKILLS_DIR, p).split(path.sep).join('/'));
    }
  };
  if (fs.existsSync(SKILLS_DIR)) walk(SKILLS_DIR);
  return out.sort();
}

/** one section of a markdown text: the heading that is the number ("4" → "## 4. …") or names the text, down to the next
 *  heading of the same or a higher level */
export function section(md, sec) {
  const lines = md.split('\n');
  const heads = lines.map((l, i) => { const m = /^(#{1,6})\s+(.*)$/.exec(l); return m ? { i, level: m[1].length, title: m[2].trim() } : null; }).filter(Boolean);
  const s = String(sec).trim();
  const num = /^\d+(\.\d+)*$/.test(s);
  const hit = heads.find((h) => (num ? h.title.startsWith(s + '.') || h.title.startsWith(s + ' ') || h.title.startsWith('§' + s) : h.title === s))
    || (!num && heads.find((h) => h.title.includes(s)));
  if (!hit) return null;
  const next = heads.find((h) => h.i > hit.i && h.level <= hit.level);
  return lines.slice(hit.i, next ? next.i : lines.length).join('\n').trimEnd();
}

function readRef(ref, sec) {
  const rel = String(ref).replace(/\\/g, '/').replace(/^\/+/, '').replace(/^skills\//, '');
  const file = path.resolve(SKILLS_DIR, rel);
  if (!file.startsWith(SKILLS_DIR + path.sep) || !file.endsWith('.md') || !fs.existsSync(file)) {
    return text(`ref "${ref}" 가 없습니다. skills/ 아래 .md 만 됩니다. 목록: vfx_help topic="refs"`, true);
  }
  const md = fs.readFileSync(file, 'utf8');
  if (sec == null || sec === '') return text(`[skills/${rel}]\n\n${md}`);
  const part = section(md, sec);
  if (part == null) {
    const heads = md.split('\n').filter((l) => /^#{1,3}\s/.test(l)).join('\n');
    return text(`skills/${rel} 에 section "${sec}" 이 없습니다. 제목:\n${heads}`, true);
  }
  return text(`[skills/${rel} · ${sec}]\n\n${part}`);
}

function call(a = {}) {
  if (a.ref) return readRef(a.ref, a.section);
  const list = topics();
  const want = a.topic == null || a.topic === '' ? [] : String(a.topic).split(',').map((s) => s.trim().toLowerCase()).filter(Boolean);
  if (!want.length) {
    const rows = list.map((t) => `- ${t.name} (${t.chars}자) — ${t.summary}`).join('\n');
    return text(`${INSTRUCTIONS}\n\n주제 (vfx_help topic="이름", 쉼표로 여럿):\n${rows}\n- refs — 스킬 참고 문서 목록 (vfx_help ref="adofai-effects/references/decorations.md" section="1" 처럼 읽음)`);
  }
  const out = [];
  for (const w of want) {
    if (w === 'refs') { out.push(`스킬 참고 문서 (vfx_help ref="<경로>" [section="번호나 제목"]):\n${refs().map((r) => '- ' + r).join('\n')}`); continue; }
    const t = list.find((x) => x.name === w);
    if (!t) return text(`알 수 없는 주제: ${w}. 주제: ${list.map((x) => x.name).join(', ')}, refs`, true);
    out.push(fs.readFileSync(path.join(HELP_DIR, t.name + '.md'), 'utf8').trimEnd());
  }
  return text(out.join('\n\n---\n\n'));
}

export const tools = {
  vfx_help: {
    description: '긴 안내: 절차·좌표·레시피·도구 옵션과 결과 필드. topic 없이 부르면 핵심 안내와 주제 목록. 도구 설명이 짧으니 처음 쓰는 도구나 막힐 때 읽는다. ref면 스킬 참고 문서(절 하나도).',
    props: {
      topic: { type: 'string', description: '주제(쉼표로 여럿): ' + HELP_TOPICS.join('·') + '·refs' },
      ref: { type: 'string', description: '스킬 문서 경로 (skills/ 기준, 예 "adofai-effects/references/decorations.md")' },
      section: { type: 'string', description: 'ref 의 절 번호("5")나 제목' },
    },
    required: [],
    call,
  },
};
