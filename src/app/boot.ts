/**
 * @role The live host's start-up: what an instrument waits on before it exists (every worklet
 *   registered and the session's database open, the two in flight together), and the one place
 *   its engine is joined to a live context.
 * @instead Getting the worklets onto a context → src/audio/worklet.ts. Making the context →
 *   src/audio/context.ts. The database's own transactions → src/state/repository.ts. Attaching the
 *   result to the page → src/main.tsx.
 */
import { loadWorklets } from "@/audio/worklet";
import { openIndexedDbRepository } from "@/state/repository";

import { contextClock } from "./clock";
import { createAudioEngine } from "./engine";
import { createInstrument, type Instrument } from "./facade";
import { intervalTicker, PUMP_MS } from "./queue";

/**
 * Both at once, failing the moment either does. The other is still running then with nothing
 * left to await it, so a failure it comes to later is logged rather than dropped, and handled, so
 * it is never an unhandled rejection on top of the one start-up already reported.
 */
function together<A, B>(a: Promise<A>, b: Promise<B>): Promise<[A, B]> {
  const both = Promise.all([a, b]);
  both.catch((first: unknown) => {
    for (const each of [a, b]) {
      each.catch((reason: unknown) => {
        if (reason !== first)
          console.error("web-audio-base: a second start-up step failed", reason);
      });
    }
  });
  return both;
}

/**
 * The instrument on `ctx`, once every processor is registered and its database is open. Nothing
 * can construct a node for a processor that is not registered yet, so the engine is not built
 * until they all are (0006), and a module that fails to load fails the boot rather than leaving a
 * source with no reporter. Hydration runs after, behind the instrument's `ready` (0011).
 */
export async function bootInstrument(
  ctx: AudioContext,
  factory: IDBFactory = indexedDB,
): Promise<Instrument> {
  const [, repository] = await together(loadWorklets(ctx), openIndexedDbRepository(factory));
  // The live clock starts on a gesture, and a play is that gesture.
  return createInstrument(
    contextClock(ctx),
    (store, emit) => createAudioEngine(ctx, store, emit, () => ctx.resume()),
    // Pumped on an interval only while an envelope waits; an idle instrument runs no timer.
    { repository, ticker: intervalTicker(PUMP_MS) },
  );
}
