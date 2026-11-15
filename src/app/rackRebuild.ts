/**
 * @role A rack emptied and built again from the session's own entries: the walk `session.silence`
 *   makes over every rack there is, because fresh nodes are what a tail cannot survive.
 * @instead The host that holds the racks and decides when to call this → src/app/engine.ts. What
 *   a rack rewire does to the graph → src/audio/effects/rack.ts.
 */
import type { EffectInstanceId } from "@/audio/effects/contract";
import type { MasterEffects } from "@/audio/masterEffects";
import { effectAutomationParamIds, paramIn, PARAMS } from "@/audio/params";
import { playedLane } from "@/lib/automation";
import type { SessionEffect } from "@/state/session";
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
