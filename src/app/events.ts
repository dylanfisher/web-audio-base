/**
 * @role The event union: every state change and audio milestone, stamped with a gapless `seq` and
 *   the clock. The log is the record of what the instrument did (0007).
 * @instead What may be asked of the instrument → src/app/commands.ts. Stamping and delivery →
 *   src/app/bus.ts.
 */
import type { EffectInstanceId } from "@/audio/effects/contract";
import type { EffectId } from "@/audio/effects/registry";
import type { ParamId } from "@/audio/params";
import type { StopReason } from "@/audio/sourceReport";
import type { AutomationPoint, LaneBounds } from "@/lib/automation";
import type { RackId, SourceId } from "@/state/store";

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
  // `instance` is absent for a source's own parameter; the value is the one applied, clamped.
  | {
      t: "param.changed";
      source: RackId;
      instance?: EffectInstanceId;
      param: ParamId;
      value: number;
    }
  // The lane as it was held, normalized: empty for one cleared.
  | {
      t: "automation.changed";
      source: RackId;
      instance?: EffectInstanceId;
      param: ParamId;
      points: AutomationPoint[];
    }
  // The window as it was held, ordered and clamped, or null for none. Its own event because it is
  // written apart from the lane.
  | {
      t: "automation.bounds.changed";
      source: RackId;
      instance?: EffectInstanceId;
      param: ParamId;
      bounds: LaneBounds | null;
    }
  // Every rack event names the instance that moved and what it is an instance of, because two
  // instances can be the same effect (0003).
  | {
      t: "effect.added";
      source: RackId;
      instance: EffectInstanceId;
      effect: EffectId;
      index: number;
    }
  // Named for the change, because it carries both directions.
  | {
      t: "effect.bypass.changed";
      source: RackId;
      instance: EffectInstanceId;
      effect: EffectId;
      bypassed: boolean;
    }
  // `index` is where the instance was, so a reader knows what left the signal order.
  | {
      t: "effect.removed";
      source: RackId;
      instance: EffectInstanceId;
      effect: EffectId;
      index: number;
    }
  | {
      t: "effect.reordered";
      source: RackId;
      instance: EffectInstanceId;
      effect: EffectId;
      from: number;
      to: number;
    }
  // A copy made, named by what it copied and what it became.
  | { t: "source.duplicated"; source: SourceId; to: SourceId }
  | {
      t: "effect.duplicated";
      source: RackId;
      instance: EffectInstanceId;
      to: EffectInstanceId;
      effect: EffectId;
    }
  // `index` is the slot it landed on in the rack it joined.
  | {
      t: "effect.moved";
      from: RackId;
      to: RackId;
      instance: EffectInstanceId;
      effect: EffectId;
      index: number;
    }
  | { t: "session.rewound" }
  // A checkpoint restored. What it changed is the session itself, which probe() reads.
  | { t: "history.undone" }
  | { t: "history.redone" }
  // The session reached storage, by hand or by the autosave a burst of durable edits starts.
  | { t: "session.saved"; reason: "manual" | "autosave" }
  // The stored session was hydrated through the restoration order at boot.
  | { t: "session.restored" }
  // The stored data was not this build's shape, so it was dropped and the instrument began fresh
  // (0009). `detail` is what the validator refused.
  | { t: "session.discarded"; detail: string }
  // A staged archive replaced the session, in storage and in the graph (0012).
  | { t: "session.imported" }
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
