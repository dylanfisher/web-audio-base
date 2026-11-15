/**
 * @role Where each source that is playing has read to, for the sources a checkpoint about to be
 *   restored still gives the same sound: the one read a restore takes of each playhead, so an
 *   undo changes what the instrument sounds like and never whether it is sounding (0006, 0010).
 * @instead The restore itself (preparing the graph, replacing the session, seeking and playing
 *   the carried sources) → `restoreCheckpoint` in src/app/facade.ts, the one caller.
 */
import type { SourcePeek } from "@/audio/sourcePeek";
import { isBlobSource, type SourceRef } from "@/lib/source";
import type { Session } from "@/state/session";
import { sourceIdsOf, sourceIn, type SessionStore, type SourceId } from "@/state/store";

import type { Engine } from "./audioEngine";

/** Whether two refs name the same sound, whatever order a caller wrote their keys in. */
function sameSound(held: SourceRef | null, restored: SourceRef): boolean {
  if (held === null) return false;
  if (isBlobSource(held)) return isBlobSource(restored) && held.blobId === restored.blobId;
  return !isBlobSource(restored) && held.gen === restored.gen && held.hz === restored.hz;
}

/**
 * Rebuilding a voice that was playing is a restart, and a restart is not a stop (0006). A source
 * the checkpoint does not hold is leaving with its voice, and one it holds no sound for has
 * nothing to resume. One whose sound the checkpoint changes is not resumed either: a playhead
 * belongs to the buffer it was read from. A paused source is not playing, so it is stopped on
 * both sides and its held position goes. `scratch` is the caller's one refilled peek object.
 */
export function playingPositions(
  engine: Engine,
  store: SessionStore,
  target: Session,
  scratch: SourcePeek,
): Map<SourceId, number> {
  const carried = new Map<SourceId, number>();
  const state = store.getState();
  const held = new Set(sourceIdsOf(state.sourceList));
  for (const { id } of target.sourceList) {
    if (!held.has(id)) continue;
    const restored = sourceIn(target.sources, id).source;
    if (restored === null) continue;
    if (!sameSound(sourceIn(state.sources, id).source, restored)) continue;
    if (!engine.planned(id)) continue;
    engine.peek(id, scratch);
    carried.set(id, scratch.position);
  }
  return carried;
}
