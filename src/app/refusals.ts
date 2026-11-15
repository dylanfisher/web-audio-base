/**
 * @role The questions a command asks before it does anything: whether there is an audio host at
 *   all, and whether the source it names holds any sound. Each refusal has one wording here
 *   rather than one per handler, because a source with nothing loaded is one fact however it was
 *   reached.
 * @instead What a command does once they are answered → src/app/execute.ts.
 */
import { sourceIn, type RackId, type SourceId } from "@/state/store";

import type { Engine } from "./audioEngine";
import type { Command } from "./commands";
import type { Runtime } from "./runtime";

/**
 * The audio host, or an error on the log saying why the command did nothing. A command that
 * needs sound is not malformed when there is no context: it is unanswerable, and the log is where
 * a caller finds that out.
 */
export function audio(rt: Runtime, cmd: Command["t"]): Engine | null {
  if (rt.engine !== null) return rt.engine;
  rt.bus.emit({ t: "error", detail: `no audio host: ${cmd} needs an AudioContext` });
  return null;
}

/** Whether a source holds nothing, said once on the log. */
export function refuseUnloaded(rt: Runtime, source: SourceId): boolean {
  if (sourceIn(rt.store.getState().sources, source).duration > 0) return false;
  rt.bus.emit({ t: "error", detail: `source ${source} has nothing loaded` });
  return true;
}

/** What a rack is called on the log: a source by its id, and the master by name. */
export const rackSaid = (rack: RackId): string => (rack === null ? "master" : `source ${rack}`);
