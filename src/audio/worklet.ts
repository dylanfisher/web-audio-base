/**
 * @role The one place a worklet module is loaded: `?url` plus `addModule`, so a context is never
 *   handed one list of processors live and another offline.
 * @instead A processor's own code → src/audio/worklets/. This file only gets them onto a context.
 */
// `?url` is Vite's, not a module specifier: what is imported is the emitted asset's path, and
// ./worklet.test.ts is what proves the pair.
// oxlint-disable-next-line import/default
import sourceReporterUrl from "./worklets/source-reporter.js?url";

/**
 * The registered name, as the main thread spells it. It is written twice by necessity: a worklet
 * runs in its own global scope and can import nothing, so `registerProcessor` in
 * ./worklets/source-reporter.js carries the other copy, and a mismatch is a runtime error at node
 * construction. ./worklet.test.ts asserts the pair.
 */
export const SOURCE_REPORTER = "source-reporter";

/**
 * Every worklet this app has. `?url` resolves to the dev server's path in dev and to the emitted
 * asset's hashed path in a build.
 */
const MODULES = [sourceReporterUrl];

/**
 * Resolves when every processor is registered. Whoever creates a context awaits this before the
 * first node is built on it, so a chain stays synchronous and an unregistered processor throws at
 * construction rather than being quietly bypassed (0006).
 */
export async function loadWorklets(ctx: BaseAudioContext): Promise<void> {
  await Promise.all(MODULES.map((url) => ctx.audioWorklet.addModule(url)));
}
