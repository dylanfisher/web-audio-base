/**
 * @role Level readings over a window of samples (peak, RMS, crest) and the min/max-per-column
 *   envelope a waveform is drawn from.
 * @instead Measuring a whole render for a test → src/lib/fingerprint.ts. This answers "how loud"
 *   and "what did it look like", never "was it right".
 */
import { assertChannels } from "./channels";

/**
 * The loudest |sample| in `samples`, or 0 for an empty read: the one number a meter shows.
 * Indexed rather than iterated, because a typed-array iterator allocates on the unoptimized path
 * and this runs once per meter per frame.
 */
export function peakMagnitude(samples: Float32Array): number {
  let loudest = 0;
  for (let i = 0; i < samples.length; i++) {
    const magnitude = Math.abs(samples[i] ?? 0);
    if (magnitude > loudest) loudest = magnitude;
  }
  return loudest;
}

/**
 * The root of the mean square of `samples`, or 0 for an empty read. A peak is one sample and
 * jumps on every transient; this is the whole window and moves as the sound does. Scanned the
 * same way as `peakMagnitude`, for the same reason.
 */
export function rmsMagnitude(samples: Float32Array): number {
  if (samples.length === 0) return 0;
  let power = 0;
  for (let i = 0; i < samples.length; i++) {
    const sample = samples[i] ?? 0;
    power += sample * sample;
  }
  return Math.sqrt(power / samples.length);
}

/**
 * How far the loudest sample stands above the window's RMS. Reverb, delay and saturation fill
 * the gaps between transients, so the peak stops standing out and this falls.
 *
 * A window with nothing in it answers 0 rather than a ratio of two zeroes. No window with sound
 * in it can produce 0: the least a real crest can be is 1, where every sample is as loud as the
 * loudest.
 *
 * Pass `loudest` and `rms` when the caller already holds them for this window, so the window is
 * not scanned a second time for the same two numbers.
 */
export function crestFactor(
  samples: Float32Array,
  loudest = peakMagnitude(samples),
  rms = rmsMagnitude(samples),
): number {
  if (loudest <= 0) return 0;
  return rms > 0 ? loudest / rms : 0;
}

export type Peaks = {
  /** Lowest and highest sample in each column, across every channel. Same length as columns. */
  min: Float32Array<ArrayBuffer>;
  max: Float32Array<ArrayBuffer>;
};

/**
 * Min/max per column, over every channel at once: a mono summary, because a waveform drawn
 * from the louder of the two channels is what a person is looking for.
 *
 * Columns whose span is empty (more columns than frames) keep a flat 0/0 pair rather than
 * borrowing a neighbor's, so an over-wide draw looks sparse instead of smooth.
 */
export function peaks(channels: readonly Float32Array[], columns: number): Peaks {
  if (!Number.isInteger(columns) || columns <= 0) {
    throw new RangeError(`columns must be a positive integer: ${columns}`);
  }
  const frames = assertChannels(channels, "peaks");
  const min = new Float32Array(columns);
  const max = new Float32Array(columns);

  for (let column = 0; column < columns; column++) {
    const from = Math.floor((column * frames) / columns);
    const to = Math.floor(((column + 1) * frames) / columns);
    let low = 0;
    let high = 0;
    for (const data of channels) {
      for (let i = from; i < to; i++) {
        const x = data[i] ?? 0;
        if (x < low) low = x;
        if (x > high) high = x;
      }
    }
    min[column] = low;
    max[column] = high;
  }
  return { min, max };
}
