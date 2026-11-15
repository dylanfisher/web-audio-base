/**
 * @role The silent Engine the command tests build their graph double on: one implementation of
 *   the whole contract that does nothing observable, with the methods a case is about spread
 *   over it.
 * @instead The real host → src/app/engine.ts. Nothing in production imports this file: it exists
 *   so a method added to `Engine` costs one edit here instead of one per test that names it.
 */
import { fromIds } from "@/lib/records";
import { GEN_SECS } from "@/lib/waveform";
import { sourceIdsOf, sourceIn } from "@/state/store";

import type { Engine } from "./audioEngine";

/** `load` reports the generated length, because a zero-length load is a source nothing plays. */
export const silentEngine = (overrides: Partial<Engine> = {}): Engine => ({
  addSource: () => {},
  removeSource: () => {},
  load: () => GEN_SECS,
  loadBlob: () => Promise.resolve(GEN_SECS),
  play: () => {},
  stop: () => {},
  pause: () => {},
  seek: () => {},
  planned: () => false,
  setMuted: () => {},
  setParam: () => {},
  setAutomation: () => {},
  addEffect: () => 0,
  setEffectBypass: () => {},
  removeEffect: () => {},
  reorderEffects: () => {},
  endGesture: () => {},
  silence: () => {},
  peek: () => {},
  masterPeek: () => {},
  contextState: () => "running",
  renderLoad: () => null,
  measureRenderLoad: () => {},
  bufferBytes: () => 0,
  // Every source the session plays measures the generated length, whatever it names.
  prepareRestore: (session) =>
    Promise.resolve({
      durations: fromIds(sourceIdsOf(session.sourceList), (id) =>
        sourceIn(session.sources, id).source === null ? 0 : GEN_SECS,
      ),
      commit: () => {},
      discard: () => {},
    }),
  ...overrides,
});
