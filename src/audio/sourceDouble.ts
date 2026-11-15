/**
 * @role The transport's fake graph: the rack's fake context with the one factory a voice adds, a
 *   buffer source that records when it was started and stopped, and a buffer that is only a
 *   length; and the whole host's on top of it, with the master bus's factories and a reporter
 *   that answers when a case says so. Test support, never production code.
 * @instead The fake context itself → src/audio/effects/rackFake.ts, which this extends rather
 *   than restates. One voice built on it, with its reporter in hand → src/audio/sourceHarness.ts.
 */
import { fakeContext, type FakeNode } from "./effects/rackFake";
import type { Reported, SourcePlan } from "./sourceReporter";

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

/** A buffer that holds samples as well as a length, for the host that generates and decodes. */
function sampledBuffer(channels: number, length: number, sampleRate: number): AudioBuffer {
  const data = Array.from({ length: channels }, () => new Float32Array(length));
  const buffer = {
    duration: length / sampleRate,
    length,
    numberOfChannels: channels,
    sampleRate,
    getChannelData: (channel: number) => data[channel],
    copyToChannel: (samples: Float32Array, channel: number) => {
      data[channel]?.set(samples);
    },
  };
  // oxlint-disable-next-line no-unsafe-type-assertion -- the host reads only the members above
  return buffer as unknown as AudioBuffer;
}

/** The barrier an offline host posts down a reporter's port, and the processor's answer. */
type SyncAsked = { t: "sync"; token: number };

/**
 * A reporter node's port: every plan posted to it, in order (`null` for a halt), and `report`,
 * which answers as the processor would. A sync barrier is held apart from the plans until
 * `answerSyncs` answers every one asked so far, as the processor would once it had caught up, and
 * the word that a voice is gone goes nowhere.
 */
export function fakeReporterPort() {
  let listener: ((event: MessageEvent<unknown>) => void) | null = null;
  const plans: (SourcePlan | null)[] = [];
  const syncs: number[] = [];
  const port = {
    addEventListener: (_type: string, next: (event: MessageEvent<unknown>) => void) => {
      listener = next;
    },
    removeEventListener: () => {},
    start: () => {},
    postMessage: (message: SourcePlan | SyncAsked | { t: "dispose" } | null) => {
      if (message === null || !("t" in message)) plans.push(message);
      else if (message.t === "sync") syncs.push(message.token);
    },
    close: () => {},
  };
  const send = (message: Reported | { t: "synced"; token: number }): void => {
    // oxlint-disable-next-line no-unsafe-type-assertion -- the reader reads only `data`
    listener?.({ data: message } as MessageEvent<unknown>);
  };
  const report = (message: Reported): void => {
    send(message);
  };
  const answerSyncs = (): void => {
    for (const token of syncs.splice(0)) send({ t: "synced", token });
  };
  return { port, plans, report, answerSyncs };
}

/** The four ends of the limiter a master bus sets once and never moves. */
const limiterParam = () => ({ value: 0 });

/**
 * The fake context a whole audio host is built on: the transport's, plus the master bus's
 * factories, a destination, a clock state, buffers that hold samples, and a decode that answers
 * with one frame per byte, so a case can hand the host the empty decode a truncated file gives.
 * `Reporter` stands in for the global `AudioWorkletNode` a host constructs; each one built is
 * pushed onto `reporters`, newest last.
 */
// One fake host: every factory the master bus and a voice reach for, beside the reporter class
// the host constructs, which records into the same lists.
// oxlint-disable-next-line max-lines-per-function
export function hostContext(sampleRate = 48_000) {
  const fake = sourceContext();
  const reporters: Omit<ReturnType<typeof fakeReporterPort>, "port">[] = [];
  Object.assign(fake.context, {
    sampleRate,
    state: "running",
    destination: fake.node("destination"),
    createDynamicsCompressor: () =>
      Object.assign(fake.node("limiter"), {
        threshold: limiterParam(),
        knee: limiterParam(),
        ratio: limiterParam(),
        attack: limiterParam(),
        release: limiterParam(),
      }),
    createWaveShaper: () => Object.assign(fake.node("clip"), { curve: null, oversample: "none" }),
    createChannelSplitter: () => fake.node("splitter"),
    createBuffer: sampledBuffer,
    decodeAudioData: (bytes: ArrayBuffer) =>
      Promise.resolve(sampledBuffer(1, bytes.byteLength, sampleRate)),
  });
  class Reporter {
    port;
    constructor() {
      const { port, plans, report, answerSyncs } = fakeReporterPort();
      reporters.push({ plans, report, answerSyncs });
      this.port = port;
    }
    connect(to: unknown): unknown {
      return to;
    }
    disconnect(): void {}
  }
  return { ...fake, reporters, Reporter };
}
