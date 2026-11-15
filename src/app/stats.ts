/**
 * @role The counters `stats()` answers with, and the one of them nobody in this app owns: the
 *   browser's heap.
 * @instead Who fills the others in → src/app/facade.ts, which reads each from its one owner.
 */

/**
 * Whether the instrument is keeping up, as numbers. Each is read from the single owner that
 * already has it (the bus, the queue, the pending loads, the context), so nothing here is a second
 * tally. A counter that can go unanswered is `number | null`, never a 0 that reads as measured
 * (0007).
 */
export type Stats = {
  /** The clock every envelope is scheduled against. */
  at: number;
  /** Events ever stamped, and how many of them the ring no longer holds. */
  events: number;
  dropped: number;
  /** Envelopes waiting for a pump. */
  queued: number;
  /** Blob loads still reading or decoding. */
  decoding: number;
  /** The audio clock's state, or "none" for an instrument running with no graph. */
  context: AudioContextState | "none";
  /** The audio thread's average load, 0 to 1, or null when nothing can say. */
  audioLoad: number | null;
  /** The JS heap in megabytes, or null in a browser that does not expose it. */
  heapMb: number | null;
  /**
   * What the decoded buffers weigh, in megabytes. Never null: an instrument with no audio host
   * holds no buffers, so its zero is a fact.
   */
  bufferMb: number;
};

/**
 * `performance.memory` is a non-standard Chromium extension, absent everywhere else, so the
 * narrow shape read here is declared beside its one read rather than as a global.
 */
type HeapMemory = { memory?: { usedJSHeapSize: number } };

/** What a megabyte is, for the counters said in them. */
export const BYTES_PER_MB = 1024 * 1024;

/**
 * How often the heap is asked for. `performance.memory` builds a fresh object per access, so a
 * per-frame read would allocate sixty times a second and grow the number it reports. Chromium
 * quantizes the value anyway. Timed on wall time, not the clock: the audio clock stands still
 * while the context is suspended, which is when a debugger is looking.
 */
export const HEAP_READ_INTERVAL_MS = 500;

/**
 * The heap in megabytes, or null in a browser that does not expose it: a counter nobody measured
 * must not read as a measured zero.
 */
export function heapMb(): number | null {
  // The one place a non-standard getter is narrowed; there is no guard for a shape the platform
  // does not declare.
  // oxlint-disable-next-line no-unsafe-type-assertion
  const heap = (performance as Performance & HeapMemory).memory?.usedJSHeapSize;
  return heap === undefined ? null : heap / BYTES_PER_MB;
}
