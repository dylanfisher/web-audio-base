/**
 * @role How far an offline render has got, measured against two clocks: seconds of audio and
 *   seconds of wall time. Declared in lib so the render host can fill it in and any reader can
 *   consume it without importing the tier that renders.
 */

/** Seconds of audio rendered so far, seconds asked for, and wall-clock seconds spent. */
export type RenderProgress = {
  renderedSecs: number;
  totalSecs: number;
  wallSecs: number;
};

/**
 * How fast this machine is rendering: seconds of audio per second of wall clock. Null until both
 * clocks have moved, because a rate over no wall time is a division by zero and no figure is the
 * honest answer to that.
 */
export function renderRate(progress: RenderProgress): number | null {
  const { renderedSecs, wallSecs } = progress;
  if (renderedSecs <= 0 || wallSecs <= 0 || !Number.isFinite(renderedSecs / wallSecs)) return null;
  return renderedSecs / wallSecs;
}
