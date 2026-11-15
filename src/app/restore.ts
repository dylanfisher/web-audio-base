/**
 * @role The one restoration order: the commands that build a stored session from nothing,
 *   through the same reducers a hand's edits go through, and the live state a checkpoint becomes
 *   when the graph has been prepared for it instead (0010).
 * @instead Preparing that graph → `prepareRestore` in src/app/engine.ts, which builds in the same
 *   order. The durable shape → src/state/session.ts.
 */
import type { EffectInstanceId } from "@/audio/effects/contract";
import {
  effectAutomationParamIds,
  effectParamIds,
  paramIn,
  SOURCE_PARAM_IDS,
  type ParamId,
} from "@/audio/params";
import type { AutomationLane, LaneBounds } from "@/lib/automation";
import { fromIds } from "@/lib/records";
import {
  SOURCE_AUTOMATION_PARAM_IDS,
  type Session,
  type SessionEffect,
  type SessionSource,
} from "@/state/session";
import {
  sourceIdsOf,
  sourceIn,
  type RackId,
  type SessionState,
  type SourceId,
} from "@/state/store";

import type { Command, GroupedEditCommand } from "./commands";

/**
 * One owner's lanes as the commands that put them there, in its declared parameter order, and
 * then their windows: `automation.bounds` names a lane the owner must already hold.
 */
function laneCommands<Id extends ParamId>(
  rack: RackId,
  instance: EffectInstanceId | null,
  ids: readonly Id[],
  automation: Partial<Record<Id, AutomationLane>>,
): GroupedEditCommand[] {
  return ids.flatMap((param): GroupedEditCommand[] => {
    const points = automation[param];
    if (points === undefined) return [];
    return [
      {
        t: "automation.set",
        source: rack,
        ...(instance === null ? {} : { instance }),
        param,
        points: points.map((point) => ({ at: point.at, value: point.value })),
      },
    ];
  });
}

function boundsCommands<Id extends ParamId>(
  rack: RackId,
  instance: EffectInstanceId | null,
  ids: readonly Id[],
  laneBounds: Partial<Record<Id, LaneBounds>>,
): GroupedEditCommand[] {
  return ids.flatMap((param): GroupedEditCommand[] => {
    const window = laneBounds[param];
    if (window === undefined) return [];
    return [
      {
        t: "automation.bounds",
        source: rack,
        ...(instance === null ? {} : { instance }),
        param,
        bounds: { min: window.min, max: window.max },
      },
    ];
  });
}

/** One stage of a rack's restoration, addressed by the rack, so a source and the master share it. */
type RackStage = (rack: RackId, effects: readonly SessionEffect[]) => GroupedEditCommand[];

// The rack half of the order, written once. An instance's values follow its addition, its bypass
// follows both, its lanes follow the value each hands back to, and a window follows its lane.
// Only what differs from a fresh instance is said: a fresh one is unbypassed and holds no lane.
const RACK_STAGES = {
  add: (rack, effects) =>
    effects.flatMap((entry): GroupedEditCommand[] => [
      { t: "effect.add", source: rack, id: entry.id, effect: entry.effect },
    ]),
  params: (rack, effects) =>
    effects.flatMap((entry) =>
      effectParamIds(entry.effect).map((param): GroupedEditCommand => ({
        t: "param.set",
        source: rack,
        instance: entry.id,
        param,
        value: paramIn(entry.params, param),
      })),
    ),
  bypass: (rack, effects) =>
    effects
      .filter((entry) => entry.bypassed)
      .map((entry): GroupedEditCommand => ({
        t: "effect.bypass",
        source: rack,
        instance: entry.id,
        bypassed: true,
      })),
  lanes: (rack, effects) =>
    effects.flatMap((entry) =>
      laneCommands(rack, entry.id, effectAutomationParamIds(entry.effect), entry.automation),
    ),
  bounds: (rack, effects) =>
    effects.flatMap((entry) =>
      boundsCommands(rack, entry.id, effectAutomationParamIds(entry.effect), entry.laneBounds),
    ),
} satisfies Record<string, RackStage>;

/** The whole of one rack's restoration. The master's is exactly this, addressed with null. */
export const rackRestorationCommands: RackStage = (rack, effects) => [
  ...RACK_STAGES.add(rack, effects),
  ...RACK_STAGES.params(rack, effects),
  ...RACK_STAGES.bypass(rack, effects),
  ...RACK_STAGES.lanes(rack, effects),
  ...RACK_STAGES.bounds(rack, effects),
];

/** One stage of one source's restoration. */
type Stage = (source: SourceId, stored: SessionSource) => GroupedEditCommand[];

// The order, written once: a value follows the sound it shapes, an instance's values follow the
// instance, a lane follows the value it hands back to, a window follows its lane (0005), and the
// mute rides nothing. A fresh source is unmuted, so only a muted one is said (0009).
const STAGES: readonly Stage[] = [
  (source, stored) =>
    stored.source === null ? [] : [{ t: "source.load", source, ref: stored.source }],
  (source, stored) =>
    SOURCE_PARAM_IDS.map((param) => ({
      t: "param.set",
      source,
      param,
      value: stored.params[param],
    })),
  (source, stored) => RACK_STAGES.add(source, stored.effects),
  (source, stored) => RACK_STAGES.params(source, stored.effects),
  (source, stored) => RACK_STAGES.bypass(source, stored.effects),
  (source, stored) => laneCommands(source, null, SOURCE_AUTOMATION_PARAM_IDS, stored.automation),
  (source, stored) => RACK_STAGES.lanes(source, stored.effects),
  (source, stored) => boundsCommands(source, null, SOURCE_AUTOMATION_PARAM_IDS, stored.laneBounds),
  (source, stored) => RACK_STAGES.bounds(source, stored.effects),
  (source, stored) => (stored.muted ? [{ t: "source.mute", source, muted: true }] : []),
];

/** One source built from one stored entry, in the stage order: the expansion a copy replays. */
export const sourceRestorationCommands = (
  source: SourceId,
  stored: SessionSource,
): GroupedEditCommand[] => STAGES.flatMap((stage) => stage(source, stored));

/**
 * A stored session built from an empty one: every source added in the list's order, then each
 * stage across all of them, so every source loads before any value is set anywhere; then the
 * master's rack; then the active source. A fresh session holds nothing (0008), so the list
 * reached is exactly the stored one.
 */
export function restorationCommands(session: Session): Command[] {
  const commands: Command[] = session.sourceList.map(({ id, name }) => ({
    t: "source.add",
    source: id,
    name,
  }));
  for (const stage of STAGES) {
    for (const { id } of session.sourceList)
      commands.push(...stage(id, sourceIn(session.sources, id)));
  }
  commands.push(...rackRestorationCommands(null, session.master.effects));
  // Adding the first source already activated it; naming it again is a no-op.
  if (session.activeSource !== null)
    commands.push({ t: "source.activate", source: session.activeSource });
  return commands;
}

/** One stored rack copied into the live shape, which is the same shape: a deep copy. */
const restoredRack = (effects: readonly SessionEffect[]): SessionEffect[] =>
  effects.map((entry) => ({
    id: entry.id,
    effect: entry.effect,
    bypassed: entry.bypassed,
    params: { ...entry.params },
    automation: structuredClone(entry.automation),
    laneBounds: structuredClone(entry.laneBounds),
  }));

/**
 * A checkpoint as the live store holds it, once the graph has been prepared for it: the stored
 * session, the durations the graph measured, and nothing playing except `resuming`, the sources
 * the caller carries across the swap. Those are restarted, and a restart is not a stop (0006), so
 * they never read as halted for the lookahead the new voice takes to sound.
 */
export function restoredSessionState(
  session: Session,
  durations: Readonly<Record<SourceId, number>>,
  resuming: ReadonlySet<SourceId> = new Set(),
): SessionState {
  return {
    activeSource: session.activeSource,
    sourceList: session.sourceList.map((entry) => ({ id: entry.id, name: entry.name })),
    sources: fromIds(sourceIdsOf(session.sourceList), (id) => {
      const stored = sourceIn(session.sources, id);
      return {
        params: { ...stored.params },
        automation: structuredClone(stored.automation),
        laneBounds: structuredClone(stored.laneBounds),
        effects: restoredRack(stored.effects),
        source: stored.source === null ? null : { ...stored.source },
        muted: stored.muted,
        duration: sourceIn(durations, id),
        playing: resuming.has(id),
        paused: null,
      };
    }),
    master: { effects: restoredRack(session.master.effects) },
  };
}
