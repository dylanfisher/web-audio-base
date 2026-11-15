/**
 * @role What each command does. Every command arrives here, from a test, a JSONL line or a
 *   screen, and this is the only code that changes the session (0007).
 * @instead Guarding the shape of what arrived → src/app/wire.ts. Wiring the pieces together →
 *   src/app/facade.ts.
 */
import { clamp } from "@/lib/range";
import {
  activateSource,
  addSource,
  patchSource,
  removeSource,
  renameSource,
  reorderSource,
  sourceIdsOf,
  type SourceId,
} from "@/state/store";

import type { Command } from "./commands";
import type { Runtime } from "./runtime";
import { assertDurableEdit, isDurableEdit } from "./wire";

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
  addSource(rt.store, cmd.source, cmd.name);
  rt.bus.emit({ t: "source.added", source: cmd.source, name: cmd.name });
  if (rt.store.getState().activeSource === cmd.source) {
    rt.bus.emit({ t: "source.activated", source: cmd.source });
  }
}

/** A source leaving, the last one included: a session may hold none (0008). */
function dropSource(cmd: Extract<Command, { t: "source.remove" }>, rt: Runtime): void {
  const before = rt.store.getState().activeSource;
  removeSource(rt.store, cmd.source);
  rt.bus.emit({ t: "source.removed", source: cmd.source });
  const active = rt.store.getState().activeSource;
  if (active !== null && active !== before) rt.bus.emit({ t: "source.activated", source: active });
}

export function execute(cmd: Command, rt: Runtime): void {
  // Commands arrive as parsed JSON from outside the type system, so these checks are the guard,
  // not a second one. Malformed input throws. The shape first, then the door: a command for a
  // source the session does not hold is malformed input too, except the one whose purpose is to
  // name a source that is not there yet.
  if (isDurableEdit(cmd)) assertDurableEdit(cmd);
  if ("source" in cmd && cmd.t !== "source.add") assertHeld(rt, cmd.source);

  switch (cmd.t) {
    // Sent with nothing open it changes nothing, so a replayed file never has to know what was
    // held.
    case "gesture.end":
      return;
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
      patchSource(rt.store, cmd.source, { muted: cmd.muted });
      rt.bus.emit({ t: "source.mute.changed", source: cmd.source, muted: cmd.muted });
      return;
    case "source.rename":
      renameSource(rt.store, cmd.source, cmd.name);
      rt.bus.emit({ t: "source.renamed", source: cmd.source, name: cmd.name });
      return;
    default: {
      // A command the union holds and this switch does not is a compile error here; one off the
      // wire that the union does not hold reaches the throw.
      const unhandled: never = cmd;
      throw new TypeError(`unknown command: ${String((unhandled as { t?: unknown }).t)}`);
    }
  }
}
