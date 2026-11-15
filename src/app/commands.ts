/**
 * @role The command union and its envelope: the only way anything changes, JSON-serializable by
 *   construction, so a file of commands is a test, a macro and a repro (0007).
 * @instead When a command runs → the envelope's `at`, drained by src/app/queue.ts. Whether one
 *   enters history → src/app/wire.ts. What one does → src/app/execute.ts.
 */
import type { SourceRef } from "@/lib/source";
import type { SourceId } from "@/state/store";

// No `when`, `delay` or `time` field ever appears in a command: scheduling belongs to the
// envelope.
/** The commands that change the session, and so enter history. */
export type DurableEditCommand =
  // A source's id is opaque and given, never derived and never an index, which is what lets a
  // JSONL file add a source and then address it by the id it wrote (0008). The name is drawn at
  // the call site and stored with the source, the way the id is.
  | { t: "source.add"; source: SourceId; name: string }
  | { t: "source.remove"; source: SourceId }
  // One source moved to the slot it lands on, clamped into the list. A place, not a neighbor:
  // the order it writes is `sourceList`'s own, so nothing durable is added for it.
  | { t: "source.reorder"; source: SourceId; index: number }
  | { t: "source.activate"; source: SourceId }
  // What the source plays: a blob already in storage, or a generated tone (src/lib/source.ts).
  | { t: "source.load"; source: SourceId; ref: SourceRef }
  // Whether the source is heard, said as the state to be in rather than as a toggle: a press and
  // a replayed line say the same thing, and land in the same place.
  | { t: "source.mute"; source: SourceId; muted: boolean }
  | { t: "source.rename"; source: SourceId; name: string };

export type Command =
  | DurableEditCommand
  // Transport, not durable shape: a playhead is where a source is reading, so it enters neither
  // history nor the session. No start is reported here: the graph reports it when sound begins.
  | { t: "source.play"; source: SourceId }
  // Pauses a planned source and plays an idle one: pressed twice, it leaves the source where it
  // found it. Rewinding is `source.stop`.
  | { t: "source.play.toggle"; source: SourceId }
  | { t: "source.pause"; source: SourceId }
  | { t: "source.stop"; source: SourceId }
  // `position` is seconds into the buffer, clamped by the graph to what is loaded.
  | { t: "source.seek"; source: SourceId; position: number }
  // The elapsed run `probe().at` reads, back to nought. The audio clock cannot be rewound and
  // nothing in the session moves: this moves where the run is measured from.
  | { t: "session.rewind" }
  // A hand let go. It closes whatever the gesture it ends had open; sent with nothing open it
  // changes nothing, so a replayed file never has to know what was held.
  | { t: "gesture.end" };

/**
 * When a command runs is the queue's business, not the command's. `at` is seconds on the clock;
 * absent means now. A bare command is an envelope with no `at`.
 */
export type Envelope = { at?: number; cmd: Command };
