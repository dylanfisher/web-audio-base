/**
 * @role The layout guard for split-channel samples: at least one channel, every channel the same
 *   length, and a rate to read them at. Every reader past channel 0 keeps it, because a short
 *   channel would otherwise read as zeros.
 */
import { positive } from "./guards";

/** Refuse a malformed channel set loudly; `who` names the caller in the error. */
export function assertChannels(channels: readonly Float32Array[], who: string): number {
  const first = channels[0];
  if (first === undefined) throw new RangeError(`${who} needs at least one channel`);
  const frames = first.length;
  for (const data of channels) {
    if (data.length !== frames) {
      throw new RangeError(`${who}: channels differ in length — ${frames} vs ${data.length}`);
    }
  }
  return frames;
}

/** Channels that agree and a positive rate to read them at: what a measurable buffer is. */
export function assertBuffer(
  channels: readonly Float32Array[],
  sampleRate: number,
  who: string,
): number {
  const frames = assertChannels(channels, who);
  positive(sampleRate, `${who} sample rate`);
  return frames;
}
