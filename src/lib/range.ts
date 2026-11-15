/** @role Numeric range maths, shared by every continuous parameter and control. */

/** Constrain `value` to the inclusive range [`min`, `max`]. */
export function clamp(value: number, min: number, max: number): number {
  return Math.min(Math.max(value, min), max);
}

export type RangeCurve = "linear" | "log";

function assertLogRange(min: number, max: number): void {
  if (min <= 0 || max <= 0)
    throw new RangeError(`a logarithmic range must be positive: ${min}–${max}`);
}

/** Map a value in [`min`, `max`] onto the unit interval [0, 1]. */
export function normalize(
  value: number,
  min: number,
  max: number,
  curve: RangeCurve = "linear",
): number {
  if (curve === "log") {
    assertLogRange(min, max);
    if (max === min) return 0;
    return clamp(Math.log(clamp(value, min, max) / min) / Math.log(max / min), 0, 1);
  }
  if (max === min) return 0;
  return clamp((value - min) / (max - min), 0, 1);
}

/** Map a fraction of the unit interval back onto [`min`, `max`]. */
export function denormalize(
  fraction: number,
  min: number,
  max: number,
  curve: RangeCurve = "linear",
): number {
  if (curve === "log") {
    assertLogRange(min, max);
    return min * (max / min) ** clamp(fraction, 0, 1);
  }
  return min + clamp(fraction, 0, 1) * (max - min);
}

/**
 * Quantize to the nearest `step` counted from `min`, then clamp back into range.
 * `toPrecision` strips the binary-float residue that repeated stepping accumulates
 * (0.1 + 0.2 → 0.30000000000000004), which would otherwise reach a readout.
 */
export function snapToStep(value: number, min: number, max: number, step: number): number {
  if (step <= 0) return clamp(value, min, max);
  const snapped = Math.round((value - min) / step) * step + min;
  return clamp(Number(snapped.toPrecision(12)), min, max);
}

/**
 * A value fitted to a declared range: snapped to its step when the range has one, and clamped
 * into it either way. What a parameter's value and every point of its lane are written as.
 */
export function fitToRange(
  value: number,
  range: { readonly min: number; readonly max: number; readonly step?: number },
): number {
  return range.step === undefined
    ? clamp(value, range.min, range.max)
    : snapToStep(value, range.min, range.max, range.step);
}
