/**
 * @role The one per-source signal chain: rack, fader, mute, destination. `buildSourceChain(ctx)`
 *   serves the live context and the offline render alike; there is never a second chain for
 *   rendering (0004).
 * @instead A parameter's range, label or default → src/audio/params.ts. Effect graph bindings →
 *   the owning plugin in src/audio/effects/.
 */
import type { AutomationPoint } from "@/lib/automation";
import { peakMagnitude } from "@/lib/peaks";
import type { EffectInstanceId } from "./effects/contract";
import { createEffectRack } from "./effects/rack";
import { effectById, type EffectId, type EffectParamId } from "./effects/registry";
import {
  isSourceParam,
  PARAMS,
  SOURCE_PARAM_IDS,
  type AutomationParamId,
  type EffectParamValues,
  type ParamId,
  type SourceParamId,
} from "./params";
import { rampTo, scheduleAutomation } from "./ramp";

/**
 * The meter's window. 1024 frames is about 21ms at 48kHz: long enough that a level survives
 * between two frames of a 60fps read, short enough to still be "now".
 */
export const METER_WINDOW = 1024;

/**
 * The narrowing an instance-scoped routing needs: a parameter reached through a rack is one of an
 * effect's, and a source parameter arriving with an instance id is malformed rather than a
 * different binding to find. Exported because the master's rack routes the same way through no
 * chain at all (./masterEffects.ts).
 */
export const asEffectParam = (param: ParamId): EffectParamId => {
  if (isSourceParam(param)) throw new Error(`source param names no instance: ${param}`);
  return param;
};

/** The mirror narrowing: a value reached without an instance is one the source itself owns. */
const asSourceParam = (param: ParamId): SourceParamId => {
  if (!isSourceParam(param)) throw new Error(`effect param needs an instance: ${param}`);
  return param;
};

export type SourceChain = {
  /** What a source's audio connects into. The chain's own output is already wired on. */
  input: AudioNode;
  /** `instance` is null for a source parameter and the rack entry's id for an effect's. */
  setParam(instance: EffectInstanceId | null, param: ParamId, value: number, when: number): void;
  /** The hand let go: every rebuild the rack held through the drag is paid for now (0003). */
  endGesture(): void;
  /**
   * Schedule one cycle of one lane from `origin` (src/audio/ramp.ts), on the source's own
   * AudioParam or the named instance's.
   */
  setAutomation(
    instance: EffectInstanceId | null,
    param: AutomationParamId,
    lane: readonly AutomationPoint[],
    base: number,
    origin: number,
  ): void;
  addEffect(instance: EffectInstanceId, effect: EffectId, values: EffectParamValues): number;
  setEffectBypass(instance: EffectInstanceId, bypassed: boolean): void;
  removeEffect(instance: EffectInstanceId): void;
  reorderEffects(order: readonly EffectInstanceId[]): void;
  /** The instances the rack holds, in signal order. */
  heldEffects(): EffectInstanceId[];
  /**
   * Instantaneous post-fader level: the loudest |sample| in the meter window. Usually in [0, 1],
   * but `source.gain` reaches 1.5, so a hot buffer can read above 1; callers clamp for display.
   * The analyser down-mixes its input, so this is a mono-sum meter. Allocation-free after
   * construction, and one fetch per tick of the clock however often it is asked.
   */
  level(): number;
  /** What every metering instance in the rack reads, refilled into `out` in place. */
  meters(out: Map<EffectInstanceId, number>): void;
  /**
   * Heard, or not: the last gain in the chain, ramped so a mute is not a click. The meter is
   * tapped above it, so a muted source still reads its own level: the difference between a mute
   * and a stop.
   */
  setMuted(muted: boolean): void;
  dispose(): void;
};

// One graph builder: every node is built, wired and torn down together, and the closure keeps the
// nodes private. A helper would take the half-built chain as a parameter and give it back.
// oxlint-disable-next-line max-lines-per-function
export function buildSourceChain(ctx: BaseAudioContext, destination: AudioNode): SourceChain {
  const gain = ctx.createGain();
  // The mute, and the last scale in the chain: a source silenced here is silent everywhere its
  // sound goes. Not a declared parameter and never `source.gain`: the fader keeps the level a
  // hand set, and unmuting gives that level back.
  const mute = ctx.createGain();
  gain.connect(mute).connect(destination);
  // Pre-fader: the rack lands on the fader, so `source.gain` scales what the effects made.
  const effects = createEffectRack(ctx, gain);

  // A dead-end tap, not a link in the chain: what the fader feeds the destination through is the
  // mute alone, so the signal a render measures never passes through this node.
  const meter = ctx.createAnalyser();
  meter.fftSize = METER_WINDOW;
  gain.connect(meter);
  const scratch = new Float32Array(meter.fftSize);
  /** The clock the window was last fetched at, and its peak: one fetch per tick of the clock. */
  let fetchedAt = -1;
  let peak = 0;

  /**
   * The source binding: `satisfies` makes this map total, so a new source parameter fails to
   * compile until it is wired here. Effect parameters have the same pairing inside their plugin.
   */
  const targets = {
    "source.gain": gain.gain,
  } satisfies Record<SourceParamId, AudioParam>;
  for (const id of SOURCE_PARAM_IDS) targets[id].value = PARAMS[id].default;

  return {
    input: effects.input,
    setParam: (instance, param, value, when) => {
      if (instance === null) {
        rampTo(targets[asSourceParam(param)], value, when);
        return;
      }
      effects.setParam(instance, asEffectParam(param), value, when);
    },
    endGesture: () => {
      effects.endGesture();
    },
    setAutomation: (instance, param, lane, base, origin) => {
      // The clock passed is the one the rendering thread has reached, which decides how a cycle
      // holds what came before it. Not the lane clock `origin` was placed with: that one is held
      // ahead of the thread, and offline the whole horizon is armed before the render reaches it.
      if (instance === null) {
        scheduleAutomation(targets[asSourceParam(param)], lane, base, origin, ctx.currentTime);
        return;
      }
      effects.setAutomation(instance, asEffectParam(param), lane, base, origin, ctx.currentTime);
    },
    // The registry lookup happens here rather than in the rack, which imports it as types only
    // (0003).
    addEffect: (instance, effect, values) => effects.add(instance, effectById(effect), values),
    setEffectBypass: (instance, bypassed) => {
      effects.setBypass(instance, bypassed);
    },
    removeEffect: (instance) => {
      effects.remove(instance);
    },
    reorderEffects: (order) => {
      effects.reorder(order);
    },
    heldEffects: () => effects.held(),
    level: () => {
      if (fetchedAt !== ctx.currentTime) {
        fetchedAt = ctx.currentTime;
        meter.getFloatTimeDomainData(scratch);
        peak = peakMagnitude(scratch);
      }
      return peak;
    },
    meters: (out) => {
      effects.meters(out);
    },
    setMuted: (muted) => {
      // Through the one ramp every level goes through: a step to nought is the click it prevents.
      rampTo(mute.gain, muted ? 0 : 1, ctx.currentTime);
    },
    dispose: () => {
      effects.dispose();
      gain.disconnect();
      mute.disconnect();
      meter.disconnect();
    },
  };
}
