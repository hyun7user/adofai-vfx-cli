// Mod compatibility: event types that only exist with a mod installed, and the level's settings.requiredMods.
// PACL2 list: enum PACL2.CustomFFX.CustomLevelEventType in PACL2.dll 2.5.501 (ids 33333333..). Such levels
// carry settings.requiredMods = ["PACL2"]. Events are kept byte for byte by the document model; the checker
// reports them as "needs mod" instead of "unknown eventType".
//
// The shape returned by modUsage() is part of `vfx summary --json` / `vfx validate --json` (planned MCP
// wrapper): keep the field names and order stable, only add new fields.

export const MOD_EVENTS: Record<string, string[]> = {
  PACL2: ['KeyLimiter', 'JudgeLimiter', 'DetailedJudgement', 'SetVariable', 'OperateVariable', 'CompareVariable',
    'FollowDecoration', 'OrbitDecoration', 'ExecuteEvent', 'Program'],
  KeyLimiter: ['KeyLimiter'],   // the stand-alone KeyLimiter mod (levels declare requiredMods ["KeyLimiter"])
};

/** mods that provide this event type ([] for vanilla / unknown) */
export function modsFor(eventType: string): string[] {
  return Object.keys(MOD_EVENTS).filter((m) => MOD_EVENTS[m].includes(eventType));
}
export const isModEvent = (eventType: string) => modsFor(eventType).length > 0;
export const modEventTypes = () => [...new Set(Object.values(MOD_EVENTS).flat())];

export function requiredMods(settings: any): string[] {
  const r = settings?.requiredMods;
  return Array.isArray(r) ? r.filter((x) => typeof x === 'string' && x) : [];
}

export type ModEvent = { eventType: string; mods: string[]; count: number; declared: boolean };
export type ModUsage = { requiredMods: string[]; modEvents: ModEvent[]; undeclared: string[] };

/** mod events used by the level, and the mods they need that settings.requiredMods does not list */
export function modUsage(settings: any, objs: any[]): ModUsage {
  const req = requiredMods(settings);
  const n = new Map<string, number>();
  for (const o of objs) { const et = o?.eventType; if (typeof et === 'string' && isModEvent(et)) n.set(et, (n.get(et) || 0) + 1); }
  const modEvents = [...n].sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : 1)).map(([eventType, count]) => {
    const mods = modsFor(eventType);
    return { eventType, mods, count, declared: mods.some((m) => req.includes(m)) };
  });
  const undeclared = [...new Set(modEvents.filter((e) => !e.declared).map((e) => e.mods[0]))];
  return { requiredMods: req, modEvents, undeclared };
}
