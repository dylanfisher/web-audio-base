/**
 * @role A performance rendered offline: the same commands through the same instrument on its own
 *   `OfflineAudioContext`, faster than realtime, and a fingerprint of what came out (0014).
 * @instead The live instrument → src/app/facade.ts. A render builds its own, because it is a second
 *   session and must not disturb the one being played. Measuring the result →
 *   src/lib/fingerprint.ts; no tolerance is decided here.
 */
import { AUTOMATION_REARM_SECS, RENDER_QUANTUM } from "@/audio/transport";
import { loadWorklets } from "@/audio/worklet";
import { applyFades, assertFadeSecs } from "@/lib/fade";
import { fingerprint, type Fingerprint } from "@/lib/fingerprint";
import type { RenderProgress } from "@/lib/progress";
import type { BlobId } from "@/lib/source";
import type { SessionRepository } from "@/state/repository";

import type { AudioEngine } from "./audioEngine";
import { contextClock } from "./clock";
import type { Command, Envelope } from "./commands";
// The offline host assembles the whole instrument on its own context (worklets, engine, facade,
// storage) and then measures, fades and encodes what came out: one import per piece.
// oxlint-disable-next-line import/max-dependencies
import { createAudioEngine } from "./engine";
import type { Event } from "./events";
import { createInstrument, type Probe } from "./facade";
import { encodeWavOffThread } from "./wavEncode";

/**
 * The render's own rate and width, fixed rather than borrowed from the device: a fingerprint taken
 * at whatever rate this machine's output runs at would compare against a golden taken on another
 * machine's, and the difference would read as a regression.
 */
export const RENDER_SAMPLE_RATE = 48_000;
const RENDER_CHANNELS = 2;

export type RenderSpec = {
  /** How long to render, in seconds of the timeline the envelopes are stamped against. */
  secs: number;
  /** Wire input in the shapes `send()` takes; a bare command means the render's start. */
  envelopes: (Command | Envelope)[];
  /** Times, in render seconds, to take a probe at. One at the end is always taken. */
  probes?: number[];
  /**
   * The bytes this render's own instrument may read. It has no storage of its own, so a session
   * whose sources were imported is rendered by handing over exactly those sources' bytes.
   */
  blobs?: ReadonlyMap<BlobId, Uint8Array<ArrayBuffer>>;
  /**
   * Seconds dropped from the head of the result before anything measures, fades or encodes it:
   * arithmetic over the rendered samples, beside the fade, and not a graph node. An export's
   * warm-up is dropped this way.
   */
  fromSecs?: number;
  /** Seconds of linear fade at each end of the result, after the graph produced it. */
  fadeInSecs?: number;
  fadeOutSecs?: number;
  wav?: boolean;
  /**
   * Told what this render has done so far, at every stop the pump already makes and once more
   * when the samples are finished. The render measures its own rate rather than being told one,
   * because a rate is a fact about the machine it ran on.
   */
  onProgress?: (progress: RenderProgress) => void;
};

type RenderProbe = {
  /** How many events had been emitted when it was taken: where it belongs in the stream. */
  after: number;
  probe: Probe;
};

export type RenderResult = {
  /** In seq order, which is emission order: the order a live run prints them in. */
  events: Event[];
  /** Every probe asked for, plus the final one. */
  probes: RenderProbe[];
  fingerprint: Fingerprint;
  /** The encoded file itself, as bytes: an export saves it, and text would cost two copies more. */
  wav?: Uint8Array<ArrayBuffer>;
};

/**
 * The same result over ./scripts/drive's binding, which carries text and not bytes. The one
 * difference is the WAV, base64 there and bytes here, encoded once, at the wire.
 */
export type DrivenResult = Omit<RenderResult, "wav"> & { wav?: string };

/** Where a render can stop: the first quantum boundary at or after `at`. */
const boundary = (at: number): number =>
  (Math.ceil((Math.max(at, 0) * RENDER_SAMPLE_RATE) / RENDER_QUANTUM) * RENDER_QUANTUM) /
  RENDER_SAMPLE_RATE;

/**
 * Where the pump stops a render of `end` seconds, in order, and how many probes each stop owes.
 * A stop is a quantum boundary, so everything due inside one block is pumped by the same stop. What
 * is due at the start needs none: it is delivered before rendering begins. Lanes are re-armed at
 * the live cadence, because no interval fires while an offline context renders (0005).
 */
export function renderStops(
  envelopes: readonly (Command | Envelope)[],
  probes: readonly number[],
  end: number,
): { stops: number[]; probesAt: Map<number, number> } {
  const stops = new Set<number>();
  for (const input of envelopes) {
    const at = "cmd" in input ? input.at : undefined;
    if (at === undefined || at <= 0) continue;
    const stop = boundary(at);
    // Loud rather than unheard: a stop past the end never fires, so the command would never run
    // and the render would look as though it had.
    if (stop >= end) throw new RangeError(`an envelope at ${at}s is past the ${end}s render`);
    stops.add(stop);
  }
  for (let at = AUTOMATION_REARM_SECS; at < end; at += AUTOMATION_REARM_SECS) {
    const stop = boundary(at);
    if (stop < end) stops.add(stop);
  }
  const probesAt = new Map<number, number>();
  for (const at of probes) {
    const stop = boundary(at);
    // At or past the end it is the final probe, taken once the render is done.
    if (stop >= end) continue;
    stops.add(stop);
    probesAt.set(stop, (probesAt.get(stop) ?? 0) + 1);
  }
  // The array is this line's own, and the ES2022 lib this build targets has no `toSorted`.
  // oxlint-disable-next-line unicorn/no-array-sort
  const ordered = [...stops].sort((a, b) => a - b);
  return { stops: ordered, probesAt };
}

/**
 * One progress report: how much of the take exists, how much was asked for, and the gap between
 * two readings of the wall clock in seconds, never negative.
 */
export function renderProgress(
  totalSecs: number,
  renderedSecs: number,
  beganMs: number,
  nowMs: number,
): RenderProgress {
  return { renderedSecs, totalSecs, wallSecs: Math.max(nowMs - beganMs, 0) / 1000 };
}

/**
 * The storage a render's own instrument gets: an in-memory repository seeded with exactly the
 * bytes it was handed, holding whatever the render writes, and discarded with it. The session
 * being rendered is the live host's to store, so nothing here reaches that storage.
 */
function renderStorage(seed: ReadonlyMap<BlobId, Uint8Array<ArrayBuffer>>): SessionRepository {
  const held = new Map(seed);
  let saved: unknown;
  const read = (id: BlobId): Uint8Array<ArrayBuffer> => {
    const bytes = held.get(id);
    if (bytes === undefined) throw new Error(`a render was not given blob ${id}`);
    return bytes;
  };
  return {
    load: () => Promise.resolve(saved),
    save: (session) => {
      saved = session;
      return Promise.resolve();
    },
    ingest: async (bytes, id = crypto.randomUUID()) => {
      // Refused rather than overwritten, as the stored repository refuses it (0011).
      if (held.has(id)) throw new Error(`a render already holds blob ${id}`);
      held.set(id, new Uint8Array(await bytes.arrayBuffer()));
      return id;
    },
    blob: (id) => Promise.resolve(held.has(id) ? new Blob([read(id)]) : null),
    blobs: (ids) => Promise.resolve(new Map([...ids].map((id) => [id, read(id)]))),
    replace: (session, blobs) => {
      saved = session;
      for (const [id, bytes] of blobs) held.set(id, bytes);
      return Promise.resolve();
    },
  };
}

/**
 * Hand the rendered samples back once the fingerprint and the file have been taken out of them.
 * An offline context that loaded a worklet is kept alive by the browser, not by this file, and it
 * keeps the buffer it rendered; there is no `close()` on one. Detaching each channel's
 * ArrayBuffer is what frees them: the buffer keeps its frame count and its channels go empty. A
 * channel the WAV worker took is detached already, and moving it again would throw.
 */
function releaseSamples(buffer: AudioBuffer): void {
  for (let channel = 0; channel < buffer.numberOfChannels; channel++) {
    const samples = buffer.getChannelData(channel).buffer;
    if (samples.byteLength === 0) continue;
    // The clone is the transfer: it takes the backing store and is unreachable once this ends.
    structuredClone(samples, { transfer: [samples] });
  }
}

/** Yield to tasks until every blob load in flight has landed: a decode resolves on a task. */
async function decoded(instrument: { stats(): { decoding: number } }): Promise<void> {
  while (instrument.stats().decoding > 0) {
    // oxlint-disable-next-line no-await-in-loop
    await new Promise((resolve) => {
      setTimeout(resolve, 0);
    });
  }
}

/** What a render refuses before it builds anything, and the frame counts it renders against. */
function preflight(spec: RenderSpec): { frames: number; head: number } {
  if (!Number.isFinite(spec.secs) || spec.secs <= 0) {
    throw new RangeError(`a render needs a positive length: ${spec.secs}`);
  }
  const frames = Math.round(spec.secs * RENDER_SAMPLE_RATE);
  // `secs > 0` alone admits a length that rounds to no frames, which OfflineAudioContext refuses
  // with a DOMException rather than this file's own loud no.
  if (frames < 1) throw new RangeError(`a render shorter than one sample: ${String(spec.secs)}`);
  // Before the context and the render: a fade or a head that is not a length must not be found
  // ten minutes of rendering later.
  assertFadeSecs(spec.fadeInSecs ?? 0, "a fade in");
  assertFadeSecs(spec.fadeOutSecs ?? 0, "a fade out");
  const head = Math.round(assertFadeSecs(spec.fromSecs ?? 0, "a render head") * RENDER_SAMPLE_RATE);
  if (head >= frames) {
    throw new RangeError(`a render head of ${head} frames drops the whole ${frames}-frame render`);
  }
  return { frames, head };
}

/**
 * Render a file of envelopes and measure the result.
 *
 * The one thing offline needs that live does not is a pump that rides the render: an offline
 * context's clock moves only while it renders, and nothing on the main thread runs meanwhile. So
 * every moment something is due becomes a `suspend`, where the queue is pumped and the lanes are
 * armed, and the render resumes from there.
 */
// The whole host, as one linear sequence: build the context, wire the pump to it, render,
// measure. Split, a context and an instrument would be handed between helpers with one caller.
// oxlint-disable-next-line max-lines-per-function
export async function renderOffline(spec: RenderSpec): Promise<RenderResult> {
  const { frames, head } = preflight(spec);
  const end = frames / RENDER_SAMPLE_RATE;
  const { stops, probesAt } = renderStops(spec.envelopes, spec.probes ?? [], end);
  const ctx = new OfflineAudioContext({
    numberOfChannels: RENDER_CHANNELS,
    length: frames,
    sampleRate: RENDER_SAMPLE_RATE,
  });
  // A worklet is a precondition of the context: no voice can be built before it is (0006).
  await loadWorklets(ctx);

  const events: Event[] = [];
  const probes: RenderProbe[] = [];
  let built: AudioEngine | undefined;
  const instrument = createInstrument(
    contextClock(ctx),
    (store, emit) => {
      // No resumer: the pump drives suspension, and a second resumer would fight it.
      built = createAudioEngine(ctx, store, emit, null);
      return built;
    },
    {
      repository: spec.blobs === undefined ? null : renderStorage(spec.blobs),
      autosave: false,
      // Nothing can ask a render to undo, so a checkpoint per edit would be built for no reader.
      history: false,
    },
  );
  const engine = built;
  if (engine === undefined) throw new Error("the offline engine was not constructed");
  const stopListening = instrument.on((event) => {
    events.push(event);
  });
  // With storage the instrument hydrates first, and a command sent before then would wait for it
  // rather than run in the order below.
  await instrument.ready;

  // Set the moment before samples start moving: the worklets and the serial decodes are not
  // rendering, and a rate that counted them would understate this machine.
  let beganMs = 0;
  const say = (renderedSecs: number): void => {
    spec.onProgress?.(renderProgress(end, renderedSecs, beganMs, performance.now()));
  };

  /** Ride the render: stop it where something is due, hand the queue over, let it carry on. */
  const pumpAt = async (stop: number): Promise<void> => {
    await ctx.suspend(stop);
    say(stop);
    // Reports made before this stop may still be crossing to the main thread. Drain them before a
    // due command replaces a plan, so only the later reports read as stale (0006).
    await engine.syncReports();
    instrument.pump();
    // A blob loaded here lands before the clock moves, as one before the render does.
    await decoded(instrument);
    // After the queue, so a play due at this stop arms its own lanes first and this only extends
    // the horizon it laid down.
    engine.armAutomation();
    for (let due = probesAt.get(stop) ?? 0; due > 0; due--) {
      probes.push({ after: events.length, probe: instrument.probe() });
    }
    // A command just delivered may have posted a plan; prove it landed before time moves again.
    await engine.syncReports();
    await ctx.resume();
  };

  /**
   * The host, released by hand through the disposal path the live app walks: this context outlives
   * the render (`releaseSamples`), so every decoded source stays reachable through its graph until
   * its source is removed. A second pass reads an emptied list and sends nothing.
   */
  const releaseHost = (): void => {
    for (const { id } of instrument.state.getState().sourceList) {
      instrument.send({ t: "source.remove", source: id });
    }
  };

  let buffer: AudioBuffer;
  try {
    // Serial across a decode: a blob load finishes later, and every command after it names a
    // source with nothing loaded yet, which a synchronous run would have refused.
    for (const input of spec.envelopes) {
      instrument.send(input);
      // oxlint-disable-next-line no-await-in-loop
      await decoded(instrument);
    }
    // What is due at zero ran before rendering; its plans are messages, so prove the reporter took
    // them before the clock moves.
    await engine.syncReports();

    // Scheduled only now, once nothing before the render can throw: a suspension asked for
    // earlier would wait on a render that never starts, with nobody awaiting it. Order does not
    // matter: each is keyed by its own time on the timeline.
    const pumps = stops.map((stop) => pumpAt(stop));
    // Awaited beside the render: a suspend or resume that rejects is a render that never ran a
    // command, and this file's whole job is to be deterministic.
    beganMs = performance.now();
    [buffer] = await Promise.all([ctx.startRendering(), Promise.all(pumps)]);
    say(end);
    // The render resolves when its samples are done, not when the worklet's last reports arrive.
    await engine.syncReports();
    probes.push({ after: events.length, probe: instrument.probe() });
  } catch (error) {
    releaseHost();
    throw error;
  } finally {
    stopListening();
  }

  // Views, not copies: the head is dropped by moving where every read starts.
  const channels = Array.from({ length: buffer.numberOfChannels }, (_, channel) => {
    const data = buffer.getChannelData(channel);
    return head === 0 ? data : data.subarray(head);
  });
  // Before anything measures or encodes: the fingerprint of a faded export is the fingerprint of
  // the file that leaves.
  applyFades(channels, buffer.sampleRate, spec.fadeInSecs ?? 0, spec.fadeOutSecs ?? 0);
  try {
    // Before the encode: the decoded sources are copies this render has finished with, and the
    // encode is the allocation they would otherwise sit beside.
    releaseHost();
    // Measured before the encode, which moves the samples to the WAV worker and leaves these
    // views empty (0016).
    const measured = fingerprint(channels, buffer.sampleRate);
    return {
      events,
      probes,
      fingerprint: measured,
      ...(spec.wav === true ? { wav: await encodeWavOffThread(channels, buffer.sampleRate) } : {}),
    };
  } finally {
    // However it ends: an encode of an hour is the likeliest throw here, and a throw that skipped
    // this would leave the rendered buffer rooted with nothing able to reach it.
    releaseHost();
    releaseSamples(buffer);
  }
}
