/**
 * @role The command union and its envelope: the only way anything changes, JSON-serializable by
 *   construction, so a file of commands is a test, a macro and a repro (0007).
 * @instead When a command runs → the envelope's `at`, drained by src/app/queue.ts. Whether one
 *   enters history → src/app/wire.ts.
 */

/**
 * The commands that change the session, and so enter history. The skeleton holds none; each one
 * a step adds is classed in src/app/wire.ts, which the compiler holds to this union.
 */
export type DurableEditCommand = never;

// No `when`, `delay` or `time` field ever appears in a command: scheduling belongs to the
// envelope.
export type Command =
  // A hand let go. It closes whatever the gesture it ends had open; sent with nothing open it
  // changes nothing, so a replayed file never has to know what was held.
  { t: "gesture.end" };

/**
 * When a command runs is the queue's business, not the command's. `at` is seconds on the clock;
 * absent means now. A bare command is an envelope with no `at`.
 */
export type Envelope = { at?: number; cmd: Command };
