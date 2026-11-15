/**
 * @role The transport's scheduling constants: a leaf with no imports, so a plain Node script
 *   (type-stripping, no bundler) reads the same numbers the graph schedules with instead of
 *   restating them.
 * @instead A constant that needs a context or a buffer belongs beside the code that has one.
 */

/**
 * How far past the clock a source arms its automation lanes. Every cycle of a lane that begins
 * inside this window is scheduled at once. It is a window rather than the single next cycle so
 * that every arming has a whole one of slack: see the re-arm cadence below, which both the live
 * tick and the offline pump keep to.
 */
export const AUTOMATION_HORIZON_SECS = 8;

/**
 * How often a playing source arms the next stretch of its lanes. Half the horizon, so every tick
 * has a whole horizon of slack: a lane is scheduled seconds before it is heard, and a missed tick
 * costs nothing. A lane cycles on its own length, so no playback boundary could serve as this
 * tick.
 */
export const AUTOMATION_REARM_SECS = AUTOMATION_HORIZON_SECS / 2;

/**
 * The most cycles one arming may schedule. The horizon divided by a very short lane is a lot of
 * AudioParam events for a gesture nobody can hear repeat that fast; this is the ceiling on it.
 */
export const MAX_AUTOMATION_CYCLES = 64;
