/**
 * @role The facade: the headless instrument. `send()` is the only mutator, `probe()` the whole
 *   state as JSON, `on()` the event stream; tests, scripts and screens all enter here (0007).
 * @instead What a command does → src/app/execute.ts. The shape checks untyped input passes →
 *   src/app/wire.ts. This file wires the pieces together and owns their shared state.
 */
import { clearMasterPeek, emptyMasterPeek, type MasterPeek } from "@/audio/context";
import { clearSourcePeek, emptySourcePeek, type SourcePeek } from "@/audio/sourcePeek";
import { LOOKAHEAD_SECS } from "@/audio/transport";
import {
  createSessionStore,
  sourceIdsOf,
  type RackId,
  type SessionReader,
  type SessionState,
  type SessionStore,
} from "@/state/store";

import type { Emit, Engine } from "./audioEngine";
import { EventBus } from "./bus";
import type { Clock } from "./clock";
import type { Command, Envelope } from "./commands";
import type { Event } from "./events";
import { execute } from "./execute";
// The composition root names each piece it joins once: the count is how many pieces there are.
// oxlint-disable-next-line import/max-dependencies
import { CommandQueue } from "./queue";
import type { Runtime } from "./runtime";
import { BYTES_PER_MB, HEAP_READ_INTERVAL_MS, heapMb, type Stats } from "./stats";

export { HEAP_READ_INTERVAL_MS };

/**
 * The whole session as JSON, with `at`: how long this performance has been running, which
 * `session.rewind` returns to nought. Not the audio clock: that is `stats().at`, which an
 * envelope's own `at` is stated on.
 */
type Probe = { at: number } & SessionState;

/**
 * How late a command may be delivered before it is an xrun. The live host pumps on an interval,
 * so a scheduled envelope is a few milliseconds late by construction; this sits above that noise
 * floor, at the transport's whole lookahead, so it fires only when the pump itself did not run.
 */
const XRUN_LATE_SECS = LOOKAHEAD_SECS;

export type Instrument = {
  /** The only way to change anything. A bare command is an envelope meaning now. */
  send(input: Command | Envelope): void;
  /** The full state as JSON: what a caller asserts on for state, as the log is for behavior. */
  probe(): Probe;
  /**
   * The counters, for a reader that runs every frame: one preallocated object refilled in place,
   * never allocated. The heap, whose source allocates to be read, is asked on its own cadence.
   */
  stats(): Readonly<Stats>;
  /**
   * Turn `stats().audioLoad` on and off. The audio thread reports its load only while something
   * asks, so the counter costs nothing while nobody is reading it.
   */
  measureRenderLoad(enabled: boolean): void;
  /** Every event, as it is emitted, in order; returns unsubscribe. */
  on(listener: (event: Event) => void): () => void;
  /** The ring's view of recent events, oldest first. */
  ring(): Event[];
  /** Deliver scheduled envelopes that have come due. The host decides how often. */
  pump(): void;
  /**
   * The per-frame read, the third channel beside probe() and the log: a source's playhead, meter
   * and lane phases as numbers, or the master rack's with `null`. It never allocates: each call
   * refills one object per source, valid until the next read of the same one. With no engine it
   * reads zeros, the way probe() reads a silent session.
   */
  peek(source: RackId): Readonly<SourcePeek>;
  /** The same read for the whole output: one object, refilled in place, zeros with no engine. */
  masterPeek(): Readonly<MasterPeek>;
  /** The session for subscribers, read-only by type: every write still goes through `send()`. */
  state: SessionReader;
};

/**
 * `makeEngine` is a factory rather than an engine because the engine emits: it needs the bus this
 * function is about to build. Omit it and the instrument runs with no audio at all, which is what
 * the pure tests use.
 */
// The composition root: this closure owns the store, bus, queue and scratch every member reads,
// and each member is a few lines of delegation into them. Split, that shared state would be
// threaded through helpers with one caller each.
// oxlint-disable-next-line max-lines-per-function
export function createInstrument(
  clock: Clock,
  makeEngine?: (store: SessionStore, emit: Emit) => Engine,
): Instrument {
  const store = createSessionStore();
  const bus = new EventBus(clock);
  const engine =
    makeEngine?.(store, (body, at) => {
      bus.emit(body, at);
    }) ?? null;
  /**
   * Where this performance's elapsed run is measured from. The audio clock cannot be rewound:
   * every envelope is stamped against it, and `stats().at` still reads it. So a rewind moves this
   * instead, and `probe().at` is the clock less it.
   */
  let runFrom = 0;
  const runtime: Runtime = {
    store,
    bus,
    engine,
    rewind: () => {
      runFrom = clock.now();
    },
  };
  // The peek scratch: one object per source, minted on its first read and refilled after that.
  const scratch = new Map<RackId, SourcePeek>();
  const masterScratch = emptyMasterPeek();

  // The counters' scratch: stats() is read once a frame, and a fresh object per read would be
  // garbage sixty times a second.
  const statsScratch: Stats = {
    at: 0,
    events: 0,
    dropped: 0,
    queued: 0,
    decoding: 0,
    context: "none",
    audioLoad: null,
    heapMb: null,
    bufferMb: 0,
  };
  /** Wall time the heap was last asked at; -Infinity so the first read always asks. */
  let heapReadAt = Number.NEGATIVE_INFINITY;

  // The one envelope the innermost send() is delivering, as the ticket its enqueue was handed.
  // It decides where a throw goes: the synchronous caller gets its own command's throw back, but
  // any other envelope has no caller by the time it runs (enqueue drains everything due, so a
  // stale scheduled command can come due inside an innocent send()), and its throw becomes an
  // error event instead. A ticket per envelope, not the command's identity, because a caller may
  // send one command object twice; and not a flag, which a re-entrant send() would clear.
  let syncTicket: unknown = null;

  const queue = new CommandQueue(clock, (cmd, dueAt, ticket) => {
    const late = clock.now() - dueAt;
    if (late > XRUN_LATE_SECS) {
      bus.emit({ t: "xrun", detail: `${cmd.t} delivered ${(late * 1000).toFixed(1)}ms late` });
    }
    try {
      execute(cmd, runtime);
    } catch (error) {
      if (ticket === syncTicket) throw error;
      bus.emit({ t: "error", detail: `${cmd.t}: ${String(error)}` });
    }
  });

  return {
    send: (input) => {
      const raw: unknown = input;
      if (typeof raw !== "object" || raw === null) {
        throw new TypeError(`not a command or envelope: ${String(raw)}`);
      }
      const envelope: Envelope = "cmd" in input ? input : { cmd: input };
      // Checked here, while there is a caller to throw to: scheduled for later, a null cmd would
      // surface as a throw inside some future pump() with nobody's stack.
      const cmd: unknown = envelope.cmd;
      if (typeof cmd !== "object" || cmd === null) {
        throw new TypeError(`envelope.cmd is not a command: ${String(cmd)}`);
      }
      const ticket = {};
      const outer = syncTicket;
      syncTicket = ticket;
      try {
        queue.enqueue(envelope, ticket);
      } finally {
        syncTicket = outer;
      }
    },
    probe: () => ({ at: clock.now() - runFrom, ...store.getState() }),
    stats: () => {
      statsScratch.at = clock.now();
      statsScratch.events = bus.emitted();
      statsScratch.dropped = bus.dropped();
      statsScratch.queued = queue.depth();
      statsScratch.context = engine?.contextState() ?? "none";
      statsScratch.audioLoad = engine?.renderLoad() ?? null;
      const wall = performance.now();
      if (wall - heapReadAt >= HEAP_READ_INTERVAL_MS) {
        heapReadAt = wall;
        statsScratch.heapMb = heapMb();
      }
      statsScratch.bufferMb = (engine?.bufferBytes() ?? 0) / BYTES_PER_MB;
      return statsScratch;
    },
    measureRenderLoad: (enabled) => {
      engine?.measureRenderLoad(enabled);
    },
    on: (listener) => bus.on(listener),
    ring: () => bus.ring(),
    pump: () => {
      queue.pump();
    },
    peek: (source) => {
      // A removed source's scratch would otherwise go on answering zeros for something gone.
      if (source !== null && !sourceIdsOf(store.getState().sourceList).includes(source)) {
        throw new Error(`no source ${source}`);
      }
      let out = scratch.get(source);
      if (out === undefined) {
        out = emptySourcePeek();
        scratch.set(source, out);
      }
      if (engine === null) clearSourcePeek(out);
      else engine.peek(source, out);
      return out;
    },
    masterPeek: () => {
      if (engine === null) clearMasterPeek(masterScratch);
      else engine.masterPeek(masterScratch);
      return masterScratch;
    },
    state: { getState: store.getState, subscribe: store.subscribe },
  };
}
