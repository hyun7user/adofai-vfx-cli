// The editor's level model (built dist/js/core), loaded once. A memoized PROMISE, so concurrent first calls load once.
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { EDITOR } from './common.mjs';

let core = null;
export function loadCore() {
  if (!core) {
    const js = (p) => pathToFileURL(path.join(EDITOR, 'dist', 'js', 'core', p)).href;
    core = Promise.all([import(js('doc.js')), import(js('timing.js'))])
      .then(([doc, timing]) => ({ AdofaiDoc: doc.AdofaiDoc, floorTimes: timing.floorTimes, beatToSec: timing.beatToSec }));
    core.catch(() => { core = null; });   // a failed load (e.g. dist not built yet) is retried on the next call
  }
  return core;
}
