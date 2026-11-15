/**
 * @role The instrument's storage side: blob loads in flight and their epochs, the save and the
 *   autosave, the bytes an ingest stored that no session names yet, hydration at boot (0011), and
 *   the portable session's export, staging and import (0012).
 * @instead The transactions themselves → src/state/repository.ts. The instrument these serve, and
 *   the restores they are ordered with → src/app/facade.ts, the one caller.
 */
import { isAcceptedAudioFile, unacceptedAudioFile } from "@/lib/audioFile";
import type { BlobId } from "@/lib/source";
import type { SessionRepository } from "@/state/repository";
import { isRecord } from "@/lib/guards";
import { parseSessionArchive } from "@/lib/sessionArchive";
import {
  sessionBlobIds,
  sessionSnapshot,
  validateSession,
  type Session,
  type SessionSnapshot,
} from "@/state/session";
import { replaceSession, sourceIdsOf, type SessionStore, type SourceId } from "@/state/store";

import type { BlobReader, Engine } from "./audioEngine";
import type { Command, SessionArchiveHandle } from "./commands";
import type { SessionHistory } from "./history";
// Storage meets the graph, history and the reducer here, one import each: the count is the seams.
// oxlint-disable-next-line import/max-dependencies
import { restorationCommands, restoredSessionState } from "./restore";
import type { Runtime } from "./runtime";

/**
 * How long the autosave waits after the last store write before it asks whether anything durable
 * moved: a drag writes on every pointer move, and a burst of them is saved once (0011).
 */
export const AUTOSAVE_DELAY_MS = 500;

export type PersistenceHost = {
  store: SessionStore;
  bus: Runtime["bus"];
  history: SessionHistory;
  repository: SessionRepository | null;
  /**
   * Whether a store write schedules a save. An offline render's instrument keeps none: its storage
   * is discarded with it, and a save landing mid-render would put an event in its stream.
   */
  autosave: boolean;
  /** The facade's serial chain, which restores and saves share. */
  onTail: <T>(work: () => Promise<T>) => Promise<T>;
  /** One command run straight through the reducer, for hydration. */
  execute: (cmd: Command) => void | Promise<void>;
  engine: Engine | null;
  /** A later intent begun, overtaking what is in flight; the answer says whether it still holds. */
  overtake: () => () => boolean;
};

/**
 * The id a `session.import` handle carries, or null for anything else: a handle off the wire that
 * carries more than its id is refused, so nothing but the staged archive can ride in on it.
 */
function archiveIdOf(handle: unknown): string | null {
  if (!isRecord(handle) || Object.keys(handle).length !== 1) return null;
  const id = handle.archiveId;
  return typeof id === "string" && id.length > 0 ? id : null;
}

/**
 * The File a caller handed over, or a refusal that names what it was. The type stops nothing at
 * runtime, and a console caller passing a path would otherwise fail inside whatever read it first.
 */
function assertFile(file: unknown, method: string): asserts file is File {
  if (file instanceof File) return;
  const kind = file === null ? "null" : typeof file;
  throw new TypeError(`${method} takes a File, not ${/^[aeiou]/u.test(kind) ? "an" : "a"} ${kind}`);
}

// One closure over the state a save, an autosave and a load share: split, each helper would take
// that state as arguments it has one caller for.
// oxlint-disable-next-line max-lines-per-function
export function createPersistence(host: PersistenceHost) {
  const { store, bus, history, repository, onTail } = host;
  const take = (): Session => sessionSnapshot(store.getState());

  // Keyed lazily: a source's first load is its first entry, and a removed source's stale token
  // is never asked about again.
  const loadEpoch = new Map<SourceId, number>();
  const beginLoad = (source: SourceId): number => {
    const token = (loadEpoch.get(source) ?? 0) + 1;
    loadEpoch.set(source, token);
    return token;
  };
  /** Loads still reading or decoding: what `stats().decoding` counts and a save waits for. */
  const loads = new Set<Promise<void>>();
  /** Every load in flight settled, including any a settling one started. */
  const waitForLoads = async (): Promise<void> => {
    while (loads.size > 0) {
      // oxlint-disable-next-line no-await-in-loop
      await Promise.allSettled(loads);
    }
  };
  /**
   * Bytes an ingest stored that no checkpoint names yet: kept by every save until one does, which
   * is the gap between an ingest and the `source.load` that names it.
   */
  const unnamed = new Set<BlobId>();

  /** The durable JSON last saved or restored: what the autosave measures a burst against. */
  let durable = JSON.stringify(take());
  let autosaveTimer: ReturnType<typeof setTimeout> | null = null;
  /** Hydration or a group running. */
  let held = repository !== null;
  /** The stored session could not be read, so nothing may autosave over it. */
  let unread = false;
  const cancelAutosave = (): void => {
    if (autosaveTimer === null) return;
    clearTimeout(autosaveTimer);
    autosaveTimer = null;
  };

  const save = (reason: "manual" | "autosave"): void => {
    if (reason === "manual") cancelAutosave();
    if (repository === null) {
      bus.emit({ t: "error", detail: "no persistence: session.save is unavailable" });
      return;
    }
    // After every load in flight, sampled when this write begins: GC must not collect bytes a
    // decode still owns, or a load lands on a source whose bytes are gone.
    const operation = onTail(async () => {
      await waitForLoads();
      const session = take();
      const named = history.blobIds();
      for (const id of named) unnamed.delete(id);
      await repository.save(session, new Set([...named, ...unnamed]));
      // Only once it is stored: a failed save leaves the next burst something to save.
      durable = JSON.stringify(session);
    });
    void (async () => {
      try {
        await operation;
        bus.emit({ t: "session.saved", reason });
      } catch (error) {
        bus.emit({ t: "error", detail: `session.save: ${String(error)}` });
      }
    })();
  };

  /**
   * Every store write restarts the timer, and only when it fires is the session compared with
   * what was last saved, once per burst: a burst that nets to nothing saves nothing, and a
   * transport write starts a timer that finds nothing durable moved.
   */
  const scheduleAutosave = (): void => {
    if (repository === null || !host.autosave || held || unread) return;
    cancelAutosave();
    autosaveTimer = setTimeout(() => {
      autosaveTimer = null;
      if (JSON.stringify(take()) === durable) return;
      save("autosave");
    }, AUTOSAVE_DELAY_MS);
  };
  store.subscribe(scheduleAutosave);

  /**
   * The stored session, validated and built through the restoration order (0010). Data that is
   * not this build's shape is replaced with the fresh session (0009). A command that fails on the
   * way is said on the log and the rest still run. A store that cannot be read at all is said on
   * the log too, and nothing autosaves over what it may still hold (0011).
   */
  /** The hydration in flight, or done; settled whether or not the store could be read. */
  let hydrated: Promise<void> = Promise.resolve();
  const hydrate = async (stored: SessionRepository): Promise<void> => {
    try {
      const raw = await stored.load();
      if (raw !== undefined) await restoreStored(stored, raw);
    } catch (error) {
      unread = true;
      bus.emit({ t: "error", detail: `hydration: ${String(error)}` });
    } finally {
      history.reset(take());
      held = false;
    }
  };
  const restoreStored = async (stored: SessionRepository, raw: unknown): Promise<void> => {
    let session: Session;
    try {
      session = validateSession(raw);
    } catch (error) {
      bus.emit({ t: "session.discarded", detail: String(error) });
      await stored.save(take(), new Set());
      return;
    }
    for (const cmd of restorationCommands(session)) {
      try {
        // Serial: a value follows the source it shapes, a lane the value it hands back to.
        // oxlint-disable-next-line no-await-in-loop
        await host.execute(cmd);
      } catch (error) {
        bus.emit({ t: "error", detail: `${cmd.t}: ${String(error)}` });
      }
    }
    durable = JSON.stringify(take());
    bus.emit({ t: "session.restored" });
  };

  /** Archives `ingestSession` has validated, by the id their handle carries. */
  const staged = new Map<string, SessionSnapshot>();

  /**
   * A staged archive in place of the session: the graph prepared beside the live one, then
   * storage replaced in one transaction, then the swap. Anything that fails before the swap leaves
   * the live session, its graph and its storage as they were. A later intent overtakes it, and
   * the log says so (0012).
   */
  // Async so every refusal is a rejection; everything before the first await, the overtaking
  // included, still runs in the send that carries the command.
  const importArchive = async (handle: SessionArchiveHandle): Promise<void> => {
    const archiveId = archiveIdOf(handle);
    if (archiveId === null) throw new TypeError("session.import archive is not a valid handle");
    const archive = staged.get(archiveId);
    if (archive === undefined) throw new Error(`unknown archive handle: ${archiveId}`);
    const { engine } = host;
    if (repository === null) throw new Error("no persistence: session.import is unavailable");
    if (engine === null) throw new Error("no audio host: session.import needs an AudioContext");
    const holds = host.overtake();
    const current = (): boolean => {
      if (holds()) return true;
      bus.emit({
        t: "error",
        detail: "session.import: overtaken by a later edit, so it lands nowhere",
      });
      return false;
    };
    // Bytes already read, handed over one source at a time and copied per read: a decode
    // detaches what it is handed, and these go on to be stored.
    const readStaged: BlobReader = (id) =>
      Promise.resolve(archive.blobs.get(id)?.slice().buffer ?? null);
    await onTail(async () => {
      await waitForLoads();
      if (!current()) return;
      const prepared = await engine.prepareRestore(archive.session, readStaged);
      try {
        if (!current()) {
          prepared.discard();
          return;
        }
        await repository.replace(archive.session, archive.blobs, unnamed, holds);
      } catch (error) {
        prepared.discard();
        if (!current()) return;
        throw error;
      }
      cancelAutosave();
      // Nothing restarts behind an import: it is another session, and nothing in it was playing.
      prepared.commit();
      durable = JSON.stringify(archive.session);
      replaceSession(store, restoredSessionState(archive.session, prepared.durations));
      history.reset(take());
      staged.delete(archiveId);
      bus.emit({ t: "session.imported" });
    });
  };

  return {
    importArchive,
    /** The session and the bytes it names, once hydration and every load in flight are done. */
    snapshot: async (): Promise<SessionSnapshot> => {
      if (repository === null) {
        throw new Error("no persistence: a session snapshot is unavailable");
      }
      await hydrated;
      await waitForLoads();
      const session = take();
      return { session, blobs: await repository.blobs(sessionBlobIds(session)) };
    },
    ingestSession: async (file: File): Promise<SessionArchiveHandle> => {
      assertFile(file, "ingestSession");
      const parsed = parseSessionArchive(new Uint8Array(await file.arrayBuffer()));
      const session = validateSession(parsed.manifest);
      const expected = sessionBlobIds(session);
      if (
        expected.size !== parsed.blobs.size ||
        [...expected].some((id) => !parsed.blobs.has(id))
      ) {
        throw new TypeError("archive blobs do not match its validated session");
      }
      const archiveId = crypto.randomUUID();
      staged.set(archiveId, { session, blobs: parsed.blobs });
      return { archiveId };
    },
    waitForLoads,
    cancelAutosave,
    scheduleAutosave,
    /** Hold the autosave while a group runs; letting go asks for the one save it owes. */
    holdAutosave: (holding: boolean): void => {
      held = holding;
      if (holding) cancelAutosave();
      else scheduleAutosave();
    },
    /** Start the hydration `ready` waits on, or null without storage: nothing to wait on. */
    hydration: (): Promise<void> | null => {
      if (repository === null) return null;
      hydrated = hydrate(repository);
      return hydrated;
    },
    /** Every source's load in flight overtaken: each lands nowhere. */
    cancelLoads: (): void => {
      for (const id of sourceIdsOf(store.getState().sourceList)) beginLoad(id);
    },
    decoding: (): number => loads.size,
    /** One stored blob's bytes for the graph, asked only on a decode-cache miss. */
    readStored: (async (id) => {
      const blob = repository === null ? null : await repository.blob(id);
      return blob === null ? null : blob.arrayBuffer();
    }) satisfies BlobReader,
    ingest: async (file: File): Promise<BlobId> => {
      assertFile(file, "ingest");
      if (repository === null) throw new Error("no persistence: ingest is unavailable");
      // Refused by its name before storage is touched; one that is accepted and will not decode
      // is the load's error to report (0011).
      if (!isAcceptedAudioFile(file.name)) throw new TypeError(unacceptedAudioFile(file.name));
      const id = await repository.ingest(file);
      unnamed.add(id);
      return id;
    },
    /** What a command's runtime asks of storage. */
    runtime: {
      repository,
      save,
      beginLoad,
      isCurrentLoad: (source: SourceId, token: number): boolean => loadEpoch.get(source) === token,
      loading: (work: Promise<void>): Promise<void> => {
        loads.add(work);
        const forget = (): void => {
          loads.delete(work);
        };
        work.then(forget, forget);
        return work;
      },
    } satisfies Pick<Runtime, "repository" | "save" | "beginLoad" | "isCurrentLoad" | "loading">,
  };
}
