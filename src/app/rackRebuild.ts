/**
 * @role A rack emptied and built again from the session's own entries: the walk `session.silence`
 *   makes over every rack there is, because fresh nodes are what a tail cannot survive, and the
 *   one a restore makes over the master, where a rack that already matches is left standing.
 * @instead The host that holds the racks and decides when to call this → src/app/engine.ts. What
 *   a rack rewire does to the graph → src/audio/effects/rack.ts.
 */
import type { EffectInstanceId } from "@/audio/effects/contract";
import type { MasterEffects } from "@/audio/masterEffects";
import { effectAutomationParamIds, paramIn, PARAMS, SOURCE_PARAM_IDS } from "@/audio/params";
import type { SourceVoice } from "@/audio/sourceVoice";
import { playedLane } from "@/lib/automation";
import {
  effectSnapshot,
  SOURCE_AUTOMATION_PARAM_IDS,
  type SessionEffect,
  type SessionSource,
} from "@/state/session";
import { sourceIn, type SessionState, type SourceId } from "@/state/store";

/**
 * The rewires this walk asks for, which a source's voice and the master rack both answer: one
 * shape for both, so the rebuild is written once whichever rack it stands over.
 */
export type RackBuilder = Pick<
  MasterEffects,
  "addEffect" | "setEffectBypass" | "removeEffect" | "setAutomation"
>;

/**
 * Every lane one stored instance holds, armed against its own manual value and read through the
 * window the instance holds it inside, because the graph hears the squeezed gesture and never
 * the stored one.
 */
function armInstanceLanes(rack: Pick<RackBuilder, "setAutomation">, entry: SessionEffect) {
  for (const param of effectAutomationParamIds(entry.effect)) {
    const lane = entry.automation[param];
    if (lane === undefined) continue;
    const played = playedLane(lane, PARAMS[param], entry.laneBounds[param]);
    rack.setAutomation(entry.id, param, played, paramIn(entry.params, param));
  }
}

/**
 * One rack torn down and stood up again as exactly `effects`: the instances, then their bypass,
 * then their lanes, each naming an instance the rack already holds by then (0003). `held` is what
 * to take away first.
 */
export function rebuildRack(
  rack: RackBuilder,
  held: readonly EffectInstanceId[],
  effects: readonly SessionEffect[],
): void {
  for (const instance of held) rack.removeEffect(instance);
  for (const entry of effects) rack.addEffect(entry.id, entry.effect, entry.params);
  for (const entry of effects) if (entry.bypassed) rack.setEffectBypass(entry.id, true);
  for (const entry of effects) armInstanceLanes(rack, entry);
}

/**
 * Every rack in the session put back the way it is written down: the sources' and then the
 * master's. Nothing durable moves, so what is lost is only what the nodes were carrying, which is
 * the point: a delay line is memory, and new nodes are the only way to make one forget.
 *
 * A source is asked by the session's own ids, because a voice answers no `held()` and a rack
 * that disagreed with the session would be a bug everywhere else. The master is asked for its
 * own.
 */
export function silenceRacks(
  master: RackBuilder & { held(): EffectInstanceId[] },
  voices: Iterable<readonly [SourceId, RackBuilder]>,
  state: SessionState,
): void {
  for (const [source, voice] of voices) {
    const { effects } = sourceIn(state.sources, source);
    rebuildRack(
      voice,
      effects.map(({ id }) => id),
      effects,
    );
  }
  rebuildRack(master, master.held(), state.master.effects);
}

/**
 * Whether two racks are the same rack, through the one durable projection: a rack state has
 * exactly one JSON, which history's own comparison rests on (0009, 0010).
 */
const sameRack = (held: readonly SessionEffect[], wanted: readonly SessionEffect[]): boolean =>
  JSON.stringify(held.map((entry) => effectSnapshot(entry))) ===
  JSON.stringify(wanted.map((entry) => effectSnapshot(entry)));

/**
 * The master rack rebuilt to be exactly what a restored session holds, and left standing where it
 * already is, which is most restores. A checkpoint is the whole session, so an undo of a knob on
 * one source reaches this too; a voice is prepared beside the live one and swapped, but there is
 * one master bus, so this comparison stands in for that (0004, 0010). `held` is what the session
 * holds there now.
 */
export function restoreMaster(
  master: RackBuilder & { held(): EffectInstanceId[] },
  held: readonly SessionEffect[],
  effects: readonly SessionEffect[],
): void {
  if (sameRack(held, effects)) return;
  rebuildRack(master, master.held(), effects);
}

/**
 * A fresh voice made to hold one stored source, after its sound: its values, then its rack's
 * instances and their bypass, then every lane read through its window, then its mute. The order
 * restoration's commands use (src/app/restore.ts), so a prepared graph and a replayed one agree.
 */
export function restoreVoice(
  voice: Pick<
    SourceVoice,
    "setParam" | "addEffect" | "setEffectBypass" | "setAutomation" | "setMuted"
  >,
  stored: SessionSource,
): void {
  for (const param of SOURCE_PARAM_IDS) voice.setParam(null, param, stored.params[param]);
  // Each instance carries its own values, so two trims build as two different trims (0003).
  for (const entry of stored.effects) voice.addEffect(entry.id, entry.effect, entry.params);
  for (const entry of stored.effects) if (entry.bypassed) voice.setEffectBypass(entry.id, true);
  for (const param of SOURCE_AUTOMATION_PARAM_IDS) {
    const lane = stored.automation[param];
    if (lane === undefined) continue;
    const played = playedLane(lane, PARAMS[param], stored.laneBounds[param]);
    voice.setAutomation(null, param, played, stored.params[param]);
  }
  for (const entry of stored.effects) armInstanceLanes(voice, entry);
  if (stored.muted) voice.setMuted(true);
}
