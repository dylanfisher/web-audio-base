/**
 * @role The event union: every state change and audio milestone, stamped with a gapless `seq` and
 *   the clock. The log is the record of what the instrument did (0007).
 * @instead What may be asked of the instrument → src/app/commands.ts. Stamping and delivery →
 *   src/app/bus.ts.
 */
import type { StopReason } from "@/audio/sourceReport";
import type { SourceId } from "@/state/store";

export type EventBody =
  // A source arriving and leaving are the two facts every other source event depends on.
  // Removal says nothing about what it held: the log already carried all of it.
  | { t: "source.added"; source: SourceId; name: string }
  | { t: "source.removed"; source: SourceId }
  // From the slot it held to the slot it landed on.
  | { t: "source.reordered"; source: SourceId; from: number; to: number }
  | { t: "source.activated"; source: SourceId }
  // Loading is where a source becomes real: a generated one has a length nobody stated and a
  // decode can fail, so the log carries what was made rather than what was asked for.
  | { t: "source.loaded"; source: SourceId; duration: number }
  // Stamped with the audio thread's own time for the plan, never the main thread's (0006).
  | { t: "source.started"; source: SourceId; offset: number }
  // "ended" is the buffer running out, "command" a stop, a load or a remove, "paused" a stop that
  // kept the playhead. A restart reports none of them.
  | { t: "source.stopped"; source: SourceId; reason: StopReason }
  // Said as the state the source is now in, never as the press that changed it.
  | { t: "source.mute.changed"; source: SourceId; muted: boolean }
  | { t: "source.renamed"; source: SourceId; name: string }
  | { t: "session.rewound" }
  // A scheduling deadline missed. Never swallowed, always on the log.
  | { t: "xrun"; detail: string }
  | { t: "error"; detail: string };

export type Event = {
  /** Monotonic and gapless: a hole means the ring dropped something. */
  seq: number;
  /** Clock time when it happened (ctx.currentTime once audio exists), not when it was reported. */
  at: number;
  /** performance.now(), for lining an event up with main-thread work. */
  wall: number;
} & EventBody;
