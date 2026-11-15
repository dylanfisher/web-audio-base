/**
 * @role The session store: each source's state and the master rack, written only by src/app.
 * @instead The durable shape and its validator → src/state/session.ts. Changing the store from
 *   anywhere but src/app → send a command and subscribe.
 */
import type { EffectInstanceId } from "@/audio/effects/contract";
import { MASTER_HOLDS_NO_PARAMS } from "@/audio/masterEffects";
import { SOURCE_PARAM_DEFAULTS, type ParamId } from "@/audio/params";
import type { AutomationLane } from "@/lib/automation";
import { assertDurableText } from "@/lib/guards";
import { createStore } from "zustand/vanilla";

import type { SessionEffect, SessionSource } from "./session";

/**
 * A source's identity: an opaque, durable, caller-supplied string (0008). There is no registry of
 * them beside the session's own `sourceList`, so membership is a question only a session answers.
 */
export type SourceId = string;

/**
 * One source's place in the session: its id and the name a hand calls it. The name is
 * decoration, not identity: two sources may carry the same one.
 */
export type SourceEntry = { id: SourceId; name: string };

/** The ids a source list holds, in its own order. */
export const sourceIdsOf = (list: readonly SourceEntry[]): SourceId[] =>
  list.map((entry) => entry.id);

/** Where the list holds this source, or -1. The list is the order, so a place in it is a fact. */
const sourceIndexOf = (list: readonly SourceEntry[], source: SourceId): number =>
  list.findIndex((entry) => entry.id === source);

/** Whether the list holds this source. Allocates nothing, so a per-frame read may ask it. */
export const holdsSource = (list: readonly SourceEntry[], source: SourceId): boolean =>
  sourceIndexOf(list, source) !== -1;

/** The one guard on a source id, shared by the commands and the stored-shape validator. */
export function assertSourceId(value: unknown, at: string): asserts value is SourceId {
  assertDurableText(value, at);
}

/**
 * One entry of a source-keyed map, or a loud throw. A source id is an opaque string, so nothing in
 * the type system can prove a map holds one: an id nobody added is a mistake, not a default.
 */
export function sourceIn<T>(sources: Readonly<Record<SourceId, T>>, source: SourceId): T {
  const found = sources[source];
  if (found === undefined) throw new TypeError(`unknown source: ${source}`);
  return found;
}

/**
 * A rack's address: a source's id, or null for the master. Null rather than a reserved id string,
 * because a source id is opaque and caller-supplied, so any literal is one a caller could pick.
 */
export type RackId = SourceId | null;

/** The one guard on a rack address, shared by the command wire and every reducer. */
export function assertRackId(value: unknown, at: string): asserts value is RackId {
  if (value === null) return;
  assertSourceId(value, at);
}

/** What the session holds beside its sources: exactly a rack and nothing else (0004). */
type MasterState = { effects: SessionEffect[] };

/** One source as the live store holds it: its durable shape, plus what only the graph knows. */
export type SourceState = SessionSource & {
  /** Seconds of audio loaded; 0 when nothing is. */
  duration: number;
  /** Written only from the graph's own report, never on intent (0006). */
  playing: boolean;
  /**
   * Where the playhead is held, in seconds into the buffer, or null. A pause puts it here; the
   * next play resumes from it, and a stop, a load or a remove forgets it (0006).
   */
  paused: number | null;
};

export type SessionState = {
  /** Null exactly when the session holds no sources. */
  activeSource: SourceId | null;
  /** The sources this session holds, in the order they are shown and addressed (0008). */
  sourceList: SourceEntry[];
  /** Keyed by `sourceList`, which is the list; the two are validated as one shape. */
  sources: Record<SourceId, SourceState>;
  /** The rack every source sums into before the limiter (0004). */
  master: MasterState;
};

/**
 * What one rack address names: the instances it holds, and the source they sit on, or null for the
 * master, which is the whole narrowing. The master holds no parameter of its own (0004).
 */
export type RackHeld = { effects: SessionEffect[]; owner: SourceState | null };

/** The rack one address names, or a loud throw for a source the session does not hold. */
export function rackIn(state: SessionState, rack: RackId): RackHeld {
  if (rack === null) return { effects: state.master.effects, owner: null };
  const owner = sourceIn(state.sources, rack);
  return { effects: owner.effects, owner };
}

/**
 * The lane a (rack, instance, parameter) holds, or undefined: the one lane lookup, because a value
 * and its lane belong to the pair rather than to the parameter alone (0003). Naming the master
 * with no instance, or an instance the rack does not hold, is a caller that skipped its guard.
 */
export function laneIn(
  held: RackHeld,
  instance: EffectInstanceId | null,
  param: ParamId,
): AutomationLane | undefined {
  if (instance === null) {
    if (held.owner === null) throw new TypeError(MASTER_HOLDS_NO_PARAMS);
    const own: Partial<Record<string, AutomationLane>> = held.owner.automation;
    return own[param];
  }
  const entry = held.effects.find((current) => current.id === instance);
  if (entry === undefined) throw new TypeError(`rack holds no instance ${instance}`);
  const own: Partial<Record<string, AutomationLane>> = entry.automation;
  return own[param];
}

const defaultSource = (): SourceState => ({
  // Spread, not shared: each source owns its values from the moment it exists.
  params: { ...SOURCE_PARAM_DEFAULTS },
  automation: {},
  laneBounds: {},
  effects: [],
  source: null,
  muted: false,
  duration: 0,
  playing: false,
  paused: null,
});

/** A fresh session holds no source: a clone adds the ones it wants (0008). */
export const createSessionStore = () =>
  createStore<SessionState>(() => ({
    activeSource: null,
    sourceList: [],
    sources: {},
    master: { effects: [] },
  }));

export type SessionStore = ReturnType<typeof createSessionStore>;

/**
 * Change one source, leaving every other source's identity untouched so a subscriber can compare
 * by reference. `src/app` is the only caller.
 */
export function patchSource(
  store: SessionStore,
  source: SourceId,
  /** A patch, or one derived from the source as it is, so a read-and-write stays one read. */
  patch: Partial<SourceState> | ((current: SourceState) => Partial<SourceState>),
): void {
  store.setState((s) => {
    const current = s.sources[source];
    // A write to a source the session does not hold would invent one keyed by an id
    // `sourceList` never learns. Loud, because it can only be a caller that skipped the guard.
    if (current === undefined) throw new Error(`no source ${source}`);
    const next = typeof patch === "function" ? patch(current) : patch;
    return { sources: { ...s.sources, [source]: { ...current, ...next } } };
  });
}

/** Change the instances one rack address holds, leaving every other rack untouched. */
export function patchRack(store: SessionStore, rack: RackId, effects: SessionEffect[]): void {
  if (rack === null) {
    store.setState({ master: { effects } });
    return;
  }
  patchSource(store, rack, { effects });
}

/** Change which held source the session points at. `src/app` is the only caller. */
export function activateSource(store: SessionStore, source: SourceId): void {
  store.setState({ activeSource: source });
}

/**
 * Append one empty source. It becomes active when nothing was: a session that held none has
 * nothing to point at until it does.
 */
export function addSource(store: SessionStore, source: SourceId, name: string): void {
  store.setState((s) => ({
    activeSource: s.activeSource ?? source,
    sourceList: [...s.sourceList, { id: source, name }],
    sources: { ...s.sources, [source]: defaultSource() },
  }));
}

/** Change what a hand calls one source. The name is the list's, so only the list moves. */
export function renameSource(store: SessionStore, source: SourceId, name: string): void {
  store.setState((s) => {
    if (sourceIndexOf(s.sourceList, source) === -1) throw new Error(`no source ${source}`);
    return {
      sourceList: s.sourceList.map((entry) => (entry.id === source ? { id: source, name } : entry)),
    };
  });
}

/**
 * Drop one source and everything the session held for it. Removing the active one activates the
 * source that takes its slot, or nothing when it was the last.
 */
export function removeSource(store: SessionStore, source: SourceId): void {
  store.setState((s) => {
    const at = sourceIndexOf(s.sourceList, source);
    const sourceList = s.sourceList.filter((entry) => entry.id !== source);
    const sources = { ...s.sources };
    delete sources[source];
    const neighbor = sourceList[Math.min(at, sourceList.length - 1)]?.id ?? null;
    return {
      activeSource: s.activeSource === source ? neighbor : s.activeSource,
      sourceList,
      sources,
    };
  });
}

/**
 * Move one source to `to`, which the caller has already clamped into the list, and answer with
 * the slot it came from, or null when it was already there. Only the list changes.
 */
export function reorderSource(store: SessionStore, source: SourceId, to: number): number | null {
  const held = store.getState().sourceList;
  const from = sourceIndexOf(held, source);
  const moved = held[from];
  if (moved === undefined) throw new Error(`no source ${source}`);
  if (to === from) return null;
  const sourceList = held.filter((entry) => entry.id !== source);
  sourceList.splice(to, 0, moved);
  store.setState({ sourceList });
  return from;
}

/** Replace the whole session in one observable write: the write an undo and an import take. */
export function replaceSession(store: SessionStore, state: SessionState): void {
  store.setState(state, true);
}

/**
 * The read-only half of the store, which is all `src/ui` is ever handed. Properties rather than
 * methods, so a subscriber can pass them straight to `useSyncExternalStore` without unbinding.
 */
export type SessionReader = {
  getState: () => SessionState;
  subscribe: (listener: () => void) => () => void;
};
