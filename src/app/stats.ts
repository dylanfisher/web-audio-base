/**
 * @role The one counter nobody in this app owns: the browser's heap, read through the narrow shape
 *   the one browser that exposes it gives.
 */

/**
 * `performance.memory` is a non-standard Chromium extension, absent everywhere else, so the
 * narrow shape read here is declared beside its one read rather than as a global.
 */
type HeapMemory = { memory?: { usedJSHeapSize: number } };

/** What a megabyte is, for the counters said in them. */
export const BYTES_PER_MB = 1024 * 1024;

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
