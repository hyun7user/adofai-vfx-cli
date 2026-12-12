// storyboard.json -> level object — port of gen/vfxgen/build.py.
import { Chart } from './timing.ts';
import { Ctx, expand, decoration } from './macros.ts';
import { buildLevel } from './chart.ts';
import { dumps } from './doc.ts';

export function build(sb: any, calib = false): { level: any; ctx: Ctx } {
  if (sb.schema !== 'ai16-storyboard/1') throw new Error(`unexpected storyboard schema '${sb.schema}'`);
  const c = new Chart(sb.meta);
  if (!c.checkReelAlignment()) throw new Error('song.reelStartSec + offset does not land floor 1 on reelBeatOfFloor1');
  const ctx = new Ctx(sb, c);
  const decos: any[] = [];
  for (const d of sb.decorations) {
    if (d.debugOnly && !calib) continue;
    decos.push(decoration(ctx, sb.decoDefaults || {}, d, calib));
  }
  const acts: any[] = [];
  sb.timeline.forEach((item: any, i: number) => {
    let evs: any[];
    try { evs = expand(ctx, item); } catch (e: any) {
      throw new Error(`timeline[${i}] ${JSON.stringify(item).slice(0, 160)}: ${e.message}`);
    }
    acts.push(...evs);
  });
  // grouped by floor as the editor saves; Array.prototype.sort is stable, so timeline order is kept
  acts.sort((a, b) => a.floor - b.floor);
  return { level: buildLevel(sb.meta, acts, decos, sb.palette), ctx };
}

export function buildText(sb: any, calib = false): string {
  return dumps(build(sb, calib).level);
}
