/**
 * @role The command union and its envelope: the only way anything changes, JSON-serializable by
 *   construction, so a file of commands is a test, a macro and a repro (0007).
 * @instead When a command runs → the envelope's `at`, drained by src/app/queue.ts. Whether one
 *   enters history → src/app/wire.ts. What one does → src/app/execute.ts.
 */
import type { EffectInstanceId } from "@/audio/effects/contract";
import type { EffectId } from "@/audio/effects/registry";
import type { ParamId } from "@/audio/params";
import type { AutomationPoint, LaneBounds } from "@/lib/automation";
import type { SourceRef } from "@/lib/source";
import type { RackId, SourceId } from "@/state/store";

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
  // What the source plays: a blob already in storage, or a generated tone (src/lib/source.ts). A
  // blob lands once it is read and decoded, and not at all when a later load, a remove or a
  // restore overtakes it (0011).
  | { t: "source.load"; source: SourceId; ref: SourceRef }
  // Whether the source is heard, said as the state to be in rather than as a toggle: a press and
  // a replayed line say the same thing, and land in the same place.
  | { t: "source.mute"; source: SourceId; muted: boolean }
  | { t: "source.rename"; source: SourceId; name: string }
  // A value lookup is (instance, param): `instance` is absent for a source's own parameter and
  // names the rack entry for an effect's, because a rack may hold two trims (0003). `source` is a
  // rack address, null for the master, which holds no parameter of its own, so a null address
  // with no instance is refused on the log.
  | { t: "param.set"; source: RackId; instance?: EffectInstanceId; param: ParamId; value: number }
  // A whole lane at once, gesture-relative, normalized on arrival; empty clears it (0005).
  | {
      t: "automation.set";
      source: RackId;
      instance?: EffectInstanceId;
      param: ParamId;
      points: AutomationPoint[];
    }
  // The length the lane repeats on, rewritten after the fact: the shape is kept and every
  // point's time is scaled onto this span, so a lane is sped up without being performed again.
  // One command per drag, never one per pointer move.
  | {
      t: "automation.span";
      source: RackId;
      instance?: EffectInstanceId;
      param: ParamId;
      span: number;
    }
  // The floor and ceiling the lane is played inside, or null for its parameter's whole range.
  // Beside the lane rather than in it, and gone with it.
  | {
      t: "automation.bounds";
      source: RackId;
      instance?: EffectInstanceId;
      param: ParamId;
      bounds: LaneBounds | null;
    }
  // Adding names the instance id it creates, so a file can add two trims and then address each
  // by the id it wrote (0003, 0008).
  | { t: "effect.add"; source: RackId; id: EffectInstanceId; effect: EffectId }
  // The other rack operations name an instance, never an index: an index is a fact about the
  // rack when the command was written, and an id keeps meaning the same thing.
  | { t: "effect.bypass"; source: RackId; instance: EffectInstanceId; bypassed: boolean }
  | { t: "effect.remove"; source: RackId; instance: EffectInstanceId }
  // `index` is the slot it lands on, clamped into the rack the way a value is clamped.
  | { t: "effect.reorder"; source: RackId; instance: EffectInstanceId; index: number }
  // One source again, under the id and name given and landing at `index`: everything durable it
  // holds, replayed through the restoration order as one entry. The copy plays nothing (0010).
  | { t: "source.duplicate"; source: SourceId; to: SourceId; index: number; name: string }
  // One instance again, under `id`, right after the one it copies, holding all it holds (0003).
  | { t: "effect.duplicate"; source: RackId; instance: EffectInstanceId; id: EffectInstanceId }
  // One instance carried whole, id and all, out of one rack and into another at `index`: a
  // removal and an arrival as one entry. Inside one rack it is `effect.reorder`, and refused.
  | { t: "effect.move"; from: RackId; to: RackId; instance: EffectInstanceId; index: number }
  // The whole session replaced by a staged archive's, in storage and in the graph at once. It
  // re-roots history rather than entering it, so it stands alone (0012).
  | { t: "session.import"; archive: SessionArchiveHandle };

/**
 * The durable commands a `history.group` may hold. The duplicates and the move are each a group
 * under another name, and an import re-roots history: they are durable but stand alone
 * (src/app/wire.ts), because a group inside a group is not one entry.
 */
export type GroupedEditCommand = Exclude<
  DurableEditCommand,
  { t: "session.import" | "source.duplicate" | "effect.duplicate" | "effect.move" }
>;

/**
 * An archive `ingestSession` has parsed, validated and staged, named by an id alone: a command is
 * JSON, so the bytes stay in the facade and only the name travels (0012).
 */
export type SessionArchiveHandle = { archiveId: string };

export type Command =
  | DurableEditCommand
  // One history entry for an ordered list of durable edits, run in order and rolled back whole
  // when one of them fails, with none of their events published (0010).
  | { t: "history.group"; commands: GroupedEditCommand[] }
  // A whole checkpoint back or forward, restored through the graph rather than reversed command
  // by command; a source that was playing keeps playing (0010).
  | { t: "history.undo" }
  | { t: "history.redo" }
  // The session written to storage now, rather than when the autosave next fires. Not durable:
  // saving changes nothing a session holds (0011).
  | { t: "session.save" }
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
  // Every rack given fresh nodes, so the tails they were still ringing with are gone. Nothing
  // durable moves and no playhead: there is no parameter that means "forget what you hold".
  | { t: "session.silence" }
  // A hand let go. It closes whatever the gesture it ends had open (a rebuild a plugin owes,
  // 0003, and the history entry a drag was moving, 0010); sent with nothing open it changes
  // nothing, so a replayed file never has to know what was held.
  | { t: "gesture.end" };

/**
 * When a command runs is the queue's business, not the command's. `at` is seconds on the clock;
 * absent means now. A bare command is an envelope with no `at`.
 */
export type Envelope = { at?: number; cmd: Command };
