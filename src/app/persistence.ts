/**
 * @role The instrument's storage side: blob loads in flight and their epochs, the save and the
 *   autosave, the bytes an ingest stored that no session names yet, and hydration at boot (0011).
 * @instead The transactions themselves → src/state/repository.ts. The instrument these serve, and
 *   the restores they are ordered with → src/app/facade.ts, the one caller.
 */
import { isAcceptedAudioFile, unacceptedAudioFile } from "@/lib/audioFile";
import type { BlobId } from "@/lib/source";
import type { SessionRepository } from "@/state/repository";
import { sessionSnapshot, validateSession, type Session } from "@/state/session";
import { sourceIdsOf, type SessionStore, type SourceId } from "@/state/store";

import type { BlobReader } from "./audioEngine";
import type { Command } from "./commands";
import type { SessionHistory } from "./history";
import { restorationCommands } from "./restore";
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
  /** The facade's serial chain, which restores and saves share. */
  onTail: <T>(work: () => Promise<T>) => Promise<T>;
  /** One command run straight through the reducer, for hydration. */
  execute: (cmd: Command) => void | Promise<void>;
};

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
    if (repository === null || held || unread) return;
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

  return {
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
    hydration: (): Promise<void> | null => (repository === null ? null : hydrate(repository)),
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
