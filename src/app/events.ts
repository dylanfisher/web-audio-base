/**
 * @role The event union: every state change and audio milestone, stamped with a gapless `seq` and
 *   the clock. The log is the record of what the instrument did (0007).
 * @instead What may be asked of the instrument → src/app/commands.ts. Stamping and delivery →
 *   src/app/bus.ts.
 */

export type EventBody =
  // A scheduling deadline missed. Never swallowed, always on the log.
  { t: "xrun"; detail: string } | { t: "error"; detail: string };

export type Event = {
  /** Monotonic and gapless: a hole means the ring dropped something. */
  seq: number;
  /** Clock time when it happened (ctx.currentTime once audio exists), not when it was reported. */
  at: number;
  /** performance.now(), for lining an event up with main-thread work. */
  wall: number;
} & EventBody;
