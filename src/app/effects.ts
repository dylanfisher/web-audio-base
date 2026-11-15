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
import { rackRestorationCommands } from "./restore";
// A copy and a move are built through the restoration order, which is one more import than the
// rewires alone needed.
// oxlint-disable-next-line import/max-dependencies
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

/**
 * One instance again, under the id the command gives, right after the one it copies, holding
 * everything it holds. It arrives through the one restoration order, as one entry: a copy is not
 * a second way to build an instance (0003, 0010).
 */
export function duplicateEffect(
  cmd: Extract<Command, { t: "effect.duplicate" }>,
  rt: Runtime,
): Promise<void> | undefined {
  const rack = rackOf(cmd, rt);
  if (rack === null) return undefined;
  // Refused here rather than by the `effect.add` inside the group, which would report the clash
  // while the values behind it rewrote the instance already under that id.
  if (rack.held.effects.some((entry) => entry.id === cmd.id)) {
    rt.bus.emit({ t: "error", detail: `effect.duplicate: instance already held: ${cmd.id}` });
    return undefined;
  }
  const { entry, index } = rack;
  return (async () => {
    await rt.historyGroup([
      ...rackRestorationCommands(cmd.source, [{ ...entry, id: cmd.id }]),
      // Last, because `effect.add` appends: it has only ever meant "at the end".
      { t: "effect.reorder", source: cmd.source, instance: cmd.id, index: index + 1 },
    ]);
    rt.bus.emit({
      t: "effect.duplicated",
      source: cmd.source,
      instance: cmd.instance,
      to: cmd.id,
      effect: entry.effect,
    });
  })();
}

/**
 * One instance carried whole out of one rack and into another, its id with it: a removal and an
 * arrival through the one restoration order, as one entry, so an undo puts it back. Into the rack
 * it is in is `effect.reorder`, and two commands that reorder is one too many.
 */
export function moveEffect(
  cmd: Extract<Command, { t: "effect.move" }>,
  rt: Runtime,
): Promise<void> | undefined {
  if (cmd.from === cmd.to)
    throw new TypeError("effect.move: a move inside one rack is effect.reorder");
  // Both racks resolved before anything moves, so naming a source nobody added throws first.
  const state = rt.store.getState();
  const to = rackIn(state, cmd.to);
  const rack = rackOf({ source: cmd.from, instance: cmd.instance }, rt);
  if (rack === null) return undefined;
  // An id is unique inside one rack only, so the rack it is going to may hold one by that name.
  if (to.effects.some((held) => held.id === cmd.instance)) {
    rt.bus.emit({
      t: "error",
      detail: `${rackSaid(cmd.to)}: instance already held: ${cmd.instance}`,
    });
    return undefined;
  }
  // Read against the rack it joins before it joins, which the arrival makes one longer.
  const index = clamp(cmd.index, 0, to.effects.length);
  const { entry } = rack;
  return (async () => {
    await rt.historyGroup([
      { t: "effect.remove", source: cmd.from, instance: cmd.instance },
      ...rackRestorationCommands(cmd.to, [entry]),
      { t: "effect.reorder", source: cmd.to, instance: cmd.instance, index },
    ]);
    rt.bus.emit({
      t: "effect.moved",
      from: cmd.from,
      to: cmd.to,
      instance: cmd.instance,
      effect: entry.effect,
      index,
    });
  })();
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
