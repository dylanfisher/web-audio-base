/**
 * @role One source voice on the fake context, with its reporter's port in the test's hand: what
 *   every transport case is driven against. Test support, and the one file besides the voice's
 *   own that scripts/arch lets build one.
 * @instead The fake context → src/audio/sourceDouble.ts. The cases → src/audio/source.test.ts.
 */
import { createSourceVoice } from "./source";
import { fakeBuffer, fakeReporterPort, sourceContext } from "./sourceDouble";
import type { StopReason } from "./sourceReport";

/** How long the buffer every harness loads is, in seconds. */
export const HARNESS_SECS = 4;

/** `loaded` false leaves the voice holding nothing, for the cases about an empty source. */
export function sourceHarness(loaded = true) {
  const fake = sourceContext();
  const { port, plans, report } = fakeReporterPort();
  const reporter = { port, disconnect: () => {} };
  /** The processor's `started` for the plan posted last. */
  const start = (): void => {
    const plan = plans.at(-1);
    if (plan === null || plan === undefined) throw new Error("no plan is standing to start");
    report({ t: "started", id: plan.id, at: plan.startTime, offset: plan.offset });
  };
  const starts: [at: number, offset: number][] = [];
  const stops: { reason: StopReason; held: number | null }[] = [];
  const voice = createSourceVoice(
    fake.context,
    fake.node("destination"),
    // oxlint-disable-next-line no-unsafe-type-assertion -- only the port and disconnect are used
    reporter as unknown as AudioWorkletNode,
    {
      started: (at, offset) => {
        starts.push([at, offset]);
      },
      stopped: (reason, held) => {
        stops.push({ reason, held });
      },
    },
  );
  if (loaded) voice.load(fakeBuffer(HARNESS_SECS));
  return { ...fake, voice, plans, report, start, starts, stops };
}
