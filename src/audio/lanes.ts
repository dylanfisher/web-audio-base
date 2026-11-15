/**
 * @role The automation lanes one rack-holder rides and the clock they ride on: held rather than
 *   scheduled on arrival, frozen where they stand at every halt and carried over the gap at the
 *   next play, and armed ahead of the clock on the holder's tick (0005).
 * @instead The tick that calls `arm` belongs to whoever owns the transport: a source plays and
 *   halts; the master never halts → src/audio/masterEffects.ts. The scheduling of one cycle onto
 *   one AudioParam → src/audio/ramp.ts.
 */
import { laneSpan, sameGesture, type AutomationPoint } from "@/lib/automation";
import type { EffectInstanceId } from "./effects/contract";
import { paramKey, type AutomationParamId } from "./params";
import { AUTOMATION_HORIZON_SECS, MAX_AUTOMATION_CYCLES } from "./transport";

/**
 * What lanes are laid onto: a source's chain, or the master's rack behind a narrowing. `instance`
 * is null for a source's own parameter.
 */
export type LaneTarget = {
  setAutomation(
    instance: EffectInstanceId | null,
    param: AutomationParamId,
    lane: readonly AutomationPoint[],
    base: number,
    origin: number,
  ): void;
  setParam(
    instance: EffectInstanceId | null,
    param: AutomationParamId,
    value: number,
    when: number,
  ): void;
};

type HeldLane = {
  instance: EffectInstanceId | null;
  param: AutomationParamId;
  points: readonly AutomationPoint[];
  base: number;
  /** Its own period: the gesture's length. Zero for a lane that never moved. */
  span: number;
  /** When its counting began, on the lane clock: the instant it was recorded. */
  anchor: number;
  /** The next cycle of this lane to schedule, counted from `anchor`. */
  armed: number;
};

export type Lanes = {
  /**
   * The lane clock: the audio clock while the transport is up, and the reading it was frozen at
   * while it is not. Never behind the transport's start: inside the lookahead nothing sounds yet,
   * and arming from `currentTime` there would lay a cycle down before its first sample is heard.
   */
  now(): number;
  /**
   * Freeze the lanes where they stand, or, given `at`, where they stood at that instant. Every
   * halt comes through here, so a pause and a stop hold the same phase. Holding twice keeps the
   * first reading.
   */
  hold(at?: number): void;
  /**
   * Carry every lane over the gap the transport was silent for: each anchor moves by exactly that
   * gap, so each lane's phase at `at` is the phase the halt froze it at.
   */
  release(at: number): void;
  /**
   * Schedule every cycle of every held lane that begins inside the horizon and has not been armed
   * yet. A lane repeats on its own length from the anchor it has carried since it was recorded,
   * so two lanes of different lengths drift against each other, and a lane keeps its phase
   * across a pause and a stop. Does nothing while no transport is up.
   */
  arm(): void;
  /** Give every automated parameter back to its manual value. What a halt sounds like. */
  reset(): void;
  /** Hold a lane, or let one go when `lane` is empty; either way the target hears it at once. */
  set(
    instance: EffectInstanceId | null,
    param: AutomationParamId,
    lane: readonly AutomationPoint[],
    base: number,
  ): void;
  /** Every lane this instance held goes with it: a lane belongs to the instance. */
  forget(instance: EffectInstanceId): void;
  size(): number;
  /**
   * Where every lane stands in its own cycle, keyed by `paramKey`, refilled in place and never
   * cleared. Read on the clock the arming uses, so what is painted cannot drift from what is
   * scheduled, including while the transport is halted.
   */
  peek(out: Map<string, number>): void;
  clear(): void;
};

/**
 * `planStart` answers when the transport now standing began, or null with none up. A holder whose
 * transport never halts (the master) answers a number always, and its lanes start running.
 */
// One closure over one map and one frozen reading: the arming walk and the clock it reads are
// the invariant `hold`/`release` keep, and a helper per method would hand that pair around.
// oxlint-disable-next-line max-lines-per-function
export function createLanes(
  ctx: BaseAudioContext,
  target: LaneTarget,
  planStart: () => number | null,
): Lanes {
  const lanes = new Map<string, HeldLane>();
  /**
   * What the lane clock reads while it is frozen, or null while it runs. Only `now() - anchor`
   * is ever read, so the number itself means nothing beyond how far apart two readings are.
   */
  let heldAt: number | null = planStart() === null ? ctx.currentTime : null;

  function now(): number {
    if (heldAt !== null) return heldAt;
    // `hold` and `release` pair with the transport going down and up. Running with no transport
    // is a bug in that pairing, and a silent `currentTime` here would be drift nobody could find.
    const startTime = planStart();
    if (startTime === null) throw new Error("lane clock running with no transport");
    return Math.max(ctx.currentTime, startTime);
  }

  function arm(): void {
    if (planStart() === null || lanes.size === 0) return;
    const from = now();
    for (const lane of lanes.values()) {
      if (lane.span <= 0) {
        // A lane that never moved has no cycle to repeat: one schedule, from here, and no more.
        if (lane.armed > 0) continue;
        lane.armed = 1;
        target.setAutomation(lane.instance, lane.param, lane.points, lane.base, from);
        continue;
      }
      // The cycle the clock is already inside is armed first, so a lane released mid-cycle is
      // heard from where that cycle has reached, and a lane held through a long stop never lays
      // its history out again.
      const current = Math.floor((from - lane.anchor) / lane.span);
      if (lane.armed < current) lane.armed = current;
      const wanted = Math.min(
        lane.armed + MAX_AUTOMATION_CYCLES,
        Math.floor((from + AUTOMATION_HORIZON_SECS - lane.anchor) / lane.span) + 1,
      );
      // Ascending, and each cycle replaces only what was scheduled from its own start, so arming
      // the next one never disturbs the one sounding.
      for (; lane.armed < wanted; lane.armed++) {
        const origin = lane.anchor + lane.armed * lane.span;
        target.setAutomation(lane.instance, lane.param, lane.points, lane.base, origin);
      }
    }
  }

  return {
    now,
    hold: (at) => {
      heldAt ??= at ?? now();
    },
    release: (at) => {
      if (heldAt === null) throw new Error("lane clock released twice");
      const gap = at - heldAt;
      for (const lane of lanes.values()) lane.anchor += gap;
      heldAt = null;
    },
    arm,
    reset: () => {
      for (const lane of lanes.values()) {
        lane.armed = 0;
        target.setParam(lane.instance, lane.param, lane.base, ctx.currentTime);
      }
    },
    set: (instance, param, lane, base) => {
      const key = paramKey(instance, param);
      if (lane.length === 0) {
        lanes.delete(key);
        // Clearing is heard at once, playing or not: the parameter is back to its manual value.
        target.setParam(instance, param, base, ctx.currentTime);
        return;
      }
      // The same gesture arriving again is that lane re-based onto a new manual value or
      // stretched onto a new span, not a new recording: it keeps the phase it is in the middle
      // of, and only its schedule is redrawn.
      const held = lanes.get(key);
      const rebase = held !== undefined && sameGesture(held.points, lane);
      lanes.set(key, {
        instance,
        param,
        points: lane,
        base,
        span: laneSpan(lane),
        anchor: rebase ? held.anchor : now(),
        armed: 0,
      });
      arm();
    },
    forget: (instance) => {
      for (const [key, lane] of lanes) if (lane.instance === instance) lanes.delete(key);
    },
    size: () => lanes.size,
    peek: (out) => {
      const at = now();
      // Refilled, never cleared: `Map.clear()` throws its backing table away on a read made
      // every frame, and overwriting a key that is there allocates nothing.
      for (const [key, lane] of lanes) {
        out.set(key, lane.span <= 0 ? 0 : (at - lane.anchor) % lane.span);
      }
      // Every live lane is now in `out`, so a bigger size means departed lanes, the only case
      // worth walking.
      if (out.size !== lanes.size) {
        for (const key of out.keys()) if (!lanes.has(key)) out.delete(key);
      }
    },
    clear: () => {
      lanes.clear();
    },
  };
}
