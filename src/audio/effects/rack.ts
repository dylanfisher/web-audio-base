/**
 * @role An ordered graph of effect instances with a stable input, O(1) parameter routing, bypass,
 *   removal, reorder, reconnection, and disposal: the one rack every source's chain and the
 *   master perform through. A rack holds any number of instances of one registry entry (0003).
 * @instead What a rack operation does to the session → src/app. Nothing here knows about sources,
 *   commands or events; every method is a rewire that either takes or throws.
 */
// Type-only, and deliberately: `params.ts` reads this directory's registry at module scope, so a
// value import from it here would put the rack on the registry's load path and a plugin that
// holds a rack of its own would close the loop and throw in the TDZ at load (0003).
import type { EffectParamValues } from "@/audio/params";
import { scheduleAutomation } from "@/audio/ramp";
import type { AutomationPoint } from "@/lib/automation";
import type { Effect, EffectInstance, EffectInstanceId, ParamDeclaration } from "./contract";
import type { EffectParamId } from "./registry";

export type EffectRack = {
  input: AudioNode;
  /**
   * Build one instance of `plugin` under the caller's own opaque id, at the end of the order, and
   * answer its index. The plugin itself rather than its id: whoever is adding has already looked
   * it up, and this file may not reach the registry to do so (see the import note above).
   */
  add(instance: EffectInstanceId, plugin: Effect, values: EffectParamValues): number;
  /**
   * Take a held instance out of the signal path, or put it back. Bypass drops its edges only: its
   * nodes are kept, so its bindings stay live and unbypassing allocates nothing.
   */
  setBypass(instance: EffectInstanceId, bypassed: boolean): void;
  /** Unwire a held instance, then dispose it. A refused rewire disposes nothing. */
  remove(instance: EffectInstanceId): void;
  /** Rewire the rack into `order`, which must be a permutation of the instances it holds. */
  reorder(order: readonly EffectInstanceId[]): void;
  /** The instances it is holding, in its own signal order. */
  held(): EffectInstanceId[];
  /**
   * What every instance in the signal path whose plugin exposes one is reading right now, written
   * into `out` keyed by instance id and refilled in place: a reading, asked per frame and gone.
   * An instance whose plugin exposes none and one that is bypassed are both absent rather than
   * zero: nothing is metering them, which is not the same fact as a meter reading nothing.
   */
  meters(out: Map<EffectInstanceId, number>): void;
  /** The value lookup is the pair: which instance, and which of its plugin's parameters. */
  setParam(instance: EffectInstanceId, param: EffectParamId, value: number, when: number): void;
  /** The hand let go: every instance owing a rebuild does it now, once. See `owing` below. */
  endGesture(): void;
  /**
   * The bound AudioParam a held instance's automatable parameter moves. Throws when the rack does
   * not hold that instance, or when the plugin declared automation and bound no target.
   */
  automationTarget(instance: EffectInstanceId, param: EffectParamId): AudioParam;
  /** One cycle of a lane, scheduled onto that target from `origin` (src/audio/ramp.ts). */
  setAutomation(
    instance: EffectInstanceId,
    param: EffectParamId,
    lane: readonly AutomationPoint[],
    base: number,
    origin: number,
    now: number,
  ): void;
  dispose(): void;
};

// The closure owns the rack's order and instance map; splitting it would expose the invariants
// reconnection and disposal exist to keep together.
// oxlint-disable-next-line max-lines-per-function
export function createEffectRack(ctx: BaseAudioContext, destination: AudioNode): EffectRack {
  const input = ctx.createGain();
  let order: EffectInstanceId[] = [];
  const instances = new Map<EffectInstanceId, EffectInstance<EffectParamId>>();
  /** Per instance, the parameters its own plugin declared `rebuild`. Dropped with the instance. */
  const rebuilds = new Map<EffectInstanceId, ReadonlySet<string>>();
  /** Built, parameterised and held, just not a link in the chain. */
  const bypassed = new Set<EffectInstanceId>();
  /**
   * The instances holding a `rebuild` move that has not been built yet, and the (instance,
   * parameter) the last move of any kind was about. A run of moves on the same pair is a drag: it
   * is built at its first move and again at `endGesture`, and not in between. A move that
   * continues nothing is built where it arrives, so a value from a restore or the wire is never
   * left waiting for a hand that is not coming.
   */
  const owing = new Set<EffectInstanceId>();
  /** The (instance, param) the last move went to, null once a gesture ends. */
  let lastId: EffectInstanceId | null = null;
  let lastParam: EffectParamId | null = null;

  /** Pay for what an instance owes, or say the plugin declared what it did not bind. */
  const build = (id: EffectInstanceId): void => {
    if (!owing.delete(id)) return;
    const instance = instances.get(id);
    if (instance === undefined) return;
    if (instance.endGesture === undefined) {
      throw new Error(`effect declares a rebuild parameter and binds no endGesture: ${id}`);
    }
    instance.endGesture();
  };

  const reconnect = (): void => {
    input.disconnect();
    for (const instance of instances.values()) instance.output.disconnect();

    let tail: AudioNode = input;
    for (const id of order) {
      const instance = instances.get(id);
      if (instance === undefined) throw new Error(`rack is missing effect instance: ${id}`);
      if (bypassed.has(id)) continue;
      tail.connect(instance.input);
      tail = instance.output;
    }
    tail.connect(destination);
  };

  /** Rewire, or put the rack back the way it was and say why it could not be. */
  const rewire = (restore: () => void): void => {
    try {
      reconnect();
    } catch (error) {
      restore();
      reconnect();
      throw error;
    }
  };

  const held = (id: EffectInstanceId): EffectInstance<EffectParamId> => {
    const instance = instances.get(id);
    if (instance === undefined) throw new Error(`effect instance is not held: ${id}`);
    return instance;
  };

  /**
   * The one statement of which instances have a reading at all, so the fill and the prune in
   * `meters` cannot disagree.
   */
  const metering = (id: EffectInstanceId): boolean =>
    instances.get(id)?.meter !== undefined && !bypassed.has(id);

  reconnect();

  function automationTarget(id: EffectInstanceId, param: EffectParamId): AudioParam {
    const target = held(id).automationTarget?.(param);
    if (target === undefined) throw new Error(`effect binds no automation target: ${param}`);
    return target;
  }

  return {
    input,
    add: (id, plugin, values) => {
      if (instances.has(id)) throw new Error(`effect instance already held: ${id}`);
      // The caller's values are exactly this plugin's declared parameters:
      // `effectParamDefaults` mints them and the stored-shape validator proves them. No union can
      // say so for a rack that holds instances of different registry entries.
      const instance = plugin.build(ctx, values);
      instances.set(id, instance);
      const declared: readonly ParamDeclaration[] = plugin.params;
      rebuilds.set(id, new Set(declared.filter((p) => p.rebuild === true).map((p) => p.id)));
      order.push(id);
      try {
        reconnect();
      } catch (error) {
        order.pop();
        instances.delete(id);
        rebuilds.delete(id);
        instance.dispose();
        reconnect();
        throw error;
      }
      return order.length - 1;
    },
    setBypass: (id, off) => {
      held(id);
      if (bypassed.has(id) === off) return;
      if (off) bypassed.add(id);
      else bypassed.delete(id);
      rewire(() => {
        if (off) bypassed.delete(id);
        else bypassed.add(id);
      });
    },
    remove: (id) => {
      const instance = held(id);
      const previous = order;
      const wasBypassed = bypassed.has(id);
      const wasRebuilds = rebuilds.get(id);
      const wasOwing = owing.has(id);
      // Its output leaves the graph here rather than in reconnect(), which only knows the
      // instances the rack still holds: an unremoved edge would keep feeding the next effect.
      instance.output.disconnect();
      order = order.filter((current) => current !== id);
      instances.delete(id);
      rebuilds.delete(id);
      bypassed.delete(id);
      // A rebuild owed by an instance that has gone is owed to nothing: it leaves with it.
      owing.delete(id);
      rewire(() => {
        order = previous;
        instances.set(id, instance);
        if (wasRebuilds !== undefined) rebuilds.set(id, wasRebuilds);
        if (wasBypassed) bypassed.add(id);
        if (wasOwing) owing.add(id);
      });
      instance.dispose();
    },
    held: () => [...order],
    reorder: (next) => {
      if (
        next.length !== order.length ||
        next.some((id) => !instances.has(id)) ||
        new Set(next).size !== next.length
      ) {
        throw new Error(`rack order is not a permutation of its instances: ${next.join(",")}`);
      }
      const previous = order;
      order = [...next];
      rewire(() => {
        order = previous;
      });
    },
    meters: (out) => {
      // Refilled, never cleared: `Map.clear()` throws its backing table away on a read every
      // surface makes every frame.
      let metered = 0;
      for (const [id, instance] of instances) {
        if (!metering(id) || instance.meter === undefined) continue;
        out.set(id, instance.meter());
        metered += 1;
      }
      // Everything metered is now in `out`, so a bigger size is departed instances and nothing
      // else, which is the only case worth walking.
      if (out.size === metered) return;
      for (const id of out.keys()) {
        if (!metering(id)) out.delete(id);
      }
    },
    setParam: (id, param, value, when) => {
      held(id).setParam(param, value, when);
      const continues = id === lastId && param === lastParam;
      lastId = id;
      lastParam = param;
      if (rebuilds.get(id)?.has(param) !== true) return;
      owing.add(id);
      if (!continues) build(id);
    },
    endGesture: () => {
      // `build` deletes the id it just paid for, which a Set iteration takes in its stride.
      for (const id of owing) build(id);
      lastId = null;
      lastParam = null;
    },
    automationTarget,
    setAutomation: (id, param, lane, base, origin, now) => {
      scheduleAutomation(automationTarget(id, param), lane, base, origin, now);
    },
    dispose: () => {
      input.disconnect();
      for (const instance of instances.values()) instance.dispose();
      instances.clear();
      rebuilds.clear();
      bypassed.clear();
      owing.clear();
      lastId = null;
      lastParam = null;
      order = [];
    },
  };
}
