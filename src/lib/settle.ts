/**
 * @role How long a rack has to run before its output stops depending on what it was fed earlier:
 *   the bound on an export's warm-up, as pure maths over seconds. How long one effect remembers
 *   is that effect's own `settle`; this only combines them.
 */

/**
 * The floor no settle goes under. One-poles and biquads have time constants of milliseconds, so
 * rather than each declaring a number that rounds to nothing, they declare nothing and get this.
 * It is a margin, not an estimate: a second is far past the longest of them.
 */
export const SETTLE_FLOOR_SECS = 1;

/**
 * The settle a whole rack needs: the longest memory in it, never under the floor. Max and not
 * sum, because the stages run at once: an eight-second tail beside a four-second one is settled
 * after eight seconds, not twelve.
 *
 * One `Infinity` carries: an effect that never decays (feedback at unity or above) holds its whole
 * history, so a rack holding one needs the whole warm-up, whatever else is in it.
 */
export function rackSettleSecs(memories: Iterable<number>): number {
  let longest = SETTLE_FLOOR_SECS;
  for (const memory of memories) {
    if (!Number.isFinite(memory)) return Number.POSITIVE_INFINITY;
    if (memory > longest) longest = memory;
  }
  return longest;
}
