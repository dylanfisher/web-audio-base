/**
 * @role The durable session format: one shape, projected from live state and fully validated on
 *   the way back in. There is no stored version and no migration, so stored data that is not this
 *   shape is discarded rather than repaired (0009).
 * @instead Live and transient source state → src/state/store.ts.
 */
import { assertEffectInstanceId, type EffectInstanceId } from "@/audio/effects/contract";
import { isEffectId, type EffectAutomationParamId, type EffectId } from "@/audio/effects/registry";
import {
  AUTOMATION_PARAM_IDS,
  effectAutomationParamIds,
  effectParamIds,
  isAutomationParam,
  isSourceParam,
  paramIn,
  PARAMS,
  SOURCE_PARAM_IDS,
  type EffectParamValues,
  type ParamId,
  type SourceAutomationParamId,
  type SourceParamId,
} from "@/audio/params";
import { normalizeAutomationLane, type AutomationLane, type LaneBounds } from "@/lib/automation";
import { assertDurableText, exactKeys, finite, flag, isRecord, objectAt } from "@/lib/guards";
import { fromIds } from "@/lib/records";
import { assertSourceRef, isBlobSource, type BlobId, type SourceRef } from "@/lib/source";

import {
  assertSourceId,
  sourceIdsOf,
  sourceIn,
  type SessionState,
  type SourceEntry,
  type SourceId,
} from "./store";

/**
 * One occurrence of one effect in one rack. Its id is opaque and durable, its values and lanes
 * are its own, and its bypass is a flag on it rather than a parallel list, which is what lets a
 * rack hold two trims that sound different (0003).
 */
export type SessionEffect = {
  id: EffectInstanceId;
  effect: EffectId;
  bypassed: boolean;
  /** Exactly the parameters this instance's plugin declares. Read through `paramIn`. */
  params: EffectParamValues;
  automation: Partial<Record<EffectAutomationParamId, AutomationLane>>;
  /**
   * The window each of those lanes is played inside, for the ones a hand has narrowed: beside the
   * lane rather than inside it, and gone with it. A window on a parameter holding no lane is never
   * stored.
   */
  laneBounds: Partial<Record<EffectAutomationParamId, LaneBounds>>;
};

export type SessionSource = {
  /** The source's own parameters. An effect's value lives on its instance (0003). */
  params: Record<SourceParamId, number>;
  automation: Partial<Record<SourceAutomationParamId, AutomationLane>>;
  /** The window each of those is played inside: the source's own half of `laneBounds`. */
  laneBounds: Partial<Record<SourceAutomationParamId, LaneBounds>>;
  /** The rack, in signal order: any number of instances of any registry entry. */
  effects: SessionEffect[];
  source: SourceRef | null;
  /**
   * Whether the source is heard. Durable, said as a state rather than a toggle, so a replayed
   * command, an undo and a restore all land in the same place.
   */
  muted: boolean;
};

export type Session = {
  /** Null exactly when `sourceList` is empty: a session may hold no sources at all. */
  activeSource: SourceId | null;
  /** The session's own source list: the one record of membership and order (0008). */
  sourceList: SourceEntry[];
  sources: Record<SourceId, SessionSource>;
  /** The rack every source sums into before the limiter: exactly a rack (0004). */
  master: { effects: SessionEffect[] };
};

/**
 * A session and exactly the bytes it names: what an archive carries and an export renders. The
 * pair is one value because neither half means anything without the other.
 */
export type SessionSnapshot = {
  session: Session;
  blobs: ReadonlyMap<BlobId, Uint8Array<ArrayBuffer>>;
};

/** The bytes a source names, or null for a source that names none. */
const sourceBlobId = (source: SourceRef | null): BlobId | null =>
  source !== null && isBlobSource(source) ? source.blobId : null;

/**
 * Every blob a session names: what persistence keeps, history retains and an archive carries. The
 * walk reads the session's own list, which is what makes a removed source's blob collectable.
 */
export function sessionBlobIds(session: Session): Set<BlobId> {
  const ids = new Set<BlobId>();
  for (const { id } of session.sourceList) {
    const blob = sourceBlobId(sourceIn(session.sources, id).source);
    if (blob !== null) ids.add(blob);
  }
  return ids;
}

/** The source's own parameters that take a lane, in declared order. */
export const SOURCE_AUTOMATION_PARAM_IDS = AUTOMATION_PARAM_IDS.filter(
  (id): id is SourceAutomationParamId => isSourceParam(id),
);

const sourceProjection = (source: SourceRef | null): SourceRef | null => {
  if (source === null) return null;
  if (isBlobSource(source)) return { blobId: source.blobId };
  return { gen: source.gen, ...(source.hz === undefined ? {} : { hz: source.hz }) };
};

/**
 * One owner's lanes and windows, durable: in its own declared parameter order and rebuilt field
 * by field, so one rack state has exactly one JSON, which history's comparison is written
 * against. An emptied lane is no lane, and its window goes with it.
 */
function lanesProjection<Id extends ParamId>(
  automation: Partial<Record<Id, AutomationLane>>,
  laneBounds: Partial<Record<Id, LaneBounds>>,
  allowed: readonly Id[],
): {
  automation: Partial<Record<Id, AutomationLane>>;
  laneBounds: Partial<Record<Id, LaneBounds>>;
} {
  const lanes: Partial<Record<Id, AutomationLane>> = {};
  const windows: Partial<Record<Id, LaneBounds>> = {};
  for (const id of allowed) {
    const lane = automation[id];
    if (lane === undefined || lane.length === 0) continue;
    lanes[id] = lane.map((point) => ({ at: point.at, value: point.value }));
    const window = laneBounds[id];
    if (window !== undefined) windows[id] = { min: window.min, max: window.max };
  }
  return { automation: lanes, laneBounds: windows };
}

/** One rack entry, durable: its identity, what it is, its bypass, values, lanes and windows. */
export const effectSnapshot = (entry: SessionEffect): SessionEffect => ({
  id: entry.id,
  effect: entry.effect,
  bypassed: entry.bypassed,
  params: Object.fromEntries(
    effectParamIds(entry.effect).map((id) => [id, paramIn(entry.params, id)]),
  ),
  ...lanesProjection(entry.automation, entry.laneBounds, effectAutomationParamIds(entry.effect)),
});

/** One source, durable. The live state is this shape plus fields only the graph knows. */
const sourceSnapshot = (current: SessionSource): SessionSource => ({
  params: fromIds(SOURCE_PARAM_IDS, (id) => current.params[id]),
  ...lanesProjection(current.automation, current.laneBounds, SOURCE_AUTOMATION_PARAM_IDS),
  // Signal order, each entry projected through the registry it names.
  effects: current.effects.map(effectSnapshot),
  source: sourceProjection(current.source),
  muted: current.muted,
});

/** The durable projection of the live store; live-only source fields are left out. */
export function sessionSnapshot(state: SessionState): Session {
  return {
    activeSource: state.activeSource,
    sourceList: state.sourceList.map((entry) => ({ id: entry.id, name: entry.name })),
    sources: fromIds(sourceIdsOf(state.sourceList), (id) =>
      sourceSnapshot(sourceIn(state.sources, id)),
    ),
    master: { effects: state.master.effects.map(effectSnapshot) },
  };
}

/** One value, finite and inside the range its declaration states. */
function paramValue(value: unknown, param: ParamId, at: string): number {
  const found = finite(value, at);
  const spec = PARAMS[param];
  if (found < spec.min || found > spec.max) {
    throw new RangeError(`${at} is outside [${spec.min}, ${spec.max}]`);
  }
  return found;
}

/** Lanes keyed by exactly the automatable parameters this owner declares, each normalized. */
function validateLanes(value: unknown, allowed: readonly ParamId[], at: string): void {
  const automation = objectAt(value, at);
  const declared = new Set<string>(allowed);
  for (const [param, raw] of Object.entries(automation)) {
    if (!declared.has(param) || !isAutomationParam(param)) {
      throw new TypeError(`${at} has unsupported param: ${param}`);
    }
    const lane = normalizeAutomationLane(raw, PARAMS[param]);
    if (lane.length === 0) throw new TypeError(`${at}.${param} is empty`);
    // normalizeAutomationLane proved each point's shape; this only asks whether the input was
    // already the canonical form, which is the one form this build writes.
    const stored: unknown[] = Array.isArray(raw) ? raw : [];
    const canonical =
      lane.length === stored.length &&
      lane.every((point, index) => {
        const candidate = stored[index];
        return (
          isRecord(candidate) &&
          Object.is(point.at, candidate.at) &&
          Object.is(point.value, candidate.value)
        );
      });
    if (!canonical) throw new TypeError(`${at}.${param} is not normalized`);
  }
}

/**
 * The window each lane is played inside: beside the lane it is about and only there, two finite
 * ends inside that parameter's declared range, never running backwards. `validateLanes` has
 * already bound the lanes to this owner's parameters, so a key with no lane is refused here
 * without checking that list again.
 */
function validateLaneBounds(value: unknown, lanes: unknown, at: string): void {
  const laneBounds = objectAt(value, at);
  const held = objectAt(lanes, at);
  for (const [param, raw] of Object.entries(laneBounds)) {
    if (!isAutomationParam(param)) throw new TypeError(`${at} has unsupported param: ${param}`);
    if (held[param] === undefined) throw new TypeError(`${at}.${param} has no lane`);
    const window = objectAt(raw, `${at}.${param}`);
    exactKeys(window, ["min", "max"], `${at}.${param}`);
    const min = paramValue(window.min, param, `${at}.${param}.min`);
    const max = paramValue(window.max, param, `${at}.${param}.max`);
    if (min > max) throw new RangeError(`${at}.${param} is not an increasing range`);
  }
}

/**
 * A rack, validated as the list of instances it is: unique opaque ids, a registered effect, a
 * bypass flag, and values keyed by exactly the parameters that effect declares (0003).
 */
function validateRack(value: unknown, at: string): void {
  if (!Array.isArray(value)) throw new TypeError(`${at} is not an array`);
  const seen = new Set<EffectInstanceId>();
  for (const [index, raw] of value.entries()) {
    const where = `${at}[${index}]`;
    const entry = objectAt(raw, where);
    exactKeys(entry, ["id", "effect", "bypassed", "params", "automation", "laneBounds"], where);
    assertEffectInstanceId(entry.id, `${where}.id`);
    if (seen.has(entry.id)) throw new TypeError(`${where}.id repeats ${entry.id}`);
    seen.add(entry.id);
    if (!isEffectId(entry.effect)) {
      throw new TypeError(`${where}.effect is not registered: ${String(entry.effect)}`);
    }
    flag(entry.bypassed, `${where}.bypassed`);
    const owned = effectParamIds(entry.effect);
    const params = objectAt(entry.params, `${where}.params`);
    exactKeys(params, owned, `${where}.params`);
    for (const param of owned) paramValue(params[param], param, `${where}.params.${param}`);
    validateLanes(entry.automation, effectAutomationParamIds(entry.effect), `${where}.automation`);
    validateLaneBounds(entry.laneBounds, entry.automation, `${where}.laneBounds`);
  }
}

function validateSource(value: unknown, at: string): void {
  const stored = objectAt(value, at);
  exactKeys(stored, ["params", "automation", "laneBounds", "effects", "source", "muted"], at);
  const params = objectAt(stored.params, `${at}.params`);
  exactKeys(params, SOURCE_PARAM_IDS, `${at}.params`);
  for (const id of SOURCE_PARAM_IDS) paramValue(params[id], id, `${at}.params.${id}`);
  validateLanes(stored.automation, SOURCE_AUTOMATION_PARAM_IDS, `${at}.automation`);
  validateLaneBounds(stored.laneBounds, stored.automation, `${at}.laneBounds`);
  validateRack(stored.effects, `${at}.effects`);
  if (stored.source !== null) assertSourceRef(stored.source, `${at}.source`);
  flag(stored.muted, `${at}.muted`);
}

/**
 * The one validator: stored JSON is this build's shape or it is not a session. There is no
 * migration to reach for, so every caller's failure path is the same one: discard it (0009).
 */
export function validateSession(value: unknown): Session {
  const session = objectAt(value, "session");
  exactKeys(session, ["activeSource", "sourceList", "sources", "master"], "session");

  // The list is the shape: the keyed map is validated against it, so a source cannot exist as a
  // key without a place in the order, or hold a place without its state (0008).
  if (!Array.isArray(session.sourceList)) {
    throw new TypeError("session.sourceList is not an array");
  }
  const ids: SourceId[] = [];
  for (const [index, entry] of session.sourceList.entries()) {
    const at = `session.sourceList[${index}]`;
    const held = objectAt(entry, at);
    exactKeys(held, ["id", "name"], at);
    assertSourceId(held.id, `${at}.id`);
    assertDurableText(held.name, `${at}.name`);
    if (ids.includes(held.id)) throw new TypeError(`session.sourceList repeats ${held.id}`);
    ids.push(held.id);
  }
  const sources = objectAt(session.sources, "session.sources");
  exactKeys(sources, ids, "session.sources");
  for (const id of ids) validateSource(sources[id], `session.sources.${id}`);

  // A session with no sources has nothing to activate, and one with sources names one of them.
  if (session.activeSource === null) {
    if (ids.length > 0) throw new TypeError("session.activeSource is null but sources are held");
  } else if (typeof session.activeSource !== "string" || !ids.includes(session.activeSource)) {
    throw new TypeError(
      `session.activeSource is not a held source: ${JSON.stringify(session.activeSource)}`,
    );
  }

  const master = objectAt(session.master, "session.master");
  exactKeys(master, ["effects"], "session.master");
  validateRack(master.effects, "session.master.effects");
  // Everything reachable has now been checked against Session.
  // oxlint-disable-next-line no-unsafe-type-assertion
  return value as Session;
}
