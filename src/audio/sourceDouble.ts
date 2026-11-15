/**
 * @role The transport's fake graph: the rack's fake context with the one factory a voice adds, a
 *   buffer source that records when it was started and stopped, and a buffer that is only a
 *   length. Test support, never production code.
 * @instead The fake context itself → src/audio/effects/rackFake.ts, which this extends rather
 *   than restates. One voice built on it, with its reporter in hand → src/audio/sourceHarness.ts.
 */
import { fakeContext, type FakeNode } from "./effects/rackFake";

type FakeSource = FakeNode & {
  buffer: AudioBuffer | null;
  /** One `[when, offset]` per start: both halves of what a resume moves. */
  started: [when: number, offset: number][];
  stops: number;
};

/** A buffer of `duration` seconds. The voice reads nothing of a buffer but its length. */
export function fakeBuffer(duration: number): AudioBuffer {
  // oxlint-disable-next-line no-unsafe-type-assertion -- only `duration` is ever read
  return { duration } as unknown as AudioBuffer;
}

/** The rack's fake context, and every buffer source a voice built on it, newest last. */
export function sourceContext() {
  const fake = fakeContext();
  const sources: FakeSource[] = [];
  Object.assign(fake.context, {
    createBufferSource: () => {
      const started: FakeSource["started"] = [];
      const source = Object.assign(fake.node(`source-${sources.length}`), {
        buffer: null,
        started,
        stops: 0,
        start: (when: number, offset: number) => {
          started.push([when, offset]);
        },
        stop: () => {
          source.stops += 1;
        },
      });
      sources.push(source);
      return source;
    },
  });
  return { ...fake, sources };
}
