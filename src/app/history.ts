/**
 * @role The bounded, in-memory ledger of whole-session checkpoints that undo and redo walk, with
 *   a drag held as one entry (0010). It never reaches storage: only the blobs its checkpoints
 *   name do, by being kept.
 * @instead Putting a checkpoint back into the graph and the store → src/app/restore.ts and the
 *   facade. The durable shape a checkpoint is → src/state/session.ts.
 */
import { paramKey } from "@/audio/params";
import type { BlobId } from "@/lib/source";
import { sessionBlobIds, type Session } from "@/state/session";

import type { Command, GroupedEditCommand } from "./commands";

/** The one bound on how many completed entries can be undone. */
export const HISTORY_CAP = 100;

/**
 * The backstop, not the boundary. A drag says when it is over (the surface sends `gesture.end`),
 * and this only bounds a gesture whose end never arrives: a knob nudged from a keyboard, or a
 * command file that sends values and nothing else. Wall time rather than the audio clock, because
 * a hand moves in the room and a suspended context's clock stands still.
 */
export const GESTURE_IDLE_MS = 2000;

export type HistoryState = Readonly<{ canUndo: boolean; canRedo: boolean }>;

/**
 * What one gesture is, as a key: the rack and the (instance, parameter) a value or its lane is
 * about. Consecutive commits under one key are one hand on one control, which is what makes a drag
 * one entry rather than one per pointer move. Every other command is null and an entry of its own.
 * JSON, because a source id is opaque and no character is free to join on (0003).
 */
export const gestureOf = (cmd: Command): string | null =>
  cmd.t === "param.set" || cmd.t === "automation.set"
    ? JSON.stringify([cmd.source, paramKey(cmd.instance ?? null, cmd.param)])
    : null;

/**
 * The same key for a whole group, when every command in it is about that one value, which is
 * what the first move of a drag over an automated knob is: the lane cleared and the value that
 * replaces it, in one entry the rest of the drag then joins.
 */
export const groupGesture = (commands: readonly GroupedEditCommand[]): string | null => {
  const first = commands[0];
  if (first === undefined) return null;
  const key = gestureOf(first);
  return key !== null && commands.every((command) => gestureOf(command) === key) ? key : null;
};

/**
 * A checkpoint's one JSON, computed once per checkpoint rather than once per comparison. The
 * projection is the shape (0009), so equal sessions have equal JSON.
 */
const checkpointJson = (session: Session): string => JSON.stringify(session);

/**
 * The copy a checkpoint gets where one is needed: what undo hands out goes into the graph, and
 * what the constructor is handed may be the caller's own. What `record` takes is not copied.
 */
const copyCheckpoint = (session: Session): Session => structuredClone(session);

export class SessionHistory {
  readonly #undo: Session[] = [];
  readonly #redo: Session[] = [];
  readonly #listeners = new Set<() => void>();
  readonly #now: () => number;
  #current: Session;
  /** `#current`'s JSON, kept in step with it: the one string every comparison reads. */
  #currentJson: string;
  /**
   * The open entry's start checkpoint's JSON. Read only while `#open`, and written on the line an
   * entry opens on, so what it holds after one closes is stale and unread.
   */
  #openStartJson = "";
  #state: HistoryState = { canUndo: false, canRedo: false };
  /** The open entry's gesture key, or null when the next commit starts a new entry. */
  #gesture: string | null = null;
  /** When the open entry last took a commit, on the clock `#now` reads. */
  #gestureAt = 0;
  /** Whether the open entry still has its start checkpoint on the undo stack. */
  #open = false;
  /**
   * The call that would take the open gesture's latest checkpoint, held rather than spent: the
   * one checkpoint of a drag that matters is its end, so the snapshot and its JSON are paid once,
   * at `settle`, and not per move.
   */
  #pending: (() => Session) | null = null;

  constructor(initial: Session, now: () => number = () => performance.now()) {
    this.#current = copyCheckpoint(initial);
    this.#currentJson = checkpointJson(initial);
    this.#now = now;
  }

  getState = (): HistoryState => this.#state;

  subscribe = (listener: () => void): (() => void) => {
    this.#listeners.add(listener);
    return () => {
      this.#listeners.delete(listener);
    };
  };

  #publish(): void {
    const next = { canUndo: this.#undo.length > 0, canRedo: this.#redo.length > 0 };
    if (next.canUndo === this.#state.canUndo && next.canRedo === this.#state.canRedo) return;
    this.#state = next;
    for (const listener of this.#listeners) listener();
  }

  /** Whether a commit under `gesture` now continues the open entry. */
  #continues(gesture: string | null, at: number): boolean {
    return gesture !== null && gesture === this.#gesture && at - this.#gestureAt <= GESTURE_IDLE_MS;
  }

  /**
   * Finish one commit against the latest checkpoint. A commit under the key the open entry holds
   * moves that entry's end instead of opening another, so undo takes back the whole movement. A
   * commit with no key, another key, or after the gesture went quiet opens a new entry.
   *
   * What `take` returns is the ledger's own from that line, never copied: the facade hands in a
   * call to `sessionSnapshot`, which builds a tree nothing else holds. A caller that keeps a
   * reference to what it returns must not write through it.
   */
  record(take: () => Session, gesture: string | null = null): void {
    const at = this.#now();
    const continues = this.#continues(gesture, at);
    // Kept alive by every commit under the open key, not only the ones that change something: a
    // knob re-sending the value it holds has not been let go of.
    if (continues) this.#gestureAt = at;
    if (continues && this.#open) {
      this.#pending = take;
      return;
    }
    // Anything held here is a drag the caller let fall through without `settleFor`: spent late
    // rather than dropped.
    this.settle();
    const next = take();
    const nextJson = checkpointJson(next);
    if (nextJson === this.#currentJson) return;
    this.#gesture = gesture;
    this.#gestureAt = at;
    this.#undo.push(this.#current);
    this.#openStartJson = this.#currentJson;
    if (this.#undo.length > HISTORY_CAP) this.#undo.shift();
    this.#redo.length = 0;
    this.#open = true;
    this.#current = next;
    this.#currentJson = nextJson;
    this.#publish();
  }

  /**
   * Close the open entry, so the next commit is one of its own: a hand let go, a group (one entry
   * by definition) began, or a restore moved the ledger out from under whatever hand was on a
   * knob.
   */
  endGesture = (): void => {
    this.settle();
    this.#gesture = null;
  };

  /**
   * Spend the held checkpoint before a commit under `gesture` writes the store, unless that
   * commit continues the open drag. The held call reads the store when it is spent, so it must be
   * spent before the next command's write, which is why the facade asks this before it executes.
   */
  settleFor(gesture: string | null): void {
    if (!this.#continues(gesture, this.#now())) this.settle();
  }

  /**
   * Spend the open gesture's held checkpoint, if there is one: where the drag reached becomes the
   * entry's end. Every boundary and every reader of `#current` calls this first.
   */
  settle(): void {
    const take = this.#pending;
    if (take === null) return;
    this.#pending = null;
    const next = take();
    const nextJson = checkpointJson(next);
    if (nextJson === this.#currentJson) return;
    this.#current = next;
    this.#currentJson = nextJson;
    // A gesture back where it began leaves nothing to take back, so its entry goes rather than
    // sitting on the stack as a press that does nothing.
    if (this.#undo.length > 0 && this.#openStartJson === nextJson) {
      this.#undo.pop();
      this.#open = false;
      this.#publish();
    }
  }

  /** A new root: hydration or an import. Nothing before it can be undone to. */
  reset(current: Session): void {
    // Dropped, not spent: a drag held against the old root means nothing against the new one.
    this.#pending = null;
    this.#undo.length = 0;
    this.#redo.length = 0;
    this.#current = copyCheckpoint(current);
    this.#currentJson = checkpointJson(current);
    this.endGesture();
    this.#publish();
  }

  undoTarget(): Session | null {
    this.settle();
    const target = this.#undo.at(-1);
    return target === undefined ? null : copyCheckpoint(target);
  }

  redoTarget(): Session | null {
    this.settle();
    const target = this.#redo.at(-1);
    return target === undefined ? null : copyCheckpoint(target);
  }

  /** The undo target has been restored; `current` is what it replaced, and redo's to keep. */
  commitUndo(current: Session): void {
    this.#step(this.#undo, this.#redo, current, "undo");
  }

  commitRedo(current: Session): void {
    this.#step(this.#redo, this.#undo, current, "redo");
  }

  #step(from: Session[], to: Session[], current: Session, what: string): void {
    this.settle();
    const target = from.pop();
    if (target === undefined) throw new Error(`${what} history is empty`);
    to.push(copyCheckpoint(current));
    this.#current = target;
    this.#currentJson = checkpointJson(target);
    this.endGesture();
    this.#publish();
  }

  /** Every blob a live checkpoint names: what storage must keep, though none of this is stored. */
  blobIds(): Set<BlobId> {
    this.settle();
    const ids = sessionBlobIds(this.#current);
    for (const checkpoint of [...this.#undo, ...this.#redo]) {
      for (const id of sessionBlobIds(checkpoint)) ids.add(id);
    }
    return ids;
  }
}
