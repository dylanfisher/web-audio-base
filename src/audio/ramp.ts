/** @role Smooth manual movement and sample-critical automation scheduling for bound AudioParams. */
import type { AutomationPoint } from "@/lib/automation";

/** Short enough to feel immediate, long enough to avoid zipper noise during a drag. */
export const PARAM_RAMP_SECS = 0.01;

/**
 * Hold a parameter wherever it is before ramping to the next value, so a fast drag becomes a
 * series of joins rather than jumps.
 *
 * The hold is pinned by hand rather than with `cancelAndHoldAtTime`. `when` is the clock read on
 * the main thread, so by the time the audio thread sees the call it is always slightly in the
 * past, and Chrome, asked to cancel-and-hold at a past time while a linear ramp is in flight,
 * hands the next block a computed value of 0. That is below any declared minimum, so no
 * `minValue` catches it, and a parameter used as a divisor turns it into a NaN (0003).
 */
export function rampTo(
  target: AudioParam,
  value: number,
  when: number,
  over = PARAM_RAMP_SECS,
): void {
  // Read before the cancel, so the pin is the value the parameter is at and not whatever
  // cancelling a ramp out from under it leaves the getter reading.
  const from = target.value;
  target.cancelScheduledValues(when);
  target.setValueAtTime(from, when);
  target.linearRampToValueAtTime(value, when + over);
}

/**
 * The longest gap between two moves that still counts as one continuous gesture. Wider than any
 * pointer cadence and narrower than a pause: a move this far after the one before it has nothing
 * left to join to, so it is an opening move again and rejoining across the gap would only make
 * the parameter answer late.
 */
export const SAME_GESTURE_GAP_SECS = 0.05;

/**
 * A parameter's live moves, joined the way playback joins a lane's points. `rampTo` alone ramps
 * over `PARAM_RAMP_SECS` and then holds flat until the next pointer event, so a drag is a
 * staircase of 10ms risers: inaudible on gain, a click on a wide log parameter such as a cutoff.
 * Ramping over the gap since the previous move instead leaves no flat stretch at all, at the cost
 * of arriving one pointer event late.
 *
 * Only a move inside `SAME_GESTURE_GAP_SECS` of the one before it is joined, however short the
 * gap: a 5ms gap ramps over 5ms, because a cadence faster than `PARAM_RAMP_SECS` is the middle of
 * a gesture, and the immediate ramp there would put the staircase back. A move that stands alone
 * (the first of a gesture, a reset, a lane handing a parameter back) keeps the immediate ramp, and
 * so do two moves stamped at one instant, which have no gap to ramp over (0003).
 */
function joinMoves(target: AudioParam): (value: number, when: number) => void {
  let previous: number | null = null;
  return (value, when) => {
    const gap = previous === null ? Number.POSITIVE_INFINITY : when - previous;
    previous = when;
    const joined = gap > 0 && gap <= SAME_GESTURE_GAP_SECS;
    rampTo(target, value, when, joined ? gap : PARAM_RAMP_SECS);
  };
}

/**
 * One registered parameter's two ways into the graph: the value a fresh instance is built at, and
 * every move after it. `target` is the AudioParam both use, which is what lets a lane be
 * scheduled onto exactly what a manual move drives.
 */
export type ParamBinding = {
  initialize(value: number): void;
  set(value: number, when: number): void;
  target: AudioParam;
};

/**
 * The binding for a parameter that is one AudioParam. That is every parameter: a plugin whose
 * parameter drives more than one node derives them from one param in its own graph.
 */
export function bindParam(target: AudioParam): ParamBinding {
  return {
    initialize: (value) => {
      target.value = value;
    },
    set: joinMoves(target),
    target,
  };
}

/**
 * How long a cycle takes to join the one before it. A lane repeats on its own length, and a
 * gesture that ends somewhere other than where it started would otherwise step from its last
 * value to its first at every boundary: a click, once per cycle. Short enough to be the same
 * instant musically, long enough that no parameter jumps.
 */
export const LANE_SEAM_SECS = 0.005;

/**
 * Schedule one cycle of one lane onto one AudioParam, beginning at `origin`. A point's `at` is
 * time from the start of its own gesture, so `origin` is what places the lane on the clock; the
 * caller re-arms the same points against every cycle it schedules ahead. `base` is the
 * parameter's manual value, which holds until the lane's first point. Whatever was scheduled from
 * `origin` onwards is replaced; earlier cycles are left to finish. `now` is how far the rendering
 * thread has got, which decides how this cycle holds what came before it (0005).
 */
export function scheduleAutomation(
  target: AudioParam,
  lane: readonly AutomationPoint[],
  base: number,
  origin: number,
  now: number,
): void {
  const first = lane[0];
  // An empty lane is the release: the parameter goes back to its manual value from here on.
  if (first === undefined) {
    target.cancelScheduledValues(origin);
    target.setValueAtTime(base, origin);
    return;
  }
  // Hold whatever the previous cycle left here, then join this one across the seam. Which hold
  // depends on where `origin` stands against the clock.
  //
  // Still to come, the ordinary case of a cycle armed ahead, only `cancelAndHoldAtTime` can do:
  // the value being held is one the cycles between now and `origin` have yet to leave, and
  // offline the whole horizon is armed before the render that produces it, so `target.value`
  // read here would stamp today's value on a future seam and flatten the lane.
  //
  // Already passed, which is every release since a lane first arms the cycle the clock is
  // inside, is the case `cancelAndHoldAtTime` answers with 0 on Chrome. There the parameter is
  // resting at `target.value`, so it pins by hand as `rampTo` does. A browser with no such
  // method pins by hand either way.
  if (origin > now && typeof target.cancelAndHoldAtTime === "function") {
    target.cancelAndHoldAtTime(origin);
  } else {
    const held = target.value;
    target.cancelScheduledValues(origin);
    target.setValueAtTime(held, origin);
  }
  // Never past the next thing the lane does: a gesture whose first move lands inside the seam
  // gets a shorter one, rather than a joint scheduled after the point it joins to.
  const gap = first.at > 0 ? first.at : (lane[1]?.at ?? Number.POSITIVE_INFINITY);
  const seam = Math.min(LANE_SEAM_SECS, gap / 2);
  target.linearRampToValueAtTime(first.at === 0 ? first.value : base, origin + seam);
  // A lane that starts late holds the base and then steps, rather than ramping out of a value
  // the gesture never passed through.
  if (first.at > 0) target.setValueAtTime(first.value, origin + first.at);
  for (let index = 1; index < lane.length; index++) {
    const point = lane[index];
    if (point === undefined) throw new Error("automation lane changed while scheduling");
    target.linearRampToValueAtTime(point.value, origin + point.at);
  }
}
