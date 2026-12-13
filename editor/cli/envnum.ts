// Numeric environment variables (VFX_*): a value that is not a number falls back to the default, one outside the safe
// range is clipped to it, so a typo or an extreme value can never turn a limit off (NaN) or hang a call.
// The MCP side has the same rule in mcp/lib/common.mjs envNum.

/** `name` as a number in [min, max] (`int`: rounded down); unset, empty or not a number → `def` */
export function envNum(name: string, def: number, min: number, max: number, int = false, env: Record<string, string | undefined> = process.env): number {
  const raw = env[name];
  if (raw === undefined || raw.trim() === '') return def;
  let v = Number(raw.trim());
  if (!Number.isFinite(v)) return def;
  if (int) v = Math.floor(v);
  return Math.min(max, Math.max(min, v));
}
