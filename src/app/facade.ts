/**
 * @role The facade: the headless instrument. `send()` is the only mutator, `probe()` the whole
 *   state as JSON, `on()` the event stream; tests, scripts and screens all enter here (0007).
 * @instead What a command does → src/app/execute.ts. The shape checks untyped input passes →
 *   src/app/wire.ts. This file wires the pieces together and owns their shared state.
 */
import { LOOKAHEAD_SECS } from "@/audio/transport";
import { createSessionStore, type SessionReader, type SessionState } from "@/state/store";

import { EventBus } from "./bus";
import type { Clock } from "./clock";
import type { Command, Envelope } from "./commands";
import type { Event } from "./events";
import { execute } from "./execute";
import { CommandQueue } from "./queue";
import type { Runtime } from "./runtime";
import { HEAP_READ_INTERVAL_MS, heapMb, type Stats } from "./stats";

export { HEAP_READ_INTERVAL_MS };

/** The whole session as JSON, with the clock's `at`. */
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
  /** Every event, as it is emitted, in order; returns unsubscribe. */
  on(listener: (event: Event) => void): () => void;
  /** The ring's view of recent events, oldest first. */
  ring(): Event[];
  /** Deliver scheduled envelopes that have come due. The host decides how often. */
  pump(): void;
  /** The session for subscribers, read-only by type: every write still goes through `send()`. */
  state: SessionReader;
};

// The composition root: this closure owns the store, bus, queue and scratch every member reads,
// and each member is a few lines of delegation into them. Split, that shared state would be
// threaded through helpers with one caller each.
// oxlint-disable-next-line max-lines-per-function
export function createInstrument(clock: Clock): Instrument {
  const store = createSessionStore();
  const bus = new EventBus(clock);
  const runtime: Runtime = { store, bus };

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
    probe: () => ({ at: clock.now(), ...store.getState() }),
    stats: () => {
      statsScratch.at = clock.now();
      statsScratch.events = bus.emitted();
      statsScratch.dropped = bus.dropped();
      statsScratch.queued = queue.depth();
      const wall = performance.now();
      if (wall - heapReadAt >= HEAP_READ_INTERVAL_MS) {
        heapReadAt = wall;
        statsScratch.heapMb = heapMb();
      }
      return statsScratch;
    },
    on: (listener) => bus.on(listener),
    ring: () => bus.ring(),
    pump: () => {
      queue.pump();
    },
    state: { getState: store.getState, subscribe: store.subscribe },
  };
}
