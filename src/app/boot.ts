/**
 * @role The live host's start-up: what an instrument waits on before it exists, and the one place
 *   its engine is joined to a live context.
 * @instead Getting the worklets onto a context → src/audio/worklet.ts. Making the context →
 *   src/audio/context.ts. Attaching the result to the page → src/main.tsx.
 */
import { loadWorklets } from "@/audio/worklet";

import { contextClock } from "./clock";
import { createAudioEngine } from "./engine";
import { createInstrument, type Instrument } from "./facade";

/**
 * The instrument on `ctx`, once every processor is registered. Nothing can construct a node for a
 * processor that is not registered yet, so the engine is not built until they all are (0006), and
 * a module that fails to load fails the boot rather than leaving a source with no reporter.
 */
export async function bootInstrument(ctx: AudioContext): Promise<Instrument> {
  await loadWorklets(ctx);
  // The live clock starts on a gesture, and a play is that gesture.
  return createInstrument(contextClock(ctx), (store, emit) =>
    createAudioEngine(ctx, store, emit, () => ctx.resume()),
  );
}
