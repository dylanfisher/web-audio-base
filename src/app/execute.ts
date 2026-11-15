/**
 * @role What each command does. Every command arrives here, from a test, a JSONL line or a
 *   screen, and this is the only code that changes the session (0007).
 * @instead Guarding the shape of what arrived → src/app/wire.ts. Wiring the pieces together →
 *   src/app/facade.ts.
 */
import { PARAMS } from "@/audio/params";
import { finite } from "@/lib/guards";
import { clamp, snapToStep } from "@/lib/range";
import { isBlobSource } from "@/lib/source";
import { sessionSnapshot } from "@/state/session";
import {
  activateSource,
  addSource,
  patchRack,
  patchSource,
  removeSource,
  renameSource,
  reorderSource,
  sourceIdsOf,
  type RackId,
  type SourceId,
} from "@/state/store";

import { rebaseLane, setAutomation, setLaneBounds, setSpan } from "./automationEdit";
import type { Command } from "./commands";
import {
  addEffect,
  bypassEffect,
  duplicateEffect,
  moveEffect,
  patchInstance,
  removeEffect,
  reorderEffect,
  targetOf,
} from "./effects";
import { audio, refuseUnloaded } from "./refusals";
// The one dispatch reaches every subject's reducers, one import each: the count is the subjects.
// oxlint-disable-next-line import/max-dependencies
import { sourceRestorationCommands } from "./restore";
import type { Runtime } from "./runtime";
import {
  assertAloneEdit,
  assertGroupedEdit,
  isDurableEdit,
  isGroupableEdit,
  isRackAddressed,
} from "./wire";

/**
 * The source a command names, proved to be held. There is no registry of source ids, so the
 * session's own list is the only thing that can answer, and a command for a source nobody added
 * throws (0008).
 */
function assertHeld(rt: Runtime, source: SourceId): void {
  if (!sourceIdsOf(rt.store.getState().sourceList).includes(source)) {
    throw new TypeError(`unknown source: ${source}`);
  }
}

/**
 * A source arriving. The id is the caller's, and adding one the session already holds is refused
 * on the log rather than merged. The first source of an empty session becomes the active one.
 */
function createSource(cmd: Extract<Command, { t: "source.add" }>, rt: Runtime): void {
  if (sourceIdsOf(rt.store.getState().sourceList).includes(cmd.source)) {
    rt.bus.emit({ t: "error", detail: `source.add: source already exists: ${cmd.source}` });
    return;
  }
  // The graph first: a voice that will not build leaves the session and the log untouched.
  rt.engine?.addSource(cmd.source);
  addSource(rt.store, cmd.source, cmd.name);
  rt.bus.emit({ t: "source.added", source: cmd.source, name: cmd.name });
  if (rt.store.getState().activeSource === cmd.source) {
    rt.bus.emit({ t: "source.activated", source: cmd.source });
  }
}

/** A source leaving, the last one included: a session may hold none (0008). */
function dropSource(cmd: Extract<Command, { t: "source.remove" }>, rt: Runtime): void {
  const before = rt.store.getState().activeSource;
  // A decode still in flight for it lands nowhere.
  rt.beginLoad(cmd.source);
  // The voice goes first, so a source that was sounding reports its stop while it is still held.
  rt.engine?.removeSource(cmd.source);
  removeSource(rt.store, cmd.source);
  rt.bus.emit({ t: "source.removed", source: cmd.source });
  const active = rt.store.getState().activeSource;
  if (active !== null && active !== before) rt.bus.emit({ t: "source.activated", source: active });
}

/**
 * What the source plays. A generated tone is rendered on the spot. A blob is read from storage
 * only if the graph's decode cache misses, and lands once decoded, unless a later load, a remove
 * or a restore began meanwhile (0011). The load halts the source, and the session records what
 * the graph made, not what was asked for.
 */
function load(cmd: Extract<Command, { t: "source.load" }>, rt: Runtime): void | Promise<void> {
  const token = rt.beginLoad(cmd.source);
  const engine = audio(rt, cmd.t);
  if (engine === null) return;
  const ref = cmd.ref;
  if (!isBlobSource(ref)) {
    const duration = engine.load(cmd.source, ref);
    patchSource(rt.store, cmd.source, { source: ref, duration });
    rt.bus.emit({ t: "source.loaded", source: cmd.source, duration });
    return;
  }
  const repository = rt.repository;
  if (repository === null) {
    rt.bus.emit({ t: "error", detail: "no persistence: source.load cannot retrieve a blob" });
    return;
  }
  const read = async (): Promise<ArrayBuffer> => {
    const blob = await repository.blob(ref.blobId);
    if (blob === null) throw new Error(`missing blob: ${ref.blobId}`);
    return blob.arrayBuffer();
  };
  const current = (): boolean => rt.isCurrentLoad(cmd.source, token);
  return rt.loading(
    (async () => {
      let duration: number | null;
      try {
        duration = await engine.loadBlob(cmd.source, ref.blobId, read, current);
      } catch (error) {
        // A failure nobody is waiting for any more is not one to report.
        if (!current()) return;
        throw error;
      }
      if (duration === null) return;
      patchSource(rt.store, cmd.source, { source: { blobId: ref.blobId }, duration });
      rt.bus.emit({ t: "source.loaded", source: cmd.source, duration });
    })(),
  );
}

/**
 * One source again: added under the id and name given, moved to `index`, then built through the
 * one restoration order, all as one entry. The copy plays nothing, and its rack keeps the
 * original's instance ids, which are unique inside one rack only (0003, 0010).
 */
function duplicateSource(
  cmd: Extract<Command, { t: "source.duplicate" }>,
  rt: Runtime,
): Promise<void> | undefined {
  const state = rt.store.getState();
  // Refused here rather than by the `source.add` inside the group, which would report the clash
  // while the stages behind it rewrote the source already under that id.
  if (sourceIdsOf(state.sourceList).includes(cmd.to)) {
    rt.bus.emit({ t: "error", detail: `source.duplicate: source already exists: ${cmd.to}` });
    return undefined;
  }
  const stored = sessionSnapshot(state).sources[cmd.source];
  if (stored === undefined) throw new Error(`source ${cmd.source} left the snapshot`);
  return (async () => {
    await rt.historyGroup([
      { t: "source.add", source: cmd.to, name: cmd.name },
      // Straight after the add, which appends.
      { t: "source.reorder", source: cmd.to, index: cmd.index },
      ...sourceRestorationCommands(cmd.to, stored),
    ]);
    rt.bus.emit({ t: "source.duplicated", source: cmd.source, to: cmd.to });
  })();
}

function play(cmd: Extract<Command, { t: "source.play" }>, rt: Runtime): void {
  const engine = audio(rt, cmd.t);
  if (engine === null) return;
  if (refuseUnloaded(rt, cmd.source)) return;
  engine.play(cmd.source);
}

function togglePlay(cmd: Extract<Command, { t: "source.play.toggle" }>, rt: Runtime): void {
  const engine = audio(rt, cmd.t);
  if (engine === null) return;
  // Pauses rather than stops: a gesture pressed twice has to leave the source where it was.
  if (engine.planned(cmd.source)) {
    engine.pause(cmd.source);
    return;
  }
  if (refuseUnloaded(rt, cmd.source)) return;
  engine.play(cmd.source);
}

/**
 * The playhead moved by hand. The same gesture stopped and playing: a stopped source records
 * where its next play begins, and a playing one restarts from there with no stop between (0006).
 */
function seek(cmd: Extract<Command, { t: "source.seek" }>, rt: Runtime): void {
  finite(cmd.position, "source.seek position");
  const engine = audio(rt, cmd.t);
  if (engine === null) return;
  if (refuseUnloaded(rt, cmd.source)) return;
  engine.seek(cmd.source, cmd.position);
}

/**
 * One value moved. Out of range clamps rather than refuses, the way a plugin host treats an
 * automation value, and the event carries the value applied. The session takes it whether or
 * not a graph is attached, so a command file can set up a mix under Node.
 */
function setParam(cmd: Extract<Command, { t: "param.set" }>, rt: Runtime): void {
  const target = targetOf(cmd, rt);
  if (target === null) return;
  const spec = PARAMS[target.param];
  const value =
    spec.step === undefined
      ? clamp(cmd.value, spec.min, spec.max)
      : snapToStep(cmd.value, spec.min, spec.max, spec.step);
  if (target.instance === null) {
    const { source, owner, param } = target;
    patchSource(rt.store, source, { params: { ...owner.params, [param]: value } });
  } else {
    const { instance, param } = target;
    patchRack(
      rt.store,
      cmd.source,
      patchInstance(target.held.effects, instance, (entry) => ({
        ...entry,
        params: { ...entry.params, [param]: value },
      })),
    );
  }
  rt.engine?.setParam(cmd.source, target.instance, target.param, value);
  // A lane on this value keeps its shape and re-bases onto the value the knob was left at.
  rebaseLane(rt, cmd.source, target, value);
  rt.bus.emit({
    t: "param.changed",
    source: cmd.source,
    ...(target.instance === null ? {} : { instance: target.instance }),
    param: target.param,
    value,
  });
}

/**
 * Runs one command. A command whose work outlives the call (a restore, a group) answers with the
 * promise of it, which the facade waits on before what it records and reports.
 */
// The one dispatch table: one case per command, so splitting it would create a second.
// oxlint-disable-next-line max-lines-per-function
export function execute(cmd: Command, rt: Runtime): void | Promise<void> {
  // Commands arrive as parsed JSON from outside the type system, so these checks are the guard,
  // not a second one. Malformed input throws. The shape first, then the door: a command for a
  // source the session does not hold is malformed input too, except the one whose purpose is to
  // name a source that is not there yet.
  if (isGroupableEdit(cmd)) assertGroupedEdit(cmd);
  else if (isDurableEdit(cmd)) assertAloneEdit(cmd);
  // Null is the master's rack address, which is no source and is never in the list. A command
  // that is not a rack's names a source, so null there names nothing, which is refused on the log
  // before any question about a host is asked, so it reads the same with a graph or without.
  if ("source" in cmd && cmd.t !== "source.add") {
    const named: RackId = cmd.source;
    if (named !== null) assertHeld(rt, named);
    else if (!isRackAddressed(cmd.t)) {
      rt.bus.emit({ t: "error", detail: `${cmd.t}: the master rack is not a source` });
      return;
    }
  }

  switch (cmd.t) {
    // The graph's side of a hand letting go: a plugin that declared a `rebuild` parameter has been
    // holding this drag's moves, and pays for the last of them now (0003).
    case "gesture.end":
      rt.engine?.endGesture();
      // And history's side: the drag's entry stops moving, so the next move opens one (0010).
      rt.historyEndGesture();
      return;
    case "history.group":
      return rt.historyGroup(cmd.commands);
    case "source.duplicate":
      return duplicateSource(cmd, rt);
    case "effect.duplicate":
      return duplicateEffect(cmd, rt);
    case "effect.move":
      return moveEffect(cmd, rt);
    case "session.import":
      return rt.importArchive(cmd.archive);
    case "history.undo":
      return rt.historyUndo();
    case "history.redo":
      return rt.historyRedo();
    case "source.add":
      createSource(cmd, rt);
      return;
    case "source.remove":
      dropSource(cmd, rt);
      return;
    // Clamped rather than refused, the way a parameter is clamped into its range, and nothing
    // said when the source already holds that slot. Two sources are not in series, so the order
    // they are listed in is no fact about the graph.
    case "source.reorder": {
      const to = clamp(cmd.index, 0, rt.store.getState().sourceList.length - 1);
      const from = reorderSource(rt.store, cmd.source, to);
      if (from !== null) rt.bus.emit({ t: "source.reordered", source: cmd.source, from, to });
      return;
    }
    case "source.activate":
      if (rt.store.getState().activeSource === cmd.source) return;
      activateSource(rt.store, cmd.source);
      rt.bus.emit({ t: "source.activated", source: cmd.source });
      return;
    // No refusal for an unloaded source and no stop: a source may be muted before it is fed.
    case "source.mute":
      // Written whether or not a host is attached: the session carries it either way.
      rt.engine?.setMuted(cmd.source, cmd.muted);
      patchSource(rt.store, cmd.source, { muted: cmd.muted });
      rt.bus.emit({ t: "source.mute.changed", source: cmd.source, muted: cmd.muted });
      return;
    case "source.rename":
      renameSource(rt.store, cmd.source, cmd.name);
      rt.bus.emit({ t: "source.renamed", source: cmd.source, name: cmd.name });
      return;
    case "source.load":
      return load(cmd, rt);
    case "source.play":
      play(cmd, rt);
      return;
    case "source.play.toggle":
      togglePlay(cmd, rt);
      return;
    // Pausing a source that is not playing changes nothing, and pausing a held one leaves it
    // where it is: a pause never moves a playhead.
    case "source.pause":
      audio(rt, cmd.t)?.pause(cmd.source);
      return;
    // Silent on a stopped source by design: the graph reports a stop only for something that
    // sounded. It still forgets a held playhead, which probe() shows and the log does not.
    case "source.stop":
      audio(rt, cmd.t)?.stop(cmd.source);
      return;
    case "source.seek":
      seek(cmd, rt);
      return;
    case "param.set":
      setParam(cmd, rt);
      return;
    case "automation.set":
      setAutomation(cmd, rt);
      return;
    case "automation.span":
      setSpan(cmd, rt);
      return;
    case "automation.bounds":
      setLaneBounds(cmd, rt);
      return;
    case "effect.add":
      addEffect(cmd, rt);
      return;
    case "effect.bypass":
      bypassEffect(cmd, rt);
      return;
    case "effect.remove":
      removeEffect(cmd, rt);
      return;
    case "effect.reorder":
      reorderEffect(cmd, rt);
      return;
    // Optional like every other graph effect: with no host, nothing is ringing.
    case "session.silence":
      rt.engine?.silence();
      return;
    case "session.save":
      rt.save("manual");
      return;
    case "session.rewind":
      rt.rewind();
      rt.bus.emit({ t: "session.rewound" });
      return;
    default: {
      // A command the union holds and this switch does not is a compile error here; one off the
      // wire that the union does not hold reaches the throw.
      const unhandled: never = cmd;
      throw new TypeError(`unknown command: ${String((unhandled as { t?: unknown }).t)}`);
    }
  }
}
