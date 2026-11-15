/**
 * @role The rack commands: what adding, bypassing, removing and reordering one effect instance do
 *   to the session, the graph and the log, on any source or the master; and the one rule that
 *   resolves a (rack, instance, param) address.
 * @instead The rewire each of these performs → src/audio/effects/rack.ts, which knows nothing of
 *   commands. The one dispatch → src/app/execute.ts.
 */
import type { EffectInstanceId } from "@/audio/effects/contract";
import { MASTER_HOLDS_NO_PARAMS } from "@/audio/masterEffects";
import type { EffectParamId } from "@/audio/effects/registry";
import {
  effectParamDefaults,
  paramReachable,
  type ParamId,
  type SourceParamId,
} from "@/audio/params";
import { clamp } from "@/lib/range";
import type { SessionEffect } from "@/state/session";
import {
  patchRack,
  rackIn,
  type RackHeld,
  type RackId,
  type SourceId,
  type SourceState,
} from "@/state/store";

import type { Command } from "./commands";
import { rackSaid } from "./refusals";
import type { Runtime } from "./runtime";

/** One instance rewritten in place, leaving every other entry's identity untouched. */
export function patchInstance(
  effects: readonly SessionEffect[],
  instance: EffectInstanceId,
  patch: (entry: SessionEffect) => SessionEffect,
): SessionEffect[] {
  return effects.map((entry) => (entry.id === instance ? patch(entry) : entry));
}

/**
 * The value a command names, resolved: the source itself, or one instance in a rack.
 * `paramReachable` is the one rule, and an unreachable pair is a refusal on the log that changes
 * nothing, the same answer a stale macro gets (0003).
 */
export type ParamTarget = { held: RackHeld } & (
  | {
      source: SourceId;
      owner: SourceState;
      instance: null;
      entry: null;
      param: SourceParamId;
    }
  | {
      owner: SourceState | null;
      instance: EffectInstanceId;
      entry: SessionEffect;
      param: EffectParamId;
    }
);

export function targetOf(
  cmd: { source: RackId; instance?: EffectInstanceId; param: ParamId },
  rt: Runtime,
): ParamTarget | null {
  const instance = cmd.instance ?? null;
  const held = rackIn(rt.store.getState(), cmd.source);
  if (held.owner === null && instance === null) {
    rt.bus.emit({ t: "error", detail: `${rackSaid(cmd.source)}: ${MASTER_HOLDS_NO_PARAMS}` });
    return null;
  }
  if (!paramReachable(held.effects, instance, cmd.param)) {
    rt.bus.emit({
      t: "error",
      detail: `${rackSaid(cmd.source)}: ${cmd.param} is not on ${instance ?? "the source"}`,
    });
    return null;
  }
  if (instance === null) {
    if (cmd.source === null || held.owner === null) throw new Error(MASTER_HOLDS_NO_PARAMS);
    // paramReachable with no instance holds exactly when the source owns the parameter.
    // oxlint-disable-next-line no-unsafe-type-assertion
    const param = cmd.param as SourceParamId;
    return { held, source: cmd.source, owner: held.owner, instance, entry: null, param };
  }
  const entry = held.effects.find((candidate) => candidate.id === instance);
  if (entry === undefined) throw new Error(`rack lost instance ${instance} while resolving`);
  // paramReachable with an instance holds exactly when that instance's plugin declares it.
  // oxlint-disable-next-line no-unsafe-type-assertion
  const param = cmd.param as EffectParamId;
  return { held, owner: held.owner, instance, entry, param };
}

/**
 * The instance an operation names, or an error on the log saying it was not there. Naming an
 * instance the rack does not hold is unanswerable, not malformed: a stale macro is the case the
 * log exists for, and it changes nothing.
 */
function rackOf(
  cmd: { source: RackId; instance: EffectInstanceId },
  rt: Runtime,
): { held: RackHeld; entry: SessionEffect; index: number } | null {
  const held = rackIn(rt.store.getState(), cmd.source);
  const index = held.effects.findIndex((entry) => entry.id === cmd.instance);
  const entry = held.effects[index];
  if (entry === undefined) {
    rt.bus.emit({
      t: "error",
      detail: `${rackSaid(cmd.source)}: instance is not held: ${cmd.instance}`,
    });
    return null;
  }
  return { held, entry, index };
}

/**
 * An instance arriving. Only a repeated instance id is refused: a second instance of an effect
 * the rack already holds is the point (0003). The graph is built first, so a refusal there leaves
 * the session and the log as they were.
 */
export function addEffect(cmd: Extract<Command, { t: "effect.add" }>, rt: Runtime): void {
  const held = rackIn(rt.store.getState(), cmd.source);
  if (held.effects.some((entry) => entry.id === cmd.id)) {
    rt.bus.emit({
      t: "error",
      detail: `${rackSaid(cmd.source)}: instance already held: ${cmd.id}`,
    });
    return;
  }
  const params = effectParamDefaults(cmd.effect);
  const index = rt.engine?.addEffect(cmd.source, cmd.id, cmd.effect, params) ?? held.effects.length;
  patchRack(rt.store, cmd.source, [
    ...held.effects,
    { id: cmd.id, effect: cmd.effect, bypassed: false, params, automation: {}, laneBounds: {} },
  ]);
  rt.bus.emit({
    t: "effect.added",
    source: cmd.source,
    instance: cmd.id,
    effect: cmd.effect,
    index,
  });
}

export function bypassEffect(cmd: Extract<Command, { t: "effect.bypass" }>, rt: Runtime): void {
  const rack = rackOf(cmd, rt);
  if (rack === null || rack.entry.bypassed === cmd.bypassed) return;
  rt.engine?.setEffectBypass(cmd.source, cmd.instance, cmd.bypassed);
  patchRack(
    rt.store,
    cmd.source,
    patchInstance(rack.held.effects, cmd.instance, (entry) => ({
      ...entry,
      bypassed: cmd.bypassed,
    })),
  );
  rt.bus.emit({
    t: "effect.bypass.changed",
    source: cmd.source,
    instance: cmd.instance,
    effect: rack.entry.effect,
    bypassed: cmd.bypassed,
  });
}

/** An instance leaving, and every value and lane it held with it (0005). */
export function removeEffect(cmd: Extract<Command, { t: "effect.remove" }>, rt: Runtime): void {
  const rack = rackOf(cmd, rt);
  if (rack === null) return;
  rt.engine?.removeEffect(cmd.source, cmd.instance);
  patchRack(
    rt.store,
    cmd.source,
    rack.held.effects.filter((entry) => entry.id !== cmd.instance),
  );
  rt.bus.emit({
    t: "effect.removed",
    source: cmd.source,
    instance: cmd.instance,
    effect: rack.entry.effect,
    index: rack.index,
  });
}

export function reorderEffect(cmd: Extract<Command, { t: "effect.reorder" }>, rt: Runtime): void {
  const rack = rackOf(cmd, rt);
  if (rack === null) return;
  const to = clamp(cmd.index, 0, rack.held.effects.length - 1);
  if (to === rack.index) return;
  const effects = rack.held.effects.filter((entry) => entry.id !== cmd.instance);
  effects.splice(to, 0, rack.entry);
  rt.engine?.reorderEffects(
    cmd.source,
    effects.map((entry) => entry.id),
  );
  patchRack(rt.store, cmd.source, effects);
  rt.bus.emit({
    t: "effect.reordered",
    source: cmd.source,
    instance: cmd.instance,
    effect: rack.entry.effect,
    from: rack.index,
    to,
  });
}
