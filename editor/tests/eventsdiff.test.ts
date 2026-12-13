// Tests for editor/tools/events-diff.mjs diff(): a small made-up game dictionary (shaped like VfxBridge events_info) against
// made-up refdict / pacl2 dictionaries. No game, no game data: every name and value here is invented for the test.
//   node editor/tests/eventsdiff.test.ts   (also: allowList() for src/data/gameevents.json)
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
// @ts-ignore  plain .mjs
import { diff, allowList } from '../tools/events-diff.mjs';
import LIST from '../src/data/gameevents.json' with { type: 'json' };

const STUDY = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');

let fail = 0;
const ok = (c: boolean, msg: string, detail = '') => { console.log((c ? 'ok   ' : 'FAIL ') + msg + (!c && detail ? ` — ${detail.slice(0, 300)}` : '')); if (!c) fail++; };
const same = (a: any, b: any) => JSON.stringify(a) === JSON.stringify(b);

const game = {
  game: '9.9.9', pacl2: '1.0.0',
  events: {
    Flash: { typeId: 22, fields: {
      floor: { type: 'Int', default: 0 },
      duration: { type: 'Float', default: 1 },
      durationAngle: { type: 'Float', default: 180, encode: false },          // virtual field: not compared
      plane: { type: 'Enum', default: 'Background', enumType: 'FlashPlane', enum: ['Foreground', 'Background', 'Middle'] },
      ease: { type: 'Enum', default: 'Linear', enumType: 'Ease', enum: ['Unset', 'Linear', 'OutSine', 'InSine', 'INTERNAL_Zero'] },
      glow: { type: 'Bool', default: false },                                  // new in the game
    } },
    NewThing: { typeId: 99, categories: ['Gameplay'], fields: { floor: { type: 'Int' }, power: { type: 'Int', default: 3 } } },
    SetFilter: { typeId: 24, fields: { filter: { type: 'Enum', enumType: 'Filter', enum: ['Grayscale', 'Sepia', 'Brandnew'] } } },
    Mover: { typeId: 12, fields: { x: { type: 'Float' } } },
    KeyLimiter: { typeId: 33333333, fields: { floor: { type: 'Int' }, limit: { type: 'Int', default: 4 }, mode: { type: 'Enum', enum: ['A', 'B', 'C'] } } },
  },
  settings: { SongSettings: { fields: { bpm: { type: 'Float' }, brandNewSetting: { type: 'Bool', default: true }, export: { type: 'Export', encode: false } } } },
};
const REF = {
  enumFields: ['plane', 'ease', 'filter'],
  settings19: ['bpm', 'legacyThing'],
  events: {
    Flash: { fields: {
      eventType: { types: ['str'] }, floor: { types: ['int'] }, duration: { types: ['int', 'float'] }, active: { types: ['bool'] },
      plane: { types: ['str'], values: ['Foreground', 'Background', 'Behind'] },  // "Behind": seen in levels, not in the game
      ease: { types: ['str'], values: ['Linear', 'OutSine'] },
      oldField: { types: ['str'] },                                            // gone from the game
    } },
    SetFilter: { fields: { filter: { types: ['str'], values: ['Grayscale'] } } },
    Mover: { fields: { x: { types: ['str'] } } },                              // type clash: game Float, levels str
    Retired: { fields: {} },                                                   // gone from the game
  },
};
const P2 = { version: '1.0.0', events: { KeyLimiter: { id: 33333333, fields: { limit: { type: 'int', default: 5 }, mode: { type: 'enum', values: ['A', 'B'] } } }, Ghost: { id: 33333399, fields: {} } } };

const d = diff(game, REF, P2);
const V = d.vanilla, P = d.pacl2Group, S = d.settings;
ok(same(V.onlyGame.map((e: any) => e.name), ['NewThing']) && V.onlyGame[0].fields === 2, 'event only in the game', JSON.stringify(V.onlyGame));
ok(same(V.onlyOurs, ['Retired']), 'event only in ours (PACL2 names are not counted here)', JSON.stringify(V.onlyOurs));
const fg = V.fieldsOnlyGame.find((e: any) => e.event === 'Flash');
ok(fg && same(fg.fields.map((f: any) => f.name), ['glow']), 'field only in the game (encode false left out)', JSON.stringify(V.fieldsOnlyGame));
const fo = V.fieldsOnlyOurs.find((e: any) => e.event === 'Flash');
ok(fo && same(fo.fields, ['oldField']), 'field only in ours (eventType and active are not reported)', JSON.stringify(V.fieldsOnlyOurs));
ok(V.notEncoded.some((e: any) => e.event === 'Flash' && same(e.fields, ['durationAngle'])), 'encode false fields listed apart', JSON.stringify(V.notEncoded));
const pl = V.enum.find((e: any) => e.field === 'plane');
ok(pl && same(pl.oursNotInGame, ['Behind']) && same(pl.refused, ['Middle']), 'enum: ours-only value and the game value validate would refuse', JSON.stringify(pl));
const ea = V.enum.find((e: any) => e.field === 'ease');
ok(ea && same(ea.gameNotSeen, ['InSine']), 'enum: INTERNAL_* and Unset left out', JSON.stringify(ea));
const fl = V.enum.find((e: any) => e.field === 'filter');
ok(fl && fl.gameFiltersMissing.includes('Brandnew') && fl.gameFiltersExtra.includes('Invert'), 'SetFilter names compared with gamefilters.ts', JSON.stringify(fl));
ok(same(V.types, [{ event: 'Mover', field: 'x', game: 'Float', ours: ['str'] }]), 'value type clash', JSON.stringify(V.types));
ok(same(P.onlyOurs, ['Ghost']) && P.onlyGame.length === 0, 'PACL2 group: event only in ours', JSON.stringify(P));
ok(same(P.defaults, [{ event: 'KeyLimiter', field: 'limit', ours: 5, game: 4 }]), 'PACL2 group: default differs', JSON.stringify(P.defaults));
ok(P.enum.length === 1 && same(P.enum[0].gameNotInOurs, ['C']), 'PACL2 group: enum differs', JSON.stringify(P.enum));
ok(!V.onlyGame.some((e: any) => e.name === 'KeyLimiter'), 'PACL2 events (typeId 33333333~) stay out of the vanilla group');
ok(same(S.onlyGame.map((f: any) => f.name), ['brandNewSetting']) && same(S.onlyOurs, ['legacyThing']) && same(S.notEncoded, ['export']), 'settings', JSON.stringify(S));

// --write-allow list (src/data/gameevents.json): names, types and enum values only, no PACL2, no encode-false fields
{
  const g2 = structuredClone(game) as any;
  g2.events.Flash.fields.plane.default = 'SECRET-DEFAULT'; g2.events.Flash.fields.duration.min = 0; g2.events.Flash.fields.duration.unit = 'beats';
  g2.events.SetFilter.fields.filter.enumExceptions = ['Sepia'];
  const A = allowList(g2);
  ok(!A.events.KeyLimiter && !!A.events.Flash && !!A.events.NewThing, 'allow list: vanilla events only (PACL2 typeId 33333333~ left out)');
  ok(!('durationAngle' in A.events.Flash) && A.events.Flash.duration === 'Float' && A.events.Flash.plane === 'Enum:FlashPlane', 'allow list: field → type, encode false left out', JSON.stringify(A.events.Flash));
  ok(same(A.enums.Ease, ['Linear', 'OutSine', 'InSine']) && same(A.enums.Filter, ['Grayscale', 'Brandnew']), 'allow list: enum values without INTERNAL_* / Unset / enumExceptions', JSON.stringify(A.enums));
  ok(!/SECRET-DEFAULT|beats|"min"/.test(JSON.stringify(A)), 'allow list: no defaults, ranges or units');
}
// the committed list is what --write-allow makes from the dump in work/ (only when that dump is on this machine)
{
  const dump = path.join(STUDY, 'work', 'game-events', `events-info-${LIST.game}.json`);
  if (fs.existsSync(dump)) ok(same(allowList(JSON.parse(fs.readFileSync(dump, 'utf8'))), LIST), `src/data/gameevents.json = --write-allow of ${path.basename(dump)}`);
  else console.log(`skip committed-list check (no ${dump})`);
}

console.log(fail ? `\n${fail} FAILED` : '\nall passed');
process.exit(fail ? 1 : 0);
