/**
 * @role Everything the host may ask of the rack that is no source's: the same add, bypass, remove,
 *   reorder, value and lane a source chain takes, plus the tick that keeps its lanes armed. A
 *   master instance is heard on the whole session (0004, 0005).
 * @instead The graph a rack is → src/audio/effects/rack.ts, which this holds one of. The lane
 *   clock and arming walk → src/audio/lanes.ts, shared with every source.
 */
import type { AutomationPoint } from "@/lib/automation";
import { asEffectParam } from "./chain";
import type { EffectInstanceId } from "./effects/contract";
import type { EffectRack } from "./effects/rack";
import { effectById, type EffectId } from "./effects/registry";
import { createLanes, type LaneTarget } from "./lanes";
import type { AutomationParamId, EffectParamValues, ParamId } from "./params";
import { AUTOMATION_REARM_SECS } from "./transport";

export type MasterEffects = {
  /** What the sum of the sources connects into; the rack's own output is already wired on. */
  input: AudioNode;
  /** Every instance the rack is holding, in signal order. */
  held(): EffectInstanceId[];
  addEffect(instance: EffectInstanceId, effect: EffectId, values: EffectParamValues): number;
  setEffectBypass(instance: EffectInstanceId, bypassed: boolean): void;
  /** Removes the instance and every lane it held. */
  removeEffect(instance: EffectInstanceId): void;
  reorderEffects(order: readonly EffectInstanceId[]): void;
  /** A move, made now on the context's clock. */
  setParam(instance: EffectInstanceId, param: ParamId, value: number): void;
  /** Hold a lane on an instance, or let it go when `lane` is empty. */
  setAutomation(
    instance: EffectInstanceId,
    param: AutomationParamId,
    lane: readonly AutomationPoint[],
    base: number,
  ): void;
  endGesture(): void;
  /**
   * Arm the horizon from wherever the clock stands, for the host that runs no interval: the
   * offline render, where no timer fires while the context renders (0005).
   */
  armAutomation(): void;
  /** What every metering instance reads, refilled into `out` in place. */
  meters(out: Map<EffectInstanceId, number>): void;
  /** Where each held lane stands in its cycle, keyed by `paramKey`, refilled in place. */
  peekLanes(out: Map<string, number>): void;
};

/**
 * What is said when something names the master rack with no instance in it, here and in the tier
 * above, which refuses such a command on the log in these words.
 */
export const MASTER_HOLDS_NO_PARAMS = "the master rack holds no parameter of its own";

/** The master holds no parameter of its own, so every lane and value names an instance. */
const named = (instance: EffectInstanceId | null): EffectInstanceId => {
  if (instance === null) throw new Error(MASTER_HOLDS_NO_PARAMS);
  return instance;
};

/**
 * The rack it is handed, with its lanes on the context's own clock.
 *
 * **The clock never halts.** A source's lanes freeze across every gap its transport is silent
 * for, because a lane on a source describes something being played. Nothing plays the master:
 * whatever the sources sum to arrives here whenever any of them sounds, so its lanes ride audio
 * time itself, with no hold, no release and no phase to carry over a stop.
 */
// The lane clock's tick plus the pass-through of every rewire the host may ask for: the pieces
// share the one lane set and the one interval.
// oxlint-disable-next-line max-lines-per-function
export function createMasterEffects(ctx: BaseAudioContext, rack: EffectRack): MasterEffects {
  const target: LaneTarget = {
    setAutomation: (instance, param, lane, base, origin) => {
      rack.setAutomation(
        named(instance),
        asEffectParam(param),
        lane,
        base,
        origin,
        ctx.currentTime,
      );
    },
    setParam: (instance, param, value, when) => {
      rack.setParam(named(instance), asEffectParam(param), value, when);
    },
  };
  const lanes = createLanes(ctx, target, () => 0);
  /** The arming tick, running exactly while there is a lane to lay ahead of the clock. */
  let rearm: ReturnType<typeof setInterval> | null = null;

  function stopTicking(): void {
    if (rearm !== null) clearInterval(rearm);
    rearm = null;
  }

  function armAhead(): void {
    // A closed context's clock never moves again: an offline render that has finished, which
    // nothing disposes. The tick stops itself, because no owner is left to stop it.
    if (ctx.state === "closed") {
      stopTicking();
      return;
    }
    lanes.arm();
  }

  /** Asked after every write that can change whether a lane is held. */
  function retick(): void {
    const wanted = lanes.size() > 0;
    if (wanted === (rearm !== null)) return;
    if (wanted) rearm = setInterval(armAhead, AUTOMATION_REARM_SECS * 1000);
    else stopTicking();
  }

  return {
    input: rack.input,
    held: () => rack.held(),
    // The registry lookup happens here rather than in the rack, which imports it as types only
    // (0003).
    addEffect: (instance, effect, values) => rack.add(instance, effectById(effect), values),
    setEffectBypass: (instance, bypassed) => {
      rack.setBypass(instance, bypassed);
    },
    removeEffect: (instance) => {
      rack.remove(instance);
      lanes.forget(instance);
      retick();
    },
    reorderEffects: (order) => {
      rack.reorder(order);
    },
    setParam: (instance, param, value) => {
      rack.setParam(instance, asEffectParam(param), value, ctx.currentTime);
    },
    setAutomation: (instance, param, lane, base) => {
      lanes.set(instance, param, lane, base);
      retick();
    },
    endGesture: () => {
      rack.endGesture();
    },
    armAutomation: armAhead,
    meters: (out) => {
      rack.meters(out);
    },
    peekLanes: (out) => {
      lanes.peek(out);
    },
  };
}
