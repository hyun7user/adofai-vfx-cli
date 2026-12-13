// Level event names the game itself defines (src/data/gameevents.json), for vfx validate: an event, a field or an enum
// value that no reference level used (refdict.json never saw it) but the game knows is a WARN ("check it in the game")
// instead of an ERROR — the same rule as the rare SetFilter names in gamefilters.ts. Anything the game does not know
// stays an ERROR. PACL2 events (typeId 33333333~) are not in the list; they keep their own rules (pacl2.ts, mods.ts).
//
// Source: game 3.4.0 (Steam beta branch) with PACL2 2.5.501, read from the running game by VfxBridge 0.2.0 `events_info`
// (GCS.levelEventsInfo: per event the PropertyInfo name, type and enum names). Only names are kept: the fields the game
// writes to level files with their property type, and enum value lists (INTERNAL_* and Unset left out); no defaults,
// ranges, labels or internal structure. These are the names level files contain, like refdict.json.
// To regenerate after a game update (game running with VfxBridge 0.2.0+):
//   node editor/tools/events-info.mjs                   → work/game-events/events-info-<version>.json (not in git)
//   node editor/tools/events-diff.mjs --write-allow     → this list + a report; check `git diff src/data/gameevents.json`
import G from '../data/gameevents.json' with { type: 'json' };

type GameList = { game: string; enums: Record<string, string[]>; events: Record<string, Record<string, string>> };
const L = G as unknown as GameList;

export const GAME_EVENTS_VERSION = L.game;
/** property type → the JSON value types a level file can hold for it (tname: str int float bool list dict null) */
const JSON_TYPES: Record<string, string[]> = {
  Bool: ['bool'], Int: ['int'], Float: ['int', 'float'], String: ['str'], LongString: ['str'], Color: ['str'], File: ['str'],
  Enum: ['str', 'int'], Vector2: ['list'], Tile: ['list'], FloatPair: ['list'], Vector2Range: ['list'], Array: ['list'], List: ['list'],
  MinMaxGradient: ['dict', 'list'], FilterProperties: ['dict'], ParticlePlayback: ['str', 'int'], Rating: ['int', 'str'],
};
/** keys any event (floor, active) or decoration (visible, locked) may carry outside the game's property lists (some events,
 *  e.g. KillPlayer, list no floor property, yet every event in a level file has one) */
export const COMMON_KEYS = new Set(['eventType', 'floor', 'active', 'visible', 'locked']);

export type GameField = { type: string; json: string[] | null; values: string[] | null };

/** the game knows this (vanilla) event type */
export const gameKnowsEvent = (et: unknown): boolean => typeof et === 'string' && Object.prototype.hasOwnProperty.call(L.events, et);
/** the game's definition of one field, or null */
export function gameField(et: string, key: string): GameField | null {
  const t = gameKnowsEvent(et) ? L.events[et][key] : undefined;
  if (!t) return null;
  const [type, en] = t.split(':');
  return { type, json: JSON_TYPES[type] ?? null, values: en ? L.enums[en] ?? null : null };
}
/** field names the game writes for this event */
export const gameFields = (et: string): string[] => (gameKnowsEvent(et) ? Object.keys(L.events[et]) : []);
