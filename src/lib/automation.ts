/**
 * @role Parameter automation as pure timeline data: a lane's points, their validation and
 *   normalization against a parameter's range, and the edits a lane takes after it is recorded.
 */
import { exactKeys, finite, objectAt } from "./guards";
import { clamp, denormalize, normalize, snapToStep } from "./range";

/**
 * One point of a lane. `at` is seconds from the start of the gesture that recorded it, never a
 * position on the audio clock: a lane is replayed from its own zero each cycle, so the clock time
 * the recorder happened to start at is discarded.
 */
export type AutomationPoint = { at: number; value: number };
export type AutomationLane = AutomationPoint[];

/** The part of a parameter's declaration a lane's values are held to. */
export type AutomationRange = { min: number; max: number; step?: number };

/**
 * A lane's floor and ceiling, in the parameter's own units and inside its range: the window the
 * gesture is squeezed into when it is played.
 */
export type LaneBounds = { min: number; max: number };

/**
 * A lane's own period: the time of its last point, and the length of one cycle of it. A lane
 * that never moved has no period and holds one value.
 */
export function laneSpan(lane: readonly AutomationPoint[]): number {
  return lane.at(-1)?.at ?? 0;
}

/**
 * The lengths a span may be stretched to. Above the ceiling a lane stops repeating inside
 * anything a person is listening to. The floor is what the transport can keep armed: a span
 * shorter than one re-arm tick can lay down runs out of scheduled cycles and stutters.
 */
export const MIN_LANE_SPAN = 0.1;
export const MAX_LANE_SPAN = 600;

/**
 * The same gesture over a different length: every point's time scaled by one factor, so the
 * shape is untouched and only the cycle it repeats on changes. The span is held inside the two
 * lengths above, and the last point carries it exactly rather than the product, so the span asked
 * for is the span the lane then reports. A lane that never moved has no span to scale and is
 * refused.
 */
export function stretchLane(lane: readonly AutomationPoint[], span: number): AutomationLane {
  const current = laneSpan(lane);
  if (current <= 0) throw new RangeError("a lane with no span cannot be stretched");
  const held = clamp(span, MIN_LANE_SPAN, MAX_LANE_SPAN);
  const factor = held / current;
  return lane.map((point, index) => ({
    at: index === lane.length - 1 ? held : point.at * factor,
    value: point.value,
  }));
}

/**
 * Whether two lanes are the same gesture: the same values in the same order, whatever length
 * they are laid over. A lane stretched onto a new span is that gesture still going round, so its
 * host keeps the phase it is in; different values are a new recording.
 */
export function sameGesture(
  left: readonly AutomationPoint[],
  right: readonly AutomationPoint[],
): boolean {
  if (left.length !== right.length) return false;
  return left.every((point, index) => right[index]?.value === point.value);
}

/**
 * The lane as a host plays it: the gesture itself where no bounds are set, otherwise every value
 * moved onto the same fraction of the bounds as it held of the whole range. A squeeze, never a
 * clamp: a floor that flattened every point beneath it onto itself would answer a narrower window
 * with a different gesture. Every path that hands a lane to the graph reads it through here, so
 * no two of them play the same lane differently. A range with no width has no fraction to read,
 * and is refused.
 */
export function playedLane(
  lane: readonly AutomationPoint[],
  range: AutomationRange,
  bounds: LaneBounds | undefined,
): readonly AutomationPoint[] {
  if (bounds === undefined) return lane;
  if (range.max - range.min <= 0) {
    throw new RangeError("a lane cannot be squeezed out of a range with no width");
  }
  // Linear both ways: a range's curve is how a control is drawn, and a lane's values ignore it.
  // The bounds' own step and clamp come from `normalizeAutomationLane`, not restated here.
  return normalizeAutomationLane(
    lane.map(({ at, value }) => ({
      at,
      value: denormalize(normalize(value, range.min, range.max), bounds.min, bounds.max),
    })),
    { ...range, min: bounds.min, max: bounds.max },
  );
}

const normalizeValue = (value: number, range: AutomationRange): number => {
  const normalized =
    range.step === undefined
      ? clamp(value, range.min, range.max)
      : snapToStep(value, range.min, range.max, range.step);
  // JSON has only one zero. Canonicalizing here keeps every serialized copy of a lane
  // byte-identical even when untyped JavaScript supplies -0.
  return normalized === 0 ? 0 : normalized;
};

/** Validate untyped wire data, sort it, collapse equal times last-write-wins, and bound values. */
export function normalizeAutomationLane(input: unknown, range: AutomationRange): AutomationLane {
  if (!Array.isArray(input)) throw new TypeError("automation points are not an array");
  const indexed = input.map((candidate: unknown, index) => {
    const where = `automation point ${index}`;
    const point = objectAt(candidate, where);
    exactKeys(point, ["at", "value"], where);
    const rawAt = finite(point.at, `${where}.at`);
    const at = rawAt === 0 ? 0 : rawAt;
    if (at < 0) throw new RangeError(`${where}.at is negative`);
    return {
      at,
      value: normalizeValue(finite(point.value, `${where}.value`), range),
      index,
    };
  });
  // ES2022 has no toSorted; indexed is fresh, and the original order is the duplicate tie-break.
  // oxlint-disable-next-line unicorn/no-array-sort
  indexed.sort((left, right) => left.at - right.at || left.index - right.index);
  const normalized: AutomationLane = [];
  for (const point of indexed) {
    const previous = normalized.at(-1);
    if (previous?.at === point.at) previous.value = point.value;
    else normalized.push({ at: point.at, value: point.value });
  }
  return normalized;
}
