/**
 * @role The shape of what one source's graph tells the tier above: that it started and that it
 *   stopped, and why.
 * @instead The voice that fills it → src/audio/source.ts. Turning a report into an event → the
 *   engine in src/app.
 */

/**
 * Why a transport stopped. "ended" is the buffer running out on its own, "command" a stop (which
 * a load and a dispose also are), and "paused" a stop that remembers where it was.
 */
export type StopReason = "ended" | "command" | "paused";

/**
 * What the graph tells the tier above. `at` is audio time, from the thread that knows it, and is
 * graph-input time: the master bus delays the audible output by a fixed few hundred frames.
 *
 * Every `started` is followed by exactly one `stopped` before the transport is next silent, and a
 * restart (a play over a playing source, a seek while playing) reports no stop at all: the source
 * never went quiet, so nothing stopped, and the new plan's `started` follows (0006).
 */
export type SourceReport = {
  started(at: number, offset: number): void;
  /**
   * `held` is where the playhead came to rest, in buffer seconds, for a pause: the position the
   * next play resumes from. Null for every other reason. `at` is the audio time the buffer ran out,
   * for an `ended`; null for a stop a command made, which happens when the command runs.
   */
  stopped(reason: StopReason, held: number | null, at: number | null): void;
};
