/**
 * @role The facade: the headless instrument. `send()` is the only mutator, `probe()` the whole
 *   state as JSON, `on()` the event stream; tests, scripts and screens all enter here (0007).
 * @instead What a command does → src/app/execute.ts. The shape checks untyped input passes →
 *   src/app/wire.ts. This file wires the pieces together and owns their shared state.
 */
// The composition root of the store, bus, queue, history and graph: past the soft cap and under
// the hard one, because every member is a few lines of delegation into the state this one closure
// owns. `max-lines` has no per-site form, so this is the only shape it can take.
// oxlint-disable max-lines
import { clearMasterPeek, emptyMasterPeek, type MasterPeek } from "@/audio/context";
import { clearSourcePeek, emptySourcePeek, type SourcePeek } from "@/audio/sourcePeek";
import { LOOKAHEAD_SECS } from "@/audio/transport";
import { fromIds } from "@/lib/records";
import { sessionArchiveFile } from "@/lib/sessionArchive";
import type { BlobId } from "@/lib/source";
import type { SessionRepository } from "@/state/repository";
import { sessionSnapshot, type Session, type SessionSnapshot } from "@/state/session";
import {
  createSessionStore,
  replaceSession,
  holdsSource,
  sourceIdsOf,
  type RackId,
  type SessionReader,
  type SessionState,
  type SessionStore,
} from "@/state/store";

import type { Emit, Engine } from "./audioEngine";
// The composition root names each piece it joins once: the count is how many pieces there are.
// oxlint-disable-next-line import/max-dependencies
import { EventBus } from "./bus";
import type { Clock } from "./clock";
import type { Command, Envelope, GroupedEditCommand, SessionArchiveHandle } from "./commands";
import type { Event, EventBody } from "./events";
import { execute } from "./execute";
import { gestureOf, groupGesture, SessionHistory, type HistoryState } from "./history";
import { CommandQueue, type Ticker } from "./queue";
import { createPersistence } from "./persistence";
import { restoredSessionState } from "./restore";
import { playingPositions } from "./restorePositions";
import type { Runtime } from "./runtime";
import { BYTES_PER_MB, HEAP_READ_INTERVAL_MS, heapMb, type Stats } from "./stats";
import { assertGroupedEdits, expandsIntoGroup, isDurableEdit } from "./wire";

/**
 * The whole session as JSON, with `at`: how long this performance has been running, which
 * `session.rewind` returns to nought. Not the audio clock: that is `stats().at`, which an
 * envelope's own `at` is stated on.
 */
export type Probe = { at: number } & SessionState;

/** The live state a checkpoint becomes with no graph: nothing is loaded, so nothing lasts. */
const silentState = (target: Session): SessionState =>
  restoredSessionState(
    target,
    fromIds(sourceIdsOf(target.sourceList), () => 0),
  );

/**
 * How late a command may be delivered before it is an xrun. The live host pumps on an interval,
 * so a scheduled envelope is a few milliseconds late by construction; this sits above that noise
 * floor, at the transport's whole lookahead, so it fires only when the pump itself did not run.
 */
const XRUN_LATE_SECS = LOOKAHEAD_SECS;

export type Instrument = {
  /** The only way to change anything. A bare command is an envelope meaning now. */
  send(input: Command | Envelope): void;
  /**
   * Store a file's bytes exactly as imported and answer the blob id a `source.load` names them
   * by. Nothing in the session changes until that load (0011).
   */
  ingest(file: File): Promise<BlobId>;
  /**
   * The durable session and exactly the bytes it names, as one archive file called `name`, once
   * every load in flight has landed (0012).
   */
  exportSession(name: string): Promise<File>;
  /** The durable session and exactly the bytes it names, once every load in flight has landed. */
  snapshot(): Promise<SessionSnapshot>;
  /**
   * Parse and validate an archive and stage it, changing nothing: the handle is what a
   * `session.import` names. A container, session or set of bytes that is not exactly this
   * build's is refused here, before any command.
   */
  ingestSession(file: File): Promise<SessionArchiveHandle>;
  /**
   * Settles once the stored session has been hydrated. A command sent before then waits for it,
   * so it lands on the restored session rather than under it.
   */
  ready: Promise<void>;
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
  /**
   * Deliver scheduled envelopes that have come due. An instrument built with a `ticker` calls it
   * itself while anything waits; any other host decides how often.
   */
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
  /** Whether there is anything to undo or redo, for a surface that greys its buttons out. */
  history: {
    getState: () => HistoryState;
    subscribe: (listener: () => void) => () => void;
  };
};

/** What an instrument may be handed beside its clock and its graph. */
export type InstrumentOptions = {
  /**
   * The wall clock, in milliseconds, that history times a gesture's quiet on: a hand moves in the
   * room, so it is not the audio clock. `performance.now` unless a test holds it still.
   */
  wall?: () => number;
  /** Where the session and its blobs are kept. Without one nothing is stored or hydrated. */
  repository?: SessionRepository | null;
  /** Whether a store write schedules a save; true unless the storage is thrown away (0011). */
  autosave?: boolean;
  /**
   * Whether durable edits are checkpointed for undo; true unless nothing can ever ask for one, as
   * on a render's own instrument (0014). Without it an undo or a redo is refused on the log.
   */
  history?: boolean;
  /**
   * What pumps scheduled envelopes while any wait, started when one is queued and stopped when
   * the queue drains. Without one the host calls `pump()` itself, as a render does.
   */
  ticker?: Ticker;
};

/**
 * `makeEngine` is a factory rather than an engine because the engine emits: it needs the bus this
 * function is about to build. Omit it and the instrument runs with no audio at all, which is what
 * the pure tests use. Without `options.repository`, nothing is stored, hydrated or read back.
 */
// The composition root: this closure owns the store, bus, queue and scratch every member reads,
// and each member is a few lines of delegation into them. Split, that shared state would be
// threaded through helpers with one caller each.
// oxlint-disable-next-line max-lines-per-function
export function createInstrument(
  clock: Clock,
  makeEngine?: (store: SessionStore, emit: Emit) => Engine,
  options: InstrumentOptions = {},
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
  const history = new SessionHistory(sessionSnapshot(store.getState()), options.wall);
  const recording = options.history ?? true;
  const take = (): Session => sessionSnapshot(store.getState());
  /**
   * Bumped by every durable edit and every restore: a restore that awaited the graph and finds it
   * moved has been overtaken by later intent, and lands nowhere.
   */
  let intent = 0;
  /**
   * The serial chain restores and rollbacks run on, so two never prepare against each other's
   * session. Each operation's own caller hears its failure, so the chain only orders.
   */
  let tail: Promise<unknown> = Promise.resolve();
  const onTail = <T>(work: () => Promise<T>): Promise<T> => {
    const operation = tail.then(work);
    tail = operation.then(
      () => null,
      () => null,
    );
    return operation;
  };
  /** The one peek object a restore reads every carried playhead through. */
  const restoreScratch = emptySourcePeek();
  const persistence = createPersistence({
    store,
    bus,
    history,
    repository: options.repository ?? null,
    autosave: options.autosave ?? true,
    onTail,
    execute: (cmd) => execute(cmd, runtime),
    engine,
    overtake: () => {
      const token = overtake();
      return () => token === intent;
    },
  });
  const { readStored } = persistence;
  /** A later intent: every load in flight and every restore preparing now lands nowhere. */
  const overtake = (): number => {
    persistence.cancelLoads();
    return ++intent;
  };

  /**
   * Put `target` into the graph and the store, or with no graph into the store alone. Every
   * playing source the target gives the same sound is seeked to where it was and played again on
   * the far side of the commit, which is told so it reports no stop (0006). `current` is asked
   * once the graph is prepared, and false discards it: the target lands nowhere.
   */
  const land = async (target: Session, current: () => boolean): Promise<boolean> => {
    if (engine === null) {
      if (!current()) return false;
      replaceSession(store, silentState(target));
      return true;
    }
    const prepared = await engine.prepareRestore(target, readStored);
    if (!current()) {
      prepared.discard();
      return false;
    }
    const resuming = playingPositions(engine, store, target, restoreScratch);
    prepared.commit(new Set(resuming.keys()));
    // Seek before the session is replaced and play after it: the seek only holds a position in
    // state about to be overwritten, and by the play the store reads as the playing source it
    // never stopped being.
    for (const [source, position] of resuming) engine.seek(source, position);
    replaceSession(
      store,
      restoredSessionState(target, prepared.durations, new Set(resuming.keys())),
    );
    for (const source of resuming.keys()) engine.play(source);
    return true;
  };

  /**
   * `target` landed, unless a later intent overtakes it while the graph is prepared: then it
   * lands nowhere, and the log says so under `what`.
   */
  const restoreCheckpoint = (target: Session, what: Command["t"]): Promise<boolean> => {
    const token = overtake();
    const current = (): boolean => {
      if (token === intent) return true;
      bus.emit({ t: "error", detail: `${what}: overtaken by a later edit, so it lands nowhere` });
      return false;
    };
    return onTail(() => land(target, current));
  };

  const step = async (way: "undo" | "redo"): Promise<void> => {
    if (!recording) {
      bus.emit({ t: "error", detail: `history.${way}: this instrument records no history` });
      return;
    }
    const target = way === "undo" ? history.undoTarget() : history.redoTarget();
    if (target === null) {
      bus.emit({ t: "error", detail: `history.${way}: ${way} history is empty` });
      return;
    }
    const current = take();
    if (!(await restoreCheckpoint(target, `history.${way}`))) return;
    if (way === "undo") history.commitUndo(current);
    else history.commitRedo(current);
    bus.emit({ t: way === "undo" ? "history.undone" : "history.redone" });
  };

  /**
   * A failed group's way back: the snapshot from before it, landed on the serial chain the way an
   * undo is, so a source that was playing keeps playing. It overtakes anything in flight.
   */
  const rollBack = (before: Session, failure: unknown): Promise<void> => {
    overtake();
    return onTail(async () => {
      try {
        await land(before, () => true);
      } catch (rollbackError) {
        throw new Error(`history.group rollback failed after ${String(failure)}`, {
          cause: rollbackError,
        });
      }
    });
  };

  /**
   * One entry for an ordered list of edits. Its events are held until every command took, so a
   * group that fails publishes none of them; an error any of them would log is the failure. The
   * way back is built only when a command fails, from a snapshot taken before the first.
   */
  const historyGroup = async (commands: GroupedEditCommand[]): Promise<void> => {
    assertGroupedEdits(commands);
    // Before anything runs, so a group that throws still closes what was open: a group never
    // joins the entry before it.
    history.endGesture();
    const before = take();
    // A newer intent for any restore in flight; loads and the rest are left alone.
    intent++;
    // One save for the whole group, asked for once it has taken or been rolled back.
    persistence.holdAutosave(true);
    const held: { body: EventBody; at: number }[] = [];
    const groupRuntime: Runtime = {
      ...runtime,
      bus: {
        emit: (body, at) => {
          if (body.t === "error") throw new Error(body.detail);
          held.push({ body, at: at ?? clock.now() });
        },
      },
    };
    try {
      for (const command of commands) {
        // In order, even when a command's work outlives its call.
        // oxlint-disable-next-line no-await-in-loop
        await execute(command, groupRuntime);
      }
    } catch (error) {
      await rollBack(before, error).finally(() => {
        persistence.holdAutosave(false);
      });
      throw error;
    }
    persistence.holdAutosave(false);
    // A group about one value opens the gesture the rest of that drag's plain sets then join.
    if (recording) history.record(take, groupGesture(commands));
    for (const { body, at } of held) bus.emit(body, at);
  };

  const runtime: Runtime = {
    store,
    bus,
    engine,
    ...persistence.runtime,
    rewind: () => {
      runFrom = clock.now();
    },
    historyUndo: () => step("undo"),
    historyRedo: () => step("redo"),
    historyGroup,
    importArchive: persistence.importArchive,
    historyEndGesture: history.endGesture,
  };

  /**
   * Hydration or a group still running: every command after it waits, so it lands on what they
   * leave rather than under it, and a group's order is the log's.
   */
  let gate: Promise<void> | null = null;
  const closeBehind = (work: Promise<void>): Promise<void> => {
    const settled = work.finally(() => {
      if (gate === settled) gate = null;
    });
    gate = settled;
    return settled;
  };
  const run = (cmd: Command): void | Promise<void> => {
    if (gate !== null) {
      const after = (): void | Promise<void> => run(cmd);
      return gate.then(after, after);
    }
    if (expandsIntoGroup(cmd)) return closeBehind(Promise.resolve(execute(cmd, runtime)));
    // An import re-roots history rather than entering it.
    if (!isDurableEdit(cmd) || cmd.t === "session.import") return execute(cmd, runtime);
    intent++;
    // Still an edit and still a newer intent, with nothing to checkpoint it into.
    if (!recording) return execute(cmd, runtime);
    const gesture = gestureOf(cmd);
    // Before the write, because a held checkpoint reads the store when it is spent: a command
    // under another key settles the drag first, and a move of the same drag settles nothing.
    history.settleFor(gesture);
    const completion = execute(cmd, runtime);
    if (completion === undefined) {
      history.record(take, gesture);
      return;
    }
    return (async () => {
      await completion;
      history.record(take, gesture);
    })();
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

  const queue = new CommandQueue(
    clock,
    (cmd, dueAt, ticket) => {
      const late = clock.now() - dueAt;
      if (late > XRUN_LATE_SECS) {
        bus.emit({ t: "xrun", detail: `${cmd.t} delivered ${(late * 1000).toFixed(1)}ms late` });
      }
      try {
        const completion = run(cmd);
        // Work that outlives the call has no caller to throw to by the time it fails.
        completion?.catch((error: unknown) => {
          bus.emit({ t: "error", detail: `${cmd.t}: ${String(error)}` });
        });
      } catch (error) {
        if (ticket === syncTicket) throw error;
        bus.emit({ t: "error", detail: `${cmd.t}: ${String(error)}` });
      }
    },
    options.ticker ?? null,
  );

  // Without storage there is nothing to wait on, so nothing is gated and every send stays
  // synchronous.
  const hydration = persistence.hydration();
  const ready = hydration === null ? Promise.resolve() : closeBehind(hydration);

  return {
    ready,
    ingest: persistence.ingest,
    exportSession: async (name) => sessionArchiveFile(await persistence.snapshot(), name),
    snapshot: persistence.snapshot,
    ingestSession: persistence.ingestSession,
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
      statsScratch.decoding = persistence.decoding();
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
      if (source !== null && !holdsSource(store.getState().sourceList, source)) {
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
    history: { getState: history.getState, subscribe: history.subscribe },
  };
}
