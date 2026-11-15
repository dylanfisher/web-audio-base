/**
 * @role The primitive guards at the untrusted boundary: the checks a command off the wire and a
 *   value out of stored JSON both pass before anything typed reads them.
 */

/**
 * How long any durable string may be. An id, a label and a name share one bound: they are all
 * text this build writes to storage and reads back, and nothing relies on them differing.
 */
export const DURABLE_TEXT_MAX = 64;

/**
 * Whether a value is a plain JSON object: indexable, and neither null nor an array. A predicate
 * rather than an assertion, so no caller has to waive `no-unsafe-type-assertion` to read its input.
 */
export const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

/** The same narrowing, throwing where the value is not an object and naming where it failed. */
export function objectAt(value: unknown, at: string): Record<string, unknown> {
  if (!isRecord(value)) throw new TypeError(`${at} is not an object`);
  return value;
}

/**
 * The key set a durable shape is allowed to have: exactly these, no extras and none missing. A
 * record carrying a field nobody declared is from another build, and is refused. Both sides are
 * sorted in the message so two reports can be compared by eye.
 */
export function exactKeys(
  value: Record<string, unknown>,
  expected: readonly string[],
  at: string,
): void {
  // ES2022 has no toSorted; both arrays are fresh, so sorting cannot mutate a caller's value.
  // oxlint-disable-next-line unicorn/no-array-sort
  const actual = Object.keys(value).sort();
  // oxlint-disable-next-line unicorn/no-array-sort
  const wanted = [...expected].sort();
  if (actual.length !== wanted.length || actual.some((key, index) => key !== wanted[index])) {
    throw new TypeError(`${at} has keys [${actual.join(", ")}], expected [${wanted.join(", ")}]`);
  }
}

/**
 * One finite number. JSON carries NaN as null and a string where a number belongs, and both
 * compare false in every direction rather than failing, so the check happens here, once.
 */
export function finite(value: unknown, at: string): number {
  if (typeof value !== "number" || !Number.isFinite(value)) {
    throw new TypeError(`${at} is not a finite number: ${String(value)}`);
  }
  return value;
}

/**
 * One number above zero. A sample rate or a frequency is divided by, and a zero there does not
 * fail: it produces an Infinity, a NaN buffer or a header claiming 0 Hz.
 */
export function positive(value: unknown, at: string): number {
  const number = finite(value, at);
  if (number <= 0) throw new RangeError(`${at} is not a positive number: ${number}`);
  return number;
}

/** A finite number in `[min, max]`. The check every continuous durable field shares. */
export function within(value: unknown, min: number, max: number, at: string): number {
  const number = finite(value, at);
  if (number < min || number > max)
    throw new RangeError(`${at} is outside ${min}…${max}: ${number}`);
  return number;
}

/** A whole number in `[min, max]`. The check every counted durable field shares. */
export function whole(value: unknown, min: number, max: number, at: string): number {
  const number = within(value, min, max, at);
  if (!Number.isInteger(number)) throw new RangeError(`${at} is not whole: ${number}`);
  return number;
}

/** The guard every durable on/off field goes through, such as an effect instance's bypass. */
export function flag(value: unknown, at: string): boolean {
  if (typeof value !== "boolean") throw new TypeError(`${at} is not a boolean`);
  return value;
}

/** The guard every durable field that is one of a fixed set of words goes through. */
export function oneOf<T extends string>(value: unknown, words: readonly T[], at: string): T {
  const found = words.find((word) => word === value);
  if (found === undefined) {
    throw new TypeError(`${at} is ${String(value)}, expected one of ${words.join(", ")}`);
  }
  return found;
}

/** The guard every durable id, label and name goes through, wherever it arrived from. */
export function assertDurableText(value: unknown, at: string): asserts value is string {
  if (typeof value !== "string" || value.length === 0) {
    throw new TypeError(`${at} is not a non-empty string`);
  }
  if (value.length > DURABLE_TEXT_MAX) {
    throw new RangeError(`${at} is longer than ${DURABLE_TEXT_MAX} characters`);
  }
}
