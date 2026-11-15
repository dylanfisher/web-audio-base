/**
 * @role The port the reducer is handed: the store, the bus, and every capability a command may
 *   need that the reducer does not own.
 * @instead What a command does with them → src/app/execute.ts. Who fills them in →
 *   src/app/facade.ts, the only implementation there is.
 */
import type { SessionRepository } from "@/state/repository";
import type { SessionStore, SourceId } from "@/state/store";

import type { Engine } from "./audioEngine";
import type { GroupedEditCommand, SessionArchiveHandle } from "./commands";
import type { EventBody } from "./events";

export type Runtime = {
  store: SessionStore;
  bus: { emit(body: EventBody, at?: number): void };
  /** Absent when there is no audio host: the pure tests under Node, where the rest still runs. */
  engine: Engine | null;
  /** Where blobs are read from, or null when there is no storage at all. */
  repository: SessionRepository | null;
  /** Write the session to storage after every load in flight has landed (0011). */
  save(reason: "manual" | "autosave"): void;
  /**
   * Begin one load on a source and answer its token. A later load, a remove or a restore begins
   * another, so `isCurrentLoad` with this token turns false and the load lands nowhere.
   */
  beginLoad(source: SourceId): number;
  isCurrentLoad(source: SourceId, token: number): boolean;
  /** Count a load's work as in flight until it settles, and hand it back. */
  loading(work: Promise<void>): Promise<void>;
  /** Put the elapsed run `probe().at` reads back to nought. */
  rewind(): void;
  /** Restore the previous or next checkpoint through the graph (0010). */
  historyUndo(): Promise<void>;
  historyRedo(): Promise<void>;
  /** Run an ordered list of durable edits as one history entry, rolled back whole on a failure. */
  historyGroup(commands: GroupedEditCommand[]): Promise<void>;
  /** Replace the session with a staged archive's, in storage and in the graph (0012). */
  importArchive(handle: SessionArchiveHandle): Promise<void>;
  /** Close the history entry a drag was moving: the hand let go. */
  historyEndGesture(): void;
};
