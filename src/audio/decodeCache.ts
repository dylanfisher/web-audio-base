/**
 * @role The one decode cache keyed by blob id: unchanged bytes are decoded exactly once, at most
 *   one decode at a time, with a bounded number of results held.
 * @instead What a decoded buffer then becomes (a voice, peaks) → the audio host that owns the
 *   context that decodes, the one place this is constructed. This file holds no context and no
 *   source: it is the memo, never a second engine.
 */
import { undecodableMp4Reason } from "@/lib/mp4";
import type { BlobId } from "@/lib/source";

/**
 * How many decoded results are held at once. Decoded audio is large (a minute of stereo is tens
 * of megabytes), so the cache is bounded by count and evicts least-recently-used, which keeps the
 * sources a person is working with resident and lets the tail go.
 */
const DECODE_CACHE_LIMIT = 8;

export type DecodeCache<T> = {
  /**
   * The decoded result for these bytes. `bytes` is only called on a miss, so a hit costs neither
   * a read nor a copy, and concurrent callers for one id share the single decode in flight.
   */
  get(id: BlobId, bytes: () => Promise<ArrayBuffer>): Promise<T>;
  /**
   * What the held results weigh, by the caller's own `size`. A running total kept on set and
   * evict, so a per-frame stats read neither allocates nor walks the map.
   */
  bytesHeld(): number;
};

/**
 * One decode, with every way it can fail named. This is the only place that knows which id was
 * being decoded and how many bytes it was, and the browser's own refusal carries neither: an .m4a
 * holding Apple Lossless stops at the decoder, because Chromium ships no ALAC decoder on any
 * path, and what it throws is a bare `EncodingError`. So a failure reads the bytes a second time
 * and asks what codec they hold (src/lib/mp4.ts); the second read only happens once the decode
 * has already failed. A decode that answers with nothing rather than throwing is the same failure
 * quieter, and is refused the same way. The original always travels, as the message and as the
 * `cause`.
 */
async function decodeNamed<T>(
  id: BlobId,
  bytes: () => Promise<ArrayBuffer>,
  decode: (bytes: ArrayBuffer) => Promise<T>,
): Promise<T> {
  const raw = await bytes();
  // Measured before the decode: `decodeAudioData` detaches the buffer it is handed, so a length
  // read on the way out of a failure is zero, and so is a codec read, which is why the reason
  // below comes off a fresh read rather than these bytes.
  const sent = raw.byteLength;
  let value: T;
  try {
    value = await decode(raw);
  } catch (error) {
    const head = `could not decode ${id} (${sent} bytes): ${String(error)}`;
    throw new Error(`${head}${await reasonFor(bytes)}`, { cause: error });
  }
  if (value === undefined || value === null) {
    throw new Error(`decoding ${id} produced nothing (${sent} bytes)`);
  }
  return value;
}

/**
 * What the bytes say about the refusal, as a clause to append, or nothing. A second read that
 * fails adds nothing rather than replacing the refusal the caller is already owed: this runs
 * inside a `catch` whose error is the answer.
 */
async function reasonFor(bytes: () => Promise<ArrayBuffer>): Promise<string> {
  let reason: string | null;
  try {
    reason = undecodableMp4Reason(await bytes());
  } catch {
    return "";
  }
  return reason === null ? "" : ` — ${reason}`;
}

/**
 * `decode` is injected rather than a context call because this file must not own an audio host.
 * `size` is injected for the same reason: the cache is generic over `T` and cannot know what one
 * weighs.
 *
 * Decodes run one after another behind one tail rather than as they arrive: a browser handed a
 * dozen simultaneous decodes of multi-megabyte sources spends its memory on all of them at once.
 */
export function createDecodeCache<T>(
  decode: (bytes: ArrayBuffer) => Promise<T>,
  size: (value: T) => number,
  limit: number = DECODE_CACHE_LIMIT,
): DecodeCache<T> {
  if (!Number.isInteger(limit) || limit <= 0) {
    throw new RangeError(`decode cache limit must be a positive integer: ${limit}`);
  }
  // Insertion order is recency order: a hit deletes and re-sets, so the first key is the oldest.
  // Each entry carries what `size` said when it was held, so no value is measured twice.
  const held = new Map<BlobId, { value: T; bytes: number }>();
  const inFlight = new Map<BlobId, Promise<T>>();
  let tail: Promise<unknown> = Promise.resolve();
  let total = 0;

  return {
    get: (id, bytes) => {
      const hit = held.get(id);
      if (hit !== undefined) {
        held.delete(id);
        held.set(id, hit);
        return Promise.resolve(hit.value);
      }
      const pending = inFlight.get(id);
      if (pending !== undefined) return pending;
      const decoded = tail.then(async () => {
        const value = await decodeNamed(id, bytes, decode);
        const weight = size(value);
        held.set(id, { value, bytes: weight });
        total += weight;
        for (const [oldest, entry] of held) {
          if (held.size <= limit) break;
          total -= entry.bytes;
          held.delete(oldest);
        }
        return value;
      });
      inFlight.set(id, decoded);
      // A failed decode is not held: the next caller retries rather than inheriting the refusal,
      // and the rejection reaches whoever asked. The tail survives it either way.
      tail = decoded.catch(() => {});
      return decoded.finally(() => {
        if (inFlight.get(id) === decoded) inFlight.delete(id);
      });
    },
    bytesHeld: () => total,
  };
}
