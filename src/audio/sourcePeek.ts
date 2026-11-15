/**
 * @role The shape of one source's per-frame read, and minting the one scratch object a reader
 *   reads it through. Its own file because the voice that fills it, the host that owns the
 *   scratch and the surfaces that paint from it all share it.
 * @instead The transport that fills one → src/audio/source.ts.
 */
import type { EffectInstanceId } from "./effects/contract";

/**
 * The per-frame read, written in place so a 60fps caller allocates nothing. Never React state:
 * one frame loop reads it through a ref.
 */
export type SourcePeek = {
  /** Where the playhead is, in buffer seconds; where it is held, for a paused source. */
  position: number;
  /** The post-fader level, the loudest |sample| in the meter window. */
  meter: number;
  /**
   * How far into its own cycle each held lane is, in seconds, keyed by `paramKey`. A halted
   * source reports the phase it is frozen at, which is where the next play resumes it (0005).
   * Refilled, never cleared.
   */
  automation: Map<string, number>;
  /** What each metering effect instance reads, keyed by instance id. Refilled, never cleared. */
  meters: Map<EffectInstanceId, number>;
};

/** A fresh scratch object: one per source, ever, refilled in place on every read after that. */
export const emptySourcePeek = (): SourcePeek => ({
  position: 0,
  meter: 0,
  automation: new Map(),
  meters: new Map(),
});

/**
 * Zero a read's two numbers in place, for a reader with no voice to fill them: an instrument with
 * no audio. The maps stay as they are, so a read is still refilled and never emptied: nothing
 * without a voice ever writes them, and emptying a map allocates.
 */
export function clearSourcePeek(out: SourcePeek): void {
  out.position = 0;
  out.meter = 0;
}
